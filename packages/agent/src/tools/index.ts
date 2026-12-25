export type { BackgroundToolHost } from './background.ts'

export {
  EmptyToolParams,
  makeTool,
  makeToolExecutorLayer,
  makeToolWithJsonSchemas,
  precomputeToolJsonSchemas,
  modelVisibleToolError,
  modelVisibleToolErrorResult,
  modelVisibleToolErrorStructuredContent,
  ModelVisibleToolError,
  ModelVisibleToolErrorReason,
  ModelVisibleToolErrorStructuredContentSchema,
  resolveTools,
  ToolAccess,
  toolCallAccess,
  ToolRegistryError,
  toolJsonSchemaFromSchema
} from './registry.ts'

export { omitNullOptionalToolArguments } from './arguments.ts'

export {
  captureToolResultFiles,
  defaultMaxCapturedFileBytes,
  FileStoreError,
  makeToolFileCapture
} from './files.ts'

export type {
  FileStoreApi,
  FileStoreStream,
  FileStoreStreamBody,
  ToolFileCaptureOptions
} from './files.ts'

export {
  isStreamedToolArgumentPlaceholder,
  provideToolStreamedArgument,
  streamedToolArgumentPlaceholder,
  streamedToolArgumentPrefix,
  ToolStreamedArgumentError,
  ToolStreamedArguments,
  toolStreamedArgument
} from './streamed-argument.ts'

export type { ToolStreamedArgumentBody, ToolStreamedArgumentSource } from './streamed-argument.ts'

export {
  boundToolChangePreview,
  defaultToolChangePreviewMaxBytes,
  defaultToolChangePreviewTimeoutMs,
  groupToolChangePreviews,
  isToolChangePreviewTruncated,
  minToolChangePreviewMaxBytes,
  toolChangeSignature
} from './change-preview.ts'

export type { ToolChangeGroup, ToolChangePreviewOptions } from './change-preview.ts'

export {
  ToolChangeCut,
  ToolChangeItem,
  ToolChangePreview,
  ToolChangePreviewError,
  ToolChangePreviewErrorCause,
  ToolChangePreviewFailure,
  ToolChangeScalar,
  ToolChangeSetCuts,
  ToolChangeSideCuts,
  ToolChangeTarget,
  ToolFieldChange,
  ToolListChange,
  ToolSetChange,
  ToolStructuredChange,
  ToolTextChange,
  ToolValueChange
} from '@yolk-sdk/agent/protocol'

export type { ToolApprovalPreviewer } from '@yolk-sdk/agent/protocol'

export {
  abandonedToolCallResult,
  classifyToolLedgerEntry,
  defaultToolLedgerLeaseMs,
  defaultToolLedgerMaxResultBytes,
  defaultToolLedgerMaxWaitMs,
  defaultToolLedgerPolicy,
  defaultToolLedgerPollIntervalMs,
  makeInMemoryToolLedgerStore,
  sortToolLedgerEntries,
  toolIdempotencyKey,
  ToolLedgerClaim,
  toolLedgerCompleteTimeoutMs,
  ToolLedgerEntry,
  ToolLedgerError,
  ToolLedgerFailed,
  ToolLedgerFailure,
  toolLedgerArgs,
  toolLedgerMaxArgsBytes,
  ToolLedgerOutcome,
  toolLedgerResult,
  ToolLedgerSucceeded
} from './ledger.ts'

export type {
  InMemoryToolLedgerStore,
  ToolLedgerAbandonedInput,
  ToolLedgerArgs,
  ToolLedgerClaimRequest,
  ToolLedgerDecision,
  ToolLedgerDecisionEvent,
  ToolLedgerErrorDetails,
  ToolLedgerHeartbeatRequest,
  ToolLedgerOptions,
  ToolLedgerPolicyInput,
  ToolLedgerStore
} from './ledger.ts'

export {
  defaultToolPlanMaxArgsBytes,
  defaultToolPlanMaxCalls,
  makeInMemoryToolPlanStore,
  maxToolPlanPreviewKeys,
  StagedCall,
  stagedCallDigest,
  ToolPlan,
  ToolPlanClaimResult,
  toolPlanDigest,
  toolPlanIntegrityProblem,
  ToolPlanPreviewError,
  ToolPlanReviewParams,
  ToolPlanReviewResponse,
  ToolPlanCallCounts,
  ToolPlanCallOutcome,
  ToolPlanCallStatus,
  toolPlanKeyPages,
  ToolPlanOutcome,
  toolPlanPrecheckConcurrency,
  ToolPlanPreview,
  ToolPlanPreviewPage,
  ToolPlanStageError,
  ToolPlanStageErrorReason,
  ToolPlanStoreError
} from './plan.ts'

export type {
  InMemoryToolPlanStore,
  ResolvedToolPlans,
  StagedCallReceipt,
  StoredToolPlan,
  ToolPlanApplyResult,
  ToolPlanBeforeCall,
  ToolPlanBuilder,
  ToolPlanFailurePolicy,
  ToolPlanOptions,
  ToolPlanRuntime,
  ToolPlanStaging,
  ToolPlanStore,
  ToolStaging,
  ToolStagingHandlers
} from './plan.ts'

export { StagedToolPlanRef, stagedToolPlanNotice } from './plan-notice.ts'

export {
  makePlanReviewTool,
  previewStoredToolPlan,
  previewToolPlan,
  toolPlanReviewActionId,
  toolPlanReviewRenderer,
  toolPlanReviewToolName
} from './plan-review.ts'

export type { MakePlanReviewToolOptions } from './plan-review.ts'

export {
  InputPauseResolution,
  inputReviewActionId,
  InputReviewOutcome,
  InputReviewParams,
  InputReviewPauseOutcome,
  InputReviewPauseStatus,
  inputReviewRenderer,
  InputReviewResponse,
  inputReviewResult,
  inputReviewToolName,
  makeInputReviewTool
} from './input-review.ts'

export { maxInputReviewPauses } from '@yolk-sdk/agent/protocol'

export type {
  InputPause,
  InputPauseEntry,
  InputReviewHost,
  MakeInputReviewToolOptions
} from './input-review.ts'

export { withToolArgumentsErrorHint } from '../protocol/tool-argument-hints.ts'

export { makeInputTool, makeInputToolDef, makeInputToolModule } from './input.ts'

export type { MakeInputToolOptions, InputToolModule } from './input.ts'

export { makeInteractionTool, makeInteractionToolModule } from './interaction.ts'

export type {
  InteractionActionDefinition,
  InteractionActionExecute,
  InteractionActionResult,
  InteractionActionValidate,
  InteractionToolModule,
  MakeInteractionToolOptions
} from './interaction.ts'

export {
  makeQuestionToolDef,
  makeQuestionToolModule,
  makeQuestionToolRegistration,
  questionToolName
} from './question.ts'

export {
  formatSubagentResult,
  makeNonRecursiveSubagentToolModule,
  makeSubagentToolResult,
  makeSubagentAcceptedToolResult,
  makeSubagentToolDef,
  makeSubagentToolModule,
  makeSubagentToolRegistration,
  subagentResultFromEvents,
  subagentResultText,
  subagentToolName,
  subagentUsageFromToolResult,
  subagentToolTurnId
} from './subagent.ts'

export type {
  ResolvedInputTool,
  ResolvedInteractionTool,
  ResolvedToolSet,
  SchemaToolExecutionInput,
  InteractionActionHandler,
  InteractionToolRegistration,
  MakeContentToolOptions,
  MakeToolResultToolOptions,
  MakeTypedToolOptions,
  ModelVisibleToolErrorInput,
  ModelVisibleToolErrorStructuredContent,
  NestedTool,
  NestedToolDescriber,
  NestedToolInstructor,
  NestedToolExecutor,
  NestedToolStagingDescription,
  PrecomputedToolJsonSchemas,
  ToolJsonSchemaSource,
  ToolChangePreviewHandler,
  ToolExecutionInput,
  ToolContent,
  ToolMetadata,
  ToolModule,
  ToolOutput,
  ToolRegistration
} from './registry.ts'

export type { ToolExecutionOptions } from './registry.ts'

export {
  defaultToolSearchLimit,
  makeToolSearchTool,
  maxToolSearchLimit,
  rankToolSearchDocuments,
  toolSearchTokens,
  type ToolSearchDocument
} from './tool-search.ts'

export type { QuestionExecutionInput, QuestionToolOptions } from './question.ts'

export type {
  SubagentExecutionInput,
  SubagentModelDefinition,
  SubagentReasoningEffortDefinition,
  SubagentRuntimeSelectionOptions,
  SubagentContext,
  SubagentDefinition,
  SubagentTurnError,
  SubagentTurnResult,
  SubagentTurnStatus,
  SubagentToolOptions,
  SubagentToolParams,
  SubagentToolResultInput
} from './subagent.ts'
