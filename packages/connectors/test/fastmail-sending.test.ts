import { describe, expect, it } from '@effect/vitest'
import { Effect, Layer, Predicate, Schema, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import {
  BearerTokenCredential,
  ConnectorBinaryHttpClient,
  ConnectorBinaryHttpStreamResponse,
  ConnectorError,
  ConnectorHttpClient,
  ConnectorHttpResponse,
  CredentialResolver,
  makeCredentialBinding,
  makeIntegration
} from '@yolk-sdk/connectors'
import {
  FastmailConnector,
  FastmailEmailProperty,
  FastmailSession,
  downloadFastmailAttachment,
  fastmailAccountCanSend,
  fastmailFindSendingIdentity,
  fastmailJmapOutputs,
  fastmailScopes,
  fastmailVerifyDraft,
  streamFastmailAttachment
} from '@yolk-sdk/connectors/fastmail'

const integration = makeIntegration({
  connectorId: 'fastmail',
  credentialBindings: [makeCredentialBinding({ slotId: 'fastmail.token', credentialRef: 'token' })]
})

const from = 'sender@example.test'

const { core, mail, submission } = fastmailScopes

const accountCapabilities = { [mail]: {}, [submission]: {} }

const account = { name: from, isPersonal: true, isReadOnly: false, accountCapabilities }

const session = FastmailSession.make({
  username: from,
  state: '1',
  capabilities: { [core]: {}, ...accountCapabilities, [fastmailScopes.contacts]: {} },
  accounts: { user: account },
  primaryAccounts: { [mail]: 'user', [submission]: 'user' },
  apiUrl: 'https://api.fastmail.com/jmap/api/',
  downloadUrl: 'https://api.fastmail.com/jmap/download/{accountId}/{blobId}/{name}?type={type}',
  uploadUrl: 'https://api.fastmail.com/jmap/upload/{accountId}/',
  eventSourceUrl: 'https://api.fastmail.com/jmap/event/'
})

const reviewed = {
  emailId: 'm',
  identityId: 'i',
  draftsMailboxId: 'D',
  sentMailboxId: 'S',
  from,
  fromName: 'Sender',
  to: ['a@example.test', 'b@example.test'],
  cc: ['c@example.test'],
  bcc: ['hidden@example.test'],
  subject: 'Re: Invoice',
  text: 'Reviewed\ntext',
  inReplyTo: ['parent@example.test'],
  references: ['root@example.test', 'parent@example.test'],
  attachments: [{ blobId: 'B', name: 'invoice.pdf', type: 'application/pdf', size: 3 }]
}

const file = { ...reviewed.attachments[0], partId: null, disposition: 'attachment' }

const body = { type: 'text/plain', partId: 't', disposition: null, name: null }

const value = { value: reviewed.text, isEncodingProblem: false, isTruncated: false }

const list = (emails: ReadonlyArray<string>) => emails.map(email => ({ email }))

const saved = {
  id: 'm',
  keywords: { $draft: true },
  mailboxIds: { D: true },
  from: [{ email: from, name: 'Sender' }],
  to: list(reviewed.to),
  cc: list(reviewed.cc),
  bcc: list(reviewed.bcc),
  replyTo: null,
  sender: null,
  subject: reviewed.subject,
  inReplyTo: reviewed.inReplyTo,
  references: reviewed.references,
  bodyStructure: { type: 'multipart/mixed', partId: null, subParts: [body, file] },
  bodyValues: { t: value }
}

const identity = { id: 'i', email: from, name: 'Sender' }

const emails = (value: Schema.Json | undefined) =>
  Schema.is(Schema.Array(Schema.Struct({ email: Schema.String })))(value)
    ? value.map(item => item.email).join(', ')
    : ''

const Senders = Schema.Array(
  Schema.Struct({ email: Schema.String, name: Schema.optionalKey(Schema.String) })
)

const senders = (value: Schema.Json | undefined) =>
  Schema.is(Senders)(value)
    ? value.map(({ email, name }) => (name ? `"${name}" <${email}>` : email)).join(', ')
    : ''

const strings = (value: Schema.Json | undefined) =>
  Schema.is(Schema.Array(Schema.String))(value) ? value.map(id => `<${id}>`).join(' ') : ''

// The full header list a server returns for the same draft. Absent fields have no header.
const headersOf = (draft: Schema.JsonObject) =>
  [
    { name: 'From', value: ` ${senders(draft.from)}` },
    { name: 'To', value: emails(draft.to) },
    { name: 'Cc', value: emails(draft.cc) },
    { name: 'Bcc', value: emails(draft.bcc) },
    { name: 'Reply-To', value: emails(draft.replyTo) },
    { name: 'Sender', value: emails(draft.sender) },
    { name: 'Subject', value: Predicate.isString(draft.subject) ? draft.subject : '' },
    { name: 'In-Reply-To', value: strings(draft.inReplyTo) },
    { name: 'References', value: strings(draft.references) }
  ].filter(header => header.value)

const folders = [
  { id: 'D', role: 'drafts' },
  { id: 'S', role: 'sent' }
]

type Reads = {
  readonly draft?: Schema.JsonObject
  readonly identity?: Schema.JsonObject
  readonly folders?: ReadonlyArray<Schema.JsonObject>
  readonly notFound?: ReadonlyArray<string>
  /** Headers beside the ones the draft's own properties imply. */
  readonly extraHeaders?: ReadonlyArray<{ readonly name: string; readonly value: string }>
  readonly state?: string
  readonly accountId?: string
  /** Leave `name` out of the identity instead of sending it empty. */
  readonly unnamedKey?: boolean
}

const isJson = Schema.is(Schema.Json)

const respond = (status: number, value: unknown) => {
  if (!isJson(value)) throw new TypeError('Invalid fixture')

  return ConnectorHttpResponse.make({ status, headers: {}, body: JSON.stringify(value) })
}

const discovery = (accounts: typeof session.accounts = session.accounts) =>
  respond(200, { ...session, accounts })

const methods = (...methodResponses: ReadonlyArray<unknown>) =>
  respond(200, { sessionState: '1', methodResponses })

const reads = (input: Reads = {}) => {
  const draft = { ...saved, ...input.draft }
  const headers = [...headersOf(draft), ...(input.extraHeaders ?? [])]
  const { name, ...unnamed } = identity
  const sender = { ...unnamed, ...(!input.unnamedKey && { name }), ...input.identity }
  const common = { accountId: input.accountId ?? 'user', state: input.state ?? '1' }

  return methods(
    [
      'Email/get',
      {
        ...common,
        list: input.notFound?.includes('m') ? [] : [{ headers, ...draft }],
        notFound: input.notFound ?? []
      },
      'draft'
    ],
    ['Mailbox/get', { ...common, list: input.folders ?? folders }, 'folders'],
    ['Identity/get', { ...common, list: [sender] }, 'sender']
  )
}

const accepted = methods(
  [
    'EmailSubmission/set',
    { accountId: 'user', newState: '2', created: { send: { id: 's' } } },
    '0'
  ],
  ['Email/set', { accountId: 'user', newState: '3', updated: { m: null } }, '0']
)

const Request = Schema.fromJsonString(
  Schema.Struct({
    using: Schema.Array(Schema.String),
    methodCalls: Schema.Array(Schema.Tuple([Schema.String, Schema.JsonObject, Schema.String]))
  })
)

const host = (
  answers: ReadonlyArray<ConnectorHttpResponse | ConnectorError>,
  bytes = new Uint8Array([1, 2, 3]),
  mode: 'stream' | 'request' = 'stream',
  /** Runs before each answer, such as to let time pass. */
  before: Effect.Effect<void> = Effect.void
) => {
  const requests: Array<typeof Request.Type> = []
  const downloads: Array<string> = []
  let index = 0

  const layer = Layer.mergeAll(
    Layer.succeed(ConnectorHttpClient, {
      request: request =>
        Effect.gen(function* () {
          if (request.method === 'POST')
            requests.push(
              yield* Schema.decodeUnknownEffect(Request)(request.body).pipe(Effect.orDie)
            )
          const answer = answers[index++]
          yield* before

          if (answer === undefined) return yield* Effect.die(new Error('Unexpected request'))

          return answer instanceof ConnectorError ? yield* Effect.fail(answer) : answer
        })
    }),
    Layer.succeed(ConnectorBinaryHttpClient, {
      request: request => {
        downloads.push(request.url)

        return Effect.succeed({ status: 200, headers: {}, bytes, bodyComplete: true })
      },
      ...(mode === 'stream' && {
        stream: request => {
          downloads.push(request.url)

          return Effect.succeed(
            ConnectorBinaryHttpStreamResponse.Stream({
              status: 200,
              headers: {},
              contentLength: undefined,
              body: Stream.succeed(bytes)
            })
          )
        }
      })
    }),
    Layer.succeed(CredentialResolver, {
      resolve: () => Effect.succeed(BearerTokenCredential.make({ token: 'synthetic' }))
    })
  )

  const invoke = (action: string, input: unknown) =>
    FastmailConnector.invoke({ integration, action: `fastmail.${action}`, input }).pipe(
      Effect.provide(layer)
    )

  return { layer, invoke, requests, downloads }
}

const sentMethods = (h: ReturnType<typeof host>) =>
  h.requests.flatMap(request => request.methodCalls.map(([method]) => method))

const transportFailed = new ConnectorError({ cause: 'transport_failed', message: 'offline' })

describe('fastmail.send_verified_message', () => {
  it.effect('submits once after the saved draft matches every reviewed field', () =>
    Effect.gen(function* () {
      const h = host([discovery(), reads(), accepted])

      expect(yield* h.invoke('send_verified_message', reviewed)).toMatchObject({
        _tag: 'Success',
        value: { result: { created: { send: { id: 's' } } } }
      })
      expect(sentMethods(h)).toEqual([
        'Email/get',
        'Mailbox/get',
        'Identity/get',
        'EmailSubmission/set'
      ])
      expect(h.requests[1]?.methodCalls[0]?.[1]).toEqual({
        accountId: 'user',
        create: { send: { emailId: 'm', identityId: 'i' } },
        onSuccessUpdateEmail: {
          '#send': { 'keywords/$draft': null, 'mailboxIds/D': null, 'mailboxIds/S': true }
        }
      })
    })
  )

  const single = { bodyStructure: body, bodyValues: { t: value } }

  it.effect('accepts a single HTML body and an unnamed identity', () =>
    Effect.gen(function* () {
      const { fromName: _name, attachments: _files, ...rest } = reviewed

      const h = host([
        discovery(),
        reads({
          draft: {
            ...single,
            from: [{ email: from }],
            bodyStructure: { ...body, type: 'text/html' }
          },
          identity: { name: '' }
        }),
        accepted
      ])

      expect(
        yield* h.invoke('send_verified_message', { ...rest, contentType: 'html' })
      ).toMatchObject({ _tag: 'Success' })
    })
  )

  // Unique to the saved draft, so any appearance in a result is a leak.
  const secret = 'saved-secret@example.test'

  const alternative = { type: 'multipart/alternative', subParts: [body, body] }

  const headerFields = ['from', 'to', 'cc', 'bcc', 'subject', 'inReplyTo', 'references']

  const replaced = (name: string, value: string) =>
    headersOf(saved).map(header => (header.name === name ? { name, value } : header))

  it.effect('accepts folded headers, bracketed addresses and an encoded sender name', () =>
    Effect.gen(function* () {
      const headers = replaced('To', '<a@example.test>,\r\n <b@example.test>').map(header =>
        header.name === 'From' ? { name: 'From', value: `=?utf-8?q?Sender?= <${from}>` } : header
      )

      for (const [draft, input] of [
        [{ headers }, reviewed],
        [
          { subject: 'Åsa', headers: replaced('Subject', '=?utf-8?q?=C3=85sa?=') },
          { ...reviewed, subject: 'Åsa' }
        ],
        [{ headers: replaced('Subject', ' Re:\r\n\tInvoice') }, reviewed]
      ] as const) {
        const h = host([discovery(), reads({ draft }), accepted])

        expect(yield* h.invoke('send_verified_message', input)).toMatchObject({ _tag: 'Success' })
      }

      const name = 'O"Brien, \\ Åsa'

      const quoted = host([
        discovery(),
        reads({
          identity: { name },
          draft: {
            from: [{ email: from, name }],
            headers: replaced('From', `"O\\"Brien, \\\\ Åsa" <${from}>`)
          }
        }),
        accepted
      ])

      expect(
        yield* quoted.invoke('send_verified_message', { ...reviewed, fromName: name })
      ).toMatchObject({ _tag: 'Success' })
    })
  )

  const cases: ReadonlyArray<readonly [string, ReadonlyArray<string>, Reads]> = [
    ['an added recipient', ['to'], { draft: { to: list([...reviewed.to, 'x@example.test']) } }],
    ['reordered recipients', ['to'], { draft: { to: list([...reviewed.to].reverse()) } }],
    ['a changed copy', ['cc'], { draft: { cc: null } }],
    ['a hidden recipient', ['bcc'], { draft: { bcc: list(['other@example.test']) } }],
    [
      'another sender',
      ['from'],
      { draft: { from: [{ email: 'x@example.test', name: 'Sender' }] } }
    ],
    ['a second sender', ['from'], { draft: { from: [...saved.from, ...saved.from] } }],
    [
      'a renamed draft sender',
      ['from', 'fromName'],
      { draft: { from: [{ email: from, name: 'saved-secret' }] } }
    ],
    ['a renamed identity', ['fromName'], { identity: { name: 'saved-secret' } }],
    ['another identity address', ['identityId'], { identity: { email: 'x@example.test' } }],
    ['a redirected reply', ['replyTo'], { draft: { replyTo: list(['x@example.test']) } }],
    ['a Sender header', ['sender'], { draft: { sender: list(['x@example.test']) } }],
    ['a changed subject', ['subject'], { draft: { subject: secret } }],
    ['another thread', ['inReplyTo', 'references'], { draft: { inReplyTo: null, references: [] } }],
    ['a changed body', ['text'], { draft: { bodyValues: { t: { ...value, value: secret } } } }],
    [
      'a truncated body',
      ['text'],
      { draft: { bodyValues: { t: { ...value, isTruncated: true } } } }
    ],
    [
      'an undecodable body',
      ['text'],
      { draft: { bodyValues: { t: { ...value, isEncodingProblem: true } } } }
    ],
    ['a missing body value', ['text'], { draft: { bodyValues: {} } }],
    [
      'an alternative body',
      ['text', 'attachments'],
      { draft: { bodyStructure: { type: 'multipart/mixed', subParts: [alternative, file] } } }
    ],
    ['a removed file', ['attachments'], { draft: single }],
    [
      'a swapped file',
      ['attachments'],
      {
        draft: {
          bodyStructure: { type: 'multipart/mixed', subParts: [body, { ...file, blobId: 'X' }] }
        }
      }
    ],
    [
      'an inline file',
      ['attachments'],
      {
        draft: {
          bodyStructure: {
            type: 'multipart/mixed',
            subParts: [body, { ...file, disposition: 'inline' }]
          }
        }
      }
    ],
    ['a message already sent', ['emailId'], { draft: { keywords: {}, mailboxIds: { S: true } } }],
    ['a draft filed twice', ['emailId'], { draft: { mailboxIds: { D: true, I: true } } }],
    [
      'the wrong Sent folder',
      ['sentMailboxId'],
      {
        folders: [
          { id: 'D', role: 'drafts' },
          { id: 'S', role: null }
        ]
      }
    ],
    [
      'the wrong Drafts folder',
      ['draftsMailboxId'],
      {
        folders: [
          { id: 'D', role: 'archive' },
          { id: 'S', role: 'sent' }
        ]
      }
    ],
    ['a missing draft', ['emailId'], { notFound: ['m'] }],
    [
      'an unseen recipient name',
      ['to'],
      { draft: { to: reviewed.to.map(email => ({ email, name: 'Someone else' })) } }
    ],
    ...(
      [
        ['From', 'from'],
        ['To', 'to'],
        ['CC', 'cc'],
        ['bcc', 'bcc'],
        ['Subject', 'subject'],
        ['In-Reply-To', 'inReplyTo'],
        ['References', 'references']
      ] as const
    ).map(
      ([header, field]) =>
        [
          `a repeated ${header} header`,
          [field],
          { extraHeaders: [{ name: header, value: secret }] }
        ] as const
    ),
    [
      'a Reply-To header the parser dropped',
      ['replyTo'],
      { extraHeaders: [{ name: 'reply-to', value: secret }] }
    ],
    [
      'a Sender header the parser dropped',
      ['sender'],
      { extraHeaders: [{ name: 'Sender', value: secret }] }
    ],
    ['no header list to back it', headerFields, { draft: { headers: [] } }],
    [
      'a missing Bcc header',
      ['bcc'],
      { draft: { headers: headersOf(saved).filter(header => header.name !== 'Bcc') } }
    ],
    ...(
      [
        ['a recipient group', `Hidden: ${reviewed.to.join(', ')};`],
        ['a dropped recipient', `${reviewed.to.join(', ')}, saved-secret`],
        ['a recipient comment', `${reviewed.to.join(', ')} (saved-secret)`]
      ] as const
    ).map(
      ([name, value]) => [name, ['to'], { draft: { headers: replaced('To', value) } }] as const
    ),
    ...(
      [
        ['a second sender the parser dropped', `Sender <${from}>, saved-secret`],
        ['another name in the raw sender', `saved-secret <${from}>`],
        ['a sender group', `Team: Sender <${from}>;`],
        ['another address in the raw sender', '"Sender" <saved-secret@example.test>']
      ] as const
    ).map(
      ([name, value]) => [name, ['from'], { draft: { headers: replaced('From', value) } }] as const
    ),
    [
      'another subject in the raw header',
      ['subject'],
      { draft: { headers: replaced('Subject', 'saved-secret') } }
    ],
    [
      'repeated blank Reply-To headers',
      ['replyTo'],
      {
        extraHeaders: [
          { name: 'Reply-To', value: '' },
          { name: 'Reply-To', value: ' ' }
        ]
      }
    ],
    [
      'an unparsed reference',
      ['references'],
      { draft: { headers: replaced('References', `${strings(saved.references)} saved-secret`) } }
    ],
    ['an identity name with header text', ['fromName'], { identity: { name: 'A\r\nBcc: x' } }],
    [
      'an attachment wrapper',
      ['text', 'attachments'],
      {
        draft: {
          bodyStructure: {
            type: 'multipart/mixed',
            disposition: 'attachment',
            subParts: [body, file]
          }
        }
      }
    ],
    [
      'an unknown body disposition',
      ['text'],
      {
        draft: {
          bodyStructure: {
            type: 'multipart/mixed',
            subParts: [{ ...body, disposition: 'form-data' }, file]
          }
        }
      }
    ],
    ...(['multipart/alternative', 'multipart/related'] as const).map(
      type =>
        [
          `a ${type} root`,
          ['text', 'attachments'],
          { draft: { bodyStructure: { type, subParts: [body, file] } } }
        ] as const
    ),
    [
      'an added file',
      ['attachments'],
      { draft: { bodyStructure: { type: 'multipart/mixed', subParts: [body, file, file] } } }
    ],
    ...([{ name: 'other.pdf' }, { type: 'text/html' }, { size: 4 }] as const).map(
      change =>
        [
          `a file with another ${Object.keys(change).join()}`,
          ['attachments'],
          {
            draft: {
              bodyStructure: { type: 'multipart/mixed', subParts: [body, { ...file, ...change }] }
            }
          }
        ] as const
    )
  ]

  for (const [name, mismatched, answer] of cases) {
    it.effect(`refuses ${name} without sending`, () =>
      Effect.gen(function* () {
        const h = host([discovery(), reads(answer)])
        const result = yield* h.invoke('send_verified_message', reviewed)

        expect(result).toMatchObject({
          _tag: 'Failure',
          error: { code: 'fastmail_draft_mismatch', underlying: { mismatched, retryable: false } }
        })
        // Names the fields, never their saved values.
        expect(JSON.stringify(result)).not.toMatch(/example\.test|saved-secret/u)
        expect(sentMethods(h)).not.toContain('EmailSubmission/set')
      })
    )
  }

  it.effect('reports any failure before submission as unsent', () =>
    Effect.gen(function* () {
      const partial = methods(['error', { type: 'serverFail' }, 'draft'])

      for (const answers of [
        [transportFailed],
        [respond(503, {})],
        [discovery(), transportFailed],
        [discovery(), respond(500, {})],
        [discovery(), partial],
        [discovery(), reads({ notFound: ['m', 'other'] })],
        [discovery(), reads({ draft: { id: 'other' } })],
        [discovery(), reads({ state: '' })],
        [discovery(), reads({ accountId: 'other' })],
        [discovery(), reads({ draft: { headers: null } })],
        [discovery(), reads({ draft: { mailboxIds: { D: true, 'not.an.id': true } } })],
        [discovery(), reads({ unnamedKey: true })]
      ]) {
        const h = host(answers)
        const result = yield* h.invoke('send_verified_message', reviewed)

        expect(result).toMatchObject({
          _tag: 'Failure',
          error: {
            code: 'fastmail_draft_unverified',
            message: expect.stringContaining('Nothing was sent')
          }
        })
        expect(sentMethods(h)).not.toContain('EmailSubmission/set')
      }
    })
  )

  it.effect('needs writable mail and submission on the selected account', () =>
    Effect.gen(function* () {
      for (const changed of [
        { ...account, isReadOnly: true },
        { ...account, accountCapabilities: { [submission]: {} } },
        { ...account, accountCapabilities: { [mail]: {} } }
      ]) {
        const h = host([discovery({ user: changed, other: account })])

        expect(yield* h.invoke('send_verified_message', reviewed)).toMatchObject({
          error: {
            code: 'fastmail_send_unavailable',
            message: expect.stringContaining('Nothing was sent')
          }
        })
        expect(h.requests).toEqual([])
      }

      // A token without the submission scope gets no such capability in the session.
      const unscoped = host([
        respond(200, { ...session, capabilities: { [core]: {}, [mail]: {} } })
      ])

      expect(yield* unscoped.invoke('send_verified_message', reviewed)).toMatchObject({
        error: { code: 'fastmail_send_unavailable' }
      })

      expect(fastmailAccountCanSend(session, 'user')).toBe(true)
      expect(fastmailAccountCanSend(session, 'missing')).toBe(false)
      expect(fastmailAccountCanSend(session, 'toString')).toBe(false)
    })
  )

  it.effect('keeps a credential error, and says that nothing was sent', () =>
    Effect.gen(function* () {
      const denied = Layer.succeed(CredentialResolver, {
        resolve: () =>
          Effect.fail(new ConnectorError({ cause: 'credential_missing', message: 'No token.' }))
      })

      const h = host([])

      const error = yield* FastmailConnector.invoke({
        integration,
        action: 'fastmail.send_verified_message',
        input: reviewed
      }).pipe(Effect.provide(Layer.merge(h.layer, denied)), Effect.flip)

      expect(error).toMatchObject({
        cause: 'credential_missing',
        message: 'Nothing was sent. No token.'
      })
    })
  )

  it.effect('never reports a failed submission as unsent', () =>
    Effect.gen(function* () {
      const unclear = expect.stringMatching(/^Do not resend automatically.*missing Sent copy/u)

      for (const [answer, code, message] of [
        [respond(503, {}), 'fastmail_request_failed', unclear],
        [respond(403, {}), 'fastmail_forbidden', expect.stringContaining('HTTP 403')],
        [respond(200, {}), 'fastmail_response_invalid', unclear],
        [
          methods(['error', { type: 'serverFail' }, '0']),
          'fastmail_serverFail',
          expect.stringContaining('failed: serverFail')
        ],
        [
          methods(['error', { type: 'serverPartialFail' }, '0']),
          'fastmail_serverPartialFail',
          unclear
        ],
        [methods(['error', { type: 'vendorError' }, '0']), 'fastmail_method_error', unclear],
        [respond(408, {}), 'fastmail_request_failed', unclear],
        [respond(302, {}), 'fastmail_request_failed', unclear],
        [respond(202, {}), 'fastmail_request_failed', unclear],
        [
          methods(['EmailSubmission/set', { accountId: 'user', newState: '2', created: {} }, '0']),
          'fastmail_operation_failed',
          unclear
        ]
      ] as const) {
        const h = host([discovery(), reads(), answer])

        const outcome = yield* h.invoke('send_verified_message', reviewed).pipe(
          Effect.matchEager({
            onFailure: error => error,
            onSuccess: result => (Predicate.isTagged(result, 'Failure') ? result.error : undefined)
          })
        )

        expect(outcome).toMatchObject({ code, message })
        expect(JSON.stringify(outcome)).not.toContain('Nothing was sent')
        expect(sentMethods(h)).toContain('EmailSubmission/set')
      }

      const lost = host([discovery(), reads(), transportFailed])

      expect(yield* Effect.flip(lost.invoke('send_verified_message', reviewed))).toMatchObject({
        cause: 'transport_failed',
        code: 'fastmail_transport_failed',
        message: unclear
      })

      const unfiled = host([
        discovery(),
        reads(),
        methods(
          [
            'EmailSubmission/set',
            { accountId: 'user', newState: '2', created: { send: { id: 's' } } },
            '0'
          ],
          ['Email/set', { accountId: 'user', newState: '3', updated: {} }, '0']
        )
      ])

      expect(yield* unfiled.invoke('send_verified_message', reviewed)).toMatchObject({
        error: {
          code: 'fastmail_operation_failed',
          message: unclear,
          underlying: { createdIds: ['s'], retryable: false }
        }
      })
    })
  )

  it.effect('warns against resending only when a request that sends was made', () =>
    Effect.gen(function* () {
      const ids = {
        emailId: 'm',
        identityId: 'i',
        draftsMailboxId: 'D',
        sentMailboxId: 'S'
      }

      const untrusted = host([respond(200, { ...session, apiUrl: 'https://example.test/api/' })])
      const refused = yield* Effect.flip(untrusted.invoke('send_message', ids))

      expect(refused).toMatchObject({
        code: 'fastmail_endpoint_unsupported',
        message: 'Untrusted Fastmail API URL'
      })
      expect(untrusted.requests).toEqual([])

      for (const [action, input, warned] of [
        ['send_message', ids, true],
        ['set_submissions', { create: { send: { emailId: 'm', identityId: 'i' } } }, true],
        ['set_submissions', { create: {}, update: { s: { undoStatus: 'canceled' } } }, false],
        ['set_submissions', { destroy: ['s'] }, false]
      ] as const) {
        const result = yield* host([discovery(), respond(503, {})]).invoke(action, input)

        expect(JSON.stringify(result).includes('Do not resend automatically'), action).toBe(warned)
        expect(result).toMatchObject({ error: { code: 'fastmail_request_failed', status: 503 } })
      }
    })
  )

  it.effect('previews with the same check and sends nothing', () =>
    Effect.gen(function* () {
      const h = host([discovery(), reads(), discovery(), reads({ draft: { subject: 'Other' } })])

      const check = fastmailVerifyDraft(integration, reviewed).pipe(Effect.provide(h.layer))

      expect(yield* check).toEqual({ _tag: 'Success', value: { accountId: 'user' } })
      expect(yield* check).toMatchObject({ error: { code: 'fastmail_draft_mismatch' } })
      expect(sentMethods(h)).not.toContain('EmailSubmission/set')

      // The same input rules as the action, before any request.
      const invalid = { ...reviewed, fromName: '' }

      const refused = fastmailVerifyDraft(integration, invalid).pipe(
        Effect.provide(host([]).layer),
        Effect.flip
      )

      expect((yield* refused).cause).toBe('validation_failed')
    })
  )
})

describe('Fastmail scheduled sends', () => {
  const now = Date.parse('2026-12-24T12:00:00Z')

  const scheduledSendAt = '2026-12-28T09:00:00+01:00'

  const until = '2026-12-28T08:00:00Z'

  const savedAt = '2026-12-24T11:59:00Z'

  const input = { ...reviewed, cc: ['c@example.test', 'a@example.test'], scheduledSendAt }

  const dated = {
    cc: list(input.cc),
    sentAt: scheduledSendAt
  }

  const dateHeader = { name: 'Date', value: ' Mon, 28 Dec 2026 09:00:00 +0100' }

  const scheduler = (maxDelayedSend: Schema.Json) =>
    discovery({
      user: {
        ...account,
        accountCapabilities: { [mail]: {}, [submission]: { maxDelayedSend } }
      }
    })

  const roles = (list: ReadonlyArray<Schema.JsonObject>) =>
    methods(['Mailbox/get', { accountId: 'user', state: '1', list }, '0'])

  const boxes = roles([...folders, { id: 'H', role: 'scheduled' }])

  const week = scheduler(7 * 24 * 60 * 60)

  const saveDated = reads({ draft: dated, extraHeaders: [dateHeader] })

  const held = (sendAt: string) =>
    methods(
      [
        'EmailSubmission/set',
        {
          accountId: 'user',
          newState: '2',
          created: { send: { id: 's', sendAt, undoStatus: 'pending' } }
        },
        '0'
      ],
      ['Email/set', { accountId: 'user', newState: '3', updated: { m: null } }, '0']
    )

  it.effect('holds the reviewed draft until its time and files it in Scheduled', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(now)
      const h = host([week, boxes, saveDated, held(until)])

      expect(yield* h.invoke('send_verified_message', input)).toMatchObject({
        _tag: 'Success',
        value: { result: { created: { send: { id: 's', sendAt: until } } } }
      })
      expect(h.requests.at(-1)?.methodCalls[0]?.[1]).toEqual({
        accountId: 'user',
        create: {
          send: {
            emailId: 'm',
            identityId: 'i',
            envelope: {
              mailFrom: { email: from, parameters: { HOLDUNTIL: until } },
              // Every To, Cc and Bcc address once.
              rcptTo: list([
                'a@example.test',
                'b@example.test',
                'c@example.test',
                'hidden@example.test'
              ])
            }
          }
        },
        onSuccessUpdateEmail: {
          '#send': { 'keywords/$draft': null, 'mailboxIds/D': null, 'mailboxIds/H': true }
        }
      })
    })
  )

  it.effect('refuses a time Fastmail cannot hold, before any submission', () =>
    Effect.gen(function* () {
      const late = Date.parse(until)

      for (const [at, answers, reason] of [
        [late, [week], 'has passed'],
        [now, [scheduler(60)], 'at most 60 seconds'],
        [now, [scheduler(0)], 'cannot schedule'],
        [now, [discovery()], 'cannot schedule'],
        [now, [week, roles(folders)], 'No Scheduled folder']
      ] as const) {
        yield* TestClock.setTime(at)

        for (const preview of [false, true]) {
          const h = host(answers)

          const result = yield* preview
            ? fastmailVerifyDraft(integration, input).pipe(Effect.provide(h.layer))
            : h.invoke('send_verified_message', input)

          expect(result).toMatchObject({
            error: {
              code: 'fastmail_schedule_refused',
              message: expect.stringMatching(new RegExp(`^Nothing was sent.*${reason}`, 'u'))
            }
          })
          expect(sentMethods(h)).not.toContain('EmailSubmission/set')
        }
      }

      yield* TestClock.setTime(now)
      const unread = host([week, respond(503, {})])

      expect(yield* unread.invoke('send_verified_message', input)).toMatchObject({
        error: { code: 'fastmail_draft_unverified' }
      })
    })
  )

  it.effect('refuses a time that passes while the draft is checked', () =>
    Effect.gen(function* () {
      for (const preview of [false, true]) {
        // Three reads of a second each: it passes during the last.
        yield* TestClock.setTime(Date.parse(until) - 2500)
        const h = host([week, boxes, saveDated], undefined, 'stream', TestClock.adjust('1 second'))

        const result = yield* preview
          ? fastmailVerifyDraft(integration, input).pipe(Effect.provide(h.layer))
          : h.invoke('send_verified_message', input)

        expect(result).toMatchObject({
          error: {
            code: 'fastmail_schedule_refused',
            message: expect.stringContaining('has passed')
          }
        })
        expect(sentMethods(h)).toContain('Email/get')
        expect(sentMethods(h)).not.toContain('EmailSubmission/set')
      }
    })
  )

  it.effect('refuses a draft whose date is not the reviewed schedule', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(now)
      const { scheduledSendAt: _time, ...immediate } = input
      const other = '2026-12-28T09:00:01+01:00'
      const near = { cc: dated.cc, sentAt: '2026-12-24T12:00:30Z', receivedAt: savedAt }
      const nearHeader = { name: 'Date', value: 'Thu, 24 Dec 2026 12:00:30 +0000' }
      const today = { sentAt: '2026-12-24T12:00:01Z', receivedAt: '2026-12-24T12:00:01Z' }
      const todayHeader = { name: 'Date', value: 'Thu, 24 Dec 2026 12:00:01 +0000' }

      for (const [value, answers] of [
        // Sending this one now would deliver it days early.
        [immediate, [discovery(), saveDated]],
        // Less than a minute early is still early, and a header the parser dropped counts too.
        [immediate, [discovery(), reads({ draft: near, extraHeaders: [nearHeader] })]],
        ...[dateHeader, { name: 'Date', value: '' }].map(
          header =>
            [
              immediate,
              [discovery(), reads({ draft: { cc: dated.cc }, extraHeaders: [header] })]
            ] as const
        ),
        [
          immediate,
          [discovery(), reads({ draft: { ...dated, ...today }, extraHeaders: [dateHeader] })]
        ],
        [
          input,
          [week, boxes, reads({ draft: { ...dated, ...today }, extraHeaders: [todayHeader] })]
        ],
        [{ ...input, scheduledSendAt: other }, [week, boxes, saveDated]],
        [input, [week, boxes, reads({ draft: dated })]],
        [input, [week, boxes, reads({ draft: dated, extraHeaders: [dateHeader, dateHeader] })]]
      ] as const) {
        const h = host(answers)

        expect(yield* h.invoke('send_verified_message', value)).toMatchObject({
          error: {
            code: 'fastmail_draft_mismatch',
            underlying: { mismatched: ['scheduledSendAt'] }
          }
        })
        expect(sentMethods(h)).not.toContain('EmailSubmission/set')
      }

      // The same instant in another offset is the same schedule, and an ordinary draft still sends.
      const utc = host([week, boxes, saveDated, held(until)])

      expect(
        yield* utc.invoke('send_verified_message', { ...input, scheduledSendAt: until })
      ).toMatchObject({ _tag: 'Success' })

      // This clock is a second behind Fastmail's.
      const ordinary = host([
        discovery(),
        reads({ draft: { cc: dated.cc, ...today }, extraHeaders: [todayHeader] }),
        accepted
      ])

      expect(yield* ordinary.invoke('send_verified_message', immediate)).toMatchObject({
        _tag: 'Success'
      })
    })
  )

  it.effect('never reports an unconfirmed time as scheduled or as unsent', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(now)

      for (const answer of [held('2026-12-24T12:00:00Z'), held('2026-12-28T08:00:00'), accepted]) {
        const result = yield* host([week, boxes, saveDated, answer]).invoke(
          'send_verified_message',
          input
        )

        expect(result).toMatchObject({
          error: {
            code: 'fastmail_schedule_unconfirmed',
            message: expect.stringContaining('Do not resend'),
            underlying: { createdIds: ['s'], retryable: false }
          }
        })
      }
    })
  )

  it.effect('dates a scheduled draft and rejects times that are not exact', () =>
    Effect.gen(function* () {
      const draft = {
        draftsMailboxId: 'D',
        from,
        to: ['a@example.test'],
        subject: 'Hi',
        text: 'Hi'
      }

      const saved = methods([
        'Email/set',
        { accountId: 'user', newState: '2', created: { draft: { id: 'm' } } },
        '0'
      ])

      const h = host([discovery(), saved, discovery(), saved])
      yield* h.invoke('create_draft', { ...draft, scheduledSendAt })
      yield* h.invoke('create_draft', draft)

      const [scheduled, ordinary] = h.requests.map(request =>
        JSON.stringify(request.methodCalls[0]?.[1])
      )

      expect(scheduled).toContain(`"sentAt":"${scheduledSendAt}"`)
      expect(ordinary).not.toContain('sentAt')

      for (const time of [
        '2026-12-28',
        '2026-12-28T09:00:00',
        '2026-12-28T09:00+01:00',
        '2026-02-30T09:00:00Z',
        '2026-12-28T24:00:00Z',
        '2026-12-28T09:00:00+99:00',
        'Monday'
      ]) {
        const refused = h.invoke('create_draft', { ...draft, scheduledSendAt: time })
        expect((yield* Effect.flip(refused)).cause, time).toBe('validation_failed')
      }
    })
  )

  const pending = (undoStatus?: string) =>
    methods([
      'EmailSubmission/get',
      {
        accountId: 'user',
        state: '1',
        list: undoStatus ? [{ id: 's', emailId: 'm', undoStatus }] : [],
        notFound: undoStatus ? [] : ['s']
      },
      'submission'
    ])

  const cancelled = methods(
    ['EmailSubmission/set', { accountId: 'user', newState: '2', updated: { s: { id: 's' } } }, '0'],
    ['Email/set', { accountId: 'user', newState: '3', updated: { m: null } }, '0']
  )

  it.effect('cancels a pending send and returns the email to Drafts in one request', () =>
    Effect.gen(function* () {
      const h = host([discovery(), pending('pending'), boxes, cancelled])

      expect(yield* h.invoke('cancel_scheduled_send', { submissionId: 's' })).toEqual({
        _tag: 'Success',
        value: { submissionId: 's', messageId: 'm' }
      })
      expect(h.requests.at(-1)?.methodCalls).toEqual([
        [
          'EmailSubmission/set',
          {
            accountId: 'user',
            update: { s: { undoStatus: 'canceled' } },
            onSuccessUpdateEmail: {
              s: { 'keywords/$draft': true, 'mailboxIds/H': null, 'mailboxIds/D': true }
            }
          },
          '0'
        ]
      ])
    })
  )

  it.effect('asks nothing of an account that may not send', () =>
    Effect.gen(function* () {
      for (const user of [
        { ...account, isReadOnly: true },
        { ...account, accountCapabilities: { [submission]: {} } }
      ]) {
        const h = host([discovery({ user })])

        expect(yield* h.invoke('cancel_scheduled_send', { submissionId: 's' })).toMatchObject({
          error: {
            code: 'fastmail_account_unavailable',
            message: expect.stringContaining('may still be sent')
          }
        })
        expect(sentMethods(h)).toEqual([])
      }
    })
  )

  it.effect('never claims a cancellation it cannot confirm', () =>
    Effect.gen(function* () {
      const unread = host([
        discovery(),
        pending('pending'),
        methods(['Mailbox/get', { accountId: 'user', state: '', list: folders }, '0'])
      ])

      expect(
        yield* Effect.flip(unread.invoke('cancel_scheduled_send', { submissionId: 's' }))
      ).toMatchObject({ code: 'fastmail_response_invalid' })

      for (const status of [undefined, 'final', 'canceled']) {
        const h = host([discovery(), pending(status)])

        expect(yield* h.invoke('cancel_scheduled_send', { submissionId: 's' })).toMatchObject({
          error: { code: 'fastmail_not_scheduled' }
        })
        expect(sentMethods(h)).toEqual(['EmailSubmission/get'])
      }

      const unclear = expect.stringContaining('may still be sent')

      const refused = methods([
        'EmailSubmission/set',
        { accountId: 'user', newState: '2', notUpdated: { s: { type: 'cannotUnsend' } } },
        '0'
      ])

      const stopped = {
        accountId: 'user',
        newState: '2',
        updated: { s: { id: 's' } }
      }

      const moved = (result: Schema.JsonObject) =>
        methods(
          ['EmailSubmission/set', stopped, '0'],
          ['Email/set', { accountId: 'user', newState: '3', ...result }, '0']
        )

      for (const answer of [
        refused,
        respond(503, {}),
        methods(['EmailSubmission/set', stopped, '0']),
        moved({ notUpdated: { m: { type: 'forbidden' } } }),
        moved({ updated: { other: null } })
      ]) {
        const h = host([discovery(), pending('pending'), boxes, answer])

        expect(yield* h.invoke('cancel_scheduled_send', { submissionId: 's' })).toMatchObject({
          error: { message: unclear }
        })
      }

      const lost = host([discovery(), pending('pending'), boxes, transportFailed])

      expect(
        yield* Effect.flip(lost.invoke('cancel_scheduled_send', { submissionId: 's' }))
      ).toMatchObject({ code: 'fastmail_transport_failed', message: unclear })
    })
  )
})

describe('Fastmail sender names', () => {
  it.effect('writes fromName and file dispositions, and rejects header text', () =>
    Effect.gen(function* () {
      const h = host([
        discovery(),
        methods([
          'Email/set',
          { accountId: 'user', newState: '2', created: { draft: { id: 'm' } } },
          '0'
        ])
      ])

      const input = {
        draftsMailboxId: 'D',
        from,
        fromName: 'Sender, Åsa',
        to: ['a@example.test'],
        subject: 'Hi',
        text: 'Hi',
        attachments: [{ blobId: 'B', name: 'a.pdf', type: 'application/pdf' }]
      }

      yield* h.invoke('create_draft', input)
      expect(h.requests[0]?.methodCalls[0]?.[1]).toMatchObject({
        create: {
          draft: {
            from: [{ email: from, name: 'Sender, Åsa' }],
            attachments: [{ blobId: 'B', disposition: 'attachment' }]
          }
        }
      })

      for (const fromName of ['', 'A\r\nBcc: x@example.test']) {
        expect((yield* Effect.flip(h.invoke('create_draft', { ...input, fromName }))).cause).toBe(
          'validation_failed'
        )
      }
    })
  )

  it.effect('finds one exact identity and refuses duplicates, wildcards and partial lists', () =>
    Effect.gen(function* () {
      const find = (
        identities: ReadonlyArray<unknown>,
        sender: string = from,
        notFound: ReadonlyArray<string> = []
      ) =>
        fastmailFindSendingIdentity(integration, { from: sender }).pipe(
          Effect.provide(
            host([
              discovery(),
              methods([
                'Identity/get',
                { accountId: 'user', state: '1', list: identities, notFound },
                'i'
              ])
            ]).layer
          )
        )

      const other = { id: 'o', email: 'other@example.test', name: 'Other' }
      expect(yield* find([other, identity])).toEqual({ _tag: 'Success', value: identity })
      expect(yield* find([{ ...identity, name: null }])).toMatchObject({ value: { name: '' } })

      for (const [identities, sender] of [
        [[other], from],
        [[identity, { ...identity, id: 'j' }], from],
        [[{ ...identity, email: '*@example.test' }], '*@example.test']
      ] as const) {
        expect(yield* find(identities, sender)).toMatchObject({
          error: { code: 'fastmail_identity_mismatch' }
        })
      }

      for (const partial of [
        find([identity, { id: 'j', name: 'No address' }]),
        find([identity], from, ['j'])
      ]) {
        expect(yield* Effect.flip(partial)).toMatchObject({ code: 'fastmail_response_invalid' })
      }
    })
  )
})

describe('Fastmail attachments', () => {
  const listed = { blobId: 'B', size: 3, type: 'application/pdf', name: 'invoice.pdf' }

  const message = (attachments: ReadonlyArray<unknown>) =>
    methods([
      'Email/get',
      { accountId: 'user', state: '1', list: [{ id: 'm', attachments }], notFound: [] },
      '0'
    ])

  const budget = { maxBytes: 10, maxMetadataBytes: 2048, maxErrorBodyBytes: 1024 }

  const source = { messageId: 'm', blobId: 'B' }

  const read = {
    buffered: () =>
      downloadFastmailAttachment(integration, source, budget).pipe(
        Effect.map(result => ({ source: result.source, bytes: Array.from(result.bytes) }))
      ),
    streamed: () =>
      streamFastmailAttachment(integration, source, budget).pipe(
        Effect.flatMap(result =>
          Stream.runCollect(result.body).pipe(
            Effect.map(chunks => ({
              source: result.source,
              bytes: Array.from(chunks).flatMap(chunk => Array.from(chunk))
            }))
          )
        ),
        Effect.scoped
      )
  }

  for (const [mode, port] of [
    ['buffered', 'stream'],
    ['streamed', 'stream'],
    ['streamed', 'request']
  ] as const) {
    it.effect(`reads a listed file and binds its size (${mode}, ${port} host)`, () =>
      Effect.gen(function* () {
        const h = host([discovery(), message([listed])], undefined, port)

        expect(yield* read[mode]().pipe(Effect.provide(h.layer))).toEqual({
          source: {
            accountId: 'user',
            messageId: 'm',
            blobId: 'B',
            size: 3,
            mimeType: 'application/pdf',
            filename: 'invoice.pdf'
          },
          bytes: [1, 2, 3]
        })

        for (const [attachments, bytes, code, contacted] of [
          [[], [1, 2, 3], 'not_found', 0],
          [[{ ...listed, blobId: 'X' }], [1, 2, 3], 'not_found', 0],
          [[{ ...listed, size: 11 }], [1, 2, 3], 'response_too_large', 0],
          [[listed], [1, 2], 'partial_content', 1],
          [[listed], [1, 2, 3, 4], 'partial_content', 1]
        ] as const) {
          const refused = host([discovery(), message(attachments)], new Uint8Array(bytes), port)

          expect(
            yield* read[mode]().pipe(Effect.provide(refused.layer), Effect.flip)
          ).toMatchObject({ code })
          expect(refused.downloads).toHaveLength(contacted)
        }

        const huge = host([discovery(), message([{ ...listed, name: 'n'.repeat(4096) }])])

        expect(yield* read[mode]().pipe(Effect.provide(huge.layer), Effect.flip)).toMatchObject({
          code: 'response_too_large'
        })
        expect(huge.downloads).toEqual([])

        const denied = host([respond(403, {})])
        expect(yield* read[mode]().pipe(Effect.provide(denied.layer), Effect.flip)).toMatchObject({
          code: 'forbidden',
          status: 403
        })
      })
    )
  }
})

describe('Fastmail typed results', () => {
  it('covers every native action except session discovery, which is typed already', () => {
    const native = FastmailConnector.actions.flatMap(action =>
      action.description?.includes(' JMAP ') || /\.(create_draft|send_)/u.test(action.id)
        ? [action.id]
        : []
    )

    const omitted = native.filter(id => !Object.hasOwn(fastmailJmapOutputs, id)).sort()
    expect(omitted).toEqual(['fastmail.get_session'])

    const ids = new Set(FastmailConnector.actions.map(action => action.id))
    expect(Object.keys(fastmailJmapOutputs).filter(id => !ids.has(id))).toEqual([])
  })

  it.effect('keeps triage headers and drops fields it does not document', () =>
    Effect.gen(function* () {
      const email = {
        id: 'm',
        subject: 'News',
        'header:List-Id': '<list.example.test>',
        headers: [{ name: 'List-Unsubscribe', value: '<mailto:stop@example.test>' }]
      }

      expect(
        yield* Schema.decodeUnknownEffect(fastmailJmapOutputs['fastmail.get_emails'])({
          result: {
            accountId: 'user',
            state: '1',
            list: [{ ...email, vendor: 'private', bodyValues: {} }]
          },
          additionalResults: []
        })
      ).toEqual({ result: { accountId: 'user', state: '1', list: [email] } })

      const item = fastmailJmapOutputs['fastmail.get_emails'].fields.result.fields.list.value

      // The property list and the output fields must name the same things.
      expect([...FastmailEmailProperty.literals].sort()).toEqual(Object.keys(item.fields).sort())

      expect(
        Schema.is(fastmailJmapOutputs['fastmail.parse_emails'])({
          result: {
            accountId: 'user',
            parsed: { B: { subject: 'News', mailboxIds: null, keywords: null, receivedAt: null } }
          }
        })
      ).toBe(true)

      expect(
        yield* Schema.decodeUnknownEffect(fastmailJmapOutputs['fastmail.set_masked_emails'])({
          result: {
            accountId: 'user',
            newState: '2',
            created: { mask: { id: 'k', email: 'mask@example.test', vendor: 1 } }
          }
        })
      ).toMatchObject({ result: { created: { mask: { id: 'k', email: 'mask@example.test' } } } })
      expect(Schema.is(FastmailEmailProperty)('bodyValues')).toBe(false)
    })
  )
})

describe('Fastmail address books and error codes', () => {
  it.effect('edits address books but rejects sharing fields and patch paths', () =>
    Effect.gen(function* () {
      const shareWith = { other: { mayRead: true } }
      const refused = host([])

      for (const input of [
        { create: { book: { name: 'Work', shareWith } } },
        { update: { B: { shareWith } } },
        { update: { B: { 'shareWith/other/mayRead': true } } },
        {}
      ]) {
        const error = yield* Effect.flip(refused.invoke('set_address_books', input))
        expect(error.cause).toBe('validation_failed')
      }

      const h = host([
        discovery({
          user: { ...account, accountCapabilities: { [fastmailScopes.contacts]: {} } }
        }),
        methods([
          'AddressBook/set',
          { accountId: 'user', newState: '2', updated: { B: null } },
          '0'
        ])
      ])

      const input = {
        accountId: 'user',
        update: { B: { name: 'Home', description: null, isSubscribed: true } }
      }

      expect(yield* h.invoke('set_address_books', input)).toMatchObject({ _tag: 'Success' })
      expect(h.requests[0]?.methodCalls[0]?.[1]).toEqual(input)
    })
  )

  it.effect('gives reads a stable code instead of a message to match', () =>
    Effect.gen(function* () {
      const code = (answers: Parameters<typeof host>[0]) =>
        host(answers)
          .invoke('get_message', { messageId: 'm' })
          .pipe(
            Effect.flip,
            Effect.map(error => (Predicate.isTagged(error, 'ConnectorError') ? error.code : ''))
          )

      expect(yield* code([transportFailed])).toBe('fastmail_transport_failed')
      expect(yield* code([respond(200, {})])).toBe('fastmail_response_invalid')
      expect(yield* code([discovery(), methods()])).toBe('fastmail_response_invalid')
      expect(
        yield* code([respond(200, { ...session, apiUrl: 'https://api.example.test/jmap/api/' })])
      ).toBe('fastmail_endpoint_unsupported')
    })
  )
})
