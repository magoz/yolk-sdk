import { Array as Arr, HashSet, Match, Option, Predicate, Struct } from 'effect'
import {
  AgentAwaitingInput,
  AgentFailed,
  hitlResponseEvent,
  idleAgentStatus,
  isTerminalAgentEvent,
  nextAgentStatusTree,
  settleAgentStatusTree,
  startAgentStatusTree,
  type AgentEvent,
  type AgentMessage,
  type AgentStatusTree,
  type Content,
  type HitlRequest,
  type HitlResponse,
  type LLMStreamStart,
  type ToolCall,
  type UserMessage
} from '@yolk-sdk/agent/protocol'
import {
  agentEventToolCallIds,
  disputedAgentSteps,
  isReleasedAgentExecutionTurn,
  missedAgentExecutionStart,
  recordAgentExecutionEvent,
  routeAgentExecutionEvent,
  type AgentExecution,
  type AgentExecutionRoute,
  type AgentExecutions
} from '../client/executions.ts'
import { emptyHitlPauses, rememberHitlPause } from '../client/hitl-pauses.ts'
import {
  appendProtocolMessage,
  applyAgentEventToChatMessages,
  applyExecutionEventToChatMessages,
  discardChatExecutionOutput,
  executionStepAnchor,
  isFinishedToolCall,
  isLatestStepAnchor,
  isPastRequestToolCall,
  messagesAfterAnchor,
  replaceWithCommittedAnswer,
  streamingDraftMessage,
  trailingBatchMessages,
  twinsStart,
  deleteChatRound,
  editChatUserMessage,
  markChatError,
  regenerateChatMessagesFrom,
  stepStartIndex,
  stepToolCallMessage,
  type ApplyAgentEventToChatMessagesOptions,
  type ChatStepAnchor
} from './chat-messages.ts'
import {
  AgentChatExecutionOutput,
  type AgentChatEventProjectionState,
  type AgentChatMessage,
  type AgentChatPart,
  type AgentChatState,
  type AgentChatStepStart
} from './chat-schemas.ts'
import {
  MessagesRegenerated,
  ProtocolMessageAppended,
  RoundDeleted,
  UserMessageEdited,
  UserMessageSubmitted
} from './chat-session-events.ts'

/**
 * A turn's start (`AgentStart`, a local submit/HITL/regenerate/edit): its step's output follows the
 * last chat message. A resumed turn's tool batch comes before its first model step: it reaches
 * earlier parts only as the same call or the request an answer answers, else adds parts of its
 * own, so a provider's reused call id never lands on an earlier step's call.
 */
const turnStepStart = (
  streamId: string,
  messages: ReadonlyArray<AgentChatMessage>
): AgentChatStepStart => ({
  streamId,
  step: 0,
  after: Option.fromNullishOr(messages.at(-1)?.id),
  turn: true
})

export const initialAgentChatState: AgentChatState = {
  status: idleAgentStatus,
  subagents: [],
  chatMessages: [],
  sessionEvents: [],
  seenEventIds: HashSet.empty()
}

const hasSeenEventId = (seenEventIds: HashSet.HashSet<string>, event: AgentEvent) =>
  event.eventId !== undefined && HashSet.has(seenEventIds, event.eventId)

const rememberEventId = (seenEventIds: HashSet.HashSet<string>, event: AgentEvent) =>
  event.eventId === undefined ? seenEventIds : HashSet.add(seenEventIds, event.eventId)

const hasSeenEvent = (state: AgentChatState, event: AgentEvent) =>
  hasSeenEventId(state.seenEventIds, event)

const statusTree = (state: AgentChatState): AgentStatusTree => ({
  root: state.status,
  subagents: state.subagents
})

const withStatusTree = (state: AgentChatState, tree: AgentStatusTree): AgentChatState =>
  tree.root === state.status && tree.subagents === state.subagents
    ? state
    : { ...state, status: tree.root, subagents: tree.subagents }

/**
 * Whether the call a tool-batch event acts on (`hostToolCallMessage`) is that call, finished
 * (`isFinishedToolCall`): a start of it is a replay the chat keeps, as `reduceAgentEvents` does.
 */
const isSettledToolCall = (state: ExecutionProjection, call: ToolCall) =>
  isFinishedToolCall(state.chatMessages, call, state.stepStart?.after)

const started = (state: AgentChatState, next: AgentChatState): AgentChatState =>
  withStatusTree(next, startAgentStatusTree(statusTree(state)))

/**
 * Marks a turn start after the chat's last message (`stepStart`: step `0`, `turn: true`), as
 * `AgentStart` does, for a host that rebuilt the chat from a snapshot (`buildAgentChatMessages`,
 * `makeAgentChatEventProjectionState`) whose turn may resume: the resumed turn's tool batch, which
 * runs before its first model step and may come after the snapshot's `AgentStart`, then reaches the
 * snapshot's parts only as the same call (id, name and arguments) or, for answers, the part holding
 * their request, and adds a part of its own otherwise, never landing on an earlier step's call
 * reusing its id. A snapshot taken mid-step keeps working: that step's later host events for calls
 * in the snapshot's messages find them as the same call. Its later model events carrying
 * `executionStep` start the step they name (its missed `LLMStreamStart`); untagged ones (before the
 * next `LLMStreamStart`) still act as replays of an earlier turn's: a reused id among them can
 * reach an earlier step's call, as without a start. Pure; works on either chat state, typed with
 * the new `stepStart` (a narrower `stepStart` type the input had does not survive).
 */
export const markChatTurnStart = <
  State extends {
    readonly chatMessages: ReadonlyArray<AgentChatMessage>
    // `| undefined`: the chat Schemas type `stepStart` with `Schema.optional`.
    readonly stepStart?: AgentChatStepStart | undefined
  }
>(
  state: State
): Omit<State, 'stepStart'> & { readonly stepStart: AgentChatStepStart } => ({
  ...state,
  stepStart: turnStepStart('', state.chatMessages)
})

export const makeAgentChatEventProjectionState = (
  chatMessages: ReadonlyArray<AgentChatMessage> = []
): AgentChatEventProjectionState => ({
  chatMessages,
  seenEventIds: HashSet.empty()
})

/**
 * Applies replayable agent events to chat messages while deduping by `eventId`.
 *
 * Use this for durable streams that may reconnect, overlap, or replay events.
 * For ephemeral local streams, `applyAgentEventToChatMessages` is still useful. A host that also
 * folds the turn's status uses `stepAgentChatProjection`, which returns the same projection.
 */
export const applyAgentEventToChatProjection = (
  state: AgentChatEventProjectionState,
  event: AgentEvent,
  options: ApplyAgentEventToChatMessagesOptions = {}
): AgentChatEventProjectionState => stepAgentChatProjection(state, event, options).projection

/** One event applied to a chat projection (`stepAgentChatProjection`). */
export type AgentChatProjectionStep = {
  /** The projection after the event, as `applyAgentEventToChatProjection` returns it. */
  readonly projection: AgentChatEventProjectionState
  /**
   * The event the turn's status follows (`nextAgentStatus`, `nextAgentStatusTree`), as the
   * `useAgentChat` reducer folds it; `undefined` when the status must not move. An
   * `AgentAwaitingInput` keeps only the requests the projection shows pending after it, read in
   * the step the event acted in; it is `undefined` when every request names a call already
   * answered, cancelled, denied or finished (a replayed pause). Also `undefined` for an event seen
   * before (`eventId`), an event of a superseded, settled or stale execution, and a replayed start
   * of a call already finished.
   */
  readonly statusEvent: AgentEvent | undefined
  /**
   * The `LLMStreamStart` the event's execution missed, which the projection applied first (the
   * event names its step with `executionStep`, and its `executionId` was unseen: a mid-step
   * snapshot rebuild). Fold it into the status before `statusEvent`, as the `useAgentChat` reducer
   * and `reduceAgentEvents` do. Absent when nothing was missed or the missed start was stale.
   */
  readonly missedStart?: LLMStreamStart
}

/**
 * Applies one event as `applyAgentEventToChatProjection` does and returns the event a host's own
 * status fold should apply (`statusEvent`), so its status agrees with the chat: a replayed pause
 * whose calls are past their requests leaves the status as it was instead of blocking the turn
 * with no card to answer, and a pause naming some such calls blocks only on its other requests.
 * The `useAgentChat` reducer folds its status from the same `missedStart` (when present) and then
 * `statusEvent`. Pure.
 */
export const stepAgentChatProjection = (
  state: AgentChatEventProjectionState,
  event: AgentEvent,
  options: ApplyAgentEventToChatMessagesOptions = {}
): AgentChatProjectionStep =>
  stepAgentChatProjectionWith(chatExecutionOutput, state, event, options)

/**
 * What an execution's event produced (`chatExecutionOutput`): `before` is the chat the event is
 * applied to, `after` the chat it gave, `step` and `modelStep` the anchors its tool events and its
 * model output were scoped to.
 */
export type ChatExecutionOutputRecorder = (
  execution: AgentExecution<AgentChatExecutionOutput>,
  event: AgentEvent,
  before: ReadonlyArray<AgentChatMessage>,
  after: ReadonlyArray<AgentChatMessage>,
  step: ChatStepAnchor,
  modelStep: ChatStepAnchor
) => ReadonlyArray<AgentChatExecutionOutput>

/**
 * `stepAgentChatProjection` with the execution output recorder given (package-internal: the
 * differential test folds with a reference recorder that compares the whole chat).
 */
export const stepAgentChatProjectionWith = (
  executionOutput: ChatExecutionOutputRecorder,
  state: AgentChatEventProjectionState,
  event: AgentEvent,
  options: ApplyAgentEventToChatMessagesOptions
): AgentChatProjectionStep => {
  if (hasSeenEventId(state.seenEventIds, event)) {
    return { projection: state, statusEvent: undefined }
  }

  // A start this chat missed (a mid-step snapshot rebuild) is applied first, as it would have
  // been, except that it keeps the draft: a rebuilt draft is the missed execution's own output.
  const missed = missedAgentExecutionStart(state.executions ?? [], event)

  const started =
    missed === undefined
      ? undefined
      : projectExecutionEvent(state, missed, options, 'missed', executionOutput)

  const before = started === undefined ? state : { ...state, ...projectionFields(started) }
  const routed = projectExecutionEvent(before, event, options, 'seen', executionOutput)

  const step: AgentChatProjectionStep = {
    projection: {
      ...projectionFields(routed),
      seenEventIds: rememberEventId(state.seenEventIds, event)
    },
    statusEvent: routed.applied ? eventForStatus(routed, event, routed.pendingRequests) : undefined
  }

  return missed !== undefined && started?.applied === true ? { ...step, missedStart: missed } : step
}

/** A batch of events applied to a chat projection (`stepAgentChatProjectionAll`). */
export type AgentChatProjectionBatch = {
  /** The projection after the events, as folding `stepAgentChatProjection` over them gives it. */
  readonly projection: AgentChatEventProjectionState
  /**
   * The events the turn's status follows, in order: each event's `missedStart` (when present), then
   * its `statusEvent` (when defined). Fold every one, as the `useAgentChat` reducer does.
   */
  readonly statusEvents: ReadonlyArray<AgentEvent>
  /**
   * Whether the chat's message ids, in order, differ from the input's: a list keyed by message id
   * changes only then. Messages the events did not change keep their references either way.
   */
  readonly messageIdsChanged: boolean
}

/**
 * Applies events in order, as folding `stepAgentChatProjection` over them does (events seen before
 * are skipped by `eventId`), for a host that receives a turn's events in batches (one render per
 * batch). Pure; each event costs what one step does, plus one pass of reference comparisons over
 * the chat per batch for `messageIdsChanged`.
 */
export const stepAgentChatProjectionAll = (
  state: AgentChatEventProjectionState,
  events: Iterable<AgentEvent>,
  options: ApplyAgentEventToChatMessagesOptions = {}
): AgentChatProjectionBatch => {
  let projection = state
  const statusEvents: Array<AgentEvent> = []

  for (const event of events) {
    const step = stepAgentChatProjection(projection, event, options)

    projection = step.projection

    if (step.missedStart !== undefined) statusEvents.push(step.missedStart)

    if (step.statusEvent !== undefined) statusEvents.push(step.statusEvent)
  }

  return {
    projection,
    statusEvents,
    messageIdsChanged: !sameMessageIds(state.chatMessages, projection.chatMessages)
  }
}

const sameMessageIds = (
  before: ReadonlyArray<AgentChatMessage>,
  after: ReadonlyArray<AgentChatMessage>
) =>
  before === after ||
  (before.length === after.length &&
    before.every((message, index) => {
      const next = after[index]

      return message === next || message.id === next?.id
    }))

type ExecutionProjection = {
  readonly chatMessages: ReadonlyArray<AgentChatMessage>
  readonly executions?: AgentExecutions<AgentChatExecutionOutput> | undefined
  readonly stepStart?: AgentChatStepStart | undefined
}

type ExecutionProjectionFields = {
  chatMessages: ReadonlyArray<AgentChatMessage>
  executions?: AgentExecutions<AgentChatExecutionOutput>
  stepStart?: AgentChatStepStart
}

const projectionFields = (projection: ExecutionProjection): ExecutionProjection => {
  const fields: ExecutionProjectionFields = { chatMessages: projection.chatMessages }

  if (projection.executions !== undefined) fields.executions = projection.executions

  if (projection.stepStart !== undefined) fields.stepStart = projection.stepStart

  return fields
}

type ProjectedExecutionEvent = ExecutionProjection & {
  /** False when the event belonged to a superseded, settled or stale execution. */
  readonly applied: boolean
  /**
   * An applied `AgentAwaitingInput`'s requests the chat now shows pending: those it kept as they
   * were, naming a call already past its request (a replay), are left out.
   */
  readonly pendingRequests?: ReadonlyArray<HitlRequest>
}

/**
 * Applies one event with model-step execution routing (`executionId`): drops a superseded,
 * settled or stale execution's events, removes a superseded execution's provisional output when a
 * newer one of the same step starts, and at `AgentEnd` / `AgentAwaitingInput` shows the committed
 * answer of every step of the turn that ran more than once and shows another one. Tool events match
 * a call only in their step: an owned event's execution's, any other the latest step's.
 */
const projectExecutionEvent = (
  projection: ExecutionProjection,
  event: AgentEvent,
  options: ApplyAgentEventToChatMessagesOptions,
  origin: 'seen' | 'missed',
  executionOutput: ChatExecutionOutputRecorder
): ProjectedExecutionEvent => {
  const executions = projection.executions ?? []
  const route = routeAgentExecutionEvent(executions, event)

  if (Predicate.isTagged(route, 'Drop')) {
    const recorded = recordAgentExecutionEvent(executions, event, route, [])

    return recorded === executions
      ? { ...projection, applied: false }
      : { ...projection, executions: recorded, applied: false }
  }

  if (Predicate.isTagged(route, 'Stale')) {
    return { ...projection, executions: route.executions, applied: false }
  }

  const started = Predicate.isTagged(route, 'Start')
    ? discardChatExecutionOutput(
        projection.chatMessages,
        route.superseded.flatMap(execution => execution.output),
        new Set(route.superseded.flatMap(execution => execution.calls))
      )
    : projection.chatMessages

  const latest = projection.stepStart

  const committed =
    Predicate.isTagged(event, 'AgentEnd') || Predicate.isTagged(event, 'AgentAwaitingInput')
      ? disputedAgentSteps(executions, event).reduce(
          (messages, step) =>
            replaceWithCommittedAnswer(
              messages,
              step.shown.output,
              new Set(step.shown.calls),
              step.committed
            ),
          started
        )
      : started

  const owner = Predicate.isTagged(route, 'Owned')
    ? route.execution
    : Predicate.isTagged(route, 'Start')
      ? route.started
      : undefined

  // A missed start that supersedes nothing owns the draft still streaming (a rebuilt draft is its
  // output): its step starts before it, and a newer execution removes it, as the client's `text`.
  const streaming =
    origin === 'missed' && Predicate.isTagged(route, 'Start') && route.superseded.length === 0
      ? streamingDraftMessage(started)
      : undefined

  // Never another execution's message: only a draft no execution this chat saw produced.
  const draft =
    streaming !== undefined &&
    !executions.some(turn =>
      turn.executions.some(execution =>
        execution.output.some(
          output => Predicate.isTagged(output, 'Message') && output.messageId === streaming.id
        )
      )
    )
      ? streaming
      : undefined

  // A missed start that supersedes nothing starts its step before the chat's trailing tool-batch
  // messages (`trailingBatchMessages`): a batch delivered ahead of the answer is the step's own.
  const early =
    origin === 'missed' && Predicate.isTagged(route, 'Start') && route.superseded.length === 0
      ? trailingBatchMessages(started)
      : []

  const startAnchor = !Predicate.isTagged(route, 'Start')
    ? undefined
    : draft !== undefined
      ? Option.fromNullishOr(started.at(-2)?.id)
      : early.length > 0
        ? Option.fromNullishOr(started.at(-early.length - 1)?.id)
        : stepAnchor(route.superseded, started)

  const ownStep =
    startAnchor ?? (owner === undefined ? undefined : executionStepAnchor(owner.output))

  const step = ownStep ?? latest?.after

  // Model events before a turn's first model step replay an earlier turn's (any step, an earlier
  // turn's call first), never the resumed batch's call reusing its id.
  const turnStart = ownStep === undefined && latest?.turn === true ? latest : undefined

  const modelStep = turnStart === undefined ? step : undefined

  // A new stream can deliver its batch before either start. Across a closed stream boundary
  // only an exact call or request match can resume an older card, never just a reused id.
  const hostStep =
    latest?.closed && event.streamId !== undefined && event.streamId !== latest.streamId
      ? Option.fromNullishOr(committed.at(-1)?.id)
      : step

  // A missed start (`stepAgentChatProjection`) keeps the draft: a start only finalizes it here.
  const chatMessages =
    origin === 'missed'
      ? committed
      : applyExecutionEventToChatMessages(committed, event, options, {
          foreign: owner === undefined ? new Set<string>() : foreignMessages(executions, owner),
          step: hostStep,
          modelStep,
          hasTurnOutput:
            latest?.hasTurnOutput === true && latest.streamId === (event.streamId ?? ''),
          freshBatch:
            event.eventId !== undefined &&
            latest !== undefined &&
            latest.streamId === event.streamId &&
            latest.turn !== true &&
            !latest.closed,
          turnOutput:
            turnStart === undefined ? undefined : messagesAfterAnchor(committed, turnStart.after)
        })

  const after = recordAgentExecutionEvent(
    Predicate.isTagged(route, 'Start')
      ? endEarlierSteps(route.executions, route.started.step, event.streamId ?? '', started)
      : Predicate.isTagged(event, 'LLMStreamStart')
        ? endEarlierSteps(executions, event.step, event.streamId ?? '', chatMessages)
        : executions,
    event,
    route,
    owner === undefined
      ? []
      : [
          ...(startAnchor === undefined
            ? []
            : [AgentChatExecutionOutput.After({ messageId: startAnchor })]),
          ...(draft === undefined
            ? []
            : [AgentChatExecutionOutput.Message({ messageId: draft.id })]),
          ...executionOutput(owner, event, committed, chatMessages, step, modelStep)
        ]
  )

  const nextStart = nextStepStart(
    latest,
    event,
    route,
    startAnchor,
    chatMessages,
    chatMessages !== committed
  )

  // The messages the event removed (a draft only tool input held, a tool batch an answer took
  // over, a superseded execution's output): the chat's next message may take one's id.
  const scanFrom = removalScanStart(event, route, step, projection.chatMessages)

  const removed =
    scanFrom === undefined
      ? noRemovedMessages
      : removedMessages(projection.chatMessages, chatMessages, scanFrom)

  const { executions: forgotten, stepStart } = forgetRemovedMessages(after, nextStart, removed)

  const projected: ExecutionProjectionFields = { chatMessages }

  if (forgotten !== executions || projection.executions !== undefined) {
    projected.executions = forgotten
  }

  if (stepStart !== undefined) projected.stepStart = stepStart

  if (!Predicate.isTagged(event, 'AgentAwaitingInput')) return { ...projected, applied: true }

  // Read from the result, through the step the event acted in: a request the chat kept leaves its
  // call past its request; one it applied made the call pending.
  const pendingRequests = event.requests.filter(
    request => !isPastRequestToolCall(chatMessages, request.call, hostStep)
  )

  return { ...projected, applied: true, pendingRequests }
}

/**
 * The latest step's start after an event: an `LLMStreamStart` records its step (a tagged one where
 * its execution's step starts; an untagged retry of the latest step keeps that step's start; any
 * other starts before the chat's trailing tool-batch messages, a batch delivered ahead of its
 * answer, `trailingBatchMessages`), and `AgentStart` sets a turn start (`turnStepStart`; a turn's
 * steps are numbered afresh). Remember visible turn output across steers until a terminal closes
 * the step and clears that flag.
 */
const nextStepStart = (
  latest: AgentChatStepStart | undefined,
  event: AgentEvent,
  route: AgentExecutionRoute<AgentChatExecutionOutput>,
  startAnchor: Option.Option<string> | undefined,
  messages: ReadonlyArray<AgentChatMessage>,
  changed: boolean
): AgentChatStepStart | undefined => {
  if (Predicate.isTagged(event, 'AgentStart')) return turnStepStart(event.streamId ?? '', messages)

  const streamId = event.streamId ?? ''

  if (
    latest?.streamId === streamId &&
    changed &&
    !latest.hasTurnOutput &&
    (Predicate.isTagged(event, 'AssistantMessage') ||
      Predicate.isTagged(event, 'ToolExecutionCompleted') ||
      Predicate.isTagged(event, 'ToolExecutionAccepted') ||
      Predicate.isTagged(event, 'ToolExecutionError'))
  ) {
    return { ...latest, hasTurnOutput: true }
  }

  if (latest !== undefined && isTerminalAgentEvent(event))
    return { ...Struct.omit(latest, ['hasTurnOutput']), closed: true }

  if (!Predicate.isTagged(event, 'LLMStreamStart') || Predicate.isTagged(route, 'Owned')) {
    return latest
  }

  const output =
    latest?.streamId === streamId && latest.hasTurnOutput ? ({ hasTurnOutput: true } as const) : {}

  if (startAnchor !== undefined)
    return { streamId, step: event.step, after: startAnchor, ...output }

  return latest !== undefined &&
    !latest.closed &&
    latest.turn !== true &&
    latest.streamId === streamId &&
    latest.step === event.step &&
    isLatestStepAnchor(messages, latest.after)
    ? latest
    : {
        streamId,
        step: event.step,
        ...output,
        after: Option.fromNullishOr(messages.at(-trailingBatchMessages(messages).length - 1)?.id)
      }
}

/**
 * Where a step's output starts, recorded when an execution starts: the anchor of the execution it
 * superseded (the step's first), else the last chat message.
 */
const stepAnchor = (
  superseded: ReadonlyArray<AgentExecution<AgentChatExecutionOutput>>,
  messages: ReadonlyArray<AgentChatMessage>
): Option.Option<string> =>
  executionStepAnchor(superseded.flatMap(execution => execution.output)) ??
  Option.fromNullishOr(messages.at(-1)?.id)

/**
 * The chat messages other executions still hold as their output (an earlier step's answer kept
 * for reconciling): the owner's events never change them. Released turns (ended or retired) hold
 * no output and are skipped, so an owned event's cost does not grow with the turns folded before.
 */
const foreignMessages = (
  executions: AgentExecutions<AgentChatExecutionOutput>,
  owner: AgentExecution<AgentChatExecutionOutput>
): ReadonlySet<string> => {
  const foreign = new Set<string>()

  for (const turn of executions) {
    if (isReleasedAgentExecutionTurn(turn)) continue

    for (const execution of turn.executions) {
      if (execution.executionId === owner.executionId) continue

      for (const output of execution.output) {
        if (Predicate.isTagged(output, 'Message')) foreign.add(output.messageId)
      }
    }
  }

  return foreign
}

/**
 * When a later step of a turn starts (with or without `executionId`), the executions of its earlier
 * steps kept for reconciling record where their step's output ends (`Until`), once: the last chat
 * message before the first later step. An untagged start settles nothing, so the kept execution
 * can still be live then.
 */
const endEarlierSteps = (
  turns: AgentExecutions<AgentChatExecutionOutput>,
  step: number,
  streamId: string,
  messages: ReadonlyArray<AgentChatMessage>
): AgentExecutions<AgentChatExecutionOutput> => {
  const until = AgentChatExecutionOutput.Until({
    messageId: Option.fromNullishOr(messages.at(-1)?.id)
  })

  const ends = (execution: AgentExecution<AgentChatExecutionOutput>) =>
    execution.status !== 'Superseded' &&
    execution.step < step &&
    execution.output.length > 0 &&
    !execution.output.some(output => Predicate.isTagged(output, 'Until'))

  return turns.map(turn =>
    turn.streamId !== streamId || turn.retired || !turn.executions.some(ends)
      ? turn
      : {
          ...turn,
          executions: turn.executions.map(execution =>
            ends(execution) ? { ...execution, output: [...execution.output, until] } : execution
          )
        }
  )
}

/**
 * What an execution's event produced: the chat messages it created, and each tool part it touched
 * first in its step (`step`), with the part it replaced (a provider can reuse a call id within a
 * step) so removal can restore it.
 */
const chatExecutionOutput: ChatExecutionOutputRecorder = (
  execution,
  event,
  before,
  after,
  step,
  modelStep
) => {
  const messageWithToolCall = (messages: ReadonlyArray<AgentChatMessage>, callId: string) =>
    stepToolCallMessage(messages, callId, step)

  // An execution's events add messages only at the chat's end and replace only messages after the
  // model's step start (`modelStep`; every message when it is unknown), so only those are compared:
  // an event's cost follows its step, not the chat (checked against a whole-chat comparison:
  // `test/property/chat-execution-output.property.test.ts`). It assumes owned events never reuse
  // the id of a message before the step's start: one that did would be recorded as created here,
  // where the whole chat holds the id already. Messages the model stream creates take the next
  // sequence's id; only a host event tagged against the contract (host events carry no
  // `executionId`) can: a tagged `AgentError` writes `markChatError`'s fixed `'error-message'`,
  // which an earlier step's error may hold before the step's start.
  const stepBefore = before.slice(stepStartIndex(before, modelStep))
  const stepAfter = after.slice(stepStartIndex(after, modelStep))
  const known = new Set(stepBefore.map(message => message.id))

  const touched = new Set(
    execution.output.flatMap(output =>
      Predicate.isTagged(output, 'ToolPart') ? [output.callId] : []
    )
  )

  const created = stepAfter.flatMap(message =>
    known.has(message.id) ? [] : [AgentChatExecutionOutput.Message({ messageId: message.id })]
  )

  const parts = agentEventToolCallIds(event).flatMap(callId => {
    if (touched.has(callId)) return []

    const prior = messageWithToolCall(before, callId)
    const current = messageWithToolCall(after, callId)
    const holder = prior ?? current

    if (holder === undefined) return []

    const priorPart = Option.fromNullishOr(
      prior?.parts.find(part => Predicate.isTagged(part, 'ToolCall') && part.call.id === callId)
    )

    return [AgentChatExecutionOutput.ToolPart({ callId, messageId: holder.id, prior: priorPart })]
  })

  return [...created, ...replacedMessages(execution, event, stepBefore, stepAfter), ...parts]
}

/**
 * Messages an execution's `AssistantMessage` replaced without having created them (one in its step
 * matched by a reused call id, or any message when no start was seen), recorded once with how they
 * were.
 */
const replacedMessages = (
  execution: AgentExecution<AgentChatExecutionOutput>,
  event: AgentEvent,
  before: ReadonlyArray<AgentChatMessage>,
  after: ReadonlyArray<AgentChatMessage>
): ReadonlyArray<AgentChatExecutionOutput> => {
  if (!Predicate.isTagged(event, 'AssistantMessage')) return []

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

  return before.flatMap(prior => {
    const next = current.get(prior.id)

    return next === undefined || next === prior || recorded.has(prior.id)
      ? []
      : [AgentChatExecutionOutput.ReplacedMessage({ prior })]
  })
}

export type AgentChatAction =
  | { readonly _tag: 'HydrateMessage'; readonly message: AgentMessage }
  | { readonly _tag: 'Submit'; readonly message: UserMessage }
  | { readonly _tag: 'AppendMessage'; readonly message: AgentMessage }
  | { readonly _tag: 'SubmitHitlResponse'; readonly response: HitlResponse }
  | { readonly _tag: 'DeleteRound'; readonly messageId: string }
  | { readonly _tag: 'RegenerateFrom'; readonly messageId: string }
  | { readonly _tag: 'EditUserMessage'; readonly messageId: string; readonly content: Content }
  | ({ readonly _tag: 'Event'; readonly event: AgentEvent } & ApplyAgentEventToChatMessagesOptions)
  | { readonly _tag: 'Error'; readonly message: string }
  | { readonly _tag: 'Abort' }

/**
 * A new stream starts with `chatMessages`: its event ids, executions, steps and pauses are its own,
 * from a turn start after the last message (`turnStepStart`), so a resumed tool batch without
 * `AgentStart` still stays off earlier steps' calls.
 */
const restarted = (
  state: AgentChatState,
  chatMessages: ReadonlyArray<AgentChatMessage>
): AgentChatState => ({
  ...Struct.omit(state, ['hitlPauses']),
  chatMessages,
  seenEventIds: HashSet.empty(),
  executions: [],
  stepStart: turnStepStart('', chatMessages)
})

/**
 * Records the pause every `AgentAwaitingInput` names (`rememberHitlPause`), seen or not: a replay
 * from an earlier index re-reads the later pauses after the earlier ones, so it ends at the latest
 * even when an answer cleared `seenEventIds` and only the earlier pauses read as new.
 */
const rememberPause = (state: AgentChatState, event: AgentEvent): AgentChatState => {
  const pauses = state.hitlPauses ?? emptyHitlPauses
  const next = rememberHitlPause(pauses, event)

  return next === pauses ? state : { ...state, hitlPauses: next }
}

const noRemovedMessages: ReadonlyMap<string, Option.Option<string>> = new Map()

/**
 * Where to look for the messages an event removed (`removedMessages`), or `undefined` for an event
 * that removes none (deltas, tool input starts, the tool batch, requests and answers: per-event
 * work stays on the step's tail, `packages/agent/AGENTS.md`, cost). Step boundaries scan the whole
 * chat, as they already do: a start (`LLMStreamStart`, a start route, `AgentStart`) discards or
 * finalizes drafts and a superseded execution's output, and a terminal (`AgentEnd`,
 * `AgentAwaitingInput`, `AgentError`) settles the stream, puts committed answers in place and
 * replaces the error notice. `ToolInputEnd` (its input part, `withoutToolInput`) and
 * `AssistantMessage` (a tool batch it took over, `gatherPlacedTwins`) remove only in the model
 * step: from its start, or with none known from where the current step's messages start
 * (`twinsStart`). Edits forget their own removals: `DeleteRound` (`forgetDeletedMessages`), and
 * regenerate and edit start afresh (`restarted`: no executions, a new step start).
 */
const removalScanStart = (
  event: AgentEvent,
  route: AgentExecutionRoute<AgentChatExecutionOutput>,
  step: ChatStepAnchor,
  before: ReadonlyArray<AgentChatMessage>
): number | undefined => {
  if (
    Predicate.isTagged(route, 'Start') ||
    Predicate.isTagged(event, 'LLMStreamStart') ||
    Predicate.isTagged(event, 'AgentStart') ||
    Predicate.isTagged(event, 'AgentEnd') ||
    Predicate.isTagged(event, 'AgentAwaitingInput') ||
    Predicate.isTagged(event, 'AgentError')
  ) {
    return 0
  }

  if (
    !Predicate.isTagged(event, 'ToolInputEnd') &&
    !Predicate.isTagged(event, 'AssistantMessage')
  ) {
    return undefined
  }

  // Before the first model start, replay lookup can reach before the turn anchor. Only the
  // current step's draft or batch can be removed, so the turn anchor still bounds this scan.
  return Math.max((step === undefined ? twinsStart(before) : stepStartIndex(before, step)) - 1, 0)
}

/**
 * The messages of `before` from `from` on that `after` no longer holds, each with the message an
 * anchor on it moves to: the nearest earlier one `after` still holds (none: the chat's start).
 * Removal is read by id: a message an event removes and recreates with the same id (a terminal's
 * `settleUnfinishedStream` dropping an emptied draft, then `appendTurnMessagesIfEmpty` appending
 * the turn's messages from the next sequence) reads as kept. That leaves no stale name behind: the
 * terminal settles its turn's executions, clearing their output.
 */
const removedMessages = (
  before: ReadonlyArray<AgentChatMessage>,
  after: ReadonlyArray<AgentChatMessage>,
  from: number
): ReadonlyMap<string, Option.Option<string>> => {
  if (before === after || before.length <= from) return noRemovedMessages

  // Messages before `from` are kept as they were (the event acts only after it).
  const kept = new Set(after.slice(from).map(message => message.id))

  const removed = new Map<string, Option.Option<string>>()

  let previous: Option.Option<string> = Option.fromNullishOr(before[from - 1]?.id)

  for (const message of before.slice(from)) {
    if (kept.has(message.id)) {
      previous = Option.some(message.id)
    } else {
      removed.set(message.id, previous)
    }
  }

  return removed
}

/** The execution ledger and the latest step start, as one event leaves them. */
type ProjectionAnchors = {
  readonly executions: AgentExecutions<AgentChatExecutionOutput>
  readonly stepStart: AgentChatStepStart | undefined
}

/**
 * Executions and the step start forget messages the chat no longer holds (`removed`): the chat's
 * next message may take a removed one's id (`nextMessageSequence`), and nothing may name it as the
 * removed one. Output naming one goes (else the new message would read as that execution's), and
 * an anchor on one (`After`, `Until`, the step start) moves to the nearest earlier message kept.
 */
const forgetRemovedMessages = (
  executions: AgentExecutions<AgentChatExecutionOutput>,
  stepStart: AgentChatStepStart | undefined,
  removed: ReadonlyMap<string, Option.Option<string>>
): ProjectionAnchors => {
  if (removed.size === 0) return { executions, stepStart }

  const moved = (anchor: Option.Option<string>) =>
    Option.isSome(anchor) ? (removed.get(anchor.value) ?? anchor) : anchor

  const forget = (output: AgentChatExecutionOutput): ReadonlyArray<AgentChatExecutionOutput> =>
    Match.value(output).pipe(
      Match.withReturnType<ReadonlyArray<AgentChatExecutionOutput>>(),
      Match.tag('Message', 'ToolPart', current =>
        removed.has(current.messageId) ? [] : [current]
      ),
      Match.tag('ReplacedMessage', current => (removed.has(current.prior.id) ? [] : [current])),
      Match.tag('After', current =>
        moved(current.messageId) === current.messageId
          ? [current]
          : [AgentChatExecutionOutput.After({ messageId: moved(current.messageId) })]
      ),
      Match.tag('Until', current =>
        moved(current.messageId) === current.messageId
          ? [current]
          : [AgentChatExecutionOutput.Until({ messageId: moved(current.messageId) })]
      ),
      Match.exhaustive
    )

  const forgotten = executions.map(turn => {
    if (isReleasedAgentExecutionTurn(turn)) return turn

    const turnExecutions = turn.executions.map(execution => {
      const output = execution.output.flatMap(forget)

      return output.length === execution.output.length &&
        output.every((current, index) => current === execution.output[index])
        ? execution
        : { ...execution, output }
    })

    return turnExecutions.every((execution, index) => execution === turn.executions[index])
      ? turn
      : { ...turn, executions: turnExecutions }
  })

  return {
    executions: forgotten.every((turn, index) => turn === executions[index])
      ? executions
      : forgotten,
    stepStart:
      stepStart === undefined || moved(stepStart.after) === stepStart.after
        ? stepStart
        : { ...stepStart, after: moved(stepStart.after) }
  }
}

/** Whether an execution's output names a message among `deleted`. */
const namesDeletedMessage = (output: AgentChatExecutionOutput, deleted: ReadonlySet<string>) =>
  Match.value(output).pipe(
    Match.tag('Message', 'ToolPart', current => deleted.has(current.messageId)),
    Match.tag('ReplacedMessage', current => deleted.has(current.prior.id)),
    Match.tag('After', 'Until', current =>
      Option.match(current.messageId, { onNone: () => false, onSome: id => deleted.has(id) })
    ),
    Match.exhaustive
  )

/**
 * A delete forgets the messages it removed: the chat's next message takes a removed one's id
 * (`nextMessageSequence`), and nothing may name it as the removed one. A step start anchored on
 * one follows the last message the delete kept instead (else that message would read as before
 * its own step), and executions drop the output naming one (else it would read as theirs, or as
 * where their step starts or ends; without its anchor a step starts after the user message it
 * answers, `stepOutputStart`).
 */
const forgetDeletedMessages = (
  state: AgentChatState,
  deletedMessageIds: ReadonlyArray<string>
): AgentChatState => {
  const deleted = new Set(deletedMessageIds)
  const stepStart = state.stepStart
  const executions = state.executions ?? []

  const forgotten = executions.map(turn => {
    const turnExecutions = turn.executions.map(execution =>
      execution.output.some(output => namesDeletedMessage(output, deleted))
        ? {
            ...execution,
            output: execution.output.filter(output => !namesDeletedMessage(output, deleted))
          }
        : execution
    )

    return turnExecutions.every((execution, index) => execution === turn.executions[index])
      ? turn
      : { ...turn, executions: turnExecutions }
  })

  const withExecutions = forgotten.every((turn, index) => turn === executions[index])
    ? state
    : { ...state, executions: forgotten }

  return stepStart === undefined ||
    Option.isNone(stepStart.after) ||
    !deleted.has(stepStart.after.value)
    ? withExecutions
    : {
        ...withExecutions,
        stepStart: { ...stepStart, after: Option.fromNullishOr(state.chatMessages.at(-1)?.id) }
      }
}

const withoutFailure = (state: AgentChatState): AgentChatState =>
  Predicate.isTagged(state.status, 'Failed') ? { ...state, status: idleAgentStatus } : state

/**
 * The event the turn's status follows after an applied event (`state`: the projection after it),
 * `undefined` when it must not move it: a replayed start of an already settled call must not
 * reopen the turn, and a pause blocks only on the requests the chat shows pending
 * (`pendingRequests`), none when every one names a call past its request (a replay the chat kept
 * as it was).
 */
const eventForStatus = (
  state: ExecutionProjection,
  event: AgentEvent,
  pendingRequests: ReadonlyArray<HitlRequest> | undefined
): AgentEvent | undefined => {
  if (Predicate.isTagged(event, 'ToolExecutionStarted')) {
    return isSettledToolCall(state, event.call) ? undefined : event
  }

  if (!Predicate.isTagged(event, 'AgentAwaitingInput') || pendingRequests === undefined) {
    return event
  }

  if (!Arr.isReadonlyArrayNonEmpty(pendingRequests)) return undefined

  return pendingRequests.length === event.requests.length
    ? event
    : AgentAwaitingInput.make({ ...event, requests: pendingRequests })
}

export const reduceAgentChatState = (
  state: AgentChatState,
  action: AgentChatAction
): AgentChatState =>
  Match.value(action).pipe(
    Match.withReturnType<AgentChatState>(),
    Match.tag('HydrateMessage', current =>
      withoutFailure({
        ...state,
        chatMessages: appendProtocolMessage(state.chatMessages, current.message)
      })
    ),
    Match.tag('Submit', current =>
      started(state, {
        ...restarted(state, appendProtocolMessage(state.chatMessages, current.message)),
        sessionEvents: [
          ...state.sessionEvents,
          UserMessageSubmitted.make({ message: current.message })
        ]
      })
    ),
    Match.tag('AppendMessage', current =>
      withoutFailure({
        ...state,
        chatMessages: appendProtocolMessage(state.chatMessages, current.message),
        sessionEvents: [
          ...state.sessionEvents,
          ProtocolMessageAppended.make({ message: current.message })
        ]
      })
    ),
    Match.tag('SubmitHitlResponse', current =>
      started(
        state,
        restarted(
          state,
          // User data is not a validated tool result until the server accepts it. Keep the
          // form mounted while submitting and never replay an optimistic invalid payload.
          Predicate.isTagged(current.response, 'InputResponse') ||
            Predicate.isTagged(current.response, 'InteractionResponse')
            ? state.chatMessages
            : applyAgentEventToChatMessages(state.chatMessages, hitlResponseEvent(current.response))
        )
      )
    ),
    Match.tag('DeleteRound', current =>
      Match.value(deleteChatRound(state.chatMessages, current.messageId)).pipe(
        Match.withReturnType<AgentChatState>(),
        Match.tag('NotFound', () => state),
        Match.tag('Deleted', next =>
          forgetDeletedMessages(
            withoutFailure({
              ...state,
              chatMessages: next.messages,
              sessionEvents: [
                ...state.sessionEvents,
                RoundDeleted.make({
                  roundStartMessageId: next.roundStartMessageId,
                  deletedMessageIds: next.deletedMessageIds
                })
              ]
            }),
            next.deletedMessageIds
          )
        ),
        Match.exhaustive
      )
    ),
    Match.tag('RegenerateFrom', current =>
      Match.value(regenerateChatMessagesFrom(state.chatMessages, current.messageId)).pipe(
        Match.withReturnType<AgentChatState>(),
        Match.tag('NotFound', () => state),
        Match.tag('Regenerated', next =>
          started(state, {
            ...restarted(state, next.messages),
            sessionEvents: [
              ...state.sessionEvents,
              MessagesRegenerated.make({
                fromMessageId: current.messageId,
                keptMessageIds: next.messages.map(message => message.id)
              })
            ]
          })
        ),
        Match.exhaustive
      )
    ),
    Match.tag('EditUserMessage', current =>
      Match.value(editChatUserMessage(state.chatMessages, current.messageId, current.content)).pipe(
        Match.withReturnType<AgentChatState>(),
        Match.tag('NotFound', 'NotUserMessage', () => state),
        Match.tag('Edited', next =>
          started(state, {
            ...restarted(state, next.messages),
            sessionEvents: [
              ...state.sessionEvents,
              UserMessageEdited.make({
                messageId: next.messageId,
                content: current.content,
                keptMessageIds: next.messages.map(message => message.id)
              })
            ]
          })
        ),
        Match.exhaustive
      )
    ),
    Match.tag('Event', current => {
      const paused = rememberPause(state, current.event)

      if (hasSeenEvent(paused, current.event)) {
        return paused
      }

      const step = stepAgentChatProjection(paused, current.event, current)

      const projected: AgentChatState = {
        ...Struct.omit(paused, ['executions', 'stepStart']),
        ...step.projection
      }

      const tree = [step.missedStart, step.statusEvent].reduce(
        (current: AgentStatusTree, event) =>
          event === undefined ? current : nextAgentStatusTree(current, event),
        statusTree(paused)
      )

      return withStatusTree(projected, tree)
    }),
    Match.tag('Error', current =>
      withStatusTree(
        { ...state, chatMessages: markChatError(state.chatMessages, current.message) },
        settleAgentStatusTree(statusTree(state), AgentFailed.make({ message: current.message }))
      )
    ),
    Match.tag('Abort', () =>
      withStatusTree(state, settleAgentStatusTree(statusTree(state), idleAgentStatus))
    ),
    Match.exhaustive
  )

export const hasAgentMessageReasoning = (message: AgentMessage) =>
  Predicate.isTagged(message, 'Assistant') &&
  message.parts.some(part => Predicate.isTagged(part, 'Reasoning') && part.text.length > 0)

export const hasAgentChatReasoningSummary = (state: AgentChatState) =>
  state.chatMessages.some(message =>
    message.parts.some(part => Predicate.isTagged(part, 'Reasoning') && part.text.length > 0)
  )

export const isActiveChatToolPart = (part: AgentChatPart) =>
  Predicate.isTagged(part, 'ToolCall') &&
  !Predicate.isTagged(part.state, 'Completed') &&
  !Predicate.isTagged(part.state, 'Accepted') &&
  !Predicate.isTagged(part.state, 'ProviderCompleted') &&
  !Predicate.isTagged(part.state, 'QuestionAnswered') &&
  !Predicate.isTagged(part.state, 'QuestionCancelled') &&
  !Predicate.isTagged(part.state, 'InputSubmitted') &&
  !Predicate.isTagged(part.state, 'InputCancelled') &&
  !Predicate.isTagged(part.state, 'InteractionCancelled') &&
  !Predicate.isTagged(part.state, 'Errored') &&
  !Predicate.isTagged(part.state, 'Denied')

export type ActiveChatToolPart = Extract<AgentChatPart, { readonly _tag: 'ToolCall' }>

export const isCompletedChatToolPart = (part: AgentChatPart) =>
  Predicate.isTagged(part, 'ToolCall') && Predicate.isTagged(part.state, 'Completed')

export type CompletedChatToolPart = Extract<AgentChatPart, { readonly _tag: 'ToolCall' }>

export const getActiveChatToolParts = (messages: ReadonlyArray<AgentChatMessage>) =>
  messages.flatMap(message =>
    message.parts.filter((part): part is ActiveChatToolPart => isActiveChatToolPart(part))
  )

export const getCompletedChatToolParts = (messages: ReadonlyArray<AgentChatMessage>) =>
  messages.flatMap(message =>
    message.parts.filter((part): part is CompletedChatToolPart => isCompletedChatToolPart(part))
  )

type AgentChatLiveActivityInput = {
  readonly isTextRunning: boolean
  readonly activeToolCallCount: number
  readonly isVoiceActive: boolean
}

export const getAgentChatLiveActivityCount = ({
  isTextRunning,
  activeToolCallCount,
  isVoiceActive
}: AgentChatLiveActivityInput) =>
  (isTextRunning ? 1 : 0) + activeToolCallCount + (isVoiceActive ? 1 : 0)
