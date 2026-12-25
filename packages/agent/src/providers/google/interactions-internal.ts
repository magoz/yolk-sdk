import { Array as Arr, Clock, Effect, Match, Option, Predicate, Stream } from 'effect'
import * as Schema from 'effect/Schema'
import { HttpClient, HttpClientRequest, type HttpClientResponse } from 'effect/http'
import {
  AgentInputUsage,
  AgentOutputUsage,
  AgentUsage,
  attachmentSourceText,
  filePartText,
  isTextDocumentMimeType,
  messageContextText,
  noteContentBlocks,
  noteText,
  prependMessageContextToContent,
  providerTranscriptMessages,
  replaceLoneSurrogatesDeep,
  SignedReasoningReplay,
  type AgentMessage,
  type AgentReasoningEffort,
  type AssistantAgentMessage,
  type AttachmentSource,
  type Content,
  type ContentPart,
  type NoteMessage,
  type ProviderErrorInfo,
  type ProviderFailureKind,
  type ToolDef
} from '@yolk-sdk/agent/protocol'
import {
  LLMDone,
  LLMError,
  LLMReasoningDelta,
  LLMReasoningReplay,
  LLMTextDelta,
  LLMToolInputDelta,
  LLMToolInputStart,
  LLMUsage,
  type LLMEvent,
  type LLMRequest
} from '@yolk-sdk/agent/loop'
import { withoutToolJsonSchemaOmittedNullMarker } from '../../protocol/tool-json-schema-marker.ts'
import { bodyChunkEvents, decodeBodyReads } from '../heartbeat-internal.ts'
import {
  classifyProviderFailure,
  providerErrorInfo,
  providerFailureCause,
  providerFailureRetryable
} from '../provider-error.ts'
import { providerToolCallEvent } from '../tool-call-internal.ts'
import { validateProviderTranscript } from '../transcript.ts'
import { geminiToolParameters } from './tool-schema-internal.ts'

/**
 * Google's Gemini Interactions API (`POST …/interactions`, streamed): request lowering and the SSE
 * parser. Stateless (`store: false`): every request replays the transcript. Thought steps replay
 * through `Signed` reasoning parts; a function call's own signature rides on a `Signed` part right
 * before the call, its signature prefixed with `callSignaturePrefix`, so it returns on that call.
 */
export const googleInteractionsReasoningProvider = 'google_interactions'

const callSignaturePrefix = 'function_call:'

/** Google's validator accepts this for a function call whose signature was never received. */
const skipSignatureValidator = 'skip_thought_signature_validator'

/** A `requires_continuation` interaction resumes with its token; bounds the follow-up requests. */
const maxContinuations = 16

type TextContent = { readonly type: 'text'; readonly text: string }

type MediaContent = {
  readonly type: 'image' | 'audio' | 'document'
  readonly data: string
  readonly mime_type: string
}

type InputContent = TextContent | MediaContent

type InputStep =
  | { readonly type: 'user_input' | 'model_output'; readonly content: ReadonlyArray<InputContent> }
  | {
      readonly type: 'thought'
      readonly signature: string
      readonly summary?: ReadonlyArray<TextContent>
    }
  | {
      readonly type: 'function_call'
      readonly id: string
      readonly name: string
      readonly arguments: Schema.Json
      readonly signature?: string
    }
  | {
      readonly type: 'function_result'
      readonly call_id: string
      readonly name: string
      readonly result: string | ReadonlyArray<InputContent>
      readonly is_error?: true
    }

type FunctionTool = {
  readonly type: 'function'
  readonly name: string
  readonly description: string
  readonly parameters: Schema.Json
}

/** Gemini's thinking levels; hosts offer only the levels the selected model accepts. */
export type GoogleInteractionsThinkingLevel = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh'

export type GoogleInteractionsThinkingSummaries = 'auto' | 'none'

export type GoogleInteractionsRequestBody = {
  readonly model: string
  readonly input: ReadonlyArray<InputStep>
  readonly stream: true
  readonly store: false
  readonly system_instruction: string | undefined
  readonly tools: ReadonlyArray<FunctionTool> | undefined
  readonly continuation_token?: string
  readonly generation_config: {
    readonly max_output_tokens: number
    readonly thinking_level: GoogleInteractionsThinkingLevel | undefined
    readonly thinking_summaries: GoogleInteractionsThinkingSummaries
    readonly tool_choice: 'none' | undefined
  }
}

export type GoogleInteractionsBodyConfig = {
  readonly providerName: string
  readonly maxOutputTokens: number
  readonly thinkingSummaries: GoogleInteractionsThinkingSummaries
}

// https://ai.google.dev/gemini-api/docs/document-processing
const documentMimeTypes = new Set([
  'application/pdf',
  'text/csv',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.template',
  'application/vnd.oasis.opendocument.text',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.oasis.opendocument.presentation',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.oasis.opendocument.spreadsheet'
])

/** Whether a document of this type reaches Gemini (as text or inline bytes). */
export const googleInteractionsTakesDocument = (mimeType: string) =>
  isTextDocumentMimeType(mimeType) || documentMimeTypes.has(mimeType)

const unsupportedContent = (providerName: string, what: string) =>
  new LLMError({
    cause: 'provider_error',
    message: `${what} content is not supported by the ${providerName} provider yet`,
    retryable: false
  })

const inlineMedia = (
  providerName: string,
  type: MediaContent['type'],
  source: AttachmentSource,
  mimeType: string
): Effect.Effect<InputContent, LLMError> =>
  Predicate.isTagged(source, 'InlineBase64')
    ? Effect.succeed({ type, data: source.data, mime_type: mimeType })
    : Effect.fail(unsupportedContent(providerName, `Unresolved ${type} source`))

const textDocument = (
  part: Extract<ContentPart, { readonly _tag: 'Document' }>,
  providerName: string
): Effect.Effect<InputContent, LLMError> =>
  attachmentSourceText(part.source).pipe(
    Effect.mapError(() => unsupportedContent(providerName, 'Invalid document text')),
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.fail(unsupportedContent(providerName, 'Unresolved document source')),
        onSome: text =>
          Effect.succeed<InputContent>({
            type: 'text',
            text: `Document: ${part.title ?? part.filename}\n\n${text}`
          })
      })
    )
  )

const lowerContentPart = (
  part: ContentPart,
  providerName: string
): Effect.Effect<InputContent, LLMError> =>
  Match.value(part).pipe(
    Match.withReturnType<Effect.Effect<InputContent, LLMError>>(),
    Match.tag('Text', current => Effect.succeed({ type: 'text', text: current.text })),
    Match.tag('Image', current =>
      inlineMedia(providerName, 'image', current.source, current.mimeType)
    ),
    Match.tag('Audio', current =>
      inlineMedia(providerName, 'audio', current.source, current.mimeType)
    ),
    Match.tag('Document', current =>
      isTextDocumentMimeType(current.mimeType)
        ? textDocument(current, providerName)
        : documentMimeTypes.has(current.mimeType)
          ? inlineMedia(providerName, 'document', current.source, current.mimeType)
          : Effect.fail(unsupportedContent(providerName, `Document ${current.mimeType}`))
    ),
    Match.tag('File', current => Effect.succeed({ type: 'text', text: filePartText(current) })),
    Match.exhaustive
  )

const lowerContent = (
  content: Content,
  providerName: string
): Effect.Effect<ReadonlyArray<InputContent>, LLMError> =>
  Predicate.isString(content)
    ? Effect.succeed(content.length === 0 ? [] : [{ type: 'text', text: content }])
    : Effect.forEach(content, part => lowerContentPart(part, providerName))

const lowerNote = (
  note: NoteMessage,
  providerName: string
): Effect.Effect<ReadonlyArray<InputContent>, LLMError> =>
  Predicate.isString(note.content)
    ? Effect.succeed([{ type: 'text', text: noteText(note) }])
    : Effect.forEach(note.content, part => lowerContentPart(part, providerName)).pipe(
        Effect.map(parts =>
          noteContentBlocks<InputContent>(note, parts, {
            text: part => (part.type === 'text' ? part.text : undefined),
            withText: (part, text) => (part.type === 'text' ? { ...part, text } : part),
            make: text => ({ type: 'text', text })
          })
        )
      )

const toolArguments = (params: unknown, providerName: string) =>
  Schema.decodeUnknownEffect(Schema.Json)(params).pipe(
    Effect.mapError(
      () =>
        new LLMError({
          cause: 'provider_error',
          message: `Could not serialize ${providerName} tool arguments`,
          retryable: false
        })
    )
  )

/**
 * An assistant turn in produced order. Only this provider's `Signed` reasoning replays (thoughts;
 * call signatures go back on their call); other reasoning is dropped. A call with no signature of
 * its own gets the validator skip unless a signed step precedes it in the turn, as Google expects.
 */
const lowerAssistant = (
  message: AssistantAgentMessage,
  providerName: string
): Effect.Effect<ReadonlyArray<InputStep>, LLMError> =>
  Effect.gen(function* () {
    const steps: Array<InputStep> = []
    let signed = false
    let callSignature: string | undefined

    for (const part of message.parts) {
      if (Predicate.isTagged(part, 'Text')) {
        const content = yield* lowerContent(part.content, providerName)
        const last = steps.at(-1)

        if (content.length === 0) continue

        if (last?.type === 'model_output') {
          steps[steps.length - 1] = { type: 'model_output', content: [...last.content, ...content] }
        } else {
          steps.push({ type: 'model_output', content })
        }

        continue
      }

      if (Predicate.isTagged(part, 'Reasoning')) {
        const replay = part.replay

        if (
          replay === undefined ||
          !Predicate.isTagged(replay, 'Signed') ||
          replay.provider !== googleInteractionsReasoningProvider
        ) {
          continue
        }

        if (replay.signature.startsWith(callSignaturePrefix)) {
          callSignature = replay.signature.slice(callSignaturePrefix.length)
          continue
        }

        steps.push(
          part.text.length === 0
            ? { type: 'thought', signature: replay.signature }
            : {
                type: 'thought',
                signature: replay.signature,
                summary: [{ type: 'text', text: part.text }]
              }
        )
        signed = true
        continue
      }

      if (Predicate.isTagged(part, 'HostToolCall')) {
        const signature = callSignature ?? (signed ? undefined : skipSignatureValidator)
        const args = yield* toolArguments(part.call.params, providerName)

        steps.push(
          signature === undefined
            ? { type: 'function_call', id: part.call.id, name: part.call.name, arguments: args }
            : {
                type: 'function_call',
                id: part.call.id,
                name: part.call.name,
                arguments: args,
                signature
              }
        )

        if (callSignature !== undefined) signed = true

        callSignature = undefined
      }
    }

    return steps
  })

const lowerToolResult = (
  content: Content,
  providerName: string
): Effect.Effect<string | ReadonlyArray<InputContent>, LLMError> =>
  lowerContent(content, providerName).pipe(
    Effect.map(parts => {
      const texts = parts.flatMap(part => (part.type === 'text' ? [part.text] : []))

      return texts.length === parts.length ? texts.join('\n') : parts
    })
  )

const callNames = (messages: ReadonlyArray<AgentMessage>): ReadonlyMap<string, string> => {
  const names = new Map<string, string>()

  for (const message of messages) {
    if (!Predicate.isTagged(message, 'Assistant')) continue

    for (const part of message.parts) {
      if (Predicate.isTagged(part, 'HostToolCall')) names.set(part.call.id, part.call.name)
    }
  }

  return names
}

const lowerMessage = (
  message: AgentMessage,
  names: ReadonlyMap<string, string>,
  providerName: string
): Effect.Effect<ReadonlyArray<InputStep>, LLMError> =>
  Match.value(message).pipe(
    Match.withReturnType<Effect.Effect<ReadonlyArray<InputStep>, LLMError>>(),
    Match.tag('User', current =>
      lowerContent(
        prependMessageContextToContent(current.content, messageContextText(current)),
        providerName
      ).pipe(Effect.map(content => (content.length === 0 ? [] : [{ type: 'user_input', content }])))
    ),
    // A user turn holding the note's tag (ADR 0023): notes are untrusted, never instructions.
    Match.tag('Note', current =>
      lowerNote(current, providerName).pipe(
        Effect.map(content => [{ type: 'user_input', content }])
      )
    ),
    Match.tag('Assistant', current => lowerAssistant(current, providerName)),
    Match.tag('ToolResult', current =>
      lowerToolResult(
        prependMessageContextToContent(current.content, messageContextText(current)),
        providerName
      ).pipe(
        Effect.map(result => {
          const name = names.get(current.toolCallId) ?? ''

          return [
            current.isError === true
              ? {
                  type: 'function_result',
                  call_id: current.toolCallId,
                  name,
                  result,
                  is_error: true
                }
              : { type: 'function_result', call_id: current.toolCallId, name, result }
          ]
        })
      )
    ),
    Match.exhaustive
  )

const lowerTool = (tool: ToolDef): Effect.Effect<FunctionTool, LLMError> =>
  Schema.decodeUnknownEffect(Schema.Json)(tool.parameters).pipe(
    Effect.mapError(
      () =>
        new LLMError({
          cause: 'provider_error',
          message: 'Invalid Google Interactions tool parameters JSON',
          retryable: false
        })
    ),
    Effect.map(parameters => ({
      type: 'function',
      name: tool.name,
      description: tool.description,
      parameters: geminiToolParameters(withoutToolJsonSchemaOmittedNullMarker(parameters))
    }))
  )

const thinkingLevel = (
  effort: AgentReasoningEffort | undefined,
  providerName: string
): Effect.Effect<GoogleInteractionsThinkingLevel | undefined, LLMError> => {
  switch (effort) {
    case undefined:
      return Effect.succeed(undefined)
    case 'minimal':
    case 'low':
    case 'medium':
    case 'high':
    case 'xhigh':
      return Effect.succeed(effort)
    case 'none':
    case 'max':
      return Effect.fail(
        new LLMError({
          cause: 'validation_error',
          message: `${providerName} does not support reasoning effort ${effort}`,
          retryable: false
        })
      )
  }
}

export const toGoogleInteractionsRequestBody = (
  request: LLMRequest,
  config: GoogleInteractionsBodyConfig
): Effect.Effect<GoogleInteractionsRequestBody, LLMError> =>
  Effect.gen(function* () {
    if (!Number.isSafeInteger(config.maxOutputTokens) || config.maxOutputTokens <= 0) {
      return yield* Effect.fail(
        new LLMError({
          cause: 'validation_error',
          message: `${config.providerName} maxOutputTokens must be a positive safe integer`,
          retryable: false
        })
      )
    }

    yield* validateProviderTranscript(request.messages)

    const messages = providerTranscriptMessages(request.messages)
    const names = callNames(messages)

    const transcript = Arr.flatten(
      yield* Effect.forEach(messages, message => lowerMessage(message, names, config.providerName))
    )

    const input: ReadonlyArray<InputStep> =
      request.stepContext === undefined || request.stepContext.length === 0
        ? transcript
        : [
            ...transcript,
            { type: 'user_input', content: [{ type: 'text', text: request.stepContext }] }
          ]

    const level = yield* thinkingLevel(request.reasoningEffort, config.providerName)
    const tools = yield* Effect.forEach(request.tools, lowerTool)

    return {
      model: request.model,
      input,
      stream: true,
      store: false,
      system_instruction: request.systemPrompt.length === 0 ? undefined : request.systemPrompt,
      tools: tools.length === 0 ? undefined : tools,
      generation_config: {
        max_output_tokens: config.maxOutputTokens,
        thinking_summaries: config.thinkingSummaries,
        thinking_level: level,
        tool_choice: request.toolChoice === 'none' && tools.length > 0 ? 'none' : undefined
      }
    }
  })

// =============================================================================
// Stream
// =============================================================================

const OptionalCount = Schema.optional(Schema.NullOr(Schema.Number))

const RawUsage = Schema.Struct({
  total_input_tokens: OptionalCount,
  total_cached_tokens: OptionalCount,
  total_output_tokens: OptionalCount,
  total_thought_tokens: OptionalCount
})

type RawUsage = typeof RawUsage.Type

const TextItem = Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) })

const OutputStep = Schema.Struct({
  type: Schema.String,
  id: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  arguments: Schema.optional(Schema.Json),
  signature: Schema.optional(Schema.String),
  summary: Schema.optional(Schema.Array(TextItem)),
  content: Schema.optional(Schema.Array(TextItem))
})

type OutputStep = typeof OutputStep.Type

const Delta = Schema.Struct({
  type: Schema.String,
  text: Schema.optional(Schema.String),
  arguments: Schema.optional(Schema.String),
  signature: Schema.optional(Schema.String),
  content: Schema.optional(TextItem)
})

type Delta = typeof Delta.Type

const InteractionError = Schema.Struct({
  code: Schema.optional(Schema.NullOr(Schema.String)),
  message: Schema.optional(Schema.NullOr(Schema.String))
})

const Interaction = Schema.Struct({
  id: Schema.optional(Schema.String),
  status: Schema.String,
  continuation_token: Schema.optional(Schema.NullOr(Schema.String)),
  usage: Schema.optional(RawUsage),
  errors: Schema.optional(Schema.Array(InteractionError))
})

type Interaction = typeof Interaction.Type

const StreamEvent = Schema.Union([
  Schema.Struct({
    event_type: Schema.Literal('step.start'),
    index: Schema.Number,
    step: OutputStep
  }),
  Schema.Struct({ event_type: Schema.Literal('step.delta'), index: Schema.Number, delta: Delta }),
  Schema.Struct({ event_type: Schema.Literal('step.stop'), index: Schema.Number }),
  Schema.Struct({
    event_type: Schema.Literal('interaction.status_update'),
    status: Schema.optional(Schema.String),
    continuation_token: Schema.optional(Schema.NullOr(Schema.String)),
    usage: Schema.optional(RawUsage)
  }),
  Schema.Struct({ event_type: Schema.Literal('interaction.completed'), interaction: Interaction }),
  Schema.Struct({ event_type: Schema.Literal('error'), error: Schema.optional(Schema.Json) })
])

type StreamEvent = typeof StreamEvent.Type

const decodeEventType = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ event_type: Schema.String }))
)

const decodeStreamEvent = Schema.decodeUnknownOption(Schema.fromJsonString(StreamEvent))

const ErrorDetail = Schema.Struct({
  code: Schema.optional(Schema.NullOr(Schema.Union([Schema.String, Schema.Number]))),
  status: Schema.optional(Schema.NullOr(Schema.String)),
  error_type: Schema.optional(Schema.NullOr(Schema.String)),
  message: Schema.optional(Schema.NullOr(Schema.String))
})

const decodeErrorDetail = Schema.decodeUnknownOption(ErrorDetail)

const knownEventTypes = new Set([
  'step.start',
  'step.delta',
  'step.stop',
  'interaction.status_update',
  'interaction.completed',
  'error'
])

type OpenStep =
  | { readonly type: 'thought'; readonly signature: string | undefined }
  | { readonly type: 'model_output' }
  | {
      readonly type: 'function_call'
      readonly id: string
      readonly name: string
      readonly args: string
      readonly signature: string | undefined
    }

export type GoogleInteractionsStreamDescriptor = {
  readonly providerId: string
  readonly providerName: string
}

/** The parse of one model call; `steps` restart with each continuation request. */
type ParseState = {
  /** The requested model: an echo of it in error text never decides the failure kind. */
  readonly model: string
  readonly steps: Map<number, OpenStep>
  calls: number
  /** Usage of each finished continuation request, then of the current one. */
  readonly usages: Array<RawUsage | undefined>
  usage: RawUsage | undefined
  /** The latest checkpoint Google sent, and the one the current request resumed from. */
  continuationToken: string | undefined
  sentToken: string | undefined
  /** Output arrived after the latest checkpoint: resuming from it would repeat that output. */
  outputSinceToken: boolean
  /** Set by `interaction.completed`: `continue` resumes with `continuationToken`. */
  terminal: 'done' | 'continue' | undefined
}

const invalidResponse = (
  descriptor: GoogleInteractionsStreamDescriptor,
  providerCode: string,
  responseIssue: 'missing_done' | undefined = undefined
) =>
  new LLMError({
    cause: 'invalid_response',
    message: `${descriptor.providerName} invalid_response`,
    retryable: false,
    provider: providerErrorInfo({
      provider: descriptor.providerId,
      kind: 'invalid_response',
      providerCode
    }),
    responseIssue
  })

const malformedCallCodes = new Set([
  'MALFORMED_FUNCTION_CALL',
  'MALFORMED_TOOL_CALL',
  'UNEXPECTED_TOOL_CALL',
  'MALFORMED_RESPONSE'
])

const contentFilterCodes = new Set([
  'SAFETY',
  'CONTENT_BLOCKED',
  'PROHIBITED_CONTENT',
  'BLOCKLIST',
  'SPII',
  'RECITATION',
  'IMAGE_SAFETY',
  'IMAGE_PROHIBITED_CONTENT',
  'IMAGE_RECITATION',
  'MODEL_ARMOR',
  'LANGUAGE'
])

/** The model's own invalid output: no retry fixes it, and its code says why. */
const invalidOutputCodes = new Set(['MISSING_THOUGHT_SIGNATURE', 'TOO_MANY_TOOL_CALLS', 'NO_IMAGE'])

/** Google's RPC status names, which name no kind the shared classifier reads. */
const rpcStatusKind = (code: string | undefined): ProviderFailureKind | undefined => {
  switch (code) {
    case 'RESOURCE_EXHAUSTED':
      return 'rate_limit'
    case 'UNAVAILABLE':
      return 'overloaded'
    case 'INTERNAL':
    case 'ABORTED':
    case 'DEADLINE_EXCEEDED':
      return 'server_error'
    default:
      return undefined
  }
}

/** A failure the model or Google reported inside the stream (`error`, a failed interaction). */
const streamFailure = (
  descriptor: GoogleInteractionsStreamDescriptor,
  state: ParseState,
  failure: {
    readonly code: string | undefined
    readonly status?: number | undefined
    readonly message: string
  }
) => {
  const normalized = failure.code?.trim().toUpperCase().replaceAll('-', '_')

  if (normalized !== undefined && malformedCallCodes.has(normalized)) {
    // A malformed call is the model's slip: a fresh attempt usually succeeds.
    return new LLMError({
      cause: 'provider_error',
      message: `${descriptor.providerName} stream`,
      retryable: true,
      provider: providerErrorInfo({
        provider: descriptor.providerId,
        kind: 'stream',
        providerCode: normalized.toLowerCase()
      })
    })
  }

  if (normalized !== undefined && contentFilterCodes.has(normalized)) {
    return invalidResponse(descriptor, 'content_filter')
  }

  if (normalized !== undefined && invalidOutputCodes.has(normalized)) {
    return invalidResponse(descriptor, normalized.toLowerCase())
  }

  const provider = classifyProviderFailure({
    provider: descriptor.providerId,
    message: failure.message,
    providerCode: normalized?.toLowerCase(),
    status: failure.status,
    echoedValues: [state.model],
    fallbackKind: rpcStatusKind(normalized)
  })

  return new LLMError({
    cause: providerFailureCause(provider.kind),
    message: `${descriptor.providerName} ${providerFailureCause(provider.kind)}`,
    retryable: providerFailureRetryable(provider.kind),
    provider
  })
}

const tokenCount = (value: number | null | undefined) =>
  Predicate.isNumber(value) && Number.isSafeInteger(value) && value >= 0 ? value : undefined

/**
 * Usage of one model call: input from the first request (a continuation bills it again; that stays
 * out of the call's input), output and thoughts summed over every request. `undefined` without the
 * input count.
 */
const toAgentUsage = (hops: ReadonlyArray<RawUsage | undefined>): AgentUsage | undefined => {
  const first = hops[0]
  const input = tokenCount(first?.total_input_tokens)

  if (input === undefined) return undefined

  const cached = Math.min(input, tokenCount(first?.total_cached_tokens) ?? 0)
  const text = hops.reduce((sum, hop) => sum + (tokenCount(hop?.total_output_tokens) ?? 0), 0)

  const reasoning = hops.reduce((sum, hop) => sum + (tokenCount(hop?.total_thought_tokens) ?? 0), 0)

  return AgentUsage.make({
    input: AgentInputUsage.make({ total: input, uncached: input - cached, cacheRead: cached }),
    output: AgentOutputUsage.make({ total: text + reasoning, text, reasoning })
  })
}

/** Every request reported its output: a sum over hops that missed one is only a floor. */
const usageComplete = (hops: ReadonlyArray<RawUsage | undefined>) =>
  hops.every(hop => tokenCount(hop?.total_output_tokens) !== undefined)

const signedReplay = (signature: string) =>
  LLMReasoningReplay.make({
    replay: SignedReasoningReplay.make({ provider: googleInteractionsReasoningProvider, signature })
  })

const isJsonRecord = (
  value: Schema.Json | undefined
): value is { readonly [key: string]: Schema.Json } =>
  value !== undefined && value !== null && Predicate.isObject(value) && !Array.isArray(value)

const decodeArguments = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))

const finishCall = (
  descriptor: GoogleInteractionsStreamDescriptor,
  step: Extract<OpenStep, { readonly type: 'function_call' }>
): Effect.Effect<ReadonlyArray<LLMEvent>, LLMError> =>
  Effect.gen(function* () {
    const params = yield* decodeArguments(step.args.trim().length === 0 ? '{}' : step.args).pipe(
      Effect.mapError(() => invalidResponse(descriptor, 'invalid_tool_arguments'))
    )

    // Function arguments are an object; a call with anything else never reaches a tool.
    if (!isJsonRecord(params)) {
      return yield* Effect.fail(invalidResponse(descriptor, 'invalid_tool_arguments'))
    }

    const call = yield* providerToolCallEvent({ id: step.id, name: step.name, params }, () =>
      invalidResponse(descriptor, 'invalid_tool_call')
    )

    return step.signature === undefined
      ? [call]
      : [signedReplay(`${callSignaturePrefix}${step.signature}`), call]
  })

const closeStep = (
  descriptor: GoogleInteractionsStreamDescriptor,
  step: OpenStep
): Effect.Effect<ReadonlyArray<LLMEvent>, LLMError> => {
  switch (step.type) {
    case 'thought':
      return Effect.succeed(step.signature === undefined ? [] : [signedReplay(step.signature)])
    case 'model_output':
      return Effect.succeed([])
    case 'function_call':
      return finishCall(descriptor, step)
  }
}

const closeOpenSteps = (descriptor: GoogleInteractionsStreamDescriptor, state: ParseState) =>
  Effect.gen(function* () {
    const events: Array<LLMEvent> = []

    for (const index of [...state.steps.keys()].sort((left, right) => left - right)) {
      const step = state.steps.get(index)

      if (step !== undefined) events.push(...(yield* closeStep(descriptor, step)))
    }

    state.steps.clear()

    return events
  })

const onStepStart = (
  descriptor: GoogleInteractionsStreamDescriptor,
  state: ParseState,
  index: number,
  step: OutputStep
): Effect.Effect<ReadonlyArray<LLMEvent>, LLMError> =>
  Effect.gen(function* () {
    switch (step.type) {
      case 'thought': {
        state.steps.set(index, { type: 'thought', signature: step.signature })

        return (step.summary ?? []).flatMap(item =>
          item.text === undefined || item.text.length === 0
            ? []
            : [LLMReasoningDelta.make({ text: item.text })]
        )
      }

      case 'model_output': {
        state.steps.set(index, { type: 'model_output' })
        const events: Array<LLMEvent> = []

        for (const item of step.content ?? []) {
          if (item.type !== 'text') {
            return yield* Effect.fail(invalidResponse(descriptor, 'unsupported_output'))
          }

          if (item.text !== undefined && item.text.length > 0) {
            events.push(LLMTextDelta.make({ text: item.text }))
          }
        }

        return events
      }

      case 'function_call': {
        if (step.id === undefined || step.name === undefined) {
          return yield* Effect.fail(invalidResponse(descriptor, 'invalid_tool_call'))
        }

        if (step.arguments !== undefined && !isJsonRecord(step.arguments)) {
          return yield* Effect.fail(invalidResponse(descriptor, 'invalid_tool_arguments'))
        }

        const args =
          step.arguments !== undefined && Object.keys(step.arguments).length > 0
            ? JSON.stringify(step.arguments)
            : ''

        state.steps.set(index, {
          type: 'function_call',
          id: step.id,
          name: step.name,
          args,
          signature: step.signature
        })
        state.calls += 1

        return [
          LLMToolInputStart.make({ id: step.id, name: step.name }),
          ...(args.length === 0 ? [] : [LLMToolInputDelta.make({ id: step.id, delta: args })])
        ]
      }

      default:
        return yield* Effect.fail(invalidResponse(descriptor, 'unsupported_step'))
    }
  })

const onStepDelta = (
  descriptor: GoogleInteractionsStreamDescriptor,
  state: ParseState,
  index: number,
  delta: Delta
): Effect.Effect<ReadonlyArray<LLMEvent>, LLMError> => {
  const step = state.steps.get(index)

  if (step === undefined) return Effect.fail(invalidResponse(descriptor, 'delta_without_step'))

  if (delta.type === 'text' && step.type === 'model_output') {
    return Effect.succeed(
      delta.text === undefined || delta.text.length === 0
        ? []
        : [LLMTextDelta.make({ text: delta.text })]
    )
  }

  // Citation metadata is outside the text surface.
  if (delta.type === 'text_annotation_delta' && step.type === 'model_output') {
    return Effect.succeed([])
  }

  if (delta.type === 'thought_summary' && step.type === 'thought') {
    const text = delta.content?.text

    return Effect.succeed(
      text === undefined || text.length === 0 ? [] : [LLMReasoningDelta.make({ text })]
    )
  }

  if (delta.type === 'thought_signature' && delta.signature !== undefined) {
    if (step.type !== 'model_output')
      state.steps.set(index, { ...step, signature: delta.signature })

    return Effect.succeed([])
  }

  if (delta.type === 'arguments_delta' && step.type === 'function_call') {
    const text = delta.arguments ?? ''
    state.steps.set(index, { ...step, args: `${step.args}${text}` })

    return Effect.succeed(
      text.length === 0 ? [] : [LLMToolInputDelta.make({ id: step.id, delta: text })]
    )
  }

  // Unknown output modalities fail rather than disappear from a successful answer.
  return Effect.fail(invalidResponse(descriptor, 'unsupported_delta'))
}

const onStepStop = (
  descriptor: GoogleInteractionsStreamDescriptor,
  state: ParseState,
  index: number
): Effect.Effect<ReadonlyArray<LLMEvent>, LLMError> => {
  const step = state.steps.get(index)

  if (step === undefined) return Effect.fail(invalidResponse(descriptor, 'stop_without_step'))

  state.steps.delete(index)

  return closeStep(descriptor, step)
}

const onCompleted = (
  descriptor: GoogleInteractionsStreamDescriptor,
  state: ParseState,
  interaction: Interaction
): Effect.Effect<ReadonlyArray<LLMEvent>, LLMError> =>
  Effect.gen(function* () {
    state.usage = interaction.usage ?? state.usage

    switch (interaction.status) {
      case 'requires_continuation': {
        const fresh = interaction.continuation_token ?? undefined

        // A checkpoint is safe to resume from only when nothing streamed after it.
        if (fresh !== undefined && fresh.length > 0 && fresh !== state.continuationToken) {
          state.continuationToken = fresh
          state.outputSinceToken = false
        }

        const token = state.continuationToken

        if (token === undefined || token.length === 0) {
          return yield* Effect.fail(invalidResponse(descriptor, 'continuation_without_token'))
        }

        if (state.outputSinceToken) {
          return yield* Effect.fail(invalidResponse(descriptor, 'unsafe_continuation'))
        }

        if (token === state.sentToken) {
          return yield* Effect.fail(invalidResponse(descriptor, 'continuation_without_progress'))
        }

        state.terminal = 'continue'

        return yield* closeOpenSteps(descriptor, state)
      }

      case 'failed':
      case 'cancelled': {
        const errors = interaction.errors ?? []
        const code = errors.find(error => Predicate.isString(error.code))?.code ?? undefined

        const message = errors
          .flatMap(error => (Predicate.isString(error.message) ? [error.message] : []))
          .join('\n')

        return yield* Effect.fail(streamFailure(descriptor, state, { code, message }))
      }

      // Truncated at the output limit: never reported as a normal completion.
      case 'incomplete':
        return yield* Effect.fail(invalidResponse(descriptor, 'max_output_tokens'))

      case 'completed':
      case 'requires_action': {
        const events = [...(yield* closeOpenSteps(descriptor, state))]
        const hops = [...state.usages, state.usage]
        const usage = toAgentUsage(hops)
        const stopReason = state.calls > 0 ? 'tool_use' : 'stop'

        if (usage !== undefined) events.push(LLMUsage.make({ usage }))

        events.push(
          usage === undefined || !usageComplete(hops)
            ? LLMDone.make({
                stopReason,
                providerStopReason: interaction.status,
                usageUnavailable: true
              })
            : LLMDone.make({ stopReason, providerStopReason: interaction.status })
        )
        state.terminal = 'done'

        return events
      }

      default:
        return yield* Effect.fail(invalidResponse(descriptor, 'unexpected_status'))
    }
  })

const onEvent = (
  descriptor: GoogleInteractionsStreamDescriptor,
  state: ParseState,
  event: StreamEvent
): Effect.Effect<ReadonlyArray<LLMEvent>, LLMError> => {
  switch (event.event_type) {
    // Output since the checkpoint, as OpenCode counts it: a step that starts with content (or a
    // call), any delta, and the stop of a call, which emits it. A text or thought step that only
    // closes after the checkpoint repeats nothing.
    case 'step.start':
      if (
        event.step.type === 'function_call' ||
        (event.step.content?.length ?? 0) > 0 ||
        (event.step.summary?.length ?? 0) > 0 ||
        event.step.signature !== undefined
      ) {
        state.outputSinceToken = true
      }

      return onStepStart(descriptor, state, event.index, event.step)
    case 'step.delta':
      state.outputSinceToken = true

      return onStepDelta(descriptor, state, event.index, event.delta)
    case 'step.stop':
      if (state.steps.get(event.index)?.type === 'function_call') state.outputSinceToken = true

      return onStepStop(descriptor, state, event.index)
    case 'interaction.status_update': {
      state.usage = event.usage ?? state.usage

      if (
        Predicate.isString(event.continuation_token) &&
        event.continuation_token.length > 0 &&
        event.continuation_token !== state.continuationToken
      ) {
        state.continuationToken = event.continuation_token
        state.outputSinceToken = false
      }

      return Effect.succeed([])
    }

    case 'interaction.completed':
      return onCompleted(descriptor, state, event.interaction)
    case 'error': {
      // Google sends a structured error, or its message alone.
      if (Predicate.isString(event.error)) {
        return Effect.fail(
          streamFailure(descriptor, state, { code: undefined, message: event.error })
        )
      }

      const detail = Option.getOrUndefined(decodeErrorDetail(event.error))
      const code = Predicate.isString(detail?.code) ? detail.code : undefined
      const status = Predicate.isNumber(detail?.code) ? detail.code : undefined

      return Effect.fail(
        streamFailure(descriptor, state, {
          code: code ?? detail?.error_type ?? detail?.status ?? undefined,
          status,
          message: detail?.message ?? ''
        })
      )
    }
  }
}

const onData = (
  descriptor: GoogleInteractionsStreamDescriptor,
  state: ParseState,
  data: string
): Effect.Effect<ReadonlyArray<LLMEvent>, LLMError> => {
  // Frames after the terminal event are ignored.
  if (state.terminal !== undefined) return Effect.succeed([])

  const type = Option.getOrUndefined(decodeEventType(data))?.event_type

  if (type === undefined) return Effect.fail(invalidResponse(descriptor, 'invalid_stream_event'))

  // Google adds event types (`interaction.created`, …) that carry nothing for the step.
  if (!knownEventTypes.has(type)) return Effect.succeed([])

  const event = Option.getOrUndefined(decodeStreamEvent(data))

  return event === undefined
    ? Effect.fail(invalidResponse(descriptor, 'invalid_stream_event'))
    : onEvent(descriptor, state, event)
}

const sseData = (block: string) => {
  const data = block
    .split('\n')
    .filter(line => line.startsWith('data:'))
    .map(line => line.slice(5).trimStart())
    .join('\n')
    .trim()

  return data.length === 0 || data === '[DONE]' ? undefined : data
}

const onBlocks = (
  descriptor: GoogleInteractionsStreamDescriptor,
  state: ParseState,
  blocks: ReadonlyArray<string>
) =>
  Effect.gen(function* () {
    const events: Array<LLMEvent> = []

    for (const block of blocks) {
      const data = sseData(block)

      if (data !== undefined) events.push(...(yield* onData(descriptor, state, data)))
    }

    return events
  })

const normalizeNewlines = (text: string) => text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')

/** One response body's events. A body that ends without the terminal event fails `missing_done`. */
const responseEvents = (
  descriptor: GoogleInteractionsStreamDescriptor,
  state: ParseState,
  response: HttpClientResponse.HttpClientResponse
): Stream.Stream<LLMEvent, LLMError> =>
  Stream.suspend(() => {
    let buffer = ''

    const reads = response.stream.pipe(
      Stream.mapError(
        () =>
          new LLMError({
            cause: 'provider_error',
            message: `Could not read ${descriptor.providerName} stream`,
            retryable: true,
            provider: providerErrorInfo({ provider: descriptor.providerId, kind: 'stream' })
          })
      ),
      decodeBodyReads,
      Stream.mapEffect(body =>
        Effect.gen(function* () {
          const blocks = normalizeNewlines(`${buffer}${body.text}`).split('\n\n')
          buffer = blocks.pop() ?? ''

          return bodyChunkEvents(yield* onBlocks(descriptor, state, blocks), body)
        })
      ),
      // The terminal frame ends the read: a body left open after it is never waited on.
      Stream.takeUntil(() => state.terminal !== undefined),
      Stream.flatMap(events => Stream.fromIterable(events))
    )

    const tail = Stream.fromEffect(
      Effect.gen(function* () {
        const events = buffer.trim().length > 0 ? yield* onBlocks(descriptor, state, [buffer]) : []

        if (state.terminal === undefined) {
          return yield* Effect.fail(
            invalidResponse(descriptor, 'incomplete_stream', 'missing_done')
          )
        }

        return events
      })
    ).pipe(Stream.flatMap(events => Stream.fromIterable(events)))

    return reads.pipe(Stream.concat(tail))
  })

export type GoogleInteractionsHttpFailure = {
  readonly status: number
  readonly headers: Readonly<Record<string, string>>
  readonly body: string
  readonly model: string
  readonly nowMs: number
}

export type GoogleInteractionsTransport = GoogleInteractionsStreamDescriptor & {
  readonly url: string
  /** Auth and attribution headers; they win over every other header. */
  readonly headers: Readonly<Record<string, string>>
  readonly extraHeaders?: Readonly<Record<string, string>> | undefined
  /** Classifies a non-2xx response (vendor quota and eligibility signals). */
  readonly classifyHttpFailure: (failure: GoogleInteractionsHttpFailure) => ProviderErrorInfo
  /** Whether a classified failure is retried; by its kind unless the vendor says otherwise. */
  readonly retryable?: ((provider: ProviderErrorInfo) => boolean) | undefined
}

const send = (
  client: HttpClient.HttpClient,
  transport: GoogleInteractionsTransport,
  body: GoogleInteractionsRequestBody
): Effect.Effect<HttpClientResponse.HttpClientResponse, LLMError> =>
  Effect.gen(function* () {
    // The body is JSON by construction (tool arguments were decoded as JSON); `undefined` fields
    // are left out.
    const serialized = JSON.stringify(replaceLoneSurrogatesDeep(body))

    const response = yield* client
      .execute(
        HttpClientRequest.post(transport.url).pipe(
          HttpClientRequest.setHeaders({
            ...transport.extraHeaders,
            accept: 'text/event-stream',
            'content-type': 'application/json',
            ...transport.headers
          }),
          HttpClientRequest.bodyText(serialized, 'application/json')
        )
      )
      .pipe(
        Effect.mapError(
          () =>
            new LLMError({
              cause: 'provider_error',
              message: `${transport.providerName} request failed`,
              retryable: true,
              provider: providerErrorInfo({ provider: transport.providerId, kind: 'network' })
            })
        )
      )

    if (response.status >= 200 && response.status < 300) return response

    const text = yield* response.text.pipe(Effect.orElseSucceed(() => ''))

    const provider = transport.classifyHttpFailure({
      status: response.status,
      headers: response.headers,
      body: text,
      model: body.model,
      nowMs: yield* Clock.currentTimeMillis
    })

    return yield* Effect.fail(
      new LLMError({
        cause: providerFailureCause(provider.kind),
        message: `${transport.providerName} returned ${response.status}`,
        retryable: (transport.retryable ?? (info => providerFailureRetryable(info.kind)))(provider),
        provider
      })
    )
  })

/**
 * Streams one model call. An interaction that ends `requires_continuation` resumes with its
 * continuation token, at most `maxContinuations` times; the call's usage spans every request.
 */
export const streamGoogleInteractions = (
  transport: GoogleInteractionsTransport,
  body: GoogleInteractionsRequestBody
): Stream.Stream<LLMEvent, LLMError, HttpClient.HttpClient> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient

      const state: ParseState = {
        model: body.model,
        steps: new Map(),
        calls: 0,
        usages: [],
        usage: undefined,
        continuationToken: undefined,
        sentToken: undefined,
        outputSinceToken: false,
        terminal: undefined
      }

      const request = (continuation: number): Stream.Stream<LLMEvent, LLMError> =>
        Stream.unwrap(
          Effect.suspend(() => {
            const token = continuation === 0 ? undefined : state.continuationToken

            state.sentToken = token

            return send(
              client,
              transport,
              token === undefined ? body : { ...body, continuation_token: token }
            )
          }).pipe(Effect.map(response => responseEvents(transport, state, response)))
        ).pipe(
          Stream.concat(
            Stream.suspend(() => {
              if (state.terminal !== 'continue') return Stream.empty

              if (continuation >= maxContinuations) {
                return Stream.fail(invalidResponse(transport, 'too_many_continuations'))
              }

              state.usages.push(state.usage)
              state.usage = undefined
              state.terminal = undefined

              return request(continuation + 1)
            })
          )
        )

      return request(0)
    })
  )
