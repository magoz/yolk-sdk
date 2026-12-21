import { readFileSync } from 'node:fs'
import { describe, expect, it } from '@effect/vitest'
import { Deferred, Effect, Fiber, Layer, Predicate, Redacted, Schema, Stream } from 'effect'
import type { Scope } from 'effect'
import {
  ConnectorBinaryHttpClient,
  ConnectorBinaryHttpError,
  ConnectorBinaryHttpStreamResponse,
  ConnectorError,
  ConnectorHttpClient,
  ConnectorHttpResponse,
  CredentialResolver,
  OAuthCredential,
  connectorLinkExpiryMarginMs,
  makeCredentialBinding,
  makeIntegration,
  type ConnectorBinaryHttpClientApi,
  type ConnectorBinaryHttpRequest,
  type ConnectorHttpRequest,
  type ConnectorIntegration
} from '@yolk-sdk/connectors'
import {
  downloadDropboxFile,
  dropboxTemporaryLinkLifetimeMs,
  getDropboxTemporaryLink,
  streamDropboxFile
} from '@yolk-sdk/connectors/dropbox'
import { streamEmailAttachment } from '@yolk-sdk/connectors/email'
import {
  downloadFastmailBlob,
  downloadFastmailFile,
  streamFastmailAttachment,
  streamFastmailBlob,
  streamFastmailFile,
  fastmailScopes
} from '@yolk-sdk/connectors/fastmail'
import {
  downloadFortnoxArchiveFile,
  downloadFortnoxInboxFile,
  downloadFortnoxInvoicePreview,
  downloadFortnoxOfferPreview,
  FortnoxDocumentNumber,
  streamFortnoxArchiveFile,
  streamFortnoxInboxFile,
  streamFortnoxInvoicePreview,
  streamFortnoxOfferPreview
} from '@yolk-sdk/connectors/fortnox'
import {
  downloadGmailAttachment,
  downloadGoogleDriveFile,
  exportGoogleDriveFile,
  exportGoogleDriveText,
  streamGmailAttachment,
  streamGoogleDriveExport,
  streamGoogleDriveFile
} from '@yolk-sdk/connectors/google'
import {
  downloadOneDriveItem,
  downloadOutlookAttachment,
  getOneDriveDownloadUrl,
  oneDriveDownloadUrlLifetimeMs,
  streamOneDriveItem,
  streamOutlookAttachment
} from '@yolk-sdk/connectors/microsoft'
import { downloadNotionFile, streamNotionFile } from '@yolk-sdk/connectors/notion'
import { downloadTelegramFile, streamTelegramFile } from '@yolk-sdk/connectors/telegram'
import { downloadTodoistAttachment, streamTodoistAttachment } from '@yolk-sdk/connectors/todoist'

/**
 * Port contract suite for the streamed download helpers and the pre-authorized links (#439).
 * Every helper runs against a host that implements `ConnectorBinaryHttpClient.stream` and one
 * that does not (the `request` fallback), and must answer exactly what its buffered twin answers.
 */

const budget = { maxBytes: 16, maxMetadataBytes: 4096, maxErrorBodyBytes: 128 }

// Non-UTF-8 bytes, so no helper may decode them.
const original = new Uint8Array([0x50, 0x4b, 3, 4, 0xff, 0xfe, 0x80, 0, 0xc0])

const halves = [original.slice(0, 4), original.slice(4)]

// A generated PDF: its magic bytes, then non-UTF-8 bytes. Split inside the magic.
const pdfFile = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0xff, 0, 0xc0])

const pdfHalves = [pdfFile.slice(0, 2), pdfFile.slice(2)]

/** Slots that are not `<connector>.oauth`. */
const tokenSlots = new Map([
  ['fastmail', 'fastmail.token'],
  ['todoist', 'todoist.api_token'],
  ['telegram', 'telegram.bot_token']
])

const integration = (connectorId: string) =>
  makeIntegration({
    connectorId,
    credentialBindings: [
      makeCredentialBinding({
        slotId: tokenSlots.get(connectorId) ?? `${connectorId}.oauth`,
        credentialRef: 'ref'
      })
    ]
  })

type Answer = {
  readonly status: number
  readonly headers?: Readonly<Record<string, string>>
  /** The body as the host streams it; buffered answers concatenate the chunks. */
  readonly chunks?: ReadonlyArray<Uint8Array>
  readonly contentLength?: number
  readonly bodyComplete?: boolean
  /** Fail the streamed body with this transport error after its chunks. */
  readonly breaksWith?: ConnectorBinaryHttpError
  /** Answer `stream` with buffered bytes even for HTTP 200 (a contract violation). */
  readonly bufferedOnStream?: boolean
  /** Open the connection, signal `hung`, then never answer (for interruption). */
  readonly hangs?: boolean
}

const concat = (chunks: ReadonlyArray<Uint8Array>) => {
  const out = new Uint8Array(chunks.reduce((n, chunk) => n + chunk.byteLength, 0))
  let offset = 0

  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }

  return out
}

const isJson = Schema.is(Schema.Json)

const json = (value: Schema.Json, headers: Readonly<Record<string, string>> = {}): Answer => {
  if (!isJson(value)) throw new TypeError('JSON fixture requires a finite JSON value')

  return { status: 200, headers, chunks: [new TextEncoder().encode(JSON.stringify(value))] }
}

type Mode = 'stream' | 'request'

/**
 * A scripted binary port. Metadata requests always go through `request`; in `stream` mode the
 * helpers open content through `stream`, whose scope finalizer is counted. The host enforces NO
 * limits of its own, so every limit a test sees comes from the SDK.
 */
const scriptedHost = (answers: ReadonlyArray<Answer>, mode: Mode) => {
  const requests: Array<ConnectorBinaryHttpRequest & { readonly via: Mode }> = []
  const state = { opened: 0, closed: 0, pulled: 0, bodyEnded: 0 }
  const hung = Deferred.makeUnsafe<void>()

  const next = (request: ConnectorBinaryHttpRequest, via: Mode) => {
    const answer = answers[requests.length]
    requests.push({ ...request, via })

    return answer
  }

  const api: ConnectorBinaryHttpClientApi = {
    request: request => {
      const answer = next(request, 'request')

      if (answer === undefined)
        return Effect.fail(new ConnectorBinaryHttpError({ code: 'transport_failed' }))

      return Effect.succeed({
        status: answer.status,
        headers: answer.headers ?? {},
        bytes: concat(answer.chunks ?? []),
        bodyComplete: answer.bodyComplete ?? true
      })
    }
  }

  const stream: NonNullable<ConnectorBinaryHttpClientApi['stream']> = request =>
    Effect.gen(function* () {
      const answer = next(request, 'stream')

      if (answer === undefined)
        return yield* new ConnectorBinaryHttpError({ code: 'transport_failed' })

      state.opened++
      yield* Effect.addFinalizer(() => Effect.sync(() => state.closed++))

      if (answer.hangs === true) {
        yield* Deferred.succeed(hung, undefined)

        return yield* Effect.never
      }

      const headers = answer.headers ?? {}

      if (answer.status !== 200 || answer.bufferedOnStream === true)
        return ConnectorBinaryHttpStreamResponse.Bytes({
          status: answer.status,
          headers,
          bytes: concat(answer.chunks ?? []),
          bodyComplete: answer.bodyComplete ?? true
        })

      const body = Stream.fromIterable(answer.chunks ?? []).pipe(
        Stream.tap(() => Effect.sync(() => state.pulled++)),
        Stream.concat(
          answer.breaksWith === undefined ? Stream.empty : Stream.fail(answer.breaksWith)
        ),
        Stream.ensuring(Effect.sync(() => state.bodyEnded++))
      )

      return ConnectorBinaryHttpStreamResponse.Stream({
        status: 200,
        headers,
        contentLength: answer.contentLength,
        body
      })
    })

  const layer = Layer.mergeAll(
    Layer.succeed(CredentialResolver, {
      resolve: req =>
        Effect.succeed(
          OAuthCredential.make({
            provider: req.integration.connectorId,
            // A Telegram bot token's shape (`<bot id>:<secret>`), a bearer token's elsewhere.
            accessToken:
              req.integration.connectorId === 'telegram'
                ? '12345:FAKE-SECRET'
                : 'FAKE-BEARER-SECRET',
            expiresAt: 4e12
          })
        )
    }),
    Layer.succeed(ConnectorBinaryHttpClient, mode === 'stream' ? { ...api, stream } : api)
  )

  return { layer, requests, state, hung }
}

/** Open a helper's stream, read it to its end inside one scope, and answer bytes and result. */
const readAll = <A extends { readonly body: Stream.Stream<Uint8Array, E> }, E, R>(
  opened: Effect.Effect<A, E, R>
): Effect.Effect<{ readonly result: A; readonly bytes: Uint8Array }, E, Exclude<R, Scope.Scope>> =>
  Effect.scoped(
    opened.pipe(
      Effect.flatMap(result =>
        Stream.runCollect(result.body).pipe(
          Effect.map(chunks => ({ result, bytes: concat(chunks) }))
        )
      )
    )
  )

const dropboxFile = {
  '.tag': 'file',
  id: 'id:AbCdEf123',
  name: 'Källa – résumé.xlsx',
  path_lower: '/reports/källa – résumé.xlsx',
  path_display: '/Reports/Källa – résumé.xlsx',
  client_modified: '2025-01-01T00:00:00Z',
  server_modified: '2025-02-01T00:00:00Z',
  rev: '0123456789abc',
  size: original.byteLength,
  is_downloadable: true,
  content_hash: 'hash'
}

const dropboxContent = (
  chunks: ReadonlyArray<Uint8Array> = halves,
  metadata: Schema.Json = dropboxFile,
  extra: Partial<Answer> = {}
): Answer => ({
  status: 200,
  headers: { 'Dropbox-API-Result': JSON.stringify(metadata) },
  chunks,
  ...extra
})

const oneDriveFile = {
  id: 'item-1',
  name: 'source.xlsx',
  size: original.byteLength,
  file: { mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  parentReference: { driveId: 'drive-1' },
  eTag: '"version-1"'
}

const driveBlob = {
  id: 'file',
  name: 'report.pdf',
  mimeType: 'application/pdf',
  size: String(original.byteLength),
  capabilities: { canDownload: true }
}

const driveDoc = { ...driveBlob, mimeType: 'application/vnd.google-apps.document', size: '0' }

const todoistComment = {
  id: 'c',
  content: '',
  file_attachment: {
    file_url: 'https://files.todoist.com/x',
    file_name: 'scan.pdf',
    file_type: 'application/pdf'
  }
}

const outlookAttachment = {
  id: 'attachment-1',
  '@odata.type': '#microsoft.graph.fileAttachment',
  name: 'scan.pdf',
  contentType: 'application/pdf',
  size: 400,
  isInline: false
}

const notionFile = { type: 'file' as const, file: { url: 'https://files.notion.so/scan.pdf' } }

const notionPolicy = { allowHostedUrl: (url: URL) => url.hostname === 'files.notion.so' }

const telegramFile = {
  ok: true,
  result: { file_id: 'file-1', file_size: original.byteLength, file_path: 'documents/file_1.bin' }
}

type HelperCase = {
  readonly name: string
  /** The exported streamed helper the case runs. */
  readonly helper: unknown
  readonly answers: ReadonlyArray<Answer>
  readonly buffered: Effect.Effect<
    { readonly bytes: Uint8Array; readonly source: unknown },
    { readonly code: string },
    ConnectorBinaryHttpClient | CredentialResolver
  >
  readonly streamed: Effect.Effect<
    {
      readonly body: Stream.Stream<Uint8Array, { readonly code: string }>
      readonly contentLength: number | undefined
      readonly source: unknown
    },
    { readonly code: string },
    ConnectorBinaryHttpClient | CredentialResolver | Scope.Scope
  >
  readonly contentLength: number | undefined
  /** The bytes both helpers answer; `original` when omitted. */
  readonly file?: Uint8Array
}

const fortnoxPreviewInput = { documentNumber: FortnoxDocumentNumber.make('1001') }

const fastmailFiles = makeIntegration({
  connectorId: 'fastmail',
  credentialBindings: [makeCredentialBinding({ slotId: 'fastmail.files', credentialRef: 'files' })]
})

const blobInput = { accountId: 'user', blobId: 'blob' }

const oneDriveAnswers = [
  json(oneDriveFile),
  { status: 302, headers: { Location: 'https://cdn.sharepoint-df.com/x?tempauth=SECRET' } },
  { status: 200, chunks: halves }
]

const helperCases: ReadonlyArray<HelperCase> = [
  {
    name: 'Fastmail blob',
    helper: streamFastmailBlob,
    answers: [
      json({
        accounts: { user: { accountCapabilities: { [fastmailScopes.mail]: {} } } },
        downloadUrl:
          'https://www.fastmailusercontent.com/jmap/download/{accountId}/{blobId}/{name}?type={type}',
        uploadUrl: 'https://api.fastmail.com/jmap/upload/{accountId}/'
      }),
      { status: 200, chunks: halves }
    ],
    buffered: downloadFastmailBlob(integration('fastmail'), blobInput, budget),
    streamed: streamFastmailBlob(integration('fastmail'), blobInput, budget),
    contentLength: undefined
  },
  {
    name: 'Fastmail WebDAV',
    helper: streamFastmailFile,
    answers: [{ status: 200, chunks: halves }],
    buffered: downloadFastmailFile(fastmailFiles, { path: '/user/files/test' }, budget),
    streamed: streamFastmailFile(fastmailFiles, { path: '/user/files/test' }, budget),
    contentLength: undefined
  },
  {
    name: 'Dropbox',
    helper: streamDropboxFile,
    answers: [dropboxContent()],
    buffered: downloadDropboxFile(integration('dropbox'), { path: dropboxFile.id }, budget),
    streamed: streamDropboxFile(integration('dropbox'), { path: dropboxFile.id }, budget),
    contentLength: original.byteLength
  },
  {
    name: 'OneDrive (through one unauthenticated redirect)',
    helper: streamOneDriveItem,
    answers: oneDriveAnswers,
    buffered: downloadOneDriveItem(integration('microsoft'), { itemId: oneDriveFile.id }, budget),
    streamed: streamOneDriveItem(integration('microsoft'), { itemId: oneDriveFile.id }, budget),
    // Graph's metadata size is not a byte snapshot: only a declared length binds the body.
    contentLength: undefined
  },
  {
    name: 'Google Drive blob',
    helper: streamGoogleDriveFile,
    answers: [json(driveBlob), { status: 200, chunks: halves }],
    buffered: downloadGoogleDriveFile(integration('google'), { fileId: 'file' }, budget),
    streamed: streamGoogleDriveFile(integration('google'), { fileId: 'file' }, budget),
    contentLength: original.byteLength
  },
  {
    name: 'Google Drive export',
    helper: streamGoogleDriveExport,
    answers: [json(driveDoc), { status: 200, chunks: halves }],
    buffered: exportGoogleDriveFile(
      integration('google'),
      { fileId: 'file', mimeType: 'application/pdf' },
      budget
    ),
    streamed: streamGoogleDriveExport(
      integration('google'),
      { fileId: 'file', mimeType: 'application/pdf' },
      budget
    ),
    contentLength: undefined
  },
  {
    name: 'Todoist attachment',
    helper: streamTodoistAttachment,
    answers: [json(todoistComment), { status: 200, chunks: halves }],
    buffered: downloadTodoistAttachment(integration('todoist'), { commentId: 'c' }, budget),
    streamed: streamTodoistAttachment(integration('todoist'), { commentId: 'c' }, budget),
    contentLength: undefined
  },
  {
    name: 'Outlook attachment (raw bytes, never contentBytes)',
    helper: streamOutlookAttachment,
    answers: [json(outlookAttachment), { status: 200, chunks: halves }],
    buffered: downloadOutlookAttachment(
      integration('microsoft'),
      { messageId: 'message-1', attachmentId: outlookAttachment.id },
      budget
    ),
    streamed: streamOutlookAttachment(
      integration('microsoft'),
      { messageId: 'message-1', attachmentId: outlookAttachment.id },
      budget
    ),
    // Graph's size counts metadata too: only a declared length binds the body.
    contentLength: undefined
  },
  {
    name: 'Notion hosted file',
    helper: streamNotionFile,
    answers: [{ status: 200, chunks: halves }],
    buffered: downloadNotionFile(integration('notion'), notionFile, budget, notionPolicy).pipe(
      Effect.map(file => ({ ...file, source: undefined }))
    ),
    streamed: streamNotionFile(integration('notion'), notionFile, budget, notionPolicy).pipe(
      Effect.map(file => ({ ...file, source: undefined }))
    ),
    contentLength: undefined
  },
  {
    name: 'Telegram hosted file',
    helper: streamTelegramFile,
    answers: [json(telegramFile), { status: 200, chunks: halves }],
    buffered: downloadTelegramFile(integration('telegram'), { fileId: 'file-1' }, budget),
    streamed: streamTelegramFile(integration('telegram'), { fileId: 'file-1' }, budget),
    contentLength: original.byteLength
  },
  {
    name: 'Fortnox archive file',
    helper: streamFortnoxArchiveFile,
    answers: [{ status: 200, chunks: halves }],
    buffered: downloadFortnoxArchiveFile(integration('fortnox'), { fileId: 'file-1' }, budget),
    streamed: streamFortnoxArchiveFile(integration('fortnox'), { fileId: 'file-1' }, budget),
    contentLength: undefined
  },
  {
    name: 'Fortnox invoice preview (PDF magic checked as it streams)',
    helper: streamFortnoxInvoicePreview,
    answers: [{ status: 200, chunks: pdfHalves }],
    buffered: downloadFortnoxInvoicePreview(integration('fortnox'), fortnoxPreviewInput, budget),
    streamed: streamFortnoxInvoicePreview(integration('fortnox'), fortnoxPreviewInput, budget),
    contentLength: undefined,
    file: pdfFile
  },
  {
    name: 'Fortnox offer preview (PDF magic checked as it streams)',
    helper: streamFortnoxOfferPreview,
    answers: [{ status: 200, chunks: pdfHalves }],
    buffered: downloadFortnoxOfferPreview(integration('fortnox'), fortnoxPreviewInput, budget),
    streamed: streamFortnoxOfferPreview(integration('fortnox'), fortnoxPreviewInput, budget),
    contentLength: undefined,
    file: pdfFile
  },
  {
    name: 'Fortnox inbox file',
    helper: streamFortnoxInboxFile,
    answers: [{ status: 200, chunks: halves }],
    buffered: downloadFortnoxInboxFile(integration('fortnox'), { fileId: 'file-1' }, budget),
    streamed: streamFortnoxInboxFile(integration('fortnox'), { fileId: 'file-1' }, budget),
    contentLength: undefined
  }
]

describe('streamed downloads answer what their buffered twins answer', () => {
  for (const helper of helperCases) {
    for (const mode of ['stream', 'request'] as const) {
      it.effect(`${helper.name} over a host ${mode === 'stream' ? 'with' : 'without'} stream`, () =>
        Effect.gen(function* () {
          const bufferedHost = scriptedHost(helper.answers, 'request')
          const buffered = yield* helper.buffered.pipe(Effect.provide(bufferedHost.layer))

          const streamedHost = scriptedHost(helper.answers, mode)

          const { result, bytes } = yield* readAll(helper.streamed).pipe(
            Effect.provide(streamedHost.layer)
          )

          const file = helper.file ?? original

          expect(Array.from(bytes)).toEqual(Array.from(file))
          expect(Array.from(buffered.bytes)).toEqual(Array.from(file))
          expect(result.source).toEqual(buffered.source)

          // The fallback knows the whole length; a streaming host declared none here.
          expect(result.contentLength).toBe(
            mode === 'request' ? file.byteLength : helper.contentLength
          )

          // Same requests, in order; only the content request moves to `stream`.
          expect(streamedHost.requests.map(({ via: _via, ...request }) => request)).toEqual(
            bufferedHost.requests.map(({ via: _via, ...request }) => request)
          )
          expect(streamedHost.requests.at(-1)?.via).toBe(mode)
          expect(streamedHost.state.closed).toBe(streamedHost.state.opened)
          expect(JSON.stringify(result)).not.toContain('SECRET')
        })
      )
    }
  }
})

const subpathOf = /^\.\/([a-z0-9-]+)$/u

describe('the streamed downloads contract suite', () => {
  it.effect('runs every exported stream helper against its buffered twin', () =>
    Effect.gen(function* () {
      const manifest = yield* Schema.decodeUnknownEffect(
        Schema.fromJsonString(Schema.Struct({ exports: Schema.Record(Schema.String, Schema.Json) }))
      )(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))

      const subpaths = Object.keys(manifest.exports).flatMap(key => {
        const match = subpathOf.exec(key)

        return match?.[1] === undefined ? [] : [match[1]]
      })

      // Gmail's twin runs in its own suite below: its answer is JSON, not the file. The email
      // helper streams through the host's `EmailClient`, not HTTP: its suite is
      // `attachment-bytes.test.ts`. The Fastmail attachment helper reads its message over the
      // string port: its suite is `fastmail-sending.test.ts`.
      const covered = new Set([
        ...helperCases.map(helper => helper.helper),
        streamGmailAttachment,
        streamEmailAttachment,
        streamFastmailAttachment
      ])

      const uncovered: Array<string> = []

      for (const subpath of subpaths) {
        const exported = yield* Effect.promise(
          (): Promise<object> => import(`@yolk-sdk/connectors/${subpath}`)
        )

        for (const [name, value] of Object.entries(exported))
          if (/^stream[A-Z]/u.test(name) && Predicate.isFunction(value) && !covered.has(value))
            uncovered.push(`${subpath}: ${name}`)
      }

      expect(subpaths).toContain('fortnox')
      expect(uncovered).toEqual([])
    })
  )
})

const dropboxStream = (answers: ReadonlyArray<Answer>, limits = budget) => {
  const host = scriptedHost(answers, 'stream')

  return {
    host,
    run: readAll(streamDropboxFile(integration('dropbox'), { path: dropboxFile.id }, limits)).pipe(
      Effect.provide(host.layer)
    )
  }
}

const todoistStream = (content: Answer, mode: Mode = 'stream') => {
  const host = scriptedHost([json(todoistComment), content], mode)

  return {
    host,
    run: readAll(streamTodoistAttachment(integration('todoist'), { commentId: 'c' }, budget)).pipe(
      Effect.provide(host.layer)
    )
  }
}

describe('ConnectorBinaryHttpClient.stream guarantees, rechecked by the SDK', () => {
  it.effect('fails a body past maxBytes with response_too_large, never a shorter success', () =>
    Effect.gen(function* () {
      // No provider size and no declared length: only the streamed count can catch it.
      const { host, run } = todoistStream({ status: 200, chunks: [original, original, original] })
      const error = yield* run.pipe(Effect.flip)

      expect(error).toMatchObject({
        _tag: 'ConnectorFileTransferError',
        code: 'response_too_large'
      })
      expect(host.state.pulled).toBe(2)
      expect(host.state.closed).toBe(1)

      const dropbox = dropboxStream([
        dropboxContent([original, original], { ...dropboxFile, size: 15 })
      ])

      expect(yield* dropbox.run.pipe(Effect.flip)).toMatchObject({
        _tag: 'DropboxDownloadError',
        code: 'response_too_large'
      })
    })
  )

  it.effect('refuses a declared length or provider size over maxBytes before reading', () =>
    Effect.gen(function* () {
      const declared = todoistStream({ status: 200, chunks: [original], contentLength: 17 })
      expect(yield* declared.run.pipe(Effect.flip)).toMatchObject({ code: 'response_too_large' })
      expect(declared.host.state.pulled).toBe(0)

      const sized = dropboxStream([dropboxContent([original], { ...dropboxFile, size: 17 })])
      expect(yield* sized.run.pipe(Effect.flip)).toMatchObject({ code: 'response_too_large' })
      expect(sized.host.state.pulled).toBe(0)
      expect(sized.host.state.closed).toBe(1)
    })
  )

  it.effect('fails a body that ends short of, or runs past, the size it must have', () =>
    Effect.gen(function* () {
      const short = dropboxStream([dropboxContent([original.slice(0, 5)])])
      expect(yield* short.run.pipe(Effect.flip)).toMatchObject({ code: 'partial_content' })

      const long = dropboxStream([dropboxContent([original, original.slice(0, 3)])])
      expect(yield* long.run.pipe(Effect.flip)).toMatchObject({ code: 'partial_content' })

      const declaredShort = todoistStream({
        status: 200,
        chunks: [original.slice(0, 5)],
        contentLength: original.byteLength
      })

      expect(yield* declaredShort.run.pipe(Effect.flip)).toMatchObject({
        code: 'partial_content'
      })

      // A declared length that disagrees with the provider's size fails before reading.
      const disagreeing = dropboxStream([
        dropboxContent([original], dropboxFile, { contentLength: 8 })
      ])

      expect(yield* disagreeing.run.pipe(Effect.flip)).toMatchObject({ code: 'partial_content' })
      expect(disagreeing.host.state.pulled).toBe(0)
    })
  )

  it.effect('refuses a ranged 200 and incomplete fallback bodies as partial_content', () =>
    Effect.gen(function* () {
      const ranged = dropboxStream([
        dropboxContent(halves, dropboxFile, {
          headers: {
            'Dropbox-API-Result': JSON.stringify(dropboxFile),
            'CoNtEnT-RaNgE': 'bytes 0-8/100'
          }
        })
      ])

      expect(yield* ranged.run.pipe(Effect.flip)).toMatchObject({ code: 'partial_content' })

      const incomplete = todoistStream(
        { status: 200, chunks: halves, bodyComplete: false },
        'request'
      )

      expect(yield* incomplete.run.pipe(Effect.flip)).toMatchObject({ code: 'partial_content' })

      const oversize = todoistStream({ status: 200, chunks: [original, original] }, 'request')
      expect(yield* oversize.run.pipe(Effect.flip)).toMatchObject({ code: 'response_too_large' })
    })
  )

  it.effect('keeps non-200 answers bounded and classified exactly as the buffered helpers do', () =>
    Effect.gen(function* () {
      const summary = (s: string) =>
        new TextEncoder().encode(JSON.stringify({ error_summary: s, secret: 'RAW-SECRET' }))

      for (const [answer, code] of [
        [{ status: 409, chunks: [summary('path/not_found/..')] }, 'not_found'],
        [{ status: 409, chunks: [summary('unsupported_file/...')] }, 'not_downloadable'],
        [{ status: 401, chunks: [] }, 'unauthorized'],
        [{ status: 429, chunks: [] }, 'rate_limited'],
        [{ status: 403, chunks: [new Uint8Array(129)] }, 'response_too_large']
      ] as const) {
        const { run } = dropboxStream([answer])
        const error = yield* run.pipe(Effect.flip)
        expect(error).toMatchObject({ code })
        expect(JSON.stringify(error)).not.toContain('SECRET')

        const buffered = yield* downloadDropboxFile(
          integration('dropbox'),
          { path: dropboxFile.id },
          budget
        ).pipe(Effect.provide(scriptedHost([answer], 'request').layer), Effect.flip)

        expect(buffered.code).toBe(code)
      }

      for (const [answer, code, status] of [
        [{ status: 404, chunks: [] }, 'not_found', 404],
        [{ status: 500, chunks: [] }, 'upstream_failed', 500]
      ] as const) {
        const { run } = todoistStream(answer)
        expect(yield* run.pipe(Effect.flip)).toMatchObject({ code, status })
      }
    })
  )

  it.effect('never follows a redirect it must not follow, and strips headers when it may', () =>
    Effect.gen(function* () {
      const location = { Location: 'https://content.dropboxapi.com/x?sig=SIGNED-SECRET' }
      const dropbox = dropboxStream([{ status: 302, headers: location }])
      const error = yield* dropbox.run.pipe(Effect.flip)
      expect(error).toMatchObject({ code: 'unexpected_redirect' })
      expect(dropbox.host.requests).toHaveLength(1)
      expect(JSON.stringify(error)).not.toContain('SECRET')

      const host = scriptedHost(oneDriveAnswers, 'stream')

      yield* readAll(
        streamOneDriveItem(integration('microsoft'), { itemId: oneDriveFile.id }, budget)
      ).pipe(Effect.provide(host.layer))

      expect(host.requests.map(r => [r.via, r.headers.authorization])).toEqual([
        ['request', 'Bearer FAKE-BEARER-SECRET'],
        ['stream', 'Bearer FAKE-BEARER-SECRET'],
        ['stream', undefined]
      ])
      expect(host.requests[2]?.headers).toEqual({})
      expect(host.requests.every(r => r.redirect === 'manual' && r.credentials === 'omit')).toBe(
        true
      )
    })
  )

  it.effect('closes the host I/O when the scope closes, read, unread or failed', () =>
    Effect.gen(function* () {
      const unread = scriptedHost([dropboxContent()], 'stream')

      yield* Effect.scoped(
        streamDropboxFile(integration('dropbox'), { path: dropboxFile.id }, budget).pipe(
          Effect.tap(() => Effect.sync(() => expect(unread.state.closed).toBe(0)))
        )
      ).pipe(Effect.provide(unread.layer))

      expect(unread.state).toEqual({ opened: 1, closed: 1, pulled: 0, bodyEnded: 0 })

      const failed = dropboxStream([dropboxContent([original.slice(0, 5)])])
      yield* failed.run.pipe(Effect.flip)
      expect(failed.host.state.closed).toBe(1)
    })
  )

  it.effect('maps a broken body and host contract violations to transport_failed', () =>
    Effect.gen(function* () {
      const broken = Object.assign(new ConnectorBinaryHttpError({ code: 'transport_failed' }), {
        underlying: { url: 'https://files.todoist.com/x?sig=SECRET' }
      })

      const breaking = todoistStream({ status: 200, chunks: [original], breaksWith: broken })
      const error = yield* breaking.run.pipe(Effect.flip)
      expect(error).toMatchObject({ code: 'transport_failed' })
      expect(JSON.stringify(error)).not.toContain('SECRET')

      for (const answer of [
        { status: 200, chunks: [original], bufferedOnStream: true },
        { status: 200, chunks: [original], contentLength: -1 },
        { status: 200, chunks: [original], contentLength: 1.5 }
      ]) {
        const { run } = todoistStream(answer)
        expect(yield* run.pipe(Effect.flip)).toMatchObject({ code: 'transport_failed' })
      }
    })
  )

  it.effect('runs every check before the body opens', () =>
    Effect.gen(function* () {
      const host = scriptedHost(
        [json({ ...driveBlob, capabilities: { canDownload: false } })],
        'stream'
      )

      const error = yield* readAll(
        streamGoogleDriveFile(integration('google'), { fileId: 'file' }, budget)
      ).pipe(Effect.provide(host.layer), Effect.flip)

      expect(error).toMatchObject({ code: 'not_downloadable' })
      expect(host.requests.map(r => r.via)).toEqual(['request'])
      expect(host.state.opened).toBe(0)

      const wrongId = dropboxStream([dropboxContent(halves, { ...dropboxFile, id: 'id:other' })])
      expect(yield* wrongId.run.pipe(Effect.flip)).toMatchObject({ code: 'invalid_metadata' })
      expect(wrongId.host.state.pulled).toBe(0)

      const invalid = scriptedHost([], 'stream')

      expect(
        yield* readAll(
          streamDropboxFile(integration('dropbox'), { path: 'relative' }, budget)
        ).pipe(Effect.provide(invalid.layer), Effect.flip)
      ).toMatchObject({ code: 'invalid_input' })
      expect(invalid.requests).toHaveLength(0)
    })
  )
})

describe('encoded lengths, per-hop scopes, early stops and revisions', () => {
  it.effect(
    'ignores a declared length of an encoded body (fetch keeps the compressed length)',
    () =>
      Effect.gen(function* () {
        // The host decompressed the body but passed on the compressed Content-Length.
        const { run } = todoistStream({
          status: 200,
          headers: { 'Content-Encoding': 'gzip', 'content-length': '4' },
          chunks: halves,
          contentLength: 4
        })

        const { result, bytes } = yield* run
        expect(Array.from(bytes)).toEqual(Array.from(original))
        expect(result.contentLength).toBeUndefined()

        const identity = todoistStream({
          status: 200,
          headers: { 'content-encoding': 'identity' },
          chunks: [original.slice(0, 5)],
          contentLength: original.byteLength
        })

        expect(yield* identity.run.pipe(Effect.flip)).toMatchObject({ code: 'partial_content' })
      })
  )

  it.effect('streams OneDrive bodies whose length differs from Graph metadata, as buffered', () =>
    Effect.gen(function* () {
      const answers: ReadonlyArray<Answer> = [
        json({ ...oneDriveFile, size: 5 }),
        { status: 200, chunks: halves }
      ]

      for (const mode of ['stream', 'request'] as const) {
        const { result, bytes } = yield* readAll(
          streamOneDriveItem(integration('microsoft'), { itemId: oneDriveFile.id }, budget)
        ).pipe(Effect.provide(scriptedHost(answers, mode).layer))

        expect(Array.from(bytes)).toEqual(Array.from(original))
        expect(result.source.size).toBe(5)
      }

      const buffered = yield* downloadOneDriveItem(
        integration('microsoft'),
        { itemId: oneDriveFile.id },
        budget
      ).pipe(Effect.provide(scriptedHost(answers, 'request').layer))

      expect(buffered.byteLength).toBe(original.byteLength)

      // The metadata precheck against maxBytes stays.
      const oversize = scriptedHost([json({ ...oneDriveFile, size: 17 })], 'stream')

      expect(
        yield* readAll(
          streamOneDriveItem(integration('microsoft'), { itemId: oneDriveFile.id }, budget)
        ).pipe(Effect.provide(oversize.layer), Effect.flip)
      ).toMatchObject({ code: 'response_too_large' })
      expect(oversize.state.opened).toBe(0)
    })
  )

  it.effect('closes each redirect hop at once, before the body is read', () =>
    Effect.gen(function* () {
      const oneDrive = scriptedHost(oneDriveAnswers, 'stream')

      yield* Effect.scoped(
        streamOneDriveItem(integration('microsoft'), { itemId: oneDriveFile.id }, budget).pipe(
          Effect.tap(() =>
            Effect.sync(() =>
              expect([oneDrive.state.opened, oneDrive.state.closed]).toEqual([2, 1])
            )
          )
        )
      ).pipe(Effect.provide(oneDrive.layer))

      expect(oneDrive.state.closed).toBe(2)

      const todoist = scriptedHost(
        [
          json(todoistComment),
          { status: 302, headers: { location: 'https://todoist.b-cdn.net/x?signed=SECRET' } },
          { status: 200, chunks: halves }
        ],
        'stream'
      )

      yield* Effect.scoped(
        streamTodoistAttachment(integration('todoist'), { commentId: 'c' }, budget).pipe(
          Effect.tap(() =>
            Effect.sync(() => expect([todoist.state.opened, todoist.state.closed]).toEqual([2, 1]))
          )
        )
      ).pipe(Effect.provide(todoist.layer))

      expect(todoist.state.closed).toBe(2)
    })
  )

  it.effect('closes every hop when interrupted while the second hop opens', () =>
    Effect.gen(function* () {
      const host = scriptedHost(
        [
          json(oneDriveFile),
          { status: 302, headers: { Location: 'https://cdn.sharepoint-df.com/x?tempauth=SECRET' } },
          { status: 200, hangs: true }
        ],
        'stream'
      )

      const fiber = yield* Effect.scoped(
        streamOneDriveItem(integration('microsoft'), { itemId: oneDriveFile.id }, budget)
      ).pipe(Effect.provide(host.layer), Effect.forkChild)

      yield* Deferred.await(host.hung)
      expect(host.state).toMatchObject({ opened: 2, closed: 1 })

      yield* Fiber.interrupt(fiber)

      expect(host.state.closed).toBe(host.state.opened)
      expect(host.requests).toHaveLength(3)
    })
  )

  it.effect('omits an odd Drive revision instead of failing the download', () =>
    Effect.gen(function* () {
      for (const odd of [
        { version: 42, headRevisionId: '' },
        { version: '', headRevisionId: ['rev'] },
        { version: null, headRevisionId: 'bad\u0000rev' }
      ]) {
        const answers: ReadonlyArray<Answer> = [
          json({ ...driveBlob, ...odd }),
          { status: 200, chunks: halves }
        ]

        const buffered = yield* downloadGoogleDriveFile(
          integration('google'),
          { fileId: 'file' },
          budget
        ).pipe(Effect.provide(scriptedHost(answers, 'request').layer))

        const { result, bytes } = yield* readAll(
          streamGoogleDriveFile(integration('google'), { fileId: 'file' }, budget)
        ).pipe(Effect.provide(scriptedHost(answers, 'stream').layer))

        for (const source of [buffered.source, result.source]) {
          expect(source.version).toBeUndefined()
          expect(source.headRevisionId).toBeUndefined()
          expect(Object.keys(source)).not.toContain('version')
        }

        expect(Array.from(buffered.bytes)).toEqual(Array.from(original))
        expect(Array.from(bytes)).toEqual(Array.from(original))
      }
    })
  )

  it.effect('closes the connection at once when a check fails before the body is read', () =>
    Effect.gen(function* () {
      for (const answer of [
        dropboxContent(halves, { ...dropboxFile, id: 'id:other' }),
        dropboxContent([original], { ...dropboxFile, size: 17 }),
        { status: 409, chunks: [new TextEncoder().encode('{"error_summary":"path/not_found/"}')] }
      ]) {
        const host = scriptedHost([answer], 'stream')

        yield* Effect.scoped(
          streamDropboxFile(integration('dropbox'), { path: dropboxFile.id }, budget).pipe(
            Effect.flip,
            Effect.tap(() =>
              Effect.sync(() => expect(host.state).toMatchObject({ opened: 1, closed: 1 }))
            )
          )
        ).pipe(Effect.provide(host.layer))
      }
    })
  )

  it.effect('ends the host body when the consumer stops partway', () =>
    Effect.gen(function* () {
      const host = scriptedHost(
        [json(todoistComment), { status: 200, chunks: [...halves, original] }],
        'stream'
      )

      const taken = yield* Effect.scoped(
        streamTodoistAttachment(integration('todoist'), { commentId: 'c' }, budget).pipe(
          Effect.flatMap(file => Stream.runCollect(Stream.take(file.body, 1))),
          Effect.tap(() => Effect.sync(() => expect(host.state.bodyEnded).toBe(1)))
        )
      ).pipe(Effect.provide(host.layer))

      expect(taken.map(chunk => Array.from(chunk))).toEqual([Array.from(halves[0] ?? [])])
      expect(host.state.pulled).toBe(1)
      expect(host.state.closed).toBe(1)
    })
  )

  it.effect('caps a Drive export at 10 MB with a real oversize body', () =>
    Effect.gen(function* () {
      const exportBudget = { ...budget, maxBytes: 20_000_000 }
      const oversize = new Uint8Array(10_000_001)
      const input = { fileId: 'file', mimeType: 'application/pdf' }

      for (const mode of ['stream', 'request'] as const) {
        const host = scriptedHost([json(driveDoc), { status: 200, chunks: [oversize] }], mode)

        const error = yield* readAll(
          streamGoogleDriveExport(integration('google'), input, exportBudget)
        ).pipe(Effect.provide(host.layer), Effect.flip)

        expect(error).toMatchObject({ code: 'response_too_large' })
        expect(host.requests[1]?.maxBytes).toBe(10_000_000)
      }

      const buffered = yield* exportGoogleDriveFile(
        integration('google'),
        input,
        exportBudget
      ).pipe(
        Effect.provide(
          scriptedHost([json(driveDoc), { status: 200, chunks: [oversize] }], 'request').layer
        ),
        Effect.flip
      )

      expect(buffered).toMatchObject({ code: 'response_too_large' })
    })
  )

  it.effect('answers the provider revision in streamed and link results for reuse caches', () =>
    Effect.gen(function* () {
      const driveHost = scriptedHost(
        [
          json({ ...driveBlob, version: '42', headRevisionId: 'rev-head-1' }),
          { status: 200, chunks: halves }
        ],
        'stream'
      )

      const { result } = yield* readAll(
        streamGoogleDriveFile(integration('google'), { fileId: 'file' }, budget)
      ).pipe(Effect.provide(driveHost.layer))

      expect(result.source).toMatchObject({ version: '42', headRevisionId: 'rev-head-1' })
      const fields = new URL(driveHost.requests[0]?.url ?? '').searchParams.get('fields') ?? ''
      expect(fields.split(',')).toEqual(expect.arrayContaining(['version', 'headRevisionId']))

      const dropbox = yield* readAll(
        streamDropboxFile(integration('dropbox'), { path: dropboxFile.id }, budget)
      ).pipe(Effect.provide(scriptedHost([dropboxContent()], 'stream').layer))

      expect(dropbox.result.source.rev).toBe(dropboxFile.rev)

      const oneDrive = yield* readAll(
        streamOneDriveItem(integration('microsoft'), { itemId: oneDriveFile.id }, budget)
      ).pipe(
        Effect.provide(
          scriptedHost(
            [json({ ...oneDriveFile, cTag: '"c-1"' }), { status: 200, chunks: halves }],
            'stream'
          ).layer
        )
      )

      expect(oneDrive.result.source).toMatchObject({ eTag: '"version-1"', cTag: '"c-1"' })
    })
  )
})

const temporaryLink = 'https://uc123.dl.dropboxusercontent.com/cd/0/get/LINK-SECRET/file'

const stringHost = (
  respond: (request: ConnectorHttpRequest) => Effect.Effect<ConnectorHttpResponse, ConnectorError>
) => {
  const requests: Array<ConnectorHttpRequest> = []
  const slots: Array<ReadonlyArray<string> | undefined> = []

  const layer = Layer.mergeAll(
    Layer.succeed(CredentialResolver, {
      resolve: req => {
        slots.push(req.slot.requiredScopes)

        return Effect.succeed(
          OAuthCredential.make({
            provider: 'dropbox',
            accessToken: 'FAKE-BEARER-SECRET',
            expiresAt: 4e12
          })
        )
      }
    }),
    Layer.succeed(ConnectorHttpClient, {
      request: request => {
        requests.push(request)

        return respond(request)
      }
    })
  )

  return { layer, requests, slots }
}

const answer = (status: number, body: string) =>
  Effect.succeed(ConnectorHttpResponse.make({ status, headers: {}, body }))

const linkAnswer = (metadata: Schema.Json = dropboxFile, link = temporaryLink) =>
  answer(200, JSON.stringify({ metadata, link }))

const getLink = (
  host: ReturnType<typeof stringHost>,
  path: string = dropboxFile.id,
  configured: ConnectorIntegration = integration('dropbox')
) => getDropboxTemporaryLink(configured, { path }).pipe(Effect.provide(host.layer))

describe('getDropboxTemporaryLink', () => {
  it.effect('answers a redacted link, its metadata and the documented 4-hour expiry', () =>
    Effect.gen(function* () {
      const host = stringHost(() =>
        linkAnswer({ ...dropboxFile, sharing_info: { s: 'RAW-SECRET' } })
      )

      const link = yield* getLink(host)

      expect(Redacted.value(link.url)).toBe(temporaryLink)
      expect(String(link.url)).not.toContain('LINK-SECRET')
      expect(JSON.stringify(link)).not.toMatch(/SECRET|sharing_info/)
      // TestClock starts at 0: the request was sent at 0.
      expect(link.expiresAt).toBe(dropboxTemporaryLinkLifetimeMs - connectorLinkExpiryMarginMs)
      expect(connectorLinkExpiryMarginMs).toBe(5 * 60 * 1000)
      expect(dropboxTemporaryLinkLifetimeMs).toBe(4 * 60 * 60 * 1000)
      expect(link.source).toMatchObject({ id: dropboxFile.id, rev: dropboxFile.rev, size: 9 })
      expect(link.requested).toEqual({ path: dropboxFile.id })
      expect(host.requests).toHaveLength(1)
      expect(host.requests[0]).toMatchObject({
        method: 'POST',
        url: 'https://api.dropboxapi.com/2/files/get_temporary_link',
        headers: { authorization: 'Bearer FAKE-BEARER-SECRET', 'content-type': 'application/json' },
        body: JSON.stringify({ path: dropboxFile.id }),
        redirect: 'manual',
        credentials: 'omit'
      })
      expect(host.slots).toEqual([['files.content.read']])
    })
  )

  it.effect('classifies failures without the link, the token or the body', () =>
    Effect.gen(function* () {
      const body = (summary: string) =>
        JSON.stringify({ error_summary: summary, error: { link: temporaryLink } })

      for (const [response, code] of [
        [answer(409, body('path/not_found/..')), 'not_found'],
        [answer(409, body('path/not_file/..')), 'not_a_file'],
        [answer(409, body('email_not_verified/')), 'forbidden'],
        [answer(409, body('not_allowed/')), 'forbidden'],
        [answer(409, body('unsupported_file/')), 'not_downloadable'],
        [answer(409, 'not json'), 'upstream_failed'],
        [answer(401, body('expired_access_token/')), 'unauthorized'],
        [answer(429, ''), 'rate_limited'],
        [answer(200, '{"link":"x"'), 'invalid_metadata'],
        [linkAnswer({ ...dropboxFile, id: 'id:other' }), 'invalid_metadata'],
        [linkAnswer({ ...dropboxFile, is_downloadable: false }), 'not_downloadable'],
        [
          linkAnswer(dropboxFile, 'http://uc123.dl.dropboxusercontent.com/LINK-SECRET'),
          'network_policy_rejected'
        ],
        [linkAnswer(dropboxFile, 'https://127.0.0.1/LINK-SECRET'), 'network_policy_rejected'],
        [
          Effect.fail(
            new ConnectorError({
              cause: 'transport_failed',
              message: `RAW-SECRET ${temporaryLink}`
            })
          ),
          'transport_failed'
        ]
      ] as const) {
        const error = yield* getLink(stringHost(() => response)).pipe(Effect.flip)
        expect(error).toMatchObject({ _tag: 'DropboxDownloadError', code })
        expect(JSON.stringify(error)).not.toMatch(/SECRET|dropboxusercontent/)
      }
    })
  )

  it.effect('rejects invalid paths and foreign integrations before credentials or HTTP', () =>
    Effect.gen(function* () {
      for (const [path, configured] of [
        ['https://www.dropbox.com/s/share/file.txt', integration('dropbox')],
        ['/bad\r\nid', integration('dropbox')],
        [dropboxFile.id, integration('microsoft')]
      ] as const) {
        const host = stringHost(() => linkAnswer())
        expect(yield* getLink(host, path, configured).pipe(Effect.flip)).toMatchObject({
          code: 'invalid_input'
        })
        expect(host.requests).toHaveLength(0)
        expect(host.slots).toHaveLength(0)
      }
    })
  )
})

const downloadUrl =
  'https://tenant-my.sharepoint.com/personal/u/_layouts/15/download.aspx?tempauth=URL-SECRET'

const oneDriveLink = (answers: ReadonlyArray<Answer>, limits = budget) => {
  const host = scriptedHost(answers, 'request')

  return {
    host,
    run: getOneDriveDownloadUrl(integration('microsoft'), { itemId: oneDriveFile.id }, limits).pipe(
      Effect.provide(host.layer)
    )
  }
}

describe('getOneDriveDownloadUrl', () => {
  it.effect('selects and answers the redacted downloadUrl after the remote-item walk', () =>
    Effect.gen(function* () {
      const { host, run } = oneDriveLink([
        json({
          id: oneDriveFile.id,
          name: 'shared',
          remoteItem: { id: 'remote-1', parentReference: { driveId: 'drive-2' } }
        }),
        json({
          ...oneDriveFile,
          id: 'remote-1',
          parentReference: { driveId: 'drive-2' },
          '@microsoft.graph.downloadUrl': downloadUrl
        })
      ])

      const link = yield* run

      expect(Redacted.value(link.url)).toBe(downloadUrl)
      expect(JSON.stringify(link)).not.toContain('URL-SECRET')
      expect(String(link.url)).not.toContain('URL-SECRET')
      expect(link.expiresAt).toBe(oneDriveDownloadUrlLifetimeMs - connectorLinkExpiryMarginMs)
      expect(link.source).toMatchObject({ itemId: 'remote-1', driveId: 'drive-2', size: 9 })
      expect(link.requested).toEqual({ itemId: oneDriveFile.id })
      expect(host.requests).toHaveLength(2)

      for (const request of host.requests) {
        const url = new URL(request.url)
        expect(url.searchParams.get('$select')?.split(',')).toContain(
          '@microsoft.graph.downloadUrl'
        )
        expect(request.maxBytes).toBe(budget.maxMetadataBytes)
      }

      expect(host.requests[1]?.url).toMatch(/\/drives\/drive-2\/items\/remote-1\?/)
    })
  )

  it.effect('never selects the downloadUrl for downloads', () =>
    Effect.gen(function* () {
      const host = scriptedHost(oneDriveAnswers, 'request')

      yield* downloadOneDriveItem(
        integration('microsoft'),
        { itemId: oneDriveFile.id },
        budget
      ).pipe(Effect.provide(host.layer))

      expect(host.requests[0]?.url).not.toContain('downloadUrl')
    })
  )

  it.effect('fails a missing, unsafe or oversized link without exposing it', () =>
    Effect.gen(function* () {
      for (const [metadata, code] of [
        [oneDriveFile, 'invalid_metadata'],
        [
          {
            ...oneDriveFile,
            '@microsoft.graph.downloadUrl': 'http://tenant-my.sharepoint.com/URL-SECRET'
          },
          'network_policy_rejected'
        ],
        [
          { ...oneDriveFile, '@microsoft.graph.downloadUrl': 'https://localhost/URL-SECRET' },
          'network_policy_rejected'
        ],
        [
          { ...oneDriveFile, size: 17, '@microsoft.graph.downloadUrl': downloadUrl },
          'response_too_large'
        ],
        [
          {
            id: oneDriveFile.id,
            name: 'folder',
            folder: {},
            '@microsoft.graph.downloadUrl': downloadUrl
          },
          'not_a_file'
        ]
      ] as const) {
        const { run } = oneDriveLink([json(metadata)])
        const error = yield* run.pipe(Effect.flip)
        expect(error).toMatchObject({ _tag: 'OneDriveDownloadError', code })
        expect(JSON.stringify(error)).not.toContain('URL-SECRET')
      }
    })
  )
})

describe('exportGoogleDriveText', () => {
  const textFor = (mimeType: string, body: Uint8Array) => {
    const host = scriptedHost(
      [json({ ...driveDoc, mimeType }), { status: 200, chunks: [body] }],
      'request'
    )

    return {
      host,
      run: exportGoogleDriveText(
        integration('google'),
        { fileId: 'file' },
        {
          ...budget,
          maxBytes: 20_000_000
        }
      ).pipe(Effect.provide(host.layer))
    }
  }

  it.effect('exports each native type in its text format and drops a byte order mark', () =>
    Effect.gen(function* () {
      const text = '# Rapport\n\nÅrets siffror – 2025\n'
      const encoded = new TextEncoder().encode(text)
      const withBom = concat([new Uint8Array([0xef, 0xbb, 0xbf]), encoded])

      for (const [mimeType, format] of [
        ['application/vnd.google-apps.document', 'text/markdown'],
        ['application/vnd.google-apps.spreadsheet', 'text/csv'],
        ['application/vnd.google-apps.presentation', 'text/plain']
      ] as const) {
        const { host, run } = textFor(mimeType, withBom)
        const result = yield* run

        expect(result.text).toBe(text)
        expect(result.byteLength).toBe(withBom.byteLength)
        expect(result.source).toEqual({
          fileId: 'file',
          name: driveDoc.name,
          mimeType: format,
          sourceMimeType: mimeType,
          exported: true
        })
        expect(host.requests[1]?.url).toBe(
          `https://www.googleapis.com/drive/v3/files/file/export?mimeType=${encodeURIComponent(format)}`
        )
        expect(host.requests[1]?.maxBytes).toBe(10_000_000)
      }
    })
  )

  it.effect('refuses files without a text export before any content request', () =>
    Effect.gen(function* () {
      for (const mimeType of [
        'application/pdf',
        'text/plain',
        'application/vnd.google-apps.drawing',
        'application/vnd.google-apps.folder'
      ]) {
        const { host, run } = textFor(mimeType, original)
        expect(yield* run.pipe(Effect.flip)).toMatchObject({ code: 'not_downloadable' })
        expect(host.requests).toHaveLength(1)
      }
    })
  )

  it.effect('fails an export that is not UTF-8', () =>
    Effect.gen(function* () {
      const { run } = textFor('application/vnd.google-apps.document', original)
      expect(yield* run.pipe(Effect.flip)).toMatchObject({ code: 'invalid_metadata' })
    })
  )
})

const binaryString = (bytes: Uint8Array) => {
  let text = ''

  for (let offset = 0; offset < bytes.byteLength; offset += 8192)
    text += String.fromCharCode(...bytes.subarray(offset, offset + 8192))

  return text
}

const base64Url = (bytes: Uint8Array) =>
  btoa(binaryString(bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')

const encoder = new TextEncoder()

/** A Gmail attachment response, its JSON cut into chunks of `chunkBytes` (every boundary). */
const gmailAnswer = (body: string, chunkBytes = 3): Answer => {
  const bytes = encoder.encode(body)
  const chunks: Array<Uint8Array> = []

  for (let offset = 0; offset < bytes.byteLength; offset += chunkBytes)
    chunks.push(bytes.slice(offset, offset + chunkBytes))

  return { status: 200, chunks }
}

const gmailAttachment = { messageId: 'message-1', attachmentId: 'attachment-1' }

const gmailStream = (answer: Answer, mode: Mode = 'stream', limits = budget) => {
  const host = scriptedHost([answer], mode)

  return {
    host,
    run: readAll(streamGmailAttachment(integration('google'), gmailAttachment, limits)).pipe(
      Effect.provide(host.layer)
    )
  }
}

describe('a streamed Gmail attachment (base64url in JSON, decoded as it arrives)', () => {
  const body = JSON.stringify({
    attachmentId: 'attachment-1',
    size: original.byteLength,
    data: base64Url(original)
  })

  for (const mode of ['stream', 'request'] as const) {
    it.effect(
      `answers its buffered twin over a host ${mode === 'stream' ? 'with' : 'without'} stream`,
      () =>
        Effect.gen(function* () {
          const bufferedHost = scriptedHost([gmailAnswer(body)], 'request')

          const buffered = yield* downloadGmailAttachment(
            integration('google'),
            gmailAttachment,
            budget
          ).pipe(Effect.provide(bufferedHost.layer))

          const { host, run } = gmailStream(gmailAnswer(body), mode)
          const { result, bytes } = yield* run

          expect(Array.from(bytes)).toEqual(Array.from(original))
          expect(Array.from(bytes)).toEqual(Array.from(buffered.bytes))
          expect(result.source).toEqual(buffered.source)
          // The decoded length is known only at the end.
          expect(result.contentLength).toBeUndefined()
          expect(host.requests.at(-1)?.via).toBe(mode)
          expect(host.state.closed).toBe(host.state.opened)
          expect(JSON.stringify(result)).not.toContain('SECRET')

          // The same request, but bound by the base64 of maxBytes plus maxMetadataBytes.
          const { via: _via, maxBytes, ...request } = host.requests[0] ?? { via: mode }

          const {
            via: _buffered,
            maxBytes: bufferedMax,
            ...bufferedRequest
          } = bufferedHost.requests[0] ?? { via: mode }

          expect(host.requests).toHaveLength(1)
          expect(request).toEqual(bufferedRequest)
          expect(bufferedMax).toBe(budget.maxMetadataBytes)
          expect(maxBytes).toBe(4 * Math.ceil(budget.maxBytes / 3) + budget.maxMetadataBytes)
        })
    )
  }

  it.effect('caps its request bound at the largest safe integer', () =>
    Effect.gen(function* () {
      const limits = { ...budget, maxBytes: Number.MAX_SAFE_INTEGER }
      const { host, run } = gmailStream(gmailAnswer(body), 'stream', limits)

      expect(Array.from((yield* run).bytes)).toEqual(Array.from(original))
      expect(host.requests.at(-1)?.maxBytes).toBe(Number.MAX_SAFE_INTEGER)
    })
  )

  it.effect('skips nested objects and strings that hold "data" of their own', () =>
    Effect.gen(function* () {
      const data = base64Url(original)
      const size = original.byteLength

      for (const json of [
        `{"meta":{"data":"AAAA","list":[{"data":"BBBB"}]},"size":${size},"data":"${data}"}`,
        `{"note":"\\"data\\":\\"AAAA\\"","size":${size},"data":"${data}"}`,
        `{"size":${size},"data":"${data}","after":{"data":"AAAA"}}`
      ]) {
        const { run } = gmailStream(gmailAnswer(json, 2))

        expect(Array.from((yield* run).bytes), json).toEqual(Array.from(original))
      }
    })
  )

  it.effect('fails metadata that is not UTF-8 with invalid_metadata', () =>
    Effect.gen(function* () {
      const data = base64Url(original)
      const size = original.byteLength

      for (const [before, after] of [
        ['{"name":"', `","size":${size},"data":"${data}"}`],
        ['{"', `":1,"size":${size},"data":"${data}"}`]
      ]) {
        // A lone 0xff: no UTF-8 text holds it (a lenient decoder makes it U+FFFD).
        const bytes = concat([
          encoder.encode(before ?? ''),
          new Uint8Array([0xff]),
          encoder.encode(after ?? '')
        ])

        const { run } = gmailStream({ status: 200, chunks: [bytes] })

        expect(yield* run.pipe(Effect.flip), before).toMatchObject({ code: 'invalid_metadata' })
      }
    })
  )

  it.effect('counts every byte outside data against maxMetadataBytes, as the twin does', () =>
    Effect.gen(function* () {
      // A large maxBytes, so the request bound leaves room: only the metadata count can catch it.
      const limits = { ...budget, maxBytes: 300, maxMetadataBytes: 64 }
      const data = base64Url(original)
      const size = original.byteLength

      for (const json of [
        `{"size":${size},${' '.repeat(80)}"data":"${data}"}`,
        `{"size":${size},"data":"${data}"}${'\n'.repeat(80)}`,
        `{"size":${size},"note":"${'x'.repeat(80)}","data":"${data}"}`
      ]) {
        const { run } = gmailStream(gmailAnswer(json, 7), 'stream', limits)

        expect(yield* run.pipe(Effect.flip), json).toMatchObject({ code: 'response_too_large' })
      }

      // A body exactly at both limits passes; its request bound is exactly its length.
      const file = new Uint8Array(budget.maxBytes).map((_, index) => index)
      const unpadded = base64Url(file)
      const padded = unpadded + '='.repeat((4 - (unpadded.length % 4)) % 4)
      const exact = `{"size":${file.byteLength},"data":"${padded}"}`
      const tight = { ...budget, maxMetadataBytes: exact.length - padded.length }
      const fits = gmailStream(gmailAnswer(exact), 'stream', tight)

      expect(Array.from((yield* fits.run).bytes)).toEqual(Array.from(file))
      expect(fits.host.requests.at(-1)?.maxBytes).toBe(exact.length)

      const over = gmailStream(gmailAnswer(`${exact} `), 'request', tight)
      expect(yield* over.run.pipe(Effect.flip)).toMatchObject({ code: 'response_too_large' })
    })
  )

  it.effect('checks a size read before data at once, and binds the decoding to it', () =>
    Effect.gen(function* () {
      const big = new Uint8Array(64)
      const data = base64Url(big)

      const emitted = (answer: Answer) => {
        const host = scriptedHost([answer], 'stream')
        const received: Array<number> = []

        return Effect.scoped(
          streamGmailAttachment(integration('google'), gmailAttachment, budget).pipe(
            Effect.flatMap(opened =>
              Stream.runForEach(opened.body, chunk =>
                Effect.sync(() => received.push(chunk.byteLength))
              )
            ),
            Effect.flip,
            Effect.provide(host.layer),
            Effect.map(error => ({ error, received: received.reduce((n, b) => n + b, 0), host }))
          )
        )
      }

      // A size past maxBytes fails before any byte, before the base64 is read.
      const early = yield* emitted(
        gmailAnswer(`{"size":${budget.maxBytes + 1},"data":"${data}"}`, 4)
      )

      expect(early.error).toMatchObject({ code: 'response_too_large' })
      expect(early.received).toBe(0)
      expect(early.host.state.pulled).toBeLessThan(10)

      // More base64 than a size read before it: invalid_metadata, never past that size.
      const capped = yield* emitted(gmailAnswer(`{"size":2,"data":"${base64Url(original)}"}`, 4))
      expect(capped.error).toMatchObject({ code: 'invalid_metadata' })
      expect(capped.received).toBeLessThanOrEqual(2)

      // After data, the same size fails only at the end, as the twin does.
      for (const [json, code] of [
        [`{"data":"${base64Url(original)}","size":${budget.maxBytes + 1}}`, 'response_too_large'],
        [`{"data":"${base64Url(original)}","size":2}`, 'invalid_metadata'],
        [`{"data":"${base64Url(original)}","size":"9"}`, 'invalid_metadata'],
        [`{"size":-1,"data":"${base64Url(original)}"}`, 'invalid_metadata']
      ]) {
        const late = yield* emitted(gmailAnswer(json ?? '', 4))
        expect(late.error, json).toMatchObject({ code })

        const twin = yield* downloadGmailAttachment(
          integration('google'),
          gmailAttachment,
          budget
        ).pipe(
          Effect.provide(scriptedHost([gmailAnswer(json ?? '')], 'request').layer),
          Effect.flip
        )

        expect(twin, json).toMatchObject({ code })
      }
    })
  )

  it.effect('ends the host body when the consumer stops partway', () =>
    Effect.gen(function* () {
      const file = new Uint8Array(budget.maxBytes)
      const json = JSON.stringify({ size: file.byteLength, data: base64Url(file) })
      const host = scriptedHost([gmailAnswer(json, 24)], 'stream')

      yield* Effect.scoped(
        streamGmailAttachment(integration('google'), gmailAttachment, budget).pipe(
          Effect.flatMap(opened => Stream.runCollect(Stream.take(opened.body, 1))),
          Effect.tap(() => Effect.sync(() => expect(host.state.bodyEnded).toBe(1)))
        )
      ).pipe(Effect.provide(host.layer))

      expect(host.state.pulled).toBeLessThan(Math.ceil(json.length / 24))
      expect(host.state.closed).toBe(1)
    })
  )

  it.effect('decodes every padding, field order and chunk boundary as one decode would', () =>
    Effect.gen(function* () {
      for (const length of [1, 2, 3, 4, 5, 9]) {
        const file = original.slice(0, length)
        const unpadded = base64Url(file)
        const padded = unpadded + '='.repeat((4 - (unpadded.length % 4)) % 4)

        for (const data of [unpadded, padded]) {
          for (const json of [
            JSON.stringify({ size: length, data }),
            JSON.stringify({ data, nested: { a: [1, '}\\"', null] }, size: length }),
            `{ "data" : "${data}" , "size" : ${length} }`
          ]) {
            for (const chunkBytes of [1, 2, 7, 4096]) {
              const { run } = gmailStream(gmailAnswer(json, chunkBytes))

              expect(Array.from((yield* run).bytes), `${json} / ${chunkBytes}`).toEqual(
                Array.from(file)
              )
            }
          }
        }
      }

      // base64url has no `/`: an escape in data, `\/` included, is no base64url character.
      const { run } = gmailStream(gmailAnswer('{"size":1,"data":"QQ\\/="}'))
      expect(yield* run.pipe(Effect.flip)).toMatchObject({ code: 'invalid_metadata' })
    })
  )

  it.effect("fails JSON or base64 that is not Gmail's, or a length other than its size", () =>
    Effect.gen(function* () {
      const data = base64Url(original)
      const size = original.byteLength

      for (const json of [
        `{"size":${size + 1},"data":"${data}"}`,
        `{"size":${size},"data":"${data}A"}`,
        `{"size":${size},"data":"${data}","data":"${data}"}`,
        `{"size":${size},"data":"${data.slice(0, 4)}+${data.slice(5)}"}`,
        `{"size":1,"data":"QQ=A"}`,
        `{"size":1,"data":"QQ="}`,
        `{"data":"${data}"}`,
        `{"size":${size},"data":"${data}"`,
        `{"size":${size},"data":"${data}"} x`,
        `["${data}"]`,
        `{"size":${size}}`
      ]) {
        const { run } = gmailStream(gmailAnswer(json))

        expect(yield* run.pipe(Effect.flip), json).toMatchObject({ code: 'invalid_metadata' })
      }
    })
  )

  it.effect('fails past maxBytes decoded with response_too_large, never a shorter success', () =>
    Effect.gen(function* () {
      const big = new Uint8Array(budget.maxBytes + 1)
      const json = JSON.stringify({ size: big.byteLength, data: base64Url(big) })
      const { host, run } = gmailStream(gmailAnswer(json, 8))

      expect(yield* run.pipe(Effect.flip)).toMatchObject({ code: 'response_too_large' })
      expect(host.state.closed).toBe(1)
    })
  )

  it.effect('fails a cut response with its transport error, never a shorter success', () =>
    Effect.gen(function* () {
      const json = JSON.stringify({ size: original.byteLength, data: base64Url(original) })

      const { run } = gmailStream({
        ...gmailAnswer(json.slice(0, 20)),
        breaksWith: new ConnectorBinaryHttpError({ code: 'transport_failed' })
      })

      expect(yield* run.pipe(Effect.flip)).toMatchObject({ code: 'transport_failed' })
    })
  )

  it.effect('holds one chunk at a time: the JSON, its base64 and the file are never whole', () =>
    Effect.gen(function* () {
      // 3 MiB decoded, read in 64 KiB chunks: each decoded chunk is at most three quarters of one.
      const file = new Uint8Array(3 * 1024 * 1024).map((_, index) => index % 251)
      const json = JSON.stringify({ size: file.byteLength, data: base64Url(file) })
      const limits = { ...budget, maxBytes: file.byteLength }
      const host = scriptedHost([gmailAnswer(json, 64 * 1024)], 'stream')

      let largest = 0
      let total = 0
      // How many input chunks the host had handed over when each decoded chunk arrived.
      const pulledAt: Array<number> = []

      yield* Effect.scoped(
        streamGmailAttachment(integration('google'), gmailAttachment, limits).pipe(
          Effect.flatMap(opened =>
            Stream.runForEach(opened.body, chunk =>
              Effect.sync(() => {
                largest = Math.max(largest, chunk.byteLength)
                total += chunk.byteLength
                pulledAt.push(host.state.pulled)
              })
            )
          ),
          Effect.provide(host.layer)
        )
      )

      expect(total).toBe(file.byteLength)
      expect(largest).toBeLessThanOrEqual((64 * 1024 * 3) / 4 + 3)
      // Each input chunk is decoded before the next is pulled: the input is never accumulated.
      expect(pulledAt.length).toBeGreaterThan(60)
      pulledAt.forEach((pulled, index) => expect(pulled).toBeLessThanOrEqual(index + 1))
    })
  )
})

const fortnoxPreviews = [
  {
    name: 'invoice',
    buffered: downloadFortnoxInvoicePreview(integration('fortnox'), fortnoxPreviewInput, budget),
    streamed: streamFortnoxInvoicePreview(integration('fortnox'), fortnoxPreviewInput, budget)
  },
  {
    name: 'offer',
    buffered: downloadFortnoxOfferPreview(integration('fortnox'), fortnoxPreviewInput, budget),
    streamed: streamFortnoxOfferPreview(integration('fortnox'), fortnoxPreviewInput, budget)
  }
]

describe('a streamed Fortnox preview', () => {
  for (const preview of fortnoxPreviews) {
    for (const mode of ['stream', 'request'] as const) {
      it.effect(
        `${preview.name}: fails a body that is not a PDF, or ends before its magic bytes, as buffered (${mode})`,
        () =>
          Effect.gen(function* () {
            for (const chunks of [
              [original],
              [pdfFile.slice(0, 3)],
              [pdfFile.slice(0, 4), original]
            ]) {
              const answers = [{ status: 200, chunks }]

              const buffered = yield* preview.buffered.pipe(
                Effect.provide(scriptedHost(answers, 'request').layer),
                Effect.flip
              )

              const host = scriptedHost(answers, mode)

              const streamed = yield* readAll(preview.streamed).pipe(
                Effect.provide(host.layer),
                Effect.flip
              )

              expect(buffered).toMatchObject({ code: 'invalid_metadata' })
              expect(streamed).toMatchObject({ code: 'invalid_metadata' })
              expect(host.state.closed).toBe(host.state.opened)
            }
          })
      )
    }
  }
})
