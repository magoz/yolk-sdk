import { Arbitrary, Effect, Equal, Match, Option, Predicate, Struct } from 'effect'
import * as Schema from 'effect/Schema'
import { describe, expect, it } from '@effect/vitest'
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
  TurnEnd,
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
  markChatRunStart,
  reduceAgentChatState,
  stepAgentChatProjectionWith,
  type ChatExecutionOutputRecorder
} from '../../src/chat/chat-core.ts'
import { buildAgentChatMessages, turnToolCallMessage } from '../../src/chat/chat-messages.ts'
import {
  AgentChatExecutionOutput,
  type AgentChatMessage,
  type AgentChatState
} from '../../src/chat/chat-schemas.ts'
import { chatInvariants, editedModelTurns, lostCards, settlesChat } from '../chat-invariants.ts'
import { propertyOptions } from './property-options'

// Turn-scoped execution output (`chatExecutionOutput` in `chat-core.ts`) compares only the
// messages after the model turn's start. This folds generated sessions (a long history prefix,
// runs whose turns are superseded, reuse call ids, miss their start, pause and resume, with
// regenerate, edit and delete between runs) twice: through the reducer, and with a reference
// recorder that compares the whole chat from index 0, as the projection did before. The ledgers
// (`executions`: `Message`, `ReplacedMessage`, `ToolPart`, `After`, `Until`) must stay equal.
//
// Every step also checks `chatInvariants`, its one-card-per-call check per model turn
// (`modelTurns`: each message an event of a model turn created, as the plan knows it), so answers
// that poll the same call each keep their card. Generated turns follow the loop's contract
// (`loopTurn`: only a run's last turn ends without its tool batch), and include call-only answers
// (`text: false`) and polls (`poll`). One known limit (`knownLimits`), where no event tells the
// projection where a turn starts, exempts only the model turns it reaches from the one-card check:
// an untagged retry of a turn whose first execution came before any `LLMStreamStart` (nothing names
// the first execution's turn, so the retry cannot tell itself from a new turn, whose identical
// call, a poll, is a call of its own). A floor test keeps the check reaching every batch position.
// Another limit needs no exclusion, as the check per model turn cannot see it: a tool batch
// delivered ahead of the answer of a turn whose start the chat missed, after a turn whose call
// never ran, updates that earlier turn's card. Both are pinned below.
//
// The fold also checks that each model turn whose answer placed a call still shows a card holding
// it (`lostCards`): a later turn taking over an earlier turn's card leaves one card where two are
// due. Turns the projection loses today are exempt from their limit's turn on (`lostCardLimits`,
// each pinned or filed); dropping `toolBatch` from `isBatchOnlyMessage` fails it.

/**
 * The whole-chat comparison (the recorder before it was turn-scoped), kept as the reference: every
 * message `after` holds that `before` did not is created, and every message of `before` an
 * `AssistantMessage` replaced is recorded with how it was.
 */
const wholeChatExecutionOutput: ChatExecutionOutputRecorder = (
  execution,
  event,
  before,
  after,
  turn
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

    const prior = turnToolCallMessage(before, callId, turn)
    const holder = prior ?? turnToolCallMessage(after, callId, turn)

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

  return { ...Struct.omit(state, ['executions', 'turnStart']), ...stage.projection }
}

const between = (minimum: number, maximum: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }))

const TurnPlan = Schema.Struct({
  /** The call the turn's answer makes; ids come from a small pool, so turns reuse them. */
  call: Schema.Literals(['none', 'call_0', 'call_1']),
  /** Executions of the turn: a later one supersedes the one before. */
  attempts: between(1, 3),
  /** Events a superseded execution streamed before the next one started. */
  cut: between(0, 8),
  /** A superseded execution keeps streaming after it (its events are dropped). */
  late: Schema.Boolean,
  /** The first execution's `LLMStreamStart` is missing (a client rebuilt mid-turn). */
  missedStart: Schema.Boolean,
  /** The model events carry no `executionId` (a host without execution routing). */
  untagged: Schema.Boolean,
  /** The model streams text and tool input before its answer (else only the answer: JSON). */
  stream: Schema.Boolean,
  /** The answer has text (else it is call-only, as a Gateway model answering in JSON gives it). */
  text: Schema.Boolean,
  /** The call polls: its arguments are the same in every model turn of the stream that makes it. */
  poll: Schema.Boolean,
  /**
   * The tool batch: after the answer, before it, before any model output (both out of order, as a
   * redelivery can make them), or none.
   */
  batch: Schema.Literals(['after', 'before', 'first', 'midStream', 'none'])
})

type TurnPlan = typeof TurnPlan.Type

const RunPlan = Schema.TaggedStruct('Run', {
  /** A new `streamId`, or the previous run's (its turns continue). */
  stream: Schema.Literals(['new', 'same']),
  /** How the run opens; `resume` answers the pending question, then `AgentStart`. */
  opening: Schema.Literals(['user', 'agentStart', 'resume', 'none']),
  turns: Schema.Array(TurnPlan).check(Schema.isMaxLength(3)),
  closing: Schema.Literals(['end', 'pause', 'error', 'none']),
  /** The answer each turn's terminal `messages` commit: the first execution's or the last's. */
  committed: Schema.Literals(['first', 'last']),
  /** The run's events are delivered again after it (seen: skipped by `eventId`). */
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
  stages: Schema.Array(Schema.Union([RunPlan, EditPlan])).check(Schema.isMaxLength(6))
})

type Script = typeof Script.Type

/**
 * A turn as delivered (`loopTurn`), with whether its run paused on it (its last turn).
 */
type DeliveredTurn = {
  readonly plan: TurnPlan
  readonly paused: boolean
  /**
   * Its run continues a stream whose last run ended, with no `AgentStart` (`opening`
   * `none`/`user`).
   */
  readonly unstartedAfterEnd: boolean
  /** Its stream, numbered as `plan` names them (`stream-<n>`). */
  readonly stream: number
}

const deliveredTurns = (script: Script): ReadonlyArray<DeliveredTurn> => {
  const turns: Array<DeliveredTurn> = []
  // Whether the stream's last run ended (`AgentEnd`, `AgentError`).
  let ended = false
  let stream = 0

  for (const stage of script.stages) {
    if (!Predicate.isTagged(stage, 'Run')) continue

    if (stage.stream === 'new') {
      ended = false
      stream += 1
    }

    const unstartedAfterEnd: boolean =
      stage.stream === 'same' && ended && (stage.opening === 'none' || stage.opening === 'user')

    for (const [index, planned] of stage.turns.entries()) {
      const last = index === stage.turns.length - 1

      turns.push({
        plan: loopTurn(planned, last),
        paused: last && stage.closing === 'pause',
        unstartedAfterEnd,
        stream
      })
    }

    // A run that ends ends the stream's last run; one that starts (`AgentStart`) begins another;
    // one whose start the chat missed stays the ended run's. A pause with no call ends too.
    const lastCall = stage.turns.at(-1)?.call

    const closes =
      stage.closing === 'end' ||
      stage.closing === 'error' ||
      (stage.closing === 'pause' && (lastCall === undefined || lastCall === 'none'))

    ended = closes || (unstartedAfterEnd && ended)
  }

  return turns
}

/**
 * Known limits the one-card-per-call check (`chatInvariants`, per model turn) would report: no
 * event tells the projection where the turn starts. Each names the delivered turns it reaches
 * (indices into `deliveredTurns`); the fold exempts only those model turns' messages from that
 * check, and checks every other invariant, and every other turn, throughout. The pinned tests below
 * show today's chats.
 *
 * Another limit needs no exclusion, as the check, per model turn, cannot see it: a tool batch
 * delivered ahead of the answer of a turn whose start the chat missed, after a turn whose call
 * never ran, updates that earlier turn's open card (pinned below too).
 */
const knownLimits = [
  {
    // The first execution's events carry no `executionId` and come before any `LLMStreamStart`:
    // nothing says which turn they answer, so the retry's start cannot tell itself from a new turn
    // (whose identical call, a poll, is a call of its own) and starts after them.
    name: 'untagged retry of a turn whose first start was missed',
    turns: (turns: ReadonlyArray<DeliveredTurn>) =>
      turns.flatMap(({ plan }, index) =>
        plan.untagged && plan.missedStart && plan.attempts > 1 ? [index] : []
      )
  }
] as const

/** The known limit a script reaches (`knownLimits`), with the delivered turns it reaches. */
const knownLimit = (
  script: Script
): { readonly name: string; readonly turns: ReadonlyArray<number> } | undefined => {
  const turns = deliveredTurns(script)

  return knownLimits
    .map(limit => ({ name: limit.name, turns: limit.turns(turns) }))
    .find(limit => limit.turns.length > 0)
}

/** An untagged retry of a turn whose first start was missed (`knownLimits`). */
const isUntaggedRetry = ({ plan }: DeliveredTurn) =>
  plan.untagged && plan.missedStart && plan.attempts > 1

/** A polling turn whose batch comes ahead of its answer. */
const isEarlyPoll = ({ plan }: DeliveredTurn) =>
  plan.call !== 'none' && plan.poll && plan.batch !== 'after' && plan.batch !== 'none'

// A tagged model event before the batch replays a missed start. A non-streamed 'before'
// batch can still arrive first; 'midStream' without a delta actually follows the answer.
const unknownAtBatch = ({ plan, unstartedAfterEnd }: DeliveredTurn) =>
  unstartedAfterEnd ||
  (plan.missedStart &&
    (plan.attempts === 1 || plan.cut > 0) &&
    (plan.untagged || plan.batch === 'first' || (plan.batch === 'before' && !plan.stream)))

/** An early repeat poll with no known start still looks like an earlier call's replay. */
const isEarlyRepeatPoll = (turns: ReadonlyArray<DeliveredTurn>, index: number) => {
  const current = turns[index]

  return (
    current !== undefined &&
    unknownAtBatch(current) &&
    isEarlyPoll(current) &&
    turns
      .slice(0, index)
      .some(
        earlier =>
          earlier.stream === current.stream &&
          earlier.plan.poll &&
          earlier.plan.call === current.plan.call
      )
  )
}

/** A turn whose call never ran: no tool batch, or its run paused on it. */
const isUnfinishedTurn = ({ plan, paused }: DeliveredTurn) =>
  plan.call !== 'none' && (plan.batch === 'none' || paused)

/**
 * Turns whose card the projection loses today, exempt from the check that each model turn's call
 * still shows (`lostCards`), each pinned by a test below. Each names the exempt turns (indices into
 * `deliveredTurns`) and the turn from whose steps on they are exempt (`from`).
 */
const lostCardLimits = [
  {
    // Known limit: the tool batch of a turn the chat does not know started (its start missed, or
    // dropped in a run already ended), delivered ahead of its answer, goes to the only turn the
    // chat knows, the one before, whose card is still open: it takes over that card, so that
    // turn's call shows nowhere. The card is open when its call never ran, when an early repeat
    // poll's start was missed (that batch reads as a replay of the earlier poll's), or when
    // it is an untagged retry whose first start was missed (its second answer's card never runs).
    name: 'early batch of an unknown turn after a turn left open',
    exempt: (turns: ReadonlyArray<DeliveredTurn>) => {
      // A turn whose batch went to an earlier turn's card is left open in turn.
      const leftOpen = new Set<number>()
      const exempt: Array<{ readonly turn: number; readonly from: number }> = []

      const isOpen = (at: number, turn: DeliveredTurn) =>
        leftOpen.has(at) ||
        isUnfinishedTurn(turn) ||
        isEarlyRepeatPoll(turns, at) ||
        isUntaggedRetry(turn)

      for (const [index, current] of turns.entries()) {
        if (
          !unknownAtBatch(current) ||
          current.plan.call === 'none' ||
          current.plan.batch === 'after' ||
          current.plan.batch === 'none'
        ) {
          continue
        }

        // The turns it can reach: back over turns the chat never saw start, to the last it saw.
        for (let at = index - 1; at >= 0; at -= 1) {
          const earlier = turns[at]

          if (earlier === undefined) break

          if (isOpen(at, earlier)) {
            exempt.push({ turn: at, from: index })
            leftOpen.add(index)
          }

          if (!(earlier.plan.untagged && earlier.plan.missedStart)) break
        }
      }

      return exempt
    }
  },
  {
    // Known limit (README, "Until a start is seen"): an untagged turn whose start the chat never
    // saw has no turn of its own, so its events act on the last message holding its call id or
    // open for a call, any earlier turn's (and its answer replaces that message). Exempt from its
    // first event on: it, and each earlier turn making a call with its id or left open.
    name: 'an untagged turn whose start the chat never saw',
    exempt: (turns: ReadonlyArray<DeliveredTurn>) =>
      turns.flatMap((current, index) =>
        current.plan.untagged && current.plan.missedStart && current.plan.call !== 'none'
          ? turns
              .slice(0, index + 1)
              .flatMap((earlier, turn) =>
                turn === index ||
                earlier.plan.call === current.plan.call ||
                isUnfinishedTurn(earlier) ||
                isEarlyRepeatPoll(turns, turn)
                  ? [{ turn, from: index }]
                  : []
              )
          : []
      )
  },
  {
    // Known limit: a run on a stream whose last run ended, whose `AgentStart` the chat missed, is
    // the ended run's to the projection: its model events are dropped as stale, and its host
    // events (batch, requests) act on the ended run's turns, taking over a card open or holding
    // its call id. Exempt from its first event on: those earlier turns.
    name: 'a run whose start the chat missed after an ended run on its stream',
    exempt: (turns: ReadonlyArray<DeliveredTurn>) =>
      turns.flatMap((current, index) =>
        current.unstartedAfterEnd && current.plan.call !== 'none'
          ? turns
              .slice(0, index)
              .flatMap((earlier, turn) =>
                earlier.plan.call === current.plan.call ||
                isUnfinishedTurn(earlier) ||
                isEarlyRepeatPoll(turns, turn)
                  ? [{ turn, from: index }]
                  : []
              )
          : []
      )
  }
] as const

/**
 * A planned step, with `ordinal`: the index (in `deliveredTurns`) of the last turn started when it
 * comes (`-1`: none yet), and `replay` on a run's events delivered again. A model turn's events and
 * its tool batch's also name their model turn (`modelTurn`, `<streamId>:<turn>`); other events
 * none.
 */
type Planned = { readonly ordinal: number; readonly replay?: true } & (
  | { readonly _tag: 'Event'; readonly event: AgentEvent; readonly modelTurn?: string }
  | {
      readonly _tag: 'Edit'
      readonly edit: 'regenerate' | 'edit' | 'delete'
      readonly pick: number
    }
)

const history = (exchanges: number): ReadonlyArray<AgentMessage> =>
  Array.from({ length: exchanges }, (_, exchange) => {
    // History calls use the live pool's ids: later turns reuse them.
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
  markChatRunStart({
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
  let turn = 0
  let pending: QuestionRequest | undefined
  let ordinal = -1

  const eventId = () => {
    sequence += 1

    return `event-${sequence}`
  }

  const push = (event: AgentEvent, modelTurn?: string) =>
    planned.push(
      modelTurn === undefined
        ? { _tag: 'Event', event, ordinal }
        : { _tag: 'Event', event, ordinal, modelTurn }
    )

  for (const stage of script.stages) {
    if (Predicate.isTagged(stage, 'Edit')) {
      planned.push({ _tag: 'Edit', edit: stage.edit, pick: stage.pick, ordinal })

      continue
    }

    const runStart = planned.length

    if (stage.stream === 'new') {
      streams += 1
      streamId = `stream-${streams}`
      turn = 0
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
      /** The turn's tool result, when its batch ran: terminal messages carry it (`run.ts`). */
      readonly result: ToolResultMessage | undefined
    }> = []

    let lastCall: ToolCall | undefined

    for (const [index, planned] of stage.turns.entries()) {
      turn += 1
      ordinal += 1

      const turnPlan = loopTurn(planned, index === stage.turns.length - 1)
      const result = modelTurn(turnPlan, streamId, turn, eventId)

      for (const event of result.events) push(event, `${streamId}:${turn}`)

      answers.push({
        first: result.answers[0],
        last: result.answers.at(-1) ?? result.answers[0],
        result:
          result.call === undefined || turnPlan.batch === 'none'
            ? undefined
            : ToolResultMessage.make({ toolCallId: result.call.id, content: `result ${turn}` })
      })
      lastCall = result.call
    }

    // A run's committed messages: each turn's answer, then its tool result (as the loop's
    // `createdMessages` are), so appended run messages pair results with their calls.
    const committed = answers.flatMap(answer => [
      stage.committed === 'first' ? answer.first : answer.last,
      ...(answer.result === undefined ? [] : [answer.result])
    ])

    Match.value(stage.closing).pipe(
      Match.when('end', () =>
        push(AgentEnd.make({ ...host(), messages: committed, turns: turn, usage: zeroAgentUsage }))
      ),
      Match.when('pause', () => {
        if (lastCall === undefined) {
          push(
            AgentEnd.make({ ...host(), messages: committed, turns: turn, usage: zeroAgentUsage })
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
            turns: turn,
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

    // A replay comes after the run's turns: its steps count from the last of them.
    if (stage.replay) {
      planned.push(
        ...planned
          .slice(runStart)
          .map(replayed => ({ ...replayed, ordinal, replay: true as const }))
      )
    }
  }

  return planned
}

/**
 * A turn as the loop runs it: a turn whose answer makes a call runs its tool batch or pauses the
 * run before the next turn starts (`makeAfterLlmStream` in `loop/run.ts`), so only a run's last
 * turn can end without one (a pause, an error, or a stream cut short).
 */
const loopTurn = (turnPlan: TurnPlan, last: boolean): TurnPlan =>
  !last && turnPlan.call !== 'none' && turnPlan.batch === 'none'
    ? { ...turnPlan, batch: 'after' }
    : turnPlan

/** One model turn: its executions' events (superseded ones cut short), then its tool batch. */
const modelTurn = (turnPlan: TurnPlan, streamId: string, turn: number, eventId: () => string) => {
  const call =
    turnPlan.call === 'none'
      ? undefined
      : ToolCall.make({
          id: turnPlan.call,
          name: 'search',
          params: turnPlan.poll ? { streamId } : { streamId, turn }
        })

  const executionEvents = (attempt: number) => {
    const executionId = `${streamId}:${turn}:${attempt}`

    const ids = () =>
      turnPlan.untagged
        ? { eventId: eventId(), streamId }
        : { eventId: eventId(), streamId, executionId, executionTurn: turn }

    const answer = AssistantAgentMessage.make({
      parts: [
        ...(turnPlan.text || call === undefined
          ? [AssistantTextPart.make({ content: `answer ${turn}.${attempt}` })]
          : []),
        ...(call === undefined ? [] : [HostToolCallPart.make({ call })])
      ]
    })

    const started =
      attempt === 1 && turnPlan.missedStart ? [] : [LLMStreamStart.make({ ...ids(), turn })]

    const streamed: ReadonlyArray<AgentEvent> = !turnPlan.stream
      ? []
      : [
          ...(turnPlan.text || call === undefined
            ? [
                LLMTextDelta.make({ ...ids(), text: `answer ${turn}.` }),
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
      LLMStreamEnd.make({ ...ids(), turn }),
      TurnEnd.make({ ...ids(), turn, reason: call === undefined ? 'stop' : 'tool_use' })
    ]

    return { events, answer }
  }

  const executions = Array.from({ length: turnPlan.attempts }, (_, index) =>
    executionEvents(index + 1)
  )

  // A superseded execution streams `cut` events before the next one starts; the rest come late
  // (after the turn's last execution) or never.
  const model = executions.flatMap((execution, index) =>
    index === executions.length - 1 ? execution.events : execution.events.slice(0, turnPlan.cut)
  )

  const late = turnPlan.late
    ? executions.slice(0, -1).flatMap(execution => execution.events.slice(turnPlan.cut))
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
            result: ToolResult.make({ toolCallId: call.id, content: `result ${turn}` })
          })
        ]

  // A batch before the answer arrives after the turn's tool input; one first, after the turn's
  // first start (or at once, when it was missed).
  const at = Match.value(turnPlan.batch).pipe(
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
    turnPlan.batch === 'none'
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
    Match.when('delete', () => AgentChatAction.DeleteTurn({ messageId: target.id })),
    Match.exhaustive
  )
}

type Folded = {
  readonly production: AgentChatState
  readonly reference: AgentChatState
  /** Output tags the production ledger recorded at some step. */
  readonly tags: ReadonlySet<string>
  /** The known limit the script reaches, if any (`knownLimit`). */
  readonly limit: { readonly name: string; readonly turns: ReadonlyArray<number> } | undefined
  /** The model turns it exempts from the one-card check. */
  readonly exempt: ReadonlySet<string>
  /** The model turn of each delivered turn (`deliveredTurns` index). */
  readonly turnKeys: ReadonlyMap<number, string>
}

const outputTags = (state: AgentChatState) =>
  (state.executions ?? []).flatMap(run =>
    run.executions.flatMap(execution => execution.output.map(output => output._tag))
  )

/** Folds a script both ways, checking the ledgers agree after every step. */
const foldBoth = (script: Script): Folded => {
  const limit = knownLimit(script)
  const planned = plan(script)
  const start = startState(script.prefix)

  // The model turn of each delivered turn (`deliveredTurns` index), from the run's own events
  // (a replay's steps carry the last turn's ordinal).
  const turnKeys = new Map(
    planned.flatMap(stage =>
      Predicate.isTagged(stage, 'Event') && stage.modelTurn !== undefined && stage.replay !== true
        ? [[stage.ordinal, stage.modelTurn] as const]
        : []
    )
  )

  const keysOf = (turns: ReadonlyArray<number>) =>
    new Set(turns.flatMap(index => Option.toArray(Option.fromNullishOr(turnKeys.get(index)))))

  // The model turns a known limit reaches, exempt from the one-card check (`knownLimits`).
  const exempt = keysOf(limit?.turns ?? [])

  // The model turns whose card the projection loses today, exempt from `lostCards` from the
  // step their limit starts at on.
  const delivered = deliveredTurns(script)

  const lostExempt = lostCardLimits.flatMap(lost =>
    lost
      .exempt(delivered)
      .flatMap(({ turn, from }) =>
        Option.toArray(Option.fromNullishOr(turnKeys.get(turn))).map(key => ({ key, from }))
      )
  )

  const isLostExempt = (key: string, ordinal: number) =>
    lostExempt.some(exempt => exempt.key === key && ordinal >= exempt.from)

  // The calls each live model turn's answer placed, and the user turn it answers.
  const placed = new Map<string, ReadonlyArray<ToolCall>>()
  // Keep the call identities of exempt polls too, so another poll completing the same call
  // cannot make a stuck-card assertion about an exempt turn.
  const observed = new Map<string, ReadonlyArray<ToolCall>>()
  const userTurns = new Map<string, string>()
  const executions = new Set<string>()

  // The calls each live model turn's tool batch completed, for the settle check below, and the
  // turns exempt from it: a repeat poll with no start (`isEarlyRepeatPoll`), the one-card known
  // limit's (`exempt`: its second answer holds the call again, which the batch never sees), and
  // the lost-card limits' (`lostCardLimits`).
  const completed = new Map<string, ReadonlyArray<ToolCall>>()

  const stuckExempt = keysOf([
    ...delivered.flatMap((_, index) => (isEarlyRepeatPoll(delivered, index) ? [index] : [])),
    // The accepted limits' turns: each turn a lost-card limit reaches, and the one reaching it
    // (its batch or answer went to the earlier turn, so its own card waits for nothing).
    ...lostCardLimits.flatMap(lost =>
      lost.exempt(delivered).flatMap(({ turn, from }) => [turn, from])
    )
  ])

  // The model turn of each chat message an event of a known model turn created.
  const modelTurns = new Map<string, string>()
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

      if (Predicate.isTagged(stage, 'Event') && stage.modelTurn !== undefined) {
        modelTurns.set(message.id, stage.modelTurn)
      } else {
        modelTurns.delete(message.id)
      }
    }

    // An execution of the turn starting (its `LLMStreamStart`, or the first event of one the chat
    // never saw start) removes another execution's answer until it places its own.
    if (Predicate.isTagged(stage, 'Event') && stage.modelTurn !== undefined) {
      const executionId = 'executionId' in stage.event ? stage.event.executionId : undefined
      const fresh = executionId !== undefined && !executions.has(executionId)

      if (executionId !== undefined) executions.add(executionId)

      if (fresh || Predicate.isTagged(stage.event, 'LLMStreamStart')) placed.delete(stage.modelTurn)
    }

    // Only answers that changed a message count. Stale runs are deliberately dropped; this
    // check cannot distinguish them from a live answer silently dropped before placement.
    if (
      Predicate.isTagged(stage, 'Event') &&
      stage.modelTurn !== undefined &&
      Predicate.isTagged(stage.event, 'AssistantMessage') &&
      production.chatMessages !== prior
    ) {
      const turn = stage.modelTurn

      const calls = stage.event.message.parts.flatMap(part =>
        Predicate.isTagged(part, 'HostToolCall') ? [part.call] : []
      )

      const known = placed.get(turn) ?? []
      observed.set(turn, calls)

      placed.set(turn, [
        ...known,
        ...calls.filter(call => !known.some(other => Equal.equals(other, call)))
      ])

      const answering = production.chatMessages.find(message => modelTurns.get(message.id) === turn)

      userTurns.set(turn, answering?.turnId ?? production.chatMessages.at(-1)?.turnId ?? '')
    }

    if (
      Predicate.isTagged(stage, 'Event') &&
      stage.modelTurn !== undefined &&
      Predicate.isTagged(stage.event, 'ToolExecutionCompleted')
    ) {
      completed.set(stage.modelTurn, [...(completed.get(stage.modelTurn) ?? []), stage.event.call])
    }

    if (Predicate.isTagged(stage, 'Edit')) {
      for (const turn of editedModelTurns(
        prior,
        production.chatMessages,
        modelTurns,
        userTurns,
        placed
      )) {
        placed.delete(turn)
        observed.delete(turn)
        completed.delete(turn)
        userTurns.delete(turn)
      }
    }

    expect(production.executions).toEqual(reference.executions)
    expect(production.chatMessages).toEqual(reference.chatMessages)
    expect(production.turnStart).toEqual(reference.turnStart)

    // Released runs (ended or retired) hold no output and no calls: per-event work skips them.
    for (const run of production.executions ?? []) {
      if (run.ended || run.retired) {
        for (const execution of run.executions) {
          expect(execution.output).toEqual([])
          expect(execution.calls).toEqual([])
          expect(execution.status).not.toBe('Live')
        }
      }
    }

    chatInvariants(production, {
      settled,
      modelTurns: new Map([...modelTurns].filter(([, turn]) => !exempt.has(turn)))
    })

    for (const turn of placed.keys()) {
      if (isLostExempt(turn, stage.ordinal)) placed.delete(turn)
    }

    expect(
      lostCards(production.chatMessages, placed),
      'each model turn that placed a call still shows a card holding it'
    ).toEqual([])

    // Settled, a model turn whose batch completed a call shows no `Called` card for it.
    if (settled) {
      // Check even unmapped and taken-over cards. A call shared by multiple polls can only be
      // attributed by message when some of those polls are unfinished or exempt.
      const checked = (turn: string) => !stuckExempt.has(turn) && !exempt.has(turn)
      const finished = [...completed].flatMap(([turn, calls]) => (checked(turn) ? calls : []))

      const ambiguous = [...observed].flatMap(([turn, calls]) =>
        !checked(turn) || !completed.has(turn) ? calls : []
      )

      const stuck = production.chatMessages.flatMap(message => {
        const turn = modelTurns.get(message.id)

        const calls = turn === undefined || !checked(turn) ? [] : (completed.get(turn) ?? [])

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

      expect(stuck, "a model turn's completed call shows no Called card").toEqual([])
    }

    for (const tag of outputTags(production)) tags.add(tag)
  }

  return { production, reference, tags, limit, exempt, turnKeys }
}

const turn = (overrides: Partial<TurnPlan> = {}): TurnPlan => ({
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

const run = (
  overrides: Partial<Omit<typeof RunPlan.Type, '_tag'>> = {}
): Script['stages'][number] => ({
  _tag: 'Run',
  stream: 'new',
  opening: 'user',
  turns: [],
  closing: 'end',
  committed: 'first',
  replay: false,
  ...overrides
})

/** The turn a generated call names (`?`: a poll, which names none). */
const callTurn = (call: ToolCall) =>
  Predicate.hasProperty(call.params, 'turn') ? String(call.params.turn) : '?'

/** The chat's tool cards past their input: call id, state, and the turn its call names. */
const cards = (state: AgentChatState) =>
  state.chatMessages.flatMap(message =>
    message.parts.flatMap(part =>
      Predicate.isTagged(part, 'ToolCall') && !Predicate.isTagged(part.state, 'InputStreaming')
        ? [`${part.call.id} ${part.state._tag} turn ${callTurn(part.call)}`]
        : []
    )
  )

describe('turn-scoped execution output', () => {
  it.prop(
    'records what the whole-chat comparison records',
    [Arbitrary.schema(Script)],
    ([script]) => {
      foldBoth(script)
    },
    propertyOptions
  )

  // The known limit exempts only the model turns it reaches, so the one-card check still runs on
  // nearly every turn, in each batch position that reaches the same call late, polls among them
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
          const turns = deliveredTurns(script)

          const lost = new Set(
            lostCardLimits.flatMap(limit => limit.exempt(turns).map(({ turn }) => turn))
          )

          for (const [index, delivered] of turns.entries()) {
            if (delivered.plan.call === 'none') continue

            calls += 1

            if (lost.has(index)) {
              lostExempt += 1
            } else {
              const position = delivered.plan.batch

              lostChecked.set(position, (lostChecked.get(position) ?? 0) + 1)
            }

            const turnKey = folded.turnKeys.get(index)

            if (turnKey === undefined || folded.exempt.has(turnKey)) {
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
            `turns checked for lost cards, batch ${batch}`
          ).toBeGreaterThanOrEqual(25)

          expect(checked.get(batch) ?? 0, `turns checked with batch ${batch}`).toBeGreaterThan(25)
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
          _tag: 'Run',
          stream: 'new',
          opening: 'agentStart',
          turns: [turn({ attempts: 2, cut: 3, missedStart: true, untagged: true, batch: 'first' })],
          closing: 'pause',
          committed: 'first',
          replay: false
        }
      ]
    })
  })

  it("keeps an earlier run's finished call a resumed run's first model events reuse (#449)", () => {
    foldBoth({
      prefix: 1,
      stages: [
        {
          _tag: 'Run',
          stream: 'same',
          opening: 'resume',
          turns: [turn({ attempts: 2, cut: 3, missedStart: true, untagged: true, batch: 'none' })],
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
      stages: [run({ turns: [turn({ attempts: 2, cut: 4, batch: 'midStream' })], closing: 'error' })]
    })

    expect(cards(production)).toEqual(['call_0 Completed turn 1'])
  })

  it('shows a call once when an untagged execution streams it again late (#456)', () => {
    const { production } = foldBoth({
      prefix: 0,
      stages: [
        run({
          turns: [turn({ attempts: 2, late: true, untagged: true, batch: 'none' })],
          closing: 'none'
        })
      ]
    })

    expect(cards(production)).toEqual(['call_0 Called turn 1'])
  })

  it("keeps a batch's result an answer took over when a retry removes that answer (#456)", () => {
    const { production } = foldBoth({
      prefix: 0,
      stages: [
        run({
          opening: 'agentStart',
          turns: [
            turn({ call: 'call_1', attempts: 3, cut: 7, batch: 'midStream' }),
            turn({ call: 'call_1', missedStart: true, stream: false, batch: 'before' })
          ],
          closing: 'error'
        })
      ]
    })

    expect(cards(production)).toEqual(['call_1 Completed turn 1', 'call_1 Completed turn 2'])
  })

  it('starts a missed-start turn before the tool batch delivered ahead of its answer (#456)', () => {
    const { production } = foldBoth({
      prefix: 0,
      stages: [run({ turns: [turn({ missedStart: true, stream: false, batch: 'first' })] })]
    })

    expect(cards(production)).toEqual(['call_0 Completed turn 1'])
  })

  it("keeps a finished call when a later turn's batch reuses its id (#456)", () => {
    const { production } = foldBoth({
      prefix: 0,
      stages: [
        run({
          turns: [
            turn({ call: 'call_1', stream: false, batch: 'first' }),
            turn({ call: 'call_1', missedStart: true, stream: false, batch: 'first' })
          ]
        })
      ]
    })

    expect(cards(production)).toEqual(['call_1 Completed turn 1', 'call_1 Completed turn 2'])
  })

  it('forgets the messages a delete removed, whose ids later messages take (#456)', () => {
    const { production } = foldBoth({
      prefix: 1,
      stages: [
        { _tag: 'Edit', edit: 'edit', pick: 0 },
        run({
          stream: 'new',
          opening: 'none',
          turns: [
            turn({ stream: false, batch: 'first' }),
            turn({ attempts: 2, cut: 1, stream: false, batch: 'midStream' })
          ],
          closing: 'none'
        }),
        { _tag: 'Edit', edit: 'delete', pick: 0 },
        run({
          turns: [
            turn({ call: 'call_1', attempts: 3, cut: 5, late: true, untagged: true }),
            turn({ call: 'call_1', cut: 7, missedStart: true, stream: false, batch: 'first' })
          ],
          closing: 'error',
          committed: 'last'
        })
      ]
    })

    expect(cards(production)).toEqual(['call_1 Completed turn 1', 'call_1 Completed turn 2'])
  })

  it('forgets a draft an input end removed, whose id a later tool batch takes (#456)', () => {
    // The retry's tool input finds its call's batch first and goes; the next turn's early batch
    // takes the removed draft's id, which the turn's kept execution must no longer name.
    const { production } = foldBoth({
      prefix: 0,
      stages: [
        run({
          stream: 'same',
          opening: 'none',
          turns: [
            turn({ attempts: 2, cut: 1, text: false, batch: 'first' }),
            turn({ call: 'call_1', stream: false, text: false, batch: 'first' })
          ],
          closing: 'pause',
          committed: 'last'
        })
      ]
    })

    expect(cards(production)).toEqual(['call_0 Completed turn 1', 'call_1 Completed turn 2'])
  })

  it("never puts a later turn's early tool batch into an answer already placed (#456)", () => {
    // Turn 2 polls turn 1's call and ends with it open; a new run's untagged turn, whose start the
    // chat missed, gets its tool batch first. The batch is that turn's own, so it gets a message of
    // its own, which the turn's answer takes over: turn 2's answer keeps its text and call.
    const { production } = foldBoth({
      prefix: 2,
      stages: [
        run({
          stream: 'same',
          opening: 'none',
          turns: [turn({ stream: false, text: false, poll: true, batch: 'before' })],
          closing: 'error'
        }),
        run({
          stream: 'same',
          opening: 'resume',
          turns: [turn({ missedStart: true, untagged: true, poll: true, batch: 'before' })],
          closing: 'none'
        }),
        run({
          opening: 'none',
          turns: [
            turn({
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

    // The history's two calls, turn 1's poll, turn 2's (still open), the new run's call.
    expect(cards(production)).toEqual([
      'call_0 Completed turn ?',
      'call_1 Completed turn ?',
      'call_0 Completed turn ?',
      'call_0 Called turn ?',
      'call_1 Completed turn 1'
    ])
  })

  it("keeps a call-only poll's card when an untagged new turn starts after it (#456)", () => {
    // Mutation check of the lost-card invariant: reading a call-only answer as an early batch
    // (dropping `toolBatch` from `isBatchOnlyMessage`) lets turn 2 start before it and take over
    // its card.
    const { production } = foldBoth({
      prefix: 0,
      stages: [
        run({
          stream: 'same',
          opening: 'resume',
          turns: [
            turn({ call: 'call_1', stream: false, text: false, poll: true, batch: 'midStream' }),
            turn({ call: 'call_1', untagged: true, stream: false, text: false, batch: 'none' })
          ]
        })
      ]
    })

    expect(cards(production)).toEqual(['call_1 Completed turn ?', 'call_1 Called turn 2'])
  })

  it('keeps both results when a tagged poll delivers its batch before its answer (#476)', () => {
    const script: Script = {
      prefix: 0,
      stages: [
        run({
          turns: [
            turn({ stream: false, text: false, poll: true, batch: 'after' }),
            turn({ stream: false, text: false, poll: true, batch: 'before' })
          ]
        })
      ]
    }

    expect(isEarlyRepeatPoll(deliveredTurns(script), 1)).toBe(false)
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
    expect(cards(production)).toEqual(['call_0 Completed turn ?', 'call_0 Completed turn ?'])
  })

  it('keeps checking earlier answers of the same user turn after regeneration (#477)', () => {
    const { production } = foldBoth({ prefix: 0, stages: [run({ turns: [turn(), turn()] })] })
    const before = production.chatMessages
    const modelTurns = new Map(before.slice(1).map((message, index) => [message.id, String(index)]))

    const userTurns = new Map(
      before.slice(1).map((message, index) => [String(index), message.turnId])
    )

    expect(editedModelTurns(before, before.slice(0, -1), modelTurns, userTurns, new Map())).toEqual(
      new Set(['1'])
    )
  })

  it('keeps an early batch on a new stream off a stopped stream’s unfinished call', () => {
    const { production } = foldBoth({
      prefix: 0,
      stages: [
        run({ turns: [turn({ batch: 'none' })], closing: 'error' }),
        run({ stream: 'same', turns: [turn({ call: 'none' })] }),
        run({
          opening: 'none',
          turns: [turn({ missedStart: true, stream: false, poll: true, batch: 'before' })]
        })
      ]
    })

    expect(cards(production)).toEqual(['call_0 Called turn 1', 'call_0 Completed turn ?'])
  })

  it('keeps checking a settled early poll before a missed start (#478)', () => {
    const script: Script = {
      prefix: 0,
      stages: [
        run({
          turns: [
            turn({ poll: true }),
            turn({ poll: true, batch: 'first' }),
            turn({ missedStart: true, batch: 'first', call: 'call_1' })
          ]
        })
      ]
    }

    expect(lostCardLimits.flatMap(limit => limit.exempt(deliveredTurns(script)))).toEqual([])
    expect(cards(foldBoth(script).production)).toEqual([
      'call_0 Completed turn ?',
      'call_0 Completed turn ?',
      'call_1 Completed turn 3'
    ])
  })

  it('checks earlier cards when a model event recovers the missed start before the batch (#478)', () => {
    for (const batch of ['before', 'midStream'] as const) {
      const script: Script = {
        prefix: 0,
        stages: [
          run({ turns: [turn({ batch: 'none' })], closing: 'none' }),
          run({ stream: 'same', opening: 'none', turns: [turn({ missedStart: true, batch })] })
        ]
      }

      expect(lostCardLimits.flatMap(limit => limit.exempt(deliveredTurns(script)))).toEqual([])
      expect(cards(foldBoth(script).production)).toEqual([
        'call_0 Called turn 1',
        'call_0 Completed turn 2'
      ])
    }
  })

  it('known limit: an early batch of a missed-start turn after an unfinished turn', () => {
    const script: Script = {
      prefix: 0,
      stages: [
        run({ turns: [turn({ stream: false, batch: 'none' })], closing: 'none' }),
        run({
          stream: 'same',
          opening: 'none',
          turns: [turn({ missedStart: true, stream: false, batch: 'first' })]
        })
      ]
    }

    // No exclusion from the one-card check, which per model turn cannot see it (the two cards sit
    // in the two turns' messages); the lost-card check exempts the first turn (`lostCardLimits`).
    expect(knownLimit(script)).toBeUndefined()

    // The batch took over the first turn's open call; the answer shows its call again.
    expect(cards(foldBoth(script).production)).toEqual([
      'call_0 Completed turn 2',
      'call_0 Called turn 2'
    ])
  })

  it('known limit: an untagged retry of a turn whose first start was missed', () => {
    const script: Script = {
      prefix: 0,
      stages: [
        run({
          opening: 'agentStart',
          turns: [
            turn({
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

    expect(knownLimit(script)).toEqual({ name: knownLimits[0].name, turns: [0] })

    // Both answers show, each with the call.
    expect(cards(foldBoth(script).production)).toEqual([
      'call_1 Called turn 1',
      'call_1 Called turn 1'
    ])
  })

  // Shrunk counterexample the property found (#447): the chat held repeated message ids.
  it('agrees when a delete edit removes the turn a later run streams into', () => {
    foldBoth({
      prefix: 0,
      stages: [
        {
          _tag: 'Run',
          stream: 'same',
          opening: 'user',
          turns: [],
          closing: 'pause',
          committed: 'last',
          replay: false
        },
        {
          _tag: 'Run',
          stream: 'same',
          opening: 'resume',
          turns: [
            turn({ call: 'call_1', stream: false, batch: 'none' }),
            turn({ stream: false, batch: 'before' }),
            turn({ stream: false, batch: 'none' })
          ],
          closing: 'none',
          committed: 'last',
          replay: false
        },
        {
          _tag: 'Run',
          stream: 'same',
          opening: 'user',
          turns: [],
          closing: 'end',
          committed: 'first',
          replay: true
        },
        {
          _tag: 'Run',
          stream: 'same',
          opening: 'none',
          turns: [
            turn({ call: 'none', attempts: 2, cut: 4, late: true, batch: 'none' }),
            turn({ call: 'none', cut: 1, missedStart: true, batch: 'before' }),
            turn({ cut: 6, late: true, missedStart: true, stream: false })
          ],
          closing: 'pause',
          committed: 'first',
          replay: false
        },
        { _tag: 'Edit', edit: 'delete', pick: 316 },
        {
          _tag: 'Run',
          stream: 'same',
          opening: 'resume',
          turns: [
            turn({
              call: 'none',
              attempts: 2,
              cut: 1,
              untagged: true,
              stream: false,
              batch: 'first'
            }),
            turn({
              call: 'none',
              cut: 7,
              late: true,
              missedStart: true,
              stream: false,
              batch: 'first'
            }),
            turn({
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
          _tag: 'Run',
          stream: 'new',
          opening: 'user',
          turns: [
            turn({ attempts: 2, cut: 6, late: true }),
            turn({ call: 'call_1', attempts: 3, cut: 3, batch: 'before' })
          ],
          closing: 'pause',
          committed: 'first',
          replay: false
        },
        {
          _tag: 'Run',
          stream: 'same',
          opening: 'resume',
          turns: [turn({ missedStart: true, attempts: 2, cut: 4 }), turn({ call: 'none' })],
          closing: 'end',
          committed: 'last',
          replay: true
        },
        { _tag: 'Edit', edit: 'delete', pick: 7 },
        {
          _tag: 'Run',
          stream: 'new',
          opening: 'user',
          turns: [
            turn({ batch: 'before', attempts: 2, cut: 8 }),
            turn({ untagged: true }),
            turn({ call: 'call_1', stream: false, batch: 'first' })
          ],
          closing: 'none',
          committed: 'last',
          replay: false
        },
        { _tag: 'Edit', edit: 'regenerate', pick: 11 },
        {
          _tag: 'Run',
          stream: 'same',
          opening: 'agentStart',
          turns: [turn({ missedStart: true, batch: 'before' })],
          closing: 'error',
          committed: 'last',
          replay: false
        },
        { _tag: 'Edit', edit: 'edit', pick: 3 },
        {
          _tag: 'Run',
          stream: 'new',
          opening: 'user',
          turns: [turn({ attempts: 2, cut: 5, late: true, batch: 'before' })],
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
