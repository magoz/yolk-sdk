import { Match, Option } from 'effect'
import * as Schema from 'effect/Schema'
import {
  AssistantAgentMessage,
  AssistantTextPart,
  assistantContent,
  contentPreview,
  noteContent,
  HostToolCallPart,
  ToolCall,
  ToolResultMessage,
  UserMessage,
  type AgentMessage
} from '@yolk-sdk/agent/protocol'
import { VoiceEvent, type VoiceToolCall } from './protocol.ts'

export type VoiceAssistantDraft = {
  /** Segment key: provider item id when present, else response id. */
  readonly key: string | null
  readonly text: string
}

/**
 * Pure projection state for turning a voice event stream into protocol
 * messages. Assistant text accumulates as per-segment drafts — keyed by
 * provider item id (finals fire per output item, and one response can carry
 * several items), falling back to response id — so overlapping or
 * back-to-back segments never concatenate into or wipe one another; tool
 * call/result pairs accumulate per turn and flush together with the
 * assistant transcript so projected transcripts never contain dangling host
 * tool calls.
 */
export type VoiceProjectionState = {
  /** Open assistant drafts by segment key, in arrival order. */
  readonly assistantDrafts: ReadonlyArray<VoiceAssistantDraft>
  /**
   * Segment keys already flushed. Providers can emit multiple final
   * transcript event families (legacy + current names) for one segment;
   * replays of a finalized key project no messages.
   */
  readonly finalizedKeys: ReadonlyArray<string>
  /** Tool calls of the current turn, in provider order. */
  readonly turnToolCalls: ReadonlyArray<ToolCall>
  /** One result message per settled tool call of the current turn. */
  readonly turnToolResults: ReadonlyArray<ToolResultMessage>
}

export type VoiceProjectionResult = {
  readonly state: VoiceProjectionState
  /** Durable messages produced by this event, in append order. */
  readonly messages: ReadonlyArray<AgentMessage>
}

export const emptyVoiceProjectionState: VoiceProjectionState = {
  assistantDrafts: [],
  finalizedKeys: [],
  turnToolCalls: [],
  turnToolResults: []
}

/**
 * Providers emit transcript finals per output item (`itemId`), and one
 * response can carry several items; keying by item id keeps a mid-response
 * item final from wiping later items of the same response. Deltas/finals of
 * the same segment must carry the same ids for keys to match.
 */
const segmentKey = (event: {
  readonly itemId: string | null
  readonly responseId: string | null
}): string | null => event.itemId ?? event.responseId

const decodeParamsOption = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))

const toolCallParams = (argumentsJson: string): Schema.Json =>
  Option.getOrElse(decodeParamsOption(argumentsJson), () => argumentsJson)

export const protocolToolCallFromVoice = (call: VoiceToolCall): ToolCall =>
  ToolCall.make({
    id: call.callId,
    name: call.name,
    params: toolCallParams(call.argumentsJson)
  })

const settledToolMessages = (state: VoiceProjectionState): ReadonlyArray<AgentMessage> => {
  const settledIds = new Set(state.turnToolResults.map(result => result.toolCallId))
  const settledCalls = state.turnToolCalls.filter(call => settledIds.has(call.id))

  if (settledCalls.length === 0) {
    return []
  }

  const orderedResults = settledCalls.flatMap(call => {
    const result = state.turnToolResults.find(entry => entry.toolCallId === call.id)

    return result === undefined ? [] : [result]
  })

  return [
    AssistantAgentMessage.make({
      parts: [
        AssistantTextPart.make({ content: '' }),
        ...settledCalls.map(call => HostToolCallPart.make({ call }))
      ]
    }),
    ...orderedResults
  ]
}

const assistantTextMessages = (texts: ReadonlyArray<string>): ReadonlyArray<AgentMessage> =>
  texts.flatMap(text =>
    text.trim().length === 0
      ? []
      : [AssistantAgentMessage.make({ parts: [AssistantTextPart.make({ content: text })] })]
  )

const markFinalized = (
  finalizedKeys: ReadonlyArray<string>,
  drafts: ReadonlyArray<VoiceAssistantDraft>
): ReadonlyArray<string> => [
  ...finalizedKeys,
  ...drafts.flatMap(draft => (draft.key === null ? [] : [draft.key]))
]

const isFinalized = (state: VoiceProjectionState, key: string | null) =>
  key !== null && state.finalizedKeys.includes(key)

/** Flush every open draft plus settled tool pairs; ends the turn. */
const flushAllDrafts = (state: VoiceProjectionState): VoiceProjectionResult => ({
  state: {
    ...emptyVoiceProjectionState,
    finalizedKeys: markFinalized(state.finalizedKeys, state.assistantDrafts)
  },
  messages: [
    ...settledToolMessages(state),
    ...assistantTextMessages(state.assistantDrafts.map(draft => draft.text))
  ]
})

/** Flush one segment's transcript plus settled tool pairs; keeps other drafts open. */
const flushSegment = (
  state: VoiceProjectionState,
  key: string | null,
  transcript: string | null
): VoiceProjectionResult => {
  const draft = state.assistantDrafts.find(entry => entry.key === key)
  const remainingDrafts = state.assistantDrafts.filter(entry => entry.key !== key)

  // Truncated/interrupted segments can arrive as finals with an empty
  // transcript; never lose text the user already heard streaming.
  const text =
    transcript === null || transcript.trim().length === 0
      ? (draft?.text ?? transcript ?? '')
      : transcript

  return {
    state: {
      assistantDrafts: remainingDrafts,
      finalizedKeys: key === null ? state.finalizedKeys : [...state.finalizedKeys, key],
      turnToolCalls: [],
      turnToolResults: []
    },
    messages: [...settledToolMessages(state), ...assistantTextMessages([text])]
  }
}

/**
 * Deltas for a new segment key close every other open draft first: the
 * previous segment is complete from the transcript's perspective even if its
 * final event has not arrived (or never arrives). Flushed keys are marked
 * finalized so their late final events project nothing.
 */
const appendDraftDelta = (
  state: VoiceProjectionState,
  key: string | null,
  delta: string
): VoiceProjectionResult => {
  const otherDrafts = state.assistantDrafts.filter(entry => entry.key !== key)
  const currentDraft = state.assistantDrafts.find(entry => entry.key === key)

  return {
    state: {
      ...state,
      assistantDrafts: [{ key, text: `${currentDraft?.text ?? ''}${delta}` }],
      finalizedKeys: markFinalized(state.finalizedKeys, otherDrafts)
    },
    messages: assistantTextMessages(otherDrafts.map(draft => draft.text))
  }
}

/**
 * Project one voice event into durable protocol messages.
 *
 * - `UserTranscriptFinal` becomes a `UserMessage`.
 * - `AssistantTranscriptDelta` accumulates per segment key (item id, falling
 *   back to response id); a delta for a new segment flushes the previous
 *   segment's draft first so back-to-back segments never concatenate into
 *   one message.
 * - `AssistantTranscriptFinal` flushes its segment: settled tool call/result
 *   pairs first, then the assistant text message. Finals for already-flushed
 *   segments project nothing (providers can emit duplicate final event
 *   families for one segment).
 * - `Interrupted` and `SessionClosed` flush all partial drafts so nothing is
 *   lost and no dangling host tool calls are produced.
 * - Other lifecycle events only update state.
 *
 * Unsettled tool calls (for example approvals still pending when the session
 * ends) are intentionally dropped from the durable transcript; pending HITL
 * requests live in the host session log, not the message transcript.
 */
export const projectVoiceEvent = (
  state: VoiceProjectionState,
  event: VoiceEvent
): VoiceProjectionResult =>
  Match.value(event).pipe(
    Match.withReturnType<VoiceProjectionResult>(),
    Match.tag('UserTranscriptFinal', current => ({
      state,
      messages: [UserMessage.make({ content: current.text })]
    })),
    Match.tag('AssistantTranscriptDelta', current =>
      isFinalized(state, segmentKey(current))
        ? { state, messages: [] }
        : appendDraftDelta(state, segmentKey(current), current.delta)
    ),
    Match.tag('AssistantTranscriptFinal', current =>
      isFinalized(state, segmentKey(current))
        ? { state, messages: [] }
        : flushSegment(state, segmentKey(current), current.text)
    ),
    Match.tag('Interrupted', 'SessionClosed', () => flushAllDrafts(state)),
    Match.tag('ToolCallsRequested', current => ({
      state: {
        ...state,
        turnToolCalls: [
          ...state.turnToolCalls,
          ...current.calls.map(call => protocolToolCallFromVoice(call))
        ]
      },
      messages: []
    })),
    Match.tag('ToolCallCompleted', current => ({
      state: {
        ...state,
        turnToolResults: [
          ...state.turnToolResults,
          ToolResultMessage.make({ toolCallId: current.callId, content: current.output })
        ]
      },
      messages: []
    })),
    Match.tag('ToolCallFailed', current => ({
      state: {
        ...state,
        turnToolResults: [
          ...state.turnToolResults,
          ToolResultMessage.make({
            toolCallId: current.callId,
            content: current.message,
            isError: true
          })
        ]
      },
      messages: []
    })),
    Match.tag(
      'SessionOpening',
      'SessionOpened',
      'AudioInputStarted',
      'AudioInputStopped',
      'UserTranscriptDelta',
      'AssistantAudioStarted',
      'AssistantAudioStopped',
      'ToolCallExecuting',
      'AwaitingInput',
      'Error',
      () => ({ state, messages: [] })
    ),
    Match.exhaustive
  )

// --- Reconnect seeding -------------------------------------------------------

export type VoiceSeedText = {
  readonly role: 'user' | 'assistant'
  readonly text: string
}

export type VoiceSeedTextOptions = {
  /**
   * Prefix user seeds with the message author's display name
   * (`"Mike: ..."`). Text runtimes render per-message author envelopes into
   * model-visible context; seeds drop envelopes, so multi-user transcripts
   * lose who said what unless this is enabled. Assistant seeds are never
   * prefixed — the assistant is the speaking agent itself.
   */
  readonly includeAuthors?: boolean
}

const userSeedText = (
  message: Extract<AgentMessage, { readonly _tag: 'User' }>,
  options: VoiceSeedTextOptions
) => {
  const text = contentPreview(message.content)

  if (text.length === 0) {
    return text
  }

  const displayName = message.author?.displayName?.trim()

  return options.includeAuthors === true && displayName !== undefined && displayName.length > 0
    ? `${displayName}: ${text}`
    : text
}

/**
 * Map a replayed protocol transcript into text seeds for a new provider
 * session. Tool results are omitted; assistant messages seed their visible
 * text only; notes seed their lowered tag (`noteContent`) as user-role text.
 * Reconnect never resumes a provider session: hosts replay these seeds
 * through the controller before the first user turn.
 */
export const voiceSeedTextsFromMessages = (
  messages: ReadonlyArray<AgentMessage>,
  options: VoiceSeedTextOptions = {}
): ReadonlyArray<VoiceSeedText> =>
  messages.flatMap((message): ReadonlyArray<VoiceSeedText> =>
    Match.value(message).pipe(
      Match.tag('User', current => {
        const text = userSeedText(current, options)

        return text.length === 0 ? [] : [{ role: 'user' as const, text }]
      }),
      Match.tag('Assistant', current => {
        const text = contentPreview(assistantContent(current))

        return text.length === 0 ? [] : [{ role: 'assistant' as const, text }]
      }),
      // As text providers lower it: a user-role seed holding its tag (ADR 0023), never the
      // user's words.
      Match.tag('Note', current => {
        const text = contentPreview(noteContent(current))

        return [{ role: 'user' as const, text }]
      }),
      Match.tag('ToolResult', () => []),
      Match.exhaustive
    )
  )

// --- Durable event ids -------------------------------------------------------

/**
 * Replay-safe durable envelope for voice events. Hosts append these to their
 * session log; clients de-dupe replays by `eventId`, matching text runtime
 * durable stream rules.
 */
export class StoredVoiceEvent extends Schema.Class<StoredVoiceEvent>('StoredVoiceEvent')({
  eventId: Schema.String,
  event: VoiceEvent
}) {}

export const makeVoiceEventId = (streamId: string, sequence: number) => `${streamId}:${sequence}`

export type VoiceEventSequencerState = {
  readonly nextSequence: number
}

export const initialVoiceEventSequencerState: VoiceEventSequencerState = { nextSequence: 0 }

type SequenceVoiceEventResult = {
  readonly stored: StoredVoiceEvent
  readonly state: VoiceEventSequencerState
}

export const sequenceVoiceEvent = (
  streamId: string,
  state: VoiceEventSequencerState,
  event: VoiceEvent
): SequenceVoiceEventResult => ({
  stored: StoredVoiceEvent.make({
    eventId: makeVoiceEventId(streamId, state.nextSequence),
    event
  }),
  state: { nextSequence: state.nextSequence + 1 }
})

/** De-dupe replayed stored voice events by `eventId`. */
export const dedupeStoredVoiceEvents = (
  events: ReadonlyArray<StoredVoiceEvent>
): ReadonlyArray<StoredVoiceEvent> => {
  const seen = new Set<string>()

  return events.filter(stored => {
    if (seen.has(stored.eventId)) {
      return false
    }

    seen.add(stored.eventId)

    return true
  })
}
