import { Effect, Option, Stream } from 'effect'
import * as Schema from 'effect/Schema'
import type { ConnectorBinaryWriteHttpRequest } from '../binary-write-http.ts'
import type { ConnectorIntegration } from '../integration.ts'
import { ConnectorFileTransferError } from '../file-transfer.ts'
import type { ConnectorFileTransferBudget, ConnectorUploadContent } from '../file-transfer.ts'
import {
  ByteLimit,
  bytesUploadParts,
  OpaqueId,
  SafeText,
  credentialFailure,
  decodeInput,
  decodeMetadata,
  exactUploadBody,
  failTransfer,
  fixedUploadParts,
  headerSafeJson,
  safeToken,
  uploadSize,
  validateTransfer,
  validateUploadSize,
  writeBytes,
  writeContent
} from '../transfer-internal.ts'
import { DropboxContentWriteOAuthCredentialSlot, resolveDropboxAccessToken } from './shared.ts'

/** Largest file one `files/upload` request takes; past it the helpers use an upload session. */
export const dropboxSingleUploadMaxBytes = 150_000_000

/** Largest file an upload session takes (Dropbox: 350 GB). */
export const dropboxUploadSessionMaxBytes = 350_000_000_000

/**
 * Bytes per upload-session request: 8 MiB, a multiple of the 4 MiB Dropbox asks of every part but
 * the last. One part is held at a time.
 */
export const dropboxUploadSessionPartBytes = 8 * 1024 * 1024

/**
 * The file's bytes: in hand (`bytes`), or streamed (`body`, sent as it arrives through the write
 * port's `requestStream`, so the upload holds a chunk, not the file).
 */
export type DropboxCreateFileInput<E = never> = {
  readonly path: string
} & ConnectorUploadContent<E>

export type DropboxUpdateFileInput<E = never> = {
  readonly fileId: string
  readonly expectedRev: string
} & ConnectorUploadContent<E>

const Create = Schema.Struct({
  path: SafeText.check(
    Schema.makeFilter(
      s =>
        s.startsWith('/') &&
        s
          .split('/')
          .slice(1)
          .every(p => p !== '' && p !== '.' && p !== '..') &&
        !s.includes('\\')
    )
  )
})

const Update = Schema.Struct({
  fileId: OpaqueId.check(Schema.isPattern(/^id:.+$/u)),
  expectedRev: Schema.String.check(Schema.isPattern(/^[0-9a-f]{9,}$/u))
})

const Metadata = Schema.Struct({
  id: OpaqueId.check(Schema.isPattern(/^id:.+$/u)),
  name: SafeText,
  rev: Schema.String.check(Schema.isPattern(/^[0-9a-f]{9,}$/u)),
  size: ByteLimit
})

const contentWriteUrl = 'https://content.dropboxapi.com/2/files'

/** One upload-session request to the content host: `endpoint`, its argument and `bytes`. */
const sessionRequest = (
  token: string,
  endpoint: 'start' | 'append_v2' | 'finish',
  arg: Schema.Json,
  bytes: Uint8Array,
  limits: ConnectorFileTransferBudget
): ConnectorBinaryWriteHttpRequest => ({
  method: 'POST',
  url: `${contentWriteUrl}/upload_session/${endpoint}`,
  headers: {
    authorization: `Bearer ${token}`,
    'content-type': 'application/octet-stream',
    'dropbox-api-arg': headerSafeJson(arg)
  },
  bytes,
  maxUploadBytes: bytes.byteLength,
  maxBytes: limits.maxMetadataBytes,
  maxErrorBodyBytes: limits.maxErrorBodyBytes,
  successStatuses: [200, 201],
  redirect: 'manual',
  credentials: 'omit'
})

const SessionStarted = Schema.Struct({ session_id: SafeText })

type SessionProgress = {
  readonly offset: number
  readonly sessionId: Option.Option<string>
  readonly committed: Option.Option<typeof Metadata.Type>
}

/**
 * A file past the single upload, in an upload session: `upload_session/start` with the first
 * part, `append_v2` with each next one at its offset, `finish` with the last and the commit (the
 * single upload's path and mode, never renamed, conflicts strict). Each part is one request
 * through the port's `request`, one part held at a time. Dropbox has no cancellation: a session
 * that fails midway is never finished, so no file exists, and it expires on its own.
 */
const sessionUpload = <E>(input: {
  readonly token: string
  readonly commit: Schema.Json
  readonly parts: Stream.Stream<Uint8Array, E | ConnectorFileTransferError>
  readonly size: number
  readonly limits: ConnectorFileTransferBudget
}) =>
  Effect.gen(function* () {
    // A 409 on `finish` is the commit's conflict (the path taken, a stale revision); before it, a
    // 409 is the session's own error (`incorrect_offset`, `closed`, a session `not_found`), so the
    // upload failed upstream, never a conflict with the file.
    const send = (
      endpoint: 'start' | 'append_v2' | 'finish',
      arg: Schema.Json,
      bytes: Uint8Array
    ) =>
      writeBytes(sessionRequest(input.token, endpoint, arg, bytes, input.limits)).pipe(
        Effect.mapError(error =>
          endpoint !== 'finish' && error.code === 'conflict'
            ? new ConnectorFileTransferError({ code: 'upstream_failed', status: error.status })
            : error
        )
      )

    const sent = yield* input.parts.pipe(
      Stream.runFoldEffect(
        (): SessionProgress => ({ offset: 0, sessionId: Option.none(), committed: Option.none() }),
        (progress, part) =>
          Effect.gen(function* () {
            const end = progress.offset + part.byteLength

            // A session takes a file of many parts: its first is never its last.
            if (
              Option.isSome(progress.committed) ||
              end > input.size ||
              (progress.offset === 0 && end === input.size)
            )
              return yield* failTransfer('partial_content')

            if (Option.isNone(progress.sessionId)) {
              const started = yield* send('start', { close: false }, part)
              const { session_id } = yield* decodeMetadata(SessionStarted, started.bytes)

              return { offset: end, sessionId: Option.some(session_id), committed: Option.none() }
            }

            const cursor = { session_id: progress.sessionId.value, offset: progress.offset }

            if (end < input.size) {
              yield* send('append_v2', { cursor, close: false }, part)

              return { ...progress, offset: end }
            }

            const finished = yield* send('finish', { cursor, commit: input.commit }, part)
            const metadata = yield* decodeMetadata(Metadata, finished.bytes)

            return { ...progress, offset: end, committed: Option.some(metadata) }
          })
      )
    )

    return Option.isSome(sent.committed)
      ? sent.committed.value
      : yield* failTransfer('partial_content')
  })

const upload = <E>(
  integration: ConnectorIntegration,
  input: DropboxCreateFileInput<E> | DropboxUpdateFileInput<E>,
  budget: ConnectorFileTransferBudget,
  updating: boolean
) =>
  Effect.gen(function* () {
    const limits = yield* validateTransfer(integration, 'dropbox', budget)
    yield* decodeInput(Schema.Record(Schema.String, Schema.Unknown), input)
    const size = yield* uploadSize(input)

    if (size > dropboxUploadSessionMaxBytes) return yield* failTransfer('response_too_large')

    yield* validateUploadSize(size, limits, dropboxUploadSessionMaxBytes)
    const target = updating ? yield* decodeInput(Update, input) : yield* decodeInput(Create, input)
    const path = 'fileId' in target ? target.fileId : target.path
    const mode = 'expectedRev' in target ? { '.tag': 'update', update: target.expectedRev } : 'add'
    const commit = { path, mode, autorename: false, strict_conflict: true }

    const token = yield* resolveDropboxAccessToken(
      integration,
      DropboxContentWriteOAuthCredentialSlot
    ).pipe(Effect.mapError(credentialFailure), Effect.flatMap(safeToken))

    const metadata =
      size > dropboxSingleUploadMaxBytes
        ? yield* sessionUpload({
            token,
            commit,
            // Bytes in hand go as views into them; a streamed body fills one part at a time.
            parts:
              'bytes' in input
                ? bytesUploadParts(input.bytes, dropboxUploadSessionPartBytes)
                : fixedUploadParts(exactUploadBody(input.body), dropboxUploadSessionPartBytes),
            size,
            limits
          })
        : yield* writeContent(
            {
              method: 'POST',
              url: `${contentWriteUrl}/upload`,
              headers: {
                authorization: `Bearer ${token}`,
                'content-type': 'application/octet-stream',
                'dropbox-api-arg': headerSafeJson(commit)
              },
              maxUploadBytes: Math.min(limits.maxBytes, dropboxSingleUploadMaxBytes),
              maxBytes: limits.maxMetadataBytes,
              maxErrorBodyBytes: limits.maxErrorBodyBytes,
              successStatuses: [200, 201],
              redirect: 'manual',
              credentials: 'omit'
            },
            input
          ).pipe(Effect.flatMap(response => decodeMetadata(Metadata, response.bytes)))

    if (metadata.size !== size || ('fileId' in target && metadata.id !== target.fileId))
      return yield* failTransfer('invalid_metadata')

    return metadata
  })

/**
 * Atomic add: conflicts never rename or overwrite. No automatic retry. One request up to
 * `dropboxSingleUploadMaxBytes`, an upload session past it (`dropboxUploadSessionMaxBytes` at
 * most): a body that fails midway (its own error) or a cut connection stores nothing.
 */
export const createDropboxFile = <E = never>(
  integration: ConnectorIntegration,
  input: DropboxCreateFileInput<E>,
  budget: ConnectorFileTransferBudget
) => upload(integration, input, budget, false)

/** Strict revision update: a missing/deleted target is a conflict, never a create. */
export const updateDropboxFile = <E = never>(
  integration: ConnectorIntegration,
  input: DropboxUpdateFileInput<E>,
  budget: ConnectorFileTransferBudget
) => upload(integration, input, budget, true)
