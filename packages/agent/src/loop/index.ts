export {
  accumulateAssistantMessage,
  collectReasoning,
  collectText,
  collectToolCalls
} from './accumulator.ts'

export {
  AbortError,
  agentLoopErrorToAgentError,
  ContextTransformError,
  FauxExhaustedError,
  LLMError,
  LLMResponseIssue,
  ToolError
} from './error.ts'

export type { AgentLoopError, LLMProviderError } from './error.ts'

export {
  LLMDone,
  LLMEvent,
  LLMHeartbeat,
  LLMProviderToolResult,
  LLMReasoningDelta,
  LLMReasoningReplay,
  LLMTextDelta,
  LLMToolCall,
  LLMToolInputDelta,
  LLMToolInputStart,
  LLMUsage,
  isLlmHeartbeat
} from './llm-event.ts'

export { collectModelTurn, collectModelTurnAttempt } from './collect.ts'

export type {
  CollectModelTurnAttemptResult,
  ModelTurnCollection,
  ModelTurnResult
} from './collect.ts'

export { decorateLLMProvider, makeAgentLoopLayer } from './layer.ts'

export { instructionMessages, type RunInstruction } from './instructions.ts'

export {
  run,
  runModelTurn,
  runToolBatch,
  prepareToolBatch,
  loadInteractionReceipts
} from './run.ts'

export type {
  AgentLoopRunId,
  ModelTurnConfig,
  RunConfig,
  ToolBatchConfig,
  PreparedToolBatch
} from './run.ts'

export { ContextTransformer } from './services/context-transformer.ts'

export type { ContextTransformResult } from './services/context-transformer.ts'

export { LLMProvider } from './services/llm-provider.ts'

export type { LLMRequest } from './services/llm-provider.ts'

export { defaultFirstEventTimeoutMs, LoopConfig } from './services/loop-config.ts'

export {
  maxFirstEventDeadlineRetries,
  withFirstEventDeadline,
  type FirstEventDeadlineOptions
} from './first-event-deadline.ts'

export {
  defaultStreamLivenessTimeoutMs,
  withStreamLivenessDeadline,
  type StreamLivenessDeadlineOptions
} from './stream-liveness-deadline.ts'

export type { LoopConfigSettings } from './services/loop-config.ts'

export { ToolExecutor } from './services/tool-executor.ts'

export type { ToolExecutionOptions } from './services/tool-executor.ts'
