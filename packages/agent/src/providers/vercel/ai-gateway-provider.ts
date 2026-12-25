import { Config, Effect, Layer, type Redacted } from 'effect'
import type * as Schema from 'effect/Schema'
import { FetchHttpClient } from 'effect/http'
import { LLMError } from '@yolk-sdk/agent/loop'
import { makeOpenAiProviderLayer, type OpenAiRequestExtras } from '../openai/provider.ts'
import { vercelAiGatewayCredentialConfig } from './ai-gateway-credential-internal.ts'

export const vercelAiGatewayProviderId = 'vercel_ai_gateway'

export const vercelAiGatewayChatCompletionsUrl = 'https://ai-gateway.vercel.sh/v1/chat/completions'

export type VercelAiGatewayProviderSort = 'cost' | 'ttft' | 'tps'

export type VercelAiGatewayRoutingOptions = {
  readonly order?: ReadonlyArray<string>
  readonly only?: ReadonlyArray<string>
  readonly sort?: VercelAiGatewayProviderSort
}

export type VercelAiGatewayProviderConfig = {
  /** Accepts either an AI Gateway API key or a Vercel OIDC token. */
  readonly apiKey: Redacted.Redacted<string>
  readonly maxCompletionTokens: number
  readonly fallbackModels?: ReadonlyArray<string>
  readonly routing?: VercelAiGatewayRoutingOptions
  readonly extraHeaders?: Readonly<Record<string, string>>
  /** Override only with a trusted proxy because the bearer credential is sent to this URL. */
  readonly chatCompletionsUrl?: string
  /**
   * Forwarded to the OpenAI-compatible transport: true streams SSE deltas,
   * otherwise the provider resolves a single JSON completion. Defaults to
   * false to preserve existing non-streaming consumers.
   */
  readonly streaming?: boolean
  /**
   * Preserve compatible models' reasoning_content output and assistant
   * replay. When true, streamed reasoning deltas surface as reasoning
   * events (and replay into later requests, which spends input tokens).
   * Defaults to false; reasoning output is otherwise dropped.
   */
  readonly reasoningContent?: boolean
  /** Enables native PDF file parts for the Gateway Chat Completions endpoint. */
  readonly supportsPdfAttachments?: boolean
  /**
   * Override the reasoning-effort wire format. Defaults to the Anthropic
   * `reasoning` object; DeepSeek-style hosts expect the literal
   * `reasoning_effort` field instead. `omit` never sends the effort and never
   * fails, for models without reasoning behind a host's shared effort setting.
   */
  readonly reasoningEffortFormat?: 'reasoning-object' | 'reasoning-effort' | 'omit'
  /**
   * DeepSeek-style thinking toggle, merged into the request body (e.g.
   * `{ type: 'enabled' }`). Omitted unless a host documents it.
   */
  readonly thinking?: { readonly type: 'enabled' | 'disabled' }
}

const vercelAiGatewayProviderIdentity = {
  id: vercelAiGatewayProviderId,
  name: 'Vercel AI Gateway'
}

const gatewayExtraBody = (config: VercelAiGatewayProviderConfig): OpenAiRequestExtras => {
  const extras: { [key: string]: Schema.Json } = {}

  if (config.thinking !== undefined) {
    extras.thinking = { type: config.thinking.type }
  }

  if (config.fallbackModels !== undefined) {
    extras.models = [...config.fallbackModels]
  }

  const gateway: { [key: string]: Schema.Json } = {}

  if (config.routing?.order !== undefined) {
    gateway.order = [...config.routing.order]
  }

  if (config.routing?.only !== undefined) {
    gateway.only = [...config.routing.only]
  }

  if (config.routing?.sort !== undefined) {
    gateway.sort = config.routing.sort
  }

  // Gateway adds cache markers for explicit-caching upstreams (Anthropic, MiniMax, Alibaba) on the
  // last message and the message before the last user message; implicit ones are untouched.
  gateway.caching = 'auto'
  extras.providerOptions = { gateway }

  return extras
}

type VercelAiGatewayOpenAiLayerFields = {
  apiKey: VercelAiGatewayProviderConfig['apiKey']
  maxCompletionTokens: number
  completionTokenField: 'max_tokens'
  reasoningEffortFormat: 'reasoning-object' | 'reasoning-effort' | 'omit'
  chatCompletionsUrl: string
  providerIdentity: typeof vercelAiGatewayProviderIdentity
  extraBody: OpenAiRequestExtras
  extraHeaders?: Exclude<VercelAiGatewayProviderConfig['extraHeaders'], undefined>
  streaming?: Exclude<VercelAiGatewayProviderConfig['streaming'], undefined>
  reasoningContent?: Exclude<VercelAiGatewayProviderConfig['reasoningContent'], undefined>
  supportsPdfAttachments: boolean
  cacheKeyHeaders: (cacheKey: string) => Readonly<Record<string, string>>
}

export const makeVercelAiGatewayProviderLayer = (config: VercelAiGatewayProviderConfig) =>
  makeOpenAiProviderLayer(
    (() => {
      const fields: VercelAiGatewayOpenAiLayerFields = {
        apiKey: config.apiKey,
        maxCompletionTokens: config.maxCompletionTokens,
        completionTokenField: 'max_tokens',
        reasoningEffortFormat: config.reasoningEffortFormat ?? 'reasoning-object',
        chatCompletionsUrl: config.chatCompletionsUrl ?? vercelAiGatewayChatCompletionsUrl,
        providerIdentity: vercelAiGatewayProviderIdentity,
        extraBody: gatewayExtraBody(config),
        supportsPdfAttachments: config.supportsPdfAttachments ?? true,
        // Forwarded to providers that support session affinity for prompt-cache locality.
        cacheKeyHeaders: cacheKey => ({ 'x-session-affinity': cacheKey })
      }

      if (config.extraHeaders !== undefined) {
        fields.extraHeaders = config.extraHeaders
      }

      if (config.streaming !== undefined) {
        fields.streaming = config.streaming
      }

      if (config.reasoningContent !== undefined) {
        fields.reasoningContent = config.reasoningContent
      }

      return fields
    })()
  )

const vercelAiGatewayEnvironmentConfig = Effect.gen(function* () {
  const apiKey = yield* vercelAiGatewayCredentialConfig

  const maxCompletionTokens = yield* Config.Int('AI_GATEWAY_MAX_COMPLETION_TOKENS')

  return { apiKey, maxCompletionTokens }
}).pipe(
  Effect.mapError(
    () =>
      new LLMError({
        cause: 'provider_error',
        message: 'Vercel AI Gateway environment configuration missing',
        retryable: false
      })
  )
)

export const VercelAiGatewayProviderLayer = Layer.unwrap(
  vercelAiGatewayEnvironmentConfig.pipe(Effect.map(makeVercelAiGatewayProviderLayer))
).pipe(Layer.provide(FetchHttpClient.layer))
