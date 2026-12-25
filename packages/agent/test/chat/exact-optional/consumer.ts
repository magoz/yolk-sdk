// Compiled with `exactOptionalPropertyTypes`, as hosts may (`../exact-optional-consumer.test.ts`):
// the chat functions must take the states the package's own Schemas type.
import {
  type AgentChatEventProjectionState,
  type AgentChatState,
  initialAgentChatState,
  makeAgentChatEventProjectionState,
  markChatTurnStart
} from '../../../src/chat/index.ts'

const projection: AgentChatEventProjectionState = makeAgentChatEventProjectionState()

const chat: AgentChatState = initialAgentChatState

export const markedProjection = markChatTurnStart(projection)

export const markedChat = markChatTurnStart(chat)
