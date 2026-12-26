import { describe, expect, it } from '@effect/vitest'
import { Effect, Layer, Predicate, Stream } from 'effect'
import * as Schema from 'effect/Schema'
import { resolveTools } from '@yolk-sdk/agent/tools'
import { ToolCall } from '@yolk-sdk/agent/protocol'
import { makeConnectorToolModule } from '@yolk-sdk/connectors/agent'
import {
  ConnectorBinaryWriteHttpClient,
  ConnectorHttpClient,
  ConnectorHttpResponse,
  CredentialResolver,
  OAuthCredential,
  makeCredentialBinding,
  makeIntegration
} from '@yolk-sdk/connectors'
import {
  GmailDraftReplyInput,
  GoogleConnector,
  gmailDraftComposeAction,
  gmailDraftReplyAction,
  gmailDraftUpdateAction,
  googleOAuthSlotId,
  replyGmailDraftStreamed
} from '@yolk-sdk/connectors/google'

// Who a Gmail reply draft is addressed to: the headers written and the output's `to` and `cc`, the
// same from the action and its streamed twin.

const integration = makeIntegration({
  connectorId: 'google',
  credentialBindings: [makeCredentialBinding({ slotId: googleOAuthSlotId, credentialRef: 'mail' })]
})

const draftAnswer = { id: 'r-1', message: { id: 'm-2', threadId: 't-1', labelIds: ['DRAFT'] } }

type OriginalHeaders = Readonly<Record<string, string>>

const DraftWrite = Schema.fromJsonString(
  Schema.Struct({ message: Schema.Struct({ raw: Schema.String }) })
)

type Mailbox = {
  readonly original: OriginalHeaders
  readonly labelIds?: ReadonlyArray<string> | undefined
  /** The account's own address. */
  readonly owner?: string
  /** The body of Gmail's answer to the write. */
  readonly answer?: string
  readonly sendAsStatus?: number
  readonly sendAs?: unknown
}

/** A mailbox with the alias sales@example.com, holding one original message. */
const makeMailbox = ({
  original,
  labelIds,
  owner = 'me@example.com',
  answer = JSON.stringify(draftAnswer),
  sendAsStatus = 200,
  sendAs = { sendAs: [{ sendAsEmail: owner }, { sendAsEmail: 'sales@example.com' }] }
}: Mailbox) => {
  const written: Array<string> = []

  const read = (url: string) => {
    if (url.endsWith('/profile')) return { emailAddress: owner }

    if (url.endsWith('/settings/sendAs')) return sendAs

    return {
      id: 'm-1',
      threadId: 't-1',
      labelIds,
      payload: {
        headers: Object.entries({
          Subject: 'Plan',
          'Message-ID': '<m-1@example.com>',
          ...original
        }).map(([name, value]) => ({ name, value }))
      }
    }
  }

  const layer = Layer.mergeAll(
    Layer.succeed(CredentialResolver, {
      resolve: () =>
        Effect.succeed(
          OAuthCredential.make({ provider: 'google', accessToken: 'SECRET', expiresAt: 4e12 })
        )
    }),
    Layer.succeed(ConnectorHttpClient, {
      request: request =>
        Effect.gen(function* () {
          if (request.method !== 'GET') {
            const { message } = yield* Schema.decodeUnknownEffect(DraftWrite)(request.body).pipe(
              Effect.orDie
            )

            written.push(Buffer.from(message.raw, 'base64url').toString('utf8'))
          }

          return ConnectorHttpResponse.make({
            status: request.url.endsWith('/settings/sendAs') ? sendAsStatus : 200,
            headers: {},
            body: request.method !== 'GET' ? answer : JSON.stringify(read(request.url))
          })
        })
    }),
    Layer.succeed(ConnectorBinaryWriteHttpClient, {
      request: () => Effect.die('a streamed draft never sends held bytes'),
      requestStream: request =>
        request.body.stream.pipe(
          Stream.decodeText(),
          Stream.mkString,
          Effect.map(body => {
            written.push(body.slice(body.indexOf('Content-Type: message/rfc822\r\n\r\n') + 32))

            return {
              status: 200,
              headers: {},
              bodyComplete: true,
              bytes: new TextEncoder().encode(answer)
            }
          })
        )
    })
  )

  return { written, layer }
}

const Recipients = Schema.Struct({
  to: Schema.Array(Schema.String),
  cc: Schema.Array(Schema.String)
})

/** The header lines before `MIME-Version`. */
const envelopeOf = (mime: string | undefined) =>
  (mime ?? '').split('\r\nMIME-Version: 1.0\r\n')[0]?.split('\r\n') ?? []

/** The streamed twin's call; it takes at least one attachment. */
const replyStreamed = (input: { readonly messageId: string; readonly body: string }) =>
  replyGmailDraftStreamed(integration, input, [
    {
      filename: 'a.txt',
      mimeType: 'text/plain',
      body: { size: 2, stream: Stream.succeed(new Uint8Array([104, 105])) }
    }
  ])

/** The draft's envelope and output from the action, required to be the streamed twin's too. */
const reply = (mailbox: Mailbox, options: { readonly replyAll?: boolean } = {}) =>
  Effect.gen(function* () {
    const input = { messageId: 'm-1', body: 'Done.', ...options }
    const held = makeMailbox(mailbox)
    const streamed = makeMailbox(mailbox)

    const result = yield* gmailDraftReplyAction
      .execute({ integration, input })
      .pipe(Effect.provide(held.layer))

    const streamedResult = yield* replyStreamed(input).pipe(Effect.provide(streamed.layer))

    const envelope = envelopeOf(held.written[0])

    expect(held.written).toHaveLength(1)
    expect(streamed.written).toHaveLength(1)
    expect(envelopeOf(streamed.written[0])).toEqual(envelope)
    expect(streamedResult).toEqual(result)

    if (Predicate.isTagged(result, 'Failure')) return yield* Effect.die(result.error)

    return {
      recipients: envelope.filter(line => /^(?:To|Cc|Bcc):/u.test(line)),
      output: yield* Schema.decodeUnknownEffect(Recipients)(result.value)
    }
  })

const alice = 'Alice <alice@example.org>'

const bob = 'Bob <bob@example.org>'

const carol = 'carol@example.org'

type Case = Pick<Mailbox, 'original' | 'labelIds' | 'owner'> & {
  readonly name: string
  readonly sender: ReadonlyArray<string>
  readonly all: { readonly to: ReadonlyArray<string>; readonly cc: ReadonlyArray<string> }
}

const cases: ReadonlyArray<Case> = [
  {
    name: 'one sender',
    original: { From: alice, To: 'me@example.com' },
    sender: [alice],
    all: { to: [alice], cc: [] }
  },
  {
    name: 'several people in To and Cc',
    original: { From: alice, To: `me@example.com, ${bob}`, Cc: carol },
    sender: [alice],
    all: { to: [alice], cc: [bob, carol] }
  },
  {
    name: 'a Reply-To other than From',
    original: { From: alice, 'Reply-To': carol, To: `me@example.com, ${bob}` },
    sender: [carol],
    all: { to: [carol], cc: [bob] }
  },
  {
    name: 'a mailing list that leaves Reply-To alone',
    original: { From: alice, To: 'list@lists.example.org', 'List-Id': '<list.lists.example.org>' },
    sender: [alice],
    all: { to: [alice], cc: ['list@lists.example.org'] }
  },
  {
    name: 'a mailing list that asks for replies on the list',
    original: {
      From: alice,
      'Reply-To': 'list@lists.example.org',
      To: 'The list <LIST@lists.example.org>',
      Cc: bob
    },
    sender: ['list@lists.example.org'],
    all: { to: ['list@lists.example.org'], cc: [bob] }
  },
  {
    name: 'the owner among the recipients, also as an alias',
    original: { From: alice, To: `Me <ME@example.com>, ${bob}`, Cc: 'Sales <sales@example.com>' },
    sender: [alice],
    all: { to: [alice], cc: [bob] }
  },
  {
    name: 'people named more than once',
    original: {
      From: alice,
      To: 'ALICE@example.org, bob@example.org',
      Cc: `${bob}, ${carol}, Carol <${carol}>`
    },
    sender: [alice],
    all: { to: [alice], cc: ['bob@example.org', carol] }
  },
  {
    name: "the owner's own sent message",
    original: { From: 'Me <me@example.com>', To: `${alice}, ${bob}`, Cc: carol },
    labelIds: ['SENT'],
    sender: [alice, bob],
    all: { to: [alice, bob], cc: [carol] }
  },
  {
    name: 'a message the owner sent from an alias, with a Reply-To',
    original: { From: 'sales@example.com', 'Reply-To': carol, To: `${alice}, me@example.com` },
    labelIds: ['SENT', 'INBOX'],
    sender: [alice],
    all: { to: [alice], cc: [] }
  },
  {
    name: 'a contact form that sends as the owner',
    original: { From: 'me@example.com', 'Reply-To': alice, To: 'sales@example.com' },
    sender: [alice],
    all: { to: [alice], cc: [] }
  },
  {
    name: 'a contact form that sends as the owner to a group',
    original: { From: 'me@example.com', 'Reply-To': alice, To: 'class@example.org' },
    labelIds: ['INBOX'],
    sender: [alice],
    all: { to: [alice], cc: ['class@example.org'] }
  },
  {
    name: "a sender whose name holds the owner's address",
    original: { From: '"Me <me@example.com>" <notify@example.org>', To: `me@example.com, ${bob}` },
    sender: ['"Me <me@example.com>" <notify@example.org>'],
    all: { to: ['"Me <me@example.com>" <notify@example.org>'], cc: [bob] }
  },
  {
    name: 'names holding commas, escaped quotes and comments',
    original: {
      From: String.raw`"Lark, \"Al, eve@example.org\"" <al@example.org>`,
      To: '"Kim, Office" <kim@example.org>, Me (home, office) <me@example.com>'
    },
    sender: [String.raw`"Lark, \"Al, eve@example.org\"" <al@example.org>`],
    all: {
      to: [String.raw`"Lark, \"Al, eve@example.org\"" <al@example.org>`],
      cc: ['"Kim, Office" <kim@example.org>']
    }
  },
  {
    name: 'a quote nothing closes',
    original: { From: `5" pipes <pipes@example.org>`, To: `me@example.com, ${bob}` },
    sender: [String.raw`"5\" pipes" <pipes@example.org>`],
    all: { to: [String.raw`"5\" pipes" <pipes@example.org>`], cc: [bob] }
  },
  {
    name: 'a comment after the address that holds another',
    original: { From: 'Al <al@example.org> (via <list@example.org>)', To: 'me@example.com' },
    sender: ['Al <al@example.org>'],
    all: { to: ['Al <al@example.org>'], cc: [] }
  },
  {
    name: 'brackets around two addresses',
    original: {
      From: alice,
      'Reply-To': '<me@example.com, class@example.org>',
      To: `me@example.com, ${bob}`
    },
    sender: [alice],
    all: { to: [alice], cc: [bob] }
  },
  {
    name: 'a list inside the brackets of a domain',
    original: {
      From: alice,
      'Reply-To': '<x@[a,class@example.org,b]>',
      To: `me@example.com, ${bob}`
    },
    sender: [alice],
    all: { to: [alice], cc: [bob] }
  },
  {
    name: 'a bracket nothing closes',
    original: { From: alice, 'Reply-To': '<class@example.org', To: 'me@example.com' },
    sender: [alice],
    all: { to: [alice], cc: [] }
  },
  {
    name: 'a company name written without quotes',
    original: { From: 'John @ Acme, Inc. <john@acme.example>', To: 'me@example.com' },
    sender: ['Inc. <john@acme.example>'],
    all: { to: ['Inc. <john@acme.example>'], cc: [] }
  },
  {
    name: 'a comment between a name and an address without brackets',
    original: { From: alice, 'Reply-To': 'Al (Mom) al@example.org', To: 'me@example.com' },
    sender: [alice],
    all: { to: [alice], cc: [] }
  },
  {
    name: 'a comment before the at sign',
    original: {
      From: 'me@example.com',
      'Reply-To': 'parent (Mom)@example.org',
      To: 'class@example.org'
    },
    sender: ['parent@example.org'],
    all: { to: ['parent@example.org'], cc: ['class@example.org'] }
  },
  {
    name: 'a list separated by semicolons',
    original: { From: alice, To: `me@example.com; ${bob}; ${carol}` },
    sender: [alice],
    all: { to: [alice], cc: [bob, carol] }
  },
  {
    name: 'an encoded name with a mark in it',
    original: { From: '=?utf-8?Q?info@x.org?= <info@example.org>', To: 'me@example.com' },
    sender: ['=?utf-8?Q?info@x.org?= <info@example.org>'],
    all: { to: ['=?utf-8?Q?info@x.org?= <info@example.org>'], cc: [] }
  },
  {
    name: 'a group whose quoted name is an address',
    original: { From: alice, To: `"team@example.org": me@example.com, ${bob};` },
    sender: [alice],
    all: { to: [alice], cc: [bob] }
  },
  {
    name: 'a group with the owner in it',
    original: { From: alice, To: `Team: me@example.com, ${bob}; ${carol}` },
    sender: [alice],
    all: { to: [alice], cc: [bob, carol] }
  },
  {
    name: "a Reply-To at the owner's tagged address",
    original: { From: alice, 'Reply-To': 'me+school@example.com', To: 'me@example.com' },
    sender: [alice],
    all: { to: [alice], cc: [] }
  },
  {
    name: 'a gmail.com owner written with other dots',
    original: { From: alice, To: `M.e.Lark+x@googlemail.com, ${bob}` },
    owner: 'me.lark@gmail.com',
    sender: [alice],
    all: { to: [alice], cc: [bob] }
  },
  {
    name: "someone else's tagged address",
    original: { From: 'alice+list@example.org', To: 'me@example.com, alice@example.org' },
    sender: ['alice+list@example.org'],
    all: { to: ['alice+list@example.org'], cc: ['alice@example.org'] }
  },
  {
    name: 'a Reply-To naming only the owner',
    original: { From: alice, 'Reply-To': 'sales@example.com', To: 'me@example.com' },
    sender: [alice],
    all: { to: [alice], cc: [] }
  },
  {
    name: 'a note to self',
    original: { From: 'me@example.com', To: 'me@example.com' },
    sender: ['me@example.com'],
    all: { to: ['me@example.com'], cc: [] }
  },
  {
    name: 'recipients the original does not disclose',
    original: { From: alice, To: 'undisclosed-recipients:;' },
    sender: [alice],
    all: { to: [alice], cc: [] }
  }
]

const recipientLines = (to: ReadonlyArray<string>, cc: ReadonlyArray<string>) => [
  `To: ${to.join(', ')}`,
  ...(cc.length === 0 ? [] : [`Cc: ${cc.join(', ')}`])
]

describe('gmail.draft_reply recipients', () => {
  for (const { name, sender, all, ...mailbox } of cases) {
    it.effect(`answers only the sender by default: ${name}`, () =>
      Effect.gen(function* () {
        const expected = {
          recipients: recipientLines(sender, []),
          output: { to: sender, cc: [] }
        }

        expect(yield* reply(mailbox)).toEqual(expected)
        expect(yield* reply(mailbox, { replyAll: false })).toEqual(expected)
      })
    )

    it.effect(`answers everyone with replyAll: ${name}`, () =>
      Effect.gen(function* () {
        expect(yield* reply(mailbox, { replyAll: true })).toEqual({
          recipients: recipientLines(all.to, all.cc),
          output: all
        })
      })
    )
  }

  it.effect('writes only Cc when a message the owner sent to themselves copied others', () =>
    Effect.gen(function* () {
      const original = { From: 'me@example.com', To: 'me@example.com', Cc: bob }

      expect(yield* reply({ original }, { replyAll: true })).toEqual({
        recipients: [`Cc: ${bob}`],
        output: { to: [], cc: [bob] }
      })
    })
  )

  it.effect('shows a tool caller the draft with its To and Cc', () =>
    Effect.gen(function* () {
      const { layer } = makeMailbox({
        original: { From: alice, To: `me@example.com, ${bob}` }
      })

      const tools = yield* resolveTools(
        [makeConnectorToolModule(GoogleConnector, { integration, layer })],
        {}
      )

      const definition = tools.tools.find(tool => tool.name === 'gmail.draft_reply')

      expect(definition?.description).toContain('answers only the sender')
      expect(definition?.description).toContain('replyAll')
      expect(JSON.stringify(definition?.parameters)).toContain('"replyAll"')

      const result = yield* tools.execute(
        ToolCall.make({
          id: 'call-1',
          name: 'gmail.draft_reply',
          params: { messageId: 'm-1', body: 'Done.', replyAll: true }
        })
      )

      expect(result.structuredContent).toEqual({ ...draftAnswer, to: [alice], cc: [bob] })
    })
  )

  for (const [name, answer] of [
    ['is empty', ''],
    ['is cut short', '{"id":"r-1"'],
    ['names no draft', '{}'],
    ['names a blank draft', '{"id":" "}']
  ] as const) {
    it.effect(`reports an accepted write as unknown when Gmail's answer ${name}`, () =>
      Effect.gen(function* () {
        const input = { messageId: 'm-1', body: 'Done.' }
        const held = makeMailbox({ original: { From: alice, To: 'me@example.com' }, answer })
        const streamed = makeMailbox({ original: { From: alice, To: 'me@example.com' }, answer })

        const errors = [
          yield* gmailDraftReplyAction
            .execute({ integration, input })
            .pipe(Effect.provide(held.layer), Effect.flip),
          yield* replyStreamed(input).pipe(Effect.provide(streamed.layer), Effect.flip)
        ]

        for (const error of errors) {
          expect(error).toMatchObject({
            _tag: 'ConnectorError',
            message:
              'The Gmail draft write was not confirmed. Check the drafts before trying again.',
            underlying: { outcome: 'unknown', retryable: false }
          })
        }

        expect([held.written.length, streamed.written.length]).toEqual([1, 1])
      })
    )
  }

  for (const [name, sendAs] of [
    ['fail', { sendAsStatus: 503 }],
    ['come back empty', { sendAs: {} }],
    ['name no address', { sendAs: { sendAs: [{}] } }],
    ['name a blank address', { sendAs: { sendAs: [{ sendAsEmail: ' ' }] } }]
  ] as const) {
    it.effect(`writes nothing when the send-as aliases ${name}`, () =>
      Effect.gen(function* () {
        const input = { messageId: 'm-1', body: 'Done.' }
        const original = { From: alice, 'Reply-To': 'sales@example.com', To: 'me@example.com' }
        const held = makeMailbox({ original, ...sendAs })
        const streamed = makeMailbox({ original, ...sendAs })

        const results = [
          yield* gmailDraftReplyAction
            .execute({ integration, input })
            .pipe(Effect.provide(held.layer)),
          yield* replyStreamed(input).pipe(Effect.provide(streamed.layer))
        ]

        for (const result of results) {
          expect(result).toMatchObject({
            _tag: 'Failure',
            error: { code: 'gmail_list_send_as_failed' }
          })
        }

        expect([...held.written, ...streamed.written]).toEqual([])
      })
    )
  }

  const listInCc = { To: 'me@example.com', Cc: 'class@example.org' }

  for (const [name, replyTo, replyAll] of [
    ['none', {}, false],
    ['a blank one', { 'Reply-To': '' }, false],
    ['one of spaces', { 'Reply-To': '  ' }, false],
    ['one that cannot be read', { 'Reply-To': '<parent@example.org' }, false],
    ["the owner's", { 'Reply-To': 'sales@example.com' }, false],
    ['a blank one, with replyAll', { 'Reply-To': '' }, true],
    ['one that cannot be read, with replyAll', { 'Reply-To': '<parent@example.org' }, true],
    ['a blank one, the list in Cc', { 'Reply-To': '', ...listInCc }, false],
    ['a blank one, the list in Cc, with replyAll', { 'Reply-To': '', ...listInCc }, true]
  ] as const) {
    it.effect(`answers no list for a contact form's Reply-To: ${name}`, () =>
      Effect.gen(function* () {
        const input = { messageId: 'm-1', body: 'Done.', replyAll }
        const original = { From: 'me@example.com', To: 'class@example.org', ...replyTo }
        const held = makeMailbox({ original, labelIds: ['INBOX'] })
        const streamed = makeMailbox({ original, labelIds: ['INBOX'] })

        const results = [
          yield* gmailDraftReplyAction
            .execute({ integration, input })
            .pipe(Effect.provide(held.layer)),
          yield* replyStreamed(input).pipe(Effect.provide(streamed.layer))
        ]

        for (const result of results) {
          expect(result).toMatchObject({
            _tag: 'Failure',
            error: { code: 'gmail_draft_reply_failed' }
          })
        }

        expect([...held.written, ...streamed.written]).toEqual([])
      })
    )
  }

  it.effect(
    'answers everyone when asked, on a message from the owner that Gmail did not send',
    () =>
      Effect.gen(function* () {
        const original = { From: 'me@example.com', To: alice, Cc: bob }

        expect(yield* reply({ original }, { replyAll: true })).toEqual({
          recipients: recipientLines([alice], [bob]),
          output: { to: [alice], cc: [bob] }
        })
      })
  )

  // Well under a second; a search from every opening takes minutes.
  it.effect(
    'reads a header of nothing but openings at once',
    () =>
      Effect.gen(function* () {
        const long = 200_000

        for (const run of ['(', '"('.repeat(2), String.raw`\"`, '+']) {
          const { layer, written } = makeMailbox({
            original: { From: alice, To: `"${run.repeat(long)}, ${bob}` }
          })

          yield* gmailDraftReplyAction
            .execute({ integration, input: { messageId: 'm-1', body: 'Done.' } })
            .pipe(Effect.provide(layer))
          expect(envelopeOf(written[0])).toContain(`To: ${alice}`)
        }
      }),
    30_000
  )

  it.effect('answers everyone only for replyAll true, not for another value set later', () =>
    Effect.gen(function* () {
      const { layer, written } = makeMailbox({ original: { From: alice, To: bob } })
      const input = GmailDraftReplyInput.make({ messageId: 'm-1', body: 'Done.' })

      Reflect.set(input, 'replyAll', 'false')
      yield* gmailDraftReplyAction.executeTyped({ integration, input }).pipe(Effect.provide(layer))

      expect(envelopeOf(written[0]).filter(line => /^(?:To|Cc):/u.test(line))).toEqual([
        `To: ${alice}`
      ])
    })
  )
})

describe('Gmail draft addresses', () => {
  const written = (to: ReadonlyArray<string>, from?: string) =>
    Effect.gen(function* () {
      const composed = makeMailbox({ original: {} })
      const updated = makeMailbox({ original: {} })
      const input = { to, subject: 'Plan', body: 'Done.', from }

      const result = yield* gmailDraftComposeAction
        .execute({ integration, input })
        .pipe(Effect.provide(composed.layer))

      yield* gmailDraftUpdateAction
        .execute({ integration, input: { ...input, draftId: 'r-1' } })
        .pipe(Effect.provide(updated.layer))

      expect(updated.written.map(envelopeOf)).toEqual(composed.written.map(envelopeOf))

      return { result, envelope: envelopeOf(composed.written[0]) }
    })

  it.effect('writes the address a reader takes, whatever its name holds', () =>
    Effect.gen(function* () {
      const { envelope } = yield* written([
        `Åsa <asa@example.org> (via <list@example.org>), "Kim, Office" <kim@example.org>`,
        `5" pipes <pipes@example.org>`,
        `Team: ${bob}, ${carol};`,
        'Smith; Anna <anna@example.org>; dan@example.org'
      ])

      expect(envelope[0]).toBe(
        [
          'To: =?UTF-8?B?w4VzYQ==?= <asa@example.org>',
          '"Kim, Office" <kim@example.org>',
          String.raw`"5\" pipes" <pipes@example.org>`,
          bob,
          carol,
          '"Smith; Anna" <anna@example.org>',
          'dan@example.org'
        ].join(', ')
      )
    })
  )

  it.effect('never joins a name and an address into one', () =>
    Effect.gen(function* () {
      const { envelope } = yield* written(['Al (Mom) al@example.org'])

      expect(envelope[0]).toBe('To: <Al al@example.org>')
    })
  )

  it.effect('leaves out a header that names nobody', () =>
    Effect.gen(function* () {
      const { envelope } = yield* written(['undisclosed-recipients:;'])

      expect(envelope).toEqual(['Subject: Plan'])
    })
  )

  it.effect('refuses a From of more than one address', () =>
    Effect.gen(function* () {
      const { result, envelope } = yield* written([bob], `${alice}, Me <me@example.com>`)

      expect(result).toMatchObject({
        _tag: 'Failure',
        error: { code: 'gmail_from_not_configured' }
      })
      expect(envelope).toEqual([''])
    })
  )
})
