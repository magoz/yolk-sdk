import { Chunk, Data, Effect, Match, Predicate, Result, Stream } from 'effect'
import * as Schema from 'effect/Schema'
import {
  EmailBatchOperationOutput,
  EmailBatchResultItem,
  makeEmailBatchSummary,
  type EmailBatchResultCode
} from '../email-batch.ts'
import { defineAction } from '../action.ts'
import { binaryStringToBytes, splitBase64Padding } from '../base64-internal.ts'
import { connectorActionFile } from '../file-output.ts'
import { CredentialSlot, resolveCredential } from '../credential.ts'
import { ConnectorError } from '../error.ts'
import type { ConnectorIntegration } from '../integration.ts'
import {
  ConnectorHttpClient,
  ConnectorHttpRequest,
  ConnectorHttpResponse,
  decodeJsonResponse,
  type ConnectorHttpClientApi
} from '../http.ts'
import { ActionResult } from '../result.ts'
import {
  extractEmailAddress,
  isEmailAddress,
  mailboxOf,
  reachesOwner,
  splitAddresses,
  writtenAddress
} from './gmail-addresses.ts'
import { gmailDraftMime, gmailDraftMixedPieces } from './gmail-draft-mime.ts'
import type { ConnectorFileTransferError, ConnectorUploadBody } from '../file-transfer.ts'
import { StreamedMimePiece, streamedMime } from '../mime-stream.ts'
import { checkedBody, sendUploadContent } from '../transfer-internal.ts'
import {
  GoogleGmailComposeOAuthCredentialSlot,
  GoogleGmailDraftReplyOAuthCredentialSlot,
  GoogleGmailFullMailOAuthCredentialSlot,
  GoogleGmailModifyOAuthCredentialSlot,
  GoogleGmailReadonlyOAuthCredentialSlot,
  GoogleGmailSettingsOAuthCredentialSlot,
  GoogleGmailSendOAuthCredentialSlot,
  GoogleOAuthCredentialSlot,
  googleGmailSendScope,
  googleGmailComposeScope,
  googleGmailModifyScope,
  googleAuthorizationHeaders
} from './oauth.ts'
import {
  appendNumberSearchParam,
  appendSearchParam,
  isSuccessStatus,
  providerFailureFromResponse,
  resolveGoogleAccessToken
} from './shared.ts'

export const googleGmailApiBaseUrl = 'https://gmail.googleapis.com/gmail/v1'

export class GmailMessageRef extends Schema.Class<GmailMessageRef>('GmailMessageRef')({
  id: Schema.String,
  threadId: Schema.optional(Schema.String)
}) {}

/** Gmail page sizes: a positive integer. Gmail clamps larger values to 500, so no upper bound. */
const GmailMaxResults = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))

export class GmailSearchInput extends Schema.Class<GmailSearchInput>('GmailSearchInput')({
  query: Schema.optional(Schema.String),
  maxResults: Schema.optional(GmailMaxResults),
  isRead: Schema.optional(Schema.Boolean),
  isFlagged: Schema.optional(Schema.Boolean)
}) {}

export class GmailSearchOutput extends Schema.Class<GmailSearchOutput>('GmailSearchOutput')({
  messages: Schema.optional(Schema.Array(GmailMessageRef)),
  nextPageToken: Schema.optional(Schema.String),
  resultSizeEstimate: Schema.optional(Schema.Number)
}) {}

/** Most header names one `metadataHeaders` selection may carry. */
export const gmailMetadataHeadersMaxItems = 50

/**
 * One RFC 5322 header field name (printable ASCII except `:`, at most 128 characters), sent as one
 * `metadataHeaders` query value.
 */
export const GmailMetadataHeaderName = Schema.String.check(
  Schema.isPattern(/^[!-9;-~]{1,128}$/u)
).annotate({ description: 'An RFC 5322 header field name, such as From or Subject.' })

export type GmailMetadataHeaderName = typeof GmailMetadataHeaderName.Type

/**
 * 1 to 50 header names a `format: 'metadata'` read keeps (Gmail answers only these headers), sent
 * as repeated `metadataHeaders` query parameters. Omit it to read every header.
 */
export const GmailMetadataHeaders = Schema.Array(GmailMetadataHeaderName)
  .check(Schema.isBetweenLength(1, gmailMetadataHeadersMaxItems))
  .annotate({
    description:
      "Only with format 'metadata': 1 to 50 header names to return (omit for every header)."
  })

export type GmailMetadataHeaders = typeof GmailMetadataHeaders.Type

// Gmail ignores metadataHeaders outside format=metadata: reject the combination rather than send
// a selection that silently returns every header (or none).
const metadataHeadersRequireMetadataFormat = Schema.makeFilter<{
  readonly format?: string | undefined
  readonly metadataHeaders?: ReadonlyArray<string> | undefined
}>(input =>
  input.metadataHeaders === undefined || input.format === 'metadata'
    ? undefined
    : { path: ['metadataHeaders'], issue: "metadataHeaders requires format 'metadata'" }
)

export class GmailGetMessageInput extends Schema.Class<GmailGetMessageInput>(
  'GmailGetMessageInput'
)(
  Schema.Struct({
    id: Schema.String,
    format: Schema.optional(Schema.Literals(['minimal', 'full', 'raw', 'metadata'])),
    metadataHeaders: Schema.optional(GmailMetadataHeaders)
  }).check(metadataHeadersRequireMetadataFormat)
) {}

export class GmailGetThreadInput extends Schema.Class<GmailGetThreadInput>('GmailGetThreadInput')(
  Schema.Struct({
    threadId: Schema.String,
    format: Schema.Literals(['full', 'metadata', 'minimal']),
    metadataHeaders: Schema.optional(GmailMetadataHeaders)
  }).check(metadataHeadersRequireMetadataFormat)
) {}

export class GmailMessageIdInput extends Schema.Class<GmailMessageIdInput>('GmailMessageIdInput')({
  messageId: Schema.String
}) {}

export class GmailDraftIdInput extends Schema.Class<GmailDraftIdInput>('GmailDraftIdInput')({
  draftId: Schema.String
}) {}

export class GmailListInput extends Schema.Class<GmailListInput>('GmailListInput')({
  query: Schema.optional(Schema.String),
  labelId: Schema.optional(Schema.String),
  maxResults: Schema.optional(GmailMaxResults),
  pageToken: Schema.optional(Schema.String),
  isRead: Schema.optional(Schema.Boolean),
  isFlagged: Schema.optional(Schema.Boolean)
}) {}

/** `gmail.list_threads` input: the `gmail.list` filters, applied to threads. */
export class GmailListThreadsInput extends Schema.Class<GmailListThreadsInput>(
  'GmailListThreadsInput'
)(GmailListInput.fields) {}

export class GmailThreadRef extends Schema.Class<GmailThreadRef>('GmailThreadRef')({
  id: Schema.String,
  snippet: Schema.optional(Schema.String),
  historyId: Schema.optional(Schema.String)
}) {}

export class GmailListThreadsOutput extends Schema.Class<GmailListThreadsOutput>(
  'GmailListThreadsOutput'
)({
  threads: Schema.optional(Schema.Array(GmailThreadRef)),
  nextPageToken: Schema.optional(Schema.String),
  resultSizeEstimate: Schema.optional(Schema.Number)
}) {}

const gmailRawMessagePattern =
  '^(?:[A-Za-z0-9_-]{4})*(?:[A-Za-z0-9_-][AQgw](?:==)?|[A-Za-z0-9_-]{2}[AEIMQUYcgkosw048]=?)?$'

// Linear equivalent of gmailRawMessagePattern: V8 recurses on the repeated group and
// overflows its stack for multi-megabyte messages, so it is only published as JSON Schema.
const isCanonicalBase64Url = (value: string) => {
  const { unpadded, padding } = splitBase64Padding(value)

  if (padding > 2 || !/^[A-Za-z0-9_-]*$/.test(unpadded)) return false

  switch (unpadded.length % 4) {
    case 0:
      return padding === 0
    case 2:
      return /[AQgw]$/.test(unpadded) && (padding === 0 || padding === 2)
    case 3:
      return /[AEIMQUYcgkosw048]$/.test(unpadded) && padding <= 1
    default:
      return false
  }
}

/** A complete host-generated RFC 5322 MIME message, not a model-authored form.
 * Accept padded or unpadded canonical base64url; never rewrite consent-bearing bytes. */
export const GmailRawMessage = Schema.NonEmptyString.check(
  Schema.makeFilter(isCanonicalBase64Url, {
    expected: `a string matching the RegExp ${gmailRawMessagePattern}`,
    toJsonSchema: () => ({ pattern: gmailRawMessagePattern }),
    arbitraryConstraint: { patterns: [{ source: gmailRawMessagePattern, flags: '' }] }
  })
)

export type GmailRawMessage = typeof GmailRawMessage.Type

export class GmailSendMessageInput extends Schema.Class<GmailSendMessageInput>(
  'GmailSendMessageInput'
)({
  raw: GmailRawMessage,
  threadId: Schema.optional(Schema.NonEmptyString)
}) {}

const GmailSentMessage = Schema.Struct({
  id: Schema.NonEmptyString,
  threadId: Schema.optional(Schema.NonEmptyString)
})

export class GmailSendMessageOutput extends Schema.Class<GmailSendMessageOutput>(
  'GmailSendMessageOutput'
)({
  accepted: Schema.Literal(true),
  ...GmailSentMessage.fields
}) {}

/** Gmail's documented `messages.send` media upload cap (35 MB), applied to decoded MIME bytes. */
export const gmailSendMessageMaxBytes = 35 * 1024 * 1024

const gmailSendUploadUrl =
  'https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=multipart'

/** Defensive only: the input schema already admits canonical base64url exclusively. */
type GmailSendRejection = 'invalid_encoding' | 'too_large'

/**
 * The string HTTP port carries the multipart body, so only 7-bit MIME round-trips byte-exactly
 * through the upload endpoint. 8-bit MIME keeps the JSON `{raw}` endpoint, whose base64url body
 * is port-safe. Both are one request, never resumable and never retried.
 */
type GmailSendPlan = Data.TaggedEnum<{
  MultipartUpload: { readonly mime: string }
  JsonRaw: Record<never, never>
}>

const GmailSendPlan = Data.taggedEnum<GmailSendPlan>()

const planGmailSend = (raw: string): Result.Result<GmailSendPlan, GmailSendRejection> => {
  const { unpadded } = splitBase64Padding(raw)

  if (Math.floor((unpadded.length * 3) / 4) > gmailSendMessageMaxBytes) {
    return Result.fail('too_large')
  }

  const padded = `${unpadded.replaceAll('-', '+').replaceAll('_', '/')}${'='.repeat((4 - (unpadded.length % 4)) % 4)}`

  return Result.try(() => atob(padded)).pipe(
    Result.mapError((): GmailSendRejection => 'invalid_encoding'),
    Result.map((mime): GmailSendPlan =>
      /[^\u0000-\u007f]/.test(mime)
        ? GmailSendPlan.JsonRaw()
        : GmailSendPlan.MultipartUpload({ mime })
    )
  )
}

const gmailSendRejectionMessages: Record<GmailSendRejection, string> = {
  invalid_encoding: 'Gmail submission rejected before sending: raw is not decodable base64url.',
  too_large: 'Gmail submission rejected before sending: decoded MIME exceeds 35 MiB.'
}

// Random candidates make collisions negligible; the inclusion check makes them impossible.
const gmailMultipartBoundary = (prefix: string, parts: ReadonlyArray<string>) => {
  let boundary = `${prefix}${crypto.randomUUID().replaceAll('-', '')}`

  while (parts.some(part => part.includes(boundary))) {
    boundary = `${prefix}${crypto.randomUUID().replaceAll('-', '')}`
  }

  return boundary
}

/** The JSON resource metadata of an upload: a message send, or a draft create or update. */
type GmailUploadMetadata =
  | { readonly threadId?: string }
  | {
      readonly id?: string
      readonly message: { readonly threadId?: string }
    }

/**
 * One simple multipart media upload (`uploadType=multipart`): `multipart/related` with the JSON
 * resource metadata, then the MIME as `message/rfc822`. The boundary occurs in neither.
 */
const gmailMultipartUploadBody = (
  boundaryPrefix: string,
  metadata: GmailUploadMetadata,
  mime: string
) => {
  const json = JSON.stringify(metadata)
  const boundary = gmailMultipartBoundary(boundaryPrefix, [json, mime])

  return {
    contentType: `multipart/related; boundary=${boundary}`,
    body: [
      `--${boundary}`,
      'Content-Type: application/json; charset=UTF-8',
      '',
      json,
      `--${boundary}`,
      'Content-Type: message/rfc822',
      '',
      mime,
      `--${boundary}--`
    ].join('\r\n')
  }
}

const gmailMultipartSendBody = (mime: string, threadId: string | undefined) =>
  gmailMultipartUploadBody('yolk_gmail_send_', threadId === undefined ? {} : { threadId }, mime)

const gmailDraftUploadBaseUrl = 'https://gmail.googleapis.com/upload/gmail/v1/users/me/drafts'

/** Bytes `mime` occupies as UTF-8 (its length when 7-bit). */
const mimeByteLength = (mime: string) =>
  hasOnlyAscii(mime) ? mime.length : new TextEncoder().encode(mime).byteLength

/**
 * How a draft `body` is read: `text` (the default when omitted) is plain text, sent as
 * `multipart/alternative` with a derived HTML rendering so Gmail web never hard-wraps it; `html` is
 * HTML, sent as one text/html part.
 */
export const GmailDraftContentType = Schema.Literals(['text', 'html'])

export type GmailDraftContentType = typeof GmailDraftContentType.Type

/** Most attachments one draft may carry. */
export const gmailDraftAttachmentsMaxItems = 10

/** Most decoded attachment bytes one draft may carry, summed over its attachments (25 MiB). */
export const gmailDraftAttachmentsMaxBytes = 25 * 1024 * 1024

/**
 * Gmail's documented `drafts.create`/`drafts.update` media upload cap (35 MB), applied to the
 * decoded MIME of a draft with attachments.
 */
export const gmailDraftMessageMaxBytes = gmailSendMessageMaxBytes

/**
 * 1 to 255 characters; no control characters (C0, DEL, C1), no `/` or `\`, no bidirectional
 * overrides, isolates, or marks, no line or paragraph separators, and no lone surrogates (UTF-8
 * encoding would silently replace them).
 */
const gmailDraftAttachmentFilenamePattern =
  /^[^\u0000-\u001f\u007f-\u009f/\\\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ud800-\udfff]{1,255}$/u

/** An attachment's file name, as recipients see it. Never a path. */
export const GmailDraftAttachmentFilename = Schema.String.check(
  Schema.isPattern(gmailDraftAttachmentFilenamePattern),
  Schema.makeFilter((name: string) => !/^\.+$/u.test(name), {
    expected: 'a file name other than only dots'
  })
).annotate({
  description:
    'File name shown to recipients, such as report.pdf: no path separators or control characters.'
})

export type GmailDraftAttachmentFilename = typeof GmailDraftAttachmentFilename.Type

/** RFC 6838 `type/subtype` restricted names, each at most 127 characters; no parameters. */
const gmailDraftAttachmentMimeTypePattern =
  /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}$/u

/**
 * An attachment's media type, such as `application/pdf`. Composite `multipart/*` and `message/*`
 * types are refused: MIME forbids base64 for them (send an `.eml` as `application/octet-stream`).
 */
export const GmailDraftAttachmentMimeType = Schema.String.check(
  Schema.isPattern(gmailDraftAttachmentMimeTypePattern),
  Schema.makeFilter((mimeType: string) => !/^(?:multipart|message)\//iu.test(mimeType), {
    expected: 'a media type other than multipart/* or message/*'
  })
).annotate({ description: 'Media type without parameters, such as application/pdf.' })

export type GmailDraftAttachmentMimeType = typeof GmailDraftAttachmentMimeType.Type

const gmailBase64Pattern =
  '^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/][AQgw]==|[A-Za-z0-9+/]{2}[AEIMQUYcgkosw048]=)?$'

// Linear equivalent of gmailBase64Pattern (padded, canonical pad bits), for the same V8 stack
// reason as isCanonicalBase64Url.
const isCanonicalBase64 = (value: string) => {
  const { unpadded, padding } = splitBase64Padding(value)

  if (!/^[A-Za-z0-9+/]*$/.test(unpadded)) return false

  switch (unpadded.length % 4) {
    case 0:
      return padding === 0
    case 2:
      return /[AQgw]$/.test(unpadded) && padding === 2
    case 3:
      return /[AEIMQUYcgkosw048]$/.test(unpadded) && padding === 1
    default:
      return false
  }
}

/** Decoded byte length of canonical (padded) base64. */
const base64DecodedLength = (value: string) =>
  (value.length / 4) * 3 - splitBase64Padding(value).padding

/**
 * The file's bytes as canonical, padded standard base64 (RFC 4648 section 4), without line breaks.
 */
export const GmailDraftAttachmentBase64 = Schema.String.check(
  Schema.makeFilter(isCanonicalBase64, {
    expected: `a string matching the RegExp ${gmailBase64Pattern}`,
    toJsonSchema: () => ({ pattern: gmailBase64Pattern }),
    arbitraryConstraint: { patterns: [{ source: gmailBase64Pattern, flags: '' }] }
  })
).annotate({ description: 'File content as padded standard base64, without line breaks.' })

export type GmailDraftAttachmentBase64 = typeof GmailDraftAttachmentBase64.Type

/**
 * One draft attachment: the `filename`/`mimeType` pair `gmail.list_attachments` reports and the
 * standard-base64 `contentBase64` `gmail.get_attachment` returns, so a fetched attachment can be
 * attached again unchanged.
 */
export class GmailDraftAttachment extends Schema.Class<GmailDraftAttachment>(
  'GmailDraftAttachment'
)({
  filename: GmailDraftAttachmentFilename,
  mimeType: GmailDraftAttachmentMimeType,
  contentBase64: GmailDraftAttachmentBase64
}) {}

const gmailDraftAttachmentsMaxItemsCheck = Schema.isMaxLength(gmailDraftAttachmentsMaxItems)

const gmailDraftAttachmentsMaxBytesCheck = Schema.makeFilter(
  (attachments: ReadonlyArray<{ readonly contentBase64: string }>) =>
    attachments.reduce(
      (total, attachment) => total + base64DecodedLength(attachment.contentBase64),
      0
    ) <= gmailDraftAttachmentsMaxBytes,
  { expected: 'attachments of at most 25 MiB in total (decoded)' }
)

/**
 * At most 10 attachments whose decoded bytes sum to at most 25 MiB, in display order. Empty means
 * none: the draft is written exactly as without the field.
 */
export const GmailDraftAttachments = Schema.Array(GmailDraftAttachment)
  .check(gmailDraftAttachmentsMaxItemsCheck, gmailDraftAttachmentsMaxBytesCheck)
  .annotate({
    description: 'Optional files to attach: at most 10, at most 25 MiB in total (decoded).'
  })

export type GmailDraftAttachments = typeof GmailDraftAttachments.Type

/**
 * Every attachment field checked again from plain fields: a typed caller's decoded Class
 * instances are accepted as they are (and stay mutable at runtime), and attachment fields reach
 * MIME headers.
 */
const GmailDraftAttachmentsRecheck = Schema.Array(Schema.Struct(GmailDraftAttachment.fields)).check(
  gmailDraftAttachmentsMaxItemsCheck,
  gmailDraftAttachmentsMaxBytesCheck
)

export class GmailDraftComposeInput extends Schema.Class<GmailDraftComposeInput>(
  'GmailDraftComposeInput'
)({
  to: Schema.Array(Schema.String),
  subject: Schema.String,
  body: Schema.String,
  contentType: Schema.optional(GmailDraftContentType),
  cc: Schema.optional(Schema.Array(Schema.String)),
  bcc: Schema.optional(Schema.Array(Schema.String)),
  from: Schema.optional(Schema.String),
  attachments: Schema.optional(GmailDraftAttachments)
}) {}

export class GmailDraftReplyInput extends Schema.Class<GmailDraftReplyInput>(
  'GmailDraftReplyInput'
)({
  messageId: Schema.String,
  body: Schema.String,
  replyAll: Schema.optional(
    Schema.Boolean.annotate({
      description:
        'true also puts the other To and Cc recipients of the original in Cc. Omitted or false: only the sender is answered.'
    })
  ),
  contentType: Schema.optional(GmailDraftContentType),
  from: Schema.optional(Schema.String),
  attachments: Schema.optional(GmailDraftAttachments)
}) {}

/** Gmail's answer to a draft write, as far as `GmailDraftReplyOutput` reports it. */
const GmailWrittenDraft = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/\S/u)),
  message: Schema.optional(
    Schema.Struct({
      id: Schema.String,
      threadId: Schema.optional(Schema.String),
      labelIds: Schema.optional(Schema.Array(Schema.String))
    })
  )
})

/** The written reply draft and its recipients, in the form `gmail.draft_update` takes them. */
export class GmailDraftReplyOutput extends Schema.Class<GmailDraftReplyOutput>(
  'GmailDraftReplyOutput'
)({
  ...GmailWrittenDraft.fields,
  to: Schema.Array(Schema.String),
  cc: Schema.Array(Schema.String)
}) {}

export class GmailDraftUpdateInput extends Schema.Class<GmailDraftUpdateInput>(
  'GmailDraftUpdateInput'
)({
  draftId: Schema.String,
  to: Schema.Array(Schema.String),
  subject: Schema.String,
  body: Schema.String,
  contentType: Schema.optional(GmailDraftContentType),
  cc: Schema.optional(Schema.Array(Schema.String)),
  bcc: Schema.optional(Schema.Array(Schema.String)),
  from: Schema.optional(Schema.String),
  attachments: Schema.optional(GmailDraftAttachments)
}) {}

export class GmailListAttachmentsInput extends Schema.Class<GmailListAttachmentsInput>(
  'GmailListAttachmentsInput'
)({
  messageId: Schema.String
}) {}

export class GmailGetAttachmentInput extends Schema.Class<GmailGetAttachmentInput>(
  'GmailGetAttachmentInput'
)({
  messageId: Schema.String,
  attachmentId: Schema.String,
  filename: Schema.optional(
    Schema.String.pipe(
      Schema.annotate({
        description:
          'The attachment filename from gmail.list_attachments; Gmail does not return it with the content.'
      })
    )
  ),
  mimeType: Schema.optional(
    Schema.String.pipe(
      Schema.annotate({ description: 'The attachment MIME type from gmail.list_attachments.' })
    )
  )
}) {}

export class GmailModifyLabelsInput extends Schema.Class<GmailModifyLabelsInput>(
  'GmailModifyLabelsInput'
)({
  messageId: Schema.String,
  addLabelIds: Schema.optional(Schema.Array(Schema.String)),
  removeLabelIds: Schema.optional(Schema.Array(Schema.String))
}) {}

export class GmailSetStarredInput extends Schema.Class<GmailSetStarredInput>(
  'GmailSetStarredInput'
)({
  messageId: Schema.String,
  isStarred: Schema.Boolean
}) {}

const GmailLabelName = Schema.Trimmed.check(Schema.isNonEmpty())

// URL parsers normalize even percent-encoded dot segments. Reject rather than change identity.
const GmailLabelId = Schema.String.check(
  Schema.isNonEmpty(),
  Schema.isPattern(/^(?!\.+$)[^\u0000-\u0020\u007f]+$/u)
)

export const GmailLabelMessageListVisibility = Schema.Literals(['show', 'hide'])

export type GmailLabelMessageListVisibility = typeof GmailLabelMessageListVisibility.Type

export const GmailLabelListVisibility = Schema.Literals([
  'labelShow',
  'labelShowIfUnread',
  'labelHide'
])

export type GmailLabelListVisibility = typeof GmailLabelListVisibility.Type

export const GmailLabelType = Schema.Literals(['system', 'user'])

export type GmailLabelType = typeof GmailLabelType.Type

export class GmailLabel extends Schema.Class<GmailLabel>('GmailLabel')({
  id: Schema.String,
  name: Schema.String,
  messageListVisibility: Schema.optional(GmailLabelMessageListVisibility),
  labelListVisibility: Schema.optional(GmailLabelListVisibility),
  type: Schema.optional(GmailLabelType),
  messagesTotal: Schema.optional(Schema.Number),
  messagesUnread: Schema.optional(Schema.Number),
  threadsTotal: Schema.optional(Schema.Number),
  threadsUnread: Schema.optional(Schema.Number)
}) {}

export class GmailCreateLabelInput extends Schema.Class<GmailCreateLabelInput>(
  'GmailCreateLabelInput'
)({
  name: GmailLabelName,
  messageListVisibility: Schema.optional(GmailLabelMessageListVisibility),
  labelListVisibility: Schema.optional(GmailLabelListVisibility)
}) {}

export class GmailLabelIdInput extends Schema.Class<GmailLabelIdInput>('GmailLabelIdInput')({
  id: GmailLabelId
}) {}

export class GmailUpdateLabelInput extends Schema.Class<GmailUpdateLabelInput>(
  'GmailUpdateLabelInput'
)({
  id: GmailLabelId,
  name: Schema.optional(GmailLabelName),
  messageListVisibility: Schema.optional(GmailLabelMessageListVisibility),
  labelListVisibility: Schema.optional(GmailLabelListVisibility)
}) {}

const updateLabelRequiresField = Schema.makeFilter<{
  readonly name?: string | undefined
  readonly messageListVisibility?: string | undefined
  readonly labelListVisibility?: string | undefined
}>(input =>
  input.name === undefined &&
  input.messageListVisibility === undefined &&
  input.labelListVisibility === undefined
    ? {
        path: ['name'],
        issue: 'update requires name, messageListVisibility, or labelListVisibility'
      }
    : undefined
)

const GmailUpdateLabelActionInput = GmailUpdateLabelInput.check(updateLabelRequiresField)

export class GmailDeleteLabelOutput extends Schema.Class<GmailDeleteLabelOutput>(
  'GmailDeleteLabelOutput'
)({
  id: Schema.String,
  deleted: Schema.Literal(true)
}) {}

export const GmailMessagePayloadHeader = Schema.Struct({
  name: Schema.String,
  value: Schema.String
})

export class GmailMessageOutput extends Schema.Class<GmailMessageOutput>('GmailMessageOutput')({
  id: Schema.String,
  threadId: Schema.optional(Schema.String),
  snippet: Schema.optional(Schema.String),
  labelIds: Schema.optional(Schema.Array(Schema.String)),
  /** Derived from `labelIds` only: `!includes('UNREAD')`. Absent when labels are omitted. */
  isRead: Schema.optional(Schema.Boolean),
  /** Derived from `labelIds` only: `includes('STARRED')`. Absent when labels are omitted. */
  isFlagged: Schema.optional(Schema.Boolean),
  payload: Schema.optional(
    Schema.Struct({
      headers: Schema.optional(Schema.Array(GmailMessagePayloadHeader))
    })
  ),
  raw: Schema.optional(Schema.String)
}) {}

const {
  isRead: _gmailMessageIsRead,
  isFlagged: _gmailMessageIsFlagged,
  ...GmailMessageWireFields
} = GmailMessageOutput.fields

const GmailMessageWire = Schema.Struct(GmailMessageWireFields)

type GmailMessageWireType = typeof GmailMessageWire.Type

const GmailAttachmentSize = Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0)))

const isGmailAttachmentSize = Schema.is(GmailAttachmentSize)

export class GmailThreadAttachment extends Schema.Class<GmailThreadAttachment>(
  'GmailThreadAttachment'
)({
  partId: Schema.optional(Schema.String),
  filename: Schema.optional(Schema.String),
  mimeType: Schema.optional(Schema.String),
  size: Schema.optional(GmailAttachmentSize),
  attachmentId: Schema.optional(Schema.String),
  inline: Schema.optional(Schema.Boolean),
  contentId: Schema.optional(Schema.String)
}) {}

export class GmailThreadMessage extends Schema.Class<GmailThreadMessage>('GmailThreadMessage')({
  id: Schema.String,
  threadId: Schema.optional(Schema.String),
  labelIds: Schema.optional(Schema.Array(Schema.String)),
  /** Derived from `labelIds` only: `!includes('UNREAD')`. Absent when labels are omitted. */
  isRead: Schema.optional(Schema.Boolean),
  /** Derived from `labelIds` only: `includes('STARRED')`. Absent when labels are omitted. */
  isFlagged: Schema.optional(Schema.Boolean),
  snippet: Schema.optional(Schema.String),
  internalDate: Schema.optional(Schema.String),
  headers: Schema.Array(GmailMessagePayloadHeader),
  body: Schema.optional(Schema.String),
  bodyMimeType: Schema.optional(Schema.Literals(['text/plain', 'text/html'])),
  attachments: Schema.Array(GmailThreadAttachment)
}) {}

export class GmailThreadOutput extends Schema.Class<GmailThreadOutput>('GmailThreadOutput')({
  id: Schema.String,
  historyId: Schema.optional(Schema.String),
  messages: Schema.Array(GmailThreadMessage)
}) {}

export class GmailListAttachmentsOutput extends Schema.Class<GmailListAttachmentsOutput>(
  'GmailListAttachmentsOutput'
)({
  attachments: Schema.Chunk(GmailThreadAttachment)
}) {}

/**
 * Gmail's attachment bytes as base64url, unchecked: whoever decodes them validates them (a
 * full-string base64 regex overflows V8 on large attachments; see connectors AGENTS.md).
 */
export const GmailAttachmentBase64Url = Schema.String

export type GmailAttachmentBase64Url = typeof GmailAttachmentBase64Url.Type

/**
 * `GmailAttachmentBase64Url` converted to padded standard base64, unchecked for the same reason.
 */
export const GmailAttachmentBase64 = Schema.String

export type GmailAttachmentBase64 = typeof GmailAttachmentBase64.Type

export class GmailGetAttachmentOutput extends Schema.Class<GmailGetAttachmentOutput>(
  'GmailGetAttachmentOutput'
)({
  messageId: Schema.String,
  attachmentId: Schema.String,
  /** Caller-supplied (`GmailGetAttachmentInput`), not verified against Gmail. */
  filename: Schema.optional(Schema.String),
  /** Caller-supplied (`GmailGetAttachmentInput`), not verified against Gmail. */
  mimeType: Schema.optional(Schema.String),
  size: GmailAttachmentSize,
  data: GmailAttachmentBase64Url,
  contentBase64: GmailAttachmentBase64
}) {}

type GmailGetAttachmentOutputFields = {
  readonly messageId: string
  readonly attachmentId: string
  readonly size: GmailGetAttachmentOutput['size']
  readonly data: GmailGetAttachmentOutput['data']
  readonly contentBase64: GmailGetAttachmentOutput['contentBase64']
  filename?: string
  mimeType?: string | undefined
}

/** The model-facing `gmail.get_attachment` output (ADR 0009): the bytes travel as a file. */
export class GmailGetAttachmentFileOutput extends Schema.Class<GmailGetAttachmentFileOutput>(
  'GmailGetAttachmentFileOutput'
)({
  messageId: Schema.String,
  attachmentId: Schema.String,
  filename: Schema.optional(Schema.String),
  mimeType: Schema.optional(Schema.String),
  size: GmailAttachmentSize
}) {}

const GmailAttachmentWireOutput = Schema.Struct({
  size: GmailAttachmentSize,
  data: GmailAttachmentBase64Url
})

const GmailThreadWireMessage = Schema.Struct({
  id: Schema.String,
  threadId: Schema.optional(Schema.String),
  labelIds: Schema.optional(Schema.Array(Schema.String)),
  snippet: Schema.optional(Schema.String),
  internalDate: Schema.optional(Schema.String),
  payload: Schema.optional(Schema.Json)
})

const GmailThreadWireOutput = Schema.Struct({
  id: Schema.String,
  historyId: Schema.optional(Schema.String),
  messages: Schema.optional(Schema.Array(GmailThreadWireMessage))
})

export class GmailSendAs extends Schema.Class<GmailSendAs>('GmailSendAs')({
  sendAsEmail: Schema.optional(Schema.String),
  displayName: Schema.optional(Schema.String),
  isDefault: Schema.optional(Schema.Boolean),
  verificationStatus: Schema.optional(Schema.String)
}) {}

export class GmailListSendAsOutput extends Schema.Class<GmailListSendAsOutput>(
  'GmailListSendAsOutput'
)({
  sendAs: Schema.optional(Schema.Array(GmailSendAs))
}) {}

export const GmailUnknownOutput = Schema.Unknown

const isGmailJsonObject = (value: Schema.Json | undefined): value is Schema.JsonObject =>
  value !== undefined && Predicate.isObjectOrArray(value) && !Array.isArray(value)

const gmailJsonField = (value: Schema.JsonObject, key: string): Schema.Json | undefined =>
  Object.hasOwn(value, key) ? value[key] : undefined

const gmailJsonStringField = (value: Schema.JsonObject, key: string) => {
  const field = gmailJsonField(value, key)

  return Predicate.isString(field) ? field : undefined
}

const gmailJsonArrayField = (value: Schema.JsonObject, key: string): ReadonlyArray<Schema.Json> => {
  const field = gmailJsonField(value, key)

  return Array.isArray(field) ? field : []
}

const gmailThreadHeaderNames = new Set([
  'bcc',
  'cc',
  'date',
  'delivered-to',
  'from',
  'in-reply-to',
  'message-id',
  'references',
  'reply-to',
  'subject',
  'to'
])

type GmailThreadHeaderFields = {
  readonly name: string
  readonly value: string
}

const gmailPartHeaders = (part: Schema.Json | undefined) => {
  if (!isGmailJsonObject(part)) return []

  return gmailJsonArrayField(part, 'headers').flatMap(header => {
    if (!isGmailJsonObject(header)) return []

    const name = gmailJsonStringField(header, 'name')
    const value = gmailJsonStringField(header, 'value')

    return name === undefined || value === undefined ? [] : [{ name, value }]
  })
}

/** The headers whose lower-cased name is in `selection`. */
const selectedGmailPartHeaders = (
  headers: ReadonlyArray<GmailThreadHeaderFields>,
  selection: ReadonlySet<string>
) => headers.filter(header => selection.has(header.name.toLowerCase()))

const gmailPartHeader = (headers: ReadonlyArray<GmailThreadHeaderFields>, name: string) =>
  headers.find(header => header.name.toLowerCase() === name.toLowerCase())?.value

const decodeBase64Url = (value: string) => {
  const normalized = value.replaceAll(/\s/g, '').replaceAll('-', '+').replaceAll('_', '/')

  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(normalized) || normalized.length % 4 === 1) {
    return undefined
  }

  const { unpadded } = splitBase64Padding(normalized)
  const padded = `${unpadded}${'='.repeat((4 - (unpadded.length % 4)) % 4)}`
  const decoded = Result.try(() => atob(padded))

  return Result.isFailure(decoded) ? undefined : binaryStringToBytes(decoded.success)
}

/**
 * The text of a `format=full` part. Gmail answers `body.data` already transfer-decoded (base64url
 * of the part's content bytes) while the part keeps its original `Content-Transfer-Encoding`
 * header, so that header is never applied again: decoding quoted-printable twice corrupts text
 * such as `?date=2026`, and decoding base64 twice drops the body.
 */
const decodeGmailTextBody = (part: Schema.JsonObject) => {
  const body = gmailJsonField(part, 'body')

  if (!isGmailJsonObject(body)) return undefined

  const data = gmailJsonStringField(body, 'data')

  if (data === undefined) return undefined

  const bytes = decodeBase64Url(data)

  return bytes === undefined ? undefined : new TextDecoder().decode(bytes)
}

type GmailThreadAttachmentFields = {
  partId?: string
  filename?: string
  mimeType?: string | undefined
  size?: number
  attachmentId?: string
  inline?: boolean
  contentId?: string
}

type GmailThreadMessagePrefixFields = {
  readonly id: string
  threadId?: string
  labelIds?: ReadonlyArray<string>
  snippet?: string
  internalDate?: string
}

type GmailThreadMessageWithHeadersFields = {
  readonly id: string
  threadId?: string
  labelIds?: ReadonlyArray<string>
  snippet?: string
  internalDate?: string
  readonly headers: ReadonlyArray<GmailThreadHeaderFields>
  body?: string
  bodyMimeType?: 'text/plain' | 'text/html'
  isRead?: boolean
  isFlagged?: boolean
}

type GmailThreadOutputFields = {
  readonly id: string
  historyId?: string
}

type GmailCollectedParts = {
  readonly plain: Array<string>
  readonly html: Array<string>
  readonly attachments: Array<GmailThreadAttachment>
}

const collectGmailParts = (part: Schema.Json | undefined, collected: GmailCollectedParts): void => {
  if (!isGmailJsonObject(part)) return

  const partId = gmailJsonStringField(part, 'partId')
  const filename = gmailJsonStringField(part, 'filename')
  const mimeType = gmailJsonStringField(part, 'mimeType')
  const body = gmailJsonField(part, 'body')
  const bodyObject = isGmailJsonObject(body) ? body : undefined

  // MIME discovery is best-effort; invalid optional sizes must not become byte budgets.
  const rawSize = bodyObject === undefined ? undefined : gmailJsonField(bodyObject, 'size')
  const size = isGmailAttachmentSize(rawSize) ? rawSize : undefined

  const attachmentId =
    bodyObject === undefined ? undefined : gmailJsonStringField(bodyObject, 'attachmentId')

  const hasFilename = filename !== undefined && filename.trim() !== ''

  const contentDisposition = gmailPartHeader(gmailPartHeaders(part), 'content-disposition')
    ?.trim()
    .toLowerCase()

  const contentId = gmailPartHeader(gmailPartHeaders(part), 'content-id')
  const isInline = contentDisposition?.startsWith('inline') === true || contentId !== undefined
  const isTextBody = mimeType === 'text/plain' || mimeType === 'text/html'
  // A multipart container can have its own Content-ID. Inline hints alone must not hide its parts.
  const isMultipart = mimeType?.toLowerCase().startsWith('multipart/')

  const isAttachment =
    hasFilename ||
    attachmentId !== undefined ||
    contentDisposition?.startsWith('attachment') === true ||
    (isInline && !isTextBody && !isMultipart) ||
    mimeType === 'message/rfc822'

  if (isAttachment) {
    collected.attachments.push(
      GmailThreadAttachment.make(
        (() => {
          const fields: GmailThreadAttachmentFields = {}

          if (partId !== undefined) {
            fields.partId = partId
          }

          if (hasFilename) {
            fields.filename = filename
          }

          if (mimeType !== undefined) {
            fields.mimeType = mimeType
          }

          if (size !== undefined) {
            fields.size = size
          }

          if (attachmentId !== undefined) {
            fields.attachmentId = attachmentId
          }

          if (isInline) {
            fields.inline = true
          }

          if (contentId !== undefined) {
            fields.contentId = contentId
          }

          return fields
        })()
      )
    )

    return
  }

  if (mimeType === 'text/plain' || mimeType === 'text/html') {
    const decoded = decodeGmailTextBody(part)

    if (decoded !== undefined && decoded.trim() !== '') {
      if (mimeType === 'text/plain') collected.plain.push(decoded)
      else collected.html.push(decoded)
    }
  }

  for (const child of gmailJsonArrayField(part, 'parts')) {
    collectGmailParts(child, collected)
  }
}

const gmailAttachmentsFromPayload = (payload: Schema.Json | undefined) => {
  const collected: GmailCollectedParts = { plain: [], html: [], attachments: [] }
  collectGmailParts(payload, collected)

  return collected.attachments
}

const normalizeGmailThreadMessage = (
  message: typeof GmailThreadWireMessage.Type,
  headerSelection: ReadonlySet<string>
): GmailThreadMessage => {
  const collected: GmailCollectedParts = { plain: [], html: [], attachments: [] }
  collectGmailParts(message.payload, collected)
  const usesPlain = collected.plain.length > 0
  const bodies = usesPlain ? collected.plain : collected.html
  const body = bodies.length === 0 ? undefined : bodies.join('\n\n')

  return new GmailThreadMessage(
    (() => {
      const prefix: GmailThreadMessagePrefixFields = {
        id: message.id
      }

      if (message.threadId !== undefined) {
        prefix.threadId = message.threadId
      }

      if (message.labelIds !== undefined) {
        prefix.labelIds = message.labelIds
      }

      if (message.snippet !== undefined) {
        prefix.snippet = message.snippet
      }

      if (message.internalDate !== undefined) {
        prefix.internalDate = message.internalDate
      }

      const fields: GmailThreadMessageWithHeadersFields = {
        ...prefix,
        headers: selectedGmailPartHeaders(gmailPartHeaders(message.payload), headerSelection)
      }

      if (body !== undefined) {
        fields.body = body
      }

      if (body !== undefined) {
        fields.bodyMimeType = usesPlain ? 'text/plain' : 'text/html'
      }

      // Normalize read/flag state from labels only. An empty array establishes
      // read/unflagged; omitted labels establish neither. Provider-supplied
      // lookalike fields are never trusted.
      if (message.labelIds !== undefined) {
        fields.isRead = !message.labelIds.includes('UNREAD')
        fields.isFlagged = message.labelIds.includes('STARRED')
      }

      return { ...fields, attachments: collected.attachments }
    })()
  )
}

/**
 * Normalize a thread; each message keeps the caller's `metadataHeaders` selection when given (names
 * compared case-insensitively), else the default conversation allowlist.
 */
const normalizeGmailThread = (
  thread: typeof GmailThreadWireOutput.Type,
  metadataHeaders: ReadonlyArray<string> | undefined
) => {
  const headerSelection =
    metadataHeaders === undefined
      ? gmailThreadHeaderNames
      : new Set(metadataHeaders.map(name => name.toLowerCase()))

  return new GmailThreadOutput(
    (() => {
      const fields: GmailThreadOutputFields = {
        id: thread.id
      }

      if (thread.historyId !== undefined) {
        fields.historyId = thread.historyId
      }

      return {
        ...fields,
        messages: (thread.messages ?? []).map(message =>
          normalizeGmailThreadMessage(message, headerSelection)
        )
      }
    })()
  )
}

const base64UrlToBase64 = (value: string) => {
  const base64 = splitBase64Padding(value).unpadded.replaceAll('-', '+').replaceAll('_', '/')

  return `${base64}${'='.repeat((4 - (base64.length % 4)) % 4)}`
}

const gmailProviderFailure = (code: string, message: string, status: number, body: string) =>
  providerFailureFromResponse({ code, message, status, body })

const gmailRequest = (input: {
  readonly token: string
  readonly method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  readonly path: string
  readonly body?: unknown
}) => {
  const headers =
    input.body === undefined
      ? googleAuthorizationHeaders(input.token)
      : { ...googleAuthorizationHeaders(input.token), 'content-type': 'application/json' }

  return ConnectorHttpRequest.make({
    method: input.method,
    url: `${googleGmailApiBaseUrl}${input.path}`,
    headers,
    body: input.body === undefined ? undefined : JSON.stringify(input.body)
  })
}

/**
 * Normalize Gmail read/flag discovery from `labelIds` only. An empty array
 * establishes `isRead: true`, `isFlagged: false`; omitted labels establish
 * neither. Any provider-supplied lookalike fields are discarded, never trusted.
 */
const withGmailReadState = (message: GmailMessageWireType): GmailMessageOutput => {
  if (message.labelIds === undefined) return GmailMessageOutput.make({ ...message })

  return GmailMessageOutput.make({
    ...message,
    labelIds: [...message.labelIds],
    isRead: !message.labelIds.includes('UNREAD'),
    isFlagged: message.labelIds.includes('STARRED')
  })
}

/**
 * Compose one Gmail `q` value from an optional raw query plus typed read/flag
 * filters. A nonblank existing query is grouped before typed predicates are
 * appended with conjunction semantics; grouping preserves ordinary `OR`
 * expressions. The raw query stays Gmail syntax. Returns the query unchanged
 * when neither typed filter is supplied.
 */
const composeGmailQuery = (input: {
  readonly query?: string | undefined
  readonly isRead?: boolean | undefined
  readonly isFlagged?: boolean | undefined
}): string | undefined => {
  const predicates: Array<string> = []

  if (input.isRead !== undefined) predicates.push(input.isRead ? 'is:read' : 'is:unread')

  if (input.isFlagged !== undefined) {
    predicates.push(input.isFlagged ? 'is:starred' : '-is:starred')
  }

  if (predicates.length === 0) return input.query

  const suffix = predicates.join(' ')

  if (input.query === undefined || input.query.trim() === '') return suffix

  return `(${input.query}) ${suffix}`
}

/** An address header, left out when it names nobody (none given, or only an empty group). */
const addressLine = (name: 'To' | 'Cc' | 'Bcc', addresses: ReadonlyArray<string>) => {
  const list = encodeAddressList(addresses)

  return list === '' ? [] : [`${name}: ${list}`]
}

/** A draft's address, subject, and threading header lines. */
const draftHeaderLines = (input: {
  readonly to: ReadonlyArray<string>
  readonly subject: string
  readonly cc?: ReadonlyArray<string> | undefined
  readonly bcc?: ReadonlyArray<string> | undefined
  readonly from?: string | undefined
  readonly inReplyTo?: string | undefined
  readonly references?: string | undefined
}): ReadonlyArray<string> => [
  ...(input.from === undefined ? [] : [`From: ${encodeEmailAddress(input.from)}`]),
  ...addressLine('To', input.to),
  ...addressLine('Cc', input.cc ?? []),
  ...addressLine('Bcc', input.bcc ?? []),
  `Subject: ${encodeRfc2047(input.subject)}`,
  ...(input.inReplyTo === undefined ? [] : [`In-Reply-To: ${sanitizeHeader(input.inReplyTo)}`]),
  ...(input.references === undefined ? [] : [`References: ${sanitizeHeader(input.references)}`])
]

/**
 * A draft's content: its body MIME (from `MIME-Version` on; with attachments a 7-bit
 * `multipart/mixed`) and whether it carries attachments (an empty list carries none).
 */
type GmailDraftContent = { readonly bodyMime: string; readonly hasAttachments: boolean }

/** A draft input's content, its attachments checked again first (`validation_failed`). */
const gmailDraftContent = (
  integration: ConnectorIntegration,
  actionId: string,
  input: {
    readonly body: string
    readonly contentType?: GmailDraftContentType | undefined
    readonly attachments?: ReadonlyArray<GmailDraftAttachment> | undefined
  }
) =>
  Schema.decodeUnknownEffect(GmailDraftAttachmentsRecheck)(input.attachments ?? []).pipe(
    Effect.mapError(
      error =>
        new ConnectorError({
          cause: 'validation_failed',
          connectorId: integration.connectorId,
          actionId,
          message: `Invalid input for action: ${actionId}`,
          underlying: error
        })
    ),
    Effect.map((attachments): GmailDraftContent => ({
      bodyMime: gmailDraftMime(input.body, input.contentType ?? 'text', attachments),
      hasAttachments: attachments.length > 0
    }))
  )

/** A draft's complete MIME: its header lines, then its body MIME. */
const gmailDraftMessageMime = (headers: ReadonlyArray<string>, content: GmailDraftContent) =>
  [...headers, content.bodyMime].join('\r\n')

/**
 * Refuse, before anything is written, a draft with attachments whose decoded MIME (`mime`, or
 * only its body MIME before the reply headers are known) exceeds Gmail's 35 MB upload cap.
 * Drafts without attachments are never checked, so they behave exactly as before.
 */
const rejectOversizedGmailDraft = (
  integration: ConnectorIntegration,
  actionId: string,
  content: GmailDraftContent,
  mime: string
) =>
  content.hasAttachments && mimeByteLength(mime) > gmailDraftMessageMaxBytes
    ? Effect.fail(
        new ConnectorError({
          cause: 'validation_failed',
          connectorId: integration.connectorId,
          actionId,
          message:
            'Gmail draft rejected before writing: the message with its attachments exceeds 35 MiB. Attach fewer or smaller files.',
          underlying: { outcome: 'rejected', retryable: false, reason: 'too_large' }
        })
      )
    : Effect.void

/** Where a draft is written: a new draft (optionally in a thread), or an existing one replaced. */
type GmailDraftTarget = Data.TaggedEnum<{
  Create: { readonly threadId?: string | undefined }
  Update: { readonly draftId: string }
}>

const GmailDraftTarget = Data.taggedEnum<GmailDraftTarget>()

/** A target's method, draft path suffix, and the JSON draft metadata the request carries. */
type GmailDraftTargetRequest = {
  readonly method: 'POST' | 'PUT'
  readonly draftPath: string
  readonly metadata: {
    readonly id?: string
    readonly message: { readonly threadId?: string }
  }
}

const gmailDraftTargetRequest = GmailDraftTarget.$match({
  Create: ({ threadId }): GmailDraftTargetRequest => ({
    method: 'POST',
    draftPath: '',
    metadata: { message: threadId === undefined ? {} : { threadId } }
  }),
  Update: ({ draftId }): GmailDraftTargetRequest => ({
    method: 'PUT',
    draftPath: `/${encodeURIComponent(draftId)}`,
    metadata: { id: draftId, message: {} }
  })
})

/**
 * The one request writing a draft. Without attachments it is the JSON metadata request
 * (`{ message: { threadId?, raw } }` or `{ id, message: { raw } }`) exactly as before. With
 * attachments it is the multipart media upload with the same metadata, since the JSON endpoint
 * refuses large messages. Unlike `gmail.send_message`, whose decoded bytes may be any 8-bit MIME,
 * a draft's MIME is text the connector wrote, so the string port's UTF-8 encoding carries it
 * exactly, raw non-ASCII header text (an unencoded address) included, as `raw` would.
 */
const gmailDraftWriteRequest = (
  token: string,
  target: GmailDraftTarget,
  content: GmailDraftContent,
  mime: string
) => {
  const { method, draftPath, metadata } = gmailDraftTargetRequest(target)

  if (!content.hasAttachments) {
    return gmailRequest({
      token,
      method,
      path: `/users/me/drafts${draftPath}`,
      body: { ...metadata, message: { ...metadata.message, raw: base64UrlEncode(mime) } }
    })
  }

  const upload = gmailMultipartUploadBody('yolk_gmail_draft_', metadata, mime)

  return ConnectorHttpRequest.make({
    method,
    url: `${gmailDraftUploadBaseUrl}${draftPath}?uploadType=multipart`,
    headers: { ...googleAuthorizationHeaders(token), 'content-type': upload.contentType },
    body: upload.body
  })
}

/**
 * Submit a draft with exactly one request (never retried) and return Gmail's answer unread; a
 * non-2xx answer is the action's usual provider failure.
 */
const submitGmailDraft = (input: {
  readonly token: string
  readonly target: GmailDraftTarget
  readonly content: GmailDraftContent
  readonly mime: string
  readonly errorCode: string
  readonly errorMessage: string
}) =>
  Effect.gen(function* () {
    const http = yield* ConnectorHttpClient

    const response = yield* http.request(
      gmailDraftWriteRequest(input.token, input.target, input.content, input.mime)
    )

    if (!isSuccessStatus(response.status)) {
      return yield* gmailProviderFailure(
        input.errorCode,
        input.errorMessage,
        response.status,
        response.body
      )
    }

    return ActionResult.success(response)
  })

/** `submitGmailDraft`, with Gmail's draft answer decoded as JSON. */
const writeGmailDraft = (input: Parameters<typeof submitGmailDraft>[0]) =>
  Effect.gen(function* () {
    const submitted = yield* submitGmailDraft(input)

    if (Predicate.isTagged(submitted, 'Failure')) return submitted

    return ActionResult.success(yield* decodeJsonResponse(GmailUnknownOutput, submitted.value))
  })

const sanitizeHeader = (value: string) => value.replaceAll('\r', ' ').replaceAll('\n', ' ').trim()

const hasOnlyAscii = (value: string) => /^[\u0000-\u007f]*$/.test(value)

const base64Encode = (value: string) => {
  const bytes = new TextEncoder().encode(value)
  let binary = ''

  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }

  return btoa(binary)
}

const encodeRfc2047 = (value: string) => {
  const safeValue = sanitizeHeader(value)

  return hasOnlyAscii(safeValue) ? safeValue : `=?UTF-8?B?${base64Encode(safeValue)}?=`
}

const encodeEmailAddress = (address: string) => {
  const safeAddress = sanitizeHeader(address)
  const { name, email } = mailboxOf(safeAddress)

  if (hasOnlyAscii(name)) return writtenAddress(safeAddress)

  const unquoted = /^"(.*)"$/u.exec(name)?.[1]?.replace(/\\(.)/gu, '$1') ?? name

  return `${encodeRfc2047(unquoted)} <${email}>`
}

const encodeAddressList = (addresses: ReadonlyArray<string>) =>
  addresses
    .flatMap(address => splitAddresses(address))
    .map(encodeEmailAddress)
    .join(', ')

const base64UrlEncode = (value: string) => {
  const bytes = new TextEncoder().encode(value)
  let binary = ''

  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }

  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

const headerValue = (message: GmailMessageOutput, name: string) =>
  message.payload?.headers?.find(header => header.name.toLowerCase() === name.toLowerCase())?.value

const sendAsEmailsFromOutput = (output: GmailListSendAsOutput) =>
  new Set(
    (output.sendAs ?? [])
      .flatMap(sendAs => (sendAs.sendAsEmail === undefined ? [] : [sendAs.sendAsEmail]))
      .map(extractEmailAddress)
      .filter(isEmailAddress)
  )

const fetchSendAsOutput = (token: string) =>
  Effect.gen(function* () {
    const http = yield* ConnectorHttpClient

    const response = yield* http.request(
      gmailRequest({ token, method: 'GET', path: '/users/me/settings/sendAs' })
    )

    if (!isSuccessStatus(response.status)) {
      return yield* gmailProviderFailure(
        'gmail_list_send_as_failed',
        'Gmail list send-as aliases failed',
        response.status,
        response.body
      )
    }

    const output = yield* decodeJsonResponse(GmailListSendAsOutput, response)

    return ActionResult.success(output)
  })

const fetchSendAsEmails = (token: string) =>
  Effect.gen(function* () {
    const result = yield* fetchSendAsOutput(token)

    return Match.value(result).pipe(
      Match.tag('Failure', current => current),
      Match.tag('Success', current => ActionResult.success(sendAsEmailsFromOutput(current.value))),
      Match.exhaustive
    )
  })

const validateFromAddress = (fromAddress: string, sendAsEmails: ReadonlySet<string>) => {
  const isOne = splitAddresses(fromAddress).length === 1

  if (isOne && sendAsEmails.has(extractEmailAddress(fromAddress)))
    return ActionResult.success(fromAddress)

  const available = [...sendAsEmails].sort().join(', ')
  const suffix = available === '' ? '' : ` Available addresses: ${available}`

  return ActionResult.failure({
    code: 'gmail_from_not_configured',
    message: `"${fromAddress}" is not a configured Gmail send-as address.${suffix}`
  })
}

const validateOptionalFromAddress = (token: string, fromAddress: string | undefined) =>
  Effect.gen(function* () {
    if (fromAddress === undefined) return ActionResult.success(undefined)

    const sendAsEmails = yield* fetchSendAsEmails(token)

    if (Predicate.isTagged(sendAsEmails, 'Failure')) return sendAsEmails

    return validateFromAddress(fromAddress, sendAsEmails.value)
  })

const detectReplyFromAddress = (
  original: GmailMessageOutput,
  sendAsEmails: ReadonlySet<string>
): string | undefined => {
  for (const headerName of ['Delivered-To', 'To', 'Cc']) {
    const header = headerValue(original, headerName)

    for (const address of splitAddresses(header)) {
      const email = extractEmailAddress(address)

      if (sendAsEmails.has(email)) return email
    }
  }

  return undefined
}

const headerAddresses = (message: GmailMessageOutput, name: string) =>
  splitAddresses(headerValue(message, name))
    .filter(address => isEmailAddress(extractEmailAddress(address)))
    .map(writtenAddress)

const uniqueAddresses = (addresses: ReadonlyArray<string>) => {
  const seen = new Set<string>()

  return addresses.filter(address => {
    const email = extractEmailAddress(address)

    if (seen.has(email)) return false

    seen.add(email)

    return true
  })
}

/**
 * Who a reply is addressed to. `to` is the sender: Reply-To, else From; for a message the owner
 * sent, its To recipients. From alone does not say the owner sent it (a contact form can send as
 * them), Gmail's `SENT` label does. `replyAll` puts the other To and Cc recipients in `cc`. The
 * owner's own addresses are left out, and used only when the reply would otherwise name nobody (a
 * note to self).
 *
 * Undefined when it is not known whom to answer: a message From the owner that Gmail did not send,
 * to others, without a Reply-To that names someone else. Its To list is answered only when
 * `replyAll` asks for everyone and no Reply-To is there unread.
 */
const replyRecipients = (
  original: GmailMessageOutput,
  ownEmails: ReadonlySet<string>,
  replyAll: boolean
) => {
  const isOwn = reachesOwner(ownEmails)

  const withoutOwn = (addresses: ReadonlyArray<string>) =>
    addresses.filter(address => !isOwn(address))

  const from = headerAddresses(original, 'From')
  const replyTo = headerAddresses(original, 'Reply-To')
  const originalTo = headerAddresses(original, 'To')
  const isFromOwner = from.length > 0 && from.every(isOwn)
  const recipients = withoutOwn([...originalTo, ...headerAddresses(original, 'Cc')])
  const isSent = original.labelIds?.includes('SENT') === true

  if (isFromOwner && !isSent && withoutOwn(replyTo).length === 0) {
    const isUnread = replyTo.length === 0 && headerValue(original, 'Reply-To') !== undefined

    if (recipients.length > 0 && (isUnread || !replyAll)) return undefined
  }

  const senders = !isFromOwner
    ? [replyTo, from]
    : isSent
      ? [originalTo, replyTo]
      : [replyTo, originalTo]

  const sender = senders.map(withoutOwn).find(addresses => addresses.length > 0) ?? []
  const others = replyAll ? recipients : []

  if (sender.length === 0 && others.length === 0)
    return { to: uniqueAddresses(replyTo.length > 0 ? replyTo : from), cc: [] }

  const to = uniqueAddresses(sender)

  return { to, cc: uniqueAddresses([...to, ...others]).slice(to.length) }
}

const replySubject = (subject: string | undefined) => {
  if (subject === undefined || subject.trim() === '') {
    return 'Re:'
  }

  return subject.toLowerCase().startsWith('re:') ? subject : `Re: ${subject}`
}

const runGmailDecodedAction = <A>(
  outputSchema: Schema.Schema<A> & { readonly DecodingServices: never },
  integration: Parameters<typeof resolveGoogleAccessToken>[0],
  request: (token: string) => ConnectorHttpRequest,
  errorCode: string,
  errorMessage: string,
  credentialSlot: CredentialSlot = GoogleGmailReadonlyOAuthCredentialSlot
) =>
  Effect.gen(function* () {
    const token = yield* resolveGoogleAccessToken(integration, credentialSlot)
    const http = yield* ConnectorHttpClient
    const response = yield* http.request(request(token))

    if (!isSuccessStatus(response.status)) {
      return yield* gmailProviderFailure(errorCode, errorMessage, response.status, response.body)
    }

    const output = yield* decodeJsonResponse(outputSchema, response)

    return ActionResult.success(output)
  })

const runGmailJsonAction = (
  integration: Parameters<typeof resolveGoogleAccessToken>[0],
  request: (token: string) => ConnectorHttpRequest,
  errorCode: string,
  errorMessage: string,
  credentialSlot: CredentialSlot = GoogleGmailReadonlyOAuthCredentialSlot
) =>
  runGmailDecodedAction(
    GmailUnknownOutput,
    integration,
    request,
    errorCode,
    errorMessage,
    credentialSlot
  )

/** `format`, then one `metadataHeaders` parameter per selected header name (in order). */
const gmailFormatParams = (input: {
  readonly format?: string | undefined
  readonly metadataHeaders?: ReadonlyArray<string> | undefined
}) => {
  const params = new URLSearchParams()
  appendSearchParam(params, 'format', input.format)

  for (const name of input.metadataHeaders ?? []) {
    params.append('metadataHeaders', name)
  }

  return params
}

export const gmailSearchAction = defineAction({
  id: 'gmail.search',
  description:
    'Search Gmail messages for the integration account. Optional isRead/isFlagged filters are composed into the Gmail query as is:read/is:unread and is:starred/-is:starred.',
  inputSchema: GmailSearchInput,
  outputSchema: GmailSearchOutput,
  execute: ({ integration, input }) =>
    Effect.gen(function* () {
      const token = yield* resolveGoogleAccessToken(
        integration,
        GoogleGmailReadonlyOAuthCredentialSlot
      )

      const http = yield* ConnectorHttpClient
      const params = new URLSearchParams()
      appendSearchParam(params, 'q', composeGmailQuery(input))
      appendNumberSearchParam(params, 'maxResults', input.maxResults)
      const query = params.toString()
      const url = `${googleGmailApiBaseUrl}/users/me/messages${query === '' ? '' : `?${query}`}`

      const response = yield* http.request(
        ConnectorHttpRequest.make({
          method: 'GET',
          url,
          headers: googleAuthorizationHeaders(token)
        })
      )

      if (!isSuccessStatus(response.status)) {
        return yield* providerFailureFromResponse({
          code: 'gmail_search_failed',
          message: 'Gmail search failed',
          status: response.status,
          body: response.body
        })
      }

      const output = yield* decodeJsonResponse(GmailSearchOutput, response)

      return ActionResult.success(output)
    })
})

export const gmailGetMessageAction = defineAction({
  id: 'gmail.get_message',
  description:
    "Get a Gmail message by id for the integration account. With format 'metadata', optional metadataHeaders (1 to 50 header names, such as From and Subject) limits payload.headers to those headers; metadataHeaders with any other format is rejected.",
  inputSchema: GmailGetMessageInput,
  outputSchema: GmailMessageOutput,
  execute: ({ integration, input }) =>
    Effect.gen(function* () {
      const token = yield* resolveGoogleAccessToken(
        integration,
        GoogleGmailReadonlyOAuthCredentialSlot
      )

      const http = yield* ConnectorHttpClient
      const query = gmailFormatParams(input).toString()
      const url = `${googleGmailApiBaseUrl}/users/me/messages/${encodeURIComponent(input.id)}${query === '' ? '' : `?${query}`}`

      const response = yield* http.request(
        ConnectorHttpRequest.make({
          method: 'GET',
          url,
          headers: googleAuthorizationHeaders(token)
        })
      )

      if (!isSuccessStatus(response.status)) {
        return yield* providerFailureFromResponse({
          code: 'gmail_get_message_failed',
          message: 'Gmail get message failed',
          status: response.status,
          body: response.body
        })
      }

      const output = yield* decodeJsonResponse(GmailMessageWire, response)

      return ActionResult.success(withGmailReadState(output))
    })
})

export const gmailListAction = defineAction({
  id: 'gmail.list',
  description:
    'List Gmail messages for the integration account. Optional isRead/isFlagged filters are composed into the Gmail query; labelId, page token, and limits are preserved.',
  inputSchema: GmailListInput,
  outputSchema: GmailUnknownOutput,
  execute: ({ integration, input }) =>
    runGmailJsonAction(
      integration,
      token => {
        const params = new URLSearchParams()
        appendSearchParam(params, 'q', composeGmailQuery(input))
        appendSearchParam(params, 'labelIds', input.labelId)
        appendNumberSearchParam(params, 'maxResults', input.maxResults)
        appendSearchParam(params, 'pageToken', input.pageToken)
        const query = params.toString()

        return gmailRequest({
          token,
          method: 'GET',
          path: `/users/me/messages${query === '' ? '' : `?${query}`}`
        })
      },
      'gmail_list_failed',
      'Gmail list failed'
    )
})

export const gmailListThreadsAction = defineAction({
  id: 'gmail.list_threads',
  description:
    'List Gmail threads (id, snippet, historyId) for the integration account, one page at a time. Optional isRead/isFlagged filters are composed into the Gmail query as is:read/is:unread and is:starred/-is:starred; labelId, maxResults, and pageToken (the previous nextPageToken) are passed through. Read messages with gmail.get_thread.',
  inputSchema: GmailListThreadsInput,
  outputSchema: GmailListThreadsOutput,
  execute: ({ integration, input }) =>
    runGmailDecodedAction(
      GmailListThreadsOutput,
      integration,
      token => {
        const params = new URLSearchParams()
        appendSearchParam(params, 'q', composeGmailQuery(input))
        appendSearchParam(params, 'labelIds', input.labelId)
        appendNumberSearchParam(params, 'maxResults', input.maxResults)
        appendSearchParam(params, 'pageToken', input.pageToken)
        const query = params.toString()

        return gmailRequest({
          token,
          method: 'GET',
          path: `/users/me/threads${query === '' ? '' : `?${query}`}`
        })
      },
      'gmail_list_threads_failed',
      'Gmail list threads failed'
    )
})

export const gmailListDraftsAction = defineAction({
  id: 'gmail.list_drafts',
  description: 'List Gmail drafts for the integration account.',
  inputSchema: GmailListInput,
  outputSchema: GmailUnknownOutput,
  execute: ({ integration, input }) =>
    runGmailJsonAction(
      integration,
      token => {
        const params = new URLSearchParams()
        appendSearchParam(params, 'q', input.query)
        appendNumberSearchParam(params, 'maxResults', input.maxResults)
        appendSearchParam(params, 'pageToken', input.pageToken)
        const query = params.toString()

        return gmailRequest({
          token,
          method: 'GET',
          path: `/users/me/drafts${query === '' ? '' : `?${query}`}`
        })
      },
      'gmail_list_drafts_failed',
      'Gmail list drafts failed',
      GoogleGmailComposeOAuthCredentialSlot
    )
})

export const gmailGetThreadAction = defineAction({
  id: 'gmail.get_thread',
  description:
    "Get normalized Gmail thread messages; full adds decoded bodies. With format 'metadata', optional metadataHeaders (1 to 50 header names, such as From and List-Unsubscribe) asks Gmail for only those headers and each message keeps exactly them instead of the default conversation headers (From, To, Cc, Bcc, Subject, Date, Message-ID, ...); metadataHeaders with any other format is rejected. Attachments are metadata-only; fetch entries with attachmentId via gmail.get_attachment.",
  inputSchema: GmailGetThreadInput,
  outputSchema: GmailThreadOutput,
  execute: ({ integration, input }) =>
    Effect.gen(function* () {
      const token = yield* resolveGoogleAccessToken(
        integration,
        GoogleGmailReadonlyOAuthCredentialSlot
      )

      const http = yield* ConnectorHttpClient
      const params = gmailFormatParams(input)

      const response = yield* http.request(
        gmailRequest({
          token,
          method: 'GET',
          path: `/users/me/threads/${encodeURIComponent(input.threadId)}?${params.toString()}`
        })
      )

      if (!isSuccessStatus(response.status)) {
        return yield* gmailProviderFailure(
          'gmail_get_thread_failed',
          'Gmail get thread failed',
          response.status,
          response.body
        )
      }

      const output = yield* decodeJsonResponse(GmailThreadWireOutput, response)

      return ActionResult.success(normalizeGmailThread(output, input.metadataHeaders))
    })
})

export const gmailListLabelsAction = defineAction({
  id: 'gmail.list_labels',
  description: 'List Gmail labels.',
  inputSchema: Schema.Struct({}),
  outputSchema: GmailUnknownOutput,
  execute: ({ integration }) =>
    runGmailJsonAction(
      integration,
      token => gmailRequest({ token, method: 'GET', path: '/users/me/labels' }),
      'gmail_list_labels_failed',
      'Gmail list labels failed'
    )
})

export const gmailCreateLabelAction = defineAction({
  id: 'gmail.create_label',
  description: 'Create a Gmail user label.',
  access: 'write',
  inputSchema: GmailCreateLabelInput,
  outputSchema: GmailLabel,
  execute: ({ integration, input }) =>
    Effect.gen(function* () {
      const token = yield* resolveGoogleAccessToken(
        integration,
        GoogleGmailModifyOAuthCredentialSlot
      )

      const http = yield* ConnectorHttpClient

      const response = yield* http.request(
        gmailRequest({
          token,
          method: 'POST',
          path: '/users/me/labels',
          body: {
            name: input.name,
            messageListVisibility: input.messageListVisibility,
            labelListVisibility: input.labelListVisibility
          }
        })
      )

      if (!isSuccessStatus(response.status)) {
        return yield* gmailProviderFailure(
          'gmail_create_label_failed',
          'Gmail create label failed',
          response.status,
          response.body
        )
      }

      const output = yield* decodeJsonResponse(GmailLabel, response)

      return ActionResult.success(output)
    })
})

export const gmailGetLabelAction = defineAction({
  id: 'gmail.get_label',
  description: 'Get a Gmail label by id.',
  access: 'read',
  inputSchema: GmailLabelIdInput,
  outputSchema: GmailLabel,
  execute: ({ integration, input }) =>
    Effect.gen(function* () {
      const token = yield* resolveGoogleAccessToken(
        integration,
        GoogleGmailReadonlyOAuthCredentialSlot
      )

      const http = yield* ConnectorHttpClient

      const response = yield* http.request(
        gmailRequest({
          token,
          method: 'GET',
          path: `/users/me/labels/${encodeURIComponent(input.id)}`
        })
      )

      if (!isSuccessStatus(response.status)) {
        return yield* gmailProviderFailure(
          'gmail_get_label_failed',
          'Gmail get label failed',
          response.status,
          response.body
        )
      }

      const output = yield* decodeJsonResponse(GmailLabel, response)

      return ActionResult.success(output)
    })
})

export const gmailUpdateLabelAction = defineAction({
  id: 'gmail.update_label',
  description:
    'Rename a Gmail user label or update its visibility. System labels cannot be renamed.',
  access: 'write',
  inputSchema: GmailUpdateLabelActionInput,
  outputSchema: GmailLabel,
  execute: ({ integration, input }) =>
    Effect.gen(function* () {
      const token = yield* resolveGoogleAccessToken(
        integration,
        GoogleGmailModifyOAuthCredentialSlot
      )

      const http = yield* ConnectorHttpClient

      const response = yield* http.request(
        gmailRequest({
          token,
          method: 'PATCH',
          path: `/users/me/labels/${encodeURIComponent(input.id)}`,
          body: {
            name: input.name,
            messageListVisibility: input.messageListVisibility,
            labelListVisibility: input.labelListVisibility
          }
        })
      )

      if (!isSuccessStatus(response.status)) {
        return yield* gmailProviderFailure(
          'gmail_update_label_failed',
          'Gmail update label failed',
          response.status,
          response.body
        )
      }

      const output = yield* decodeJsonResponse(GmailLabel, response)

      return ActionResult.success(output)
    })
})

export const gmailDeleteLabelAction = defineAction({
  id: 'gmail.delete_label',
  description: 'Delete a Gmail user label. System labels cannot be deleted.',
  access: 'destructive',
  inputSchema: GmailLabelIdInput,
  outputSchema: GmailDeleteLabelOutput,
  execute: ({ integration, input }) =>
    Effect.gen(function* () {
      const token = yield* resolveGoogleAccessToken(
        integration,
        GoogleGmailModifyOAuthCredentialSlot
      )

      const http = yield* ConnectorHttpClient

      const response = yield* http.request(
        gmailRequest({
          token,
          method: 'DELETE',
          path: `/users/me/labels/${encodeURIComponent(input.id)}`
        })
      )

      if (!isSuccessStatus(response.status)) {
        return yield* gmailProviderFailure(
          'gmail_delete_label_failed',
          'Gmail delete label failed',
          response.status,
          response.body
        )
      }

      // Gmail answers label deletes with 204 and an empty body: no JSON to decode.
      return ActionResult.success(GmailDeleteLabelOutput.make({ id: input.id, deleted: true }))
    })
})

export const gmailModifyLabelsAction = defineAction({
  id: 'gmail.modify_labels',
  description: 'Add or remove labels on a Gmail message.',
  access: 'write',
  inputSchema: GmailModifyLabelsInput,
  outputSchema: GmailUnknownOutput,
  execute: ({ integration, input }) =>
    runGmailJsonAction(
      integration,
      token =>
        gmailRequest({
          token,
          method: 'POST',
          path: `/users/me/messages/${encodeURIComponent(input.messageId)}/modify`,
          body: { addLabelIds: input.addLabelIds, removeLabelIds: input.removeLabelIds }
        }),
      'gmail_modify_labels_failed',
      'Gmail modify labels failed',
      GoogleGmailModifyOAuthCredentialSlot
    )
})

export const gmailSetStarredAction = defineAction({
  id: 'gmail.set_starred',
  description:
    'Star (isStarred: true) or unstar (isStarred: false) a Gmail message via the STARRED system label.',
  access: 'write',
  inputSchema: GmailSetStarredInput,
  outputSchema: GmailUnknownOutput,
  execute: ({ integration, input }) =>
    runGmailJsonAction(
      integration,
      token =>
        gmailRequest({
          token,
          method: 'POST',
          path: `/users/me/messages/${encodeURIComponent(input.messageId)}/modify`,
          body: input.isStarred ? { addLabelIds: ['STARRED'] } : { removeLabelIds: ['STARRED'] }
        }),
      'gmail_set_starred_failed',
      'Gmail set starred failed',
      GoogleGmailModifyOAuthCredentialSlot
    )
})

export const gmailTrashAction = defineAction({
  id: 'gmail.trash',
  description: 'Move a Gmail message to trash.',
  inputSchema: GmailMessageIdInput,
  outputSchema: GmailUnknownOutput,
  execute: ({ integration, input }) =>
    runGmailJsonAction(
      integration,
      token =>
        gmailRequest({
          token,
          method: 'POST',
          path: `/users/me/messages/${encodeURIComponent(input.messageId)}/trash`
        }),
      'gmail_trash_failed',
      'Gmail trash failed',
      GoogleGmailModifyOAuthCredentialSlot
    )
})

export const gmailUntrashAction = defineAction({
  id: 'gmail.untrash',
  description: 'Restore a Gmail message from trash.',
  inputSchema: GmailMessageIdInput,
  outputSchema: GmailUnknownOutput,
  execute: ({ integration, input }) =>
    runGmailJsonAction(
      integration,
      token =>
        gmailRequest({
          token,
          method: 'POST',
          path: `/users/me/messages/${encodeURIComponent(input.messageId)}/untrash`
        }),
      'gmail_untrash_failed',
      'Gmail untrash failed',
      GoogleGmailModifyOAuthCredentialSlot
    )
})

/**
 * The token a submission sends with: the credential's own send authority, re-resolved through the
 * send slot so strict host resolvers can enforce an existing grant. Shared by `gmail.send_message`
 * and `sendGmailMimeStreamed`.
 */
const gmailSendToken = (integration: ConnectorIntegration) =>
  Effect.gen(function* () {
    // Scope inspection is not authorization. Re-resolve through the selected operation
    // slot so strict host resolvers can enforce an existing sufficient grant, including
    // compose-only credentials, without requesting additional consent.
    const credential = yield* resolveCredential(integration, GoogleOAuthCredentialSlot)

    const sendScope = Predicate.isTagged(credential, 'OAuthCredential')
      ? [
          googleGmailSendScope,
          googleGmailComposeScope,
          googleGmailModifyScope,
          'https://mail.google.com/'
        ].find(scope => credential.scopes?.includes(scope))
      : undefined

    const slot =
      sendScope === undefined || sendScope === googleGmailSendScope
        ? GoogleGmailSendOAuthCredentialSlot
        : CredentialSlot.make({
            id: GoogleGmailSendOAuthCredentialSlot.id,
            kind: 'oauth',
            requiredScopes: [sendScope]
          })

    return yield* resolveGoogleAccessToken(integration, slot)
  })

export const gmailSendMessageAction = defineAction({
  id: 'gmail.send_message',
  description:
    'Submit a complete host-generated base64url MIME message to Gmail. The decoded MIME must be at most 35 MiB. Success is submission, not delivery. For replies, the host supplies matching Subject, In-Reply-To and References headers plus threadId. Never automatically retry an unconfirmed send.',
  access: 'destructive',
  // Recheck fields of mutable decoded instances on the typed path as well.
  inputSchema: Schema.Struct(GmailSendMessageInput.fields),
  outputSchema: GmailSendMessageOutput,
  execute: ({ integration, input }) =>
    Effect.gen(function* () {
      const decoded = planGmailSend(input.raw)

      if (Result.isFailure(decoded)) {
        return yield* Effect.fail(
          new ConnectorError({
            cause: 'validation_failed',
            connectorId: integration.connectorId,
            actionId: 'gmail.send_message',
            message: gmailSendRejectionMessages[decoded.failure],
            underlying: { outcome: 'rejected', retryable: false, reason: decoded.failure }
          })
        )
      }

      const request = yield* Effect.sync(() =>
        GmailSendPlan.$match(decoded.success, {
          JsonRaw: () => ({
            url: `${googleGmailApiBaseUrl}/users/me/messages/send`,
            contentType: 'application/json',
            body: JSON.stringify(input)
          }),
          MultipartUpload: ({ mime }) => {
            const upload = gmailMultipartSendBody(mime, input.threadId)

            return { url: gmailSendUploadUrl, contentType: upload.contentType, body: upload.body }
          }
        })
      )

      const token = yield* gmailSendToken(integration)
      const http = yield* ConnectorHttpClient

      return yield* Effect.gen(function* () {
        // Exactly one request: never resumable, never retried.
        const response = yield* http.request(
          ConnectorHttpRequest.make({
            method: 'POST',
            url: request.url,
            headers: { ...googleAuthorizationHeaders(token), 'content-type': request.contentType },
            body: request.body
          })
        )

        if (!isSuccessStatus(response.status)) {
          const rejected = [400, 401, 403, 404, 405, 413, 415, 422, 429].includes(response.status)

          return ActionResult.failure({
            code: rejected ? 'gmail_send_message_rejected' : 'gmail_send_message_unknown',
            message: rejected
              ? 'Gmail rejected the submission. Do not automatically resend.'
              : 'Gmail submission was not confirmed. Reconcile before considering another send.',
            status: response.status,
            underlying: { outcome: rejected ? 'rejected' : 'unknown', retryable: false }
          })
        }

        const message = yield* decodeJsonResponse(GmailSentMessage, response)

        return ActionResult.success(GmailSendMessageOutput.make({ accepted: true, ...message }))
      }).pipe(
        Effect.mapError(
          error =>
            new ConnectorError({
              cause: error.cause,
              connectorId: integration.connectorId,
              actionId: 'gmail.send_message',
              message:
                'Gmail submission was not confirmed. Reconcile before considering another send.',
              underlying: { outcome: 'unknown', retryable: false }
            })
        )
      )
    })
})

const gmailDraftBodyGuidance =
  'The body is plain text unless contentType is "html": write each paragraph as one line (never wrap lines by hand) and separate paragraphs with a blank line. Plain text is sent with an HTML rendering of it, so Gmail keeps the lines unwrapped when the draft is sent.'

const gmailDraftAttachmentGuidance =
  'Optional attachments (at most 10, at most 25 MiB in total) each take filename (a file name, not a path), mimeType (type/subtype without parameters; not multipart/* or message/*), and contentBase64 (padded standard base64, as gmail.get_attachment returns it).'

export const gmailDraftComposeAction = defineAction({
  id: 'gmail.draft_compose',
  description: `Create a Gmail draft message. ${gmailDraftBodyGuidance} ${gmailDraftAttachmentGuidance}`,
  inputSchema: GmailDraftComposeInput,
  outputSchema: GmailUnknownOutput,
  execute: ({ integration, input }) =>
    Effect.gen(function* () {
      const content = yield* gmailDraftContent(integration, 'gmail.draft_compose', input)
      const mime = gmailDraftMessageMime(draftHeaderLines(input), content)

      yield* rejectOversizedGmailDraft(integration, 'gmail.draft_compose', content, mime)

      const token = yield* resolveGoogleAccessToken(
        integration,
        GoogleGmailComposeOAuthCredentialSlot
      )

      const fromValidation = yield* validateOptionalFromAddress(token, input.from)

      if (Predicate.isTagged(fromValidation, 'Failure')) return fromValidation

      return yield* writeGmailDraft({
        token,
        target: GmailDraftTarget.Create({}),
        content,
        mime,
        errorCode: 'gmail_draft_compose_failed',
        errorMessage: 'Gmail draft compose failed'
      })
    })
})

export const gmailDraftUpdateAction = defineAction({
  id: 'gmail.draft_update',
  description: `Update a Gmail draft message. The update replaces the whole message, so attachments not sent again are removed. ${gmailDraftBodyGuidance} ${gmailDraftAttachmentGuidance}`,
  inputSchema: GmailDraftUpdateInput,
  outputSchema: GmailUnknownOutput,
  execute: ({ integration, input }) =>
    Effect.gen(function* () {
      const content = yield* gmailDraftContent(integration, 'gmail.draft_update', input)
      const mime = gmailDraftMessageMime(draftHeaderLines(input), content)

      yield* rejectOversizedGmailDraft(integration, 'gmail.draft_update', content, mime)

      const token = yield* resolveGoogleAccessToken(
        integration,
        GoogleGmailComposeOAuthCredentialSlot
      )

      const fromValidation = yield* validateOptionalFromAddress(token, input.from)

      if (Predicate.isTagged(fromValidation, 'Failure')) return fromValidation

      return yield* writeGmailDraft({
        token,
        target: GmailDraftTarget.Update({ draftId: input.draftId }),
        content,
        mime,
        errorCode: 'gmail_draft_update_failed',
        errorMessage: 'Gmail draft update failed'
      })
    })
})

export const gmailDraftDeleteAction = defineAction({
  id: 'gmail.draft_delete',
  description: 'Delete a Gmail draft.',
  inputSchema: GmailDraftIdInput,
  outputSchema: GmailUnknownOutput,
  execute: ({ integration, input }) =>
    Effect.gen(function* () {
      const token = yield* resolveGoogleAccessToken(
        integration,
        GoogleGmailComposeOAuthCredentialSlot
      )

      const http = yield* ConnectorHttpClient

      const response = yield* http.request(
        gmailRequest({
          token,
          method: 'DELETE',
          path: `/users/me/drafts/${encodeURIComponent(input.draftId)}`
        })
      )

      if (!isSuccessStatus(response.status)) {
        return yield* gmailProviderFailure(
          'gmail_draft_delete_failed',
          'Gmail draft delete failed',
          response.status,
          response.body
        )
      }

      // Gmail answers draft deletes with 204 and an empty body: no JSON to decode.
      return ActionResult.success({ id: input.draftId, deleted: true })
    })
})

/**
 * A reply draft's recipients (`replyRecipients`), header lines and thread, from the original
 * message, the account's profile and its send-as aliases; or the failure the reply returns.
 * Shared by `gmail.draft_reply` and `replyGmailDraftStreamed`.
 */
const gmailDraftReplyEnvelope = (
  token: string,
  input: {
    readonly messageId: string
    readonly from?: string | undefined
    readonly replyAll?: boolean | undefined
  }
) =>
  Effect.gen(function* () {
    const http = yield* ConnectorHttpClient

    const messageResponse = yield* http.request(
      gmailRequest({
        token,
        method: 'GET',
        path: `/users/me/messages/${encodeURIComponent(input.messageId)}?format=metadata`
      })
    )

    if (!isSuccessStatus(messageResponse.status)) {
      return yield* gmailProviderFailure(
        'gmail_draft_reply_failed',
        'Gmail draft reply failed',
        messageResponse.status,
        messageResponse.body
      )
    }

    const profileResponse = yield* http.request(
      gmailRequest({ token, method: 'GET', path: '/users/me/profile' })
    )

    if (!isSuccessStatus(profileResponse.status)) {
      return yield* gmailProviderFailure(
        'gmail_draft_reply_failed',
        'Gmail draft reply failed',
        profileResponse.status,
        profileResponse.body
      )
    }

    const original = withGmailReadState(
      yield* decodeJsonResponse(GmailMessageWire, messageResponse)
    )

    const profile = yield* decodeJsonResponse(
      Schema.Struct({ emailAddress: Schema.optional(Schema.String) }),
      profileResponse
    )

    const requestedFrom = input.from

    // No draft without the aliases: the owner would be taken for someone to answer.
    const sendAsEmails = yield* fetchSendAsEmails(token)

    if (Predicate.isTagged(sendAsEmails, 'Failure')) return sendAsEmails

    // Gmail always lists the account's own address: an empty list is an answer that says nothing.
    if (sendAsEmails.value.size === 0) {
      return ActionResult.failure({
        code: 'gmail_list_send_as_failed',
        message: 'Gmail list send-as aliases failed: the answer named no address'
      })
    }

    if (requestedFrom !== undefined) {
      const fromValidation = validateFromAddress(requestedFrom, sendAsEmails.value)

      if (Predicate.isTagged(fromValidation, 'Failure')) return fromValidation
    }

    const ownEmails = new Set([
      ...sendAsEmails.value,
      ...(profile.emailAddress === undefined ? [] : [extractEmailAddress(profile.emailAddress)])
    ])

    const fromAddress = requestedFrom ?? detectReplyFromAddress(original, sendAsEmails.value)

    const recipients = replyRecipients(original, ownEmails, input.replyAll === true)

    if (recipients === undefined) {
      return ActionResult.failure({
        code: 'gmail_draft_reply_failed',
        message:
          'Gmail draft reply failed: the original is From the user but was not sent with this Gmail account, and has no Reply-To naming whom to answer. No draft was written. Compose a draft to the right address instead.'
      })
    }

    const { to, cc } = recipients

    const messageId = headerValue(original, 'Message-ID')

    const references = [headerValue(original, 'References'), messageId]
      .filter((value): value is string => value !== undefined && value.trim() !== '')
      .join(' ')

    return ActionResult.success({
      to,
      cc,
      headers: draftHeaderLines({
        to,
        cc,
        subject: replySubject(headerValue(original, 'Subject')),
        from: fromAddress,
        inReplyTo: messageId,
        references: references === '' ? undefined : references
      }),
      threadId: original.threadId
    })
  })

/**
 * The reply's output: Gmail's draft answer and the recipients the draft was written with. An
 * accepted write whose answer cannot be read, or names no draft, is an unknown outcome: the draft
 * may exist.
 */
const gmailDraftReplyResult = (
  integration: ConnectorIntegration,
  submitted: ActionResult<ConnectorHttpResponse>,
  { to, cc }: { readonly to: ReadonlyArray<string>; readonly cc: ReadonlyArray<string> }
) =>
  Effect.gen(function* () {
    if (Predicate.isTagged(submitted, 'Failure')) return submitted

    const draft = yield* decodeJsonResponse(GmailWrittenDraft, submitted.value).pipe(
      Effect.mapError(() =>
        connectorError(
          integration,
          'gmail.draft_reply',
          'The Gmail draft write was not confirmed. Check the drafts before trying again.',
          { outcome: 'unknown', retryable: false }
        )
      )
    )

    return ActionResult.success(GmailDraftReplyOutput.make({ ...draft, to, cc }))
  })

const gmailDraftReplyRecipientGuidance =
  "By default it answers only the sender: To is the original's Reply-To, else its From; for a message the user sent, its To recipients. Set replyAll to true to answer everyone: the other To and Cc recipients then go in Cc. The user's own addresses are left out. The output's to and cc are the draft's recipients."

export const gmailDraftReplyAction = defineAction({
  id: 'gmail.draft_reply',
  description: `Create a Gmail reply draft. ${gmailDraftReplyRecipientGuidance} ${gmailDraftBodyGuidance} ${gmailDraftAttachmentGuidance}`,
  inputSchema: GmailDraftReplyInput,
  outputSchema: GmailDraftReplyOutput,
  execute: ({ integration, input }) =>
    Effect.gen(function* () {
      const content = yield* gmailDraftContent(integration, 'gmail.draft_reply', input)

      // The reply headers come from the original message: check the body MIME before any request,
      // and the whole message again once its headers are known.
      yield* rejectOversizedGmailDraft(integration, 'gmail.draft_reply', content, content.bodyMime)

      const token = yield* resolveGoogleAccessToken(
        integration,
        GoogleGmailDraftReplyOAuthCredentialSlot
      )

      const envelope = yield* gmailDraftReplyEnvelope(token, input)

      if (Predicate.isTagged(envelope, 'Failure')) return envelope

      const mime = gmailDraftMessageMime(envelope.value.headers, content)

      yield* rejectOversizedGmailDraft(integration, 'gmail.draft_reply', content, mime)

      const submitted = yield* submitGmailDraft({
        token,
        target: GmailDraftTarget.Create({ threadId: envelope.value.threadId }),
        content,
        mime,
        errorCode: 'gmail_draft_reply_failed',
        errorMessage: 'Gmail draft reply failed'
      })

      return yield* gmailDraftReplyResult(integration, submitted, envelope.value)
    })
})

// --------------------------------------------------------------------------
// Streamed submissions (host-only): a message whose attachments a host streams
// --------------------------------------------------------------------------

/** Most response bytes a streamed submission keeps: Gmail's message or draft resource JSON. */
const gmailStreamedResponseMaxBytes = 1024 * 1024

const gmailStreamedErrorBodyMaxBytes = 64 * 1024

const streamedTextDecoder = new TextDecoder()

const connectorError = (
  integration: ConnectorIntegration,
  actionId: string,
  message: string,
  underlying: unknown,
  cause: ConnectorError['cause'] = 'validation_failed'
) =>
  new ConnectorError({ cause, connectorId: integration.connectorId, actionId, message, underlying })

/**
 * A streamed upload this connector refused before Gmail had all of it (the request aborted, or
 * never sent when the host collects the body first), so nothing was submitted: the message held
 * the upload's boundary (`invalid_input`), a body was not its declared size (`partial_content`),
 * or a body gave a chunk that is not a `Uint8Array` (`invalid_chunk`).
 */
class GmailUploadRefused extends Data.TaggedError('GmailUploadRefused')<{
  readonly reason: 'invalid_input' | 'partial_content' | 'invalid_chunk'
}> {}

/**
 * `body` held to exactly its size: more or fewer bytes are refused (`partial_content`), a chunk
 * that is not bytes too (`invalid_chunk`).
 */
const exactGmailBody = <E>(
  body: ConnectorUploadBody<E>
): Stream.Stream<Uint8Array, E | GmailUploadRefused> =>
  checkedBody<E | GmailUploadRefused>(
    body.stream,
    { maxBytes: body.size, length: body.size },
    code =>
      new GmailUploadRefused({
        reason: code === 'transport_failed' ? 'invalid_chunk' : 'partial_content'
      })
  )

/**
 * The resource metadata and the message as one `multipart/related` upload body, its size known
 * in UTF-8 bytes (the metadata may hold non-ASCII ids): the JSON part, then the message as
 * `message/rfc822` (exactly the held upload's layout). The message is held to its size, and the
 * boundary is random; a message that turns out to hold it, or another size, is refused
 * (`GmailUploadRefused`: the request aborted, nothing submitted), so the parts can never be read
 * apart wrongly.
 */
const gmailRelatedUpload = <E>(
  boundaryPrefix: string,
  metadata: GmailUploadMetadata,
  mime: ConnectorUploadBody<E>
) => {
  const json = JSON.stringify(metadata)
  const boundary = gmailMultipartBoundary(boundaryPrefix, [json])

  const head = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    json,
    `--${boundary}`,
    'Content-Type: message/rfc822',
    '',
    ''
  ].join('\r\n')

  const encoder = new TextEncoder()
  const headBytes = encoder.encode(head)
  const tailBytes = encoder.encode(`\r\n--${boundary}--`)
  const marker = encoder.encode(boundary)

  // The boundary searched for across chunk edges: the last bytes of one chunk kept for the next.
  const guarded = Stream.unwrap(
    Effect.sync(() => {
      let kept = new Uint8Array(0)

      return exactGmailBody(mime).pipe(
        Stream.mapEffect(chunk => {
          const window = new Uint8Array(kept.byteLength + chunk.byteLength)

          window.set(kept, 0)
          window.set(chunk, kept.byteLength)
          kept = window.slice(Math.max(0, window.byteLength - marker.byteLength + 1))

          return containsBytes(window, marker)
            ? Effect.fail(new GmailUploadRefused({ reason: 'invalid_input' }))
            : Effect.succeed(chunk)
        })
      )
    })
  )

  return {
    contentType: `multipart/related; boundary=${boundary}`,
    body: {
      size: headBytes.byteLength + mime.size + tailBytes.byteLength,
      stream: Stream.succeed(headBytes).pipe(
        Stream.concat(guarded),
        Stream.concat(Stream.succeed(tailBytes))
      )
    }
  }
}

const containsBytes = (haystack: Uint8Array, needle: Uint8Array) => {
  outer: for (let start = 0; start + needle.byteLength <= haystack.byteLength; start += 1) {
    for (let index = 0; index < needle.byteLength; index += 1)
      if (haystack[start + index] !== needle[index]) continue outer

    return true
  }

  return false
}

/**
 * Host-only twin of `gmail.send_message` for a message the host streams (`mime`: its exact bytes,
 * any 8-bit MIME, of known size), so a message with large attachments is never held: the same
 * send authority and 35 MiB cap (checked on `mime.size` before anything is read), then exactly one
 * multipart media upload through `ConnectorBinaryWriteHttpClient` (`requestStream` when the host
 * has it), never resumable, never retried. `threadId` is checked as the action's. Outcomes as the
 * action's: `gmail_send_message_rejected` for the statuses it treats as definitive,
 * `gmail_send_message_unknown` otherwise; a transport failure is an unknown-outcome
 * `ConnectorError`. A message that is not `mime.size` bytes, holds the upload's boundary or gives
 * a chunk that is not bytes is a rejected `ConnectorError` (`partial_content`, `invalid_input`,
 * `invalid_chunk`): the request was aborted, or never sent, so nothing was submitted. A body that
 * fails fails the call with its own `E`: the request was aborted before its end, so Gmail never
 * had the whole message.
 */
export const sendGmailMimeStreamed = <E>(
  integration: ConnectorIntegration,
  input: { readonly mime: ConnectorUploadBody<E>; readonly threadId?: string | undefined }
) =>
  Effect.gen(function* () {
    const actionId = 'gmail.send_message'

    const thread = yield* Schema.decodeUnknownEffect(
      Schema.Struct({ threadId: GmailSendMessageInput.fields.threadId })
    )(input.threadId === undefined ? {} : { threadId: input.threadId }).pipe(
      Effect.mapError(error =>
        connectorError(integration, actionId, 'Invalid input for action: gmail.send_message', error)
      )
    )

    if (!Number.isSafeInteger(input.mime.size) || input.mime.size < 0)
      return yield* Effect.fail(
        connectorError(integration, actionId, 'Invalid input for action: gmail.send_message', {
          outcome: 'rejected',
          retryable: false,
          reason: 'invalid_encoding'
        })
      )

    if (input.mime.size > gmailSendMessageMaxBytes)
      return yield* Effect.fail(
        connectorError(integration, actionId, gmailSendRejectionMessages.too_large, {
          outcome: 'rejected',
          retryable: false,
          reason: 'too_large'
        })
      )

    const token = yield* gmailSendToken(integration)

    const upload = gmailRelatedUpload(
      'yolk_gmail_send_',
      thread.threadId === undefined ? {} : { threadId: thread.threadId },
      input.mime
    )

    const response = yield* sendUploadContent(
      {
        method: 'POST',
        url: gmailSendUploadUrl,
        headers: { ...googleAuthorizationHeaders(token), 'content-type': upload.contentType },
        maxUploadBytes: upload.body.size,
        maxBytes: gmailStreamedResponseMaxBytes,
        maxErrorBodyBytes: gmailStreamedErrorBodyMaxBytes,
        successStatuses: [200, 201],
        redirect: 'manual',
        credentials: 'omit'
      },
      { body: upload.body }
    ).pipe(
      Effect.mapError(error =>
        isUploadRefused(error)
          ? connectorError(
              integration,
              actionId,
              `Gmail submission refused before sending: ${refusedReason[error.reason]}. Nothing was sent.`,
              { outcome: 'rejected', retryable: false, reason: error.reason }
            )
          : isFileTransferError(error)
            ? connectorError(
                integration,
                actionId,
                'Gmail submission was not confirmed. Reconcile before considering another send.',
                { outcome: 'unknown', retryable: false },
                'transport_failed'
              )
            : error
      )
    )

    if (!isSuccessStatus(response.status)) {
      const rejected = [400, 401, 403, 404, 405, 413, 415, 422, 429].includes(response.status)

      return ActionResult.failure({
        code: rejected ? 'gmail_send_message_rejected' : 'gmail_send_message_unknown',
        message: rejected
          ? 'Gmail rejected the submission. Do not automatically resend.'
          : 'Gmail submission was not confirmed. Reconcile before considering another send.',
        status: response.status,
        underlying: { outcome: rejected ? 'rejected' : 'unknown', retryable: false }
      })
    }

    const message = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(GmailSentMessage))(
      streamedTextDecoder.decode(response.bytes)
    ).pipe(
      Effect.mapError(error =>
        connectorError(
          integration,
          actionId,
          'Gmail submission was not confirmed. Reconcile before considering another send.',
          { outcome: 'unknown', retryable: false, error },
          'transport_failed'
        )
      )
    )

    return ActionResult.success(GmailSendMessageOutput.make({ accepted: true, ...message }))
  })

/** An attachment a host streams into a draft (its stored file, read as it is sent). */
export type GmailDraftStreamedAttachment<E> = {
  readonly filename: string
  readonly mimeType: string
  readonly body: ConnectorUploadBody<E>
}

/** Streamed attachments' names, types and sizes, checked as `GmailDraftAttachments` are. */
const GmailDraftStreamedAttachmentsRecheck = Schema.Array(
  Schema.Struct({
    filename: GmailDraftAttachmentFilename,
    mimeType: GmailDraftAttachmentMimeType,
    size: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
  })
).check(
  Schema.isMinLength(1),
  gmailDraftAttachmentsMaxItemsCheck,
  Schema.makeFilter(
    (attachments: ReadonlyArray<{ readonly size: number }>) =>
      attachments.reduce((total, attachment) => total + attachment.size, 0) <=
      gmailDraftAttachmentsMaxBytes,
    { expected: 'attachments of at most 25 MiB in total' }
  )
)

/** The draft body fields a streamed draft takes (its attachments apart). */
type GmailDraftStreamedBody = {
  readonly body: string
  readonly contentType?: GmailDraftContentType | undefined
}

/**
 * A draft whose attachments stream: its header lines and body as the held draft writes them, each
 * attachment's part head, its bytes as base64 lines (held to its size), and the closing
 * delimiter: the same bytes `gmailDraftMime` writes for the same attachments, of known size.
 */
const gmailDraftStreamedMime = <E>(
  integration: ConnectorIntegration,
  actionId: string,
  headers: ReadonlyArray<string>,
  input: GmailDraftStreamedBody,
  attachments: ReadonlyArray<GmailDraftStreamedAttachment<E>>
) =>
  Schema.decodeUnknownEffect(GmailDraftStreamedAttachmentsRecheck)(
    attachments.map(attachment => ({
      filename: attachment.filename,
      mimeType: attachment.mimeType,
      size: attachment.body.size
    }))
  ).pipe(
    Effect.mapError(error =>
      connectorError(integration, actionId, `Invalid input for action: ${actionId}`, error)
    ),
    Effect.map(() => {
      const pieces = gmailDraftMixedPieces(input.body, input.contentType ?? 'text')

      return streamedMime<E | GmailUploadRefused>([
        StreamedMimePiece.Text({ text: `${headers.join('\r\n')}\r\n${pieces.head}` }),
        ...attachments.flatMap(attachment => [
          StreamedMimePiece.Text({ text: pieces.partHead(attachment) }),
          StreamedMimePiece.Base64({
            body: { size: attachment.body.size, stream: exactGmailBody(attachment.body) }
          })
        ]),
        StreamedMimePiece.Text({ text: pieces.tail })
      ])
    }),
    Effect.flatMap(mime =>
      mime.size > gmailDraftMessageMaxBytes
        ? Effect.fail(
            connectorError(
              integration,
              actionId,
              'Gmail draft rejected before writing: the message with its attachments exceeds 35 MiB. Attach fewer or smaller files.',
              { outcome: 'rejected', retryable: false, reason: 'too_large' }
            )
          )
        : Effect.succeed(mime)
    )
  )

type GmailStreamedDraftWrite<E> = {
  readonly token: string
  readonly target: GmailDraftTarget
  readonly mime: ConnectorUploadBody<E>
  readonly errorCode: string
  readonly errorMessage: string
}

/** The one streamed request writing a draft: the multipart upload `submitGmailDraft` sends. */
const submitGmailDraftStreamed = <E>(input: GmailStreamedDraftWrite<E>) =>
  Effect.gen(function* () {
    const { method, draftPath, metadata } = gmailDraftTargetRequest(input.target)
    const upload = gmailRelatedUpload('yolk_gmail_draft_', metadata, input.mime)

    const response = yield* sendUploadContent(
      {
        method,
        url: `${gmailDraftUploadBaseUrl}${draftPath}?uploadType=multipart`,
        headers: { ...googleAuthorizationHeaders(input.token), 'content-type': upload.contentType },
        maxUploadBytes: upload.body.size,
        maxBytes: gmailStreamedResponseMaxBytes,
        maxErrorBodyBytes: gmailStreamedErrorBodyMaxBytes,
        successStatuses: [200, 201],
        redirect: 'manual',
        credentials: 'omit'
      },
      { body: upload.body }
    )

    const text = streamedTextDecoder.decode(response.bytes)

    if (!isSuccessStatus(response.status))
      return yield* gmailProviderFailure(input.errorCode, input.errorMessage, response.status, text)

    return ActionResult.success(
      ConnectorHttpResponse.make({
        status: response.status,
        headers: response.headers,
        body: text
      })
    )
  })

/** `submitGmailDraftStreamed`, with Gmail's draft answer decoded as JSON. */
const writeGmailDraftStreamed = <E>(input: GmailStreamedDraftWrite<E>) =>
  Effect.gen(function* () {
    const submitted = yield* submitGmailDraftStreamed(input)

    if (Predicate.isTagged(submitted, 'Failure')) return submitted

    return ActionResult.success(yield* decodeJsonResponse(GmailUnknownOutput, submitted.value))
  })

const isFileTransferError = <E>(
  error: E | ConnectorFileTransferError
): error is ConnectorFileTransferError => Predicate.isTagged(error, 'ConnectorFileTransferError')

const isUploadRefused = <E>(error: E | GmailUploadRefused): error is GmailUploadRefused =>
  Predicate.isTagged(error, 'GmailUploadRefused')

const refusedReason: Record<GmailUploadRefused['reason'], string> = {
  invalid_input: "the message holds the upload's boundary",
  partial_content: 'a body was not its declared size',
  invalid_chunk: 'a body gave a chunk that is not bytes'
}

/**
 * A failure of a streamed draft write: refused before Gmail had it all (`GmailUploadRefused`), a
 * rejected `ConnectorError`, no draft written; a port or transport failure, unknown.
 */
const streamedDraftFailure =
  (integration: ConnectorIntegration, actionId: string) =>
  <E>(error: E | ConnectorFileTransferError | GmailUploadRefused) =>
    isUploadRefused(error)
      ? connectorError(
          integration,
          actionId,
          `Gmail draft refused before writing: ${refusedReason[error.reason]}. No draft was written.`,
          { outcome: 'rejected', retryable: false, reason: error.reason }
        )
      : isFileTransferError(error)
        ? connectorError(
            integration,
            actionId,
            'The Gmail draft write was not confirmed. Check the drafts before trying again.',
            { outcome: 'unknown', retryable: false },
            'transport_failed'
          )
        : error

/** A streamed draft's fields: the action's input but its attachments. */
type WithoutAttachments<Input> = Omit<Input, 'attachments'>

const decodeDraftInput = <A>(
  integration: ConnectorIntegration,
  actionId: string,
  schema: Schema.Codec<A, unknown> & { readonly DecodingServices: never },
  input: unknown
) =>
  Schema.decodeUnknownEffect(schema)(input).pipe(
    Effect.mapError(error =>
      connectorError(integration, actionId, `Invalid input for action: ${actionId}`, error)
    )
  )

/**
 * Host-only twins of `gmail.draft_compose`, `gmail.draft_update` and `gmail.draft_reply` whose
 * attachments the host streams (its stored files, read as they are sent), so a draft with large
 * attachments is never held: the action's input checks, header lines, sender check (and for a
 * reply its recipients, subject, threading and thread, from the original), the same draft body,
 * the attachments' names, types and sizes checked as the action's (1 to 10, at most 25 MiB, the
 * MIME at most 35 MiB, all before anything is read), then one multipart media upload through
 * `ConnectorBinaryWriteHttpClient` (`requestStream` when the host has it) carrying the bytes the
 * held draft would. An attachment that is not its `body.size` bytes, or a message holding the
 * upload's boundary, is a rejected `ConnectorError` (no draft written). A body that fails fails the
 * call with its own `E`, the request aborted (no draft written); a transport failure is an
 * unknown-outcome `ConnectorError`.
 */
export const composeGmailDraftStreamed = <E>(
  integration: ConnectorIntegration,
  input: WithoutAttachments<GmailDraftComposeInput>,
  attachments: ReadonlyArray<GmailDraftStreamedAttachment<E>>
) =>
  Effect.gen(function* () {
    const actionId = 'gmail.draft_compose'
    const draft = yield* decodeDraftInput(integration, actionId, GmailDraftComposeInput, input)

    const mime = yield* gmailDraftStreamedMime(
      integration,
      actionId,
      draftHeaderLines(draft),
      draft,
      attachments
    )

    const token = yield* resolveGoogleAccessToken(
      integration,
      GoogleGmailComposeOAuthCredentialSlot
    )

    const fromValidation = yield* validateOptionalFromAddress(token, draft.from)

    if (Predicate.isTagged(fromValidation, 'Failure')) return fromValidation

    return yield* writeGmailDraftStreamed({
      token,
      target: GmailDraftTarget.Create({}),
      mime,
      errorCode: 'gmail_draft_compose_failed',
      errorMessage: 'Gmail draft compose failed'
    }).pipe(Effect.mapError(streamedDraftFailure(integration, actionId)))
  })

/** `composeGmailDraftStreamed` for `gmail.draft_update`: the draft replaced whole. */
export const updateGmailDraftStreamed = <E>(
  integration: ConnectorIntegration,
  input: WithoutAttachments<GmailDraftUpdateInput>,
  attachments: ReadonlyArray<GmailDraftStreamedAttachment<E>>
) =>
  Effect.gen(function* () {
    const actionId = 'gmail.draft_update'
    const draft = yield* decodeDraftInput(integration, actionId, GmailDraftUpdateInput, input)

    const mime = yield* gmailDraftStreamedMime(
      integration,
      actionId,
      draftHeaderLines(draft),
      draft,
      attachments
    )

    const token = yield* resolveGoogleAccessToken(
      integration,
      GoogleGmailComposeOAuthCredentialSlot
    )

    const fromValidation = yield* validateOptionalFromAddress(token, draft.from)

    if (Predicate.isTagged(fromValidation, 'Failure')) return fromValidation

    return yield* writeGmailDraftStreamed({
      token,
      target: GmailDraftTarget.Update({ draftId: draft.draftId }),
      mime,
      errorCode: 'gmail_draft_update_failed',
      errorMessage: 'Gmail draft update failed'
    }).pipe(Effect.mapError(streamedDraftFailure(integration, actionId)))
  })

/** `composeGmailDraftStreamed` for `gmail.draft_reply`: its envelope from the original message. */
export const replyGmailDraftStreamed = <E>(
  integration: ConnectorIntegration,
  input: WithoutAttachments<GmailDraftReplyInput>,
  attachments: ReadonlyArray<GmailDraftStreamedAttachment<E>>
) =>
  Effect.gen(function* () {
    const actionId = 'gmail.draft_reply'
    const draft = yield* decodeDraftInput(integration, actionId, GmailDraftReplyInput, input)

    // The attachments checked before any request (the headers are not known yet: a header-free
    // draft is checked first, the whole message again once its envelope is read).
    yield* gmailDraftStreamedMime(integration, actionId, [], draft, attachments)

    const token = yield* resolveGoogleAccessToken(
      integration,
      GoogleGmailDraftReplyOAuthCredentialSlot
    )

    const envelope = yield* gmailDraftReplyEnvelope(token, draft)

    if (Predicate.isTagged(envelope, 'Failure')) return envelope

    const mime = yield* gmailDraftStreamedMime(
      integration,
      actionId,
      envelope.value.headers,
      draft,
      attachments
    )

    const submitted = yield* submitGmailDraftStreamed({
      token,
      target: GmailDraftTarget.Create({ threadId: envelope.value.threadId }),
      mime,
      errorCode: 'gmail_draft_reply_failed',
      errorMessage: 'Gmail draft reply failed'
    }).pipe(Effect.mapError(streamedDraftFailure(integration, actionId)))

    return yield* gmailDraftReplyResult(integration, submitted, envelope.value)
  })

export const gmailListAttachmentsAction = defineAction({
  id: 'gmail.list_attachments',
  description:
    'List normalized Gmail attachment metadata for one message without returning attachment content.',
  inputSchema: GmailListAttachmentsInput,
  outputSchema: GmailListAttachmentsOutput,
  execute: ({ integration, input }) =>
    Effect.gen(function* () {
      const token = yield* resolveGoogleAccessToken(
        integration,
        GoogleGmailReadonlyOAuthCredentialSlot
      )

      const http = yield* ConnectorHttpClient

      const response = yield* http.request(
        gmailRequest({
          token,
          method: 'GET',
          path: `/users/me/messages/${encodeURIComponent(input.messageId)}?format=full`
        })
      )

      if (!isSuccessStatus(response.status)) {
        return yield* gmailProviderFailure(
          'gmail_list_attachments_failed',
          'Gmail list attachments failed',
          response.status,
          response.body
        )
      }

      const message = yield* decodeJsonResponse(GmailThreadWireMessage, response)

      return ActionResult.success(
        GmailListAttachmentsOutput.make({
          attachments: Chunk.fromIterable(gmailAttachmentsFromPayload(message.payload))
        })
      )
    })
})

export const gmailGetAttachmentAction = defineAction({
  id: 'gmail.get_attachment',
  description:
    'Get one Gmail attachment. As an agent tool it returns { value, files }: value is the attachment metadata, files is a one-item array holding the attachment (a FileRef with its fileId, or FileUnavailable when it was not stored); invoked directly it returns standard base64 and the Gmail base64url data.',
  inputSchema: GmailGetAttachmentInput,
  outputSchema: GmailGetAttachmentOutput,
  fileOutput: {
    schema: GmailGetAttachmentFileOutput,
    split: output => {
      const { data: _data, contentBase64, ...metadata } = output

      return {
        value: GmailGetAttachmentFileOutput.make(metadata),
        files: [
          connectorActionFile({
            base64: contentBase64,
            mimeType: metadata.mimeType,
            filename: metadata.filename
          })
        ]
      }
    }
  },
  execute: ({ integration, input }) =>
    Effect.gen(function* () {
      const token = yield* resolveGoogleAccessToken(
        integration,
        GoogleGmailReadonlyOAuthCredentialSlot
      )

      const http = yield* ConnectorHttpClient

      const response = yield* http.request(
        gmailRequest({
          token,
          method: 'GET',
          path: `/users/me/messages/${encodeURIComponent(input.messageId)}/attachments/${encodeURIComponent(input.attachmentId)}`
        })
      )

      if (!isSuccessStatus(response.status)) {
        return yield* gmailProviderFailure(
          'gmail_get_attachment_failed',
          'Gmail get attachment failed',
          response.status,
          response.body
        )
      }

      const output = yield* decodeJsonResponse(GmailAttachmentWireOutput, response)

      const fields: GmailGetAttachmentOutputFields = {
        messageId: input.messageId,
        attachmentId: input.attachmentId,
        size: output.size,
        data: output.data,
        contentBase64: base64UrlToBase64(output.data)
      }

      if (input.filename !== undefined) fields.filename = input.filename

      if (input.mimeType !== undefined) fields.mimeType = input.mimeType

      return ActionResult.success(GmailGetAttachmentOutput.make(fields))
    })
})

export const gmailListSendAsAction = defineAction({
  id: 'gmail.list_send_as',
  description: 'List configured Gmail send-as addresses.',
  inputSchema: Schema.Struct({}),
  outputSchema: GmailListSendAsOutput,
  execute: ({ integration }) =>
    Effect.gen(function* () {
      const token = yield* resolveGoogleAccessToken(
        integration,
        GoogleGmailSettingsOAuthCredentialSlot
      )

      return yield* fetchSendAsOutput(token)
    })
})

export const gmailListAccountsAction = defineAction({
  id: 'gmail.list_accounts',
  description: 'List the configured Gmail account.',
  inputSchema: Schema.Struct({}),
  outputSchema: GmailUnknownOutput,
  execute: ({ integration }) =>
    Effect.succeed(
      ActionResult.success({
        accounts: [{ id: integration.id, connectorId: integration.connectorId }]
      })
    )
})

// Path-bound Gmail message IDs: URL parsers normalize even percent-encoded dot
// segments, so reject dot-only IDs, surrounding whitespace, control/space
// characters, and lone UTF-16
// surrogates (encodeURIComponent throws) before credentials or HTTP.
const GmailBatchMessageId = Schema.Trimmed.check(
  Schema.isNonEmpty(),
  Schema.isPattern(/^(?!\.+$)[^\u0000-\u0020\u007f\uD800-\uDFFF]+$/u)
)

const GmailBatchMessageIds = Schema.Array(GmailBatchMessageId).check(
  Schema.isBetweenLength(1, 100),
  Schema.isUnique()
)

export class GmailSetReadInput extends Schema.Class<GmailSetReadInput>('GmailSetReadInput')({
  messageId: GmailBatchMessageId,
  isRead: Schema.Boolean
}) {}

export class GmailBatchSetReadInput extends Schema.Class<GmailBatchSetReadInput>(
  'GmailBatchSetReadInput'
)({
  messageIds: GmailBatchMessageIds,
  isRead: Schema.Boolean
}) {}

export class GmailBatchSetStarredInput extends Schema.Class<GmailBatchSetStarredInput>(
  'GmailBatchSetStarredInput'
)({
  messageIds: GmailBatchMessageIds,
  isStarred: Schema.Boolean
}) {}

const GmailLabelIdDelta = Schema.NonEmptyString

const GmailLabelDeltaArray = Schema.Array(GmailLabelIdDelta).check(Schema.isBetweenLength(1, 100))

export class GmailBatchModifyLabelsInput extends Schema.Class<GmailBatchModifyLabelsInput>(
  'GmailBatchModifyLabelsInput'
)({
  messageIds: GmailBatchMessageIds,
  addLabelIds: Schema.optional(GmailLabelDeltaArray),
  removeLabelIds: Schema.optional(GmailLabelDeltaArray)
}) {}

class GmailModifyLabelsRequestBody extends Schema.Class<GmailModifyLabelsRequestBody>(
  'GmailModifyLabelsRequestBody'
)({
  addLabelIds: Schema.optional(Schema.Array(Schema.String)),
  removeLabelIds: Schema.optional(Schema.Array(Schema.String))
}) {}

const gmailBatchModifyLabelsActionInput = Schema.Struct(GmailBatchModifyLabelsInput.fields).check(
  Schema.makeFilter<{
    readonly addLabelIds?: ReadonlyArray<string> | undefined
    readonly removeLabelIds?: ReadonlyArray<string> | undefined
  }>(input =>
    input.addLabelIds === undefined && input.removeLabelIds === undefined
      ? {
          path: ['addLabelIds'],
          issue: 'modify requires addLabelIds or removeLabelIds'
        }
      : undefined
  )
)

export class GmailBatchTrashInput extends Schema.Class<GmailBatchTrashInput>(
  'GmailBatchTrashInput'
)({
  messageIds: GmailBatchMessageIds
}) {}

export class GmailBatchUntrashInput extends Schema.Class<GmailBatchUntrashInput>(
  'GmailBatchUntrashInput'
)({
  messageIds: GmailBatchMessageIds
}) {}

export class GmailDeletePermanentlyInput extends Schema.Class<GmailDeletePermanentlyInput>(
  'GmailDeletePermanentlyInput'
)({
  messageIds: GmailBatchMessageIds
}) {}

type GmailBatchItemOutcome = {
  readonly item: EmailBatchResultItem
  /** True when later IDs must not be attempted (auth, throttling, transport, 5xx). */
  readonly stop: boolean
}

const gmailQuotaReasons = new Set([
  'dailyLimitExceeded',
  'rateLimitExceeded',
  'sharingRateLimitExceeded',
  'userRateLimitExceeded'
])

const GmailQuotaErrorWire = Schema.Struct({
  error: Schema.optional(
    Schema.Struct({
      errors: Schema.optional(
        Schema.Array(Schema.Struct({ reason: Schema.optional(Schema.String) }))
      )
    })
  )
})

// Parse fixed quota reasons internally; all provider text is discarded and
// never surfaces in batch codes, messages, or failures.
const gmailBodyHasQuotaReason = (body: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(GmailQuotaErrorWire))(body).pipe(
    Effect.result,
    Effect.map(result => {
      if (Result.isFailure(result)) return false

      const errors = result.success.error?.errors ?? []

      return errors.some(entry => entry.reason !== undefined && gmailQuotaReasons.has(entry.reason))
    })
  )

const gmailItemFailure = (input: {
  readonly messageId: string
  readonly status: number
  readonly quota: boolean
}): GmailBatchItemOutcome => {
  const failed = (code: EmailBatchResultCode): GmailBatchItemOutcome => ({
    item: EmailBatchResultItem.make({ messageId: input.messageId, status: 'failed', code }),
    stop: false
  })

  const stoppedFailure = (code: EmailBatchResultCode): GmailBatchItemOutcome => ({
    item: EmailBatchResultItem.make({ messageId: input.messageId, status: 'failed', code }),
    stop: true
  })

  const ambiguous = (): GmailBatchItemOutcome => ({
    item: EmailBatchResultItem.make({
      messageId: input.messageId,
      status: 'unknown',
      code: 'outcome_ambiguous'
    }),
    stop: true
  })

  if (input.status === 401) return stoppedFailure('unauthorized')

  if (input.status === 403) {
    return input.quota ? stoppedFailure('rate_limited') : stoppedFailure('forbidden')
  }

  if (input.status === 429) return stoppedFailure('rate_limited')

  if (input.status === 408 || input.status >= 500) return ambiguous()

  if (input.status === 404) return failed('not_found')

  if (input.status === 400 || input.status === 422) return failed('invalid_request')

  if (input.status === 409) return failed('conflict')

  if (input.status === 412) return failed('precondition_failed')

  if (input.status === 413) return failed('payload_too_large')

  if (input.status === 423) return failed('locked')

  if (input.status >= 400 && input.status < 500) return failed('provider_rejected')

  return {
    item: EmailBatchResultItem.make({
      messageId: input.messageId,
      status: 'unknown',
      code: 'invalid_response'
    }),
    stop: false
  }
}

const gmailBatchFailureMessage = (code: EmailBatchResultCode | undefined): string => {
  switch (code) {
    case 'unauthorized':
      return 'Gmail rejected the request: unauthorized'
    case 'forbidden':
      return 'Gmail rejected the request: permission denied'
    case 'not_found':
      return 'Gmail rejected the request: message not found'
    case 'rate_limited':
      return 'Gmail rejected the request: rate limited'
    case 'invalid_request':
      return 'Gmail rejected the request: invalid request'
    case 'conflict':
      return 'Gmail rejected the request: conflict'
    case 'precondition_failed':
      return 'Gmail rejected the request: precondition failed'
    case 'payload_too_large':
      return 'Gmail rejected the request: payload too large'
    case 'locked':
      return 'Gmail rejected the request: locked'
    case 'outcome_ambiguous':
      return 'Gmail outcome is ambiguous; reconcile before retrying'
    case 'invalid_response':
      return 'Gmail returned an invalid response; outcome is unknown'
    default:
      return 'Gmail rejected the request'
  }
}

const GmailMutationIdentity = Schema.Struct({ id: Schema.String })

type GmailBatchOperation = {
  readonly build: (messageId: string) => ConnectorHttpRequest
  /** JSON-returning mutations require a 2xx plus an identified matching message. */
  readonly expectJson: boolean
}

const executeGmailBatchItem = (input: {
  readonly http: ConnectorHttpClientApi
  readonly messageId: string
  readonly operation: GmailBatchOperation
}): Effect.Effect<GmailBatchItemOutcome, never> =>
  Effect.gen(function* () {
    const response = yield* Effect.catch(
      input.http.request(input.operation.build(input.messageId)),
      () => Effect.succeed(undefined)
    )

    // Transport problems after dispatch cannot establish the outcome.
    if (response === undefined) {
      return {
        item: EmailBatchResultItem.make({
          messageId: input.messageId,
          status: 'unknown',
          code: 'outcome_ambiguous'
        }),
        stop: true
      } satisfies GmailBatchItemOutcome
    }

    if (!input.operation.expectJson) {
      // Individually addressed deletes establish success only with 204 and no
      // JSON body. A 404 is a definitive rejection, not success.
      if (response.status === 204) {
        return {
          item: EmailBatchResultItem.make({
            messageId: input.messageId,
            status: 'succeeded'
          }),
          stop: false
        } satisfies GmailBatchItemOutcome
      }

      return gmailItemFailure({
        messageId: input.messageId,
        status: response.status,
        quota: yield* gmailBodyHasQuotaReason(response.body)
      })
    }

    if (response.status !== 200) {
      return gmailItemFailure({
        messageId: input.messageId,
        status: response.status,
        quota: yield* gmailBodyHasQuotaReason(response.body)
      })
    }

    // Never treat an unexpected 2xx, {}, malformed JSON, or an unrelated
    // message as success.
    const identity = yield* decodeJsonResponse(GmailMutationIdentity, response).pipe(Effect.result)

    if (Result.isFailure(identity) || identity.success.id !== input.messageId) {
      return {
        item: EmailBatchResultItem.make({
          messageId: input.messageId,
          status: 'unknown',
          code: 'invalid_response'
        }),
        stop: false
      } satisfies GmailBatchItemOutcome
    }

    return {
      item: EmailBatchResultItem.make({ messageId: input.messageId, status: 'succeeded' }),
      stop: false
    } satisfies GmailBatchItemOutcome
  })

// Individually addressed requests, executed sequentially: Gmail bulk endpoints
// return no per-ID results, so envelope success must never expand into
// per-ID success. Later IDs become not_attempted after a stop condition.
const runGmailBatch = (input: {
  readonly messageIds: ReadonlyArray<string>
  readonly operation: GmailBatchOperation
}): Effect.Effect<EmailBatchOperationOutput, never, ConnectorHttpClient> =>
  Effect.gen(function* () {
    const http = yield* ConnectorHttpClient
    const items: Array<EmailBatchResultItem> = []
    let stopped = false

    for (const messageId of input.messageIds) {
      if (stopped) {
        items.push(
          EmailBatchResultItem.make({
            messageId,
            status: 'not_attempted',
            code: 'batch_stopped'
          })
        )
        continue
      }

      const outcome = yield* executeGmailBatchItem({ http, messageId, operation: input.operation })
      items.push(outcome.item)

      if (outcome.stop) stopped = true
    }

    return EmailBatchOperationOutput.make({
      results: items,
      summary: makeEmailBatchSummary(items)
    })
  })

type GmailBatchExecutorInput = {
  readonly integration: Parameters<typeof resolveGoogleAccessToken>[0]
  readonly messageIds: ReadonlyArray<string>
  readonly operation: (token: string) => GmailBatchOperation
  readonly slot?: CredentialSlot
}

const executeGmailBatch = (input: GmailBatchExecutorInput) =>
  Effect.gen(function* () {
    const token = yield* resolveGoogleAccessToken(
      input.integration,
      input.slot ?? GoogleGmailModifyOAuthCredentialSlot
    )

    const output = yield* runGmailBatch({
      messageIds: input.messageIds,
      operation: input.operation(token)
    })

    return ActionResult.success(output)
  })

export const gmailSetReadAction = defineAction({
  id: 'gmail.set_read',
  description:
    'Mark a Gmail message read (isRead: true) or unread (isRead: false) via the UNREAD system label. Returns the normalized message.',
  access: 'write',
  inputSchema: Schema.Struct(GmailSetReadInput.fields),
  outputSchema: GmailMessageOutput,
  execute: ({ integration, input }) =>
    Effect.gen(function* () {
      const token = yield* resolveGoogleAccessToken(
        integration,
        GoogleGmailModifyOAuthCredentialSlot
      )

      const http = yield* ConnectorHttpClient

      return yield* Effect.gen(function* () {
        const response = yield* http.request(
          gmailRequest({
            token,
            method: 'POST',
            path: `/users/me/messages/${encodeURIComponent(input.messageId)}/modify`,
            body: input.isRead ? { removeLabelIds: ['UNREAD'] } : { addLabelIds: ['UNREAD'] }
          })
        )

        if (response.status !== 200) {
          const outcome = gmailItemFailure({
            messageId: input.messageId,
            status: response.status,
            quota: yield* gmailBodyHasQuotaReason(response.body)
          })

          return ActionResult.failure({
            code: 'gmail_set_read_failed',
            message: gmailBatchFailureMessage(outcome.item.code),
            status: response.status
          })
        }

        const output = yield* decodeJsonResponse(GmailMessageWire, response)

        if (output.id !== input.messageId) {
          return ActionResult.failure({
            code: 'gmail_set_read_failed',
            message: gmailBatchFailureMessage('invalid_response'),
            status: response.status
          })
        }

        return ActionResult.success(withGmailReadState(output))
      }).pipe(
        Effect.mapError(
          error =>
            new ConnectorError({
              cause: error.cause,
              connectorId: integration.connectorId,
              actionId: 'gmail.set_read',
              message: 'Gmail read-state mutation failed without a confirmed outcome'
            })
        )
      )
    })
})

export const gmailBatchSetReadAction = defineAction({
  id: 'gmail.batch_set_read',
  description:
    'Mark 1-100 unique Gmail messages read or unread with individually addressed modify requests. Returns complete per-ID outcomes with exact counts.',
  access: 'write',
  inputSchema: Schema.Struct(GmailBatchSetReadInput.fields),
  outputSchema: EmailBatchOperationOutput,
  execute: ({ integration, input }) =>
    executeGmailBatch({
      integration,
      messageIds: input.messageIds,
      operation: token => ({
        expectJson: true,
        build: messageId =>
          gmailRequest({
            token,
            method: 'POST',
            path: `/users/me/messages/${encodeURIComponent(messageId)}/modify`,
            body: input.isRead ? { removeLabelIds: ['UNREAD'] } : { addLabelIds: ['UNREAD'] }
          })
      })
    })
})

export const gmailBatchSetStarredAction = defineAction({
  id: 'gmail.batch_set_starred',
  description:
    'Star or unstar 1-100 unique Gmail messages with individually addressed modify requests on the STARRED system label. Returns complete per-ID outcomes with exact counts.',
  access: 'write',
  inputSchema: Schema.Struct(GmailBatchSetStarredInput.fields),
  outputSchema: EmailBatchOperationOutput,
  execute: ({ integration, input }) =>
    executeGmailBatch({
      integration,
      messageIds: input.messageIds,
      operation: token => ({
        expectJson: true,
        build: messageId =>
          gmailRequest({
            token,
            method: 'POST',
            path: `/users/me/messages/${encodeURIComponent(messageId)}/modify`,
            body: input.isStarred ? { addLabelIds: ['STARRED'] } : { removeLabelIds: ['STARRED'] }
          })
      })
    })
})

export const gmailBatchModifyLabelsAction = defineAction({
  id: 'gmail.batch_modify_labels',
  description:
    'Add or remove Gmail label IDs on 1-100 unique messages with individually addressed modify requests. Removals win on overlap; labels are never created. Returns complete per-ID outcomes with exact counts.',
  access: 'write',
  inputSchema: gmailBatchModifyLabelsActionInput,
  outputSchema: EmailBatchOperationOutput,
  execute: ({ integration, input }) =>
    executeGmailBatch({
      integration,
      messageIds: input.messageIds,
      operation: token => {
        const removals = [...new Set(input.removeLabelIds ?? [])]

        const additions = [...new Set(input.addLabelIds ?? [])].filter(id => !removals.includes(id))

        const addLabelIds = additions.length > 0 ? additions : undefined
        const removeLabelIds = removals.length > 0 ? removals : undefined
        const body = GmailModifyLabelsRequestBody.make({ addLabelIds, removeLabelIds })

        return {
          expectJson: true,
          build: messageId =>
            gmailRequest({
              token,
              method: 'POST',
              path: `/users/me/messages/${encodeURIComponent(messageId)}/modify`,
              body
            })
        }
      }
    })
})

export const gmailBatchTrashAction = defineAction({
  id: 'gmail.batch_trash',
  description:
    'Move 1-100 unique Gmail messages to trash with individually addressed requests. Returns complete per-ID outcomes with exact counts.',
  access: 'destructive',
  inputSchema: Schema.Struct(GmailBatchTrashInput.fields),
  outputSchema: EmailBatchOperationOutput,
  execute: ({ integration, input }) =>
    executeGmailBatch({
      integration,
      messageIds: input.messageIds,
      operation: token => ({
        expectJson: true,
        build: messageId =>
          gmailRequest({
            token,
            method: 'POST',
            path: `/users/me/messages/${encodeURIComponent(messageId)}/trash`
          })
      })
    })
})

export const gmailBatchUntrashAction = defineAction({
  id: 'gmail.batch_untrash',
  description:
    'Restore 1-100 unique Gmail messages from trash with individually addressed requests. Returns complete per-ID outcomes with exact counts.',
  access: 'write',
  inputSchema: Schema.Struct(GmailBatchUntrashInput.fields),
  outputSchema: EmailBatchOperationOutput,
  execute: ({ integration, input }) =>
    executeGmailBatch({
      integration,
      messageIds: input.messageIds,
      operation: token => ({
        expectJson: true,
        build: messageId =>
          gmailRequest({
            token,
            method: 'POST',
            path: `/users/me/messages/${encodeURIComponent(messageId)}/untrash`
          })
      })
    })
})

export const gmailDeletePermanentlyAction = defineAction({
  id: 'gmail.delete_permanently',
  description:
    'Immediately and permanently delete 1-100 unique Gmail messages with individually addressed DELETE requests; this is not trash and does not claim backup erasure. Requires full-mail consent. Returns complete per-ID outcomes with exact counts.',
  access: 'destructive',
  inputSchema: Schema.Struct(GmailDeletePermanentlyInput.fields),
  outputSchema: EmailBatchOperationOutput,
  execute: ({ integration, input }) =>
    executeGmailBatch({
      integration,
      messageIds: input.messageIds,
      slot: GoogleGmailFullMailOAuthCredentialSlot,
      operation: token => ({
        expectJson: false,
        build: messageId =>
          gmailRequest({
            token,
            method: 'DELETE',
            path: `/users/me/messages/${encodeURIComponent(messageId)}`
          })
      })
    })
})

export const gmailActions = [
  gmailSearchAction,
  gmailListAction,
  gmailListThreadsAction,
  gmailListDraftsAction,
  gmailGetMessageAction,
  gmailDraftReplyAction,
  gmailListAttachmentsAction,
  gmailGetAttachmentAction,
  gmailDraftComposeAction,
  gmailDraftUpdateAction,
  gmailSendMessageAction,
  gmailGetThreadAction,
  gmailListLabelsAction,
  gmailCreateLabelAction,
  gmailGetLabelAction,
  gmailUpdateLabelAction,
  gmailDeleteLabelAction,
  gmailModifyLabelsAction,
  gmailSetStarredAction,
  gmailSetReadAction,
  gmailBatchSetReadAction,
  gmailBatchSetStarredAction,
  gmailBatchModifyLabelsAction,
  gmailBatchTrashAction,
  gmailBatchUntrashAction,
  gmailDeletePermanentlyAction,
  gmailTrashAction,
  gmailUntrashAction,
  gmailDraftDeleteAction,
  gmailListSendAsAction,
  gmailListAccountsAction
]
