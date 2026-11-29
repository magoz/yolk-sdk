import { Effect, Option, Result } from 'effect'
import type { Scope } from 'effect'
import * as Schema from 'effect/Schema'
import { binaryStringToBytes, splitBase64Padding } from '../base64-internal.ts'
import type { ConnectorBinaryHttpClient } from '../binary-http.ts'
import type { CredentialResolver } from '../credential.ts'
import { ConnectorFileTransferError } from '../file-transfer.ts'
import type { ConnectorFileStream, ConnectorFileTransferBudget } from '../file-transfer.ts'
import type { ConnectorIntegration } from '../integration.ts'
import { decodeJsonBase64Field, jsonBase64MaxBodyBytes } from '../json-base64-stream-internal.ts'
import type { JsonBase64Failure } from '../json-base64-stream-internal.ts'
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

/** The validated budget, target and authenticated request both Gmail helpers send. */
const gmailAttachmentRequest = (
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

    return {
      limits,
      target,
      url: attachmentUrl(target),
      headers: { authorization: `Bearer ${token}` }
    }
  })

/**
 * Gmail returns JSON/base64url, not raw HTTP bytes. Decode internally; preserve existing base64
 * actions.
 */
export const downloadGmailAttachment = (
  integration: ConnectorIntegration,
  input: GmailDownloadAttachmentInput,
  budget: ConnectorFileTransferBudget
) =>
  Effect.gen(function* () {
    const { limits, target, url, headers } = yield* gmailAttachmentRequest(
      integration,
      input,
      budget
    )

    // maxMetadataBytes is the host's separate JSON/base64 expansion budget.
    const response = yield* readBytes(url, headers, limits, true)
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
 * nor the base64, nor the file is ever whole. The same URL and headers as the buffered twin, but
 * the response may be the base64 of `maxBytes` plus `maxMetadataBytes` (every byte but `data`'s
 * base64 counts against `maxMetadataBytes`). The body fails with `response_too_large` past
 * `maxBytes` decoded, past `maxMetadataBytes` outside `data`, or on a `size` past `maxBytes`
 * (before any byte when `size` precedes `data`), and with `invalid_metadata` on JSON or base64
 * that is not Gmail's or a length other than Gmail's `size` (as soon as `data` runs past a `size`
 * read before it): never a short success. No `contentLength`: the decoded length is known only at
 * the end. Closing the scope closes the connection.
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
    const { limits, target, url, headers } = yield* gmailAttachmentRequest(
      integration,
      input,
      budget
    )

    const opened = yield* streamBytes(
      url,
      headers,
      { ...limits, maxBytes: jsonBase64MaxBodyBytes(limits) },
      undefined
    )

    const fail = (code: JsonBase64Failure) => new ConnectorFileTransferError({ code })

    // Gmail's `size`: a byte count within `maxBytes`, checked as soon as it is read.
    const checkSize = (size: unknown) =>
      !isSize(size)
        ? Result.fail<JsonBase64Failure>('invalid_metadata')
        : size > limits.maxBytes
          ? Result.fail<JsonBase64Failure>('response_too_large')
          : Result.succeed(size)

    const body = decodeJsonBase64Field(opened.body, {
      field: 'data',
      maxBytes: limits.maxBytes,
      maxMetadataBytes: limits.maxMetadataBytes,
      fail,
      // `size` before `data` binds the decoding at once; after it, only at the end.
      onField: fields =>
        fields.has('size')
          ? Result.map(checkSize(fields.get('size')), Option.some)
          : Result.succeed(Option.none()),
      onEnd: (fields, decoded) => {
        const size = checkSize(fields.get('size'))

        if (Result.isFailure(size)) return Effect.fail(fail(size.failure))

        return size.success === decoded ? Effect.void : Effect.fail(fail('invalid_metadata'))
      }
    })

    return { body, contentLength: undefined, source: target }
  })
