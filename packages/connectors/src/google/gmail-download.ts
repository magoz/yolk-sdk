import { Effect } from 'effect'
import type { Scope } from 'effect'
import * as Schema from 'effect/Schema'
import { binaryStringToBytes, splitBase64Padding } from '../base64-internal.ts'
import type { ConnectorBinaryHttpClient } from '../binary-http.ts'
import type { CredentialResolver } from '../credential.ts'
import { ConnectorFileTransferError } from '../file-transfer.ts'
import type { ConnectorFileStream, ConnectorFileTransferBudget } from '../file-transfer.ts'
import type { ConnectorIntegration } from '../integration.ts'
import { decodeJsonBase64Field } from '../json-base64-stream-internal.ts'
import {
  ByteLimit,
  OpaqueId,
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
import { GoogleGmailReadonlyOAuthCredentialSlot } from './oauth.ts'
import { resolveGoogleAccessToken } from './shared.ts'

export interface GmailDownloadAttachmentInput {
  readonly messageId: string
  readonly attachmentId: string
}

const Input = Schema.Struct({ messageId: OpaqueId, attachmentId: OpaqueId })

const Body = Schema.Struct({ size: ByteLimit, data: Schema.String })

const isSize = Schema.is(ByteLimit)

const attachmentUrl = (target: GmailDownloadAttachmentInput) =>
  `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(target.messageId)}/attachments/${encodeURIComponent(target.attachmentId)}`

/** Gmail returns JSON/base64url, not raw HTTP bytes. Decode internally; preserve existing base64 actions. */
export const downloadGmailAttachment = (
  integration: ConnectorIntegration,
  input: GmailDownloadAttachmentInput,
  budget: ConnectorFileTransferBudget
) =>
  Effect.gen(function* () {
    const limits = yield* validateTransfer(integration, 'google', budget)
    const target = yield* decodeInput(Input, input)

    const token = yield* resolveGoogleAccessToken(
      integration,
      GoogleGmailReadonlyOAuthCredentialSlot
    ).pipe(Effect.mapError(credentialFailure), Effect.flatMap(safeToken))

    const url = attachmentUrl(target)
    // maxMetadataBytes is the host's separate JSON/base64 expansion budget.
    const response = yield* readBytes(url, { authorization: `Bearer ${token}` }, limits, true)
    const body = yield* decodeMetadata(Body, response.bytes)
    const { unpadded, padding } = splitBase64Padding(body.data)
    const expectedPadding = (4 - (unpadded.length % 4)) % 4

    if (
      !/^[A-Za-z0-9_-]*$/.test(unpadded) ||
      unpadded.length % 4 === 1 ||
      (padding !== 0 && padding !== expectedPadding)
    )
      return yield* failTransfer('invalid_metadata')
    const decodedLength = Math.floor((unpadded.length * 3) / 4)

    if (body.size > limits.maxBytes || decodedLength > limits.maxBytes)
      return yield* failTransfer('response_too_large')

    // The reported size must match the decoded length; atob rejects anything not base64.
    if (decodedLength !== body.size) return yield* failTransfer('invalid_metadata')

    const binary = yield* Effect.try({
      try: () =>
        atob(unpadded.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat(expectedPadding)),
      catch: () => new ConnectorFileTransferError({ code: 'invalid_metadata' })
    })

    return { ...fileBytes(binaryStringToBytes(binary)), source: target }
  })

/** Host-only streamed Gmail attachment. Readable only inside the scope that opened it. */
export interface GmailAttachmentStream extends ConnectorFileStream<ConnectorFileTransferError> {
  readonly source: GmailDownloadAttachmentInput
}

/**
 * `downloadGmailAttachment` without holding the attachment: Gmail answers JSON with the bytes as
 * base64url in `data`, so the response streams through `ConnectorBinaryHttpClient.stream` (or one
 * `request` chunk when the host has none) and `data` is decoded as it arrives; neither the JSON,
 * nor the base64, nor the file is ever whole. The response may be the base64 of `maxBytes` plus
 * `maxMetadataBytes`. The body fails with `response_too_large` past `maxBytes` decoded (or a
 * reported `size` past it), and with `invalid_metadata` on JSON or base64 that is not Gmail's or
 * when it ends at another length than Gmail's `size`: never a short success. No `contentLength`:
 * the decoded length is known only at the end. Closing the scope closes the connection.
 */
export const streamGmailAttachment = (
  integration: ConnectorIntegration,
  input: GmailDownloadAttachmentInput,
  budget: ConnectorFileTransferBudget
): Effect.Effect<
  GmailAttachmentStream,
  ConnectorFileTransferError,
  ConnectorBinaryHttpClient | CredentialResolver | Scope.Scope
> =>
  Effect.gen(function* () {
    const limits = yield* validateTransfer(integration, 'google', budget)
    const target = yield* decodeInput(Input, input)

    const token = yield* resolveGoogleAccessToken(
      integration,
      GoogleGmailReadonlyOAuthCredentialSlot
    ).pipe(Effect.mapError(credentialFailure), Effect.flatMap(safeToken))

    const opened = yield* streamBytes(
      attachmentUrl(target),
      { authorization: `Bearer ${token}` },
      { ...limits, maxBytes: 4 * Math.ceil(limits.maxBytes / 3) + limits.maxMetadataBytes },
      undefined
    )

    const fail = (code: 'response_too_large' | 'invalid_metadata') =>
      new ConnectorFileTransferError({ code })

    const body = decodeJsonBase64Field(opened.body, {
      field: 'data',
      alphabet: 'url',
      maxBytes: limits.maxBytes,
      maxMetadataBytes: limits.maxMetadataBytes,
      fail,
      onEnd: (fields, decoded) => {
        const size = fields.get('size')

        if (!isSize(size)) return Effect.fail(fail('invalid_metadata'))

        if (size > limits.maxBytes) return Effect.fail(fail('response_too_large'))

        return size === decoded ? Effect.void : Effect.fail(fail('invalid_metadata'))
      }
    })

    return { body, contentLength: undefined, source: target }
  })
