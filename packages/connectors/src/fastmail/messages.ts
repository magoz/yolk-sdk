import { Effect, Option } from 'effect'
import * as Schema from 'effect/Schema'
import { defineAction } from '../action.ts'
import { bytesToBase64 } from '../base64-internal.ts'
import { ConnectorBinaryHttpClient } from '../binary-http.ts'
import { closedInput } from '../closed-input.ts'
import { connectorActionFile } from '../file-output.ts'
import { readBytes } from '../transfer-internal.ts'
import type { AccountConnection } from './jmap.ts'
import {
  accountId,
  addresses,
  attachments,
  flags,
  getOne,
  getRecords,
  mailboxIds,
  mailFailure,
  mailMethod,
  message,
  optionalAddresses,
  withMail
} from './mail.ts'
import { Id, invalid, invalidResponse } from './shared.ts'
import { blobDownloadUrl } from './transfers.ts'

const part = Schema.Struct({
  partId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  type: Schema.String
})

const parts = Schema.optionalKey(Schema.NullOr(Schema.Array(part)))

const bodyValue = Schema.Struct({
  value: Schema.String,
  isTruncated: Schema.Boolean,
  isEncodingProblem: Schema.Boolean
})

const WireMessage = Schema.Struct({
  id: Id,
  threadId: Id,
  mailboxIds,
  keywords: flags,
  subject: Schema.NullOr(Schema.String),
  receivedAt: Schema.String,
  from: optionalAddresses,
  to: optionalAddresses,
  cc: optionalAddresses,
  bcc: optionalAddresses,
  replyTo: optionalAddresses,
  preview: Schema.String,
  attachments,
  textBody: parts,
  htmlBody: parts,
  bodyValues: Schema.optionalKey(Schema.Record(Schema.String, bodyValue))
})

export const FastmailMessage = Schema.Struct({
  id: Id,
  threadId: Id,
  mailboxIds: Schema.Array(Id),
  subject: Schema.String,
  receivedAt: Schema.String,
  from: addresses,
  to: addresses,
  cc: addresses,
  bcc: addresses,
  replyTo: addresses,
  isRead: Schema.Boolean,
  isFlagged: Schema.Boolean,
  isDraft: Schema.Boolean,
  snippet: Schema.String,
  attachments,
  body: Schema.optional(Schema.String),
  bodyMimeType: Schema.optional(Schema.Literals(['text/plain', 'text/html'])),
  truncated: Schema.Boolean,
  encodingProblem: Schema.Boolean
})

export const FastmailThread = Schema.Struct({
  id: Id,
  messages: Schema.Array(FastmailMessage),
  total: Schema.Int
})

const normalize = (email: typeof WireMessage.Type, full: boolean): typeof FastmailMessage.Type => {
  const { id, threadId, subject, receivedAt, keywords, attachments } = email

  const base = {
    id,
    threadId,
    subject: subject ?? '',
    receivedAt,
    attachments,
    mailboxIds: Object.keys(email.mailboxIds),
    from: email.from ?? [],
    to: email.to ?? [],
    cc: email.cc ?? [],
    bcc: email.bcc ?? [],
    replyTo: email.replyTo ?? [],
    isRead: keywords.$seen === true,
    isFlagged: keywords.$flagged === true,
    isDraft: keywords.$draft === true,
    snippet: email.preview,
    truncated: false,
    encodingProblem: false
  }

  if (!full) return base

  for (const type of ['text/plain', 'text/html'] as const) {
    const parts = type === 'text/plain' ? email.textBody : email.htmlBody

    const values = (parts ?? []).flatMap(part => {
      const { partId } = part

      if (
        part.type !== type ||
        !partId ||
        !email.bodyValues ||
        !Object.hasOwn(email.bodyValues, partId)
      )
        return []
      const value = email.bodyValues[partId]

      return value ? [value] : []
    })

    if (!values.length) continue
    // A provider can return many body parts. Bound the join as well as the final string.
    let text = ''

    for (const value of values) {
      if (text) text += '\n'
      text += value.value.slice(0, 32001 - text.length)

      if (text.length > 32000) break
    }

    const characters = Array.from(text)

    return {
      ...base,
      body: characters.slice(0, 16000).join(''),
      bodyMimeType: type,
      truncated: characters.length > 16000 || values.some(value => value.isTruncated),
      encodingProblem: values.some(value => value.isEncodingProblem)
    }
  }

  return base
}

const readMessages = (connection: AccountConnection, ids: readonly string[], full: boolean) =>
  Effect.gen(function* () {
    if (!ids.length) return []

    const properties = Object.keys(WireMessage.fields).filter(
      key => full || !['bodyValues', 'textBody', 'htmlBody'].includes(key)
    )

    const { byId } = yield* getRecords(connection, ids, WireMessage, {
      properties,
      bodyProperties: ['partId', 'type', 'blobId', 'name', 'size', 'disposition', 'cid'],
      fetchTextBodyValues: full,
      fetchHTMLBodyValues: full,
      maxBodyValueBytes: 64000
    })

    return ids.flatMap(id => {
      const item = byId.get(id)

      return item ? [normalize(item, full)] : []
    })
  })

const format = Schema.optionalKey(Schema.Literals(['metadata', 'full']))

const limit = Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 })))

const position = Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)))

export const fastmailGetMessageAction = defineAction({
  id: 'fastmail.get_message',
  access: 'read',
  description:
    'Read one message with recipients, flags and attachment metadata. Full (default) includes bounded plain text or HTML.',
  inputSchema: closedInput({ ...message, format }),
  outputSchema: FastmailMessage,
  execute: ({ integration, input }) =>
    withMail(integration, input.accountId, connection =>
      Effect.gen(function* () {
        const [item] = yield* readMessages(
          connection,
          [input.messageId],
          input.format !== 'metadata'
        )

        if (!item) return yield* Effect.fail(invalidResponse('Missing Fastmail message'))

        return item
      })
    )
})

export const fastmailGetThreadAction = defineAction({
  id: 'fastmail.get_thread',
  access: 'read',
  description:
    'Read a conversation in thread order. Full by default. Page with position and limit (default 20, max 50).',
  inputSchema: closedInput({ accountId, threadId: Id, format, limit, position }),
  outputSchema: FastmailThread,
  execute: ({ integration, input }) =>
    withMail(integration, input.accountId, connection =>
      Effect.gen(function* () {
        const { item } = yield* getOne(
          connection,
          input.threadId,
          Schema.Struct({ id: Id, emailIds: Schema.Array(Id).check(Schema.isUnique()) }),
          ['id', 'emailIds'],
          'Thread/get'
        )

        const start = input.position ?? 0

        const messages = yield* readMessages(
          connection,
          item.emailIds.slice(start, start + (input.limit ?? 20)),
          input.format !== 'metadata'
        )

        if (messages.some(m => m.threadId !== item.id))
          return yield* Effect.fail(invalidResponse('Mismatched Fastmail thread'))

        return { id: item.id, messages, total: item.emailIds.length }
      })
    )
})

const search = (drafts: boolean) =>
  defineAction({
    id: drafts ? 'fastmail.list_drafts' : 'fastmail.search',
    access: 'read',
    description: `List ${drafts ? 'drafts' : 'messages'} newest first, optionally by text, mailbox or flags. Returns metadata; page with position and limit (default 20, max 50).`,
    inputSchema: closedInput({
      accountId,
      position,
      limit,
      text: Schema.optionalKey(Schema.NonEmptyString),
      mailboxId: Schema.optionalKey(Id),
      isRead: Schema.optionalKey(Schema.Boolean),
      isStarred: Schema.optionalKey(Schema.Boolean)
    }),
    outputSchema: Schema.Struct({
      messages: Schema.Array(FastmailMessage),
      position: Schema.Int,
      total: Schema.Int,
      queryState: Schema.String
    }),
    execute: ({ integration, input }) =>
      withMail(integration, input.accountId, connection =>
        Effect.gen(function* () {
          const conditions: Schema.JsonObject[] = []

          if (drafts) conditions.push({ hasKeyword: '$draft' })

          if (input.text) conditions.push({ text: input.text })

          if (input.mailboxId) conditions.push({ inMailbox: input.mailboxId })

          if (input.isRead !== undefined)
            conditions.push({ [input.isRead ? 'hasKeyword' : 'notKeyword']: '$seen' })

          if (input.isStarred !== undefined)
            conditions.push({ [input.isStarred ? 'hasKeyword' : 'notKeyword']: '$flagged' })
          const pageSize = input.limit ?? 20

          const { ids, ...page } = yield* mailMethod(
            connection,
            'Email/query',
            {
              filter: conditions.length ? { operator: 'AND', conditions } : null,
              sort: [{ property: 'receivedAt', isAscending: false }],
              position: input.position ?? 0,
              limit: pageSize,
              calculateTotal: true
            },
            Schema.Struct({
              ids: Schema.Array(Id).check(Schema.isUnique(), Schema.isMaxLength(pageSize)),
              position: Schema.Int,
              total: Schema.Int,
              queryState: Schema.String
            })
          )

          return { ...page, messages: yield* readMessages(connection, ids, false) }
        })
      )
  })

const attachmentFields = { id: Id, attachments }

const attachmentList = (connection: AccountConnection, id: string) =>
  getOne(connection, id, Schema.Struct(attachmentFields), Object.keys(attachmentFields)).pipe(
    Effect.map(({ item }) => item.attachments)
  )

// A blob ID alone reads any blob in the account. Membership ties the file to a readable message.
export const listedAttachment = (
  connection: AccountConnection,
  input: { readonly messageId: string; readonly blobId: string }
) =>
  Effect.gen(function* () {
    const list = yield* attachmentList(connection, input.messageId)
    const file = list.find(entry => entry.blobId === input.blobId)

    if (!file)
      return yield* Effect.fail(mailFailure('not_found', 'Attachment not listed on this message'))

    return file
  })

export const fastmailAttachmentMaxBytes = 25 * 1024 * 1024

export const FastmailGetAttachmentFileOutput = Schema.Struct({
  messageId: Id,
  blobId: Id,
  size: Schema.Int,
  mimeType: Schema.String,
  filename: Schema.optional(Schema.String)
})

export const FastmailGetAttachmentOutput = Schema.Struct({
  ...FastmailGetAttachmentFileOutput.fields,
  contentBase64: Schema.String
})

export const fastmailGetAttachmentAction = defineAction({
  id: 'fastmail.get_attachment',
  access: 'read',
  description:
    'Retrieve a listed attachment by messageId and blobId (max 25 MiB). Agent tools return metadata and a file reference.',
  inputSchema: closedInput({ ...message, blobId: Id }),
  outputSchema: FastmailGetAttachmentOutput,
  fileOutput: {
    schema: FastmailGetAttachmentFileOutput,
    split: ({ contentBase64, ...value }) => ({
      value,
      files: [
        connectorActionFile({
          base64: contentBase64,
          filename: value.filename,
          mimeType: value.mimeType
        })
      ]
    })
  },
  execute: ({ integration, input }) =>
    Effect.gen(function* () {
      const client = yield* Effect.serviceOption(ConnectorBinaryHttpClient)

      if (Option.isNone(client))
        return yield* Effect.fail(invalid('Fastmail attachments require ConnectorBinaryHttpClient'))

      return yield* withMail(integration, input.accountId, connection =>
        Effect.gen(function* () {
          const file = yield* listedAttachment(connection, input)

          if (file.size > fastmailAttachmentMaxBytes)
            return yield* Effect.fail(mailFailure('too_large', 'Attachment exceeds 25 MiB'))

          const url = blobDownloadUrl(connection.session.downloadUrl, {
            accountId: connection.accountId,
            blobId: file.blobId
          })

          if (!url)
            return yield* Effect.fail(
              invalid('Invalid Fastmail download URL', 'fastmail_endpoint_unsupported')
            )

          const { bytes } = yield* readBytes(
            url,
            { authorization: connection.auth },
            {
              maxBytes: fastmailAttachmentMaxBytes,
              maxMetadataBytes: 65536,
              maxErrorBodyBytes: 4096
            }
          ).pipe(
            Effect.provideService(ConnectorBinaryHttpClient, client.value),
            Effect.mapError(error => mailFailure(error.code, 'Fastmail attachment download failed'))
          )

          if (bytes.byteLength !== file.size)
            return yield* Effect.fail(invalidResponse('Fastmail attachment length mismatch'))

          return {
            messageId: input.messageId,
            blobId: file.blobId,
            size: file.size,
            mimeType: file.type,
            filename: file.name ?? undefined,
            contentBase64: bytesToBase64(bytes)
          }
        })
      )
    })
})

export const messageActions = [
  fastmailGetMessageAction,
  fastmailGetThreadAction,
  search(false),
  search(true),
  defineAction({
    id: 'fastmail.list_attachments',
    access: 'read',
    description: 'List attachment metadata and blob IDs for a message.',
    inputSchema: closedInput(message),
    outputSchema: Schema.Struct({ attachments }),
    execute: ({ integration, input }) =>
      withMail(integration, input.accountId, connection =>
        attachmentList(connection, input.messageId).pipe(
          Effect.map(attachments => ({ attachments }))
        )
      )
  }),
  fastmailGetAttachmentAction
]
