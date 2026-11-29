import { Effect } from 'effect'
import type { Scope } from 'effect'
import * as Schema from 'effect/Schema'
import type { ConnectorBinaryHttpClient } from '../binary-http.ts'
import type { CredentialResolver } from '../credential.ts'
import type {
  ConnectorFileStream,
  ConnectorFileTransferBudget,
  ConnectorFileTransferError
} from '../file-transfer.ts'
import type { ConnectorIntegration } from '../integration.ts'
import {
  ByteLimit,
  SafeText,
  credentialFailure,
  decodeInput,
  decodeMetadata,
  failTransfer,
  fileBytes,
  readBytes,
  safeToken,
  streamBytes,
  validateTransfer
} from '../transfer-internal.ts'
import { outlookReadSlot } from './mail.ts'
import { resolveMicrosoftAccessToken } from './shared.ts'

export interface OutlookDownloadAttachmentInput {
  readonly messageId: string
  readonly attachmentId: string
  readonly mailbox?: string
}

// Graph IDs are opaque base64 strings and can contain '/'; encode the complete segment.
export const GraphId = SafeText.check(Schema.isPattern(/^(?!\.+$)\S+$/u))

const Input = Schema.Struct({
  messageId: GraphId,
  attachmentId: GraphId,
  mailbox: Schema.optional(GraphId)
})

const Metadata = Schema.Struct({
  id: GraphId,
  '@odata.type': SafeText,
  name: Schema.optional(SafeText),
  contentType: Schema.optional(SafeText),
  size: Schema.optional(ByteLimit),
  isInline: Schema.optional(Schema.Boolean)
})

/** The source of an Outlook file attachment, as `downloadOutlookAttachment` answers it. */
export interface OutlookAttachmentSource {
  readonly messageId: string
  readonly attachmentId: string
  readonly name: string | undefined
  readonly contentType: string | undefined
  readonly isInline: boolean | undefined
}

/** The attachment's metadata (no bytes), checked: a file attachment's URL, headers and source. */
const fileAttachment = (
  integration: ConnectorIntegration,
  input: OutlookDownloadAttachmentInput,
  budget: ConnectorFileTransferBudget
) =>
  Effect.gen(function* () {
    const limits = yield* validateTransfer(integration, 'microsoft', budget)
    const target = yield* decodeInput(Input, input)

    const slot = yield* outlookReadSlot(integration, target.mailbox).pipe(
      Effect.catch(error =>
        error.cause === 'validation_failed' && error.slotId === undefined
          ? failTransfer('invalid_input')
          : Effect.fail(credentialFailure())
      )
    )

    const token = yield* resolveMicrosoftAccessToken(integration, slot).pipe(
      Effect.mapError(credentialFailure),
      Effect.flatMap(safeToken)
    )

    const mailbox =
      target.mailbox === undefined ? '/me' : `/users/${encodeURIComponent(target.mailbox)}`

    const url = `https://graph.microsoft.com/v1.0${mailbox}/messages/${encodeURIComponent(target.messageId)}/attachments/${encodeURIComponent(target.attachmentId)}`
    const headers = { authorization: `Bearer ${token}`, prefer: 'IdType="ImmutableId"' }

    const r = yield* readBytes(
      `${url}?$select=id,name,contentType,size,isInline`,
      headers,
      limits,
      true
    )

    const metadata = yield* decodeMetadata(Metadata, r.bytes)

    if (metadata.id !== target.attachmentId) return yield* failTransfer('invalid_metadata')

    if (metadata['@odata.type'] !== '#microsoft.graph.fileAttachment')
      return yield* failTransfer('not_downloadable')

    const source: OutlookAttachmentSource = {
      messageId: target.messageId,
      attachmentId: metadata.id,
      name: metadata.name,
      contentType: metadata.contentType,
      isInline: metadata.isInline
    }

    return { limits, headers, content: `${url}/$value`, source }
  })

/** File attachments only. Item MIME and reference attachments are deliberately unsupported. */
export const downloadOutlookAttachment = (
  integration: ConnectorIntegration,
  input: OutlookDownloadAttachmentInput,
  budget: ConnectorFileTransferBudget
) =>
  Effect.gen(function* () {
    const attachment = yield* fileAttachment(integration, input, budget)
    // Graph size includes attachment metadata; do not pretend it is the exact raw-byte size.
    const body = yield* readBytes(attachment.content, attachment.headers, attachment.limits)

    return { ...fileBytes(body.bytes), source: attachment.source }
  })

/** Host-only streamed Outlook attachment. Readable only inside the scope that opened it. */
export interface OutlookAttachmentStream extends ConnectorFileStream<ConnectorFileTransferError> {
  readonly source: OutlookAttachmentSource
}

/**
 * `downloadOutlookAttachment` without holding the attachment: the same metadata checks, slots and
 * errors, then Graph's raw bytes (`/$value`, never `contentBytes` base64) streamed through
 * `ConnectorBinaryHttpClient.stream` (or one `request` chunk when the host has none). Past
 * `maxBytes` the body fails with `response_too_large`; Graph's `size` counts metadata too, so only
 * a declared length binds the body. Closing the scope closes the connection.
 */
export const streamOutlookAttachment = (
  integration: ConnectorIntegration,
  input: OutlookDownloadAttachmentInput,
  budget: ConnectorFileTransferBudget
): Effect.Effect<
  OutlookAttachmentStream,
  ConnectorFileTransferError,
  ConnectorBinaryHttpClient | CredentialResolver | Scope.Scope
> =>
  Effect.gen(function* () {
    const attachment = yield* fileAttachment(integration, input, budget)

    const opened = yield* streamBytes(
      attachment.content,
      attachment.headers,
      attachment.limits,
      undefined
    )

    return { ...opened, source: attachment.source }
  })
