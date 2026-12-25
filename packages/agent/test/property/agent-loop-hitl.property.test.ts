import { Arbitrary, Effect, Layer, Match, Predicate, Result, Schema, Stream } from 'effect'
import { describe, expect, it } from '@effect/vitest'
import {
  assistantHostToolCalls,
  danglingHostToolCalls,
  repairDanglingHostToolCalls,
  ToolApprovalPolicy,
  ToolApprovalResponse,
  ToolCall,
  ToolDef,
  ToolResult,
  UserMessage,
  type AgentAwaitingInput,
  type AgentEvent,
  type AgentMessage,
  type HitlRequest,
  type ToolResultMessage
} from '@yolk-sdk/agent/protocol'
import { assertCoverage, makeCoverage } from '@yolk-sdk/model-testing/coverage'
import { pickFrom, type DriverFactory, type Model } from '@yolk-sdk/model-testing/model'
import {
  checkModel,
  checkSimulation,
  fixtureCommands,
  modelTrace,
  propertySeeds,
  runModel
} from '@yolk-sdk/model-testing/run'
import {
  ContextTransformer,
  LLMProvider,
  LoopConfig,
  run,
  ToolExecutor,
  type TurnConfig
} from '../../src/loop'
import { FauxExhaustedError } from '../../src/loop/error.ts'
import { LLMDone, LLMToolCall } from '../../src/loop/llm-event.ts'
import { Reply, type FauxResponse } from '../../src/loop/testing'
import {
  executeLedgered,
  makeInMemoryToolLedgerStore,
  resolveToolLedgerOptions,
  type InMemoryToolLedgerStore
} from '../../src/tools/ledger.ts'
import { propertyRuns, propertyTimeout } from './property-options'

/*
 * A model-based test of the agent loop's approvals and re-execution (`run` in `loop/run.ts`), on
 * `@yolk-sdk/model-testing` (`patterns/MODEL_BASED_TESTING.md`). A transcript-mode host drives
 * `run` over a faux provider and a ledgered executor: it stores the transcript, the pause it
 * resumes (`AgentAwaitingInput.requests`) and the answers recorded for the paused batch, and
 * scopes one in-memory tool ledger (`makeInMemoryToolLedgerStore`, through `executeLedgered`) per
 * model step, as the tools README asks ("one turn, plus the model step when a provider can reuse
 * call ids").
 *
 * The model is derived from the promise, not the code: `patterns/AGENT_HITL.md` ("Semantics":
 * approval binds the call on resume, a fresh batch never settles an approval from recorded
 * answers, consumed answers never reach a later model step, a call is settled only by a result in
 * its result window; "UI rules": no new message while blocked), the CHANGELOG entry of #200
 * (`1cc86e7`: in a resume batch an exact-match recorded answer wins, a denial under another
 * approval id of the call denies, an outstanding request stays pending, else the current policy
 * decides), the owner's order of the two (a denial under another approval id wins over an exact
 * approval, #471) and the durable tool ledger's entry (`c248eb0`: a re-executed step never runs a
 * ledgered call twice under the same key).
 *
 * The claims, checked on the code after every step (`breaks` in the observation, which the model
 * always leaves empty) and on the model's own states (its invariant):
 * - `denied-call-executed`: a call denied (by a denial under another approval id of the call, or
 *   else by its first exact-match answer) or closed by a stop never executes.
 * - `fresh-batch-settled-from-answers`: a fresh batch (a new model step) never settles an approval
 *   from recorded answers and never runs a gated call unasked.
 * - `ran-twice-in-scope`: at most one execution per call per ledger scope.
 * - The loop's own re-execution, which the ledger would hide by replaying, counted at the executor
 *   before the ledger: `dispatched-twice-in-delivery` (a call dispatched twice in one delivery)
 *   and `dispatched-before-step` (a delivery that resumes nothing dispatches before its first
 *   model step).
 * - `result-outside-window`: every stored `ToolResult` is in the result window of an assistant
 *   message holding its call.
 * - `one-result-in-window`: every call has at most one result in its result window, and exactly
 *   one unless it belongs to the paused batch.
 * - `awaiting-iff-pending`: a turn ends with `AgentAwaitingInput` if and only if the stored
 *   transcript has a pending call, and it asks only pending calls.
 *
 * Left out: questions, inputs and interactions (their own suites), a crash in the middle of a call
 * (an `Abandoned` ledger entry: the ledger's lease suite), concurrent deliveries (the ledger's
 * claim is one atomic step of the store), a host that resumes without the pause record
 * (documented to run an unanswered request whose tool no longer requires approval), and a change
 * of the tool's execution mode (`background-v1`): the tool stays foreground, so every request id
 * is `approval:<id>`; answers under another approval id are sent as if the mode had changed.

 */

// ---------------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------------

const pick = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000 }))

/**
 * The calls of one model step, from a pool of ids every step reuses; `repeat` calls the ids of the
 * last batch again (`call_0` when there is none), the reuse the fresh-batch rules are about.
 */
const Calls = Schema.Literals(['call_0', 'call_1', 'both', 'repeat'])

/** The calls of the model step after a batch settled within the same turn. */
const Next = Schema.Literals(['none', 'call_0', 'call_1', 'both'])

/**
 * How many times the platform delivers the step: a second delivery after the first one's output
 * was lost (it ran, then the process died before the host recorded it).
 */
const Deliveries = Schema.Literals([1, 2])

/** The owner sends a message: a new turn, whose first model step calls `calls`, then `next`. */
const Step = Schema.TaggedStruct('Step', { calls: Calls, next: Next, deliveries: Deliveries })

/** The host resumes the paused turn with the answers recorded for its batch. */
const Resume = Schema.TaggedStruct('Resume', { next: Next, deliveries: Deliveries })

/**
 * The owner (or a stale client) answers the `pick`-th request of the pause:
 * - `exact`: its request id and call id;
 * - `otherId`: another approval id of the same call (`approval:<id>:background-v1:{}`);
 * - `wrongCall`: its request id under the other call's id;
 * - `stale`: a request the pause no longer asks (an id it does not name).
 */
const Answer = Schema.TaggedStruct('Answer', {
  pick,
  decision: Schema.Literals(['approved', 'denied']),
  form: Schema.Literals(['exact', 'otherId', 'wrongCall', 'stale'])
})

/**
 * The host changes the tool's approval policy between steps: to `to`, or, without it, to the other
 * one (manual ↔ automatic). The generator always sets `to`; the toggle form stays for the committed
 * fixtures (`denialAfterFlip`, the ledger test), which predate it.
 */
const Flip = Schema.TaggedStruct('Flip', {
  to: Schema.optionalKey(Schema.Literals(['manual', 'auto']))
})

/** The owner stops a paused run: the host closes its pending calls and drops the pause. */
const Stop = Schema.TaggedStruct('Stop', {})

const LoopCommand = Schema.Union([Step, Resume, Answer, Flip, Stop])

type LoopCommand = typeof LoopCommand.Type

type CallId = 'call_0' | 'call_1'

type Policy = 'manual' | 'auto'

type Form = (typeof Answer.Type)['form']

const callIds: ReadonlyArray<CallId> = ['call_0', 'call_1']

const callsOf = (calls: typeof Next.Type): ReadonlyArray<CallId> =>
  Match.value(calls).pipe(
    Match.when('none', (): ReadonlyArray<CallId> => []),
    Match.when('both', (): ReadonlyArray<CallId> => callIds),
    Match.orElse((id): ReadonlyArray<CallId> => [id])
  )

/**
 * A step's calls: `repeat` takes the last batch's (the model's batches or the host's transcript).
 */
const stepCalls = (
  calls: typeof Calls.Type,
  last: ReadonlyArray<CallId> | undefined
): ReadonlyArray<CallId> => (calls === 'repeat' ? (last ?? ['call_0']) : callsOf(calls))

const otherCall = (id: CallId): CallId => (id === 'call_0' ? 'call_1' : 'call_0')

// ---------------------------------------------------------------------------------------------
// Responses and observation
// ---------------------------------------------------------------------------------------------

type LoopResponse =
  | { readonly _tag: 'Blocked' }
  | { readonly _tag: 'NoPause' }
  | { readonly _tag: 'Paused'; readonly requests: ReadonlyArray<string> }
  | { readonly _tag: 'Repended'; readonly requests: ReadonlyArray<string> }
  | { readonly _tag: 'PausedOnNextStep'; readonly requests: ReadonlyArray<string> }
  | { readonly _tag: 'Ended' }
  | { readonly _tag: 'NoCandidate' }
  | { readonly _tag: `Recorded${Capitalize<Form>}` }
  | { readonly _tag: 'Flipped'; readonly policy: Policy }
  | { readonly _tag: 'Stopped' }
  | { readonly _tag: 'Idle' }
  | { readonly _tag: 'Unexpected'; readonly message: string }

const recordedTag = (form: Form) =>
  Match.value(form).pipe(
    Match.when('exact', () => 'RecordedExact' as const),
    Match.when('otherId', () => 'RecordedOtherId' as const),
    Match.when('wrongCall', () => 'RecordedWrongCall' as const),
    Match.when('stale', () => 'RecordedStale' as const),
    Match.exhaustive
  )

type ResultKind = 'ran' | 'denied' | 'closed' | 'other'

type BatchView = {
  readonly calls: ReadonlyArray<string>
  readonly results: ReadonlyArray<{ readonly id: string; readonly kind: ResultKind }>
}

type Observation = {
  readonly policy: Policy
  /** The calls the pause asks, or `null` when no turn is paused. */
  readonly paused: ReadonlyArray<string> | null
  /** Every tool batch of the stored transcript: its calls and its result window. */
  readonly batches: ReadonlyArray<BatchView>
  /** Executions per `<ledger scope>:<call id>`, the scope being the batch's step (1-based). */
  readonly executions: ReadonlyArray<readonly [string, number]>
  /** The claims the code broke (see the header); the model's is always empty. */
  readonly breaks: ReadonlyArray<string>
}

// ---------------------------------------------------------------------------------------------
// The model
// ---------------------------------------------------------------------------------------------

/** An answer as the host records it: the wire fields of a `ToolApprovalResponse`. */
type AnswerRecord = {
  readonly requestId: string
  readonly toolCallId: CallId
  readonly decision: 'approved' | 'denied'
  /** How the owner answered (`Answer`'s form); the wire carries only the fields above. */
  readonly form: Form
}

type Batch = {
  readonly calls: ReadonlyArray<CallId>
  readonly results: ReadonlyArray<{
    readonly id: CallId
    readonly kind: 'ran' | 'denied' | 'closed'
  }>
}

type State = {
  readonly policy: Policy
  readonly batches: ReadonlyArray<Batch>
  readonly pause: ReadonlyArray<CallId> | undefined
  /** The answers recorded for the paused batch (cleared when it settles or stops). */
  readonly answers: ReadonlyArray<AnswerRecord>
  /** Every answer ever recorded: a careless host passes them all to each new turn. */
  readonly history: ReadonlyArray<AnswerRecord>
  readonly executions: Readonly<Record<string, number>>
  /** The case the last step reached, for the coverage gate. */
  readonly reached: string
}

const initial: State = {
  policy: 'manual',
  batches: [],
  pause: undefined,
  answers: [],
  history: [],
  executions: {},
  reached: 'idle'
}

const approvalId = (id: CallId) => `approval:${id}`

/** AGENT_HITL: the first exact-match recorded response settles the call. */
const exactAnswer = (answers: ReadonlyArray<AnswerRecord>, id: CallId) =>
  answers.find(answer => answer.requestId === approvalId(id) && answer.toolCallId === id)

/**
 * AGENT_HITL: a denial under another approval id wins; the tool is foreground, so every other id
 * is `approval:<id>:…`.
 */
const otherIdDenial = (answers: ReadonlyArray<AnswerRecord>, id: CallId) =>
  answers.find(
    answer =>
      answer.decision === 'denied' &&
      answer.toolCallId === id &&
      answer.requestId.startsWith(`${approvalId(id)}:`)
  )

/**
 * The decision a resume batch takes for a call from its recorded answers, if any: a denial under
 * another approval id wins over an exact approval (AGENT_HITL, #471), else the first exact match.
 */
const recordedDecision = (answers: ReadonlyArray<AnswerRecord>, id: CallId) =>
  otherIdDenial(answers, id) === undefined ? exactAnswer(answers, id)?.decision : 'denied'

const pendingCalls = (batch: Batch | undefined): ReadonlyArray<CallId> =>
  batch === undefined
    ? []
    : batch.calls.filter(id => !batch.results.some(result => result.id === id))

const executionKey = (scope: number, id: string) => `${scope}:${id}`

/** Runs calls in a batch's ledger scope: a call already recorded there is replayed, not run. */
const executeIn = (
  executions: Readonly<Record<string, number>>,
  scope: number,
  ids: ReadonlyArray<CallId>
) => {
  const counts = { ...executions }

  for (const id of ids) counts[executionKey(scope, id)] ??= 1

  return counts
}

type TurnEnd = {
  readonly state: State
  readonly paused: boolean
  readonly flags: ReadonlyArray<string>
}

/**
 * Fresh batches (new model steps), one per entry of `steps` while batches run: the current policy
 * decides every call, never a recorded answer (`passed`: the answers the turn was given).
 */
const freshSteps = (
  state: State,
  steps: ReadonlyArray<ReadonlyArray<CallId>>,
  passed: ReadonlyArray<AnswerRecord>,
  flags: ReadonlyArray<string>
): TurnEnd => {
  const [calls, ...rest] = steps

  if (calls === undefined || calls.length === 0) return { state, paused: false, flags }

  const scope = state.batches.length + 1
  const approved = calls.some(id => exactAnswer(passed, id)?.decision === 'approved')
  const reused = calls.some(id => state.batches.some(batch => batch.calls.includes(id)))

  // A turn given a denial of one of its call ids (any batch's), which a fresh batch never reads.
  const deniedBefore = calls.some(id =>
    passed.some(answer => answer.toolCallId === id && answer.decision === 'denied')
  )

  if (state.policy === 'manual')
    return {
      state: { ...state, batches: [...state.batches, { calls, results: [] }], pause: calls },
      paused: true,
      flags: [...flags, ...(approved ? ['fresh-asked-despite-approval'] : [])]
    }

  return freshSteps(
    {
      ...state,
      batches: [
        ...state.batches,
        { calls, results: calls.map(id => ({ id, kind: 'ran' as const })) }
      ],
      executions: executeIn(state.executions, scope, calls)
    },
    rest,
    passed,
    [
      ...flags,
      ...(deniedBefore ? ['fresh-ran-despite-denial'] : []),
      ...(reused ? ['fresh-ran-reused-id'] : [])
    ]
  )
}

/** The paused batch resumed (AGENT_HITL "Semantics"; the CHANGELOG entry of #200). */
const resumeBatch = (state: State, next: ReadonlyArray<CallId>): TurnEnd => {
  const batch = state.batches.at(-1)
  const awaiting = state.pause ?? []

  if (batch === undefined) return { state, paused: false, flags: [] }

  const scope = state.batches.length

  const decided = pendingCalls(batch).map(id => {
    const decision = recordedDecision(state.answers, id)

    if (decision !== undefined) return { id, outcome: decision === 'approved' ? 'run' : 'deny' }

    // An outstanding request stays pending whatever the policy is now; else the policy decides.
    if (awaiting.includes(id) || state.policy === 'manual') return { id, outcome: 'ask' }

    return { id, outcome: 'run' }
  })

  const asked = decided.filter(call => call.outcome === 'ask').map(call => call.id)
  const denied = decided.filter(call => call.outcome === 'deny').map(call => call.id)
  const ran = decided.filter(call => call.outcome === 'run').map(call => call.id)

  const answeredOtherwise = (id: CallId, matches: (answer: AnswerRecord) => boolean) =>
    state.answers.some(answer => matches(answer) && answer !== exactAnswer(state.answers, id))

  const flags = [
    ...(state.policy === 'auto' && denied.length > 0 ? ['denied-after-flip'] : []),
    ...(state.policy === 'auto' && asked.length > 0 ? ['kept-pending-after-flip'] : []),
    ...(denied.some(id => otherIdDenial(state.answers, id) !== undefined)
      ? ['other-id-denied']
      : []),
    // A stale answer (one naming a call the pause does not ask) reaches the resumed batch.
    ...(state.answers.some(answer => answer.form === 'stale') ? ['stale-answer-resumed'] : []),
    ...(asked.some(id =>
      answeredOtherwise(
        id,
        answer =>
          answer.toolCallId === id &&
          answer.decision === 'approved' &&
          answer.requestId !== approvalId(id)
      )
    )
      ? ['other-id-approval-ignored']
      : []),
    ...(asked.some(id =>
      state.answers.some(answer => answer.requestId === approvalId(id) && answer.toolCallId !== id)
    )
      ? ['wrong-call-ignored']
      : []),
    ...(asked.length > 0 && ran.length > 0 ? ['approved-sibling-fenced'] : [])
  ]

  // A round's results follow the order of the batch's calls.
  const settled = (ids: ReadonlyArray<CallId>) =>
    batch.calls
      .filter(id => ids.includes(id))
      .map(id => ({ id, kind: ran.includes(id) ? ('ran' as const) : ('denied' as const) }))

  if (asked.length > 0)
    // Denied calls get their results now; approved ones wait for their siblings.
    return {
      state: {
        ...state,
        batches: [
          ...state.batches.slice(0, -1),
          { calls: batch.calls, results: [...batch.results, ...settled(denied)] }
        ],
        pause: asked
      },
      paused: true,
      flags
    }

  const settledState: State = {
    ...state,
    batches: [
      ...state.batches.slice(0, -1),
      { calls: batch.calls, results: [...batch.results, ...settled([...denied, ...ran])] }
    ],
    pause: undefined,
    answers: [],
    executions: executeIn(state.executions, scope, ran)
  }

  // The answers the batch consumed never reach the next model step (its own flag below).
  const after = freshSteps(settledState, [next], [], flags)

  const asksApproved =
    after.paused && next.some(id => exactAnswer(state.answers, id)?.decision === 'approved')

  return {
    ...after,
    flags: [...after.flags, ...(asksApproved ? ['next-step-asked-despite-approval'] : [])]
  }
}

/** The cases a step can reach, most specific first; the coverage gate names each. */
const reachedOrder = [
  'fresh-asked-despite-approval',
  'next-step-asked-despite-approval',
  'fresh-ran-despite-denial',
  'denied-after-flip',
  'kept-pending-after-flip',
  'other-id-denied',
  'other-id-approval-ignored',
  'wrong-call-ignored',
  'approved-sibling-fenced',
  'redelivery-replayed',
  'stopped-closed',
  'stale-answer-resumed',
  'fresh-ran-reused-id'
] as const

const reachedOf = (flags: ReadonlyArray<string>, paused: boolean) =>
  reachedOrder.find(flag => flags.includes(flag)) ?? (paused ? 'paused' : 'idle')

const turnResponse = (end: TurnEnd, resumed: boolean, before: State): LoopResponse => {
  if (!end.paused) return { _tag: 'Ended' }

  const requests = end.state.pause ?? []

  if (!resumed) return { _tag: 'Paused', requests }

  return end.state.batches.length === before.batches.length
    ? { _tag: 'Repended', requests }
    : { _tag: 'PausedOnNextStep', requests }
}

const deliveredFlags = (deliveries: 1 | 2, before: State, after: State) =>
  deliveries === 2 && Object.keys(after.executions).length > Object.keys(before.executions).length
    ? ['redelivery-replayed']
    : []

type Stepped = { readonly state: State; readonly response: LoopResponse }

const advance = (state: State, command: LoopCommand): Stepped =>
  Match.valueTags(command, {
    Step: ({ calls, next, deliveries }): Stepped => {
      // AGENT_HITL "UI rules": no new message while the turn is blocked.
      if (state.pause !== undefined)
        return { state: { ...state, reached: 'blocked' }, response: { _tag: 'Blocked' } }

      const end = freshSteps(
        state,
        [stepCalls(calls, state.batches.at(-1)?.calls), callsOf(next)],
        state.history,
        []
      )

      const flags = [...end.flags, ...deliveredFlags(deliveries, state, end.state)]

      return {
        state: { ...end.state, answers: [], reached: reachedOf(flags, end.paused) },
        response: turnResponse(end, false, state)
      }
    },
    Resume: ({ next, deliveries }): Stepped => {
      if (state.pause === undefined)
        return { state: { ...state, reached: 'idle' }, response: { _tag: 'NoPause' } }

      const end = resumeBatch(state, callsOf(next))
      const flags = [...end.flags, ...deliveredFlags(deliveries, state, end.state)]

      return {
        state: { ...end.state, reached: reachedOf(flags, end.paused) },
        response: turnResponse(end, true, state)
      }
    },
    Answer: ({ pick: index, decision, form }): Stepped => {
      if (state.pause === undefined)
        return { state: { ...state, reached: 'idle' }, response: { _tag: 'NoPause' } }

      const asked = state.pause

      const target =
        form === 'stale'
          ? pickFrom(
              callIds.filter(id => !asked.includes(id)),
              index
            )
          : pickFrom(asked, index)

      if (target === undefined)
        return { state: { ...state, reached: 'paused' }, response: { _tag: 'NoCandidate' } }

      const answer: AnswerRecord = {
        requestId:
          form === 'otherId' ? `${approvalId(target)}:background-v1:{}` : approvalId(target),
        toolCallId: form === 'wrongCall' ? otherCall(target) : target,
        decision,
        form
      }

      return {
        state: {
          ...state,
          answers: [...state.answers, answer],
          history: [...state.history, answer],
          reached: 'paused'
        },
        response: { _tag: recordedTag(form) }
      }
    },
    Flip: ({ to }): Stepped => {
      const policy: Policy = to ?? (state.policy === 'manual' ? 'auto' : 'manual')

      return {
        state: { ...state, policy, reached: state.pause === undefined ? 'idle' : 'paused' },
        response: { _tag: 'Flipped', policy }
      }
    },
    Stop: (): Stepped => {
      const batch = state.batches.at(-1)

      if (state.pause === undefined || batch === undefined)
        return { state: { ...state, reached: 'idle' }, response: { _tag: 'Idle' } }

      const results = [
        ...batch.results,
        ...pendingCalls(batch).map(id => ({ id, kind: 'closed' as const }))
      ]

      return {
        state: {
          ...state,
          batches: [...state.batches.slice(0, -1), { calls: batch.calls, results }],
          pause: undefined,
          answers: [],
          reached: 'stopped-closed'
        },
        response: { _tag: 'Stopped' }
      }
    }
  })

const byKey = (left: readonly [string, number], right: readonly [string, number]) =>
  left[0].localeCompare(right[0])

/** The claims on the model's own states: the model is checked against the promise first. */
const modelInvariant = (state: State): string | undefined => {
  const last = state.batches.at(-1)

  for (const [index, batch] of state.batches.entries()) {
    for (const result of batch.results)
      if (
        result.kind !== 'ran' &&
        Object.hasOwn(state.executions, executionKey(index + 1, result.id))
      )
        return 'denied-call-executed'

    for (const id of batch.calls) {
      const count = batch.results.filter(result => result.id === id).length

      if (count > 1 || (count === 0 && !(batch === last && state.pause !== undefined)))
        return 'one-result-in-window'
    }
  }

  if (Object.values(state.executions).some(count => count > 1)) return 'ran-twice-in-scope'

  const pending = pendingCalls(last)

  if ((state.pause !== undefined) !== pending.length > 0) return 'awaiting-iff-pending'

  if (state.pause?.some(id => !pending.includes(id)) === true) return 'awaiting-iff-pending'

  return undefined
}

const loopModel: Model<State, LoopCommand, LoopResponse, Observation> = {
  initial,
  step: advance,
  observe: state => ({
    policy: state.policy,
    paused: state.pause ?? null,
    batches: state.batches,
    executions: Object.entries(state.executions).sort(byKey),
    breaks: []
  }),
  invariant: modelInvariant,
  label: state => state.reached
}

// ---------------------------------------------------------------------------------------------
// The driver: a transcript-mode host over `run`, a faux provider and a ledgered executor
// ---------------------------------------------------------------------------------------------

const toolDef = (policy: Policy) =>
  policy === 'manual'
    ? ToolDef.make({
        name: 'act',
        description: 'Act.',
        parameters: {},
        approval: ToolApprovalPolicy.make({ mode: 'manual' })
      })
    : ToolDef.make({ name: 'act', description: 'Act.', parameters: {} })

const toolCall = (id: CallId) => ToolCall.make({ id, name: 'act', params: {} })

/** One model step calling `ids`, or the final text when there are none. */
const reply = (ids: ReadonlyArray<CallId>): FauxResponse =>
  ids.length === 0
    ? Reply.text('done')
    : {
        events: [
          ...ids.map(id => LLMToolCall.make({ call: toolCall(id) })),
          LLMDone.make({ stopReason: 'tool_use' })
        ]
      }

const isToolBatch = (message: AgentMessage) =>
  Predicate.isTagged(message, 'Assistant') && assistantHostToolCalls(message).length > 0

const resultKind = (message: ToolResultMessage): ResultKind => {
  const structured = message.structuredContent

  if (
    Predicate.isObject(structured) &&
    Predicate.hasProperty(structured, 'type') &&
    structured.type === 'tool_approval_denied'
  )
    return 'denied'

  if (message.isError !== true && message.content === `ran ${message.toolCallId}`) return 'ran'

  return message.isError === true ? 'closed' : 'other'
}

/** Every tool batch of a transcript with its result window (the consecutive results after it). */
const batchesOf = (messages: ReadonlyArray<AgentMessage>): ReadonlyArray<BatchView> =>
  messages.flatMap((message, index) => {
    if (!Predicate.isTagged(message, 'Assistant')) return []

    const calls = assistantHostToolCalls(message)

    if (calls.length === 0) return []

    const window: Array<ToolResultMessage> = []

    for (const later of messages.slice(index + 1)) {
      if (!Predicate.isTagged(later, 'ToolResult')) break

      window.push(later)
    }

    return [
      {
        calls: calls.map(call => call.id),
        results: window.map(result => ({ id: result.toolCallId, kind: resultKind(result) }))
      }
    ]
  })

const responseOf = (answer: AnswerRecord) =>
  ToolApprovalResponse.make({
    requestId: answer.requestId,
    toolCallId: answer.toolCallId,
    decision: answer.decision,
    source: 'user'
  })

/** Whether the answers deny the call (AGENT_HITL: the first exact match, else any denial). */
const deniedBy = (answers: ReadonlyArray<AnswerRecord>, id: string) =>
  callIds.some(call => call === id && recordedDecision(answers, call) === 'denied')

type Delivery = {
  readonly messages: ReadonlyArray<AgentMessage>
  readonly hitlResponses: ReadonlyArray<ToolApprovalResponse>
  readonly awaitingRequests?: ReadonlyArray<HitlRequest>
  readonly replies: ReadonlyArray<FauxResponse>
  /** The delivery resumes a paused batch (it may dispatch before its first model step). */
  readonly resumes: boolean
}

/** Events after the turn's first model step starts: its fresh batches. */
const freshPart = (events: ReadonlyArray<AgentEvent>) => {
  const first = events.findIndex(event => Predicate.isTagged(event, 'StepStart'))

  return first === -1
    ? { resumed: events, fresh: [] }
    : {
        resumed: events.slice(0, first),
        fresh: events.slice(first)
      }
}

const loopDriver = (options: {
  /** Without it the executor runs every delivery: the suite must then fail. */
  readonly ledgered: boolean
}): DriverFactory<LoopCommand, LoopResponse, Observation, never, never> =>
  Effect.sync(() => {
    let policy: Policy = 'manual'
    let transcript: ReadonlyArray<AgentMessage> = []
    let pause: AgentAwaitingInput | undefined
    let answers: ReadonlyArray<AnswerRecord> = []
    let history: ReadonlyArray<AnswerRecord> = []
    const executions = new Map<string, number>()
    const stores = new Map<number, InMemoryToolLedgerStore>()
    const breaks = new Set<string>()

    const storeFor = (scope: number) => {
      const existing = stores.get(scope)

      if (existing !== undefined) return existing

      const store = makeInMemoryToolLedgerStore({ scope: `turn-${scope}` })

      stores.set(scope, store)

      return store
    }

    /** `fresh-batch-settled-from-answers` and `denied-call-executed`, from a turn's events. */
    const checkEvents = (
      events: ReadonlyArray<AgentEvent>,
      passed: ReadonlyArray<AnswerRecord>
    ) => {
      const { resumed, fresh } = freshPart(events)

      for (const event of fresh)
        if (
          Predicate.isTagged(event, 'ToolApprovalGranted') ||
          Predicate.isTagged(event, 'ToolApprovalDenied') ||
          (policy === 'manual' && Predicate.isTagged(event, 'ToolExecutionStarted'))
        )
          breaks.add('fresh-batch-settled-from-answers')

      for (const event of resumed)
        if (Predicate.isTagged(event, 'ToolExecutionStarted') && deniedBy(passed, event.call.id))
          breaks.add('denied-call-executed')
    }

    /** One delivery of a step: `run` over the scripted replies; its events. */
    const deliver = (delivery: Delivery, passed: ReadonlyArray<AnswerRecord>) =>
      Effect.gen(function* () {
        // A batch's ledger scope is its step: the batches stored before the turn, plus the model
        // steps this delivery has asked so far (a resumed batch runs before any).
        const stored = delivery.messages.filter(isToolBatch).length
        let asked = 0
        let replies = delivery.replies
        const dispatched = new Set<string>()

        const provider = LLMProvider.of({
          stream: () =>
            Stream.suspend(() => {
              const [next, ...rest] = replies

              asked += 1
              replies = rest

              return next === undefined
                ? Stream.fail(new FauxExhaustedError({ message: 'No more replies scripted' }))
                : Stream.fromIterable(next.events)
            })
        })

        const executor = ToolExecutor.of({
          execute: call => {
            const scope = stored + asked
            const key = executionKey(scope, call.id)

            // Counted before the ledger, which replays a second dispatch instead of running it.
            if (dispatched.has(key)) breaks.add('dispatched-twice-in-delivery')

            if (!delivery.resumes && asked === 0) breaks.add('dispatched-before-step')

            dispatched.add(key)

            const effect = Effect.sync(() => {
              executions.set(key, (executions.get(key) ?? 0) + 1)

              return ToolResult.make({ toolCallId: call.id, content: `ran ${call.id}` })
            })

            return options.ledgered
              ? executeLedgered({
                  options: resolveToolLedgerOptions({ store: storeFor(scope) }),
                  call,
                  parentKey: undefined,
                  execute: effect
                })
              : effect
          }
        })

        const layer = Layer.mergeAll(
          Layer.succeed(LLMProvider, provider),
          Layer.succeed(ToolExecutor, executor),
          ContextTransformer.identity,
          LoopConfig.defaultLayer
        )

        const config: TurnConfig = {
          messages: delivery.messages,
          systemPrompt: 'Use tools.',
          tools: [toolDef(policy)],
          hitlResponses: delivery.hitlResponses,
          model: 'faux'
        }

        const outcome = yield* run(
          delivery.awaitingRequests === undefined
            ? config
            : { ...config, awaitingRequests: delivery.awaitingRequests }
        ).pipe(Stream.runCollect, Effect.provide(layer), Effect.result)

        if (Result.isFailure(outcome)) return Result.fail(outcome.failure.message)

        const events: ReadonlyArray<AgentEvent> = Array.from(outcome.success)

        checkEvents(events, passed)

        return Result.succeed(events)
      })

    /** Runs a step's deliveries; the host records only the last one's outcome. */
    const deliverStep = (input: {
      readonly deliveries: 1 | 2
      readonly delivery: Delivery
      readonly passed: ReadonlyArray<AnswerRecord>
      readonly user: ReadonlyArray<AgentMessage>
      readonly resumed: boolean
    }) =>
      Effect.gen(function* () {
        if (input.deliveries === 2) yield* deliver(input.delivery, input.passed)

        const outcome = yield* deliver(input.delivery, input.passed)

        if (Result.isFailure(outcome))
          return { _tag: 'Unexpected', message: outcome.failure } satisfies LoopResponse

        const terminal = outcome.success.at(-1)
        const before = transcript.filter(isToolBatch).length

        if (terminal !== undefined && Predicate.isTagged(terminal, 'AgentAwaitingInput')) {
          transcript = [...transcript, ...input.user, ...terminal.messages]

          const newBatch = transcript.filter(isToolBatch).length > before
          const pending = danglingHostToolCalls(transcript).map(dangling => dangling.call.id)
          const requests = terminal.requests.map(request => request.toolCallId)

          pause = terminal

          // The answers belong to the paused batch: a new batch starts with none.
          if (newBatch) answers = []

          if (pending.length === 0 || requests.some(id => !pending.includes(id)))
            breaks.add('awaiting-iff-pending')

          if (!input.resumed) return { _tag: 'Paused', requests } satisfies LoopResponse

          return newBatch
            ? ({ _tag: 'PausedOnNextStep', requests } satisfies LoopResponse)
            : ({ _tag: 'Repended', requests } satisfies LoopResponse)
        }

        if (terminal !== undefined && Predicate.isTagged(terminal, 'AgentEnd')) {
          transcript = [...transcript, ...input.user, ...terminal.messages]
          pause = undefined
          answers = []

          if (danglingHostToolCalls(transcript).length > 0) breaks.add('awaiting-iff-pending')

          return { _tag: 'Ended' } satisfies LoopResponse
        }

        return {
          _tag: 'Unexpected',
          message: `the turn ended with ${terminal?._tag ?? 'no event'}`
        } satisfies LoopResponse
      })

    /** The transcript and execution claims, after every step. */
    const checkTranscript = () => {
      const batches = batchesOf(transcript)
      const last = batches.at(-1)

      for (const [index, batch] of batches.entries()) {
        for (const result of batch.results)
          if (
            result.kind !== 'ran' &&
            (executions.get(executionKey(index + 1, result.id)) ?? 0) > 0
          )
            breaks.add('denied-call-executed')

        for (const id of batch.calls) {
          const count = batch.results.filter(result => result.id === id).length

          if (count > 1 || (count === 0 && !(batch === last && pause !== undefined)))
            breaks.add('one-result-in-window')
        }
      }

      if ([...executions.values()].some(count => count > 1)) breaks.add('ran-twice-in-scope')

      // Every stored result is in the window of the assistant message holding its call.
      let window: ReadonlyArray<string> | undefined

      for (const message of transcript) {
        if (Predicate.isTagged(message, 'ToolResult')) {
          if (window?.includes(message.toolCallId) !== true) breaks.add('result-outside-window')

          continue
        }

        window = Predicate.isTagged(message, 'Assistant')
          ? assistantHostToolCalls(message).map(call => call.id)
          : undefined
      }

      return batches
    }

    const read = Effect.sync((): Observation => ({
      policy,
      paused: pause?.requests.map(request => request.toolCallId) ?? null,
      batches: checkTranscript(),
      executions: [...executions.entries()].sort(byKey),
      breaks: [...breaks].sort()
    }))

    const sendCommand = (command: LoopCommand): Effect.Effect<LoopResponse> =>
      Match.valueTags(command, {
        Step: ({ calls, next, deliveries }) => {
          if (pause !== undefined) return Effect.succeed<LoopResponse>({ _tag: 'Blocked' })

          const user = [UserMessage.make({ content: 'go' })]

          return deliverStep({
            deliveries,
            delivery: {
              messages: [...transcript, ...user],
              // A careless host: every answer it ever recorded, to a fresh turn.
              hitlResponses: history.map(responseOf),
              replies: [
                reply(
                  stepCalls(
                    calls,
                    batchesOf(transcript)
                      .at(-1)
                      ?.calls.flatMap(id => callIds.filter(known => known === id))
                  )
                ),
                ...(next === 'none' ? [] : [reply(callsOf(next))]),
                reply([])
              ],
              resumes: false
            },
            passed: history,
            user,
            resumed: false
          })
        },
        Resume: ({ next, deliveries }) => {
          if (pause === undefined) return Effect.succeed<LoopResponse>({ _tag: 'NoPause' })

          return deliverStep({
            deliveries,
            delivery: {
              messages: transcript,
              hitlResponses: answers.map(responseOf),
              awaitingRequests: pause.requests,
              replies: [...(next === 'none' ? [] : [reply(callsOf(next))]), reply([])],
              resumes: true
            },
            passed: answers,
            user: [],
            resumed: true
          })
        },
        Answer: ({ pick: index, decision, form }) =>
          Effect.sync((): LoopResponse => {
            if (pause === undefined) return { _tag: 'NoPause' }

            const asked = callIds.filter(id =>
              pause?.requests.some(request => request.toolCallId === id)
            )

            const target =
              form === 'stale'
                ? pickFrom(
                    callIds.filter(id => !asked.includes(id)),
                    index
                  )
                : pickFrom(
                    pause.requests.flatMap(request =>
                      callIds.filter(id => id === request.toolCallId)
                    ),
                    index
                  )

            if (target === undefined) return { _tag: 'NoCandidate' }

            const answer: AnswerRecord = {
              requestId:
                form === 'otherId' ? `approval:${target}:background-v1:{}` : `approval:${target}`,
              toolCallId: form === 'wrongCall' ? otherCall(target) : target,
              decision,
              form
            }

            answers = [...answers, answer]
            history = [...history, answer]

            return { _tag: recordedTag(form) }
          }),
        Flip: ({ to }) =>
          Effect.sync((): LoopResponse => {
            policy = to ?? (policy === 'manual' ? 'auto' : 'manual')

            return { _tag: 'Flipped', policy }
          }),
        Stop: () =>
          Effect.sync((): LoopResponse => {
            if (pause === undefined) return { _tag: 'Idle' }

            transcript = repairDanglingHostToolCalls(transcript)
            pause = undefined
            answers = []

            return { _tag: 'Stopped' }
          })
      })

    // A step that breaks a claim answers `Unexpected` naming it, so the failure names the claim.
    const send = (command: LoopCommand) =>
      Effect.gen(function* () {
        const before = new Set(breaks)
        const response = yield* sendCommand(command)

        checkTranscript()

        const broken = [...breaks].filter(name => !before.has(name))

        return broken.length === 0
          ? response
          : ({
              _tag: 'Unexpected',
              message: `broke ${broken.join(', ')} (answered ${JSON.stringify(response)})`
            } satisfies LoopResponse)
      })

    return { send, read }
  })

// ---------------------------------------------------------------------------------------------
// Generation and the suite
// ---------------------------------------------------------------------------------------------

const Draw = Schema.Struct({
  kind: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000 })),
  calls: Calls,
  next: Next,
  deliveries: Deliveries,
  pick,
  decision: Answer.fields.decision,
  form: Answer.fields.form,
  policy: Schema.Literals(['manual', 'auto'])
})

type Draw = typeof Draw.Type

/**
 * Weighted toward the approval life cycle: a step, exact answers, a resume, with the other answer
 * forms, flips and stops mixed in. `kind` shrinks toward 0, the commonest command.
 */
const weights: ReadonlyArray<readonly [number, (draw: Draw) => LoopCommand]> = [
  [14, draw => Step.make({ calls: draw.calls, next: draw.next, deliveries: draw.deliveries })],
  [8, draw => Step.make({ calls: 'repeat', next: draw.next, deliveries: draw.deliveries })],
  [20, draw => Answer.make({ pick: draw.pick, decision: draw.decision, form: 'exact' })],
  [22, draw => Resume.make({ next: draw.next, deliveries: draw.deliveries })],
  [12, draw => Answer.make({ pick: draw.pick, decision: draw.decision, form: draw.form })],
  [14, draw => Flip.make({ to: draw.policy })],
  [3, () => Stop.make({})]
]

const totalWeight = weights.reduce((total, [weight]) => total + weight, 0)

const commandOf = (draw: Draw): LoopCommand => {
  let rest = draw.kind % totalWeight

  for (const [weight, make] of weights) {
    if (rest < weight) return make(draw)

    rest -= weight
  }

  return Step.make({ calls: draw.calls, next: draw.next, deliveries: draw.deliveries })
}

const commands = Arbitrary.array(Arbitrary.map(Arbitrary.schema(Draw), commandOf), {
  minLength: 1,
  maxLength: 20
})

// A session takes about a millisecond: 500 runs keep the coverage gate met, and `PROPERTY_RUNS`
// is a floor over them (`patterns/MODEL_BASED_TESTING.md`), so a release runs 500 too.
const loopRuns = Math.max(500, propertyRuns)

// Sessions shrink down to one command (`minLength: 1`), and `size: 40` lets them reach
// `maxLength` (20) often: the fresh-batch cases need a pause, its answers, a settle, a policy
// change and a new step in one session, which runs at the default size rarely reach.
const sessionSize = 40

const coverageGate = {
  commands: ['Step', 'Resume', 'Answer', 'Flip', 'Stop'],
  responses: [
    'Step->Paused',
    'Step->Ended',
    'Step->Blocked',
    'Resume->Repended',
    'Resume->PausedOnNextStep',
    'Resume->Ended',
    'Resume->NoPause',
    'Answer->RecordedExact',
    'Answer->RecordedOtherId',
    'Answer->RecordedWrongCall',
    'Answer->RecordedStale',
    'Flip->Flipped',
    'Stop->Stopped'
  ],
  states: [...reachedOrder, 'paused', 'idle', 'blocked']
}

/**
 * The consent bypasses this suite catches on the code before the fixes, shrunk by hand from the
 * generated runs' fixtures and replayed before every generated run (ADR 0016):
 * - `freshStepBypass`, on `26e80034` (`fix/approval-binding` before `7188fdcd`, "close fresh-step
 *   consent bypass") and on `1cc86e7^` (before #200): a later step reuses `call_0`, which the owner
 *   approved in an earlier batch. The fresh batch must ask; the old code settled it from the
 *   recorded approval and ran it unasked (`fresh-batch-settled-from-answers`).
 * - `nextStepBypass`, on `26e80034` and `1cc86e7^`: the same within one turn, the resumed batch's
 *   approval reaching the next model step's reused id.
 * - `denialAfterFlip`, on `1cc86e7^`: the owner denies, the host flips the tool to automatic, the
 *   turn resumes. The denial must win; the old code read the policy first and ran the call
 *   (`denied-call-executed`).
 * - `otherIdDenialWins`, on the code before #472 (#471): an exact approval, then a denial under
 *   another approval id of the same call. The denial must win; the old code took the exact
 *   approval first and ran the call (`denied-call-executed`).
 */
const regressionFixtures = {
  freshStepBypass:
    '[{"_tag":"Step","calls":"call_0","next":"none","deliveries":1},{"_tag":"Answer","pick":0,"decision":"approved","form":"exact"},{"_tag":"Resume","next":"none","deliveries":1},{"_tag":"Step","calls":"call_0","next":"none","deliveries":1}]',
  nextStepBypass:
    '[{"_tag":"Step","calls":"call_0","next":"none","deliveries":1},{"_tag":"Answer","pick":0,"decision":"approved","form":"exact"},{"_tag":"Resume","next":"call_0","deliveries":1}]',
  denialAfterFlip:
    '[{"_tag":"Step","calls":"call_0","next":"none","deliveries":1},{"_tag":"Answer","pick":0,"decision":"denied","form":"exact"},{"_tag":"Flip"},{"_tag":"Resume","next":"none","deliveries":1}]',
  otherIdDenialWins:
    '[{"_tag":"Step","calls":"call_0","next":"none","deliveries":1},{"_tag":"Answer","pick":0,"decision":"approved","form":"exact"},{"_tag":"Answer","pick":0,"decision":"denied","form":"otherId"},{"_tag":"Resume","next":"none","deliveries":1}]'
}

const regressions = Effect.all([
  fixtureCommands(LoopCommand, regressionFixtures.freshStepBypass),
  fixtureCommands(LoopCommand, regressionFixtures.nextStepBypass),
  fixtureCommands(LoopCommand, regressionFixtures.denialAfterFlip),
  fixtureCommands(LoopCommand, regressionFixtures.otherIdDenialWins)
])

describe('the agent loop’s approvals and re-execution (model-based testing)', () => {
  it.effect(
    'the model keeps the claims on its own',
    () =>
      Effect.gen(function* () {
        const coverage = makeCoverage()

        for (const seed of propertySeeds(450)) {
          yield* checkSimulation(loopModel, commands, {
            runs: loopRuns,
            seed,
            size: sessionSize,
            coverage
          })
        }

        yield* assertCoverage(coverage, coverageGate)
      }),
    propertyTimeout(loopRuns)
  )

  it.effect(
    'the loop follows the model over generated sessions',
    () =>
      Effect.gen(function* () {
        const coverage = makeCoverage()

        for (const seed of propertySeeds(450)) {
          yield* checkModel(loopModel, loopDriver({ ledgered: true }), commands, {
            runs: loopRuns,
            seed,
            size: sessionSize,
            regressions: yield* regressions,
            coverage
          })
        }

        yield* assertCoverage(coverage, coverageGate)
      }),
    propertyTimeout(loopRuns)
  )

  it.effect('replays the consent bypasses it found on the code before the fixes', () =>
    Effect.gen(function* () {
      for (const fixture of yield* regressions)
        yield* runModel(loopModel, loopDriver({ ledgered: true }), fixture)
    })
  )

  // #471, fixed in #472: the denial under another approval id wins over the exact approval.
  it.effect('#471: a denial under another approval id beats an exact approval', () =>
    Effect.gen(function* () {
      const otherIdDenialWins = yield* fixtureCommands(
        LoopCommand,
        regressionFixtures.otherIdDenialWins
      )

      const trace = modelTrace(loopModel, otherIdDenialWins)

      expect(trace.steps.at(-1)?.response).toEqual({ _tag: 'Ended' })
      expect(trace.steps.at(-1)?.observation.batches[0]?.results).toEqual([
        { id: 'call_0', kind: 'denied' }
      ])
      expect(trace.steps.at(-1)?.observation.executions).toEqual([])

      yield* runModel(loopModel, loopDriver({ ledgered: true }), otherIdDenialWins)
    })
  )

  it.effect('without the ledger, a redelivered step runs its calls twice', () =>
    Effect.gen(function* () {
      const redelivered = [
        Flip.make({}),
        Step.make({ calls: 'call_0', next: 'none', deliveries: 2 })
      ]

      const failure = yield* runModel(loopModel, loopDriver({ ledgered: false }), redelivered).pipe(
        Effect.flip
      )

      expect(failure.message).toContain('ran-twice-in-scope')
    })
  )
})
