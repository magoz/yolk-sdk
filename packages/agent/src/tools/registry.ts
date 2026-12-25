import {
  Array as Arr,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  Result,
  SchemaRepresentation,
  type JsonSchema
} from 'effect'
import * as Schema from 'effect/Schema'
import * as SchemaAST from 'effect/SchemaAST'
import {
  ToolError,
  ToolExecutor,
  type TurnInstruction,
  type ToolExecutionOptions
} from '@yolk-sdk/agent/loop'
import {
  isCodeModeCallable,
  isCodeModeFailClosed,
  isDeferredTool,
  toolSearchToolName,
  decodeBackgroundToolInput,
  isToolStageable,
  isToolJsonSchemaObject,
  makeErrorToolResult,
  makeInteractionToolResult,
  ToolCall as ToolCallSchema,
  ToolChangePreviewError,
  ToolDef,
  ToolJsonSchema,
  ToolJsonSchemaObject,
  InteractionReceipt,
  InteractionValidationError,
  interactionRequestId,
  sameInteractionBinding,
  containsToolFile,
  ToolFileCapture,
  toolOutputDecoder,
  validInteractionReceipt,
  type InputToolHandler,
  type InteractionBusinessOutcome,
  type InteractionCallValidator,
  type InteractionHostError,
  type InteractionRef,
  type InteractionHost,
  type InteractionOutcome,
  type InteractionPreflight,
  type InteractionResponseValidator,
  type ToolApprovalPolicy,
  type ToolApprovalPreviewer,
  type ToolCall,
  type ToolChangePreview,
  ToolResult,
  typedToolResult,
  type Content,
  type ToolExposure,
  type ToolOutputDecoder,
  type ToolOutputRender,
  type ToolOutputSchema
} from '@yolk-sdk/agent/protocol'
import { questionToolName, subagentToolName } from '../protocol/tool.ts'
import { withToolArgumentsErrorHint } from '../protocol/tool-argument-hints.ts'
import { containerArgumentHint } from '../protocol/tool-argument-walk.ts'
import {
  decodeToolArguments,
  isEmptyStructSchema,
  omitNullOptionalToolArguments,
  omitNullOptionalToolCallArguments
} from './arguments.ts'
import {
  markOmittedNulls,
  omittedNullAnnotationKey,
  withOmittedNullMarkerDefinitions,
  withOmittedNullMarkers
} from './omitted-null.ts'
import {
  backgroundToolDef,
  executeBackgroundTool,
  unsupportedBackgroundSchema,
  type BackgroundToolHost
} from './background.ts'
import {
  resolveToolChangePreviewOptions,
  runToolChangePreview,
  type ToolChangePreviewOptions
} from './change-preview.ts'
import {
  executeLedgered,
  resolveToolLedgerOptions,
  toolIdempotencyKey,
  type ToolLedgerAbandonedInput,
  type ToolLedgerOptions,
  type ToolLedgerPolicyInput,
  type ToolLedgerPolicyInputFields
} from './ledger.ts'
import {
  defaultToolPlanMaxArgsBytes,
  defaultToolPlanMaxCalls,
  type ResolvedToolPlans,
  type ToolPlanOptions,
  type ToolPlanRuntime,
  type ToolPlanStaging,
  type ToolStaging,
  type ToolStagingHandlers
} from './plan.ts'
import {
  makeToolPlanRuntime,
  makeToolPlanStaging,
  positiveInteger,
  previewStoredToolPlanWith,
  previewToolPlanWith,
  savedToolPlanRef,
  type ToolPlanResolution
} from './plan-runtime.ts'
import { makeToolSearchTool } from './tool-search.ts'
import {
  captureToolResultFiles,
  makeToolFileCapture,
  type ToolFileCaptureOptions
} from './files.ts'

export const ToolAccess = Schema.Literals(['read', 'write', 'destructive'])

export type ToolAccess = typeof ToolAccess.Type

export class ToolRegistryError extends Schema.TaggedError<ToolRegistryError>()(
  'ToolRegistryError',
  {
    message: Schema.String,
    cause: Schema.Literals([
      'duplicate_tool',
      'background_validation_required',
      'background_definition_already_active',
      'background_unsupported_tool',
      'background_unsupported_schema',
      'input_unsupported_policy',
      'input_validation_required',
      'interaction_unsupported_policy',
      'interaction_validation_required',
      'codemode_unsupported_tool',
      'invalid_tool_exposure',
      'staging_unsupported_policy',
      'staging_validation_required',
      'output_validation_required',
      'plan_review_duplicate',
      'change_preview_unsupported_policy',
      'deferred_unsupported_tool',
      'duplicate_instruction'
    ])
  }
) {}

export const ModelVisibleToolErrorReason = Schema.Literals([
  'validation',
  'invalid_input',
  'permission',
  'denied',
  'not_found',
  'unavailable',
  'timeout'
])

export type ModelVisibleToolErrorReason = typeof ModelVisibleToolErrorReason.Type

/**
 * A recoverable failure the model sees. `code` is an optional machine-readable code of the tool's
 * own (for example `not_found` from a provider): code mode scripts get it as the rejected `Error`'s
 * `code` (ADR 0013).
 */
export class ModelVisibleToolError extends Schema.TaggedError<ModelVisibleToolError>()(
  'ModelVisibleToolError',
  {
    tool: Schema.String,
    message: Schema.String,
    reason: ModelVisibleToolErrorReason,
    code: Schema.optional(Schema.String),
    details: Schema.optional(Schema.Unknown)
  }
) {}

export const ModelVisibleToolErrorStructuredContentSchema = Schema.Struct({
  type: Schema.Literal('model_visible_tool_error'),
  tool: Schema.String,
  reason: ModelVisibleToolErrorReason,
  message: Schema.String,
  code: Schema.optional(Schema.String),
  details: Schema.optional(Schema.Unknown)
})

export type ModelVisibleToolErrorStructuredContent =
  typeof ModelVisibleToolErrorStructuredContentSchema.Type

export type ModelVisibleToolErrorInput = {
  readonly tool: string
  readonly message: string
  readonly reason: ModelVisibleToolErrorReason
  readonly code?: string
  readonly details?: unknown
}

export const modelVisibleToolError = (input: ModelVisibleToolErrorInput) =>
  new ModelVisibleToolError(input)

type ModelVisibleToolErrorStructuredContentFields = {
  type: 'model_visible_tool_error'
  tool: ModelVisibleToolError['tool']
  reason: ModelVisibleToolError['reason']
  message: ModelVisibleToolError['message']
  code?: string
  details?: ModelVisibleToolError['details']
}

export const modelVisibleToolErrorStructuredContent = (
  error: ModelVisibleToolError
): ModelVisibleToolErrorStructuredContent => {
  const fields: ModelVisibleToolErrorStructuredContentFields = {
    type: 'model_visible_tool_error',
    tool: error.tool,
    reason: error.reason,
    message: error.message
  }

  if (error.code !== undefined) {
    fields.code = error.code
  }

  if (error.details !== undefined) {
    fields.details = error.details
  }

  return fields
}

export const modelVisibleToolErrorResult = (call: ToolCall, error: ModelVisibleToolError) =>
  makeErrorToolResult({
    toolCallId: call.id,
    content: error.message,
    structuredContent: modelVisibleToolErrorStructuredContent(error)
  })

/** One tool scripts may call, with its module id as the grouping/search namespace. */
export type NestedTool = {
  readonly def: ToolDef
  readonly moduleId: string
  /** The module's `ToolModule.description`, when set. */
  readonly moduleDescription?: string
  /** Set when the registration calls a model when it runs (`ToolRegistration.invokesModel`). */
  readonly invokesModel?: true
  /** The parameter a caller may stream beside the call (`ToolRegistration.streamedArgument`). */
  readonly streamedArgument?: string
}

/** Nested tool access for registrations with `nestedToolAccess: true` (for example a code mode
 * tool), or for host-run scripts (`ResolvedToolSet.nestedExecutor`). Scoped to the same
 * `resolveTools` resolution and host context.
 */
export type NestedToolExecutor = {
  /** Code-mode-callable tools (`callableBy` all or codemode, outside the fail-closed set),
   * excluding every registration with nested tool access (no recursion).
   */
  readonly tools: ReadonlyArray<NestedTool>
  /** Runs through the same path as `ResolvedToolSet.execute` (parameter validation, resolved
   * enablement, registration-level host wrappers, and the tool ledger when one is configured).
   * Unknown, disabled, and non-callable tools and tool failures become model-visible error
   * results; it never fails. The caller assigns call ids `<parentToolCallId>/<seq>`: they are the
   * nested calls' ledger keys (with the parent call id as `parentKey`). Decorators applied outside
   * `ResolvedToolSet.execute` (for example a wrapped ToolExecutor) do not see nested calls.
   */
  readonly execute: (call: ToolCall) => Effect.Effect<ToolResult>
  /** A nested call's effective access (`toolCallAccess`): `read` for a read-only call of a
   * non-`read` tool. `undefined` for tools `execute` would refuse (unknown or not code mode
   * callable). Never fails; callers record it (code mode's `NestedToolCallRecord.access`).
   */
  readonly access: (call: ToolCall) => Effect.Effect<ToolAccess | undefined>
  /** Staged tool plans (ADR 0005), bound to this call: present only when the resolution has
   * `plans`, an `interactionHost`, and one plan review registration.
   */
  readonly staging?: ToolPlanStaging
}

/** What a nested-access description sees of staging: the stageable tools and the review tool. */
export type NestedToolStagingDescription = {
  readonly tools: ReadonlyArray<NestedTool>
  readonly reviewToolName: string
}

type NestedToolFields = {
  def: ToolDef
  moduleId: string
  moduleDescription?: string
  invokesModel?: true
  streamedArgument?: string
}

type NestedToolExecutorFields = {
  tools: NestedToolExecutor['tools']
  execute: NestedToolExecutor['execute']
  access: NestedToolExecutor['access']
  staging?: ToolPlanStaging
}

/** Computes a nested-access registration's resolved description from the tools its scripts can
 * call (for example a code mode catalog). Honored by `resolveTools` only for registrations with
 * `nestedToolAccess: true`; the static `def.description` stays the fallback elsewhere. `staging`
 * is present when the resolution offers staged tool plans.
 */
export type NestedToolDescriber = (input: {
  readonly tools: ReadonlyArray<NestedTool>
  readonly staging?: NestedToolStagingDescription
}) => string

/**
 * Computes a nested-access registration's host instruction (ADR 0007) from the tools its scripts
 * can call, for example the code mode catalog delivered as an instruction message instead of in
 * the description. Honored only with `nestedToolAccess: true`; collected in
 * `ResolvedToolSet.instructions`, which hosts pass to `TurnConfig.instructions`.
 */
export type NestedToolInstructor = (input: {
  readonly tools: ReadonlyArray<NestedTool>
  readonly staging?: NestedToolStagingDescription
}) => TurnInstruction | undefined

export type ToolExecutionInput<Context> = {
  readonly call: ToolCall
  readonly context: Context
  /** Present only for registrations with `nestedToolAccess: true`. Wrappers must forward it. */
  readonly nested?: NestedToolExecutor
  /** Present when `resolveTools` has a tool ledger: the ledger scope plus the call's ledger key
   * (`call.id`, or `<parentCallId>/<seq>` for nested calls), stable across re-executions. Pass it
   * to external APIs that deduplicate writes. Wrappers must forward it.
   */
  readonly idempotencyKey?: string
}

type ToolExecutionInputFields<Context> = {
  call: ToolCall
  context: Context
  nested?: NestedToolExecutor
  idempotencyKey?: string
}

export type SchemaToolExecutionInput<Context, Params> = ToolExecutionInput<Context> & {
  readonly params: Params
}

/**
 * A tool's change preview (ADR 0006): what one call would change, as a `ToolChangePreview`, over
 * the call (arguments normalized like every handler's) and a fresh host context. Side-effect
 * free. Only on approval-gated tools: it previews direct approval requests
 * (`ResolvedToolSet.approvalPreviews`) and, for stageable tools, staged plan reviews
 * (`previewToolPlan`). A failure never blocks the approval or review; hosts show the arguments.
 */
export type ToolChangePreviewHandler<Context> = (input: {
  readonly call: ToolCall
  readonly context: Context
}) => Effect.Effect<ToolChangePreview, ToolError>

export type ToolRegistration<Context> = {
  /** Required for raw background registrations; must validate without business effects. */
  readonly validate?: (call: ToolCall) => Effect.Effect<void, ToolError>
  readonly def: ToolDef
  readonly access: ToolAccess
  readonly approval?: ToolApprovalPolicy | undefined
  readonly background?: boolean
  /**
   * The tool calls a model when it runs (a language model, a classifier, a child agent turn), so a
   * call costs model usage whatever its `access`. A trait for host policy, never model-visible:
   * `resolveTools` copies it to `ToolMetadata.invokesModel` and `NestedTool.invokesModel`, and
   * gates such as code mode's `readOnlyNestedCallGate` refuse these calls unless the host admits
   * them.
   */
  readonly invokesModel?: boolean
  /**
   * A string parameter a caller may send as a stream beside the call instead of in its params:
   * code mode's Dynamic Worker executor sends a script's long value of it so (ADR 0022). Its params
   * then hold `streamedToolArgumentPlaceholder(size)` there, which validation, the tool ledger and
   * every record of the call see, and the tool reads the bytes with `toolStreamedArgument`. Never
   * model-visible; `resolveTools` copies it to `NestedTool.streamedArgument`. Only the placeholder
   * is validated, so the parameter's schema must be a plain string (no length, pattern or other
   * check, no transformation) in a struct without checks of its own: `makeTool` throws otherwise,
   * and a tool that needs more checks the bytes as it reads them.
   */
  readonly streamedArgument?: string
  /** Receive a `nested` executor over the other code-mode-callable tools of the resolution. */
  readonly nestedToolAccess?: boolean
  /** With `nestedToolAccess: true`, the resolved definition's description is computed from the
   * nested tools of the resolution instead of `def.description`.
   */
  readonly describe?: NestedToolDescriber
  /** With `nestedToolAccess: true`, a host instruction computed from the nested tools. */
  readonly instruct?: NestedToolInstructor
  readonly isEnabled?: ((context: Context) => Effect.Effect<boolean, ToolRegistryError>) | undefined
  readonly execute: (input: ToolExecutionInput<Context>) => Effect.Effect<ToolResult, ToolError>
  /** Checks the `structuredContent` of successful results against `def.outputSchema` (ADR 0013).
   * Required whenever `def.outputSchema` is set (`resolveTools` fails `output_validation_required`
   * otherwise): `resolveTools` runs it on every result of the registration (direct, nested and
   * applied plan calls) and passes on the checked value; a value that does not match is dropped
   * (logged without the value), so code mode rejects the call while the model still sees the
   * content. For interaction tools it checks the action's own value (`structuredContent.result` of
   * a completed outcome) before the receipt is settled. `makeTool` builds it from `output`
   * (`toolOutputDecoder`); raw registrations and adapters supply their own (MCP:
   * `mcpToolOutputDecoder`).
   */
  readonly decodeOutput?: ToolOutputDecoder
  /** Present only on schema-backed input registrations; owns user-payload validation. */
  readonly input?: InputToolHandler
  /** Present only on action-backed interaction registrations; owns values validation
   * and the selected server action handlers. Never combined with approval/background.
   */
  readonly interaction?: InteractionToolRegistration<Context>
  /** Present only on stageable registrations (`def.staging`): an optional precheck hook over a
   * staged call (ADR 0005). Previews come from `changePreview`.
   */
  readonly staging?: ToolStagingHandlers<Context>
  /** Change preview of one call, for approval requests and plan reviews; requires `def.approval`
   * (`change_preview_unsupported_policy` otherwise). See `ToolChangePreviewHandler`.
   */
  readonly changePreview?: ToolChangePreviewHandler<Context>
  /** Present only on plan review registrations (`makePlanReviewTool`): builds the interaction
   * handlers from the plan capabilities `resolveTools` binds (plan store, interaction host, and
   * the privileged plan executor). Without `plans` and an `interactionHost`, the tool is
   * unavailable.
   */
  readonly planReview?: (runtime: ToolPlanRuntime<Context>) => InteractionToolRegistration<Context>
  /** Result of a ledgered call found abandoned (claimed earlier, lease expired, no result),
   * instead of the default "may already have been applied" error. Receives the call's nested
   * ledger entries. The call is never executed again either way.
   */
  readonly abandonedResult?: (input: ToolLedgerAbandonedInput) => ToolResult
  /** For a tool whose `access` is not `read` but that also has read-only calls (for example one
   * tool with list and update operations): whether this call only reads, so re-running it is
   * safe. The call's effective access is then `read`: `defaultToolLedgerPolicy` does not ledger it
   * and code mode records it as `read`. Sees the call as the handler would (strict-mode `null`s on
   * optional properties omitted, arguments not yet validated); must be pure and deterministic, must
   * not fail, and answers `false` when unsure. Applied plan calls and background activations (an
   * execution envelope, not the tool's arguments) keep the registration's access. `makeTool`
   * builds it from its typed `isReadCall` and answers `true` for arguments that do not decode,
   * because its own `execute` then runs nothing: a host that replaces a `makeTool` registration's
   * `execute` (for example to repair arguments) must replace or drop its `isReadCall` too.
   */
  readonly isReadCall?: (call: ToolCall) => Effect.Effect<boolean>
}

/** Server-owned per-action handlers for one interaction registration. `validate`
 * is side-effect-free and runs before acceptance; `execute` runs the chosen
 * handler on accepted values behind the ToolExecutor with an explicit
 * interaction reference. Hosts own auth, scope, policy, and idempotency.
 */
export type InteractionActionHandler<Context> = {
  readonly label: string
  readonly description?: string | undefined
  readonly validate?: (input: {
    readonly data: unknown
    readonly context: Context
    /** The interaction call (normalized arguments) the response answers. */
    readonly call: ToolCall
  }) => Effect.Effect<void, Schema.SchemaError | InteractionValidationError | InteractionHostError>
  readonly execute: (input: {
    readonly data: unknown
    readonly context: Context
    readonly submissionId: string
    readonly call: ToolCall
  }) => Effect.Effect<InteractionActionResult, ToolError | ModelVisibleToolError>
}

export type InteractionActionResult = {
  readonly outcome: InteractionBusinessOutcome
  readonly content: ToolResult['content']
  readonly structuredContent?: unknown
}

export type InteractionToolRegistration<Context> = {
  /** Validate model-supplied context before opening a request or accepting a response. An
   * `InteractionHostError` means storage the validator reads is unavailable (see
   * `InteractionCallValidator`), never that the call is invalid.
   */
  readonly validateCall: InteractionCallValidator
  readonly validateResponse: InteractionResponseValidator
  /** Server-defined named actions keyed by action id. */
  readonly actions: Readonly<Record<string, InteractionActionHandler<Context>>>
  /**
   * Describes an accepted action that started and has no recorded receipt outcome, instead of the
   * generic notice; nothing runs again. `phase` is `replay` when another execution (a redelivered
   * step, a concurrent duplicate) finds the receipt started, possibly while the first one is still
   * running, and `seal` when the executing action itself ended without an outcome (a defect or
   * interruption) and the receipt is being sealed. Only in `replay` may the registration report a
   * final `outcome` it can prove from its own durable record (for example a ledger entry the action
   * completed); otherwise the result is `unknown`. Seal descriptions are bounded to 3 s.
   */
  readonly unknownOutcome?: (input: {
    readonly call: ToolCall
    readonly submissionId: string
    readonly phase: 'replay' | 'seal'
  }) => Effect.Effect<{
    readonly outcome?: InteractionBusinessOutcome
    readonly content: ToolResult['content']
    readonly structuredContent?: unknown
  }>
}

export type { ToolExecutionOptions } from '@yolk-sdk/agent/loop'

/** Preflight-safe view of one resolved interaction tool: original validators
 * plus the server-defined action ids. Handlers stay server-side in the
 * executor closure; the loop never executes actions directly.
 */
export type ResolvedInteractionTool = InteractionPreflight & {
  readonly def: ToolDef
}

export type ResolvedInputTool = InputToolHandler & {
  readonly def: ToolDef
}

type ToolParamsSchema = Schema.Schema<unknown> & { readonly DecodingServices: never }

export const EmptyToolParams = Schema.Record(Schema.String, Schema.Never)

/**
 * A tool's JSON Schemas as a host generated them at build (`precomputeToolJsonSchemas`): each the
 * JSON text of `toolJsonSchemaFromSchema` of the tool's schema (`output` only for a tool with one).
 */
export type PrecomputedToolJsonSchemas = {
  readonly parameters: string
  readonly output?: string
}

type MakeToolBaseOptions<Context, ParamsSchema extends ToolParamsSchema> = {
  readonly name: string
  readonly description: string
  readonly parameters: ParamsSchema
  readonly access: ToolAccess
  readonly approval?: ToolApprovalPolicy | undefined
  readonly background?: boolean
  /** Host-mark the tool stageable into reviewed plans (ADR 0005; sets `def.staging`). Requires
   * `approval`. Pass a selection `precheck`, or `true` for none.
   */
  readonly staging?: true | ToolStaging<Context, ParamsSchema['Type']>
  /** What one call would change, over the decoded arguments (ADR 0006): shown on approval
   * requests and staged plan reviews. Requires `approval`; side-effect free. Arguments that no
   * longer decode report a preview error without calling it.
   */
  readonly changePreview?: (input: {
    readonly params: ParamsSchema['Type']
    readonly call: ToolCall
    readonly context: Context
  }) => Effect.Effect<ToolChangePreview, ToolError>
  /** Receive a `nested` executor over the other code-mode-callable tools of the resolution. */
  readonly nestedToolAccess?: boolean
  /** With `nestedToolAccess: true`, compute the resolved description from the nested tools. */
  readonly describe?: NestedToolDescriber
  /** With `nestedToolAccess: true`, a host instruction computed from the nested tools. */
  readonly instruct?: NestedToolInstructor
  /** See `ToolRegistration.abandonedResult`. */
  readonly abandonedResult?: (input: ToolLedgerAbandonedInput) => ToolResult
  /** For a non-`read` tool, whether a call only reads (see `ToolRegistration.isReadCall`), over
   * the decoded arguments. A call whose arguments do not decode is a read: it runs nothing, and
   * `execute` answers the validation error.
   */
  readonly isReadCall?: (params: ParamsSchema['Type']) => boolean
  /** See `ToolRegistration.invokesModel`. */
  readonly invokesModel?: boolean
  /** See `ToolRegistration.streamedArgument`: a string parameter of the tool. */
  readonly streamedArgument?: StringParameterName<ParamsSchema['Type']>
  readonly isEnabled?: ((context: Context) => Effect.Effect<boolean, ToolRegistryError>) | undefined
  readonly invalidParamsMessage?: (error: Schema.SchemaError) => string
  /**
   * The tool's JSON Schemas as texts a host generated at build (`precomputeToolJsonSchemas`):
   * when set, `makeTool` parses them for `def.parameters` (and `def.outputSchema`, with `output`)
   * instead of lowering the Effect schemas (`Schema.toCodecJson`, `toJsonSchemaDocument`), which
   * was a large share of a cold isolate's registry build; `ToolDef.make` checks each as it checks
   * a lowered one. `parameters` and `output` stay what calls decode and results check against, so
   * each text must be what `precomputeToolJsonSchemas` gives for the same schemas: the host's test
   * keeps it so, since a stale one is advertised as given. A text that is not a tool JSON Schema,
   * or an `output` text for a tool without `output`, throws, as a `ToolFile` in `parameters` does.
   */
  readonly precomputedJsonSchemas?: PrecomputedToolJsonSchemas | undefined
} & ToolExposure

/**
 * A streamed parameter is validated as its placeholder only (`streamedToolArgumentPlaceholder`),
 * never as the bytes that stream: its schema must say no more than "string" (no checks such as a
 * length, pattern or non-empty, no transformation, no literal or union), and the parameters
 * schema must be a struct with no checks or transformation of its own, which would see the
 * placeholder too. Anything else would look validated and never be: a tool bug, thrown when the
 * tool is made. A brand adds no runtime check in Effect's schemas, so it cannot be refused here
 * and validates nothing either way.
 */
const assertStreamableParameter = (tool: string, parameters: Schema.Top, field: string) => {
  const ast = parameters.ast

  const property = SchemaAST.isObjects(ast)
    ? ast.propertySignatures.find(signature => signature.name === field)
    : undefined

  const plainStruct =
    SchemaAST.isObjects(ast) && ast.checks === undefined && ast.encoding === undefined

  const plainString =
    property !== undefined &&
    SchemaAST.isString(property.type) &&
    property.type.checks === undefined &&
    property.type.encoding === undefined

  if (!plainStruct || !plainString) {
    throw new Error(
      `Tool ${tool} streams its parameter ${field}: its schema must be a plain string in a struct without checks of its own, since only the placeholder is validated (ADR 0022).`
    )
  }
}

/** The names of a parameters type's string-valued properties. */
type StringParameterName<Params> = Params extends object
  ? { [Key in keyof Params]-?: Params[Key] extends string ? Key : never }[keyof Params] & string
  : never

type MakeToolExecute<Context, ParamsSchema extends ToolParamsSchema, A> = (
  input: SchemaToolExecutionInput<Context, ParamsSchema['Type']>
) => Effect.Effect<A, ToolError | ModelVisibleToolError>

/** What a typed tool's `execute` succeeds with (ADR 0013): its output value. */
export type ToolOutput<A> = {
  readonly output: A
}

/**
 * What an untyped tool's `execute` succeeds with (ADR 0013): content only, text and optionally
 * file parts (`filePartFromBytes`) that tool resolution captures. No structured value: declare
 * `output` for one.
 */
export type ToolContent = {
  readonly content: Content
  readonly output?: never
  readonly structuredContent?: never
  readonly toolCallId?: never
}

/**
 * A typed tool (ADR 0013): `execute` returns `{ output }`, which Yolk encodes with
 * `Schema.toCodecJson(output)` (file fields captured first) into `structuredContent`, the value
 * code mode scripts receive. A value that does not encode fails the call with a value-free
 * `execution` `ToolError`. The model sees `render(value, files)`, by default the compact JSON of
 * the encoding with file fields lowered to their labels, followed by the files it views.
 */
export type MakeTypedToolOptions<
  Context,
  ParamsSchema extends ToolParamsSchema,
  OutputSchema extends ToolOutputSchema
> = MakeToolBaseOptions<Context, ParamsSchema> & {
  readonly output: OutputSchema
  readonly render?: ToolOutputRender<OutputSchema['Type']>
  readonly execute: MakeToolExecute<Context, ParamsSchema, ToolOutput<OutputSchema['Type']>>
}

/** An untyped tool (ADR 0013): `execute` returns content only; scripts receive its text. */
export type MakeContentToolOptions<
  Context,
  ParamsSchema extends ToolParamsSchema
> = MakeToolBaseOptions<Context, ParamsSchema> & {
  readonly output?: never
  readonly render?: never
  readonly execute: MakeToolExecute<Context, ParamsSchema, ToolContent>
}

/**
 * @deprecated Return `{ output }` with an `output` schema, or `{ content }` without one (ADR
 * 0013). A raw `ToolResult` still works in this release: with `output`, `resolveTools` checks a
 * successful result's `structuredContent` against the schema's JSON encoding (excess properties
 * rejected) and passes on the checked value; one that does not match is dropped (logged), so
 * scripts reject the call instead of reading an invalid value.
 */
export type MakeToolResultToolOptions<
  Context,
  ParamsSchema extends ToolParamsSchema
> = MakeToolBaseOptions<Context, ParamsSchema> & {
  /** Schema of `ToolResult.structuredContent`, lowered into `ToolDef.outputSchema`. */
  readonly output?: ToolOutputSchema | undefined
  readonly render?: never
  readonly execute: MakeToolExecute<Context, ParamsSchema, ToolResult>
}

/**
 * The options of any `makeTool` form: the type of its implementation, not an overload. Not
 * exported from `@yolk-sdk/agent/tools`: pass one of `MakeTypedToolOptions`,
 * `MakeContentToolOptions` or `MakeToolResultToolOptions`, which the overloads accept.
 */
export type MakeToolOptions<
  Context,
  ParamsSchema extends ToolParamsSchema,
  OutputSchema extends ToolOutputSchema = ToolOutputSchema
> =
  | MakeTypedToolOptions<Context, ParamsSchema, OutputSchema>
  | MakeContentToolOptions<Context, ParamsSchema>
  | MakeToolResultToolOptions<Context, ParamsSchema>

export type ToolModule<Context> = {
  readonly id: string
  /** What the module's tools are for; nested-access registrations (for example code mode) show it
   * with the namespace and index it for tool search.
   */
  readonly description?: string
  readonly tools: ReadonlyArray<ToolRegistration<Context>>
}

export type ToolMetadata = {
  readonly moduleId: string
  readonly name: string
  readonly access: ToolAccess
  /** Set when the registration calls a model when it runs (`ToolRegistration.invokesModel`). */
  readonly invokesModel?: true
}

type ResolvedRegistration<Context> = {
  readonly moduleId: string
  readonly moduleDescription: string | undefined
  readonly tool: ToolRegistration<Context>
}

export type ResolvedToolSet = {
  readonly tools: ReadonlyArray<ToolDef>
  readonly metadata: ReadonlyArray<ToolMetadata>
  readonly execute: (
    call: ToolCall,
    options?: ToolExecutionOptions
  ) => Effect.Effect<ToolResult, ToolError>
  /** Server-side input validators by tool name. Hosts pass these explicitly to loop configs.
   * Direct execute never completes input tools; they resolve only through HITL resume.
   */
  readonly inputs: Readonly<Record<string, ResolvedInputTool>>
  /** Preflight-safe interaction views by tool name. Hosts pass these explicitly to loop
   * configs. Selected actions execute only through `execute` with an explicit
   * interaction binding admitted through the host receipt port.
   */
  readonly interactions: Readonly<Record<string, ResolvedInteractionTool>>
  readonly interactionHost?: InteractionHost | undefined
  /** Staged tool plans of this resolution (ADR 0005), when staging is available. */
  readonly plans?: ResolvedToolPlans
  /** Change previewers of approval-gated tools with a `changePreview` hook, by tool name
   * (ADR 0006). Hosts pass these to loop/runtime configs so approval requests carry a preview.
   */
  readonly approvalPreviews: Readonly<Record<string, ToolApprovalPreviewer>>
  /** Host instructions of nested-access registrations (ADR 0007), in resolution order. Hosts pass
   * these to `TurnConfig.instructions` for model steps.
   */
  readonly instructions: ReadonlyArray<TurnInstruction>
  /**
   * Nested tool access outside any tool call, for scripts a host runs itself (for example
   * `runCodeModeScript` from `@yolk-sdk/codemode` on a schedule): the same tools, dispatch path,
   * host context and ledger as a nested-access registration's `nested`. `parentCallId` stands in
   * for the parent tool call: callers assign nested call ids `<parentCallId>/<seq>`, the ledger's
   * nested keys under parent key `parentCallId`, so pick an id unique within the ledger scope
   * (for example a delivery id). Never offers staging (a staged plan needs a model to review it).
   */
  readonly nestedExecutor: (input: { readonly parentCallId: string }) => NestedToolExecutor
}

const enabled = <Context>(tool: ToolRegistration<Context>, context: Context) =>
  tool.isEnabled === undefined ? Effect.succeed(true) : tool.isEnabled(context)

const resolveModuleTools = <Context>(toolModule: ToolModule<Context>, context: Context) =>
  Effect.forEach(toolModule.tools, tool =>
    enabled(tool, context).pipe(
      Effect.map(isToolEnabled =>
        isToolEnabled
          ? Option.some({
              moduleId: toolModule.id,
              moduleDescription: toolModule.description,
              tool
            })
          : Option.none()
      )
    )
  ).pipe(Effect.map(Arr.getSomes))

const duplicateToolError = (name: string) =>
  new ToolRegistryError({
    cause: 'duplicate_tool',
    message: `Duplicate tool registered: ${name}`
  })

const missingToolError = (name: string) =>
  new ToolError({
    tool: name,
    message: `Tool is not configured: ${name}`,
    cause: 'not_found'
  })

const jsonField = (input: Schema.JsonObject, key: string): Schema.Json | undefined =>
  Object.hasOwn(input, key) ? input[key] : undefined

const isJsonObject = (input: Schema.Json | undefined): input is Schema.JsonObject =>
  Predicate.isObject(input)

const jsonObject = (input: Schema.Json | undefined): Schema.JsonObject | undefined =>
  isJsonObject(input) ? input : undefined

type ToolJsonSchemaDocument = JsonSchema.Document<'draft-2020-12'>

const requireToolJsonSchema = (
  input: ToolJsonSchemaDocument['schema']
): typeof ToolJsonSchema.Type => {
  const result = Schema.decodeUnknownResult(ToolJsonSchema)(input)

  if (Result.isSuccess(result)) {
    return result.success
  }

  throw new Error(new Schema.SchemaError(result.failure.issue).message, {
    cause: result.failure.issue
  })
}

const requireToolJsonSchemaObject = (
  input: ToolJsonSchemaDocument['definitions']
): typeof ToolJsonSchemaObject.Type => {
  const result = Schema.decodeUnknownResult(ToolJsonSchemaObject)(input)

  if (Result.isSuccess(result)) {
    return result.success
  }

  throw new Error(new Schema.SchemaError(result.failure.issue).message, {
    cause: result.failure.issue
  })
}

const localDefinitionName = (ref: string) => {
  const prefix = '#/$defs/'

  return ref.startsWith(prefix) ? ref.slice(prefix.length) : undefined
}

const hasJsonSchemaType = (input: Schema.Json, type: string) => {
  const schema = jsonObject(input)

  return schema !== undefined && jsonField(schema, 'type') === type
}

const isEmptyRecordJsonSchema = (schema: typeof ToolJsonSchema.Type) =>
  isToolJsonSchemaObject(schema) &&
  hasJsonSchemaType(schema, 'object') &&
  jsonField(schema, 'additionalProperties') === false &&
  jsonField(schema, 'properties') === undefined &&
  jsonField(schema, 'required') === undefined

const emptyObjectJsonSchema: typeof ToolJsonSchemaObject.Type = {
  type: 'object',
  properties: {},
  required: [],
  additionalProperties: false
}

// Strict OpenAI-compatible upstreams reject union roots without an explicit
// object type. Stamp only typeless combinators whose members are all objects
// (local $refs resolved): every other root keeps its prior shape, so
// primitive, unknown, and already-typed schemas are untouched, and call
// validation still decodes through the original Effect Schema's JSON codec.
const isObjectCombinatorMember = (
  member: Schema.Json | undefined,
  definitions: typeof ToolJsonSchemaObject.Type
): boolean => {
  const schema = jsonObject(member)

  if (schema === undefined) return false

  const type = jsonField(schema, 'type')

  if (type === 'object') return true

  if (type !== undefined) return false

  const ref = jsonField(schema, '$ref')

  if (Predicate.isString(ref)) {
    const name = localDefinitionName(ref)

    if (name === undefined) return false

    return isObjectCombinatorRoot(jsonField(definitions, name), definitions)
  }

  const nested = jsonField(schema, 'anyOf') ?? jsonField(schema, 'oneOf')

  if (!Array.isArray(nested)) return false

  return (
    nested.length > 0 &&
    nested.every((item: Schema.Json) => isObjectCombinatorMember(item, definitions))
  )
}

const isObjectCombinatorRoot = (
  schema: Schema.Json | undefined,
  definitions: typeof ToolJsonSchemaObject.Type
): boolean => {
  const root = jsonObject(schema)

  if (root === undefined || jsonField(root, 'type') !== undefined) return false

  const combinators = jsonField(root, 'anyOf') ?? jsonField(root, 'oneOf')

  if (!Array.isArray(combinators) || combinators.length === 0) return false

  return combinators.every((member: Schema.Json) => isObjectCombinatorMember(member, definitions))
}

const stampObjectCombinatorRoot = (
  schema: typeof ToolJsonSchema.Type,
  definitions: typeof ToolJsonSchemaObject.Type
): typeof ToolJsonSchema.Type => {
  const root = jsonObject(schema)

  if (root === undefined || !isObjectCombinatorRoot(root, definitions)) return schema

  return { ...root, type: 'object' }
}

// `Schema.toJsonSchemaDocument` split into its public steps (JSON codec AST, representation,
// compilation) so codec-added nulls can be annotated in between (`markOmittedNulls`). The
// private annotation is the only extra key the compiler emits, and `withOmittedNullMarkers`
// turns it into the `$comment` marker (`toolJsonSchemaFromDocument`): the result is
// `Schema.toJsonSchemaDocument` plus markers.
const toToolJsonSchemaDocument = (schema: Schema.Top): ToolJsonSchemaDocument => {
  const ast = Schema.toCodecJson(schema).ast

  return SchemaRepresentation.toJsonSchemaDocument(
    markOmittedNulls(SchemaRepresentation.toRepresentation(ast), ast),
    {
      onExcessProperty: 'error',
      includeAnnotationKey: key => key === omittedNullAnnotationKey
    }
  )
}

/** Root post-processing shared by `toolJsonSchemaFromSchema`: inlines a root `$ref`, keeps
 * the remaining definitions under `$defs`, and stamps object unions with `type: 'object'`.
 * Exported (not public) so tests can lower `Schema.toJsonSchemaDocument` the same way.
 */
export const toolJsonSchemaFromDocument = (
  schema: Schema.Top,
  document: ToolJsonSchemaDocument
): typeof ToolJsonSchema.Type => {
  const documentSchema = withOmittedNullMarkers(requireToolJsonSchema(document.schema))

  const rootRef = isToolJsonSchemaObject(documentSchema)
    ? jsonField(documentSchema, '$ref')
    : undefined

  const definitionName = Predicate.isString(rootRef) ? localDefinitionName(rootRef) : undefined

  const definitions = withOmittedNullMarkerDefinitions(
    requireToolJsonSchemaObject(document.definitions)
  )

  const localDefinition =
    definitionName === undefined ? undefined : jsonField(definitions, definitionName)

  const rootSchema = jsonObject(localDefinition) ?? documentSchema

  const remainingDefinitions =
    definitionName === undefined
      ? definitions
      : Object.fromEntries(Object.entries(definitions).filter(([name]) => name !== definitionName))

  const jsonSchema =
    isEmptyStructSchema(schema) || isEmptyRecordJsonSchema(rootSchema)
      ? emptyObjectJsonSchema
      : rootSchema

  if (Object.keys(remainingDefinitions).length === 0) {
    return stampObjectCombinatorRoot(jsonSchema, definitions)
  }

  if (!isToolJsonSchemaObject(jsonSchema)) {
    return { allOf: [jsonSchema], $defs: remainingDefinitions }
  }

  return stampObjectCombinatorRoot({ ...jsonSchema, $defs: remainingDefinitions }, definitions)
}

/** JSON Schema lowering of an Effect Schema for model guidance and display hints.
 * It describes the schema's canonical JSON codec (`Schema.toCodecJson`), which is what tool
 * argument validation decodes with; e.g. `Schema.optional(X)` is advertised and accepted as
 * `X | null`, its codec-added `null` member marked with `$comment:
 * toolJsonSchemaOmittedNullComment` ("not sent", unlike a `Schema.NullOr` null).
 */
export const toolJsonSchemaFromSchema = (schema: Schema.Top): typeof ToolJsonSchema.Type =>
  toolJsonSchemaFromDocument(schema, toToolJsonSchemaDocument(schema))

/** `toolJsonSchemaFromSchema` without the omitted-null marker, for HITL response schemas
 * (`makeInputTool`, `makeInteractionTool`, plan review). Those responses are user-submitted and
 * decode with the type-side schema, which rejects `null` on `Schema.optional(X)`, so "this
 * `null` means not sent" would be false there; their descriptors reach UI clients, not models.
 * Internal: not exported from `@yolk-sdk/agent/tools`.
 */
export const responseJsonSchemaFromSchema = (schema: Schema.Top): typeof ToolJsonSchema.Type =>
  toolJsonSchemaFromDocument(
    schema,
    Schema.toJsonSchemaDocument(schema, { onExcessProperty: 'error' })
  )

// Distinguishes makeTool's model-visible schema failures from raw/host ToolErrors.
class InvalidToolParamsError extends ToolError {}

const invalidParamsMessage = (
  options: {
    readonly name: string
    readonly invalidParamsMessage?: (error: Schema.SchemaError) => string
  },
  error: Schema.SchemaError
) =>
  options.invalidParamsMessage?.(error) ??
  withToolArgumentsErrorHint(`Invalid ${options.name} arguments: ${String(error)}`, error)

type MakeToolRegistrationFields<Context> = {
  def: ToolDef
  background?: boolean
  invokesModel?: boolean
  streamedArgument?: string
  nestedToolAccess?: boolean
  describe?: NestedToolDescriber
  instruct?: NestedToolInstructor
  abandonedResult?: (input: ToolLedgerAbandonedInput) => ToolResult
  isReadCall?: (call: ToolCall) => Effect.Effect<boolean>
  staging?: ToolStagingHandlers<Context>
  changePreview?: ToolChangePreviewHandler<Context>
  decodeOutput?: ToolOutputDecoder
}

type MakeToolDefFields<Context, ParamsSchema extends ToolParamsSchema> = {
  name: string
  description: string
  parameters: ReturnType<typeof toolJsonSchemaFromSchema>
  outputSchema?: ReturnType<typeof toolJsonSchemaFromSchema>
  callableBy?: ToolDef['callableBy']
  discovery?: ToolDef['discovery']
  loading?: ToolDef['loading']
  approval: MakeToolOptions<Context, ParamsSchema>['approval']
  background?: boolean
  staging?: true
}

type ToolStagingHandlerFields<Context> = {
  precheck?: NonNullable<ToolStagingHandlers<Context>['precheck']>
}

// Typed staging hooks see decoded arguments; a staged call that no longer decodes fails the hook.
const stagingHandlers = <Context, Params>(
  name: string,
  staging: ToolStaging<Context, Params>,
  decodeParams: (input: unknown) => Effect.Effect<Params, Schema.SchemaError>
): ToolStagingHandlers<Context> => {
  const handlers: ToolStagingHandlerFields<Context> = {}
  const precheck = staging.precheck

  if (precheck !== undefined) {
    handlers.precheck = ({ call, context }) =>
      decodeParams(call.params).pipe(
        Effect.mapError(
          error =>
            new InteractionValidationError({
              message: `Invalid ${name} arguments: ${error.message}`
            })
        ),
        Effect.flatMap(params => precheck({ params, context }))
      )
  }

  return handlers
}

/**
 * A call's effective access: `read` when its registration's `isReadCall` says the call only reads,
 * the registration's `access` otherwise. Never fails: an `isReadCall` that fails or dies answers
 * "not a read". Classifies the call exactly as given; `resolveTools` first omits strict-mode
 * `null`s on optional properties (as for every handler), so pass a call normalized the same way.
 */
export const toolCallAccess = <Context>(
  registration: ToolRegistration<Context>,
  call: ToolCall
): Effect.Effect<ToolAccess> => {
  const isReadCall = registration.isReadCall

  if (registration.access === 'read' || isReadCall === undefined) {
    return Effect.succeed(registration.access)
  }

  return Effect.suspend(() => isReadCall(call)).pipe(
    Effect.catchDefect(() => Effect.succeed(false)),
    Effect.map((read): ToolAccess => (read ? 'read' : registration.access))
  )
}

const isToolResultValue = (
  value: ToolOutput<unknown> | ToolContent | ToolResult
): value is ToolResult =>
  value instanceof ToolResult ||
  (Predicate.hasProperty(value, 'toolCallId') && Predicate.isString(value.toolCallId))

const isToolOutputValue = (
  value: ToolOutput<unknown> | ToolContent
): value is ToolOutput<unknown> => Reflect.has(value, 'output')

type CheckedResultFields = {
  toolCallId: string
  content: ToolResult['content']
  isError?: boolean
  structuredContent?: Schema.Json
  acceptance?: ToolResult['acceptance']
  nestedCalls?: ToolResult['nestedCalls']
  usage?: ToolResult['usage']
  usageIncomplete?: ToolResult['usageIncomplete']
  files?: ToolResult['files']
}

// Explicit field selection (`ToolResult.make` would keep excess own keys of a spread instance):
// the result with its `structuredContent` replaced by the checked value, or without one.
const withCheckedValue = (result: ToolResult, value: Schema.Json | undefined): ToolResult => {
  const fields: CheckedResultFields = { toolCallId: result.toolCallId, content: result.content }

  if (result.isError !== undefined) fields.isError = result.isError

  if (value !== undefined) fields.structuredContent = value

  if (result.acceptance !== undefined) fields.acceptance = result.acceptance

  if (result.nestedCalls !== undefined) fields.nestedCalls = result.nestedCalls

  if (result.usage !== undefined) fields.usage = result.usage

  if (result.usageIncomplete !== undefined) fields.usageIncomplete = result.usageIncomplete

  if (result.files !== undefined) fields.files = result.files

  return ToolResult.make(fields)
}

// The checked value, or `undefined` (logged without the value) when it does not match.
const checkedOutputValue = (
  name: string,
  decodeOutput: ToolOutputDecoder,
  value: unknown
): Effect.Effect<Schema.Json | undefined> =>
  decodeOutput(value).pipe(
    Effect.catch(() =>
      Effect.logWarning(
        `Tool ${name} returned a value that does not match its output schema; the value was dropped.`
      ).pipe(Effect.as(undefined))
    )
  )

/**
 * The typed-result boundary (ADR 0013), run by `resolveTools` on every result of a registration
 * with `decodeOutput`: a successful result's `structuredContent` is replaced by the checked value
 * (excess properties rejected, plain JSON only), or dropped with a value-free warning when it
 * does not match, so code mode rejects the call ("returned an invalid result") while the model
 * still sees the content. Error results, background acceptances and results without a value are
 * left as they are.
 */
const checkToolResultOutput = (
  name: string,
  decodeOutput: ToolOutputDecoder | undefined,
  result: ToolResult
): Effect.Effect<ToolResult> =>
  decodeOutput === undefined ||
  result.isError === true ||
  result.acceptance !== undefined ||
  result.structuredContent === undefined
    ? Effect.succeed(result)
    : checkedOutputValue(name, decodeOutput, result.structuredContent).pipe(
        Effect.map(value => withCheckedValue(result, value))
      )

/** Bound of checking an interaction action's value (ADR 0013); past it the value is dropped. */
const interactionOutputCheckTimeout = Duration.seconds(5)

/**
 * The typed-result boundary of an interaction action (ADR 0013). Its result is the interaction
 * envelope (`makeInteractionToolResult`), so the output schema describes the action's own value
 * (`structuredContent.result` of a completed outcome): it is checked before the envelope is built
 * and the receipt settled, so a receipt never holds an unchecked value. The check is bounded by
 * `interactionOutputCheckTimeout` (a decoder may be asynchronous); past it the value is dropped
 * like a mismatch, so settlement always proceeds. Callers inside the settlement's uninterruptible
 * region run it under `restore`, so interruption reaches the seal. Failed and unknown outcomes
 * keep their value.
 */
const checkedInteractionActionResult = <
  A extends { readonly outcome: InteractionBusinessOutcome; readonly structuredContent?: unknown }
>(
  name: string,
  decodeOutput: ToolOutputDecoder | undefined,
  actionResult: A
): Effect.Effect<{ readonly outcome: A['outcome']; readonly structuredContent: unknown }> =>
  decodeOutput === undefined ||
  actionResult.outcome !== 'completed' ||
  actionResult.structuredContent === undefined
    ? Effect.succeed({
        outcome: actionResult.outcome,
        structuredContent: actionResult.structuredContent
      })
    : checkedOutputValue(name, decodeOutput, actionResult.structuredContent).pipe(
        Effect.timeoutOption(interactionOutputCheckTimeout),
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.logWarning(
                `Tool ${name}: checking its output did not finish in time; the value was dropped.`
              ).pipe(Effect.as(undefined)),
            onSome: Effect.succeed
          })
        ),
        Effect.map(structuredContent => ({ outcome: actionResult.outcome, structuredContent }))
      )

const structuredWithoutOutputError = (name: string) =>
  new ToolError({
    tool: name,
    cause: 'execution',
    message: `${name} returned a structured value without an output schema.`
  })

/**
 * A schema-backed tool registration. Three forms (ADR 0013):
 *
 * - with `output`: `execute` returns `{ output }` (see `MakeTypedToolOptions`);
 * - without `output`: `execute` returns `{ content }` (see `MakeContentToolOptions`);
 * - deprecated: `execute` returns a raw `ToolResult` (see `MakeToolResultToolOptions`).
 *
 * The typed form infers its output schema; with explicit type arguments it takes three
 * (`makeTool<Context, typeof Params, typeof Output>`), so a two-argument call never accepts a
 * wrong `{ output }`. With `output`, the registration's `decodeOutput` checks every result
 * against it. `ToolFile` belongs only in `output`: a `parameters` schema holding one throws
 * (it could never decode).
 */
export function makeTool<
  Context,
  ParamsSchema extends ToolParamsSchema,
  OutputSchema extends ToolOutputSchema
>(options: MakeTypedToolOptions<Context, ParamsSchema, OutputSchema>): ToolRegistration<Context>
export function makeTool<Context, ParamsSchema extends ToolParamsSchema>(
  options: MakeContentToolOptions<Context, ParamsSchema>
): ToolRegistration<Context>
/**
 * @deprecated Return `{ output }` with an `output` schema, or `{ content }` without one (ADR 0013).
 */
export function makeTool<Context, ParamsSchema extends ToolParamsSchema>(
  options: MakeToolResultToolOptions<Context, ParamsSchema>
): ToolRegistration<Context>
export function makeTool<Context, ParamsSchema extends ToolParamsSchema>(
  options: MakeToolOptions<Context, ParamsSchema>
): ToolRegistration<Context> {
  return makeToolFromOptions(options)
}

/**
 * What `makeToolWithJsonSchemas` asks its lookup about: the tool's name and the schemas the
 * precomputed values must equal the lowering of (a host's check reads them; a lookup by name
 * ignores them).
 */
export type ToolJsonSchemaSource = {
  readonly name: string
  readonly parameters: Schema.Top
  readonly output: Schema.Top | undefined
}

/**
 * `makeTool` for a host that precomputes its tools' JSON Schemas at build: each tool `lookup`
 * answers for gets them as `precomputedJsonSchemas`, so registering it lowers
 * no schema; a tool it answers `undefined` for is lowered as `makeTool` does. Same overloads as
 * `makeTool`, so a host's tools change only where they import it from. The host keeps every value
 * equal to the lowering of the tool's schemas (a test over its registry, reading the schemas the
 * lookup is given): a stale one is advertised as given.
 */
export const makeToolWithJsonSchemas = (
  lookup: (tool: ToolJsonSchemaSource) => PrecomputedToolJsonSchemas | undefined
): typeof makeTool => {
  function precomputedMakeTool<
    Context,
    ParamsSchema extends ToolParamsSchema,
    OutputSchema extends ToolOutputSchema
  >(options: MakeTypedToolOptions<Context, ParamsSchema, OutputSchema>): ToolRegistration<Context>
  function precomputedMakeTool<Context, ParamsSchema extends ToolParamsSchema>(
    options: MakeContentToolOptions<Context, ParamsSchema>
  ): ToolRegistration<Context>
  /** @deprecated As `makeTool`'s: return `{ output }` or `{ content }` (ADR 0013). */
  function precomputedMakeTool<Context, ParamsSchema extends ToolParamsSchema>(
    options: MakeToolResultToolOptions<Context, ParamsSchema>
  ): ToolRegistration<Context>
  function precomputedMakeTool<Context, ParamsSchema extends ToolParamsSchema>(
    options: MakeToolOptions<Context, ParamsSchema>
  ): ToolRegistration<Context> {
    const precomputed = lookup({
      name: options.name,
      parameters: options.parameters,
      output: options.output
    })

    if (precomputed === undefined) return makeToolFromOptions(options)

    if (options.precomputedJsonSchemas !== undefined) {
      throw new Error(
        `Tool ${options.name} has precomputedJsonSchemas and its host's lookup answered too: pass one.`
      )
    }

    return makeToolFromOptions({ ...options, precomputedJsonSchemas: precomputed })
  }

  return precomputedMakeTool
}

/**
 * A tool's `PrecomputedToolJsonSchemas` from its schemas: the one form a host's build generates
 * and its drift test compares (`JSON.stringify(toolJsonSchemaFromSchema(schema))`), `output` only
 * for a tool with one. A `ToolJsonSchemaSource` (what `makeToolWithJsonSchemas`'s lookup gets)
 * fits as is.
 */
export const precomputeToolJsonSchemas = (source: {
  readonly parameters: Schema.Top
  readonly output?: Schema.Top | undefined
}): PrecomputedToolJsonSchemas => {
  const parameters = JSON.stringify(toolJsonSchemaFromSchema(source.parameters))

  return source.output === undefined
    ? { parameters }
    : { parameters, output: JSON.stringify(toolJsonSchemaFromSchema(source.output)) }
}

/**
 * `JSON.parse`'s own result is portable JSON (plain objects and dense arrays of strings, finite
 * numbers, booleans and null, with data-only own keys and no cycles), so an object root that is
 * not an array is a `Schema.JsonObject`. Holds for nothing but a fresh `JSON.parse` result, so it
 * stays internal; `ToolDef.make` still walks the value as it walks every tool JSON Schema.
 */
const isParsedJsonObject = (parsed: unknown): parsed is Schema.JsonObject =>
  Predicate.isObject(parsed) && !Array.isArray(parsed)

/** A host's precomputed text of the tool's `which` schema; not a tool JSON Schema throws. */
const precomputedToolJsonSchema = (
  name: string,
  which: 'parameters' | 'output',
  text: string
): typeof ToolJsonSchema.Type => {
  const parsed: Result.Result<unknown, undefined> = Result.try({
    try: () => JSON.parse(text),
    catch: () => undefined
  })

  if (Result.isSuccess(parsed)) {
    const schema = parsed.success

    if (Predicate.isBoolean(schema) || isParsedJsonObject(schema)) return schema
  }

  throw new Error(
    `Tool ${name} has a precomputed ${which} JSON Schema that is not a tool JSON Schema.`
  )
}

function makeToolFromOptions<Context, ParamsSchema extends ToolParamsSchema>(
  options: MakeToolOptions<Context, ParamsSchema>
): ToolRegistration<Context> {
  if (containsToolFile(options.parameters)) {
    throw new Error(
      `Tool ${options.name} has a ToolFile in its parameters: ToolFile belongs only in output schemas; take a fileId instead.`
    )
  }

  if (options.streamedArgument !== undefined) {
    assertStreamableParameter(options.name, options.parameters, options.streamedArgument)
  }

  // Decode what `def.parameters` advertises: the JSON codec, not the type-side schema.
  const decodeParams = decodeToolArguments(options.parameters)

  const registration: MakeToolRegistrationFields<Context> = {
    def: ToolDef.make(
      (() => {
        const fields: MakeToolDefFields<Context, ParamsSchema> = {
          name: options.name,
          description: options.description,
          parameters:
            options.precomputedJsonSchemas === undefined
              ? toolJsonSchemaFromSchema(options.parameters)
              : precomputedToolJsonSchema(
                  options.name,
                  'parameters',
                  options.precomputedJsonSchemas.parameters
                ),
          approval: options.approval
        }

        if (options.output !== undefined) {
          const output = options.precomputedJsonSchemas?.output

          fields.outputSchema =
            output === undefined
              ? toolJsonSchemaFromSchema(options.output)
              : precomputedToolJsonSchema(options.name, 'output', output)
        } else if (options.precomputedJsonSchemas?.output !== undefined) {
          throw new Error(
            `Tool ${options.name} has a precomputed output JSON Schema but no output schema.`
          )
        }

        if (options.callableBy !== undefined) {
          fields.callableBy = options.callableBy
        }

        if (options.discovery !== undefined) {
          fields.discovery = options.discovery
        }

        if (options.loading !== undefined) {
          fields.loading = options.loading
        }

        if (options.background !== undefined) {
          fields.background = options.background
        }

        if (options.staging !== undefined) {
          fields.staging = true
        }

        return fields
      })()
    )
  }

  if (options.output !== undefined) {
    registration.decodeOutput = toolOutputDecoder(options.output)
  }

  if (options.staging !== undefined && options.staging !== true) {
    registration.staging = stagingHandlers(options.name, options.staging, decodeParams)
  }

  const changePreview = options.changePreview

  if (changePreview !== undefined) {
    registration.changePreview = ({ call, context }) =>
      decodeParams(call.params).pipe(
        Effect.mapError(
          error =>
            new ToolError({
              tool: options.name,
              cause: 'validation',
              message: `Invalid ${options.name} arguments: ${error.message}`
            })
        ),
        Effect.flatMap(params => changePreview({ params, call, context }))
      )
  }

  if (options.background !== undefined) {
    registration.background = options.background
  }

  if (options.invokesModel !== undefined) {
    registration.invokesModel = options.invokesModel
  }

  if (options.streamedArgument !== undefined) {
    registration.streamedArgument = options.streamedArgument
  }

  if (options.nestedToolAccess !== undefined) {
    registration.nestedToolAccess = options.nestedToolAccess
  }

  if (options.describe !== undefined) {
    registration.describe = options.describe
  }

  if (options.instruct !== undefined) {
    registration.instruct = options.instruct
  }

  if (options.abandonedResult !== undefined) {
    registration.abandonedResult = options.abandonedResult
  }

  const isReadCall = options.isReadCall

  if (isReadCall !== undefined) {
    // Arguments that do not decode run nothing (`execute` answers the validation error), so the
    // call is a read: neither the ledger nor a host's write check refuses it before that answer.
    registration.isReadCall = call =>
      decodeParams(call.params).pipe(
        Effect.map(params => isReadCall(params)),
        Effect.orElseSucceed(() => true)
      )
  }

  const tails: Pick<
    ToolRegistration<Context>,
    'validate' | 'access' | 'approval' | 'isEnabled' | 'execute'
  > = {
    validate: call =>
      decodeParams(call.params).pipe(
        Effect.asVoid,
        Effect.mapError(
          error =>
            new InvalidToolParamsError({
              tool: options.name,
              cause: 'validation',
              message:
                invalidParamsMessage(options, error) +
                containerArgumentHint(registration.def.parameters, call.params)
            })
        )
      ),
    access: options.access,
    approval: options.approval,
    isEnabled: options.isEnabled,
    execute: input => {
      const { call } = input

      return decodeParams(call.params).pipe(
        Effect.matchEffect({
          onFailure: error => {
            const message =
              invalidParamsMessage(options, error) +
              containerArgumentHint(registration.def.parameters, call.params)

            return Effect.succeed(
              modelVisibleToolErrorResult(
                call,
                modelVisibleToolError({
                  tool: options.name,
                  message,
                  reason: 'validation'
                })
              )
            )
          },
          // Forwards `nested` and `idempotencyKey` exactly as the registry passed them.
          onSuccess: params =>
            options.execute({ ...input, params }).pipe(
              Effect.flatMap(
                (
                  returned: ToolOutput<unknown> | ToolContent | ToolResult
                ): Effect.Effect<ToolResult, ToolError> => {
                  // Deprecated: `resolveTools` checks its value (`decodeOutput`).
                  if (isToolResultValue(returned)) {
                    return Effect.succeed(returned)
                  }

                  if (!isToolOutputValue(returned)) {
                    return Effect.succeed(
                      ToolResult.make({ toolCallId: call.id, content: returned.content })
                    )
                  }

                  const output = options.output

                  if (output === undefined) {
                    return Effect.fail(structuredWithoutOutputError(options.name))
                  }

                  return typedToolResult({
                    toolCallId: call.id,
                    tool: options.name,
                    output,
                    value: returned.output,
                    render: options.render
                  }).pipe(
                    Effect.mapError(
                      error =>
                        new ToolError({
                          tool: options.name,
                          cause: 'execution',
                          message: error.message
                        })
                    )
                  )
                }
              ),
              Effect.catchTag('ModelVisibleToolError', error =>
                Effect.succeed(modelVisibleToolErrorResult(call, error))
              )
            )
        })
      )
    }
  }

  return Object.assign(registration, tails)
}

type ToolDefFields = {
  name: ToolDef['name']
  description: ToolDef['description']
  parameters: ToolDef['parameters']
  outputSchema?: ToolDef['outputSchema']
  callableBy?: ToolDef['callableBy']
  discovery?: ToolDef['discovery']
  loading?: ToolDef['loading']
  approval?: ToolDef['approval'] | undefined
  background?: ToolDef['background']
  execution?: ToolDef['execution']
  input?: ToolDef['input']
  interaction?: ToolDef['interaction']
  staging?: ToolDef['staging']
}

// Explicit field selection: `ToolDef.make` would retain excess own keys of a spread instance.
const withToolDescription = (def: ToolDef, description: string): ToolDef => {
  const fields: ToolDefFields = {
    name: def.name,
    description,
    parameters: def.parameters
  }

  if (def.outputSchema !== undefined) fields.outputSchema = def.outputSchema

  if (def.callableBy !== undefined) fields.callableBy = def.callableBy

  if (def.discovery !== undefined) fields.discovery = def.discovery

  if (def.loading !== undefined) fields.loading = def.loading

  if (def.approval !== undefined) fields.approval = def.approval

  if (def.background !== undefined) fields.background = def.background

  if (def.execution !== undefined) fields.execution = def.execution

  if (def.input !== undefined) fields.input = def.input

  if (def.interaction !== undefined) fields.interaction = def.interaction

  if (def.staging !== undefined) fields.staging = def.staging

  return ToolDef.make(fields)
}

const findDuplicateToolName = <Context>(resolved: ReadonlyArray<ResolvedRegistration<Context>>) => {
  const names = Arr.map(resolved, item => item.tool.def.name)

  return Arr.findFirst(names, (name, index) => names.indexOf(name) !== index)
}

// Protocol owns names without importing registrations back into this module.
const loopOwnedToolNames: ReadonlySet<string> = new Set([questionToolName, subagentToolName])

const interactionToolError = (input: {
  readonly tool: string
  readonly cause: ToolError['cause']
  readonly message: string
}) => new ToolError({ tool: input.tool, cause: input.cause, message: input.message })

/** Bound of an interaction's `unknownOutcome` description; past it the generic notice is used. */
const interactionUnknownDescriptionTimeout = Duration.seconds(3)

// Bound of storing an interaction result's files before settlement (ADR 0009).
const interactionFileCaptureTimeout = Duration.seconds(60)

const hostErrorToToolError = (tool: string) => (error: unknown) =>
  interactionToolError({
    tool,
    cause: 'execution',
    message:
      error instanceof Error
        ? `Interaction host failed: ${error.message}`
        : 'Interaction host failed'
  })

/** Explicit refs select only already accepted immutable host records. Historical
 * observations precede current validators/actions; no raw browser payload enters here. */
const executeInteractionTool = <Context>(input: {
  readonly registration: ToolRegistration<Context> | undefined
  /** The registration's effective handlers (plan review handlers are bound per resolution). */
  readonly handler: InteractionToolRegistration<Context> | undefined
  readonly call: ToolCall
  readonly context: Context
  readonly ref: InteractionRef | undefined
  readonly host: InteractionHost | undefined
  /** File capture (ADR 0009): the settled result is captured before the host stores it. */
  readonly files: ToolFileCaptureOptions | undefined
}): Effect.Effect<ToolResult, ToolError> =>
  Effect.gen(function* () {
    const name = input.call.name
    const host = input.host
    const ref = input.ref

    const denied = (message: string) =>
      interactionToolError({ tool: name, cause: 'denied', message })

    if (host === undefined || ref === undefined) {
      return yield* Effect.fail(
        interactionToolError({
          tool: name,
          cause: 'unavailable',
          message: `Interaction "${name}" requires a scoped host and accepted reference.`
        })
      )
    }

    if (ref.slot !== interactionRequestId(input.call)) {
      return yield* Effect.fail(denied('Interaction reference does not match the original call.'))
    }

    const stored = yield* host.read(ref.slot).pipe(Effect.mapError(hostErrorToToolError(name)))

    if (stored === undefined || !validInteractionReceipt(stored, input.call, ref)) {
      return yield* Effect.fail(
        denied('Missing, foreign, or malformed accepted interaction receipt.')
      )
    }

    if (stored.status === 'settled' && stored.result !== undefined) return stored.result

    const handler = input.handler

    const genericUnknownResult = () =>
      makeInteractionToolResult({
        toolCallId: stored.call.id,
        requestId: stored.slot,
        slot: stored.slot,
        submissionId: stored.submissionId,
        actionId: stored.actionId ?? '',
        outcome: 'unknown',
        content: 'The accepted action has no acknowledged final outcome.'
      })

    // A started action without a recorded outcome: the registration may describe what it knows
    // (for example a plan review's ledgered calls); any failure keeps the generic notice. Replays
    // may report an outcome the registration proves; seals are always unknown and bounded, so
    // settlement keeps its budget (finalizers run with a pending interrupt, so each bounded step
    // is interruptible only inside its own timeout).
    const unknownResult = (phase: 'replay' | 'seal'): Effect.Effect<ToolResult> => {
      const describe = handler?.unknownOutcome

      if (describe === undefined) return Effect.succeed(genericUnknownResult())

      const described = Effect.suspend(() =>
        describe({ call: stored.call, submissionId: stored.submissionId, phase })
      )

      const bounded =
        phase === 'seal'
          ? described.pipe(
              Effect.interruptible,
              Effect.timeoutOption(interactionUnknownDescriptionTimeout)
            )
          : described.pipe(Effect.map(Option.some))

      return bounded.pipe(
        Effect.flatMap(result =>
          Option.isNone(result)
            ? Effect.succeed(genericUnknownResult())
            : checkedInteractionActionResult(name, input.registration?.decodeOutput, {
                outcome: phase === 'replay' ? (result.value.outcome ?? 'unknown') : 'unknown',
                structuredContent: result.value.structuredContent
              }).pipe(
                Effect.map(checked =>
                  makeInteractionToolResult({
                    toolCallId: stored.call.id,
                    requestId: stored.slot,
                    slot: stored.slot,
                    submissionId: stored.submissionId,
                    actionId: stored.actionId ?? '',
                    outcome: checked.outcome,
                    content: result.value.content,
                    structuredContent: checked.structuredContent
                  })
                )
              )
        ),
        Effect.catchDefect(defect =>
          Effect.logWarning(
            `Interaction ${stored.slot}: unknownOutcome failed; using the generic notice: ${defect instanceof Error ? defect.message : String(defect)}`
          ).pipe(Effect.as(genericUnknownResult()))
        ),
        // Descriptions may carry file parts: never store or replay their bytes (no I/O here, so
        // the seal keeps its bound).
        Effect.flatMap(result => captureToolResultFiles(result, undefined))
      )
    }

    // A replay prefers the receipt's own settlement when the first execution recorded it while
    // this one was describing (for example after waiting for it).
    const replayResult = Effect.gen(function* () {
      const described = yield* unknownResult('replay')

      const latest = yield* host.read(stored.slot).pipe(Effect.orElseSucceed(() => undefined))

      return latest !== undefined &&
        latest.status === 'settled' &&
        latest.result !== undefined &&
        validInteractionReceipt(latest, input.call, ref)
        ? latest.result
        : described
    })

    if (stored.status === 'started') return yield* replayResult

    // Receipts bind the original call; validators and handlers see normalized arguments.
    const businessCall =
      input.registration === undefined
        ? stored.call
        : omitNullOptionalToolCallArguments(input.registration.def.parameters, stored.call)

    const actionId = stored.actionId
    const data = stored.data

    const action =
      handler !== undefined && actionId !== undefined && Object.hasOwn(handler.actions, actionId)
        ? handler.actions[actionId]
        : undefined

    if (handler === undefined || action === undefined || data === undefined) {
      return yield* Effect.fail(
        interactionToolError({
          tool: name,
          cause: 'unavailable',
          message: 'The accepted interaction action is unavailable; no dispatch occurred.'
        })
      )
    }

    const validateAction = action.validate

    const validated = yield* Effect.gen(function* () {
      yield* handler.validateCall(businessCall.params)
      yield* handler.validateResponse(data)

      if (validateAction !== undefined)
        yield* validateAction({ data, context: input.context, call: businessCall })
    }).pipe(Effect.result)

    if (Result.isFailure(validated)) {
      const failure = validated.failure

      // Storage a validator reads is unavailable: fail closed (nothing runs), like ledger claims.
      if (Predicate.isTagged(failure, 'InteractionHostError'))
        return yield* Effect.fail(
          interactionToolError({
            tool: name,
            cause: 'unavailable',
            message: `Interaction storage is unavailable; no dispatch occurred: ${failure.message}`
          })
        )

      // Another execution may have started or settled this receipt since it was read (for
      // example a redelivered step): report that observation, not an invalid-arguments result.
      const current = yield* host.read(ref.slot).pipe(Effect.mapError(hostErrorToToolError(name)))

      if (current !== undefined && validInteractionReceipt(current, input.call, ref)) {
        if (current.status === 'settled' && current.result !== undefined) return current.result

        if (current.status === 'started') return yield* replayResult
      }

      return yield* Effect.fail(
        interactionToolError({ tool: name, cause: 'validation', message: failure.message })
      )
    }

    return yield* Effect.uninterruptibleMask(restore =>
      Effect.gen(function* () {
        const claim = yield* restore(host.claim(ref)).pipe(
          Effect.mapError(hostErrorToToolError(name))
        )

        // Recheck the full binding after the atomic claim, not just its opaque identity.
        if (
          !validInteractionReceipt(claim.receipt, input.call, ref) ||
          !sameInteractionBinding(stored, claim.receipt)
        ) {
          return yield* Effect.fail(
            denied('Claim returned a changed or malformed interaction receipt.')
          )
        }

        if (Predicate.isTagged(claim, 'Existing')) {
          return claim.receipt.status === 'settled' && claim.receipt.result !== undefined
            ? claim.receipt.result
            : yield* restore(replayResult)
        }

        if (
          claim.receipt.status !== 'started' ||
          !Predicate.isString(claim.token) ||
          claim.token.trim().length === 0
        ) {
          return yield* Effect.fail(
            denied('Claim did not grant fenced ownership of a started receipt.')
          )
        }

        const unknown: InteractionOutcome = { status: 'unknown', result: genericUnknownResult() }

        // Bounded finalization attempts durable uncertainty on defects/interruption (described by
        // the registration when it can, for example a plan review's ledgered calls). It does
        // not replace the original Cause, nor mask the business Effect indefinitely.
        // The description has its own bound (falling back to the generic notice), so settlement
        // always keeps its full budget and the receipt is sealed.
        const recoverSettlement = unknownResult('seal').pipe(
          Effect.flatMap(result =>
            Effect.suspend(() => host.settle(claim.token, { status: 'unknown', result })).pipe(
              Effect.interruptible,
              Effect.timeout('5 seconds')
            )
          ),
          Effect.exit
        )

        const sealUnknown = recoverSettlement.pipe(Effect.asVoid)

        return yield* Effect.gen(function* () {
          const actionResult = yield* restore(
            Effect.suspend(() =>
              action.execute({
                data,
                context: input.context,
                submissionId: stored.submissionId,
                call: businessCall
              })
            )
          ).pipe(
            Effect.catch(() =>
              Effect.succeed({
                outcome: 'unknown',
                content: 'The action escaped without a definitive business outcome.',
                structuredContent: undefined
              } satisfies InteractionActionResult)
            )
          )

          // Checked before settlement, interruptible and bounded (like file capture below): the
          // receipt only ever holds the checked value.
          const checked = yield* restore(
            checkedInteractionActionResult(name, input.registration?.decodeOutput, actionResult)
          )

          const actionToolResult = makeInteractionToolResult({
            toolCallId: stored.call.id,
            requestId: stored.slot,
            slot: stored.slot,
            submissionId: stored.submissionId,
            actionId: actionId ?? '',
            outcome: checked.outcome,
            content: actionResult.content,
            structuredContent: checked.structuredContent
          })

          // Storing files is interruptible and bounded; past the bound the bytes become
          // "not captured" labels, so the real outcome is still settled.
          const captured = yield* restore(
            captureToolResultFiles(actionToolResult, input.files)
          ).pipe(
            Effect.timeoutOption(interactionFileCaptureTimeout),
            Effect.flatMap(
              Option.match({
                onNone: () =>
                  captureToolResultFiles(actionToolResult, undefined, 'storage timed out'),
                onSome: Effect.succeed
              })
            )
          )

          const outcome: InteractionOutcome = { status: actionResult.outcome, result: captured }

          const settled = yield* restore(
            Effect.suspend(() => host.settle(claim.token, outcome))
          ).pipe(
            Effect.timeout('5 seconds'),
            Effect.catch(() =>
              recoverSettlement.pipe(
                Effect.map(exit => (Exit.isSuccess(exit) ? exit.value : unknown))
              )
            )
          )

          // Host data may be malformed: an unconstructible receipt is invalid, never a defect.
          const settledReceipt = InteractionReceipt.makeOption({
            ...stored,
            status: 'settled',
            result: settled.result
          })

          if (
            Option.isNone(settledReceipt) ||
            !validInteractionReceipt(settledReceipt.value, input.call, ref) ||
            !Schema.is(Schema.Record(Schema.String, Schema.Unknown))(
              settled.result.structuredContent
            ) ||
            settled.result.structuredContent.outcome !== settled.status
          ) {
            yield* sealUnknown

            return unknown.result
          }

          return settled.result
        }).pipe(Effect.onExit(exit => (Exit.isFailure(exit) ? sealUnknown : Effect.void)))
      })
    )
  })

/** What the ledger policy is asked about one call, whose effective access is `callAccess`. */
const ledgerPolicyInput = <Context>(
  match: ResolvedRegistration<Context>,
  call: ToolCall,
  callAccess: ToolAccess,
  parentCallId: string | undefined
): ToolLedgerPolicyInput => {
  const input: ToolLedgerPolicyInputFields = {
    call,
    moduleId: match.moduleId,
    access: match.tool.access,
    readCall: callAccess === 'read'
  }

  if (parentCallId !== undefined) input.parentCallId = parentCallId

  return input
}

/**
 * Adds the package `tool_search` registration when deferred model-callable tools resolve (ADR
 * 0007), unless the host opts out or already registers a tool with that name. Each deferred tool
 * is searched by its name, description, and module description.
 */
const withToolSearch = <Context>(
  resolved: ReadonlyArray<ResolvedRegistration<Context>>,
  toolSearch: false | undefined
): ReadonlyArray<ResolvedRegistration<Context>> => {
  const deferred = resolved.filter(item => isDeferredTool(item.tool.def))

  if (
    toolSearch === false ||
    deferred.length === 0 ||
    resolved.some(item => item.tool.def.name === toolSearchToolName)
  )
    return resolved

  const searchable = deferred.map(item =>
    item.moduleDescription === undefined
      ? { def: item.tool.def }
      : { def: item.tool.def, searchText: item.moduleDescription }
  )

  return [
    ...resolved,
    {
      moduleId: toolSearchToolName,
      moduleDescription: undefined,
      tool: makeToolSearchTool<Context>(searchable)
    }
  ]
}

export const resolveTools = <Context>(
  modules: ReadonlyArray<ToolModule<Context>>,
  context: Context,
  options: {
    readonly backgroundHost?: BackgroundToolHost<Context>
    /** Mandatory for interaction tools: callbacks over host-owned receipt storage.
     * No adapter means interaction tools are unavailable, never an in-memory fallback.
     */
    readonly interactionHost?: InteractionHost
    /** Durable tool-call ledger: ledgered calls (default every non-`read` tool and the built-in
     * `subagent` tool, top-level and nested) run at most once per ledger key across
     * re-executions. Absent: unchanged behavior.
     */
    readonly ledger?: ToolLedgerOptions
    /** Staged tool plans (ADR 0005): with an `interactionHost` and one plan review registration,
     * nested-access registrations get `nested.staging` and the review tool becomes available.
     * Absent: no staging, and plan review tools are unavailable.
     */
    readonly plans?: ToolPlanOptions
    /** Bounds of tool change previews (approval requests and plan reviews): bytes per preview
     * (default 16 KiB, larger previews are truncated) and the hook timeout (default 5 s).
     */
    readonly changePreview?: ToolChangePreviewOptions
    /** `false` keeps the package `tool_search` tool out of the resolution even when deferred tools
     * resolve (ADR 0007); the host then activates them its own way. Default: added when any
     * model-callable tool is `loading: 'deferred'` and no tool is named `tool_search`.
     */
    readonly toolSearch?: false
    /** File capture (ADR 0009): bytes in every executed result (direct, nested, staged) are stored
     * through `store` and replaced by `fileId` labels before the ledger, transcript or scripts see
     * them. Absent: inline `File` parts become "not captured" labels; other parts are unchanged.
     */
    readonly files?: ToolFileCaptureOptions
  } = {}
): Effect.Effect<ResolvedToolSet, ToolRegistryError> =>
  Effect.gen(function* () {
    const resolvedByModule = yield* Effect.forEach(modules, toolModule =>
      resolveModuleTools(toolModule, context)
    )

    const resolved = withToolSearch(Arr.flatten(resolvedByModule), options.toolSearch)
    const duplicateName = findDuplicateToolName(resolved)

    if (Option.isSome(duplicateName)) {
      return yield* Effect.fail(duplicateToolError(duplicateName.value))
    }

    const activated = (tool: ToolRegistration<Context>) =>
      options.backgroundHost !== undefined && (tool.background ?? tool.def.background) === true

    // A stage-only tool (ADR 0007): codemode-only and stageable, so scripts find it and can only
    // `stage()` it. Its staging validator is still required by the staging rules below.
    const isStageOnlyRegistration = (tool: ToolRegistration<Context>) =>
      tool.def.callableBy === 'codemode' &&
      isToolStageable(tool.def) &&
      !activated(tool) &&
      tool.background !== true &&
      tool.input === undefined &&
      tool.interaction === undefined &&
      tool.planReview === undefined &&
      tool.nestedToolAccess !== true

    for (const { tool } of resolved) {
      // Resolved definitions are advertisements, not reusable business registrations.
      if (tool.def.execution !== undefined) {
        return yield* Effect.fail(
          new ToolRegistryError({
            cause: 'background_definition_already_active',
            message: `Register the original business definition, not an activated definition: ${tool.def.name}`
          })
        )
      }

      if (tool.def.discovery !== undefined && tool.def.callableBy !== 'codemode') {
        return yield* Effect.fail(
          new ToolRegistryError({
            cause: 'invalid_tool_exposure',
            message: `Tool ${tool.def.name} sets discovery without callableBy 'codemode'.`
          })
        )
      }

      // Fail-closed tools never run from code mode; marking them codemode-only is an error
      // rather than a silently unreachable tool. A nested-access registration is never
      // script-callable itself, so codemode-only would make it unreachable too. The one exception
      // is a stage-only tool (ADR 0007): a stageable approval-gated tool scripts find and only
      // `stage()`; it stays fail-closed for direct calls and is never declared to providers.
      if (
        tool.def.callableBy === 'codemode' &&
        !isStageOnlyRegistration(tool) &&
        (isCodeModeFailClosed(tool.def) ||
          activated(tool) ||
          tool.approval !== undefined ||
          tool.input !== undefined ||
          tool.interaction !== undefined ||
          tool.planReview !== undefined ||
          tool.nestedToolAccess === true)
      ) {
        return yield* Effect.fail(
          new ToolRegistryError({
            cause: 'codemode_unsupported_tool',
            message: `Tool ${tool.def.name} cannot be callableBy 'codemode': approval, input, interaction, background, question, subagent, and nested-access tools never run from code mode (stageable approval tools may be stage-only).`
          })
        )
      }

      // Deferred loading (ADR 0007) applies to plain model-callable tools: never codemode-only,
      // never tools whose lifecycle the loop or a host owns, never `tool_search` itself.
      if (tool.def.loading !== undefined && tool.def.callableBy === 'codemode') {
        return yield* Effect.fail(
          new ToolRegistryError({
            cause: 'invalid_tool_exposure',
            message: `Tool ${tool.def.name} sets loading with callableBy 'codemode': codemode-only tools are never declared.`
          })
        )
      }

      if (
        tool.def.loading === 'deferred' &&
        (tool.def.name === toolSearchToolName ||
          loopOwnedToolNames.has(tool.def.name) ||
          (tool.background ?? tool.def.background) === true ||
          tool.def.execution !== undefined ||
          tool.input !== undefined ||
          tool.interaction !== undefined ||
          tool.planReview !== undefined ||
          tool.nestedToolAccess === true)
      ) {
        return yield* Effect.fail(
          new ToolRegistryError({
            cause: 'deferred_unsupported_tool',
            message: `Tool ${tool.def.name} cannot be deferred: input, interaction, plan review, background, nested-access, question, subagent and tool_search tools are always declared.`
          })
        )
      }

      // Instructions are computed from nested tools: only nested-access registrations have them.
      if (tool.instruct !== undefined && tool.nestedToolAccess !== true) {
        return yield* Effect.fail(
          new ToolRegistryError({
            cause: 'invalid_tool_exposure',
            message: `Tool ${tool.def.name} sets instruct without nestedToolAccess: instructions are computed from the nested tools.`
          })
        )
      }

      // Loop-owned tool names keep their own lifecycle: `question` is intercepted before dispatch
      // and `subagent` already owns an explicit acknowledgement helper keyed on its top-level
      // params.
      if (activated(tool) && loopOwnedToolNames.has(tool.def.name)) {
        return yield* Effect.fail(
          new ToolRegistryError({
            cause: 'background_unsupported_tool',
            message: `The loop-owned ${tool.def.name} tool cannot activate envelope background execution.`
          })
        )
      }

      // Action-backed interaction tools pause for a person's selected action on final
      // values and never grant authorization or run detached execution; they require a
      // schema-backed registration with server-defined actions (fail closed).
      if (tool.def.interaction !== undefined) {
        if (
          activated(tool) ||
          tool.background === true ||
          tool.def.background === true ||
          tool.def.execution !== undefined ||
          tool.approval !== undefined ||
          tool.def.approval !== undefined ||
          tool.def.input !== undefined
        ) {
          return yield* Effect.fail(
            new ToolRegistryError({
              cause: 'interaction_unsupported_policy',
              message: `Interaction tool ${tool.def.name} cannot use approval, background execution, or input; interaction never grants ambient authorization.`
            })
          )
        }

        // Plan review registrations get their handlers bound per resolution instead.
        const handlersMissing =
          tool.planReview === undefined
            ? tool.interaction === undefined || Object.keys(tool.interaction.actions).length === 0
            : tool.interaction !== undefined

        if (handlersMissing || tool.def.interaction.actions.length === 0) {
          return yield* Effect.fail(
            new ToolRegistryError({
              cause: 'interaction_validation_required',
              message: `Interaction tool requires a schema-backed registration with server actions: ${tool.def.name}`
            })
          )
        }
      }

      // Generalized input tools pause for user data and never grant authorization or run
      // detached execution; they also require a schema-backed registration (fail closed).
      if (tool.def.input !== undefined) {
        if (
          activated(tool) ||
          tool.background === true ||
          tool.def.background === true ||
          tool.approval !== undefined ||
          tool.def.approval !== undefined
        ) {
          return yield* Effect.fail(
            new ToolRegistryError({
              cause: 'input_unsupported_policy',
              message: `Input tool ${tool.def.name} cannot use approval or background execution; input never grants authorization.`
            })
          )
        }

        if (tool.input === undefined) {
          return yield* Effect.fail(
            new ToolRegistryError({
              cause: 'input_validation_required',
              message: `Input tool requires a schema-backed registration: ${tool.def.name}`
            })
          )
        }
      }

      if (tool.planReview !== undefined && tool.def.interaction === undefined) {
        return yield* Effect.fail(
          new ToolRegistryError({
            cause: 'interaction_validation_required',
            message: `Plan review tool requires an interaction definition: ${tool.def.name}`
          })
        )
      }

      // Staging is host-marked on approval-gated tools only; a staged call is validated by the
      // side-effect-free decoder and applied only through a reviewed plan.
      if (tool.def.staging !== undefined || tool.staging !== undefined) {
        if (
          !isToolStageable(tool.def) ||
          activated(tool) ||
          tool.background === true ||
          tool.input !== undefined ||
          tool.interaction !== undefined ||
          tool.planReview !== undefined ||
          tool.nestedToolAccess === true
        ) {
          return yield* Effect.fail(
            new ToolRegistryError({
              cause: 'staging_unsupported_policy',
              message: `Tool ${tool.def.name} cannot be staged: staging needs def.staging and approval, and no input, interaction, background, nested tool access, or callableBy 'model'.`
            })
          )
        }

        if (tool.validate === undefined) {
          return yield* Effect.fail(
            new ToolRegistryError({
              cause: 'staging_validation_required',
              message: `Stageable tool requires side-effect-free validation: ${tool.def.name}`
            })
          )
        }
      }

      // Typed results reach scripts only through the output boundary (ADR 0013): a declared
      // output schema without a decoder would pass any value on unchecked.
      if (tool.def.outputSchema !== undefined && tool.decodeOutput === undefined) {
        return yield* Effect.fail(
          new ToolRegistryError({
            cause: 'output_validation_required',
            message: `Tool ${tool.def.name} declares an outputSchema but no decodeOutput: give it an output schema with makeTool, or a decoder (toolOutputDecoder, mcpToolOutputDecoder).`
          })
        )
      }

      // A change preview describes a call a person approves: approval-gated tools only.
      if (tool.changePreview !== undefined && tool.def.approval === undefined) {
        return yield* Effect.fail(
          new ToolRegistryError({
            cause: 'change_preview_unsupported_policy',
            message: `Tool ${tool.def.name} has a change preview but no approval policy: previews describe approval-gated calls only.`
          })
        )
      }

      const unsupportedSchema = activated(tool)
        ? unsupportedBackgroundSchema(tool.def.parameters)
        : undefined

      if (unsupportedSchema !== undefined) {
        return yield* Effect.fail(
          new ToolRegistryError({
            cause: 'background_unsupported_schema',
            message: `Background tool ${tool.def.name} has unsupported schema keyword: ${unsupportedSchema}`
          })
        )
      }

      if (activated(tool) && tool.validate === undefined) {
        return yield* Effect.fail(
          new ToolRegistryError({
            cause: 'background_validation_required',
            message: `Background tool requires side-effect-free validation: ${tool.def.name}`
          })
        )
      }
    }

    const reviewRegistrations = resolved.filter(item => item.tool.planReview !== undefined)

    if (reviewRegistrations.length > 1) {
      return yield* Effect.fail(
        new ToolRegistryError({
          cause: 'plan_review_duplicate',
          message: `At most one plan review tool may resolve: ${reviewRegistrations.map(item => item.tool.def.name).join(', ')}`
        })
      )
    }

    // Script-callable registrations: never fail-closed tools, never nested-access registrations.
    const nestedRegistrations = resolved.filter(
      item =>
        item.tool.nestedToolAccess !== true &&
        item.tool.approval === undefined &&
        item.tool.input === undefined &&
        item.tool.interaction === undefined &&
        item.tool.planReview === undefined &&
        !activated(item.tool) &&
        isCodeModeCallable(item.tool.def)
    )

    const nestedToolOf = (item: ResolvedRegistration<Context>): NestedTool => {
      const nested: NestedToolFields = { def: item.tool.def, moduleId: item.moduleId }

      if (item.moduleDescription !== undefined) nested.moduleDescription = item.moduleDescription

      if (item.tool.invokesModel === true) nested.invokesModel = true

      if (item.tool.streamedArgument !== undefined) {
        nested.streamedArgument = item.tool.streamedArgument
      }

      return nested
    }

    const nestedTools: ReadonlyArray<NestedTool> = nestedRegistrations.map(nestedToolOf)

    // Staged tool plans need durable plan storage, receipt-backed review, and one review tool.
    const reviewRegistration = reviewRegistrations[0]

    const stageableRegistrations = resolved.filter(
      item => isToolStageable(item.tool.def) && item.tool.validate !== undefined
    )

    const stagingDescription: NestedToolStagingDescription | undefined =
      options.plans !== undefined &&
      options.interactionHost !== undefined &&
      reviewRegistration !== undefined
        ? {
            tools: stageableRegistrations.map(nestedToolOf),
            reviewToolName: reviewRegistration.tool.def.name
          }
        : undefined

    // What `describe` and `instruct` of nested-access registrations see.
    const nestedDescription =
      stagingDescription === undefined
        ? { tools: nestedTools }
        : { tools: nestedTools, staging: stagingDescription }

    const describedDef = (tool: ToolRegistration<Context>): ToolDef =>
      tool.nestedToolAccess === true && tool.describe !== undefined
        ? withToolDescription(tool.def, tool.describe(nestedDescription))
        : tool.def

    const instructions = resolved.flatMap(item => {
      const instruction = item.tool.instruct?.(nestedDescription)

      return instruction === undefined ? [] : [instruction]
    })

    // Two instructions with one key would each find the other's message and append every step.
    const duplicateInstructionKey = instructions.find(
      (instruction, index) =>
        instructions.findIndex(other => other.key === instruction.key) !== index
    )

    if (duplicateInstructionKey !== undefined) {
      return yield* Effect.fail(
        new ToolRegistryError({
          cause: 'duplicate_instruction',
          message: `Two resolved tools contribute the instruction ${duplicateInstructionKey.key}.`
        })
      )
    }

    const tools = Arr.map(resolved, item => {
      const def = describedDef(item.tool)

      return activated(item.tool) ? backgroundToolDef(def) : def
    })

    const metadata = Arr.map(resolved, (item): ToolMetadata => {
      const fields = {
        moduleId: item.moduleId,
        name: item.tool.def.name,
        access: item.tool.access
      }

      return item.tool.invokesModel === true ? { ...fields, invokesModel: true } : fields
    })

    // Registry boundary for model-produced arguments: every validator and handler below sees
    // call params with strict-mode `null`s on optional, non-nullable properties omitted.
    const withArguments =
      (def: ToolDef) =>
      <A, E>(validate: (params: unknown) => Effect.Effect<A, E>) =>
      (params: unknown) =>
        Effect.suspend(() => validate(omitNullOptionalToolArguments(def.parameters, params)))

    const businessCallFor = (def: ToolDef, call: ToolCall) =>
      Effect.sync(() => omitNullOptionalToolCallArguments(def.parameters, call))

    // Classify the call the handler will see: strict-mode `null`s omitted, as execution does.
    // Background activations carry an execution envelope, not the tool's arguments: never reads.
    const effectiveCallAccess = (registration: ToolRegistration<Context>, call: ToolCall) =>
      registration.access === 'read' ||
      registration.isReadCall === undefined ||
      activated(registration)
        ? Effect.succeed(registration.access)
        : businessCallFor(registration.def, call).pipe(
            Effect.flatMap(normalized => toolCallAccess(registration, normalized)),
            Effect.catchDefect(() => Effect.succeed(registration.access))
          )

    const inputs: Record<string, ResolvedInputTool> = Object.fromEntries(
      resolved.flatMap(({ tool }) =>
        tool.def.input !== undefined && tool.input !== undefined
          ? [
              [
                tool.def.name,
                {
                  def: tool.def,
                  ...tool.input,
                  validateCall: withArguments(tool.def)(tool.input.validateCall)
                }
              ]
            ]
          : []
      )
    )

    const ledger =
      options.ledger === undefined ? undefined : resolveToolLedgerOptions(options.ledger)

    const changePreviewBounds = resolveToolChangePreviewOptions(options.changePreview)

    // The one change preview path of approvals and plan reviews: normalized arguments, a fresh
    // context, the timeout, Schema decoding, and the byte bound.
    const runChangePreview = (
      tool: ToolRegistration<Context>,
      hook: ToolChangePreviewHandler<Context>,
      call: ToolCall
    ) =>
      runToolChangePreview({
        tool: tool.def.name,
        preview: Effect.suspend(() =>
          hook({ call: omitNullOptionalToolCallArguments(tool.def.parameters, call), context })
        ),
        maxBytes: changePreviewBounds.maxBytes,
        timeoutMs: changePreviewBounds.timeoutMs
      })

    const changePreviewOf = (tool: ToolRegistration<Context>, call: ToolCall) => {
      const hook = tool.changePreview

      return hook === undefined ? undefined : runChangePreview(tool, hook, call)
    }

    // Approval requests carry the call as the model sent it: activated calls preview the business
    // arguments of their execution envelope.
    const approvalPreviewOf =
      (
        tool: ToolRegistration<Context>,
        hook: ToolChangePreviewHandler<Context>
      ): ToolApprovalPreviewer =>
      call =>
        activated(tool)
          ? Option.match(decodeBackgroundToolInput(call.params), {
              onNone: () =>
                Effect.fail(
                  new ToolChangePreviewError({
                    cause: 'failed',
                    message: 'Expected exactly execution (foreground or background) and arguments.'
                  })
                ),
              onSome: envelope =>
                runChangePreview(
                  tool,
                  hook,
                  ToolCallSchema.make({ id: call.id, name: call.name, params: envelope.arguments })
                )
            })
          : runChangePreview(tool, hook, call)

    const approvalPreviews: Record<string, ToolApprovalPreviewer> = Object.fromEntries(
      resolved.flatMap(({ tool }) => {
        const hook = tool.changePreview

        return hook !== undefined && tool.def.approval?.mode === 'manual'
          ? [[tool.def.name, approvalPreviewOf(tool, hook)]]
          : []
      })
    )

    const plans = options.plans
    const interactionHost = options.interactionHost

    // Staged tool plans (ADR 0005): staging and the privileged plan executor exist only with plan
    // storage, receipt-backed review, and one review tool. Applied calls take the single dispatch
    // seam (`executeRegistration`) like any other call, nested under the review call.
    const planResolution: ToolPlanResolution<Context> | undefined =
      plans === undefined || interactionHost === undefined || reviewRegistration === undefined
        ? undefined
        : {
            store: plans.store,
            maxCalls: positiveInteger(plans.maxCalls) ?? defaultToolPlanMaxCalls,
            maxArgsBytes: positiveInteger(plans.maxArgsBytes) ?? defaultToolPlanMaxArgsBytes,
            host: interactionHost,
            context,
            reviewToolName: reviewRegistration.tool.def.name,
            planId: call => (plans.planId === undefined ? call.id : plans.planId({ call })),
            stageableTools: stageableRegistrations.map(nestedToolOf),
            stageable: name =>
              stageableRegistrations.find(item => item.tool.def.name === name)?.tool,
            nestedAccess: name =>
              nestedRegistrations.find(item => item.tool.def.name === name)?.tool.access,
            businessCall: (registration, call) =>
              omitNullOptionalToolCallArguments(registration.def.parameters, call),
            changePreview: changePreviewOf,
            execute: (registration, call, parentCallId) =>
              Option.match(
                Arr.findFirst(stageableRegistrations, item => item.tool === registration),
                {
                  onNone: () => Effect.fail(missingToolError(call.name)),
                  // Applied plan calls are reviewed writes: they keep their tool's access.
                  onSome: match =>
                    executeRegistration(match, call, undefined, parentCallId, { staged: true })
                }
              ),
            ledgered:
              ledger === undefined
                ? undefined
                : (registration, call, parentCallId) => {
                    const match = stageableRegistrations.find(item => item.tool === registration)

                    // The same question `executeRegistration` asks for an applied (staged) call.
                    return (
                      match !== undefined &&
                      ledger.isLedgered(
                        ledgerPolicyInput(match, call, registration.access, parentCallId)
                      )
                    )
                  },
            listNested: ledger === undefined ? undefined : ledger.store.list,
            // The apply fence: one ledger entry per review call (whatever the ledger policy), so
            // a redelivered execution waits for an in-flight apply instead of guessing.
            fence:
              ledger === undefined
                ? undefined
                : fence =>
                    executeLedgered({
                      options: ledger,
                      call: fence.call,
                      parentKey: undefined,
                      execute: fence.execute,
                      abandonedResult: fence.abandonedResult,
                      inFlightTimeoutResult: fence.inFlightTimeoutResult
                    })
          }

    const boundPlanReview =
      planResolution === undefined || reviewRegistration?.tool.planReview === undefined
        ? undefined
        : reviewRegistration.tool.planReview(makeToolPlanRuntime(planResolution))

    // Effective interaction handlers: plan review handlers exist only when plans are bound.
    const interactionOf = (
      tool: ToolRegistration<Context> | undefined
    ): InteractionToolRegistration<Context> | undefined =>
      tool === undefined
        ? undefined
        : tool.planReview === undefined
          ? tool.interaction
          : tool === reviewRegistration?.tool
            ? boundPlanReview
            : undefined

    const interactions: Record<string, ResolvedInteractionTool> = Object.fromEntries(
      resolved.flatMap(({ tool }) => {
        const handler = interactionOf(tool)

        return tool.def.interaction !== undefined &&
          handler !== undefined &&
          interactionHost !== undefined
          ? [
              [
                tool.def.name,
                {
                  def: tool.def,
                  validateCall: withArguments(tool.def)(handler.validateCall),
                  validateResponse: handler.validateResponse,
                  actionIds: Object.keys(handler.actions),
                  validateAction: ({ actionId, data, call }) => {
                    const action = Object.hasOwn(handler.actions, actionId)
                      ? handler.actions[actionId]
                      : undefined

                    return action === undefined
                      ? Effect.fail(
                          new InteractionValidationError({ message: 'Unknown interaction action' })
                        )
                      : (action.validate?.({
                          data,
                          context,
                          call: omitNullOptionalToolCallArguments(tool.def.parameters, call)
                        }) ?? Effect.void)
                  }
                }
              ]
            ]
          : []
      })
    )

    const codeModeOnlyNames = resolved.flatMap(item =>
      item.tool.def.callableBy === 'codemode' ? [item.tool.def.name] : []
    )

    if (
      codeModeOnlyNames.length > 0 &&
      !resolved.some(item => item.tool.nestedToolAccess === true)
    ) {
      yield* Effect.logWarning(
        `Code-mode-only tools are unreachable from model steps without a nested tool access registration (host-run scripts reach them through nestedExecutor): ${codeModeOnlyNames.join(', ')}`
      )
    }

    // Stage-only tools are reachable only through `stage()`, which needs staging.
    const unstageableStageOnlyNames = resolved.flatMap(item =>
      isStageOnlyRegistration(item.tool) && stagingDescription === undefined
        ? [item.tool.def.name]
        : []
    )

    if (unstageableStageOnlyNames.length > 0) {
      yield* Effect.logWarning(
        `Stage-only tools are unreachable without staged tool plans: ${unstageableStageOnlyNames.join(', ')}`
      )
    }

    const executionInput = (
      tool: ToolRegistration<Context>,
      call: ToolCall,
      ledgerCall: ToolCall,
      idempotencyKey: string | undefined
    ): ToolExecutionInput<Context> => {
      const input: ToolExecutionInputFields<Context> = { call, context }

      // Nested calls belong to the original (ledger) call, whatever argument normalization did.
      if (tool.nestedToolAccess === true) input.nested = nestedFor(ledgerCall)

      if (idempotencyKey !== undefined) input.idempotencyKey = idempotencyKey

      return input
    }

    // Typed outputs store their file fields through this resolution's capture (ADR 0013), never
    // through one an enclosing resolution provided.
    const fileCapture = makeToolFileCapture(options.files)

    const checkedOutput =
      (tool: ToolRegistration<Context>) =>
      (result: ToolResult): Effect.Effect<ToolResult> =>
        checkToolResultOutput(tool.def.name, tool.decodeOutput, result)

    // The single ledger seam: top-level and nested calls of ordinary registrations pass here.
    // Input and interaction tools keep their own HITL receipts and are never ledgered.
    const executeRegistration = (
      match: ResolvedRegistration<Context>,
      call: ToolCall,
      executionOptions?: ToolExecutionOptions,
      parentCallId?: string,
      dispatch: { readonly staged?: true } = {}
    ): Effect.Effect<ToolResult, ToolError> => {
      if (match.tool.def.input !== undefined) {
        return Effect.fail(
          new ToolError({
            tool: call.name,
            cause: 'unavailable',
            message: `Input tool "${call.name}" requires user input and cannot execute directly.`
          })
        )
      }

      if (match.tool.def.interaction !== undefined) {
        return executeInteractionTool({
          registration: match.tool,
          handler: interactionOf(match.tool),
          call,
          context,
          ref: executionOptions?.interaction,
          host: options.interactionHost,
          files: options.files
        }).pipe(Effect.provideService(ToolFileCapture, fileCapture))
      }

      if (ledger === undefined) return runRegistration(match, call, undefined)

      const idempotencyKey = toolIdempotencyKey(ledger.store.scope, call.id)

      const access =
        dispatch.staged === true
          ? Effect.succeed(match.tool.access)
          : effectiveCallAccess(match.tool, call)

      return Effect.flatMap(access, callAccess => {
        return ledger.isLedgered(ledgerPolicyInput(match, call, callAccess, parentCallId))
          ? executeLedgered({
              options: ledger,
              call,
              parentKey: parentCallId,
              execute: runRegistration(match, call, idempotencyKey),
              typed: match.tool.def.outputSchema !== undefined,
              abandonedResult: match.tool.abandonedResult,
              // A staging call may have saved its plan before it was abandoned (ADR 0005).
              abandonedPlan:
                planResolution !== undefined && match.tool.nestedToolAccess === true
                  ? savedToolPlanRef(planResolution, call)
                  : undefined
            })
          : runRegistration(match, call, idempotencyKey)
      })
    }

    // Every registration result passes file capture and the typed-result boundary before the
    // ledger, transcript or scripts.
    const runRegistration = (
      match: ResolvedRegistration<Context>,
      call: ToolCall,
      idempotencyKey: string | undefined
    ): Effect.Effect<ToolResult, ToolError> =>
      runRegistrationUncaptured(match, call, idempotencyKey).pipe(
        Effect.flatMap(result => captureToolResultFiles(result, options.files)),
        Effect.flatMap(checkedOutput(match.tool))
      )

    const runRegistrationUncaptured = (
      match: ResolvedRegistration<Context>,
      call: ToolCall,
      idempotencyKey: string | undefined
    ): Effect.Effect<ToolResult, ToolError> => {
      const host = options.backgroundHost
      const validate = match.tool.validate
      const def = match.tool.def

      const executeTool = (businessCall: ToolCall) =>
        match.tool
          .execute(executionInput(match.tool, businessCall, call, idempotencyKey))
          .pipe(Effect.provideService(ToolFileCapture, fileCapture))

      return activated(match.tool) && host !== undefined && validate !== undefined
        ? executeBackgroundTool({
            request: call,
            context,
            host,
            businessCall: businessCall =>
              omitNullOptionalToolCallArguments(def.parameters, businessCall),
            validate: businessCall =>
              validate(businessCall).pipe(
                Effect.catchIf(
                  (error): error is InvalidToolParamsError =>
                    error instanceof InvalidToolParamsError,
                  error =>
                    Effect.succeed(
                      modelVisibleToolErrorResult(
                        businessCall,
                        modelVisibleToolError({
                          tool: error.tool,
                          message: error.message,
                          reason: 'validation'
                        })
                      )
                    )
                )
              ),
            execute: executeTool
          })
        : businessCallFor(def, call).pipe(Effect.flatMap(executeTool))
    }

    // Model-facing dispatch: codemode-only tools are unknown here (fail closed as not found).
    const execute = (call: ToolCall, executionOptions?: ToolExecutionOptions) => {
      if (executionOptions?.interaction !== undefined) {
        const registration = resolved.find(item => item.tool.def.name === call.name)?.tool

        return executeInteractionTool({
          registration,
          handler: interactionOf(registration),
          call,
          context,
          ref: executionOptions.interaction,
          host: options.interactionHost,
          files: options.files
        }).pipe(Effect.provideService(ToolFileCapture, fileCapture))
      }

      return Option.match(
        Arr.findFirst(
          resolved,
          item => item.tool.def.name === call.name && item.tool.def.callableBy !== 'codemode'
        ),
        {
          onNone: () => Effect.fail(missingToolError(call.name)),
          onSome: match => executeRegistration(match, call, executionOptions)
        }
      )
    }

    const nestedAccess: NestedToolExecutor['access'] = call =>
      Option.match(
        Arr.findFirst(nestedRegistrations, item => item.tool.def.name === call.name),
        {
          onNone: () => Effect.succeed(undefined),
          onSome: match => effectiveCallAccess(match.tool, call)
        }
      )

    const nestedFor = (parent: ToolCall): NestedToolExecutor => {
      const executor: NestedToolExecutorFields = {
        tools: nestedTools,
        execute: nestedExecute(parent.id),
        access: nestedAccess
      }

      if (planResolution !== undefined)
        executor.staging = makeToolPlanStaging(planResolution, parent)

      return executor
    }

    // Host-run scripts: no parent tool call, so no staging (plan ids derive from the call).
    const nestedExecutor: ResolvedToolSet['nestedExecutor'] = ({ parentCallId }) => ({
      tools: nestedTools,
      execute: nestedExecute(parentCallId),
      access: nestedAccess
    })

    const nestedExecute =
      (parentCallId: string): NestedToolExecutor['execute'] =>
      call =>
        Option.match(
          Arr.findFirst(nestedRegistrations, item => item.tool.def.name === call.name),
          {
            onNone: () => {
              const known = resolved.some(item => item.tool.def.name === call.name)

              return Effect.succeed(
                modelVisibleToolErrorResult(
                  call,
                  modelVisibleToolError({
                    tool: call.name,
                    reason: known ? 'unavailable' : 'not_found',
                    message: known
                      ? `Tool is not callable from code mode: ${call.name}`
                      : `Tool is not configured: ${call.name}`
                  })
                )
              )
            },
            onSome: match =>
              executeRegistration(match, call, undefined, parentCallId).pipe(
                Effect.catchTag('ToolError', error =>
                  Effect.succeed(
                    makeErrorToolResult({ toolCallId: call.id, content: error.message })
                  )
                )
              )
          }
        )

    const toolSet: ResolvedToolSet = {
      tools,
      metadata,
      execute,
      inputs,
      interactions,
      interactionHost: options.interactionHost,
      approvalPreviews,
      instructions,
      nestedExecutor
    }

    return planResolution === undefined
      ? toolSet
      : {
          ...toolSet,
          plans: {
            store: planResolution.store,
            reviewToolName: planResolution.reviewToolName,
            preview: previewToolPlanWith(planResolution),
            previewStored: previewStoredToolPlanWith(planResolution)
          }
        }
  })

export const makeToolExecutorLayer = (toolSet: ResolvedToolSet) =>
  Layer.succeed(ToolExecutor, ToolExecutor.of({ execute: toolSet.execute }))
