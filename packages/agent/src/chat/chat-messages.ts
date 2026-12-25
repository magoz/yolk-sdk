import { Array as Arr, Data, Equal, Hash, Match, Option, Predicate, Struct } from 'effect'
import type { AgentToolRun } from '@yolk-sdk/agent/client'
import { isActiveToolRun, toolRunCall, toolRunId, toolRunRequestId } from '../client/state.ts'
import {
  isInstructionMessage,
  AssistantAgentMessage,
  AssistantReasoningPart,
  AssistantTextPart,
  HostToolCallPart,
  NoteMessage,
  ProviderToolCallPart,
  ProviderToolResultPart,
  type InputRequest,
  type InteractionRequest,
  type QuestionRequest,
  type ToolApprovalRequest,
  ToolResult,
  ToolResultMessage,
  toolResultMessageFromResult,
  ToolCall,
  UserMessage,
  appendTextToContent,
  contentParts,
  formatInputResponseContent,
  formatQuestionResponseContent,
  inputResponseStructuredContent,
  isContentEmpty,
  questionResponseStructuredContent,
  type AgentEvent,
  type AgentMessage,
  type AssistantPart,
  type Content,
  type MessageEnvelope
} from '@yolk-sdk/agent/protocol'
import {
  AgentChatPart,
  ChatToolState,
  type AgentChatExecutionOutput,
  type AgentChatMessage,
  type AgentChatNote,
  type ChatPartState
} from './chat-schemas.ts'

export type DeleteChatRoundResult =
  | { readonly _tag: 'NotFound' }
  | {
      readonly _tag: 'Deleted'
      readonly roundStartMessageId: string
      readonly deletedMessageIds: ReadonlyArray<string>
      readonly messages: ReadonlyArray<AgentChatMessage>
    }

export const DeleteChatRoundResult = Data.taggedEnum<DeleteChatRoundResult>()

export type EditChatUserMessageResult =
  | { readonly _tag: 'NotFound' }
  | { readonly _tag: 'NotUserMessage' }
  | {
      readonly _tag: 'Edited'
      readonly messageId: string
      readonly messages: ReadonlyArray<AgentChatMessage>
    }

export const EditChatUserMessageResult = Data.taggedEnum<EditChatUserMessageResult>()

export type RegenerateChatMessagesResult =
  | { readonly _tag: 'NotFound' }
  | {
      readonly _tag: 'Regenerated'
      readonly messages: ReadonlyArray<AgentChatMessage>
    }

export const RegenerateChatMessagesResult = Data.taggedEnum<RegenerateChatMessagesResult>()

export type ApplyAgentEventToChatMessagesOptions = {
  readonly nowMs?: number
}

const messageId = (sequence: number, role: AgentChatMessage['role']) =>
  `message-${sequence}-${role}`

// The id is saved, so it keeps its `turn-` prefix (ADR 0026).
const roundId = (sequence: number) => `turn-${sequence}`

const lastRoundId = (messages: ReadonlyArray<AgentChatMessage>) => messages.at(-1)?.roundId

/**
 * Continue the highest sequence (committed answers can be inserted earlier). Reserve the
 * protocol slots of paired host results, just as a stored build does. Only
 * inspect the parts of the highest message; earlier results are in its sequence already.
 */
const nextMessageSequence = (messages: ReadonlyArray<AgentChatMessage>) => {
  let latest: AgentChatMessage | undefined

  for (const message of messages) {
    if (message.sequence >= 0 && (latest === undefined || message.sequence > latest.sequence))
      latest = message
  }

  if (latest === undefined) return 0

  const results =
    latest.role === 'assistant'
      ? latest.parts.filter(
          part =>
            Predicate.isTagged(part, 'ToolCall') &&
            (Predicate.isTagged(part.state, 'Completed') ||
              Predicate.isTagged(part.state, 'Accepted') ||
              Predicate.isTagged(part.state, 'Errored') ||
              Predicate.isTagged(part.state, 'Denied') ||
              Predicate.isTagged(part.state, 'InputSubmitted') ||
              Predicate.isTagged(part.state, 'InputCancelled') ||
              Predicate.isTagged(part.state, 'QuestionAnswered') ||
              Predicate.isTagged(part.state, 'QuestionCancelled'))
        ).length
      : 0

  return latest.sequence + 1 + results
}

/**
 * `messages` with the message at `index` replaced by `update(message)`. The same array when the
 * update returns the message itself (or `index` is out of range): every other message keeps its
 * reference, and an unchanged chat keeps the array's.
 */
const updateMessageAt = (
  messages: ReadonlyArray<AgentChatMessage>,
  index: number,
  update: (message: AgentChatMessage) => AgentChatMessage
): ReadonlyArray<AgentChatMessage> => {
  const message = messages[index]

  if (message === undefined) return messages

  const next = update(message)

  if (next === message) return messages

  const updated = messages.slice()

  updated[index] = next

  return updated
}

/** `message` with `parts` mapped by `update`; the same message when no part changed. */
const updateMessageParts = (
  message: AgentChatMessage,
  update: (part: AgentChatPart) => AgentChatPart
): AgentChatMessage => {
  let parts: Array<AgentChatPart> | undefined

  message.parts.forEach((part, index) => {
    const next = update(part)

    if (next === part) return

    parts ??= message.parts.slice()
    parts[index] = next
  })

  return parts === undefined ? message : { ...message, parts }
}

type ChatMessageEnvelopeFields = {
  createdAtMs?: MessageEnvelope['createdAtMs']
  author?: MessageEnvelope['author']
  annotations?: MessageEnvelope['annotations']
}

/** A note's envelope: `createdAtMs` and `annotations` (a note has no `author`: `from` is). */
const noteEnvelope = (message: MessageEnvelope) => {
  const fields: Omit<ChatMessageEnvelopeFields, 'author'> = {}

  if (message.createdAtMs !== undefined) fields.createdAtMs = message.createdAtMs

  if (message.annotations !== undefined) fields.annotations = message.annotations

  return fields
}

const chatMessageEnvelope = (message: MessageEnvelope) => {
  const fields: ChatMessageEnvelopeFields = {}

  if (message.createdAtMs !== undefined) {
    fields.createdAtMs = message.createdAtMs
  }

  if (message.author !== undefined) {
    fields.author = message.author
  }

  if (message.annotations !== undefined) {
    fields.annotations = message.annotations
  }

  return fields
}

/**
 * `message` without its optional `field` (`Struct.omit` over the union would merge its variants;
 * a note never holds either field).
 */
const withoutChatMessageField = (
  message: AgentChatMessage,
  field: 'interrupted' | 'toolBatch'
): AgentChatMessage => (message.role === 'note' ? message : Struct.omit(message, [field]))

/** `chatMessage` with the answer's `interrupted`, absent when the answer has none. */
const withAssistantInterruption = (
  chatMessage: AgentChatMessage,
  message: AssistantAgentMessage
): AgentChatMessage => {
  if (chatMessage.role === 'note') return chatMessage

  const rest =
    chatMessage.interrupted === undefined ? chatMessage : Struct.omit(chatMessage, ['interrupted'])

  return message.interrupted === undefined ? rest : { ...rest, interrupted: message.interrupted }
}

/** The note's own fields (`AgentChatNote`), each only when set. */
type ChatNoteFields = {
  from: NoteMessage['from']
  inReplyTo?: NoteMessage['inReplyTo']
  hop?: NoteMessage['hop']
}

const chatNote = (message: NoteMessage): AgentChatNote => {
  const note: ChatNoteFields = { from: message.from }

  if (message.inReplyTo !== undefined) note.inReplyTo = message.inReplyTo

  if (message.hop !== undefined) note.hop = message.hop

  return note
}

/** A note's chat message (ADR 0023): its own role, never a user message, in the round `roundId`. */
const noteChatMessage = (
  message: NoteMessage,
  sequence: number,
  currentRoundId: string
): AgentChatMessage => ({
  id: messageId(sequence, 'note'),
  roundId: currentRoundId,
  sequence,
  role: 'note',
  ...noteEnvelope(message),
  note: chatNote(message),
  parts: [
    AgentChatPart.Text({
      id: `message-${sequence}-note-text`,
      content: message.content,
      state: 'done'
    })
  ]
})

const userChatMessage = (message: UserMessage, sequence: number): AgentChatMessage => ({
  id: messageId(sequence, 'user'),
  roundId: roundId(sequence),
  sequence,
  role: 'user',
  ...chatMessageEnvelope(message),
  parts: [
    AgentChatPart.Text({
      id: `message-${sequence}-user-text`,
      content: message.content,
      state: 'done'
    })
  ]
})

export type BuildAgentChatMessagesInput = {
  readonly messages: ReadonlyArray<AgentMessage>
  readonly userDraft: string
  readonly assistantDraft: string
  readonly reasoningDraft: string
  readonly toolRuns: ReadonlyArray<AgentToolRun>
  readonly error: string | null
}

const toolRunNameEntry = (run: AgentToolRun): ReadonlyArray<readonly [string, string]> =>
  Match.value(run).pipe(
    Match.withReturnType<ReadonlyArray<readonly [string, string]>>(),
    Match.tag('InputStreaming', current =>
      current.name === undefined ? [] : [[current.id, current.name]]
    ),
    Match.tag('Denied', () => []),
    Match.tag('QuestionAnswered', 'QuestionCancelled', current =>
      current.request === undefined ? [] : [[current.request.call.id, current.request.call.name]]
    ),
    Match.tag('QuestionRequested', current => [
      [current.request.call.id, current.request.call.name]
    ]),
    Match.tag('InputRequested', current => [[current.request.call.id, current.request.call.name]]),
    Match.tag('InputSubmitted', 'InputCancelled', current =>
      current.request === undefined ? [] : [[current.request.call.id, current.request.call.name]]
    ),
    Match.tag('InteractionRequested', current => [
      [current.request.call.id, current.request.call.name]
    ]),
    Match.tag('InteractionSubmitted', 'InteractionCancelled', current =>
      current.request === undefined ? [] : [[current.request.call.id, current.request.call.name]]
    ),
    Match.tag(
      'InputReady',
      'ApprovalRequested',
      'Executing',
      'Accepted',
      'Completed',
      'Errored',
      'ProviderCompleted',
      current => [[current.call.id, current.call.name]]
    ),
    Match.exhaustive
  )

const assistantToolNameEntries = (
  message: AgentMessage
): ReadonlyArray<readonly [string, string]> =>
  Predicate.isTagged(message, 'Assistant')
    ? message.parts.flatMap(part =>
        Predicate.isTagged(part, 'HostToolCall') || Predicate.isTagged(part, 'ProviderToolCall')
          ? [[part.call.id, part.call.name]]
          : []
      )
    : []

const collectToolNames = (
  messages: ReadonlyArray<AgentMessage>,
  toolRuns: ReadonlyArray<AgentToolRun>
): ReadonlyMap<string, string> =>
  new Map([...toolRuns.flatMap(toolRunNameEntry), ...messages.flatMap(assistantToolNameEntries)])

// Schema.Class.make retains excess own properties; select only result payload fields.
type ToolResultFromMessageFields = {
  toolCallId: ToolResultMessage['toolCallId']
  content: ToolResultMessage['content']
  isError?: ToolResultMessage['isError']
  structuredContent?: ToolResultMessage['structuredContent']
  acceptance?: ToolResultMessage['acceptance']
}

const toolResultFromMessage = (message: ToolResultMessage): ToolResult =>
  ToolResult.make(
    (() => {
      const fields: ToolResultFromMessageFields = {
        toolCallId: message.toolCallId,
        content: message.content
      }

      if (message.isError !== undefined) {
        fields.isError = message.isError
      }

      if (message.structuredContent !== undefined) {
        fields.structuredContent = message.structuredContent
      }

      if (message.acceptance !== undefined) {
        fields.acceptance = message.acceptance
      }

      return fields
    })()
  )

/**
 * A tool call part of an assistant message in `buildAgentChatMessages`' input: `key` names the part
 * (`assistantToolPartKey`), `inputIndex` its message's index in that input (never
 * its sequence).
 */
type ToolCallSlot = {
  readonly key: string
  readonly inputIndex: number
  readonly call: ToolCall
}

const assistantToolPartKey = (inputIndex: number, partIndex: number) => `${inputIndex}:${partIndex}`

const collectToolCallSlots = (messages: ReadonlyArray<AgentMessage>): ReadonlyArray<ToolCallSlot> =>
  messages.flatMap((message, inputIndex) =>
    Predicate.isTagged(message, 'Assistant')
      ? message.parts.flatMap((part, partIndex) =>
          Predicate.isTagged(part, 'HostToolCall') || Predicate.isTagged(part, 'ProviderToolCall')
            ? [
                {
                  key: assistantToolPartKey(inputIndex, partIndex),
                  inputIndex,
                  call: part.call
                }
              ]
            : []
        )
      : []
  )

const findLastSlot = (
  slots: ReadonlyArray<ToolCallSlot>,
  predicate: (slot: ToolCallSlot) => boolean
): ToolCallSlot | undefined => Option.getOrUndefined(Arr.findLast(slots, predicate))

/** A result message paired with the tool call part it belongs to (`collectToolResultPairs`). */
type PairedToolResult = {
  readonly key: string
  readonly message: ToolResultMessage
  readonly inputIndex: number
}

/**
 * The tool call part each `ToolResult` message belongs to: the last part with its id before it
 * (providers reuse call ids across steps, so a result never reaches another step's call, earlier
 * or later). A result with no part before it pairs with none and shows as its own message; a part
 * no result follows has none (several results: the last).
 */
const collectToolResultPairs = (
  messages: ReadonlyArray<AgentMessage>,
  slots: ReadonlyArray<ToolCallSlot>
): ReadonlyArray<PairedToolResult> =>
  messages.flatMap((message, inputIndex) => {
    if (!Predicate.isTagged(message, 'ToolResult')) return []

    const slot = findLastSlot(
      slots,
      current => current.inputIndex < inputIndex && current.call.id === message.toolCallId
    )

    return slot === undefined ? [] : [{ key: slot.key, message, inputIndex }]
  })

/** A run placed on a part, with its index in `toolRuns`. */
type PlacedToolRun = {
  readonly run: AgentToolRun
  readonly index: number
}

/**
 * Whether a run holding no call (`answer`) is the answer to `run`: a denial to a pending approval,
 * another answer to the run holding the request it answers (`requestId`).
 */
const answersToolRun = (answer: AgentToolRun, run: AgentToolRun) => {
  if (Predicate.isTagged(answer, 'Denied')) return Predicate.isTagged(run, 'ApprovalRequested')

  const requestId = toolRunRequestId(answer)

  return requestId !== undefined && toolRunRequestId(run) === requestId
}

/**
 * The run each tool call part shows. `toolRuns` can hold several runs for a reused call id
 * (`reduceAgentEvents`), and snapshot hosts pass runs of several steps (pending requests, accepted
 * interactions), so a run goes to one part, later runs first (the last run of a call is its
 * latest), each part taking at most one:
 *
 * - A run holding a call (`toolRunCall`: its own, or its request's) takes the last part holding the
 *   same call (id, name and arguments equal) no later run took; when no part holds it (arguments a
 *   host normalized), the last untaken part with its id and name and no result message, so a
 *   pending request is never hidden. A different name is another step's call: it shows nowhere.
 * - Then a run holding no call (an input still streaming, an answer or denial without its request)
 *   that answers an earlier run on a part (`answersToolRun`) replaces it there, as the later state
 *   of that call (unless a later answer already did); else it takes the last untaken part with its
 *   id: one without a result message first when the run still waits on its result
 *   (`isActiveToolRun`: an input streaming, a submitted interaction), any otherwise (a settled
 *   answer or denial).
 *
 * A part no run reaches keeps the state its messages give it.
 */
const collectToolRunsByPart = (
  slots: ReadonlyArray<ToolCallSlot>,
  runs: ReadonlyArray<AgentToolRun>,
  results: ReadonlyMap<string, PairedToolResult>
): ReadonlyMap<string, AgentToolRun> => {
  const latestFirst = Arr.reverse(runs.map((run, index): PlacedToolRun => ({ run, index })))

  const place = (
    placed: ReadonlyMap<string, PlacedToolRun>,
    slot: ToolCallSlot | undefined,
    run: PlacedToolRun
  ): ReadonlyMap<string, PlacedToolRun> =>
    slot === undefined ? placed : new Map([...placed, [slot.key, run]])

  const untaken =
    (placed: ReadonlyMap<string, PlacedToolRun>, matches: (slot: ToolCallSlot) => boolean) =>
    (slot: ToolCallSlot) =>
      !placed.has(slot.key) && matches(slot)

  const withoutResult = (slot: ToolCallSlot) => !results.has(slot.key)

  const byCall = latestFirst.reduce<ReadonlyMap<string, PlacedToolRun>>((placed, current) => {
    const call = toolRunCall(current.run)

    if (call === undefined) return placed

    const exact = (slot: ToolCallSlot) => Equal.equals(slot.call, call)

    if (slots.some(exact))
      return place(placed, findLastSlot(slots, untaken(placed, exact)), current)

    return place(
      placed,
      findLastSlot(
        slots,
        untaken(
          placed,
          slot => slot.call.id === call.id && slot.call.name === call.name && withoutResult(slot)
        )
      ),
      current
    )
  }, new Map())

  const placed = latestFirst.reduce<ReadonlyMap<string, PlacedToolRun>>((placed, current) => {
    if (toolRunCall(current.run) !== undefined) return placed

    const id = toolRunId(current.run)
    const withId = (slot: ToolCallSlot) => slot.call.id === id

    const answered = findLastSlot(slots, slot => {
      const claimant = byCall.get(slot.key)

      return (
        withId(slot) &&
        claimant !== undefined &&
        claimant.index < current.index &&
        answersToolRun(current.run, claimant.run)
      )
    })

    if (answered !== undefined) {
      // A later answer of the same call already replaced the run it answers.
      return placed.get(answered.key) === byCall.get(answered.key)
        ? place(placed, answered, current)
        : placed
    }

    // A run still waiting on its result (an input streaming, a submitted interaction the server has
    // not run) belongs to a part without one; a settled answer to the plain last part, as before.
    const waiting = isActiveToolRun(current.run)

    return place(
      placed,
      (waiting
        ? findLastSlot(
            slots,
            untaken(placed, slot => withId(slot) && withoutResult(slot))
          )
        : undefined) ?? findLastSlot(slots, untaken(placed, withId)),
      current
    )
  }, byCall)

  return new Map(Arr.map([...placed], ([key, current]) => [key, current.run] as const))
}

const questionRequestFromToolState = (state: ChatToolState): QuestionRequest | undefined =>
  Match.value(state).pipe(
    Match.tag('QuestionRequested', current => current.request),
    Match.tag('QuestionAnswered', 'QuestionCancelled', current => current.request),
    Match.tag(
      'Called',
      'InputStreaming',
      'InputRequested',
      'InputSubmitted',
      'InputCancelled',
      'InteractionRequested',
      'InteractionSubmitted',
      'InteractionCancelled',
      'ApprovalRequested',
      'Denied',
      'Running',
      'Accepted',
      'Completed',
      'Errored',
      'ProviderCompleted',
      () => undefined
    ),
    Match.exhaustive
  )

const inputRequestFromToolState = (state: ChatToolState): InputRequest | undefined =>
  Match.value(state).pipe(
    Match.tag('InputRequested', current => current.request),
    Match.tag('InputSubmitted', 'InputCancelled', current => current.request),
    Match.tag(
      'Called',
      'InputStreaming',
      'ApprovalRequested',
      'Denied',
      'QuestionRequested',
      'QuestionAnswered',
      'QuestionCancelled',
      'InteractionRequested',
      'InteractionSubmitted',
      'InteractionCancelled',
      'Running',
      'Accepted',
      'Completed',
      'Errored',
      'ProviderCompleted',
      () => undefined
    ),
    Match.exhaustive
  )

const interactionRequestFromToolState = (state: ChatToolState): InteractionRequest | undefined =>
  Match.value(state).pipe(
    Match.tag('InteractionRequested', current => current.request),
    Match.tag('InteractionSubmitted', 'InteractionCancelled', current => current.request),
    Match.tag(
      'Called',
      'InputStreaming',
      'InputRequested',
      'InputSubmitted',
      'InputCancelled',
      'ApprovalRequested',
      'Denied',
      'QuestionRequested',
      'QuestionAnswered',
      'QuestionCancelled',
      'Running',
      'Accepted',
      'Completed',
      'Errored',
      'ProviderCompleted',
      () => undefined
    ),
    Match.exhaustive
  )

type QuestionTerminalState = Extract<
  ChatToolState,
  { readonly _tag: 'QuestionAnswered' | 'QuestionCancelled' }
>

const preserveQuestionRequest = (
  request: QuestionRequest | undefined,
  state: QuestionTerminalState
): QuestionTerminalState =>
  state.request !== undefined || request === undefined ? state : { ...state, request }

type InputTerminalState = Extract<
  ChatToolState,
  { readonly _tag: 'InputSubmitted' | 'InputCancelled' }
>

const preserveInputRequest = (
  request: InputRequest | undefined,
  state: InputTerminalState
): InputTerminalState =>
  state.request !== undefined || request === undefined ? state : { ...state, request }

type InteractionTerminalState = Extract<
  ChatToolState,
  { readonly _tag: 'InteractionSubmitted' | 'InteractionCancelled' }
>

const preserveInteractionRequest = (
  request: InteractionRequest | undefined,
  state: InteractionTerminalState
): InteractionTerminalState =>
  state.request !== undefined || request === undefined ? state : { ...state, request }

/** The approval request a call's state carries (pending, or the one a denial denied). */
const approvalRequestOf = (state: ChatToolState): ToolApprovalRequest | undefined =>
  Predicate.isTagged(state, 'ApprovalRequested') || Predicate.isTagged(state, 'Denied')
    ? state.request
    : undefined

/** A denial, keeping the approval request it denies (as the client's `Denied` run). */
const deniedState = (reason: string, request: ToolApprovalRequest | undefined): ChatToolState =>
  request === undefined
    ? ChatToolState.Denied({ reason })
    : ChatToolState.Denied({ reason, request })

const toolStateFor = (
  run: AgentToolRun | undefined,
  message: ToolResultMessage | undefined
): ChatToolState => {
  const result = message === undefined ? undefined : toolResultFromMessage(message)

  // Persisted acknowledgements outrank stale transient runs after hydration.
  if (message?.acceptance !== undefined && result !== undefined) {
    return ChatToolState.Accepted({ result, resultEnvelope: chatMessageEnvelope(message) })
  }

  if (Predicate.isTagged(run, 'Executing')) {
    return ChatToolState.Running({ startedAtMs: run.startedAtMs })
  }

  if (Predicate.isTagged(run, 'InputStreaming')) {
    return ChatToolState.InputStreaming({ input: run.input })
  }

  if (Predicate.isTagged(run, 'ApprovalRequested')) {
    return ChatToolState.ApprovalRequested({ request: run.request })
  }

  if (Predicate.isTagged(run, 'Denied')) {
    return deniedState(run.reason, run.request)
  }

  if (Predicate.isTagged(run, 'InputRequested')) {
    return ChatToolState.InputRequested({ request: run.request })
  }

  if (Predicate.isTagged(run, 'InputSubmitted')) {
    return preserveInputRequest(
      run.request,
      ChatToolState.InputSubmitted({ response: run.response })
    )
  }

  if (Predicate.isTagged(run, 'InputCancelled')) {
    return preserveInputRequest(
      run.request,
      ChatToolState.InputCancelled({ response: run.response })
    )
  }

  if (Predicate.isTagged(run, 'InteractionRequested')) {
    return ChatToolState.InteractionRequested({ request: run.request })
  }

  if (Predicate.isTagged(run, 'InteractionSubmitted')) {
    return preserveInteractionRequest(
      run.request,
      ChatToolState.InteractionSubmitted({ response: run.response })
    )
  }

  if (Predicate.isTagged(run, 'InteractionCancelled')) {
    return preserveInteractionRequest(
      run.request,
      ChatToolState.InteractionCancelled({ response: run.response })
    )
  }

  if (Predicate.isTagged(run, 'QuestionRequested')) {
    return ChatToolState.QuestionRequested({ request: run.request })
  }

  if (Predicate.isTagged(run, 'QuestionAnswered')) {
    return preserveQuestionRequest(
      run.request,
      ChatToolState.QuestionAnswered({ response: run.response })
    )
  }

  if (Predicate.isTagged(run, 'QuestionCancelled')) {
    return preserveQuestionRequest(
      run.request,
      ChatToolState.QuestionCancelled({ response: run.response })
    )
  }

  if (Predicate.isTagged(run, 'Completed')) {
    return ChatToolState.Completed({
      result: run.result,
      startedAtMs: run.startedAtMs,
      endedAtMs: run.endedAtMs
    })
  }

  if (Predicate.isTagged(run, 'Accepted')) {
    return ChatToolState.Accepted({
      result: run.result,
      startedAtMs: run.startedAtMs,
      endedAtMs: run.endedAtMs
    })
  }

  if (Predicate.isTagged(run, 'Errored')) {
    return ChatToolState.Errored({ message: run.message, endedAtMs: run.endedAtMs })
  }

  if (Predicate.isTagged(run, 'ProviderCompleted')) {
    return ChatToolState.ProviderCompleted({ result: run.result })
  }

  if (result !== undefined) {
    return result.acceptance === undefined
      ? ChatToolState.Completed({ result })
      : ChatToolState.Accepted({ result })
  }

  return ChatToolState.Called()
}

/** Each tool call part's run and result message, by `assistantToolPartKey`. */
type ToolPartSources = {
  readonly toolResultsByPart: ReadonlyMap<string, PairedToolResult>
  readonly toolRunsByPart: ReadonlyMap<string, AgentToolRun>
}

const noToolPartSources: ToolPartSources = {
  toolResultsByPart: new Map(),
  toolRunsByPart: new Map()
}

/**
 * Where a built message's tool parts find their runs and results: the message's index in the
 * input `buildAgentChatMessages` collected them from (`assistantToolPartKey`), never its sequence,
 * which can start after a chat's messages.
 */
type ToolPartPairing = {
  readonly inputIndex: number
  readonly sources: ToolPartSources
}

const unpaired: ToolPartPairing = { inputIndex: -1, sources: noToolPartSources }

const textPartId = (sequence: number, kind: 'Text' | 'Reasoning', index: number) =>
  `message-${sequence}-${kind === 'Text' ? 'assistant-text' : 'reasoning'}-${index}`

/** Use the call id when unique, even if a provider repeats an id or uses a numbered suffix. */
const uniquePartId = (base: string, ids: Set<string>) => {
  let id = base
  let suffix = 2

  while (ids.has(id)) id = `${base}-${suffix++}`

  ids.add(id)

  return id
}

const callPartId = (sequence: number, callId: string, ids: Set<string>) =>
  uniquePartId(`message-${sequence}-tool-call-${callId}`, ids)

const assistantPartsFromMessage = ({
  message,
  sequence,
  pairing
}: {
  readonly message: Extract<AgentMessage, { readonly _tag: 'Assistant' }>
  /** The message's sequence: its parts' ids. */
  readonly sequence: number
  readonly pairing: ToolPartPairing
}): ReadonlyArray<AgentChatPart> => {
  const slot = (partIndex: number) => assistantToolPartKey(pairing.inputIndex, partIndex)
  const ids = new Set<string>()
  let texts = 0
  let thoughts = 0

  return message.parts.flatMap((part, partIndex): ReadonlyArray<AgentChatPart> =>
    Match.value(part).pipe(
      Match.withReturnType<ReadonlyArray<AgentChatPart>>(),
      Match.tag('Reasoning', current =>
        current.text.length > 0
          ? [
              AgentChatPart.Reasoning({
                id: textPartId(sequence, 'Reasoning', thoughts++),
                text: current.text,
                state: 'done'
              })
            ]
          : []
      ),
      Match.tag('Text', current => [
        AgentChatPart.Text({
          id: textPartId(sequence, 'Text', texts++),
          content: current.content,
          state: 'done'
        })
      ]),
      Match.tag('HostToolCall', 'ProviderToolCall', current => [
        AgentChatPart.ToolCall({
          id: callPartId(sequence, current.call.id, ids),
          call: current.call,
          state: toolStateFor(
            pairing.sources.toolRunsByPart.get(slot(partIndex)),
            pairing.sources.toolResultsByPart.get(slot(partIndex))?.message
          )
        })
      ]),
      Match.tag('ProviderToolResult', current => [
        {
          ...toolResultMessageFromResult(current.result),
          id: uniquePartId(`message-${sequence}-provider-tool-result-${current.toolCallId}`, ids),
          toolCallId: current.toolCallId,
          name: current.toolCallId
        }
      ]),
      Match.exhaustive
    )
  )
}

const assistantChatMessage = (
  message: AssistantAgentMessage,
  sequence: number,
  currentRoundId: string,
  parts: ReadonlyArray<AgentChatPart> = assistantPartsFromMessage({
    message,
    sequence,
    pairing: unpaired
  })
): AgentChatMessage =>
  withAssistantInterruption(
    {
      id: messageId(sequence, 'assistant'),
      roundId: currentRoundId,
      sequence,
      role: 'assistant',
      ...chatMessageEnvelope(message),
      parts
    },
    message
  )

const hasStreamingPart = (message: AgentChatMessage) =>
  message.parts.some(
    part =>
      (Predicate.isTagged(part, 'Text') || Predicate.isTagged(part, 'Reasoning')) &&
      part.state === 'streaming'
  )

/**
 * The chat's last message when it is an assistant message still streaming: a draft a host rebuilt
 * from a snapshot, which the execution whose start the chat missed streamed (package-internal).
 */
export const streamingDraftMessage = (
  messages: ReadonlyArray<AgentChatMessage>
): AgentChatMessage | undefined => {
  const last = messages.at(-1)

  return last !== undefined && last.role === 'assistant' && hasStreamingPart(last)
    ? last
    : undefined
}

/**
 * A tool batch no answer placed: a message a host event created (`toolBatch`), holding only calls
 * host events set. A call-only answer (no text) is never one, whatever its calls' states.
 */
const isBatchOnlyMessage = (message: AgentChatMessage) =>
  message.toolBatch === true &&
  message.parts.length > 0 &&
  message.parts.every(part => Predicate.isTagged(part, 'ToolCall') && isHostToolState(part.state))

/** `message` without the tool-batch mark: an answer placed into it. */
const placedMessage = (message: AgentChatMessage): AgentChatMessage =>
  message.toolBatch === undefined ? message : withoutChatMessageField(message, 'toolBatch')

/**
 * The chat's trailing tool-batch messages (`isBatchOnlyMessage`), first to last
 * (package-internal): a batch delivered before the answer of a step whose start the chat missed
 * is that step's output, so the step starts before it.
 */
export const trailingBatchMessages = (
  messages: ReadonlyArray<AgentChatMessage>
): ReadonlyArray<AgentChatMessage> => {
  let index = messages.length

  while (index > 0) {
    const message = messages[index - 1]

    if (message === undefined || !isBatchOnlyMessage(message)) break

    index -= 1
  }

  return messages.slice(index)
}

const hasStreamingTextPart = (message: AgentChatMessage) =>
  message.parts.some(part => Predicate.isTagged(part, 'Text') && part.state === 'streaming')

const hasToolCall = (message: AgentChatMessage, callId: string) =>
  message.parts.some(part => Predicate.isTagged(part, 'ToolCall') && part.call.id === callId)

const isOpenToolState = (state: ChatToolState) =>
  Predicate.isTagged(state, 'Called') ||
  Predicate.isTagged(state, 'InputStreaming') ||
  Predicate.isTagged(state, 'ApprovalRequested') ||
  Predicate.isTagged(state, 'QuestionRequested') ||
  Predicate.isTagged(state, 'InputRequested') ||
  Predicate.isTagged(state, 'InteractionRequested') ||
  Predicate.isTagged(state, 'Running')

const hasOpenToolCall = (message: AgentChatMessage) =>
  message.parts.some(part => Predicate.isTagged(part, 'ToolCall') && isOpenToolState(part.state))

/**
 * Chat messages an event may not change: those another model-step execution still holds as its
 * output (`applyExecutionEventToChatMessages`). Its own output then goes to a new message.
 */
type ForeignMessages = ReadonlySet<string>

const noForeignMessages: ForeignMessages = new Set()

/**
 * Where an event may match or place a tool call: from the index `from`, outside `foreign`. With
 * `replays`, a host event acting on a call the step does not hold, or holds as another call reusing
 * the id (a replay of an earlier step's event without event id, or a late tool-batch event after
 * the next step started), acts on the earlier part it replays (`matchedToolCallIndex`) instead.
 */
type ToolPartScope = {
  readonly freshBatch?: boolean
  readonly from: number
  readonly foreign: ForeignMessages
  readonly replays: boolean
  /**
   * Where a model event looks for the call it places already shown (`placedTwinIndex`), when that
   * is not `from`: with no model step start known, after the last answer placed or user message
   * (`twinsStart`), so a model step never takes an earlier step's card of the same call (a poll).
   */
  readonly twinsFrom?: number
}

/**
 * The last index in `[from, end)` whose message satisfies `predicate` (`-1`: none). Scans back from
 * `end`, so a match near the chat's end (the current step) costs only the messages after it.
 */
const findLastMessageIndex = (
  messages: ReadonlyArray<AgentChatMessage>,
  predicate: (message: AgentChatMessage) => boolean,
  from = 0,
  end = messages.length
) => {
  for (let index = end - 1; index >= Math.max(from, 0); index -= 1) {
    const message = messages[index]

    if (message !== undefined && predicate(message)) return index
  }

  return -1
}

/**
 * The index of the latest message with the id (`-1`: none, or `None`). The projection never repeats
 * an id, but a chat a host built or edited itself may: the search runs back from the end, where
 * the step anchors it looks for are (each recorded as the chat's last message), so the latest
 * message with the id wins.
 */
const indexOfMessage = (messages: ReadonlyArray<AgentChatMessage>, id: Option.Option<string>) =>
  Option.match(id, {
    onNone: () => -1,
    onSome: messageId => findLastMessageIndex(messages, message => message.id === messageId)
  })

const isUserMessage = (message: AgentChatMessage) => message.role === 'user'

/** The last user message before `end` (`-1`: none). */
const lastUserIndex = (messages: ReadonlyArray<AgentChatMessage>, end = messages.length) =>
  findLastMessageIndex(messages, isUserMessage, 0, end)

/**
 * Where the current model step's output starts in the chat: after this message (none: the chat was
 * empty when it started), or `undefined` when no start was seen.
 */
export type ChatStepAnchor = Option.Option<string> | undefined

/**
 * The index of the first chat message a step's tool events may match a call in (package-internal):
 * providers reuse call ids across steps, so a call is matched only after its step's start, never in
 * an earlier step. Without a known start (none seen, or its message is gone) every message, the
 * last one holding the call winning, as replays of an earlier call without event ids expect.
 */
export const stepStartIndex = (
  messages: ReadonlyArray<AgentChatMessage>,
  anchor: ChatStepAnchor
) => {
  if (anchor === undefined) return 0

  const index = indexOfMessage(messages, anchor)

  return Option.isSome(anchor) && index === -1 ? 0 : index + 1
}

/** The last message at or after `from`, outside `foreign`, holding the call (`-1`: none). */
const toolCallMessageIndex = (
  messages: ReadonlyArray<AgentChatMessage>,
  callId: string,
  scope: ToolPartScope
) =>
  findLastMessageIndex(
    messages,
    message => !scope.foreign.has(message.id) && hasToolCall(message, callId),
    scope.from
  )

type ToolCallPart = Extract<AgentChatPart, { readonly _tag: 'ToolCall' }>

/**
 * Whether a part is the one a host event replays: `true`, `false` (it is another call, or holds
 * another request), or `undefined` when the part does not say (an input still streaming, whose
 * call is a placeholder; a call before its request). As the client's `ReplayedRun`.
 */
type ReplayedPart = (part: ToolCallPart) => boolean | undefined

/** A tool-batch or request event replays the part holding the same call it names. */
const sameCall =
  (call: ToolCall): ReplayedPart =>
  part =>
    Predicate.isTagged(part.state, 'InputStreaming') ? undefined : Equal.equals(part.call, call)

/** The request a call's state carries (pending or answered), if any. */
const toolStateRequestId = (state: ChatToolState): string | undefined =>
  Match.value(state).pipe(
    Match.tag('ApprovalRequested', 'Denied', current => current.request?.requestId),
    Match.tag(
      'QuestionRequested',
      'InputRequested',
      'InteractionRequested',
      current => current.request.requestId
    ),
    Match.tag(
      'QuestionAnswered',
      'QuestionCancelled',
      'InputSubmitted',
      'InputCancelled',
      'InteractionSubmitted',
      'InteractionCancelled',
      current => current.response.requestId
    ),
    Match.tag(
      'Called',
      'InputStreaming',
      'Running',
      'Accepted',
      'Completed',
      'Errored',
      'ProviderCompleted',
      () => undefined
    ),
    Match.exhaustive
  )

/** A call with its result: completed, accepted, errored, or the provider's result. */
const hasToolResultState = (state: ChatToolState) =>
  Predicate.isTagged(state, 'Completed') ||
  Predicate.isTagged(state, 'Accepted') ||
  Predicate.isTagged(state, 'Errored') ||
  Predicate.isTagged(state, 'ProviderCompleted')

/**
 * An answer replays the part holding the request it answers. A part with its result is never the
 * one (the loop asks only before a result, so an answer reaching it is a replay), as the client's
 * `answeredRequest`; a running part does not say (an answer can precede its request there).
 */
const answeredRequest =
  (requestId: string): ReplayedPart =>
  part => {
    if (hasToolResultState(part.state)) return false

    const held = toolStateRequestId(part.state)

    return held === undefined ? undefined : held === requestId
  }

/**
 * A denial replays a pending approval. It never answers a part with its result (the loop asks only
 * before a result) or one holding a question, input or interaction request or answer (a denial
 * answers only an approval); a part that holds no request does not say. As the client's
 * `pendingApproval`.
 */
const pendingApproval: ReplayedPart = part =>
  Match.value(part.state).pipe(
    Match.withReturnType<boolean | undefined>(),
    Match.tag('ApprovalRequested', () => true),
    Match.tag(
      'Completed',
      'Accepted',
      'Errored',
      'ProviderCompleted',
      'QuestionRequested',
      'QuestionAnswered',
      'QuestionCancelled',
      'InputRequested',
      'InputSubmitted',
      'InputCancelled',
      'InteractionRequested',
      'InteractionSubmitted',
      'InteractionCancelled',
      () => false
    ),
    Match.tag('Called', 'InputStreaming', 'Running', 'Denied', () => undefined),
    Match.exhaustive
  )

/** The last part of `message` holding the call id, if any. */
const lastToolCallPart = (
  message: AgentChatMessage | undefined,
  callId: string
): ToolCallPart | undefined =>
  message === undefined
    ? undefined
    : Option.getOrUndefined(
        Arr.findLast(
          message.parts,
          (part): part is ToolCallPart =>
            Predicate.isTagged(part, 'ToolCall') && part.call.id === callId
        )
      )

/**
 * The message an event acts on a call in: the last one of its step (`scope`) holding the call;
 * else, for a host event that may replay one (`scope.replays`), the last earlier message holding
 * the part it replays (`replayed`: the same call, or the request an answer answers). The step's
 * part also gives way to that earlier part when it is known to be another call or to hold another
 * request (a replay without event id of an earlier step's event, after a later step reused the
 * id), as the client's `toolRunIndex`. A later step's call reusing the id is another call: the
 * step then adds it, and an answer changes nothing.
 */
const matchedToolCallIndex = (
  messages: ReadonlyArray<AgentChatMessage>,
  callId: string,
  scope: ToolPartScope,
  replayed: ReplayedPart
) => {
  const index = toolCallMessageIndex(messages, callId, scope)

  if (!scope.replays) return index

  const current = lastToolCallPart(messages[index], callId)

  if (current !== undefined && replayed(current) !== false) return index

  const earlier = findLastMessageIndex(
    messages,
    message =>
      !scope.foreign.has(message.id) &&
      message.parts.some(
        part =>
          Predicate.isTagged(part, 'ToolCall') && part.call.id === callId && replayed(part) === true
      ),
    0,
    scope.from
  )

  // An unseen batch id after a model start can be a new poll before its answer. Replays with
  // ids were deduplicated before routing; unkeyed deliveries still use the earlier call.
  if (scope.freshBatch && index === -1) {
    const prior = lastToolCallPart(messages[earlier], callId)

    if (
      prior !== undefined &&
      !Predicate.isTagged(prior.state, 'Running') &&
      !Predicate.isTagged(prior.state, 'Accepted')
    )
      return -1
  }

  return earlier === -1 ? index : earlier
}

/** The chat message an event of the step that started after `anchor` matches a call in. */
export const stepToolCallMessage = (
  messages: ReadonlyArray<AgentChatMessage>,
  callId: string,
  anchor: ChatStepAnchor
): AgentChatMessage | undefined =>
  messages[
    toolCallMessageIndex(messages, callId, {
      from: stepStartIndex(messages, anchor),
      foreign: noForeignMessages,
      replays: false
    })
  ]

/**
 * The chat message a host event of the latest step (started after `anchor`) acting on `call` (the
 * tool batch) updates: its step's, else (the step lacks the id, or holds another call with it) the
 * earlier one holding the same call it replays (`matchedToolCallIndex`).
 */
export const hostToolCallMessage = (
  messages: ReadonlyArray<AgentChatMessage>,
  call: ToolCall,
  anchor: ChatStepAnchor
): AgentChatMessage | undefined =>
  messages[
    matchedToolCallIndex(
      messages,
      call.id,
      { from: stepStartIndex(messages, anchor), foreign: noForeignMessages, replays: true },
      sameCall(call)
    )
  ]

/**
 * Whether a step that started after `anchor` is still the chat's latest: that message is still
 * there (or the chat was empty) and no user message followed it.
 */
export const isLatestStepAnchor = (
  messages: ReadonlyArray<AgentChatMessage>,
  anchor: Option.Option<string>
) => {
  const index = indexOfMessage(messages, anchor)

  return (
    (Option.isNone(anchor) || index !== -1) &&
    findLastMessageIndex(messages, isUserMessage, index + 1) === -1
  )
}

const findMessageIndex = (messages: ReadonlyArray<AgentChatMessage>, messageId: string) =>
  messages.findIndex(message => message.id === messageId)

export const deleteChatRound = (
  messages: ReadonlyArray<AgentChatMessage>,
  messageId: string
): DeleteChatRoundResult => {
  const targetIndex = findMessageIndex(messages, messageId)

  if (targetIndex === -1) {
    return DeleteChatRoundResult.NotFound()
  }

  const target = messages[targetIndex]

  if (target === undefined) {
    return DeleteChatRoundResult.NotFound()
  }

  const deletedMessages = messages.filter(message => message.roundId === target.roundId)
  const roundStartMessage = deletedMessages[0]

  return DeleteChatRoundResult.Deleted({
    roundStartMessageId: roundStartMessage?.id ?? target.id,
    deletedMessageIds: deletedMessages.map(message => message.id),
    messages: messages.filter(message => message.roundId !== target.roundId)
  })
}

export const regenerateChatMessagesFrom = (
  messages: ReadonlyArray<AgentChatMessage>,
  messageId: string
): RegenerateChatMessagesResult => {
  const targetIndex = findMessageIndex(messages, messageId)

  if (targetIndex === -1) {
    return RegenerateChatMessagesResult.NotFound()
  }

  const target = messages[targetIndex]

  if (target === undefined) {
    return RegenerateChatMessagesResult.NotFound()
  }

  return RegenerateChatMessagesResult.Regenerated({
    // From a user message or a note, its answer is regenerated; from an answer, the answer.
    messages: messages.slice(
      0,
      target.role === 'user' || target.role === 'note' ? targetIndex + 1 : targetIndex
    )
  })
}

export const editChatUserMessage = (
  messages: ReadonlyArray<AgentChatMessage>,
  messageId: string,
  content: Content
): EditChatUserMessageResult => {
  const targetIndex = findMessageIndex(messages, messageId)

  if (targetIndex === -1) {
    return EditChatUserMessageResult.NotFound()
  }

  const target = messages[targetIndex]

  if (target === undefined) {
    return EditChatUserMessageResult.NotFound()
  }

  if (target.role !== 'user') {
    return EditChatUserMessageResult.NotUserMessage()
  }

  return EditChatUserMessageResult.Edited({
    messageId: target.id,
    messages: [
      ...messages.slice(0, targetIndex),
      {
        ...target,
        parts: [
          AgentChatPart.Text({
            id: `message-${target.sequence}-user-text`,
            content,
            state: 'done'
          })
        ]
      }
    ]
  })
}

const lastAssistantIndex = (
  messages: ReadonlyArray<AgentChatMessage>,
  foreign: ForeignMessages = noForeignMessages,
  from = 0
) => {
  const index = findLastMessageIndex(messages, message => message.role === 'assistant', from)

  return index === -1 || foreign.has(messages[index]?.id ?? '')
    ? Option.none<number>()
    : Option.some(index)
}

const targetAssistantIndex = (
  messages: ReadonlyArray<AgentChatMessage>,
  foreign: ForeignMessages
) =>
  Option.filter(lastAssistantIndex(messages, foreign), index => {
    const message = messages[index]

    return message !== undefined && hasStreamingPart(message)
  })

const appendAssistantDraft = (
  messages: ReadonlyArray<AgentChatMessage>,
  sequence: number,
  part: AgentChatPart
): ReadonlyArray<AgentChatMessage> => [
  ...messages,
  {
    id: messageId(sequence, 'assistant'),
    roundId: lastRoundId(messages) ?? roundId(sequence),
    sequence,
    role: 'assistant',
    parts: [part]
  }
]

const appendAssistantTextDelta = (
  messages: ReadonlyArray<AgentChatMessage>,
  input: { readonly delta: string; readonly textSoFar?: string | undefined },
  foreign: ForeignMessages
): ReadonlyArray<AgentChatMessage> => {
  const index = targetAssistantIndex(messages, foreign)
  const content = input.textSoFar ?? input.delta

  if (Option.isNone(index)) {
    const sequence = nextMessageSequence(messages)

    return appendAssistantDraft(
      messages,
      sequence,
      AgentChatPart.Text({
        id: textPartId(sequence, 'Text', 0),
        content,
        state: 'streaming'
      })
    )
  }

  return updateMessageAt(messages, index.value, message => ({
    ...message,
    parts: hasStreamingTextPart(message)
      ? message.parts.map(part =>
          Predicate.isTagged(part, 'Text') && part.state === 'streaming'
            ? {
                ...part,
                content: input.textSoFar ?? appendTextToContent(part.content, input.delta)
              }
            : part
        )
      : [
          ...message.parts,
          AgentChatPart.Text({
            id: textPartId(
              message.sequence,
              'Text',
              message.parts.filter(part => Predicate.isTagged(part, 'Text')).length
            ),
            content,
            state: 'streaming'
          })
        ]
  }))
}

const appendAssistantReasoningDelta = (
  messages: ReadonlyArray<AgentChatMessage>,
  input: { readonly delta: string; readonly reasoningSoFar?: string | undefined },
  foreign: ForeignMessages
): ReadonlyArray<AgentChatMessage> => {
  const index = targetAssistantIndex(messages, foreign)
  const text = input.reasoningSoFar ?? input.delta

  if (Option.isNone(index)) {
    const sequence = nextMessageSequence(messages)

    return appendAssistantDraft(
      messages,
      sequence,
      AgentChatPart.Reasoning({
        id: textPartId(sequence, 'Reasoning', 0),
        text,
        state: 'streaming'
      })
    )
  }

  return updateMessageAt(messages, index.value, message => ({
    ...message,
    parts: message.parts.some(
      part => Predicate.isTagged(part, 'Reasoning') && part.state === 'streaming'
    )
      ? message.parts.map(part =>
          Predicate.isTagged(part, 'Reasoning') && part.state === 'streaming'
            ? { ...part, text: input.reasoningSoFar ?? `${part.text}${input.delta}` }
            : part
        )
      : [
          ...message.parts,
          AgentChatPart.Reasoning({
            id: textPartId(
              message.sequence,
              'Reasoning',
              message.parts.filter(part => Predicate.isTagged(part, 'Reasoning')).length
            ),
            text,
            state: 'streaming'
          })
        ]
  }))
}

const mergeToolState = (existing: ChatToolState, next: ChatToolState): ChatToolState => {
  if (Predicate.isTagged(next, 'Errored')) {
    return {
      ...next,
      startedAtMs:
        next.startedAtMs ??
        (Predicate.isTagged(existing, 'Running') ||
        Predicate.isTagged(existing, 'Completed') ||
        Predicate.isTagged(existing, 'Accepted') ||
        Predicate.isTagged(existing, 'Errored')
          ? existing.startedAtMs
          : undefined),
      endedAtMs:
        next.endedAtMs ?? (Predicate.isTagged(existing, 'Errored') ? existing.endedAtMs : undefined)
    }
  }

  if (
    Predicate.isTagged(next, 'QuestionAnswered') ||
    Predicate.isTagged(next, 'QuestionCancelled')
  ) {
    return preserveQuestionRequest(questionRequestFromToolState(existing), next)
  }

  if (Predicate.isTagged(next, 'InputSubmitted') || Predicate.isTagged(next, 'InputCancelled')) {
    return preserveInputRequest(inputRequestFromToolState(existing), next)
  }

  if (
    Predicate.isTagged(next, 'InteractionSubmitted') ||
    Predicate.isTagged(next, 'InteractionCancelled')
  ) {
    return preserveInteractionRequest(interactionRequestFromToolState(existing), next)
  }

  if (Predicate.isTagged(next, 'Denied') || Predicate.isTagged(next, 'ProviderCompleted')) {
    return next
  }

  if (Predicate.isTagged(next, 'Completed') || Predicate.isTagged(next, 'Accepted')) {
    const snapshot = { ...next }

    const merged =
      Predicate.isTagged(next, 'Accepted') &&
      Predicate.isTagged(existing, 'Accepted') &&
      next.resultEnvelope === undefined &&
      existing.resultEnvelope !== undefined
        ? { ...snapshot, resultEnvelope: existing.resultEnvelope }
        : snapshot

    return {
      ...merged,
      startedAtMs:
        next.startedAtMs ??
        (Predicate.isTagged(existing, 'Running') ||
        Predicate.isTagged(existing, 'Completed') ||
        Predicate.isTagged(existing, 'Accepted')
          ? existing.startedAtMs
          : undefined),
      endedAtMs:
        next.endedAtMs ??
        (Predicate.isTagged(existing, 'Completed') || Predicate.isTagged(existing, 'Accepted')
          ? existing.endedAtMs
          : undefined)
    }
  }

  // A start of a finished call is kept out by `keepsToolState` (same call only, as the client).
  return next
}

const appendToolCallPart = (
  messages: ReadonlyArray<AgentChatMessage>,
  call: ToolCall,
  state: ChatToolState,
  scope: ToolPartScope
): ReadonlyArray<AgentChatMessage> => {
  // A host event's call joins a draft still streaming or a tool batch, never an answer placed: a
  // call the answer did not place is another step's (its batch delivered ahead of its answer).
  const index = Option.filter(
    lastAssistantIndex(messages, scope.foreign, scope.from),
    assistantIndex => {
      const message = messages[assistantIndex]

      return (
        message !== undefined &&
        (hasStreamingPart(message) ||
          (hasOpenToolCall(message) && (!isHostToolState(state) || message.toolBatch === true)))
      )
    }
  )

  return Option.match(index, {
    onNone: () => {
      const sequence = nextMessageSequence(messages)
      const currentRoundId = lastRoundId(messages) ?? roundId(sequence)

      const message: AgentChatMessage = {
        id: messageId(sequence, 'assistant'),
        roundId: currentRoundId,
        sequence,
        role: 'assistant',
        parts: [
          AgentChatPart.ToolCall({ id: callPartId(sequence, call.id, new Set()), call, state })
        ]
      }

      // A host event's message is a tool batch until an answer places into it (`toolBatch`).
      return [...messages, isHostToolState(state) ? { ...message, toolBatch: true } : message]
    },
    onSome: assistantIndex =>
      updateMessageAt(messages, assistantIndex, message => ({
        ...message,
        parts: [
          ...message.parts,
          AgentChatPart.ToolCall({
            id: callPartId(message.sequence, call.id, new Set(message.parts.map(part => part.id))),
            call,
            state
          })
        ]
      }))
  })
}

const isRequestToolState = (state: ChatToolState) =>
  Predicate.isTagged(state, 'ApprovalRequested') ||
  Predicate.isTagged(state, 'QuestionRequested') ||
  Predicate.isTagged(state, 'InputRequested') ||
  Predicate.isTagged(state, 'InteractionRequested')

/**
 * Whether a call is past its human request: the request answered or cancelled, the approval
 * denied, or the call finished (completed, accepted, errored, provider result). Before it: the
 * model's stream, pending requests, and a running call, which has no result yet, so the loop asks
 * again when a turn stopped while it ran (an abort) and the next one resumes it.
 */
const isPastRequestToolState = (state: ChatToolState): boolean =>
  Match.value(state).pipe(
    Match.tag(
      'Called',
      'InputStreaming',
      'ApprovalRequested',
      'QuestionRequested',
      'InputRequested',
      'InteractionRequested',
      'Running',
      () => false
    ),
    Match.tag(
      'Denied',
      'QuestionAnswered',
      'QuestionCancelled',
      'InputSubmitted',
      'InputCancelled',
      'InteractionSubmitted',
      'InteractionCancelled',
      'Completed',
      'Accepted',
      'Errored',
      'ProviderCompleted',
      () => true
    ),
    Match.exhaustive
  )

/**
 * A call the tool batch ran (completed, accepted, errored): a replayed start of it must not reopen
 * it, and the model's tool input never moves it back to its input (#449).
 */
const isFinishedToolState = (state: ChatToolState) =>
  Predicate.isTagged(state, 'Completed') ||
  Predicate.isTagged(state, 'Accepted') ||
  Predicate.isTagged(state, 'Errored')

/**
 * Whether a call's part keeps its state when an event sets `state` for `call`: an accepted call
 * ignores open states (replays of its start or request), a finished call (completed, accepted,
 * errored) ignores a start of the same call (a replayed tool-batch event), and a call past its
 * request ignores a request for the same call. The loop asks for a call only until it has a result
 * or an answer it used: an invalid input re-pends the same request while the part still pends (the
 * server emits `InputSubmitted` only for a valid payload, and the chat reducer never applies an
 * input or interaction answer locally), and a later step reusing the id asks on its own part. So
 * such a request, with or without event id, is a replay; a request or start naming another call
 * with the id is that call's and applies, on this part unless the tool batch ran this part's call
 * to its end: then it goes to a part of its own (`upsertToolCallPart`). Hosts never re-ask a call
 * whose answer or denial the chat applied locally (`patterns/AGENT_HITL.md`). `reduceAgentEvents`
 * keeps the same fences (`keepsToolRun`).
 */
const keepsToolState = (part: ToolCallPart, call: ToolCall, state: ChatToolState) =>
  (Predicate.isTagged(part.state, 'Accepted') && isOpenToolState(state)) ||
  (Predicate.isTagged(state, 'Running') &&
    isFinishedToolState(part.state) &&
    sameCall(call)(part) === true) ||
  (isRequestToolState(state) && isPastRequestToolState(part.state) && sameCall(call)(part) === true)

/**
 * Whether the call a tool-batch event names (`call`, of the latest step started after `anchor`) is
 * already finished (`hostToolCallMessage`, `isFinishedToolState`): a start of it is a replay.
 */
export const isFinishedToolCall = (
  messages: ReadonlyArray<AgentChatMessage>,
  call: ToolCall,
  anchor: ChatStepAnchor
) =>
  hostToolCallMessage(messages, call, anchor)?.parts.some(
    part =>
      Predicate.isTagged(part, 'ToolCall') &&
      sameCall(call)(part) === true &&
      isFinishedToolState(part.state)
  ) === true

/**
 * Whether the call a request names (`call`, of the latest step started after `anchor`) is already
 * past its request (`hostToolCallMessage`): such a request is a replay and changes nothing.
 */
export const isPastRequestToolCall = (
  messages: ReadonlyArray<AgentChatMessage>,
  call: ToolCall,
  anchor: ChatStepAnchor
) =>
  hostToolCallMessage(messages, call, anchor)?.parts.some(
    part =>
      Predicate.isTagged(part, 'ToolCall') &&
      sameCall(call)(part) === true &&
      isPastRequestToolState(part.state)
  ) === true

/** A state only the model's stream sets: its tool input streaming, or the call it placed. */
const isModelInputState = (state: ChatToolState) =>
  Predicate.isTagged(state, 'InputStreaming') || Predicate.isTagged(state, 'Called')

/**
 * Whether a part keeps its finished state (`isFinishedToolState`) against the model's tool input
 * (`isModelInputState`): a call the tool batch ran never goes back to its input (#449). The model
 * event reaching it is a replay or a late delivery of that call, or a new call reusing the id,
 * which `upsertToolCallPart` puts on a part of its own.
 */
const keepsFinishedAgainstModel = (part: ToolCallPart, state: ChatToolState) =>
  isModelInputState(state) && isFinishedToolState(part.state)

/**
 * Sets a call's state in its step (`scope`), or adds the call there when the step has none. A part
 * the tool batch ran to its end (completed, errored) holds its call: the model's tool input never
 * reopens it (`keepsFinishedAgainstModel`), and a host event naming another call with the id never
 * overwrites it (#449 review). When every part of the id in the matched message holds such a call,
 * the event goes to a part of its own (`appendToolCallPart`), so a provider reusing a call id
 * within a step still shows its new call. An accepted part still waits for its result and keeps
 * `keepsToolState`'s rule instead: it ignores open states, a replay of its start adding no part.
 */
const upsertToolCallPart = (
  messages: ReadonlyArray<AgentChatMessage>,
  call: ToolCall,
  state: ChatToolState,
  scope: ToolPartScope
): ReadonlyArray<AgentChatMessage> => {
  const existingIndex = matchedToolCallIndex(messages, call.id, scope, sameCall(call))
  const existing = messages[existingIndex]

  // A part the event must not change: one the tool batch ran to its end, against the model's
  // input or another call with the id.
  const holdsRanCall = (part: ToolCallPart) =>
    isFinishedToolState(part.state) &&
    !Predicate.isTagged(part.state, 'Accepted') &&
    (isModelInputState(state) || !Equal.equals(part.call, call))

  const ranOnly =
    existing !== undefined &&
    existing.parts.every(
      part =>
        !Predicate.isTagged(part, 'ToolCall') || part.call.id !== call.id || holdsRanCall(part)
    )

  if (existingIndex !== -1 && !ranOnly) {
    return updateMessageAt(messages, existingIndex, message =>
      updateMessageParts(message, part =>
        Predicate.isTagged(part, 'ToolCall') &&
        part.call.id === call.id &&
        !keepsToolState(part, call, state) &&
        !keepsFinishedAgainstModel(part, state) &&
        !holdsRanCall(part)
          ? { ...part, call, state: mergeToolState(part.state, state) }
          : part
      )
    )
  }

  return appendToolCallPart(messages, call, state, scope)
}

/**
 * A part holding `call` exactly (`Equal`) past its input: the call already shown in the step, which
 * a model event placing it again (a late delivery after its tool batch, an untagged retry) shares.
 * Within a model step an equal call is the same call; a model polling a call in a later step
 * places it in that step.
 */
const isPlacedTwin = (part: AgentChatPart, call: ToolCall) =>
  Predicate.isTagged(part, 'ToolCall') &&
  !isInputStreamingPart(part) &&
  Equal.equals(part.call, call)

/** The last message in `scope` holding `call` past its input (`isPlacedTwin`; `-1`: none). */
const placedTwinIndex = (
  messages: ReadonlyArray<AgentChatMessage>,
  call: ToolCall,
  scope: ToolPartScope
) =>
  findLastMessageIndex(
    messages,
    message =>
      !scope.foreign.has(message.id) && message.parts.some(part => isPlacedTwin(part, call)),
    Math.max(scope.from, scope.twinsFrom ?? scope.from)
  )

/**
 * Where the current model step's messages start when no start says so: after the chat's last user
 * message or answer an `AssistantMessage` placed (an assistant message that is no tool batch,
 * `toolBatch`, and streams nothing). The current step's tool batch and draft come after it
 * (package-internal). Scans back from the chat's end: it costs the current step's messages.
 */
export const twinsStart = (messages: ReadonlyArray<AgentChatMessage>) =>
  findLastMessageIndex(
    messages,
    message =>
      message.role === 'user' ||
      (message.role === 'assistant' &&
        message.toolBatch !== true &&
        !hasStreamingPart(message) &&
        !message.parts.some(isInputStreamingPart))
  ) + 1

/** `messages` without `callId`'s input still streaming in `scope`, or a message it alone held. */
const withoutToolInput = (
  messages: ReadonlyArray<AgentChatMessage>,
  callId: string,
  scope: ToolPartScope
): ReadonlyArray<AgentChatMessage> =>
  messages.flatMap((message, index) => {
    const input = (part: AgentChatPart) =>
      Predicate.isTagged(part, 'ToolCall') && part.call.id === callId && isInputStreamingPart(part)

    if (index < scope.from || scope.foreign.has(message.id) || !message.parts.some(input)) {
      return [message]
    }

    const parts = message.parts.filter(part => !input(part))

    return parts.length === 0 ? [] : [{ ...message, parts }]
  })

/**
 * `ToolInputEnd`: the model placed `call`, its final params known. A part in `scope` already
 * holding the same call (`isPlacedTwin`) is that call arriving again, as after its tool batch (out
 * of order): its input part goes and the placed part stays, as the stored turn builds it. Hosts
 * send calls exactly as the model emitted them (`keepsToolState`), so a provider reusing an id with
 * the same params is a replay too. Other params are a new call reusing the id:
 * `upsertToolCallPart`.
 */
const endToolInput = (
  messages: ReadonlyArray<AgentChatMessage>,
  call: ToolCall,
  scope: ToolPartScope
): ReadonlyArray<AgentChatMessage> =>
  placedTwinIndex(messages, call, scope) === -1
    ? upsertToolCallPart(messages, call, ChatToolState.Called(), scope)
    : withoutToolInput(messages, call.id, scope)

/**
 * Updates the state of a call a host event acts on (`matchedToolCallIndex`); never adds one. When
 * the part it reaches is known not to be the one (`replayed` is `false`: an answer reaching a part
 * that holds another request, and no part holds its own), it changes nothing: a stale answer, for
 * example one whose request's part was never seen after hydration, must not answer another
 * request. As the client's `answerRunIndex`.
 */
const updateToolCallState = (
  messages: ReadonlyArray<AgentChatMessage>,
  callId: string,
  scope: ToolPartScope,
  replayed: ReplayedPart,
  update: (state: ChatToolState) => ChatToolState
): ReadonlyArray<AgentChatMessage> => {
  const index = matchedToolCallIndex(messages, callId, scope, replayed)
  const reached = lastToolCallPart(messages[index], callId)

  return reached === undefined || replayed(reached) === false
    ? messages
    : updateMessageAt(messages, index, message =>
        updateMessageParts(message, part =>
          Predicate.isTagged(part, 'ToolCall') && part.call.id === callId
            ? { ...part, state: update(part.state) }
            : part
        )
      )
}

const inputStreamingToolCall = (id: string, name: string | undefined) =>
  ToolCall.make({ id, name: name ?? id, params: {} })

const appendToolInputDelta = (
  messages: ReadonlyArray<AgentChatMessage>,
  id: string,
  delta: string,
  scope: ToolPartScope
): ReadonlyArray<AgentChatMessage> => {
  let updated = messages

  for (let index = Math.max(scope.from, 0); index < messages.length; index += 1) {
    const message = messages[index]

    if (message === undefined || scope.foreign.has(message.id) || !hasToolCall(message, id)) {
      continue
    }

    updated = updateMessageAt(updated, index, current =>
      updateMessageParts(current, part =>
        Predicate.isTagged(part, 'ToolCall') &&
        part.call.id === id &&
        Predicate.isTagged(part.state, 'InputStreaming')
          ? { ...part, state: { ...part.state, input: `${part.state.input}${delta}` } }
          : part
      )
    )
  }

  return updated
}

const finalizeAssistantParts = (
  parts: ReadonlyArray<AgentChatPart>
): ReadonlyArray<AgentChatPart> =>
  parts.map(part =>
    Match.value(part).pipe(
      Match.withReturnType<AgentChatPart>(),
      Match.tag('Text', 'Reasoning', current => ({
        ...current,
        state: 'done' satisfies ChatPartState
      })),
      Match.tag('Error', 'ToolCall', 'ToolResult', current => current),
      Match.exhaustive
    )
  )

const toolStateEntry = (part: AgentChatPart): ReadonlyArray<readonly [string, ChatToolState]> =>
  Predicate.isTagged(part, 'ToolCall') ? [[part.call.id, part.state]] : []

const toolStateByCallId = (parts: ReadonlyArray<AgentChatPart>) =>
  new Map(parts.flatMap(toolStateEntry))

const partsFromAssistantMessage = (
  message: AssistantAgentMessage,
  sequence: number,
  existingParts: ReadonlyArray<AgentChatPart>,
  acceptedCallIds: ReadonlySet<string>
) => {
  const states = toolStateByCallId(existingParts)

  const parts = assistantPartsFromMessage({
    message,
    sequence,
    pairing: unpaired
  }).flatMap((part): ReadonlyArray<AgentChatPart> => {
    if (!Predicate.isTagged(part, 'ToolCall')) return [part]

    if (acceptedCallIds.has(part.call.id)) {
      const accepted = existingParts.find(
        existing =>
          Predicate.isTagged(existing, 'ToolCall') &&
          existing.call.id === part.call.id &&
          Predicate.isTagged(existing.state, 'Accepted')
      )

      // An accepted call belongs to its original message, never a replay's new target.
      return accepted === undefined ? [] : [accepted]
    }

    return [{ ...part, state: states.get(part.call.id) ?? part.state }]
  })

  const preservesAcknowledgement =
    existingParts.some(
      part => Predicate.isTagged(part, 'ToolCall') && Predicate.isTagged(part.state, 'Accepted')
    ) ||
    message.parts.some(
      part =>
        (Predicate.isTagged(part, 'HostToolCall') ||
          Predicate.isTagged(part, 'ProviderToolCall')) &&
        acceptedCallIds.has(part.call.id)
    )

  // Partial/mixed replay cannot delete sibling calls already witnessed in this message, and no
  // message deletes a call a host step acted on: a tool batch that ran another execution's call
  // while this one streamed placed it here.
  const kept = existingParts.filter(
    existing =>
      Predicate.isTagged(existing, 'ToolCall') &&
      (preservesAcknowledgement || isHostToolState(existing.state)) &&
      !parts.some(part => Predicate.isTagged(part, 'ToolCall') && part.call.id === existing.call.id)
  )

  return kept.length === 0 ? parts : [...parts, ...kept]
}

/** A state a host event set, not the model's stream (input, a call, a provider result). */
const isHostToolState = (state: ChatToolState) =>
  !Predicate.isTagged(state, 'Called') &&
  !Predicate.isTagged(state, 'InputStreaming') &&
  !Predicate.isTagged(state, 'ProviderCompleted')

/**
 * Puts an `AssistantMessage` in its step (`scope`): an earlier step's message is never replaced.
 */
const appendOrReplaceAssistantMessage = (
  messages: ReadonlyArray<AgentChatMessage>,
  message: AssistantAgentMessage,
  scope: ToolPartScope
) => {
  const acceptedCallIds = new Set(
    messages
      .slice(Math.max(scope.from, 0))
      .flatMap(current =>
        current.parts.flatMap(part =>
          Predicate.isTagged(part, 'ToolCall') && Predicate.isTagged(part.state, 'Accepted')
            ? [part.call.id]
            : []
        )
      )
  )

  const isAcceptedCallReplay = (part: AssistantPart) =>
    (Predicate.isTagged(part, 'HostToolCall') || Predicate.isTagged(part, 'ProviderToolCall')) &&
    acceptedCallIds.has(part.call.id)

  // A call-only replay must not replace the assistant message and drop active siblings.
  if (message.parts.length > 0 && message.parts.every(isAcceptedCallReplay)) return messages

  const messageToolCallIds = message.parts.flatMap(part =>
    Predicate.isTagged(part, 'HostToolCall') || Predicate.isTagged(part, 'ProviderToolCall')
      ? [part.call.id]
      : []
  )

  const replayIndex = message.parts.some(isAcceptedCallReplay)
    ? findLastMessageIndex(
        messages,
        current =>
          current.role === 'assistant' &&
          !scope.foreign.has(current.id) &&
          messageToolCallIds.some(callId => hasToolCall(current, callId)),
        scope.from
      )
    : -1

  const index =
    replayIndex !== -1
      ? Option.some(replayIndex)
      : Option.filter(lastAssistantIndex(messages, scope.foreign, scope.from), assistantIndex => {
          const current = messages[assistantIndex]

          return (
            current !== undefined &&
            (hasStreamingPart(current) ||
              messageToolCallIds.some(callId => hasToolCall(current, callId)))
          )
        })

  const calls = message.parts.flatMap(part =>
    Predicate.isTagged(part, 'HostToolCall') || Predicate.isTagged(part, 'ProviderToolCall')
      ? [part.call]
      : []
  )

  const gathered = gatherPlacedTwins(messages, calls, scope, index)

  return Option.match(gathered.index, {
    onNone: () => {
      const parts = message.parts.filter(part => !isAcceptedCallReplay(part))

      if (parts.length === 0) return gathered.messages
      const sequence = nextMessageSequence(gathered.messages)

      return [
        ...gathered.messages,
        assistantChatMessage(
          AssistantAgentMessage.make({ ...message, parts }),
          sequence,
          lastRoundId(gathered.messages) ?? roundId(sequence)
        )
      ]
    },
    onSome: assistantIndex =>
      updateMessageAt(gathered.messages, assistantIndex, current =>
        withAssistantInterruption(
          {
            ...placedMessage(current),
            parts: partsFromAssistantMessage(
              message,
              current.sequence,
              current.parts,
              acceptedCallIds
            )
          },
          message
        )
      )
  })
}

/** The chat as `gatherPlacedTwins` leaves it, with the index of the answer's message, if any. */
type GatheredTwins = {
  readonly messages: ReadonlyArray<AgentChatMessage>
  readonly index: Option.Option<number>
}

/**
 * The calls an answer places that its step already shows (#449): a part in `scope` holding the same
 * call (`isPlacedTwin`: its tool batch ran first, or an untagged retry placed it) outside the
 * answer's message moves into it with its state, so the answer shows the call (with its result) as
 * `buildAgentChatMessages` builds the stored turn, and a message the part alone held goes. With no
 * message for the answer, the answer goes to the part's message. A message that already holds the
 * call keeps its own part. A part a host event set stays when the answer's execution is rolled
 * back (`discardChatExecutionOutput`).
 */
const gatherPlacedTwins = (
  messages: ReadonlyArray<AgentChatMessage>,
  calls: ReadonlyArray<ToolCall>,
  scope: ToolPartScope,
  index: Option.Option<number>
): GatheredTwins => {
  let gathered: GatheredTwins = { messages, index }

  for (const call of calls) gathered = gatherPlacedTwin(gathered, call, scope)

  return gathered
}

/** `gatherPlacedTwins` for one call. */
const gatherPlacedTwin = (
  current: GatheredTwins,
  call: ToolCall,
  scope: ToolPartScope
): GatheredTwins => {
  const twinIndex = placedTwinIndex(current.messages, call, scope)

  if (twinIndex === -1) return current

  if (Option.isNone(current.index)) return { ...current, index: Option.some(twinIndex) }

  const target = current.messages[current.index.value]
  const twin = current.messages[twinIndex]
  const part = twin?.parts.find(candidate => isPlacedTwin(candidate, call))

  if (
    target === undefined ||
    twin === undefined ||
    part === undefined ||
    twinIndex === current.index.value ||
    target.parts.some(
      candidate =>
        Predicate.isTagged(candidate, 'ToolCall') &&
        candidate.call.id === call.id &&
        !isInputStreamingPart(candidate)
    )
  ) {
    return current
  }

  const remaining = twin.parts.filter(candidate => candidate !== part)

  const moved = current.messages.flatMap((message, at) => {
    if (at === twinIndex) {
      return remaining.length === 0 ? [] : [{ ...message, parts: remaining }]
    }

    if (message !== target) return [message]

    return [
      {
        ...message,
        parts: [
          ...message.parts.filter(
            candidate =>
              !(
                Predicate.isTagged(candidate, 'ToolCall') &&
                candidate.call.id === call.id &&
                isInputStreamingPart(candidate)
              )
          ),
          part
        ]
      }
    ]
  })

  return {
    messages: moved,
    index: Option.some(moved.findIndex(candidate => candidate.id === target.id))
  }
}

const appendOrphanToolResult = (
  messages: ReadonlyArray<AgentChatMessage>,
  result: ToolResult
): ReadonlyArray<AgentChatMessage> => {
  const sequence = nextMessageSequence(messages)
  const currentRoundId = lastRoundId(messages) ?? roundId(sequence)

  return [
    ...messages,
    {
      id: `message-${sequence}-tool-result-message`,
      roundId: currentRoundId,
      sequence,
      role: 'system',
      parts: [
        {
          ...toolResultMessageFromResult(result),
          id: `message-${sequence}-tool-result-${result.toolCallId}`,
          name: result.toolCallId
        }
      ]
    }
  ]
}

const hasErrorPart = (message: AgentChatMessage) =>
  message.parts.some(part => Predicate.isTagged(part, 'Error'))

const clearTransientParts = (
  messages: ReadonlyArray<AgentChatMessage>
): ReadonlyArray<AgentChatMessage> =>
  messages.some(hasErrorPart)
    ? messages.flatMap(message => {
        if (!hasErrorPart(message)) return [message]

        const parts = message.parts.filter(part => !Predicate.isTagged(part, 'Error'))

        return parts.length > 0 ? [{ ...message, parts }] : []
      })
    : messages

/** Tool input the model has not ended: no call placed yet. */
const isInputStreamingPart = (part: AgentChatPart) =>
  Predicate.isTagged(part, 'ToolCall') && Predicate.isTagged(part.state, 'InputStreaming')

const isUnfinishedStreamPart = (part: AgentChatPart) =>
  ((Predicate.isTagged(part, 'Text') || Predicate.isTagged(part, 'Reasoning')) &&
    part.state === 'streaming') ||
  (Predicate.isTagged(part, 'ToolCall') && Predicate.isTagged(part.state, 'InputStreaming'))

/**
 * Where the chat's live tail starts: its trailing assistant messages still streaming (text,
 * reasoning or a call's input) and tool batches no answer placed yet (`isBatchOnlyMessage`). A
 * note arriving meanwhile (a subagent finishing while the model streams) goes before them.
 */
const liveTailStart = (messages: ReadonlyArray<AgentChatMessage>) => {
  let index = messages.length

  while (index > 0) {
    const message = messages[index - 1]

    if (
      message === undefined ||
      !(
        (message.role === 'assistant' && message.parts.some(isUnfinishedStreamPart)) ||
        isBatchOnlyMessage(message)
      )
    )
      break

    index -= 1
  }

  return index
}

/**
 * A model response ends with its `AssistantMessage`, so a response still streaming at the tail
 * when the next one starts belongs to a superseded execution (a retried or redelivered model
 * step): drop its unfinished parts, and the message when nothing else remains.
 */
const discardUnfinishedStream = (
  messages: ReadonlyArray<AgentChatMessage>
): ReadonlyArray<AgentChatMessage> => {
  const last = messages.at(-1)

  if (last === undefined || last.role !== 'assistant') return messages

  const parts = last.parts.filter(part => !isUnfinishedStreamPart(part))

  if (parts.length === last.parts.length) return messages

  const kept = messages.slice(0, -1)

  return parts.length === 0 ? kept : [...kept, { ...last, parts }]
}

const toolPartKey = (messageId: string, callId: string) => JSON.stringify([messageId, callId])

/** Where an execution's step starts (`After`), or `undefined` when its output has none. */
export const executionStepAnchor = (
  outputs: ReadonlyArray<AgentChatExecutionOutput>
): ChatStepAnchor =>
  outputs.flatMap(output => (Predicate.isTagged(output, 'After') ? [output.messageId] : []))[0]

const createdMessageIds = (outputs: ReadonlyArray<AgentChatExecutionOutput>) =>
  new Set(
    outputs.flatMap(output => (Predicate.isTagged(output, 'Message') ? [output.messageId] : []))
  )

/**
 * The anchor of an execution's step in `messages`: the index of the message its output follows
 * (`-1`: the chat was empty), or `undefined` when its output has no `After` (states built before
 * it) or that message is gone.
 */
const anchorIndex = (
  messages: ReadonlyArray<AgentChatMessage>,
  outputs: ReadonlyArray<AgentChatExecutionOutput>
) => {
  const after = executionStepAnchor(outputs)

  if (after === undefined) return undefined

  const index = indexOfMessage(messages, after)

  return Option.isSome(after) && index === -1 ? undefined : index
}

/**
 * The index of the first message of an execution's step: after its anchor; without one, after the
 * user message its step answers (the last one before the first message it created; a user message
 * that followed the step does not move it), else after the last user message.
 */
const stepOutputStart = (
  messages: ReadonlyArray<AgentChatMessage>,
  outputs: ReadonlyArray<AgentChatExecutionOutput>
) => {
  const anchor = anchorIndex(messages, outputs)

  if (anchor !== undefined) return anchor + 1

  const created = createdMessageIds(outputs)
  const first = messages.findIndex(message => created.has(message.id))

  return lastUserIndex(messages, first === -1 ? messages.length : first) + 1
}

/**
 * A message as it was before an execution's `AssistantMessage` replaced it (`prior`), keeping the
 * current part of each of its calls a host event acted on since (the tool batch ran it): the
 * replacement took that part over through a reused call id, and the host's state is the latest.
 */
const restoredMessage = (
  current: AgentChatMessage,
  prior: AgentChatMessage | undefined,
  unacknowledged: ReadonlySet<string>
): AgentChatMessage => {
  if (prior === undefined) return current

  const currentParts = new Map(
    current.parts.flatMap(part =>
      Predicate.isTagged(part, 'ToolCall') && !unacknowledged.has(part.call.id)
        ? [[part.call.id, part]]
        : []
    )
  )

  return {
    ...prior,
    parts: prior.parts.map(part =>
      Predicate.isTagged(part, 'ToolCall') ? (currentParts.get(part.call.id) ?? part) : part
    )
  }
}

/**
 * Removes a model-step execution's provisional output: the text and reasoning of the chat messages
 * it created, and each tool part it touched whose call no other event acknowledged
 * (`unacknowledged`), restored to the part it replaced (providers reuse call ids across steps) or
 * else removed. Only its own parts are touched, and nothing up to the user message its step
 * answers (`stepOutputStart`); a user message that followed the step does not protect it. A
 * message left with no parts goes too.
 */
export const discardChatExecutionOutput = (
  messages: ReadonlyArray<AgentChatMessage>,
  outputs: ReadonlyArray<AgentChatExecutionOutput>,
  unacknowledged: ReadonlySet<string>
): ReadonlyArray<AgentChatMessage> => {
  if (outputs.length === 0) return messages

  const created = createdMessageIds(outputs)

  const touched = new Map<string, Option.Option<AgentChatPart>>()

  for (const output of outputs) {
    if (Predicate.isTagged(output, 'ToolPart') && unacknowledged.has(output.callId)) {
      touched.set(toolPartKey(output.messageId, output.callId), output.prior)
    }
  }

  const replaced = new Map(
    outputs.flatMap(output =>
      Predicate.isTagged(output, 'ReplacedMessage') ? [[output.prior.id, output.prior]] : []
    )
  )

  const kept = lastUserIndex(messages, stepOutputStart(messages, outputs))

  const tail = messages.slice(kept + 1).flatMap(current => {
    const message = restoredMessage(current, replaced.get(current.id), unacknowledged)
    const owned = created.has(message.id)

    // A part a host event set stays (the host's state outlives the execution): the tool batch ran
    // the call before the execution's answer placed it again, or the answer took the part over
    // from the batch's message (`gatherPlacedTwins`). Any other part of a touched call goes back
    // to the one it replaced, once per message: a part the execution appended beside one of its
    // id (`callPartId`) goes.
    const held = new Set(
      message.parts.flatMap(part =>
        Predicate.isTagged(part, 'ToolCall') && isHostToolState(part.state)
          ? [toolPartKey(message.id, part.call.id)]
          : []
      )
    )

    const restored = new Set<string>()

    const parts = message.parts.flatMap((part): ReadonlyArray<AgentChatPart> => {
      if (Predicate.isTagged(part, 'ToolCall')) {
        if (isHostToolState(part.state)) return [part]

        const key = toolPartKey(message.id, part.call.id)
        const prior = touched.get(key)

        if (prior !== undefined) {
          if (held.has(key) || restored.has(key)) return []

          restored.add(key)

          return Option.toArray(prior)
        }

        return owned && unacknowledged.has(part.call.id) ? [] : [part]
      }

      return owned && (Predicate.isTagged(part, 'Text') || Predicate.isTagged(part, 'Reasoning'))
        ? []
        : [part]
    })

    if (
      parts.length === message.parts.length &&
      parts.every((part, i) => part === message.parts[i])
    )
      return [message]

    return parts.length === 0 ? [] : [{ ...message, parts }]
  })

  return tail.length === messages.length - kept - 1 &&
    tail.every((message, index) => message === messages[kept + 1 + index])
    ? messages
    : [...messages.slice(0, kept + 1), ...tail]
}

/**
 * Shows a step's committed answer instead of the one its shown execution produced (`AgentEnd` /
 * `AgentAwaitingInput` messages, for a step that ran more than once): removes the execution's
 * output, takes the part of each committed tool call from the step's messages (keeping its state,
 * such as a completed call or a pending question), and puts the committed message where the step
 * starts. The step's messages are those after its anchor (`After`) through the last one before a
 * later step started (`Until`; the chat's end while none did), so a later step's call or committed
 * answer is never taken. A message left with no parts goes. Without its anchor (states built
 * before it, or a host removed that message) the step starts after the user message it answers
 * (`stepOutputStart`) and the answer goes where the execution's first message was, else last.
 */
export const replaceWithCommittedAnswer = (
  messages: ReadonlyArray<AgentChatMessage>,
  outputs: ReadonlyArray<AgentChatExecutionOutput>,
  calls: ReadonlySet<string>,
  answer: AssistantAgentMessage
): ReadonlyArray<AgentChatMessage> => {
  const anchor = anchorIndex(messages, outputs)
  const start = stepOutputStart(messages, outputs)

  const until = outputs.flatMap(output =>
    Predicate.isTagged(output, 'Until') ? [output.messageId] : []
  )[0]

  const untilIndex = until === undefined ? -1 : indexOfMessage(messages, until)

  // A later step's start that the chat no longer shows bounds nothing: the step runs to the end.
  const end =
    until === undefined || (Option.isSome(until) && untilIndex === -1)
      ? messages.length - 1
      : untilIndex

  const step = new Set(messages.slice(start, end + 1).map(message => message.id))
  const position = new Map(messages.map((message, index) => [message.id, index]))
  const created = createdMessageIds(outputs)

  const firstCreated = messages.findIndex(
    (message, index) => index >= start && created.has(message.id)
  )

  const at = anchor !== undefined ? start : firstCreated === -1 ? messages.length : firstCreated

  const answerCalls = new Set(
    answer.parts.flatMap(part =>
      Predicate.isTagged(part, 'HostToolCall') || Predicate.isTagged(part, 'ProviderToolCall')
        ? [part.call.id]
        : []
    )
  )

  const states = new Map<string, ChatToolState>()

  const taken = discardChatExecutionOutput(messages, outputs, calls).flatMap(message => {
    if (!step.has(message.id)) return [message]

    const parts = message.parts.filter(part => {
      if (
        !Predicate.isTagged(part, 'ToolCall') ||
        !answerCalls.has(part.call.id) ||
        states.has(part.call.id)
      )
        return true

      states.set(part.call.id, part.state)

      return false
    })

    if (parts.length === message.parts.length) return [message]

    return parts.length === 0 ? [] : [{ ...message, parts }]
  })

  const found = taken.findIndex(message => (position.get(message.id) ?? 0) >= at)
  const insert = found === -1 ? taken.length : found
  const replaced = messages[firstCreated]

  const sequence =
    replaced !== undefined && !taken.some(message => message.id === replaced.id)
      ? replaced.sequence
      : nextMessageSequence(messages)

  const neighbour = taken[insert - 1] ?? taken[insert]
  const shown = assistantChatMessage(answer, sequence, neighbour?.roundId ?? roundId(sequence))

  const committed = {
    ...shown,
    parts: shown.parts.map(part =>
      Predicate.isTagged(part, 'ToolCall')
        ? { ...part, state: states.get(part.call.id) ?? part.state }
        : part
    )
  }

  return [...taken.slice(0, insert), committed, ...taken.slice(insert)]
}

/**
 * Ends every assistant message's streaming text and reasoning (a settled or other turn's draft, or
 * one a user message followed), so a new stream starts its own message and never appends to it.
 */
const finalizeUnfinishedStream = (
  messages: ReadonlyArray<AgentChatMessage>
): ReadonlyArray<AgentChatMessage> =>
  messages.some(message => message.role === 'assistant' && hasStreamingPart(message))
    ? messages.map(message =>
        message.role === 'assistant' && hasStreamingPart(message)
          ? { ...message, parts: finalizeAssistantParts(message.parts) }
          : message
      )
    : messages

/**
 * A turn's terminal (`AgentEnd`, `AgentAwaitingInput`, `AgentError`) settles its stream (#449):
 * streaming text and reasoning end (`finalizeUnfinishedStream`), and tool input that never ended
 * is dropped (the model never placed that call), with a message nothing else remains in.
 */
const settleUnfinishedStream = (
  messages: ReadonlyArray<AgentChatMessage>
): ReadonlyArray<AgentChatMessage> => {
  const finalized = finalizeUnfinishedStream(messages)

  if (!finalized.some(message => message.parts.some(isInputStreamingPart))) return finalized

  return finalized.flatMap(message => {
    if (!message.parts.some(isInputStreamingPart)) return [message]

    const parts = message.parts.filter(part => !isInputStreamingPart(part))

    return parts.length === 0 ? [] : [{ ...message, parts }]
  })
}

type NoteChatMessage = Extract<AgentChatMessage, { readonly role: 'note' }>

/** The note a note chat message shows, its content as the note held it. */
const noteOfChatMessage = (message: NoteChatMessage): NoteMessage => {
  const only = message.parts[0]

  return NoteMessage.make({
    ...noteEnvelope(message),
    ...message.note,
    content:
      message.parts.length === 1 && only !== undefined && Predicate.isTagged(only, 'Text')
        ? only.content
        : collectContent(message.parts)
  })
}

/** Shown note cards, each equal note's card indices in a queue read from `next`. */
type NoteCardQueue = { readonly note: NoteMessage; readonly indices: Array<number>; next: number }

/**
 * For each note of `turnMessages` (by index) the chat already shows after its last user message (a
 * `NoteMessage` event brought it before a host put it in the terminal's messages too): the index
 * of its card, each card matched once and in the order shown (`Equal.equals`, `Hash.hash` buckets).
 */
const shownNoteCards = (
  messages: ReadonlyArray<AgentChatMessage>,
  turnMessages: ReadonlyArray<AgentMessage>
): ReadonlyMap<number, number> => {
  const matched = new Map<number, number>()

  if (!turnMessages.some(message => Predicate.isTagged(message, 'Note'))) return matched

  const buckets = new Map<number, Array<NoteCardQueue>>()

  const queueOf = (note: NoteMessage) =>
    buckets.get(Hash.hash(note))?.find(queue => Equal.equals(queue.note, note))

  for (let index = lastUserIndex(messages) + 1; index < messages.length; index += 1) {
    const message = messages[index]

    if (message?.role !== 'note') continue

    const note = noteOfChatMessage(message)
    const queue = queueOf(note)

    if (queue !== undefined) {
      queue.indices.push(index)
      continue
    }

    const bucket = buckets.get(Hash.hash(note))
    const created: NoteCardQueue = { note, indices: [index], next: 0 }

    if (bucket === undefined) buckets.set(Hash.hash(note), [created])
    else bucket.push(created)
  }

  turnMessages.forEach((message, turnIndex) => {
    if (!Predicate.isTagged(message, 'Note')) return

    const queue = queueOf(message)
    const index = queue?.indices[queue.next]

    if (queue === undefined || index === undefined) return

    queue.next += 1
    matched.set(turnIndex, index)
  })

  return matched
}

/**
 * Counts of equal messages (`Equal.equals`, in `Hash.hash` buckets), taken one occurrence at a
 * time.
 */
const makeOccurrences = <A>(values: ReadonlyArray<A>) => {
  type Count = { readonly value: A; count: number }

  const buckets = new Map<number, Array<Count>>()

  const countOf = (value: A) =>
    buckets.get(Hash.hash(value))?.find(current => Equal.equals(current.value, value))

  for (const value of values) {
    const count = countOf(value)

    if (count !== undefined) {
      count.count += 1
      continue
    }

    const bucket = buckets.get(Hash.hash(value))

    if (bucket === undefined) buckets.set(Hash.hash(value), [{ value, count: 1 }])
    else bucket.push({ value, count: 1 })
  }

  return {
    /** Takes one occurrence of `value`; `false` when none is left. */
    take: (value: A) => {
      const count = countOf(value)

      if (count === undefined || count.count === 0) return false

      count.count -= 1

      return true
    }
  }
}

/**
 * A terminal's note built in place of the card that showed it: the build's round and instructions
 * and the card's ids (message and parts) and sequence, as a snapshot build of the chat's transcript
 * would have them. The terminal decides every instruction it holds (where it is and its state, the
 * latest of a key winning); the card keeps, before the build's, only the instructions the
 * terminal does not hold (`held`, each occurrence once), which the chat showed before it.
 */
const reusedNoteCard = (
  built: AgentChatMessage,
  card: AgentChatMessage,
  held: { readonly take: (instruction: UserMessage) => boolean }
): AgentChatMessage => {
  const reused: AgentChatMessage = {
    ...built,
    id: card.id,
    sequence: card.sequence,
    parts: built.parts.map((part, index) => {
      const shown = card.parts[index]

      return shown === undefined ? part : { ...part, id: shown.id }
    })
  }

  const instructions = [
    ...(card.instructionsAfter ?? []).filter(instruction => !held.take(instruction)),
    ...(built.instructionsAfter ?? [])
  ]

  return instructions.length === 0 ? reused : { ...reused, instructionsAfter: instructions }
}

const appendTurnMessagesIfEmpty = (
  messages: ReadonlyArray<AgentChatMessage>,
  turnMessages: ReadonlyArray<AgentMessage>,
  hasTurnOutput: boolean
) => {
  // A promoted steer can be the last question even though this turn's output is already visible.
  if (hasTurnOutput) return messages

  const roundFrom = lastUserIndex(messages) + 1

  const hasAssistantAfterLastUser =
    findLastMessageIndex(messages, message => message.role === 'assistant', roundFrom) !== -1

  if (turnMessages.length === 0 || hasAssistantAfterLastUser) {
    return messages
  }

  // Notes the chat already shows are built again in the terminal's order, in their cards (ids
  // kept), so a note never shows twice and the chat reads as a snapshot build does.
  const shown = shownNoteCards(messages, turnMessages)
  const shownIndices = new Set(shown.values())

  // A shown message the terminal does not hold stays right after the shown note it followed
  // (where it was when it followed none), so both orders hold where they say anything.
  const followers = new Map<number, Array<AgentChatMessage>>()
  const moved = new Set<number>()
  let anchor: number | undefined

  for (let index = roundFrom; index < messages.length; index += 1) {
    const message = messages[index]

    if (shownIndices.has(index)) {
      anchor = index
      continue
    }

    if (anchor === undefined || message === undefined) continue

    const following = followers.get(anchor)

    if (following === undefined) followers.set(anchor, [message])
    else following.push(message)

    moved.add(index)
  }

  const kept =
    shownIndices.size === 0
      ? messages
      : messages.filter((_, index) => !shownIndices.has(index) && !moved.has(index))

  // After the chat's messages, in the last question's round (never a trailing error message's):
  // ids built from 0 would repeat earlier ones, and a repeated id or round id makes delete,
  // regenerate and edit act on the wrong message. Results pair with calls by input index.
  const built = buildChatMessagesAt(
    {
      messages: turnMessages,
      userDraft: '',
      assistantDraft: '',
      reasoningDraft: '',
      toolRuns: [],
      error: null
    },
    {
      chat: kept,
      sequence: nextMessageSequence(messages),
      roundId: messages[lastUserIndex(messages)]?.roundId ?? lastRoundId(messages)
    }
  )

  if (shown.size === 0) return built

  // Each terminal note builds exactly one note chat message, in order.
  const noteTurnIndices = turnMessages.flatMap((message, index) =>
    Predicate.isTagged(message, 'Note') ? [index] : []
  )

  let note = 0
  const held = makeOccurrences<UserMessage>(turnMessages.filter(isInstructionMessage))

  return [
    ...built.slice(0, kept.length),
    ...built.slice(kept.length).flatMap(message => {
      if (message.role !== 'note') return [message]

      const cardIndex = shown.get(noteTurnIndices[note] ?? -1)
      note += 1

      const card = cardIndex === undefined ? undefined : messages[cardIndex]

      if (cardIndex === undefined || card === undefined) return [message]

      const reused = reusedNoteCard(message, card, held)

      // Followers show in the reused card's round, so deleting a round takes what it shows.
      return [
        reused,
        ...(followers.get(cardIndex) ?? []).map(follower => ({
          ...follower,
          roundId: reused.roundId
        }))
      ]
    })
  ]
}

export const appendProtocolMessage = (
  messages: ReadonlyArray<AgentChatMessage>,
  message: AgentMessage
) => {
  const sequence = nextMessageSequence(messages)

  return Match.value(message).pipe(
    // Host instruction messages (ADR 0007) are model context, never shown as user input.
    Match.tag('User', current =>
      isInstructionMessage(current)
        ? withInstructionAfterLast(messages, current)
        : [...messages, userChatMessage(current, sequence)]
    ),
    Match.tag('Assistant', current => [
      ...messages,
      assistantChatMessage(current, sequence, lastRoundId(messages) ?? roundId(sequence))
    ]),
    // A note never starts a round. It goes before the chat's live tail, which the tail rules
    // (retry discard, missed starts, early tool batches) must keep finding last.
    Match.tag('Note', current => {
      const at = liveTailStart(messages)
      const before = messages.slice(0, at)

      return [
        ...before,
        noteChatMessage(
          current,
          sequence,
          lastRoundId(before) ?? messages[at]?.roundId ?? roundId(sequence)
        ),
        ...messages.slice(at)
      ]
    }),
    Match.tag('ToolResult', current => {
      const result = toolResultFromMessage(current)

      const isInteractionOutcome =
        Predicate.isObject(result.structuredContent) &&
        'type' in result.structuredContent &&
        result.structuredContent.type === 'interaction_outcome'

      // The result settles the last message holding its call: a provider can reuse the id in
      // several steps, and the latest is the one a hydrated or merged result answers.
      if (
        (current.acceptance !== undefined || isInteractionOutcome) &&
        findLastMessageIndex(messages, existing => hasToolCall(existing, current.toolCallId)) !== -1
      ) {
        return updateToolCallState(
          messages,
          current.toolCallId,
          { from: 0, foreign: noForeignMessages, replays: false },
          // The last message holding the call, whatever its state: no part is ruled out.
          () => undefined,
          state =>
            mergeToolState(
              state,
              current.acceptance !== undefined
                ? ChatToolState.Accepted({ result, resultEnvelope: chatMessageEnvelope(current) })
                : ChatToolState.Completed({ result })
            )
        )
      }

      return appendOrphanToolResult(messages, result)
    }),
    Match.exhaustive
  )
}

export const markChatError = (
  messages: ReadonlyArray<AgentChatMessage>,
  message: string
): ReadonlyArray<AgentChatMessage> => [
  ...messages.filter(
    chatMessage => !chatMessage.parts.some(part => Predicate.isTagged(part, 'Error'))
  ),
  {
    id: 'error-message',
    roundId: 'error-turn',
    sequence: nextMessageSequence(messages),
    role: 'system',
    parts: [AgentChatPart.Error({ id: 'error', message })]
  }
]

/**
 * Applies one event without tracking `eventId` replay state.
 *
 * Prefer `applyAgentEventToChatProjection` for durable streams that can replay
 * or overlap. Append-only text and reasoning deltas are not idempotent here.
 * Without the projection's step starts, tool events match the last message holding a call, so a
 * call id a provider reused can update an earlier step's call. An answer reaching a call known not
 * to be its own (another request, or a call with its result) changes nothing.
 */
export const applyAgentEventToChatMessages = (
  messages: ReadonlyArray<AgentChatMessage>,
  event: AgentEvent,
  options: ApplyAgentEventToChatMessagesOptions = {}
): ReadonlyArray<AgentChatMessage> =>
  applyExecutionEventToChatMessages(messages, event, options, {
    foreign: noForeignMessages,
    step: undefined,
    modelStep: undefined,
    hasTurnOutput: false,
    freshBatch: false,
    turnOutput: undefined
  })

/**
 * What an event may change: the model's stream never a message in `foreign` (another model-step
 * execution's output, an earlier step's answer kept for reconciling), and a tool call only in the
 * event's step: host events after `step`, the model's after `modelStep` (providers reuse call ids
 * across steps). Before a turn's first model step (`AgentChatStepStart.turn`), `turnOutput` holds
 * the turn's messages: a model tool event then replays an earlier turn's and acts on a call before
 * them when one holds its id, else as usual (a host that streams without `LLMStreamStart`).
 */
type ChatEventScope = {
  readonly freshBatch: boolean
  readonly hasTurnOutput: boolean
  readonly foreign: ForeignMessages
  readonly step: ChatStepAnchor
  readonly modelStep: ChatStepAnchor
  readonly turnOutput: ForeignMessages | undefined
}

/**
 * The chat messages after a turn's start (`anchor`; none: every message); none when the anchor
 * message is gone.
 */
export const messagesAfterAnchor = (
  messages: ReadonlyArray<AgentChatMessage>,
  anchor: Option.Option<string>
): ForeignMessages => {
  const index = indexOfMessage(messages, anchor)

  return Option.isSome(anchor) && index === -1
    ? noForeignMessages
    : new Set(messages.slice(index + 1).map(message => message.id))
}

/**
 * Applies one event of a step (`scope`): its tool events match a call only in that step, and its
 * stream's output never changes a message in `scope.foreign`, even through a call id a provider
 * reused; it goes to a message of its own.
 */
export const applyExecutionEventToChatMessages = (
  messages: ReadonlyArray<AgentChatMessage>,
  event: AgentEvent,
  options: ApplyAgentEventToChatMessagesOptions,
  scope: ChatEventScope
): ReadonlyArray<AgentChatMessage> => {
  const eventTimeMs = event.createdAtMs ?? options.nowMs ?? 0
  const foreign = scope.foreign

  // Scopes are built only by the events that place tool calls (text deltas need none).

  // The model's stream never changes another execution's output; a host step acts on any call.
  // With no model step start known, a call is placed again only within the current step's messages.
  const model = (): ToolPartScope =>
    scope.modelStep === undefined
      ? {
          from: stepStartIndex(messages, scope.modelStep),
          foreign,
          replays: false,
          twinsFrom: twinsStart(messages)
        }
      : { from: stepStartIndex(messages, scope.modelStep), foreign, replays: false }

  // Requests, the tool batch and answers act on a call the model placed, maybe a replay of one.
  const hostScope = (): ToolPartScope => ({
    from: stepStartIndex(messages, scope.step),
    foreign: noForeignMessages,
    freshBatch:
      scope.freshBatch &&
      (Predicate.isTagged(event, 'ToolExecutionStarted') ||
        Predicate.isTagged(event, 'ToolExecutionCompleted') ||
        Predicate.isTagged(event, 'ToolExecutionError')),
    replays: true
  })

  // Before a turn's first model step, a model tool event replays an earlier turn's: a call before
  // the turn's messages comes first, never the resumed batch's call reusing its id.
  const replayScope = (
    callId: string
  ): { readonly scope: ToolPartScope; readonly index: number } | undefined => {
    if (scope.turnOutput === undefined) return undefined

    const replayed: ToolPartScope = {
      from: 0,
      foreign: new Set([...foreign, ...scope.turnOutput]),
      replays: false,
      twinsFrom: twinsStart(messages)
    }

    const index = toolCallMessageIndex(messages, callId, replayed)

    return index === -1 ? undefined : { scope: replayed, index }
  }

  const modelScope = (callId: string): ToolPartScope => replayScope(callId)?.scope ?? model()

  const upsertModelToolCallPart = (call: ToolCall, state: ChatToolState) => {
    const replayed = replayScope(call.id)
    const placed = Predicate.isTagged(state, 'Called')

    if (replayed !== undefined && isModelInputState(state)) {
      const part = lastToolCallPart(messages[replayed.index], call.id)

      // A replay of an earlier turn's call it finished changes nothing (#449). A new call reusing
      // the id shows in the model's step once its input ends with other params; its input before
      // then is not shown, as `ToolInputStart` names no params to tell it from a replay.
      if (part !== undefined && isFinishedToolState(part.state)) {
        return placed && !Equal.equals(part.call, call)
          ? endToolInput(messages, call, model())
          : messages
      }
    }

    const target = replayed?.scope ?? model()

    return placed
      ? endToolInput(messages, call, target)
      : upsertToolCallPart(messages, call, state, target)
  }

  return Match.value(event)
    .pipe(
      Match.tag('AgentStart', () => clearTransientParts(messages)),
      Match.tag('LLMTextDelta', current =>
        appendAssistantTextDelta(
          messages,
          { delta: current.text, textSoFar: current.textSoFar },
          foreign
        )
      ),
      Match.tag('LLMReasoningDelta', current =>
        appendAssistantReasoningDelta(
          messages,
          { delta: current.text, reasoningSoFar: current.reasoningSoFar },
          foreign
        )
      ),
      // The live projection keeps one reasoning part per streaming message; the final
      // `AssistantMessage` brings the replay state and one part per block.
      Match.tag('LLMReasoningReplay', () => messages),
      Match.tag('ToolInputEnd', current =>
        upsertModelToolCallPart(current.call, ChatToolState.Called())
      ),
      Match.tag('UserMessage', 'NoteMessage', current =>
        appendProtocolMessage(messages, current.message)
      ),
      Match.tag('AssistantMessage', current =>
        appendOrReplaceAssistantMessage(messages, current.message, model())
      ),
      Match.tag('ToolInputStart', current =>
        upsertModelToolCallPart(
          inputStreamingToolCall(current.id, current.name),
          ChatToolState.InputStreaming({ input: '' })
        )
      ),
      Match.tag('ToolInputDelta', current =>
        appendToolInputDelta(messages, current.id, current.delta, modelScope(current.id))
      ),
      Match.tag('ToolApprovalRequested', current =>
        upsertToolCallPart(
          messages,
          current.call,
          ChatToolState.ApprovalRequested({ request: current.request }),
          hostScope()
        )
      ),
      Match.tag('ToolApprovalGranted', () => messages)
    )
    .pipe(
      Match.tag('ToolApprovalDenied', current =>
        updateToolCallState(messages, current.toolCallId, hostScope(), pendingApproval, state =>
          deniedState(current.reason, approvalRequestOf(state))
        )
      ),
      Match.tag('QuestionRequested', current =>
        upsertToolCallPart(
          messages,
          current.request.call,
          ChatToolState.QuestionRequested({ request: current.request }),
          hostScope()
        )
      ),
      Match.tag('InputRequested', current =>
        upsertToolCallPart(
          messages,
          current.request.call,
          ChatToolState.InputRequested({ request: current.request }),
          hostScope()
        )
      ),
      Match.tag('InteractionRequested', current =>
        upsertToolCallPart(
          messages,
          current.request.call,
          ChatToolState.InteractionRequested({ request: current.request }),
          hostScope()
        )
      ),
      Match.tag('InputSubmitted', current =>
        updateToolCallState(
          messages,
          current.response.toolCallId,
          hostScope(),
          answeredRequest(current.response.requestId),
          state =>
            preserveInputRequest(
              inputRequestFromToolState(state),
              ChatToolState.InputSubmitted({ response: current.response })
            )
        )
      ),
      Match.tag('InputCancelled', current =>
        updateToolCallState(
          messages,
          current.response.toolCallId,
          hostScope(),
          answeredRequest(current.response.requestId),
          state =>
            preserveInputRequest(
              inputRequestFromToolState(state),
              ChatToolState.InputCancelled({ response: current.response })
            )
        )
      ),
      Match.tag('InteractionSubmitted', current =>
        updateToolCallState(
          messages,
          current.response.toolCallId,
          hostScope(),
          answeredRequest(current.response.requestId),
          state =>
            preserveInteractionRequest(
              interactionRequestFromToolState(state),
              ChatToolState.InteractionSubmitted({ response: current.response })
            )
        )
      ),
      Match.tag('InteractionCancelled', current =>
        updateToolCallState(
          messages,
          current.response.toolCallId,
          hostScope(),
          answeredRequest(current.response.requestId),
          state =>
            preserveInteractionRequest(
              interactionRequestFromToolState(state),
              ChatToolState.InteractionCancelled({ response: current.response })
            )
        )
      ),
      Match.tag('QuestionAnswered', current =>
        updateToolCallState(
          messages,
          current.response.toolCallId,
          hostScope(),
          answeredRequest(current.response.requestId),
          state =>
            preserveQuestionRequest(
              questionRequestFromToolState(state),
              ChatToolState.QuestionAnswered({ response: current.response })
            )
        )
      ),
      Match.tag('QuestionCancelled', current =>
        updateToolCallState(
          messages,
          current.response.toolCallId,
          hostScope(),
          answeredRequest(current.response.requestId),
          state =>
            preserveQuestionRequest(
              questionRequestFromToolState(state),
              ChatToolState.QuestionCancelled({ response: current.response })
            )
        )
      ),
      Match.tag('ToolExecutionStarted', current =>
        upsertToolCallPart(
          messages,
          current.call,
          ChatToolState.Running({ startedAtMs: eventTimeMs }),
          hostScope()
        )
      ),
      Match.tag('ToolExecutionAccepted', 'ToolExecutionCompleted', current =>
        upsertToolCallPart(
          messages,
          current.call,
          Predicate.isTagged(current, 'ToolExecutionAccepted')
            ? ChatToolState.Accepted({ result: current.result, endedAtMs: eventTimeMs })
            : ChatToolState.Completed({ result: current.result, endedAtMs: eventTimeMs }),
          hostScope()
        )
      ),
      Match.tag('ToolExecutionError', current =>
        upsertToolCallPart(
          messages,
          current.call,
          ChatToolState.Errored({ message: current.message, endedAtMs: eventTimeMs }),
          hostScope()
        )
      ),
      Match.tag('ProviderToolResult', current =>
        upsertModelToolCallPart(
          current.call,
          ChatToolState.ProviderCompleted({ result: current.result })
        )
      ),
      Match.tag('AgentError', current =>
        markChatError(settleUnfinishedStream(messages), current.message)
      ),
      Match.tag('AgentEnd', current =>
        appendTurnMessagesIfEmpty(
          clearTransientParts(settleUnfinishedStream(messages)),
          current.messages,
          scope.hasTurnOutput
        )
      ),
      // Requests first, so a call whose input still streams shows its request where it streamed;
      // the stream settles after (`settleUnfinishedStream`).
      Match.tag('AgentAwaitingInput', current =>
        clearTransientParts(
          settleUnfinishedStream(
            current.requests.reduce(
              (pending, request) =>
                upsertToolCallPart(
                  pending,
                  request.call,
                  Match.value(request).pipe(
                    Match.tag('ToolApprovalRequest', request =>
                      ChatToolState.ApprovalRequested({ request })
                    ),
                    Match.tag('QuestionRequest', request =>
                      ChatToolState.QuestionRequested({ request })
                    ),
                    Match.tag('InputRequest', request => ChatToolState.InputRequested({ request })),
                    Match.tag('InteractionRequest', request =>
                      ChatToolState.InteractionRequested({ request })
                    ),
                    Match.exhaustive
                  ),
                  hostScope()
                ),
              appendTurnMessagesIfEmpty(
                finalizeUnfinishedStream(messages),
                current.messages,
                scope.hasTurnOutput
              )
            )
          )
        )
      ),
      // A tagged start's predecessor output is handled by execution routing (chat-core); a draft
      // still streaming then belongs to another turn or a settled execution, so it is kept as done.
      // A retry's attempt is superseded: only a call's streamed input can precede a retry (text or
      // reasoning ends retries), and the retry streams its own.
      Match.tag('LLMStreamStart', 'AgentRetry', current =>
        Predicate.isTagged(current, 'AgentRetry') || current.executionId === undefined
          ? discardUnfinishedStream(messages)
          : finalizeUnfinishedStream(messages)
      ),
      Match.tag(
        'CompactionEnd',
        'CompactionStart',
        'LLMStreamEnd',
        'SubagentCompleted',
        'SubagentStarted',
        'StepEnd',
        'StepStart',
        'UsageUpdate',
        () => messages
      ),
      Match.exhaustive
    )
}

const chatMessagesFromProtocolMessage = ({
  message,
  sequence,
  inputIndex,
  currentRoundId,
  toolNames,
  pairedResults,
  sources
}: {
  readonly message: AgentMessage
  /** The chat message's sequence: its id and its parts' ids. */
  readonly sequence: number
  /** The message's index in the input the tool slots and result pairs were collected from. */
  readonly inputIndex: number
  readonly currentRoundId: string
  readonly toolNames: ReadonlyMap<string, string>
  /** The input indices of the result messages a tool call part shows; others show on their own. */
  readonly pairedResults: ReadonlySet<number>
  readonly sources: ToolPartSources
}): ReadonlyArray<AgentChatMessage> =>
  Match.value(message).pipe(
    Match.withReturnType<ReadonlyArray<AgentChatMessage>>(),
    Match.tag('User', current =>
      isInstructionMessage(current) ? [] : [userChatMessage(current, sequence)]
    ),
    Match.tag('Assistant', current => [
      assistantChatMessage(
        current,
        sequence,
        currentRoundId,
        assistantPartsFromMessage({ message: current, sequence, pairing: { inputIndex, sources } })
      )
    ]),
    Match.tag('Note', current => [noteChatMessage(current, sequence, currentRoundId)]),
    Match.tag('ToolResult', current =>
      pairedResults.has(inputIndex)
        ? []
        : [
            {
              id: `message-${sequence}-tool-result-message`,
              roundId: currentRoundId,
              sequence,
              role: 'system',
              parts: [
                {
                  ...toolResultMessageFromResult(current),
                  id: `message-${sequence}-tool-result-${current.toolCallId}`,
                  name: toolNames.get(current.toolCallId) ?? current.toolCallId
                }
              ]
            }
          ]
    ),
    Match.exhaustive
  )

const draftUserMessage = (userDraft: string): ReadonlyArray<AgentChatMessage> =>
  userDraft.length > 0
    ? [
        {
          id: 'draft-user',
          roundId: 'draft-user-turn',
          sequence: -1,
          role: 'user',
          parts: [
            AgentChatPart.Text({
              id: 'draft-user-text',
              content: userDraft,
              state: 'streaming'
            })
          ]
        }
      ]
    : []

const draftReasoningPart = (reasoningDraft: string): ReadonlyArray<AgentChatPart> =>
  reasoningDraft.length > 0
    ? [
        AgentChatPart.Reasoning({
          id: 'draft-reasoning',
          text: reasoningDraft,
          state: 'streaming'
        })
      ]
    : []

const draftTextPart = (assistantDraft: string): ReadonlyArray<AgentChatPart> =>
  assistantDraft.length > 0
    ? [
        AgentChatPart.Text({
          id: 'draft-assistant-text',
          content: assistantDraft,
          state: 'streaming'
        })
      ]
    : []

const draftAssistantPart = ({
  reasoningDraft,
  assistantDraft
}: {
  readonly reasoningDraft: string
  readonly assistantDraft: string
}): ReadonlyArray<AgentChatPart> => [
  ...draftReasoningPart(reasoningDraft),
  ...draftTextPart(assistantDraft)
]

const draftAssistantMessage = ({
  reasoningDraft,
  assistantDraft
}: {
  readonly reasoningDraft: string
  readonly assistantDraft: string
}): ReadonlyArray<AgentChatMessage> => {
  const parts = draftAssistantPart({ reasoningDraft, assistantDraft })

  return parts.length > 0
    ? [
        {
          id: 'draft-assistant',
          roundId: 'draft-assistant-turn',
          sequence: -1,
          role: 'assistant',
          parts
        }
      ]
    : []
}

const errorChatMessage = (message: string | null): ReadonlyArray<AgentChatMessage> =>
  message === null
    ? []
    : [
        {
          id: 'error-message',
          roundId: 'error-turn',
          sequence: -1,
          role: 'system',
          parts: [AgentChatPart.Error({ id: 'error', message })]
        }
      ]

export const buildAgentChatMessages = (
  input: BuildAgentChatMessagesInput
): ReadonlyArray<AgentChatMessage> =>
  buildChatMessagesAt(input, { chat: [], sequence: 0, roundId: undefined })

/**
 * Where built messages go in a chat: after `chat` (instruction messages before the first built one
 * attach to its last message without an error part, `withLeadingInstructions`), from `sequence`
 * (ids and round ids follow it, so they never repeat one the chat holds), a leading non-user
 * message in round `roundId`.
 */
type ChatMessagesStart = {
  readonly chat: ReadonlyArray<AgentChatMessage>
  readonly sequence: number
  readonly roundId: string | undefined
}

const buildChatMessagesAt = (
  {
    messages,
    userDraft,
    assistantDraft,
    reasoningDraft,
    toolRuns,
    error
  }: BuildAgentChatMessagesInput,
  start: ChatMessagesStart
): ReadonlyArray<AgentChatMessage> => {
  const toolNames = collectToolNames(messages, toolRuns)
  const slots = collectToolCallSlots(messages)
  const resultPairs = collectToolResultPairs(messages, slots)
  const toolResultsByPart = new Map(resultPairs.map(pair => [pair.key, pair] as const))
  const pairedResults = new Set(resultPairs.map(pair => pair.inputIndex))

  const sources: ToolPartSources = {
    toolResultsByPart,
    toolRunsByPart: collectToolRunsByPart(slots, toolRuns, toolResultsByPart)
  }

  // The loop emits no event for hidden instructions. Skip them in both paths' row ids, but
  // retain the raw index for tool pairing.
  let nextSequence = start.sequence

  // Built from empty, so the chat is never copied per input message; instruction messages before
  // anything is built are kept aside for the chat (`leading`).
  const built = messages.reduce<{
    readonly messages: ReadonlyArray<AgentChatMessage>
    readonly leading: ReadonlyArray<UserMessage>
  }>(
    (current, message, index) => {
      if (isInstructionMessage(message)) {
        return current.messages.length === 0
          ? { ...current, leading: [...current.leading, message] }
          : { ...current, messages: withInstructionAfterLast(current.messages, message) }
      }

      const sequence = nextSequence++

      const currentRoundId = Predicate.isTagged(message, 'User')
        ? roundId(sequence)
        : (lastRoundId(current.messages) ?? start.roundId ?? roundId(sequence))

      return {
        ...current,
        messages: [
          ...current.messages,
          ...chatMessagesFromProtocolMessage({
            message,
            sequence,
            inputIndex: index,
            currentRoundId,
            toolNames,
            pairedResults,
            sources
          })
        ]
      }
    },
    { messages: [], leading: [] }
  )

  return [
    ...withLeadingInstructions(start.chat, built.leading),
    ...built.messages,
    ...draftUserMessage(userDraft),
    ...draftAssistantMessage({ reasoningDraft, assistantDraft }),
    ...errorChatMessage(error)
  ]
}

const collectContent = (parts: ReadonlyArray<AgentChatPart>): Content => {
  const contentPartsList = parts
    .filter(part => Predicate.isTagged(part, 'Text'))
    .flatMap(part => contentParts(part.content))

  const onlyPart = contentPartsList[0]

  if (
    onlyPart !== undefined &&
    contentPartsList.length === 1 &&
    Predicate.isTagged(onlyPart, 'Text')
  ) {
    return onlyPart.text
  }

  return contentPartsList
}

const collectToolResultMessages = (parts: ReadonlyArray<AgentChatPart>) =>
  parts.flatMap(part =>
    Match.value(part).pipe(
      Match.tag('ToolCall', current => {
        if (
          Predicate.isTagged(current.state, 'Completed') ||
          Predicate.isTagged(current.state, 'Accepted')
        ) {
          return [
            toolResultMessageFromResult(
              current.state.result,
              Predicate.isTagged(current.state, 'Accepted')
                ? current.state.resultEnvelope
                : undefined
            )
          ]
        }

        if (Predicate.isTagged(current.state, 'Denied')) {
          return [
            ToolResultMessage.make({
              toolCallId: current.call.id,
              content: `Tool call denied: ${current.state.reason}`,
              isError: true,
              structuredContent: { type: 'tool_approval_denied', reason: current.state.reason }
            })
          ]
        }

        if (
          Predicate.isTagged(current.state, 'QuestionAnswered') ||
          Predicate.isTagged(current.state, 'QuestionCancelled')
        ) {
          const response = current.state.response

          return [
            ToolResultMessage.make({
              toolCallId: response.toolCallId,
              content: formatQuestionResponseContent(response, current.state.request?.questions),
              isError: response.outcome === 'cancelled' ? true : undefined,
              structuredContent: questionResponseStructuredContent(response)
            })
          ]
        }

        if (
          Predicate.isTagged(current.state, 'InputSubmitted') ||
          Predicate.isTagged(current.state, 'InputCancelled')
        ) {
          const response = current.state.response
          const name = current.state.request?.call.name ?? response.toolCallId

          return [
            ToolResultMessage.make({
              toolCallId: response.toolCallId,
              content: formatInputResponseContent(response, name),
              isError: response.outcome === 'cancelled' ? true : undefined,
              structuredContent: inputResponseStructuredContent(response, name)
            })
          ]
        }

        // Interaction acceptance is never a synthetic tool result: submitted
        // interactions settle only through a server execution result. Only
        // Completed/Accepted states (real results) project above.
        if (
          Predicate.isTagged(current.state, 'InteractionRequested') ||
          Predicate.isTagged(current.state, 'InteractionSubmitted') ||
          Predicate.isTagged(current.state, 'InteractionCancelled')
        ) {
          return []
        }

        return []
      }),
      Match.tag('ToolResult', current => [toolResultMessageFromResult(current)]),
      Match.tag('Error', 'Reasoning', 'Text', () => []),
      Match.exhaustive
    )
  )

const assistantProtocolPartsFromChatParts = (
  parts: ReadonlyArray<AgentChatPart>
): ReadonlyArray<AssistantPart> =>
  parts.flatMap((part): ReadonlyArray<AssistantPart> =>
    Match.value(part).pipe(
      Match.tag('Text', current =>
        isContentEmpty(current.content)
          ? []
          : [AssistantTextPart.make({ content: current.content })]
      ),
      Match.tag('Reasoning', current =>
        current.text.length === 0 ? [] : [AssistantReasoningPart.make({ text: current.text })]
      ),
      Match.tag('ToolCall', current =>
        Predicate.isTagged(current.state, 'ProviderCompleted')
          ? [
              ProviderToolCallPart.make({ call: current.call }),
              ProviderToolResultPart.make({
                toolCallId: current.call.id,
                result: current.state.result
              })
            ]
          : [HostToolCallPart.make({ call: current.call })]
      ),
      Match.tag('Error', 'ToolResult', () => []),
      Match.exhaustive
    )
  )

const assistantMessageFromParts = (message: AgentChatMessage) => {
  const parts = message.parts
  const assistantParts = assistantProtocolPartsFromChatParts(parts)

  if (assistantParts.length === 0) {
    return Option.none<AgentMessage>()
  }

  return Option.some(
    AssistantAgentMessage.make(
      message.interrupted === undefined
        ? { ...chatMessageEnvelope(message), parts: assistantParts }
        : {
            ...chatMessageEnvelope(message),
            parts: assistantParts,
            interrupted: message.interrupted
          }
    )
  )
}

const protocolMessagesFromChatMessage = (
  message: AgentChatMessage
): ReadonlyArray<AgentMessage> => [
  ...ownProtocolMessages(message),
  ...(message.instructionsAfter ?? [])
]

/**
 * `chat` with `instructions` after its last message without an error part (an `AgentStart` or
 * `AgentError` drops error messages, and instructions must survive them): one pass back from the
 * end. Dropped when the chat has no such message (an empty chat, as `buildAgentChatMessages` has).
 */
const withLeadingInstructions = (
  chat: ReadonlyArray<AgentChatMessage>,
  instructions: ReadonlyArray<UserMessage>
): ReadonlyArray<AgentChatMessage> => {
  if (instructions.length === 0) return chat

  const index = findLastMessageIndex(chat, message => !hasErrorPart(message))

  return index === -1
    ? chat
    : updateMessageAt(chat, index, message => ({
        ...message,
        instructionsAfter: [...(message.instructionsAfter ?? []), ...instructions]
      }))
}

/**
 * Attaches a host instruction message to the last chat message (`instructionsAfter`). A
 * transcript that starts with one has no message to carry it: the loop then appends it again.
 */
const withInstructionAfterLast = (
  messages: ReadonlyArray<AgentChatMessage>,
  instruction: UserMessage
): ReadonlyArray<AgentChatMessage> => {
  const last = messages.at(-1)

  if (last === undefined) return messages

  return updateMessageAt(messages, messages.length - 1, message => ({
    ...message,
    instructionsAfter: [...(message.instructionsAfter ?? []), instruction]
  }))
}

const ownProtocolMessages = (message: AgentChatMessage): ReadonlyArray<AgentMessage> => {
  switch (message.role) {
    case 'user': {
      const content = collectContent(message.parts)

      return isContentEmpty(content)
        ? []
        : [UserMessage.make({ ...chatMessageEnvelope(message), content })]
    }

    case 'assistant':
      return [
        ...Arr.getSomes([assistantMessageFromParts(message)]),
        ...collectToolResultMessages(message.parts)
      ]
    case 'system':
      return collectToolResultMessages(message.parts)
    case 'note':
      return [noteOfChatMessage(message)]
  }
}

export const toAgentMessages = (messages: ReadonlyArray<AgentChatMessage>) =>
  Arr.flatMap(messages, protocolMessagesFromChatMessage)
