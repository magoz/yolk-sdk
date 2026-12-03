import { Effect, Layer, Option, Predicate, Redacted, Ref, Stream } from 'effect'
import type { HttpClient } from 'effect/http'
import {
  decorateLLMProvider,
  LLMError,
  type LLMEvent,
  type LLMProvider,
  type LLMProviderError,
  type LLMRequest
} from '@yolk-sdk/agent/loop'
import { makeOpenAiProviderLayer, openAiChatResponseIssues } from '../openai/provider.ts'
import { makeOpenAiResponsesProviderLayer } from '../openai-responses-provider-internal.ts'
import { makeAnthropicMessagesProviderLayer } from '../anthropic-messages-provider-internal.ts'

export const openCodeGoProviderId = 'opencode_go'

export const openCodeGoBaseUrl = 'https://opencode.ai/inference/go/v1'

export type OpenCodeGoProtocol = 'chat-completions' | 'messages' | 'responses'

export type OpenCodeGoReasoningSummary = 'auto' | 'concise' | 'detailed'

export type OpenCodeGoProviderConfig = {
  readonly apiKey: Redacted.Redacted<string>
  /** Select the protocol advertised for the host's chosen Go model. No model-name inference. */
  readonly protocol: OpenCodeGoProtocol
  /** Host-owned output limit, including reasoning tokens where the model supports them. */
  readonly maxOutputTokens: number
  readonly extraHeaders?: Readonly<Record<string, string>>
  /** Responses only; defaults to auto when reasoning effort is supplied. */
  readonly reasoningSummary?: OpenCodeGoReasoningSummary
  /** Override only with a trusted proxy: this URL receives the API key. */
  readonly baseUrl?: string
}

type OpenCodeGoResponsesOptions = {
  reasoningSummary?: OpenCodeGoReasoningSummary
}

/** API-key provider; hosts own model selection, capabilities, credentials, and HTTP transport. */
const makeOpenCodeGoProtocolLayer = (
  config: OpenCodeGoProviderConfig
): Layer.Layer<LLMProvider, LLMError, HttpClient.HttpClient> =>
  Layer.unwrap(
    Effect.gen(function* () {
      if (!Number.isSafeInteger(config.maxOutputTokens) || config.maxOutputTokens <= 0) {
        return yield* Effect.fail(
          new LLMError({
            cause: 'validation_error',
            message: 'OpenCode Go maxOutputTokens must be a positive safe integer',
            retryable: false
          })
        )
      }

      if (Redacted.value(config.apiKey).trim().length === 0) {
        return yield* Effect.fail(
          new LLMError({
            cause: 'validation_error',
            message: 'OpenCode Go API key must not be empty',
            retryable: false
          })
        )
      }

      const baseUrl = (config.baseUrl ?? openCodeGoBaseUrl).replace(/\/+$/, '')

      const extraHeaders = Object.fromEntries(
        Object.entries(config.extraHeaders ?? {}).map(([key, value]) => [key.toLowerCase(), value])
      )

      const identity = { providerId: openCodeGoProviderId, providerName: 'OpenCode Go' }

      // Go requires a session id (`requestWithSession` names one), and routes and caches by it.
      const cacheKeyHeaders = (cacheKey: string) => ({ 'x-opencode-session': cacheKey })

      switch (config.protocol) {
        case 'chat-completions':
          return makeOpenAiProviderLayer({
            apiKey: config.apiKey,
            chatCompletionsUrl: `${baseUrl}/chat/completions`,
            maxCompletionTokens: config.maxOutputTokens,
            completionTokenField: 'max_tokens',
            reasoningEffortFormat: 'reasoning-effort',
            reasoningContent: true,
            streaming: true,
            providerIdentity: { id: identity.providerId, name: identity.providerName },
            extraHeaders,
            cacheKeyHeaders
          })
        case 'messages':
          return makeAnthropicMessagesProviderLayer({
            ...identity,
            messagesUrl: `${baseUrl}/messages`,
            maxTokens: config.maxOutputTokens,
            cacheKeyHeaders,
            extraHeaders,
            headers: {
              'x-api-key': Redacted.value(config.apiKey),
              'anthropic-version': '2023-06-01',
              accept: 'text/event-stream',
              'content-type': 'application/json'
            }
          })
        case 'responses': {
          const reasoningOptions: OpenCodeGoResponsesOptions = {}

          if (config.reasoningSummary !== undefined) {
            reasoningOptions.reasoningSummary = config.reasoningSummary
          }

          return makeOpenAiResponsesProviderLayer({
            ...identity,
            apiKey: config.apiKey,
            responsesUrl: `${baseUrl}/responses`,
            maxOutputTokens: config.maxOutputTokens,
            alwaysIncludeReasoning: false,
            allowEofCompletion: false,
            requireJsonCompletion: true,
            commentaryPhaseBeforeToolCalls: true,
            extraHeaders,
            cacheKeyHeaders,
            ...reasoningOptions
          })
        }

        default:
          return yield* Effect.fail(
            new LLMError({
              cause: 'validation_error',
              message: 'Unsupported OpenCode Go protocol',
              retryable: false
            })
          )
      }
    })
  )

/**
 * Malformed-response codes that earn one re-routed attempt: the parser rejected what an upstream
 * sent, or the stream ended before its terminal event. Model decisions (`length`,
 * `content_filter`, `max_tokens`) and provider-reported errors are never re-routed.
 */
const reroutableResponseCodes: ReadonlySet<string> = new Set<string>([
  ...openAiChatResponseIssues,
  'incomplete_stream',
  'unexpected_content_type'
])

/** The malformed-response code of a reroutable failure, else `undefined`. */
const reroutableCodeOf = (error: LLMProviderError): string | undefined => {
  if (!Predicate.isTagged(error, 'LLMError') || error.cause !== 'invalid_response') return undefined

  const code = error.provider?.providerCode

  return code !== undefined && reroutableResponseCodes.has(code) ? code : undefined
}

// Last case variant wins, matching the lowercased extras the protocol layer sends.
const sessionHeaderOf = (headers: Readonly<Record<string, string>> | undefined) => {
  let session: string | undefined

  for (const [key, value] of Object.entries(headers ?? {})) {
    if (key.toLowerCase() === 'x-opencode-session') session = value
  }

  return session
}

/**
 * Go requires `x-opencode-session` on every request: Chat Completions refuse one without it (400
 * `MissingSessionID`). Its session is the request's `cacheKey`, else the host's header; a request
 * with neither gets a fresh id of its own, so it is accepted, with no prompt cache across requests
 * (Go keeps one per session, on the upstream server it pins the session to).
 */
const requestSession = (
  request: LLMRequest,
  hostSession: string | undefined
): Effect.Effect<{ readonly request: LLMRequest; readonly session: string }> => {
  if (request.cacheKey !== undefined) return Effect.succeed({ request, session: request.cacheKey })

  if (hostSession !== undefined) return Effect.succeed({ request, session: hostSession })

  return Effect.sync(() => {
    const session = `yolk-request-${globalThis.crypto.randomUUID()}`

    return { request: { ...request, cacheKey: session }, session }
  })
}

/**
 * The session a request is sent under (`requestSession`), moved to `<session>.reroute` when the
 * loop asks for a fresh route (`LLMRequest.freshRoute`: the previous attempt yielded nothing
 * before its first-event deadline), so it leaves the upstream server Go pinned the session to.
 */
const requestWithSession = (request: LLMRequest, hostSession: string | undefined) =>
  requestSession(request, hostSession).pipe(
    Effect.map(sessioned => {
      if (sessioned.request.freshRoute !== true) return sessioned

      const session = `${sessioned.session}.reroute`

      return { request: { ...sessioned.request, cacheKey: session }, session }
    })
  )

/**
 * Go pins a session (`x-opencode-session`) to one upstream server for routing and prompt caching,
 * so a retry under the same session reaches the server that just sent a malformed response. A
 * stream that fails with a reroutable code before emitting any event is sent once more under
 * `<session>.reroute`, which routes it afresh at the cost of that request's cached prefix: the
 * session it was sent under, its own or the one `requestWithSession` named. Errors after the first
 * event, and the second attempt's errors, propagate.
 */
const streamWithReroute = (
  provider: typeof LLMProvider.Service,
  request: LLMRequest,
  sessionId: string
): Stream.Stream<LLMEvent, LLMProviderError> =>
  Stream.unwrap(
    Ref.make(false).pipe(
      Effect.map(emitted =>
        provider.stream(request).pipe(
          Stream.tap(() => Ref.set(emitted, true)),
          Stream.catch(error =>
            Stream.unwrap(
              Ref.get(emitted).pipe(
                Effect.map(started => {
                  const code = reroutableCodeOf(error)

                  if (started || code === undefined) return Stream.fail(error)

                  const rerouted = { ...request, cacheKey: `${sessionId}.reroute` }

                  return Stream.fromEffect(
                    Effect.logWarning(
                      `OpenCode Go sent a malformed response (${code}); retrying once on a fresh route`
                    )
                  ).pipe(Stream.drain, Stream.concat(provider.stream(rerouted)))
                })
              )
            )
          )
        )
      )
    )
  )

/** Longest detail an error keeps from the protocol layer's message. */
const maxErrorDetailLength = 300

/**
 * What the protocol layer said, for the wrapped error's message: its own words (`OpenCode Go
 * returned 504`), or a provider's echoed one, with the API key and any bearer token redacted,
 * whitespace collapsed and the length capped. `undefined` when it adds nothing to the cause.
 */
const errorDetail = (message: string, cause: string, apiKey: string) => {
  const key = apiKey.trim()

  const detail = (key.length === 0 ? message : message.split(key).join('[redacted]'))
    .replace(/\bBearer\s+\S+/giu, 'Bearer [redacted]')
    .replace(/\s+/gu, ' ')
    .replace(/^OpenCode Go\s*/u, '')
    .trim()

  if (detail.length === 0 || detail === cause) return undefined

  return detail.length <= maxErrorDetailLength
    ? detail
    : `${detail.slice(0, maxErrorDetailLength - 1)}…`
}

export const makeOpenCodeGoProviderLayer = (
  config: OpenCodeGoProviderConfig
): Layer.Layer<LLMProvider, LLMError, HttpClient.HttpClient> =>
  decorateLLMProvider(provider => ({
    stream: request =>
      Stream.unwrap(
        requestWithSession(request, sessionHeaderOf(config.extraHeaders)).pipe(
          Effect.map(({ request, session }) => streamWithReroute(provider, request, session))
        )
      ).pipe(
        Stream.mapError(error =>
          Predicate.isTagged(error, 'LLMError') && error.provider !== undefined
            ? new LLMError({
                cause: error.cause,
                message: Option.match(
                  Option.fromUndefinedOr(
                    errorDetail(error.message, error.cause, Redacted.value(config.apiKey))
                  ),
                  {
                    onNone: () => `OpenCode Go ${error.cause}`,
                    onSome: detail => `OpenCode Go ${error.cause}: ${detail}`
                  }
                ),
                retryable: error.retryable,
                provider: error.provider,
                responseIssue: error.responseIssue
              })
            : error
        )
      )
  })).pipe(Layer.provide(makeOpenCodeGoProtocolLayer(config)))
