import { describe, expect, it } from '@effect/vitest'
import { Effect, Layer, Match, Predicate, Stream } from 'effect'
import * as Schema from 'effect/Schema'
import {
  ActionResult,
  ApiKeyCredential,
  ConnectorBinaryHttpClient,
  ConnectorBinaryHttpError,
  ConnectorError,
  ConnectorFileTransferError,
  ConnectorHttpClient,
  ConnectorHttpResponse,
  CredentialResolver,
  OAuthCredential,
  UsernamePasswordCredential,
  makeCredentialBinding,
  makeIntegration
} from '@yolk-sdk/connectors'
import type { ConnectorBinaryHttpRequest, ConnectorBinaryHttpResponse } from '@yolk-sdk/connectors'
import { downloadGmailAttachment } from '@yolk-sdk/connectors/google'
import { downloadOutlookAttachment } from '@yolk-sdk/connectors/microsoft'
import {
  downloadEmailAttachment,
  EmailClient,
  streamEmailAttachment,
  type EmailAttachmentStreamResult
} from '@yolk-sdk/connectors/email'
import { downloadTelegramFile } from '@yolk-sdk/connectors/telegram'
import { downloadTodoistAttachment, TodoistConnector } from '@yolk-sdk/connectors/todoist'

const budget = { maxBytes: 16, maxMetadataBytes: 2048, maxErrorBodyBytes: 64 }

const bytes = new Uint8Array([0, 128, 255])

const response = (body = bytes, status = 200, headers = {}): ConnectorBinaryHttpResponse => ({
  bytes: body,
  status,
  headers,
  bodyComplete: true
})

const isJson = Schema.is(Schema.Json)

const json = (value: Schema.Json) => {
  if (!isJson(value)) throw new TypeError('JSON fixture requires a finite JSON value')

  return response(new TextEncoder().encode(JSON.stringify(value)))
}

const integration = (connectorId: string, config = {}) =>
  makeIntegration({
    connectorId,
    config,
    credentialBindings: [
      makeCredentialBinding({
        slotId: Match.value(connectorId).pipe(
          Match.when('telegram', () => 'telegram.bot_token'),
          Match.when('todoist', () => 'todoist.api_token'),
          Match.when('email', () => 'email.incoming'),
          Match.orElse(() => `${connectorId}.oauth`)
        ),
        credentialRef: 'ref'
      })
    ]
  })

const host = (responses: readonly ConnectorBinaryHttpResponse[]) => {
  const requests: ConnectorBinaryHttpRequest[] = []
  const slots: { id: string; scopes: readonly string[] | undefined }[] = []

  return {
    requests,
    slots,
    layer: Layer.mergeAll(
      Layer.succeed(CredentialResolver, {
        resolve: req => {
          slots.push({ id: req.slot.id, scopes: req.slot.requiredScopes })

          return Effect.succeed(
            Match.value(req.integration.connectorId).pipe(
              Match.when('telegram', () => ApiKeyCredential.make({ key: '123:SECRET' })),
              Match.when('email', () =>
                UsernamePasswordCredential.make({ username: 'user', password: 'SECRET' })
              ),
              Match.orElse(() =>
                OAuthCredential.make({
                  provider: req.integration.connectorId,
                  accessToken: 'SECRET',
                  expiresAt: 4e12
                })
              )
            )
          )
        }
      }),
      Layer.succeed(ConnectorBinaryHttpClient, {
        request: req => {
          const r = responses[requests.length] ?? response(new Uint8Array(), 500)
          requests.push(req)

          return Effect.succeed(r)
        }
      })
    )
  }
}

describe('host-only mail bytes', () => {
  it('rejects non-finite JSON fixture values before stringify', () => {
    expect(() => json(Infinity)).toThrow('JSON fixture requires a finite JSON value')
    expect(() => json({ n: Infinity })).toThrow('JSON fixture requires a finite JSON value')
  })

  it.effect('Gmail decodes padded/unpadded base64url, including empty files', () =>
    Effect.gen(function* () {
      for (const [data, size, expected] of [
        ['AID_', 3, bytes],
        ['AA==', 1, new Uint8Array([0])],
        // Unused pad bits carry no data: the size check, not canonical form, guards the bytes.
        ['AB', 1, new Uint8Array([0])],
        ['', 0, new Uint8Array()]
      ] as const) {
        const h = host([json({ data, size })])

        const result = yield* downloadGmailAttachment(
          integration('google'),
          { messageId: 'message', attachmentId: 'attachment' },
          budget
        ).pipe(Effect.provide(h.layer))

        expect(result.bytes).toEqual(expected)
        expect(result.byteLength).toBe(size)
        expect(h.requests[0]?.url).toBe(
          'https://gmail.googleapis.com/gmail/v1/users/me/messages/message/attachments/attachment'
        )
        expect(h.requests[0]?.maxBytes).toBe(2048)
        expect(h.slots[0]?.scopes).toEqual(['https://www.googleapis.com/auth/gmail.readonly'])
        expect(JSON.stringify(result)).not.toContain('data')
      }
    })
  )
  it.effect('Gmail decodes an 8 MiB attachment byte for byte', () =>
    Effect.gen(function* () {
      const large = new Uint8Array(8 * 1024 * 1024).map((_, index) => index & 255)
      const data = Buffer.from(large).toString('base64url')
      const h = host([json({ data, size: large.byteLength })])

      const result = yield* downloadGmailAttachment(
        integration('google'),
        { messageId: 'message', attachmentId: 'attachment' },
        { maxBytes: large.byteLength, maxMetadataBytes: data.length + 1024, maxErrorBodyBytes: 64 }
      ).pipe(Effect.provide(h.layer))

      expect(result.byteLength).toBe(large.byteLength)
      expect(Buffer.from(result.bytes).equals(Buffer.from(large))).toBe(true)
    })
  )
  it.effect('Gmail rejects wrong lengths, bad padding, whitespace and size lies', () =>
    Effect.gen(function* () {
      for (const body of [
        { data: 'AA=', size: 1 },
        { data: 'AA===', size: 1 },
        { data: 'AAAA=', size: 3 },
        { data: '=', size: 0 },
        { data: 'A=A=', size: 1 },
        { data: 'A', size: 1 },
        { data: 'AA\n', size: 1 },
        { data: 'AA', size: 2 },
        { data: 'AID/', size: 3 },
        { data: 'AA', size: 100 }
      ]) {
        const h = host([json(body)])
        expect(
          (yield* downloadGmailAttachment(
            integration('google'),
            { messageId: 'm', attachmentId: 'a' },
            budget
          ).pipe(Effect.provide(h.layer), Effect.result))._tag
        ).toBe('Failure')
      }
    })
  )
  it.effect('Outlook reads bounded discriminator then raw $value with shared consent', () =>
    Effect.gen(function* () {
      const h = host([
        json({
          id: 'a',
          '@odata.type': '#microsoft.graph.fileAttachment',
          size: 100,
          name: 'x.bin'
        }),
        response()
      ])

      const result = yield* downloadOutlookAttachment(
        integration('microsoft'),
        { messageId: 'm', attachmentId: 'a', mailbox: 'mail@example.com' },
        budget
      ).pipe(Effect.provide(h.layer))

      expect(result.bytes).toEqual(bytes)
      expect(h.requests[0]?.url).not.toContain('contentBytes')
      expect(h.requests[1]?.url).toBe(
        'https://graph.microsoft.com/v1.0/users/mail%40example.com/messages/m/attachments/a/$value'
      )
      expect(h.requests[1]?.headers.prefer).toBe('IdType="ImmutableId"')
      // Explicit delegated mailboxes resolve identity scope-free before the
      // enforcing Shared slot.
      expect(h.slots[0]?.scopes).toBeUndefined()
      expect(h.slots[1]?.scopes).toEqual(['https://graph.microsoft.com/Mail.Read.Shared'])
    })
  )
  it.effect(
    'Outlook classifies explicit-mailbox identity resolution failures as credential failures',
    () =>
      Effect.gen(function* () {
        for (const cause of [
          'credential_binding_missing',
          'credential_missing',
          'credential_invalid',
          'transport_failed',
          'validation_failed'
        ] as const) {
          const h = host([])

          const error = yield* downloadOutlookAttachment(
            integration('microsoft'),
            { messageId: 'm', attachmentId: 'a', mailbox: 'owner@example.com' },
            budget
          ).pipe(
            Effect.provideService(CredentialResolver, {
              resolve: () => Effect.fail(new ConnectorError({ cause, message: 'SECRET' }))
            }),
            Effect.provide(h.layer),
            Effect.flip
          )

          expect(error.code).toBe('credential_failed')
          expect(h.requests).toHaveLength(0)
          expect(JSON.stringify(error)).not.toContain('SECRET')
        }
      })
  )
  it.effect(
    'Outlook rejects item/reference types and application default mailbox pre-network',
    () =>
      Effect.gen(function* () {
        for (const kind of ['itemAttachment', 'referenceAttachment']) {
          const h = host([json({ id: 'a', '@odata.type': `#microsoft.graph.${kind}` })])
          expect(
            (yield* downloadOutlookAttachment(
              integration('microsoft'),
              { messageId: 'm', attachmentId: 'a' },
              budget
            ).pipe(Effect.provide(h.layer), Effect.result))._tag
          ).toBe('Failure')
          expect(h.requests).toHaveLength(1)
        }

        const h = host([])
        expect(
          (yield* downloadOutlookAttachment(
            integration('microsoft', { mailboxAccessMode: 'application' }),
            { messageId: 'm', attachmentId: 'a' },
            budget
          ).pipe(Effect.provide(h.layer), Effect.result))._tag
        ).toBe('Failure')
        expect(h.slots).toHaveLength(0)
      })
  )
  it.effect(
    'IMAP/POP3 optional byte method preserves credentials/connection, no base64 roundtrip',
    () =>
      Effect.gen(function* () {
        const h = host([])
        const requests: unknown[] = []

        const client = EmailClient.of({
          listMessages: () =>
            Effect.succeed(ActionResult.failure({ code: 'unused', message: 'unused' })),
          getMessage: () =>
            Effect.succeed(ActionResult.failure({ code: 'unused', message: 'unused' })),
          createDraft: () =>
            Effect.succeed(ActionResult.failure({ code: 'unused', message: 'unused' })),
          sendMessage: () =>
            Effect.succeed(ActionResult.failure({ code: 'unused', message: 'unused' })),
          getAttachmentBytes: req => {
            requests.push(req)

            return Effect.succeed({
              messageId: req.messageId,
              attachmentId: req.attachmentId,
              bytes,
              byteLength: 3
            })
          }
        })

        for (const protocol of ['imap', 'pop3']) {
          const i = integration('email', {
            incomingProtocol: protocol,
            incomingHost: 'mail.example.com'
          })

          const result = yield* downloadEmailAttachment(
            i,
            { messageId: 'm', attachmentId: 'a' },
            budget
          ).pipe(Effect.provideService(EmailClient, client), Effect.provide(h.layer))

          expect(result.bytes).toBe(bytes)
        }

        expect(requests).toMatchObject([
          {
            connection: { protocol: 'imap', port: 993 },
            maxBytes: 16,
            credential: { username: 'user' }
          },
          { connection: { protocol: 'pop3', port: 995 } }
        ])

        const invalid = yield* downloadEmailAttachment(
          integration('email', { incomingProtocol: 'pop3', incomingHost: 'mail.example.com' }),
          { messageId: 'm', attachmentId: 'a', folder: 'INBOX' },
          budget
        ).pipe(Effect.provideService(EmailClient, client), Effect.provide(h.layer), Effect.result)

        expect(invalid._tag).toBe('Failure')
        expect(requests).toHaveLength(2)

        const oversized = yield* downloadEmailAttachment(
          integration('email', { incomingHost: 'mail.example.com' }),
          { messageId: 'm', attachmentId: 'a' },
          { ...budget, maxBytes: 2 }
        ).pipe(Effect.provideService(EmailClient, client), Effect.provide(h.layer), Effect.result)

        expect(oversized._tag).toBe('Failure')
      })
  )
  it.effect('IMAP attachment stream: the host stream counted again, never a short success', () =>
    Effect.gen(function* () {
      const h = host([])
      const chunks = [new Uint8Array([1, 2]), new Uint8Array([3, 4, 5])]
      const requests: unknown[] = []
      let closed = 0
      let pulled = 0

      const client = (answer: Partial<EmailAttachmentStreamResult> = {}) =>
        EmailClient.of({
          listMessages: () =>
            Effect.succeed(ActionResult.failure({ code: 'unused', message: 'unused' })),
          getMessage: () =>
            Effect.succeed(ActionResult.failure({ code: 'unused', message: 'unused' })),
          createDraft: () =>
            Effect.succeed(ActionResult.failure({ code: 'unused', message: 'unused' })),
          sendMessage: () =>
            Effect.succeed(ActionResult.failure({ code: 'unused', message: 'unused' })),
          streamAttachmentBytes: req =>
            Effect.gen(function* () {
              requests.push(req)
              yield* Effect.addFinalizer(() => Effect.sync(() => (closed += 1)))

              return {
                messageId: req.messageId,
                attachmentId: req.attachmentId,
                filename: 'scan.pdf',
                contentLength: undefined,
                body: Stream.fromIterable(chunks).pipe(
                  Stream.tap(() => Effect.sync(() => (pulled += 1)))
                ),
                ...answer
              }
            })
        })

      const read = (
        answer: Partial<EmailAttachmentStreamResult> = {},
        limits: typeof budget = budget
      ) =>
        Effect.scoped(
          streamEmailAttachment(
            integration('email', { incomingHost: 'mail.example.com' }),
            { messageId: 'm', attachmentId: 'a' },
            limits
          ).pipe(
            Effect.flatMap(opened =>
              Stream.runCollect(opened.body).pipe(
                Effect.map(collected => ({ opened, bytes: collected.flatMap(c => [...c]) }))
              )
            )
          )
        ).pipe(Effect.provideService(EmailClient, client(answer)), Effect.provide(h.layer))

      const { opened, bytes: received } = yield* read()

      expect(received).toEqual([1, 2, 3, 4, 5])
      expect(opened).toMatchObject({ messageId: 'm', attachmentId: 'a', filename: 'scan.pdf' })
      expect(requests).toMatchObject([{ connection: { protocol: 'imap' }, maxBytes: 16 }])
      expect(closed).toBe(1)

      // Past maxBytes, or short of a declared length: the body fails.
      expect(yield* read({}, { ...budget, maxBytes: 4 }).pipe(Effect.flip)).toMatchObject({
        code: 'response_too_large'
      })
      expect(yield* read({ contentLength: 6 }).pipe(Effect.flip)).toMatchObject({
        code: 'partial_content'
      })
      // A host answering another attachment, or another message, fails before its body is read.
      expect(yield* read({ attachmentId: 'other' }).pipe(Effect.flip)).toMatchObject({
        code: 'invalid_metadata'
      })
      expect(yield* read({ messageId: 'other' }).pipe(Effect.flip)).toMatchObject({
        code: 'invalid_metadata'
      })
      expect(closed).toBe(5)

      // A declared length over maxBytes is refused before the body is read (no chunk pulled).
      pulled = 0
      expect(yield* read({ contentLength: 17 }).pipe(Effect.flip)).toMatchObject({
        code: 'response_too_large'
      })
      expect(pulled).toBe(0)

      // A contentLength that is not a byte count fails invalid_metadata like the twin's byteLength,
      // never a silent drop to undefined.
      for (const contentLength of [-1, 2.5, Number.MAX_SAFE_INTEGER + 1]) {
        pulled = 0
        expect(yield* read({ contentLength }).pipe(Effect.flip), `${contentLength}`).toMatchObject({
          code: 'invalid_metadata'
        })
        expect(pulled).toBe(0)
      }

      // A mid-stream host error fails the body with that error, never a short success.
      const broke = yield* read({
        body: Stream.fromIterable([new Uint8Array([1, 2])]).pipe(
          Stream.concat(Stream.fail(new ConnectorFileTransferError({ code: 'transport_failed' })))
        )
      }).pipe(Effect.flip)

      expect(broke).toMatchObject({ code: 'transport_failed' })
    })
  )

  it.effect('the email stream twin answers its buffered twin, and needs the stream method', () =>
    Effect.gen(function* () {
      const h = host([])
      const i = integration('email', { incomingHost: 'mail.example.com' })
      const target = { messageId: 'm', attachmentId: 'a' }

      const both = EmailClient.of({
        listMessages: () =>
          Effect.succeed(ActionResult.failure({ code: 'unused', message: 'unused' })),
        getMessage: () =>
          Effect.succeed(ActionResult.failure({ code: 'unused', message: 'unused' })),
        createDraft: () =>
          Effect.succeed(ActionResult.failure({ code: 'unused', message: 'unused' })),
        sendMessage: () =>
          Effect.succeed(ActionResult.failure({ code: 'unused', message: 'unused' })),
        getAttachmentBytes: req =>
          Effect.succeed({
            messageId: req.messageId,
            attachmentId: req.attachmentId,
            filename: 'scan.pdf',
            contentType: 'application/pdf',
            bytes,
            byteLength: bytes.byteLength
          }),
        streamAttachmentBytes: req =>
          Effect.succeed({
            messageId: req.messageId,
            attachmentId: req.attachmentId,
            filename: 'scan.pdf',
            contentType: 'application/pdf',
            contentLength: bytes.byteLength,
            body: Stream.succeed(bytes)
          })
      })

      const buffered = yield* downloadEmailAttachment(i, target, budget).pipe(
        Effect.provideService(EmailClient, both),
        Effect.provide(h.layer)
      )

      const streamed = yield* Effect.scoped(
        streamEmailAttachment(i, target, budget).pipe(
          Effect.flatMap(opened =>
            Stream.runCollect(opened.body).pipe(
              Effect.map(collected => ({ opened, bytes: collected.flatMap(c => [...c]) }))
            )
          )
        )
      ).pipe(Effect.provideService(EmailClient, both), Effect.provide(h.layer))

      expect(streamed.bytes).toEqual([...buffered.bytes])
      expect(streamed.opened).toMatchObject({
        messageId: buffered.messageId,
        attachmentId: buffered.attachmentId,
        filename: buffered.filename,
        contentType: buffered.contentType,
        contentLength: bytes.byteLength
      })

      // Without streamAttachmentBytes the stream twin fails not_downloadable, as the buffered twin
      // does without getAttachmentBytes.
      const withoutStream = EmailClient.of({ ...both, streamAttachmentBytes: undefined })

      expect(
        yield* streamEmailAttachment(i, target, budget).pipe(
          Effect.scoped,
          Effect.provideService(EmailClient, withoutStream),
          Effect.provide(h.layer),
          Effect.flip
        )
      ).toMatchObject({ code: 'not_downloadable' })
    })
  )
})

describe('Telegram and Todoist file bytes', () => {
  it.effect('Telegram trusted hosted URL and exact size, never name/MIME/token in output', () =>
    Effect.gen(function* () {
      const h = host([
        json({
          ok: true,
          result: {
            file_id: 'id',
            file_unique_id: 'unique',
            file_path: 'documents/file_1.pdf',
            file_size: 3
          }
        }),
        response()
      ])

      const r = yield* downloadTelegramFile(
        integration('telegram'),
        { fileId: 'id' },
        { ...budget, maxBytes: 30_000_000 }
      ).pipe(Effect.provide(h.layer))

      expect(h.requests[0]?.url).toBe('https://api.telegram.org/bot123:SECRET/getFile?file_id=id')
      expect(h.requests[1]).toMatchObject({
        url: 'https://api.telegram.org/file/bot123:SECRET/documents/file_1.pdf',
        maxBytes: 20_000_000,
        headers: {},
        redirect: 'manual'
      })
      expect(r.bytes).toEqual(bytes)
      expect(JSON.stringify(r)).not.toContain('SECRET')
      expect(JSON.stringify(r)).not.toContain('file_1.pdf')
    })
  )
  it.effect('Telegram rejects traversal/local paths, size overflow and redirects', () =>
    Effect.gen(function* () {
      for (const file_path of [
        '../x',
        '/tmp/file',
        'folder/../x',
        'x?token=SECRET',
        'https://evil.example/x',
        'folder/%2e%2e/x',
        'a\\b'
      ]) {
        const h = host([json({ ok: true, result: { file_id: 'id', file_path } })])

        const result = yield* downloadTelegramFile(
          integration('telegram'),
          { fileId: 'id' },
          budget
        ).pipe(Effect.provide(h.layer), Effect.result)

        expect(result._tag).toBe('Failure')
        expect(JSON.stringify(result)).not.toContain('SECRET')
        expect(h.requests).toHaveLength(1)
      }

      for (const next of [
        response(bytes, 302, { location: 'https://evil.example/' }),
        response(new Uint8Array(17))
      ]) {
        const h = host([json({ ok: true, result: { file_id: 'id', file_path: 'file' } }), next])
        expect(
          (yield* downloadTelegramFile(integration('telegram'), { fileId: 'id' }, budget).pipe(
            Effect.provide(h.layer),
            Effect.result
          ))._tag
        ).toBe('Failure')
        expect(h.requests).toHaveLength(2)
      }
    })
  )
  it.effect('Todoist sends auth only to file host then strips on every redirect', () =>
    Effect.gen(function* () {
      const h = host([
        json({
          id: 'c',
          content: '',
          file_attachment: { file_url: 'https://files.todoist.com/x' }
        }),
        response(new Uint8Array(), 302, { location: 'https://todoist.b-cdn.net/x?signed=SECRET' }),
        response()
      ])

      const r = yield* downloadTodoistAttachment(
        integration('todoist'),
        { commentId: 'c' },
        budget
      ).pipe(Effect.provide(h.layer))

      expect(r.bytes).toEqual(bytes)
      expect(h.requests[1]?.headers.authorization).toBe('Bearer SECRET')
      expect(h.requests[2]?.headers).toEqual({})
      expect(JSON.stringify(r)).not.toContain('SECRET')

      const cdn = host([
        json({
          id: 'c',
          content: '',
          file_attachment: { file_url: 'https://d1ysz50cxb9zwl.cloudfront.net/x' }
        }),
        response()
      ])

      yield* downloadTodoistAttachment(integration('todoist'), { commentId: 'c' }, budget).pipe(
        Effect.provide(cdn.layer)
      )
      expect(cdn.requests[1]?.headers).toEqual({})
    })
  )
  it.effect('Todoist rejects unauthorized initial/redirect hosts and redirect loops', () =>
    Effect.gen(function* () {
      for (const url of [
        'http://files.todoist.com/x',
        'https://evil.example/x',
        'https://files.todoist.com:444/x'
      ]) {
        const h = host([json({ id: 'c', content: '', file_attachment: { file_url: url } })])
        expect(
          (yield* downloadTodoistAttachment(
            integration('todoist'),
            { commentId: 'c' },
            budget
          ).pipe(Effect.provide(h.layer), Effect.result))._tag
        ).toBe('Failure')
        expect(h.requests).toHaveLength(1)
      }

      const h = host([
        json({
          id: 'c',
          content: '',
          file_attachment: { file_url: 'https://files.todoist.com/x' }
        }),
        ...Array.from({ length: 6 }, () =>
          response(new Uint8Array(), 302, { location: 'https://todoist.b-cdn.net/x' })
        )
      ])

      expect(
        (yield* downloadTodoistAttachment(integration('todoist'), { commentId: 'c' }, budget).pipe(
          Effect.provide(h.layer),
          Effect.result
        ))._tag
      ).toBe('Failure')
      expect(h.requests).toHaveLength(7)
      expect(h.requests.slice(2).every(r => r.headers.authorization === undefined)).toBe(true)
    })
  )
  it.effect('Todoist invalid comment selectors fail validation before credentials or HTTP', () =>
    Effect.gen(function* () {
      const h = host([])
      let calls = 0

      for (const input of [{}, { taskId: 'task', projectId: 'project' }]) {
        const result = yield* TodoistConnector.invoke({
          integration: integration('todoist'),
          action: 'todoist.list_comments',
          input
        }).pipe(
          Effect.provideService(ConnectorHttpClient, {
            request: () => {
              calls++

              return Effect.die('Unexpected HTTP request')
            }
          }),
          Effect.provide(h.layer),
          Effect.result
        )

        expect(result._tag).toBe('Failure')

        if (Predicate.isTagged(result, 'Failure'))
          expect(result.failure.cause).toBe('validation_failed')
      }

      expect(calls).toBe(0)
      expect(h.slots).toHaveLength(0)
    })
  )
  it.effect('Todoist comment discovery paginates and omits signed URLs', () =>
    Effect.gen(function* () {
      const h = host([])
      const urls: string[] = []

      const r = yield* TodoistConnector.invoke({
        integration: integration('todoist'),
        action: 'todoist.list_comments',
        input: { taskId: 'task', cursor: 'opaque', limit: 5 }
      }).pipe(
        Effect.provideService(ConnectorHttpClient, {
          request: req => {
            urls.push(req.url)

            return Effect.succeed(
              ConnectorHttpResponse.make({
                status: 200,
                headers: {},
                body: JSON.stringify({
                  results: [
                    {
                      id: 'c',
                      content: 'text',
                      file_attachment: {
                        file_url: 'https://files.todoist.com/SECRET',
                        file_name: 'x.pdf'
                      }
                    }
                  ],
                  next_cursor: 'next'
                })
              })
            )
          }
        }),
        Effect.provide(h.layer)
      )

      expect(urls).toEqual([
        'https://api.todoist.com/api/v1/comments?task_id=task&cursor=opaque&limit=5'
      ])
      expect(r._tag).toBe('Success')
      expect(JSON.stringify(r)).toContain('next')
      expect(JSON.stringify(r)).not.toContain('SECRET')
    })
  )
  it.effect('binary port failure preserves safe code, without provider details', () =>
    Effect.gen(function* () {
      const h = host([])

      const r = yield* downloadGmailAttachment(
        integration('google'),
        { messageId: 'm', attachmentId: 'a' },
        budget
      ).pipe(
        Effect.provideService(ConnectorBinaryHttpClient, {
          request: () =>
            Effect.fail(new ConnectorBinaryHttpError({ code: 'network_policy_rejected' }))
        }),
        Effect.provide(h.layer),
        Effect.result
      )

      expect(r._tag).toBe('Failure')
      expect(JSON.stringify(r)).not.toContain('SECRET')
    })
  )
})

it.effect('Graph opaque IDs containing slash are encoded as complete path segments', () =>
  Effect.gen(function* () {
    const h = host([
      json({ id: 'a/b==', '@odata.type': '#microsoft.graph.fileAttachment' }),
      response()
    ])

    yield* downloadOutlookAttachment(
      integration('microsoft'),
      { messageId: 'm/n==', attachmentId: 'a/b==' },
      budget
    ).pipe(Effect.provide(h.layer))
    expect(h.requests[1]?.url).toBe(
      'https://graph.microsoft.com/v1.0/me/messages/m%2Fn%3D%3D/attachments/a%2Fb%3D%3D/$value'
    )
  })
)

it.effect('Todoist never follows 304 or malformed redirect byte bodies', () =>
  Effect.gen(function* () {
    const comment = json({
      id: 'c',
      content: '',
      file_attachment: { file_url: 'https://files.todoist.com/x' }
    })

    const malformed = {
      ...response(new Uint8Array(), 302, { location: 'https://todoist.b-cdn.net/x' }),
      bytes: 'SECRET'
    }

    for (const r of [
      response(new Uint8Array(), 304, { location: 'https://todoist.b-cdn.net/x' }),
      malformed
    ]) {
      // @ts-expect-error Exercise a malformed host response as well as valid 304.
      const h = host([comment, r])

      const result = yield* downloadTodoistAttachment(
        integration('todoist'),
        { commentId: 'c' },
        budget
      ).pipe(Effect.provide(h.layer), Effect.result)

      expect(result._tag).toBe('Failure')
      expect(h.requests).toHaveLength(2)
      expect(JSON.stringify(result)).not.toContain('SECRET')
    }
  })
)
