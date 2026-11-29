// Internal host-only Fortnox byte transfer core shared by the archive, preview, and inbox helpers.
// Not re-exported from the `@yolk-sdk/connectors/fortnox` barrel.
import { Effect, Predicate, Stream } from 'effect'
import type { Scope } from 'effect'
import * as Schema from 'effect/Schema'
import type { CredentialSlot } from '../credential.ts'
import { resolveCredential } from '../credential.ts'
import type { ConnectorBinaryHttpClient } from '../binary-http.ts'
import type { CredentialResolver } from '../credential.ts'
import { ConnectorFileTransferError } from '../file-transfer.ts'
import type { ConnectorFileStream, ConnectorFileTransferBudget } from '../file-transfer.ts'
import type { ConnectorIntegration } from '../integration.ts'
import {
  OpaqueId,
  SafeText,
  credentialFailure,
  decodeInput,
  decodeMetadata,
  failTransfer,
  isBytes,
  readBytes,
  safeToken,
  streamBytes,
  validateTransfer,
  validateUpload,
  writeBytes
} from '../transfer-internal.ts'
import { fortnoxApiBaseUrl } from './shared.ts'

/** Resolve a Fortnox OAuth access token for a byte transfer, failing with transfer codes only. */
export const resolveFortnoxTransferToken = (
  integration: ConnectorIntegration,
  slot: CredentialSlot
) =>
  Effect.gen(function* () {
    const credential = yield* resolveCredential(integration, slot).pipe(
      Effect.mapError(credentialFailure)
    )

    if (!Predicate.isTagged(credential, 'OAuthCredential') || credential.provider !== 'fortnox')
      return yield* failTransfer('credential_failed')

    return yield* safeToken(credential.accessToken)
  })

const pdfMagic = [0x25, 0x50, 0x44, 0x46, 0x2d]

const isPdf = (bytes: Uint8Array) =>
  bytes.length >= pdfMagic.length && pdfMagic.every((byte, index) => bytes[index] === byte)

/** What one Fortnox byte download reads. */
export interface FortnoxDownloadTarget {
  readonly slot: CredentialSlot
  /** Already URL-encoded, relative to `fortnoxApiBaseUrl`. */
  readonly path: string
  /**
   * `pdf` accepts any content type and verifies the PDF magic bytes instead, since Fortnox may
   * serve generated PDFs as `application/octet-stream` or with a charset suffix.
   */
  readonly kind: 'pdf' | 'binary'
}

/** The validated budget and authenticated GET both Fortnox download paths send. */
const fortnoxRequest = (
  integration: ConnectorIntegration,
  target: FortnoxDownloadTarget,
  budget: ConnectorFileTransferBudget
) =>
  Effect.gen(function* () {
    const limits = yield* validateTransfer(integration, 'fortnox', budget)
    const token = yield* resolveFortnoxTransferToken(integration, target.slot)

    const headers: Readonly<Record<string, string>> =
      target.kind === 'pdf'
        ? { authorization: `Bearer ${token}` }
        : { authorization: `Bearer ${token}`, accept: 'application/octet-stream' }

    return { limits, url: `${fortnoxApiBaseUrl}/${target.path}`, headers }
  })

/** One authenticated GET of `target` through the binary port, buffered. */
export const downloadFortnoxBytes = (
  integration: ConnectorIntegration,
  target: FortnoxDownloadTarget,
  budget: ConnectorFileTransferBudget
) =>
  Effect.gen(function* () {
    const { limits, url, headers } = yield* fortnoxRequest(integration, target, budget)
    const response = yield* readBytes(url, headers, limits)

    if (target.kind === 'pdf' && !isPdf(response.bytes))
      return yield* failTransfer('invalid_metadata')

    return response
  })

/**
 * `body` checked to start with the PDF magic bytes, chunk by chunk as it streams: a body that does
 * not, or ends before five bytes, fails with `invalid_metadata` (`downloadFortnoxBytes`' check).
 */
const pdfChecked = <E>(
  body: Stream.Stream<Uint8Array, E>
): Stream.Stream<Uint8Array, E | ConnectorFileTransferError> =>
  Stream.suspend(() => {
    let checked = 0

    const invalid = () => new ConnectorFileTransferError({ code: 'invalid_metadata' })

    return body.pipe(
      Stream.mapEffect(chunk =>
        Effect.suspend(() => {
          for (let index = 0; checked < pdfMagic.length && index < chunk.byteLength; index++) {
            if (chunk[index] !== pdfMagic[checked]) return Effect.fail(invalid())

            checked++
          }

          return Effect.succeed(chunk)
        })
      ),
      Stream.concat(
        Stream.fromEffect(
          Effect.suspend(() => (checked === pdfMagic.length ? Effect.void : Effect.fail(invalid())))
        ).pipe(Stream.drain)
      )
    )
  })

/**
 * `downloadFortnoxBytes` without holding the file: the same request and checks (a `pdf` body must
 * start with the PDF magic bytes, checked as it streams), the body streamed through
 * `ConnectorBinaryHttpClient.stream` (or one `request` chunk when the host has none). Only a
 * declared length binds the body. Closing the scope closes the connection.
 */
export const streamFortnoxBytes = (
  integration: ConnectorIntegration,
  target: FortnoxDownloadTarget,
  budget: ConnectorFileTransferBudget
): Effect.Effect<
  ConnectorFileStream<ConnectorFileTransferError>,
  ConnectorFileTransferError,
  ConnectorBinaryHttpClient | CredentialResolver | Scope.Scope
> =>
  Effect.gen(function* () {
    const { limits, url, headers } = yield* fortnoxRequest(integration, target, budget)
    const opened = yield* streamBytes(url, headers, limits, undefined)

    return target.kind === 'pdf' ? { ...opened, body: pdfChecked(opened.body) } : opened
  })

// The name is sent as raw UTF-8 inside a quoted Content-Disposition parameter (as the official
// Fortnox SDK does), so quotes, backslashes and path separators are rejected, not escaped.
const UploadFields = {
  fileName: SafeText.check(
    Schema.isMaxLength(255),
    Schema.makeFilter(name => !/["\\/]/.test(name) && !/^\.+$/.test(name) && name.trim() === name)
  ),
  contentType: Schema.optional(
    Schema.String.check(
      Schema.isMaxLength(255),
      Schema.isPattern(/^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/)
    )
  )
}

const FolderUploadTarget = Schema.Struct({ folderId: OpaqueId, ...UploadFields })

const OptionalFolderUploadTarget = Schema.Struct({
  folderId: Schema.optional(OpaqueId),
  ...UploadFields
})

const encoder = new TextEncoder()

const boundarySuffixLength = 8

// Collect every 8-character suffix following the boundary prefix in `data`. A boundary built from
// the prefix and an unseen suffix therefore cannot occur anywhere in `data`.
const collectSuffixes = (boundaryPrefix: Uint8Array, data: Uint8Array, seen: Set<string>) => {
  const first = boundaryPrefix[0] ?? 0
  const last = data.length - boundaryPrefix.length - boundarySuffixLength

  for (let i = data.indexOf(first); i !== -1 && i <= last; i = data.indexOf(first, i + 1)) {
    if (boundaryPrefix.every((byte, offset) => data[i + offset] === byte)) {
      const start = i + boundaryPrefix.length

      seen.add(String.fromCharCode(...data.subarray(start, start + boundarySuffixLength)))
    }
  }
}

/**
 * Deterministic multipart boundary absent from every given byte sequence: the first counter
 * value whose 8-hex-digit suffix was not seen. At most `length / prefix length` suffixes can be
 * seen, so a free one always exists below the 2^32 hex range for any upload under the cap.
 */
const multipartBoundary = (prefix: string, parts: ReadonlyArray<Uint8Array>) => {
  const boundaryPrefix = encoder.encode(prefix)
  const seen = new Set<string>()

  for (const part of parts) collectSuffixes(boundaryPrefix, part, seen)

  for (let n = 0; n <= 0xffffffff; n++) {
    const suffix = n.toString(16).padStart(boundarySuffixLength, '0')

    if (!seen.has(suffix)) return Effect.succeed(`${prefix}${suffix}`)
  }

  return failTransfer('invalid_input')
}

const multipartBody = (
  boundary: string,
  fileName: Uint8Array,
  contentType: string,
  bytes: Uint8Array
) => {
  const head = [
    encoder.encode(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="`),
    fileName,
    encoder.encode(`"\r\nContent-Type: ${contentType}\r\n\r\n`)
  ]

  const tail = encoder.encode(`\r\n--${boundary}--\r\n`)
  const chunks = [...head, bytes, tail]
  const body = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.byteLength, 0))
  let offset = 0

  for (const chunk of chunks) {
    body.set(chunk, offset)
    offset += chunk.byteLength
  }

  return body
}

type UploadedFile = { readonly File: { readonly Size?: number | null | undefined } }

export interface FortnoxMultipartUpload<A extends UploadedFile> {
  /** Upload endpoint relative to `fortnoxApiBaseUrl` (`inbox` or `archive`). */
  readonly path: string
  /** Whether the caller must name a folder; without one Fortnox stores the file in the root. */
  readonly folderRequired: boolean
  readonly boundaryPrefix: string
  readonly maxBytes: number
  /** Decodes the `{ File }` answer; its `Size`, when present, must equal the uploaded bytes. */
  readonly response: Schema.Schema<A> & { readonly DecodingServices: never }
}

/**
 * One never-retried multipart/form-data POST (form field `file`, `folderid` query when a folder is
 * given) of the caller's `{ folderId, fileName, contentType?, bytes }` through the binary write
 * port, returning the decoded `{ File }` answer. A transport failure or an undecodable answer may
 * still mean the file was stored.
 */
export const uploadFortnoxMultipart = <A extends UploadedFile>(
  integration: ConnectorIntegration,
  slot: CredentialSlot,
  budget: ConnectorFileTransferBudget,
  input: unknown,
  upload: FortnoxMultipartUpload<A>
) =>
  Effect.gen(function* () {
    const limits = yield* validateTransfer(integration, 'fortnox', budget)
    const record = yield* decodeInput(Schema.Record(Schema.String, Schema.Unknown), input)
    const bytes = record['bytes']

    if (!isBytes(bytes)) return yield* failTransfer('invalid_input')

    yield* validateUpload(bytes, limits, upload.maxBytes)

    const target = upload.folderRequired
      ? yield* decodeInput(FolderUploadTarget, record)
      : yield* decodeInput(OptionalFolderUploadTarget, record)

    const fileName = encoder.encode(target.fileName)
    const boundary = yield* multipartBoundary(upload.boundaryPrefix, [bytes, fileName])

    const body = multipartBody(
      boundary,
      fileName,
      target.contentType ?? 'application/octet-stream',
      bytes
    )

    const token = yield* resolveFortnoxTransferToken(integration, slot)

    const query =
      target.folderId === undefined ? '' : `?folderid=${encodeURIComponent(target.folderId)}`

    const response = yield* writeBytes({
      method: 'POST',
      url: `${fortnoxApiBaseUrl}/${upload.path}${query}`,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/json',
        'content-type': `multipart/form-data; boundary=${boundary}`
      },
      bytes: body,
      // The file bytes are already within budget and cap; this is the exact multipart body size.
      maxUploadBytes: body.byteLength,
      maxBytes: limits.maxMetadataBytes,
      maxErrorBodyBytes: limits.maxErrorBodyBytes,
      successStatuses: [200, 201],
      redirect: 'manual',
      credentials: 'omit'
    })

    const metadata = yield* decodeMetadata(upload.response, response.bytes)
    const size = metadata.File.Size

    if (size !== undefined && size !== null && size !== bytes.byteLength)
      return yield* failTransfer('invalid_metadata')

    return metadata
  })
