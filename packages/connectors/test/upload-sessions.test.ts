import { describe, expect, it } from '@effect/vitest'
import { Data, Effect, Layer, Stream } from 'effect'
import {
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
  dropboxUploadSessionPartBytes,
  updateDropboxFile
} from '@yolk-sdk/connectors/dropbox'
import {
  createOneDriveFile,
  oneDriveSingleUploadMaxBytes,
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

/** Dropbox's content host for sessions: records each call (never the bytes) and answers it. */
const dropbox = (options: { readonly finishStatus?: number } = {}) => {
  const calls: Array<DropboxCall> = []

  const request = (sent: ConnectorBinaryWriteHttpRequest) =>
    Effect.sync(() => {
      const endpoint = sent.url.replace('https://content.dropboxapi.com/2/files/', '')
      const arg: unknown = JSON.parse(sent.headers['dropbox-api-arg'] ?? 'null')

      calls.push({ endpoint, arg, bytes: sent.bytes.byteLength })

      if (endpoint === 'upload_session/start') return answer({ session_id: 'sess-1' })

      if (endpoint === 'upload_session/append_v2') return answer(null)

      const total = calls.reduce((sum, call) => sum + call.bytes, 0)

      return options.finishStatus === undefined
        ? answer({ id: 'id:file', name: 'big.bin', rev: 'abcdef123', size: total })
        : answer({ error_summary: 'path/conflict' }, options.finishStatus)
    })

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
})

const sessionUrl =
  'https://contoso-my.sharepoint.com/personal/u/_api/v2.0/drive/items/x/uploadSession?guid=g&tempauth=SECRET'

type Range = { readonly range: string; readonly bytes: number; readonly authorized: boolean }

/** Graph and a OneDrive upload session: records the JSON POSTs and the ranges (counts only). */
const oneDrive = (options: { readonly uploadUrl?: string; readonly wrongNextAt?: number } = {}) => {
  const posts: Array<ConnectorHttpRequest> = []
  const ranges: Array<Range> = []
  const cancelled: Array<string> = []

  const session = (request: ConnectorBinaryUploadSessionRequest) =>
    Effect.sync((): ConnectorBinaryHttpResponse => {
      if (request.method === 'DELETE') {
        cancelled.push(request.url)

        return { status: 204, headers: {}, bytes: new Uint8Array(0), bodyComplete: true }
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

      if (end === undefined || total === undefined) return answer({}, 400)

      if (end + 1 < total) {
        const next = ranges.length === options.wrongNextAt ? 0 : end + 1

        return answer({ nextExpectedRanges: [`${next}-`] }, 202)
      }

      return answer({ id: 'item', name: 'big.bin', size: total, eTag: 'e', file: {} }, 201)
    })

  const layer = Layer.mergeAll(
    credentials,
    Layer.succeed(ConnectorHttpClient, {
      request: request =>
        Effect.sync(() => {
          posts.push(request)

          return ConnectorHttpResponse.make({
            status: 200,
            headers: {},
            body: JSON.stringify({
              uploadUrl: options.uploadUrl ?? sessionUrl,
              nextExpectedRanges: ['0-']
            })
          })
        })
    }),
    Layer.succeed(ConnectorBinaryWriteHttpClient, {
      request: () => Effect.die('a session range never goes through request'),
      uploadSession: session
    })
  )

  return { posts, ranges, cancelled, layer }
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
})
