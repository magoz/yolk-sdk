import { Arbitrary, Effect, Equal, Match, Predicate, Result, Schema } from 'effect'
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
  StepEnd,
  UserMessage,
  UserMessageEvent,
  zeroAgentUsage,
  type AgentEvent,
  type AgentMessage
} from '@yolk-sdk/agent/protocol'
import { assertCoverage, makeCoverage } from '@yolk-sdk/model-testing/coverage'
import type { Model } from '@yolk-sdk/model-testing/model'
import { always } from '@yolk-sdk/model-testing/properties'
import {
  checkSimulation,
  fixtureCommands,
  propertySeeds,
  simulate
} from '@yolk-sdk/model-testing/run'
import { AgentChatAction } from '../../src/chat/chat-actions.ts'
import {
  initialAgentChatState,
  markChatTurnStart,
  reduceAgentChatState
} from '../../src/chat/chat-core.ts'
import { buildAgentChatMessages, toAgentMessages } from '../../src/chat/chat-messages.ts'
import type { AgentChatMessage, AgentChatState } from '../../src/chat/chat-schemas.ts'
import { chatInvariants, editedModelSteps, lostCards, settlesChat } from '../chat-invariants.ts'
import { propertyRuns, propertyTimeout } from './property-options'

/*
 * A simulation test of the chat projection's event fold (`reduceAgentChatState`), on
 * `@yolk-sdk/model-testing` (`patterns/MODEL_BASED_TESTING.md`). The fold is its own model: each
 * command sends the events a host would send for one step of a session (ask, steer, a model step
 * with tool calls from a pool of reused ids, call-only or with text, some polling the same call
 * across steps, the step's tool results, pause, resume, end, stop, a replay of the turn's events)
 * or applies an owner's edit (delete, edit, regenerate) to the real chat state, and the invariants
 * below are checked after every step.
 *
 * The reference is the transcript a host stores, derived from the documented protocol, not from the
 * fold: a user message when it arrives, and a steer when the host promotes it (`UserMessageEvent`,
 * `packages/agent/AGENTS.md` and the README); each model step's committed answer when the step
 * ends, the superseded executions removed (the 0.1.0-canary CHANGELOG entry on `executionId`, the
 * vercel-workflows README "One step, several executions"); each tool result when its batch
 * completes, a resumed turn settling the paused batch before its first model step (`run` in
 * `loop/run.ts`: `AgentStart`, then `makePendingToolResumeStream`). Edits apply to it by round, a
 * round being a user message and what follows it up to the next one, as the agent README documents
 * them ("Editing a chat": edit keeps the message's id and drops what follows, regenerate keeps the
 * user message and drops what follows, delete removes the round and keeps the later ones).
 *
 * Invariants:
 * - Lost cards: each model step of a turn seen live whose answer placed a call still shows a card
 *   holding it (`lostCards`, `Session.placed`), with no exemption: every event is tagged and no
 *   start is missed, so none of `chat-execution-output.property.test.ts`' `lostCardLimits`
 *   can arise. Reverting the `toolBatch` check cannot fail it
 *   here (the mark matters only for a missed or untagged start); letting the twin search span model
 *   steps (`placedTwinIndex` from the chat's start) fails it on polls.
 * - I1, I3, I4, the one-card-per-call check (and I7, the settled check, after every terminal a
 *   generated step sends, a stop in the middle of a model step among them, #449):
 *   `chatInvariants`, after every step. A stopped step's draft is the chat's own (the stop came
 *   before its answer, so no stored message holds it), and I6 sets it aside (`isAbortedDraft`).
 * - I2: delete, edit and regenerate leave every message before the target round as it was; delete
 *   removes exactly the target round, and the rounds after it stay as they were.
 * - I5: replaying the turn's events (same `eventId`s), its terminal among them or not, changes no
 *   message.
 * - I6: at `AgentEnd` and `AgentAwaitingInput`, the chat shows what `buildAgentChatMessages` shows
 *   for the stored transcript, under `shown` (the normalisation below).
 * - Round trip: there, `buildAgentChatMessages(toAgentMessages(chat))` shows the chat itself.
 *
 * What the generator leaves out on purpose (each is a by-design limit of a live fold, not a bug):
 * - a client that missed part of a turn: a turn is either seen live or only through its terminal
 *   (`seen: false`), because the terminal's turn messages are appended only to a chat that shows no
 *   answer to its last question;
 * - a steer, a stop or a resume in a turn seen only through its terminal: none of them is in the
 *   terminal's messages (the turn's created messages), so such a client cannot show them.
 */

// ---------------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------------

const pick = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000 }))

/** The owner asks a question, starting a turn; `seen: false`, the client sees only its terminal. */
const Ask = Schema.TaggedStruct('Ask', { seen: Schema.Boolean })

/** The owner sends a message while the turn runs; the host promotes it between steps. */
const Steer = Schema.TaggedStruct('Steer', {})

/** One model step: its calls come from a small pool, so steps reuse ids. */
const Step = Schema.TaggedStruct('Step', {
  calls: Schema.Literals(['none', 'call_0', 'call_1', 'both']),
  /** The model streams text and tool input before its answer (else only the answer: JSON). */
  stream: Schema.Boolean,
  /** Executions of the step: a second one supersedes the first, cut short. */
  attempts: Schema.Literals([1, 2]),
  /** The answer has text (else it is call-only, as a Gateway model answering in JSON gives it). */
  text: Schema.Boolean,
  /** The calls poll: their arguments are the same in every model step of the stream. */
  poll: Schema.Boolean
})

/** The tool batch of the last step runs: each call that has no result gets one. */
const Results = Schema.TaggedStruct('Results', {})

/** The turn pauses on a question for the first call without a result. */
const Pause = Schema.TaggedStruct('Pause', {})

/** The owner answers the pending question: the turn resumes, on its stream or a new one. */
const Resume = Schema.TaggedStruct('Resume', { stream: Schema.Literals(['same', 'new']) })

/** The turn ends (`AgentEnd`, with the turn's created messages). */
const End = Schema.TaggedStruct('End', {})

/**
 * The owner stops the turn (`AgentError` `aborted`): between steps, or `midStep`, in the middle of
 * a model step that has streamed some text and the start of a tool input.
 */
const Stop = Schema.TaggedStruct('Stop', { midStep: Schema.Boolean })

/** The client receives the turn's events again, with the same event ids (a reconnect). */
const Replay = Schema.TaggedStruct('Replay', {})

/** The owner deletes the round of the `pick`-th question. */
const Delete = Schema.TaggedStruct('Delete', { pick })

/** The owner edits the `pick`-th question; the chat drops what followed and a turn starts. */
const Edit = Schema.TaggedStruct('Edit', { pick, seen: Schema.Boolean })

/** The owner regenerates the answer to the `pick`-th question. */
const Regenerate = Schema.TaggedStruct('Regenerate', { pick, seen: Schema.Boolean })

const ChatCommand = Schema.Union([
  Ask,
  Steer,
  Step,
  Results,
  Pause,
  Resume,
  End,
  Stop,
  Replay,
  Delete,
  Edit,
  Regenerate
])

type ChatCommand = typeof ChatCommand.Type

// The response says what a step did, for the coverage gate; `Ignored` is a command the state has
// nothing for (every command is valid in every state).
type ChatResponse = {
  readonly _tag:
    | 'Ignored'
    | 'Started'
    | 'Steered'
    | 'Answered'
    /** A step of a turn seen live with two calls (`both`). */
    | 'AnsweredTwoCalls'
    /** A step of a turn seen live whose first execution a second superseded (`attempts: 2`). */
    | 'AnsweredSuperseded'
    /** A step of a turn seen live that streamed text and tool input. */
    | 'AnsweredStreamed'
    | 'AnsweredReusingId'
    /** A call-only answer of a turn seen live repeating an earlier step's call (a poll). */
    | 'AnsweredPollingCallOnly'
    | 'Completed'
    | 'Paused'
    | 'PausedAppending'
    | 'ResumedSameStream'
    | 'ResumedNewStream'
    | 'Ended'
    | 'EndedAppendingResults'
    /** A turn seen only through its terminal, whose messages carry a two-call step's results. */
    | 'EndedAppendingTwoResults'
    | 'Stopped'
    /** A stop in the middle of a model step: the terminal settles its draft (#449). */
    | 'StoppedMidStep'
    | 'Replayed'
    /** A replay whose events hold the turn's terminal (I5 then replays a settled turn). */
    | 'ReplayedTerminal'
    | 'Deleted'
    /** A delete with rounds after the deleted one, which must stay as they were (I2). */
    | 'DeletedWithLaterRounds'
    | 'Edited'
    | 'EditedUnseen'
    | 'Regenerated'
    | 'RegeneratedUnseen'
}

const respond = (tag: ChatResponse['_tag']): ChatResponse => ({ _tag: tag })

// ---------------------------------------------------------------------------------------------
// The session: the real chat beside the host's transcript
// ---------------------------------------------------------------------------------------------

type Turn =
  | { readonly _tag: 'Idle' }
  | {
      readonly _tag: 'Running'
      readonly streamId: string
      readonly step: number
      /** The client sees the turn's events, or only its terminal. */
      readonly seen: boolean
      /** The turn's created messages, as the loop's terminal events carry them. */
      readonly created: ReadonlyArray<AgentMessage>
      /** The last step's calls that have no result yet. */
      readonly pending: ReadonlyArray<ToolCall>
      /** Set while the turn waits for an answer to this question. */
      readonly paused: QuestionRequest | undefined
    }

type Session = {
  readonly chat: AgentChatState
  readonly transcript: ReadonlyArray<AgentMessage>
  readonly turn: Turn
  /** Events of the current stream since the client last restarted it, for `Replay`. */
  readonly log: ReadonlyArray<AgentEvent>
  readonly sequence: number
  readonly streams: number
  /** Call ids any earlier step used. */
  readonly usedCallIds: ReadonlyArray<string>
  /** The last event folded settled the turn (`settlesChat`), and which terminal it was. */
  readonly settledBy: 'AgentEnd' | 'AgentAwaitingInput' | 'AgentError' | undefined
  /**
   * The model step (`<streamId>:<step>`) of each chat message a model step's events or its tool
   * batch created, for `chatInvariants`' one-card-per-call check (polls repeat a call per step).
   */
  readonly modelSteps: ReadonlyMap<string, string>
  /**
   * The calls each live model step of a turn seen live placed (its committed answer's), and the
   * round it answers, for the lost-card check (`lostCards`): an edit removing that round's
   * messages removes the round.
   */
  readonly placed: ReadonlyMap<string, ReadonlyArray<ToolCall>>
  readonly userRounds: ReadonlyMap<string, string>
}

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

const built = (messages: ReadonlyArray<AgentMessage>) =>
  buildAgentChatMessages({
    messages,
    userDraft: '',
    assistantDraft: '',
    reasoningDraft: '',
    toolRuns: [],
    error: null
  })

const startSession = (exchanges: number): Session => {
  const transcript = history(exchanges)

  return {
    chat: markChatTurnStart({ ...initialAgentChatState, chatMessages: built(transcript) }),
    transcript,
    turn: { _tag: 'Idle' },
    log: [],
    sequence: 0,
    streams: 0,
    // History calls alternate `call_0` and `call_1`.
    usedCallIds: ['call_0', 'call_1'].slice(0, Math.min(exchanges, 2)),
    settledBy: undefined,
    modelSteps: new Map(),
    placed: new Map(),
    userRounds: new Map()
  }
}

const terminalTag = (event: AgentEvent): Session['settledBy'] =>
  Match.value(event).pipe(
    Match.withReturnType<Session['settledBy']>(),
    Match.tag('AgentEnd', () => 'AgentEnd'),
    Match.tag('AgentAwaitingInput', () => 'AgentAwaitingInput'),
    Match.tag('AgentError', () => 'AgentError'),
    Match.orElse(() => undefined)
  )

/** Folds `event` into the chat, logs it for `Replay`, and records whether it settled the turn. */
const deliver = (session: Session, event: AgentEvent): Session => ({
  ...session,
  chat: reduceAgentChatState(session.chat, AgentChatAction.Event({ event, nowMs: 1 })),
  log: [...session.log, event],
  settledBy: settlesChat(session.chat, event) ? terminalTag(event) : undefined
})

/**
 * Folds `events` (`deliver`); the messages they create belong to `modelStep` when it is given (a
 * model step's events or its tool batch), else to no known model step.
 */
const deliverAll = (
  session: Session,
  events: ReadonlyArray<AgentEvent>,
  modelStep?: string
): Session => {
  const before = new Set(session.chat.chatMessages.map(message => message.id))
  const delivered = events.reduce(deliver, { ...session, settledBy: undefined })
  const modelSteps = new Map(delivered.modelSteps)

  for (const message of delivered.chat.chatMessages) {
    if (before.has(message.id)) continue

    if (modelStep === undefined) modelSteps.delete(message.id)
    else modelSteps.set(message.id, modelStep)
  }

  return { ...delivered, modelSteps }
}

/** The next event id, and the session that took it. */
const nextEventId = (session: Session): [string, Session] => [
  `event-${session.sequence + 1}`,
  { ...session, sequence: session.sequence + 1 }
]

/** A host event (no `executionId`) of the stream: user messages, batches, pauses, terminals. */
const hostEvent = (
  session: Session,
  streamId: string,
  make: (identity: { readonly eventId: string; readonly streamId: string }) => AgentEvent
): [AgentEvent, Session] => {
  const [eventId, next] = nextEventId(session)

  return [make({ eventId, streamId }), next]
}

const newStream = (session: Session): [string, Session] => [
  `stream-${session.streams + 1}`,
  { ...session, streams: session.streams + 1 }
]

/** Starts a turn on a new stream: `AgentStart`, after `opening` (a promoted user message). */
const startTurn = (session: Session, seen: boolean, opening: UserMessage | undefined): Session => {
  const [streamId, withStream] = newStream(session)
  let next: Session = { ...withStream, settledBy: undefined }
  const events: Array<AgentEvent> = []

  if (opening !== undefined) {
    const [event, after] = hostEvent(next, streamId, identity =>
      UserMessageEvent.make({ ...identity, message: opening })
    )

    events.push(event)
    next = after
  }

  const [start, afterStart] = hostEvent(next, streamId, identity => AgentStart.make(identity))

  events.push(start)
  next = afterStart

  // A client that sees only the turn's terminal still has the question it asked.
  const delivered = deliverAll(next, seen ? events : events.slice(0, opening === undefined ? 0 : 1))

  return {
    ...delivered,
    transcript: opening === undefined ? next.transcript : [...next.transcript, opening],
    turn: {
      _tag: 'Running',
      streamId,
      step: 0,
      seen,
      created: [],
      pending: [],
      paused: undefined
    }
  }
}

const stepCalls = (command: typeof Step.Type, streamId: string, step: number) =>
  Match.value(command.calls)
    .pipe(
      Match.when('none', () => []),
      Match.when('both', () => ['call_0', 'call_1']),
      Match.orElse(id => [id])
    )
    .map(id =>
      ToolCall.make({
        id,
        name: 'search',
        params: command.poll ? { streamId } : { streamId, step }
      })
    )

/** One model step's events: a superseded first execution cut short, then the committed one. */
const modelStepEvents = (
  session: Session,
  command: typeof Step.Type,
  streamId: string,
  step: number,
  calls: ReadonlyArray<ToolCall>
): [ReadonlyArray<AgentEvent>, AssistantAgentMessage, Session] => {
  let next = session
  const events: Array<AgentEvent> = []

  const answerOf = (attempt: number) =>
    AssistantAgentMessage.make({
      parts: [
        ...(command.text || calls.length === 0
          ? [AssistantTextPart.make({ content: `answer ${streamId}.${step}.${attempt}` })]
          : []),
        ...calls.map(call => HostToolCallPart.make({ call }))
      ]
    })

  for (let attempt = 1; attempt <= command.attempts; attempt += 1) {
    const executionId = `${streamId}:${step}:${attempt}`
    const committed = attempt === command.attempts

    const ids = () => {
      const [eventId, after] = nextEventId(next)
      next = after

      return { eventId, streamId, executionId, executionStep: step }
    }

    const answer = answerOf(attempt)

    events.push(LLMStreamStart.make({ ...ids(), step }))

    if (command.stream) {
      if (command.text || calls.length === 0) {
        events.push(LLMTextDelta.make({ ...ids(), text: `answer ${streamId}.${step}.` }))
        events.push(LLMTextDelta.make({ ...ids(), text: `${attempt}` }))
      }

      for (const call of calls) {
        events.push(ToolInputStart.make({ ...ids(), id: call.id, name: call.name }))
        events.push(ToolInputDelta.make({ ...ids(), id: call.id, delta: '{}' }))
        events.push(ToolInputEnd.make({ ...ids(), call }))
      }
    }

    // A superseded execution stops after its stream start (and its deltas).
    if (!committed) continue

    events.push(AssistantMessageEvent.make({ ...ids(), message: answer }))
    events.push(LLMStreamEnd.make({ ...ids(), step }))
    events.push(StepEnd.make({ ...ids(), step, reason: calls.length === 0 ? 'stop' : 'tool_use' }))
  }

  return [events, answerOf(command.attempts), next]
}

/** The text a stopped model step streamed before its stop (`isAbortedDraft`). */
const abortedDraftText = (streamId: string, step: number) => `aborted draft ${streamId}.${step}`

/**
 * The events of a model step the owner stops in the middle (`Stop` `midStep`): its start, some
 * text, and the start of a tool input for a call id earlier steps may have used. The stop comes
 * before the answer, so the stored transcript never holds the draft.
 */
const abortedDraftEvents = (
  session: Session,
  turn: Extract<Turn, { readonly _tag: 'Running' }>
): [ReadonlyArray<AgentEvent>, Session] => {
  const step = turn.step + 1
  let next = session

  const ids = () => {
    const [eventId, after] = nextEventId(next)
    next = after

    return {
      eventId,
      streamId: turn.streamId,
      executionId: `${turn.streamId}:${step}:1`,
      executionStep: step
    }
  }

  const events = [
    LLMStreamStart.make({ ...ids(), step }),
    LLMTextDelta.make({ ...ids(), text: abortedDraftText(turn.streamId, step) }),
    ToolInputStart.make({ ...ids(), id: 'call_0', name: 'search' })
  ]

  return [events, next]
}

// ---------------------------------------------------------------------------------------------
// Edits, on the chat and on the transcript
// ---------------------------------------------------------------------------------------------

/** A chat message or a stored message the owner wrote. */
const isQuestion = (message: AgentChatMessage | AgentMessage) =>
  Predicate.isTagged(message, 'User') || ('role' in message && message.role === 'user')

/** The index of the `k`-th user message (wrapping), or undefined when there is none. */
const nthUserIndex = (messages: ReadonlyArray<AgentChatMessage | AgentMessage>, k: number) => {
  const users = messages.flatMap((message, index) => (isQuestion(message) ? [index] : []))

  return users.length === 0 ? undefined : users[k % users.length]
}

/** The end of the round that starts at `start`: the next user message, or the end. */
const roundEnd = (messages: ReadonlyArray<AgentChatMessage | AgentMessage>, start: number) => {
  const next = messages.findIndex((message, index) => index > start && isQuestion(message))

  return next === -1 ? messages.length : next
}

type EditKind = 'Delete' | 'Edit' | 'Regenerate'

const editedContent = (k: number) => `edited ${k}`

/** The transcript after an edit of the round at `start` (the agent README's "Editing a chat"). */
const editTranscript = (
  transcript: ReadonlyArray<AgentMessage>,
  kind: EditKind,
  start: number,
  k: number
): ReadonlyArray<AgentMessage> =>
  Match.value(kind).pipe(
    Match.when('Delete', () => [
      ...transcript.slice(0, start),
      ...transcript.slice(roundEnd(transcript, start))
    ]),
    Match.when('Edit', () => [
      ...transcript.slice(0, start),
      UserMessage.make({ content: editedContent(k) })
    ]),
    Match.when('Regenerate', () => transcript.slice(0, start + 1)),
    Match.exhaustive
  )

const editAction = (kind: EditKind, target: AgentChatMessage, k: number) =>
  Match.value(kind).pipe(
    Match.when('Delete', () => AgentChatAction.DeleteRound({ messageId: target.id })),
    Match.when('Edit', () =>
      AgentChatAction.EditUserMessage({ messageId: target.id, content: editedContent(k) })
    ),
    Match.when('Regenerate', () => AgentChatAction.RegenerateFrom({ messageId: target.id })),
    Match.exhaustive
  )

/** Forget only the model steps whose messages the edit removed. */
const forgetEditedSteps = (
  session: Session,
  after: ReadonlyArray<AgentChatMessage>
): Pick<Session, 'placed' | 'userRounds'> => {
  const removed = editedModelSteps(
    session.chat.chatMessages,
    after,
    session.modelSteps,
    session.userRounds,
    session.placed
  )

  const live = [...session.userRounds].filter(([step]) => !removed.has(step))
  const steps = new Set(live.map(([step]) => step))

  return {
    placed: new Map([...session.placed].filter(([step]) => steps.has(step))),
    userRounds: new Map(live)
  }
}

const applyEdit = (
  session: Session,
  kind: EditKind,
  k: number,
  seen: boolean
): [Session, ChatResponse] => {
  const chatIndex = nthUserIndex(session.chat.chatMessages, k)
  const transcriptIndex = nthUserIndex(session.transcript, k)
  const target = chatIndex === undefined ? undefined : session.chat.chatMessages[chatIndex]

  if (
    !Predicate.isTagged(session.turn, 'Idle') ||
    target === undefined ||
    transcriptIndex === undefined
  )
    return [session, respond('Ignored')]

  const chat = reduceAgentChatState(session.chat, editAction(kind, target, k))

  const edited: Session = {
    ...session,
    chat,
    transcript: editTranscript(session.transcript, kind, transcriptIndex, k),
    settledBy: undefined,
    ...forgetEditedSteps(session, chat.chatMessages)
  }

  if (kind === 'Delete')
    return [
      edited,
      respond(
        roundEnd(session.transcript, transcriptIndex) < session.transcript.length
          ? 'DeletedWithLaterRounds'
          : 'Deleted'
      )
    ]

  // Edit and regenerate restart the client's stream; the host runs again on a new one.
  return [
    startTurn({ ...edited, log: [] }, seen, undefined),
    respond(
      kind === 'Edit'
        ? seen
          ? 'Edited'
          : 'EditedUnseen'
        : seen
          ? 'Regenerated'
          : 'RegeneratedUnseen'
    )
  ]
}

// ---------------------------------------------------------------------------------------------
// The step
// ---------------------------------------------------------------------------------------------

/**
 * A model step or an end while the last step's calls wait for results runs that batch first, as the
 * loop does; the response is the second step's.
 */
const advance = (session: Session, command: ChatCommand): [Session, ChatResponse] => {
  const turn = session.turn

  if (
    (Predicate.isTagged(command, 'Step') || Predicate.isTagged(command, 'End')) &&
    Predicate.isTagged(turn, 'Running') &&
    turn.paused === undefined &&
    turn.pending.length > 0
  )
    return stepOnce(stepOnce(session, Results.make({}))[0], command)

  return stepOnce(session, command)
}

const stepOnce = (session: Session, command: ChatCommand): [Session, ChatResponse] => {
  const turn = session.turn
  const ignored: [Session, ChatResponse] = [session, respond('Ignored')]

  return Match.valueTags(command, {
    Ask: ({ seen }): [Session, ChatResponse] =>
      !Predicate.isTagged(turn, 'Idle')
        ? ignored
        : [
            startTurn(session, seen, UserMessage.make({ content: `ask ${session.sequence + 1}` })),
            respond('Started')
          ],

    Steer: (): [Session, ChatResponse] => {
      if (
        !Predicate.isTagged(turn, 'Running') ||
        !turn.seen ||
        turn.paused !== undefined ||
        turn.pending.length > 0
      )
        return ignored

      const message = UserMessage.make({ content: `steer ${session.sequence + 1}` })

      const [event, next] = hostEvent(session, turn.streamId, identity =>
        UserMessageEvent.make({ ...identity, message })
      )

      return [
        {
          ...deliverAll(next, [event]),
          transcript: [...next.transcript, message]
        },
        respond('Steered')
      ]
    },

    Step: (stepCommand): [Session, ChatResponse] => {
      if (!Predicate.isTagged(turn, 'Running') || turn.paused !== undefined) return ignored

      const step = turn.step + 1
      const calls = stepCalls(stepCommand, turn.streamId, step)

      const [events, answer, next] = modelStepEvents(
        session,
        stepCommand,
        turn.streamId,
        step,
        calls
      )

      const reused = calls.some(call => session.usedCallIds.includes(call.id))

      // A call-only answer polling a call an earlier step of the stream made (same arguments).
      const polledAgain =
        !stepCommand.text &&
        stepCommand.poll &&
        calls.length > 0 &&
        turn.created.some(
          message =>
            Predicate.isTagged(message, 'Assistant') &&
            message.parts.some(
              part =>
                Predicate.isTagged(part, 'HostToolCall') &&
                calls.some(call => Equal.equals(call, part.call))
            )
        )

      const stepKey = `${turn.streamId}:${step}`

      const delivered = turn.seen
        ? deliverAll(next, events, stepKey)
        : { ...next, settledBy: undefined }

      // A turn seen live: its answer placed its calls (`lostCards`).
      const answering = delivered.chat.chatMessages.find(
        message => delivered.modelSteps.get(message.id) === stepKey
      )

      const places = turn.seen && calls.length > 0

      const placed = places ? new Map([...delivered.placed, [stepKey, calls]]) : delivered.placed

      const userRounds = places
        ? new Map([
            ...delivered.userRounds,
            [stepKey, answering?.roundId ?? delivered.chat.chatMessages.at(-1)?.roundId ?? '']
          ])
        : delivered.userRounds

      return [
        {
          ...delivered,
          placed,
          userRounds,
          transcript: [...next.transcript, answer],
          usedCallIds: [...new Set([...session.usedCallIds, ...calls.map(call => call.id)])],
          turn: { ...turn, step, created: [...turn.created, answer], pending: calls }
        },
        respond(
          turn.seen && polledAgain
            ? 'AnsweredPollingCallOnly'
            : turn.seen && calls.length === 2
              ? 'AnsweredTwoCalls'
              : turn.seen && stepCommand.attempts === 2
                ? 'AnsweredSuperseded'
                : turn.seen && stepCommand.stream
                  ? 'AnsweredStreamed'
                  : reused
                    ? 'AnsweredReusingId'
                    : 'Answered'
        )
      ]
    },

    Results: (): [Session, ChatResponse] => {
      if (
        !Predicate.isTagged(turn, 'Running') ||
        turn.paused !== undefined ||
        turn.pending.length === 0
      )
        return ignored

      let next = session
      const events: Array<AgentEvent> = []
      const results: Array<ToolResultMessage> = []

      for (const call of turn.pending) {
        const content = `result ${turn.streamId}.${turn.step}.${call.id}`

        const [started, afterStart] = hostEvent(next, turn.streamId, identity =>
          ToolExecutionStarted.make({ ...identity, call })
        )

        const [completed, afterCompleted] = hostEvent(afterStart, turn.streamId, identity =>
          ToolExecutionCompleted.make({
            ...identity,
            call,
            result: ToolResult.make({ toolCallId: call.id, content })
          })
        )

        events.push(started, completed)
        results.push(ToolResultMessage.make({ toolCallId: call.id, content }))
        next = afterCompleted
      }

      const delivered = turn.seen
        ? deliverAll(next, events, `${turn.streamId}:${turn.step}`)
        : { ...next, settledBy: undefined }

      return [
        {
          ...delivered,
          transcript: [...next.transcript, ...results],
          turn: { ...turn, created: [...turn.created, ...results], pending: [] }
        },
        respond('Completed')
      ]
    },

    Pause: (): [Session, ChatResponse] => {
      const [call] = Predicate.isTagged(turn, 'Running') ? turn.pending : []

      if (!Predicate.isTagged(turn, 'Running') || turn.paused !== undefined || call === undefined)
        return ignored

      const request = QuestionRequest.make({
        requestId: `question:${call.id}:${session.sequence + 1}`,
        toolCallId: call.id,
        call,
        questions: [QuestionPrompt.make({ id: 'choice', prompt: 'Go on?' })]
      })

      const [asked, afterAsk] = hostEvent(session, turn.streamId, identity =>
        QuestionRequested.make({ ...identity, request })
      )

      const [awaiting, afterAwait] = hostEvent(afterAsk, turn.streamId, identity =>
        AgentAwaitingInput.make({
          ...identity,
          requests: [request],
          messages: turn.created,
          steps: turn.step,
          usage: zeroAgentUsage
        })
      )

      const delivered = deliverAll(afterAwait, turn.seen ? [asked, awaiting] : [awaiting])
      const appending = !turn.seen && turn.created.length > 0

      return [
        { ...delivered, turn: { ...turn, paused: request } },
        respond(appending ? 'PausedAppending' : 'Paused')
      ]
    },

    Resume: ({ stream }): [Session, ChatResponse] => {
      if (!Predicate.isTagged(turn, 'Running') || turn.paused === undefined) return ignored

      const request = turn.paused

      const [streamId, withStream] =
        stream === 'new' ? newStream(session) : [turn.streamId, session]

      const [start, afterStart] = hostEvent(withStream, streamId, identity =>
        AgentStart.make(identity)
      )

      const [answered, afterAnswer] = hostEvent(afterStart, streamId, identity =>
        QuestionAnswered.make({
          ...identity,
          response: QuestionResponse.make({
            requestId: request.requestId,
            toolCallId: request.toolCallId,
            outcome: 'answered',
            source: 'user',
            answers: [QuestionAnswer.make({ questionId: 'choice', customAnswer: 'yes' })]
          })
        })
      )

      // The resumed batch settles the answered call first (`run` in `loop/run.ts`: the loop
      // resumes with `AgentStart`, then the paused batch's answers, starts and results,
      // `makePendingToolResumeStream`).
      const call = request.call
      const content = `answered ${request.requestId}`

      const [started, afterStarted] = hostEvent(afterAnswer, streamId, identity =>
        ToolExecutionStarted.make({ ...identity, call })
      )

      const [completed, afterCompleted] = hostEvent(afterStarted, streamId, identity =>
        ToolExecutionCompleted.make({
          ...identity,
          call,
          result: ToolResult.make({ toolCallId: call.id, content })
        })
      )

      const result = ToolResultMessage.make({ toolCallId: call.id, content })

      // A resumed turn is seen live: the chat already answers its question, so a terminal's turn
      // messages would not be appended (`appendTurnMessagesIfEmpty`).
      return [
        {
          ...deliverAll(
            afterCompleted,
            [start, answered, started, completed],
            `${turn.streamId}:${turn.step}`
          ),
          transcript: [...afterCompleted.transcript, result],
          turn: {
            ...turn,
            streamId,
            step: stream === 'new' ? 0 : turn.step,
            seen: true,
            created: [result],
            pending: turn.pending.filter(pending => pending.id !== call.id),
            paused: undefined
          }
        },
        respond(stream === 'new' ? 'ResumedNewStream' : 'ResumedSameStream')
      ]
    },

    End: (): [Session, ChatResponse] => {
      if (!Predicate.isTagged(turn, 'Running') || turn.paused !== undefined) return ignored

      const [end, next] = hostEvent(session, turn.streamId, identity =>
        AgentEnd.make({
          ...identity,
          messages: turn.created,
          steps: turn.step,
          usage: zeroAgentUsage
        })
      )

      const appendedResults = turn.seen
        ? 0
        : Math.max(
            0,
            ...turn.created.map(message =>
              Predicate.isTagged(message, 'Assistant')
                ? message.parts.filter(part => Predicate.isTagged(part, 'HostToolCall')).length
                : 0
            )
          )

      return [
        { ...deliverAll(next, [end]), turn: { _tag: 'Idle' } },
        respond(
          appendedResults >= 2
            ? 'EndedAppendingTwoResults'
            : !turn.seen && turn.created.some(message => Predicate.isTagged(message, 'ToolResult'))
              ? 'EndedAppendingResults'
              : 'Ended'
        )
      ]
    },

    Stop: ({ midStep }): [Session, ChatResponse] => {
      if (!Predicate.isTagged(turn, 'Running') || !turn.seen) return ignored

      // Mid-step only where the loop would start a model step: no question pending, no call
      // waiting for its result.
      const draft = midStep && turn.paused === undefined && turn.pending.length === 0
      const [draftEvents, afterDraft] = draft ? abortedDraftEvents(session, turn) : [[], session]

      const [stopped, next] = hostEvent(afterDraft, turn.streamId, identity =>
        AgentError.make({
          ...identity,
          code: 'aborted',
          message: 'Stopped',
          retryable: false,
          abortReason: 'user'
        })
      )

      return [
        {
          ...deliverAll(
            next,
            [...draftEvents, stopped],
            draft ? `${turn.streamId}:${turn.step + 1}` : undefined
          ),
          turn: { _tag: 'Idle' }
        },
        respond(draft ? 'StoppedMidStep' : 'Stopped')
      ]
    },

    Replay: (): [Session, ChatResponse] => {
      if (session.log.length === 0) return ignored

      // The same events again: the log is not extended.
      const replayed = session.log.reduce(
        (chat, event) => reduceAgentChatState(chat, AgentChatAction.Event({ event, nowMs: 1 })),
        session.chat
      )

      const terminal = session.log.some(event => terminalTag(event) !== undefined)

      return [
        { ...session, chat: replayed, settledBy: undefined },
        respond(terminal ? 'ReplayedTerminal' : 'Replayed')
      ]
    },

    Delete: ({ pick: k }) => applyEdit(session, 'Delete', k, true),
    Edit: ({ pick: k, seen }) => applyEdit(session, 'Edit', k, seen),
    Regenerate: ({ pick: k, seen }) => applyEdit(session, 'Regenerate', k, seen)
  })
}

// ---------------------------------------------------------------------------------------------
// The normalisation (I6) and the invariants
// ---------------------------------------------------------------------------------------------

/** A failed or stopped turn's notice, as `markChatError` writes it. */
const isTurnNotice = (message: AgentChatMessage | undefined) =>
  message !== undefined &&
  message.role === 'system' &&
  message.parts.length > 0 &&
  message.parts.every(part => Predicate.isTagged(part, 'Error'))

/**
 * A stopped model step's draft as the stop settled it (#449): its text, done, and no tool input (a
 * terminal drops input that never ended). It is the chat's own: the stop came before the step's
 * answer, so no stored message holds it.
 */
const isAbortedDraft = (message: AgentChatMessage) =>
  message.role === 'assistant' &&
  message.parts.length === 1 &&
  message.parts.every(
    part =>
      Predicate.isTagged(part, 'Text') &&
      part.state === 'done' &&
      Predicate.isString(part.content) &&
      part.content.startsWith('aborted draft ')
  )

/**
 * The chat without the latest turn's notice (`isTurnNotice`) when it is the chat's last message,
 * and without stopped steps' drafts (`isAbortedDraft`): they are the chat's own, no stored message
 * holds them, and the notice belongs to no question's round. Nothing else is dropped: an empty
 * message, a draft still streaming or holding tool input, or a notice a later message follows (a
 * stale one), fails I6.
 */
const withoutNotices = (messages: ReadonlyArray<AgentChatMessage>) => {
  const drafts = messages.filter(message => !isAbortedDraft(message))

  return isTurnNotice(drafts.at(-1)) ? drafts.slice(0, -1) : drafts
}

/**
 * What a chat shows, for comparing a live fold with a chat built from stored messages. Dropped:
 * message and part ids, sequences, envelopes and timings (a built chat numbers from 0, a live one
 * from its events), and a turn's error notice. Rounds compare by position (the n-th round id the
 * chat names). A call shows as `done` with its result, `errored`, or `waiting`: a call asked a
 * question, answered, running or just called all wait for their result, and the stored transcript
 * cannot tell those apart.
 */
type ShownPart =
  | { readonly text: unknown }
  | { readonly reasoning: unknown }
  | { readonly call: string; readonly name: string; readonly done: unknown }
  | { readonly call: string; readonly name: string; readonly errored: string }
  | { readonly call: string; readonly name: string; readonly waiting: true }
  | { readonly result: string; readonly content: unknown }
  | { readonly error: string }

const shownPart = (part: AgentChatMessage['parts'][number]): ReadonlyArray<ShownPart> =>
  Match.value(part).pipe(
    Match.withReturnType<ReadonlyArray<ShownPart>>(),
    Match.tagsExhaustive({
      Text: text => [{ text: text.content }],
      Reasoning: reasoning => [{ reasoning: reasoning.text }],
      ToolCall: ({ call, state }) => [
        Predicate.isTagged(state, 'Completed') || Predicate.isTagged(state, 'Accepted')
          ? { call: call.id, name: call.name, done: state.result.content }
          : Predicate.isTagged(state, 'Errored')
            ? { call: call.id, name: call.name, errored: state.message }
            : { call: call.id, name: call.name, waiting: true }
      ],
      ToolResult: result => [{ result: result.toolCallId, content: result.content }],
      Error: error => [{ error: error.message }]
    })
  )

const shown = (messages: ReadonlyArray<AgentChatMessage>) => {
  const rounds: Array<string> = []

  const roundOf = (roundId: string) => {
    if (!rounds.includes(roundId)) rounds.push(roundId)

    return rounds.indexOf(roundId)
  }

  return withoutNotices(messages).map(message => ({
    role: message.role,
    round: roundOf(message.roundId),
    parts: message.parts.flatMap(shownPart)
  }))
}

const failureMessage = (error: unknown) =>
  Predicate.hasProperty(error, 'message') && Predicate.isString(error.message)
    ? error.message
    : String(error)

/**
 * `chatInvariants` as a named failure instead of a thrown assertion, so the run shrinks. Every
 * terminal settles, a stop in the middle of a model step too (#449). The one-card-per-call check
 * runs per model step (`Session.modelSteps`), so call-only answers polling the same call each keep
 * their card; every model event here carries its `executionId` and no start is missed, so it
 * applies in full: this generator reaches none of the chat's known limits (`knownLimits` in
 * `chat-execution-output.property.test.ts`).
 */
const brokenChatInvariant = (session: Session) => {
  const settled = session.settledBy !== undefined

  const checked = Result.try(() =>
    chatInvariants(session.chat, { settled, modelSteps: session.modelSteps })
  )

  if (Result.isFailure(checked)) {
    return `chat.invariants: ${failureMessage(checked.failure).split('\n')[0]}`
  }

  // Each model step whose answer placed a call still shows a card holding it, with no exemption:
  // every event is tagged and no start is missed.
  const lost = lostCards(session.chat.chatMessages, session.placed)

  return lost.length === 0 ? undefined : `chat.lost-cards: ${lost.join('; ')}`
}

const atRest = (session: Session) =>
  session.settledBy === 'AgentEnd' || session.settledBy === 'AgentAwaitingInput'

/** The first message two chats show differently (`shown`), live against expected. */
const firstDifference = (
  live: ReadonlyArray<AgentChatMessage>,
  expected: ReadonlyArray<AgentChatMessage>
) => {
  const left = shown(live).map(message => JSON.stringify(message))
  const right = shown(expected).map(message => JSON.stringify(message))

  const index = Array.from({ length: Math.max(left.length, right.length) }, (_, at) => at).find(
    at => left[at] !== right[at]
  )

  return index === undefined
    ? undefined
    : `message ${index}: live ${left[index] ?? 'none'}, expected ${right[index] ?? 'none'}`
}

const invariant = (session: Session) => {
  const chat = brokenChatInvariant(session)

  if (chat !== undefined) return chat

  if (!atRest(session)) return undefined

  const stored = firstDifference(session.chat.chatMessages, built(session.transcript))

  if (stored !== undefined) return `chat.matches-stored-transcript (I6): ${stored}`

  const roundTrip = firstDifference(
    session.chat.chatMessages,
    built(toAgentMessages(session.chat.chatMessages))
  )

  return roundTrip === undefined ? undefined : `chat.toAgentMessages-round-trips: ${roundTrip}`
}

const ids = (messages: ReadonlyArray<AgentChatMessage>) => messages.map(message => message.id)

/** The edit a response reports, if any. */
const editKindOf = (response: ChatResponse): EditKind | undefined =>
  Match.value(response).pipe(
    Match.withReturnType<EditKind | undefined>(),
    Match.tag('Deleted', 'DeletedWithLaterRounds', () => 'Delete'),
    Match.tag('Edited', 'EditedUnseen', () => 'Edit'),
    Match.tag('Regenerated', 'RegeneratedUnseen', () => 'Regenerate'),
    Match.orElse(() => undefined)
  )

/**
 * I2: an edit leaves what comes before its target round, and delete the rounds after it, as they
 * were (turn notices aside, `withoutNotices`).
 */
const editsTouchOnlyTheirRound = always<Session, ChatCommand, ChatResponse>(
  'chat.edits-touch-only-their-round (I2)',
  ({ before, command, response, after }) => {
    const kind = editKindOf(response)

    if (kind === undefined) return true

    const k =
      Predicate.isTagged(command, 'Delete') ||
      Predicate.isTagged(command, 'Edit') ||
      Predicate.isTagged(command, 'Regenerate')
        ? command.pick
        : 0

    const prior = withoutNotices(before.chat.chatMessages)
    const next = withoutNotices(after.chat.chatMessages)
    const start = nthUserIndex(prior, k)

    if (start === undefined) return false

    const kept = prior.slice(0, start)
    const keptSame = kept.every((message, index) => next[index] === message)

    return Match.value(kind).pipe(
      Match.when('Delete', () => {
        const rest = prior.slice(roundEnd(prior, start))

        return (
          keptSame &&
          next.length === kept.length + rest.length &&
          rest.every((message, index) => next[kept.length + index] === message)
        )
      }),
      Match.when('Edit', () => {
        const edited = next[start]

        return (
          keptSame &&
          next.length >= start + 1 &&
          edited?.id === prior[start]?.id &&
          JSON.stringify(shown(next.slice(start, start + 1))[0]?.parts) ===
            JSON.stringify([{ text: editedContent(k) }]) &&
          // Nothing of the old steps survives the edit.
          !ids(prior.slice(start + 1)).some(id => ids(next).includes(id))
        )
      }),
      Match.orElse(
        () =>
          keptSame &&
          next[start] === prior[start] &&
          !ids(prior.slice(start + 1)).some(id => ids(next).includes(id))
      )
    )
  }
)

/**
 * I5: the turn's events again, with the same ids, change no message: a replay that holds the turn's
 * terminal (`ReplayedTerminal`, nearly every replay after a session's first terminal) as much as
 * one that does not (`Replayed`).
 */
const replayChangesNothing = always<Session, ChatCommand, ChatResponse>(
  'chat.replay-changes-nothing (I5)',
  ({ before, response, after }) =>
    !(
      Predicate.isTagged(response, 'Replayed') || Predicate.isTagged(response, 'ReplayedTerminal')
    ) || JSON.stringify(after.chat.chatMessages) === JSON.stringify(before.chat.chatMessages)
)

const chatFold = (exchanges: number): Model<Session, ChatCommand, ChatResponse, null> => ({
  initial: startSession(exchanges),
  step: (session, command) => {
    const [state, response] = advance(session, command)

    return { state, response }
  },
  observe: () => null,
  invariant,
  label: session => session.turn._tag
})

const Draw = Schema.Struct({
  /** Which command, by the weights below (taken modulo their total). */
  kind: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 999 })),
  seen: Schema.Boolean,
  calls: Step.fields.calls,
  stream: Schema.Boolean,
  attempts: Step.fields.attempts,
  text: Step.fields.text,
  poll: Step.fields.poll,
  resumeStream: Resume.fields.stream,
  pick
})

type Draw = typeof Draw.Type

const stepOf = (draw: Draw) =>
  Step.make({
    calls: draw.calls,
    stream: draw.stream,
    attempts: draw.attempts,
    text: draw.text,
    poll: draw.poll
  })

/**
 * Commands weighted toward a session's life cycle (a step, its results, an end, the next question),
 * with the rarer ones mixed in. `kind` shrinks toward 0, the commonest command.
 */
const weights: ReadonlyArray<readonly [number, (draw: Draw) => ChatCommand]> = [
  [20, draw => stepOf(draw)],
  [6, () => Results.make({})],
  [14, () => End.make({})],
  [16, draw => Ask.make({ seen: draw.seen })],
  [10, () => Pause.make({})],
  [10, draw => Resume.make({ stream: draw.resumeStream })],
  [6, () => Steer.make({})],
  [5, () => Replay.make({})],
  // A stop mid-step needs a turn seen live with no call pending; at weight 4 the generated sessions
  // reached it too rarely for the coverage gate (`Stop->StoppedMidStep`), so 6.
  [6, draw => Stop.make({ midStep: draw.stream })],
  [5, draw => Delete.make({ pick: draw.pick })],
  [5, draw => Edit.make({ pick: draw.pick, seen: draw.seen })],
  [5, draw => Regenerate.make({ pick: draw.pick, seen: draw.seen })]
]

const totalWeight = weights.reduce((total, [weight]) => total + weight, 0)

const commandOf = (draw: Draw): ChatCommand => {
  let rest = draw.kind % totalWeight

  for (const [weight, make] of weights) {
    if (rest < weight) return make(draw)

    rest -= weight
  }

  return stepOf(draw)
}

const commands = Arbitrary.array(Arbitrary.map(Arbitrary.schema(Draw), commandOf), {
  minLength: 12,
  maxLength: 30
})

const properties = [editsTouchOnlyTheirRound, replayChangesNothing]

// A session is a long sequence and one run takes about a millisecond: 200 runs keep the coverage
// gate met, and `PROPERTY_RUNS` is a floor over them (`patterns/MODEL_BASED_TESTING.md`).
const sessionRuns = Math.max(200, propertyRuns)

/**
 * Counterexamples this suite found on the code before #448, shrunk by hand from the generated runs'
 * fixtures and replayed before every generated run (ADR 0016):
 * - `repeatedIds`, on `3db34d8a` (before #448): two turns seen only through their terminals. The
 *   second turn's appended answer is built from sequence 0 and repeats the first one's id (I1);
 *   after a history, a single such turn already lands in `round-0`, the first question's round
 *   (I6).
 * - `unpairedResults`, on `aa1eca0a` (#448's first fix, before its review): a turn seen only
 *   through its terminal, whose call has a result. The result pairs by sequence, not input index,
 *   so the call stays `Called` beside an orphan result (I4).
 * - `twoCallResults`, the same with two calls (`both`), the case #448's review added: on
 *   `aa1eca0a` after the 2-exchange history, `call_0` stays `Called` beside its orphan result (I4).
 */
const regressionFixtures = {
  repeatedIds:
    '[{"_tag":"Ask","seen":false},{"_tag":"Step","calls":"none","stream":false,"attempts":1,"text":true,"poll":false},{"_tag":"End"},{"_tag":"Ask","seen":false},{"_tag":"Step","calls":"none","stream":false,"attempts":1,"text":true,"poll":false},{"_tag":"End"}]',
  unpairedResults:
    '[{"_tag":"Ask","seen":false},{"_tag":"Step","calls":"call_0","stream":false,"attempts":1,"text":true,"poll":false},{"_tag":"End"}]',
  twoCallResults:
    '[{"_tag":"Ask","seen":false},{"_tag":"Step","calls":"both","stream":false,"attempts":1,"text":true,"poll":false},{"_tag":"End"}]'
}

const regressions = Effect.all([
  fixtureCommands(ChatCommand, regressionFixtures.repeatedIds),
  fixtureCommands(ChatCommand, regressionFixtures.unpairedResults),
  fixtureCommands(ChatCommand, regressionFixtures.twoCallResults)
])

describe('the chat fold, simulated (model-based testing)', () => {
  for (const exchanges of [0, 2]) {
    it.effect(
      `keeps every chat invariant over generated sessions after ${exchanges} exchanges`,
      () =>
        Effect.gen(function* () {
          const coverage = makeCoverage()

          for (const seed of propertySeeds(448 + exchanges)) {
            yield* checkSimulation(chatFold(exchanges), commands, {
              runs: sessionRuns,
              seed,
              properties,
              regressions: yield* regressions,
              coverage
            })
          }

          yield* assertCoverage(coverage, {
            commands: [
              'Ask',
              'Steer',
              'Step',
              'Results',
              'Pause',
              'Resume',
              'End',
              'Stop',
              'Replay',
              'Delete',
              'Edit',
              'Regenerate'
            ],
            // Regressions never count (`checkSimulation`): the generated runs reach each of these.
            responses: [
              'Ask->Started',
              'Steer->Steered',
              'Step->AnsweredReusingId',
              'Step->AnsweredPollingCallOnly',
              'Step->AnsweredTwoCalls',
              'Step->AnsweredSuperseded',
              'Step->AnsweredStreamed',
              'Results->Completed',
              'Pause->Paused',
              'Pause->PausedAppending',
              'Resume->ResumedSameStream',
              'Resume->ResumedNewStream',
              'End->Ended',
              // Terminal `messages` that carry tool results, appended to the chat (#448), two of
              // one step's among them.
              'End->EndedAppendingResults',
              'End->EndedAppendingTwoResults',
              'Stop->Stopped',
              'Stop->StoppedMidStep',
              'Replay->Replayed',
              'Replay->ReplayedTerminal',
              'Delete->Deleted',
              'Delete->DeletedWithLaterRounds',
              'Edit->Edited',
              'Edit->EditedUnseen',
              'Regenerate->Regenerated',
              'Regenerate->RegeneratedUnseen'
            ],
            states: ['Idle', 'Running']
          })
        }),
      propertyTimeout(sessionRuns)
    )
  }

  it.effect('replays the counterexamples it found on the code before #448', () =>
    Effect.gen(function* () {
      for (const exchanges of [0, 2]) {
        for (const fixture of yield* regressions) {
          yield* simulate(chatFold(exchanges), fixture, { properties })
        }
      }
    })
  )

  // #449: an `AgentError` left an aborted model step's draft streaming. Generated sessions stop
  // in the middle of a model step too (`Stop` `midStep`); this pins the shape #449 reported.
  it('#449: a stop in the middle of a model step settles its draft', () => {
    const session = startSession(0)
    const [running] = advance(session, Ask.make({ seen: true }))

    if (!Predicate.isTagged(running.turn, 'Running')) throw new Error('the turn did not start')

    const streamId = running.turn.streamId

    const identity = (eventId: string) => ({
      eventId,
      streamId,
      executionId: `${streamId}:1:1`,
      executionStep: 1
    })

    const aborted = deliverAll(running, [
      LLMStreamStart.make({ ...identity('draft-1'), step: 1 }),
      LLMTextDelta.make({ ...identity('draft-2'), text: 'half an ans' }),
      ToolInputStart.make({ ...identity('draft-3'), id: 'call_0', name: 'search' }),
      AgentError.make({
        eventId: 'draft-4',
        streamId,
        code: 'aborted',
        message: 'Stopped',
        retryable: false,
        abortReason: 'user'
      })
    ])

    expect(aborted.settledBy).toBe('AgentError')
    chatInvariants(aborted.chat, { settled: true })

    // The draft's text stays, done; its tool input, never ended, goes.
    expect(shown(aborted.chat.chatMessages)).toEqual([
      { role: 'user', round: 0, parts: [{ text: expect.any(String) }] },
      { role: 'assistant', round: 0, parts: [{ text: 'half an ans' }] }
    ])
  })

  it("#455: an end right after a promoted steer keeps the turn's answer once", () => {
    const [asked] = advance(startSession(0), Ask.make({ seen: true }))

    const [answered] = advance(
      asked,
      Step.make({ calls: 'none', stream: false, attempts: 1, text: true, poll: false })
    )

    const [steered] = advance(answered, Steer.make({}))

    if (!Predicate.isTagged(steered.turn, 'Running')) throw new Error('the turn did not start')

    const turn = steered.turn

    const ended = deliverAll(steered, [
      AgentEnd.make({
        eventId: 'end-after-steer',
        streamId: turn.streamId,
        messages: turn.created,
        steps: turn.step,
        usage: zeroAgentUsage
      })
    ])

    expect(ended.chat.chatMessages.filter(message => message.role === 'assistant')).toHaveLength(1)
    expect(invariant({ ...ended, settledBy: 'AgentEnd' })).toBeUndefined()
  })

  it('#455: a resumed batch that asks again after a promoted steer keeps its result on the call', () => {
    const [asked] = advance(startSession(0), Ask.make({ seen: true }))

    const [answered] = advance(
      asked,
      Step.make({ calls: 'both', stream: false, attempts: 1, text: true, poll: false })
    )

    const [paused] = advance(answered, Pause.make({}))
    const [resumed] = advance(paused, Resume.make({ stream: 'same' }))

    if (!Predicate.isTagged(resumed.turn, 'Running')) throw new Error('the turn did not resume')

    const turn = resumed.turn

    const [steerEvent, afterSteer] = hostEvent(resumed, turn.streamId, identity =>
      UserMessageEvent.make({ ...identity, message: UserMessage.make({ content: 'steer' }) })
    )

    const steered = deliverAll(afterSteer, [steerEvent])
    const [call] = turn.pending

    if (call === undefined) throw new Error('no call is left to ask about')

    const request = QuestionRequest.make({
      requestId: `question:${call.id}:again`,
      toolCallId: call.id,
      call,
      questions: [QuestionPrompt.make({ id: 'choice', prompt: 'Go on?' })]
    })

    const repaused = deliverAll(steered, [
      QuestionRequested.make({ eventId: 'ask-again', streamId: turn.streamId, request }),
      AgentAwaitingInput.make({
        eventId: 'pause-again',
        streamId: turn.streamId,
        requests: [request],
        messages: turn.created,
        steps: turn.step,
        usage: zeroAgentUsage
      })
    ])

    const [result] = turn.created

    if (result === undefined || !Predicate.isTagged(result, 'ToolResult'))
      throw new Error('no resumed result')

    if (!Predicate.isTagged(paused.turn, 'Running') || paused.turn.paused === undefined)
      throw new Error('no paused call')

    const completed = repaused.chat.chatMessages.flatMap(message =>
      message.parts.flatMap(part =>
        Predicate.isTagged(part, 'ToolCall') && Predicate.isTagged(part.state, 'Completed')
          ? [{ call: part.call, result: part.state.result }]
          : []
      )
    )

    expect(completed).toMatchObject([
      {
        call: paused.turn.paused.call,
        result: { toolCallId: result.toolCallId, content: result.content }
      }
    ])

    // No orphan result after the steer.
    expect(
      repaused.chat.chatMessages.flatMap(message =>
        message.parts.filter(part => Predicate.isTagged(part, 'ToolResult'))
      )
    ).toHaveLength(0)
  })

  it("#457: a turn seen only through its terminal clears an earlier stop's notice", () => {
    const [asked] = advance(startSession(0), Ask.make({ seen: true }))
    const [stopped] = advance(asked, Stop.make({ midStep: false }))
    const askedUnseen = startTurn(stopped, false, UserMessage.make({ content: 'ask again' }))

    const [answered] = advance(
      askedUnseen,
      Step.make({ calls: 'none', stream: false, attempts: 1, text: true, poll: false })
    )

    const [ended] = advance(answered, End.make({}))

    expect(ended.settledBy).toBe('AgentEnd')
    expect(invariant(ended)).toBeUndefined()
    expect(ended.chat.chatMessages.some(isTurnNotice)).toBe(false)
  })
})
