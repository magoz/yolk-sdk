import { Cause, Effect, Exit, Layer, Option, Predicate, Stream } from 'effect'
import * as Schema from 'effect/Schema'
import { HttpClient, type HttpClientRequest, HttpClientResponse } from 'effect/http'
import { assert, describe, expect, it } from '@effect/vitest'
import { FileDescriptor, refAttachmentSource } from '@yolk-sdk/agent/protocol'
import { makeToolFileCapture, type FileStoreApi } from '@yolk-sdk/agent/tools'
import { McpResultFileStoreError, type McpResultFileSink } from '../../src/client'
import {
  makeJsonScanner,
  makeSseScanner,
  ScanAction
} from '../../src/client/result-scan-internal.ts'
import { callOnce } from './one-connection.ts'

// Streamed result files (ADR 0021): a remote call's large file blocks leave the response as it
// arrives, so the response, its base64 and the file are never whole in memory.

const encoder = new TextEncoder()

const completeOnce = (input: Parameters<typeof callOnce>[0]) =>
  Effect.map(callOnce(input), outcome => {
    assert(Predicate.isTagged(outcome, 'Complete'))

    return outcome.result
  })

const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64')

const concat = (chunks: ReadonlyArray<Uint8Array>) => {
  const bytes = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.byteLength, 0))
  let at = 0

  for (const chunk of chunks) {
    bytes.set(chunk, at)
    at += chunk.byteLength
  }

  return bytes
}

/** Runs a scanner over `body` cut into `size`-byte chunks: its text, files and failure. */
const scanInChunks = (
  scanner: { readonly feed: (bytes: Uint8Array, actions: Array<ScanAction>) => unknown },
  body: Uint8Array,
  size: number
) => {
  const out: Array<Uint8Array> = []
  const files: Array<{ token: string; bytes: Array<Uint8Array>; end?: string }> = []
  let failure: unknown

  for (let at = 0; at < body.byteLength && failure === undefined; at += size) {
    const actions: Array<ScanAction> = []

    failure = scanner.feed(body.subarray(at, at + size), actions)

    for (const action of actions)
      ScanAction.$match(action, {
        Out: ({ bytes }) => {
          out.push(bytes.slice())
        },
        Whole: () => {},
        Open: ({ token }) => {
          files.push({ token, bytes: [] })
        },
        Data: ({ bytes }) => {
          files.at(-1)?.bytes.push(bytes.slice())
        },
        Close: ({ end }) => {
          const file = files.at(-1)

          if (file !== undefined) file.end = end
        }
      })
  }

  return {
    text: new TextDecoder().decode(concat(out)),
    files: files.map(file => ({ token: file.token, bytes: concat(file.bytes), end: file.end })),
    failure
  }
}

const tokens = () => {
  let count = 0

  return () => {
    count++

    return `TOKEN${count}AAA`
  }
}

const jsonScanner = (minStreamedChars = 8, minStreamedTextChars = minStreamedChars) =>
  makeJsonScanner({ minStreamedChars, minStreamedTextChars, token: tokens() })

const image = Uint8Array.from({ length: 300 }, (_, index) => (index * 7) % 256)

const response = (content: ReadonlyArray<unknown>, structuredContent?: unknown) =>
  encoder.encode(JSON.stringify({ jsonrpc: '2.0', id: 3, result: { content, structuredContent } }))

describe('the result scan', () => {
  it('diverts a file block string past the bound, whatever the chunks', () => {
    const body = response([
      { type: 'text', text: 'Here: "data" \\" {[' },
      { type: 'image', data: base64(image), mimeType: 'image/png' },
      { type: 'resource', resource: { uri: 'file:///a.bin', blob: base64(image) } }
    ])

    for (const size of [1, 2, 3, 7, 64, body.byteLength]) {
      // The text block is shorter than the bound: it stays.
      const scanned = scanInChunks(jsonScanner(64), body, size)

      expect(scanned.failure).toBeUndefined()
      expect(scanned.files.map(file => file.end)).toEqual(['valid', 'valid'])
      expect(scanned.files.map(file => [...file.bytes])).toEqual([[...image], [...image]])
      expect(JSON.parse(scanned.text)).toEqual({
        jsonrpc: '2.0',
        id: 3,
        result: {
          content: [
            { type: 'text', text: 'Here: "data" \\" {[' },
            { type: 'image', data: 'TOKEN1AAA', mimeType: 'image/png' },
            { type: 'resource', resource: { uri: 'file:///a.bin', blob: 'TOKEN2AAA' } }
          ]
        }
      })
    }
  })

  it('passes a short file string and every other string on unchanged', () => {
    const body = response(
      [
        { type: 'image', data: 'AAAA', mimeType: 'image/png' },
        { type: 'text', text: 'short', data: 'x' },
        { type: 'resource', resource: { uri: 'file:///a.txt', text: 'short too' } }
      ],
      { data: base64(image), content: [{ data: base64(image) }] }
    )

    for (const size of [1, 5, body.byteLength]) {
      const scanned = scanInChunks(jsonScanner(16), body, size)

      expect(scanned.files).toEqual([])
      expect(scanned.text).toBe(new TextDecoder().decode(body))
    }
  })

  it('reads JSON escapes and whitespace as atob does, and refuses what atob refuses', () => {
    const escaped = base64(image).replaceAll('/', '\\/').replace('A', '\\u0041')
    const wrapped = `${base64(image).slice(0, 40)}\\n${base64(image).slice(40)}`

    const text = (data: string) =>
      encoder.encode(
        `{"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"image","data":"${data}","mimeType":"image/png"}]}}`
      )

    for (const data of [escaped, wrapped]) {
      const scanned = scanInChunks(jsonScanner(), text(data), 3)

      expect(scanned.files.map(file => file.end)).toEqual(['valid'])
      expect([...(scanned.files[0]?.bytes ?? [])]).toEqual([...image])
    }

    for (const data of ['AAAAAAAAA', 'AAAAAAA=A', 'AAAAAA===', 'AAAA-AAAA', 'AAAAAAA==']) {
      expect(scanInChunks(jsonScanner(4), text(data), 2).files.map(file => file.end)).toEqual([
        'invalid'
      ])
    }

    for (const data of ['AAAAAAAAAA==', 'AAAAAAAAAAA=', 'AAAAAAAAAAA', 'AAAA AAAA']) {
      expect(scanInChunks(jsonScanner(4), text(data), 2).files.map(file => file.end)).toEqual([
        'valid'
      ])
    }
  })

  it("diverts a long text as the UTF-8 the SDK's parse reads, whatever the chunks", () => {
    // Escapes (an escaped surrogate pair, a lone surrogate, `\u` of every width), raw UTF-8 of
    // every length, and a raw byte that is no UTF-8: each must read as `response.json()` reads it.
    const text =
      'Tab\\t \\"quoted\\" \\\\ \\/ caf\\u00e9 \\u20ac \\ud83d\\ude00 lone \\ud83d! low \\ude00 ' +
      'raw é € 😀 '

    const json = (body: string) =>
      concat([
        encoder.encode(`{"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text","text":"`),
        encoder.encode(body),
        // A cut sequence then an ASCII escape: the escape joins the raw run (one U+FFFD, then tab).
        Uint8Array.from([0xe2, 0x82]),
        encoder.encode('\\t after the cut '),
        encoder.encode(body),
        Uint8Array.from([0xff, 0xe2, 0x82]),
        encoder.encode(
          `"},{"type":"resource","resource":{"uri":"file:///r.md","mimeType":"text/markdown","text":"${body}"}}]}}`
        )
      ])

    const body = json(text.repeat(4))
    const parsed = JSON.parse(new TextDecoder().decode(body))

    for (const size of [1, 2, 3, 5, 7, 13, 64, body.byteLength]) {
      const scanned = scanInChunks(jsonScanner(32), body, size)

      expect(scanned.failure).toBeUndefined()
      expect(scanned.files.map(file => file.end)).toEqual(['valid', 'valid'])
      expect(scanned.files.map(file => [...file.bytes])).toEqual([
        [...encoder.encode(parsed.result.content[0].text)],
        [...encoder.encode(parsed.result.content[1].resource.text)]
      ])
      expect(JSON.parse(scanned.text).result.content).toEqual([
        { type: 'text', text: 'TOKEN1AAA' },
        {
          type: 'resource',
          resource: { uri: 'file:///r.md', mimeType: 'text/markdown', text: 'TOKEN2AAA' }
        }
      ])
    }
  })

  it('holds texts to their own threshold, base64 to its own', () => {
    const shortText = 'a'.repeat(500)
    const longText = 'b'.repeat(5000)

    const body = response([
      { type: 'text', text: shortText },
      { type: 'image', data: base64(image), mimeType: 'image/png' },
      { type: 'resource', resource: { uri: 'file:///r.txt', text: longText } }
    ])

    for (const size of [1, 7, 512, body.byteLength]) {
      const scanned = scanInChunks(jsonScanner(64, 4096), body, size)

      expect(scanned.failure).toBeUndefined()
      expect(scanned.files.map(file => file.bytes.byteLength)).toEqual([300, 5000])
      expect(JSON.parse(scanned.text).result.content).toEqual([
        { type: 'text', text: shortText },
        { type: 'image', data: 'TOKEN1AAA', mimeType: 'image/png' },
        { type: 'resource', resource: { uri: 'file:///r.txt', text: 'TOKEN2AAA' } }
      ])
    }
  })

  it('keeps a string of exactly its threshold, diverts one byte more', () => {
    for (const [text, files] of [
      ['x'.repeat(64), 0],
      ['x'.repeat(65), 1]
    ] as const) {
      const scanned = scanInChunks(jsonScanner(8, 64), response([{ type: 'text', text }]), 5)

      expect(scanned.files).toHaveLength(files)
    }
  })

  it('holds a candidate in a buffer never past the larger threshold, from one byte', () => {
    // Thresholds that are no power of two: doubling would pass them.
    const scanner = jsonScanner(10, 5000)

    scanInChunks(scanner, response([{ type: 'text', text: 'y'.repeat(4999) }]), 997)

    expect(scanner.heldCapacity()).toBeLessThanOrEqual(5000)

    // A direct caller's zero threshold for base64 still holds a short text whole.
    const zero = jsonScanner(0, 100)
    const scanned = scanInChunks(zero, response([{ type: 'text', text: 'hello' }]), 1)

    expect(scanned.files).toEqual([])
    expect(JSON.parse(scanned.text).result.content).toEqual([{ type: 'text', text: 'hello' }])
  })

  it('fails on a malformed escape in a diverted text', () => {
    const body = encoder.encode(
      `{"result":{"content":[{"type":"text","text":"${'x'.repeat(40)}\\u12G4"}]}}`
    )

    expect(scanInChunks(jsonScanner(8), body, 3).failure).toBe('invalid_json')
  })

  it('fails on a raw control byte in a diverted string, as JSON.parse would', () => {
    const body = encoder.encode(
      `{"result":{"content":[{"type":"image","data":"${base64(image)}\u0001"}]}}`
    )

    expect(scanInChunks(jsonScanner(), body, 16).failure).toBe('invalid_json')
  })

  it("rewrites an SSE event's data lines in place, its other lines as they came", () => {
    const json = new TextDecoder().decode(
      response([{ type: 'image', data: base64(image), mimeType: 'image/png' }])
    )

    const split = json.indexOf('"content"')

    const body = encoder.encode(
      `: comment\r\nevent: message\r\nid: 7\r\ndata: ${json.slice(0, split)}\r\ndata:${json.slice(split)}\r\n\r\n` +
        `data: {"jsonrpc":"2.0","method":"notifications/progress"}\n\n`
    )

    for (const size of [1, 4, body.byteLength]) {
      const scanned = scanInChunks(
        makeSseScanner({ minStreamedChars: 8, minStreamedTextChars: 8, token: tokens() }),
        body,
        size
      )

      expect(scanned.failure).toBeUndefined()
      expect(scanned.files.map(file => file.end)).toEqual(['valid'])
      expect(scanned.text).toBe(
        `: comment\r\nevent: message\r\nid: 7\r\ndata: ${json.slice(0, split)}\r\ndata:${json
          .slice(split)
          .replace(base64(image), 'TOKEN1AAA')}\r\n\r\n` +
          `data: {"jsonrpc":"2.0","method":"notifications/progress"}\n\n`
      )
    }
  })

  it('holds an SSE answer to each threshold too', () => {
    const shortText = 'a'.repeat(500)

    const json = JSON.stringify({
      result: {
        content: [
          { type: 'text', text: shortText },
          { type: 'image', data: base64(image), mimeType: 'image/png' }
        ]
      }
    })

    const body = encoder.encode(`event: message\ndata: ${json}\n\n`)

    for (const size of [1, 9, body.byteLength]) {
      const scanned = scanInChunks(
        makeSseScanner({ minStreamedChars: 64, minStreamedTextChars: 4096, token: tokens() }),
        body,
        size
      )

      expect(scanned.files.map(file => file.bytes.byteLength)).toEqual([300])
      expect(scanned.text).toContain(`"text":"${shortText}"`)
    }
  })

  it('closes a file cut by the end of its SSE event', () => {
    const body = encoder.encode(
      `data: {"result":{"content":[{"type":"image","data":"${base64(image)}\n\n`
    )

    const scanned = scanInChunks(
      makeSseScanner({ minStreamedChars: 8, minStreamedTextChars: 8, token: tokens() }),
      body,
      9
    )

    expect(scanned.files.map(file => file.end)).toEqual(['cut'])
  })
})

// A remote server: the modern era (`server/discover`), one tool, and `tools/call` answered with the
// body `answer` gives (streamed as it is pulled).
type Answer = {
  readonly contentType: string
  readonly body: () => ReadableStream<Uint8Array>
}

const decodeRequest = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
      method: Schema.String
    })
  )
)

const requestMessage = (body: HttpClientRequest.HttpClientRequest['body']) =>
  Predicate.isTagged(body, 'Uint8Array')
    ? decodeRequest(new TextDecoder().decode(body.body))
    : Option.none()

const jsonAnswer = (id: unknown, result: object) =>
  JSON.stringify({ jsonrpc: '2.0', id, result: { resultType: 'complete', ...result } })

const remoteLayer = (
  call: (id: unknown) => Answer,
  tools: ReadonlyArray<object> = [{ name: 'render', inputSchema: { type: 'object' } }]
): Layer.Layer<HttpClient.HttpClient> =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(request =>
      Effect.sync(() => {
        const message = requestMessage(request.body)

        if (Option.isNone(message))
          return HttpClientResponse.fromWeb(request, new Response(null, { status: 405 }))

        const { id, method } = message.value

        if (id === undefined)
          return HttpClientResponse.fromWeb(request, new Response(null, { status: 202 }))

        const json = (text: string) =>
          HttpClientResponse.fromWeb(
            request,
            new Response(text, { status: 200, headers: { 'content-type': 'application/json' } })
          )

        if (method === 'server/discover')
          return json(
            jsonAnswer(id, {
              supportedVersions: ['2026-07-28'],
              capabilities: { tools: {} },
              ttlMs: 0,
              cacheScope: 'private',
              _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'remote', version: '0' } }
            })
          )

        if (method === 'tools/list')
          return json(jsonAnswer(id, { ttlMs: 0, cacheScope: 'private', tools }))

        const answer = call(id)

        return HttpClientResponse.fromWeb(
          request,
          new Response(answer.body(), {
            status: 200,
            headers: { 'content-type': answer.contentType }
          })
        )
      })
    )
  )

/** A body made a chunk per pull; `pulled()` counts how many chunks the client asked for. */
const pulledBody = (chunks: number, chunk: (index: number) => Uint8Array, cutAt?: number) => {
  let index = 0

  return new ReadableStream<Uint8Array>({
    pull: controller => {
      if (cutAt !== undefined && index === cutAt) {
        controller.error(new Error('connection reset'))

        return
      }

      if (index >= chunks) {
        controller.close()

        return
      }

      controller.enqueue(chunk(index))
      index++
    }
  })
}

const mebibyte = 1024 * 1024

/** File chunks of 48 KiB (a multiple of 3, so each one's base64 stands alone). */
const fileChunkBytes = 48 * 1024

const fileChunk = (index: number) => new Uint8Array(fileChunkBytes).fill(index % 251)

const imageResponseChunks = (id: unknown, fileChunks: number) => (index: number) =>
  index === 0
    ? encoder.encode(
        `{"jsonrpc":"2.0","id":${JSON.stringify(id)},"result":{"resultType":"complete","content":[{"type":"text","text":"Rendered"},{"type":"image","data":"`
      )
    : index === fileChunks + 1
      ? encoder.encode('","mimeType":"image/png"}]}}')
      : encoder.encode(base64(fileChunk(index - 1)))

/**
 * A sink that takes each chunk as it comes and keeps none of it (counting how many decoded bytes
 * the scan produced that it has not taken yet), staging them under `file_<n>`; the store answers
 * what it committed.
 */
const meteredSink = (overrides: Partial<McpResultFileSink> = {}) => {
  const committed = new Map<string, FileDescriptor>()
  const events: Array<string> = []
  let staged = 0

  const sink: McpResultFileSink = {
    maxInlineBytes: mebibyte,
    stage: body =>
      Effect.gen(function* () {
        staged++

        const fileId = `file_${staged}`
        let size = 0

        yield* Effect.addFinalizer(() => Effect.sync(() => events.push(`release ${fileId}`)))
        yield* body.pipe(
          Stream.runForEach(chunk =>
            Effect.sync(() => {
              size += chunk.byteLength
            })
          ),
          Effect.tapError(error => Effect.sync(() => events.push(`body ${error.reason}`)))
        )
        events.push(`staged ${fileId} ${size}`)

        return {
          size,
          commit: ({ name, mimeType }) =>
            Effect.sync(() => {
              events.push(`commit ${fileId} ${name} ${mimeType}`)
              committed.set(fileId, FileDescriptor.make({ fileId, name, mimeType, size }))

              return { fileId }
            })
        }
      }),
    ...overrides
  }

  const store: FileStoreApi = {
    put: ({ bytes, name, mimeType }) =>
      Effect.succeed(
        FileDescriptor.make({ fileId: 'file_held', name, mimeType, size: bytes.byteLength })
      ),
    head: fileId => Effect.succeed(Option.fromUndefinedOr(committed.get(fileId))),
    read: () => Effect.succeed(new Uint8Array()),
    signRead: ({ fileId }) => Effect.succeed(`https://files.example/${fileId}`)
  }

  return { sink, store, events, committed }
}

const config = { name: 'remote', type: 'remote' as const, url: 'https://example.com/mcp' }

const options = {
  timeoutMs: 60_000,
  securityPolicy: { allowLocalServers: false, allowDevHttpLocalhost: false }
}

describe('remote calls with streamed result files', () => {
  it.effect(
    'a 60 MiB image block streams to the sink, never whole, and becomes its stored file',
    () =>
      Effect.gen(function* () {
        const fileChunks = (60 * mebibyte) / fileChunkBytes
        const metered = meteredSink()
        let produced = 0
        let taken = 0
        let highWater = 0

        const sink: McpResultFileSink = {
          ...metered.sink,
          stage: body =>
            metered.sink.stage(
              body.pipe(
                Stream.tap(chunk =>
                  Effect.sync(() => {
                    taken += chunk.byteLength
                  })
                )
              )
            )
        }

        const layer = remoteLayer(id => ({
          contentType: 'application/json',
          body: () =>
            pulledBody(fileChunks + 2, index => {
              if (index > 0 && index <= fileChunks) produced += fileChunkBytes

              highWater = Math.max(highWater, produced - taken)

              return imageResponseChunks(id, fileChunks)(index)
            })
        }))

        const outcome = yield* callOnce({
          config,
          mcpToolName: 'render',
          toolCallId: 'call_1',
          params: {},
          options,
          files: sink,
          fileCapture: makeToolFileCapture({ store: metered.store })
        }).pipe(Effect.provide(layer))

        assert(Predicate.isTagged(outcome, 'Complete'))

        const size = fileChunks * fileChunkBytes
        const file = { fileId: 'file_1', name: 'image', mimeType: 'image/png', size }

        expect(outcome.result.structuredContent).toEqual({ value: 'Rendered', files: [file] })
        expect(outcome.result.files).toEqual([FileDescriptor.make(file)])
        expect(outcome.result.content).toMatchObject([
          { _tag: 'Text', text: 'Rendered' },
          { _tag: 'Image', source: refAttachmentSource('file_1'), mimeType: 'image/png' },
          { _tag: 'File', source: refAttachmentSource('file_1') }
        ])
        expect(metered.events).toEqual([
          `staged file_1 ${size}`,
          'commit file_1 image image/png',
          'release file_1'
        ])
        // Never the file: what the scan decoded and the sink did not take yet, the chunks in flight
        // (the body's own stream buffers, the scan's, the sink's one-chunk queue) at most.
        expect(highWater).toBeLessThanOrEqual(8 * fileChunkBytes)
      }),
    120_000
  )

  it.effect(
    'a 60 MiB text block streams to the sink as UTF-8, never whole; the model reads a preview',
    () =>
      Effect.gen(function* () {
        // About 48 KiB of text a chunk, escapes and multi-byte characters included.
        const line = 'Row "quoted" with a\ttab, café, € and 😀\n'
        const chunkText = line.repeat(Math.floor((48 * 1024) / line.length))
        const chunkJson = encoder.encode(JSON.stringify(chunkText).slice(1, -1))
        const chunkUtf8 = encoder.encode(chunkText)
        const chunks = Math.ceil((60 * mebibyte) / chunkUtf8.byteLength)
        const metered = meteredSink()
        let produced = 0
        let taken = 0
        let highWater = 0

        const sink: McpResultFileSink = {
          ...metered.sink,
          stage: body =>
            metered.sink.stage(
              body.pipe(
                Stream.tap(chunk =>
                  Effect.sync(() => {
                    taken += chunk.byteLength
                  })
                )
              )
            )
        }

        const layer = remoteLayer(id => ({
          contentType: 'application/json',
          body: () =>
            pulledBody(chunks + 2, index => {
              if (index > 0 && index <= chunks) produced += chunkUtf8.byteLength

              highWater = Math.max(highWater, produced - taken)

              return index === 0
                ? encoder.encode(
                    `{"jsonrpc":"2.0","id":${JSON.stringify(id)},"result":{"resultType":"complete","content":[{"type":"text","text":"`
                  )
                : index === chunks + 1
                  ? encoder.encode('"}]}}')
                  : chunkJson
            })
        }))

        const outcome = yield* callOnce({
          config,
          mcpToolName: 'render',
          toolCallId: 'call_1',
          params: {},
          options,
          files: sink,
          fileCapture: makeToolFileCapture({ store: metered.store })
        }).pipe(Effect.provide(layer))

        assert(Predicate.isTagged(outcome, 'Complete'))

        const size = chunks * chunkUtf8.byteLength
        const file = { fileId: 'file_1', name: 'text.txt', mimeType: 'text/plain', size }
        const preview = new TextDecoder().decode(chunkUtf8.subarray(0, 16 * 1024), { stream: true })
        const shown = encoder.encode(preview).byteLength

        // The text is a file field, never the value; the model reads its first 16 KiB.
        expect(outcome.result.structuredContent).toEqual({ value: null, files: [file] })
        expect(outcome.result.content).toMatchObject([
          {
            _tag: 'Text',
            text: `${preview}\n\n[Truncated: the first ${shown} bytes of ${size} bytes; the whole text is the file that follows.]`
          },
          { _tag: 'File', source: refAttachmentSource('file_1'), mimeType: 'text/plain' }
        ])
        expect(metered.events).toEqual([
          `staged file_1 ${size}`,
          'commit file_1 text.txt text/plain',
          'release file_1'
        ])
        expect(highWater).toBeLessThanOrEqual(8 * chunkUtf8.byteLength)
      }),
    120_000
  )

  it.effect("an error result's large text: its preview, nothing kept", () =>
    Effect.gen(function* () {
      const metered = meteredSink()
      const text = 'é'.repeat(80 * 1024)

      const layer = remoteLayer(id => ({
        contentType: 'application/json',
        body: () =>
          new Response(jsonAnswer(id, { content: [{ type: 'text', text }], isError: true })).body ??
          pulledBody(0, () => new Uint8Array())
      }))

      const result = yield* completeOnce({
        config,
        mcpToolName: 'render',
        toolCallId: 'call_1',
        params: {},
        options,
        files: metered.sink,
        fileCapture: makeToolFileCapture({ store: metered.store })
      }).pipe(Effect.provide(layer))

      expect(result.isError).toBe(true)
      expect(result.content).toBe(
        `${'é'.repeat(8 * 1024)}\n\n[Truncated: the first ${16 * 1024} bytes of ${160 * 1024} bytes; the rest was not kept.]`
      )
      expect(metered.events.filter(event => event.startsWith('commit'))).toEqual([])
    })
  )

  it.effect('a tool with an outputSchema still validates, its structuredContent unchanged', () =>
    Effect.gen(function* () {
      // A string past the streaming bound in `structuredContent` beside a streamed text block: only
      // `result.content` strings divert, so the value the schema checks is the server's own.
      const summary = 'Totals by quarter. '.repeat(5 * 1024)

      const tools = [
        {
          name: 'render',
          inputSchema: { type: 'object' },
          outputSchema: {
            type: 'object',
            properties: {
              rows: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: { text: { type: 'string' } },
                  required: ['text']
                }
              }
            },
            required: ['rows'],
            additionalProperties: false
          }
        }
      ]

      const answer = (structuredContent: unknown) => (id: unknown) => ({
        contentType: 'application/json',
        body: () =>
          new Response(
            jsonAnswer(id, {
              content: [{ type: 'text', text: 'é'.repeat(80 * 1024) }],
              structuredContent
            })
          ).body ?? pulledBody(0, () => new Uint8Array())
      })

      const value = { rows: [{ text: summary }] }
      const file = { fileId: 'file_1', name: 'text.txt', mimeType: 'text/plain', size: 160 * 1024 }

      const input = (metered: ReturnType<typeof meteredSink>) => ({
        config,
        mcpToolName: 'render',
        toolCallId: 'call_1',
        params: {},
        options,
        files: metered.sink,
        fileCapture: makeToolFileCapture({ store: metered.store })
      })

      const metered = meteredSink()

      const answered = yield* completeOnce(input(metered)).pipe(
        Effect.provide(remoteLayer(answer(value), tools))
      )

      expect(answered.isError).toBeUndefined()
      expect(answered.structuredContent).toEqual({ value, files: [file] })
      expect(metered.events).toEqual([
        `staged file_1 ${160 * 1024}`,
        'commit file_1 text.txt text/plain',
        'release file_1'
      ])

      // A value the schema refuses still fails, the text block streamed or not.
      const refused = yield* callOnce(input(meteredSink())).pipe(
        Effect.provide(remoteLayer(answer({ rows: [{ text: 3 }] }), tools)),
        Effect.flip
      )

      expect(refused).toMatchObject({ reason: { _tag: 'ValidationError' } })
      expect(refused.message).toContain('does not match its output schema')
    })
  )

  it.effect('an SSE answer streams its file block the same way', () =>
    Effect.gen(function* () {
      const fileChunks = 40
      const metered = meteredSink({ minStreamedChars: 1024 })

      const layer = remoteLayer(id => ({
        contentType: 'text/event-stream',
        body: () =>
          pulledBody(fileChunks + 4, index =>
            index === 0
              ? encoder.encode('event: message\ndata: ')
              : index === fileChunks + 3
                ? encoder.encode('\n\n')
                : imageResponseChunks(id, fileChunks)(index - 1)
          )
      }))

      const outcome = yield* callOnce({
        config,
        mcpToolName: 'render',
        toolCallId: 'call_1',
        params: {},
        options,
        files: metered.sink,
        fileCapture: makeToolFileCapture({ store: metered.store })
      }).pipe(Effect.provide(layer))

      assert(Predicate.isTagged(outcome, 'Complete'))
      expect(outcome.result.structuredContent).toMatchObject({
        files: [{ fileId: 'file_1', size: fileChunks * fileChunkBytes }]
      })
    })
  )

  it.effect('a cut response fails the call and stores nothing', () =>
    Effect.gen(function* () {
      const fileChunks = 100
      const metered = meteredSink()

      const layer = remoteLayer(id => ({
        contentType: 'application/json',
        body: () => pulledBody(fileChunks + 2, imageResponseChunks(id, fileChunks), 30)
      }))

      const exit = yield* completeOnce({
        config,
        mcpToolName: 'render',
        toolCallId: 'call_1',
        params: {},
        options,
        files: metered.sink,
        fileCapture: makeToolFileCapture({ store: metered.store })
      }).pipe(Effect.provide(layer), Effect.exit)

      expect(Exit.isFailure(exit)).toBe(true)
      expect(metered.events).toEqual(['body cut', 'release file_1'])
      expect([...metered.committed.keys()]).toEqual([])
    })
  )

  it.effect('a text under its own threshold stays inline while a large image streams', () =>
    Effect.gen(function* () {
      const metered = meteredSink({ minStreamedTextChars: mebibyte })
      const text = JSON.stringify({ rows: Array.from({ length: 8000 }, (_, row) => ({ row })) })
      const big = base64(new Uint8Array(96 * 1024).fill(3))

      const layer = remoteLayer(id => ({
        contentType: 'application/json',
        body: () =>
          new Response(
            jsonAnswer(id, {
              content: [
                { type: 'text', text },
                { type: 'image', data: big, mimeType: 'image/png' }
              ]
            })
          ).body ?? pulledBody(0, () => new Uint8Array())
      }))

      const result = yield* completeOnce({
        config,
        mcpToolName: 'render',
        toolCallId: 'call_1',
        params: {},
        options,
        files: metered.sink,
        fileCapture: makeToolFileCapture({ store: metered.store })
      }).pipe(Effect.provide(layer))

      expect(text.length).toBeGreaterThan(64 * 1024)
      // The text is the value, parsed, as before; only the image streamed.
      expect(result.structuredContent).toMatchObject({
        value: JSON.parse(text),
        files: [{ fileId: 'file_1', name: 'image', mimeType: 'image/png' }]
      })
      expect(metered.events.filter(event => event.startsWith('commit'))).toEqual([
        'commit file_1 image image/png'
      ])
    })
  )

  it.effect('a text over its raised threshold still streams', () =>
    Effect.gen(function* () {
      const metered = meteredSink({ minStreamedTextChars: 128 * 1024 })
      const text = 'z'.repeat(200 * 1024)

      const layer = remoteLayer(id => ({
        contentType: 'application/json',
        body: () =>
          new Response(jsonAnswer(id, { content: [{ type: 'text', text }] })).body ??
          pulledBody(0, () => new Uint8Array())
      }))

      const result = yield* completeOnce({
        config,
        mcpToolName: 'render',
        toolCallId: 'call_1',
        params: {},
        options,
        files: metered.sink,
        fileCapture: makeToolFileCapture({ store: metered.store })
      }).pipe(Effect.provide(layer))

      expect(result.structuredContent).toMatchObject({
        value: null,
        files: [{ fileId: 'file_1', name: 'text.txt', size: 200 * 1024 }]
      })
    })
  )

  it.effect('a threshold past maxInlineBytes streams that string instead of holding it', () =>
    Effect.gen(function* () {
      // Unclamped, the 100 KiB text would be held whole, then fail the call as too large.
      const metered = meteredSink({
        maxInlineBytes: 64 * 1024,
        minStreamedTextChars: 10 * mebibyte
      })

      const text = 'q'.repeat(100 * 1024)

      const layer = remoteLayer(id => ({
        contentType: 'application/json',
        body: () =>
          new Response(jsonAnswer(id, { content: [{ type: 'text', text }] })).body ??
          pulledBody(0, () => new Uint8Array())
      }))

      const result = yield* completeOnce({
        config,
        mcpToolName: 'render',
        toolCallId: 'call_1',
        params: {},
        options,
        files: metered.sink,
        fileCapture: makeToolFileCapture({ store: metered.store })
      }).pipe(Effect.provide(layer))

      expect(result.structuredContent).toMatchObject({
        files: [{ fileId: 'file_1', name: 'text.txt', size: 100 * 1024 }]
      })
    })
  )

  it.effect('a bound that is not finite is a host bug: it dies before the call is sent', () =>
    Effect.gen(function* () {
      let calls = 0

      const layer = remoteLayer(() => {
        calls++

        return {
          contentType: 'application/json',
          body: () => pulledBody(0, () => new Uint8Array())
        }
      })

      for (const overrides of [
        { minStreamedChars: Number.NaN },
        { minStreamedTextChars: Number.POSITIVE_INFINITY },
        { maxInlineBytes: Number.NaN },
        { maxInlineBytes: Number.POSITIVE_INFINITY },
        { textPreviewBytes: Number.POSITIVE_INFINITY },
        { textPreviewBytes: Number.NaN }
      ]) {
        const metered = meteredSink(overrides)

        const exit = yield* completeOnce({
          config,
          mcpToolName: 'render',
          toolCallId: 'call_1',
          params: {},
          options,
          files: metered.sink,
          fileCapture: makeToolFileCapture({ store: metered.store })
        }).pipe(Effect.provide(layer), Effect.exit)

        expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(true)
      }

      expect(calls).toBe(0)
    })
  )

  it.effect('small results are unchanged and stage nothing', () =>
    Effect.gen(function* () {
      const metered = meteredSink()

      const small = (id: unknown) =>
        jsonAnswer(id, {
          content: [
            { type: 'text', text: 'Rendered' },
            { type: 'image', data: base64(image), mimeType: 'image/png' },
            { type: 'resource_link', uri: 'https://example.com/huge.bin', name: 'huge.bin' }
          ]
        })

      const layer = remoteLayer(id => ({
        contentType: 'application/json',
        body: () => new Response(small(id)).body ?? pulledBody(0, () => new Uint8Array())
      }))

      const input = {
        config,
        mcpToolName: 'render',
        toolCallId: 'call_1',
        params: {},
        options,
        fileCapture: makeToolFileCapture({ store: metered.store })
      }

      const streamed = yield* completeOnce({ ...input, files: metered.sink }).pipe(
        Effect.provide(layer)
      )

      const held = yield* completeOnce(input).pipe(Effect.provide(layer))

      expect(streamed).toEqual(held)
      expect(metered.events).toEqual([])
      // A resource link is a line of text: nothing fetches it.
      expect(streamed.content).toContainEqual({
        _tag: 'Text',
        text: 'MCP resource link: huge.bin (https://example.com/huge.bin)'
      })
    })
  )

  it.effect('a response over the bound outside its files fails too_large', () =>
    Effect.gen(function* () {
      const metered = meteredSink({ maxInlineBytes: 4096 })

      const layer = remoteLayer(id => ({
        contentType: 'application/json',
        body: () =>
          // `structuredContent` never streams: past `maxInlineBytes` it fails the call. (A text
          // that long would stream: the thresholds are clamped to `maxInlineBytes`.)
          new Response(
            jsonAnswer(id, {
              content: [{ type: 'text', text: 'ok' }],
              structuredContent: { note: 'x'.repeat(8192) }
            })
          ).body ?? pulledBody(0, () => new Uint8Array())
      }))

      const error = yield* completeOnce({
        config,
        mcpToolName: 'render',
        toolCallId: 'call_1',
        params: {},
        options,
        files: metered.sink
      }).pipe(Effect.provide(layer), Effect.flip)

      expect(error).toMatchObject({ _tag: 'McpClientError', reason: { _tag: 'LimitError' } })
    })
  )

  /** An older server that closes the stream of a call, and has the next pieces for each `GET`. */
  const resumingLayer = (pieces: (id: unknown) => ReadonlyArray<string>, asked: Array<string>) => {
    let calling: unknown

    return Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make(request =>
        Effect.sync(() => {
          const message = Option.getOrUndefined(requestMessage(request.body))

          const answers = (result: object) =>
            new Response(JSON.stringify({ jsonrpc: '2.0', id: message?.id, result }), {
              headers: { 'content-type': 'application/json' }
            })

          const respond = () => {
            switch (message?.method ?? request.method) {
              case 'initialize':
                return answers({
                  protocolVersion: '2025-11-25',
                  capabilities: { tools: {} },
                  serverInfo: { name: 'older', version: '1' }
                })
              case 'tools/list':
                return answers({ tools: [{ name: 'render', inputSchema: { type: 'object' } }] })
              case 'tools/call':
              case 'GET': {
                asked.push(request.method)
                calling = message?.id ?? calling

                return new Response(pieces(calling)[asked.length - 1] ?? '', {
                  headers: { 'content-type': 'text/event-stream' }
                })
              }

              case 'server/discover':
                return new Response(null, { status: 404 })
              default:
                return new Response(null, { status: 202 })
            }
          }

          return HttpClientResponse.fromWeb(request, respond())
        })
      )
    )
  }

  const note = (id: number, length: number) =>
    `id: ${id}\nretry: 1\ndata: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/message', params: { level: 'info', data: 'x'.repeat(length) } })}\n\n`

  const last = (id: unknown) =>
    `id: 9\ndata: ${JSON.stringify({ jsonrpc: '2.0', id, result: { content: [] } })}\n\n`

  const resumed: ReadonlyArray<readonly [string, ReadonlyArray<number>, number]> = [
    ['one stream over the bound is not asked for again', [100, 8192], 2],
    ['the bound is of the call, not of each stream', [2048, 2048, 2048, 2048], 2]
  ]

  // An older server whose connection breaks inside the answer, which it then sends again in full.
  const redelivered = (
    { content, cutAt }: { readonly content: ReadonlyArray<object>; readonly cutAt: number },
    metered: ReturnType<typeof meteredSink>
  ) => {
    const answer = (id: unknown) =>
      `id: 2\ndata: ${JSON.stringify({ jsonrpc: '2.0', id, result: { content } })}\n\n`

    return completeOnce({
      config,
      mcpToolName: 'render',
      toolCallId: 'call_1',
      params: {},
      options,
      files: metered.sink,
      fileCapture: makeToolFileCapture({ store: metered.store })
    }).pipe(
      Effect.provide(
        resumingLayer(id => [`id: 1\ndata: \n\n${answer(id).slice(0, cutAt)}`, answer(id)], [])
      )
    )
  }

  it.live('resumed: an event that was cut counts once against the bound', () =>
    Effect.gen(function* () {
      const text = 'x'.repeat(40 * 1024)
      const metered = meteredSink({ maxInlineBytes: 64 * 1024, minStreamedChars: 64 * 1024 })

      const result = yield* redelivered(
        // Just before the event is whole.
        { content: [{ type: 'text', text }], cutAt: -4 },
        metered
      )

      expect(JSON.stringify(result.content)).toContain(text)
      expect(metered.events).toEqual([])
    })
  )

  const imageData = base64(new Uint8Array(96 * 1024).fill(9))

  it.live.each([
    ['inside the file', 100 * 1024, ['body cut']],
    ['after the file', imageData.length + 200, [`staged file_1 ${96 * 1024}`]]
  ] as const)(
    'resumed: a file cut %s is stored once, and the first try let go',
    ([, cutAt, first]) =>
      Effect.gen(function* () {
        const metered = meteredSink()
        const note = { type: 'text', text: 'n'.repeat(4096) }

        const result = yield* redelivered(
          { content: [{ type: 'image', data: imageData, mimeType: 'image/png' }, note], cutAt },
          metered
        )

        expect([...metered.committed.keys()]).toEqual(['file_2'])
        expect(result.structuredContent).toMatchObject({ files: [{ fileId: 'file_2' }] })
        expect(metered.events.toSorted()).toEqual(
          [
            ...first,
            `staged file_2 ${96 * 1024}`,
            'commit file_2 image image/png',
            'release file_1',
            'release file_2'
          ].toSorted()
        )
      })
  )

  it.live.each(resumed)('resumed: %s', ([, sizes, streams]) =>
    Effect.gen(function* () {
      const asked: Array<string> = []

      const layer = resumingLayer(
        id => [...sizes.map((size, index) => note(index + 1, size)), last(id)],
        asked
      )

      const error = yield* completeOnce({
        config,
        mcpToolName: 'render',
        toolCallId: 'call_1',
        params: {},
        options,
        files: meteredSink({ maxInlineBytes: 4096 }).sink
      }).pipe(Effect.provide(layer), Effect.flip)

      expect(error).toMatchObject({ _tag: 'McpClientError', reason: { _tag: 'LimitError' } })
      expect(asked).toHaveLength(streams)
    })
  )

  it.effect('no base64, a refused store, an error result: no file, the model told', () =>
    Effect.gen(function* () {
      const big = base64(new Uint8Array(96 * 1024).fill(9))

      const answer = (content: ReadonlyArray<unknown>, isError = false) =>
        remoteLayer(id => ({
          contentType: 'application/json',
          body: () =>
            new Response(jsonAnswer(id, { content, isError })).body ??
            pulledBody(0, () => new Uint8Array())
        }))

      const call = (sink: McpResultFileSink, layer: Layer.Layer<HttpClient.HttpClient>) =>
        completeOnce({
          config,
          mcpToolName: 'render',
          toolCallId: 'call_1',
          params: {},
          options,
          files: sink,
          fileCapture: makeToolFileCapture({ store: meteredSink().store })
        }).pipe(Effect.provide(layer))

      const invalid = meteredSink()

      const notBase64 = yield* call(
        invalid.sink,
        answer([{ type: 'image', data: `${big}-`, mimeType: 'image/png' }])
      )

      expect(notBase64.structuredContent).toEqual({
        value: null,
        files: [{ unavailable: 'invalid base64', name: 'image', mimeType: 'image/png' }]
      })
      expect(invalid.events).toEqual(['body invalid_base64', 'release file_1'])

      const refused = meteredSink()

      const unstored = yield* call(
        {
          ...refused.sink,
          stage: body =>
            refused.sink.stage(body).pipe(
              Effect.map(staged => ({
                ...staged,
                commit: () => Effect.fail(new McpResultFileStoreError())
              }))
            )
        },
        answer([{ type: 'resource', resource: { uri: 'file:///out.bin', blob: big } }])
      )

      expect(unstored.structuredContent).toEqual({
        value: null,
        files: [
          {
            unavailable: 'storage unavailable',
            name: 'out.bin',
            mimeType: 'application/octet-stream'
          }
        ]
      })

      const failed = meteredSink()

      const error = yield* call(
        failed.sink,
        answer([{ type: 'image', data: big, mimeType: 'image/png' }], true)
      )

      expect(error.isError).toBe(true)
      expect(error.content).toEqual([{ _tag: 'Text', text: 'MCP image: image' }])
      // Never committed: its staging, if it got that far, is released with the call.
      expect(failed.events.filter(event => event.startsWith('commit'))).toEqual([])
    })
  )
})
