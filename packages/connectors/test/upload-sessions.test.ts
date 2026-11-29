import { describe, expect, it } from '@effect/vitest'
import { Data, Deferred, Effect, Fiber, Layer, Stream } from 'effect'
import {
  ConnectorBinaryHttpError,
  ConnectorBinaryWriteHttpClient,
  ConnectorHttpClient,
  ConnectorHttpResponse,
  CredentialResolver,
  OAuthCredential,
  makeCredentialBinding,
  makeIntegration
} from '@yolk-sdk/connectors'
import type {
  ConnectorBinaryHttpResponse,
  ConnectorBinaryUploadSessionRequest,
  ConnectorBinaryWriteHttpRequest,
  ConnectorHttpRequest,
  ConnectorUploadBody
} from '@yolk-sdk/connectors'
import {
  createDropboxFile,
  dropboxSingleUploadMaxBytes,
  dropboxUploadSessionMaxBytes,
  dropboxUploadSessionPartBytes,
  updateDropboxFile
} from '@yolk-sdk/connectors/dropbox'
import {
  createOneDriveFile,
  oneDriveSingleUploadMaxBytes,
  oneDriveUploadSessionMaxBytes,
  oneDriveUploadSessionRangeBytes,
  updateOneDriveFile
} from '@yolk-sdk/connectors/microsoft'

// Files past the providers' single upload go in upload sessions, a part at a time: Dropbox's
// `upload_session/start`, `append_v2` and `finish` through the write port's `request`, OneDrive's
// `createUploadSession` (JSON, through `ConnectorHttpClient`) then its ranges through
// `uploadSession`. A streamed body is cut into parts as it arrives, one part held at a time; a
// body that breaks fails with its own error (a OneDrive session is cancelled).

class StoreBroke extends Data.TaggedError('StoreBroke') {}

const chunkBytes = 256 * 1024

const integration = (connectorId: string) =>
  makeIntegration({
    connectorId,
    config: {},
    credentialBindings: [
      makeCredentialBinding({ slotId: `${connectorId}.oauth`, credentialRef: 'ref' })
    ]
  })

/** A generated body of `size` bytes, one chunk per pull (never built whole). */
const generated = (
  size: number,
  options: { readonly failAfter?: number } = {}
): ConnectorUploadBody<StoreBroke> => {
  const chunks = Stream.range(0, Math.ceil(size / chunkBytes) - 1).pipe(
    Stream.map(index => new Uint8Array(Math.min(chunkBytes, size - index * chunkBytes)).fill(7))
  )

  return {
    size,
    stream:
      options.failAfter === undefined
        ? chunks
        : chunks.pipe(Stream.take(options.failAfter), Stream.concat(Stream.fail(new StoreBroke())))
  }
}

const budget = { maxBytes: Number.MAX_SAFE_INTEGER, maxMetadataBytes: 4096, maxErrorBodyBytes: 512 }

const encoder = new TextEncoder()

const answer = (value: unknown, status = 200): ConnectorBinaryHttpResponse => ({
  status,
  headers: {},
  bytes: encoder.encode(JSON.stringify(value)),
  bodyComplete: true
})

const credentials = Layer.succeed(CredentialResolver, {
  resolve: request =>
    Effect.succeed(
      OAuthCredential.make({
        provider: request.integration.connectorId,
        accessToken: 'secret',
        expiresAt: 4e12
      })
    )
})

type DropboxCall = {
  readonly endpoint: string
  readonly arg: unknown
  readonly bytes: number
}

/**
 * Dropbox's content host for sessions: records each call (never the bytes) and answers it; the
 * call numbered `failAt` (1-based) answers `failStatus`, or fails in the port (`portFailure`).
 */
const dropbox = (
  options: {
    readonly finishStatus?: number
    readonly failAt?: number
    readonly failStatus?: number | undefined
    readonly views?: Array<ArrayBufferLike>
  } = {}
) => {
  const calls: Array<DropboxCall> = []

  const request = (sent: ConnectorBinaryWriteHttpRequest) =>
    Effect.suspend(() => {
      const endpoint = sent.url.replace('https://content.dropboxapi.com/2/files/', '')
      const arg: unknown = JSON.parse(sent.headers['dropbox-api-arg'] ?? 'null')

      calls.push({ endpoint, arg, bytes: sent.bytes.byteLength })
      options.views?.push(sent.bytes.buffer)

      if (calls.length === options.failAt)
        return options.failStatus === undefined
          ? Effect.fail(new ConnectorBinaryHttpError({ code: 'transport_failed' }))
          : Effect.succeed(answer({ error_summary: 'x' }, options.failStatus))

      return Effect.succeed(reply(endpoint))
    })

  const reply = (endpoint: string) => {
    if (endpoint === 'upload_session/start') return answer({ session_id: 'sess-1' })

    if (endpoint === 'upload_session/append_v2') return answer(null)

    const total = calls.reduce((sum, call) => sum + call.bytes, 0)

    return options.finishStatus === undefined
      ? answer({ id: 'id:file', name: 'big.bin', rev: 'abcdef123', size: total })
      : answer({ error_summary: 'path/conflict' }, options.finishStatus)
  }

  return {
    calls,
    layer: Layer.mergeAll(
      credentials,
      Layer.succeed(ConnectorBinaryWriteHttpClient, {
        request,
        requestStream: () => Effect.die('a session part is sent as bytes')
      })
    )
  }
}

describe('Dropbox upload sessions', () => {
  const size = dropboxSingleUploadMaxBytes + 12_345
  const parts = Math.ceil(size / dropboxUploadSessionPartBytes)

  it.effect('start, append_v2 at each offset, finish with the commit, a part at a time', () =>
    Effect.gen(function* () {
      const host = dropbox()

      const file = yield* createDropboxFile(
        integration('dropbox'),
        { path: '/big.bin', body: generated(size) },
        budget
      ).pipe(Effect.provide(host.layer))

      expect(file).toEqual({ id: 'id:file', name: 'big.bin', rev: 'abcdef123', size })
      expect(host.calls).toHaveLength(parts)
      expect(host.calls[0]).toEqual({
        endpoint: 'upload_session/start',
        arg: { close: false },
        bytes: dropboxUploadSessionPartBytes
      })
      expect(host.calls[1]).toEqual({
        endpoint: 'upload_session/append_v2',
        arg: {
          cursor: { session_id: 'sess-1', offset: dropboxUploadSessionPartBytes },
          close: false
        },
        bytes: dropboxUploadSessionPartBytes
      })
      expect(host.calls.at(-1)).toEqual({
        endpoint: 'upload_session/finish',
        arg: {
          cursor: { session_id: 'sess-1', offset: (parts - 1) * dropboxUploadSessionPartBytes },
          commit: { path: '/big.bin', mode: 'add', autorename: false, strict_conflict: true }
        },
        bytes: size - (parts - 1) * dropboxUploadSessionPartBytes
      })
      expect(
        host.calls.slice(1, -1).every(call => call.endpoint === 'upload_session/append_v2')
      ).toBe(true)
    })
  )

  it.effect("an update commits the expected revision; finish's conflict maps to conflict", () =>
    Effect.gen(function* () {
      const host = dropbox({ finishStatus: 409 })

      const error = yield* updateDropboxFile(
        integration('dropbox'),
        { fileId: 'id:file', expectedRev: 'abcdef123', body: generated(size) },
        budget
      ).pipe(Effect.provide(host.layer), Effect.flip)

      expect(error).toMatchObject({ code: 'conflict', status: 409 })
      expect(host.calls.at(-1)?.arg).toMatchObject({
        commit: { path: 'id:file', mode: { '.tag': 'update', update: 'abcdef123' } }
      })
    })
  )

  it.effect('a body that breaks midway fails with its own error and never finishes', () =>
    Effect.gen(function* () {
      const host = dropbox()

      const error = yield* createDropboxFile(
        integration('dropbox'),
        { path: '/big.bin', body: generated(size, { failAfter: 100 }) },
        budget
      ).pipe(Effect.provide(host.layer), Effect.flip)

      expect(error).toBeInstanceOf(StoreBroke)
      expect(host.calls.map(call => call.endpoint)).not.toContain('upload_session/finish')
      expect(host.calls.length).toBeGreaterThan(0)
    })
  )

  it.effect("a session's own 409 before finish is upstream_failed, never a conflict", () =>
    Effect.gen(function* () {
      // The session's own errors (`incorrect_offset`, `closed`, a session `not_found`) on start or
      // an append; and a 5xx or a port failure midway.
      for (const [failAt, failStatus, expected] of [
        [1, 409, { code: 'upstream_failed', status: 409 }],
        [3, 409, { code: 'upstream_failed', status: 409 }],
        [3, 503, { code: 'upstream_failed', status: 503 }],
        [3, 429, { code: 'rate_limited', status: 429 }],
        [3, undefined, { code: 'transport_failed' }]
      ] as const) {
        const host = dropbox({ failAt, failStatus })

        const error = yield* createDropboxFile(
          integration('dropbox'),
          { path: '/big.bin', body: generated(size) },
          budget
        ).pipe(Effect.provide(host.layer), Effect.flip)

        expect(error).toMatchObject({ _tag: 'ConnectorFileTransferError', ...expected })
        expect(host.calls).toHaveLength(failAt)
        expect(host.calls.map(call => call.endpoint)).not.toContain('upload_session/finish')
      }
    })
  )

  it.effect(
    'one upload at exactly the single cap, a session one byte past it, bytes as views',
    () =>
      Effect.gen(function* () {
        const single = dropbox()

        yield* createDropboxFile(
          integration('dropbox'),
          { path: '/edge.bin', bytes: new Uint8Array(dropboxSingleUploadMaxBytes) },
          budget
        ).pipe(Effect.provide(single.layer))

        expect(single.calls.map(call => call.endpoint)).toEqual(['upload'])

        const views: Array<ArrayBufferLike> = []
        const past = dropbox({ views })
        const bytes = new Uint8Array(dropboxSingleUploadMaxBytes + 1)

        yield* createDropboxFile(integration('dropbox'), { path: '/edge.bin', bytes }, budget).pipe(
          Effect.provide(past.layer)
        )

        expect(past.calls[0]?.endpoint).toBe('upload_session/start')
        expect(past.calls.at(-1)?.endpoint).toBe('upload_session/finish')
        expect(past.calls.at(-1)?.bytes).toBe(
          dropboxSingleUploadMaxBytes + 1 - (past.calls.length - 1) * dropboxUploadSessionPartBytes
        )
        // Bytes in hand are sent as views into them, never copied.
        expect(views.every(view => view === bytes.buffer)).toBe(true)
      })
  )

  it.effect('past the session limit fails response_too_large before any request', () =>
    Effect.gen(function* () {
      const host = dropbox()

      const error = yield* createDropboxFile(
        integration('dropbox'),
        {
          path: '/huge.bin',
          body: { size: dropboxUploadSessionMaxBytes + 1, stream: Stream.die('never read') }
        },
        budget
      ).pipe(Effect.provide(host.layer), Effect.flip)

      expect(error).toMatchObject({ code: 'response_too_large' })
      expect(host.calls).toEqual([])
    })
  )
})

const sessionUrl =
  'https://contoso-my.sharepoint.com/personal/u/_api/v2.0/drive/items/x/uploadSession?guid=g&tempauth=SECRET'

type Range = { readonly range: string; readonly bytes: number; readonly authorized: boolean }

/**
 * Graph and a OneDrive upload session: records the JSON POSTs, the ranges (counts only), each
 * range's buffer and the single uploads. The range numbered `statusAt` (1-based) answers
 * `status`; the one numbered `hangAt` never answers (it completes `reached` first).
 */
const oneDrive = (
  options: {
    readonly uploadUrl?: string
    readonly wrongNextAt?: number
    readonly statusAt?: number
    readonly status?: number
    readonly initialNext?: ReadonlyArray<string>
    readonly withoutJsonClient?: boolean
    readonly hangAt?: number
  } = {}
) => {
  const posts: Array<ConnectorHttpRequest> = []
  const ranges: Array<Range> = []
  const views: Array<ArrayBufferLike> = []
  const singles: Array<number> = []
  const cancelled: Array<string> = []
  const reached = Deferred.makeUnsafe<void>()

  const session = (request: ConnectorBinaryUploadSessionRequest) =>
    Effect.suspend((): Effect.Effect<ConnectorBinaryHttpResponse> => {
      if (request.method === 'DELETE') {
        cancelled.push(request.url)

        return Effect.succeed({
          status: 204,
          headers: {},
          bytes: new Uint8Array(0),
          bodyComplete: true
        })
      }

      const range = request.headers['content-range'] ?? ''
      const [, end, total] = /^bytes \d+-(\d+)\/(\d+)$/u.exec(range)?.map(Number) ?? []

      ranges.push({
        range,
        bytes: request.bytes.byteLength,
        authorized: Object.keys(request.headers).some(
          name => name.toLowerCase() === 'authorization'
        )
      })
      views.push(request.bytes.buffer)

      if (ranges.length === options.hangAt)
        return Deferred.succeed(reached, undefined).pipe(Effect.andThen(Effect.never))

      if (ranges.length === options.statusAt)
        return Effect.succeed(answer({ error: { code: 'x' } }, options.status))

      if (end === undefined || total === undefined) return Effect.succeed(answer({}, 400))

      if (end + 1 < total) {
        const next = ranges.length === options.wrongNextAt ? 0 : end + 1

        return Effect.succeed(answer({ nextExpectedRanges: [`${next}-`] }, 202))
      }

      return Effect.succeed(
        answer({ id: 'item', name: 'big.bin', size: total, eTag: 'e', file: {} }, 201)
      )
    })

  const jsonClient = Layer.succeed(ConnectorHttpClient, {
    request: request =>
      Effect.sync(() => {
        posts.push(request)

        return ConnectorHttpResponse.make({
          status: 200,
          headers: {},
          body: JSON.stringify({
            uploadUrl: options.uploadUrl ?? sessionUrl,
            nextExpectedRanges: options.initialNext ?? ['0-']
          })
        })
      })
  })

  const binary = Layer.succeed(ConnectorBinaryWriteHttpClient, {
    // The single upload (`/content`): the item it wrote.
    request: request =>
      Effect.sync(() => {
        singles.push(request.bytes.byteLength)

        return answer({
          id: 'item',
          name: 'big.bin',
          size: request.bytes.byteLength,
          eTag: 'e',
          file: {}
        })
      }),
    uploadSession: session
  })

  const layer =
    options.withoutJsonClient === true
      ? Layer.mergeAll(credentials, binary)
      : Layer.mergeAll(credentials, jsonClient, binary)

  return { posts, ranges, views, singles, cancelled, reached, layer }
}

describe('OneDrive upload sessions', () => {
  const size = oneDriveSingleUploadMaxBytes + 5
  const count = Math.ceil(size / oneDriveUploadSessionRangeBytes)

  it.effect(
    'createUploadSession (conflicts fail), then the ranges in order, no Authorization',
    () =>
      Effect.gen(function* () {
        const host = oneDrive()

        const item = yield* createOneDriveFile(
          integration('microsoft'),
          { parentItemId: 'parent', name: 'big.bin', body: generated(size) },
          budget
        ).pipe(Effect.provide(host.layer))

        expect(item).toEqual({ itemId: 'item', name: 'big.bin', size, eTag: 'e', cTag: undefined })
        expect(host.posts.map(post => [post.method, post.url, post.body])).toEqual([
          [
            'POST',
            'https://graph.microsoft.com/v1.0/me/drive/items/parent:/big.bin:/createUploadSession',
            JSON.stringify({ item: { '@microsoft.graph.conflictBehavior': 'fail' } })
          ]
        ])
        expect(host.posts[0]?.headers?.prefer).toBeUndefined()
        expect(host.ranges).toHaveLength(count)
        expect(host.ranges[0]).toEqual({
          range: `bytes 0-${oneDriveUploadSessionRangeBytes - 1}/${size}`,
          bytes: oneDriveUploadSessionRangeBytes,
          authorized: false
        })
        expect(host.ranges.at(-1)?.bytes).toBe(size - (count - 1) * oneDriveUploadSessionRangeBytes)
        expect(host.ranges.some(range => range.authorized)).toBe(false)
        expect(host.cancelled).toEqual([])
      })
  )

  it.effect('an update creates its session on the item, the item replaced', () =>
    Effect.gen(function* () {
      const host = oneDrive()

      yield* updateOneDriveFile(
        integration('microsoft'),
        { itemId: 'item', acknowledgeOverwrite: true, body: generated(size) },
        budget
      ).pipe(Effect.provide(host.layer))

      expect(host.posts.map(post => [post.url, post.body])).toEqual([
        [
          'https://graph.microsoft.com/v1.0/me/drive/items/item/createUploadSession',
          JSON.stringify({ item: { '@microsoft.graph.conflictBehavior': 'replace' } })
        ]
      ])
    })
  )

  it.effect('an uploadUrl off the OneDrive hosts is refused uncontacted', () =>
    Effect.gen(function* () {
      const host = oneDrive({ uploadUrl: 'https://attacker.example/upload?tempauth=x' })

      const error = yield* createOneDriveFile(
        integration('microsoft'),
        { parentItemId: 'parent', name: 'big.bin', body: generated(size) },
        budget
      ).pipe(Effect.provide(host.layer), Effect.flip)

      expect(error).toMatchObject({ code: 'network_policy_rejected' })
      expect(host.ranges).toEqual([])
    })
  )

  it.effect('a body that breaks midway fails with its own error and cancels the session', () =>
    Effect.gen(function* () {
      const host = oneDrive()

      const error = yield* createOneDriveFile(
        integration('microsoft'),
        { parentItemId: 'parent', name: 'big.bin', body: generated(size, { failAfter: 200 }) },
        budget
      ).pipe(Effect.provide(host.layer), Effect.flip)

      expect(error).toBeInstanceOf(StoreBroke)
      expect(host.cancelled).toEqual([sessionUrl])
    })
  )

  it.effect('a range answer that expects another offset fails and cancels the session', () =>
    Effect.gen(function* () {
      const host = oneDrive({ wrongNextAt: 3 })

      const error = yield* createOneDriveFile(
        integration('microsoft'),
        { parentItemId: 'parent', name: 'big.bin', body: generated(size) },
        budget
      ).pipe(Effect.provide(host.layer), Effect.flip)

      expect(error).toMatchObject({ code: 'invalid_metadata' })
      expect(host.ranges).toHaveLength(3)
      expect(host.cancelled).toEqual([sessionUrl])
    })
  )

  const create = (host: ReturnType<typeof oneDrive>) =>
    createOneDriveFile(
      integration('microsoft'),
      { parentItemId: 'parent', name: 'big.bin', body: generated(size) },
      budget
    ).pipe(Effect.provide(host.layer))

  it.effect("a range's error status maps its code and cancels the session", () =>
    Effect.gen(function* () {
      for (const [status, code] of [
        [404, 'not_found'],
        [429, 'rate_limited'],
        [401, 'unauthorized'],
        [409, 'conflict'],
        [503, 'upstream_failed']
      ] as const) {
        const host = oneDrive({ statusAt: 2, status })
        const error = yield* create(host).pipe(Effect.flip)

        expect(error).toMatchObject({ _tag: 'ConnectorFileTransferError', code, status })
        expect(host.ranges).toHaveLength(2)
        expect(host.cancelled).toEqual([sessionUrl])
      }

      // A completion before the last range is not a range's answer.
      const early = oneDrive({ statusAt: 2, status: 201 })

      expect(yield* create(early).pipe(Effect.flip)).toMatchObject({ code: 'invalid_metadata' })
      expect(early.cancelled).toEqual([sessionUrl])
    })
  )

  it.effect('a session that does not start at 0 fails invalid_metadata, cancelled, no range', () =>
    Effect.gen(function* () {
      const host = oneDrive({ initialNext: ['5-'] })
      const error = yield* create(host).pipe(Effect.flip)

      expect(error).toMatchObject({ code: 'invalid_metadata' })
      expect(host.ranges).toEqual([])
      expect(host.cancelled).toEqual([sessionUrl])
    })
  )

  it.effect('past the session limit fails response_too_large before any request', () =>
    Effect.gen(function* () {
      const host = oneDrive()

      const error = yield* createOneDriveFile(
        integration('microsoft'),
        {
          parentItemId: 'parent',
          name: 'huge.bin',
          body: { size: oneDriveUploadSessionMaxBytes + 1, stream: Stream.die('never read') }
        },
        budget
      ).pipe(Effect.provide(host.layer), Effect.flip)

      expect(error).toMatchObject({ code: 'response_too_large' })
      expect(host.posts).toEqual([])
    })
  )

  it.effect('a session needs ConnectorHttpClient too: upload_session_required without it', () =>
    Effect.gen(function* () {
      const host = oneDrive({ withoutJsonClient: true })
      const error = yield* create(host).pipe(Effect.flip)

      expect(error).toMatchObject({ code: 'upload_session_required' })
      expect(host.ranges).toEqual([])
    })
  )

  it.effect('the uploadUrl must be on a OneDrive or SharePoint host, whatever its path', () =>
    Effect.gen(function* () {
      const accepted = [
        'https://sn3302.up.1drv.com/up/fe6987415ace7X4e1eF866337',
        'https://api.onedrive.com/rup/abc',
        'https://api.onedrive.com/rup?guid=g',
        'https://my.microsoftpersonalcontent.com/personal/c1d/_api/v2.0/drive/items/x/uploadSession?tempauth=t',
        "https://contoso.sharepoint.com/sites/team/_api/v2.0/drives/b!k6/items/01AH/uploadSession?guid='g'",
        'https://contoso.sharepoint.com/_api/v2.1/drives/b!k6/items/01AH/uploadSession?tempauth=t',
        // Paths are not checked: an unusual one on an allowed host is contacted.
        'https://contoso.sharepoint.com/sites/team/_layouts/15/upload.aspx',
        'https://sn3302.up.1drv.com/download/x',
        'https://api.onedrive.com/v1.0/drive/items/x'
      ]

      const refused = [
        'https://evilsharepoint.com/_api/v2.0/drive/items/x/uploadSession',
        'https://sharepoint.com.evil.com/_api/v2.0/drive/items/x/uploadSession',
        'https://sharepoint.com/_api/v2.0/drive/items/x/uploadSession',
        'http://contoso.sharepoint.com/_api/v2.0/drive/items/x/uploadSession',
        'https://contoso.sharepoint.com:8443/_api/v2.0/drive/items/x/uploadSession',
        'https://user:pass@contoso.sharepoint.com/_api/v2.0/drive/items/x/uploadSession',
        'https://1drv.com.attacker.example/up/x',
        'https://13.107.136.9/up/x'
      ]

      // An accepted URL is contacted (its first range answered 400 here, to stop early).
      for (const uploadUrl of accepted) {
        const host = oneDrive({ uploadUrl, statusAt: 1, status: 400 })
        const error = yield* create(host).pipe(Effect.flip)

        expect(error, uploadUrl).toMatchObject({ code: 'upstream_failed' })
        expect(host.ranges, uploadUrl).toHaveLength(1)
      }

      for (const uploadUrl of refused) {
        const host = oneDrive({ uploadUrl })
        const error = yield* create(host).pipe(Effect.flip)

        expect(error, uploadUrl).toMatchObject({ code: 'network_policy_rejected' })
        expect(host.ranges, uploadUrl).toEqual([])
        expect(host.cancelled, uploadUrl).toEqual([])
      }
    })
  )

  it.effect('an interrupted upload cancels its session', () =>
    Effect.gen(function* () {
      const host = oneDrive({ hangAt: 3 })
      const fiber = yield* Effect.forkChild(create(host))

      yield* Deferred.await(host.reached)
      yield* Fiber.interrupt(fiber)

      expect(host.ranges).toHaveLength(3)
      expect(host.cancelled).toEqual([sessionUrl])
    })
  )

  it.effect('one PUT at exactly the single cap, a session one byte past it, bytes as views', () =>
    Effect.gen(function* () {
      const single = oneDrive()

      yield* createOneDriveFile(
        integration('microsoft'),
        {
          parentItemId: 'parent',
          name: 'big.bin',
          bytes: new Uint8Array(oneDriveSingleUploadMaxBytes)
        },
        budget
      ).pipe(Effect.provide(single.layer))

      expect(single.singles).toEqual([oneDriveSingleUploadMaxBytes])
      expect(single.posts).toEqual([])

      const past = oneDrive()
      const bytes = new Uint8Array(oneDriveSingleUploadMaxBytes + 1)

      yield* createOneDriveFile(
        integration('microsoft'),
        { parentItemId: 'parent', name: 'big.bin', bytes },
        budget
      ).pipe(Effect.provide(past.layer))

      expect(past.singles).toEqual([])
      expect(past.ranges).toHaveLength(
        Math.ceil((oneDriveSingleUploadMaxBytes + 1) / oneDriveUploadSessionRangeBytes)
      )
      // Bytes in hand are sent as views into them, never copied.
      expect(past.views.every(view => view === bytes.buffer)).toBe(true)
    })
  )
})
