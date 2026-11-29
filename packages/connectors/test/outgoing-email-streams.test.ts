import { describe, expect, it } from '@effect/vitest'
import { Data, Effect, Layer, Predicate, Stream } from 'effect'
import {
  ConnectorBinaryWriteHttpClient,
  ConnectorHttpClient,
  ConnectorHttpResponse,
  CredentialResolver,
  OAuthCredential,
  base64MimeLinesLength,
  makeCredentialBinding,
  makeIntegration,
  streamBase64MimeLines
} from '@yolk-sdk/connectors'
import type {
  ConnectorBinaryHttpResponse,
  ConnectorBinaryUploadSessionRequest,
  ConnectorBinaryWriteHttpClientApi,
  ConnectorHttpRequest,
  ConnectorUploadBody
} from '@yolk-sdk/connectors'
import {
  GoogleConnector,
  composeGmailDraftStreamed,
  googleOAuthSlotId,
  replyGmailDraftStreamed,
  sendGmailMimeStreamed
} from '@yolk-sdk/connectors/google'
import {
  addOutlookAttachment,
  microsoftOAuthSlotId,
  outlookAttachmentUploadChunkBytes
} from '@yolk-sdk/connectors/microsoft'

// Outgoing email whose attachments a host streams (its stored files): base64 lines built a chunk
// at a time, a Gmail send or draft in one upload of known size carrying the bytes the held path
// writes, and an Outlook attachment's upload-session ranges read from the stream a range at a time.

class ReadBroke extends Data.TaggedError('ReadBroke') {}

const encoder = new TextEncoder()

const decoder = new TextDecoder()

/** `size` deterministic bytes in chunks of `chunkBytes` (generated, never whole). */
const bytesOf = (size: number, chunkBytes = 7_001) =>
  Stream.range(0, Math.max(0, Math.ceil(size / chunkBytes) - 1)).pipe(
    Stream.map(index => {
      const length = Math.min(chunkBytes, size - index * chunkBytes)
      const chunk = new Uint8Array(length)

      for (let offset = 0; offset < length; offset += 1)
        chunk[offset] = (index * chunkBytes + offset) % 253

      return chunk
    })
  )

const whole = (size: number) => {
  const bytes = new Uint8Array(size)

  for (let offset = 0; offset < size; offset += 1) bytes[offset] = offset % 253

  return bytes
}

const collectText = <E>(stream: Stream.Stream<Uint8Array, E>) =>
  stream.pipe(
    Stream.runFold(
      () => '',
      (text, chunk) => text + decoder.decode(chunk)
    )
  )

describe('base64 MIME lines', () => {
  it.effect('match the held encoding for every size and chunking, length known up front', () =>
    Effect.gen(function* () {
      for (const size of [0, 1, 2, 3, 56, 57, 58, 113, 114, 1_000, 65_537]) {
        for (const chunkBytes of [1, 2, 5, 57, 4_096]) {
          const lines = yield* collectText(streamBase64MimeLines(bytesOf(size, chunkBytes)))
          const encoded = Buffer.from(whole(size)).toString('base64')
          const expected = encoded.match(/.{1,76}/gu)?.join('\r\n') ?? ''

          expect(lines).toBe(expected)
          expect(base64MimeLinesLength(size)).toBe(expected.length)
        }
      }
    })
  )
})

const googleIntegration = makeIntegration({
  connectorId: 'google',
  credentialBindings: [makeCredentialBinding({ slotId: googleOAuthSlotId, credentialRef: 'mail' })]
})

const credentials = (scopes: ReadonlyArray<string>) =>
  Layer.succeed(CredentialResolver, {
    resolve: request =>
      Effect.succeed(
        OAuthCredential.make({
          provider: request.integration.connectorId,
          accessToken: 'secret-token',
          expiresAt: 4e12,
          scopes: [...scopes]
        })
      )
  })

type Uploaded = {
  readonly url: string
  readonly contentType: string
  readonly size: number
  readonly body: string
  readonly largestChunk: number
}

/** A write port that reads a streamed upload a chunk at a time and answers `answer`. */
const uploadPort = (answer: ConnectorBinaryHttpResponse) => {
  const uploads: Array<Uploaded> = []

  const port: ConnectorBinaryWriteHttpClientApi = {
    request: () => Effect.die('a streamed submission never sends held bytes'),
    requestStream: request =>
      request.body.stream.pipe(
        Stream.runFold(
          () => ({ body: '', largestChunk: 0 }),
          (seen, chunk) => ({
            body: seen.body + decoder.decode(chunk),
            largestChunk: Math.max(seen.largestChunk, chunk.byteLength)
          })
        ),
        Effect.map(seen => {
          uploads.push({
            url: request.url,
            contentType: request.headers['content-type'] ?? '',
            size: request.body.size,
            ...seen
          })

          return answer
        })
      )
  }

  return { uploads, layer: Layer.succeed(ConnectorBinaryWriteHttpClient, port) }
}

const jsonAnswer = (value: object, status = 200): ConnectorBinaryHttpResponse => ({
  status,
  headers: {},
  bytes: encoder.encode(JSON.stringify(value)),
  bodyComplete: true
})

/** The message part of a `multipart/related` upload body. */
const relatedMessage = (upload: Uploaded) => {
  const boundary = /boundary=([A-Za-z0-9_]+)$/u.exec(upload.contentType)?.[1] ?? ''
  const head = `\r\n--${boundary}\r\nContent-Type: message/rfc822\r\n\r\n`
  const start = upload.body.indexOf(head) + head.length

  return upload.body.slice(start, upload.body.length - `\r\n--${boundary}--`.length)
}

const sendScopes = ['https://www.googleapis.com/auth/gmail.send']

describe('a streamed Gmail send', () => {
  const mimeText = 'Subject: hi\r\nMIME-Version: 1.0\r\nContent-Type: text/plain\r\n\r\nbody'

  const mimeBody = (text: string): ConnectorUploadBody<never> => ({
    size: encoder.encode(text).byteLength,
    stream: Stream.succeed(encoder.encode(text))
  })

  it.effect('uploads the MIME once as multipart/related, the size declared, the thread named', () =>
    Effect.gen(function* () {
      const host = uploadPort(jsonAnswer({ id: 'm1', threadId: 't1' }))

      const result = yield* sendGmailMimeStreamed(googleIntegration, {
        mime: mimeBody(mimeText),
        threadId: 't1'
      }).pipe(Effect.provide(Layer.mergeAll(host.layer, credentials(sendScopes))))

      expect(result).toMatchObject({ value: { accepted: true, id: 'm1', threadId: 't1' } })
      expect(host.uploads).toHaveLength(1)

      const [upload] = host.uploads

      if (upload === undefined) return yield* Effect.die('no upload')

      expect(upload.url).toBe(
        'https://gmail.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=multipart'
      )
      expect(upload.size).toBe(encoder.encode(upload.body).byteLength)
      expect(upload.body).toContain('{"threadId":"t1"}')
      expect(relatedMessage(upload)).toBe(mimeText)
    })
  )

  it.effect('refuses past 35 MiB before reading or sending anything', () =>
    Effect.gen(function* () {
      const host = uploadPort(jsonAnswer({ id: 'm1' }))

      const error = yield* sendGmailMimeStreamed(googleIntegration, {
        mime: { size: 35 * 1024 * 1024 + 1, stream: Stream.die('never read') }
      }).pipe(Effect.provide(Layer.mergeAll(host.layer, credentials(sendScopes))), Effect.flip)

      expect(error).toMatchObject({ cause: 'validation_failed' })
      expect(host.uploads).toEqual([])
    })
  )

  it.effect('reports a definitive status as rejected and any other as unknown', () =>
    Effect.gen(function* () {
      for (const [status, code] of [
        [400, 'gmail_send_message_rejected'],
        [500, 'gmail_send_message_unknown']
      ] as const) {
        const host = uploadPort(jsonAnswer({ error: 'x' }, status))

        const result = yield* sendGmailMimeStreamed(googleIntegration, {
          mime: mimeBody(mimeText)
        }).pipe(Effect.provide(Layer.mergeAll(host.layer, credentials(sendScopes))))

        expect(result).toMatchObject({ error: { code, status } })
      }
    })
  )

  it.effect("fails with a broken body's own error", () =>
    Effect.gen(function* () {
      const host = uploadPort(jsonAnswer({ id: 'm1' }))

      const error = yield* sendGmailMimeStreamed(googleIntegration, {
        mime: {
          size: 100_000,
          stream: bytesOf(50_000).pipe(Stream.concat(Stream.fail(new ReadBroke())))
        }
      }).pipe(Effect.provide(Layer.mergeAll(host.layer, credentials(sendScopes))), Effect.flip)

      expect(error).toBeInstanceOf(ReadBroke)
      expect(host.uploads).toEqual([])
    })
  )
})

const composeScopes = ['https://www.googleapis.com/auth/gmail.compose']

/** The held draft action's upload, captured from the string port. */
const heldDraftMessage = (input: object) =>
  Effect.gen(function* () {
    const requests: Array<ConnectorHttpRequest> = []

    yield* GoogleConnector.invoke({
      integration: googleIntegration,
      action: 'gmail.draft_compose',
      input
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          credentials(composeScopes),
          Layer.succeed(ConnectorHttpClient, {
            request: request =>
              Effect.sync(() => {
                requests.push(request)

                return ConnectorHttpResponse.make({ status: 200, headers: {}, body: '{"id":"d1"}' })
              })
          })
        )
      )
    )

    const body = requests[0]?.body ?? ''
    const contentType = requests[0]?.headers?.['content-type'] ?? ''

    return relatedMessage({ url: '', contentType, size: 0, body, largestChunk: 0 })
  })

describe('a streamed Gmail draft', () => {
  const draft = { to: ['a@example.com'], subject: 'Report', body: 'See attached.' }
  const size = 300_000

  it.effect('writes the bytes the held draft writes, streamed a chunk at a time', () =>
    Effect.gen(function* () {
      const host = uploadPort(jsonAnswer({ id: 'd1' }))

      const result = yield* composeGmailDraftStreamed(googleIntegration, draft, [
        {
          filename: 'report.pdf',
          mimeType: 'application/pdf',
          body: { size, stream: bytesOf(size) }
        }
      ]).pipe(
        Effect.provide(
          Layer.mergeAll(
            host.layer,
            credentials(composeScopes),
            Layer.succeed(ConnectorHttpClient, { request: () => Effect.die('no JSON request') })
          )
        )
      )

      const held = yield* heldDraftMessage({
        ...draft,
        attachments: [
          {
            filename: 'report.pdf',
            mimeType: 'application/pdf',
            contentBase64: Buffer.from(whole(size)).toString('base64')
          }
        ]
      })

      const [upload] = host.uploads

      if (upload === undefined) return yield* Effect.die('no upload')

      expect(result).toMatchObject({ value: { id: 'd1' } })
      expect(upload.url).toBe(
        'https://gmail.googleapis.com/upload/gmail/v1/users/me/drafts?uploadType=multipart'
      )
      expect(relatedMessage(upload)).toBe(held)
      expect(upload.size).toBe(encoder.encode(upload.body).byteLength)
      expect(upload.largestChunk).toBeLessThan(20_000)
    })
  )

  it.effect('checks the attachments before any request: names, count and total', () =>
    Effect.gen(function* () {
      const host = uploadPort(jsonAnswer({ id: 'd1' }))
      const unread = Stream.die('never read')

      const attempts = [
        [{ filename: 'a/b.pdf', mimeType: 'application/pdf', body: { size: 1, stream: unread } }],
        [
          {
            filename: 'big.bin',
            mimeType: 'application/octet-stream',
            body: { size: 25 * 1024 * 1024 + 1, stream: unread }
          }
        ],
        []
      ]

      for (const attachments of attempts) {
        const error = yield* composeGmailDraftStreamed(googleIntegration, draft, attachments).pipe(
          Effect.provide(
            Layer.mergeAll(
              host.layer,
              credentials(composeScopes),
              Layer.succeed(ConnectorHttpClient, { request: () => Effect.die('no request') })
            )
          ),
          Effect.flip
        )

        expect(Predicate.isTagged(error, 'ConnectorError')).toBe(true)
      }

      expect(host.uploads).toEqual([])
    })
  )

  it.effect("a reply takes the original's envelope and thread", () =>
    Effect.gen(function* () {
      const host = uploadPort(jsonAnswer({ id: 'd2' }))

      const original = {
        id: 'm1',
        threadId: 't9',
        payload: {
          headers: [
            { name: 'From', value: 'other@example.com' },
            { name: 'Subject', value: 'Plan' },
            { name: 'Message-ID', value: '<m1@example.com>' }
          ]
        }
      }

      const json = (path: string) =>
        path.includes('/messages/')
          ? original
          : path.includes('/profile')
            ? { emailAddress: 'me@example.com' }
            : { sendAs: [{ sendAsEmail: 'me@example.com' }] }

      yield* replyGmailDraftStreamed(googleIntegration, { messageId: 'm1', body: 'Done.' }, [
        { filename: 'a.txt', mimeType: 'text/plain', body: { size: 5, stream: bytesOf(5) } }
      ]).pipe(
        Effect.provide(
          Layer.mergeAll(
            host.layer,
            credentials(['https://www.googleapis.com/auth/gmail.modify']),
            Layer.succeed(ConnectorHttpClient, {
              request: request =>
                Effect.succeed(
                  ConnectorHttpResponse.make({
                    status: 200,
                    headers: {},
                    body: JSON.stringify(json(request.url))
                  })
                )
            })
          )
        )
      )

      const [upload] = host.uploads

      if (upload === undefined) return yield* Effect.die('no upload')

      expect(upload.body).toContain('{"message":{"threadId":"t9"}}')
      expect(relatedMessage(upload)).toContain('To: other@example.com')
      expect(relatedMessage(upload)).toContain('In-Reply-To: <m1@example.com>')
    })
  )
})

const microsoftIntegration = makeIntegration({
  connectorId: 'microsoft',
  config: {},
  credentialBindings: [
    makeCredentialBinding({ slotId: microsoftOAuthSlotId, credentialRef: 'microsoft-account' })
  ]
})

const sessionUrl =
  "https://outlook.office.com/api/v2.0/Users('u')/Messages('m')/AttachmentSessions('s')?authtoken=x"

describe('a streamed Outlook attachment', () => {
  const outlook = (failMidway: boolean) => {
    const ranges: Array<{ readonly range: string; readonly bytes: number }> = []
    const cancelled: Array<string> = []
    const size = 3 * outlookAttachmentUploadChunkBytes + 12_345

    const session = (request: ConnectorBinaryUploadSessionRequest) =>
      Effect.sync((): ConnectorBinaryHttpResponse => {
        if (request.method === 'DELETE') {
          cancelled.push(request.url)

          return { status: 204, headers: {}, bytes: new Uint8Array(0), bodyComplete: true }
        }

        const range = request.headers['content-range'] ?? ''

        ranges.push({ range, bytes: request.bytes.byteLength })

        const end = Number(/-(\d+)\//u.exec(range)?.[1]) + 1

        return end === size
          ? {
              status: 201,
              headers: { location: "https://outlook.office.com/api/v2.0/Attachments('att1')" },
              bytes: new Uint8Array(0),
              bodyComplete: true
            }
          : jsonAnswer({ nextExpectedRanges: [`${end}-`] })
      })

    const layer = Layer.mergeAll(
      Layer.succeed(CredentialResolver, {
        resolve: request =>
          Effect.succeed(
            OAuthCredential.make({
              provider: request.integration.connectorId,
              accessToken: 'graph-token',
              expiresAt: 4e12,
              scopes: ['https://graph.microsoft.com/Mail.ReadWrite']
            })
          )
      }),
      Layer.succeed(ConnectorHttpClient, {
        request: () =>
          Effect.succeed(
            ConnectorHttpResponse.make({
              status: 201,
              headers: {},
              body: JSON.stringify({ uploadUrl: sessionUrl })
            })
          )
      }),
      Layer.succeed(ConnectorBinaryWriteHttpClient, {
        request: () => Effect.die('unused'),
        uploadSession: session
      })
    )

    const body: ConnectorUploadBody<ReadBroke> = {
      size,
      stream: failMidway
        ? bytesOf(size, 65_536).pipe(Stream.take(100), Stream.concat(Stream.fail(new ReadBroke())))
        : bytesOf(size, 65_536)
    }

    const run = addOutlookAttachment(
      microsoftIntegration,
      { messageId: 'm', name: 'big.bin', contentType: 'application/octet-stream', body },
      { maxBytes: 150 * 1024 * 1024, maxMetadataBytes: 4096, maxErrorBodyBytes: 256 }
    ).pipe(Effect.provide(layer))

    return { run, ranges, cancelled, size }
  }

  it.effect('sends the session ranges as the body streams, one range held at a time', () =>
    Effect.gen(function* () {
      const host = outlook(false)
      const result = yield* host.run

      expect(result).toEqual({ attachmentId: 'att1', name: 'big.bin', size: host.size })
      expect(host.ranges.map(range => range.bytes)).toEqual([
        outlookAttachmentUploadChunkBytes,
        outlookAttachmentUploadChunkBytes,
        outlookAttachmentUploadChunkBytes,
        12_345
      ])
      expect(host.ranges[0]?.range).toBe(
        `bytes 0-${outlookAttachmentUploadChunkBytes - 1}/${host.size}`
      )
      expect(host.cancelled).toEqual([])
    })
  )

  it.effect('a body that breaks midway fails with its own error and cancels the session', () =>
    Effect.gen(function* () {
      const host = outlook(true)
      const error = yield* host.run.pipe(Effect.flip)

      expect(error).toBeInstanceOf(ReadBroke)
      expect(host.cancelled).toEqual([sessionUrl])
      expect(host.ranges.every(range => range.bytes === outlookAttachmentUploadChunkBytes)).toBe(
        true
      )
    })
  )
})
