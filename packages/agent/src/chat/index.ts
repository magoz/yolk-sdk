export {
  applyAgentEventToChatProjection,
  getActiveChatToolParts,
  getAgentChatLiveActivityCount,
  getCompletedChatToolParts,
  hasAgentChatReasoningSummary,
  hasAgentMessageReasoning,
  initialAgentChatState,
  isActiveChatToolPart,
  isCompletedChatToolPart,
  makeAgentChatEventProjectionState,
  markChatTurnStart,
  reduceAgentChatState,
  stepAgentChatProjection,
  stepAgentChatProjectionAll
} from './chat-core.ts'

export type {
  ActiveChatToolPart,
  AgentChatProjectionBatch,
  AgentChatProjectionStep,
  CompletedChatToolPart
} from './chat-core.ts'

export {
  AgentChatEventProjectionStateSchema,
  AgentChatExecutionOutput,
  AgentChatExecutionOutputSchema,
  AgentChatExecutionsSchema,
  AgentChatMessageSchema,
  AgentChatNoteSchema,
  AgentChatPart,
  AgentChatPartSchema,
  AgentChatStateSchema,
  AgentChatStepStartSchema,
  ChatPartStateSchema,
  ChatToolState,
  ChatToolStateSchema
} from './chat-schemas.ts'

export type {
  AgentChatEventProjectionState,
  AgentChatMessage,
  AgentChatNote,
  AgentChatState,
  AgentChatStepStart,
  ChatPartState
} from './chat-schemas.ts'

// The client's Schemas the chat state is made of, so a host keeps the chat with one import.
export { AgentExecutionsSchema, HitlPauses } from '@yolk-sdk/agent/client'

export type { AgentExecution, AgentExecutionTurn, AgentExecutions } from '@yolk-sdk/agent/client'

export {
  AgentChatAction,
  AgentChatDeleteRoundResult,
  AgentChatEditUserMessageResult,
  AgentChatHitlResponseResult,
  AgentChatRegenerateResult,
  AgentChatSubmitResult
} from './chat-actions.ts'

export {
  AgentChatSessionEvent,
  MessagesRegenerated,
  ProtocolMessageAppended,
  RoundDeleted,
  UserMessageEdited,
  UserMessageSubmitted
} from './chat-session-events.ts'

export {
  AgentChatItem,
  buildAgentChatItems,
  dedupeAgentChatToolRunItems,
  ToolDurationKnown,
  ToolDurationUnknown,
  ToolRunState
} from './chat-items.ts'

export type {
  AgentChatItemEnvelope,
  BuildAgentChatItemsInput,
  ToolDuration,
  ToolRunTiming
} from './chat-items.ts'

export {
  appendProtocolMessage,
  applyAgentEventToChatMessages,
  buildAgentChatMessages,
  deleteChatRound,
  DeleteChatRoundResult,
  editChatUserMessage,
  EditChatUserMessageResult,
  markChatError,
  regenerateChatMessagesFrom,
  RegenerateChatMessagesResult,
  toAgentMessages
} from './chat-messages.ts'

export type {
  ApplyAgentEventToChatMessagesOptions,
  BuildAgentChatMessagesInput
} from './chat-messages.ts'
