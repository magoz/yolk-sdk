// Native arguments follow RFC 8620 §5, RFC 8621, RFC 9610 and Fastmail's MaskedEmail extension.
import * as Schema from 'effect/Schema'
import { defineAction, type ConnectorActionAccess } from '../action.ts'
import { closedInput } from '../closed-input.ts'
import { call, fastmailGetSessionAction, JmapResult } from './jmap.ts'
import { Id, ObjectData, type Capability } from './shared.ts'

const ids = Schema.Array(Id)

const positive = Schema.Int.check(Schema.isGreaterThan(0))

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

const flag = Schema.optionalKey(Schema.Boolean)

const objects = Schema.Record(Id, ObjectData)

const state = Schema.NonEmptyString

const accountId = Schema.optionalKey(Id)

const properties = Schema.optionalKey(Schema.Array(Schema.NonEmptyString))

const selection = { accountId, ids: Schema.optionalKey(ids), properties }

const get = closedInput(selection)

const bodies = {
  properties,
  bodyProperties: properties,
  fetchTextBodyValues: flag,
  fetchHTMLBodyValues: flag,
  fetchAllBodyValues: flag,
  maxBodyValueBytes: Schema.optionalKey(count)
}

const getEmails = closedInput({ accountId, ids, ...bodies })

const getThreads = closedInput({ accountId, ids, properties })

const changes = closedInput({
  accountId,
  sinceState: state,
  maxChanges: Schema.optionalKey(positive)
})

const criteria = {
  accountId,
  filter: Schema.optionalKey(ObjectData),
  sort: Schema.optionalKey(Schema.Array(ObjectData)),
  calculateTotal: flag
}

const page = {
  ...criteria,
  position: Schema.optionalKey(Schema.Int),
  anchor: Schema.optionalKey(Id),
  anchorOffset: Schema.optionalKey(Schema.Int),
  limit: Schema.optionalKey(positive)
}

const delta = {
  ...criteria,
  sinceQueryState: state,
  maxChanges: Schema.optionalKey(positive),
  upToId: Schema.optionalKey(Id)
}

const query = closedInput(page)

const queryChanges = closedInput(delta)

const ifInState = Schema.optionalKey(state)

const edits = {
  accountId,
  ifInState,
  create: Schema.optionalKey(objects),
  update: Schema.optionalKey(objects)
}

const hasEdits = (value: { readonly create?: object; readonly update?: object }) =>
  Object.keys(value.create ?? {}).length + Object.keys(value.update ?? {}).length > 0

const set = closedInput(edits).check(Schema.makeFilter(hasEdits))

const removal = { accountId, ifInState, destroy: Schema.NonEmptyArray(Id) }

const destroy = closedInput(removal)

const copy = closedInput({
  accountId,
  ifInState,
  fromAccountId: Id,
  ifFromInState: Schema.optionalKey(state),
  create: objects,
  onSuccessDestroyOriginal: flag,
  destroyFromIfInState: Schema.optionalKey(state)
})

const submit = closedInput({
  ...edits,
  destroy: Schema.optionalKey(ids),
  onSuccessUpdateEmail: Schema.optionalKey(Schema.Record(Schema.String, ObjectData)),
  onSuccessDestroyEmail: Schema.optionalKey(Schema.Array(Schema.NonEmptyString))
})

// Validate the standard envelopes while preserving projection-dependent fields and vendor data.
// RFC 8620 §3.5: a nullable argument may be omitted, including in responses.
const maybeIds = Schema.optionalKey(Schema.NullOr(ids))

const maybeObjects = Schema.optionalKey(Schema.NullOr(objects))

const list = { list: Schema.Array(ObjectData), notFound: maybeIds }

const got = Schema.Struct({ ...list, state })

// Fastmail returns state: "" for an unset vacation reply and an empty masked email list.
const gotAllowEmptyState = Schema.Struct({ ...list, state: Schema.String })

const changed = Schema.Struct({
  oldState: state,
  newState: state,
  hasMoreChanges: Schema.Boolean,
  created: ids,
  updated: ids,
  destroyed: ids
})

const queried = Schema.Struct({
  queryState: state,
  canCalculateChanges: Schema.Boolean,
  position: count,
  ids
})

const queryDelta = Schema.Struct({
  oldQueryState: state,
  newQueryState: state,
  removed: ids,
  added: Schema.Array(Schema.Struct({ id: Id, index: count }))
})

const creation = {
  newState: state,
  created: maybeObjects,
  notCreated: maybeObjects
}

const saved = Schema.Struct({
  ...creation,
  updated: Schema.optionalKey(Schema.NullOr(Schema.Record(Id, Schema.NullOr(ObjectData)))),
  destroyed: maybeIds,
  notUpdated: maybeObjects,
  notDestroyed: maybeObjects
})

const copied = Schema.Struct({ ...creation, fromAccountId: Id })

const method =
  (capability: Capability) =>
  <S extends Schema.Schema<{ readonly accountId?: string }> & { readonly DecodingServices: never }>(
    id: string,
    name: string,
    access: ConnectorActionAccess,
    inputSchema: S,
    responseSchema: Schema.ConstraintDecoder<unknown>,
    description: string
  ) =>
    defineAction({
      id: `fastmail.${id}`,
      description: `${description} JMAP ${name}; defaults to the primary account.`,
      access,
      inputSchema,
      outputSchema: JmapResult,
      execute: ({ integration, input }) =>
        call(integration, capability, name, input, responseSchema)
    })

const mail = method('mail')

const submission = method('submission')

const contacts = method('contacts')

const vacation = method('vacation')

const masked = method('masked')

export const address = Schema.String.check(
  Schema.isPattern(/^[^\s<>,;@\p{Cc}]+@[^\s<>,;@\p{Cc}]+$/u)
)

export const draftContent = {
  from: address,
  text: Schema.String,
  contentType: Schema.optionalKey(Schema.Literals(['text', 'html'])),
  attachments: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ blobId: Id, name: Schema.NonEmptyString, type: Schema.NonEmptyString })
    )
  )
}

export const draftFields = {
  ...draftContent,
  to: Schema.Array(address),
  cc: Schema.optionalKey(Schema.Array(address)),
  bcc: Schema.optionalKey(Schema.Array(address)),
  subject: Schema.String.check(Schema.isPattern(/^[^\r\n]*$/u))
}

export const buildDraft = (
  input: Schema.Struct<typeof draftFields>['Type'],
  draftsMailboxId: string
) => {
  const addresses = (values: readonly string[]) => values.map(email => ({ email }))

  const html = input.contentType === 'html'

  return {
    mailboxIds: { [draftsMailboxId]: true },
    keywords: { $draft: true, $seen: true },
    from: addresses([input.from]),
    to: addresses(input.to),
    cc: addresses(input.cc ?? []),
    bcc: addresses(input.bcc ?? []),
    subject: input.subject,
    [html ? 'htmlBody' : 'textBody']: [{ partId: 'text', type: html ? 'text/html' : 'text/plain' }],
    bodyValues: { text: { value: input.text } },
    attachments: input.attachments ?? []
  }
}

export const fastmailCreateDraftAction = defineAction({
  id: 'fastmail.create_draft',
  access: 'write',
  description:
    'Save a text or HTML draft. Use the drafts mailbox ID and the sender address from get_identities. Attach previously uploaded blobs by ID.',
  inputSchema: closedInput({ accountId, draftsMailboxId: Id, ...draftFields }),
  outputSchema: JmapResult,
  execute: ({ integration, input }) => {
    const draft = buildDraft(input, input.draftsMailboxId)

    const args = { accountId: input.accountId, create: { draft } }

    return call(integration, 'mail', 'Email/set', args, saved)
  }
})

export const fastmailSendMessageAction = defineAction({
  id: 'fastmail.send_message',
  access: 'destructive',
  description:
    'Submit a saved draft once and move it to Sent on acceptance. Never retry without checking submission status.',
  inputSchema: closedInput({
    accountId,
    emailId: Id,
    identityId: Id,
    draftsMailboxId: Id,
    sentMailboxId: Id
  }).check(Schema.makeFilter(value => value.draftsMailboxId !== value.sentMailboxId)),
  outputSchema: JmapResult,
  execute: ({ integration, input }) => {
    const args = {
      accountId: input.accountId,
      create: { send: { emailId: input.emailId, identityId: input.identityId } },
      onSuccessUpdateEmail: {
        '#send': {
          'keywords/$draft': null,
          [`mailboxIds/${input.draftsMailboxId}`]: null,
          [`mailboxIds/${input.sentMailboxId}`]: true
        }
      }
    }

    return call(integration, 'submission', 'EmailSubmission/set', args, saved)
  }
})

export const fastmailJmapActions = [
  fastmailGetSessionAction,
  fastmailCreateDraftAction,
  fastmailSendMessageAction,
  mail(
    'get_mailboxes',
    'Mailbox/get',
    'read',
    get,
    got,
    'List folders and labels, or fetch by IDs.'
  ),
  mail('mailbox_changes', 'Mailbox/changes', 'read', changes, changed, 'Sync mailbox changes.'),
  mail(
    'query_mailboxes',
    'Mailbox/query',
    'read',
    closedInput({ ...page, sortAsTree: flag, filterAsTree: flag }),
    queried,
    'Find mailbox IDs by role, parent or name.'
  ),
  mail(
    'mailbox_query_changes',
    'Mailbox/queryChanges',
    'read',
    closedInput({ ...delta, sortAsTree: flag, filterAsTree: flag }),
    queryDelta,
    'Sync a mailbox query only if canCalculateChanges was true. Otherwise or on cannotCalculateChanges, rerun the query.'
  ),
  mail(
    'set_mailboxes',
    'Mailbox/set',
    'write',
    set,
    saved,
    'Create, rename or reorganize mailboxes.'
  ),
  mail(
    'delete_mailboxes',
    'Mailbox/set',
    'destructive',
    closedInput({ ...removal, onDestroyRemoveEmails: flag }),
    saved,
    'Delete mailboxes and optionally their messages.'
  ),
  mail(
    'get_threads',
    'Thread/get',
    'read',
    getThreads,
    got,
    'Fetch threads and their ordered email IDs.'
  ),
  mail('thread_changes', 'Thread/changes', 'read', changes, changed, 'Sync threads.'),
  mail(
    'get_emails',
    'Email/get',
    'read',
    getEmails,
    got,
    'Read messages. Request textBody and bodyValues with fetchTextBodyValues for text, attachments for blob IDs.'
  ),
  mail('email_changes', 'Email/changes', 'read', changes, changed, 'Sync messages.'),
  mail(
    'query_emails',
    'Email/query',
    'read',
    closedInput({ ...page, collapseThreads: flag }),
    queried,
    'Search message IDs using filter fields such as text, from, subject, inMailbox, hasKeyword or after.'
  ),
  mail(
    'email_query_changes',
    'Email/queryChanges',
    'read',
    closedInput({ ...delta, collapseThreads: flag }),
    queryDelta,
    'Sync a message search only if canCalculateChanges was true. Otherwise or on cannotCalculateChanges, rerun the query.'
  ),
  mail(
    'set_emails',
    'Email/set',
    'write',
    set,
    saved,
    'Create drafts or patch keywords ($seen, $flagged) and mailboxIds. Does not submit mail.'
  ),
  mail(
    'delete_emails',
    'Email/set',
    'destructive',
    destroy,
    saved,
    'Permanently destroy messages.'
  ),
  mail(
    'copy_emails',
    'Email/copy',
    'destructive',
    copy,
    copied,
    'Copy messages across accounts, optionally deleting originals.'
  ),
  mail(
    'import_emails',
    'Email/import',
    'write',
    closedInput({ accountId, ifInState, emails: objects }),
    Schema.Struct(creation),
    'Import uploaded RFC 5322 messages by blob ID.'
  ),
  mail(
    'parse_emails',
    'Email/parse',
    'read',
    closedInput({ accountId, blobIds: ids, ...bodies }),
    Schema.Struct({ parsed: maybeObjects, notParsable: maybeIds, notFound: maybeIds }),
    'Parse messages from blobs.'
  ),
  mail(
    'get_search_snippets',
    'SearchSnippet/get',
    'read',
    closedInput({ accountId, filter: Schema.NullOr(ObjectData), emailIds: ids }),
    Schema.Struct(list),
    'Highlight search matches.'
  ),
  submission('get_identities', 'Identity/get', 'read', get, got, 'List sending identities.'),
  submission(
    'identity_changes',
    'Identity/changes',
    'read',
    changes,
    changed,
    'Sync sending identities.'
  ),
  submission(
    'set_identities',
    'Identity/set',
    'write',
    set,
    saved,
    'Create or update sending identities where permitted.'
  ),
  submission(
    'delete_identities',
    'Identity/set',
    'destructive',
    destroy,
    saved,
    'Delete sending identities where permitted.'
  ),
  submission(
    'get_submissions',
    'EmailSubmission/get',
    'read',
    get,
    got,
    'Read submission and delivery status.'
  ),
  submission(
    'submission_changes',
    'EmailSubmission/changes',
    'read',
    changes,
    changed,
    'Sync submissions.'
  ),
  submission(
    'query_submissions',
    'EmailSubmission/query',
    'read',
    query,
    queried,
    'Find submissions.'
  ),
  submission(
    'submission_query_changes',
    'EmailSubmission/queryChanges',
    'read',
    queryChanges,
    queryDelta,
    'Sync a submission search only if canCalculateChanges was true. Otherwise or on cannotCalculateChanges, rerun the query.'
  ),
  submission(
    'set_submissions',
    'EmailSubmission/set',
    'destructive',
    submit,
    saved,
    'Send an existing email via create keyed by client ID with emailId and identityId, update or destroy submissions. Never retry automatically.'
  ),
  vacation(
    'get_vacation_response',
    'VacationResponse/get',
    'read',
    get,
    gotAllowEmptyState,
    'Read the automatic vacation reply.'
  ),
  vacation(
    'set_vacation_response',
    'VacationResponse/set',
    'write',
    closedInput({ accountId, ifInState, update: Schema.Struct({ singleton: ObjectData }) }),
    saved,
    'Update the singleton vacation reply and schedule.'
  ),
  contacts('get_address_books', 'AddressBook/get', 'read', get, got, 'List address books.'),
  contacts(
    'address_book_changes',
    'AddressBook/changes',
    'read',
    changes,
    changed,
    'Sync address books.'
  ),
  contacts(
    'set_address_books',
    'AddressBook/set',
    'write',
    closedInput({ ...edits, onSuccessSetIsDefault: Schema.optionalKey(Schema.NonEmptyString) }),
    saved,
    'Create, rename or set the default address book.'
  ),
  contacts(
    'delete_address_books',
    'AddressBook/set',
    'destructive',
    closedInput({ ...removal, onDestroyRemoveContents: flag }),
    saved,
    'Delete address books, optionally removing contacts.'
  ),
  contacts(
    'get_contacts',
    'ContactCard/get',
    'read',
    get,
    got,
    'Fetch JSContact cards including groups.'
  ),
  contacts('contact_changes', 'ContactCard/changes', 'read', changes, changed, 'Sync contacts.'),
  contacts(
    'query_contacts',
    'ContactCard/query',
    'read',
    query,
    queried,
    'Find contacts by text, email or address book.'
  ),
  contacts(
    'contact_query_changes',
    'ContactCard/queryChanges',
    'read',
    queryChanges,
    queryDelta,
    'Sync a contact search only if canCalculateChanges was true. Otherwise or on cannotCalculateChanges, rerun the query.'
  ),
  contacts(
    'set_contacts',
    'ContactCard/set',
    'write',
    set,
    saved,
    'Create or patch contacts and groups.'
  ),
  contacts(
    'delete_contacts',
    'ContactCard/set',
    'destructive',
    destroy,
    saved,
    'Delete contacts and groups.'
  ),
  contacts(
    'copy_contacts',
    'ContactCard/copy',
    'destructive',
    copy,
    copied,
    'Copy contacts between accounts, optionally deleting originals.'
  ),
  masked(
    'get_masked_emails',
    'MaskedEmail/get',
    'read',
    get,
    gotAllowEmptyState,
    'List masked addresses and their states.'
  ),
  masked(
    'set_masked_emails',
    'MaskedEmail/set',
    'destructive',
    closedInput({ ...edits, destroy: Schema.optionalKey(ids) }),
    saved,
    'Generate or change masked addresses, including disabling and deleting them.'
  ),
  method('core')(
    'copy_blobs',
    'Blob/copy',
    'write',
    closedInput({ accountId, fromAccountId: Id, blobIds: ids }),
    Schema.Struct({
      fromAccountId: Id,
      copied: Schema.optionalKey(Schema.NullOr(Schema.Record(Id, Id))),
      notCopied: maybeObjects
    }),
    'Copy uploaded blobs between accounts.'
  )
]
