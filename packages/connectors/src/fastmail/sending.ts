// RFC 8621 §§4, 6 and 7. A submission names a saved Email by ID, so review the saved draft, not the
// input it was created from.
import { Effect, Equal, Predicate } from 'effect'
import * as Schema from 'effect/Schema'
import { defineAction } from '../action.ts'
import { closedInput } from '../closed-input.ts'
import { ConnectorError } from '../error.ts'
import type { ConnectorIntegration } from '../integration.ts'
import { ActionResult, ProviderFailure } from '../result.ts'
import {
  callConnected,
  connectAccount,
  JmapResult,
  postMethods,
  type AccountConnection,
  type FastmailSession
} from './jmap.ts'
import { flags, mailboxIds, mailFailure, optionalAddresses } from './mail.ts'
import { address, senderName, savedResponse, submissionArgs } from './methods.ts'
import { fastmailConnectorId, fastmailScopes, Id, invalid, invalidResponse } from './shared.ts'

/** Whether live discovery shows writable mail and submission on this one account. Token scopes span
 * every account, so they cannot prove it. */
export const fastmailAccountCanSend = (session: typeof FastmailSession.Type, accountId: string) => {
  const account = Object.hasOwn(session.accounts, accountId)
    ? session.accounts[accountId]
    : undefined

  return (
    account?.isReadOnly === false &&
    [fastmailScopes.mail, fastmailScopes.submission].every(
      scope =>
        Object.hasOwn(session.capabilities, scope) &&
        Object.hasOwn(account.accountCapabilities, scope)
    )
  )
}

export const FastmailSendingIdentity = Schema.Struct({
  id: Id,
  email: address,
  // An identity can have no name. A control character could forge header text.
  name: Schema.String.check(Schema.isPattern(/^[^\p{Cc}]*$/u))
})

const wireIdentity = Schema.Struct({
  id: Id,
  email: Schema.NonEmptyString,
  // Required even when empty, so an incomplete read cannot pass for an unnamed identity.
  name: Schema.NullOr(Schema.String)
})

const getFields = {
  accountId: Id,
  state: Schema.NonEmptyString,
  notFound: Schema.optionalKey(Schema.NullOr(Schema.Array(Id)))
}

const decodeInput = <A>(
  integration: ConnectorIntegration,
  schema: Schema.Schema<A> & { readonly DecodingServices: never },
  input: unknown
) =>
  integration.connectorId === fastmailConnectorId
    ? Schema.decodeUnknownEffect(schema)(input).pipe(
        Effect.mapError(() => invalid('Invalid Fastmail sending input'))
      )
    : Effect.fail(invalid('Expected Fastmail integration'))

const Sender = closedInput({ accountId: Schema.optionalKey(Id), from: Schema.NonEmptyString })

const decodeResponses = <A>(
  schema: Schema.Schema<A> & { readonly DecodingServices: never },
  value: unknown
) => Schema.decodeUnknownEffect(schema)(value).pipe(Effect.mapError(() => invalidResponse()))

/**
 * The one identity whose address is exactly `from`. Duplicates and wildcard identities cannot name
 * a sender. Every returned identity must carry an address, or the match cannot be proved unique.
 * Needs submission access; a mail-only token gets `fastmail_unsupported`.
 */
export const fastmailFindSendingIdentity = (
  integration: ConnectorIntegration,
  input: typeof Sender.Type
) =>
  Effect.gen(function* () {
    const { accountId: requested, from } = yield* decodeInput(integration, Sender, input)
    const connection = yield* connectAccount(integration, 'submission', requested)

    if (Predicate.isTagged(connection, 'Failure')) return connection
    const { accountId } = connection.value

    const response = yield* postMethods(connection.value, [
      ['Identity/get', { accountId, properties: Object.keys(FastmailSendingIdentity.fields) }, 'i']
    ])

    if (Predicate.isTagged(response, 'Failure')) return response

    const [[, { accountId: answered, list, notFound }]] = yield* decodeResponses(
      Schema.Tuple([
        Schema.Tuple([
          Schema.Literal('Identity/get'),
          Schema.Struct({ ...getFields, list: Schema.Array(wireIdentity) }),
          Schema.Literal('i')
        ])
      ]),
      response.value.methodResponses
    )

    // All identities were requested, so a missing one means an incomplete list.
    if (answered !== accountId || notFound?.length) return yield* Effect.fail(invalidResponse())
    const [match, ...others] = list.filter(item => item.email === from)

    if (!match || others.length || from.includes('*'))
      return ActionResult.failure(
        mailFailure(
          'identity_mismatch',
          'Expected exactly one sending identity with this address. Wildcards cannot send.'
        )
      )

    const identity = yield* decodeResponses(FastmailSendingIdentity, {
      ...match,
      name: match.name ?? ''
    })

    return ActionResult.success(identity)
  })

const headerIds = Schema.Array(Schema.String.check(Schema.isPattern(/^[^\s<>\p{Cc}]+$/u)))

const attachment = Schema.Struct({
  blobId: Id,
  name: Schema.NonEmptyString,
  type: Schema.NonEmptyString,
  size: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
})

const verifiedFields = {
  accountId: Schema.optionalKey(Id),
  emailId: Id,
  identityId: Id,
  draftsMailboxId: Id,
  sentMailboxId: Id,
  from: address,
  fromName: Schema.optionalKey(senderName),
  to: Schema.Array(address),
  cc: Schema.Array(address),
  bcc: Schema.Array(address),
  subject: Schema.String.check(Schema.isPattern(/^[^\r\n]*$/u)),
  text: Schema.String,
  contentType: Schema.optionalKey(Schema.Literals(['text', 'html'])),
  attachments: Schema.optionalKey(Schema.Array(attachment)),
  inReplyTo: Schema.optionalKey(headerIds),
  references: Schema.optionalKey(headerIds)
}

/** Everything a reviewer saw. An omitted optional field asserts that the draft has none. */
export const FastmailReviewedDraft = closedInput(verifiedFields).check(
  Schema.makeFilter(value => value.draftsMailboxId !== value.sentMailboxId)
)

type Reviewed = typeof FastmailReviewedDraft.Type

const partFields = {
  type: Schema.String,
  partId: Schema.optionalKey(Schema.NullOr(Schema.NonEmptyString)),
  disposition: Schema.optionalKey(Schema.NullOr(Schema.String)),
  name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  blobId: Schema.optionalKey(Schema.NullOr(Id)),
  size: Schema.optionalKey(Schema.Int)
}

const childPart = Schema.Struct({
  ...partFields,
  subParts: Schema.optionalKey(Schema.NullOr(Schema.Array(Schema.Json)))
})

const savedDraft = Schema.Struct({
  id: Id,
  headers: Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String })),
  keywords: flags,
  mailboxIds,
  from: optionalAddresses,
  to: optionalAddresses,
  cc: optionalAddresses,
  bcc: optionalAddresses,
  replyTo: optionalAddresses,
  sender: optionalAddresses,
  subject: Schema.NullOr(Schema.String),
  inReplyTo: Schema.optionalKey(Schema.NullOr(headerIds)),
  references: Schema.optionalKey(Schema.NullOr(headerIds)),
  bodyStructure: Schema.Struct({
    ...partFields,
    subParts: Schema.optionalKey(Schema.NullOr(Schema.Array(childPart)))
  }),
  bodyValues: Schema.Record(
    Schema.String,
    Schema.Struct({
      value: Schema.String,
      isEncodingProblem: Schema.Boolean,
      isTruncated: Schema.Boolean
    })
  )
})

const draftResponses = Schema.Tuple([
  Schema.Tuple([
    Schema.Literal('Email/get'),
    Schema.Struct({ ...getFields, list: Schema.Array(savedDraft) }),
    Schema.Literal('draft')
  ]),
  Schema.Tuple([
    Schema.Literal('Mailbox/get'),
    Schema.Struct({
      ...getFields,
      list: Schema.Array(
        Schema.Struct({ id: Id, role: Schema.optionalKey(Schema.NullOr(Schema.String)) })
      )
    }),
    Schema.Literal('folders')
  ]),
  Schema.Tuple([
    Schema.Literal('Identity/get'),
    Schema.Struct({ ...getFields, list: Schema.Array(wireIdentity) }),
    Schema.Literal('sender')
  ])
])

// Every requested ID must come back exactly once, as a record or as missing.
const covers = (
  result: {
    readonly accountId: string
    readonly list: ReadonlyArray<{ readonly id: string }>
    readonly notFound?: ReadonlyArray<string> | null
  },
  accountId: string,
  requested: ReadonlyArray<string>
) => {
  const ids = [...result.list.map(item => item.id), ...(result.notFound ?? [])]
  const returned = new Set(ids)

  return (
    result.accountId === accountId &&
    ids.length === requested.length &&
    returned.size === ids.length &&
    requested.every(id => returned.has(id))
  )
}

const sameAddresses = (
  actual: typeof savedDraft.Type.to,
  expected: ReadonlyArray<string> | undefined
) =>
  Equal.equals(
    (actual ?? []).map(item => item.email),
    expected ?? []
  )

// The reviewed input holds bare recipient addresses, so a display name was never seen.
const sameRecipients = (
  actual: typeof savedDraft.Type.to,
  expected: ReadonlyArray<string> | undefined
) => sameAddresses(actual, expected) && !actual?.some(item => item.name)

// RFC 8621 §4.1.2: parsed properties show only the last of repeated fields, flatten groups and may
// drop what they cannot parse. Compare the raw field as well: exactly one when a value is expected,
// none otherwise.
const sameHeader = (
  item: typeof savedDraft.Type,
  header: string,
  expected: boolean,
  matches: (raw: string) => boolean = () => true
) => {
  const values = item.headers
    .filter(({ name }) => name.trim().toLowerCase() === header)
    .map(({ value }) => value.replace(/\r?\n(?=[ \t])/gu, '').trim())

  const [raw, ...repeated] = values

  return expected
    ? raw !== undefined && raw !== '' && !repeated.length && matches(raw)
    : values.length < 2 && !raw
}

const bare = (value: string) => value.trim().replace(/^<(.*)>$/u, '$1')

const listed = (expected: ReadonlyArray<string>) => (raw: string) =>
  Equal.equals(raw.split(',').map(bare), expected)

const threaded = (expected: ReadonlyArray<string>) => (raw: string) =>
  Equal.equals(raw.split(/\s+/u).map(bare), expected)

// RFC 2047 encoded words can only be compared through the parsed value.
const sameText = (raw: string, expected: string) => {
  const spaced = (value: string) => value.trim().replace(/\s+/gu, ' ')

  return raw.includes('=?') || spaced(raw) === spaced(expected)
}

// One mailbox, `address` or `Name <address>`. A quoted name can hold any character.
const soleSender = (from: string, name: string) => (raw: string) => {
  if (raw === from) return name === ''
  const unquoted = raw.replace(/"(?:[^"\\]|\\.)*"/gu, '')
  const suffix = `<${from}>`

  if (!/^[^<>,;:@]*<[^<>]*>$/u.test(unquoted) || !raw.endsWith(suffix)) return false
  const shown = raw.slice(0, -suffix.length).trim()
  const quoted = /^"((?:[^"\\]|\\.)*)"$/u.exec(shown)?.[1]

  return sameText(quoted === undefined ? shown : quoted.replace(/\\(.)/gu, '$1'), name)
}

type BodyStructure = typeof savedDraft.Type.bodyStructure

// One body, optionally followed by the reviewed files in order. Alternatives, inline resources and
// nested MIME would send content the reviewer never saw.
const bodyAndFiles = (root: BodyStructure) => {
  const children = root.subParts ?? []

  // An attachment or named wrapper would change how the reviewed parts are shown.
  if (root.name || (root.disposition && root.disposition !== 'inline')) return undefined

  if (root.type !== 'multipart/mixed')
    return children.length ? undefined : { body: root, files: [] }
  const [body, ...files] = children

  return !body || children.some(child => child.subParts?.length) ? undefined : { body, files }
}

const sameBody = (item: typeof savedDraft.Type, expected: Reviewed) => {
  const body = bodyAndFiles(item.bodyStructure)?.body
  const partId = body?.partId

  if (
    !body ||
    !partId ||
    !Object.hasOwn(item.bodyValues, partId) ||
    body.type !== (expected.contentType === 'html' ? 'text/html' : 'text/plain') ||
    body.name ||
    (body.disposition && body.disposition !== 'inline')
  )
    return false

  const value = item.bodyValues[partId]

  return (
    value !== undefined &&
    !value.isEncodingProblem &&
    !value.isTruncated &&
    value.value === expected.text
  )
}

const sameFiles = (item: typeof savedDraft.Type, expected: Reviewed) => {
  const files = bodyAndFiles(item.bodyStructure)?.files
  const reviewed = expected.attachments ?? []

  return (
    files?.length === reviewed.length &&
    files.every((file, index) => {
      const match = reviewed[index]

      return (
        match !== undefined &&
        file.disposition === 'attachment' &&
        file.blobId === match.blobId &&
        file.name === match.name &&
        file.type === match.type &&
        file.size === match.size
      )
    })
  )
}

const mismatches = (
  item: typeof savedDraft.Type,
  identity: typeof wireIdentity.Type,
  folders: ReadonlyArray<{ readonly id: string; readonly role?: string | null }>,
  expected: Reviewed
) => {
  const role = (id: string) => folders.find(box => box.id === id)?.role
  const name = expected.fromName ?? ''

  const recipients = (field: 'to' | 'cc' | 'bcc') =>
    sameRecipients(item[field], expected[field]) &&
    sameHeader(item, field, expected[field].length > 0, listed(expected[field]))

  const thread = (field: 'inReplyTo' | 'references', header: string) => {
    const ids = expected[field] ?? []

    return (
      Equal.equals(item[field] ?? [], ids) &&
      sameHeader(item, header, ids.length > 0, threaded(ids))
    )
  }

  const checks: ReadonlyArray<readonly [string, boolean]> = [
    [
      'emailId',
      item.keywords.$draft === true &&
        Object.keys(item.mailboxIds).length === 1 &&
        Object.hasOwn(item.mailboxIds, expected.draftsMailboxId)
    ],
    ['draftsMailboxId', role(expected.draftsMailboxId) === 'drafts'],
    ['sentMailboxId', role(expected.sentMailboxId) === 'sent'],
    ['identityId', identity.email === expected.from && !identity.email.includes('*')],
    [
      'from',
      sameAddresses(item.from, [expected.from]) &&
        sameHeader(item, 'from', true, soleSender(expected.from, name))
    ],
    ['fromName', (identity.name ?? '') === name && (item.from?.[0]?.name ?? '') === name],
    ['to', recipients('to')],
    ['cc', recipients('cc')],
    ['bcc', recipients('bcc')],
    ['replyTo', !item.replyTo?.length && sameHeader(item, 'reply-to', false)],
    ['sender', !item.sender?.length && sameHeader(item, 'sender', false)],
    [
      'subject',
      (item.subject ?? '') === expected.subject &&
        sameHeader(item, 'subject', expected.subject.trim() !== '', raw =>
          sameText(raw, expected.subject)
        )
    ],
    ['inReplyTo', thread('inReplyTo', 'in-reply-to')],
    ['references', thread('references', 'references')],
    ['text', sameBody(item, expected)],
    ['attachments', sameFiles(item, expected)]
  ]

  return checks.flatMap(([field, matches]) => (matches ? [] : [field]))
}

const draftMismatch = (fields: ReadonlyArray<string>) =>
  new ProviderFailure({
    code: 'fastmail_draft_mismatch',
    message: `Nothing was sent. The saved draft does not match: ${fields.join(', ')}.`,
    underlying: { mismatched: fields, retryable: false }
  })

// Before submission every failure is safe to report as unsent, whatever stopped the check.
const unverified = (cause?: ProviderFailure) =>
  ActionResult.failure(
    new ProviderFailure({
      code: 'fastmail_draft_unverified',
      message: 'Nothing was sent. Could not verify the saved Fastmail draft.',
      status: cause?.status,
      retryAfterMs: cause?.retryAfterMs,
      underlying: cause && { code: cause.code }
    })
  )

const sendUnavailable = () =>
  ActionResult.failure(
    mailFailure(
      'send_unavailable',
      'Nothing was sent. This account needs writable mail and submission access.'
    )
  )

// A host may react to a credential cause, so keep it as an error and say that nothing was sent.
const beforeSubmission = <A, R>(effect: Effect.Effect<A, ConnectorError, R>) =>
  effect.pipe(
    Effect.catch(error =>
      error.cause === 'transport_failed' || error.cause === 'validation_failed'
        ? Effect.succeed(unverified())
        : Effect.fail(
            new ConnectorError({
              cause: error.cause,
              message: `Nothing was sent. ${error.message}`,
              connectorId: error.connectorId,
              actionId: error.actionId,
              slotId: error.slotId,
              code: error.code,
              underlying: error.underlying
            })
          )
    )
  )

const verify = (connection: AccountConnection, expected: Reviewed) =>
  Effect.gen(function* () {
    const { accountId, session } = connection

    if (!fastmailAccountCanSend(session, accountId)) return sendUnavailable()

    const { emailId, identityId, draftsMailboxId, sentMailboxId } = expected
    const folderIds = [draftsMailboxId, sentMailboxId]

    const response = yield* postMethods(connection, [
      [
        'Email/get',
        {
          accountId,
          ids: [emailId],
          properties: Object.keys(savedDraft.fields),
          bodyProperties: [...Object.keys(partFields), 'subParts'],
          fetchTextBodyValues: true,
          fetchHTMLBodyValues: true,
          // Enough for the reviewed text. A longer saved body comes back truncated, a mismatch.
          maxBodyValueBytes: 2 * new TextEncoder().encode(expected.text).byteLength + 1024
        },
        'draft'
      ],
      ['Mailbox/get', { accountId, ids: folderIds, properties: ['id', 'role'] }, 'folders'],
      [
        'Identity/get',
        {
          accountId,
          ids: [identityId],
          properties: Object.keys(FastmailSendingIdentity.fields)
        },
        'sender'
      ]
    ])

    if (Predicate.isTagged(response, 'Failure')) return unverified(response.error)

    // One method can fail inside HTTP 200. Only a complete read can prove or disprove a match.
    const [[, emails], [, folders], [, identities]] = yield* decodeResponses(
      draftResponses,
      response.value.methodResponses
    )

    if (
      !covers(emails, accountId, [emailId]) ||
      !covers(folders, accountId, folderIds) ||
      !covers(identities, accountId, [identityId])
    )
      return unverified()

    const [item] = emails.list
    const [identity] = identities.list

    if (!item || !identity)
      return ActionResult.failure(
        draftMismatch([...(item ? [] : ['emailId']), ...(identity ? [] : ['identityId'])])
      )

    const fields = mismatches(item, identity, folders.list, expected)

    return fields.length
      ? ActionResult.failure(draftMismatch(fields))
      : ActionResult.success(undefined)
  }).pipe(beforeSubmission)

// Discovery failures carry write advice for other callers. Nothing has been written here.
const connectSender = (integration: ConnectorIntegration, accountId: string | undefined) =>
  connectAccount(integration, 'submission', accountId, true).pipe(
    Effect.map(connection => {
      if (Predicate.isTagged(connection, 'Success')) return connection

      return connection.error.status === undefined
        ? sendUnavailable()
        : unverified(connection.error)
    }),
    beforeSubmission
  )

/**
 * Host-only check for previews and approvals: succeeds with the resolved account when the saved
 * draft, folders and identity match what was reviewed. Sends nothing. Folders and identities can
 * change afterwards, so submit with `fastmail.send_verified_message`, which checks again.
 */
export const fastmailVerifyDraft = (integration: ConnectorIntegration, input: Reviewed) =>
  Effect.gen(function* () {
    const reviewed = yield* decodeInput(integration, FastmailReviewedDraft, input)
    const connection = yield* connectSender(integration, reviewed.accountId)

    if (Predicate.isTagged(connection, 'Failure')) return connection
    const verified = yield* verify(connection.value, reviewed)

    return Predicate.isTagged(verified, 'Failure')
      ? verified
      : ActionResult.success({ accountId: connection.value.accountId })
  })

export const fastmailSendVerifiedMessageAction = defineAction({
  id: 'fastmail.send_verified_message',
  access: 'destructive',
  description:
    'Send a saved draft only if it still matches the reviewed sender, recipients, subject, body, reply headers and attachments. fastmail_draft_mismatch, fastmail_draft_unverified and fastmail_send_unavailable mean nothing was sent. After any other failure look in Sent. A message missing there, still in Drafts or without a submission record may have been sent anyway, so never resend automatically.',
  inputSchema: FastmailReviewedDraft,
  outputSchema: JmapResult,
  execute: ({ integration, input }) =>
    Effect.gen(function* () {
      const connection = yield* connectSender(integration, input.accountId)

      if (Predicate.isTagged(connection, 'Failure')) return connection
      const verified = yield* verify(connection.value, input)

      if (Predicate.isTagged(verified, 'Failure')) return verified

      return yield* callConnected(
        connection.value,
        'EmailSubmission/set',
        submissionArgs(input),
        savedResponse
      )
    })
})
