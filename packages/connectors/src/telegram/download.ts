import { Effect } from 'effect'
import type { Scope } from 'effect'
import * as Schema from 'effect/Schema'
import type { ConnectorIntegration } from '../integration.ts'
import type { ConnectorBinaryHttpClient } from '../binary-http.ts'
import type { CredentialResolver } from '../credential.ts'
import type {
  ConnectorFileStream,
  ConnectorFileTransferBudget,
  ConnectorFileTransferError
} from '../file-transfer.ts'
import {
  ByteLimit,
  credentialFailure,
  decodeInput,
  decodeMetadata,
  failTransfer,
  fileBytes,
  readBytes,
  streamBytes,
  validateTransfer
} from '../transfer-internal.ts'
import { resolveTelegramBotToken } from './shared.ts'

export const telegramHostedDownloadMaxBytes = 20_000_000

const FileId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]+$/u))

const File = Schema.Struct({
  ok: Schema.Literal(true),
  result: Schema.Struct({
    file_id: FileId,
    file_unique_id: Schema.optional(FileId),
    file_size: Schema.optional(ByteLimit),
    file_path: Schema.String.check(
      Schema.makeFilter(
        s =>
          /^[A-Za-z0-9_./-]+$/.test(s) &&
          !s.startsWith('/') &&
          s.split('/').every(p => p !== '' && p !== '.' && p !== '..')
      )
    )
  })
})

/** The file's checked metadata and its download URL (which holds the token). */
const hostedFile = (
  integration: ConnectorIntegration,
  input: { readonly fileId: string },
  budget: ConnectorFileTransferBudget
) =>
  Effect.gen(function* () {
    const limits = yield* validateTransfer(integration, 'telegram', budget)
    const target = yield* decodeInput(Schema.Struct({ fileId: FileId }), input)

    const token = yield* resolveTelegramBotToken(integration).pipe(
      Effect.mapError(credentialFailure)
    )

    if (!/^[0-9]+:[A-Za-z0-9_-]+$/.test(token)) return yield* failTransfer('credential_failed')

    const metadataResponse = yield* readBytes(
      `https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(target.fileId)}`,
      {},
      limits,
      true
    )

    const { result: file } = yield* decodeMetadata(File, metadataResponse.bytes)

    if (file.file_id !== target.fileId) return yield* failTransfer('invalid_metadata')
    const maxBytes = Math.min(limits.maxBytes, telegramHostedDownloadMaxBytes)

    if (file.file_size !== undefined && file.file_size > maxBytes)
      return yield* failTransfer('response_too_large')

    return {
      file,
      limits: { ...limits, maxBytes },
      url: `https://api.telegram.org/file/bot${token}/${file.file_path}`,
      // getFile does not preserve original name/MIME. Never manufacture them from the path.
      source: { fileId: file.file_id, fileUniqueId: file.file_unique_id }
    }
  })

/**
 * Hosted Bot API only. URLs contain the token: hosts must never log them. No local filesystem
 * paths.
 */
export const downloadTelegramFile = (
  integration: ConnectorIntegration,
  input: { readonly fileId: string },
  budget: ConnectorFileTransferBudget
) =>
  Effect.gen(function* () {
    const hosted = yield* hostedFile(integration, input, budget)
    const r = yield* readBytes(hosted.url, {}, hosted.limits)

    if (hosted.file.file_size !== undefined && hosted.file.file_size !== r.bytes.byteLength)
      return yield* failTransfer('partial_content')

    return { ...fileBytes(r.bytes), source: hosted.source }
  })

/** Host-only streamed Telegram file. Readable only inside the scope that opened it. */
export interface TelegramFileStream extends ConnectorFileStream<ConnectorFileTransferError> {
  readonly source: { readonly fileId: string; readonly fileUniqueId: string | undefined }
}

/**
 * `downloadTelegramFile` without holding the file: the same metadata checks and bounds (the Bot
 * API serves at most `telegramHostedDownloadMaxBytes`), then the body streamed through
 * `ConnectorBinaryHttpClient.stream` (or one `request` chunk when the host has none). It fails
 * with `response_too_large` past the bound and, when `getFile` reported a `file_size`, with
 * `partial_content` unless it ends at exactly that many bytes. The URL holds the token: hosts
 * must never log it. Closing the scope closes the connection.
 */
export const streamTelegramFile = (
  integration: ConnectorIntegration,
  input: { readonly fileId: string },
  budget: ConnectorFileTransferBudget
): Effect.Effect<
  TelegramFileStream,
  ConnectorFileTransferError,
  ConnectorBinaryHttpClient | CredentialResolver | Scope.Scope
> =>
  Effect.gen(function* () {
    const hosted = yield* hostedFile(integration, input, budget)
    const opened = yield* streamBytes(hosted.url, {}, hosted.limits, hosted.file.file_size)

    return { ...opened, source: hosted.source }
  })
