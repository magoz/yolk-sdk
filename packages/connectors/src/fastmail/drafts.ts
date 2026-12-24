import { Effect, Result } from 'effect'
import * as Schema from 'effect/Schema'
import { defineAction } from '../action.ts'
import { closedInput } from '../closed-input.ts'
import { ProviderFailure } from '../result.ts'
import type { AccountConnection } from './jmap.ts'
import {
  accountId,
  flags,
  getOne,
  mailboxIds,
  draftsMailbox,
  mailFailure,
  mailMethod,
  message,
  optionalAddresses,
  withMail
} from './mail.ts'
import { address, buildDraft, draftContent, draftFields } from './methods.ts'
import { Id, invalid, ObjectData } from './shared.ts'

const headerIds = Schema.optionalKey(
  Schema.NullOr(Schema.Array(Schema.String.check(Schema.isPattern(/^[^\s<>\p{Cc}]+$/u))))
)

const threading = { references: headerIds, inReplyTo: headerIds }

const original = Schema.Struct({
  id: Id,
  subject: Schema.NullOr(Schema.String),
  from: optionalAddresses,
  replyTo: optionalAddresses,
  messageId: headerIds,
  ...threading
})

const draft = Schema.Struct({ id: Id, keywords: flags, mailboxIds, ...threading })

const saved = Schema.Struct({ messageId: Id, draftsMailboxId: Id, state: Schema.NonEmptyString })

const setResult = Schema.Struct({
  newState: Schema.NonEmptyString,
  created: Schema.optionalKey(Schema.NullOr(Schema.Record(Id, Schema.Struct({ id: Id })))),
  notCreated: Schema.optionalKey(Schema.NullOr(Schema.Record(Id, ObjectData))),
  destroyed: Schema.optionalKey(Schema.NullOr(Schema.Array(Id))),
  notDestroyed: Schema.optionalKey(Schema.NullOr(Schema.Record(Id, ObjectData)))
})

const save = (
  connection: AccountConnection,
  draftsMailboxId: string,
  content: object,
  ifInState?: string
) =>
  Effect.gen(function* () {
    const result = yield* mailMethod(
      connection,
      'Email/set',
      { create: { draft: content }, ifInState },
      setResult
    )

    const messageId = result.created?.draft?.id

    if (!messageId || result.notCreated?.draft)
      return yield* Effect.fail(
        mailFailure('draft_unconfirmed', 'Check Drafts before creating another draft.')
      )

    return { messageId, draftsMailboxId, state: result.newState }
  })

const checkedDraft = (connection: AccountConnection, id: string) =>
  Effect.gen(function* () {
    const draftsMailboxId = yield* draftsMailbox(connection)
    const { item, state } = yield* getOne(connection, id, draft, Object.keys(draft.fields))

    if (
      !item.keywords.$draft ||
      item.mailboxIds[draftsMailboxId] !== true ||
      Object.keys(item.mailboxIds).length !== 1
    ) {
      return yield* Effect.fail(mailFailure('not_draft', 'Expected a draft filed only in Drafts'))
    }

    return { item, state, draftsMailboxId }
  })

const remove = (connection: AccountConnection, id: string, ifInState: string) =>
  Effect.gen(function* () {
    const deleted = yield* mailMethod(
      connection,
      'Email/set',
      { destroy: [id], ifInState },
      setResult
    )

    if (!deleted.destroyed?.includes(id) || deleted.notDestroyed?.[id])
      return yield* Effect.fail(
        mailFailure('draft_delete_unconfirmed', 'Check Drafts before deleting again.')
      )

    return deleted.newState
  })

export const fastmailDraftReplyAction = defineAction({
  id: 'fastmail.draft_reply',
  access: 'write',
  description:
    'Save an unsent reply to Reply-To or From using the original Message-ID and references. Review recipients before sending. Does not send, even with scheduledSendAt.',
  inputSchema: closedInput({ ...message, ...draftContent }),
  outputSchema: saved,
  execute: ({ integration, input }) =>
    withMail(integration, input.accountId, connection =>
      Effect.gen(function* () {
        const { item } = yield* getOne(
          connection,
          input.messageId,
          original,
          Object.keys(original.fields)
        )

        const to = (item.replyTo?.length ? item.replyTo : item.from)?.map(
          recipient => recipient.email
        )

        if (!to?.length || !to.every(Schema.is(address)) || !item.messageId?.length)
          return yield* Effect.fail(invalid('Cannot determine reply recipients or Message-ID'))
        const drafts = yield* draftsMailbox(connection)
        const title = (item.subject ?? '').replace(/[\r\n]+/gu, ' ').trim()
        const subject = /^re:/iu.test(title) ? title : `Re: ${title}`.trimEnd()
        const parent = item.references ?? (item.inReplyTo?.length === 1 ? item.inReplyTo : [])

        return yield* save(connection, drafts, {
          ...buildDraft({ ...input, to, subject }, drafts),
          inReplyTo: item.messageId,
          references: [...parent, ...item.messageId]
        })
      })
    )
})

export const fastmailDraftUpdateAction = defineAction({
  id: 'fastmail.draft_update',
  access: 'destructive',
  description:
    'Replace a draft with a new message ID. Supply all recipients, body and attachments again. Preserves reply references, not the scheduled time. Does not send, even with scheduledSendAt.',
  inputSchema: closedInput({ ...message, ...draftFields }),
  outputSchema: saved,
  execute: ({ integration, input }) =>
    withMail(integration, input.accountId, connection =>
      Effect.gen(function* () {
        const { item, state, draftsMailboxId } = yield* checkedDraft(connection, input.messageId)

        // RFC 8621 §4.6: message content is immutable. A single /set with create + destroy
        // could destroy the original even when creation fails. Chain two state-guarded writes.
        const replacement = yield* save(
          connection,
          draftsMailboxId,
          {
            ...buildDraft(input, draftsMailboxId),
            inReplyTo: item.inReplyTo,
            references: item.references
          },
          state
        )

        if (replacement.messageId === item.id || replacement.state === state)
          return yield* Effect.fail(invalid('Draft replacement not confirmed. Inspect Drafts.'))
        const removed = yield* remove(connection, item.id, replacement.state).pipe(Effect.result)

        if (Result.isFailure(removed))
          return yield* Effect.fail(
            new ProviderFailure({
              code: 'fastmail_draft_update_partial',
              message:
                'Replacement saved. Check both draft IDs before removing the old draft. Do not recreate.',
              underlying: {
                messageId: replacement.messageId,
                originalId: item.id,
                retryable: false
              }
            })
          )

        return { ...replacement, state: removed.success }
      })
    )
})

export const draftActions = [
  fastmailDraftReplyAction,
  fastmailDraftUpdateAction,
  defineAction({
    id: 'fastmail.draft_delete',
    access: 'destructive',
    description: 'Permanently delete an unsent draft filed only in Drafts.',
    inputSchema: closedInput(message),
    outputSchema: Schema.Struct({ messageId: Id }),
    execute: ({ integration, input }) =>
      withMail(integration, input.accountId, connection =>
        Effect.gen(function* () {
          const { state } = yield* checkedDraft(connection, input.messageId)
          yield* remove(connection, input.messageId, state)

          return { messageId: input.messageId }
        })
      )
  }),
  defineAction({
    id: 'fastmail.draft_compose',
    access: 'write',
    description:
      'Save a text or HTML draft in the account’s Drafts mailbox. Does not send, even with scheduledSendAt.',
    inputSchema: closedInput({ accountId, ...draftFields }),
    outputSchema: saved,
    execute: ({ integration, input }) =>
      withMail(integration, input.accountId, connection =>
        Effect.gen(function* () {
          const drafts = yield* draftsMailbox(connection)

          return yield* save(connection, drafts, buildDraft(input, drafts))
        })
      )
  })
]
