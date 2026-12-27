/**
 * Listing and calling over HTTP: what a host gets of each answer a server can give, and how its
 * session ends.
 */
import { Duration, Effect, Fiber, Layer, Option, Predicate } from 'effect'
import { McpClient } from 'effect/ai'
import { HttpClient, HttpClientError, HttpClientResponse } from 'effect/http'
import { describe, expect, it } from '@effect/vitest'
import {
  AudioPart,
  FileDescriptor,
  ImagePart,
  inlineBase64Source,
  TextPart
} from '@yolk-sdk/agent/protocol'
import { makeToolFileCapture, type FileStoreApi } from '@yolk-sdk/agent/tools'
import {
  callMcpTool,
  layerMcpHttp,
  mcpToolHints,
  resolveMcpTools,
  type McpCallInput,
  type McpConnectOptions,
  type McpResultFileSink
} from '../../src/client/index.ts'

const url = 'https://mcp.example.test/mcp'

const searchTool = {
  name: 'search',
  title: 'Search records',
  inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
  annotations: { readOnlyHint: true, destructiveHint: false }
}

const textResult = { content: [{ type: 'text', text: 'remote result' }] }

/** An answer, given the id of its request; `never` is a server that keeps silent. */
type Answer = ((id: unknown) => Response) | 'never'

const json = (message: object, status = 200) => Response.json(message, { status })

const result =
  (value: object): Answer =>
  id =>
    json({ jsonrpc: '2.0', id, result: { resultType: 'complete', ...value } })

const listing = (tools: ReadonlyArray<unknown>) =>
  result({ tools, ttlMs: 0, cacheScope: 'private' })

const refusal: Answer = id =>
  json({ jsonrpc: '2.0', id, error: { code: -32_000, message: 'remote failed' } })

type ServerOptions = {
  readonly era?: 'modern' | 'legacy'
  readonly session?: string
  readonly list?: Answer
  readonly call?: Answer
  readonly notified?: number
  readonly end?: number | 'never'
  readonly cancelled?: number | 'never'
  /** How the server takes the client's answer to a request of its own. */
  readonly answered?: number | 'dropped' | 'never'
}

/** A call the server asks something in the middle of. */
const asking =
  (method: string): Answer =>
  id =>
    new Response(
      [
        { jsonrpc: '2.0', id: 'server-1', method },
        { jsonrpc: '2.0', id, result: { resultType: 'complete', ...textResult } }
      ]
        .map(message => `data: ${JSON.stringify(message)}\n\n`)
        .join(''),
      { headers: { 'content-type': 'text/event-stream' } }
    )

const makeServer = ({
  answered = 202,
  cancelled = 202,
  call = result(textResult),
  end = 200,
  era = 'modern',
  list = listing([searchTool]),
  notified = 202,
  session
}: ServerOptions = {}) => {
  const seen: Array<string> = []
  const deletes: Array<Readonly<Record<string, string | undefined>>> = []

  const discover = result({
    supportedVersions: ['2026-07-28'],
    capabilities: { tools: {} },
    ttlMs: 0,
    cacheScope: 'private'
  })

  const initialize: Answer = id =>
    Response.json(
      {
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2025-11-25',
          capabilities: { tools: {} },
          serverInfo: { name: 'older', version: '1' }
        }
      },
      session === undefined ? {} : { headers: { 'mcp-session-id': session } }
    )

  const status =
    (code: number): Answer =>
    () =>
      new Response(null, { status: code })

  const answers = new Map<string, Answer>(
    Object.entries({
      'server/discover': era === 'modern' ? discover : status(404),
      initialize,
      'notifications/initialized': status(notified),
      'notifications/cancelled': cancelled === 'never' ? 'never' : status(cancelled),
      'tools/list': list,
      'tools/call': call,
      DELETE: end === 'never' ? 'never' : status(end)
    })
  )

  const client = HttpClient.make(request =>
    Effect.suspend(() => {
      const { id, method } = Predicate.isTagged(request.body, 'Uint8Array')
        ? JSON.parse(new TextDecoder().decode(request.body.body))
        : { id: undefined, method: request.method }

      seen.push(method ?? 'answer')

      if (method === undefined && answered === 'dropped') {
        return Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, description: 'dropped' })
          })
        )
      }

      if (method === undefined) {
        return answered === 'never' || answered === 'dropped'
          ? Effect.never
          : Effect.succeed(
              HttpClientResponse.fromWeb(request, new Response(null, { status: answered }))
            )
      }

      if (method === 'DELETE') deletes.push(request.headers)

      const answer = answers.get(method) ?? status(400)

      return answer === 'never'
        ? Effect.never
        : Effect.succeed(HttpClientResponse.fromWeb(request, answer(id)))
    })
  )

  return { seen, deletes, layer: Layer.succeed(HttpClient.HttpClient, client) }
}

type Server = ReturnType<typeof makeServer>

const connected = (server: Server, options: Partial<McpConnectOptions> = {}) =>
  layerMcpHttp({ name: 'yolk', version: '0', url, ...options }).pipe(Layer.provide(server.layer))

const listOver = (server: Server, options?: Partial<McpConnectOptions>) =>
  Effect.gen(function* () {
    return yield* (yield* McpClient.McpClient).listTools()
  }).pipe(Effect.provide(connected(server, options)))

/** A connection that lists, then calls. */
const callOver = (
  server: Server,
  input: Partial<McpCallInput> = {},
  options?: Partial<McpConnectOptions>
) =>
  Effect.gen(function* () {
    const client = yield* McpClient.McpClient

    const [tool = { name: 'search', inputSchema: { type: 'object' as const } }] =
      yield* client.listTools()

    const outcome = yield* callMcpTool(client, {
      server: 'remote',
      tool,
      toolCallId: 'call_1',
      arguments: {},
      timeout: 'Infinity',
      ...input
    })

    return Predicate.isTagged(outcome, 'Complete')
      ? outcome.result
      : yield* Effect.die(new Error('the call paused'))
  }).pipe(Effect.provide(connected(server, options)))

describe('remote MCP tools', () => {
  it.effect('are listed as the server has them, and called', () =>
    Effect.gen(function* () {
      const outputSchema = { type: 'object', properties: { records: { type: 'array' } } }
      const server = makeServer({ list: listing([{ ...searchTool, outputSchema }]) })
      const tools = yield* listOver(server)

      expect(tools).toMatchObject([{ name: 'search', title: 'Search records', outputSchema }])

      const resolved = yield* resolveMcpTools([
        {
          serverName: 'remote',
          tools,
          exposure: tool =>
            mcpToolHints(tool).readOnlyHint === true
              ? { callableBy: 'codemode', discovery: 'search' }
              : { callableBy: 'model' }
        }
      ])

      expect(resolved).toMatchObject([
        {
          serverName: 'remote',
          tool: { name: 'search' },
          def: { name: 'remote_search', callableBy: 'codemode', discovery: 'search' }
        }
      ])

      const answered = yield* callOver(makeServer(), { arguments: { query: 'effect' } })

      expect(answered.content).toBe('remote result')
    })
  )

  it.effect.each(['modern', 'legacy'] as const)(
    'are read from an event stream too, past the events that are no messages (%s)',
    era =>
      Effect.gen(function* () {
        const listed = {
          resultType: 'complete',
          tools: [searchTool],
          ttlMs: 0,
          cacheScope: 'private'
        }

        const log = {
          jsonrpc: '2.0',
          method: 'notifications/message',
          params: { level: 'info', data: 1 }
        }

        const events = (id: unknown) => [
          'event: heartbeat\ndata: keepalive',
          `event: message\ndata: ${JSON.stringify(log)}`,
          `data: ${JSON.stringify({ jsonrpc: '2.0', id, result: listed })}`
        ]

        const server = makeServer({
          era,
          list: id =>
            new Response(
              events(id)
                .map(event => `${event}\n\n`)
                .join(''),
              { headers: { 'content-type': 'text/event-stream' } }
            )
        })

        expect((yield* listOver(server)).map(({ name }) => name)).toEqual(['search'])
      })
  )

  it.effect('keep what a tool says of its own failure as a result', () =>
    Effect.gen(function* () {
      const failed = result({ content: [{ type: 'text', text: 'bad params' }], isError: true })
      const answered = yield* callOver(makeServer({ call: failed }))

      expect(answered.content).toBe('bad params')
      expect(answered.isError).toBe(true)
    })
  )

  it.effect('keep every kind of content', () =>
    Effect.gen(function* () {
      const answered = yield* callOver(
        makeServer({
          call: result({
            isError: true,
            structuredContent: { answer: 42 },
            content: [
              { type: 'text', text: 'remote result' },
              { type: 'image', data: 'YWJj', mimeType: 'image/png' },
              { type: 'audio', data: 'ZGVm', mimeType: 'audio/opus' },
              { type: 'resource', resource: { uri: 'file:///tmp/a.txt', text: 'resource text' } },
              { type: 'resource_link', uri: 'file:///tmp/linked.txt', name: 'linked.txt' }
            ]
          })
        })
      )

      expect(answered).toMatchObject({
        toolCallId: 'call_1',
        isError: true,
        structuredContent: { answer: 42 },
        content: [
          TextPart.make({ text: 'remote result' }),
          ImagePart.make({ source: inlineBase64Source('YWJj'), mimeType: 'image/png' }),
          AudioPart.make({ source: inlineBase64Source('ZGVm'), mimeType: 'audio/opus' }),
          TextPart.make({ text: 'resource text' }),
          TextPart.make({ text: 'MCP resource link: linked.txt (file:///tmp/linked.txt)' })
        ]
      })
    })
  )

  it.effect('store their blobs through the capture of the call', () =>
    Effect.gen(function* () {
      const receipt = new TextEncoder().encode('%PDF receipt')

      const stored = {
        fileId: 'file_receipt',
        name: 'receipt.pdf',
        mimeType: 'application/pdf',
        size: receipt.byteLength
      }

      const store: FileStoreApi = {
        put: () => Effect.succeed(FileDescriptor.make(stored)),
        head: () => Effect.succeed(Option.none()),
        read: () => Effect.succeed(receipt),
        signRead: ({ fileId }) => Effect.succeed(`https://files.example/${fileId}`)
      }

      const server = () =>
        makeServer({
          call: result({
            content: [
              { type: 'text', text: 'remote result' },
              {
                type: 'resource',
                resource: {
                  uri: 'file:///receipts/receipt.pdf',
                  mimeType: 'application/pdf',
                  blob: Buffer.from(receipt).toString('base64')
                }
              }
            ]
          })
        })

      const captured = yield* callOver(server(), { fileCapture: makeToolFileCapture({ store }) })

      expect(captured.structuredContent).toEqual({ value: 'remote result', files: [stored] })
      expect(captured.files).toEqual([FileDescriptor.make(stored)])

      const uncaptured = yield* callOver(server())

      expect(uncaptured.structuredContent).toEqual({
        value: 'remote result',
        files: [{ unavailable: 'no file store', name: 'receipt.pdf', mimeType: 'application/pdf' }]
      })
    })
  )

  const failures: ReadonlyArray<readonly [string, Answer, object]> = [
    [
      'no JSON',
      () => new Response('{', { headers: { 'content-type': 'application/json' } }),
      { _tag: 'ProtocolError' }
    ],
    [
      'a JSON-RPC error',
      refusal,
      { _tag: 'ProtocolError', code: -32_000, description: 'remote failed' }
    ],
    ['a failing server', () => json({ error: 'down' }, 503), { _tag: 'HttpError', status: 503 }],
    [
      'an input schema that is no object',
      listing([{ name: 'echo', inputSchema: false }]),
      { _tag: 'ValidationError' }
    ]
  ]

  it.effect.each(failures)('fail for the reason there is: %s', ([, list, reason]) =>
    Effect.gen(function* () {
      expect(yield* Effect.flip(listOver(makeServer({ list })))).toMatchObject({ reason })
    })
  )

  it.live('are waited for no longer than asked', () =>
    Effect.gen(function* () {
      const timeout = '100 millis'
      const late = { reason: { _tag: 'TimeoutError' } }
      const listing = listOver(makeServer({ list: 'never' }), { timeout })
      const calling = callOver(makeServer({ call: 'never' }), { timeout })

      expect(yield* Effect.flip(listing)).toMatchObject(late)
      expect(yield* Effect.flip(calling)).toMatchObject(late)
    })
  )

  const addresses: ReadonlyArray<readonly [string, Partial<McpConnectOptions>, boolean]> = [
    ['no address', { url: 'not-a-url' }, false],
    ['http elsewhere', { url: 'http://example.com/mcp' }, false],
    [
      'http elsewhere, local allowed',
      { url: 'http://example.com/mcp', allowHttpLocalhost: true },
      false
    ],
    ['http here', { url: 'http://localhost/mcp' }, false],
    ['http here, allowed', { url: 'http://localhost/mcp', allowHttpLocalhost: true }, true],
    ['http on [::1], allowed', { url: 'http://[::1]:3000/mcp', allowHttpLocalhost: true }, true],
    ['a file', { url: 'file:///etc/passwd', allowHttpLocalhost: true }, false]
  ]

  it.effect.each(addresses)('are reached over https: %s', ([, options, isReached]) =>
    Effect.gen(function* () {
      const server = makeServer()
      const listed = yield* Effect.exit(listOver(server, options))

      expect(listed._tag).toBe(isReached ? 'Success' : 'Failure')
      // A refused address is refused before anything, a credential included, is sent to it.
      expect(server.seen.length > 0).toBe(isReached)
    })
  )
})

describe('a server that asks something while a tool runs', () => {
  const eras = [{ era: 'modern' }, { era: 'legacy' }, { era: 'legacy', session: 's1' }] as const

  const cases = eras.flatMap(server =>
    ([202, 400, 401, 403, 404, 500, 'dropped'] as const).flatMap(answered =>
      ['ping', 'roots/list'].map(method => ({ ...server, answered, method }))
    )
  )

  // Told of the refusal, a host takes it for the call's and runs the tool again.
  it.effect.each(cases)('has the call end as it did: %o', ({ method, ...options }) =>
    Effect.gen(function* () {
      const server = makeServer({ ...options, call: asking(method) })

      expect((yield* callOver(server)).content).toBe('remote result')
      expect(server.seen.filter(sent => sent === 'tools/call')).toHaveLength(1)
      expect(server.seen.filter(sent => sent === 'answer')).toHaveLength(1)
    })
  )

  it.live('holds the call up only shortly when it never takes the answer', () =>
    Effect.gen(function* () {
      const started = Date.now()
      const server = makeServer({ call: asking('ping'), answered: 'never' })

      expect((yield* callOver(server)).content).toBe('remote result')
      expect(Date.now() - started).toBeLessThan(3_000)
    })
  )
})

describe('the session of a server of the initialize era', () => {
  const legacy = { era: 'legacy', session: 'session-1' } as const

  it.effect('ends with DELETE after the last request, with its id and the credential', () =>
    Effect.gen(function* () {
      const server = makeServer(legacy)
      const authorization = 'Bearer synthetic-remote-token'

      yield* callOver(server, {}, { headers: { authorization } })

      expect(server.seen).toEqual([
        'server/discover',
        'initialize',
        'notifications/initialized',
        'tools/list',
        'tools/call',
        'DELETE'
      ])
      expect(server.deletes).toMatchObject([
        {
          authorization,
          'mcp-session-id': 'session-1',
          'mcp-protocol-version': '2025-11-25'
        }
      ])
    })
  )

  it.effect('ends after a failed call too, which still fails for its own reason', () =>
    Effect.gen(function* () {
      const server = makeServer({ ...legacy, call: refusal })

      expect(yield* Effect.flip(callOver(server))).toMatchObject({
        reason: { _tag: 'ProtocolError', description: 'remote failed' }
      })
      expect(server.deletes).toHaveLength(1)
    })
  )

  it.effect.each([204, 400, 404, 405, 500])('changes no result when its end gets %i', end =>
    Effect.gen(function* () {
      const server = makeServer({ ...legacy, end })

      expect((yield* callOver(server)).content).toBe('remote result')
      expect(server.deletes).toHaveLength(1)
    })
  )

  it.live('holds a result up only shortly when nobody answers its end', () =>
    Effect.gen(function* () {
      const started = Date.now()

      expect((yield* callOver(makeServer({ ...legacy, end: 'never' }))).content).toBe(
        'remote result'
      )
      expect(Date.now() - started).toBeLessThan(3_000)
    })
  )

  it.live('is left to expire when the call is interrupted, which is over at once', () =>
    Effect.gen(function* () {
      const server = makeServer({ ...legacy, call: 'never', end: 'never' })
      const fiber = yield* Effect.forkChild(callOver(server))

      while (!server.seen.includes('tools/call')) yield* Effect.sleep(Duration.millis(5))

      const started = Date.now()

      yield* Fiber.interrupt(fiber)

      expect(Date.now() - started).toBeLessThan(1_000)
      // The server is told that nobody waits for the call any more.
      expect(server.seen.slice(-2)).toEqual(['tools/call', 'notifications/cancelled'])
    })
  )

  const hung = { ...legacy, call: 'never', cancelled: 'never', end: 'never' } as const

  it.live('costs two seconds at most after a deadline, whatever the server leaves open', () =>
    Effect.gen(function* () {
      const server = makeServer(hung)
      const started = Date.now()

      expect(yield* Effect.flip(callOver(server, { timeout: '200 millis' }))).toMatchObject({
        reason: { _tag: 'TimeoutError' }
      })
      expect(Date.now() - started).toBeLessThan(2_700)
      expect(server.seen).toContain('notifications/cancelled')
    })
  )

  it.live('is ended after the cancellation of a call that took too long', () =>
    Effect.gen(function* () {
      const server = makeServer({ ...legacy, call: 'never' })

      yield* Effect.flip(callOver(server, { timeout: '50 millis' }))

      expect(server.seen.slice(-3)).toEqual(['tools/call', 'notifications/cancelled', 'DELETE'])
    })
  )

  it.live('keeps nobody waiting who interrupts a call, but tells the server', () =>
    Effect.gen(function* () {
      const server = makeServer(hung)
      const fiber = yield* Effect.forkChild(callOver(server))

      while (!server.seen.includes('tools/call')) yield* Effect.sleep(Duration.millis(5))

      const started = Date.now()

      yield* Fiber.interrupt(fiber)

      expect(Date.now() - started).toBeLessThan(500)
      expect(server.seen.slice(-2)).toEqual(['tools/call', 'notifications/cancelled'])
    })
  )

  it.effect('is not ended where there is none', () =>
    Effect.gen(function* () {
      const servers = [
        makeServer({ era: 'legacy' }),
        // A modern answer that names a session does not make one.
        makeServer({ era: 'modern', session: 'session-1' })
      ]

      for (const server of servers) {
        yield* callOver(server)
        expect(server.deletes).toEqual([])
      }
    })
  )

  it.effect('lives through answers without a body while files are streamed', () =>
    Effect.gen(function* () {
      const files: McpResultFileSink = {
        stage: () => Effect.die(new Error('nothing to stage')),
        maxInlineBytes: 64 * 1024
      }

      const server = makeServer({ ...legacy, notified: 204, end: 204 })

      expect((yield* callOver(server, { files })).content).toBe('remote result')
    })
  )
})
