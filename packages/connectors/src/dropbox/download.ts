import { Clock, Effect, Predicate, Redacted } from 'effect'
import type { Scope } from 'effect'
import * as Schema from 'effect/Schema'
import { ConnectorBinaryHttpClient } from '../binary-http.ts'
import type { ConnectorBinaryHttpRequest, ConnectorBinaryHttpResponse } from '../binary-http.ts'
import type { CredentialResolver } from '../credential.ts'
import { connectorLinkExpiryMarginMs } from '../file-transfer.ts'
import type { ConnectorFileStream } from '../file-transfer.ts'
import { ConnectorHttpClient, ConnectorHttpRequest } from '../http.ts'
import type { ConnectorIntegration } from '../integration.ts'
import { checkedStream, safeHttpsUrl, withOpenedBinary } from '../transfer-internal.ts'
import {
  DropboxContentReadOAuthCredentialSlot,
  dropboxApiBaseUrl,
  dropboxAuthorizationHeaders,
  dropboxConnectorId,
  dropboxContentApiBaseUrl,
  resolveDropboxAccessToken
} from './shared.ts'

export const DropboxDownloadErrorCode = Schema.Literals([
  'invalid_input',
  'credential_failed',
  'transport_failed',
  'network_policy_rejected',
  'response_too_large',
  'unauthorized',
  'forbidden',
  'not_found',
  'rate_limited',
  'upstream_failed',
  'invalid_metadata',
  'not_a_file',
  'not_downloadable',
  'unexpected_redirect',
  'partial_content'
])

export type DropboxDownloadErrorCode = typeof DropboxDownloadErrorCode.Type

/** Safe boundary: deliberately contains no upstream message, URL, headers, body or cause. */
export class DropboxDownloadError extends Schema.TaggedError<DropboxDownloadError>()(
  'DropboxDownloadError',
  { code: DropboxDownloadErrorCode }
) {}

/**
 * A Dropbox `/path`, `id:` identifier/relative path, `rev:` revision, or `ns:` path; never a share
 * link.
 */
export interface DropboxDownloadInput {
  readonly path: string
}

/** Trusted host configuration, NEVER model/tool parameters. All limits are actual bytes. */
export interface DropboxDownloadBudget {
  readonly maxBytes: number
  readonly maxErrorBodyBytes: number
}

export class DropboxDownloadSource extends Schema.Class<DropboxDownloadSource>(
  'DropboxDownloadSource'
)({
  id: Schema.String,
  name: Schema.String,
  pathLower: Schema.optional(Schema.String),
  pathDisplay: Schema.optional(Schema.String),
  rev: Schema.String,
  size: Schema.Number,
  clientModified: Schema.String,
  serverModified: Schema.String,
  contentHash: Schema.optional(Schema.String)
}) {}

/** Host-only result, not an action output schema or model content. Bytes are never decoded. */
export interface DropboxDownloadResult {
  readonly bytes: Uint8Array
  readonly byteLength: number
  /** Metadata Dropbox returned alongside these bytes; the content hash is not verified here. */
  readonly source: DropboxDownloadSource
  readonly requested: DropboxDownloadInput
}

const fail = (code: DropboxDownloadErrorCode) => Effect.fail(new DropboxDownloadError({ code }))

// Dropbox path, id, rev, or namespace addressing. Control characters never belong in a header arg.
const DropboxPath = Schema.String.check(
  Schema.isPattern(
    /^(?:\/[^\u0000-\u001f\u007f]+|id:[^\u0000-\u001f\u007f\s/]+(?:\/[^\u0000-\u001f\u007f]+)?|rev:[0-9a-f]{9,}|ns:[0-9]+\/[^\u0000-\u001f\u007f]+)(?![\s\S])/u
  )
)

const Input = Schema.Struct({ path: DropboxPath })

const ByteLimit = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })
)

const Budget = Schema.Struct({ maxBytes: ByteLimit, maxErrorBodyBytes: ByteLimit })

const Metadata = Schema.Struct({
  '.tag': Schema.optional(Schema.Literal('file')),
  id: Schema.String.check(Schema.isNonEmpty()),
  name: Schema.String,
  path_lower: Schema.optional(Schema.NullOr(Schema.String)),
  path_display: Schema.optional(Schema.NullOr(Schema.String)),
  client_modified: Schema.String,
  server_modified: Schema.String,
  rev: Schema.String,
  size: ByteLimit,
  is_downloadable: Schema.optional(Schema.Boolean),
  content_hash: Schema.optional(Schema.String)
})

const ErrorBody = Schema.Struct({ error_summary: Schema.optional(Schema.String) })

const downloadUrl = `${dropboxContentApiBaseUrl}/files/download`

const temporaryLinkUrl = `${dropboxApiBaseUrl}/files/get_temporary_link`

// Dropbox-API-Arg must be HTTP-header-safe JSON: every non-ASCII code unit becomes \uXXXX.
const dropboxApiArgHeader = (path: string) =>
  JSON.stringify({ path }).replace(
    /[\u007f-\uffff]/g,
    character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`
  )

const singleHeader = (headers: Readonly<Record<string, string>>, name: string) => {
  const matches = Object.entries(headers).filter(([key]) => key.toLowerCase() === name)

  return matches.length === 1 ? matches[0]?.[1] : undefined
}

const statusCode = (status: number): DropboxDownloadErrorCode => {
  switch (status) {
    case 401:
      return 'unauthorized'
    case 403:
      return 'forbidden'
    case 404:
      return 'not_found'
    case 413:
      return 'response_too_large'
    case 429:
      return 'rate_limited'
    case 206:
      return 'partial_content'
    default:
      return status >= 300 && status < 400 ? 'unexpected_redirect' : 'upstream_failed'
  }
}

// Dropbox reports endpoint-specific failures as HTTP 409 with an error_summary; classify only.
const conflictCode = (summary: string | undefined): DropboxDownloadErrorCode => {
  if (summary === undefined) return 'upstream_failed'

  if (summary.includes('not_found')) return 'not_found'

  if (summary.includes('not_file')) return 'not_a_file'

  if (summary.includes('unsupported_file')) return 'not_downloadable'

  if (summary.includes('restricted_content')) return 'forbidden'

  if (summary.includes('malformed_path')) return 'invalid_input'

  // get_temporary_link only: an unverified account email, or a file Dropbox will not link.
  if (summary.includes('email_not_verified') || summary.includes('not_allowed')) return 'forbidden'

  return 'upstream_failed'
}

// Best-effort bounded error-body classification; the body itself is never exposed.
const errorSummaryText = (text: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(text).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(ErrorBody)),
    Effect.result,
    Effect.map(result =>
      Predicate.isTagged(result, 'Success') ? result.success.error_summary : undefined
    )
  )

const errorSummary = (bytes: Uint8Array) =>
  Effect.try({
    try: () => new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    catch: () => new DropboxDownloadError({ code: 'upstream_failed' })
  }).pipe(
    Effect.result,
    Effect.flatMap(text =>
      Predicate.isTagged(text, 'Success')
        ? errorSummaryText(text.success)
        : Effect.succeed(undefined)
    )
  )

const checkBody = (
  response: ConnectorBinaryHttpResponse,
  maxBytes: number,
  maxErrorBodyBytes: number
) => {
  const limit = response.status === 200 ? maxBytes : maxErrorBodyBytes

  if (response.bytes.byteLength > limit) return fail('response_too_large')

  if (
    response.status === 200 &&
    (!response.bodyComplete ||
      Object.keys(response.headers).some(name => name.toLowerCase() === 'content-range'))
  )
    return fail('partial_content')

  return Effect.void
}

/** Every non-200 content answer fails: 409 by its error summary, others by status. */
const failedAnswer = (response: { readonly status: number; readonly bytes: Uint8Array }) =>
  Effect.gen(function* () {
    if (response.status === 409)
      return yield* fail(conflictCode(yield* errorSummary(response.bytes)))

    return yield* fail(statusCode(response.status))
  })

const decodeInputs = (
  integration: ConnectorIntegration,
  input: DropboxDownloadInput,
  budget: DropboxDownloadBudget
) =>
  Effect.gen(function* () {
    const requested = yield* Schema.decodeUnknownEffect(Input)(input).pipe(
      Effect.mapError(() => new DropboxDownloadError({ code: 'invalid_input' }))
    )

    const limits = yield* Schema.decodeUnknownEffect(Budget)(budget).pipe(
      Effect.mapError(() => new DropboxDownloadError({ code: 'invalid_input' }))
    )

    if (integration.connectorId !== dropboxConnectorId) return yield* fail('invalid_input')

    return { requested, limits }
  })

const contentToken = (integration: ConnectorIntegration) =>
  resolveDropboxAccessToken(integration, DropboxContentReadOAuthCredentialSlot).pipe(
    Effect.mapError(() => new DropboxDownloadError({ code: 'credential_failed' }))
  )

const contentRequest = (
  token: string,
  path: string,
  limits: DropboxDownloadBudget
): ConnectorBinaryHttpRequest => ({
  method: 'GET',
  url: downloadUrl,
  headers: {
    ...dropboxAuthorizationHeaders(token),
    'dropbox-api-arg': dropboxApiArgHeader(path)
  },
  maxBytes: limits.maxBytes,
  maxErrorBodyBytes: limits.maxErrorBodyBytes,
  redirect: 'manual',
  credentials: 'omit'
})

/** Decode Dropbox's file metadata and check it names the requested file. */
const servedSource = (metadataJson: unknown, requested: DropboxDownloadInput) =>
  Effect.gen(function* () {
    const metadata = yield* Schema.decodeUnknownEffect(Metadata)(metadataJson).pipe(
      Effect.mapError(() => new DropboxDownloadError({ code: 'invalid_metadata' }))
    )

    if (
      (requested.path.startsWith('id:') &&
        !requested.path.includes('/') &&
        metadata.id !== requested.path) ||
      (requested.path.startsWith('rev:') && metadata.rev !== requested.path.slice('rev:'.length))
    )
      return yield* fail('invalid_metadata')

    if (metadata.is_downloadable === false) return yield* fail('not_downloadable')

    return DropboxDownloadSource.make({
      id: metadata.id,
      name: metadata.name,
      pathLower: metadata.path_lower ?? undefined,
      pathDisplay: metadata.path_display ?? undefined,
      rev: metadata.rev,
      size: metadata.size,
      clientModified: metadata.client_modified,
      serverModified: metadata.server_modified,
      contentHash: metadata.content_hash
    })
  })

// Dropbox returns the served file's metadata in a response header, not the body.
const headerSource = (headers: Readonly<Record<string, string>>, requested: DropboxDownloadInput) =>
  Effect.gen(function* () {
    const result = singleHeader(headers, 'dropbox-api-result')

    if (result === undefined) return yield* fail('invalid_metadata')

    const json = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(
      result
    ).pipe(Effect.mapError(() => new DropboxDownloadError({ code: 'invalid_metadata' })))

    return yield* servedSource(json, requested)
  })

/**
 * Download original file bytes using the current dropbox.oauth binding. Not registered in
 * DropboxConnector: a host must materialize and read the result with its own file pipeline.
 * The content endpoint is called once with GET; any redirect is rejected, never followed.
 */
export const downloadDropboxFile = (
  integration: ConnectorIntegration,
  input: DropboxDownloadInput,
  budget: DropboxDownloadBudget
): Effect.Effect<
  DropboxDownloadResult,
  DropboxDownloadError,
  ConnectorBinaryHttpClient | CredentialResolver
> =>
  Effect.gen(function* () {
    const { requested, limits } = yield* decodeInputs(integration, input, budget)
    const token = yield* contentToken(integration)
    const http = yield* ConnectorBinaryHttpClient

    const response = yield* http.request(contentRequest(token, requested.path, limits)).pipe(
      Effect.mapError(error => new DropboxDownloadError({ code: error.code })),
      Effect.tap(response => checkBody(response, limits.maxBytes, limits.maxErrorBodyBytes))
    )

    if (response.status !== 200) return yield* failedAnswer(response)

    const source = yield* headerSource(response.headers, requested)

    if (source.size !== response.bytes.byteLength) return yield* fail('partial_content')

    return {
      bytes: response.bytes,
      byteLength: response.bytes.byteLength,
      source,
      requested
    }
  })

/** Host-only streamed download. The body is readable only inside the scope that opened it. */
export interface DropboxDownloadStream extends ConnectorFileStream<DropboxDownloadError> {
  /** Dropbox's `size`: a body that completes is exactly this long. */
  readonly contentLength: number
  /** Metadata Dropbox returned alongside this body; the content hash is not verified here. */
  readonly source: DropboxDownloadSource
  readonly requested: DropboxDownloadInput
}

const bodyFailure = (code: DropboxDownloadErrorCode) => new DropboxDownloadError({ code })

/**
 * `downloadDropboxFile` without holding the file: the same single GET, checks and errors, but the
 * body streams through `ConnectorBinaryHttpClient.stream` (or one `request` chunk when the host
 * has no `stream`). Metadata, identity and `size` against `maxBytes` are checked before the body
 * is read; the body fails with `response_too_large` past `maxBytes` and with `partial_content`
 * when it does not end at exactly `size` bytes. Closing the scope closes the connection.
 */
export const streamDropboxFile = (
  integration: ConnectorIntegration,
  input: DropboxDownloadInput,
  budget: DropboxDownloadBudget
): Effect.Effect<
  DropboxDownloadStream,
  DropboxDownloadError,
  ConnectorBinaryHttpClient | CredentialResolver | Scope.Scope
> =>
  Effect.gen(function* () {
    const { requested, limits } = yield* decodeInputs(integration, input, budget)
    const token = yield* contentToken(integration)
    const http = yield* ConnectorBinaryHttpClient

    return yield* withOpenedBinary(
      http,
      contentRequest(token, requested.path, limits),
      bodyFailure,
      opened =>
        Predicate.isTagged(opened, 'Bytes')
          ? failedAnswer(opened)
          : Effect.gen(function* () {
              const source = yield* headerSource(opened.headers, requested)
              const sized = yield* checkedStream(opened, source.size, bodyFailure)

              const stream: DropboxDownloadStream = {
                body: sized.body,
                contentLength: source.size,
                source,
                requested
              }

              return stream
            })
    )
  })

/** Dropbox documents that a temporary link expires four hours after it is issued. */
export const dropboxTemporaryLinkLifetimeMs = 4 * 60 * 60 * 1000

/** A provider-issued, pre-authorized download link. Host-only; never model content. */
export interface DropboxTemporaryLink {
  /**
   * GET this URL, with no `Authorization` header, for the file's content. It is a secret: anyone
   * holding it reads the file until it expires. Redacted so logs and `JSON.stringify` never print
   * it; `Redacted.value` reveals it to the component the host lets fetch the file.
   */
  readonly url: Redacted.Redacted<string>
  /**
   * Epoch ms, conservative: the time the request was sent plus `dropboxTemporaryLinkLifetimeMs`
   * minus `connectorLinkExpiryMarginMs`, so always before Dropbox's documented expiry. The link may
   * stop working sooner (for example when the file is deleted or access is revoked).
   */
  readonly expiresAt: number
  /**
   * Metadata Dropbox returned with the link; the content hash is not verified here. `source.rev`
   * is the file revision a host reuse cache can key on.
   */
  readonly source: DropboxDownloadSource
  readonly requested: DropboxDownloadInput
}

const TemporaryLinkAnswer = Schema.Struct({ metadata: Schema.Unknown, link: Schema.String })

/**
 * Ask Dropbox for a temporary link to one file's content (`POST /2/files/get_temporary_link`),
 * so another component can fetch the file without the host downloading it or holding a token.
 * Same `files.content.read` slot, path rules, identity checks and 409 classification as
 * `downloadDropboxFile`. The link passes only a public-HTTPS syntax screen: whoever fetches it
 * must enforce the binary port's network policy (public DNS/IP on every hop, TLS, no ambient
 * credentials) and must never log it. Not registered in DropboxConnector.
 */
export const getDropboxTemporaryLink = (
  integration: ConnectorIntegration,
  input: DropboxDownloadInput
): Effect.Effect<
  DropboxTemporaryLink,
  DropboxDownloadError,
  ConnectorHttpClient | CredentialResolver
> =>
  Effect.gen(function* () {
    const requested = yield* Schema.decodeUnknownEffect(Input)(input).pipe(
      Effect.mapError(() => new DropboxDownloadError({ code: 'invalid_input' }))
    )

    if (integration.connectorId !== dropboxConnectorId) return yield* fail('invalid_input')

    const token = yield* contentToken(integration)
    const http = yield* ConnectorHttpClient
    const sentAt = yield* Clock.currentTimeMillis

    const response = yield* http
      .request(
        ConnectorHttpRequest.make({
          method: 'POST',
          url: temporaryLinkUrl,
          headers: {
            ...dropboxAuthorizationHeaders(token),
            'content-type': 'application/json'
          },
          body: JSON.stringify({ path: requested.path }),
          redirect: 'manual',
          credentials: 'omit'
        })
      )
      .pipe(Effect.mapError(() => new DropboxDownloadError({ code: 'transport_failed' })))

    if (response.status === 409)
      return yield* fail(conflictCode(yield* errorSummaryText(response.body)))

    if (response.status !== 200) return yield* fail(statusCode(response.status))

    const answer = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(TemporaryLinkAnswer))(
      response.body
    ).pipe(Effect.mapError(() => new DropboxDownloadError({ code: 'invalid_metadata' })))

    const source = yield* servedSource(answer.metadata, requested)

    yield* safeHttpsUrl(answer.link).pipe(
      Effect.mapError(() => new DropboxDownloadError({ code: 'network_policy_rejected' }))
    )

    return {
      url: Redacted.make(answer.link),
      expiresAt: sentAt + dropboxTemporaryLinkLifetimeMs - connectorLinkExpiryMarginMs,
      source,
      requested
    }
  })
