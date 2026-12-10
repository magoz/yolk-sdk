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
import {
  classifyProviderFailure,
  providerErrorInfo,
  providerFailureRetryable,
  retryAfterMsFromHeaders
} from '../provider-error.ts'
import { googleAiPlanInteractionsUrl, googleAiPlanProviderId } from './ai-plan.ts'
import {
  googleInteractionsReasoningProvider,
  googleInteractionsTakesDocument,
  streamGoogleInteractions,
  toGoogleInteractionsRequestBody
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
  readonly thinkingSummaries?: GoogleAiPlanThinkingSummaries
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

/** Gemini's thought summaries: `auto` shows them, `none` hides them. */
export type GoogleAiPlanThinkingSummaries = 'auto' | 'none'

/** A non-2xx answer from the Interactions endpoint, as `classifyGoogleAiPlanFailure` reads it. */
export type GoogleAiPlanHttpFailure = {
  readonly status: number
  readonly headers: Readonly<Record<string, string>>
  readonly body: string
  /** The requested model id: an echo of it in the error text never decides the kind. */
  readonly model: string
  readonly nowMs: number
}

/**
 * Plan-specific failure codes (`ProviderErrorInfo.providerCode`) for host copy:
 * `plan_allowance_exhausted` (the monthly allowance: `rate_limit`, never retried, with Google's
 * structured delay as `retryAfterMs` when 5+ minutes, which a pool reads as a cooldown), and the
 * non-retryable `plan_not_eligible` (no eligible plan on the account: `auth`), `model_unavailable`
 * (a model or feature the plan doesn't include) and `region_unavailable` (both `unknown`, so an
 * account pool does not cool the account down for one model).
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

// Google sends `{ error: { message, details } }`, and some front ends `{ error: "…" }`.
const ErrorEnvelope = Schema.Struct({
  error: Schema.Union([
    Schema.String,
    Schema.Struct({
      message: Schema.optional(Schema.String),
      details: Schema.optional(Schema.Array(ErrorDetail))
    })
  ])
})

const decodeErrorEnvelope = Schema.decodeUnknownOption(Schema.fromJsonString(ErrorEnvelope))

/** Google's delay: `RetryInfo` ("19104s") or the message ("Please retry in 5h18m24s"). */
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

const planFailure = (
  failure: GoogleAiPlanHttpFailure,
  kind: ProviderErrorInfo['kind'],
  providerCode: GoogleAiPlanFailureCode,
  retryAfterMs: number | undefined = undefined
) =>
  providerErrorInfo({
    provider: googleAiPlanErrorProviderId,
    kind,
    status: failure.status,
    providerCode,
    retryAfterMs
  })

/**
 * Google's plan signals, from its partner guide. A 429 is one of three: a model or feature the plan
 * doesn't include (zero quota, or an upgrade request without a retry time), the monthly allowance
 * (its message, a non-minute quota, or a delay of 5+ minutes; a shorter default `Retry-After` may
 * come with it) or a per-minute burst, which the loop retries after Google's delay (15 seconds when
 * Google gives none). A 402 or 403 in Google's error envelope means no eligible plan, unless the
 * body names a scope, disabled API or client problem. A 400 may name an unavailable model or
 * region. No failure carries `quotaResetsAtMs` (`quota-reset-internal.ts` owns that signal); only
 * the allowance carries Google's longest structured delay as `retryAfterMs`.
 */
export const classifyGoogleAiPlanFailure = (
  failure: GoogleAiPlanHttpFailure
): ProviderErrorInfo => {
  const error = Option.getOrUndefined(decodeErrorEnvelope(failure.body))?.error
  const message = Predicate.isString(error) ? error : (error?.message ?? '')
  const details = Predicate.isString(error) ? [] : (error?.details ?? [])

  const violations = details.flatMap(detail =>
    detail['@type']?.endsWith('google.rpc.QuotaFailure') === true ? (detail.violations ?? []) : []
  )

  const retryAfterMs = retryAfterMsFromHeaders(failure.headers, failure.nowMs)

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
      return planFailure(failure, 'unknown', 'model_unavailable')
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

    // Google's longest structured delay (never the message's) rides along, so a pool past its
    // quota floor cools the account down; the loop still never retries. A short default
    // `Retry-After` beside a long `RetryInfo` must not hide the long one.
    const structuredWaitSeconds = Math.max(
      (retryAfterMs ?? 0) / 1000,
      retryInSeconds(retryDelay ?? '')
    )

    return planFailure(
      failure,
      'rate_limit',
      'plan_allowance_exhausted',
      structuredWaitSeconds >= 300 ? Math.ceil(structuredWaitSeconds * 1000) : undefined
    )
  }

  if (failure.status === 400) {
    if (
      /not supported for per-user quota|(?:isn't|aren't) supported for this request/i.test(message)
    ) {
      return planFailure(failure, 'unknown', 'model_unavailable')
    }

    if (/location is not supported|not available in your current location/i.test(message)) {
      return planFailure(failure, 'unknown', 'region_unavailable')
    }
  }

  // Only Google's own envelope says so: a proxy's page is no plan signal.
  if (
    (failure.status === 402 || failure.status === 403) &&
    error !== undefined &&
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

/** The monthly allowance stays exhausted until it resets: retrying the same account only bills. */
const retryableGoogleAiPlanFailure = (info: ProviderErrorInfo) =>
  info.providerCode !== 'plan_allowance_exhausted' && providerFailureRetryable(info.kind)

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

    // A document Gemini cannot take is refused by the lowering; fetching it would waste the read.
    if (
      !Predicate.isTagged(source, 'Url') ||
      (Predicate.isTagged(part, 'Document') && !googleInteractionsTakesDocument(part.mimeType))
    ) {
      return Effect.succeed(source)
    }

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
        // The fold owns its array: appending keeps a fragmented body linear.
        Stream.runFoldEffect(
          () => ({ size: 0, chunks: new Array<Uint8Array>() }),
          (read, chunk) => {
            if (read.size + chunk.length > maxBytes) return Effect.fail(new AttachmentTooLarge())

            read.chunks.push(chunk)

            return Effect.succeed({ size: read.size + chunk.length, chunks: read.chunks })
          }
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
        classifyHttpFailure: classifyGoogleAiPlanFailure,
        retryable: retryableGoogleAiPlanFailure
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
