import { Arbitrary, Effect, Equal, Match, Option, Predicate, Struct } from 'effect'
import * as Schema from 'effect/Schema'
import { assert, describe, expect, it } from '@effect/vitest'
import {
  AgentAwaitingInput,
  AgentEnd,
  AgentError,
  AgentStart,
  AssistantAgentMessage,
  AssistantMessageEvent,
  AssistantTextPart,
  HostToolCallPart,
  LLMStreamEnd,
  LLMStreamStart,
  LLMTextDelta,
  QuestionAnswer,
  QuestionAnswered,
  QuestionPrompt,
  QuestionRequest,
  QuestionRequested,
  QuestionResponse,
  ToolCall,
  ToolExecutionCompleted,
  ToolExecutionStarted,
  ToolInputDelta,
  ToolInputEnd,
  ToolInputStart,
  ToolResult,
  ToolResultMessage,
  StepEnd,
  UserMessage,
  UserMessageEvent,
  zeroAgentUsage,
  type AgentEvent,
  type AgentMessage
} from '@yolk-sdk/agent/protocol'
import { agentEventToolCallIds } from '../../src/client/executions.ts'
import { AgentChatAction } from '../../src/chat/chat-actions.ts'
import {
  initialAgentChatState,
  markChatTurnStart,
  reduceAgentChatState,
  stepAgentChatProjectionWith,
  type ChatExecutionOutputRecorder
} from '../../src/chat/chat-core.ts'
import { buildAgentChatMessages, stepToolCallMessage } from '../../src/chat/chat-messages.ts'
import {
  AgentChatExecutionOutput,
  type AgentChatMessage,
  type AgentChatState
} from '../../src/chat/chat-schemas.ts'
import { chatInvariants, editedModelSteps, lostCards, settlesChat } from '../chat-invariants.ts'
import { propertyOptions } from './property-options'

// Step-scoped execution output (`chatExecutionOutput` in `chat-core.ts`) compares only the
// messages after the model step's start. This folds generated sessions (a long history prefix,
// turns whose steps are superseded, reuse call ids, miss their start, pause and resume, with
// regenerate, edit and delete between turns) twice: through the reducer, and with a reference
// recorder that compares the whole chat from index 0, as the projection did before. The ledgers
// (`executions`: `Message`, `ReplacedMessage`, `ToolPart`, `After`, `Until`) must stay equal.
//
// Every step also checks `chatInvariants`, its one-card-per-call check per model step
// (`modelSteps`: each message an event of a model step created, as the plan knows it), so answers
// that poll the same call each keep their card. Generated steps follow the loop's contract
// (`loopStep`: only a turn's last step ends without its tool batch), and include call-only answers
// (`text: false`) and polls (`poll`). One known limit (`knownLimits`), where no event tells the
// projection where a step starts, exempts only the model steps it reaches from the one-card check:
// an untagged retry of a step whose first execution came before any `LLMStreamStart` (nothing names
// the first execution's step, so the retry cannot tell itself from a new step, whose identical
// call, a poll, is a call of its own). A floor test keeps the check reaching every batch position.
// Another limit needs no exclusion, as the check per model step cannot see it: a tool batch
// delivered ahead of the answer of a step whose start the chat missed, after a step whose call
// never ran, updates that earlier step's card. Both are pinned below.
//
// The fold also checks that each model step whose answer placed a call still shows a card holding
// it (`lostCards`): a later step taking over an earlier step's card leaves one card where two are
// due. Steps the projection loses today are exempt from their limit's step on (`lostCardLimits`,
// each pinned or filed); dropping `toolBatch` from `isBatchOnlyMessage` fails it.

/**
 * The whole-chat comparison (the recorder before it was step-scoped), kept as the reference: every
 * message `after` holds that `before` did not is created, and every message of `before` an
 * `AssistantMessage` replaced is recorded with how it was.
 */
const wholeChatExecutionOutput: ChatExecutionOutputRecorder = (
  execution,
  event,
  before,
  after,
  step
) => {
  const known = new Set(before.map(message => message.id))

  const touched = new Set(
    execution.output.flatMap(output =>
      Predicate.isTagged(output, 'ToolPart') ? [output.callId] : []
    )
  )

  const created = after.flatMap(message =>
    known.has(message.id) ? [] : [AgentChatExecutionOutput.Message({ messageId: message.id })]
  )

  const recorded = new Set(
    execution.output.flatMap(output =>
      Predicate.isTagged(output, 'Message')
        ? [output.messageId]
        : Predicate.isTagged(output, 'ReplacedMessage')
          ? [output.prior.id]
          : []
    )
  )

  const current = new Map(after.map(message => [message.id, message]))

  const replaced = Predicate.isTagged(event, 'AssistantMessage')
    ? before.flatMap(prior => {
        const next = current.get(prior.id)

        return next === undefined || next === prior || recorded.has(prior.id)
          ? []
          : [AgentChatExecutionOutput.ReplacedMessage({ prior })]
      })
    : []

  const parts = agentEventToolCallIds(event).flatMap(callId => {
    if (touched.has(callId)) return []

    const prior = stepToolCallMessage(before, callId, step)
    const holder = prior ?? stepToolCallMessage(after, callId, step)

    if (holder === undefined) return []

    const priorPart = Option.fromNullishOr(
      prior?.parts.find(part => Predicate.isTagged(part, 'ToolCall') && part.call.id === callId)
    )

    return [AgentChatExecutionOutput.ToolPart({ callId, messageId: holder.id, prior: priorPart })]
  })

  return [...created, ...replaced, ...parts]
}

/** The reducer's `Event` action with the reference recorder (its projection fields only). */
const referenceReduce = (state: AgentChatState, action: AgentChatAction): AgentChatState => {
  if (!Predicate.isTagged(action, 'Event')) return reduceAgentChatState(state, action)

  const stage = stepAgentChatProjectionWith(
    wholeChatExecutionOutput,
    state,
    action.event,
    action.nowMs === undefined ? {} : { nowMs: action.nowMs }
  )

  return { ...Struct.omit(state, ['executions', 'stepStart']), ...stage.projection }
}

const between = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }))

const StepPlan = Schema.Struct({
  /** The call the step's answer makes; ids come from a small pool, so steps reuse them. */
  call: Schema.Literals(['none', 'call_0', 'call_1']),
  /** Executions of the step: a later one supersedes the one before. */
  attempts: between(1, 3),
  /** Events a superseded execution streamed before the next one started. */
  cut: between(0, 8),
  /** A superseded execution keeps streaming after it (its events are dropped). */
  late: Schema.Boolean,
  /** The first execution's `LLMStreamStart` is missing (a client rebuilt mid-step). */
  missedStart: Schema.Boolean,
  /** The model events carry no `executionId` (a host without execution routing). */
  untagged: Schema.Boolean,
  /** The model streams text and tool input before its answer (else only the answer: JSON). */
  stream: Schema.Boolean,
  /** The answer has text (else it is call-only, as a Gateway model answering in JSON gives it). */
  text: Schema.Boolean,
  /** The call polls: its arguments are the same in every model step of the stream that makes it. */
  poll: Schema.Boolean,
  /**
   * The tool batch: after the answer, before it, before any model output (both out of order, as a
   * redelivery can make them), or none.
   */
  batch: Schema.Literals(['after', 'before', 'first', 'midStream', 'none'])
})

type StepPlan = typeof StepPlan.Type

const TurnPlan = Schema.TaggedStruct('Turn', {
  /** A new `streamId`, or the previous turn's (its steps continue). */
  stream: Schema.Literals(['new', 'same']),
  /** How the turn opens; `resume` answers the pending question, then `AgentStart`. */
  opening: Schema.Literals(['user', 'agentStart', 'resume', 'none']),
  steps: Schema.Array(StepPlan).check(Schema.isMaxLength(3)),
  closing: Schema.Literals(['end', 'pause', 'error', 'none']),
  /** The answer each step's terminal `messages` commit: the first execution's or the last's. */
  committed: Schema.Literals(['first', 'last']),
  /** The turn's events are delivered again after it (seen: skipped by `eventId`). */
  replay: Schema.Boolean
})

const EditPlan = Schema.TaggedStruct('Edit', {
  edit: Schema.Literals(['regenerate', 'edit', 'delete']),
  /** Which message, modulo the chat's (user messages for `edit`). */
  pick: between(0, 1_000)
})

const Script = Schema.Struct({
  /** History exchanges before the session (a question, a call with its result, an answer). */
  prefix: between(0, 40),
  stages: Schema.Array(Schema.Union([TurnPlan, EditPlan])).check(Schema.isMaxLength(6))
})

type Script = typeof Script.Type

/**
 * A step as delivered (`loopStep`), with whether its turn paused on it (its last step).
 */
type DeliveredStep = {
  readonly plan: StepPlan
  readonly paused: boolean
  /**
   * Its turn continues a stream whose last turn ended, with no `AgentStart` (`opening`
   * `none`/`user`).
   */
  readonly unstartedAfterEnd: boolean
  /** Its stream, numbered as `plan` names them (`stream-<n>`). */
  readonly stream: number
}

const deliveredSteps = (script: Script): ReadonlyArray<DeliveredStep> => {
  const steps: Array<DeliveredStep> = []
  // Whether the stream's last turn ended (`AgentEnd`, `AgentError`).
  let ended = false
  let stream = 0

  for (const stage of script.stages) {
    if (!Predicate.isTagged(stage, 'Turn')) continue

    if (stage.stream === 'new') {
      ended = false
      stream += 1
    }

    const unstartedAfterEnd: boolean =
      stage.stream === 'same' && ended && (stage.opening === 'none' || stage.opening === 'user')

    for (const [index, planned] of stage.steps.entries()) {
      const last = index === stage.steps.length - 1

      steps.push({
        plan: loopStep(planned, last),
        paused: last && stage.closing === 'pause',
        unstartedAfterEnd,
        stream
      })
    }

    // A turn that ends ends the stream's last turn; one that starts (`AgentStart`) begins another;
    // one whose start the chat missed stays the ended turn's. A pause with no call ends too.
    const lastCall = stage.steps.at(-1)?.call

    const closes =
      stage.closing === 'end' ||
      stage.closing === 'error' ||
      (stage.closing === 'pause' && (lastCall === undefined || lastCall === 'none'))

    ended = closes || (unstartedAfterEnd && ended)
  }

  return steps
}

/**
 * Known limits the one-card-per-call check (`chatInvariants`, per model step) would report: no
 * event tells the projection where the step starts. Each names the delivered steps it reaches
 * (indices into `deliveredSteps`); the fold exempts only those model steps' messages from that
 * check, and checks every other invariant, and every other step, throughout. The pinned tests below
 * show today's chats.
 *
 * Another limit needs no exclusion, as the check, per model step, cannot see it: a tool batch
 * delivered ahead of the answer of a step whose start the chat missed, after a step whose call
 * never ran, updates that earlier step's open card (pinned below too).
 */
const knownLimits = [
  {
    // The first execution's events carry no `executionId` and come before any `LLMStreamStart`:
    // nothing says which step they answer, so the retry's start cannot tell itself from a new step
    // (whose identical call, a poll, is a call of its own) and starts after them.
    name: 'untagged retry of a step whose first start was missed',
    steps: (steps: ReadonlyArray<DeliveredStep>) =>
      steps.flatMap(({ plan }, index) =>
        plan.untagged && plan.missedStart && plan.attempts > 1 ? [index] : []
      )
  }
] as const

/** The known limit a script reaches (`knownLimits`), with the delivered steps it reaches. */
const knownLimit = (
  script: Script
): { readonly name: string; readonly steps: ReadonlyArray<number> } | undefined => {
  const steps = deliveredSteps(script)

  return knownLimits
    .map(limit => ({ name: limit.name, steps: limit.steps(steps) }))
    .find(limit => limit.steps.length > 0)
}

/** An untagged retry of a step whose first start was missed (`knownLimits`). */
const isUntaggedRetry = ({ plan }: DeliveredStep) =>
  plan.untagged && plan.missedStart && plan.attempts > 1

/** A polling step whose batch comes ahead of its answer. */
const isEarlyPoll = ({ plan }: DeliveredStep) =>
  plan.call !== 'none' && plan.poll && plan.batch !== 'after' && plan.batch !== 'none'

// A tagged model event before the batch replays a missed start. A non-streamed 'before'
// batch can still arrive first; 'midStream' without a delta actually follows the answer.
const unknownAtBatch = ({ plan, unstartedAfterEnd }: DeliveredStep) =>
  unstartedAfterEnd ||
  (plan.missedStart &&
    (plan.attempts === 1 || plan.cut > 0) &&
    (plan.untagged || plan.batch === 'first' || (plan.batch === 'before' && !plan.stream)))

/** An early repeat poll with no known start still looks like an earlier call's replay. */
const isEarlyRepeatPoll = (steps: ReadonlyArray<DeliveredStep>, index: number) => {
  const current = steps[index]

  return (
    current !== undefined &&
    unknownAtBatch(current) &&
    isEarlyPoll(current) &&
    steps
      .slice(0, index)
      .some(
        earlier =>
          earlier.stream === current.stream &&
          earlier.plan.poll &&
          earlier.plan.call === current.plan.call
      )
  )
}

/** A step whose call never ran: no tool batch, or its turn paused on it. */
const isUnfinishedStep = ({ plan, paused }: DeliveredStep) =>
  plan.call !== 'none' && (plan.batch === 'none' || paused)

/**
 * Steps whose card the projection loses today, exempt from the check that each model step's call
 * still shows (`lostCards`), each pinned by a test below. Each names the exempt steps (indices into
 * `deliveredSteps`) and the step from whose steps on they are exempt (`from`).
 */
const lostCardLimits = [
  {
    // Known limit: the tool batch of a step the chat does not know started (its start missed, or
    // dropped in a turn already ended), delivered ahead of its answer, goes to the only step the
    // chat knows, the one before, whose card is still open: it takes over that card, so that
    // step's call shows nowhere. The card is open when its call never ran, when an early repeat
    // poll's start was missed (that batch reads as a replay of the earlier poll's), or when
    // it is an untagged retry whose first start was missed (its second answer's card never runs).
    name: 'early batch of an unknown step after a step left open',
    exempt: (steps: ReadonlyArray<DeliveredStep>) => {
      // A step whose batch went to an earlier step's card is left open in turn.
      const leftOpen = new Set<number>()
      const exempt: Array<{ readonly step: number; readonly from: number }> = []

      const isOpen = (at: number, step: DeliveredStep) =>
        leftOpen.has(at) ||
        isUnfinishedStep(step) ||
        isEarlyRepeatPoll(steps, at) ||
        isUntaggedRetry(step)

      for (const [index, current] of steps.entries()) {
        if (
          !unknownAtBatch(current) ||
          current.plan.call === 'none' ||
          current.plan.batch === 'after' ||
          current.plan.batch === 'none'
        ) {
          continue
        }

        // The steps it can reach: back over steps the chat never saw start, to the last it saw.
        for (let at = index - 1; at >= 0; at -= 1) {
          const earlier = steps[at]

          if (earlier === undefined) break

          if (isOpen(at, earlier)) {
            exempt.push({ step: at, from: index })
            leftOpen.add(index)
          }

          if (!(earlier.plan.untagged && earlier.plan.missedStart)) break
        }
      }

      return exempt
    }
  },
  {
    // Known limit (README, "Until a start is seen"): an untagged step whose start the chat never
    // saw has no step of its own, so its events act on the last message holding its call id or
    // open for a call, any earlier step's (and its answer replaces that message). Exempt from its
    // first event on: it, and each earlier step making a call with its id or left open.
    name: 'an untagged step whose start the chat never saw',
    exempt: (steps: ReadonlyArray<DeliveredStep>) =>
      steps.flatMap((current, index) =>
        current.plan.untagged && current.plan.missedStart && current.plan.call !== 'none'
          ? steps
              .slice(0, index + 1)
              .flatMap((earlier, step) =>
                step === index ||
                earlier.plan.call === current.plan.call ||
                isUnfinishedStep(earlier) ||
                isEarlyRepeatPoll(steps, step)
                  ? [{ step, from: index }]
                  : []
              )
          : []
      )
  },
  {
    // Known limit: a turn on a stream whose last turn ended, whose `AgentStart` the chat missed, is
    // the ended turn's to the projection: its model events are dropped as stale, and its host
    // events (batch, requests) act on the ended turn's steps, taking over a card open or holding
    // its call id. Exempt from its first event on: those earlier steps.
    name: 'a turn whose start the chat missed after an ended turn on its stream',
    exempt: (steps: ReadonlyArray<DeliveredStep>) =>
      steps.flatMap((current, index) =>
        current.unstartedAfterEnd && current.plan.call !== 'none'
          ? steps
              .slice(0, index)
              .flatMap((earlier, step) =>
                earlier.plan.call === current.plan.call ||
                isUnfinishedStep(earlier) ||
                isEarlyRepeatPoll(steps, step)
                  ? [{ step, from: index }]
                  : []
              )
          : []
      )
  }
] as const

/**
 * A planned step, with `ordinal`: the index (in `deliveredSteps`) of the last step started when it
 * comes (`-1`: none yet), and `replay` on a turn's events delivered again. A model step's events
 * and its tool batch's also name their model step (`modelStep`, `<streamId>:<step>`); other events
 * none.
 */
type Planned = { readonly ordinal: number; readonly replay?: true } & (
  | { readonly _tag: 'Event'; readonly event: AgentEvent; readonly modelStep?: string }
  | {
      readonly _tag: 'Edit'
      readonly edit: 'regenerate' | 'edit' | 'delete'
      readonly pick: number
    }
)

const history = (exchanges: number): ReadonlyArray<AgentMessage> =>
  Array.from({ length: exchanges }, (_, exchange) => {
    // History calls use the live pool's ids: later steps reuse them.
    const call = ToolCall.make({ id: `call_${exchange % 2}`, name: 'search', params: { exchange } })

    return [
      UserMessage.make({ content: `question ${exchange}` }),
      AssistantAgentMessage.make({
        parts: [AssistantTextPart.make({ content: 'looking' }), HostToolCallPart.make({ call })]
      }),
      ToolResultMessage.make({ toolCallId: call.id, content: 'found' }),
      AssistantAgentMessage.make({ parts: [AssistantTextPart.make({ content: 'answer' })] })
    ]
  }).flat()

const startState = (exchanges: number): AgentChatState =>
  markChatTurnStart({
    ...initialAgentChatState,
    chatMessages: buildAgentChatMessages({
      messages: history(exchanges),
      userDraft: '',
      assistantDraft: '',
      reasoningDraft: '',
      toolRuns: [],
      error: null
    })
  })

/** The events and edits a script delivers, in order. */
const plan = (script: Script): ReadonlyArray<Planned> => {
  const planned: Array<Planned> = []
  let sequence = 0
  let streams = 0
  let streamId = 'stream-0'
  let step = 0
  let pending: QuestionRequest | undefined
  let ordinal = -1

  const eventId = () => {
    sequence += 1

    return `event-${sequence}`
  }

  const push = (event: AgentEvent, modelStep?: string) =>
    planned.push(
      modelStep === undefined
        ? { _tag: 'Event', event, ordinal }
        : { _tag: 'Event', event, ordinal, modelStep }
    )

  for (const stage of script.stages) {
    if (Predicate.isTagged(stage, 'Edit')) {
      planned.push({ _tag: 'Edit', edit: stage.edit, pick: stage.pick, ordinal })

      continue
    }

    const turnStart = planned.length

    if (stage.stream === 'new') {
      streams += 1
      streamId = `stream-${streams}`
      step = 0
    }

    const host = () => ({ eventId: eventId(), streamId })

    Match.value(stage.opening).pipe(
      Match.when('user', () =>
        push(
          UserMessageEvent.make({
            ...host(),
            message: UserMessage.make({ content: `ask ${sequence}` })
          })
        )
      ),
      Match.when('agentStart', () => push(AgentStart.make(host()))),
      Match.when('resume', () => {
        push(AgentStart.make(host()))

        if (pending !== undefined) {
          push(
            QuestionAnswered.make({
              ...host(),
              response: QuestionResponse.make({
                requestId: pending.requestId,
                toolCallId: pending.toolCallId,
                outcome: 'answered',
                source: 'user',
                answers: [QuestionAnswer.make({ questionId: 'choice', customAnswer: 'yes' })]
              })
            })
          )
        }
      }),
      Match.when('none', () => undefined),
      Match.exhaustive
    )

    pending = undefined

    const answers: Array<{
      readonly first: AssistantAgentMessage
      readonly last: AssistantAgentMessage
      /** The step's tool result, when its batch ran: terminal messages carry it (`run.ts`). */
      readonly result: ToolResultMessage | undefined
    }> = []

    let lastCall: ToolCall | undefined

    for (const [index, planned] of stage.steps.entries()) {
      step += 1
      ordinal += 1

      const stepPlan = loopStep(planned, index === stage.steps.length - 1)
      const result = modelStep(stepPlan, streamId, step, eventId)

      for (const event of result.events) push(event, `${streamId}:${step}`)

      const [first] = result.answers
      assert(first !== undefined, 'every model step answers')

      answers.push({
        first,
        last: result.answers.at(-1) ?? first,
        result:
          result.call === undefined || stepPlan.batch === 'none'
            ? undefined
            : ToolResultMessage.make({ toolCallId: result.call.id, content: `result ${step}` })
      })
      lastCall = result.call
    }

    // A turn's committed messages: each step's answer, then its tool result (as the loop's
    // `createdMessages` are), so appended turn messages pair results with their calls.
    const committed = answers.flatMap(answer => [
      stage.committed === 'first' ? answer.first : answer.last,
      ...(answer.result === undefined ? [] : [answer.result])
    ])

    Match.value(stage.closing).pipe(
      Match.when('end', () =>
        push(AgentEnd.make({ ...host(), messages: committed, steps: step, usage: zeroAgentUsage }))
      ),
      Match.when('pause', () => {
        if (lastCall === undefined) {
          push(
            AgentEnd.make({ ...host(), messages: committed, steps: step, usage: zeroAgentUsage })
          )

          return
        }

        const request = QuestionRequest.make({
          requestId: `question:${lastCall.id}:${sequence}`,
          toolCallId: lastCall.id,
          call: lastCall,
          questions: [QuestionPrompt.make({ id: 'choice', prompt: 'Go on?' })]
        })

        push(QuestionRequested.make({ ...host(), request }))

        push(
          AgentAwaitingInput.make({
            ...host(),
            requests: [request],
            messages: committed,
            steps: step,
            usage: zeroAgentUsage
          })
        )

        pending = request
      }),
      Match.when('error', () =>
        push(
          AgentError.make({ ...host(), code: 'provider_error', message: 'boom', retryable: true })
        )
      ),
      Match.when('none', () => undefined),
      Match.exhaustive
    )

    // A replay comes after the turn's steps: its steps count from the last of them.
    if (stage.replay) {
      planned.push(
        ...planned
          .slice(turnStart)
          .map(replayed => ({ ...replayed, ordinal, replay: true as const }))
      )
    }
  }

  return planned
}

/**
 * A step as the loop runs it: a step whose answer makes a call runs its tool batch or pauses the
 * turn before the next step starts (`makeAfterLlmStream` in `loop/run.ts`), so only a turn's last
 * step can end without one (a pause, an error, or a stream cut short).
 */
const loopStep = (stepPlan: StepPlan, last: boolean): StepPlan =>
  !last && stepPlan.call !== 'none' && stepPlan.batch === 'none'
    ? { ...stepPlan, batch: 'after' }
    : stepPlan

/** One model step: its executions' events (superseded ones cut short), then its tool batch. */
const modelStep = (stepPlan: StepPlan, streamId: string, step: number, eventId: () => string) => {
  const call =
    stepPlan.call === 'none'
      ? undefined
      : ToolCall.make({
          id: stepPlan.call,
          name: 'search',
          params: stepPlan.poll ? { streamId } : { streamId, step }
        })

  const executionEvents = (attempt: number) => {
    const executionId = `${streamId}:${step}:${attempt}`

    const ids = () =>
      stepPlan.untagged
        ? { eventId: eventId(), streamId }
        : { eventId: eventId(), streamId, executionId, executionStep: step }

    const answer = AssistantAgentMessage.make({
      parts: [
        ...(stepPlan.text || call === undefined
          ? [AssistantTextPart.make({ content: `answer ${step}.${attempt}` })]
          : []),
        ...(call === undefined ? [] : [HostToolCallPart.make({ call })])
      ]
    })

    const started =
      attempt === 1 && stepPlan.missedStart ? [] : [LLMStreamStart.make({ ...ids(), step })]

    const streamed: ReadonlyArray<AgentEvent> = !stepPlan.stream
      ? []
      : [
          ...(stepPlan.text || call === undefined
            ? [
                LLMTextDelta.make({ ...ids(), text: `answer ${step}.` }),
                LLMTextDelta.make({ ...ids(), text: `${attempt}` })
              ]
            : []),
          ...(call === undefined
            ? []
            : [
                ToolInputStart.make({ ...ids(), id: call.id, name: call.name }),
                ToolInputDelta.make({ ...ids(), id: call.id, delta: '{}' }),
                ToolInputEnd.make({ ...ids(), call })
              ])
        ]

    const events: ReadonlyArray<AgentEvent> = [
      ...started,
      ...streamed,
      AssistantMessageEvent.make({ ...ids(), message: answer }),
      LLMStreamEnd.make({ ...ids(), step }),
      StepEnd.make({ ...ids(), step, reason: call === undefined ? 'stop' : 'tool_use' })
    ]

    return { events, answer }
  }

  const executions = Array.from({ length: stepPlan.attempts }, (_, index) =>
    executionEvents(index + 1)
  )

  // A superseded execution streams `cut` events before the next one starts; the rest come late
  // (after the step's last execution) or never.
  const model = executions.flatMap((execution, index) =>
    index === executions.length - 1 ? execution.events : execution.events.slice(0, stepPlan.cut)
  )

  const late = stepPlan.late
    ? executions.slice(0, -1).flatMap(execution => execution.events.slice(stepPlan.cut))
    : []

  const batch =
    call === undefined
      ? []
      : [
          ToolExecutionStarted.make({ eventId: eventId(), streamId, call }),
          ToolExecutionCompleted.make({
            eventId: eventId(),
            streamId,
            call,
            result: ToolResult.make({ toolCallId: call.id, content: `result ${step}` })
          })
        ]

  // A batch before the answer arrives after the step's tool input; one first, after the step's
  // first start (or at once, when it was missed).
  const at = Match.value(stepPlan.batch).pipe(
    Match.when('before', () =>
      model.findIndex(event => Predicate.isTagged(event, 'AssistantMessage'))
    ),
    Match.when('first', () => (Predicate.isTagged(model[0], 'LLMStreamStart') ? 1 : 0)),
    // Into the streaming draft: after the first text delta, before the tool input (#449).
    Match.when('midStream', () => {
      const delta = model.findIndex(event => Predicate.isTagged(event, 'LLMTextDelta'))

      return delta === -1 ? -1 : delta + 1
    }),
    Match.orElse(() => -1)
  )

  const events =
    stepPlan.batch === 'none'
      ? [...model, ...late]
      : at === -1
        ? [...model, ...late, ...batch]
        : [...model.slice(0, at), ...batch, ...model.slice(at), ...late]

  return { events, call, answers: executions.map(execution => execution.answer) }
}

/** The edit action a planned edit names in the chat, if the chat has such a message. */
const editAction = (
  messages: ReadonlyArray<AgentChatMessage>,
  edit: 'regenerate' | 'edit' | 'delete',
  pick: number
): AgentChatAction | undefined => {
  const candidates =
    edit === 'edit' ? messages.filter(message => message.role === 'user') : messages

  const target = candidates[pick % Math.max(candidates.length, 1)]

  if (target === undefined) return undefined

  return Match.value(edit).pipe(
    Match.when('regenerate', () => AgentChatAction.RegenerateFrom({ messageId: target.id })),
    Match.when('edit', () =>
      AgentChatAction.EditUserMessage({ messageId: target.id, content: `edited ${pick}` })
    ),
    Match.when('delete', () => AgentChatAction.DeleteRound({ messageId: target.id })),
    Match.exhaustive
  )
}

type Folded = {
  readonly production: AgentChatState
  readonly reference: AgentChatState
  /** Output tags the production ledger recorded at some step. */
  readonly tags: ReadonlySet<string>
  /** The known limit the script reaches, if any (`knownLimit`). */
  readonly limit: { readonly name: string; readonly steps: ReadonlyArray<number> } | undefined
  /** The model steps it exempts from the one-card check. */
  readonly exempt: ReadonlySet<string>
  /** The model step of each delivered step (`deliveredSteps` index). */
  readonly stepKeys: ReadonlyMap<number, string>
}

const outputTags = (state: AgentChatState) =>
  (state.executions ?? []).flatMap(turn =>
    turn.executions.flatMap(execution => execution.output.map(output => output._tag))
  )

/** Folds a script both ways, checking the ledgers agree after every step. */
const foldBoth = (script: Script): Folded => {
  const limit = knownLimit(script)
  const planned = plan(script)
  const start = startState(script.prefix)

  // The model step of each delivered step (`deliveredSteps` index), from the turn's own events
  // (a replay's steps carry the last step's ordinal).
  const stepKeys = new Map(
    planned.flatMap(stage =>
      Predicate.isTagged(stage, 'Event') && stage.modelStep !== undefined && stage.replay !== true
        ? [[stage.ordinal, stage.modelStep] as const]
        : []
    )
  )

  const keysOf = (steps: ReadonlyArray<number>) =>
    new Set(steps.flatMap(index => Option.toArray(Option.fromNullishOr(stepKeys.get(index)))))

  // The model steps a known limit reaches, exempt from the one-card check (`knownLimits`).
  const exempt = keysOf(limit?.steps ?? [])

  // The model steps whose card the projection loses today, exempt from `lostCards` from the
  // step their limit starts at on.
  const delivered = deliveredSteps(script)

  const lostExempt = lostCardLimits.flatMap(lost =>
    lost
      .exempt(delivered)
      .flatMap(({ step, from }) =>
        Option.toArray(Option.fromNullishOr(stepKeys.get(step))).map(key => ({ key, from }))
      )
  )

  const isLostExempt = (key: string, ordinal: number) =>
    lostExempt.some(exempt => exempt.key === key && ordinal >= exempt.from)

  // The calls each live model step's answer placed, and the round it answers.
  const placed = new Map<string, ReadonlyArray<ToolCall>>()
  // Keep the call identities of exempt polls too, so another poll completing the same call
  // cannot make a stuck-card assertion about an exempt step.
  const observed = new Map<string, ReadonlyArray<ToolCall>>()
  const userRounds = new Map<string, string>()
  const executions = new Set<string>()

  // The calls each live model step's tool batch completed, for the settle check below, and the
  // steps exempt from it: a repeat poll with no start (`isEarlyRepeatPoll`), the one-card known
  // limit's (`exempt`: its second answer holds the call again, which the batch never sees), and
  // the lost-card limits' (`lostCardLimits`).
  const completed = new Map<string, ReadonlyArray<ToolCall>>()

  const stuckExempt = keysOf([
    ...delivered.flatMap((_, index) => (isEarlyRepeatPoll(delivered, index) ? [index] : [])),
    // The accepted limits' steps: each step a lost-card limit reaches, and the one reaching it
    // (its batch or answer went to the earlier step, so its own card waits for nothing).
    ...lostCardLimits.flatMap(lost =>
      lost.exempt(delivered).flatMap(({ step, from }) => [step, from])
    )
  ])

  // The model step of each chat message an event of a known model step created.
  const modelSteps = new Map<string, string>()
  let production = start
  let reference = start
  const tags = new Set<string>()

  for (const stage of planned) {
    const action = Predicate.isTagged(stage, 'Event')
      ? AgentChatAction.Event({ event: stage.event, nowMs: 1 })
      : editAction(production.chatMessages, stage.edit, stage.pick)

    if (action === undefined) continue

    // Whether this step settles the chat (a terminal event the fold applies), read before it.
    const settled = Predicate.isTagged(stage, 'Event') && settlesChat(production, stage.event)

    const prior = production.chatMessages
    const before = new Set(prior.map(message => message.id))

    production = reduceAgentChatState(production, action)
    reference = referenceReduce(reference, action)

    for (const message of production.chatMessages) {
      if (before.has(message.id)) continue

      if (Predicate.isTagged(stage, 'Event') && stage.modelStep !== undefined) {
        modelSteps.set(message.id, stage.modelStep)
      } else {
        modelSteps.delete(message.id)
      }
    }

    // An execution of the step starting (its `LLMStreamStart`, or the first event of one the chat
    // never saw start) removes another execution's answer until it places its own.
    if (Predicate.isTagged(stage, 'Event') && stage.modelStep !== undefined) {
      const executionId = 'executionId' in stage.event ? stage.event.executionId : undefined
      const fresh = executionId !== undefined && !executions.has(executionId)

      if (executionId !== undefined) executions.add(executionId)

      if (fresh || Predicate.isTagged(stage.event, 'LLMStreamStart')) placed.delete(stage.modelStep)
    }

    // Only answers that changed a message count. Stale turns are deliberately dropped; this
    // check cannot distinguish them from a live answer silently dropped before placement.
    if (
      Predicate.isTagged(stage, 'Event') &&
      stage.modelStep !== undefined &&
      Predicate.isTagged(stage.event, 'AssistantMessage') &&
      production.chatMessages !== prior
    ) {
      const step = stage.modelStep

      const calls = stage.event.message.parts.flatMap(part =>
        Predicate.isTagged(part, 'HostToolCall') ? [part.call] : []
      )

      const known = placed.get(step) ?? []
      observed.set(step, calls)

      placed.set(step, [
        ...known,
        ...calls.filter(call => !known.some(other => Equal.equals(other, call)))
      ])

      const answering = production.chatMessages.find(message => modelSteps.get(message.id) === step)

      userRounds.set(step, answering?.roundId ?? production.chatMessages.at(-1)?.roundId ?? '')
    }

    if (
      Predicate.isTagged(stage, 'Event') &&
      stage.modelStep !== undefined &&
      Predicate.isTagged(stage.event, 'ToolExecutionCompleted')
    ) {
      completed.set(stage.modelStep, [...(completed.get(stage.modelStep) ?? []), stage.event.call])
    }

    if (Predicate.isTagged(stage, 'Edit')) {
      for (const step of editedModelSteps(
        prior,
        production.chatMessages,
        modelSteps,
        userRounds,
        placed
      )) {
        placed.delete(step)
        observed.delete(step)
        completed.delete(step)
        userRounds.delete(step)
      }
    }

    expect(production.executions).toEqual(reference.executions)
    expect(production.chatMessages).toEqual(reference.chatMessages)
    expect(production.stepStart).toEqual(reference.stepStart)

    // Released turns (ended or retired) hold no output and no calls: per-event work skips them.
    for (const turn of production.executions ?? []) {
      if (turn.ended || turn.retired) {
        for (const execution of turn.executions) {
          expect(execution.output).toEqual([])
          expect(execution.calls).toEqual([])
          expect(execution.status).not.toBe('Live')
        }
      }
    }

    chatInvariants(production, {
      settled,
      modelSteps: new Map([...modelSteps].filter(([, step]) => !exempt.has(step)))
    })

    for (const step of placed.keys()) {
      if (isLostExempt(step, stage.ordinal)) placed.delete(step)
    }

    expect(
      lostCards(production.chatMessages, placed),
      'each model step that placed a call still shows a card holding it'
    ).toEqual([])

    // Settled, a model step whose batch completed a call shows no `Called` card for it.
    if (settled) {
      // Check even unmapped and taken-over cards. A call shared by multiple polls can only be
      // attributed by message when some of those polls are unfinished or exempt.
      const checked = (step: string) => !stuckExempt.has(step) && !exempt.has(step)
      const finished = [...completed].flatMap(([step, calls]) => (checked(step) ? calls : []))

      const ambiguous = [...observed].flatMap(([step, calls]) =>
        !checked(step) || !completed.has(step) ? calls : []
      )

      const stuck = production.chatMessages.flatMap(message => {
        const step = modelSteps.get(message.id)

        const calls = step === undefined || !checked(step) ? [] : (completed.get(step) ?? [])

        return message.parts.flatMap(part =>
          Predicate.isTagged(part, 'ToolCall') &&
          Predicate.isTagged(part.state, 'Called') &&
          (calls.some(call => Equal.equals(call, part.call)) ||
            (finished.some(call => Equal.equals(call, part.call)) &&
              !ambiguous.some(call => Equal.equals(call, part.call))))
            ? [`${message.id}/${part.id}`]
            : []
        )
      })

      expect(stuck, "a model step's completed call shows no Called card").toEqual([])
    }

    for (const tag of outputTags(production)) tags.add(tag)
  }

  return { production, reference, tags, limit, exempt, stepKeys }
}

const step = (overrides: Partial<StepPlan> = {}): StepPlan => ({
  call: 'call_0',
  attempts: 1,
  cut: 0,
  late: false,
  missedStart: false,
  untagged: false,
  stream: true,
  text: true,
  poll: false,
  batch: 'after',
  ...overrides
})

const turn = (
  overrides: Partial<Omit<typeof TurnPlan.Type, '_tag'>> = {}
): Script['stages'][number] => ({
  _tag: 'Turn',
  stream: 'new',
  opening: 'user',
  steps: [],
  closing: 'end',
  committed: 'first',
  replay: false,
  ...overrides
})

/** The step a generated call names (`?`: a poll, which names none). */
const callStep = (call: ToolCall) =>
  Predicate.hasProperty(call.params, 'step') ? String(call.params.step) : '?'

/** The chat's tool cards past their input: call id, state, and the step its call names. */
const cards = (state: AgentChatState) =>
  state.chatMessages.flatMap(message =>
    message.parts.flatMap(part =>
      Predicate.isTagged(part, 'ToolCall') && !Predicate.isTagged(part.state, 'InputStreaming')
        ? [`${part.call.id} ${part.state._tag} step ${callStep(part.call)}`]
        : []
    )
  )

describe('step-scoped execution output', () => {
  it.prop(
    'records what the whole-chat comparison records',
    [Arbitrary.schema(Script)],
    ([script]) => {
      foldBoth(script)
    },
    propertyOptions
  )

  // The known limit exempts only the model steps it reaches, so the one-card check still runs on
  // nearly every step, in each batch position that reaches the same call late, polls among them
  // (#456 re-review). The share exempt is measured on this seed (see the PR); the floors fail when
  // a generator or limit change stops the check from reaching a position.
  it.effect(
    'checks one card per call in every batch position beside the known limit',
    () =>
      Effect.gen(function* () {
        const scripts = yield* Arbitrary.sampleEffect(Arbitrary.schema(Script), {
          count: 600,
          seed: 456
        })

        const checked = new Map<string, number>()
        const lostChecked = new Map<string, number>()
        let calls = 0
        let exempt = 0
        let lostExempt = 0

        for (const script of scripts) {
          const folded = foldBoth(script)
          const steps = deliveredSteps(script)

          const lost = new Set(
            lostCardLimits.flatMap(limit => limit.exempt(steps).map(({ step }) => step))
          )

          for (const [index, delivered] of steps.entries()) {
            if (delivered.plan.call === 'none') continue

            calls += 1

            if (lost.has(index)) {
              lostExempt += 1
            } else {
              const position = delivered.plan.batch

              lostChecked.set(position, (lostChecked.get(position) ?? 0) + 1)
            }

            const stepKey = folded.stepKeys.get(index)

            if (stepKey === undefined || folded.exempt.has(stepKey)) {
              exempt += 1

              continue
            }

            const key = `${delivered.plan.batch}${delivered.plan.poll ? ' poll' : ''}`

            checked.set(key, (checked.get(key) ?? 0) + 1)
          }
        }

        // Bound both exemptions independently of the per-position coverage below. `chat-fold`'s
        // tagged sessions check lost cards with no exemption.
        expect(exempt / calls).toBeLessThan(0.2)
        expect(lostExempt / calls).toBeLessThan(0.65)

        for (const batch of ['after', 'before', 'first', 'midStream', 'none']) {
          expect(
            lostChecked.get(batch) ?? 0,
            `steps checked for lost cards, batch ${batch}`
          ).toBeGreaterThanOrEqual(25)

          expect(checked.get(batch) ?? 0, `steps checked with batch ${batch}`).toBeGreaterThan(25)
          expect(
            checked.get(`${batch} poll`) ?? 0,
            `polls checked, batch ${batch}`
          ).toBeGreaterThan(25)
        }
      }),
    // 600 folds, each against the whole-chat reference: seconds, not the default 5.
    30_000
  )

  // Shrunk counterexamples of the streaming check (#449): an untagged, start-missed execution's
  // tool input reached a finished call of its id and moved it back to input streaming.
  it('keeps a call the tool batch finished before the model streamed it (#449)', () => {
    foldBoth({
      prefix: 0,
      stages: [
        {
          _tag: 'Turn',
          stream: 'new',
          opening: 'agentStart',
          steps: [step({ attempts: 2, cut: 3, missedStart: true, untagged: true, batch: 'first' })],
          closing: 'pause',
          committed: 'first',
          replay: false
        }
      ]
    })
  })

  it("keeps an earlier turn's finished call a resumed turn's first model events reuse (#449)", () => {
    foldBoth({
      prefix: 1,
      stages: [
        {
          _tag: 'Turn',
          stream: 'same',
          opening: 'resume',
          steps: [step({ attempts: 2, cut: 3, missedStart: true, untagged: true, batch: 'none' })],
          closing: 'error',
          committed: 'last',
          replay: false
        }
      ]
    })
  })

  // Shrunk counterexamples of the one-card-per-call check (#449 review, #456), one per fix.
  it('rolls a superseded execution back to one part per call beside its batch (#456)', () => {
    const { production } = foldBoth({
      prefix: 0,
      stages: [
        turn({ steps: [step({ attempts: 2, cut: 4, batch: 'midStream' })], closing: 'error' })
      ]
    })

    expect(cards(production)).toEqual(['call_0 Completed step 1'])
  })

  it('shows a call once when an untagged execution streams it again late (#456)', () => {
    const { production } = foldBoth({
      prefix: 0,
      stages: [
        turn({
          steps: [step({ attempts: 2, late: true, untagged: true, batch: 'none' })],
          closing: 'none'
        })
      ]
    })

    expect(cards(production)).toEqual(['call_0 Called step 1'])
  })

  it("keeps a batch's result an answer took over when a retry removes that answer (#456)", () => {
    const { production } = foldBoth({
      prefix: 0,
      stages: [
        turn({
          opening: 'agentStart',
          steps: [
            step({ call: 'call_1', attempts: 3, cut: 7, batch: 'midStream' }),
            step({ call: 'call_1', missedStart: true, stream: false, batch: 'before' })
          ],
          closing: 'error'
        })
      ]
    })

    expect(cards(production)).toEqual(['call_1 Completed step 1', 'call_1 Completed step 2'])
  })

  it('starts a missed-start step before the tool batch delivered ahead of its answer (#456)', () => {
    const { production } = foldBoth({
      prefix: 0,
      stages: [turn({ steps: [step({ missedStart: true, stream: false, batch: 'first' })] })]
    })

    expect(cards(production)).toEqual(['call_0 Completed step 1'])
  })

  it("keeps a finished call when a later step's batch reuses its id (#456)", () => {
    const { production } = foldBoth({
      prefix: 0,
      stages: [
        turn({
          steps: [
            step({ call: 'call_1', stream: false, batch: 'first' }),
            step({ call: 'call_1', missedStart: true, stream: false, batch: 'first' })
          ]
        })
      ]
    })

    expect(cards(production)).toEqual(['call_1 Completed step 1', 'call_1 Completed step 2'])
  })

  it('forgets the messages a delete removed, whose ids later messages take (#456)', () => {
    const { production } = foldBoth({
      prefix: 1,
      stages: [
        { _tag: 'Edit', edit: 'edit', pick: 0 },
        turn({
          stream: 'new',
          opening: 'none',
          steps: [
            step({ stream: false, batch: 'first' }),
            step({ attempts: 2, cut: 1, stream: false, batch: 'midStream' })
          ],
          closing: 'none'
        }),
        { _tag: 'Edit', edit: 'delete', pick: 0 },
        turn({
          steps: [
            step({ call: 'call_1', attempts: 3, cut: 5, late: true, untagged: true }),
            step({ call: 'call_1', cut: 7, missedStart: true, stream: false, batch: 'first' })
          ],
          closing: 'error',
          committed: 'last'
        })
      ]
    })

    expect(cards(production)).toEqual(['call_1 Completed step 1', 'call_1 Completed step 2'])
  })

  it('forgets a draft an input end removed, whose id a later tool batch takes (#456)', () => {
    // The retry's tool input finds its call's batch first and goes; the next step's early batch
    // takes the removed draft's id, which the step's kept execution must no longer name.
    const { production } = foldBoth({
      prefix: 0,
      stages: [
        turn({
          stream: 'same',
          opening: 'none',
          steps: [
            step({ attempts: 2, cut: 1, text: false, batch: 'first' }),
            step({ call: 'call_1', stream: false, text: false, batch: 'first' })
          ],
          closing: 'pause',
          committed: 'last'
        })
      ]
    })

    expect(cards(production)).toEqual(['call_0 Completed step 1', 'call_1 Completed step 2'])
  })

  it("never puts a later step's early tool batch into an answer already placed (#456)", () => {
    // Step 2 polls step 1's call and ends with it open; a new turn's untagged step, whose start the
    // chat missed, gets its tool batch first. The batch is that step's own, so it gets a message of
    // its own, which the step's answer takes over: step 2's answer keeps its text and call.
    const { production } = foldBoth({
      prefix: 2,
      stages: [
        turn({
          stream: 'same',
          opening: 'none',
          steps: [step({ stream: false, text: false, poll: true, batch: 'before' })],
          closing: 'error'
        }),
        turn({
          stream: 'same',
          opening: 'resume',
          steps: [step({ missedStart: true, untagged: true, poll: true, batch: 'before' })],
          closing: 'none'
        }),
        turn({
          opening: 'none',
          steps: [
            step({
              call: 'call_1',
              missedStart: true,
              untagged: true,
              text: false,
              batch: 'first'
            })
          ],
          closing: 'none',
          committed: 'last'
        })
      ]
    })

    // The history's two calls, step 1's poll, step 2's (still open), the new turn's call.
    expect(cards(production)).toEqual([
      'call_0 Completed step ?',
      'call_1 Completed step ?',
      'call_0 Completed step ?',
      'call_0 Called step ?',
      'call_1 Completed step 1'
    ])
  })

  it("keeps a call-only poll's card when an untagged new step starts after it (#456)", () => {
    // Mutation check of the lost-card invariant: reading a call-only answer as an early batch
    // (dropping `toolBatch` from `isBatchOnlyMessage`) lets step 2 start before it and take over
    // its card.
    const { production } = foldBoth({
      prefix: 0,
      stages: [
        turn({
          stream: 'same',
          opening: 'resume',
          steps: [
            step({ call: 'call_1', stream: false, text: false, poll: true, batch: 'midStream' }),
            step({ call: 'call_1', untagged: true, stream: false, text: false, batch: 'none' })
          ]
        })
      ]
    })

    expect(cards(production)).toEqual(['call_1 Completed step ?', 'call_1 Called step 2'])
  })

  it('keeps both results when a tagged poll delivers its batch before its answer (#476)', () => {
    const script: Script = {
      prefix: 0,
      stages: [
        turn({
          steps: [
            step({ stream: false, text: false, poll: true, batch: 'after' }),
            step({ stream: false, text: false, poll: true, batch: 'before' })
          ]
        })
      ]
    }

    expect(isEarlyRepeatPoll(deliveredSteps(script), 1)).toBe(false)
    const { production } = foldBoth(script)
    expect(
      production.chatMessages.flatMap(message =>
        message.parts.flatMap(part =>
          Predicate.isTagged(part, 'ToolCall') && Predicate.isTagged(part.state, 'Completed')
            ? [part.state.result.content]
            : []
        )
      )
    ).toEqual(['result 1', 'result 2'])
    expect(cards(production)).toEqual(['call_0 Completed step ?', 'call_0 Completed step ?'])
  })

  it('keeps checking earlier answers of the same round after regeneration (#477)', () => {
    const { production } = foldBoth({ prefix: 0, stages: [turn({ steps: [step(), step()] })] })
    const before = production.chatMessages
    const modelSteps = new Map(before.slice(1).map((message, index) => [message.id, String(index)]))

    const userRounds = new Map(
      before.slice(1).map((message, index) => [String(index), message.roundId])
    )

    expect(
      editedModelSteps(before, before.slice(0, -1), modelSteps, userRounds, new Map())
    ).toEqual(new Set(['1']))
  })

  it('keeps an early batch on a new stream off a stopped stream’s unfinished call', () => {
    const { production } = foldBoth({
      prefix: 0,
      stages: [
        turn({ steps: [step({ batch: 'none' })], closing: 'error' }),
        turn({ stream: 'same', steps: [step({ call: 'none' })] }),
        turn({
          opening: 'none',
          steps: [step({ missedStart: true, stream: false, poll: true, batch: 'before' })]
        })
      ]
    })

    expect(cards(production)).toEqual(['call_0 Called step 1', 'call_0 Completed step ?'])
  })

  it('keeps checking a settled early poll before a missed start (#478)', () => {
    const script: Script = {
      prefix: 0,
      stages: [
        turn({
          steps: [
            step({ poll: true }),
            step({ poll: true, batch: 'first' }),
            step({ missedStart: true, batch: 'first', call: 'call_1' })
          ]
        })
      ]
    }

    expect(lostCardLimits.flatMap(limit => limit.exempt(deliveredSteps(script)))).toEqual([])
    expect(cards(foldBoth(script).production)).toEqual([
      'call_0 Completed step ?',
      'call_0 Completed step ?',
      'call_1 Completed step 3'
    ])
  })

  it('checks earlier cards when a model event recovers the missed start before the batch (#478)', () => {
    for (const batch of ['before', 'midStream'] as const) {
      const script: Script = {
        prefix: 0,
        stages: [
          turn({ steps: [step({ batch: 'none' })], closing: 'none' }),
          turn({ stream: 'same', opening: 'none', steps: [step({ missedStart: true, batch })] })
        ]
      }

      expect(lostCardLimits.flatMap(limit => limit.exempt(deliveredSteps(script)))).toEqual([])
      expect(cards(foldBoth(script).production)).toEqual([
        'call_0 Called step 1',
        'call_0 Completed step 2'
      ])
    }
  })

  it('known limit: an early batch of a missed-start step after an unfinished step', () => {
    const script: Script = {
      prefix: 0,
      stages: [
        turn({ steps: [step({ stream: false, batch: 'none' })], closing: 'none' }),
        turn({
          stream: 'same',
          opening: 'none',
          steps: [step({ missedStart: true, stream: false, batch: 'first' })]
        })
      ]
    }

    // No exclusion from the one-card check, which per model step cannot see it (the two cards sit
    // in the two steps' messages); the lost-card check exempts the first step (`lostCardLimits`).
    expect(knownLimit(script)).toBeUndefined()

    // The batch took over the first step's open call; the answer shows its call again.
    expect(cards(foldBoth(script).production)).toEqual([
      'call_0 Completed step 2',
      'call_0 Called step 2'
    ])
  })

  it('known limit: an untagged retry of a step whose first start was missed', () => {
    const script: Script = {
      prefix: 0,
      stages: [
        turn({
          opening: 'agentStart',
          steps: [
            step({
              call: 'call_1',
              attempts: 2,
              cut: 1,
              missedStart: true,
              untagged: true,
              stream: false,
              batch: 'none'
            })
          ]
        })
      ]
    }

    expect(knownLimit(script)).toEqual({ name: knownLimits[0].name, steps: [0] })

    // Both answers show, each with the call.
    expect(cards(foldBoth(script).production)).toEqual([
      'call_1 Called step 1',
      'call_1 Called step 1'
    ])
  })

  // Shrunk counterexample the property found (#447): the chat held repeated message ids.
  it('agrees when a delete edit removes the turn a later turn streams into', () => {
    foldBoth({
      prefix: 0,
      stages: [
        {
          _tag: 'Turn',
          stream: 'same',
          opening: 'user',
          steps: [],
          closing: 'pause',
          committed: 'last',
          replay: false
        },
        {
          _tag: 'Turn',
          stream: 'same',
          opening: 'resume',
          steps: [
            step({ call: 'call_1', stream: false, batch: 'none' }),
            step({ stream: false, batch: 'before' }),
            step({ stream: false, batch: 'none' })
          ],
          closing: 'none',
          committed: 'last',
          replay: false
        },
        {
          _tag: 'Turn',
          stream: 'same',
          opening: 'user',
          steps: [],
          closing: 'end',
          committed: 'first',
          replay: true
        },
        {
          _tag: 'Turn',
          stream: 'same',
          opening: 'none',
          steps: [
            step({ call: 'none', attempts: 2, cut: 4, late: true, batch: 'none' }),
            step({ call: 'none', cut: 1, missedStart: true, batch: 'before' }),
            step({ cut: 6, late: true, missedStart: true, stream: false })
          ],
          closing: 'pause',
          committed: 'first',
          replay: false
        },
        { _tag: 'Edit', edit: 'delete', pick: 316 },
        {
          _tag: 'Turn',
          stream: 'same',
          opening: 'resume',
          steps: [
            step({
              call: 'none',
              attempts: 2,
              cut: 1,
              untagged: true,
              stream: false,
              batch: 'first'
            }),
            step({
              call: 'none',
              cut: 7,
              late: true,
              missedStart: true,
              stream: false,
              batch: 'first'
            }),
            step({
              call: 'call_1',
              attempts: 2,
              cut: 5,
              missedStart: true,
              untagged: true,
              batch: 'none'
            })
          ],
          closing: 'error',
          committed: 'first',
          replay: true
        }
      ]
    })
  })

  it('agrees on a fixed session that records every output kind', () => {
    const { tags, production } = foldBoth({
      prefix: 30,
      stages: [
        {
          _tag: 'Turn',
          stream: 'new',
          opening: 'user',
          steps: [
            step({ attempts: 2, cut: 6, late: true }),
            step({ call: 'call_1', attempts: 3, cut: 3, batch: 'before' })
          ],
          closing: 'pause',
          committed: 'first',
          replay: false
        },
        {
          _tag: 'Turn',
          stream: 'same',
          opening: 'resume',
          steps: [step({ missedStart: true, attempts: 2, cut: 4 }), step({ call: 'none' })],
          closing: 'end',
          committed: 'last',
          replay: true
        },
        { _tag: 'Edit', edit: 'delete', pick: 7 },
        {
          _tag: 'Turn',
          stream: 'new',
          opening: 'user',
          steps: [
            step({ batch: 'before', attempts: 2, cut: 8 }),
            step({ untagged: true }),
            step({ call: 'call_1', stream: false, batch: 'first' })
          ],
          closing: 'none',
          committed: 'last',
          replay: false
        },
        { _tag: 'Edit', edit: 'regenerate', pick: 11 },
        {
          _tag: 'Turn',
          stream: 'same',
          opening: 'agentStart',
          steps: [step({ missedStart: true, batch: 'before' })],
          closing: 'error',
          committed: 'last',
          replay: false
        },
        { _tag: 'Edit', edit: 'edit', pick: 3 },
        {
          _tag: 'Turn',
          stream: 'new',
          opening: 'user',
          steps: [step({ attempts: 2, cut: 5, late: true, batch: 'before' })],
          closing: 'end',
          committed: 'first',
          replay: false
        }
      ]
    })

    expect([...tags].sort()).toEqual(['After', 'Message', 'ReplacedMessage', 'ToolPart', 'Until'])
    expect(production.chatMessages.length).toBeGreaterThan(0)
  })
})
