import {
  Array as Arr,
  Clock,
  Data,
  Deferred,
  Effect,
  Match,
  Option,
  Predicate,
  Ref,
  Stream,
  Struct
} from 'effect'
import * as Schema from 'effect/Schema'
import {
  AgentAwaitingInput,
  AgentEnd,
  AgentRetry,
  AgentStart,
  AssistantMessageEvent,
  UsageUpdate,
  addAgentUsage,
  contentParts,
  contentPreview,
  decodeBackgroundToolInput,
  LLMReasoningDelta as AgentLLMReasoningDelta,
  LLMReasoningReplay as AgentLLMReasoningReplay,
  LLMStreamEnd,
  LLMStreamStart,
  LLMTextDelta as AgentLLMTextDelta,
  ToolExecutionAccepted,
  ToolExecutionCompleted,
  ToolExecutionError,
  ToolExecutionStarted,
  ToolApprovalRequested,
  ToolInputEnd,
  ToolInputDelta,
  ToolInputStart,
  InputRequest,
  InputRequested,
  inputRequestId,
  formatInputResponseContent,
  inputResponseStructuredContent,
  InteractionRequest,
  InteractionRequested,
  interactionRequestId,
  InteractionResponse,
  QuestionRequested,
  ProviderToolResult,
  QuestionRequest,
  QuestionToolParams,
  formatQuestionResponseContent,
  hitlResponseEvent,
  questionResponseStructuredContent,
  isSubagentAcceptedToolResult,
  isSubagentObservationToolResult,
  makeSubagentRunId,
  declaredToolDefs,
  providerToolDefs,
  ToolApprovalRequest,
  toolResultMessageFromResult,
  SubagentCompleted,
  SubagentStarted,
  assistantHostToolCalls,
  type ToolCall,
  type AgentReasoningEffort,
  type HitlRequest,
  type HitlResponse,
  type InputToolHandler,
  type InteractionRef,
  type InteractionPreflight,
  type InteractionReceipt,
  type InteractionHost,
  type QuestionPrompt,
  type QuestionResponse,
  type ToolApprovalPreviewer,
  type ToolApprovalResponse,
  type ToolChangePreview,
  ToolResult,
  TurnEnd,
  TurnStart,
  zeroAgentUsage,
  type AgentEvent,
  type AgentErrorCode,
  type AgentMessage,
  type AgentUsage,
  type AgentModelCapabilities,
  type ToolDef
} from '@yolk-sdk/agent/protocol'
import { questionToolName, subagentToolName, validInteractionReceipt } from '../protocol/tool.ts'
import { truncateCodePoints } from '../protocol/bounded-text.ts'
import {
  toolChangePreviewMaxErrorChars,
  type ToolChangePreviewFailure
} from '../protocol/change-preview.ts'
import {
  recordToolArgumentsInput,
  withToolArgumentsErrorHint
} from '../protocol/tool-argument-hints.ts'
import { accumulateAssistantMessage, collectToolCalls } from './accumulator.ts'
import {
  AbortError,
  LLMError,
  type AgentLoopError,
  type LLMProviderError,
  ToolError
} from './error.ts'
import type { LLMEvent } from './llm-event.ts'
import { withInstructionMessages, type RunInstruction } from './instructions.ts'
import { ContextTransformer, type ContextTransformResult } from './services/context-transformer.ts'
import { LLMProvider, type LLMRequest } from './services/llm-provider.ts'
import { LoopConfig, type LoopConfigSettings } from './services/loop-config.ts'
import { ToolExecutor, unavailableToolExecutor } from './services/tool-executor.ts'

export type AgentLoopRunId = string

export type RunConfig = {
  readonly messages: ReadonlyArray<AgentMessage>
  readonly systemPrompt: string
  readonly tools: ReadonlyArray<ToolDef>
  /** Host instructions kept current in the conversation (ADR 0007), for example
   * `ResolvedToolSet.instructions`: before each model request a changed one is appended as a
   * user-role instruction message, never rewriting earlier messages.
   */
  readonly instructions?: ReadonlyArray<RunInstruction>
  readonly hitlResponses?: ReadonlyArray<HitlResponse>
  /** Server-side input validators by tool name (from ResolvedToolSet.inputs). */
  readonly inputs?: Readonly<Record<string, InputToolHandler>>
  /** Server-side interaction preflight by tool name (from ResolvedToolSet.interactions).
   * Without them, interaction tools fail closed without prompting or dispatching.
   */
  readonly interactions?: Readonly<Record<string, InteractionPreflight>>
  readonly interactionHost?: InteractionHost
  /** Change previewers of approval-gated tools by tool name (from
   * ResolvedToolSet.approvalPreviews): pending approval requests carry their preview.
   */
  readonly approvalPreviews?: Readonly<Record<string, ToolApprovalPreviewer>>
  /** The requests of the pause being resumed (`AgentAwaitingInput.requests`). An unanswered
   * approval request listed here stays pending even when its tool no longer requires approval.
   */
  readonly awaitingRequests?: ReadonlyArray<HitlRequest>
  /** Whether the transcript's pending tool calls resume a pause. Default: they do when
   * `hitlResponses`, `awaitingRequests` or an `interactionHost` is given (otherwise a new model
   * turn runs). `true` resumes them even without responses; `false` prepares them as a fresh
   * batch (current policy, no recorded approval responses consulted).
   */
  readonly resume?: boolean
  readonly model: string
  readonly reasoningEffort?: AgentReasoningEffort
  readonly capabilities?: AgentModelCapabilities
  /** Forwarded as `LLMRequest.cacheKey` on every model request of this run. */
  readonly cacheKey?: string
}

/**
 * One model step for durable hosts. They append and persist `instructionMessages(...)` before
 * the step themselves (ADR 0007), so `instructions` is not accepted here: a step cannot report
 * messages it appended, and they would be re-appended, unpersisted, on every step.
 */
export type ModelTurnConfig = Omit<RunConfig, 'instructions'> & {
  readonly instructions?: never
  readonly turn: number
}

export type ToolBatchConfig = {
  readonly calls: ReadonlyArray<ToolCall>
  readonly tools?: ReadonlyArray<ToolDef>
  readonly hitlResponses?: ReadonlyArray<HitlResponse>
  /** Server-side input validators by tool name (from ResolvedToolSet.inputs). */
  readonly inputs?: Readonly<Record<string, InputToolHandler>>
  /** Server-side interaction preflight by tool name (from ResolvedToolSet.interactions). */
  readonly interactions?: Readonly<Record<string, InteractionPreflight>>
  readonly interactionHost?: InteractionHost
  /** Change previewers of approval-gated tools by tool name (from
   * ResolvedToolSet.approvalPreviews).
   */
  readonly approvalPreviews?: Readonly<Record<string, ToolApprovalPreviewer>>
  /** The requests of the pause being resumed (`AgentAwaitingInput.requests`). An unanswered
   * approval request listed here stays pending even when its tool no longer requires approval.
   * A batch with `awaitingRequests` or any `hitlResponses` is a resume (recorded answers win
   * over the current policy); pass only the responses of the batch being resumed, or set
   * `resume`.
   */
  readonly awaitingRequests?: ReadonlyArray<HitlRequest>
  /** Whether this batch resumes a pause (default: `awaitingRequests` given, or any
   * `hitlResponses`). Set `false` for a new model turn's batch even when passing responses: a
   * provider may reuse call ids, and only a resume lets recorded answers override the policy.
   */
  readonly resume?: boolean
  readonly model?: string
  readonly createdMessages?: ReadonlyArray<AgentMessage>
  readonly turn?: number
  readonly usage?: AgentUsage
}

type SubagentCallMetadata = {
  readonly subagentRunId: string
  readonly subagentType: string
  readonly description: string
}

const objectField = (input: unknown, key: string): string | undefined => {
  if (!Predicate.isObjectOrArray(input)) {
    return undefined
  }

  const value: unknown = Object.getOwnPropertyDescriptor(input, key)?.value

  return Predicate.isString(value) ? value : undefined
}

const nonEmptyStringField = (value: string | undefined): string | undefined =>
  value !== undefined && value.trim().length > 0 ? value : undefined

const subagentCallMetadata = (call: ToolCall): SubagentCallMetadata | undefined => {
  if (call.name !== subagentToolName) {
    return undefined
  }

  const subagentType = nonEmptyStringField(objectField(call.params, 'subagent_type'))
  const description = nonEmptyStringField(objectField(call.params, 'description'))

  if (subagentType === undefined || description === undefined) {
    return undefined
  }

  return {
    subagentRunId: makeSubagentRunId(call.id),
    subagentType,
    description
  }
}

const subagentStartedEvent = (input: {
  readonly call: ToolCall
  readonly model: string
  readonly startedAtMs: number
}) => {
  const metadata = subagentCallMetadata(input.call)

  return metadata === undefined
    ? undefined
    : SubagentStarted.make({
        parentToolCallId: input.call.id,
        subagentRunId: metadata.subagentRunId,
        subagentType: metadata.subagentType,
        description: metadata.description,
        model: input.model,
        createdAtMs: input.startedAtMs
      })
}

const subagentCompletedEvent = (input: {
  readonly call: ToolCall
  readonly result: ToolResult
  readonly model: string
  readonly startedAtMs: number
  readonly endedAtMs: number
}) => {
  const metadata = subagentCallMetadata(input.call)

  return metadata === undefined ||
    isSubagentAcceptedToolResult(input.call.id, input.result) ||
    isSubagentObservationToolResult(input.call.id, input.result)
    ? undefined
    : SubagentCompleted.make({
        parentToolCallId: input.call.id,
        subagentRunId: metadata.subagentRunId,
        subagentType: metadata.subagentType,
        description: metadata.description,
        model: input.model,
        status: input.result.isError === true ? 'error' : 'completed',
        durationMs: Math.max(0, input.endedAtMs - input.startedAtMs),
        summary: contentPreview(input.result.content),
        createdAtMs: input.endedAtMs
      })
}

const toolCompletionEvents = (input: {
  readonly call: ToolCall
  readonly result: ToolResult
  readonly model: string
  readonly startedAtMs: number
  readonly endedAtMs: number
}): ReadonlyArray<AgentEvent> => {
  if (input.result.acceptance !== undefined) {
    return [
      ToolExecutionAccepted.make({
        call: input.call,
        result: input.result,
        createdAtMs: input.endedAtMs
      })
    ]
  }

  const completed = subagentCompletedEvent(input)

  const toolCompleted = ToolExecutionCompleted.make({
    call: input.call,
    result: input.result,
    createdAtMs: input.endedAtMs
  })

  return completed === undefined ? [toolCompleted] : [toolCompleted, completed]
}

const toolErrorResult = (call: ToolCall, error: ToolError) =>
  ToolResult.make({
    toolCallId: call.id,
    content: error.message,
    isError: true
  })

const toolErrorEvents = (input: {
  readonly call: ToolCall
  readonly error: ToolError
  readonly model: string
  readonly startedAtMs: number
  readonly endedAtMs: number
}): ReadonlyArray<AgentEvent> => [
  ToolExecutionError.make({
    call: input.call,
    message: input.error.message,
    code: toolErrorCode(input.error),
    createdAtMs: input.endedAtMs
  }),
  ...toolCompletionEvents({
    call: input.call,
    result: toolErrorResult(input.call, input.error),
    model: input.model,
    startedAtMs: input.startedAtMs,
    endedAtMs: input.endedAtMs
  })
]

const unsupportedInputError = (message: string) =>
  new LLMError({
    cause: 'validation_error',
    message,
    retryable: false
  })

const validateContent = (message: AgentMessage, capabilities: AgentModelCapabilities) =>
  Effect.forEach(contentPartsFromMessage(message), part =>
    Match.value(part).pipe(
      Match.tag('Text', () =>
        capabilities.input.text
          ? Effect.void
          : Effect.fail(unsupportedInputError('Text input is not supported by this model'))
      ),
      Match.tag('Image', () =>
        capabilities.input.image
          ? Effect.void
          : Effect.fail(unsupportedInputError('Image input is not supported by this model'))
      ),
      Match.tag('Document', () =>
        capabilities.input.document
          ? Effect.void
          : Effect.fail(unsupportedInputError('Document input is not supported by this model'))
      ),
      Match.tag('Audio', () =>
        capabilities.input.audio
          ? Effect.void
          : Effect.fail(unsupportedInputError('Audio input is not supported by this model'))
      ),
      // Files lower to their text label, never as a provider attachment.
      Match.tag('File', () =>
        capabilities.input.text
          ? Effect.void
          : Effect.fail(unsupportedInputError('Text input is not supported by this model'))
      ),
      Match.exhaustive
    )
  )

const contentPartsFromMessage = (message: AgentMessage) =>
  Match.value(message).pipe(
    Match.tag('User', 'ToolResult', current => contentParts(current.content)),
    Match.tag('Assistant', current =>
      current.parts.flatMap(part =>
        Predicate.isTagged(part, 'Text') ? contentParts(part.content) : []
      )
    ),
    Match.exhaustive
  )

const validateCapabilities = (
  config: RunConfig,
  messages: ReadonlyArray<AgentMessage>
): Effect.Effect<void, LLMError> => {
  const capabilities = config.capabilities

  if (capabilities === undefined) {
    return Effect.void
  }

  if (!capabilities.tools && providerToolDefs(config.tools).length > 0) {
    return Effect.fail(unsupportedInputError('Tools are not supported by this model'))
  }

  if (!capabilities.reasoning && config.reasoningEffort !== undefined) {
    return Effect.fail(unsupportedInputError('Reasoning effort is not supported by this model'))
  }

  return Effect.forEach(messages, message => validateContent(message, capabilities)).pipe(
    Effect.asVoid
  )
}

const toLlmEvent = (event: LLMEvent): ReadonlyArray<AgentEvent> =>
  Match.value(event).pipe(
    Match.tag('TextDelta', current => [AgentLLMTextDelta.make({ text: current.text })]),
    Match.tag('ReasoningDelta', current => [AgentLLMReasoningDelta.make({ text: current.text })]),
    Match.tag('ReasoningReplay', current => [
      AgentLLMReasoningReplay.make({ replay: current.replay })
    ]),
    Match.tag('ToolCall', current => [ToolInputEnd.make({ call: current.call })]),
    Match.tag('ToolInputStart', current => [
      ToolInputStart.make({ id: current.id, name: current.name })
    ]),
    Match.tag('ToolInputDelta', current => [
      ToolInputDelta.make({ id: current.id, delta: current.delta })
    ]),
    Match.tag('ProviderToolResult', current => [
      ProviderToolResult.make({ call: current.call, result: current.result })
    ]),
    Match.tag('Usage', current => [UsageUpdate.make({ usage: current.usage })]),
    Match.tag('Done', () => []),
    Match.exhaustive
  )

const isLlmEvent = (event: LLMEvent | AgentEvent | AgentRetry): event is LLMEvent =>
  Match.value(event).pipe(
    Match.tag(
      'TextDelta',
      'ReasoningDelta',
      'ReasoningReplay',
      'Done',
      'ToolCall',
      'ToolInputStart',
      'ToolInputDelta',
      'ProviderToolResult',
      'Usage',
      () => true
    ),
    Match.orElse(() => false)
  )

type TurnStreamInput = {
  readonly config: RunConfig
  readonly contextTransformer: {
    readonly transform: (
      messages: ReadonlyArray<AgentMessage>
    ) => Effect.Effect<ContextTransformResult, AgentLoopError>
  }
  readonly loopConfig: LoopConfigSettings
  readonly provider: {
    readonly stream: (request: LLMRequest) => Stream.Stream<LLMEvent, LLMProviderError>
  }
  readonly executor: {
    readonly execute: (
      call: ToolCall,
      options?: { readonly interaction?: InteractionRef }
    ) => Effect.Effect<ToolResult, ToolError>
  }
  readonly currentMessages: ReadonlyArray<AgentMessage>
  readonly createdMessages: Ref.Ref<ReadonlyArray<AgentMessage>>
  readonly usage: Ref.Ref<AgentUsage>
  readonly turn: number
}

const maxUnhintedRetryDelayMs = 30_000

const maxHintedRetryDelayMs = 2_147_483_647

const validDelayMs = (delayMs: number) =>
  Number.isFinite(delayMs) && delayMs >= 0 ? Math.floor(delayMs) : undefined

const hintedRetryDelayMs = (error: LLMError) => {
  const delayMs = error.provider?.retryAfterMs
  const validDelay = delayMs === undefined ? undefined : validDelayMs(delayMs)

  return validDelay === undefined ? undefined : Math.min(validDelay, maxHintedRetryDelayMs)
}

const retryDelayMs = (baseDelayMs: number, attempt: number, error: LLMError) => {
  const hintedDelay = hintedRetryDelayMs(error)

  if (hintedDelay !== undefined) {
    return hintedDelay
  }

  const delayMs = validDelayMs(baseDelayMs * 2 ** Math.max(0, attempt - 1)) ?? 0

  return Math.min(delayMs, maxUnhintedRetryDelayMs)
}

const retryReason = (error: LLMError): AgentErrorCode => error.cause

const retrySleep = (delayMs: number) =>
  delayMs === 0 ? Effect.void : Effect.sleep(`${delayMs} millis`)

const failAgentLoopError = (
  error: AgentLoopError
): Stream.Stream<LLMEvent | AgentRetry, AgentLoopError> => Stream.fail(error)

const sleepStream = (delayMs: number): Stream.Stream<LLMEvent | AgentRetry, AgentLoopError> =>
  Stream.fromEffect(retrySleep(delayMs)).pipe(Stream.flatMap(() => Stream.empty))

/** No model output before the deadline: retryable once, final after a retry or with none left. */
const firstEventTimeoutError = (timeoutMs: number, retryable: boolean) =>
  new LLMError({
    cause: 'provider_error',
    message: retryable
      ? `The model sent nothing within ${timeoutMs} ms (first-event deadline)`
      : `The model sent nothing within ${timeoutMs} ms (first-event deadline), with no retry left`,
    retryable,
    responseIssue: 'first_event_timeout'
  })

/**
 * Whether an event is the model's output, which ends the first-event deadline: anything but
 * `Usage`. A protocol's envelope yields no output (Chat Completions' empty role delta, Responses'
 * `response.created` and a reasoning item), except Messages' `message_start`, whose usage Yolk
 * reports as a `Usage` event before any output.
 */
const isModelOutput = (event: LLMEvent) => !Predicate.isTagged(event, 'Usage')

/**
 * Fails `stream` with `onTimeout` when it yields no model output (`isModelOutput`) within
 * `timeoutMs`, interrupting the pending pull, which cancels the request. Once it yielded some, the
 * deadline is gone. `Usage` before the first output is held back until that output, and dropped
 * with a stalled attempt, so a retried request's usage is counted once. A non-finite or
 * non-positive `timeoutMs` sets no deadline and changes nothing.
 */
const withFirstEventDeadline = (
  stream: Stream.Stream<LLMEvent, LLMProviderError>,
  timeoutMs: number,
  onTimeout: () => LLMError
): Stream.Stream<LLMEvent, LLMProviderError> =>
  !Number.isFinite(timeoutMs) || timeoutMs <= 0
    ? stream
    : Stream.unwrap(
        Effect.gen(function* () {
          const firstOutput = yield* Deferred.make<void>()
          const heldUsage = yield* Ref.make<ReadonlyArray<LLMEvent>>([])

          const release = (event: LLMEvent) =>
            Effect.gen(function* () {
              if (yield* Deferred.isDone(firstOutput)) return [event]

              if (!isModelOutput(event)) {
                yield* Ref.update(heldUsage, held => [...held, event])

                return []
              }

              yield* Deferred.succeed(firstOutput, undefined)

              return [...(yield* Ref.getAndSet(heldUsage, [])), event]
            })

          return stream.pipe(
            Stream.mapEffect(release),
            Stream.flatMap(Stream.fromIterable),
            // A stream that ended with usage only (no output) still reports it.
            Stream.concat(Stream.fromIterableEffect(Ref.getAndSet(heldUsage, []))),
            Stream.interruptWhen(
              Effect.sleep(`${timeoutMs} millis`).pipe(
                Effect.andThen(Deferred.isDone(firstOutput)),
                Effect.flatMap(yielded => (yielded ? Effect.never : Effect.fail(onTimeout())))
              )
            )
          )
        })
      )

const withProviderRetries = (
  makeStream: () => Stream.Stream<LLMEvent, LLMProviderError>,
  loopConfig: TurnStreamInput['loopConfig'],
  attempt: number,
  stalledBefore: boolean
): Stream.Stream<LLMEvent | AgentRetry, AgentLoopError> =>
  Stream.unwrap(
    Ref.make(false).pipe(
      Effect.map(emittedProviderEvent => {
        // Opt-in: unset, no deadline (`defaultFirstEventTimeoutMs` is the suggested value).
        const timeoutMs = loopConfig.firstEventTimeoutMs ?? Number.POSITIVE_INFINITY

        // One retry of a stall, within the budget: the second stall, or a stall with no retry
        // left, is final (`retryable: false`), so a host can switch to its fallback model.
        const stallRetryable = !stalledBefore && attempt <= loopConfig.maxRetries

        return withFirstEventDeadline(makeStream(), timeoutMs, () =>
          firstEventTimeoutError(timeoutMs, stallRetryable)
        ).pipe(
          Stream.tap(() => Ref.set(emittedProviderEvent, true)),
          Stream.catchTags({
            LLMError: error =>
              Stream.unwrap(
                Ref.get(emittedProviderEvent).pipe(
                  Effect.map(emitted => {
                    if (
                      emitted ||
                      !error.retryable ||
                      error.cause === 'context_overflow' ||
                      attempt > loopConfig.maxRetries
                    ) {
                      return failAgentLoopError(error)
                    }

                    const stalled = error.responseIssue === 'first_event_timeout'
                    const delayMs = retryDelayMs(loopConfig.retryBaseDelayMs, attempt, error)

                    type AgentRetryFields = {
                      attempt: number
                      reason: ReturnType<typeof retryReason>
                      delayMs: number
                      message: string
                      provider?: LLMError['provider']
                    }

                    const retryFields: AgentRetryFields = {
                      attempt,
                      reason: retryReason(error),
                      delayMs,
                      message: error.message
                    }

                    if (error.provider !== undefined) {
                      retryFields.provider = error.provider
                    }

                    // Observable beside the retry event: how long the stream stayed silent.
                    const logStall = stalled
                      ? Effect.logWarning('Provider stream sent no output before the deadline', {
                          firstEventTimeoutMs: timeoutMs,
                          attempt
                        })
                      : Effect.void

                    return Stream.fromEffect(logStall).pipe(
                      Stream.drain,
                      Stream.concat(Stream.make(AgentRetry.make(retryFields))),
                      Stream.concat(sleepStream(delayMs)),
                      Stream.concat(
                        withProviderRetries(
                          makeStream,
                          loopConfig,
                          attempt + 1,
                          stalledBefore || stalled
                        )
                      )
                    )
                  })
                )
              ),
            AbortError: failAgentLoopError,
            FauxExhaustedError: failAgentLoopError
          })
        )
      })
    )
  )

const makeToolExecutionStream = (
  executor: TurnStreamInput['executor'],
  call: ToolCall,
  model: string,
  interaction?: InteractionRef
): Stream.Stream<AgentEvent, AgentLoopError> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const startedAtMs = yield* Clock.currentTimeMillis
      const started = subagentStartedEvent({ call, model, startedAtMs })

      const startEvents: ReadonlyArray<AgentEvent> =
        started === undefined
          ? [ToolExecutionStarted.make({ call, createdAtMs: startedAtMs })]
          : [ToolExecutionStarted.make({ call, createdAtMs: startedAtMs }), started]

      return Stream.fromIterable(startEvents).pipe(
        Stream.concat(
          Stream.fromEffect(
            executor.execute(call, interaction === undefined ? undefined : { interaction }).pipe(
              Effect.flatMap(result =>
                Clock.currentTimeMillis.pipe(
                  Effect.map(endedAtMs =>
                    toolCompletionEvents({
                      call,
                      result,
                      model,
                      startedAtMs,
                      endedAtMs
                    })
                  )
                )
              )
            )
          ).pipe(
            Stream.flatMap(Stream.fromIterable),
            Stream.catchTag('ToolError', error =>
              Stream.fromEffect(Clock.currentTimeMillis).pipe(
                Stream.flatMap(endedAtMs =>
                  Stream.fromIterable(
                    toolErrorEvents({
                      call,
                      error,
                      model,
                      startedAtMs,
                      endedAtMs
                    })
                  )
                )
              )
            )
          )
        )
      )
    })
  )

type IndexedToolResultMessage = {
  readonly index: number
  readonly message: AgentMessage
}

type IndexedToolCall = {
  readonly index: number
  readonly call: ToolCall
}

type PreparedToolCall = Data.TaggedEnum<{
  Execute: {
    readonly index: number
    readonly call: ToolCall
    readonly events: ReadonlyArray<AgentEvent>
    /** Validated interaction dispatch binding. Absent for ordinary tools. */
    readonly interaction?: InteractionRef
  }
  Result: {
    readonly index: number
    readonly call: ToolCall
    readonly result: ToolResult
    readonly events: ReadonlyArray<AgentEvent>
  }
  Pending: {
    readonly request: HitlRequest
    readonly events: ReadonlyArray<AgentEvent>
  }
}>

const PreparedToolCall = Data.taggedEnum<PreparedToolCall>()

export type PreparedToolBatch = {
  readonly callsToExecute: ReadonlyArray<IndexedToolCall>
  readonly resultMessages: ReadonlyArray<IndexedToolResultMessage>
  readonly resultEvents: ReadonlyArray<AgentEvent>
  readonly events: ReadonlyArray<AgentEvent>
  readonly pendingRequests: ReadonlyArray<HitlRequest>
  readonly pendingEvents: ReadonlyArray<AgentEvent>
  /** Validated interaction dispatch bindings by tool-call id. The executor
   * re-validates and admits each binding through the host receipt port;
   * bindings alone grant nothing.
   */
  readonly interactionBindings: ReadonlyMap<string, InteractionRef>
}

type NonEmptyHitlRequests = readonly [HitlRequest, ...Array<HitlRequest>]

const boundedToolConcurrency = (loopConfig: LoopConfigSettings) =>
  Math.max(1, loopConfig.toolConcurrency)

const toolDefFor = (tools: ReadonlyArray<ToolDef>, call: ToolCall) =>
  tools.find(tool => tool.name === call.name)

const approvalRequired = (tools: ReadonlyArray<ToolDef>, call: ToolCall) =>
  toolDefFor(tools, call)?.approval?.mode === 'manual'

// Lossless canonical binding (not a collision-prone hash). Hosts must echo the opaque ID.
const canonicalJson = (value: Schema.Json): string => {
  if (!Predicate.isObjectKeyword(value) || Predicate.isFunction(value)) return JSON.stringify(value)

  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`

  return `{${Object.keys(value)
    .sort()
    .map(
      key =>
        `${JSON.stringify(key)}:${canonicalJson(Object.getOwnPropertyDescriptor(value, key)?.value)}`
    )
    .join(',')}}`
}

/** Activated calls carry a model-chosen execution envelope; invalid envelopes decode to `None`. */
const backgroundEnvelope = (tools: ReadonlyArray<ToolDef>, call: ToolCall) =>
  toolDefFor(tools, call)?.execution === 'background-v1'
    ? decodeBackgroundToolInput(call.params)
    : undefined

/** Legacy foreground ids are unchanged; activated calls bind name, mode, and exact arguments. */
const approvalRequestId = (call: ToolCall, tools: ReadonlyArray<ToolDef>) => {
  const envelope = backgroundEnvelope(tools, call)

  return envelope === undefined || Option.isNone(envelope)
    ? `approval:${call.id}`
    : `approval:${call.id}:background-v1:${canonicalJson({
        name: call.name,
        execution: envelope.value.execution,
        arguments: envelope.value.arguments
      })}`
}

const questionRequestId = (call: ToolCall) => `question:${call.id}`

const matchesApproval = (
  response: ToolApprovalResponse,
  call: ToolCall,
  tools: ReadonlyArray<ToolDef>
) => response.toolCallId === call.id && response.requestId === approvalRequestId(call, tools)

const matchesQuestion = (response: QuestionResponse, call: ToolCall) =>
  response.toolCallId === call.id && response.requestId === questionRequestId(call)

const approvalResponseFor = (
  responses: ReadonlyArray<HitlResponse>,
  call: ToolCall,
  tools: ReadonlyArray<ToolDef>
) =>
  responses.flatMap(response =>
    Predicate.isTagged(response, 'ToolApprovalResponse') && matchesApproval(response, call, tools)
      ? [response]
      : []
  )[0]

/** Resume only: the first denial of this call under another of its approval ids than the
 * current exact one (`approval:<id>` or `approval:<id>:…`, its tool's execution mode changed since
 * the request). It denies, and wins over an exact-match approval (#471). Approvals need the exact
 * id.
 */
const callDenialFor = (
  responses: ReadonlyArray<HitlResponse>,
  call: ToolCall,
  tools: ReadonlyArray<ToolDef>
) => {
  const exactId = approvalRequestId(call, tools)

  return responses.flatMap(response =>
    Predicate.isTagged(response, 'ToolApprovalResponse') &&
    response.decision === 'denied' &&
    response.toolCallId === call.id &&
    response.requestId !== exactId &&
    (response.requestId === `approval:${call.id}` ||
      response.requestId.startsWith(`approval:${call.id}:`))
      ? [response]
      : []
  )[0]
}

const outstandingApprovalFor = (awaiting: ReadonlyArray<HitlRequest>, call: ToolCall) =>
  awaiting.flatMap(request =>
    Predicate.isTagged(request, 'ToolApprovalRequest') && request.toolCallId === call.id
      ? [request]
      : []
  )[0]

const canonicalParams = (params: unknown) =>
  Schema.decodeUnknownOption(Schema.Json)(params).pipe(Option.map(canonicalJson))

const sameParams = (left: unknown, right: unknown) => {
  const leftJson = canonicalParams(left)
  const rightJson = canonicalParams(right)

  return Option.isSome(leftJson) && Option.isSome(rightJson) && leftJson.value === rightJson.value
}

/** The outstanding request, when it still describes this call exactly, without its preview
 * (recomputed only while the tool has a previewer).
 */
const reusableApprovalRequest = (
  outstanding: ToolApprovalRequest | undefined,
  call: ToolCall,
  tools: ReadonlyArray<ToolDef>
) =>
  outstanding !== undefined &&
  outstanding.call.name === call.name &&
  sameParams(outstanding.call.params, call.params) &&
  outstanding.requestId === approvalRequestId(call, tools)
    ? ToolApprovalRequest.make({
        requestId: outstanding.requestId,
        toolCallId: outstanding.toolCallId,
        call,
        policy: outstanding.policy
      })
    : undefined

const questionResponseFor = (responses: ReadonlyArray<HitlResponse>, call: ToolCall) =>
  responses.flatMap(response =>
    Predicate.isTagged(response, 'QuestionResponse') && matchesQuestion(response, call)
      ? [response]
      : []
  )[0]

const toolApprovalRequest = (tools: ReadonlyArray<ToolDef>, call: ToolCall): ToolApprovalRequest =>
  ToolApprovalRequest.make({
    requestId: approvalRequestId(call, tools),
    toolCallId: call.id,
    call,
    policy: toolDefFor(tools, call)?.approval
  })

const deniedToolResult = (call: ToolCall, response: ToolApprovalResponse) => {
  const reason = response.reason ?? 'Denied by user'

  return ToolResult.make({
    toolCallId: call.id,
    content: `Tool call denied: ${reason}`,
    isError: true,
    structuredContent: {
      type: 'tool_approval_denied',
      reason,
      source: response.source
    }
  })
}

const questionToolResult = (
  response: QuestionResponse,
  questions: ReadonlyArray<QuestionPrompt>
) => {
  return ToolResult.make({
    toolCallId: response.toolCallId,
    content: formatQuestionResponseContent(response, questions),
    isError: response.outcome === 'cancelled' ? true : undefined,
    structuredContent: questionResponseStructuredContent(response)
  })
}

const invalidQuestionToolResult = (call: ToolCall, error: Schema.SchemaError) =>
  ToolResult.make({
    toolCallId: call.id,
    content: withToolArgumentsErrorHint(`Invalid question arguments: ${error.message}`, error),
    isError: true,
    structuredContent: { type: 'question_invalid' }
  })

// Model-produced question args decode like `decodeToolArguments` (tools; loop cannot import it):
// the advertised JSON codec, so `null` on optional prompt fields means absent, and unknown keys are
// rejected as the closed advertised schema says. No numeric fields, so no non-finite guard.
const decodeQuestionToolParams = Schema.decodeUnknownEffect(
  Schema.toCodecJson(QuestionToolParams),
  {
    errors: 'all',
    onExcessProperty: 'error'
  }
)

const prepareQuestionCall = (
  call: ToolCall,
  index: number,
  responses: ReadonlyArray<HitlResponse>
): Effect.Effect<PreparedToolCall> =>
  Effect.gen(function* () {
    const decoded = yield* decodeQuestionToolParams(call.params).pipe(
      Effect.tapError(error => Effect.sync(() => recordToolArgumentsInput(error, call.params))),
      Effect.result
    )

    if (Predicate.isTagged(decoded, 'Failure')) {
      return PreparedToolCall.Result({
        index,
        call,
        result: invalidQuestionToolResult(call, decoded.failure),
        events: []
      })
    }

    const response = questionResponseFor(responses, call)

    if (response !== undefined) {
      return PreparedToolCall.Result({
        index,
        call,
        result: questionToolResult(response, decoded.success.questions),
        events: [hitlResponseEvent(response)]
      })
    }

    const request = QuestionRequest.make({
      requestId: questionRequestId(call),
      toolCallId: call.id,
      call,
      questions: decoded.success.questions
    })

    return PreparedToolCall.Pending({
      request,
      events: [QuestionRequested.make({ request })]
    })
  })

/**
 * Approval of one call. A fresh batch (a new model turn) follows the current policy and never
 * consults recorded answers: a provider may reuse call ids, so an earlier answer must never
 * settle a new call (a gated call asks again). A resume batch binds the call to its pause
 * instead, because hosts re-read tool policy at execution and the policy can change between the
 * request and the answer:
 *
 * 1. A recorded answer wins: between exact-match responses, the first settles the call
 *    (`denied`: the denied result, never executed; `approved`: executed). A denial for the same
 *    call under another approval id of that call (`approval:<id>` or `approval:<id>:…`) also
 *    denies, and wins over an exact-match approval (#471): a person who denied it under another
 *    approval id did not consent to it running.
 * 2. Else an outstanding request from the resumed pause (`awaitingRequests`) stays pending: the
 *    same request while it still describes the call (name, canonical params, request id), else a
 *    fresh one.
 * 3. Else the current policy decides: `manual` asks, anything else executes.
 */
const prepareApprovalCall = (input: {
  readonly tools: ReadonlyArray<ToolDef>
  readonly call: ToolCall
  readonly index: number
  readonly responses: ReadonlyArray<HitlResponse>
  readonly awaiting: ReadonlyArray<HitlRequest>
  readonly resume: boolean
}): PreparedToolCall => {
  const { tools, call, index, responses } = input
  const envelope = backgroundEnvelope(tools, call)

  // Never ask a human to approve, or launch, an activated call whose envelope is malformed.
  if (envelope !== undefined && Option.isNone(envelope)) {
    return PreparedToolCall.Result({
      index,
      call,
      events: [],
      result: ToolResult.make({
        toolCallId: call.id,
        isError: true,
        content: 'Expected exactly execution (foreground or background) and arguments.'
      })
    })
  }

  if (!input.resume && !approvalRequired(tools, call)) {
    return PreparedToolCall.Execute({ index, call, events: [] })
  }

  const exact = input.resume ? approvalResponseFor(responses, call, tools) : undefined
  const otherIdDenial = input.resume ? callDenialFor(responses, call, tools) : undefined

  // An exact denial reports its own reason; else a denial under another id beats an approval.
  const response = exact?.decision === 'denied' ? exact : (otherIdDenial ?? exact)

  if (response?.decision === 'denied') {
    return PreparedToolCall.Result({
      index,
      call,
      result: deniedToolResult(call, response),
      events: [hitlResponseEvent(response)]
    })
  }

  if (response !== undefined) {
    return PreparedToolCall.Execute({
      index,
      call,
      events: [hitlResponseEvent(response)]
    })
  }

  const outstanding = input.resume ? outstandingApprovalFor(input.awaiting, call) : undefined

  if (outstanding === undefined && !approvalRequired(tools, call)) {
    return PreparedToolCall.Execute({ index, call, events: [] })
  }

  const request =
    reusableApprovalRequest(outstanding, call, tools) ?? toolApprovalRequest(tools, call)

  return PreparedToolCall.Pending({
    request,
    events: [ToolApprovalRequested.make({ call, request })]
  })
}

/** Most approval change previews one batch computes at once. */
const approvalPreviewConcurrency = 8

type ApprovalPreviewDisplay =
  | { readonly preview: ToolChangePreview }
  | { readonly previewError: ToolChangePreviewFailure }

// A pending approval request with its tool's change preview, or why there is none. A preview
// never blocks the approval: failures and defects become `previewError`; interruption propagates.
const withApprovalPreview = (
  previewers: Readonly<Record<string, ToolApprovalPreviewer>>,
  item: PreparedToolCall
): Effect.Effect<PreparedToolCall> => {
  if (
    !Predicate.isTagged(item, 'Pending') ||
    !Predicate.isTagged(item.request, 'ToolApprovalRequest')
  )
    return Effect.succeed(item)

  const request = item.request

  const previewer = Object.hasOwn(previewers, request.call.name)
    ? previewers[request.call.name]
    : undefined

  if (previewer === undefined) return Effect.succeed(item)

  return Effect.suspend(() => previewer(request.call)).pipe(
    Effect.map((preview): ApprovalPreviewDisplay => ({ preview })),
    Effect.catch(error =>
      Effect.succeed<ApprovalPreviewDisplay>({
        previewError: {
          cause: error.cause,
          message: truncateCodePoints(error.message, toolChangePreviewMaxErrorChars)
        }
      })
    ),
    Effect.tapDefect(defect =>
      Effect.logWarning(`The change preview of ${request.call.name} failed`, defect)
    ),
    Effect.catchDefect(() =>
      Effect.succeed<ApprovalPreviewDisplay>({
        previewError: { cause: 'failed', message: 'The change preview failed.' }
      })
    ),
    Effect.map(display => {
      const previewed = ToolApprovalRequest.make({
        requestId: request.requestId,
        toolCallId: request.toolCallId,
        call: request.call,
        policy: request.policy,
        ...display
      })

      return PreparedToolCall.Pending({
        request: previewed,
        events: [ToolApprovalRequested.make({ call: previewed.call, request: previewed })]
      })
    })
  )
}

// The first valid response settles the request. Invalid attempts remain in durable logs
// but cannot mask a correction; later duplicates cannot overwrite a submission/cancellation.
const inputResponseFor = (
  responses: ReadonlyArray<HitlResponse>,
  call: ToolCall,
  handler: InputToolHandler
) =>
  Effect.gen(function* () {
    for (const response of responses) {
      if (
        !Predicate.isTagged(response, 'InputResponse') ||
        response.toolCallId !== call.id ||
        response.requestId !== inputRequestId(call)
      )
        continue

      if (response.outcome === 'cancelled') return response

      if (response.data === undefined) continue

      const validated = yield* handler.validateResponse(response.data).pipe(Effect.result)

      if (Predicate.isTagged(validated, 'Success')) return response
    }

    return undefined
  })

const unavailableInputToolResult = (call: ToolCall) =>
  ToolResult.make({
    toolCallId: call.id,
    content: `Input "${call.name}" is unavailable`,
    isError: true
  })

const prepareInputCall = (input: {
  readonly tools: ReadonlyArray<ToolDef>
  readonly responses: ReadonlyArray<HitlResponse>
  readonly handlers: Readonly<Record<string, InputToolHandler>>
  readonly call: ToolCall
  readonly index: number
}): Effect.Effect<PreparedToolCall> =>
  Effect.gen(function* () {
    const def = toolDefFor(input.tools, input.call)

    const handler = Object.hasOwn(input.handlers, input.call.name)
      ? input.handlers[input.call.name]
      : undefined

    const descriptor = def?.input

    // Input never grants authorization or runs detached: policy-bearing or handler-less
    // registrations fail closed without prompting, launching, or dispatching the executor.
    if (
      def === undefined ||
      descriptor === undefined ||
      def.approval !== undefined ||
      def.background === true ||
      def.execution !== undefined ||
      handler === undefined
    ) {
      return PreparedToolCall.Result({
        index: input.index,
        call: input.call,
        events: [],
        result: unavailableInputToolResult(input.call)
      })
    }

    const validCall = yield* handler.validateCall(input.call.params).pipe(Effect.result)

    if (Predicate.isTagged(validCall, 'Failure')) {
      return PreparedToolCall.Result({
        index: input.index,
        call: input.call,
        events: [],
        result: ToolResult.make({
          toolCallId: input.call.id,
          content: withToolArgumentsErrorHint(
            `Invalid ${input.call.name} arguments: ${validCall.failure.message}`,
            validCall.failure
          ),
          isError: true
        })
      })
    }

    const pending = () => {
      const request = InputRequest.make({
        requestId: inputRequestId(input.call),
        toolCallId: input.call.id,
        call: input.call,
        input: descriptor
      })

      return PreparedToolCall.Pending({
        request,
        events: [InputRequested.make({ request })]
      })
    }

    const response = yield* inputResponseFor(input.responses, input.call, handler)

    if (response === undefined) {
      return pending()
    }

    if (response.outcome === 'cancelled') {
      return PreparedToolCall.Result({
        index: input.index,
        call: input.call,
        result: ToolResult.make({
          toolCallId: input.call.id,
          content: formatInputResponseContent(response, input.call.name),
          isError: true,
          structuredContent: inputResponseStructuredContent(response, input.call.name)
        }),
        events: [hitlResponseEvent(response)]
      })
    }

    if (response.data === undefined) return pending()

    return PreparedToolCall.Result({
      index: input.index,
      call: input.call,
      result: ToolResult.make({
        toolCallId: input.call.id,
        content: handler.formatContent({ name: input.call.name, data: response.data }),
        structuredContent: inputResponseStructuredContent(response, input.call.name)
      }),
      events: [hitlResponseEvent(response)]
    })
  })

const unavailableInteractionToolResult = (call: ToolCall) =>
  ToolResult.make({
    toolCallId: call.id,
    content: `Interaction "${call.name}" is unavailable`,
    isError: true
  })

/** Load scoped authoritative snapshots BEFORE preparation. Durable hosts must call
 * this at each preflight boundary and pass the result as interactionReceipts. Reads
 * do not accept/claim/settle. A storage error fails the batch closed. */
export const loadInteractionReceipts = (
  calls: ReadonlyArray<ToolCall>,
  host: InteractionHost | undefined
): Effect.Effect<ReadonlyMap<string, InteractionReceipt>, ToolError> =>
  host === undefined
    ? Effect.succeed(new Map())
    : Effect.forEach(calls, call =>
        host.read(interactionRequestId(call)).pipe(
          Effect.map(receipt => [call.id, receipt] as const),
          Effect.mapError(
            error =>
              new ToolError({ tool: call.name, cause: 'unavailable', message: error.message })
          )
        )
      ).pipe(
        Effect.map(
          entries =>
            new Map(
              entries.flatMap(([id, receipt]) =>
                receipt === undefined ? [] : [[id, receipt] as const]
              )
            )
        )
      )

const prepareInteractionCall = (input: {
  readonly tools: ReadonlyArray<ToolDef>
  readonly preflights: Readonly<Record<string, InteractionPreflight>>
  readonly receipts: ReadonlyMap<string, InteractionReceipt>
  readonly call: ToolCall
  readonly index: number
}): Effect.Effect<PreparedToolCall, ToolError> =>
  Effect.gen(function* () {
    const def = toolDefFor(input.tools, input.call)

    const preflight = Object.hasOwn(input.preflights, input.call.name)
      ? input.preflights[input.call.name]
      : undefined

    const stored = input.receipts.get(input.call.id)

    const unavailable = () =>
      PreparedToolCall.Result({
        index: input.index,
        call: input.call,
        events: [],
        result: unavailableInteractionToolResult(input.call)
      })

    if (stored !== undefined && !validInteractionReceipt(stored, input.call)) return unavailable()

    // Historical observations survive removed/disabled tools, actions and changed schemas.
    // Dispatch still goes through decorators with an explicit ref; the executor re-reads.
    if (stored !== undefined && (stored.status === 'settled' || stored.status === 'started')) {
      const response = InteractionResponse.make({
        requestId: stored.slot,
        toolCallId: stored.call.id,
        outcome: stored.outcome,
        source: 'user',
        actionId: stored.actionId,
        data: stored.data,
        reason: stored.reason
      })

      if (stored.outcome === 'cancelled' && stored.result !== undefined) {
        return PreparedToolCall.Result({
          index: input.index,
          call: input.call,
          events: [hitlResponseEvent(response)],
          result: stored.result
        })
      }

      return PreparedToolCall.Execute({
        index: input.index,
        call: input.call,
        events: [hitlResponseEvent(response)],
        interaction: { slot: stored.slot, submissionId: stored.submissionId }
      })
    }

    const descriptor = def?.interaction

    if (
      def === undefined ||
      descriptor === undefined ||
      def.approval !== undefined ||
      def.background === true ||
      def.execution !== undefined ||
      def.input !== undefined ||
      preflight === undefined
    ) {
      return unavailable()
    }

    const validCall = yield* preflight.validateCall(input.call.params).pipe(Effect.result)

    // Host storage a validator reads is unavailable: fail the batch closed (like
    // `loadInteractionReceipts`), never turn it into a verdict on the call.
    if (
      Predicate.isTagged(validCall, 'Failure') &&
      Predicate.isTagged(validCall.failure, 'InteractionHostError')
    )
      return yield* Effect.fail(
        new ToolError({
          tool: input.call.name,
          cause: 'unavailable',
          message: validCall.failure.message
        })
      )

    // An accepted receipt goes to the executor even when the call no longer validates: it
    // re-validates before any claim and, if another execution started or settled the receipt
    // meanwhile, reports that outcome instead of an invalid-arguments result.
    if (Predicate.isTagged(validCall, 'Failure') && stored === undefined)
      return PreparedToolCall.Result({
        index: input.index,
        call: input.call,
        events: [],
        result: ToolResult.make({
          toolCallId: input.call.id,
          content: withToolArgumentsErrorHint(
            `Invalid ${input.call.name} arguments: ${validCall.failure.message}`,
            validCall.failure
          ),
          isError: true
        })
      })

    const request = InteractionRequest.make({
      requestId: interactionRequestId(input.call),
      toolCallId: input.call.id,
      call: input.call,
      interaction: descriptor
    })

    if (stored === undefined)
      return PreparedToolCall.Pending({ request, events: [InteractionRequested.make({ request })] })

    // Browser responses and transcript data never manufacture an accepted record.
    const response = InteractionResponse.make({
      requestId: stored.slot,
      toolCallId: stored.call.id,
      outcome: stored.outcome,
      source: 'user',
      actionId: stored.actionId,
      data: stored.data
    })

    return PreparedToolCall.Execute({
      index: input.index,
      call: input.call,
      events: [hitlResponseEvent(response)],
      interaction: { slot: stored.slot, submissionId: stored.submissionId }
    })
  })

// Provider-issued calls to codemode-only tools fail closed exactly like unknown tools,
// without prompting or dispatching the executor.
const unavailableCodeModeOnlyCall = (call: ToolCall, index: number) =>
  PreparedToolCall.Result({
    index,
    call,
    events: [],
    result: ToolResult.make({
      toolCallId: call.id,
      content: `Tool is not configured: ${call.name}`,
      isError: true
    })
  })

const prepareToolCall = (input: {
  readonly tools: ReadonlyArray<ToolDef>
  readonly responses: ReadonlyArray<HitlResponse>
  readonly handlers: Readonly<Record<string, InputToolHandler>>
  readonly preflights: Readonly<Record<string, InteractionPreflight>>
  readonly receipts: ReadonlyMap<string, InteractionReceipt>
  readonly awaiting: ReadonlyArray<HitlRequest>
  readonly resume: boolean
  readonly call: ToolCall
  readonly index: number
}): Effect.Effect<PreparedToolCall, ToolError> =>
  toolDefFor(input.tools, input.call)?.callableBy === 'codemode'
    ? Effect.succeed(unavailableCodeModeOnlyCall(input.call, input.index))
    : prepareModelToolCall(input)

const prepareModelToolCall = (input: {
  readonly tools: ReadonlyArray<ToolDef>
  readonly responses: ReadonlyArray<HitlResponse>
  readonly handlers: Readonly<Record<string, InputToolHandler>>
  readonly preflights: Readonly<Record<string, InteractionPreflight>>
  readonly receipts: ReadonlyMap<string, InteractionReceipt>
  readonly awaiting: ReadonlyArray<HitlRequest>
  readonly resume: boolean
  readonly call: ToolCall
  readonly index: number
}): Effect.Effect<PreparedToolCall, ToolError> =>
  !input.receipts.has(input.call.id) && toolDefFor(input.tools, input.call)?.input !== undefined
    ? prepareInputCall({
        tools: input.tools,
        responses: input.responses,
        handlers: input.handlers,
        call: input.call,
        index: input.index
      })
    : input.receipts.has(input.call.id) ||
        toolDefFor(input.tools, input.call)?.interaction !== undefined
      ? prepareInteractionCall({
          tools: input.tools,
          receipts: input.receipts,
          preflights: input.preflights,
          call: input.call,
          index: input.index
        })
      : input.call.name === questionToolName
        ? input.tools.some(tool => tool.name === questionToolName)
          ? prepareQuestionCall(input.call, input.index, input.responses)
          : Effect.succeed(
              PreparedToolCall.Result({
                index: input.index,
                call: input.call,
                events: [],
                result: ToolResult.make({
                  toolCallId: input.call.id,
                  content: 'Question tool is unavailable',
                  isError: true
                })
              })
            )
        : Effect.succeed(
            prepareApprovalCall({
              tools: input.tools,
              call: input.call,
              index: input.index,
              responses: input.responses,
              awaiting: input.awaiting,
              resume: input.resume
            })
          )

/** Preflight the entire batch before dispatching ANY call. Pending requests fence all execution.
 * Fails (`ToolError` `unavailable`) only when host storage an interaction call validator reads is
 * unavailable: the batch fails closed, like `loadInteractionReceipts`, and nothing runs.
 */
export const prepareToolBatch = (input: {
  readonly tools: ReadonlyArray<ToolDef>
  readonly responses: ReadonlyArray<HitlResponse>
  readonly calls: ReadonlyArray<ToolCall>
  readonly inputs?: Readonly<Record<string, InputToolHandler>>
  readonly interactions?: Readonly<Record<string, InteractionPreflight>>
  readonly interactionReceipts?: ReadonlyMap<string, InteractionReceipt>
  /** Change previewers by tool name (from ResolvedToolSet.approvalPreviews). Pending approval
   * requests of these tools carry `preview` (or `previewError`); computed only while the request
   * is pending, at most 8 at a time.
   */
  readonly approvalPreviews?: Readonly<Record<string, ToolApprovalPreviewer>>
  /** The requests of the pause being resumed (`AgentAwaitingInput.requests`). An unanswered
   * approval request listed here stays pending even when its tool no longer requires approval;
   * a recorded answer always wins over the current policy.
   */
  readonly awaitingRequests?: ReadonlyArray<HitlRequest>
  /** Whether this batch resumes a pause (default: `awaitingRequests` given, or any `responses`).
   * Only a resume consults recorded approvals and the pause; a fresh batch (a new model turn,
   * whose provider may reuse call ids) never settles an approval from `responses`: the current
   * policy decides, and a gated call asks again.
   */
  readonly resume?: boolean | undefined
}): Effect.Effect<PreparedToolBatch, ToolError> =>
  Effect.gen(function* () {
    const handlers = input.inputs ?? {}
    const preflights = input.interactions ?? {}
    const previewers = input.approvalPreviews ?? {}

    const resume =
      input.resume ?? (input.awaitingRequests !== undefined || input.responses.length > 0)

    const planned = yield* Effect.forEach(input.calls, (call, index) =>
      prepareToolCall({
        tools: input.tools,
        responses: input.responses,
        handlers,
        preflights,
        receipts: input.interactionReceipts ?? new Map(),
        awaiting: resume ? (input.awaitingRequests ?? []) : [],
        resume,
        call,
        index
      })
    )

    const prepared =
      Object.keys(previewers).length === 0
        ? planned
        : yield* Effect.forEach(planned, item => withApprovalPreview(previewers, item), {
            concurrency: approvalPreviewConcurrency
          })

    return {
      callsToExecute: prepared.flatMap(item =>
        Predicate.isTagged(item, 'Execute') ? [{ index: item.index, call: item.call }] : []
      ),
      interactionBindings: new Map(
        prepared.flatMap(item =>
          Predicate.isTagged(item, 'Execute') && item.interaction !== undefined
            ? [[item.call.id, item.interaction] as const]
            : []
        )
      ),
      resultMessages: prepared.flatMap(item =>
        Predicate.isTagged(item, 'Result')
          ? [{ index: item.index, message: toolResultMessageFromResult(item.result) }]
          : []
      ),
      resultEvents: syntheticToolCompletionEvents(prepared),
      events: prepared.flatMap(item => (Predicate.isTagged(item, 'Pending') ? [] : item.events)),
      pendingRequests: prepared.flatMap(item =>
        Predicate.isTagged(item, 'Pending') ? [item.request] : []
      ),
      pendingEvents: prepared.flatMap(item =>
        Predicate.isTagged(item, 'Pending') ? item.events : []
      )
    }
  })

const orderedToolResultMessages = (results: ReadonlyArray<IndexedToolResultMessage>) =>
  [...results].sort((left, right) => left.index - right.index).map(result => result.message)

const syntheticToolCompletionEvents = (
  prepared: ReadonlyArray<PreparedToolCall>
): ReadonlyArray<AgentEvent> =>
  prepared.flatMap(item =>
    Predicate.isTagged(item, 'Result')
      ? [ToolExecutionCompleted.make({ call: item.call, result: item.result })]
      : []
  )

const toolResultIds = (messages: ReadonlyArray<AgentMessage>): ReadonlySet<string> =>
  new Set(
    messages.flatMap(message =>
      Predicate.isTagged(message, 'ToolResult') ? [message.toolCallId] : []
    )
  )

/**
 * Host tool calls without a result. A call is settled only by a result in its result window: the
 * consecutive `ToolResult` messages right after its assistant message (the transcript rule of
 * `danglingHostToolCalls`). A provider-reused call id is never settled by an earlier call's result.
 */
const pendingHostToolCalls = (messages: ReadonlyArray<AgentMessage>) =>
  messages.flatMap((message, index) => {
    if (!Predicate.isTagged(message, 'Assistant')) return []

    const window = Arr.takeWhile(messages.slice(index + 1), later =>
      Predicate.isTagged(later, 'ToolResult')
    )

    const completed = toolResultIds(window)

    return assistantHostToolCalls(message).filter(call => !completed.has(call.id))
  })

const nonEmptyHitlRequests = (
  requests: ReadonlyArray<HitlRequest>
): NonEmptyHitlRequests | undefined => {
  const first = requests[0]

  return first === undefined ? undefined : [first, ...requests.slice(1)]
}

const parallelToolExecutionStream = (input: {
  readonly calls: ReadonlyArray<IndexedToolCall>
  readonly executor: TurnStreamInput['executor']
  readonly loopConfig: LoopConfigSettings
  readonly model: string
  readonly results: Ref.Ref<ReadonlyArray<IndexedToolResultMessage>>
  readonly interactions?: ReadonlyMap<string, InteractionRef>
}) =>
  Stream.mergeAll(
    input.calls.map(({ call, index }) =>
      makeToolExecutionStream(
        input.executor,
        call,
        input.model,
        input.interactions?.get(call.id)
      ).pipe(
        Stream.tap(event => {
          if (
            !Predicate.isTagged(event, 'ToolExecutionCompleted') &&
            !Predicate.isTagged(event, 'ToolExecutionAccepted')
          ) {
            return Effect.void
          }

          return Ref.update(input.results, results => [
            ...results,
            { index, message: toolResultMessageFromResult(event.result) }
          ])
        })
      )
    ),
    { concurrency: boundedToolConcurrency(input.loopConfig) }
  )

const toolErrorCode = (error: ToolError): AgentErrorCode => {
  switch (error.cause) {
    case 'validation':
    case 'invalid_input':
      return 'validation_error'
    case 'timeout':
      return 'tool_timeout'
    case 'permission':
    case 'denied':
      return 'tool_denied'
    case 'execution':
    case 'not_found':
    case 'unavailable':
      return 'tool_error'
  }
}

type TurnCompletion = {
  readonly toolCalls: ReadonlyArray<ToolCall>
  readonly stopReason: 'stop' | 'tool_use'
  /** The provider's `Done` said the requested usage report never arrived. */
  readonly usageUnavailable: boolean
}

const llmStreamEnd = (turn: number, completion: TurnCompletion) =>
  completion.usageUnavailable
    ? LLMStreamEnd.make({ turn, usageUnavailable: true })
    : LLMStreamEnd.make({ turn })

const validateTurnCompletion = (
  events: ReadonlyArray<LLMEvent>
): Effect.Effect<TurnCompletion, LLMError> => {
  const doneEvents = events.filter(event => Predicate.isTagged(event, 'Done'))
  const toolCalls = collectToolCalls(events)
  const stopReason: TurnCompletion['stopReason'] = toolCalls.length === 0 ? 'stop' : 'tool_use'

  if (doneEvents.length === 0) {
    return Effect.fail(
      new LLMError({
        cause: 'invalid_response',
        message: 'Expected exactly one LLM done event, received 0',
        retryable: false,
        responseIssue: 'missing_done'
      })
    )
  }

  if (doneEvents.length !== 1) {
    return Effect.fail(
      new LLMError({
        cause: 'invalid_response',
        message: `Expected exactly one LLM done event, received ${doneEvents.length}`,
        retryable: false
      })
    )
  }

  const doneEvent = doneEvents[0]

  if (doneEvent === undefined || doneEvent.stopReason !== stopReason) {
    return Effect.fail(
      new LLMError({
        cause: 'invalid_response',
        message: `LLM done reason must be ${stopReason}`,
        retryable: false
      })
    )
  }

  return Effect.succeed({
    toolCalls,
    stopReason,
    usageUnavailable: doneEvent.usageUnavailable === true
  })
}

const makeAfterLlmStream = (
  input: TurnStreamInput,
  llmEventsRef: Ref.Ref<ReadonlyArray<LLMEvent>>
): Stream.Stream<AgentEvent, AgentLoopError> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const llmEvents = yield* Ref.get(llmEventsRef)
      const completion = yield* validateTurnCompletion(llmEvents)
      const assistantMessage = accumulateAssistantMessage(llmEvents)

      const turnEndEvents: ReadonlyArray<AgentEvent> = [
        llmStreamEnd(input.turn, completion),
        AssistantMessageEvent.make({ message: assistantMessage })
      ]

      yield* Ref.update(input.createdMessages, messages => [...messages, assistantMessage])

      if (completion.toolCalls.length === 0) {
        const messages = yield* Ref.get(input.createdMessages)
        const usage = yield* Ref.get(input.usage)

        return Stream.fromIterable([
          ...turnEndEvents,
          TurnEnd.make({ turn: input.turn, reason: completion.stopReason }),
          AgentEnd.make({
            messages,
            turns: input.turn,
            usage
          })
        ])
      }

      const toolResultMessages = yield* Ref.make<ReadonlyArray<IndexedToolResultMessage>>([])

      const prepared = yield* prepareToolBatch({
        tools: input.config.tools,
        // A new model turn: approvals follow the current policy (a provider may reuse call ids).
        // Answers reach only a run's first turn; later turns get a config without them.
        resume: false,
        responses: input.config.hitlResponses ?? [],
        calls: completion.toolCalls,
        inputs: input.config.inputs,
        interactions: input.config.interactions,
        approvalPreviews: input.config.approvalPreviews,
        interactionReceipts: yield* loadInteractionReceipts(
          completion.toolCalls,
          input.config.interactionHost
        )
      })

      if (prepared.resultMessages.length > 0) {
        yield* Ref.update(toolResultMessages, results => [...results, ...prepared.resultMessages])
      }

      if (prepared.pendingRequests.length > 0) {
        const pendingRequests = nonEmptyHitlRequests(prepared.pendingRequests)

        if (pendingRequests === undefined) {
          return Stream.empty
        }

        const readyResults = orderedToolResultMessages(yield* Ref.get(toolResultMessages))

        if (readyResults.length > 0) {
          yield* Ref.update(input.createdMessages, messages => [...messages, ...readyResults])
        }

        const messages = yield* Ref.get(input.createdMessages)
        const usage = yield* Ref.get(input.usage)

        return Stream.fromIterable([
          ...turnEndEvents,
          ...prepared.events,
          ...prepared.resultEvents,
          ...prepared.pendingEvents,
          TurnEnd.make({ turn: input.turn, reason: completion.stopReason }),
          AgentAwaitingInput.make({
            requests: pendingRequests,
            messages,
            turns: input.turn,
            usage
          })
        ])
      }

      const toolExecutionStream = parallelToolExecutionStream({
        calls: prepared.callsToExecute,
        executor: input.executor,
        loopConfig: input.loopConfig,
        model: input.config.model,
        results: toolResultMessages,
        interactions: prepared.interactionBindings
      })

      const nextTurnStream = Stream.unwrap(
        Ref.get(toolResultMessages).pipe(
          Effect.flatMap(results => {
            const orderedResults = orderedToolResultMessages(results)

            return Ref.update(input.createdMessages, messages => [
              ...messages,
              ...orderedResults
            ]).pipe(
              Effect.as(
                Stream.make(TurnEnd.make({ turn: input.turn, reason: completion.stopReason })).pipe(
                  Stream.concat(
                    makeTurnStream({
                      ...input,
                      config: withoutConsumedAnswers(input.config),
                      currentMessages: [
                        ...input.currentMessages,
                        assistantMessage,
                        ...orderedResults
                      ],
                      turn: input.turn + 1
                    })
                  )
                )
              )
            )
          })
        )
      )

      return Stream.fromIterable(turnEndEvents).pipe(
        Stream.concat(Stream.fromIterable(prepared.events)),
        Stream.concat(Stream.fromIterable(prepared.resultEvents)),
        Stream.concat(toolExecutionStream),
        Stream.concat(nextTurnStream)
      )
    })
  )

const makeModelOnlyAfterLlmStream = (
  input: TurnStreamInput,
  llmEventsRef: Ref.Ref<ReadonlyArray<LLMEvent>>
): Stream.Stream<AgentEvent, AgentLoopError> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const llmEvents = yield* Ref.get(llmEventsRef)
      const completion = yield* validateTurnCompletion(llmEvents)
      const assistantMessage = accumulateAssistantMessage(llmEvents)

      yield* Ref.update(input.createdMessages, messages => [...messages, assistantMessage])

      return Stream.fromIterable([
        llmStreamEnd(input.turn, completion),
        AssistantMessageEvent.make({ message: assistantMessage }),
        TurnEnd.make({ turn: input.turn, reason: completion.stopReason })
      ])
    })
  )

type ProviderRequestFields = { -readonly [Key in keyof LLMRequest]: LLMRequest[Key] }

/**
 * One provider request. `transcript` is the full conversation before any context transform:
 * deferred tools activated by `tool_search` results in it are declared (ADR 0007).
 */
const providerRequest = (
  config: RunConfig,
  messages: ReadonlyArray<AgentMessage>,
  transcript: ReadonlyArray<AgentMessage>
): LLMRequest => {
  const request: ProviderRequestFields = {
    messages,
    tools: declaredToolDefs(config.tools, transcript),
    model: config.model,
    reasoningEffort: config.reasoningEffort,
    systemPrompt: config.systemPrompt
  }

  if (config.cacheKey !== undefined) {
    request.cacheKey = config.cacheKey
  }

  return request
}

const makeLlmStream = (
  input: TurnStreamInput,
  llmEvents: Ref.Ref<ReadonlyArray<LLMEvent>>,
  result: ContextTransformResult
): Stream.Stream<AgentEvent, AgentLoopError> => {
  const makeStream = () =>
    input.provider.stream(providerRequest(input.config, result.messages, input.currentMessages))

  return Stream.fromIterable(result.events)
    .pipe(Stream.concat(withProviderRetries(makeStream, input.loopConfig, 1, false)))
    .pipe(
      Stream.tap(event => {
        if (!isLlmEvent(event)) {
          return Effect.void
        }

        const appendEvent = Ref.update(llmEvents, events => [...events, event])

        if (!Predicate.isTagged(event, 'Usage')) {
          return appendEvent
        }

        return Ref.update(input.usage, usage => addAgentUsage(usage, event.usage)).pipe(
          Effect.flatMap(() => appendEvent)
        )
      }),
      Stream.flatMap(event =>
        Predicate.isTagged(event, 'AgentRetry')
          ? Stream.make(event)
          : isLlmEvent(event)
            ? Stream.fromIterable(toLlmEvent(event))
            : Stream.make(event)
      ),
      Stream.concat(makeAfterLlmStream(input, llmEvents))
    )
}

const makeModelOnlyLlmStream = (
  input: TurnStreamInput,
  llmEvents: Ref.Ref<ReadonlyArray<LLMEvent>>,
  result: ContextTransformResult
): Stream.Stream<AgentEvent, AgentLoopError> => {
  const makeStream = () =>
    input.provider.stream(providerRequest(input.config, result.messages, input.currentMessages))

  return Stream.fromIterable(result.events)
    .pipe(Stream.concat(withProviderRetries(makeStream, input.loopConfig, 1, false)))
    .pipe(
      Stream.tap(event => {
        if (!isLlmEvent(event)) {
          return Effect.void
        }

        const appendEvent = Ref.update(llmEvents, events => [...events, event])

        if (!Predicate.isTagged(event, 'Usage')) {
          return appendEvent
        }

        return Ref.update(input.usage, usage => addAgentUsage(usage, event.usage)).pipe(
          Effect.flatMap(() => appendEvent)
        )
      }),
      Stream.flatMap(event =>
        Predicate.isTagged(event, 'AgentRetry')
          ? Stream.make(event)
          : isLlmEvent(event)
            ? Stream.fromIterable(toLlmEvent(event))
            : Stream.make(event)
      ),
      Stream.concat(makeModelOnlyAfterLlmStream(input, llmEvents))
    )
}

/**
 * The config of the model turns after a batch settled: answers and the pause are consumed by the
 * batch they settled and never reach a later turn, where a provider may reuse a call id.
 */
const withoutConsumedAnswers = (config: RunConfig): RunConfig =>
  Struct.omit(config, ['hitlResponses', 'awaitingRequests', 'resume'])

/**
 * Appends the instruction messages this model request needs (ADR 0007) to the turn's messages and
 * to the run's created messages, so later turns and the host's persisted transcript see them.
 */
const withTurnInstructions = (input: TurnStreamInput) =>
  Effect.gen(function* () {
    const { messages, appended } = withInstructionMessages(
      input.currentMessages,
      input.config.instructions
    )

    if (appended.length === 0) return input

    yield* Ref.update(input.createdMessages, created => [...created, ...appended])

    return { ...input, currentMessages: messages }
  })

const makeTurnStream = (input: TurnStreamInput): Stream.Stream<AgentEvent, AgentLoopError> =>
  Stream.suspend(() => {
    if (input.turn > input.loopConfig.maxTurns) {
      return Stream.fail(new AbortError({ reason: 'max_turns' }))
    }

    const llmStream = Stream.unwrap(
      Effect.gen(function* () {
        const llmEvents = yield* Ref.make<ReadonlyArray<LLMEvent>>([])
        const instructed = yield* withTurnInstructions(input)
        const result = yield* input.contextTransformer.transform(instructed.currentMessages)
        yield* validateCapabilities(input.config, result.messages)

        return makeLlmStream(instructed, llmEvents, result)
      })
    )

    return Stream.fromIterable([
      TurnStart.make({ turn: input.turn }),
      LLMStreamStart.make({ turn: input.turn })
    ]).pipe(Stream.concat(llmStream))
  })

const makePendingToolResumeStream = (
  input: TurnStreamInput
): Stream.Stream<AgentEvent, AgentLoopError> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const pendingCalls = pendingHostToolCalls(input.currentMessages)

      const detected =
        (input.config.hitlResponses ?? []).length > 0 ||
        (input.config.awaitingRequests ?? []).length > 0 ||
        input.config.interactionHost !== undefined

      if (pendingCalls.length === 0 || (input.config.resume === undefined && !detected)) {
        return makeTurnStream(input)
      }

      const resume = input.config.resume ?? true

      const toolResultMessages = yield* Ref.make<ReadonlyArray<IndexedToolResultMessage>>([])

      const prepared = yield* prepareToolBatch({
        tools: input.config.tools,
        resume,
        responses: input.config.hitlResponses ?? [],
        calls: pendingCalls,
        inputs: input.config.inputs,
        interactions: input.config.interactions,
        approvalPreviews: input.config.approvalPreviews,
        awaitingRequests: input.config.awaitingRequests,
        interactionReceipts: yield* loadInteractionReceipts(
          pendingCalls,
          input.config.interactionHost
        )
      })

      if (prepared.resultMessages.length > 0) {
        yield* Ref.update(toolResultMessages, results => [...results, ...prepared.resultMessages])
      }

      if (prepared.pendingRequests.length > 0) {
        const pendingRequests = nonEmptyHitlRequests(prepared.pendingRequests)

        if (pendingRequests === undefined) {
          return Stream.empty
        }

        const readyResults = orderedToolResultMessages(yield* Ref.get(toolResultMessages))

        if (readyResults.length > 0) {
          yield* Ref.update(input.createdMessages, messages => [...messages, ...readyResults])
        }

        const messages = yield* Ref.get(input.createdMessages)
        const usage = yield* Ref.get(input.usage)

        return Stream.fromIterable([
          ...prepared.events,
          ...prepared.resultEvents,
          ...prepared.pendingEvents,
          AgentAwaitingInput.make({
            requests: pendingRequests,
            messages,
            turns: Math.max(0, input.turn - 1),
            usage
          })
        ])
      }

      const toolExecutionStream = parallelToolExecutionStream({
        calls: prepared.callsToExecute,
        executor: input.executor,
        loopConfig: input.loopConfig,
        model: input.config.model,
        results: toolResultMessages,
        interactions: prepared.interactionBindings
      })

      const nextTurnStream = Stream.unwrap(
        Ref.get(toolResultMessages).pipe(
          Effect.flatMap(results => {
            const orderedResults = orderedToolResultMessages(results)

            return Ref.update(input.createdMessages, messages => [
              ...messages,
              ...orderedResults
            ]).pipe(
              Effect.as(
                makeTurnStream({
                  ...input,
                  config: withoutConsumedAnswers(input.config),
                  currentMessages: [...input.currentMessages, ...orderedResults]
                })
              )
            )
          })
        )
      )

      return Stream.fromIterable(prepared.events).pipe(
        Stream.concat(Stream.fromIterable(prepared.resultEvents)),
        Stream.concat(toolExecutionStream),
        Stream.concat(nextTurnStream)
      )
    })
  )

const makeModelOnlyTurnStream = (
  input: TurnStreamInput
): Stream.Stream<AgentEvent, AgentLoopError> =>
  Stream.suspend(() => {
    if (input.turn > input.loopConfig.maxTurns) {
      return Stream.fail(new AbortError({ reason: 'max_turns' }))
    }

    const llmStream = Stream.unwrap(
      Effect.gen(function* () {
        const llmEvents = yield* Ref.make<ReadonlyArray<LLMEvent>>([])
        const result = yield* input.contextTransformer.transform(input.currentMessages)
        yield* validateCapabilities(input.config, result.messages)

        return makeModelOnlyLlmStream(input, llmEvents, result)
      })
    )

    return Stream.fromIterable([
      TurnStart.make({ turn: input.turn }),
      LLMStreamStart.make({ turn: input.turn })
    ]).pipe(Stream.concat(llmStream))
  })

export const runModelTurn = (
  config: ModelTurnConfig
): Stream.Stream<AgentEvent, AgentLoopError, ContextTransformer | LLMProvider | LoopConfig> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const contextTransformer = yield* ContextTransformer
      const loopConfig = yield* LoopConfig
      const provider = yield* LLMProvider
      const createdMessages = yield* Ref.make<ReadonlyArray<AgentMessage>>([])
      const usage = yield* Ref.make(zeroAgentUsage)

      return makeModelOnlyTurnStream({
        config,
        contextTransformer,
        loopConfig,
        provider,
        executor: unavailableToolExecutor,
        currentMessages: config.messages,
        createdMessages,
        usage,
        turn: config.turn
      })
    })
  )

export const runToolBatch = (
  config: ToolBatchConfig
): Stream.Stream<AgentEvent, AgentLoopError, LoopConfig | ToolExecutor> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const executor = yield* ToolExecutor
      const loopConfig = yield* LoopConfig
      const toolResultMessages = yield* Ref.make<ReadonlyArray<IndexedToolResultMessage>>([])

      const prepared = yield* prepareToolBatch({
        tools: config.tools ?? [],
        responses: config.hitlResponses ?? [],
        calls: config.calls,
        inputs: config.inputs,
        interactions: config.interactions,
        approvalPreviews: config.approvalPreviews,
        awaitingRequests: config.awaitingRequests,
        resume: config.resume,
        interactionReceipts: yield* loadInteractionReceipts(config.calls, config.interactionHost)
      })

      const hasPendingRequests = prepared.pendingRequests.length > 0
      const resultEvents = hasPendingRequests ? [] : prepared.resultEvents
      const pendingRequests = nonEmptyHitlRequests(prepared.pendingRequests)

      const awaitingEvents: ReadonlyArray<AgentEvent> =
        pendingRequests === undefined
          ? []
          : [
              AgentAwaitingInput.make({
                requests: pendingRequests,
                messages: config.createdMessages ?? [],
                turns: config.turn ?? 0,
                usage: config.usage ?? zeroAgentUsage
              })
            ]

      return Stream.fromIterable([
        ...prepared.events,
        ...resultEvents,
        ...prepared.pendingEvents,
        ...awaitingEvents
      ]).pipe(
        Stream.concat(
          parallelToolExecutionStream({
            calls: hasPendingRequests ? [] : prepared.callsToExecute,
            executor,
            loopConfig,
            model: config.model ?? '',
            results: toolResultMessages,
            interactions: prepared.interactionBindings
          })
        )
      )
    })
  )

export const run = (
  config: RunConfig
): Stream.Stream<
  AgentEvent,
  AgentLoopError,
  ContextTransformer | LLMProvider | LoopConfig | ToolExecutor
> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const contextTransformer = yield* ContextTransformer
      const loopConfig = yield* LoopConfig
      const provider = yield* LLMProvider
      const executor = yield* ToolExecutor
      const createdMessages = yield* Ref.make<ReadonlyArray<AgentMessage>>([])
      const usage = yield* Ref.make(zeroAgentUsage)

      return Stream.make(AgentStart.make({})).pipe(
        Stream.concat(
          makePendingToolResumeStream({
            config,
            contextTransformer,
            loopConfig,
            provider,
            executor,
            currentMessages: config.messages,
            createdMessages,
            usage,
            turn: 1
          })
        )
      )
    })
  )
