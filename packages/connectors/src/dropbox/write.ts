import { Effect } from 'effect'
import * as Schema from 'effect/Schema'
import type { ConnectorIntegration } from '../integration.ts'
import type { ConnectorFileTransferBudget, ConnectorUploadContent } from '../file-transfer.ts'
import {
  ByteLimit,
  OpaqueId,
  SafeText,
  credentialFailure,
  decodeInput,
  decodeMetadata,
  failTransfer,
  headerSafeJson,
  safeToken,
  uploadSize,
  validateTransfer,
  validateUploadSize,
  writeContent
} from '../transfer-internal.ts'
import { DropboxContentWriteOAuthCredentialSlot, resolveDropboxAccessToken } from './shared.ts'

export const dropboxSingleUploadMaxBytes = 150_000_000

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
    yield* validateUploadSize(size, limits, dropboxSingleUploadMaxBytes)
    const target = updating ? yield* decodeInput(Update, input) : yield* decodeInput(Create, input)
    const path = 'fileId' in target ? target.fileId : target.path
    const mode = 'expectedRev' in target ? { '.tag': 'update', update: target.expectedRev } : 'add'

    const token = yield* resolveDropboxAccessToken(
      integration,
      DropboxContentWriteOAuthCredentialSlot
    ).pipe(Effect.mapError(credentialFailure), Effect.flatMap(safeToken))

    const response = yield* writeContent(
      {
        method: 'POST',
        url: 'https://content.dropboxapi.com/2/files/upload',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/octet-stream',
          'dropbox-api-arg': headerSafeJson({
            path,
            mode,
            autorename: false,
            strict_conflict: true
          })
        },
        maxUploadBytes: Math.min(limits.maxBytes, dropboxSingleUploadMaxBytes),
        maxBytes: limits.maxMetadataBytes,
        maxErrorBodyBytes: limits.maxErrorBodyBytes,
        successStatuses: [200, 201],
        redirect: 'manual',
        credentials: 'omit'
      },
      input
    )

    const metadata = yield* decodeMetadata(Metadata, response.bytes)

    if (metadata.size !== size || ('fileId' in target && metadata.id !== target.fileId))
      return yield* failTransfer('invalid_metadata')

    return metadata
  })

/**
 * Atomic add: conflicts never rename or overwrite. No automatic retry. One request, so a body
 * that fails midway (its own error) or a cut connection stores nothing.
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
