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
  GoogleConnector,
  gmailDraftReplyAction,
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

/** A mailbox of me@example.com with the alias sales@example.com, holding one original message. */
const makeMailbox = (original: OriginalHeaders, answer: unknown = draftAnswer) => {
  const written: Array<string> = []

  const read = (url: string) => {
    if (url.endsWith('/profile')) return { emailAddress: 'me@example.com' }

    if (url.endsWith('/settings/sendAs'))
      return { sendAs: [{ sendAsEmail: 'me@example.com' }, { sendAsEmail: 'sales@example.com' }] }

    return {
      id: 'm-1',
      threadId: 't-1',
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
          if (request.method === 'POST') {
            const { message } = yield* Schema.decodeUnknownEffect(DraftWrite)(request.body).pipe(
              Effect.orDie
            )

            written.push(Buffer.from(message.raw, 'base64url').toString('utf8'))
          }

          return ConnectorHttpResponse.make({
            status: 200,
            headers: {},
            body: JSON.stringify(request.method === 'POST' ? answer : read(request.url))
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
              bytes: new TextEncoder().encode(JSON.stringify(answer))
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

/** The draft's envelope and output from the action, required to be the streamed twin's too. */
const reply = (original: OriginalHeaders, options: { readonly replyAll?: boolean } = {}) =>
  Effect.gen(function* () {
    const input = { messageId: 'm-1', body: 'Done.', ...options }
    const held = makeMailbox(original)
    const streamed = makeMailbox(original)

    const result = yield* gmailDraftReplyAction
      .execute({ integration, input })
      .pipe(Effect.provide(held.layer))

    const streamedResult = yield* replyGmailDraftStreamed(integration, input, [
      {
        filename: 'a.txt',
        mimeType: 'text/plain',
        body: { size: 2, stream: Stream.succeed(new Uint8Array([104, 105])) }
      }
    ]).pipe(Effect.provide(streamed.layer))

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

type Case = {
  readonly name: string
  readonly original: OriginalHeaders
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
    sender: [alice, bob],
    all: { to: [alice, bob], cc: [carol] }
  },
  {
    name: 'a message the owner sent from an alias, with a Reply-To',
    original: { From: 'sales@example.com', 'Reply-To': carol, To: `${alice}, me@example.com` },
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
  for (const { name, original, sender, all } of cases) {
    it.effect(`answers only the sender by default: ${name}`, () =>
      Effect.gen(function* () {
        const expected = {
          recipients: recipientLines(sender, []),
          output: { to: sender, cc: [] }
        }

        expect(yield* reply(original)).toEqual(expected)
        expect(yield* reply(original, { replyAll: false })).toEqual(expected)
      })
    )

    it.effect(`answers everyone with replyAll: ${name}`, () =>
      Effect.gen(function* () {
        expect(yield* reply(original, { replyAll: true })).toEqual({
          recipients: recipientLines(all.to, all.cc),
          output: all
        })
      })
    )
  }

  it.effect('writes only Cc when a message the owner sent to themselves copied others', () =>
    Effect.gen(function* () {
      const original = { From: 'me@example.com', To: 'me@example.com', Cc: bob }

      expect(yield* reply(original, { replyAll: true })).toEqual({
        recipients: [`Cc: ${bob}`],
        output: { to: [], cc: [bob] }
      })
    })
  )

  it.effect('shows a tool caller the draft with its To and Cc', () =>
    Effect.gen(function* () {
      const { layer } = makeMailbox({ From: alice, To: `me@example.com, ${bob}` })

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

  it.effect('reports an answer that names no draft as an unknown outcome', () =>
    Effect.gen(function* () {
      const { layer } = makeMailbox({ From: alice, To: 'me@example.com' }, {})

      const error = yield* gmailDraftReplyAction
        .execute({ integration, input: { messageId: 'm-1', body: 'Done.' } })
        .pipe(Effect.provide(layer), Effect.flip)

      expect(error).toMatchObject({
        _tag: 'ConnectorError',
        cause: 'validation_failed',
        underlying: { outcome: 'unknown', retryable: false }
      })
    })
  )
})
