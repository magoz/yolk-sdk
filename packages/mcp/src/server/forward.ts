/**
 * Forwarding a remote MCP server's form elicitation to this server's client (MRTR, protocol
 * `2026-07-28`). A forwarding tool proxies a remote tool: its first round calls the remote server;
 * when that server pauses the call for input (`McpInputRequired`), this server asks its own client
 * the same forms under a signed `requestState` holding the remote pause, and the client's answers
 * resume the remote call. The server keeps no state between rounds.
 *
 * The forward state is signed by the approvals key (`forwardCodec`: bound to the server `name`,
 * the host's principal, the method and the forward purpose) but not encrypted: the client can read
 * the remote pause (its forms and the remote `requestState`), so a remote `requestState` must not
 * be secret from this server's client. It names the tool, the arguments digest, a `roundId`, the
 * remote pause and its expiry (`ttlSeconds` after the remote pause was forwarded). Only a round
 * whose verified, unexpired state matches the call and answers every forwarded form resumes the
 * remote call; a round that misses an answer is asked the same forms again under the same
 * `roundId` and expiry, so asking again neither opens a second resume nor keeps the pause alive.
 * A new remote pause's `roundId` is derived from where it came from (the approval or the resumed
 * round) and the pause, so a host that answers a retried round with the outcome it stored asks the
 * same pause in the same round. A replay is accepted only while its origin (the approval or round
 * state) is still valid, and the replayed pause then gets a fresh expiry. The server does not
 * enforce once-only resumption: a replayed answered round arrives again with the same `roundId`,
 * so the host keys once-only execution on it (MRTR's single-use is the server's duty).
 */
import { Clock, Data, Effect, Option, Predicate } from 'effect'
import * as Schema from 'effect/Schema'
import { McpSchema } from 'effect/ai'
import type { ToolCall } from '@yolk-sdk/agent/protocol'
import {
  McpElicitationResponse,
  McpInputRequired,
  toMcpInputResponses,
  type McpElicitationResponses,
  type McpToolCallOutcome
} from '../client/elicitation.ts'
import {
  askForms,
  declaresFormElicitation,
  digestOf,
  encodingError,
  errorResult,
  jsonBytes,
  type McpRequestContext,
  type McpServerApprovals,
  type McpServerCallOutcome
} from './approval.ts'
import type { McpServerError } from './errors.ts'
import { ForwardState } from './forward-state.ts'

/**
 * One round of a forwarding tool's call, as the host's `execute` receives it.
 * - `Initial`: call the remote tool. `clientElicitation` says whether this server can forward a
 *   pause to its client (a `2026-07-28` request declaring form elicitation, with approvals
 *   configured): opt the remote call into elicitation only then, so a remote server that needs
 *   input answers that it cannot run instead of pausing a call nobody can answer.
 * - `Resume`: resume the remote pause with the client's answers. `roundId` names one forwarded
 *   remote pause: key once-only resumption on it. A retried round answered with the outcome the
 *   host stored forwards that pause again under the same `roundId`.
 *
 * `approvalId` is set when the tool also asks this server's approval first (an approval forwarding
 * tool): it names the approval the call runs under, on every later round too.
 */
export type McpForwardRound = Data.TaggedEnum<{
  Initial: {
    readonly clientElicitation: boolean
    readonly approvalId: string | undefined
  }
  Resume: {
    readonly roundId: string
    readonly inputRequired: McpInputRequired
    readonly responses: McpElicitationResponses
    readonly approvalId: string | undefined
  }
}>

export const McpForwardRound = Data.taggedEnum<McpForwardRound>()

/** Most UTF-8 bytes of a forward state's JSON: a larger remote pause is not forwarded. */
export const mcpForwardMaxStateBytes = 65_536

/** The answer to a call whose remote server needs input this client cannot give. */
export const forwardUnsupportedMessage =
  'The remote tool needs input, and this MCP client does not support form elicitation (protocol 2026-07-28). It did not complete.'

/** The answer to a remote pause that holds no form (a retry request), never shown to anyone. */
export const forwardEmptyPauseMessage =
  'The remote tool asked to be called again later without asking anything. It did not complete; call it again.'

/** The answer to a remote pause too large to forward (`mcpForwardMaxStateBytes`). */
export const forwardOversizedMessage =
  'The remote tool asked for input too large to forward. It did not complete.'

/** The answer to a remote pause whose forms this server cannot ask again. */
export const forwardMalformedMessage =
  'The remote tool asked for input in a form that cannot be forwarded. It did not complete.'

/** The answer to a forwarded answer whose state no longer verifies (expired or changed). */
export const forwardStaleMessage =
  'This call answers a forwarded prompt that expired or no longer matches. Nothing more ran; call it again.'

const encodeForwardState = Schema.encodeUnknownEffect(Schema.toCodecJson(ForwardState))

const decodeResponse = Schema.decodeUnknownOption(McpElicitationResponse)

const decodeForm = Schema.decodeUnknownOption(McpSchema.ElicitRequestFormParams)

/** Whether Effect can ask this form: its answer to one it cannot is a bare internal error. */
const canAsk = ({ message, requestedSchema }: McpInputRequired['elicitations'][number]) =>
  Option.isSome(decodeForm({ mode: 'form', message, requestedSchema }))

/** One round's request: the call, what the client sent with it, and the approvals. */
type ForwardRequest = {
  readonly approvals: McpServerApprovals
  readonly call: ToolCall
  readonly ctx: McpRequestContext
  /** The tool asks this server's approval first. */
  readonly needsApproval: boolean
}

type ForwardCall<R> = ForwardRequest & {
  readonly execute: (
    call: ToolCall,
    round: McpForwardRound
  ) => Effect.Effect<McpToolCallOutcome, McpServerError, R>
}

/** The verified forward state of this round, when it belongs to this call. */
const verifiedForwardState = (
  { approvals, call, ctx, needsApproval }: ForwardRequest,
  argumentsDigest: string
): Effect.Effect<Option.Option<ForwardState>> =>
  Predicate.isTagged(approvals, 'Configured')
    ? Effect.gen(function* () {
        const state = yield* approvals.forwardCodec.verify(ctx.requestState)
        const now = yield* Clock.currentTimeMillis

        return Option.filter(
          state,
          current =>
            current.tool === call.name &&
            current.argumentsDigest === argumentsDigest &&
            now < current.expiresAtMs &&
            // The tool may have gained its approval while the pause was open.
            (!needsApproval || current.approvalId !== undefined)
        )
      })
    : Effect.succeed(Option.none())

/** The client's answers to every forwarded form, or none when any is missing or does not fit. */
const answersOf = (state: ForwardState, ctx: McpRequestContext) =>
  Effect.gen(function* () {
    const responses: McpElicitationResponses = Object.fromEntries(
      state.pause.elicitations.flatMap(form =>
        Option.match(decodeResponse(ctx.inputResponses?.[form.key]), {
          onNone: () => [],
          onSome: response => [[form.key, response] as const]
        })
      )
    )

    // The forms are the remote server's: check the answers before resuming, as the client would.
    return yield* toMcpInputResponses({
      server: state.tool,
      inputRequired: state.pause,
      responses
    }).pipe(
      Effect.as(Option.some(responses)),
      Effect.orElseSucceed(() => Option.none<McpElicitationResponses>())
    )
  })

/**
 * What a remote pause came from, by the host's once-only key of the round that answered it: the
 * approval (`Initial` of an approval forwarding tool), the forwarded round it resumed (`Resume`),
 * or a first round without approval (`call`), which has no key.
 */
type ForwardOrigin =
  | { readonly kind: 'approval'; readonly approvalId: string }
  | { readonly kind: 'round'; readonly roundId: string }
  | { readonly kind: 'call' }

/** What names a remote pause: its forms, remote `requestState` and binding (not `tool`). */
const PauseIdentity = Schema.Struct({
  elicitations: McpInputRequired.fields.elicitations,
  requestState: McpInputRequired.fields.requestState,
  mcpToolName: McpInputRequired.fields.mcpToolName,
  argumentsDigest: McpInputRequired.fields.argumentsDigest
})

const encodePauseIdentity = Schema.encodeUnknownEffect(Schema.toCodecJson(PauseIdentity))

/**
 * The `roundId` of a new remote pause: the digest of its origin and the pause (its forms, remote
 * `requestState` and binding; not the listed tool definition). The pause is encoded as a JSON value
 * and `mcpArgumentsDigest` hashes canonical JSON (keys sorted at every level), so a host store that
 * reorders keys (JSONB) keeps the round. A host that answers a retried round (an accepted
 * approval, a `Resume`) with the outcome it stored forwards the same pause from the same origin,
 * so it is asked in the same round, and the host's once-only key on `roundId` still resumes it
 * once. A fresh `roundId` there would open a second resume of one remote pause. A first
 * round without approval has no once-only key, so its round is random.
 */
const newRoundId = (origin: ForwardOrigin, pause: McpInputRequired) => {
  if (origin.kind === 'call') return Effect.sync(() => crypto.randomUUID())

  return encodePauseIdentity(pause).pipe(
    Effect.mapError(encodingError),
    Effect.flatMap(identity =>
      digestOf({
        origin:
          origin.kind === 'approval' ? `approval:${origin.approvalId}` : `round:${origin.roundId}`,
        pause: identity
      })
    )
  )
}

/** Asks the client the forms of the state's pause, under the state signed again. */
const ask = ({ approvals, call }: ForwardRequest, state: ForwardState) =>
  Effect.gen(function* () {
    if (!Predicate.isTagged(approvals, 'Configured'))
      return errorResult(call, forwardUnsupportedMessage)

    const encoded = yield* encodeForwardState(state).pipe(Effect.mapError(encodingError))

    if (jsonBytes(encoded) > mcpForwardMaxStateBytes)
      return errorResult(call, forwardOversizedMessage)

    const requestState = yield* approvals.forwardCodec
      .mint(state)
      .pipe(Effect.mapError(encodingError))

    return askForms(requestState, state.pause.elicitations)
  })

/** What a remote round came to, as this server answers it. */
const answerOutcome = (
  request: ForwardRequest,
  outcome: McpToolCallOutcome,
  from: { readonly origin: ForwardOrigin; readonly approvalId: string | undefined }
): Effect.Effect<McpServerCallOutcome, McpServerError> =>
  Effect.gen(function* () {
    const { approvals, call } = request

    if (Predicate.isTagged(outcome, 'Complete')) return outcome.result

    const pause = outcome.inputRequired

    if (pause.elicitations.length === 0) return errorResult(call, forwardEmptyPauseMessage)

    if (!Predicate.isTagged(approvals, 'Configured') || !declaresFormElicitation(request.ctx))
      return errorResult(call, forwardUnsupportedMessage)

    if (!pause.elicitations.every(canAsk)) return errorResult(call, forwardMalformedMessage)

    const now = yield* Clock.currentTimeMillis

    const state = {
      tool: call.name,
      argumentsDigest: yield* digestOf(call.params),
      roundId: yield* newRoundId(from.origin, pause),
      expiresAtMs: now + approvals.ttlSeconds * 1000,
      pause
    }

    return yield* ask(
      request,
      from.approvalId === undefined ? state : { ...state, approvalId: from.approvalId }
    )
  })

/**
 * The first round of a forwarding tool's call: run the remote call and answer its result, or
 * forward its pause.
 */
export const forwardInitialRound = <R>(
  input: ForwardCall<R> & { readonly approvalId: string | undefined }
): Effect.Effect<McpServerCallOutcome, McpServerError, R> =>
  Effect.gen(function* () {
    const { approvalId, approvals, call } = input

    const clientElicitation =
      Predicate.isTagged(approvals, 'Configured') && declaresFormElicitation(input.ctx)

    const outcome = yield* input.execute(
      call,
      McpForwardRound.Initial({ clientElicitation, approvalId })
    )

    return yield* answerOutcome(input, outcome, {
      origin: approvalId === undefined ? { kind: 'call' } : { kind: 'approval', approvalId },
      approvalId
    })
  })

/**
 * A round answering a forwarded prompt, or none when the request carries no verified forward state
 * for this call (the caller then runs its first round, or answers that the state is stale). Only
 * answers to every forwarded form resume the remote call; otherwise the same forms are asked again
 * in the same round (`roundId` and expiry kept).
 */
export const forwardAnswerRound = <R>(
  input: ForwardCall<R>
): Effect.Effect<Option.Option<McpServerCallOutcome>, McpServerError, R> =>
  Effect.gen(function* () {
    const { call, ctx } = input
    const state = yield* verifiedForwardState(input, yield* digestOf(call.params))

    if (Option.isNone(state)) return Option.none()

    const { approvalId, pause, roundId } = state.value
    const responses = yield* answersOf(state.value, ctx)

    if (Option.isNone(responses)) return Option.some(yield* ask(input, state.value))

    const outcome = yield* input.execute(
      call,
      McpForwardRound.Resume({
        roundId,
        inputRequired: pause,
        responses: responses.value,
        approvalId
      })
    )

    return Option.some(
      yield* answerOutcome(input, outcome, { origin: { kind: 'round', roundId }, approvalId })
    )
  })
