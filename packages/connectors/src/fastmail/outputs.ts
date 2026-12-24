// Native actions keep vendor extensions in `result`. These schemas keep only documented fields, for
// hosts that show results to a model or read them in code.
import * as Schema from 'effect/Schema'

const text = Schema.optionalKey(Schema.NullOr(Schema.String))

const count = Schema.optionalKey(Schema.Int)

const ids = Schema.Array(Schema.String)

const maybeIds = Schema.optionalKey(Schema.NullOr(ids))

const addresses = Schema.optionalKey(
  Schema.NullOr(Schema.Array(Schema.Struct({ email: Schema.String, name: text })))
)

const flagSet = Schema.Record(Schema.String, Schema.Literal(true))

const flags = Schema.optionalKey(flagSet)

const envelope = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.Struct({ result: Schema.Struct({ accountId: Schema.String, ...fields }) })

const list = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
  envelope({
    state: Schema.String,
    list: Schema.Array(Schema.Struct({ id: Schema.String, ...fields })),
    notFound: maybeIds
  })

const query = envelope({
  ids,
  queryState: Schema.String,
  canCalculateChanges: Schema.Boolean,
  position: Schema.Int,
  total: count
})

const changes = envelope({
  oldState: Schema.String,
  newState: Schema.String,
  hasMoreChanges: Schema.Boolean,
  created: ids,
  updated: ids,
  destroyed: ids
})

const queryChanges = envelope({
  oldQueryState: Schema.String,
  newQueryState: Schema.String,
  total: count,
  removed: ids,
  added: Schema.Array(Schema.Struct({ id: Schema.String, index: Schema.Int }))
})

const mutation = envelope({
  newState: Schema.String,
  created: Schema.optionalKey(
    Schema.NullOr(Schema.Record(Schema.String, Schema.Struct({ id: Schema.String })))
  ),
  destroyed: maybeIds
})

// `sendAt` is the time Fastmail confirms for a scheduled email.
const submitted = envelope({
  ...mutation.fields.result.fields,
  created: Schema.optionalKey(
    Schema.NullOr(
      Schema.Record(
        Schema.String,
        Schema.Struct({ id: Schema.String, sendAt: text, undoStatus: text })
      )
    )
  )
})

// The generated address is only in this acknowledgement.
const maskedMutation = envelope({
  ...mutation.fields.result.fields,
  created: Schema.optionalKey(
    Schema.NullOr(Schema.Record(Schema.String, Schema.Struct({ id: Schema.String, email: text })))
  )
})

const directory = list({
  name: text,
  parentId: text,
  role: text,
  sortOrder: count,
  totalEmails: count,
  unreadEmails: count
})

// `headers` keeps repeated fields in wire order. The single-field selectors cover common triage
// without fetching every transport header.
const emailFields = {
  threadId: text,
  subject: text,
  receivedAt: text,
  sentAt: text,
  preview: text,
  from: addresses,
  to: addresses,
  cc: addresses,
  bcc: addresses,
  replyTo: addresses,
  sender: addresses,
  messageId: maybeIds,
  inReplyTo: maybeIds,
  references: maybeIds,
  mailboxIds: flags,
  keywords: flags,
  hasAttachment: Schema.optionalKey(Schema.Boolean),
  size: count,
  headers: Schema.optionalKey(
    Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String }))
  ),
  'header:List-Unsubscribe': text,
  'header:List-Unsubscribe-Post': text,
  'header:List-Id': text,
  'header:Auto-Submitted': text,
  'header:Delivered-To': text,
  'header:X-Original-To': text,
  'header:Precedence': text,
  'header:X-Auto-Response-Suppress': text
}

/** The `fastmail.get_emails` properties that `fastmailJmapOutputs` returns. */
export const FastmailEmailProperty = Schema.Literals([
  'id',
  'threadId',
  'subject',
  'receivedAt',
  'sentAt',
  'preview',
  'from',
  'to',
  'cc',
  'bcc',
  'replyTo',
  'sender',
  'messageId',
  'inReplyTo',
  'references',
  'mailboxIds',
  'keywords',
  'hasAttachment',
  'size',
  'headers',
  'header:List-Unsubscribe',
  'header:List-Unsubscribe-Post',
  'header:List-Id',
  'header:Auto-Submitted',
  'header:Delivered-To',
  'header:X-Original-To',
  'header:Precedence',
  'header:X-Auto-Response-Suppress'
])

/** Documented output fields by action id. Bodies and other native fields are dropped; read those
 * from the action's own `JmapResult`. */
export const fastmailJmapOutputs = {
  'fastmail.get_mailboxes': directory,
  'fastmail.query_mailboxes': query,
  'fastmail.mailbox_changes': changes,
  'fastmail.mailbox_query_changes': queryChanges,
  'fastmail.set_mailboxes': mutation,
  'fastmail.delete_mailboxes': mutation,
  'fastmail.get_threads': list({ emailIds: Schema.optionalKey(ids) }),
  'fastmail.thread_changes': changes,
  'fastmail.get_emails': list(emailFields),
  'fastmail.query_emails': query,
  'fastmail.email_changes': changes,
  'fastmail.email_query_changes': queryChanges,
  'fastmail.get_search_snippets': envelope({
    list: Schema.Array(Schema.Struct({ emailId: Schema.String, subject: text, preview: text }))
  }),
  'fastmail.create_draft': mutation,
  'fastmail.set_emails': mutation,
  'fastmail.delete_emails': mutation,
  'fastmail.copy_emails': mutation,
  'fastmail.import_emails': mutation,
  'fastmail.parse_emails': envelope({
    parsed: Schema.optionalKey(
      Schema.NullOr(
        Schema.Record(
          Schema.String,
          // RFC 8621 §4.9: a parsed blob is not stored, so it has no mailboxes or keywords.
          Schema.Struct({
            ...emailFields,
            mailboxIds: Schema.optionalKey(Schema.NullOr(flagSet)),
            keywords: Schema.optionalKey(Schema.NullOr(flagSet))
          })
        )
      )
    ),
    notParsable: maybeIds,
    notFound: maybeIds
  }),
  'fastmail.copy_blobs': envelope({
    fromAccountId: Schema.String,
    copied: Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, Schema.String)))
  }),
  'fastmail.get_identities': list({ name: text, email: text, replyTo: addresses, bcc: addresses }),
  'fastmail.identity_changes': changes,
  'fastmail.set_identities': mutation,
  'fastmail.delete_identities': mutation,
  'fastmail.get_submissions': list({
    emailId: text,
    identityId: text,
    threadId: text,
    sendAt: text,
    undoStatus: text,
    deliveryStatus: Schema.optionalKey(
      Schema.NullOr(
        Schema.Record(Schema.String, Schema.Struct({ delivered: text, displayed: text }))
      )
    )
  }),
  'fastmail.query_submissions': query,
  'fastmail.submission_changes': changes,
  'fastmail.submission_query_changes': queryChanges,
  'fastmail.set_submissions': submitted,
  'fastmail.send_message': submitted,
  'fastmail.send_verified_message': submitted,
  'fastmail.get_vacation_response': list({
    isEnabled: Schema.optionalKey(Schema.Boolean),
    fromDate: text,
    toDate: text,
    subject: text,
    textBody: text,
    htmlBody: text
  }),
  'fastmail.set_vacation_response': mutation,
  'fastmail.get_masked_emails': list({
    email: text,
    state: text,
    description: text,
    forDomain: text
  }),
  'fastmail.set_masked_emails': maskedMutation,
  'fastmail.get_address_books': directory,
  'fastmail.address_book_changes': changes,
  'fastmail.set_address_books': mutation,
  'fastmail.delete_address_books': mutation,
  'fastmail.get_contacts': list({
    uid: text,
    kind: text,
    name: Schema.optionalKey(Schema.Struct({ full: text })),
    emails: Schema.optionalKey(
      Schema.Record(Schema.String, Schema.Struct({ address: Schema.String }))
    ),
    phones: Schema.optionalKey(
      Schema.Record(Schema.String, Schema.Struct({ number: Schema.String }))
    )
  }),
  'fastmail.query_contacts': query,
  'fastmail.contact_changes': changes,
  'fastmail.contact_query_changes': queryChanges,
  'fastmail.set_contacts': mutation,
  'fastmail.delete_contacts': mutation,
  'fastmail.copy_contacts': mutation
}
