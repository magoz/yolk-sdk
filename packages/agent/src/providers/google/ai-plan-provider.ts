import { Effect, Layer, Option, Predicate, Stream } from 'effect'
import { Base64 } from 'effect/encoding'
import * as Schema from 'effect/Schema'
import { HttpClient, HttpClientRequest } from 'effect/http'
import { LLMError, LLMProvider } from '@yolk-sdk/agent/loop'
import type { OAuthAccessToken } from '@yolk-sdk/agent/oauth'
import {
  InlineBase64AttachmentSource,
  resolveMessagesAttachmentSources,
  type AttachmentContentPart,
  type AttachmentSource,
  type ProviderErrorInfo
} from '@yolk-sdk/agent/protocol'
import { classifyProviderFailure, parseRetryAfter, providerErrorInfo } from '../provider-error.ts'
import { googleAiPlanInteractionsUrl, googleAiPlanProviderId } from './ai-plan.ts'
import {
  googleInteractionsReasoningProvider,
  streamGoogleInteractions,
  toGoogleInteractionsRequestBody,
  type GoogleInteractionsHttpFailure,
  type GoogleInteractionsThinkingSummaries
} from './interactions-internal.ts'

export const googleAiPlanErrorProviderId = 'google_ai_plan'

/**
 * The `AssistantReasoningReplay.provider` of the reasoning this provider replays (signed thoughts
 * and function call signatures): hosts that rewrite history per request leave those parts as they
 * are.
 */
export const googleAiPlanReasoningReplayProvider = googleInteractionsReasoningProvider

/** Google's inline data limit for one request part. */
export const googleAiPlanMaxAttachmentBytes = 20 * 1024 * 1024

const providerName = 'Google AI plan'

export type GoogleAiPlanProviderConfig = {
  readonly token: OAuthAccessToken
  /** Host-owned output limit (thoughts included). */
  readonly maxOutputTokens: number
  /**
   * The `User-Agent` Google attributes the traffic by (`googleAiPlanUserAgent`). Host-owned: use
   * the plan only as Google's terms permit.
   */
  readonly userAgent: string
  /** Defaults to `auto`, so thinking shows at Google's default level too. */
  readonly thinkingSummaries?: GoogleInteractionsThinkingSummaries
  /** Override only with a trusted proxy: this URL receives the OAuth bearer. */
  readonly interactionsUrl?: string
  readonly extraHeaders?: Readonly<Record<string, string>>
  /**
   * Gemini takes attachments inline, so a `Url` image, document or audio source is fetched with
   * the host's `HttpClient` (no credentials sent) and inlined, at most this many bytes each
   * (default `googleAiPlanMaxAttachmentBytes`). Hosts authorize the URLs they put in requests.
   */
  readonly maxAttachmentBytes?: number
}

/**
 * Plan-specific failure codes (`ProviderErrorInfo.providerCode`) for host copy:
 * `plan_allowance_exhausted` (the monthly allowance, `quotaResetsAtMs` when Google says when it
 * resets), `plan_not_eligible` (no eligible plan on the account), `model_unavailable` (a model
 * or feature the plan doesn't include) and `region_unavailable`.
 */
export type GoogleAiPlanFailureCode =
  | 'plan_allowance_exhausted'
  | 'plan_not_eligible'
  | 'model_unavailable'
  | 'region_unavailable'

const QuotaViolation = Schema.Struct({
  quotaId: Schema.optional(Schema.String),
  quotaValue: Schema.optional(Schema.Union([Schema.String, Schema.Number]))
})

const ErrorDetail = Schema.Struct({
  '@type': Schema.optional(Schema.String),
  retryDelay: Schema.optional(Schema.String),
  violations: Schema.optional(Schema.Array(QuotaViolation))
})

const ErrorEnvelope = Schema.Struct({
  error: Schema.Struct({
    message: Schema.optional(Schema.String),
    status: Schema.optional(Schema.String),
    details: Schema.optional(Schema.Array(ErrorDetail))
  })
})

const decodeErrorEnvelope = Schema.decodeUnknownOption(Schema.fromJsonString(ErrorEnvelope))

/** Google's reset delay: `RetryInfo` ("19104s") or the message ("Please retry in 5h18m24s"). */
const retryInSeconds = (text: string) => {
  const match = /^((?:\d+(?:\.\d+)?[hms])+)$|retry in ((?:\d+(?:\.\d+)?[hms])+)/i.exec(text.trim())
  const value = match?.[1] ?? match?.[2]

  if (value === undefined) return 0

  const unitSeconds = (unit: string | undefined) => {
    switch (unit?.toLowerCase()) {
      case 'h':
        return 3600
      case 'm':
        return 60
      default:
        return 1
    }
  }

  return [...value.matchAll(/(\d+(?:\.\d+)?)([hms])/gi)].reduce(
    (sum, part) => sum + Number(part[1]) * unitSeconds(part[2]),
    0
  )
}

const headerValue = (headers: GoogleInteractionsHttpFailure['headers'], name: string) =>
  Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1]

const planFailure = (
  failure: GoogleInteractionsHttpFailure,
  kind: ProviderErrorInfo['kind'],
  providerCode: GoogleAiPlanFailureCode,
  quotaResetsAtMs: number | undefined = undefined
) =>
  providerErrorInfo({
    provider: googleAiPlanErrorProviderId,
    kind,
    status: failure.status,
    providerCode,
    quotaResetsAtMs
  })

/** Resets a month or more away are fine; more than a year ahead is noise. */
const maxResetMs = 366 * 24 * 60 * 60 * 1000

/**
 * Google's plan signals, from its partner guide. A 429 is one of three: a model or feature the plan
 * doesn't include (zero quota, or an upgrade request without a retry time), the monthly allowance
 * (its message, a non-minute quota, or a reset 5+ minutes away; a shorter default `Retry-After`
 * may come with it) or a per-minute burst, which the loop retries after Google's delay (15 seconds
 * when Google gives none). 402 and 403 mean no eligible plan, unless the body names a scope,
 * disabled API or client problem. A 400 may name an unavailable model or region.
 */
export const classifyGoogleAiPlanFailure = (
  failure: GoogleInteractionsHttpFailure
): ProviderErrorInfo => {
  const error = Option.getOrUndefined(decodeErrorEnvelope(failure.body))?.error
  const message = error?.message ?? ''
  const details = error?.details ?? []

  const violations = details.flatMap(detail =>
    detail['@type']?.endsWith('google.rpc.QuotaFailure') === true ? (detail.violations ?? []) : []
  )

  const retryAfterMs = parseRetryAfter(headerValue(failure.headers, 'retry-after'), failure.nowMs)

  const retryDelay = details.find(
    detail => detail['@type']?.endsWith('google.rpc.RetryInfo') === true
  )?.retryDelay

  const waitSeconds =
    (retryAfterMs ?? 0) / 1000 || retryInSeconds(retryDelay ?? '') || retryInSeconds(message)

  if (failure.status === 429) {
    const allowanceQuota = (id: string | undefined) =>
      id !== undefined && /Month|Per30Days|Week|PerDay/.test(id)

    const allowance = /reached (?:your monthly|today's) .*?(?:allowance|limit)/i.test(message)

    const sanitized =
      /rate limit exceeded(?: for model \S+)? \((?:limit: (\d+) )?(?:tokens|requests|usage|allowance) per (?:month|day)\)/i.exec(
        message
      )

    const violation = violations.find(item => allowanceQuota(item.quotaId)) ?? violations[0]

    const upgradeOnly =
      /please upgrade your tier/i.test(message) &&
      !/please retry in/i.test(message) &&
      waitSeconds <= 0

    if (
      sanitized?.[1] === '0' ||
      (!allowance && (String(violation?.quotaValue) === '0' || upgradeOnly))
    ) {
      return planFailure(failure, 'auth', 'model_unavailable')
    }

    if (
      !allowance &&
      sanitized === null &&
      !allowanceQuota(violation?.quotaId) &&
      waitSeconds < 300
    ) {
      return providerErrorInfo({
        provider: googleAiPlanErrorProviderId,
        kind: 'rate_limit',
        status: failure.status,
        retryAfterMs: Math.ceil((waitSeconds || 15) * 1000)
      })
    }

    const resetMs = waitSeconds >= 300 ? Math.ceil(waitSeconds * 1000) : undefined

    return planFailure(
      failure,
      'rate_limit',
      'plan_allowance_exhausted',
      resetMs === undefined || resetMs > maxResetMs ? undefined : failure.nowMs + resetMs
    )
  }

  if (failure.status === 400) {
    if (
      /not supported for per-user quota|(?:isn't|aren't) supported for this request/i.test(message)
    ) {
      return planFailure(failure, 'auth', 'model_unavailable')
    }

    if (/location is not supported|not available in your current location/i.test(message)) {
      return planFailure(failure, 'auth', 'region_unavailable')
    }
  }

  if (
    (failure.status === 402 || failure.status === 403) &&
    !/scope|SERVICE_DISABLED|serviceusage|oauth client is not authorized/i.test(failure.body)
  ) {
    return planFailure(failure, 'auth', 'plan_not_eligible')
  }

  return classifyProviderFailure({
    provider: googleAiPlanErrorProviderId,
    status: failure.status,
    headers: failure.headers,
    body: failure.body,
    echoedValues: [failure.model],
    nowMs: failure.nowMs
  })
}

const attachmentError = (message: string, retryable: boolean) =>
  new LLMError({
    cause: retryable ? 'provider_error' : 'validation_error',
    message,
    retryable,
    provider: retryable
      ? providerErrorInfo({ provider: googleAiPlanErrorProviderId, kind: 'network' })
      : undefined
  })

class AttachmentTooLarge extends Schema.TaggedError<AttachmentTooLarge>()(
  'AttachmentTooLarge',
  {}
) {}

/** A `Url` source's bytes, inline; every other source as it is. */
const inlineUrlSource =
  (client: HttpClient.HttpClient, maxBytes: number) =>
  (part: AttachmentContentPart): Effect.Effect<AttachmentSource, LLMError> => {
    const source = part.source

    if (!Predicate.isTagged(source, 'Url')) return Effect.succeed(source)

    return Effect.gen(function* () {
      const response = yield* client
        .execute(HttpClientRequest.get(source.url))
        .pipe(
          Effect.mapError(() =>
            attachmentError(`${providerName} could not fetch an attachment`, true)
          )
        )

      if (response.status < 200 || response.status >= 300) {
        return yield* Effect.fail(
          attachmentError(
            `${providerName} could not fetch an attachment (HTTP ${response.status})`,
            response.status >= 500
          )
        )
      }

      const chunks = yield* response.stream.pipe(
        Stream.mapError(() =>
          attachmentError(`${providerName} could not read an attachment`, true)
        ),
        Stream.runFoldEffect(
          () => ({ size: 0, chunks: new Array<Uint8Array>() }),
          (read, chunk) =>
            read.size + chunk.length > maxBytes
              ? Effect.fail(new AttachmentTooLarge())
              : Effect.succeed({ size: read.size + chunk.length, chunks: [...read.chunks, chunk] })
        ),
        Effect.catchTag('AttachmentTooLarge', () =>
          Effect.fail(
            attachmentError(
              `${providerName} attachment ${part.mimeType} is larger than ${maxBytes} bytes`,
              false
            )
          )
        )
      )

      const bytes = new Uint8Array(chunks.size)
      let offset = 0

      for (const chunk of chunks.chunks) {
        bytes.set(chunk, offset)
        offset += chunk.length
      }

      return InlineBase64AttachmentSource.make({ data: Base64.encode(bytes) })
    })
  }

const validationError = (message: string) =>
  new LLMError({ cause: 'validation_error', message, retryable: false })

/**
 * Gemini on the signed-in user's Google AI plan: the Interactions API on Google's per-user quota
 * endpoint, with the OAuth access token as a bearer. Hosts own the model ids, credential refresh
 * (`refreshGoogleAiPlanToken`) and HTTP transport.
 */
export const makeGoogleAiPlanProviderLayer = (
  config: GoogleAiPlanProviderConfig
): Layer.Layer<LLMProvider, LLMError, HttpClient.HttpClient> =>
  Layer.effect(
    LLMProvider,
    Effect.gen(function* () {
      if (config.token.provider !== googleAiPlanProviderId) {
        return yield* Effect.fail(
          validationError(`${providerName} needs a ${googleAiPlanProviderId} token`)
        )
      }

      if (config.userAgent.trim().length === 0) {
        return yield* Effect.fail(validationError(`${providerName} userAgent must not be empty`))
      }

      const context = yield* Effect.context<HttpClient.HttpClient>()
      const client = yield* HttpClient.HttpClient
      const maxBytes = config.maxAttachmentBytes ?? googleAiPlanMaxAttachmentBytes

      const transport = {
        providerId: googleAiPlanErrorProviderId,
        providerName,
        url: config.interactionsUrl ?? googleAiPlanInteractionsUrl,
        extraHeaders: config.extraHeaders,
        headers: {
          authorization: `Bearer ${config.token.accessToken}`,
          'user-agent': config.userAgent
        },
        classifyHttpFailure: classifyGoogleAiPlanFailure
      }

      return LLMProvider.of({
        stream: request =>
          Stream.unwrap(
            resolveMessagesAttachmentSources(
              request.messages,
              inlineUrlSource(client, maxBytes)
            ).pipe(
              Effect.flatMap(messages =>
                toGoogleInteractionsRequestBody(
                  { ...request, messages },
                  {
                    providerName,
                    maxOutputTokens: config.maxOutputTokens,
                    thinkingSummaries: config.thinkingSummaries ?? 'auto'
                  }
                )
              ),
              Effect.map(body => streamGoogleInteractions(transport, body))
            )
          ).pipe(Stream.provideContext(context))
      })
    })
  )
