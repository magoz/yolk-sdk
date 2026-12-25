import { Data, Duration, Effect, Match, Option, Predicate, Result } from 'effect'
import * as Schema from 'effect/Schema'
import type { ToolError } from '@yolk-sdk/agent/loop'
import {
  contentText,
  InteractionBusinessOutcome,
  interactionJsonEquals,
  interactionRequestId,
  InteractionHostError,
  InteractionValidationError,
  inputRequiredNotice,
  ToolCall,
  toolInputRequired,
  ToolResult,
  type InteractionHost,
  type ToolInputRequiredRef,
  type InteractionReceipt,
  type ToolChangePreview,
  type ToolChangePreviewError
} from '@yolk-sdk/agent/protocol'
import { truncateCodePoints, utf8ByteLength } from '../protocol/bounded-text.ts'
import { nestedToolCallMaxErrorChars } from '../protocol/nested-tool-calls.ts'
import {
  canonicalToolArguments,
  sortToolLedgerEntries,
  toolLedgerCompleteTimeoutMs,
  type ToolLedgerAbandonedInput,
  type ToolLedgerEntry,
  type ToolLedgerError
} from './ledger.ts'
import type { StagedToolPlanRef } from './plan-notice.ts'
import {
  maxToolPlanPreviewKeys,
  StagedCall,
  ToolPlan,
  ToolPlanPreviewError,
  ToolPlanReviewParams,
  ToolPlanReviewResponse,
  ToolPlanStageError,
  ToolPlanStoreError,
  toolPlanDigest,
  toolPlanIntegrityProblem,
  toolPlanPrecheckConcurrency,
  toolPlanReviewActionId,
  type StagedCallReceipt,
  type ToolPlanApplyResult,
  type ToolPlanBuilder,
  type ToolPlanCallCounts,
  type ToolPlanCallOutcome,
  type ToolPlanCallStatus,
  ToolPlanOutcome,
  type ToolPlanPreview,
  type ToolPlanPreviewPage,
  type ToolPlanRuntime,
  type ToolPlanStaging,
  type ToolPlanStore,
  type StoredToolPlan
} from './plan.ts'
import { sha256HexSync } from './sha256.ts'
import { toolSearchTokens } from './tool-search.ts'
import type { NestedTool, ToolAccess, ToolRegistration } from './registry.ts'

/** What a resolution supplies to staging and to the plan executor (internal to `tools`). */
export type ToolPlanResolution<Context> = {
  readonly store: ToolPlanStore
  readonly maxCalls: number
  readonly maxArgsBytes: number
  readonly host: InteractionHost
  readonly context: Context
  readonly reviewToolName: string
  /** The plan id of a staging call (`ToolPlanOptions.planId`, default the call id). */
  readonly planId: (call: ToolCall) => string
  readonly stageableTools: ReadonlyArray<NestedTool>
  /** A resolved, enabled, stageable registration by tool name. */
  readonly stageable: (name: string) => ToolRegistration<Context> | undefined
  /** Access of a script-callable registration by tool name. */
  readonly nestedAccess: (name: string) => ToolAccess | undefined
  /** The call with the registry's argument normalization (what validators and handlers see). */
  readonly businessCall: (registration: ToolRegistration<Context>, call: ToolCall) => ToolCall
  /** The registration's bounded change preview (the approval path), `undefined` without a hook. */
  readonly changePreview: (
    registration: ToolRegistration<Context>,
    call: ToolCall
  ) => Effect.Effect<ToolChangePreview, ToolChangePreviewError> | undefined
  /** The registry's single dispatch seam (`executeRegistration`), with `parentCallId` for keys. */
  readonly execute: (
    registration: ToolRegistration<Context>,
    call: ToolCall,
    parentCallId: string
  ) => Effect.Effect<ToolResult, ToolError>
  /** Whether the ledger records an applied call (its `isLedgered` policy), with a ledger. */
  readonly ledgered:
    | ((registration: ToolRegistration<Context>, call: ToolCall, parentCallId: string) => boolean)
    | undefined
  /**
   * The apply fence, when the resolution has a ledger: runs `execute` under the tool ledger entry
   * of `call` (the review call id), so one execution applies and others replay its outcome, wait
   * while it runs (`inFlightTimeoutResult` past the wait), or find it abandoned.
   */
  readonly fence:
    | ((input: {
        readonly call: ToolCall
        readonly execute: Effect.Effect<ToolResult, ToolError>
        readonly abandonedResult: (input: ToolLedgerAbandonedInput) => ToolResult
        readonly inFlightTimeoutResult: Effect.Effect<ToolResult>
      }) => Effect.Effect<ToolResult, ToolError>)
    | undefined
  /** The ledger's `list`, when the resolution has a ledger. */
  readonly listNested:
    | ((parentKey: string) => Effect.Effect<ReadonlyArray<ToolLedgerEntry>, ToolLedgerError>)
    | undefined
}

const stageError = (reason: ToolPlanStageError['reason'], message: string) =>
  new ToolPlanStageError({ reason, message })

const isJson = Schema.is(Schema.Json)

const decodeSnapshot = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))

const stagedCall = (fields: {
  readonly key: string
  readonly toolName: string
  readonly params: Schema.Json
  readonly argsDigest: string
}) => StagedCall.make(fields)

const maxSuggestedStageableTools = 5

const nameTokens = (name: string) => new Set(toolSearchTokens(name))

/**
 * The stageable tools a rejected `stage(name)` suggests: the closest names by shared words (catalog
 * order on ties), else the first ones. Bounded, since stage-only tools can be many (ADR 0007).
 */
const stageableSuggestions = (name: string, tools: ReadonlyArray<NestedTool>) => {
  if (tools.length === 0) return 'none'

  const wanted = nameTokens(name)

  const ranked = tools
    .map((tool, index) => ({
      name: tool.def.name,
      index,
      score: [...nameTokens(tool.def.name)].filter(token => wanted.has(token)).length
    }))
    .sort((left, right) => right.score - left.score || left.index - right.index)

  const close = ranked.filter(entry => entry.score > 0)
  const shown = (close.length > 0 ? close : ranked).slice(0, maxSuggestedStageableTools)
  const more = tools.length - shown.length

  return `${shown.map(entry => entry.name).join(', ')}${more > 0 ? ` (${more} more; find them with searchTools)` : ''}`
}

// Plan ids become key prefixes (`<planId>/s<n>`) and `ToolPlan.id`: non-empty and trimmed. Any
// other characters, `/` included, are the host's choice: positional keys stay unambiguous.
const isValidPlanId = (id: string) => id.length > 0 && id.trim() === id

const makeBuilder = <Context>(
  resolution: ToolPlanResolution<Context>,
  planId: string,
  maxCalls: number
): ToolPlanBuilder => {
  const calls: Array<StagedCall> = []
  let bytes = 0
  let firstWrite: string | undefined
  let saved: Option.Option<ToolPlan | undefined> = Option.none()
  // Set before the save starts, so no stage can commit into a plan that is being saved.
  let finishing = false

  const orderError = (name: string) =>
    stageError(
      'order',
      `stage() is not allowed after ${name} ran: a script that stages must not run other write tools first. Stage every write, or run writes in a separate script.`
    )

  const checkRoom = (name: string) => {
    if (!isValidPlanId(planId))
      return stageError(
        'not_stageable',
        'Staging is unavailable: the host plan id for this call is empty or not trimmed.'
      )

    if (finishing || Option.isSome(saved))
      return stageError('order', 'The plan of this script is already saved.')

    if (firstWrite !== undefined) return orderError(firstWrite)

    if (calls.length >= maxCalls)
      return stageError(
        'limit',
        `Staged call limit reached: a plan holds at most ${maxCalls} calls (${name} was not staged). Nothing was truncated; stage fewer calls per script.`
      )

    return undefined
  }

  return {
    admit: call =>
      Effect.suspend(() => {
        const access = resolution.nestedAccess(call.name)

        if (access === undefined || access === 'read') return Effect.void

        if (calls.length > 0)
          return Effect.fail(
            stageError(
              'order',
              `${call.name} cannot run after calls were staged: once a script stages, it may only run read tools. Stage this call too, or run it in a separate script.`
            )
          )

        firstWrite ??= call.name

        return Effect.void
      }),
    stage: ({ name, params }) =>
      Effect.gen(function* () {
        const registration = resolution.stageable(name)

        if (registration === undefined)
          return yield* Effect.fail(
            stageError(
              'not_stageable',
              `${name} cannot be staged. Stageable tools: ${stageableSuggestions(name, resolution.stageableTools)}.`
            )
          )

        const early = checkRoom(name)

        if (early !== undefined) return yield* Effect.fail(early)

        const notJson = stageError(
          'invalid_arguments',
          `${name}: staged arguments must be plain JSON.`
        )

        if (!isJson(params)) return yield* Effect.fail(notJson)

        const validate = registration.validate

        if (validate === undefined)
          return yield* Effect.fail(
            stageError('not_stageable', `${name} has no side-effect-free validator.`)
          )

        // One snapshot of the arguments is validated, digested, and stored: later changes to the
        // caller's value cannot diverge from what was checked.
        const canonical = canonicalToolArguments(params)
        const snapshot = yield* decodeSnapshot(canonical).pipe(Effect.mapError(() => notJson))
        const size = utf8ByteLength(canonical)
        const argsDigest = sha256HexSync(canonical)

        const probe = ToolCall.make({
          id: `${planId}/s${calls.length + 1}`,
          name,
          params: snapshot
        })

        yield* validate(resolution.businessCall(registration, probe)).pipe(
          Effect.mapError(error => stageError('invalid_arguments', error.message))
        )

        // Committed synchronously: concurrent stages re-check every limit here.
        return yield* Effect.suspend((): Effect.Effect<StagedCallReceipt, ToolPlanStageError> => {
          const late = checkRoom(name)

          if (late !== undefined) return Effect.fail(late)

          if (bytes + size > resolution.maxArgsBytes)
            return Effect.fail(
              stageError(
                'limit',
                `Staged arguments limit reached: a plan holds at most ${resolution.maxArgsBytes} bytes of arguments (${name} was not staged). Nothing was truncated; stage fewer calls per script.`
              )
            )

          const duplicate = calls.find(
            call => call.toolName === name && call.argsDigest === argsDigest
          )

          if (duplicate !== undefined)
            return Effect.fail(
              stageError(
                'duplicate',
                `${name} with these arguments is already staged as ${duplicate.key}.`
              )
            )

          const index = calls.length + 1
          const key = `${planId}/s${index}`

          calls.push(stagedCall({ key, toolName: name, params: snapshot, argsDigest }))
          bytes += size

          return Effect.succeed({ staged: true, key, index })
        })
      }),
    staged: Effect.sync(() => [...calls]),
    finish: Effect.suspend(() => {
      if (Option.isSome(saved)) return Effect.succeed(saved.value)

      finishing = true

      const [first, ...rest] = calls

      if (first === undefined) {
        saved = Option.some(undefined)

        return Effect.succeed(undefined)
      }

      const plan = ToolPlan.make({
        id: planId,
        scope: resolution.store.scope,
        digest: toolPlanDigest(calls),
        calls: [first, ...rest]
      })

      return resolution.store.put(plan).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            saved = Option.some(plan)
          })
        ),
        Effect.as(plan)
      )
    })
  }
}

/** A positive finite limit, floored; otherwise `undefined` (callers pick the default). */
export const positiveInteger = (value: number | undefined) =>
  value !== undefined && Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined

// A throwing host callback is an invalid id: it disables staging for this call (never the
// script), and an abandoned call's plan is then never named (`savedToolPlanRef`).
const stagingPlanId = <Context>(resolution: ToolPlanResolution<Context>, parent: ToolCall) =>
  Result.getOrElse(
    Result.try(() => resolution.planId(parent)),
    () => ''
  )

/** `NestedToolExecutor.staging` for one nested-access call. */
export const makeToolPlanStaging = <Context>(
  resolution: ToolPlanResolution<Context>,
  parent: ToolCall
): ToolPlanStaging => ({
  tools: resolution.stageableTools,
  reviewToolName: resolution.reviewToolName,
  maxCalls: resolution.maxCalls,
  maxArgsBytes: resolution.maxArgsBytes,
  begin: options =>
    makeBuilder(
      resolution,
      stagingPlanId(resolution, parent),
      Math.min(resolution.maxCalls, positiveInteger(options?.maxCalls) ?? resolution.maxCalls)
    )
})

/** Bound of a plan store read that only adds to an answer already known (an abandoned call's plan,
 * a refusal's advice), like one tool ledger store write (`toolLedgerCompleteTimeoutMs`); it only
 * cuts interruptible store work (`ToolPlanStore`).
 */
const advisoryPlanReadTimeoutMs = toolLedgerCompleteTimeoutMs

/**
 * The plan a nested-access call saved before it was abandoned, as its result would have named it
 * (`ToolLedgerAbandonedInput.plan`). It is read from the plan store under the plan id staging gave
 * that call (`plans.planId({ call })`, default the call id), never from the call's arguments.
 * `undefined` when the store holds no such plan (the script never saved one), or holds one in
 * another scope, failing the integrity checks, or already claimed by a review. A store failure,
 * or a read slower than `advisoryPlanReadTimeoutMs`, is logged and gives `undefined`: an
 * unreviewed plan is inert, so the abandoned result stays as it was.
 */
export const savedToolPlanRef = <Context>(
  resolution: ToolPlanResolution<Context>,
  parent: ToolCall
): Effect.Effect<StagedToolPlanRef | undefined> =>
  Effect.suspend(() => {
    const planId = stagingPlanId(resolution, parent)

    if (!isValidPlanId(planId)) return Effect.succeed(undefined)

    return resolution.store.get(planId).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(advisoryPlanReadTimeoutMs),
        orElse: () =>
          Effect.fail(
            new ToolPlanStoreError({
              cause: 'storage',
              message: `timed out after ${advisoryPlanReadTimeoutMs} ms`
            })
          )
      }),
      Effect.map(stored => {
        if (stored === undefined || stored.claimedBy !== undefined) return undefined

        const plan = stored.plan

        return plan.id !== planId ||
          plan.scope !== resolution.store.scope ||
          toolPlanIntegrityProblem(plan) !== undefined
          ? undefined
          : {
              id: plan.id,
              digest: plan.digest,
              count: plan.calls.length,
              reviewToolName: resolution.reviewToolName
            }
      }),
      Effect.catch(error =>
        Effect.logWarning(
          `Plan store could not read the plan of abandoned ${parent.id}: ${error.message}`
        ).pipe(Effect.as(undefined))
      )
    )
  })

const invalid = (message: string) => new InteractionValidationError({ message })

/** The tool of a listed call when the plan that names it could not be read. */
const unreadToolName = 'unknown tool'

/** What a listing may conclude about selected calls without a ledger entry (see `listing`). */
type ListingBasis = 'fenced' | 'ended' | 'uncertain'

// The apply fence stores the apply's result in its ledger entry; a replay decodes it back.
const FencedApply = Schema.Struct({
  type: Schema.Literal('tool_plan_apply'),
  outcome: InteractionBusinessOutcome,
  content: Schema.String,
  result: ToolPlanOutcome
})

const decodeFencedApply = Schema.decodeUnknownOption(FencedApply)

const toFenceResult = (reviewCall: ToolCall, applied: ToolPlanApplyResult): ToolResult =>
  ToolResult.make({
    toolCallId: reviewCall.id,
    content: applied.content,
    structuredContent: {
      type: 'tool_plan_apply',
      outcome: applied.outcome,
      content: applied.content,
      result: applied.structuredContent
    }
  })

const fromFenceResult = (result: ToolResult): ToolPlanApplyResult | undefined =>
  Option.getOrUndefined(
    Option.map(decodeFencedApply(result.structuredContent), fenced => ({
      outcome: fenced.outcome,
      content: fenced.content,
      structuredContent: fenced.result
    }))
  )

const countsOf = (calls: ReadonlyArray<ToolPlanCallOutcome>): ToolPlanCallCounts => {
  const count = (status: ToolPlanCallStatus) => calls.filter(call => call.status === status).length

  return {
    applied: count('applied'),
    failed: count('failed'),
    skipped: count('skipped'),
    not_run: count('not_run'),
    unknown: count('unknown'),
    input_required: count('input_required')
  }
}

const outcomeLine = (call: ToolPlanCallOutcome) =>
  `- ${call.key} ${call.toolName}: ${call.status.replace('_', ' ')}${call.error === undefined ? '' : `: ${truncateCodePoints(call.error, 200)}`}`

/** Model-visible lines stay bounded for large plans: applied and skipped calls are counted only,
 * and at most `maxListedCalls` other calls are listed. `structuredContent.calls` keeps every call.
 */
const maxListedCalls = 50

const notableLines = (calls: ReadonlyArray<ToolPlanCallOutcome>) => {
  const notable = calls.filter(call => call.status !== 'applied' && call.status !== 'skipped')
  const lines = notable.slice(0, maxListedCalls).map(outcomeLine)

  return notable.length > maxListedCalls
    ? [...lines, `- … and ${notable.length - maxListedCalls} more`]
    : lines
}

const countsText = (counts: ToolPlanCallCounts) =>
  `${counts.applied} applied, ${counts.failed} failed, ${counts.skipped} skipped, ${counts.not_run} not run${(counts.input_required ?? 0) > 0 ? `, ${counts.input_required} waiting for input` : ''}`

/** The review calls that finish the plan's `input_required` calls, or nothing. */
const inputRequiredLines = (calls: ReadonlyArray<ToolPlanCallOutcome>) => {
  const refs = calls.flatMap(call =>
    call.status === 'input_required' && call.inputRequired !== undefined ? [call.inputRequired] : []
  )

  return refs.length === 0 ? [] : [inputRequiredNotice(refs)]
}

/** Appended to refusals caused by an outage before this review claimed the plan, once a read found
 * the plan intact and unclaimed. Another review can still claim it after that read.
 */
const reviewAgain =
  'The plan was unchanged and unclaimed when last read. It can still be applied unless another review claims it first: open a new review (call the review tool again).'

/** Instead of `reviewAgain` when the plan could not be read either: another review may own it. */
const maybeReviewAgain =
  'This review did not claim the plan. If no other review did, a new one can still apply it (call the review tool again).'

const claimedByAnother = 'another review already claimed this plan; a plan is applied at most once.'

const refusedResult = (planId: string, message: string): ToolPlanApplyResult => {
  const structuredContent: ToolPlanOutcome = {
    type: 'tool_plan_outcome',
    planId,
    state: 'refused',
    calls: [],
    counts: countsOf([])
  }

  return {
    outcome: 'failed',
    content: `This review of plan ${planId} applied nothing: ${message}`,
    structuredContent
  }
}

const resultText = (result: ToolResult) => {
  const text = Predicate.isString(result.content) ? result.content : contentText(result.content)

  return text.length > 0 ? text : 'The tool returned an error result.'
}

type CallOutcomeFields = {
  key: string
  toolName: string
  status: ToolPlanCallStatus
  callId?: string
  error?: string
  inputRequired?: ToolInputRequiredRef
}

const callOutcome = (fields: CallOutcomeFields): ToolPlanCallOutcome => {
  const outcome: CallOutcomeFields = {
    key: fields.key,
    toolName: fields.toolName,
    status: fields.status
  }

  if (fields.callId !== undefined) outcome.callId = fields.callId

  if (fields.error !== undefined)
    outcome.error = truncateCodePoints(fields.error, nestedToolCallMaxErrorChars)

  if (fields.inputRequired !== undefined) outcome.inputRequired = fields.inputRequired

  return outcome
}

/** What one executed staged call came to: applied, failed with its text, or paused for input. */
type AttemptOutcome = Data.TaggedEnum<{
  Applied: Record<never, never>
  Failed: { readonly error: string }
  InputRequired: { readonly ref: ToolInputRequiredRef }
}>

const AttemptOutcome = Data.taggedEnum<AttemptOutcome>()

const resultAttempt = (result: ToolResult): AttemptOutcome => {
  if (result.isError !== true) return AttemptOutcome.Applied()

  const paused = toolInputRequired(result)

  return Option.isSome(paused)
    ? AttemptOutcome.InputRequired({ ref: paused.value })
    : AttemptOutcome.Failed({ error: resultText(result) })
}

const decodeReviewParams = Schema.decodeUnknownOption(ToolPlanReviewParams)

const decodeReviewResponse = Schema.decodeUnknownOption(ToolPlanReviewResponse)

const sameKeys = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) =>
  left.length === right.length && left.every((key, index) => key === right[index])

/** The receipt binds exactly this apply: started, submitted, same call, plan, and selection.
 * `reviewCall` is the normalized business call; comparing its params with the receipt's original
 * params is exact only because `ToolPlanReviewParams` has no optional fields (keep it so).
 */
const receiptMatches = (
  receipt: InteractionReceipt | undefined,
  input: {
    readonly reviewToolName: string
    readonly reviewCall: ToolCall
    readonly submissionId: string
    readonly planId: string
    readonly planDigest: string
    readonly keys: ReadonlyArray<string>
  }
) => {
  if (
    receipt === undefined ||
    receipt.status !== 'started' ||
    receipt.outcome !== 'submitted' ||
    receipt.actionId !== toolPlanReviewActionId ||
    receipt.submissionId !== input.submissionId ||
    receipt.slot !== interactionRequestId(input.reviewCall) ||
    receipt.call.id !== input.reviewCall.id ||
    receipt.call.name !== input.reviewCall.name ||
    receipt.call.name !== input.reviewToolName ||
    !interactionJsonEquals(receipt.call.params, input.reviewCall.params)
  )
    return false

  const params = decodeReviewParams(receipt.call.params)
  const data = decodeReviewResponse(receipt.data)

  return (
    Option.isSome(params) &&
    Option.isSome(data) &&
    params.value.planId === input.planId &&
    params.value.planDigest === input.planDigest &&
    sameKeys(data.value.selectedKeys, input.keys)
  )
}

/** A ledger entry's call as an outcome: its status, error text, and input-required marker. */
const ledgerCallFields = (
  entry: ToolLedgerEntry
): Pick<CallOutcomeFields, 'status' | 'error' | 'inputRequired'> => {
  const outcome = entry.outcome

  if (outcome === undefined) return { status: 'unknown' }

  if (Predicate.isTagged(outcome, 'Failed'))
    return { status: 'failed', error: outcome.error.message }

  return AttemptOutcome.$match(resultAttempt(outcome.result), {
    Applied: (): Pick<CallOutcomeFields, 'status'> => ({ status: 'applied' }),
    Failed: ({ error }): Pick<CallOutcomeFields, 'status' | 'error'> => ({
      status: 'failed',
      error
    }),
    InputRequired: ({ ref }): Pick<CallOutcomeFields, 'status' | 'inputRequired'> => ({
      status: 'input_required',
      inputRequired: ref
    })
  })
}

/** The plan capabilities bound into plan review registrations. */
export const makeToolPlanRuntime = <Context>(
  resolution: ToolPlanResolution<Context>
): ToolPlanRuntime<Context> => {
  const { store } = resolution

  const stagedCallFor = (registration: ToolRegistration<Context>, staged: StagedCall, id: string) =>
    resolution.businessCall(
      registration,
      ToolCall.make({ id, name: staged.toolName, params: staged.params })
    )

  const load: ToolPlanRuntime<Context>['load'] = ({ planId, planDigest }) =>
    store.get(planId).pipe(
      // An outage is never a verdict on the review: callers fail closed and retry.
      Effect.mapError(
        error =>
          new InteractionHostError({
            cause: 'storage',
            message: `The plan store is unavailable: ${error.message}`
          })
      ),
      Effect.flatMap((stored): Effect.Effect<ToolPlan, InteractionValidationError> => {
        if (stored === undefined || stored.plan.id !== planId)
          return Effect.fail(invalid(`Plan ${planId} was not found.`))

        const plan = stored.plan

        if (plan.scope !== store.scope)
          return Effect.fail(invalid(`Plan ${planId} belongs to another scope.`))

        const problem = toolPlanIntegrityProblem(plan)

        if (problem !== undefined) return Effect.fail(invalid(problem))

        if (plan.digest !== planDigest)
          return Effect.fail(
            invalid(
              `planDigest does not match plan ${planId}; pass the digest the script reported exactly.`
            )
          )

        if (stored.claimedBy !== undefined)
          return Effect.fail(
            invalid(
              `Plan ${planId} was already claimed by a review; a plan is applied at most once.`
            )
          )

        return Effect.succeed(plan)
      })
    )

  const validateSelection: ToolPlanRuntime<Context>['validateSelection'] = ({ plan, keys }) =>
    Effect.gen(function* () {
      if (keys.length === 0) return yield* Effect.fail(invalid('Select at least one call.'))

      if (new Set(keys).size !== keys.length)
        return yield* Effect.fail(invalid('The selection repeats a staged call.'))

      const selected: Array<{
        readonly staged: StagedCall
        readonly registration: ToolRegistration<Context>
      }> = []

      for (const key of keys) {
        const staged = plan.calls.find(call => call.key === key)

        if (staged === undefined)
          return yield* Effect.fail(invalid(`${key} is not a staged call of plan ${plan.id}.`))

        const registration = resolution.stageable(staged.toolName)

        if (registration === undefined)
          return yield* Effect.fail(
            invalid(`${staged.toolName} (${key}) can no longer be applied from a plan.`)
          )

        selected.push({ staged, registration })
      }

      yield* Effect.forEach(
        selected,
        ({ staged, registration }) => {
          const precheck = registration.staging?.precheck

          return precheck === undefined
            ? Effect.void
            : Effect.suspend(() =>
                precheck({
                  call: stagedCallFor(registration, staged, staged.key),
                  context: resolution.context
                })
              ).pipe(Effect.mapError(error => invalid(`${staged.key}: ${error.message}`)))
        },
        { concurrency: toolPlanPrecheckConcurrency, discard: true }
      )
    })

  const listNested = (reviewCall: ToolCall) =>
    resolution.listNested === undefined
      ? Effect.succeed(undefined)
      : resolution.listNested(reviewCall.id).pipe(
          Effect.map(sortToolLedgerEntries),
          Effect.catch(error =>
            Effect.logWarning(
              `Plan review ${reviewCall.id}: the tool ledger could not list applied calls: ${error.message}`
            ).pipe(Effect.as(undefined))
          )
        )

  /**
   * The listing of an apply without a recorded outcome. A selected call without a ledger entry is
   * `not_run` only when that is provable: another review owns the plan, this execution holds the
   * apply fence that no apply passed (`fenced`), or the apply itself ended and the tool is
   * ledgered (`ended`, the apply's own seal). While an apply may still be running (`uncertain`)
   * it is `unknown`: that apply can still reach it.
   */
  const listing = (input: {
    readonly reviewCall: ToolCall
    readonly submissionId: string
    readonly planId: string | undefined
    readonly plan: ToolPlan | undefined
    /** Without `plan`: the store answered that it holds none, rather than failing. */
    readonly planGone?: boolean
    readonly claimedBy: string | undefined
    readonly selection: ReadonlyArray<string> | undefined
    readonly entries: ReadonlyArray<ToolLedgerEntry> | undefined
    readonly basis: ListingBasis
  }): ToolPlanApplyResult => {
    const { reviewCall, plan, selection, entries } = input

    const fromEntry = (key: string, entry: ToolLedgerEntry) =>
      callOutcome({ key, toolName: entry.toolName, callId: entry.key, ...ledgerCallFields(entry) })

    const otherOwner = input.claimedBy !== undefined && input.claimedBy !== input.submissionId

    const neverRuns = (staged: StagedCall | undefined, callId: string) => {
      if (otherOwner) return true

      if (input.basis === 'fenced') return true

      if (input.basis === 'uncertain' || entries === undefined || staged === undefined) return false

      const registration = resolution.stageable(staged.toolName)

      return (
        registration !== undefined &&
        resolution.ledgered?.(
          registration,
          ToolCall.make({ id: callId, name: staged.toolName, params: staged.params }),
          reviewCall.id
        ) === true
      )
    }

    // The call staged at `position` (1-based); `staged` is absent when the plan was not read.
    const listed = (key: string, position: number, staged: StagedCall | undefined) => {
      const base = { key, toolName: staged?.toolName ?? unreadToolName }

      if (selection !== undefined && !selection.includes(key))
        return callOutcome({ ...base, status: 'skipped' })

      const callId = `${reviewCall.id}/${position}`
      const entry = entries?.find(candidate => candidate.key === callId)

      if (entry !== undefined) return fromEntry(key, entry)

      return callOutcome({ ...base, status: neverRuns(staged, callId) ? 'not_run' : 'unknown' })
    }

    // A failed read makes the listing less precise, never empty while the plan or the selection is
    // known. Staged keys and ledger keys end in the same position (`<planId>/s<n>`,
    // `<reviewCallId>/<n>`).
    const calls =
      plan !== undefined
        ? plan.calls.map((staged, index) => listed(staged.key, index + 1, staged))
        : selection !== undefined
          ? selection
              .map(key => ({ key, position: Number(key.slice(key.lastIndexOf('/s') + 2)) }))
              .sort((left, right) => left.position - right.position)
              .map(({ key, position }) => listed(key, position, undefined))
          : (entries?.map(entry =>
              fromEntry(
                input.planId === undefined
                  ? entry.key
                  : `${input.planId}/s${entry.key.slice(entry.key.lastIndexOf('/') + 1)}`,
                entry
              )
            ) ?? [])

    const planUnread = input.planGone === true ? 'was not found' : 'could not be read'

    const unread = Match.value({
      plan: plan === undefined,
      selection: selection === undefined
    }).pipe(
      Match.when({ plan: true, selection: true }, () => [
        `The plan ${planUnread}, and the selection could not be read: any selected call that is not listed may already have been applied.`
      ]),
      Match.when({ plan: true }, () => [
        `The plan ${planUnread}: only the selected calls are listed.`
      ]),
      Match.when({ selection: true }, () => [
        'The selection could not be read: calls it left out are listed as if they were selected.'
      ]),
      Match.orElse(() => [])
    )

    const counts = countsOf(calls)

    const review =
      input.planId === undefined ? 'This review' : `This review of plan ${input.planId}`

    // Known no effect only when every listed call provably never ran.
    const nothingRan =
      calls.length > 0 &&
      calls.every(call => call.status === 'not_run' || call.status === 'skipped')

    const header = Match.value(input.basis).pipe(
      Match.when(
        'fenced',
        () =>
          `${review} never started applying it: the execution that accepted the review stopped before any call. It applied nothing, and nothing will run for it.`
      ),
      Match.when(
        'ended',
        () => `${review} stopped unexpectedly before recording an outcome. It was not run again.`
      ),
      Match.when(
        'uncertain',
        () =>
          `${review} has no recorded outcome: an earlier execution of it started and may still be running (or it crashed). It was not run again here.`
      ),
      Match.exhaustive
    )

    const body =
      calls.length === 0
        ? entries === undefined
          ? 'Its calls cannot be listed (no tool ledger is available), so any selected call may already have been applied.'
          : 'The tool ledger recorded no applied calls for it.'
        : [
            `Calls as recorded now (none were undone): ${counts.applied} applied, ${counts.failed} failed, ${counts.unknown} unknown, ${counts.not_run} not started${(counts.input_required ?? 0) > 0 ? `, ${counts.input_required} waiting for input` : ''}.`,
            ...notableLines(calls),
            ...inputRequiredLines(calls)
          ].join('\n')

    const outcome: ToolPlanOutcome = {
      type: 'tool_plan_outcome',
      planId: input.planId ?? '',
      state: 'interrupted',
      calls,
      counts
    }

    return {
      outcome: nothingRan ? 'failed' : 'unknown',
      content: [
        otherOwner
          ? `${header} Another review claimed the plan, so this one cannot apply it.`
          : header,
        body,
        ...unread,
        'Unknown calls may have been applied, possibly by an execution that is still running; calls not started were not applied by this review and never will be. Verify the current state before staging any of them again.'
      ].join('\n\n'),
      structuredContent: entries === undefined ? { ...outcome, ledgerUnavailable: true } : outcome
    }
  }

  const fenceCallOf = (reviewCall: ToolCall) =>
    ToolCall.make({ id: reviewCall.id, name: reviewCall.name, params: reviewCall.params })

  // Runs `effect` behind the apply fence, or falls back when it is unavailable: in flight past
  // the wait, abandoned, or replaying a stored outcome that no longer decodes.
  const fenced = (input: {
    readonly reviewCall: ToolCall
    readonly execute: Effect.Effect<ToolPlanApplyResult>
    readonly uncertain: (entries: ReadonlyArray<ToolLedgerEntry> | undefined) => ToolPlanApplyResult
    readonly unavailable: (message: string) => Effect.Effect<ToolPlanApplyResult>
  }): Effect.Effect<ToolPlanApplyResult> =>
    Effect.gen(function* () {
      const fence = resolution.fence

      if (fence === undefined) return yield* input.execute

      const toFence = (applied: ToolPlanApplyResult) => toFenceResult(input.reviewCall, applied)

      const result = yield* fence({
        call: fenceCallOf(input.reviewCall),
        execute: input.execute.pipe(Effect.map(toFence)),
        abandonedResult: ({ nested }) => toFence(input.uncertain(nested)),
        inFlightTimeoutResult: listNested(input.reviewCall).pipe(
          Effect.map(entries => toFence(input.uncertain(entries)))
        )
      }).pipe(Effect.result)

      if (Result.isFailure(result)) return yield* input.unavailable(result.failure.message)

      const replayed = fromFenceResult(result.success)

      return replayed ?? input.uncertain(yield* listNested(input.reviewCall))
    })

  const interrupted: ToolPlanRuntime<Context>['interrupted'] = ({
    reviewCall,
    submissionId,
    phase
  }) =>
    Effect.gen(function* () {
      const planId = Option.getOrUndefined(decodeReviewParams(reviewCall.params))?.planId

      // Best-effort reads: a failing read only makes the listing less precise, never empty.
      const first = planId === undefined ? undefined : yield* store.get(planId).pipe(Effect.result)

      const stored = first !== undefined && Result.isSuccess(first) ? first.success : undefined

      const receipt = yield* resolution.host
        .read(interactionRequestId(reviewCall))
        .pipe(Effect.orElseSucceed(() => undefined))

      const selection =
        receipt === undefined
          ? undefined
          : Option.getOrUndefined(decodeReviewResponse(receipt.data))?.selectedKeys

      const listingOf = (
        basis: ListingBasis,
        entries: ReadonlyArray<ToolLedgerEntry> | undefined,
        known: StoredToolPlan | undefined = stored,
        planGone: boolean = first !== undefined && Result.isSuccess(first)
      ) =>
        listing({
          reviewCall,
          submissionId,
          planId,
          plan: known?.plan,
          planGone,
          claimedBy: known?.claimedBy,
          selection,
          entries,
          basis
        })

      // The apply's own seal: it ended here, so calls it never reached never started.
      if (phase === 'seal') return listingOf('ended', yield* listNested(reviewCall))

      // A replay: wait for an in-flight apply behind the fence and return its real outcome, or
      // hold the fence itself. The fence is proof only within one ledger scope that keeps its
      // entries (a host requirement). The durable plan claim, which every apply takes inside the
      // fence before its first call, must also agree, which catches an apply that already
      // claimed the plan elsewhere (not one that has yet to): nothing ran only when the plan and
      // selection are known, the plan is not claimed by this review, and the ledger lists no
      // call of it.
      const holdingFence = Effect.gen(function* () {
        const entries = yield* listNested(reviewCall)

        const current =
          planId === undefined ? undefined : yield* store.get(planId).pipe(Effect.result)

        const latest =
          current !== undefined && Result.isSuccess(current) ? current.success : undefined

        const proven =
          resolution.fence !== undefined &&
          latest !== undefined &&
          selection !== undefined &&
          latest.claimedBy !== submissionId &&
          entries !== undefined &&
          entries.length === 0

        // The later read is the better one, also when the first one failed.
        return listingOf(
          proven ? 'fenced' : 'uncertain',
          entries,
          latest ?? stored,
          [first, current].some(read => read !== undefined && Result.isSuccess(read))
        )
      })

      return yield* fenced({
        reviewCall,
        execute: holdingFence,
        uncertain: entries => listingOf('uncertain', entries),
        unavailable: () =>
          listNested(reviewCall).pipe(Effect.map(entries => listingOf('uncertain', entries)))
      })
    })

  const apply: ToolPlanRuntime<Context>['apply'] = input =>
    Effect.gen(function* () {
      const { planId, reviewCall } = input
      const refused = (message: string) => Effect.succeed(refusedResult(planId, message))

      // An outage before this review claimed the plan proves nothing about other reviews, one of
      // which may own it by now: only a read says whether a new review can still apply it.
      // That read often meets the outage again, and the refusal is known without it: it is bounded.
      const refusedByOutage = (message: string) =>
        load(input).pipe(
          Effect.timeoutOrElse({
            duration: Duration.millis(advisoryPlanReadTimeoutMs),
            orElse: () =>
              Effect.fail(new InteractionHostError({ cause: 'storage', message: 'timed out' }))
          }),
          Effect.match({
            onSuccess: () => reviewAgain,
            onFailure: error =>
              Predicate.isTagged(error, 'InteractionHostError')
                ? maybeReviewAgain
                : `A new review of the same plan cannot apply it: ${error.message}`
          }),
          Effect.map(advice => refusedResult(planId, `${message}. ${advice}`))
        )

      // The privileged executor re-reads the receipt: nothing runs without the person's accepted,
      // started review of exactly this plan, digest, and selection.
      const receipt = yield* resolution.host
        .read(interactionRequestId(reviewCall))
        .pipe(Effect.result)

      if (Result.isFailure(receipt))
        return yield* refusedByOutage(
          `the review receipt could not be read (${receipt.failure.message})`
        )

      if (!receiptMatches(receipt.success, { ...input, reviewToolName: resolution.reviewToolName }))
        return yield* refused('its call has no accepted review of this plan and selection.')

      const stored = yield* store.get(planId).pipe(Effect.result)

      if (Result.isFailure(stored))
        return yield* refusedByOutage(`the plan store is unavailable (${stored.failure.message})`)

      const plan = stored.success?.plan

      if (plan === undefined || plan.id !== planId) return yield* refused('the plan was not found.')

      if (plan.scope !== store.scope) return yield* refused('the plan belongs to another scope.')

      const problem = toolPlanIntegrityProblem(plan)

      if (problem !== undefined) return yield* refused(problem)

      if (plan.digest !== input.planDigest)
        return yield* refused('the plan does not match the reviewed digest.')

      const selected = new Set(input.keys)

      if (input.keys.some(key => !plan.calls.some(call => call.key === key)))
        return yield* refused('the selection names calls that are not in the plan.')

      // A claim is never released, so this review can never apply the plan. Refusing here keeps
      // what this read saw: after it, an outage could leave only "if no other review did".
      const claimedBy = stored.success?.claimedBy

      if (claimedBy !== undefined && claimedBy !== input.submissionId)
        return yield* refused(claimedByAnother)

      const uncertain = (entries: ReadonlyArray<ToolLedgerEntry> | undefined) =>
        listing({
          reviewCall,
          submissionId: input.submissionId,
          planId,
          plan,
          claimedBy: undefined,
          selection: input.keys,
          entries,
          basis: 'uncertain'
        })

      // Behind the fence: claim the plan once, then run the selected calls in staged order.
      const run: Effect.Effect<ToolPlanApplyResult> = Effect.gen(function* () {
        const claim = yield* store
          .claim({ planId, submissionId: input.submissionId })
          .pipe(Effect.result)

        if (Result.isFailure(claim))
          return yield* refused(
            `the plan could not be claimed (${claim.failure.message}); it may now be locked against other reviews.`
          )

        if (claim.success === 'taken') return yield* refused(claimedByAnother)

        // Claimed earlier outside this fence: never run again.
        if (claim.success === 'same') return uncertain(yield* listNested(reviewCall))

        const outcomes: Array<ToolPlanCallOutcome> = []
        let stopped = false

        for (const [position, staged] of plan.calls.entries()) {
          const base = { key: staged.key, toolName: staged.toolName }

          if (!selected.has(staged.key)) {
            outcomes.push(callOutcome({ ...base, status: 'skipped' }))
            continue
          }

          if (stopped) {
            outcomes.push(callOutcome({ ...base, status: 'not_run' }))
            continue
          }

          const callId = `${reviewCall.id}/${position + 1}`
          const registration = resolution.stageable(staged.toolName)

          // Never attempted: no call id (it was neither admitted nor executed).
          if (registration === undefined) {
            outcomes.push(
              callOutcome({
                ...base,
                status: 'failed',
                error: `${staged.toolName} can no longer be applied from a plan.`
              })
            )

            if (input.onFailure === 'stop') stopped = true

            continue
          }

          const attempt: Effect.Effect<AttemptOutcome> = Effect.gen(function* () {
            const call = ToolCall.make({
              id: callId,
              name: staged.toolName,
              params: staged.params
            })

            const beforeCall = input.beforeCall

            if (beforeCall !== undefined) {
              const admitted = yield* Effect.suspend(() =>
                beforeCall({ call, staged, context: resolution.context })
              ).pipe(Effect.result)

              if (Result.isFailure(admitted))
                return AttemptOutcome.Failed({ error: admitted.failure })
            }

            const executed = yield* resolution
              .execute(registration, call, reviewCall.id)
              .pipe(Effect.result)

            if (Result.isFailure(executed))
              return AttemptOutcome.Failed({ error: executed.failure.message })

            return resultAttempt(executed.success)
          })

          const attempted = yield* attempt

          outcomes.push(
            AttemptOutcome.$match(attempted, {
              Applied: () => callOutcome({ ...base, status: 'applied', callId }),
              // Paused for input: it did not fail, so the apply goes on.
              InputRequired: ({ ref }) =>
                callOutcome({ ...base, status: 'input_required', callId, inputRequired: ref }),
              Failed: ({ error }) => callOutcome({ ...base, status: 'failed', callId, error })
            })
          )

          if (Predicate.isTagged(attempted, 'Failed') && input.onFailure === 'stop') stopped = true
        }

        const counts = countsOf(outcomes)

        const structuredContent: ToolPlanOutcome = {
          type: 'tool_plan_outcome',
          planId,
          state: 'applied',
          calls: outcomes,
          counts
        }

        return {
          outcome: 'completed',
          content: [
            `Applied plan ${planId}: ${countsText(counts)}.${counts.applied === 0 && counts.input_required === 0 ? ' No call reported success.' : ''}`,
            ...notableLines(outcomes),
            ...(counts.not_run > 0
              ? ['Calls marked not run were skipped after a failure; nothing was undone.']
              : []),
            ...inputRequiredLines(outcomes)
          ].join('\n'),
          structuredContent
        }
      })

      return yield* fenced({
        reviewCall,
        execute: run,
        uncertain,
        unavailable: message => refusedByOutage(`the tool ledger is unavailable (${message})`)
      })
    })

  return { scope: store.scope, load, validateSelection, apply, interrupted }
}

/** Per-key previews for host review screens (`previewToolPlan`). */
export const previewToolPlanWith =
  <Context>(resolution: ToolPlanResolution<Context>) =>
  (input: {
    readonly plan: ToolPlan
    readonly keys: ReadonlyArray<string>
  }): Effect.Effect<ReadonlyArray<ToolPlanPreview>, ToolPlanPreviewError> =>
    Effect.gen(function* () {
      const { plan, keys } = input

      if (keys.length > maxToolPlanPreviewKeys)
        return yield* Effect.fail(
          new ToolPlanPreviewError({
            cause: 'page_too_large',
            message: `Preview at most ${maxToolPlanPreviewKeys} keys per call.`
          })
        )

      const problem =
        plan.scope !== resolution.store.scope
          ? 'The plan belongs to another scope.'
          : toolPlanIntegrityProblem(plan)

      if (problem !== undefined)
        return yield* Effect.fail(
          new ToolPlanPreviewError({ cause: 'invalid_plan', message: problem })
        )

      return yield* Effect.forEach(
        keys,
        (key): Effect.Effect<ToolPlanPreview> => {
          const staged = plan.calls.find(call => call.key === key)

          if (staged === undefined)
            return Effect.succeed({
              key,
              status: 'error',
              message: 'Not a staged call of the plan.'
            })

          const registration = resolution.stageable(staged.toolName)

          if (registration === undefined)
            return Effect.succeed({
              key,
              status: 'error',
              toolName: staged.toolName,
              message: `${staged.toolName} can no longer be applied from a plan.`
            })

          const params = staged.params
          const toolName = staged.toolName

          const preview = resolution.changePreview(
            registration,
            ToolCall.make({ id: staged.key, name: toolName, params })
          )

          if (preview === undefined) return Effect.succeed({ key, status: 'ok', toolName, params })

          // A failed preview never hides the call: the entry keeps the staged arguments.
          return preview.pipe(
            Effect.match({
              onFailure: (error): ToolPlanPreview => ({
                key,
                status: 'ok',
                toolName,
                params,
                previewError: { cause: error.cause, message: error.message }
              }),
              onSuccess: (rendered): ToolPlanPreview => ({
                key,
                status: 'ok',
                toolName,
                params,
                preview: rendered
              })
            })
          )
        },
        { concurrency: 4 }
      )
    })

/** One page of a stored plan's previews (`previewStoredToolPlan`): loaded from the resolution's
 * plan store with the review's scope, integrity, and digest checks, reporting the claim state.
 */
export const previewStoredToolPlanWith =
  <Context>(resolution: ToolPlanResolution<Context>) =>
  (input: {
    readonly planId: string
    readonly planDigest: string
    readonly offset?: number
    readonly limit?: number
  }): Effect.Effect<ToolPlanPreviewPage, ToolPlanPreviewError> =>
    Effect.gen(function* () {
      const stored = yield* resolution.store.get(input.planId).pipe(
        Effect.mapError(
          error =>
            new ToolPlanPreviewError({
              cause: 'storage',
              message: `The plan store is unavailable: ${error.message}`
            })
        )
      )

      if (stored === undefined || stored.plan.id !== input.planId)
        return yield* Effect.fail(
          new ToolPlanPreviewError({
            cause: 'not_found',
            message: `Plan ${input.planId} was not found.`
          })
        )

      const plan = stored.plan

      if (plan.digest !== input.planDigest)
        return yield* Effect.fail(
          new ToolPlanPreviewError({
            cause: 'invalid_plan',
            message: `planDigest does not match plan ${input.planId}.`
          })
        )

      const offset = Math.max(0, Math.floor(input.offset ?? 0))

      const limit = Math.min(
        maxToolPlanPreviewKeys,
        positiveInteger(input.limit) ?? maxToolPlanPreviewKeys
      )

      const keys = plan.calls.slice(offset, offset + limit).map(call => call.key)
      const previews = yield* previewToolPlanWith(resolution)({ plan, keys })
      const nextOffset = offset + keys.length

      const page: ToolPlanPreviewPage = {
        planId: plan.id,
        planDigest: plan.digest,
        total: plan.calls.length,
        offset,
        claimed: stored.claimedBy !== undefined,
        previews
      }

      return nextOffset < plan.calls.length ? { ...page, nextOffset } : page
    })
