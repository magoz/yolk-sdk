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

export { collectModelStep, collectModelStepAttempt } from './collect.ts'

export type {
  CollectModelStepAttemptResult,
  ModelStepCollection,
  ModelStepResult
} from './collect.ts'

export { decorateLLMProvider, makeAgentLoopLayer } from './layer.ts'

export { instructionMessages, type TurnInstruction } from './instructions.ts'

export {
  run,
  runModelStep,
  runToolBatch,
  prepareToolBatch,
  loadInteractionReceipts
} from './run.ts'

export type {
  AgentLoopTurnId,
  ModelStepConfig,
  TurnConfig,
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
