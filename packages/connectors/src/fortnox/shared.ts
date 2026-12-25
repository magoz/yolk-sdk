import { Effect, Predicate, Result } from 'effect'
import * as Schema from 'effect/Schema'
import { resolveCredential } from '../credential.ts'
import type { CredentialSlot } from '../credential.ts'
import { ConnectorError } from '../error.ts'
import { ConnectorHttpClient, ConnectorHttpRequest, decodeJsonResponse } from '../http.ts'
import type { ConnectorHttpResponse } from '../http.ts'
import type { ConnectorIntegration } from '../integration.ts'
import { ActionResult } from '../result.ts'
import { FortnoxPagination } from './schemas.ts'

export const fortnoxApiBaseUrl = 'https://api.fortnox.se/3'

export const FortnoxMetaInformation = Schema.Struct({
  '@CurrentPage': Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  '@TotalPages': Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  '@TotalResources': Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
})

type FortnoxPaginationFields = {
  readonly currentPage: number
  readonly totalPages: number
  readonly totalResources: number
  nextPage?: number
}

export const paginationFromApi = (meta: typeof FortnoxMetaInformation.Type) =>
  FortnoxPagination.make(
    (() => {
      const fields: FortnoxPaginationFields = {
        currentPage: meta['@CurrentPage'],
        totalPages: meta['@TotalPages'],
        totalResources: meta['@TotalResources']
      }

      if (meta['@CurrentPage'] < meta['@TotalPages']) {
        fields.nextPage = meta['@CurrentPage'] + 1
      }

      return fields
    })()
  )

export const listPath = (
  resource: string,
  input: {
    readonly page?: number | undefined
    readonly limit?: number | undefined
    readonly lastModified?: string | undefined
    readonly search?: { readonly field: string; readonly value: string } | undefined
    readonly filter?: string | undefined
    readonly fromDate?: string | undefined
    readonly toDate?: string | undefined
  },
  // Resource-specific query parameters (already Fortnox-spelled keys); undefined values are
  // omitted.
  extra: Readonly<Record<string, string | undefined>> = {}
) => {
  const query = new URLSearchParams()

  if (input.page !== undefined) query.set('page', String(input.page))

  if (input.limit !== undefined) query.set('limit', String(input.limit))

  if (input.lastModified !== undefined) query.set('lastmodified', input.lastModified)

  if (input.search !== undefined) query.set(input.search.field, input.search.value)

  if (input.filter !== undefined) query.set('filter', input.filter)

  if (input.fromDate !== undefined) query.set('fromdate', input.fromDate)

  if (input.toDate !== undefined) query.set('todate', input.toDate)

  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined) query.set(key, value)
  }

  const suffix = query.toString()

  return suffix === '' ? resource : `${resource}?${suffix}`
}

// The Fortnox OpenAPI documents no MetaInformation and no paging parameters for some lists (labels,
// predefined accounts, voucher file connections) while the archived docs examples carry it. Accept
// an absent MetaInformation, but reject a response announcing more pages instead of truncating.
export const singlePage = Schema.makeFilter<{
  readonly MetaInformation?: typeof FortnoxMetaInformation.Type | undefined
}>(value =>
  value.MetaInformation !== undefined && value.MetaInformation['@TotalPages'] > 1
    ? {
        path: ['MetaInformation', '@TotalPages'],
        issue: 'Fortnox announced more than one page for an unpaginated list'
      }
    : undefined
)

const ErrorEnvelope = Schema.Struct({
  ErrorInformation: Schema.Struct({
    // The responses guide uses lowercase; the OpenAPI schema uses PascalCase.
    code: Schema.optional(Schema.Union([Schema.Int, Schema.String])),
    message: Schema.optional(Schema.String),
    Code: Schema.optional(Schema.Union([Schema.Int, Schema.String])),
    Message: Schema.optional(Schema.String)
  })
})

const failureCode = (status: number) => {
  switch (status) {
    case 401:
      return 'fortnox_unauthorized'
    case 403:
      return 'fortnox_forbidden'
    case 404:
      return 'fortnox_not_found'
    case 429:
      return 'fortnox_rate_limited'
    default:
      return 'fortnox_request_failed'
  }
}

type FortnoxProviderFailureFields = {
  readonly code: string
  readonly message: string
  readonly status: number
  retryAfterMs?: number
  underlying?: { readonly providerCode: number | string }
}

/**
 * The `ActionResult` failure for a non-2xx Fortnox answer (status code plus `ErrorInformation`).
 */
export const providerFailure = (response: ConnectorHttpResponse) =>
  Effect.gen(function* () {
    const parsed = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(
      response.body
    ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(ErrorEnvelope)), Effect.result)

    const detail = Result.isSuccess(parsed) ? parsed.success.ErrorInformation : undefined
    const message = detail?.message ?? detail?.Message
    const providerCode = detail?.code ?? detail?.Code

    const retryAfter = Object.entries(response.headers).find(
      ([key]) => key.toLowerCase() === 'retry-after'
    )?.[1]

    // Delta-seconds only. Hosts own HTTP-date handling, scheduling, and retry policy.
    const seconds =
      retryAfter !== undefined && /^\d+$/.test(retryAfter) ? Number(retryAfter) : undefined

    const retryAfterMs =
      seconds !== undefined && Number.isSafeInteger(seconds * 1000) ? seconds * 1000 : undefined

    return ActionResult.failure(
      (() => {
        const fields: FortnoxProviderFailureFields = {
          code: failureCode(response.status),
          message: message?.trim() ? message : `Fortnox request failed (HTTP ${response.status})`,
          status: response.status
        }

        if (retryAfterMs !== undefined) {
          fields.retryAfterMs = retryAfterMs
        }

        if (providerCode !== undefined) {
          fields.underlying = { providerCode }
        }

        return fields
      })()
    )
  })

export const resolveFortnoxAccessToken = (
  integration: ConnectorIntegration,
  slot: CredentialSlot
) =>
  Effect.gen(function* () {
    const credential = yield* resolveCredential(integration, slot)

    if (
      !Predicate.isTagged(credential, 'OAuthCredential') ||
      credential.provider !== 'fortnox' ||
      !/^[\x21-\x7e]+$/.test(credential.accessToken)
    ) {
      return yield* Effect.fail(
        new ConnectorError({
          cause: 'credential_invalid',
          message: 'Fortnox requires a Fortnox OAuth credential with a non-empty access token',
          connectorId: integration.connectorId,
          slotId: slot.id
        })
      )
    }

    return credential.accessToken
  })

/**
 * Optional per-request transport flags, forwarded to the host `ConnectorHttpClient` unchanged.
 * Connector actions send neither.
 */
export type FortnoxTransportOptions = {
  /** Ask the host not to follow redirects, so a 3xx reaches the caller. */
  readonly redirect?: 'manual'
  /** Ask the host to omit cookie jars and ambient credentials. */
  readonly credentials?: 'omit'
}

type FortnoxMethod = 'GET' | 'POST' | 'PUT' | 'DELETE'

type FortnoxRequestFields = {
  readonly method: FortnoxMethod
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
  readonly body: string | undefined
  redirect?: 'manual'
  credentials?: 'omit'
}

const requestFortnox = (
  integration: ConnectorIntegration,
  slot: CredentialSlot,
  method: FortnoxMethod,
  path: string,
  body?: unknown,
  transport: FortnoxTransportOptions = {}
) =>
  Effect.gen(function* () {
    const token = yield* resolveFortnoxAccessToken(integration, slot)
    const http = yield* ConnectorHttpClient

    const fields: FortnoxRequestFields = {
      method,
      url: `${fortnoxApiBaseUrl}/${path}`,
      headers:
        body === undefined
          ? { authorization: `Bearer ${token}`, accept: 'application/json' }
          : {
              authorization: `Bearer ${token}`,
              accept: 'application/json',
              'content-type': 'application/json'
            },
      body: body === undefined ? undefined : JSON.stringify(body)
    }

    // Only set when asked for, so connector action requests carry neither key.
    if (transport.redirect !== undefined) {
      fields.redirect = transport.redirect
    }

    if (transport.credentials !== undefined) {
      fields.credentials = transport.credentials
    }

    return yield* http.request(ConnectorHttpRequest.make(fields))
  })

/**
 * The raw response to an authenticated Fortnox GET (same credential rules and headers as every
 * connector request), without status mapping or decoding. For conformance cases that must inspect
 * a request the connector deliberately has no action for. `transport` optionally asks the host for
 * manual redirects and no ambient credentials.
 */
export const getFortnoxResponse = (
  integration: ConnectorIntegration,
  slot: CredentialSlot,
  path: string,
  transport: FortnoxTransportOptions = {}
) => requestFortnox(integration, slot, 'GET', path, undefined, transport)

export const readFortnox = <A, B>(
  integration: ConnectorIntegration,
  slot: CredentialSlot,
  path: string,
  schema: Schema.Schema<A> & { readonly DecodingServices: never },
  map: (value: A) => B
) =>
  Effect.gen(function* () {
    const response = yield* requestFortnox(integration, slot, 'GET', path)

    if (response.status < 200 || response.status >= 300) return yield* providerFailure(response)
    const decoded = yield* decodeJsonResponse(schema, response)

    return ActionResult.success(map(decoded))
  })

/** `body: undefined` sends no body (Fortnox PUT actions such as `bookkeep` or `cancel`). */
export const writeFortnox = <A, B>(
  integration: ConnectorIntegration,
  slot: CredentialSlot,
  method: 'POST' | 'PUT',
  path: string,
  body: unknown,
  schema: Schema.Schema<A> & { readonly DecodingServices: never },
  map: (value: A) => B
) =>
  Effect.gen(function* () {
    const response = yield* requestFortnox(integration, slot, method, path, body)

    if (response.status < 200 || response.status >= 300) return yield* providerFailure(response)
    const decoded = yield* decodeJsonResponse(schema, response)

    return ActionResult.success(map(decoded))
  })

/**
 * DELETE a Fortnox resource. Fortnox answers deletes with an empty body (204 or 200), so a 2xx is
 * success without JSON decoding and the action returns the caller-built `output`.
 */
export const deleteFortnox = <B>(
  integration: ConnectorIntegration,
  slot: CredentialSlot,
  path: string,
  output: B
) =>
  Effect.gen(function* () {
    const response = yield* requestFortnox(integration, slot, 'DELETE', path)

    if (response.status < 200 || response.status >= 300) return yield* providerFailure(response)

    return ActionResult.success(output)
  })
