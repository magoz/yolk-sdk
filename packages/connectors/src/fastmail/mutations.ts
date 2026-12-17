import { Effect, Result } from 'effect'
import * as Schema from 'effect/Schema'
import { defineAction } from '../action.ts'
import { closedInput } from '../closed-input.ts'
import {
  EmailBatchMessageIds,
  EmailBatchOperationOutput,
  EmailBatchResultItem,
  makeEmailBatchSummary
} from '../email-batch.ts'
import { ProviderFailure } from '../result.ts'
import type { AccountConnection } from './jmap.ts'
import {
  accountId,
  getRecords,
  mailboxIds,
  mailboxRoles,
  mailFailure,
  mailMethod,
  withMail
} from './mail.ts'
import { Id, ObjectData } from './shared.ts'

const changes = Schema.Struct({
  newState: Schema.NonEmptyString,
  updated: Schema.optionalKey(Schema.NullOr(Schema.Record(Id, Schema.NullOr(ObjectData)))),
  notUpdated: Schema.optionalKey(
    Schema.NullOr(Schema.Record(Id, Schema.Struct({ type: Schema.String })))
  )
})

const codes = new Map([
  ['notFound', 'not_found'],
  ['forbidden', 'forbidden'],
  ['invalidPatch', 'invalid_patch'],
  ['invalidProperties', 'invalid_properties'],
  ['overQuota', 'over_quota'],
  ['stateMismatch', 'state_mismatch'],
  ['invalidArguments', 'invalid_arguments'],
  ['accountReadOnly', 'account_read_only'],
  ['accountNotFound', 'account_not_found'],
  ['accountNotSupportedByMethod', 'account_not_supported_by_method'],
  ['requestTooLarge', 'request_too_large'],
  ['serverFail', 'server_fail'],
  ['serverUnavailable', 'server_unavailable'],
  ['rateLimit', 'rate_limited']
])

const resultFor = (messageId: string, outcome: typeof changes.Type) => {
  const updated = Object.hasOwn(outcome.updated ?? {}, messageId)

  const failure = Object.hasOwn(outcome.notUpdated ?? {}, messageId)
    ? outcome.notUpdated?.[messageId]
    : undefined

  if (updated && !failure) return EmailBatchResultItem.make({ messageId, status: 'succeeded' })

  if (!updated && failure)
    return EmailBatchResultItem.make({
      messageId,
      status: 'failed',
      code: codes.get(failure.type) ?? 'update_failed'
    })

  return EmailBatchResultItem.make({
    messageId,
    status: 'unknown',
    code: 'invalid_acknowledgement'
  })
}

type Change =
  | { readonly kind: 'patch'; readonly patch: Schema.JsonObject }
  | { readonly kind: 'trash' }
  | { readonly kind: 'untrash' }

// All messages share one Email/set. Restores keep other mailbox memberships and add Inbox.
// Guard the read-dependent patch by the Email state so a concurrent move cannot be undone.
const updateMessages = (connection: AccountConnection, ids: readonly string[], change: Change) =>
  Effect.gen(function* () {
    let state: string | undefined
    let eligible = ids
    let missing: ReadonlySet<string> = new Set()
    let patch: Schema.JsonObject

    if (change.kind === 'patch') patch = change.patch
    else {
      const role = yield* mailboxRoles(connection)
      const trash = yield* role('trash')

      if (change.kind === 'trash') patch = { mailboxIds: { [trash]: true } }
      else {
        const inbox = yield* role('inbox')

        if (inbox === trash)
          return yield* Effect.fail(
            mailFailure('mailbox_unavailable', 'Inbox and Trash must be distinct')
          )

        const records = yield* getRecords(
          connection,
          ids,
          Schema.Struct({ id: Id, mailboxIds }),
          {
            properties: ['id', 'mailboxIds']
          },
          'Email/get',
          'report'
        )

        state = records.state
        missing = records.missing
        eligible = ids.filter(id => records.byId.get(id)?.mailboxIds[trash] === true)
        patch = { [`mailboxIds/${trash}`]: null, [`mailboxIds/${inbox}`]: true }
      }
    }

    const update = Object.fromEntries(eligible.map(id => [id, patch]))

    const outcome = eligible.length
      ? yield* mailMethod(connection, 'Email/set', { update, ifInState: state }, changes).pipe(
          Effect.result
        )
      : undefined

    return ids.map(messageId => {
      if (missing.has(messageId))
        return EmailBatchResultItem.make({ messageId, status: 'failed', code: 'not_found' })

      if (!outcome || !Object.hasOwn(update, messageId))
        return EmailBatchResultItem.make({
          messageId,
          status: 'not_attempted',
          code: 'not_in_trash'
        })

      if (Result.isSuccess(outcome)) return resultFor(messageId, outcome.success)
      const failure = outcome.failure

      let rejection: string | undefined

      if (failure instanceof ProviderFailure) {
        const code = failure.code.replace(/^fastmail_/u, '')

        // RFC 8620 §3.6.2: only serverPartialFail permits a method error after changes.
        if (failure.status === undefined) {
          if (code !== 'serverPartialFail') rejection = codes.get(code) ?? 'method_error'
        } else if (failure.status >= 400 && failure.status < 500 && failure.status !== 408)
          rejection = code
      }

      return EmailBatchResultItem.make({
        messageId,
        status: rejection ? 'failed' : 'unknown',
        code: rejection ?? 'write_unconfirmed'
      })
    })
  })

const messageIds = EmailBatchMessageIds.check(Schema.makeFilter(ids => ids.every(Schema.is(Id))))

const labelIds = Schema.optionalKey(
  Schema.Array(Id).check(Schema.isBetweenLength(1, 100), Schema.isUnique())
)

const single = { accountId, messageId: Id }

const batch = { accountId, messageIds }

const labels = { addLabelIds: labelIds, removeLabelIds: labelIds }

const hasLabels = Schema.makeFilter(
  (value: Schema.Struct<typeof labels>['Type']) => !!(value.addLabelIds || value.removeLabelIds)
)

type Input<A> = Schema.Schema<A> & { readonly DecodingServices: never }

const mutations = <
  S extends Input<Schema.Struct<typeof single>['Type']>,
  B extends Input<Schema.Struct<typeof batch>['Type']>
>(
  name: string,
  description: string,
  one: S,
  many: B,
  change: (input: S['Type'] | B['Type']) => Change
) => [
  defineAction({
    id: `fastmail.${name}`,
    access: 'write',
    description,
    inputSchema: one,
    outputSchema: Schema.Struct({ messageId: Id }),
    execute: ({ integration, input }) =>
      withMail(integration, input.accountId, connection =>
        Effect.gen(function* () {
          const [item] = yield* updateMessages(connection, [input.messageId], change(input))

          if (item?.status !== 'succeeded') {
            const message =
              item?.status === 'failed' || item?.status === 'not_attempted'
                ? 'The message was not changed.'
                : 'Message change unconfirmed. Check the message before retrying.'

            return yield* Effect.fail(mailFailure(item?.code ?? 'write_unconfirmed', message))
          }

          return { messageId: input.messageId }
        })
      )
  }),
  defineAction({
    id: `fastmail.batch_${name}`,
    access: 'write',
    description: `${description} Up to 100 unique message IDs. Inspect each result.`,
    inputSchema: many,
    outputSchema: EmailBatchOperationOutput,
    execute: ({ integration, input }) =>
      withMail(integration, input.accountId, connection =>
        Effect.gen(function* () {
          const results = yield* updateMessages(connection, input.messageIds, change(input))

          return EmailBatchOperationOutput.make({
            results,
            summary: makeEmailBatchSummary(results)
          })
        })
      )
  })
]

export const mutationActions = [
  ...mutations(
    'set_read',
    'Mark mail read or unread.',
    closedInput({ ...single, isRead: Schema.Boolean }),
    closedInput({ ...batch, isRead: Schema.Boolean }),
    ({ isRead }) => ({ kind: 'patch', patch: { 'keywords/$seen': isRead || null } })
  ),
  ...mutations(
    'set_starred',
    'Set or clear the star.',
    closedInput({ ...single, isStarred: Schema.Boolean }),
    closedInput({ ...batch, isStarred: Schema.Boolean }),
    ({ isStarred }) => ({ kind: 'patch', patch: { 'keywords/$flagged': isStarred || null } })
  ),
  ...mutations(
    'move',
    'Move to one mailbox, replacing all existing memberships.',
    closedInput({ ...single, destinationMailboxId: Id }),
    closedInput({ ...batch, destinationMailboxId: Id }),
    ({ destinationMailboxId }) => ({
      kind: 'patch',
      patch: { mailboxIds: { [destinationMailboxId]: true } }
    })
  ),
  ...mutations(
    'trash',
    'Move to Trash, replacing all existing memberships.',
    closedInput(single),
    closedInput(batch),
    () => ({ kind: 'trash' })
  ),
  ...mutations(
    'untrash',
    'Remove from Trash and add Inbox. Previous folders are not restored.',
    closedInput(single),
    closedInput(batch),
    () => ({ kind: 'untrash' })
  ),
  ...mutations(
    'modify_labels',
    'Add or remove mailbox IDs without replacing other memberships. Removal wins.',
    closedInput({ ...single, ...labels }).check(hasLabels),
    closedInput({ ...batch, ...labels }).check(hasLabels),
    ({ addLabelIds, removeLabelIds }) => ({
      kind: 'patch',
      patch: Object.fromEntries([
        ...(addLabelIds ?? []).map(id => [`mailboxIds/${id}`, true]),
        ...(removeLabelIds ?? []).map(id => [`mailboxIds/${id}`, null])
      ])
    })
  )
]
