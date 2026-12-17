import { Clock, Effect, Layer, Match, Option, Predicate, Ref, Result, Stream } from 'effect'
import {
  HttpClient,
  HttpClientRequest,
  type HttpClientError,
  type HttpClientResponse
} from 'effect/http'
import * as Schema from 'effect/Schema'
import {
  AgentInputUsage,
  AgentOutputUsage,
  AgentUsage,
  type AgentReasoningEffort,
  type ToolCall,
  attachmentSourceText,
  assistantContent,
  assistantHostToolCalls,
  filePartText,
  isTextDocumentMimeType,
  messageContextText,
  noteContentBlocks,
  noteText,
  replaceLoneSurrogatesDeep,
  prependMessageContextToContent,
  providerTranscriptMessages,
  RedactedReasoningReplay,
  SignedReasoningReplay,
  type AgentMessage,
  type AssistantAgentMessage,
  type AssistantPart,
  type Content,
  type NoteMessage,
  type ContentPart,
  type ProviderFailureKind,
  type ToolDef
} from '@yolk-sdk/agent/protocol'
import {
  LLMError,
  LLMDone,
  LLMProvider,
  LLMReasoningDelta,
  LLMReasoningReplay,
  LLMTextDelta,
  LLMToolInputDelta,
  LLMToolInputStart,
  LLMUsage,
  type LLMEvent,
  type LLMRequest
} from '@yolk-sdk/agent/loop'
import {
  anthropicClaudeAuthorizationHeaders,
  anthropicClaudeCodeEntrypoint,
  anthropicClaudeCodeVersion,
  anthropicClaudeOAuthUserAgent
} from './anthropic/claude.ts'
import type { OAuthAccessToken } from '@yolk-sdk/agent/oauth'
import {
  classifyProviderFailure,
  providerErrorInfo,
  providerFailureCause,
  providerFailureRetryable
} from './provider-error.ts'
import { validateProviderTranscript } from './transcript.ts'
import { bodyChunkEvents, decodeBodyReads } from './heartbeat-internal.ts'
import { providerToolCallEvent } from './tool-call-internal.ts'
import {
  isToolJsonSchemaOmittedNull,
  withoutToolJsonSchemaOmittedNullMarker
} from '../protocol/tool-json-schema-marker.ts'
import { anthropicClaudeQuotaResetsAtMs } from './quota-reset-internal.ts'

/**
 * Lifetime of the prompt-cache entries the request writes. `5m` is Anthropic's default; `1h` costs
 * more to write (2x base input instead of 1.25x) but survives idle gaps such as pending approvals.
 */
export type AnthropicPromptCacheTtl = '5m' | '1h'

/**
 * Adaptive thinking (`thinking: { type: 'adaptive' }`). `display: 'summarized'` returns readable
 * thinking summaries; `omitted`, the API default on newer models, returns thinking blocks with
 * empty text. `prefixMismatchBehavior` sets `block_binding.prefix_mismatch_behavior` (with the
 * `thinking-binding-controls-2026-08-01` beta): what Anthropic does with a replayed thinking block
 * whose earlier system prompt, tools or messages changed. `drop_block` drops it (the model thinks
 * again); `error` rejects the request. Absent, Anthropic applies its account default.
 */
export type AnthropicThinkingConfig = {
  readonly display: 'summarized' | 'omitted'
  readonly prefixMismatchBehavior?: 'error' | 'drop_block'
}

export type AnthropicClaudeProviderConfig = {
  readonly token: OAuthAccessToken
  readonly messagesUrl?: string
  readonly maxTokens: number
  readonly extraHeaders?: Readonly<Record<string, string>>
  /** Default `5m`. */
  readonly promptCacheTtl?: AnthropicPromptCacheTtl
  /** Absent: no `thinking` field, so the model's own default applies. */
  readonly thinking?: AnthropicThinkingConfig
  /** Default `true`: `eager_input_streaming` on every tool (`anthropicToolEagerInputStreaming`). */
  readonly eagerInputStreaming?: boolean
}

type AnthropicCacheControl = {
  readonly type: 'ephemeral'
  readonly ttl?: '1h'
}

type AnthropicTextBlock = {
  readonly type: 'text'
  readonly text: string
  readonly cache_control?: AnthropicCacheControl
}

type AnthropicSystemBlock = AnthropicTextBlock

type AnthropicImageBlock = {
  readonly type: 'image'
  readonly source:
    | {
        readonly type: 'base64'
        readonly media_type: string
        readonly data: string
      }
    | {
        readonly type: 'url'
        readonly url: string
      }
  readonly cache_control?: AnthropicCacheControl
}

type AnthropicDocumentBlock = {
  readonly type: 'document'
  readonly source:
    | {
        readonly type: 'base64'
        readonly media_type: 'application/pdf'
        readonly data: string
      }
    | {
        readonly type: 'url'
        readonly url: string
      }
  readonly title?: string
  readonly cache_control?: AnthropicCacheControl
}

type AnthropicToolUseBlock = {
  readonly type: 'tool_use'
  readonly id: string
  readonly name: string
  readonly input: Schema.Json
  readonly cache_control?: AnthropicCacheControl
}

type AnthropicToolResultContentBlock =
  | AnthropicTextBlock
  | AnthropicImageBlock
  | AnthropicDocumentBlock

type AnthropicToolResultBlock = {
  readonly type: 'tool_result'
  readonly tool_use_id: string
  readonly content: string | ReadonlyArray<AnthropicToolResultContentBlock>
  readonly is_error?: boolean
  readonly cache_control?: AnthropicCacheControl
}

type AnthropicUserBlock =
  | AnthropicTextBlock
  | AnthropicImageBlock
  | AnthropicDocumentBlock
  | AnthropicToolResultBlock

type AnthropicThinkingBlock = {
  readonly type: 'thinking'
  readonly thinking: string
  readonly signature: string
}

type AnthropicRedactedThinkingBlock = {
  readonly type: 'redacted_thinking'
  readonly data: string
}

type AnthropicAssistantBlock =
  | AnthropicTextBlock
  | AnthropicToolUseBlock
  | AnthropicThinkingBlock
  | AnthropicRedactedThinkingBlock

type AnthropicMessage =
  | { readonly role: 'user'; readonly content: string | ReadonlyArray<AnthropicUserBlock> }
  | { readonly role: 'assistant'; readonly content: ReadonlyArray<AnthropicAssistantBlock> }

type TopLevelJsonSchemaCombinatorKey = 'anyOf' | 'oneOf' | 'allOf'

type TopLevelJsonSchemaCombinator = {
  readonly key: TopLevelJsonSchemaCombinatorKey
  readonly items: ReadonlyArray<Schema.Json>
}

type AnthropicTool = {
  readonly name: string
  readonly description: string
  readonly input_schema: Schema.Json
  readonly eager_input_streaming?: true
  readonly cache_control?: AnthropicCacheControl
}

type AnthropicThinkingRequest = {
  readonly type: 'adaptive'
  readonly display: AnthropicThinkingConfig['display']
  readonly block_binding?: {
    readonly prefix_mismatch_behavior: NonNullable<
      AnthropicThinkingConfig['prefixMismatchBehavior']
    >
  }
}

/** Messages `output_config.effort` levels (model dependent; `xhigh` and `max` on newer models). */
type AnthropicEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/**
 * How each request effort reaches Messages. Messages has no effort below `low`: `minimal` is left
 * out, so the model's own default applies (kept for hosts that already send it), and `none` is
 * rejected rather than sent as a default that reasons.
 */
const anthropicEffortLowering = {
  none: 'unsupported',
  minimal: 'omit',
  low: 'low',
  medium: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  max: 'max'
} satisfies {
  readonly [Effort in AgentReasoningEffort]: AnthropicEffort | 'omit' | 'unsupported'
}

const anthropicOutputConfig = (
  effort: AgentReasoningEffort | undefined
): Effect.Effect<{ readonly effort: AnthropicEffort } | undefined, LLMError> => {
  if (effort === undefined) return Effect.succeed(undefined)

  const lowered = anthropicEffortLowering[effort]

  if (lowered === 'omit') return Effect.succeed(undefined)

  if (lowered === 'unsupported') {
    return Effect.fail(
      new LLMError({
        cause: 'validation_error',
        message: `Anthropic Messages does not support reasoning effort ${effort}`,
        retryable: false
      })
    )
  }

  return Effect.succeed({ effort: lowered })
}

type AnthropicRequestBody = {
  readonly model: string
  readonly system: ReadonlyArray<AnthropicSystemBlock>
  readonly messages: ReadonlyArray<AnthropicMessage>
  readonly max_tokens: number
  readonly output_config?: {
    readonly effort: AnthropicEffort
  }
  readonly thinking?: AnthropicThinkingRequest
  readonly stream?: true
  readonly tools?: ReadonlyArray<AnthropicTool>
  readonly tool_choice?: { readonly type: 'none' }
}

type AnthropicToolBlockState = {
  readonly id: string
  readonly name: string
  readonly partialJson: string
}

const anthropicClaudeSystemIdentity = "You are Claude Code, Anthropic's official CLI for Claude."

const anthropicClaudeBillingPrefix = 'x-anthropic-billing-header:'

const anthropicClaudeToolPrefix = 'mcp_'

const anthropicClaudeVersion = '2023-06-01'

const anthropicClaudeCchSalt = '59cf53e54c78'

const anthropicClaudeCchPositions: ReadonlyArray<number> = [4, 7, 20]

const anthropicClaudeEffortBeta = 'effort-2025-11-24'

const anthropicClaudeInterleavedThinkingBeta = 'interleaved-thinking-2025-05-14'

const anthropicThinkingBindingControlsBeta = 'thinking-binding-controls-2026-08-01'

const anthropicClaudeRequiredBetas: ReadonlyArray<string> = [
  'claude-code-20250219',
  'oauth-2025-04-20',
  anthropicClaudeInterleavedThinkingBeta,
  'prompt-caching-scope-2026-01-05',
  'context-management-2025-06-27',
  'advisor-tool-2026-03-01'
]

const anthropicClaudeSystemTextReplacements: ReadonlyArray<{
  readonly match: string
  readonly replacement: string
}> = [
  {
    match: 'if OpenCode honestly',
    replacement: 'if the assistant honestly'
  },
  {
    match: 'Here is some useful information about the environment you are running in:',
    replacement: 'Environment context you are running in:'
  }
]

const anthropicClaudeStainlessPackageVersion = '0.81.0'

// Claude subscription OAuth is fingerprinted against Claude Code tool names.
const prefixClaudeToolName = (name: string) =>
  `${anthropicClaudeToolPrefix}${name.charAt(0).toUpperCase()}${name.slice(1)}`

const unprefixClaudeToolName = (name: string) => {
  if (!name.startsWith(anthropicClaudeToolPrefix)) {
    return name
  }

  const unprefixed = name.slice(anthropicClaudeToolPrefix.length)

  if (unprefixed === 'StructuredOutput') {
    return unprefixed
  }

  return `${unprefixed.charAt(0).toLowerCase()}${unprefixed.slice(1)}`
}

const anthropicClaudeMessagesUrl = 'https://api.anthropic.com/v1/messages?beta=true'

const anthropicClaudeProvider = 'anthropic_claude'

/**
 * `AssistantReasoningReplay.provider` of the reasoning the Claude provider captures and replays.
 */
export const anthropicClaudeReasoningReplayProvider = anthropicClaudeProvider

const anthropicClaudeIdentitySystemBlock: AnthropicSystemBlock = {
  type: 'text',
  text: anthropicClaudeSystemIdentity
}

const randomHex = (byteLength: number) => {
  const crypto = globalThis.crypto
  const bytes = new Uint8Array(byteLength)

  if (crypto !== undefined && Predicate.isFunction(crypto.getRandomValues)) {
    crypto.getRandomValues(bytes)
  }

  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
}

const makeAnthropicClaudeRequestId = () => {
  const crypto = globalThis.crypto

  if (crypto !== undefined && Predicate.isFunction(crypto.randomUUID)) {
    return crypto.randomUUID()
  }

  return randomHex(16)
}

const sha256Hex = (value: string): Effect.Effect<string, LLMError> => {
  const crypto = globalThis.crypto

  if (crypto === undefined || crypto.subtle === undefined) {
    return Effect.fail(
      new LLMError({
        cause: 'provider_error',
        message: 'Web Crypto SHA-256 is required for Anthropic Claude OAuth billing headers',
        retryable: false
      })
    )
  }

  return Effect.tryPromise({
    try: () =>
      crypto.subtle
        .digest('SHA-256', new TextEncoder().encode(value))
        .then(buffer =>
          Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, '0')).join('')
        ),
    catch: error =>
      new LLMError({
        cause: 'provider_error',
        message: `Could not compute Anthropic Claude OAuth billing header: ${error instanceof Error ? error.message : String(error)}`,
        retryable: false
      })
  })
}

// Claude Code sends a UUID session id; derive a stable one from the host cache key.
const anthropicClaudeSessionIdFromCacheKey = (cacheKey: string) =>
  sha256Hex(cacheKey).pipe(
    Effect.map(
      hash =>
        `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-` +
        `${'89ab'.charAt(Number.parseInt(hash.charAt(16), 16) % 4)}${hash.slice(17, 20)}-` +
        hash.slice(20, 32)
    )
  )

const computeAnthropicClaudeCch = (messageText: string) =>
  sha256Hex(messageText).pipe(Effect.map(hash => hash.slice(0, 5)))

const computeAnthropicClaudeVersionSuffix = (messageText: string) => {
  const chars = anthropicClaudeCchPositions.map(index => messageText[index] ?? '0').join('')

  return sha256Hex(`${anthropicClaudeCchSalt}${chars}${anthropicClaudeCodeVersion}`).pipe(
    Effect.map(hash => hash.slice(0, 3))
  )
}

const firstUserMessageText = (messages: ReadonlyArray<AnthropicMessage>) => {
  for (const message of messages) {
    if (message.role !== 'user') {
      continue
    }

    if (Predicate.isString(message.content)) {
      return message.content
    }

    for (const block of message.content) {
      if (block.type === 'text') {
        return block.text
      }
    }
  }

  return ''
}

const makeAnthropicClaudeBillingSystemBlock = (
  messages: ReadonlyArray<AnthropicMessage>
): Effect.Effect<AnthropicSystemBlock, LLMError> => {
  const text = firstUserMessageText(messages)

  return Effect.all({
    cch: computeAnthropicClaudeCch(text),
    suffix: computeAnthropicClaudeVersionSuffix(text)
  }).pipe(
    Effect.map(({ cch, suffix }): AnthropicSystemBlock => ({
      type: 'text',
      text:
        `${anthropicClaudeBillingPrefix} ` +
        `cc_version=${anthropicClaudeCodeVersion}.${suffix}; ` +
        `cc_entrypoint=${anthropicClaudeCodeEntrypoint}; ` +
        `cch=${cch};`
    }))
  )
}

const sanitizeAnthropicClaudeSystemText = (text: string) => {
  let result = text

  for (const rule of anthropicClaudeSystemTextReplacements) {
    result = result.split(rule.match).join(rule.replacement)
  }

  return result
}

const anthropicClaudeModelBetas = (model: string) => {
  const lowerModel = model.toLowerCase()

  const baseBetas = lowerModel.includes('haiku')
    ? anthropicClaudeRequiredBetas.filter(beta => beta !== anthropicClaudeInterleavedThinkingBeta)
    : anthropicClaudeRequiredBetas

  if (
    !lowerModel.includes('haiku') &&
    (lowerModel.includes('4-6') || lowerModel.includes('4-7')) &&
    !baseBetas.includes(anthropicClaudeEffortBeta)
  ) {
    return [...baseBetas, anthropicClaudeEffortBeta]
  }

  return baseBetas
}

const anthropicClaudeBetaHeader = (input: {
  readonly model: string
  readonly thinking: AnthropicThinkingConfig | undefined
}) => {
  const betas = anthropicClaudeModelBetas(input.model)

  return input.thinking?.prefixMismatchBehavior === undefined
    ? betas.join(',')
    : [...betas, anthropicThinkingBindingControlsBeta].join(',')
}

const makeAnthropicClaudeCompatibilityHeaders = (input: {
  readonly model: string
  readonly sessionId: string
  readonly thinking: AnthropicThinkingConfig | undefined
}) => ({
  'anthropic-beta': anthropicClaudeBetaHeader(input),
  'anthropic-dangerous-direct-browser-access': 'true',
  'anthropic-version': anthropicClaudeVersion,
  'user-agent': anthropicClaudeOAuthUserAgent,
  'x-app': 'cli',
  'x-client-request-id': makeAnthropicClaudeRequestId(),
  'X-Claude-Code-Session-Id': input.sessionId,
  'x-stainless-arch': 'unknown',
  'x-stainless-lang': 'js',
  'x-stainless-os': 'unknown',
  'x-stainless-package-version': anthropicClaudeStainlessPackageVersion,
  'x-stainless-retry-count': '0',
  'x-stainless-runtime': 'node',
  'x-stainless-runtime-version': 'unknown',
  'x-stainless-timeout': '600'
})

// Keep app instructions out of `system[]`; Anthropic can reject/limit otherwise.
const prependSystemPromptToFirstUserMessage = (
  messages: ReadonlyArray<AnthropicMessage>,
  systemPrompt: string
): ReadonlyArray<AnthropicMessage> => {
  const sanitizedSystemPrompt = sanitizeAnthropicClaudeSystemText(systemPrompt).trim()

  if (sanitizedSystemPrompt.length === 0) {
    return messages
  }

  let relocated = false

  return messages.map(message => {
    if (relocated || message.role !== 'user') {
      return message
    }

    relocated = true

    if (Predicate.isString(message.content)) {
      return { ...message, content: `${sanitizedSystemPrompt}\n\n${message.content}` }
    }

    return {
      ...message,
      content: [{ type: 'text', text: sanitizedSystemPrompt }, ...message.content]
    }
  })
}

class AnthropicTextResponseBlock extends Schema.Class<AnthropicTextResponseBlock>(
  'AnthropicTextResponseBlock'
)({
  type: Schema.Literal('text'),
  text: Schema.String
}) {}

class AnthropicThinkingResponseBlock extends Schema.Class<AnthropicThinkingResponseBlock>(
  'AnthropicThinkingResponseBlock'
)({
  type: Schema.Literal('thinking'),
  thinking: Schema.String,
  signature: Schema.optional(Schema.String)
}) {}

class AnthropicRedactedThinkingResponseBlock extends Schema.Class<AnthropicRedactedThinkingResponseBlock>(
  'AnthropicRedactedThinkingResponseBlock'
)({
  type: Schema.Literal('redacted_thinking'),
  data: Schema.String
}) {}

class AnthropicToolUseResponseBlock extends Schema.Class<AnthropicToolUseResponseBlock>(
  'AnthropicToolUseResponseBlock'
)({
  type: Schema.Literal('tool_use'),
  id: Schema.String,
  name: Schema.String,
  input: Schema.Json
}) {}

const AnthropicContentResponseBlock = Schema.Union([
  AnthropicTextResponseBlock,
  AnthropicThinkingResponseBlock,
  AnthropicRedactedThinkingResponseBlock,
  AnthropicToolUseResponseBlock
])

class AnthropicUsageResponse extends Schema.Class<AnthropicUsageResponse>('AnthropicUsageResponse')(
  {
    input_tokens: Schema.Number,
    output_tokens: Schema.Number,
    cache_read_input_tokens: Schema.optional(Schema.NullOr(Schema.Number)),
    cache_creation_input_tokens: Schema.optional(Schema.NullOr(Schema.Number))
  }
) {}

class AnthropicStreamUsageResponse extends Schema.Class<AnthropicStreamUsageResponse>(
  'AnthropicStreamUsageResponse'
)({
  input_tokens: Schema.optional(Schema.NullOr(Schema.Number)),
  output_tokens: Schema.optional(Schema.NullOr(Schema.Number)),
  cache_read_input_tokens: Schema.optional(Schema.NullOr(Schema.Number)),
  cache_creation_input_tokens: Schema.optional(Schema.NullOr(Schema.Number))
}) {}

class AnthropicMessageResponse extends Schema.Class<AnthropicMessageResponse>(
  'AnthropicMessageResponse'
)({
  content: Schema.Array(AnthropicContentResponseBlock),
  stop_reason: Schema.optionalKey(Schema.NullOr(Schema.String)),
  usage: Schema.optional(AnthropicUsageResponse)
}) {}

const JsonFromJsonString = Schema.fromJsonString(Schema.Json)

const schemaErrorMessage = (error: Schema.SchemaError) => String(error)

const schemaErrorToLlmError =
  (cause: LLMError['cause'], message: string) => (error: Schema.SchemaError) =>
    new LLMError({
      cause,
      message: `${message}: ${schemaErrorMessage(error)}`,
      retryable: false
    })

const encodeJsonString = (value: Schema.Json, message: string) =>
  Schema.encodeEffect(JsonFromJsonString)(value).pipe(
    Effect.mapError(schemaErrorToLlmError('provider_error', message))
  )

const unsupportedContentError = (contentType: string) =>
  new LLMError({
    cause: 'provider_error',
    message: `${contentType} content is not supported by the Anthropic Claude provider yet`,
    retryable: false
  })

const imageToAnthropicBlock = (
  part: Extract<ContentPart, { readonly _tag: 'Image' }>
): Effect.Effect<AnthropicImageBlock, LLMError> =>
  Match.value(part.source).pipe(
    Match.tag('InlineBase64', (source): Effect.Effect<AnthropicImageBlock, LLMError> =>
      Effect.succeed({
        type: 'image',
        source: {
          type: 'base64',
          media_type: part.mimeType,
          data: source.data
        }
      })
    ),
    Match.tag('Url', (source): Effect.Effect<AnthropicImageBlock, LLMError> =>
      Effect.succeed({
        type: 'image',
        source: {
          type: 'url',
          url: source.url
        }
      })
    ),
    Match.tag('Ref', () => Effect.fail(unsupportedContentError('Unresolved image source'))),
    Match.exhaustive
  )

const pdfDocumentToAnthropicBlock = (
  part: Extract<ContentPart, { readonly _tag: 'Document' }>
): Effect.Effect<AnthropicDocumentBlock, LLMError> =>
  Match.value(part.source).pipe(
    Match.tag('InlineBase64', (source): Effect.Effect<AnthropicDocumentBlock, LLMError> =>
      Effect.succeed({
        type: 'document',
        source: {
          type: 'base64',
          media_type: 'application/pdf',
          data: source.data
        },
        title: part.title ?? part.filename
      })
    ),
    Match.tag('Url', (source): Effect.Effect<AnthropicDocumentBlock, LLMError> =>
      Effect.succeed({
        type: 'document',
        source: {
          type: 'url',
          url: source.url
        },
        title: part.title ?? part.filename
      })
    ),
    Match.tag('Ref', () => Effect.fail(unsupportedContentError('Unresolved document source'))),
    Match.exhaustive
  )

const textDocumentToAnthropicBlock = (part: Extract<ContentPart, { readonly _tag: 'Document' }>) =>
  attachmentSourceText(part.source).pipe(
    Effect.mapError(() => unsupportedContentError('Invalid document text')),
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.fail(unsupportedContentError('Unresolved document source')),
        onSome: text => {
          const block: AnthropicTextBlock = {
            type: 'text',
            text: `Document: ${part.title ?? part.filename}\n\n${text}`
          }

          return Effect.succeed(block)
        }
      })
    )
  )

const contentPartToAnthropicBlock = (
  part: ContentPart
): Effect.Effect<AnthropicToolResultContentBlock, LLMError> =>
  Match.value(part).pipe(
    Match.tag('Text', (current): Effect.Effect<AnthropicToolResultContentBlock, LLMError> =>
      Effect.succeed({ type: 'text', text: current.text })
    ),
    Match.tag('Image', current => imageToAnthropicBlock(current)),
    Match.tag('Document', current =>
      isTextDocumentMimeType(current.mimeType)
        ? textDocumentToAnthropicBlock(current)
        : current.mimeType === 'application/pdf'
          ? pdfDocumentToAnthropicBlock(current)
          : Effect.fail(unsupportedContentError(`Document ${current.mimeType}`))
    ),
    Match.tag('Audio', () => Effect.fail(unsupportedContentError('Audio'))),
    Match.tag('File', (current): Effect.Effect<AnthropicToolResultContentBlock, LLMError> =>
      Effect.succeed({ type: 'text', text: filePartText(current) })
    ),
    Match.exhaustive
  )

const contentToAnthropicContent = (
  content: Content
): Effect.Effect<string | ReadonlyArray<AnthropicToolResultContentBlock>, LLMError> =>
  Predicate.isString(content)
    ? Effect.succeed(content)
    : Effect.forEach(content, contentPartToAnthropicBlock)

const contentPartToText = (part: ContentPart, owner: string): Effect.Effect<string, LLMError> =>
  Match.value(part).pipe(
    Match.tag('Text', current => Effect.succeed(current.text)),
    Match.tag('Image', () => Effect.fail(unsupportedContentError(`${owner} image`))),
    Match.tag('Document', () => Effect.fail(unsupportedContentError(`${owner} document`))),
    Match.tag('Audio', () => Effect.fail(unsupportedContentError(`${owner} audio`))),
    Match.tag('File', current => Effect.succeed(filePartText(current))),
    Match.exhaustive
  )

const contentToText = (content: Content, owner: string): Effect.Effect<string, LLMError> =>
  Predicate.isString(content)
    ? Effect.succeed(content)
    : Effect.forEach(content, part => contentPartToText(part, owner)).pipe(
        Effect.map(textParts => textParts.join('\n'))
      )

const toolCallToAnthropicBlock = (
  call: ToolCall,
  claudeCompatibility: boolean
): Effect.Effect<AnthropicToolUseBlock, LLMError> =>
  Schema.decodeUnknownEffect(Schema.Json)(call.params).pipe(
    Effect.mapError(
      schemaErrorToLlmError('provider_error', 'Invalid Anthropic Claude tool arguments JSON')
    ),
    Effect.map((input): AnthropicToolUseBlock => ({
      type: 'tool_use',
      id: call.id,
      name: claudeCompatibility ? prefixClaudeToolName(call.name) : call.name,
      input
    }))
  )

const isJsonObject = (value: Schema.Json | undefined): value is Schema.JsonObject =>
  value !== undefined && Predicate.isObjectOrArray(value) && !Array.isArray(value)

const jsonObjectField = (value: Schema.JsonObject, key: string): Schema.Json | undefined =>
  Object.hasOwn(value, key) ? value[key] : undefined

// Claude subscription OAuth validates tool schemas more narrowly than the regular
// Anthropic API: combinators and tuple-only prefixItems can be rejected even when
// they are valid JSON Schema. Effect Schema emits those constructs for unions,
// refinements, and tuples, so the provider needs a compatibility projection.
//
// This projection is model guidance, not the execution validator. Whenever an
// unsupported constraint cannot be represented faithfully, normalization must
// widen it (usually to {}) rather than exclude an input accepted by the original
// schema. makeTool continues to validate calls against that original Effect Schema.
const topLevelJsonSchemaCombinatorKeys: ReadonlyArray<TopLevelJsonSchemaCombinatorKey> = [
  'anyOf',
  'oneOf',
  'allOf'
]

const isTopLevelJsonSchemaCombinatorKey = (key: string): key is TopLevelJsonSchemaCombinatorKey =>
  key === 'anyOf' || key === 'oneOf' || key === 'allOf'

const topLevelJsonSchemaCombinator = (
  schema: Schema.JsonObject
): TopLevelJsonSchemaCombinator | undefined => {
  for (const key of topLevelJsonSchemaCombinatorKeys) {
    const value = jsonObjectField(schema, key)

    if (Array.isArray(value)) {
      return { key, items: value }
    }
  }

  return undefined
}

const withoutTopLevelJsonSchemaCombinators = (schema: Schema.JsonObject): Schema.JsonObject =>
  Object.fromEntries(
    Object.entries(schema).filter(([key]) => !isTopLevelJsonSchemaCombinatorKey(key))
  )

const withoutJsonSchemaCombinatorsAndTupleHints = (schema: Schema.JsonObject): Schema.JsonObject =>
  Object.fromEntries(
    Object.entries(schema).filter(
      ([key]) =>
        !isTopLevelJsonSchemaCombinatorKey(key) &&
        key !== 'prefixItems' &&
        key !== 'not' &&
        key !== 'if' &&
        key !== 'then' &&
        key !== 'else'
    )
  )

const jsonSchemaMap = (schema: Schema.JsonObject, key: string) => {
  const value = jsonObjectField(schema, key)

  return isJsonObject(value) ? value : {}
}

const jsonSchemaProperties = (schema: Schema.JsonObject) => jsonSchemaMap(schema, 'properties')

const jsonSchemaDefinitions = (schema: Schema.JsonObject) => {
  const definitions = jsonObjectField(schema, '$defs')

  return isJsonObject(definitions) ? definitions : {}
}

const jsonSchemaRequired = (schema: Schema.JsonObject) => {
  const required = jsonObjectField(schema, 'required')

  return Array.isArray(required) ? required.filter(item => Predicate.isString(item)) : []
}

const jsonValueKey = (value: Schema.Json) =>
  Result.try(() => JSON.stringify(value)).pipe(
    Result.match({
      onFailure: () => undefined,
      onSuccess: encoded => encoded
    })
  )

const uniqueJsonArray = (items: ReadonlyArray<Schema.Json>): ReadonlyArray<Schema.Json> => {
  const seen = new Set<string>()
  const result: Array<Schema.Json> = []

  for (const item of items) {
    const key = jsonValueKey(item)

    if (key === undefined || seen.has(key)) {
      continue
    }

    seen.add(key)
    result.push(item)
  }

  return result
}

const mergeEnumPropertySchemas = (
  left: Schema.JsonObject,
  right: Schema.JsonObject
): Schema.JsonObject | undefined => {
  const leftEnum = jsonObjectField(left, 'enum')
  const rightEnum = jsonObjectField(right, 'enum')

  if (!Array.isArray(leftEnum) || !Array.isArray(rightEnum)) {
    return undefined
  }

  const leftType = jsonObjectField(left, 'type')
  const rightType = jsonObjectField(right, 'type')

  if (leftType !== rightType) {
    return undefined
  }

  const descriptions = [jsonObjectField(left, 'description'), jsonObjectField(right, 'description')]
  const description = descriptions.find(value => Predicate.isString(value))

  type MergedEnumPropertySchemaFields = {
    type?: Schema.Json
    enum: ReadonlyArray<Schema.Json>
    description?: string
  }

  const fields: MergedEnumPropertySchemaFields =
    leftType === undefined
      ? { enum: uniqueJsonArray([...leftEnum, ...rightEnum]) }
      : { type: leftType, enum: uniqueJsonArray([...leftEnum, ...rightEnum]) }

  if (description !== undefined) {
    fields.description = description
  }

  return fields
}

const mergePropertySchemas = (left: Schema.Json, right: Schema.Json): Schema.Json => {
  const leftKey = jsonValueKey(left)

  if (leftKey !== undefined && leftKey === jsonValueKey(right)) {
    return left
  }

  if (isJsonObject(left) && isJsonObject(right)) {
    const mergedEnum = mergeEnumPropertySchemas(left, right)

    if (mergedEnum !== undefined) {
      return mergedEnum
    }
  }

  // Anthropic rejects combinators in tool schemas. An unconstrained schema
  // preserves every value accepted by either incompatible variant; makeTool
  // still validates calls against the complete original Effect Schema.
  return {}
}

const mergeJsonSchemaObjects = (objects: ReadonlyArray<Schema.JsonObject>): Schema.JsonObject => {
  const merged = new Map<string, Schema.Json>()

  for (const object of objects) {
    for (const [key, value] of Object.entries(object)) {
      const current = merged.get(key)
      merged.set(key, current === undefined ? value : mergePropertySchemas(current, value))
    }
  }

  return Object.fromEntries(merged)
}

const mergeUnionJsonSchemaObjects = (
  objects: ReadonlyArray<Schema.JsonObject>,
  owners?: ReadonlyArray<Schema.JsonObject>
): Schema.JsonObject => {
  const keys = new Set(objects.flatMap(object => Object.keys(object)))

  return Object.fromEntries(
    Array.from(keys, key => {
      const values = objects.flatMap((object, index) => {
        if (Object.hasOwn(object, key)) {
          const owned = jsonObjectField(object, key)

          return owned === undefined ? [] : [owned]
        }

        const additionalProperties = owners?.[index]

        if (additionalProperties === undefined) return []

        const additionalPropertySchema = jsonObjectField(
          additionalProperties,
          'additionalProperties'
        )

        if (additionalPropertySchema === false) return []

        return [isJsonObject(additionalPropertySchema) ? additionalPropertySchema : {}]
      })

      const [first, ...rest] = values

      return [key, first === undefined ? {} : rest.reduce(mergePropertySchemas, first)]
    })
  )
}

const mergeRightBiasedJsonSchemaObjects = (
  objects: ReadonlyArray<Schema.JsonObject>
): Schema.JsonObject => Object.assign({}, ...objects)

const mergeAllOfSchemaObjects = (objects: ReadonlyArray<Schema.JsonObject>): Schema.JsonObject => {
  const merged = mergeRightBiasedJsonSchemaObjects(objects)
  const properties = mergeRightBiasedJsonSchemaObjects(objects.map(jsonSchemaProperties))
  const required = mergeJsonSchemaRequired('allOf', objects)
  const definitions = mergeJsonSchemaObjects(objects.map(jsonSchemaDefinitions))

  const fields = { ...merged }

  if (Object.keys(properties).length !== 0) {
    fields.properties = properties
  }

  if (required.length !== 0) {
    fields.required = required
  }

  if (Object.keys(definitions).length !== 0) {
    fields.$defs = definitions
  }

  return fields
}

// JSON objects are not always schemas. Values under schema-map keywords are
// schemas, while values under data keywords are literals and must remain opaque;
// recursively normalizing enum data or property/definition names can corrupt it.
const jsonSchemaMapKeywords = new Set([
  'properties',
  'patternProperties',
  '$defs',
  'definitions',
  'dependentSchemas'
])

const jsonSchemaDataKeywords = new Set(['const', 'default', 'enum', 'examples'])

const omittedNullJsonSchemaKeys = new Set(['type', 'description', 'title', '$comment'])

// The `{ type: 'null' }` member `makeTool` advertises for `Schema.optional(X)`:
// only that codec-added null carries the `toolJsonSchemaOmittedNullComment`
// marker (`isToolJsonSchemaOmittedNull`), and it decodes as "not sent".
// `Schema.NullOr` nulls and third-party raw/MCP `anyOf: [X, null]` schemas are
// unmarked: their `null` may mean "clear". A marked member with other keywords
// is not a plain null and is kept.
const isOmittedNullJsonSchema = (schema: Schema.Json): boolean =>
  isJsonObject(schema) &&
  isToolJsonSchemaOmittedNull(schema) &&
  Object.keys(schema).every(key => omittedNullJsonSchemaKeys.has(key))

// On a property its object does not require, a marked null member says nothing
// omission cannot (`decodeToolArguments` reads that `null` as absent). Dropping
// it before normalization keeps the other members' type instead of widening to
// `{}`. Unmarked nulls (`optionalKey(NullOr(X))`, the inner one of
// `optional(NullOr(X))`, required `NullOr(X)`, raw/MCP schemas) stay and widen
// as before.
const withoutOmittedNullVariants = (schema: Schema.Json): Schema.Json => {
  if (!isJsonObject(schema)) return schema

  const combinator = topLevelJsonSchemaCombinator(schema)

  if (combinator === undefined || combinator.key === 'allOf') return schema

  const items = combinator.items.filter(item => !isOmittedNullJsonSchema(item))

  if (items.length === 0 || items.length === combinator.items.length) return schema

  return { ...schema, [combinator.key]: items }
}

/** The tool schema's root `$defs`, and the definitions inlined on the current path. */
type AnthropicToolSchemaContext = {
  readonly definitions: Schema.JsonObject
  readonly inlining: ReadonlySet<string>
}

const anthropicToolSchemaContext = (schema: Schema.JsonObject): AnthropicToolSchemaContext => ({
  definitions: jsonSchemaDefinitions(schema),
  inlining: new Set()
})

const localDefinitionPrefix = '#/$defs/'

// A named optional schema (`Schema.optional(X).annotate({ identifier })`) is a
// `$ref` to a root definition holding `anyOf: [X, marked null]`. That definition
// is shared, possibly with properties that require it, so it is never edited:
// an optional property gets its own copy (keywords beside the `$ref` on top),
// stripped like an inline union. Only a single-token local `$ref` is followed,
// once per path, so recursive definitions terminate.
const inlinedOmittedNullReference = (
  schema: Schema.Json,
  context: AnthropicToolSchemaContext
): { readonly name: string; readonly schema: Schema.JsonObject } | undefined => {
  if (!isJsonObject(schema)) return undefined

  const ref = jsonObjectField(schema, '$ref')

  if (!Predicate.isString(ref) || !ref.startsWith(localDefinitionPrefix)) return undefined

  const name = ref.slice(localDefinitionPrefix.length)

  if (/[/~%]/u.test(name) || context.inlining.has(name)) return undefined

  const definition = jsonObjectField(context.definitions, name)

  if (!isJsonObject(definition)) return undefined

  const combinator = topLevelJsonSchemaCombinator(definition)

  if (
    combinator === undefined ||
    combinator.key === 'allOf' ||
    !combinator.items.some(isOmittedNullJsonSchema)
  ) {
    return undefined
  }

  const siblings = Object.entries(schema).filter(([key]) => key !== '$ref')

  return { name, schema: { ...definition, ...Object.fromEntries(siblings) } }
}

const withInlining = (
  context: AnthropicToolSchemaContext,
  name: string
): AnthropicToolSchemaContext => ({
  definitions: context.definitions,
  inlining: new Set([...context.inlining, name])
})

const normalizeOptionalPropertySchema = (
  schema: Schema.Json,
  context: AnthropicToolSchemaContext
): Schema.Json => {
  const inlined = inlinedOmittedNullReference(schema, context)

  if (inlined === undefined) {
    return normalizeAnthropicToolSchema(withoutOmittedNullVariants(schema), context)
  }

  return normalizeAnthropicToolSchema(
    withoutOmittedNullVariants(inlined.schema),
    withInlining(context, inlined.name)
  )
}

// Every property is normalized exactly once, against the `required` of the
// object that declares it. Union merges (`objectVariant`, root flattening) can
// make a property optional that a variant requires; reading an already merged
// property again as optional would strip a marked null that variant needs, so
// merged results are never normalized a second time.
const normalizeJsonSchemaProperties = (
  properties: Schema.JsonObject,
  required: ReadonlyArray<string>,
  context: AnthropicToolSchemaContext
): Schema.JsonObject =>
  Object.fromEntries(
    Object.entries(properties).map(([name, propertySchema]) => [
      name,
      required.includes(name)
        ? normalizeAnthropicToolSchema(propertySchema, context)
        : normalizeOptionalPropertySchema(propertySchema, context)
    ])
  )

const normalizeJsonSchemaObjectFields = (
  schema: Schema.JsonObject,
  context: AnthropicToolSchemaContext,
  options: { readonly propertiesNormalized: boolean } = { propertiesNormalized: false }
): Schema.JsonObject => {
  const fields = withoutJsonSchemaCombinatorsAndTupleHints(schema)

  const normalized = Object.fromEntries(
    Object.entries(fields).map(([key, value]) => {
      if (jsonSchemaDataKeywords.has(key)) return [key, value]

      if (key === 'properties' && isJsonObject(value)) {
        return options.propertiesNormalized
          ? [key, value]
          : [key, normalizeJsonSchemaProperties(value, jsonSchemaRequired(schema), context)]
      }

      if (key === 'dependencies' && isJsonObject(value)) {
        return [
          key,
          Object.fromEntries(
            Object.entries(value).map(([name, dependency]) => [
              name,
              Array.isArray(dependency)
                ? dependency
                : normalizeAnthropicToolSchema(dependency, context)
            ])
          )
        ]
      }

      if (jsonSchemaMapKeywords.has(key) && isJsonObject(value)) {
        return [
          key,
          Object.fromEntries(
            Object.entries(value).map(([name, childSchema]) => [
              name,
              normalizeAnthropicToolSchema(childSchema, context)
            ])
          )
        ]
      }

      return [key, normalizeAnthropicToolSchema(value, context)]
    })
  )

  if (Array.isArray(jsonObjectField(schema, 'prefixItems'))) {
    return { ...normalized, items: {} }
  }

  return normalized
}

const jsonSchemaType = (schema: Schema.JsonObject) => {
  const type = jsonObjectField(schema, 'type')

  return Predicate.isString(type) ? type : undefined
}

const firstJsonObject = (items: ReadonlyArray<Schema.JsonObject>) => items[0]

const independentCommonVariantKeys = new Set([
  'type',
  'enum',
  'const',
  'format',
  'pattern',
  'minLength',
  'maxLength',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minItems',
  'maxItems',
  'uniqueItems',
  'minProperties',
  'maxProperties',
  'description'
])

const commonVariantFields = (variants: ReadonlyArray<Schema.JsonObject>): Schema.JsonObject => {
  const first = firstJsonObject(variants)

  if (first === undefined) return {}

  if (variants.length === 1) return first

  return Object.fromEntries(
    Object.entries(first).filter(([key, value]) => {
      if (!independentCommonVariantKeys.has(key)) return false

      const valueKey = jsonValueKey(value)

      return (
        valueKey !== undefined &&
        variants.every(variant => {
          const other = jsonObjectField(variant, key)

          return other !== undefined && valueKey === jsonValueKey(other)
        })
      )
    })
  )
}

const objectVariant = (
  variants: ReadonlyArray<Schema.JsonObject>
): Schema.JsonObject | undefined => {
  if (variants.length === 0 || variants.some(variant => jsonSchemaType(variant) !== 'object')) {
    return undefined
  }

  if (
    variants.some(variant => Object.keys(jsonSchemaMap(variant, 'patternProperties')).length > 0)
  ) {
    return { type: 'object' }
  }

  const additionalProperties = mergeAdditionalProperties(variants)

  type AnthropicObjectVariantSchemaFields = {
    type: 'object'
    properties: ReturnType<typeof mergeUnionJsonSchemaObjects>
    required: ReturnType<typeof mergeJsonSchemaRequired>
    $defs: ReturnType<typeof mergeJsonSchemaObjects>
    additionalProperties?: boolean
  }

  const fields: AnthropicObjectVariantSchemaFields = {
    type: 'object',
    properties: mergeUnionJsonSchemaObjects(variants.map(jsonSchemaProperties), variants),
    required: mergeJsonSchemaRequired('oneOf', variants),
    $defs: mergeJsonSchemaObjects(variants.map(jsonSchemaDefinitions))
  }

  if (additionalProperties !== undefined) {
    fields.additionalProperties = additionalProperties
  }

  return fields
}

const normalizeJsonSchemaCombinator = (
  schema: Schema.JsonObject,
  combinator: TopLevelJsonSchemaCombinator,
  context: AnthropicToolSchemaContext
): Schema.JsonObject => {
  const base = normalizeJsonSchemaObjectFields(schema, context)
  const normalizedItems = combinator.items.map(item => normalizeAnthropicToolSchema(item, context))
  const variants = normalizedItems.filter(isJsonObject)
  const first = firstJsonObject(variants)

  if (combinator.key === 'allOf') {
    return mergeAllOfSchemaObjects([base, ...variants])
  }

  if (normalizedItems.includes(true)) return base

  if (first === undefined) return base

  // A one-member union is that member; rebuilding it as an object variant
  // would drop its other keywords (description, size bounds).
  const merged =
    normalizedItems.length === 1
      ? first
      : (objectVariant(variants) ?? commonVariantFields(variants))

  return mergeAllOfSchemaObjects([merged, base])
}

function normalizeAnthropicToolSchema(
  value: Schema.Json,
  context: AnthropicToolSchemaContext
): Schema.Json {
  if (Array.isArray(value)) return value.map(item => normalizeAnthropicToolSchema(item, context))

  if (!isJsonObject(value)) return value

  const combinator = topLevelJsonSchemaCombinator(value)

  if (combinator !== undefined) return normalizeJsonSchemaCombinator(value, combinator, context)

  return normalizeJsonSchemaObjectFields(value, context)
}

const mergeJsonSchemaRequired = (
  combinatorKey: TopLevelJsonSchemaCombinatorKey,
  objects: ReadonlyArray<Schema.JsonObject>
): ReadonlyArray<string> => {
  const requiredSets = objects.map(jsonSchemaRequired)

  if (requiredSets.length === 0) {
    return []
  }

  if (combinatorKey === 'allOf') {
    return Array.from(new Set(requiredSets.flat()))
  }

  const first = requiredSets[0] ?? []

  return first.filter(item => requiredSets.every(required => required.includes(item)))
}

const mergeAdditionalProperties = (objects: ReadonlyArray<Schema.JsonObject>) => {
  const values = objects.map(object => jsonObjectField(object, 'additionalProperties'))

  if (values.every(value => value === false)) {
    return false
  }

  if (values.every(value => value === true)) {
    return true
  }

  return undefined
}

// Anthropic rejects root combinators. This widens provider-facing guidance only;
// tool execution still validates calls against the original registry schema.
const flattenTopLevelCombinatorToolSchema = (
  schema: Schema.JsonObject,
  combinator: TopLevelJsonSchemaCombinator
) => {
  const base = withoutTopLevelJsonSchemaCombinators(schema)
  const objectVariants = combinator.items.filter(isJsonObject)

  const definitions = mergeJsonSchemaObjects([
    jsonSchemaDefinitions(schema),
    ...objectVariants.map(jsonSchemaDefinitions)
  ])

  const context: AnthropicToolSchemaContext = { definitions, inlining: new Set() }

  const hasUnconstrainedUnion =
    combinator.key !== 'allOf' &&
    combinator.items.some(item => item === true || !isJsonObject(item))

  const additionalProperties = mergeAdditionalProperties(objectVariants)

  const required = hasUnconstrainedUnion
    ? []
    : mergeJsonSchemaRequired(combinator.key, objectVariants)

  const flattened = {
    ...base,
    type: 'object',
    properties: hasUnconstrainedUnion
      ? {}
      : combinator.key === 'allOf'
        ? normalizeJsonSchemaProperties(
            mergeRightBiasedJsonSchemaObjects(objectVariants.map(jsonSchemaProperties)),
            required,
            context
          )
        : // Each variant's properties are normalized against its own
          // `required` before merging, so a property optional in one variant
          // (`Schema.optional(X)`, `anyOf: [X, marked null]`) and required in
          // another (`X`) merges to `X`, not `{}`.
          mergeUnionJsonSchemaObjects(
            objectVariants.map(variant =>
              normalizeJsonSchemaProperties(
                jsonSchemaProperties(variant),
                jsonSchemaRequired(variant),
                context
              )
            ),
            objectVariants
          ),
    required,
    $defs: definitions
  }

  if (hasUnconstrainedUnion || additionalProperties === undefined) {
    return flattened
  }

  return { ...flattened, additionalProperties }
}

const anthropicToolInputSchema = (schema: Schema.Json): Schema.Json => {
  if (!isJsonObject(schema)) {
    return schema === true
      ? { type: 'object', properties: {} }
      : {
          type: 'object',
          properties: {},
          required: [],
          additionalProperties: false
        }
  }

  const combinator = topLevelJsonSchemaCombinator(schema)

  if (combinator !== undefined) {
    const flattened = flattenTopLevelCombinatorToolSchema(schema, combinator)

    // Its properties are already normalized: normalizing them again would read
    // them against the merged `required` instead of their own variant's.
    return normalizeJsonSchemaObjectFields(flattened, anthropicToolSchemaContext(flattened), {
      propertiesNormalized: true
    })
  }

  const context = anthropicToolSchemaContext(schema)

  if (jsonObjectField(schema, 'type') !== undefined) {
    return normalizeAnthropicToolSchema(schema, context)
  }

  return normalizeAnthropicToolSchema({ ...schema, type: 'object' }, context)
}

/** The block that replays a reasoning part, when `reasoningReplayProvider` produced it. */
const replayedReasoningBlock = (
  part: AssistantPart,
  reasoningReplayProvider: string | undefined
): AnthropicThinkingBlock | AnthropicRedactedThinkingBlock | undefined => {
  if (
    !Predicate.isTagged(part, 'Reasoning') ||
    part.replay === undefined ||
    part.replay.provider !== reasoningReplayProvider
  ) {
    return undefined
  }

  const text = part.text

  return Match.value(part.replay).pipe(
    Match.withReturnType<AnthropicThinkingBlock | AnthropicRedactedThinkingBlock>(),
    Match.tag('Signed', replay => ({
      type: 'thinking',
      thinking: text,
      signature: replay.signature
    })),
    Match.tag('Redacted', replay => ({ type: 'redacted_thinking', data: replay.data })),
    Match.exhaustive
  )
}

const textBlocks = (text: string): ReadonlyArray<AnthropicTextBlock> =>
  text.length === 0 ? [] : [{ type: 'text', text }]

/**
 * Text first, then host tool calls; reasoning is not sent. Exactly what the model wrote: no
 * envelope context text (ADR 0023), which the model would read as its own words and imitate.
 */
const flattenedAssistantMessage = (
  message: AssistantAgentMessage,
  claudeCompatibility: boolean
): Effect.Effect<AnthropicMessage, LLMError> =>
  contentToText(assistantContent(message), 'Assistant').pipe(
    Effect.flatMap(text =>
      Effect.forEach(assistantHostToolCalls(message), call =>
        toolCallToAnthropicBlock(call, claudeCompatibility)
      ).pipe(
        Effect.map(toolBlocks => ({
          role: 'assistant' as const,
          content: [...textBlocks(text), ...toolBlocks]
        }))
      )
    )
  )

/**
 * The turn exactly as the model produced it, replayed thinking included: Anthropic rejects
 * thinking blocks that are reordered or edited in the latest assistant turn, and drops later ones
 * when anything before them changed. So no envelope context text is rendered here: it would be a
 * block the model never wrote, in front of signed thinking.
 */
const orderedAssistantMessage = (
  message: AssistantAgentMessage,
  claudeCompatibility: boolean,
  reasoningReplayProvider: string | undefined
): Effect.Effect<AnthropicMessage, LLMError> =>
  Effect.forEach(
    message.parts,
    (part): Effect.Effect<ReadonlyArray<AnthropicAssistantBlock>, LLMError> =>
      Match.value(part).pipe(
        Match.tag('Text', current =>
          contentToText(current.content, 'Assistant').pipe(Effect.map(textBlocks))
        ),
        Match.tag('Reasoning', current => {
          const block = replayedReasoningBlock(current, reasoningReplayProvider)

          return Effect.succeed(block === undefined ? [] : [block])
        }),
        Match.tag('HostToolCall', current =>
          toolCallToAnthropicBlock(current.call, claudeCompatibility).pipe(
            Effect.map(block => [block])
          )
        ),
        Match.tag('ProviderToolCall', 'ProviderToolResult', () => Effect.succeed([])),
        Match.exhaustive
      )
  ).pipe(Effect.map(groups => ({ role: 'assistant' as const, content: groups.flat() })))

/**
 * A note's user-turn content (ADR 0023): its tag around the body, lowered as any user content,
 * with the text made from documents and file labels escaped with it (`noteContentBlocks`).
 */
const noteToAnthropicContent = (
  note: NoteMessage
): Effect.Effect<string | ReadonlyArray<AnthropicToolResultContentBlock>, LLMError> =>
  Predicate.isString(note.content)
    ? Effect.succeed(noteText(note))
    : Effect.forEach(note.content, contentPartToAnthropicBlock).pipe(
        Effect.map(blocks =>
          noteContentBlocks<AnthropicToolResultContentBlock>(note, blocks, {
            text: block => (block.type === 'text' ? block.text : undefined),
            withText: (block, text) => (block.type === 'text' ? { ...block, text } : block),
            make: text => ({ type: 'text', text })
          })
        )
      )

const toAnthropicMessage = (
  message: AgentMessage,
  claudeCompatibility: boolean,
  reasoningReplayProvider: string | undefined
): Effect.Effect<AnthropicMessage, LLMError> =>
  Match.value(message).pipe(
    Match.withReturnType<Effect.Effect<AnthropicMessage, LLMError>>(),
    Match.tag('User', current =>
      contentToAnthropicContent(
        prependMessageContextToContent(current.content, messageContextText(current))
      ).pipe(Effect.map(content => ({ role: 'user' as const, content })))
    ),
    Match.tag('Assistant', current =>
      current.parts.some(
        part => replayedReasoningBlock(part, reasoningReplayProvider) !== undefined
      )
        ? orderedAssistantMessage(current, claudeCompatibility, reasoningReplayProvider)
        : flattenedAssistantMessage(current, claudeCompatibility)
    ),
    // A user turn holding the note's tag (ADR 0023); Anthropic merges it with the turns around it.
    Match.tag('Note', current =>
      noteToAnthropicContent(current).pipe(
        Effect.map(content => ({ role: 'user' as const, content }))
      )
    ),
    Match.tag('ToolResult', current =>
      contentToAnthropicContent(
        prependMessageContextToContent(current.content, messageContextText(current))
      ).pipe(
        Effect.map(content => {
          // An absent flag must stay absent: serializing is_error as
          // undefined fails request-body JSON validation downstream.
          if (current.isError === undefined) {
            return {
              role: 'user' as const,
              content: [
                {
                  type: 'tool_result' as const,
                  tool_use_id: current.toolCallId,
                  content
                }
              ]
            }
          }

          return {
            role: 'user' as const,
            content: [
              {
                type: 'tool_result' as const,
                tool_use_id: current.toolCallId,
                content,
                is_error: current.isError
              }
            ]
          }
        })
      )
    ),
    Match.exhaustive
  )

/**
 * Whether Claude tools carry `eager_input_streaming: true`, so Anthropic streams each tool's input
 * as the model writes it instead of buffering every parameter until it is complete (a long
 * argument otherwise arrives after minutes of silence). On by default for the Claude subscription,
 * off for native Messages backends: OpenCode Go's Messages endpoint accepts it (checked live with
 * Claude Haiku 5.5 on 2026-12-08), but no known host runs a Go model through Messages, so it stays
 * off there. Claude Sonnet 4.5 rejects the field (it streams eagerly only under the legacy
 * `fine-grained-tool-streaming-2025-05-14` beta), so its tools stay buffered. The input then
 * arrives unvalidated: a call `max_tokens` (or `content_filter`) cuts ends as partial JSON, which
 * the stream reports as that stop.
 */
const anthropicToolEagerInputStreaming = (model: string, enabled: boolean) =>
  enabled && !/sonnet-4[-.]5(?!\d)/.test(model.toLowerCase())

const toAnthropicTool = (
  tool: ToolDef,
  claudeCompatibility: boolean,
  eagerInputStreaming: boolean
): Effect.Effect<AnthropicTool, LLMError> =>
  Schema.decodeUnknownEffect(Schema.Json)(tool.parameters).pipe(
    Effect.mapError(
      schemaErrorToLlmError('provider_error', 'Invalid Anthropic Claude tool parameters JSON')
    ),
    Effect.map(parameters => {
      const lowered: AnthropicTool = {
        name: claudeCompatibility ? prefixClaudeToolName(tool.name) : tool.name,
        description: tool.description,
        // Claude compatibility consumes the omitted-null marker; neither path sends it.
        input_schema: withoutToolJsonSchemaOmittedNullMarker(
          claudeCompatibility ? anthropicToolInputSchema(parameters) : parameters
        )
      }

      return eagerInputStreaming ? { ...lowered, eager_input_streaming: true } : lowered
    })
  )

const anthropicCacheControl = (ttl: AnthropicPromptCacheTtl | undefined): AnthropicCacheControl =>
  ttl === '1h' ? { type: 'ephemeral', ttl: '1h' } : { type: 'ephemeral' }

type AnthropicMarkableBlock = Exclude<
  AnthropicUserBlock | AnthropicAssistantBlock,
  AnthropicThinkingBlock | AnthropicRedactedThinkingBlock
>

const isMarkableBlock = (
  block: AnthropicUserBlock | AnthropicAssistantBlock
): block is AnthropicMarkableBlock =>
  block.type === 'text'
    ? block.text.length > 0
    : block.type !== 'thinking' && block.type !== 'redacted_thinking'

/** Marks the last block of a message. Anthropic rejects markers on empty text and thinking. */
const withMessageCacheControl = (
  message: AnthropicMessage,
  cacheControl: AnthropicCacheControl
): AnthropicMessage => {
  if (message.role === 'assistant') {
    const last = message.content.at(-1)

    return last === undefined || !isMarkableBlock(last)
      ? message
      : {
          role: 'assistant',
          content: [...message.content.slice(0, -1), { ...last, cache_control: cacheControl }]
        }
  }

  if (Predicate.isString(message.content)) {
    return message.content.length === 0
      ? message
      : {
          role: 'user',
          content: [{ type: 'text', text: message.content, cache_control: cacheControl }]
        }
  }

  const last = message.content.at(-1)

  if (last === undefined || !isMarkableBlock(last)) {
    return message
  }

  return {
    role: 'user',
    content: [...message.content.slice(0, -1), { ...last, cache_control: cacheControl }]
  }
}

/**
 * Marks the end of the conversation and the end of the previous request's conversation (the
 * message before the latest assistant turn). Each request then reads exactly what the previous
 * one wrote, even when one turn adds more blocks than Anthropic's 20-block lookback.
 */
const withConversationCacheBreakpoints = (
  messages: ReadonlyArray<AnthropicMessage>,
  cacheControl: AnthropicCacheControl
): ReadonlyArray<AnthropicMessage> => {
  let lastAssistantIndex = -1

  messages.forEach((message, index) => {
    if (message.role === 'assistant') {
      lastAssistantIndex = index
    }
  })

  const marked = new Set([messages.length - 1, lastAssistantIndex - 1])

  return messages.map((message, index) =>
    marked.has(index) ? withMessageCacheControl(message, cacheControl) : message
  )
}

/** Appends `LLMRequest.turnContext` after every breakpoint, merged into a trailing user turn. */
const withTurnContext = (
  messages: ReadonlyArray<AnthropicMessage>,
  turnContext: string | undefined
): ReadonlyArray<AnthropicMessage> => {
  if (turnContext === undefined || turnContext.length === 0) {
    return messages
  }

  const block: AnthropicTextBlock = { type: 'text', text: turnContext }
  const last = messages.at(-1)

  if (last === undefined || last.role !== 'user') {
    return [...messages, { role: 'user', content: [block] }]
  }

  const content: ReadonlyArray<AnthropicUserBlock> = Predicate.isString(last.content)
    ? last.content.length === 0
      ? []
      : [{ type: 'text', text: last.content }]
    : last.content

  return [...messages.slice(0, -1), { role: 'user', content: [...content, block] }]
}

const anthropicThinkingRequest = (thinking: AnthropicThinkingConfig): AnthropicThinkingRequest =>
  thinking.prefixMismatchBehavior === undefined
    ? { type: 'adaptive', display: thinking.display }
    : {
        type: 'adaptive',
        display: thinking.display,
        block_binding: { prefix_mismatch_behavior: thinking.prefixMismatchBehavior }
      }

/**
 * The provider id stamped on replayed reasoning. Only the Claude subscription keeps thinking
 * signatures: a signature reaches Anthropic only from the endpoint that issued it (a foreign one
 * always fails the request), and native Messages backends are not proven to accept them back.
 */
const anthropicReasoningReplayProvider = (config: { readonly claudeCompatibility?: boolean }) =>
  (config.claudeCompatibility ?? true) ? anthropicClaudeProvider : undefined

/**
 * Prompt caching is always on, with at most four breakpoints: the last tool (shared by every
 * conversation with the same tools), the system prompt when it is sent in `system[]` (native
 * Messages; the Claude subscription relocates it into the first user message, after a
 * per-conversation billing block), and the two conversation breakpoints above.
 */
export const toAnthropicRequestBody = (
  request: LLMRequest,
  config: {
    readonly maxTokens: number
    readonly stream?: boolean
    readonly claudeCompatibility?: boolean
    readonly promptCacheTtl?: AnthropicPromptCacheTtl
    readonly thinking?: AnthropicThinkingConfig
    readonly eagerInputStreaming?: boolean
  }
): Effect.Effect<AnthropicRequestBody, LLMError> =>
  Effect.gen(function* () {
    const claudeCompatibility = config.claudeCompatibility ?? true
    const cacheControl = anthropicCacheControl(config.promptCacheTtl)
    yield* validateProviderTranscript(request.messages)

    const loweredMessages = yield* Effect.forEach(
      providerTranscriptMessages(request.messages),
      message =>
        toAnthropicMessage(message, claudeCompatibility, anthropicReasoningReplayProvider(config))
    )

    // An answer cut before it wrote anything (`interrupted`, its notice after it) lowers to no
    // blocks, and Anthropic rejects an empty assistant turn.
    const rawMessages = loweredMessages.filter(
      message => message.role !== 'assistant' || message.content.length > 0
    )

    const system: ReadonlyArray<AnthropicSystemBlock> = claudeCompatibility
      ? [
          yield* makeAnthropicClaudeBillingSystemBlock(rawMessages),
          anthropicClaudeIdentitySystemBlock
        ]
      : [
          request.systemPrompt.length === 0
            ? { type: 'text', text: request.systemPrompt }
            : { type: 'text', text: request.systemPrompt, cache_control: cacheControl }
        ]

    const messages = withTurnContext(
      withConversationCacheBreakpoints(
        claudeCompatibility
          ? prependSystemPromptToFirstUserMessage(rawMessages, request.systemPrompt)
          : rawMessages,
        cacheControl
      ),
      request.turnContext
    )

    const outputConfig = yield* anthropicOutputConfig(request.reasoningEffort)

    type AnthropicBaseRequestBodyFields = {
      model: string
      system: ReadonlyArray<AnthropicSystemBlock>
      messages: ReadonlyArray<AnthropicMessage>
      max_tokens: number
      output_config?: AnthropicRequestBody['output_config']
      thinking?: AnthropicRequestBody['thinking']
    }

    const baseBody: AnthropicBaseRequestBodyFields = {
      model: request.model,
      system,
      messages,
      max_tokens: config.maxTokens
    }

    if (outputConfig !== undefined) {
      baseBody.output_config = outputConfig
    }

    if (config.thinking !== undefined) {
      baseBody.thinking = anthropicThinkingRequest(config.thinking)
    }

    const body: AnthropicRequestBody =
      config.stream === true ? { ...baseBody, stream: true } : baseBody

    if (request.tools.length === 0) {
      return body
    }

    const eagerInputStreaming = anthropicToolEagerInputStreaming(
      request.model,
      config.eagerInputStreaming ?? claudeCompatibility
    )

    const tools = yield* Effect.forEach(request.tools, tool =>
      toAnthropicTool(tool, claudeCompatibility, eagerInputStreaming)
    )

    const markedTools = tools.map((tool, index) =>
      index === tools.length - 1 ? { ...tool, cache_control: cacheControl } : tool
    )

    return request.toolChoice === 'none'
      ? { ...body, tools: markedTools, tool_choice: { type: 'none' } }
      : { ...body, tools: markedTools }
  })

const toHttpClientLlmError =
  (message: string, retryable: boolean, kind: ProviderFailureKind = 'network') =>
  (error: HttpClientError.HttpClientError) =>
    new LLMError({
      cause: 'provider_error',
      message: `${message}: ${error.message}`,
      retryable,
      provider: providerErrorInfo({
        provider: anthropicClaudeProvider,
        kind: retryable ? kind : 'unknown'
      })
    })

const decodeJsonString = (
  raw: string,
  message: string,
  issue: 'invalid_message' | 'invalid_tool_arguments' | 'invalid_stream_event'
) =>
  Schema.decodeUnknownEffect(JsonFromJsonString)(raw).pipe(
    // Schema errors may quote a whole response, stream event or tool input.
    Effect.mapError(
      () =>
        new LLMError({ cause: 'invalid_response', message, responseIssue: issue, retryable: false })
    )
  )

const jsonField = (value: Schema.Json | undefined, key: string): Schema.Json | undefined =>
  value !== undefined && isJsonObject(value) ? jsonObjectField(value, key) : undefined

const stringField = (value: Schema.Json | undefined, key: string) => {
  const raw = jsonField(value, key)

  return Predicate.isString(raw) ? raw : undefined
}

export type AnthropicHttpErrorInfo = {
  readonly message?: string
  readonly providerCode?: string
  /** `error.type`, then `error.code`: classified when `providerCode` names no kind. */
  readonly kindCodes: ReadonlyArray<string>
}

type AnthropicHttpErrorInfoFields = {
  message?: string
  providerCode?: string
  kindCodes: ReadonlyArray<string>
}

const maxAnthropicHttpErrorMessageCharacters = 1_000

const boundedAnthropicHttpErrorMessage = (message: string) =>
  message.length <= maxAnthropicHttpErrorMessageCharacters
    ? message
    : `${message.slice(0, maxAnthropicHttpErrorMessageCharacters)}…`

/**
 * The provider code of an Anthropic error object: `details.error_code` (for example
 * `claude_code_version_too_old`) when present, as it is more specific than the generic `type`
 * (`invalid_request_error`), so hosts can explain the failure.
 */
const anthropicErrorProviderCode = (error: Schema.Json | undefined) =>
  stringField(jsonField(error, 'details'), 'error_code') ??
  stringField(error, 'type') ??
  stringField(error, 'code')

/**
 * The generic codes of an Anthropic error object (`type`, then `code`), classified when the
 * reported `details.error_code` names no failure kind: a specific code must not hide an
 * `overloaded_error` or `rate_limit_error` type.
 */
const anthropicErrorKindCodes = (error: Schema.Json | undefined): ReadonlyArray<string> =>
  [stringField(error, 'type'), stringField(error, 'code')].filter(Predicate.isString)

/** The bounded `error.message` and provider code of an Anthropic error envelope, when present. */
export const decodeAnthropicHttpErrorInfo = (raw: string): Effect.Effect<AnthropicHttpErrorInfo> =>
  Schema.decodeUnknownEffect(JsonFromJsonString)(raw).pipe(
    Effect.map(parsed => {
      const error = jsonField(parsed, 'error')
      const message = stringField(error, 'message')
      const providerCode = anthropicErrorProviderCode(error)

      const fields: AnthropicHttpErrorInfoFields = { kindCodes: anthropicErrorKindCodes(error) }

      if (message !== undefined) {
        fields.message = boundedAnthropicHttpErrorMessage(message)
      }

      if (providerCode !== undefined) {
        fields.providerCode = providerCode
      }

      return fields
    }),
    Effect.catch(() => Effect.succeed({ kindCodes: [] }))
  )

type AnthropicProviderSignalClassifyFields = {
  provider: string
  message: string
  kindCodes: ReadonlyArray<string>
  echoedValues: ReadonlyArray<string>
  providerCode?: string
  fallbackKind?: ProviderFailureKind
}

type AnthropicProviderSignalInputFields = {
  message: string
  kindCodes: ReadonlyArray<string>
  echoedValues: ReadonlyArray<string>
  providerCode?: string
}

type AnthropicHttpClassifyFields = {
  provider: string
  status: number
  headers: HttpClientResponse.HttpClientResponse['headers']
  body: string
  echoedValues: ReadonlyArray<string>
  kindCodes: ReadonlyArray<string>
  message?: string
  providerCode?: string
  quotaResetsAtMs?: number
}

const providerSignalError = (input: {
  readonly message: string
  readonly providerCode?: string
  readonly kindCodes?: ReadonlyArray<string>
  /** Request values (the model id) the message may echo, removed before its text is read. */
  readonly echoedValues: ReadonlyArray<string>
  readonly fallbackKind?: ProviderFailureKind
}) => {
  const provider = classifyProviderFailure(
    (() => {
      const fields: AnthropicProviderSignalClassifyFields = {
        provider: anthropicClaudeProvider,
        message: input.message,
        kindCodes: input.kindCodes ?? [],
        echoedValues: input.echoedValues
      }

      if (input.providerCode !== undefined) {
        fields.providerCode = input.providerCode
      }

      if (input.fallbackKind !== undefined) {
        fields.fallbackKind = input.fallbackKind
      }

      return fields
    })()
  )

  return new LLMError({
    cause: providerFailureCause(provider.kind),
    message: input.message,
    retryable: providerFailureRetryable(provider.kind),
    provider
  })
}

const numberField = (value: Schema.Json | undefined, key: string) => {
  const raw = jsonField(value, key)

  return Predicate.isNumber(raw) ? raw : undefined
}

const sseDataFromBlock = (block: string) =>
  block
    .split('\n')
    .filter(line => line.startsWith('data:'))
    .map(line => line.slice('data:'.length).trimStart())
    .join('\n')
    .trim()

const dataFromSseBlock = (block: string) => {
  const data = sseDataFromBlock(block)

  if (data.length === 0 || data === '[DONE]') {
    return undefined
  }

  return data
}

const normalizeNewlines = (text: string) => text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')

const splitCompleteSseBlocks = (buffer: string) => {
  const blocks = buffer.split('\n\n')
  const tail = blocks.at(-1) ?? ''

  return { completeBlocks: blocks.slice(0, -1), tail }
}

const parseToolParams = (raw: string): Effect.Effect<Schema.Json, LLMError> => {
  const trimmed = raw.trim()

  if (trimmed.length === 0) return Effect.succeed({})

  return decodeJsonString(
    trimmed,
    'Invalid Anthropic Claude tool arguments JSON',
    'invalid_tool_arguments'
  )
}

type AnthropicUsageComponents = {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadInputTokens: number
  readonly cacheCreationInputTokens: number
}

const zeroAnthropicUsageComponents: AnthropicUsageComponents = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0
}

const positiveOrUndefined = (value: number) => (value > 0 ? value : undefined)

const toAgentUsageFromComponents = (usage: AnthropicUsageComponents) =>
  AgentUsage.make({
    input: AgentInputUsage.make({
      total: usage.inputTokens + usage.cacheReadInputTokens + usage.cacheCreationInputTokens,
      uncached: positiveOrUndefined(usage.inputTokens),
      cacheRead: positiveOrUndefined(usage.cacheReadInputTokens),
      cacheWrite: positiveOrUndefined(usage.cacheCreationInputTokens)
    }),
    output: AgentOutputUsage.make({
      total: usage.outputTokens,
      text: positiveOrUndefined(usage.outputTokens)
    })
  })

const toAgentUsage = (usage: AnthropicUsageResponse) =>
  toAgentUsageFromComponents({
    inputTokens: usage.input_tokens,
    outputTokens: usage.output_tokens,
    cacheReadInputTokens: usage.cache_read_input_tokens ?? 0,
    cacheCreationInputTokens: usage.cache_creation_input_tokens ?? 0
  })

const nextAnthropicUsageSnapshot = (
  previous: AnthropicUsageComponents,
  usage: AnthropicStreamUsageResponse
): AnthropicUsageComponents => ({
  inputTokens: usage.input_tokens ?? previous.inputTokens,
  outputTokens: usage.output_tokens ?? previous.outputTokens,
  cacheReadInputTokens: usage.cache_read_input_tokens ?? previous.cacheReadInputTokens,
  cacheCreationInputTokens: usage.cache_creation_input_tokens ?? previous.cacheCreationInputTokens
})

const usageComponentDelta = (previous: number, next: number) => Math.max(0, next - previous)

const anthropicUsageDelta = (
  previous: AnthropicUsageComponents,
  next: AnthropicUsageComponents
): AnthropicUsageComponents => ({
  inputTokens: usageComponentDelta(previous.inputTokens, next.inputTokens),
  outputTokens: usageComponentDelta(previous.outputTokens, next.outputTokens),
  cacheReadInputTokens: usageComponentDelta(
    previous.cacheReadInputTokens,
    next.cacheReadInputTokens
  ),
  cacheCreationInputTokens: usageComponentDelta(
    previous.cacheCreationInputTokens,
    next.cacheCreationInputTokens
  )
})

const hasAnthropicUsage = (usage: AnthropicUsageComponents) =>
  usage.inputTokens > 0 ||
  usage.outputTokens > 0 ||
  usage.cacheReadInputTokens > 0 ||
  usage.cacheCreationInputTokens > 0

type AnthropicStreamUsageStep = {
  readonly snapshot: AnthropicUsageComponents
  readonly events: ReadonlyArray<LLMEvent>
}

const usageStepFromResponse = (
  usage: AnthropicStreamUsageResponse,
  previous: AnthropicUsageComponents
): AnthropicStreamUsageStep => {
  const snapshot = nextAnthropicUsageSnapshot(previous, usage)
  const delta = anthropicUsageDelta(previous, snapshot)

  return {
    snapshot,
    events: hasAnthropicUsage(delta)
      ? [LLMUsage.make({ usage: toAgentUsageFromComponents(delta) })]
      : []
  }
}

const emptyUsageStep = (previous: AnthropicUsageComponents): AnthropicStreamUsageStep => ({
  snapshot: previous,
  events: []
})

/**
 * Both reject an omitted JSON `stop_reason`. Claude accepts null or blank for compatibility,
 * decodes its prefixed tool names and keeps thinking signatures under `reasoningReplayProvider`;
 * without one, thinking stays text only. Every stream requires `message_stop`. `echoedValues` are
 * the request values (the model id) an in-stream `error` event may echo, kept out of its
 * classification; providers pass `[request.model]`, and the request-less public stream helper
 * none.
 */
type AnthropicResponseOptions = {
  readonly decodeToolName: (name: string) => string
  readonly requireJsonStopReason: boolean
  readonly reasoningReplayProvider: string | undefined
  readonly echoedValues: ReadonlyArray<string>
}

const anthropicClaudeResponseOptions: AnthropicResponseOptions = {
  decodeToolName: unprefixClaudeToolName,
  requireJsonStopReason: false,
  reasoningReplayProvider: anthropicClaudeProvider,
  echoedValues: []
}

/** Thinking text; omitted thinking (`display: 'omitted'`) has none and emits nothing. */
const reasoningDeltaEvents = (text: string): ReadonlyArray<LLMEvent> =>
  text.length === 0 ? [] : [LLMReasoningDelta.make({ text })]

const signedReasoningEvents = (
  signature: string | undefined,
  provider: string | undefined
): ReadonlyArray<LLMEvent> =>
  provider === undefined || signature === undefined || signature.length === 0
    ? []
    : [LLMReasoningReplay.make({ replay: SignedReasoningReplay.make({ provider, signature }) })]

const redactedReasoningEvents = (
  data: string | undefined,
  provider: string | undefined
): ReadonlyArray<LLMEvent> =>
  provider === undefined || data === undefined || data.length === 0
    ? []
    : [LLMReasoningReplay.make({ replay: RedactedReasoningReplay.make({ provider, data }) })]

/**
 * A replayed provider always signs its thinking. An unsigned block could not be sent back, and
 * the next block's text would join it under that block's signature, an edited block Anthropic
 * rejects; so the turn fails instead.
 */
const unsignedThinkingError = () =>
  new LLMError({
    cause: 'invalid_response',
    message: 'Anthropic Claude thinking block ended without a signature',
    responseIssue: 'missing_thinking_signature',
    retryable: false
  })

const toLlmEvents = (
  response: AnthropicMessageResponse,
  options: AnthropicResponseOptions
): Effect.Effect<ReadonlyArray<LLMEvent>, LLMError> =>
  Effect.gen(function* () {
    if (response.stop_reason === 'max_tokens' || response.stop_reason === 'content_filter') {
      return yield* Effect.fail(anthropicTerminalError(response.stop_reason))
    }

    if (
      options.reasoningReplayProvider !== undefined &&
      response.content.some(
        block => block.type === 'thinking' && (block.signature ?? '').length === 0
      )
    ) {
      return yield* Effect.fail(unsignedThinkingError())
    }

    const blockEvents = yield* Effect.forEach(
      response.content,
      (block): Effect.Effect<ReadonlyArray<LLMEvent>, LLMError> => {
        switch (block.type) {
          case 'text':
            return Effect.succeed([LLMTextDelta.make({ text: block.text })])
          case 'thinking':
            return Effect.succeed([
              ...reasoningDeltaEvents(block.thinking),
              ...signedReasoningEvents(block.signature, options.reasoningReplayProvider)
            ])
          case 'redacted_thinking':
            return Effect.succeed(
              redactedReasoningEvents(block.data, options.reasoningReplayProvider)
            )
          case 'tool_use':
            return providerToolCallEvent(
              { id: block.id, name: options.decodeToolName(block.name), params: block.input },
              invalidToolUseError
            ).pipe(Effect.map(event => [event]))
        }
      }
    )

    const events = blockEvents.flat()

    const stopReason = response.stop_reason === 'tool_use' ? 'tool_use' : 'stop'

    const usageEvent =
      response.usage === undefined ? [] : [LLMUsage.make({ usage: toAgentUsage(response.usage) })]

    return [
      ...events,
      LLMDone.make({ stopReason, providerStopReason: response.stop_reason ?? undefined }),
      ...usageEvent
    ]
  })

const decodeAnthropicMessageResponse = (json: Schema.Json) =>
  Schema.decodeUnknownEffect(AnthropicMessageResponse)(json).pipe(
    Effect.mapError(
      () =>
        new LLMError({
          cause: 'invalid_response',
          message: 'Invalid Anthropic Claude response',
          responseIssue: 'invalid_message',
          retryable: false
        })
    )
  )

const parseAnthropicJsonResponse = (
  raw: string,
  options: AnthropicResponseOptions
): Effect.Effect<ReadonlyArray<LLMEvent>, LLMError> =>
  Effect.gen(function* () {
    const json = yield* decodeJsonString(
      raw,
      'Could not parse Anthropic Claude response JSON',
      'invalid_message'
    )

    const parsed = yield* decodeAnthropicMessageResponse(json)

    if (
      parsed.stop_reason === undefined ||
      (options.requireJsonStopReason &&
        (parsed.stop_reason === null || parsed.stop_reason.trim().length === 0))
    ) {
      return yield* Effect.fail(
        new LLMError({
          cause: 'invalid_response',
          message: 'Anthropic Messages JSON response did not include a stop reason',
          responseIssue: 'missing_stop_reason',
          retryable: false
        })
      )
    }

    return yield* toLlmEvents(parsed, options)
  })

type AnthropicBodyFormat = 'undecided' | 'sse' | 'json'

type AnthropicSseState = {
  readonly hasToolCall: boolean
  readonly hasDone: boolean
  /** A `message_delta` carried an output count: its cumulative usage is the message's final one. */
  readonly hasFinalUsage: boolean
  /** A thinking block closed without the signature its replay needs. */
  readonly hasUnsignedThinking: boolean
  /** The parse error of the first tool block that closed with input that is not JSON. */
  readonly invalidToolInput?: LLMError
  readonly stopReason?: string
  readonly usage: AnthropicUsageComponents
}

type AnthropicSseStateFields = {
  hasToolCall: boolean
  hasDone: boolean
  hasFinalUsage: boolean
  hasUnsignedThinking: boolean
  invalidToolInput?: LLMError
  stopReason?: string
  usage: AnthropicUsageComponents
}

type AnthropicSseStep = {
  readonly state: AnthropicSseState
  readonly events: ReadonlyArray<LLMEvent>
}

type AnthropicBodyState = {
  readonly format: AnthropicBodyFormat
  readonly buffer: string
  readonly sse: AnthropicSseState
}

const initialSseState: AnthropicSseState = {
  hasToolCall: false,
  hasDone: false,
  hasFinalUsage: false,
  hasUnsignedThinking: false,
  usage: zeroAnthropicUsageComponents
}

const initialBodyState: AnthropicBodyState = {
  format: 'undecided',
  buffer: '',
  sse: initialSseState
}

const classifyAnthropicBody = (buffer: string): AnthropicBodyFormat => {
  const trimmed = buffer.trimStart()

  if (trimmed.length === 0) {
    return 'undecided'
  }

  if (trimmed.startsWith('event:') || trimmed.startsWith('data:')) {
    return 'sse'
  }

  if ('event:'.startsWith(trimmed) || 'data:'.startsWith(trimmed)) {
    return 'undecided'
  }

  return 'json'
}

const invalidToolUseError = () =>
  new LLMError({
    cause: 'invalid_response',
    message: 'Invalid Anthropic Claude tool_use block',
    responseIssue: 'invalid_tool_call',
    retryable: false
  })

const invalidToolUseStartError = () =>
  new LLMError({
    cause: 'invalid_response',
    message: 'Invalid Anthropic Claude tool_use stream block',
    responseIssue: 'invalid_tool_call',
    retryable: false
  })

const anthropicTerminalError = (reason: 'max_tokens' | 'content_filter') =>
  new LLMError({
    cause: 'invalid_response',
    responseIssue: reason,
    message:
      reason === 'max_tokens'
        ? 'Anthropic Claude stopped after reaching max_tokens'
        : 'Anthropic Claude response stopped with content_filter',
    retryable: false
  })

/**
 * A stream that ended without `message_stop` emitted no `Done`, so it is the loop's incomplete
 * stream (`missing_done`), raised here so direct consumers of the provider see it too. A
 * `message_delta` stop reason is not terminal: only `message_stop` ends a message.
 */
const missingMessageStopError = () =>
  new LLMError({
    cause: 'invalid_response',
    message: 'Anthropic Messages stream ended without message_stop',
    retryable: false,
    responseIssue: 'missing_done'
  })

const makeAnthropicStreamEmitter = (options: AnthropicResponseOptions) => {
  const toolBlocks = new Map<number, AnthropicToolBlockState>()
  // Open thinking blocks by index, with the signature received so far.
  const thinkingBlocks = new Map<number, string>()

  return (
    state: AnthropicSseState,
    data: Schema.Json
  ): Effect.Effect<AnthropicSseStep, LLMError> => {
    const type = stringField(data, 'type')

    if (state.hasDone) return Effect.succeed({ state, events: [] })

    if (type === 'message_start') {
      const message = jsonField(data, 'message')
      const usageInput = jsonField(message, 'usage')
      const previousUsage = state.usage
      const parsedUsage = Schema.decodeUnknownOption(AnthropicStreamUsageResponse)(usageInput)

      const step = Predicate.isTagged(parsedUsage, 'None')
        ? emptyUsageStep(previousUsage)
        : usageStepFromResponse(parsedUsage.value, previousUsage)

      return Effect.succeed({ state: { ...state, usage: step.snapshot }, events: step.events })
    }

    if (type === 'content_block_start') {
      const index = numberField(data, 'index')
      const block = jsonField(data, 'content_block')
      const blockType = stringField(block, 'type')

      if (index !== undefined && blockType === 'tool_use') {
        const id = stringField(block, 'id')
        const name = stringField(block, 'name')

        if (id === undefined || name === undefined) {
          return Effect.fail(invalidToolUseStartError())
        }

        const toolName = options.decodeToolName(name)

        toolBlocks.set(index, { id, name: toolName, partialJson: '' })

        // Its input streams from here (`input_json_delta`), unthrottled: a host paces progress.
        return Effect.succeed({
          state,
          events: [LLMToolInputStart.make({ id, name: toolName })]
        })
      }

      if (index !== undefined && blockType === 'thinking') {
        thinkingBlocks.set(index, stringField(block, 'signature') ?? '')
      }

      if (blockType === 'redacted_thinking') {
        return Effect.succeed({
          state,
          events: state.hasUnsignedThinking
            ? []
            : redactedReasoningEvents(stringField(block, 'data'), options.reasoningReplayProvider)
        })
      }

      return Effect.succeed({ state, events: [] })
    }

    if (type === 'content_block_delta') {
      const index = numberField(data, 'index')
      const delta = jsonField(data, 'delta')
      const deltaType = stringField(delta, 'type')
      const text = stringField(delta, 'text')
      const thinking = stringField(delta, 'thinking')
      const signature = stringField(delta, 'signature')
      const partialJson = stringField(delta, 'partial_json')

      if (deltaType === 'text_delta' && text !== undefined) {
        return Effect.succeed({ state, events: [LLMTextDelta.make({ text })] })
      }

      // After an unsigned block no reasoning is emitted: later text would join that open part.
      if (deltaType === 'thinking_delta' && thinking !== undefined) {
        return Effect.succeed({
          state,
          events: state.hasUnsignedThinking ? [] : reasoningDeltaEvents(thinking)
        })
      }

      if (index !== undefined && deltaType === 'signature_delta' && signature !== undefined) {
        const current = thinkingBlocks.get(index)

        if (current !== undefined) thinkingBlocks.set(index, `${current}${signature}`)

        return Effect.succeed({ state, events: [] })
      }

      if (index !== undefined && deltaType === 'input_json_delta' && partialJson !== undefined) {
        const current = toolBlocks.get(index)

        if (current !== undefined) {
          toolBlocks.set(index, { ...current, partialJson: `${current.partialJson}${partialJson}` })

          if (partialJson.length > 0) {
            return Effect.succeed({
              state,
              events: [LLMToolInputDelta.make({ id: current.id, delta: partialJson })]
            })
          }
        }
      }

      return Effect.succeed({ state, events: [] })
    }

    if (type === 'content_block_stop') {
      const index = numberField(data, 'index')
      const thinkingSignature = index === undefined ? undefined : thinkingBlocks.get(index)

      if (index !== undefined && thinkingSignature !== undefined) {
        thinkingBlocks.delete(index)

        // Fails once the message ends, so a `max_tokens` or `content_filter` stop wins.
        if (options.reasoningReplayProvider !== undefined && thinkingSignature.length === 0) {
          return Effect.succeed({ state: { ...state, hasUnsignedThinking: true }, events: [] })
        }

        return Effect.succeed({
          state,
          events: state.hasUnsignedThinking
            ? []
            : signedReasoningEvents(thinkingSignature, options.reasoningReplayProvider)
        })
      }

      const toolBlock = index === undefined ? undefined : toolBlocks.get(index)

      if (toolBlock === undefined) return Effect.succeed({ state, events: [] })

      return parseToolParams(toolBlock.partialJson).pipe(
        Effect.result,
        Effect.flatMap((params): Effect.Effect<AnthropicSseStep, LLMError> => {
          // Eager input streaming sends input unvalidated, so a call cut by `max_tokens` closes
          // here as partial JSON. Fails once the message ends, so that stop (or `content_filter`)
          // wins.
          if (Result.isFailure(params)) {
            if (index !== undefined) toolBlocks.delete(index)

            return Effect.succeed({
              state: { ...state, invalidToolInput: state.invalidToolInput ?? params.failure },
              events: []
            })
          }

          return providerToolCallEvent(
            { id: toolBlock.id, name: toolBlock.name, params: params.success },
            invalidToolUseStartError
          ).pipe(
            Effect.map(event => {
              if (index !== undefined) toolBlocks.delete(index)

              return { state: { ...state, hasToolCall: true }, events: [event] }
            })
          )
        })
      )
    }

    if (type === 'message_delta') {
      const usageInput = jsonField(data, 'usage')
      const previousUsage = state.usage
      const parsedUsage = Schema.decodeUnknownOption(AnthropicStreamUsageResponse)(usageInput)

      const step = Predicate.isTagged(parsedUsage, 'None')
        ? emptyUsageStep(previousUsage)
        : usageStepFromResponse(parsedUsage.value, previousUsage)

      const delta = jsonField(data, 'delta')
      const stopReason = stringField(delta, 'stop_reason')

      return Effect.succeed({
        state: (() => {
          const nextState: AnthropicSseStateFields = {
            ...state,
            // Every usage field is optional: only an output count (0 included) is a final report.
            hasFinalUsage:
              state.hasFinalUsage ||
              (Predicate.isTagged(parsedUsage, 'Some') &&
                Predicate.isNumber(parsedUsage.value.output_tokens)),
            usage: step.snapshot
          }

          if (stopReason !== undefined) {
            nextState.stopReason = stopReason
          }

          return nextState
        })(),
        events: step.events
      })
    }

    if (type === 'message_stop') {
      if (state.stopReason === 'max_tokens' || state.stopReason === 'content_filter') {
        return Effect.fail(anthropicTerminalError(state.stopReason))
      }

      if (state.hasUnsignedThinking) {
        return Effect.fail(unsignedThinkingError())
      }

      if (state.invalidToolInput !== undefined) {
        return Effect.fail(state.invalidToolInput)
      }

      const stopReason = state.hasToolCall ? 'tool_use' : 'stop'

      // Messages always reports usage, its final counts on `message_delta`. A `message_stop`
      // without one ends the message whole, but its usage is missing or only `message_start`'s.
      return Effect.succeed({
        state: { ...state, hasDone: true },
        events: [
          state.hasFinalUsage
            ? LLMDone.make({ stopReason, providerStopReason: state.stopReason })
            : LLMDone.make({
                stopReason,
                providerStopReason: state.stopReason,
                usageUnavailable: true
              })
        ]
      })
    }

    if (type === 'error') {
      const error = jsonField(data, 'error')
      const providerCode = anthropicErrorProviderCode(error)

      return Effect.fail(
        providerSignalError(
          (() => {
            const fields: AnthropicProviderSignalInputFields = {
              message: stringField(error, 'message') ?? 'Anthropic Claude stream error',
              kindCodes: anthropicErrorKindCodes(error),
              echoedValues: options.echoedValues
            }

            if (providerCode !== undefined) {
              fields.providerCode = providerCode
            }

            return fields
          })()
        )
      )
    }

    return Effect.succeed({ state, events: [] })
  }
}

const processSseData = (
  emitData: ReturnType<typeof makeAnthropicStreamEmitter>,
  state: AnthropicSseState,
  data: string
): Effect.Effect<AnthropicSseStep, LLMError> =>
  state.hasDone
    ? Effect.succeed({ state, events: [] })
    : decodeJsonString(
        data,
        'Could not parse Anthropic Claude stream event JSON',
        'invalid_stream_event'
      ).pipe(Effect.flatMap(parsed => emitData(state, parsed)))

const processSseBlock = (
  emitData: ReturnType<typeof makeAnthropicStreamEmitter>,
  state: AnthropicSseState,
  block: string
): Effect.Effect<AnthropicSseStep, LLMError> => {
  const data = dataFromSseBlock(block)

  if (data === undefined) {
    return Effect.succeed({ state, events: [] })
  }

  return processSseData(emitData, state, data)
}

const processSseBlocks = (
  emitData: ReturnType<typeof makeAnthropicStreamEmitter>,
  state: AnthropicSseState,
  blocks: ReadonlyArray<string>
): Effect.Effect<AnthropicSseStep, LLMError> =>
  Effect.gen(function* () {
    const events: Array<LLMEvent> = []
    let currentState = state

    for (const block of blocks) {
      const step = yield* processSseBlock(emitData, currentState, block)
      currentState = step.state
      events.push(...step.events)
    }

    return { state: currentState, events }
  })

const processBodyChunk = (
  emitData: ReturnType<typeof makeAnthropicStreamEmitter>,
  state: AnthropicBodyState,
  chunk: string
): Effect.Effect<AnthropicSseStep & { readonly bodyState: AnthropicBodyState }, LLMError> =>
  Effect.gen(function* () {
    const buffer = normalizeNewlines(`${state.buffer}${chunk}`)
    const format = state.format === 'undecided' ? classifyAnthropicBody(buffer) : state.format

    if (format !== 'sse') {
      return {
        state: state.sse,
        bodyState: { ...state, format, buffer },
        events: []
      }
    }

    const split = splitCompleteSseBlocks(buffer)
    const step = yield* processSseBlocks(emitData, state.sse, split.completeBlocks)

    return {
      state: step.state,
      bodyState: { format, buffer: split.tail, sse: step.state },
      events: step.events
    }
  })

const finalizeBodyState = (
  emitData: ReturnType<typeof makeAnthropicStreamEmitter>,
  state: AnthropicBodyState,
  options: AnthropicResponseOptions
): Effect.Effect<ReadonlyArray<LLMEvent>, LLMError> =>
  Effect.gen(function* () {
    const buffer = normalizeNewlines(state.buffer)
    const format = state.format === 'undecided' ? classifyAnthropicBody(buffer) : state.format

    if (format === 'json') {
      return yield* parseAnthropicJsonResponse(buffer, options)
    }

    const events: Array<LLMEvent> = []
    let sseState = state.sse

    if (format === 'sse') {
      const split = splitCompleteSseBlocks(buffer)
      const step = yield* processSseBlocks(emitData, sseState, split.completeBlocks)
      sseState = step.state
      events.push(...step.events)

      if (split.tail.trim().length > 0) {
        const tailStep = yield* processSseBlock(emitData, sseState, split.tail)
        sseState = tailStep.state
        events.push(...tailStep.events)
      }
    }

    if (sseState.stopReason === 'max_tokens' || sseState.stopReason === 'content_filter') {
      return yield* Effect.fail(anthropicTerminalError(sseState.stopReason))
    }

    if (sseState.hasUnsignedThinking) {
      return yield* Effect.fail(unsignedThinkingError())
    }

    if (sseState.invalidToolInput !== undefined) {
      return yield* Effect.fail(sseState.invalidToolInput)
    }

    if (!sseState.hasDone) {
      return yield* Effect.fail(missingMessageStopError())
    }

    return events
  })

export const streamAnthropicResponse = (
  response: HttpClientResponse.HttpClientResponse,
  options: AnthropicResponseOptions = anthropicClaudeResponseOptions
): Stream.Stream<LLMEvent, LLMError> =>
  Stream.unwrap(
    Ref.make(initialBodyState).pipe(
      Effect.map(bodyStateRef => {
        const emitData = makeAnthropicStreamEmitter(options)

        const chunks = response.stream.pipe(
          Stream.mapError(
            toHttpClientLlmError('Could not read Anthropic Claude stream', true, 'stream')
          ),
          decodeBodyReads,
          Stream.mapEffect(body =>
            Effect.gen(function* () {
              const state = yield* Ref.get(bodyStateRef)
              const step = yield* processBodyChunk(emitData, state, body.text)
              yield* Ref.set(bodyStateRef, step.bodyState)

              // One delta per call per read, or one `Heartbeat` for a read without events.
              return bodyChunkEvents(step.events, body)
            })
          ),
          Stream.flatMap(events => Stream.fromIterable(events))
        )

        const finalEvents = Stream.fromEffect(
          Ref.get(bodyStateRef).pipe(
            Effect.flatMap(state => finalizeBodyState(emitData, state, options))
          )
        ).pipe(Stream.flatMap(events => Stream.fromIterable(events)))

        return chunks.pipe(Stream.concat(finalEvents))
      })
    )
  )

const sendAnthropicClaudeRequest = (
  config: AnthropicClaudeProviderConfig,
  request: LLMRequest,
  client: HttpClient.HttpClient,
  sessionId: string
): Effect.Effect<HttpClientResponse.HttpClientResponse, LLMError> =>
  Effect.gen(function* () {
    const body = yield* toAnthropicRequestBody(request, { ...config, stream: true })

    const requestSessionId =
      request.cacheKey === undefined
        ? sessionId
        : yield* anthropicClaudeSessionIdFromCacheKey(request.cacheKey)

    // Replayed transcripts can carry lone surrogates; harden the lowered
    // body so one bad historical string cannot poison every model call.
    const serializedBody = yield* Schema.decodeUnknownEffect(Schema.Json)(
      replaceLoneSurrogatesDeep(body)
    ).pipe(
      Effect.mapError(
        schemaErrorToLlmError('provider_error', 'Could not serialize Anthropic Claude request')
      ),
      Effect.flatMap(json => encodeJsonString(json, 'Could not serialize Anthropic Claude request'))
    )

    const httpRequest = HttpClientRequest.post(
      config.messagesUrl ?? anthropicClaudeMessagesUrl
    ).pipe(
      HttpClientRequest.setHeaders({
        accept: 'text/event-stream',
        ...anthropicClaudeAuthorizationHeaders(config.token),
        'content-type': 'application/json',
        ...makeAnthropicClaudeCompatibilityHeaders({
          model: request.model,
          sessionId: requestSessionId,
          thinking: config.thinking
        }),
        ...config.extraHeaders
      }),
      HttpClientRequest.bodyText(serializedBody, 'application/json')
    )

    const response = yield* client
      .execute(httpRequest)
      .pipe(Effect.mapError(toHttpClientLlmError('Anthropic Claude request failed', true)))

    if (response.status < 200 || response.status >= 300) {
      const errorText = yield* response.text.pipe(
        Effect.mapError(
          error =>
            new LLMError({
              cause: 'provider_error',
              message: `Could not read Anthropic Claude error body: ${error.message}`,
              retryable: false
            })
        )
      )

      const errorInfo = yield* decodeAnthropicHttpErrorInfo(errorText)

      const quotaResetsAtMs = anthropicClaudeQuotaResetsAtMs({
        status: response.status,
        headers: response.headers,
        nowMs: yield* Clock.currentTimeMillis
      })

      const provider = classifyProviderFailure(
        (() => {
          const fields: AnthropicHttpClassifyFields = {
            provider: anthropicClaudeProvider,
            status: response.status,
            headers: response.headers,
            body: errorText,
            echoedValues: [request.model],
            kindCodes: errorInfo.kindCodes
          }

          if (quotaResetsAtMs !== undefined) {
            fields.quotaResetsAtMs = quotaResetsAtMs
          }

          if (errorInfo.message !== undefined) {
            fields.message = errorInfo.message
          }

          if (errorInfo.providerCode !== undefined) {
            fields.providerCode = errorInfo.providerCode
          }

          return fields
        })()
      )

      const message =
        errorInfo.message === undefined
          ? `Anthropic Claude returned ${response.status}`
          : `Anthropic Claude returned ${response.status}: ${errorInfo.message}`

      return yield* Effect.fail(
        new LLMError({
          cause: providerFailureCause(provider.kind),
          message,
          retryable: providerFailureRetryable(provider.kind),
          provider
        })
      )
    }

    return response
  }).pipe(Effect.withSpan('AnthropicClaudeProvider.stream'))

export const makeAnthropicClaudeProviderLayer = (config: AnthropicClaudeProviderConfig) =>
  Layer.effect(
    LLMProvider,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient
      const sessionId = makeAnthropicClaudeRequestId()

      return LLMProvider.of({
        stream: request =>
          Stream.fromEffect(sendAnthropicClaudeRequest(config, request, client, sessionId)).pipe(
            Stream.flatMap(response =>
              streamAnthropicResponse(response, {
                ...anthropicClaudeResponseOptions,
                echoedValues: [request.model]
              })
            )
          )
      })
    })
  )
