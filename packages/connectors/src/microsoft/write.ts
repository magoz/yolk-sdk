import { Effect, Option, Stream } from 'effect'
import * as Schema from 'effect/Schema'
import type { ConnectorBinaryHttpError, ConnectorBinaryHttpResponse } from '../binary-http.ts'
import { ConnectorBinaryWriteHttpClient } from '../binary-write-http.ts'
import type { ConnectorBinaryUploadSessionRequest } from '../binary-write-http.ts'
import type { ConnectorIntegration } from '../integration.ts'
import { ConnectorFileTransferError } from '../file-transfer.ts'
import type { ConnectorFileTransferBudget, ConnectorUploadContent } from '../file-transfer.ts'
import { ConnectorHttpClient } from '../http.ts'
import {
  ByteLimit,
  bytesUploadParts,
  OpaqueId,
  SafeText,
  checkResponse,
  credentialFailure,
  decodeInput,
  decodeMetadata,
  exactUploadBody,
  failTransfer,
  fixedUploadParts,
  headerSafeJson,
  safeHttpsUrl,
  safeToken,
  uploadSize,
  validateTransfer,
  validateUploadSize,
  writeContent
} from '../transfer-internal.ts'
import { oneDriveWriteSlot } from './drive.ts'
import { expectsRangeFrom, graphJsonPost } from './graph-upload-internal.ts'
import { microsoftGraphApiBaseUrl, resolveMicrosoftAccessToken } from './shared.ts'

/** Largest file one content `PUT` takes; past it the helpers use an upload session. */
export const oneDriveSingleUploadMaxBytes = 250_000_000

/** Largest file an upload session takes (OneDrive and SharePoint: 250 GB). */
export const oneDriveUploadSessionMaxBytes = 250_000_000_000

/**
 * Bytes per upload-session range: 10 MiB (32 x 320 KiB, the multiple Graph asks of every range but
 * the last, below its 60 MiB per request). One range is held at a time.
 */
export const oneDriveUploadSessionRangeBytes = 32 * 320 * 1024

/**
 * The hosts a OneDrive upload session's `uploadUrl` may name (Graph issues it; it is a bearer
 * capability): OneDrive for work or school and SharePoint (the tenant's `*.sharepoint.com`), and
 * personal OneDrive (Graph's documented `*.up.1drv.com`, under `*.1drv.com`; `api.onedrive.com`
 * and `*.microsoftpersonalcontent.com`, its other hosts). Sovereign clouds (`*.sharepoint.us`,
 * `*.sharepoint-mil.us`, `*.sharepoint.cn`) are not supported: the helpers call the global Graph
 * only. The path must have a session's shape too (`oneDriveUploadSessionPath`). Hosts
 * implementing `uploadSession` allowlist the same.
 */
export const oneDriveUploadSessionHosts = [
  '*.sharepoint.com',
  'api.onedrive.com',
  '*.1drv.com',
  '*.microsoftpersonalcontent.com'
] as const

/**
 * The path an upload session's `uploadUrl` may have, by host. SharePoint and OneDrive for work or
 * school (`*.sharepoint.com`) and `*.microsoftpersonalcontent.com`: the v2 API ending in the
 * session, after any prefix (a site, a personal drive), as
 * `/personal/u/_api/v2.0/drive/items/x/uploadSession` or
 * `/_api/v2.0/drives/d/items/x/uploadSession` (`_api/v2.0` or `_api/v2.1`). Personal OneDrive:
 * Graph's documented `*.up.1drv.com/up/…` and `api.onedrive.com/rup…`. Any other path is refused
 * uncontacted.
 */
const sharePointSessionPath = /^(?:\/[^/?#]+)*\/_api\/v2\.[01]\/(?:[^?#]+\/)?uploadSession$/i

const oneDriveUploadSessionPath = (hostname: string, pathname: string) => {
  if (hostname.endsWith('.sharepoint.com') || hostname.endsWith('.microsoftpersonalcontent.com'))
    return sharePointSessionPath.test(pathname)

  if (hostname.endsWith('.1drv.com')) return /^\/up\/[^?#]+$/i.test(pathname)

  return hostname === 'api.onedrive.com' && /^\/rup(?:\/[^?#]*)?$/i.test(pathname)
}

const isOneDriveUploadHost = (hostname: string) =>
  oneDriveUploadSessionHosts.some(host =>
    host.startsWith('*.')
      ? hostname.endsWith(host.slice(1)) && hostname.length > host.length - 1
      : hostname === host
  )

/** The file's bytes: in hand (`bytes`), or streamed (`body`, through `requestStream`). */
export type OneDriveCreateFileInput<E = never> = {
  readonly driveId?: string
  readonly parentItemId: string
  readonly name: string
} & ConnectorUploadContent<E>

export type OneDriveUpdateFileInput<E = never> = {
  readonly driveId?: string
  readonly itemId: string
  readonly acknowledgeOverwrite: true
} & ConnectorUploadContent<E>

const Name = SafeText.check(
  Schema.makeFilter(
    s => !/["*:<>?\/\\|]/.test(s) && s !== '.' && s !== '..' && s.trim() === s && !s.endsWith('.')
  )
)

const Create = Schema.Struct({
  driveId: Schema.optional(OpaqueId),
  parentItemId: OpaqueId,
  name: Name
})

const Update = Schema.Struct({
  driveId: Schema.optional(OpaqueId),
  itemId: OpaqueId,
  acknowledgeOverwrite: Schema.Literal(true)
})

const Metadata = Schema.Struct({
  id: OpaqueId,
  name: SafeText,
  size: ByteLimit,
  eTag: SafeText,
  cTag: Schema.optional(SafeText),
  file: Schema.Struct({ mimeType: Schema.optional(SafeText) })
})

// Decode the capability URL alone first, so cancellation covers every later metadata failure.
const UploadSessionUrl = Schema.Struct({ uploadUrl: Schema.String })

const UploadSessionRanges = Schema.Struct({
  nextExpectedRanges: Schema.optional(Schema.Array(Schema.String))
})

// Pre-authenticated capability URL: validate before first use, never echo it anywhere.
const oneDriveUploadSessionUrl = (raw: string) =>
  safeHttpsUrl(raw).pipe(
    Effect.flatMap(url =>
      url.port === '' &&
      isOneDriveUploadHost(url.hostname.toLowerCase()) &&
      oneDriveUploadSessionPath(url.hostname.toLowerCase(), url.pathname)
        ? Effect.succeed(raw)
        : failTransfer('network_policy_rejected')
    ),
    Effect.mapError(() => new ConnectorFileTransferError({ code: 'network_policy_rejected' }))
  )

type UploadSessionPort = (
  request: ConnectorBinaryUploadSessionRequest
) => Effect.Effect<ConnectorBinaryHttpResponse, ConnectorBinaryHttpError>

const portFailure = (error: ConnectorBinaryHttpError) =>
  new ConnectorFileTransferError({ code: error.code })

type RangeProgress = {
  readonly start: number
  readonly item: Option.Option<typeof Metadata.Type>
}

/**
 * The file's ranges in order through the session port, each answer checked: 202 with exactly
 * the next range expected while ranges remain, then 200 or 201 with the item's metadata. An
 * error status maps as the single upload maps it (`checkResponse`: 401, 403, 404 for an expired
 * session, 409, 413, 429, 5xx); a 200 or 201 before the last range is `invalid_metadata`.
 */
const uploadRanges = <E>(input: {
  readonly session: UploadSessionPort
  readonly url: string
  readonly ranges: Stream.Stream<Uint8Array, E | ConnectorFileTransferError>
  readonly total: number
  readonly budget: ConnectorFileTransferBudget
}) =>
  input.ranges.pipe(
    Stream.runFoldEffect(
      (): RangeProgress => ({ start: 0, item: Option.none() }),
      (progress, range) =>
        Effect.gen(function* () {
          const end = progress.start + range.byteLength

          if (Option.isSome(progress.item) || end > input.total)
            return yield* failTransfer('partial_content')

          const response = yield* input
            .session({
              method: 'PUT',
              url: input.url,
              headers: {
                'content-range': `bytes ${progress.start}-${end - 1}/${input.total}`,
                'content-type': 'application/octet-stream'
              },
              bytes: range,
              maxUploadBytes: range.byteLength,
              successStatuses: [200, 201, 202],
              maxBytes: input.budget.maxMetadataBytes,
              maxErrorBodyBytes: input.budget.maxErrorBodyBytes,
              redirect: 'manual',
              credentials: 'omit'
            })
            .pipe(Effect.mapError(portFailure))

          if (end < input.total) {
            if (response.status === 200 || response.status === 201)
              return yield* failTransfer('invalid_metadata', response.status)

            // Any other status but 202 fails with its mapped code (never a success here).
            if (response.status !== 202)
              yield* checkResponse(
                response,
                input.budget.maxMetadataBytes,
                input.budget.maxErrorBodyBytes,
                true
              )

            if (
              response.status !== 202 ||
              !response.bodyComplete ||
              response.bytes.byteLength > input.budget.maxMetadataBytes
            )
              return yield* failTransfer('invalid_metadata', response.status)

            const next = yield* decodeMetadata(UploadSessionRanges, response.bytes)

            if (!expectsRangeFrom(next.nextExpectedRanges, end, input.total))
              return yield* failTransfer('invalid_metadata')

            return { start: end, item: Option.none() }
          }

          const checked = yield* checkResponse(
            response,
            input.budget.maxMetadataBytes,
            input.budget.maxErrorBodyBytes,
            true
          )

          return { start: end, item: Option.some(yield* decodeMetadata(Metadata, checked.bytes)) }
        })
    ),
    Effect.flatMap(sent =>
      Option.isSome(sent.item) ? Effect.succeed(sent.item.value) : failTransfer('partial_content')
    )
  )

/**
 * A file past the single upload: Graph's `createUploadSession` (an authenticated JSON POST through
 * `ConnectorHttpClient`; conflicts fail on create, the item replaced on update), then its ranges
 * through the binary write port's `uploadSession`, never with Authorization. Any failure after
 * the session exists cancels it (one best-effort `DELETE`), so no partial file remains.
 */
const sessionUpload = <E>(input: {
  readonly session: UploadSessionPort
  readonly create: (body: Schema.Json) => ReturnType<typeof graphJsonPost>
  readonly replacing: boolean
  readonly ranges: Stream.Stream<Uint8Array, E | ConnectorFileTransferError>
  readonly total: number
  readonly budget: ConnectorFileTransferBudget
}) =>
  Effect.gen(function* () {
    const created = yield* input.create({
      item: { '@microsoft.graph.conflictBehavior': input.replacing ? 'replace' : 'fail' }
    })

    const { uploadUrl } = yield* decodeMetadata(UploadSessionUrl, created.bytes)
    const url = yield* oneDriveUploadSessionUrl(uploadUrl)

    // Best-effort, time-bounded cancellation: lazily built; its outcome never masks the failure.
    const cancel = Effect.suspend(() =>
      input.session({
        method: 'DELETE',
        url,
        headers: {},
        bytes: new Uint8Array(0),
        maxUploadBytes: 0,
        successStatuses: [204],
        maxBytes: 0,
        maxErrorBodyBytes: input.budget.maxErrorBodyBytes,
        redirect: 'manual',
        credentials: 'omit'
      })
    ).pipe(Effect.timeout('10 seconds'), Effect.exit, Effect.asVoid)

    return yield* Effect.gen(function* () {
      const initial = yield* decodeMetadata(UploadSessionRanges, created.bytes)

      if (
        initial.nextExpectedRanges !== undefined &&
        !expectsRangeFrom(initial.nextExpectedRanges, 0, input.total)
      )
        return yield* failTransfer('invalid_metadata')

      return yield* uploadRanges({
        session: input.session,
        url,
        ranges: input.ranges,
        total: input.total,
        budget: input.budget
      })
    }).pipe(Effect.onError(() => cancel))
  })

const upload = <E>(
  integration: ConnectorIntegration,
  input: OneDriveCreateFileInput<E> | OneDriveUpdateFileInput<E>,
  budget: ConnectorFileTransferBudget,
  updating: boolean
) =>
  Effect.gen(function* () {
    const limits = yield* validateTransfer(integration, 'microsoft', budget)
    yield* decodeInput(Schema.Record(Schema.String, Schema.Unknown), input)
    const size = yield* uploadSize(input)

    if (size > oneDriveUploadSessionMaxBytes) return yield* failTransfer('response_too_large')

    yield* validateUploadSize(size, limits, oneDriveUploadSessionMaxBytes)
    const target = updating ? yield* decodeInput(Update, input) : yield* decodeInput(Create, input)
    const needsSession = size > oneDriveSingleUploadMaxBytes

    // A session needs the port's `uploadSession` and the JSON client for `createUploadSession`.
    const binary = needsSession
      ? Option.getOrUndefined(yield* Effect.serviceOption(ConnectorBinaryWriteHttpClient))
      : undefined

    const http = needsSession
      ? Option.getOrUndefined(yield* Effect.serviceOption(ConnectorHttpClient))
      : undefined

    const uploadSessionMethod = binary?.uploadSession

    // Call as a method so class-based host ports keep their receiver.
    const session: UploadSessionPort | undefined =
      binary === undefined || uploadSessionMethod === undefined
        ? undefined
        : request => uploadSessionMethod.call(binary, request)

    // Hosts without the session capability fail definitively before credentials or network.
    if (needsSession && (session === undefined || http === undefined))
      return yield* failTransfer('upload_session_required')

    const slot = yield* oneDriveWriteSlot(integration, target.driveId).pipe(
      Effect.catch(() => failTransfer('invalid_input'))
    )

    const token = yield* resolveMicrosoftAccessToken(integration, slot).pipe(
      Effect.mapError(credentialFailure),
      Effect.flatMap(safeToken)
    )

    const root =
      target.driveId === undefined ? '/me/drive' : `/drives/${encodeURIComponent(target.driveId)}`

    const item =
      'itemId' in target
        ? `/items/${encodeURIComponent(target.itemId)}`
        : `/items/${encodeURIComponent(target.parentItemId)}:/${encodeURIComponent(target.name)}:`

    const metadata =
      session !== undefined && http !== undefined
        ? yield* sessionUpload({
            session,
            create: body =>
              graphJsonPost({
                http,
                url: `${microsoftGraphApiBaseUrl}${root}${item}/createUploadSession`,
                token,
                body: headerSafeJson(body),
                maxBytes: limits.maxMetadataBytes
              }),
            replacing: 'itemId' in target,
            // Bytes in hand go as views into them; a streamed body fills one part at a time.
            ranges:
              'bytes' in input
                ? bytesUploadParts(input.bytes, oneDriveUploadSessionRangeBytes)
                : fixedUploadParts(exactUploadBody(input.body), oneDriveUploadSessionRangeBytes),
            total: size,
            budget: limits
          })
        : yield* writeContent(
            {
              method: 'PUT',
              url: `${microsoftGraphApiBaseUrl}${root}${item}/content${'itemId' in target ? '' : '?@microsoft.graph.conflictBehavior=fail'}`,
              headers: {
                authorization: `Bearer ${token}`,
                'content-type': 'application/octet-stream'
              },
              maxUploadBytes: Math.min(limits.maxBytes, oneDriveSingleUploadMaxBytes),
              maxBytes: limits.maxMetadataBytes,
              maxErrorBodyBytes: limits.maxErrorBodyBytes,
              successStatuses: [200, 201],
              redirect: 'manual',
              credentials: 'omit'
            },
            input
          ).pipe(Effect.flatMap(response => decodeMetadata(Metadata, response.bytes)))

    if (
      metadata.size !== size ||
      ('itemId' in target && metadata.id !== target.itemId) ||
      ('name' in target && metadata.name !== target.name)
    )
      return yield* failTransfer('invalid_metadata')

    return {
      itemId: metadata.id,
      name: metadata.name,
      size: metadata.size,
      eTag: metadata.eTag,
      cTag: metadata.cTag
    }
  })

/**
 * Conflict-failing creation, never the provider's default replacement behavior. One request up to
 * `oneDriveSingleUploadMaxBytes`; past it an upload session (`oneDriveUploadSessionMaxBytes` at
 * most), which needs the write port's `uploadSession` and `ConnectorHttpClient`
 * (`upload_session_required` without them). A body that fails midway (its own error) or a cut
 * connection writes nothing; a failed session is cancelled.
 */
export const createOneDriveFile = <E = never>(
  integration: ConnectorIntegration,
  input: OneDriveCreateFileInput<E>,
  budget: ConnectorFileTransferBudget
) => upload(integration, input, budget, false)

/** Unconditional replacement by stable ID. Explicit acknowledgement is NOT atomic CAS. */
export const updateOneDriveFile = <E = never>(
  integration: ConnectorIntegration,
  input: OneDriveUpdateFileInput<E>,
  budget: ConnectorFileTransferBudget
) => upload(integration, input, budget, true)
