import { describe, expect, it } from '@effect/vitest'
import { Data, Effect, Layer, Stream } from 'effect'
import {
  ConnectorBinaryHttpError,
  ConnectorBinaryWriteHttpClient,
  CredentialResolver,
  OAuthCredential,
  makeCredentialBinding,
  makeIntegration
} from '@yolk-sdk/connectors'
import type {
  ConnectorBinaryHttpResponse,
  ConnectorBinaryWriteHttpClientApi,
  ConnectorBinaryWriteHttpRequest,
  ConnectorUploadBody
} from '@yolk-sdk/connectors'
import {
  createDropboxFile,
  dropboxSingleUploadMaxBytes,
  dropboxUploadSessionMaxBytes,
  updateDropboxFile
} from '@yolk-sdk/connectors/dropbox'
import { createOneDriveFile, updateOneDriveFile } from '@yolk-sdk/connectors/microsoft'

// Streamed uploads (`body`): the write port's `requestStream` sends the body as it arrives, so a
// provider write holds a chunk, never the file; a body that fails, or is longer or shorter than
// its size, aborts the one request and the provider stores nothing.

const mebibyte = 1024 * 1024

const chunkBytes = 64 * 1024

class StoreBroke extends Data.TaggedError('StoreBroke') {}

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
  options: { readonly failAfter?: number; readonly declared?: number } = {}
): ConnectorUploadBody<StoreBroke> => {
  const chunks = Stream.range(0, Math.max(0, Math.ceil(size / chunkBytes) - 1)).pipe(
    Stream.map(index => new Uint8Array(Math.min(chunkBytes, size - index * chunkBytes)).fill(7)),
    Stream.filter(chunk => chunk.byteLength > 0)
  )

  return {
    size: options.declared ?? size,
    stream:
      options.failAfter === undefined
        ? chunks
        : chunks.pipe(Stream.take(options.failAfter), Stream.concat(Stream.fail(new StoreBroke())))
  }
}

const metadataResponse = (metadata: object): ConnectorBinaryHttpResponse => ({
  status: 200,
  headers: {},
  bytes: new TextEncoder().encode(JSON.stringify(metadata)),
  bodyComplete: true
})

type Received = {
  readonly url: string
  readonly size: number
  readonly bytes: number
  readonly largestChunk: number
}

/**
 * A provider behind the write port: it reads the streamed body a chunk at a time (keeping only
 * counts) and stores the file only when exactly `size` bytes arrived, as an HTTP server holding
 * the request to its `content-length` does. `answer` gives the metadata of a stored file.
 */
const provider = (
  answer: (size: number) => object,
  options: { readonly streams?: boolean } = {}
) => {
  const stored: Array<Received> = []
  const buffered: Array<ConnectorBinaryWriteHttpRequest> = []

  const request: ConnectorBinaryWriteHttpClientApi['request'] = buffer => {
    buffered.push(buffer)

    return Effect.succeed(metadataResponse(answer(buffer.bytes.byteLength)))
  }

  const requestStream: ConnectorBinaryWriteHttpClientApi['requestStream'] = streamed =>
    streamed.body.stream.pipe(
      Stream.runFold(
        () => ({ bytes: 0, largestChunk: 0 }),
        (seen, chunk) => ({
          bytes: seen.bytes + chunk.byteLength,
          largestChunk: Math.max(seen.largestChunk, chunk.byteLength)
        })
      ),
      Effect.flatMap(seen =>
        seen.bytes === streamed.body.size
          ? Effect.sync(() => {
              stored.push({ url: streamed.url, size: streamed.body.size, ...seen })

              return metadataResponse(answer(seen.bytes))
            })
          : Effect.fail(new ConnectorBinaryHttpError({ code: 'transport_failed' }))
      )
    )

  const port: ConnectorBinaryWriteHttpClientApi =
    options.streams === false ? { request } : { request, requestStream }

  const layer = Layer.mergeAll(
    Layer.succeed(CredentialResolver, {
      resolve: request =>
        Effect.succeed(
          OAuthCredential.make({
            provider: request.integration.connectorId,
            accessToken: 'secret',
            expiresAt: 4e12
          })
        )
    }),
    Layer.succeed(ConnectorBinaryWriteHttpClient, port)
  )

  return { stored, buffered, layer }
}

const dropboxFile = (size: number) => ({ id: 'id:file', name: 'big.bin', rev: 'abcdef123', size })

const oneDriveItem = (size: number) => ({ id: 'item', name: 'big.bin', size, eTag: 'e', file: {} })

const budget = (maxBytes: number) => ({ maxBytes, maxMetadataBytes: 4096, maxErrorBodyBytes: 512 })

describe('streamed uploads', () => {
  it.effect('a 60 MiB Dropbox create streams in one request, a chunk at a time', () =>
    Effect.gen(function* () {
      const size = 60 * mebibyte
      const host = provider(dropboxFile)

      const written = yield* createDropboxFile(
        integration('dropbox'),
        { path: '/big.bin', body: generated(size) },
        budget(dropboxSingleUploadMaxBytes)
      ).pipe(Effect.provide(host.layer))

      expect(written.size).toBe(size)
      expect(host.buffered).toEqual([])
      expect(host.stored).toEqual([
        {
          url: 'https://content.dropboxapi.com/2/files/upload',
          size,
          bytes: size,
          largestChunk: chunkBytes
        }
      ])
    })
  )

  it.effect('a OneDrive create and update stream their bodies', () =>
    Effect.gen(function* () {
      const host = provider(oneDriveItem)

      yield* createOneDriveFile(
        integration('microsoft'),
        { parentItemId: 'parent', name: 'big.bin', body: generated(5 * mebibyte) },
        budget(250_000_000)
      ).pipe(Effect.provide(host.layer))

      yield* updateOneDriveFile(
        integration('microsoft'),
        { itemId: 'item', acknowledgeOverwrite: true, body: generated(3 * mebibyte + 1) },
        budget(250_000_000)
      ).pipe(Effect.provide(host.layer))

      expect(host.stored.map(write => write.bytes)).toEqual([5 * mebibyte, 3 * mebibyte + 1])
      expect(host.buffered).toEqual([])
    })
  )

  it.effect("fails with the body's own error when it breaks midway, storing nothing", () =>
    Effect.gen(function* () {
      const host = provider(dropboxFile)

      const error = yield* updateDropboxFile(
        integration('dropbox'),
        {
          fileId: 'id:file',
          expectedRev: 'abcdef123',
          body: generated(4 * mebibyte, { failAfter: 10 })
        },
        budget(dropboxSingleUploadMaxBytes)
      ).pipe(Effect.provide(host.layer), Effect.flip)

      expect(error).toBeInstanceOf(StoreBroke)
      expect(host.stored).toEqual([])
    })
  )

  it.effect('a body longer or shorter than its size fails partial_content, storing nothing', () =>
    Effect.gen(function* () {
      const host = provider(dropboxFile)

      const write = (body: ConnectorUploadBody<StoreBroke>) =>
        createDropboxFile(integration('dropbox'), { path: '/x.bin', body }, budget(mebibyte)).pipe(
          Effect.provide(host.layer),
          Effect.flip
        )

      const longer = yield* write(generated(200_000, { declared: 100_000 }))
      const shorter = yield* write(generated(100_000, { declared: 200_000 }))

      expect([longer, shorter].map(error => error._tag)).toEqual([
        'ConnectorFileTransferError',
        'ConnectorFileTransferError'
      ])
      expect([longer, shorter]).toMatchObject([
        { code: 'partial_content' },
        { code: 'partial_content' }
      ])
      expect(host.stored).toEqual([])
    })
  )

  it.effect('a body past the session limit, the session port or the budget fails unread', () =>
    Effect.gen(function* () {
      const host = provider(dropboxFile)

      // Declared sizes only: no stream is read.
      const unread = Stream.die('never read')

      const past = yield* createDropboxFile(
        integration('dropbox'),
        { path: '/x.bin', body: { size: dropboxUploadSessionMaxBytes + 1, stream: unread } },
        budget(Number.MAX_SAFE_INTEGER)
      ).pipe(Effect.provide(host.layer), Effect.flip)

      // This host's port has no `uploadSession`.
      const noSession = yield* createOneDriveFile(
        integration('microsoft'),
        { parentItemId: 'p', name: 'x.bin', body: { size: 250_000_001, stream: unread } },
        budget(Number.MAX_SAFE_INTEGER)
      ).pipe(Effect.provide(host.layer), Effect.flip)

      const overBudget = yield* createOneDriveFile(
        integration('microsoft'),
        { parentItemId: 'p', name: 'x.bin', body: { size: 11, stream: unread } },
        budget(10)
      ).pipe(Effect.provide(host.layer), Effect.flip)

      expect([past.code, noSession.code, overBudget.code]).toEqual([
        'response_too_large',
        'upload_session_required',
        'response_too_large'
      ])
      expect(host.stored).toEqual([])
      expect(host.buffered).toEqual([])
    })
  )

  it.effect('a host without requestStream gets the body collected, exactly its size', () =>
    Effect.gen(function* () {
      const host = provider(dropboxFile, { streams: false })

      yield* createDropboxFile(
        integration('dropbox'),
        { path: '/x.bin', body: generated(300_000) },
        budget(mebibyte)
      ).pipe(Effect.provide(host.layer))

      expect(host.buffered.map(request => request.bytes.byteLength)).toEqual([300_000])
    })
  )

  it.effect('bytes in hand still take request, unchanged', () =>
    Effect.gen(function* () {
      const host = provider(dropboxFile)
      const bytes = new Uint8Array([1, 2, 3])

      yield* createDropboxFile(integration('dropbox'), { path: '/x.bin', bytes }, budget(10)).pipe(
        Effect.provide(host.layer)
      )

      expect(host.buffered.map(request => request.bytes)).toEqual([bytes])
      expect(host.stored).toEqual([])
    })
  )
})
