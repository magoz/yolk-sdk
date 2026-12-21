import { Effect, Predicate, Ref } from 'effect'
import * as Schema from 'effect/Schema'
import type { ConnectorErrorCause } from '../error.ts'
import { ConnectorFileTransferError, type ConnectorFileTransferBudget } from '../file-transfer.ts'
import { ConnectorHttpClient } from '../http.ts'
import type { ConnectorIntegration } from '../integration.ts'
import type { ProviderFailure } from '../result.ts'
import {
  decodeInput,
  failTransfer,
  fileBytes,
  readBytes,
  streamBytes,
  validateTransfer
} from '../transfer-internal.ts'
import { message, withMail } from './mail.ts'
import { listedAttachment } from './messages.ts'
import { Id, transportError } from './shared.ts'
import { blobDownloadUrl } from './transfers.ts'

const Source = Schema.Struct({ ...message, blobId: Id })

// HTTP failures keep their status mapping. Provider text never crosses the transfer boundary.
const lookupFailure = ({ code, status }: ProviderFailure) => {
  switch (code) {
    case 'fastmail_unauthorized':
      return failTransfer('unauthorized', status)
    case 'fastmail_forbidden':
    case 'fastmail_unsupported':
    case 'fastmail_account_unavailable':
      return failTransfer('forbidden', status)
    case 'fastmail_not_found':
      return failTransfer('not_found', status)
    case 'fastmail_rate_limited':
    case 'fastmail_rateLimit':
      return failTransfer('rate_limited', status)
    default:
      return failTransfer('upstream_failed', status)
  }
}

const errorCode = (cause: ConnectorErrorCause) => {
  switch (cause) {
    case 'transport_failed':
      return 'transport_failed'
    case 'validation_failed':
      return 'invalid_metadata'
    default:
      return 'credential_failed'
  }
}

const resolveAttachment = (
  integration: ConnectorIntegration,
  input: typeof Source.Type,
  limits: ConnectorFileTransferBudget
) =>
  Effect.gen(function* () {
    const budget = yield* validateTransfer(integration, 'fastmail', limits)
    const source = yield* decodeInput(Source, input)
    const http = yield* ConnectorHttpClient
    const tooLarge = yield* Ref.make(false)

    // The string port has no byte limit. Bound metadata before it is decoded. Error bodies are
    // never read, so their statuses survive.
    const bounded: typeof http = {
      request: request =>
        http
          .request(request)
          .pipe(
            Effect.tap(({ status, body }) =>
              status === 200 && new TextEncoder().encode(body).byteLength > budget.maxMetadataBytes
                ? Ref.set(tooLarge, true).pipe(Effect.andThen(Effect.fail(transportError())))
                : Effect.void
            )
          )
    }

    const resolved = yield* withMail(integration, source.accountId, connection =>
      listedAttachment(connection, source).pipe(Effect.map(file => ({ connection, file })))
    ).pipe(
      Effect.provideService(ConnectorHttpClient, bounded),
      Effect.catch(({ cause }) =>
        Ref.get(tooLarge).pipe(
          Effect.flatMap(exceeded =>
            Effect.fail(
              new ConnectorFileTransferError({
                code: exceeded ? 'response_too_large' : errorCode(cause)
              })
            )
          )
        )
      )
    )

    if (Predicate.isTagged(resolved, 'Failure')) return yield* lookupFailure(resolved.error)
    const { connection, file } = resolved.value

    if (file.size > budget.maxBytes) return yield* failTransfer('response_too_large')

    const url = blobDownloadUrl(connection.session.downloadUrl, {
      accountId: connection.accountId,
      blobId: file.blobId
    })

    if (!url) return yield* failTransfer('invalid_metadata')

    return {
      source: {
        accountId: connection.accountId,
        messageId: source.messageId,
        blobId: file.blobId,
        size: file.size,
        mimeType: file.type,
        filename: file.name ?? undefined
      },
      url,
      budget,
      headers: { authorization: connection.auth }
    }
  })

/** Host-only: the file must be listed on the message and match its listed size. */
export const downloadFastmailAttachment = (...args: Parameters<typeof resolveAttachment>) =>
  resolveAttachment(...args).pipe(
    Effect.flatMap(({ source, url, headers, budget }) =>
      readBytes(url, headers, budget).pipe(
        Effect.flatMap(({ bytes }) =>
          bytes.byteLength === source.size
            ? Effect.succeed({ source, ...fileBytes(bytes) })
            : failTransfer('partial_content')
        )
      )
    )
  )

/** Host-only: as `downloadFastmailAttachment`, streamed. The body fails unless it ends at the
 * listed size. */
export const streamFastmailAttachment = (...args: Parameters<typeof resolveAttachment>) =>
  resolveAttachment(...args).pipe(
    Effect.flatMap(({ source, url, headers, budget }) =>
      streamBytes(url, headers, budget, source.size).pipe(
        Effect.map(result => ({ source, ...result }))
      )
    )
  )
