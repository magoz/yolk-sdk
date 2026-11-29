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
  TurnEnd,
  UserMessage,
  UserMessageEvent,
  zeroAgentUsage,
  type AgentEvent,
  type AgentMessage
} from '@yolk-sdk/agent/protocol'
import { assertCoverage, makeCoverage } from '@yolk-sdk/model-testing/coverage'
import type { Model } from '@yolk-sdk/model-testing/model'
import { always } from '@yolk-sdk/model-testing/properties'
import { checkSimulation, fixtureCommands, simulate } from '@yolk-sdk/model-testing/run'
import { AgentChatAction } from '../../src/chat/chat-actions.ts'
import {
  initialAgentChatState,
  markChatRunStart,
  reduceAgentChatState
} from '../../src/chat/chat-core.ts'
import { buildAgentChatMessages, toAgentMessages } from '../../src/chat/chat-messages.ts'
import type { AgentChatMessage, AgentChatState } from '../../src/chat/chat-schemas.ts'
import { chatInvariants, lostCards, settlesChat } from '../chat-invariants.ts'
import { propertyRuns, propertyTimeout } from './property-options'

/*
 * A simulation test of the chat projection's event fold (`reduceAgentChatState`), on
 * `@yolk-sdk/model-testing` (`patterns/MODEL_BASED_TESTING.md`). The fold is its own model: each
 * command sends the events a host would send for one step of a session (ask, steer, a model turn
 * with tool calls from a pool of reused ids, call-only or with text, some polling the same call
 * across turns, the turn's tool results, pause, resume, end, stop, a replay of the run's events)
 * or applies an owner's edit (delete, edit, regenerate) to the real chat state, and the invariants
 * below are checked after every step.
 *
 * The reference is the transcript a host stores, derived from the documented protocol, not from
 * the fold: a user message when it arrives, and a steer when the host promotes it (`UserMessageEvent`,
 * `packages/agent/AGENTS.md` and the README); each model turn's committed answer when the turn ends,
 * the superseded executions removed (the 0.1.0-canary CHANGELOG entry on `executionId`, the
 * vercel-workflows README "One step, several executions"); each tool result when its batch
 * completes, a resumed run settling the paused batch before its first model turn (`run` in
 * `loop/run.ts`: `AgentStart`, then `makePendingToolResumeStream`). Edits apply to it by turn, a
 * turn being a user message and what follows it up to the next one, as the agent README documents
 * them ("Editing a chat": edit keeps the message's id and drops what follows, regenerate keeps the
 * user message and drops what follows, delete removes the turn and keeps the later ones).
 *
 * Invariants:
 * - Lost cards: each model turn of a run seen live whose answer placed a call still shows a card
 *   holding it (`lostCards`, `Session.placed`), with no exemption: every event is tagged and no
 *   start is missed, so none of `chat-execution-output.property.test.ts`' `lostCardLimits` (nor
 *   #458, which needs an untagged turn) can arise. Reverting the `toolBatch` check cannot fail it
 *   here (the mark matters only for a missed or untagged start); letting the twin search span model
 *   turns (`placedTwinIndex` from the chat's start) fails it on polls.
 * - I1, I3, I4, the one-card-per-call check (and I7, the settled check, after every terminal a
 *   generated step sends, a stop in the middle of a model turn among them, #449):
 *   `chatInvariants`, after every step. A stopped turn's draft is the chat's own (the stop came
 *   before its answer, so no stored message holds it), and I6 sets it aside (`isAbortedDraft`).
 * - I2: delete, edit and regenerate leave every message before the target turn as it was; delete
 *   removes exactly the target turn, and the turns after it stay as they were.
 * - I5: replaying the run's events (same `eventId`s), its terminal among them or not, changes no
 *   message.
 * - I6: at `AgentEnd` and `AgentAwaitingInput`, the chat shows what `buildAgentChatMessages` shows
 *   for the stored transcript, under `shown` (the normalisation below).
 * - Round trip: there, `buildAgentChatMessages(toAgentMessages(chat))` shows the chat itself.
 *
 * What the generator leaves out on purpose (each is a by-design limit of a live fold, not a bug):
 * - a client that missed part of a run: a run is either seen live or only through its terminal
 *   (`seen: false`), because the terminal's run messages are appended only to a chat that shows no
 *   answer to its last question;
 * - a steer, a stop or a resume in a run seen only through its terminal: none of them is in the
 *   terminal's messages (the run's created messages), so such a client cannot show them;
 * - a terminal right after a promoted steer that no model turn answered (an `End`, or a resumed
 *   batch that asks again): the fold re-appends the run's messages after the steer (#455; the
 *   known-failure tests at the end). Nothing documented forbids a host from doing it;
 * - a run seen only through its terminal after a run that failed or stopped: the earlier run's
 *   notice stays above the new question (#457; the known-failure test at the end).
 */

// ---------------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------------

const pick = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000 }))

/** The owner asks a question, starting a run; `seen: false`, the client sees only its terminal. */
const Ask = Schema.TaggedStruct('Ask', { seen: Schema.Boolean })

/** The owner sends a message while the run runs; the host promotes it between turns. */
const Steer = Schema.TaggedStruct('Steer', {})

/** One model turn: its calls come from a small pool, so turns reuse ids. */
const Turn = Schema.TaggedStruct('Turn', {
  calls: Schema.Literals(['none', 'call_0', 'call_1', 'both']),
  /** The model streams text and tool input before its answer (else only the answer: JSON). */
  stream: Schema.Boolean,
  /** Executions of the turn: a second one supersedes the first, cut short. */
  attempts: Schema.Literals([1, 2]),
  /** The answer has text (else it is call-only, as a Gateway model answering in JSON gives it). */
  text: Schema.Boolean,
  /** The calls poll: their arguments are the same in every model turn of the stream. */
  poll: Schema.Boolean
})

/** The tool batch of the last turn runs: each call that has no result gets one. */
const Results = Schema.TaggedStruct('Results', {})

/** The run pauses on a question for the first call without a result. */
const Pause = Schema.TaggedStruct('Pause', {})

/** The owner answers the pending question: the run resumes, on its stream or a new one. */
const Resume = Schema.TaggedStruct('Resume', { stream: Schema.Literals(['same', 'new']) })

/** The run ends (`AgentEnd`, with the run's created messages). */
const End = Schema.TaggedStruct('End', {})

/**
 * The owner stops the run (`AgentError` `aborted`): between steps, or `midTurn`, in the middle of a
 * model turn that has streamed some text and the start of a tool input.
 */
const Stop = Schema.TaggedStruct('Stop', { midTurn: Schema.Boolean })

/** The client receives the run's events again, with the same event ids (a reconnect). */
const Replay = Schema.TaggedStruct('Replay', {})

/** The owner deletes the turn of the `pick`-th question. */
const Delete = Schema.TaggedStruct('Delete', { pick })

/** The owner edits the `pick`-th question; the chat drops what followed and a run starts. */
const Edit = Schema.TaggedStruct('Edit', { pick, seen: Schema.Boolean })

/** The owner regenerates the answer to the `pick`-th question. */
const Regenerate = Schema.TaggedStruct('Regenerate', { pick, seen: Schema.Boolean })

const ChatCommand = Schema.Union([
  Ask,
  Steer,
  Turn,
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
    /** A turn of a run seen live with two calls (`both`). */
    | 'AnsweredTwoCalls'
    /** A turn of a run seen live whose first execution a second superseded (`attempts: 2`). */
    | 'AnsweredSuperseded'
    /** A turn of a run seen live that streamed text and tool input. */
    | 'AnsweredStreamed'
    | 'AnsweredReusingId'
    /** A call-only answer of a run seen live repeating an earlier turn's call (a poll). */
    | 'AnsweredPollingCallOnly'
    | 'Completed'
    | 'Paused'
    | 'PausedAppending'
    | 'ResumedSameStream'
    | 'ResumedNewStream'
    | 'Ended'
    | 'EndedAppendingResults'
    /** A run seen only through its terminal, whose messages carry a two-call turn's results. */
    | 'EndedAppendingTwoResults'
    | 'Stopped'
    /** A stop in the middle of a model turn: the terminal settles its draft (#449). */
    | 'StoppedMidTurn'
    | 'Replayed'
    /** A replay whose events hold the run's terminal (I5 then replays a settled run). */
    | 'ReplayedTerminal'
    | 'Deleted'
    /** A delete with turns after the deleted one, which must stay as they were (I2). */
    | 'DeletedWithLaterTurns'
    | 'Edited'
    | 'EditedUnseen'
    | 'Regenerated'
    | 'RegeneratedUnseen'
}

const respond = (tag: ChatResponse['_tag']): ChatResponse => ({ _tag: tag })

// ---------------------------------------------------------------------------------------------
// The session: the real chat beside the host's transcript
// ---------------------------------------------------------------------------------------------

type Run =
  | { readonly _tag: 'Idle' }
  | {
      readonly _tag: 'Running'
      readonly streamId: string
      readonly turn: number
      /** The client sees the run's events, or only its terminal. */
      readonly seen: boolean
      /** The run's created messages, as the loop's terminal events carry them. */
      readonly created: ReadonlyArray<AgentMessage>
      /** The last turn's calls that have no result yet. */
      readonly pending: ReadonlyArray<ToolCall>
      /** Set while the run waits for an answer to this question. */
      readonly paused: QuestionRequest | undefined
      /** A steer the host promoted that no model turn has answered yet. */
      readonly steered: boolean
    }

type Session = {
  readonly chat: AgentChatState
  readonly transcript: ReadonlyArray<AgentMessage>
  readonly run: Run
  /** Events of the current stream since the client last restarted it, for `Replay`. */
  readonly log: ReadonlyArray<AgentEvent>
  readonly sequence: number
  readonly streams: number
  /** Call ids any earlier turn used. */
  readonly usedCallIds: ReadonlyArray<string>
  /** The last event folded settled the run (`settlesChat`), and which terminal it was. */
  readonly settledBy: 'AgentEnd' | 'AgentAwaitingInput' | 'AgentError' | undefined
  /**
   * The model turn (`<streamId>:<turn>`) of each chat message a model turn's events or its tool
   * batch created, for `chatInvariants`' one-card-per-call check (polls repeat a call per turn).
   */
  readonly modelTurns: ReadonlyMap<string, string>
  /**
   * The calls each live model turn of a run seen live placed (its committed answer's), and the user
   * turn it answers, for the lost-card check (`lostCards`): an edit removing that user turn's
   * messages removes the turn.
   */
  readonly placed: ReadonlyMap<string, ReadonlyArray<ToolCall>>
  readonly userTurns: ReadonlyMap<string, string>
}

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
    chat: markChatRunStart({ ...initialAgentChatState, chatMessages: built(transcript) }),
    transcript,
    run: { _tag: 'Idle' },
    log: [],
    sequence: 0,
    streams: 0,
    // History calls alternate `call_0` and `call_1`.
    usedCallIds: ['call_0', 'call_1'].slice(0, Math.min(exchanges, 2)),
    settledBy: undefined,
    modelTurns: new Map(),
    placed: new Map(),
    userTurns: new Map()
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

/** Folds `event` into the chat, logs it for `Replay`, and records whether it settled the run. */
const deliver = (session: Session, event: AgentEvent): Session => ({
  ...session,
  chat: reduceAgentChatState(session.chat, AgentChatAction.Event({ event, nowMs: 1 })),
  log: [...session.log, event],
  settledBy: settlesChat(session.chat, event) ? terminalTag(event) : undefined
})

/**
 * Folds `events` (`deliver`); the messages they create belong to `modelTurn` when it is given (a
 * model turn's events or its tool batch), else to no known model turn.
 */
const deliverAll = (
  session: Session,
  events: ReadonlyArray<AgentEvent>,
  modelTurn?: string
): Session => {
  const before = new Set(session.chat.chatMessages.map(message => message.id))
  const delivered = events.reduce(deliver, { ...session, settledBy: undefined })
  const modelTurns = new Map(delivered.modelTurns)

  for (const message of delivered.chat.chatMessages) {
    if (before.has(message.id)) continue

    if (modelTurn === undefined) modelTurns.delete(message.id)
    else modelTurns.set(message.id, modelTurn)
  }

  return { ...delivered, modelTurns }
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

/** Starts a run on a new stream: `AgentStart`, after `opening` (a promoted user message). */
const startRun = (session: Session, seen: boolean, opening: UserMessage | undefined): Session => {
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

  // A client that sees only the run's terminal still has the question it asked.
  const delivered = deliverAll(next, seen ? events : events.slice(0, opening === undefined ? 0 : 1))

  return {
    ...delivered,
    transcript: opening === undefined ? next.transcript : [...next.transcript, opening],
    run: {
      _tag: 'Running',
      streamId,
      turn: 0,
      seen,
      created: [],
      pending: [],
      paused: undefined,
      steered: false
    }
  }
}

const turnCalls = (command: typeof Turn.Type, streamId: string, turn: number) =>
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
        params: command.poll ? { streamId } : { streamId, turn }
      })
    )

/** One model turn's events: a superseded first execution cut short, then the committed one. */
const modelTurnEvents = (
  session: Session,
  command: typeof Turn.Type,
  streamId: string,
  turn: number,
  calls: ReadonlyArray<ToolCall>
): [ReadonlyArray<AgentEvent>, AssistantAgentMessage, Session] => {
  let next = session
  const events: Array<AgentEvent> = []

  const answerOf = (attempt: number) =>
    AssistantAgentMessage.make({
      parts: [
        ...(command.text || calls.length === 0
          ? [AssistantTextPart.make({ content: `answer ${streamId}.${turn}.${attempt}` })]
          : []),
        ...calls.map(call => HostToolCallPart.make({ call }))
      ]
    })

  for (let attempt = 1; attempt <= command.attempts; attempt += 1) {
    const executionId = `${streamId}:${turn}:${attempt}`
    const committed = attempt === command.attempts

    const ids = () => {
      const [eventId, after] = nextEventId(next)
      next = after

      return { eventId, streamId, executionId, executionTurn: turn }
    }

    const answer = answerOf(attempt)

    events.push(LLMStreamStart.make({ ...ids(), turn }))

    if (command.stream) {
      if (command.text || calls.length === 0) {
        events.push(LLMTextDelta.make({ ...ids(), text: `answer ${streamId}.${turn}.` }))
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
    events.push(LLMStreamEnd.make({ ...ids(), turn }))
    events.push(TurnEnd.make({ ...ids(), turn, reason: calls.length === 0 ? 'stop' : 'tool_use' }))
  }

  return [events, answerOf(command.attempts), next]
}

/** The text a stopped model turn streamed before its stop (`isAbortedDraft`). */
const abortedDraftText = (streamId: string, turn: number) => `aborted draft ${streamId}.${turn}`

/**
 * The events of a model turn the owner stops in the middle (`Stop` `midTurn`): its start, some
 * text, and the start of a tool input for a call id earlier turns may have used. The stop comes
 * before the answer, so the stored transcript never holds the draft.
 */
const abortedDraftEvents = (
  session: Session,
  run: Extract<Run, { readonly _tag: 'Running' }>
): [ReadonlyArray<AgentEvent>, Session] => {
  const turn = run.turn + 1
  let next = session

  const ids = () => {
    const [eventId, after] = nextEventId(next)
    next = after

    return {
      eventId,
      streamId: run.streamId,
      executionId: `${run.streamId}:${turn}:1`,
      executionTurn: turn
    }
  }

  const events = [
    LLMStreamStart.make({ ...ids(), turn }),
    LLMTextDelta.make({ ...ids(), text: abortedDraftText(run.streamId, turn) }),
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

/** The end of the turn that starts at `start`: the next user message, or the end. */
const turnEnd = (messages: ReadonlyArray<AgentChatMessage | AgentMessage>, start: number) => {
  const next = messages.findIndex((message, index) => index > start && isQuestion(message))

  return next === -1 ? messages.length : next
}

type EditKind = 'Delete' | 'Edit' | 'Regenerate'

/**
 * TODO(#457): a run seen only through its terminal never clears an earlier run's notice (only
 * `AgentStart` does), so it would stay above the new question. A known failure, pinned at the end;
 * until #457 is fixed the generator asks no such question while the chat shows a notice. Edit and
 * regenerate need no guard: the notice follows the question they target, and goes with the rest.
 */
const staleNoticeAhead = (session: Session, seen: boolean) =>
  !seen && session.chat.chatMessages.some(isRunNotice)

const editedContent = (k: number) => `edited ${k}`

/** The transcript after an edit of the turn at `start` (the agent README's "Editing a chat"). */
const editTranscript = (
  transcript: ReadonlyArray<AgentMessage>,
  kind: EditKind,
  start: number,
  k: number
): ReadonlyArray<AgentMessage> =>
  Match.value(kind).pipe(
    Match.when('Delete', () => [
      ...transcript.slice(0, start),
      ...transcript.slice(turnEnd(transcript, start))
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
    Match.when('Delete', () => AgentChatAction.DeleteTurn({ messageId: target.id })),
    Match.when('Edit', () =>
      AgentChatAction.EditUserMessage({ messageId: target.id, content: editedContent(k) })
    ),
    Match.when('Regenerate', () => AgentChatAction.RegenerateFrom({ messageId: target.id })),
    Match.exhaustive
  )

/** The model turns an edit removed: those of the user turns whose messages it removed. */
const forgetEditedTurns = (
  session: Session,
  after: ReadonlyArray<AgentChatMessage>
): Pick<Session, 'placed' | 'userTurns'> => {
  const kept = new Set(after.map(message => message.id))
  const left = new Set(after.map(message => message.turnId))

  const removed = new Set(
    session.chat.chatMessages.flatMap(message => (kept.has(message.id) ? [] : [message.turnId]))
  )

  const gone = (userTurn: string) =>
    removed.size > 0 && (removed.has(userTurn) || !left.has(userTurn))

  const live = [...session.userTurns].filter(([, userTurn]) => !gone(userTurn))
  const turns = new Set(live.map(([turn]) => turn))

  return {
    placed: new Map([...session.placed].filter(([turn]) => turns.has(turn))),
    userTurns: new Map(live)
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
    !Predicate.isTagged(session.run, 'Idle') ||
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
    ...forgetEditedTurns(session, chat.chatMessages)
  }

  if (kind === 'Delete')
    return [
      edited,
      respond(
        turnEnd(session.transcript, transcriptIndex) < session.transcript.length
          ? 'DeletedWithLaterTurns'
          : 'Deleted'
      )
    ]

  // Edit and regenerate restart the client's stream; the host runs again on a new one.
  return [
    startRun({ ...edited, log: [] }, seen, undefined),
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
 * A model turn or an end while the last turn's calls wait for results runs that batch first, as the
 * loop does; the response is the second step's.
 */
const step = (session: Session, command: ChatCommand): [Session, ChatResponse] => {
  const run = session.run

  if (
    (Predicate.isTagged(command, 'Turn') || Predicate.isTagged(command, 'End')) &&
    Predicate.isTagged(run, 'Running') &&
    run.paused === undefined &&
    run.pending.length > 0
  )
    return stepOnce(stepOnce(session, Results.make({}))[0], command)

  return stepOnce(session, command)
}

const stepOnce = (session: Session, command: ChatCommand): [Session, ChatResponse] => {
  const run = session.run
  const ignored: [Session, ChatResponse] = [session, respond('Ignored')]

  return Match.valueTags(command, {
    Ask: ({ seen }): [Session, ChatResponse] =>
      !Predicate.isTagged(run, 'Idle') || staleNoticeAhead(session, seen)
        ? ignored
        : [
            startRun(session, seen, UserMessage.make({ content: `ask ${session.sequence + 1}` })),
            respond('Started')
          ],

    Steer: (): [Session, ChatResponse] => {
      if (
        !Predicate.isTagged(run, 'Running') ||
        !run.seen ||
        run.paused !== undefined ||
        run.pending.length > 0
      )
        return ignored

      const message = UserMessage.make({ content: `steer ${session.sequence + 1}` })

      const [event, next] = hostEvent(session, run.streamId, identity =>
        UserMessageEvent.make({ ...identity, message })
      )

      return [
        {
          ...deliverAll(next, [event]),
          transcript: [...next.transcript, message],
          run: { ...run, steered: true }
        },
        respond('Steered')
      ]
    },

    Turn: (turnCommand): [Session, ChatResponse] => {
      if (!Predicate.isTagged(run, 'Running') || run.paused !== undefined) return ignored

      const turn = run.turn + 1
      const calls = turnCalls(turnCommand, run.streamId, turn)

      const [events, answer, next] = modelTurnEvents(
        session,
        turnCommand,
        run.streamId,
        turn,
        calls
      )

      const reused = calls.some(call => session.usedCallIds.includes(call.id))

      // A call-only answer polling a call an earlier turn of the stream made (same arguments).
      const polledAgain =
        !turnCommand.text &&
        turnCommand.poll &&
        calls.length > 0 &&
        run.created.some(
          message =>
            Predicate.isTagged(message, 'Assistant') &&
            message.parts.some(
              part =>
                Predicate.isTagged(part, 'HostToolCall') &&
                calls.some(call => Equal.equals(call, part.call))
            )
        )

      const turnKey = `${run.streamId}:${turn}`

      const delivered = run.seen
        ? deliverAll(next, events, turnKey)
        : { ...next, settledBy: undefined }

      // A run seen live: its answer placed its calls (`lostCards`).
      const answering = delivered.chat.chatMessages.find(
        message => delivered.modelTurns.get(message.id) === turnKey
      )

      const places = run.seen && calls.length > 0

      const placed = places ? new Map([...delivered.placed, [turnKey, calls]]) : delivered.placed

      const userTurns = places
        ? new Map([
            ...delivered.userTurns,
            [turnKey, answering?.turnId ?? delivered.chat.chatMessages.at(-1)?.turnId ?? '']
          ])
        : delivered.userTurns

      return [
        {
          ...delivered,
          placed,
          userTurns,
          transcript: [...next.transcript, answer],
          usedCallIds: [...new Set([...session.usedCallIds, ...calls.map(call => call.id)])],
          run: { ...run, turn, created: [...run.created, answer], pending: calls, steered: false }
        },
        respond(
          run.seen && polledAgain
            ? 'AnsweredPollingCallOnly'
            : run.seen && calls.length === 2
              ? 'AnsweredTwoCalls'
              : run.seen && turnCommand.attempts === 2
                ? 'AnsweredSuperseded'
                : run.seen && turnCommand.stream
                  ? 'AnsweredStreamed'
                  : reused
                    ? 'AnsweredReusingId'
                    : 'Answered'
        )
      ]
    },

    Results: (): [Session, ChatResponse] => {
      if (
        !Predicate.isTagged(run, 'Running') ||
        run.paused !== undefined ||
        run.pending.length === 0
      )
        return ignored

      let next = session
      const events: Array<AgentEvent> = []
      const results: Array<ToolResultMessage> = []

      for (const call of run.pending) {
        const content = `result ${run.streamId}.${run.turn}.${call.id}`

        const [started, afterStart] = hostEvent(next, run.streamId, identity =>
          ToolExecutionStarted.make({ ...identity, call })
        )

        const [completed, afterCompleted] = hostEvent(afterStart, run.streamId, identity =>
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

      const delivered = run.seen
        ? deliverAll(next, events, `${run.streamId}:${run.turn}`)
        : { ...next, settledBy: undefined }

      return [
        {
          ...delivered,
          transcript: [...next.transcript, ...results],
          run: { ...run, created: [...run.created, ...results], pending: [] }
        },
        respond('Completed')
      ]
    },

    Pause: (): [Session, ChatResponse] => {
      const [call] = Predicate.isTagged(run, 'Running') ? run.pending : []

      if (!Predicate.isTagged(run, 'Running') || run.paused !== undefined || call === undefined)
        return ignored

      const request = QuestionRequest.make({
        requestId: `question:${call.id}:${session.sequence + 1}`,
        toolCallId: call.id,
        call,
        questions: [QuestionPrompt.make({ id: 'choice', prompt: 'Go on?' })]
      })

      const [asked, afterAsk] = hostEvent(session, run.streamId, identity =>
        QuestionRequested.make({ ...identity, request })
      )

      const [awaiting, afterAwait] = hostEvent(afterAsk, run.streamId, identity =>
        AgentAwaitingInput.make({
          ...identity,
          requests: [request],
          messages: run.created,
          turns: run.turn,
          usage: zeroAgentUsage
        })
      )

      const delivered = deliverAll(afterAwait, run.seen ? [asked, awaiting] : [awaiting])
      const appending = !run.seen && run.created.length > 0

      return [
        { ...delivered, run: { ...run, paused: request } },
        respond(appending ? 'PausedAppending' : 'Paused')
      ]
    },

    Resume: ({ stream }): [Session, ChatResponse] => {
      if (!Predicate.isTagged(run, 'Running') || run.paused === undefined) return ignored

      const request = run.paused
      const [streamId, withStream] = stream === 'new' ? newStream(session) : [run.streamId, session]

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

      // A resumed run is seen live: the chat already answers its question, so a terminal's run
      // messages would not be appended (`appendRunMessagesIfEmpty`).
      return [
        {
          ...deliverAll(
            afterCompleted,
            [start, answered, started, completed],
            `${run.streamId}:${run.turn}`
          ),
          transcript: [...afterCompleted.transcript, result],
          run: {
            ...run,
            streamId,
            turn: stream === 'new' ? 0 : run.turn,
            seen: true,
            created: [result],
            pending: run.pending.filter(pending => pending.id !== call.id),
            paused: undefined
          }
        },
        respond(stream === 'new' ? 'ResumedNewStream' : 'ResumedSameStream')
      ]
    },

    End: (): [Session, ChatResponse] => {
      // TODO(#455): an end right after a promoted steer that no model turn answered re-appends the
      // run's messages after it (`appendRunMessagesIfEmpty` sees no answer after the last user
      // message). Nothing documented forbids it, so it is a known failure, pinned at the end; drop
      // `run.steered` here once #455 is fixed.
      if (!Predicate.isTagged(run, 'Running') || run.paused !== undefined || run.steered)
        return ignored

      const [end, next] = hostEvent(session, run.streamId, identity =>
        AgentEnd.make({
          ...identity,
          messages: run.created,
          turns: run.turn,
          usage: zeroAgentUsage
        })
      )

      const appendedResults = run.seen
        ? 0
        : Math.max(
            0,
            ...run.created.map(message =>
              Predicate.isTagged(message, 'Assistant')
                ? message.parts.filter(part => Predicate.isTagged(part, 'HostToolCall')).length
                : 0
            )
          )

      return [
        { ...deliverAll(next, [end]), run: { _tag: 'Idle' } },
        respond(
          appendedResults >= 2
            ? 'EndedAppendingTwoResults'
            : !run.seen && run.created.some(message => Predicate.isTagged(message, 'ToolResult'))
              ? 'EndedAppendingResults'
              : 'Ended'
        )
      ]
    },

    Stop: ({ midTurn }): [Session, ChatResponse] => {
      if (!Predicate.isTagged(run, 'Running') || !run.seen) return ignored

      // Mid-turn only where the loop would start a model turn: no question pending, no call
      // waiting for its result.
      const draft = midTurn && run.paused === undefined && run.pending.length === 0
      const [draftEvents, afterDraft] = draft ? abortedDraftEvents(session, run) : [[], session]

      const [stopped, next] = hostEvent(afterDraft, run.streamId, identity =>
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
            draft ? `${run.streamId}:${run.turn + 1}` : undefined
          ),
          run: { _tag: 'Idle' }
        },
        respond(draft ? 'StoppedMidTurn' : 'Stopped')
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

/** A failed or stopped run's notice, as `markChatError` writes it. */
const isRunNotice = (message: AgentChatMessage | undefined) =>
  message !== undefined &&
  message.role === 'system' &&
  message.parts.length > 0 &&
  message.parts.every(part => Predicate.isTagged(part, 'Error'))

/**
 * A stopped model turn's draft as the stop settled it (#449): its text, done, and no tool input (a
 * terminal drops input that never ended). It is the chat's own: the stop came before the turn's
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
 * The chat without the latest run's notice (`isRunNotice`) when it is the chat's last message, and
 * without stopped turns' drafts (`isAbortedDraft`): they are the chat's own, no stored message
 * holds them, and the notice belongs to no question's turn. Nothing else is dropped: an empty
 * message, a draft still streaming or holding tool input, or a notice a later message follows (a
 * stale one), fails I6.
 */
const withoutNotices = (messages: ReadonlyArray<AgentChatMessage>) => {
  const drafts = messages.filter(message => !isAbortedDraft(message))

  return isRunNotice(drafts.at(-1)) ? drafts.slice(0, -1) : drafts
}

/**
 * What a chat shows, for comparing a live fold with a chat built from stored messages. Dropped:
 * message and part ids, sequences, envelopes and timings (a built chat numbers from 0, a live one
 * from its events), and a run's error notice. Turns compare by position (the n-th turn id the chat
 * names). A call shows as
 * `done` with its result, `errored`, or `waiting`: a call asked a question, answered, running or
 * just called all wait for their result, and the stored transcript cannot tell those apart.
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
  const turns: Array<string> = []

  const turnOf = (turnId: string) => {
    if (!turns.includes(turnId)) turns.push(turnId)

    return turns.indexOf(turnId)
  }

  return withoutNotices(messages).map(message => ({
    role: message.role,
    turn: turnOf(message.turnId),
    parts: message.parts.flatMap(shownPart)
  }))
}

const failureMessage = (error: unknown) =>
  Predicate.hasProperty(error, 'message') && Predicate.isString(error.message)
    ? error.message
    : String(error)

/**
 * `chatInvariants` as a named failure instead of a thrown assertion, so the run shrinks. Every
 * terminal settles, a stop in the middle of a model turn too (#449). The one-card-per-call check
 * runs per model turn (`Session.modelTurns`), so call-only answers polling the same call each keep
 * their card; every model event here carries its `executionId` and no start is missed, so it
 * applies in full: this generator reaches none of the chat's known limits (`knownLimits` in
 * `chat-execution-output.property.test.ts`).
 */
const brokenChatInvariant = (session: Session) => {
  const settled = session.settledBy !== undefined

  const checked = Result.try(() =>
    chatInvariants(session.chat, { settled, modelTurns: session.modelTurns })
  )

  if (Result.isFailure(checked)) {
    return `chat.invariants: ${failureMessage(checked.failure).split('\n')[0]}`
  }

  // Each model turn whose answer placed a call still shows a card holding it, with no exemption:
  // every event is tagged and no start is missed (#458 needs an untagged turn).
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
    Match.tag('Deleted', 'DeletedWithLaterTurns', () => 'Delete'),
    Match.tag('Edited', 'EditedUnseen', () => 'Edit'),
    Match.tag('Regenerated', 'RegeneratedUnseen', () => 'Regenerate'),
    Match.orElse(() => undefined)
  )

/**
 * I2: an edit leaves what comes before its target turn, and delete the turns after it, as they
 * were (run notices aside, `withoutNotices`).
 */
const editsTouchOnlyTheirTurn = always<Session, ChatCommand, ChatResponse>(
  'chat.edits-touch-only-their-turn (I2)',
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
        const rest = prior.slice(turnEnd(prior, start))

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
          // Nothing of the old turns survives the edit.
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
 * I5: the run's events again, with the same ids, change no message: a replay that holds the run's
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
    const [state, response] = step(session, command)

    return { state, response }
  },
  observe: () => null,
  invariant,
  label: session => session.run._tag
})

const Draw = Schema.Struct({
  /** Which command, by the weights below (taken modulo their total). */
  kind: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 999 })),
  seen: Schema.Boolean,
  calls: Turn.fields.calls,
  stream: Schema.Boolean,
  attempts: Turn.fields.attempts,
  text: Turn.fields.text,
  poll: Turn.fields.poll,
  resumeStream: Resume.fields.stream,
  pick
})

type Draw = typeof Draw.Type

const turnOf = (draw: Draw) =>
  Turn.make({
    calls: draw.calls,
    stream: draw.stream,
    attempts: draw.attempts,
    text: draw.text,
    poll: draw.poll
  })

/**
 * Commands weighted toward a session's life cycle (a turn, its results, an end, the next question),
 * with the rarer ones mixed in. `kind` shrinks toward 0, the commonest command.
 */
const weights: ReadonlyArray<readonly [number, (draw: Draw) => ChatCommand]> = [
  [20, draw => turnOf(draw)],
  [6, () => Results.make({})],
  [14, () => End.make({})],
  [16, draw => Ask.make({ seen: draw.seen })],
  [10, () => Pause.make({})],
  [10, draw => Resume.make({ stream: draw.resumeStream })],
  [6, () => Steer.make({})],
  [5, () => Replay.make({})],
  // A stop mid-turn needs a run seen live with no call pending; at weight 4 the generated sessions
  // reached it too rarely for the coverage gate (`Stop->StoppedMidTurn`), so 6.
  [6, draw => Stop.make({ midTurn: draw.stream })],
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

  return turnOf(draw)
}

const commands = Arbitrary.array(Arbitrary.map(Arbitrary.schema(Draw), commandOf), {
  minLength: 12,
  maxLength: 30
})

const properties = [editsTouchOnlyTheirTurn, replayChangesNothing]

// A session is a long sequence and one run takes about a millisecond: 200 runs keep the coverage
// gate met, and `PROPERTY_RUNS` is a floor over them (`patterns/MODEL_BASED_TESTING.md`).
const sessionRuns = Math.max(200, propertyRuns)

/**
 * Counterexamples this suite found on the code before #448, shrunk by hand from the generated runs'
 * fixtures and replayed before every generated run (ADR 0016):
 * - `repeatedIds`, on `3db34d8a` (before #448): two runs seen only through their terminals. The
 *   second run's appended answer is built from sequence 0 and repeats the first one's id (I1);
 *   after a history, a single such run already lands in `turn-0`, the first question's turn (I6).
 * - `unpairedResults`, on `aa1eca0a` (#448's first fix, before its review): a run seen only
 *   through its terminal, whose call has a result. The result pairs by sequence, not input index,
 *   so the call stays `Called` beside an orphan result (I4).
 * - `twoCallResults`, the same with two calls (`both`), the case #448's review added: on
 *   `aa1eca0a` after the 2-exchange history, `call_0` stays `Called` beside its orphan result (I4).
 */
const regressionFixtures = {
  repeatedIds:
    '[{"_tag":"Ask","seen":false},{"_tag":"Turn","calls":"none","stream":false,"attempts":1,"text":true,"poll":false},{"_tag":"End"},{"_tag":"Ask","seen":false},{"_tag":"Turn","calls":"none","stream":false,"attempts":1,"text":true,"poll":false},{"_tag":"End"}]',
  unpairedResults:
    '[{"_tag":"Ask","seen":false},{"_tag":"Turn","calls":"call_0","stream":false,"attempts":1,"text":true,"poll":false},{"_tag":"End"}]',
  twoCallResults:
    '[{"_tag":"Ask","seen":false},{"_tag":"Turn","calls":"both","stream":false,"attempts":1,"text":true,"poll":false},{"_tag":"End"}]'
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

          yield* checkSimulation(chatFold(exchanges), commands, {
            runs: sessionRuns,
            seed: 448 + exchanges,
            properties,
            regressions: yield* regressions,
            coverage
          })

          yield* assertCoverage(coverage, {
            commands: [
              'Ask',
              'Steer',
              'Turn',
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
              'Turn->AnsweredReusingId',
              'Turn->AnsweredPollingCallOnly',
              'Turn->AnsweredTwoCalls',
              'Turn->AnsweredSuperseded',
              'Turn->AnsweredStreamed',
              'Results->Completed',
              'Pause->Paused',
              'Pause->PausedAppending',
              'Resume->ResumedSameStream',
              'Resume->ResumedNewStream',
              'End->Ended',
              // Terminal `messages` that carry tool results, appended to the chat (#448), two of
              // one turn's among them.
              'End->EndedAppendingResults',
              'End->EndedAppendingTwoResults',
              'Stop->Stopped',
              'Stop->StoppedMidTurn',
              'Replay->Replayed',
              'Replay->ReplayedTerminal',
              'Delete->Deleted',
              'Delete->DeletedWithLaterTurns',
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

  // #449: an `AgentError` left an aborted model turn's draft streaming. Generated sessions stop
  // in the middle of a model turn too (`Stop` `midTurn`); this pins the shape #449 reported.
  it('#449: a stop in the middle of a model turn settles its draft', () => {
    const session = startSession(0)
    const [running] = step(session, Ask.make({ seen: true }))

    if (!Predicate.isTagged(running.run, 'Running')) throw new Error('the run did not start')

    const streamId = running.run.streamId

    const identity = (eventId: string) => ({
      eventId,
      streamId,
      executionId: `${streamId}:1:1`,
      executionTurn: 1
    })

    const aborted = deliverAll(running, [
      LLMStreamStart.make({ ...identity('draft-1'), turn: 1 }),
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
      { role: 'user', turn: 0, parts: [{ text: expect.any(String) }] },
      { role: 'assistant', turn: 0, parts: [{ text: 'half an ans' }] }
    ])
  })

  // TODO(#455): a terminal right after a promoted steer that no model turn answered re-appends the
  // run's messages after the steer. These pin the known failure on both paths: when #455's fix
  // lands they fail; then drop the `End` guard (`run.steered`) and replay them as regressions.
  it("#455: an end right after a promoted steer repeats the run's answer (known)", () => {
    const [asked] = step(startSession(0), Ask.make({ seen: true }))

    const [answered] = step(
      asked,
      Turn.make({ calls: 'none', stream: false, attempts: 1, text: true, poll: false })
    )

    const [steered] = step(answered, Steer.make({}))

    if (!Predicate.isTagged(steered.run, 'Running')) throw new Error('the run did not start')

    const run = steered.run

    const ended = deliverAll(steered, [
      AgentEnd.make({
        eventId: 'end-after-steer',
        streamId: run.streamId,
        messages: run.created,
        turns: run.turn,
        usage: zeroAgentUsage
      })
    ])

    expect(ended.chat.chatMessages.filter(message => message.role === 'assistant')).toHaveLength(2)
    expect(invariant({ ...ended, settledBy: 'AgentEnd' })).toContain('(I6)')
  })

  it('#455: a resumed batch that asks again after a promoted steer repeats a result (known)', () => {
    const [asked] = step(startSession(0), Ask.make({ seen: true }))

    const [answered] = step(
      asked,
      Turn.make({ calls: 'both', stream: false, attempts: 1, text: true, poll: false })
    )

    const [paused] = step(answered, Pause.make({}))
    const [resumed] = step(paused, Resume.make({ stream: 'same' }))

    if (!Predicate.isTagged(resumed.run, 'Running')) throw new Error('the run did not resume')

    const run = resumed.run

    const [steerEvent, afterSteer] = hostEvent(resumed, run.streamId, identity =>
      UserMessageEvent.make({ ...identity, message: UserMessage.make({ content: 'steer' }) })
    )

    const steered = deliverAll(afterSteer, [steerEvent])
    const [call] = run.pending

    if (call === undefined) throw new Error('no call is left to ask about')

    const request = QuestionRequest.make({
      requestId: `question:${call.id}:again`,
      toolCallId: call.id,
      call,
      questions: [QuestionPrompt.make({ id: 'choice', prompt: 'Go on?' })]
    })

    const repaused = deliverAll(steered, [
      QuestionRequested.make({ eventId: 'ask-again', streamId: run.streamId, request }),
      AgentAwaitingInput.make({
        eventId: 'pause-again',
        streamId: run.streamId,
        requests: [request],
        messages: run.created,
        turns: run.turn,
        usage: zeroAgentUsage
      })
    ])

    // The answered call's result shows on its call and again, after the steer, as an orphan.
    expect(
      repaused.chat.chatMessages.flatMap(message =>
        message.parts.filter(part => Predicate.isTagged(part, 'ToolResult'))
      )
    ).toHaveLength(1)
  })

  // TODO(#457): only `AgentStart` clears a run's notice, so a client that sees a later run only
  // through its terminal keeps the "Stopped" notice above the new question. When #457's fix lands
  // this fails; then drop `staleNoticeAhead` and replay it as a regression.
  it("#457: a run seen only through its terminal keeps an earlier stop's notice (known)", () => {
    const [asked] = step(startSession(0), Ask.make({ seen: true }))
    const [stopped] = step(asked, Stop.make({ midTurn: false }))
    const askedUnseen = startRun(stopped, false, UserMessage.make({ content: 'ask again' }))

    const [answered] = step(
      askedUnseen,
      Turn.make({ calls: 'none', stream: false, attempts: 1, text: true, poll: false })
    )

    const [ended] = step(answered, End.make({}))

    expect(ended.settledBy).toBe('AgentEnd')
    expect(invariant(ended)).toContain('(I6)')
    const notice = ended.chat.chatMessages.findIndex(isRunNotice)

    // The notice is there, and a later message follows it.
    expect(notice).toBeGreaterThanOrEqual(0)
    expect(notice).toBeLessThan(ended.chat.chatMessages.length - 1)
  })
})
