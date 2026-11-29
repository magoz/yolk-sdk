import { Effect, Option, Predicate, Schema, Stream } from 'effect'
import { describe, expect, it } from '@effect/vitest'
import {
  FileBytes,
  FileStored,
  ToolCall,
  ToolFile,
  contentText,
  type ToolFileOutput,
  type ToolResult
} from '@yolk-sdk/agent/protocol'
import {
  EmptyToolParams,
  FileStoreError,
  makeTool,
  provideToolStreamedArgument,
  resolveTools,
  streamedToolArgumentPlaceholder,
  ToolStreamedArgumentError,
  type FileStoreApi
} from '@yolk-sdk/agent/tools'
import type { SandboxApi } from '@yolk-sdk/sandbox'
import { makeFakeSandboxFiles } from '@yolk-sdk/sandbox/testing'
import {
  deleteScopeFiles,
  fileIdFor,
  FileUploadTransportError,
  makeFileToolModule,
  makeObjectStorageFileStore,
  ObjectStorageError,
  type FileUploadTransportApi,
  type ObjectStorageApi,
  type ObjectStorageHead
} from '../src/index.ts'

type StoredObject = ObjectStorageHead & { readonly bytes: Uint8Array }

type MemoryStorage = ObjectStorageApi & {
  readonly objects: Map<string, StoredObject>
  readonly puts: Array<string>
}

const memoryStorage = (): MemoryStorage => {
  const objects = new Map<string, StoredObject>()
  const puts: Array<string> = []

  return {
    objects,
    puts,
    put: ({ key, bytes, contentType, metadata }) =>
      Effect.sync(() => {
        puts.push(key)
        objects.set(key, { bytes, size: bytes.byteLength, contentType, metadata })
      }),
    head: key => Effect.succeed(Option.fromNullishOr(objects.get(key))),
    get: ({ key }) =>
      Option.match(Option.fromNullishOr(objects.get(key)), {
        onNone: () => Effect.fail(new ObjectStorageError({ reason: 'not_found', message: key })),
        onSome: object => Effect.succeed(object.bytes)
      }),
    signGet: ({ key, ttlSeconds, filename }) =>
      Effect.succeed(`https://r2.example/${key}?ttl=${ttlSeconds}&name=${filename}`),
    deletePrefix: prefix =>
      Effect.sync(() => {
        for (const key of objects.keys()) if (key.startsWith(prefix)) objects.delete(key)
      })
  }
}

type Sent = { url: string; headers: ReadonlyArray<readonly [string, string]>; size: number }

const recordingTransport = (
  answer: Effect.Effect<
    { readonly status: number; readonly etag?: string },
    FileUploadTransportError
  >
) => {
  const sent: Array<Sent> = []

  const transport: FileUploadTransportApi = {
    put: ({ url, headers, body }) =>
      Effect.sync(() => sent.push({ url: url.href, headers, size: body.byteLength })).pipe(
        Effect.andThen(answer)
      )
  }

  return { transport, sent }
}

const pdf = new TextEncoder().encode('%PDF-1.7 invoice 225')

const resultText = (result: ToolResult) =>
  Predicate.isString(result.content) ? result.content : contentText(result.content)

describe('object storage file store', () => {
  it.effect('stores once per scope and content, under the scope key', () =>
    Effect.gen(function* () {
      const storage = memoryStorage()
      const store = makeObjectStorageFileStore({ storage, scope: 'ws_1/session_1' })

      const first = yield* store.put({
        bytes: pdf,
        name: 'Faktura 225.pdf',
        mimeType: 'application/pdf'
      })

      const again = yield* store.put({ bytes: pdf, name: 'copy.pdf', mimeType: 'application/pdf' })

      expect(first.fileId).toMatch(/^file_[a-z2-7]{26}$/u)
      expect(again.fileId).toBe(first.fileId)
      expect(again.name).toBe('copy.pdf')
      expect(storage.puts).toEqual([`files/ws_1/session_1/${first.fileId}`])

      const head = yield* store.head(first.fileId)

      expect(Option.getOrUndefined(head)).toMatchObject({
        fileId: first.fileId,
        name: 'Faktura 225.pdf',
        mimeType: 'application/pdf',
        size: pdf.byteLength
      })
    })
  )

  it.effect('derives different ids for the same bytes in different scopes', () =>
    Effect.gen(function* () {
      const storage = memoryStorage()
      const one = makeObjectStorageFileStore({ storage, scope: 'ws_1/session_1' })
      const two = makeObjectStorageFileStore({ storage, scope: 'ws_1/session_2' })

      const a = yield* one.put({ bytes: pdf, name: 'a.pdf', mimeType: 'application/pdf' })
      const b = yield* two.put({ bytes: pdf, name: 'a.pdf', mimeType: 'application/pdf' })

      expect(a.fileId).not.toBe(b.fileId)
      expect(Option.isNone(yield* two.head(a.fileId))).toBe(true)

      const foreign = yield* two.read({ fileId: a.fileId, maxBytes: 1_000 }).pipe(Effect.flip)

      expect(foreign.reason).toBe('not_found')
    })
  )

  it.effect('derives a stable id from scope and content hash', () =>
    Effect.gen(function* () {
      const a = yield* fileIdFor({ scope: 's', sha256Hex: 'ab' })
      const b = yield* fileIdFor({ scope: 's', sha256Hex: 'ab' })
      const c = yield* fileIdFor({ scope: 't', sha256Hex: 'ab' })

      expect(a).toBe(b)
      expect(a).not.toBe(c)
    })
  )

  it.effect('bounds reads and signs links that download under the stored name', () =>
    Effect.gen(function* () {
      const storage = memoryStorage()
      const store = makeObjectStorageFileStore({ storage, scope: 'ws_1/session_1' })
      const file = yield* store.put({ bytes: pdf, name: 'a.pdf', mimeType: 'application/pdf' })

      const tooLarge = yield* store.read({ fileId: file.fileId, maxBytes: 4 }).pipe(Effect.flip)
      const bytes = yield* store.read({ fileId: file.fileId, maxBytes: 1_000 })
      const url = yield* store.signRead({ fileId: file.fileId, ttlSeconds: 60 })

      expect(tooLarge.reason).toBe('too_large')
      expect(bytes).toEqual(pdf)
      expect(url).toBe(`https://r2.example/files/ws_1/session_1/${file.fileId}?ttl=60&name=a.pdf`)
    })
  )

  it.effect('reads malformed ids as missing without touching storage', () =>
    Effect.gen(function* () {
      const storage = memoryStorage()
      const heads: Array<string> = []

      const store = makeObjectStorageFileStore({
        storage: { ...storage, head: key => (heads.push(key), storage.head(key)) },
        scope: 'ws_1/session_1'
      })

      expect(Option.isNone(yield* store.head('../ws_2/session_1/file_x'))).toBe(true)
      expect(
        (yield* store.read({ fileId: 'file_x/..', maxBytes: 1 }).pipe(Effect.flip)).reason
      ).toBe('not_found')
      expect(heads).toEqual([])
    })
  )

  it.effect('stores untrusted names and MIME types safely', () =>
    Effect.gen(function* () {
      const storage = memoryStorage()
      const store = makeObjectStorageFileStore({ storage, scope: 'ws_1/session_1' })

      const file = yield* store.put({
        bytes: pdf,
        name: 'bad\uD800name.pdf',
        mimeType: 'text/html\r\nX-Evil: 1'
      })

      expect(file.name).toBe('bad\uFFFDname.pdf')
      expect(file.mimeType).toBe('application/octet-stream')
    })
  )

  it.effect('rejects unsafe scopes and deletes a scope prefix', () =>
    Effect.gen(function* () {
      const storage = memoryStorage()

      expect(() => makeObjectStorageFileStore({ storage, scope: 'ws_1/../other' })).toThrow()
      expect(() => makeObjectStorageFileStore({ storage, scope: '' })).toThrow()

      const store = makeObjectStorageFileStore({ storage, scope: 'ws_1/session_1' })

      yield* store.put({ bytes: pdf, name: 'a.pdf', mimeType: 'application/pdf' })
      yield* deleteScopeFiles({ storage, scope: 'ws_1/session_1' })

      expect(storage.objects.size).toBe(0)
    })
  )

  it.effect('streams an object a chunk at a time when the storage has getStream', () =>
    Effect.gen(function* () {
      const plain = makeObjectStorageFileStore({
        storage: memoryStorage(),
        scope: 'ws_1/session_1'
      })

      const { storage, events } = streamingStorage()
      const store = makeObjectStorageFileStore({ storage, scope: 'ws_1/session_1' })
      const file = yield* store.put({ bytes: pdf, name: 'a.pdf', mimeType: 'application/pdf' })
      const stream = store.stream

      expect(plain.stream).toBeUndefined()

      if (stream === undefined) return yield* Effect.die(new Error('Expected a streaming store'))

      const read = yield* Effect.scoped(
        stream(file.fileId).pipe(
          Effect.flatMap(opened =>
            opened.body.pipe(
              Stream.runCollect,
              Effect.map(chunks => ({ size: opened.size, chunks }))
            )
          )
        )
      )

      expect(read.size).toBe(pdf.byteLength)
      expect(read.chunks.length).toBeGreaterThan(1)
      expect(Uint8Array.from(read.chunks.flatMap(chunk => Array.from(chunk)))).toEqual(pdf)
      // Opened under its own key, closed with the scope, never read whole.
      expect(events).toEqual([`open:files/ws_1/session_1/${file.fileId}`, 'close'])

      // A missing or malformed id fails as for `read`, before storage opens anything.
      for (const fileId of [`file_${'a'.repeat(26)}`, 'not-a-file-id']) {
        const error = yield* Effect.scoped(stream(fileId)).pipe(Effect.flip)

        expect(error.reason).toBe('not_found')
      }

      expect(events).toHaveLength(2)
    })
  )

  it.effect('fails a stream that reads back other than its stored size', () =>
    Effect.gen(function* () {
      for (const served of [
        (bytes: Uint8Array) => bytes.subarray(0, bytes.byteLength - 1),
        (bytes: Uint8Array) => Uint8Array.from([...bytes, 0])
      ]) {
        const { storage } = streamingStorage(served)
        const store = makeObjectStorageFileStore({ storage, scope: 'ws_1/session_1' })
        const file = yield* store.put({ bytes: pdf, name: 'a.pdf', mimeType: 'application/pdf' })
        const stream = store.stream

        if (stream === undefined) return yield* Effect.die(new Error('Expected a streaming store'))

        const error = yield* Effect.scoped(
          stream(file.fileId).pipe(Effect.flatMap(opened => Stream.runDrain(opened.body)))
        ).pipe(Effect.flip)

        expect(error).toMatchObject({ _tag: 'FileStoreError', reason: 'unavailable' })
      }
    })
  )
})

// `memoryStorage` with `getStream`: the object (or what `served` makes of it) four bytes a chunk,
// its read open until the caller's scope closes. `events` records each open, close and `get`.
const streamingStorage = (served: (bytes: Uint8Array) => Uint8Array = bytes => bytes) => {
  const base = memoryStorage()
  const events: Array<string> = []

  const storage: MemoryStorage = {
    ...base,
    get: input => {
      events.push(`get:${input.key}`)

      return base.get(input)
    },
    getStream: ({ key }) =>
      Option.match(Option.fromNullishOr(base.objects.get(key)), {
        onNone: () => Effect.fail(new ObjectStorageError({ reason: 'not_found', message: key })),
        onSome: object =>
          Effect.acquireRelease(
            Effect.sync(() => {
              events.push(`open:${key}`)

              const bytes = served(object.bytes)

              return Stream.fromIterable(
                Array.from({ length: Math.ceil(bytes.byteLength / 4) }, (_, index) =>
                  bytes.subarray(index * 4, index * 4 + 4)
                )
              )
            }),
            () => Effect.sync(() => events.push('close'))
          )
      })
  }

  return { storage, events }
}

const setup = (transport?: FileUploadTransportApi) =>
  Effect.gen(function* () {
    const storage = memoryStorage()
    const store = makeObjectStorageFileStore({ storage, scope: 'ws_1/session_1' })
    const file = yield* store.put({ bytes: pdf, name: 'a.pdf', mimeType: 'application/pdf' })

    const toolSet = yield* resolveTools(
      [
        transport === undefined
          ? makeFileToolModule<Record<never, never>>({ store })
          : makeFileToolModule<Record<never, never>>({ store, transport })
      ],
      {}
    )

    const call = (name: string, params: unknown) =>
      toolSet.execute(ToolCall.make({ id: 'call_1', name, params }))

    return { file, call, toolSet }
  })

describe('file tools', () => {
  it.effect('uploads the stored bytes with the given headers and reports the status', () =>
    Effect.gen(function* () {
      const { transport, sent } = recordingTransport(Effect.succeed({ status: 200, etag: '"e1"' }))
      const { file, call } = yield* setup(transport)

      const result = yield* call('file_upload', {
        fileId: file.fileId,
        url: 'https://bucket.r2.example/receipt?X-Amz-Signature=secret',
        headers: { 'content-type': 'application/pdf' }
      })

      expect(result.isError).toBeUndefined()
      expect(sent).toEqual([
        {
          url: 'https://bucket.r2.example/receipt?X-Amz-Signature=secret',
          headers: [['content-type', 'application/pdf']],
          size: pdf.byteLength
        }
      ])
      expect(result.structuredContent).toEqual({ status: 200, size: pdf.byteLength, etag: '"e1"' })
      expect(resultText(result)).not.toContain('secret')
    })
  )

  it.effect('refuses non-https URLs, credentials and forbidden headers before sending', () =>
    Effect.gen(function* () {
      const { transport, sent } = recordingTransport(Effect.succeed({ status: 200 }))
      const { file, call } = yield* setup(transport)

      const http = yield* call('file_upload', { fileId: file.fileId, url: 'http://x.example/u' })

      const credentials = yield* call('file_upload', {
        fileId: file.fileId,
        url: 'https://user:pw@x.example/u'
      })

      const header = yield* call('file_upload', {
        fileId: file.fileId,
        url: 'https://x.example/u',
        headers: { Cookie: 'a=b' }
      })

      expect([http, credentials, header].map(result => result.isError)).toEqual([true, true, true])
      expect(sent).toEqual([])
    })
  )

  it.effect('reports rejected and unknown uploads without the URL', () =>
    Effect.gen(function* () {
      const rejected = recordingTransport(Effect.succeed({ status: 403 }))

      const unknown = recordingTransport(
        Effect.fail(new FileUploadTransportError({ reason: 'network', message: 'reset' }))
      )

      const first = yield* setup(rejected.transport)
      const second = yield* setup(unknown.transport)
      const url = 'https://bucket.r2.example/receipt?X-Amz-Signature=secret'

      const denied = yield* first.call('file_upload', { fileId: first.file.fileId, url })
      const lost = yield* second.call('file_upload', { fileId: second.file.fileId, url })

      expect(denied.isError).toBe(true)
      expect(resultText(denied)).toContain('rejected the upload with HTTP 403')
      expect(lost.isError).toBe(true)
      expect(resultText(lost)).toContain('the outcome is unknown')
      expect(resultText(denied) + resultText(lost)).not.toContain('secret')
    })
  )

  it.effect('reports missing files as not found', () =>
    Effect.gen(function* () {
      const { transport } = recordingTransport(Effect.succeed({ status: 200 }))
      const { call } = yield* setup(transport)

      const result = yield* call('file_upload', {
        fileId: 'file_missing',
        url: 'https://x.example/u'
      })

      expect(result.isError).toBe(true)
      expect(resultText(result)).toContain('No file file_missing')
    })
  )

  it.effect('signs a download link with the requested lifetime', () =>
    Effect.gen(function* () {
      const { file, call } = yield* setup()

      const result = yield* call('file_url', { fileId: file.fileId, ttlMinutes: 15 })

      expect(result.structuredContent).toEqual({
        url: `https://r2.example/files/ws_1/session_1/${file.fileId}?ttl=900&name=a.pdf`,
        expiresAt: new Date(900_000).toISOString()
      })
    })
  )

  describe('streamed', () => {
    const fileSize = 3 * 1024 * 1024 + 17
    const chunkBytes = 64 * 1024

    // A stored file of `fileSize` bytes served a chunk per pull; `readCalls` proves `read` unused,
    // `closed` counts the store reads released with their scope.
    const streamingStore = (options: { readonly failAfterChunks?: number } = {}) => {
      const opened: Array<string> = []
      let readCalls = 0
      let closed = 0

      const chunks = Stream.range(0, Math.ceil(fileSize / chunkBytes) - 1).pipe(
        Stream.map(index =>
          new Uint8Array(Math.min(chunkBytes, fileSize - index * chunkBytes)).fill(index % 251)
        )
      )

      const store: FileStoreApi = {
        put: () => Effect.die('unused'),
        head: () => Effect.succeed(Option.none()),
        read: () =>
          Effect.sync(() => {
            readCalls += 1

            return new Uint8Array(0)
          }),
        signRead: () => Effect.die('unused'),
        stream: fileId =>
          Effect.acquireRelease(
            Effect.sync(() => {
              opened.push(fileId)

              return {
                size: fileSize,
                body:
                  options.failAfterChunks === undefined
                    ? chunks
                    : chunks.pipe(
                        Stream.take(options.failAfterChunks),
                        Stream.concat(
                          Stream.fail(
                            new FileStoreError({ reason: 'unavailable', message: 'read broke' })
                          )
                        )
                      )
              }
            }),
            () =>
              Effect.sync(() => {
                closed += 1
              })
          )
      }

      return { store, opened, reads: () => readCalls, closes: () => closed }
    }

    // Counts what arrives a chunk at a time and keeps only the largest chunk it saw.
    const streamingTransport = (status = 201) => {
      const received: Array<{ size: number; bytes: number; largestChunk: number }> = []

      const transport: FileUploadTransportApi = {
        put: () => Effect.die('a streamed upload never sends held bytes'),
        putStream: ({ body }) =>
          body.stream.pipe(
            Stream.runFold(
              () => ({ bytes: 0, largestChunk: 0 }),
              (seen, chunk) => ({
                bytes: seen.bytes + chunk.byteLength,
                largestChunk: Math.max(seen.largestChunk, chunk.byteLength)
              })
            ),
            Effect.tap(seen => Effect.sync(() => received.push({ size: body.size, ...seen }))),
            Effect.as({ status, etag: '"s1"' })
          )
      }

      return { transport, received }
    }

    const streamedCall = (store: FileStoreApi, transport: FileUploadTransportApi) =>
      Effect.gen(function* () {
        const toolSet = yield* resolveTools(
          [makeFileToolModule<Record<never, never>>({ store, transport, maxTransferBytes: 1024 })],
          {}
        )

        return yield* toolSet.execute(
          ToolCall.make({
            id: 'call_1',
            name: 'file_upload',
            params: { fileId: 'file_big', url: 'https://bucket.r2.example/u?sig=secret' }
          })
        )
      })

    it.effect('streams a file past maxTransferBytes a chunk at a time, never read whole', () =>
      Effect.gen(function* () {
        const { store, opened, reads } = streamingStore()
        const { transport, received } = streamingTransport()

        const result = yield* streamedCall(store, transport)

        expect(result.isError).toBeUndefined()
        expect(result.structuredContent).toEqual({ status: 201, size: fileSize, etag: '"s1"' })
        expect(opened).toEqual(['file_big'])
        expect(reads()).toBe(0)
        expect(received).toEqual([{ size: fileSize, bytes: fileSize, largestChunk: chunkBytes }])
      })
    )

    it.effect('fails a read that breaks midway as cut short, not as an unknown outcome', () =>
      Effect.gen(function* () {
        const { store } = streamingStore({ failAfterChunks: 3 })
        const { transport, received } = streamingTransport()

        const result = yield* streamedCall(store, transport)

        expect(result.isError).toBe(true)
        expect(resultText(result)).toContain('the upload was cut short')
        expect(resultText(result)).not.toContain('secret')
        expect(received).toEqual([])
      })
    )

    it.effect("keeps the transport's own failure an unknown outcome", () =>
      Effect.gen(function* () {
        const { store } = streamingStore()

        const transport: FileUploadTransportApi = {
          put: () => Effect.die('unused'),
          putStream: () =>
            Effect.fail(new FileUploadTransportError({ reason: 'network', message: 'reset' }))
        }

        const result = yield* streamedCall(store, transport)

        expect(resultText(result)).toContain('the outcome is unknown')
      })
    )

    it.effect('closes the store read when the transport fails midway', () =>
      Effect.gen(function* () {
        const { store, opened, closes } = streamingStore()
        let pulled = 0

        // The transport takes two chunks, then its connection drops.
        const transport: FileUploadTransportApi = {
          put: () => Effect.die('unused'),
          putStream: ({ body }) =>
            body.stream.pipe(
              Stream.take(2),
              Stream.runForEach(() =>
                Effect.sync(() => {
                  pulled += 1
                })
              ),
              Effect.andThen(
                Effect.fail(new FileUploadTransportError({ reason: 'network', message: 'reset' }))
              )
            )
        }

        const result = yield* streamedCall(store, transport)

        expect(resultText(result)).toContain('the outcome is unknown')
        expect(pulled).toBe(2)
        expect(opened).toEqual(['file_big'])
        expect(closes()).toBe(1)
      })
    )

    it.effect('streams from the bundled object storage store when its storage streams', () =>
      Effect.gen(function* () {
        const { storage, events } = streamingStorage()
        const store = makeObjectStorageFileStore({ storage, scope: 'ws_1/session_1' })
        const file = yield* store.put({ bytes: pdf, name: 'a.pdf', mimeType: 'application/pdf' })
        const { transport, received } = streamingTransport()

        const toolSet = yield* resolveTools(
          [makeFileToolModule<Record<never, never>>({ store, transport, maxTransferBytes: 4 })],
          {}
        )

        const result = yield* toolSet.execute(
          ToolCall.make({
            id: 'call_1',
            name: 'file_upload',
            params: { fileId: file.fileId, url: 'https://bucket.r2.example/u?sig=secret' }
          })
        )

        expect(result.structuredContent).toEqual({
          status: 201,
          size: pdf.byteLength,
          etag: '"s1"'
        })
        expect(received).toEqual([{ size: pdf.byteLength, bytes: pdf.byteLength, largestChunk: 4 }])
        expect(events).toEqual([`open:files/ws_1/session_1/${file.fileId}`, 'close'])
      })
    )

    it.effect('reads whole when only one side streams', () =>
      Effect.gen(function* () {
        const { store, opened, reads } = streamingStore()
        const { transport, sent } = recordingTransport(Effect.succeed({ status: 200 }))

        yield* streamedCall(store, transport)

        expect(opened).toEqual([])
        expect(reads()).toBe(1)
        expect(sent.map(upload => upload.size)).toEqual([0])
      })
    )
  })

  it.effect('leaves file_upload out without a transport', () =>
    Effect.gen(function* () {
      const { toolSet } = yield* setup()

      expect(toolSet.tools.map(tool => tool.name)).toEqual(['file_url', 'file_save'])
    })
  )
})

describe('file_save', () => {
  const saveSetup = (options: { readonly maxTransferBytes?: number } = {}) =>
    Effect.gen(function* () {
      const storage = memoryStorage()
      const store = makeObjectStorageFileStore({ storage, scope: 'ws_1/session_1' })

      const toolSet = yield* resolveTools(
        [makeFileToolModule<Record<never, never>>({ store, ...options })],
        {}
      )

      const call = (params: unknown) =>
        toolSet.execute(ToolCall.make({ id: 'call_1', name: 'file_save', params }))

      return { call, storage, store }
    })

  const totals = JSON.stringify({ total: 225, currency: 'SEK', note: 'déjà' })

  it.effect('stores the content as UTF-8 and returns the file', () =>
    Effect.gen(function* () {
      const { call, store } = yield* saveSetup()
      const bytes = new TextEncoder().encode(totals)

      const result = yield* call({ name: 'totals.json', content: totals })
      const fileId = result.files?.[0]?.fileId ?? ''

      expect(result.isError).toBeUndefined()
      expect(result.structuredContent).toEqual({
        fileId,
        name: 'totals.json',
        mimeType: 'application/json',
        size: bytes.byteLength
      })
      expect(result.files).toEqual([
        { fileId, name: 'totals.json', mimeType: 'application/json', size: bytes.byteLength }
      ])
      expect(resultText(result)).toBe(
        `[file ${fileId}: totals.json, application/json, ${bytes.byteLength} B]`
      )
      expect(yield* store.read({ fileId, maxBytes: 1_000 })).toEqual(bytes)
    })
  )

  it.effect('returns the same fileId for the same content without storing it again', () =>
    Effect.gen(function* () {
      const { call, storage } = yield* saveSetup()

      const first = yield* call({ name: 'totals.json', content: totals })
      const replay = yield* call({ name: 'totals.json', content: totals })
      const other = yield* call({ name: 'totals.json', content: `${totals}\n` })

      expect(replay.files?.[0]?.fileId).toBe(first.files?.[0]?.fileId)
      expect(other.files?.[0]?.fileId).not.toBe(first.files?.[0]?.fileId)
      expect(storage.puts).toHaveLength(2)
    })
  )

  it.effect('reduces the name to one path segment and infers the MIME type', () =>
    Effect.gen(function* () {
      const { call } = yield* saveSetup()

      const traversal = yield* call({ name: '../out/rows.CSV', content: 'a,b\n1,2\n' })
      const blank = yield* call({ name: ' .. ', content: 'plain' })
      const unknown = yield* call({ name: 'notes', content: '# Notes' })
      const explicit = yield* call({ name: 'notes', content: '# Notes', mimeType: 'Text/Markdown' })
      const unsafe = yield* call({ name: 'a.md', content: 'x', mimeType: 'text/html\r\nX-Evil: 1' })

      expect(traversal.structuredContent).toMatchObject({
        name: '.._out_rows.CSV',
        mimeType: 'text/csv'
      })
      expect(blank.structuredContent).toMatchObject({ name: 'file', mimeType: 'text/plain' })
      expect(unknown.structuredContent).toMatchObject({ name: 'notes', mimeType: 'text/plain' })
      expect(explicit.structuredContent).toMatchObject({ mimeType: 'text/markdown' })
      expect(unsafe.structuredContent).toMatchObject({ mimeType: 'application/octet-stream' })
    })
  )

  it.effect('refuses content over maxTransferBytes as invalid input without storing', () =>
    Effect.gen(function* () {
      const { call, storage } = yield* saveSetup({ maxTransferBytes: 8 })

      const fits = yield* call({ name: 'a.txt', content: 'x'.repeat(8) })
      const longer = yield* call({ name: 'b.txt', content: 'x'.repeat(9) })
      // Five code units, ten UTF-8 bytes: the cap counts bytes, not characters.
      const wider = yield* call({ name: 'c.txt', content: 'é'.repeat(5) })

      expect(fits.isError).toBeUndefined()

      for (const result of [longer, wider]) {
        expect(result.isError).toBe(true)
        expect(result.structuredContent).toMatchObject({
          tool: 'file_save',
          reason: 'invalid_input'
        })
        expect(resultText(result)).toContain('larger than 8 B')
      }

      expect(storage.puts).toHaveLength(1)
    })
  )

  it.effect('fails with a ToolError when the store is unavailable', () =>
    Effect.gen(function* () {
      const storage = memoryStorage()

      const store = makeObjectStorageFileStore({
        storage: {
          ...storage,
          put: () => Effect.fail(new ObjectStorageError({ reason: 'unavailable', message: 'down' }))
        },
        scope: 'ws_1/session_1'
      })

      const toolSet = yield* resolveTools([makeFileToolModule<Record<never, never>>({ store })], {})

      const error = yield* toolSet
        .execute(
          ToolCall.make({
            id: 'call_1',
            name: 'file_save',
            params: { name: 'a.json', content: '{}' }
          })
        )
        .pipe(Effect.flip)

      expect(error).toMatchObject({
        _tag: 'ToolError',
        tool: 'file_save',
        message: 'File storage is unavailable.'
      })
    })
  )
})

describe('sandbox file tools', () => {
  const sandboxSetup = Effect.gen(function* () {
    const storage = memoryStorage()
    const store = makeObjectStorageFileStore({ storage, scope: 'ws_1/session_1' })
    const file = yield* store.put({ bytes: pdf, name: 'In voice.pdf', mimeType: 'application/pdf' })
    const sandboxFiles = makeFakeSandboxFiles()

    const sandbox: SandboxApi = {
      run: () => Effect.die(new Error('not used')),
      currentState: Effect.succeed(Option.none()),
      delete: Effect.void,
      writeFile: sandboxFiles.writeFile,
      readFile: sandboxFiles.readFile
    }

    const toolSet = yield* resolveTools(
      [makeFileToolModule<Record<never, never>>({ store, sandbox })],
      {}
    )

    const call = (name: string, params: unknown) =>
      toolSet.execute(ToolCall.make({ id: 'call_1', name, params }))

    return { file, call, sandboxFiles, store, toolSet }
  })

  it.effect('copies a file into the workspace under a per-file directory', () =>
    Effect.gen(function* () {
      const { file, call, sandboxFiles } = yield* sandboxSetup

      const result = yield* call('file_to_sandbox', { fileId: file.fileId })

      const path = `files/${file.fileId}/In voice.pdf`

      expect(result.structuredContent).toEqual({ path, size: pdf.byteLength })
      expect(sandboxFiles.files.get(path)).toEqual(pdf)
    })
  )

  it.effect('turns a workspace file into a file with an inferred type', () =>
    Effect.gen(function* () {
      const { call, sandboxFiles, store } = yield* sandboxSetup
      const report = new TextEncoder().encode('a,b\n1,2\n')

      sandboxFiles.files.set('out/report.csv', report)

      const result = yield* call('file_from_sandbox', { path: 'out/report.csv' })
      const fileId = result.files?.[0]?.fileId ?? ''

      expect(result.structuredContent).toMatchObject({
        name: 'report.csv',
        mimeType: 'text/csv',
        size: report.byteLength
      })
      expect(resultText(result)).toBe(`[file ${fileId}: report.csv, text/csv, 8 B]`)
      expect(yield* store.read({ fileId, maxBytes: 100 })).toEqual(report)
    })
  )

  it.effect('reports missing paths and escapes as model-visible errors', () =>
    Effect.gen(function* () {
      const { call } = yield* sandboxSetup

      const missing = yield* call('file_from_sandbox', { path: 'out/none.csv' })
      const escape = yield* call('file_from_sandbox', { path: '../secret' })

      expect(missing.isError).toBe(true)
      expect(resultText(missing)).toContain('does not exist')
      expect(escape.isError).toBe(true)
      expect(resultText(escape)).toContain('must not escape the workspace')
    })
  )

  it.effect('lists the sandbox tools when the sandbox transfers files', () =>
    Effect.gen(function* () {
      const { toolSet } = yield* sandboxSetup

      expect(toolSet.tools.map(tool => tool.name)).toEqual([
        'file_url',
        'file_save',
        'file_to_sandbox',
        'file_from_sandbox'
      ])
    })
  )
})

describe('stored tool files over object storage', () => {
  const Download = Schema.Struct({ file: ToolFile })

  const download = (file: ToolFileOutput) =>
    makeTool<Record<never, never>, typeof EmptyToolParams, typeof Download>({
      name: 'download',
      description: 'Downloads one file',
      parameters: EmptyToolParams,
      output: Download,
      access: 'read',
      execute: () => Effect.succeed({ output: { file } })
    })

  const runWith = (file: ToolFileOutput, store: FileStoreApi) =>
    Effect.gen(function* () {
      const toolSet = yield* resolveTools(
        [{ id: 'test', tools: [download(file)] }],
        {},
        {
          files: { store }
        }
      )

      return yield* toolSet.execute(ToolCall.make({ id: 'call_1', name: 'download', params: {} }))
    })

  const hex = (bytes: Uint8Array) =>
    Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')

  // A host that streamed the bytes to storage itself: the key and metadata the store would write.
  const writeAsHost = (storage: ObjectStorageApi, scope: string) =>
    Effect.gen(function* () {
      const digest = yield* Effect.promise(() => crypto.subtle.digest('SHA-256', pdf))
      const sha256Hex = hex(new Uint8Array(digest))
      const fileId = yield* fileIdFor({ scope, sha256Hex })

      yield* storage.put({
        key: `files/${scope}/${fileId}`,
        bytes: pdf,
        contentType: 'application/pdf',
        metadata: { name: encodeURIComponent('Faktura 225.pdf'), sha256: sha256Hex }
      })

      return new FileStored({
        fileId,
        name: 'Faktura 225.pdf',
        mimeType: 'application/pdf',
        size: pdf.byteLength
      })
    })

  it.effect('verifies a host-written file as the FileRef captured bytes would get', () =>
    Effect.gen(function* () {
      const storage = memoryStorage()
      const store = makeObjectStorageFileStore({ storage, scope: 'ws_1/session_1' })
      const stored = yield* writeAsHost(storage, 'ws_1/session_1')
      const writes = storage.puts.length
      const verified = yield* runWith(stored, store)

      const captured = yield* runWith(
        new FileBytes({ bytes: pdf, name: 'Faktura 225.pdf', mimeType: 'application/pdf' }),
        makeObjectStorageFileStore({ storage: memoryStorage(), scope: 'ws_1/session_1' })
      )

      expect(verified.structuredContent).toEqual(captured.structuredContent)
      expect(verified.content).toEqual(captured.content)
      expect(verified.files).toEqual(captured.files)
      expect(verified.files?.map(file => file.fileId)).toEqual([stored.fileId])
      expect(storage.puts).toHaveLength(writes)
    })
  )

  it.effect("answers another scope's file as not found through the store's own scope", () =>
    Effect.gen(function* () {
      const storage = memoryStorage()
      const stored = yield* writeAsHost(storage, 'ws_1/session_1')
      const other = makeObjectStorageFileStore({ storage, scope: 'ws_1/session_2' })
      const result = yield* runWith(stored, other)

      expect(result.structuredContent).toEqual({
        file: { unavailable: 'not found', name: 'Faktura 225.pdf', mimeType: 'application/pdf' }
      })
      expect(result.files).toBeUndefined()
    })
  )

  it.effect('answers a file that was never written as not found', () =>
    Effect.gen(function* () {
      const storage = memoryStorage()
      const stored = yield* writeAsHost(memoryStorage(), 'ws_1/session_1')
      const store = makeObjectStorageFileStore({ storage, scope: 'ws_1/session_1' })
      const result = yield* runWith(stored, store)

      expect(result.structuredContent).toMatchObject({ file: { unavailable: 'not found' } })
      expect(resultText(result)).toContain('[file not captured (not found): Faktura 225.pdf')
    })
  )
})

describe("file_save with streamed content (a script's, beside its call)", () => {
  const text = `${'déjà vu, '.repeat(9000)}🙂`
  const encoded = new TextEncoder().encode(text)

  // The content's bytes in 4 KiB chunks, as code mode's executor delivers them.
  const chunks = Array.from({ length: Math.ceil(encoded.byteLength / 4096) }, (_, index) =>
    encoded.slice(index * 4096, (index + 1) * 4096)
  )

  const streamedCall = (size: number) =>
    ToolCall.make({
      id: 'call_1',
      name: 'file_save',
      params: { name: 'notes.txt', content: streamedToolArgumentPlaceholder(size) }
    })

  const beside = (stream: Stream.Stream<Uint8Array, ToolStreamedArgumentError>, size: number) =>
    provideToolStreamedArgument({ callId: 'call_1', field: 'content', size, stream })

  /** A store whose `putStream` records the chunks it got, then `put`s what they make. */
  const streamingStore = (storage: MemoryStorage) => {
    const store = makeObjectStorageFileStore({ storage, scope: 'ws_1/session_1' })
    const received: Array<number> = []

    const streaming: FileStoreApi = {
      ...store,
      putStream: ({ name, mimeType, body }) =>
        body.stream.pipe(
          Stream.runFold(
            () => new Uint8Array(0),
            (whole, chunk) => {
              received.push(chunk.byteLength)

              const next = new Uint8Array(whole.byteLength + chunk.byteLength)

              next.set(whole)
              next.set(chunk, whole.byteLength)

              return next
            }
          ),
          Effect.flatMap(bytes => store.put({ bytes, name, mimeType }))
        )
    }

    return { store: streaming, received }
  }

  const tools = (store: FileStoreApi, maxTransferBytes?: number) =>
    resolveTools(
      [
        makeFileToolModule<Record<never, never>>(
          maxTransferBytes === undefined ? { store } : { store, maxTransferBytes }
        )
      ],
      {}
    )

  it.effect("saves it through the store's putStream as the file put answers for it", () =>
    Effect.gen(function* () {
      const storage = memoryStorage()
      const { store, received } = streamingStore(storage)
      const toolSet = yield* tools(store)

      const streamed = yield* toolSet
        .execute(streamedCall(encoded.byteLength))
        .pipe(beside(Stream.fromIterable(chunks), encoded.byteLength))

      const whole = yield* toolSet.execute(
        ToolCall.make({
          id: 'call_2',
          name: 'file_save',
          params: { name: 'notes.txt', content: text }
        })
      )

      expect(streamed.isError).toBeUndefined()
      expect(streamed.structuredContent).toMatchObject({
        name: 'notes.txt',
        mimeType: 'text/plain',
        size: encoded.byteLength
      })
      expect(streamed.files?.[0]?.fileId).toBe(whole.files?.[0]?.fileId)
      expect(received).toEqual(chunks.map(chunk => chunk.byteLength))
    })
  )

  it.effect(
    'without putStream, reads it whole within maxTransferBytes, else refuses it unread',
    () =>
      Effect.gen(function* () {
        const storage = memoryStorage()
        const store = makeObjectStorageFileStore({ storage, scope: 'ws_1/session_1' })
        const toolSet = yield* tools(store, encoded.byteLength)

        const fits = yield* toolSet
          .execute(streamedCall(encoded.byteLength))
          .pipe(beside(Stream.fromIterable(chunks), encoded.byteLength))

        const larger = yield* toolSet
          .execute(streamedCall(encoded.byteLength + 1))
          .pipe(beside(Stream.die('read'), encoded.byteLength + 1))

        expect(fits.structuredContent).toMatchObject({ size: encoded.byteLength })
        expect(yield* store.read({ fileId: fits.files?.[0]?.fileId ?? '', maxBytes: 1e6 })).toEqual(
          encoded
        )
        expect(larger).toMatchObject({
          isError: true,
          structuredContent: { reason: 'invalid_input' }
        })
        expect(resultText(larger)).toContain('larger than')
        expect(storage.puts).toHaveLength(1)
      })
  )

  it.effect('saves nothing when the stream is cut, with putStream or without', () =>
    Effect.gen(function* () {
      const cut = Stream.concat(
        Stream.fromIterable(chunks.slice(0, 2)),
        Stream.fail(new ToolStreamedArgumentError({ message: 'The script stopped.' }))
      )

      const storage = memoryStorage()
      const streaming = yield* tools(streamingStore(storage).store)
      const plain = yield* tools(makeObjectStorageFileStore({ storage, scope: 'ws_1/session_1' }))

      for (const toolSet of [streaming, plain]) {
        const result = yield* toolSet
          .execute(streamedCall(encoded.byteLength))
          .pipe(beside(cut, encoded.byteLength))

        expect(result).toMatchObject({
          isError: true,
          structuredContent: { reason: 'unavailable' }
        })
        expect(resultText(result)).toContain('nothing was saved')
      }

      expect(storage.puts).toEqual([])
    })
  )

  it.effect('refuses a placeholder with no stream beside the call', () =>
    Effect.gen(function* () {
      const storage = memoryStorage()
      const toolSet = yield* tools(streamingStore(storage).store)

      const alone = yield* toolSet.execute(streamedCall(5))

      const otherCall = yield* toolSet.execute(streamedCall(5)).pipe(
        provideToolStreamedArgument({
          callId: 'call_9',
          field: 'content',
          size: 5,
          stream: Stream.make(new Uint8Array(5))
        })
      )

      for (const result of [alone, otherCall]) {
        expect(result).toMatchObject({
          isError: true,
          structuredContent: { reason: 'invalid_input' }
        })
        expect(resultText(result)).toContain('did not reach this call')
      }

      expect(storage.puts).toEqual([])
    })
  )
})
