import { describe, expect, it } from '@effect/vitest'
import { Effect, Layer, Match, Redacted, Schema, Stream } from 'effect'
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
import {
  downloadGoogleDriveFile,
  exportGoogleDriveFile,
  exportGoogleDriveText,
  streamGoogleDriveExport,
  streamGoogleDriveFile
} from '@yolk-sdk/connectors/google'
import {
  downloadOneDriveItem,
  getOneDriveDownloadUrl,
  oneDriveDownloadUrlLifetimeMs,
  streamOneDriveItem
} from '@yolk-sdk/connectors/microsoft'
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

const integration = (connectorId: string) =>
  makeIntegration({
    connectorId,
    credentialBindings: [
      makeCredentialBinding({
        slotId: connectorId === 'todoist' ? 'todoist.api_token' : `${connectorId}.oauth`,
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
  const state = { opened: 0, closed: 0, pulled: 0 }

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
        )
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
            accessToken: 'FAKE-BEARER-SECRET',
            expiresAt: 4e12
          })
        )
    }),
    Layer.succeed(ConnectorBinaryHttpClient, mode === 'stream' ? { ...api, stream } : api)
  )

  return { layer, requests, state }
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

type HelperCase = {
  readonly name: string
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
}

const helperCases: ReadonlyArray<HelperCase> = [
  {
    name: 'Dropbox',
    answers: [dropboxContent()],
    buffered: downloadDropboxFile(integration('dropbox'), { path: dropboxFile.id }, budget),
    streamed: streamDropboxFile(integration('dropbox'), { path: dropboxFile.id }, budget),
    contentLength: original.byteLength
  },
  {
    name: 'OneDrive (through one unauthenticated redirect)',
    answers: [
      json(oneDriveFile),
      { status: 302, headers: { Location: 'https://cdn.sharepoint-df.com/x?tempauth=SECRET' } },
      { status: 200, chunks: halves }
    ],
    buffered: downloadOneDriveItem(integration('microsoft'), { itemId: oneDriveFile.id }, budget),
    streamed: streamOneDriveItem(integration('microsoft'), { itemId: oneDriveFile.id }, budget),
    contentLength: original.byteLength
  },
  {
    name: 'Google Drive blob',
    answers: [json(driveBlob), { status: 200, chunks: halves }],
    buffered: downloadGoogleDriveFile(integration('google'), { fileId: 'file' }, budget),
    streamed: streamGoogleDriveFile(integration('google'), { fileId: 'file' }, budget),
    contentLength: original.byteLength
  },
  {
    name: 'Google Drive export',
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
    answers: [json(todoistComment), { status: 200, chunks: halves }],
    buffered: downloadTodoistAttachment(integration('todoist'), { commentId: 'c' }, budget),
    streamed: streamTodoistAttachment(integration('todoist'), { commentId: 'c' }, budget),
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

          expect(Array.from(bytes)).toEqual(Array.from(original))
          expect(Array.from(buffered.bytes)).toEqual(Array.from(original))
          expect(result.source).toEqual(buffered.source)

          // The fallback knows the whole length; a streaming host declared none here.
          expect(result.contentLength).toBe(
            mode === 'request' ? original.byteLength : helper.contentLength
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

      const host = scriptedHost(helperCases[1]?.answers ?? [], 'stream')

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

      expect(unread.state).toEqual({ opened: 1, closed: 1, pulled: 0 })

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
      expect(link.expiresAt).toBe(dropboxTemporaryLinkLifetimeMs)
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
      expect(link.expiresAt).toBe(oneDriveDownloadUrlLifetimeMs)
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
      const host = scriptedHost(helperCases[1]?.answers ?? [], 'request')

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

// Keep the Match import used when a credential kind needs switching in future cases.
void Match
