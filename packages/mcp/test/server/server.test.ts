import { Context, Deferred, Effect, Fiber, Layer, Option, Predicate } from 'effect'
import * as Schema from 'effect/Schema'
import { describe, expect, it } from '@effect/vitest'
import {
  AudioPart,
  DocumentPart,
  FilePart,
  ImagePart,
  TextPart,
  ToolDef,
  ToolResult,
  inlineBase64Source,
  refAttachmentSource
} from '@yolk-sdk/agent/protocol'
import { McpServerError } from '../../src/server'
import { decodeJson, legacyRequest, toolServer } from './mcp-requests'

const server = toolServer({
  name: 'test-server',
  version: '0',
  tools: [
    {
      def: ToolDef.make({ name: 'echo', description: 'Echo', parameters: { type: 'object' } }),
      execute: call =>
        Effect.succeed(ToolResult.make({ toolCallId: call.id, content: 'server result' }))
    }
  ]
})

const failingServer = toolServer({
  name: 'test-server',
  version: '0',
  tools: [
    {
      def: ToolDef.make({ name: 'fail', description: 'Fail', parameters: { type: 'object' } }),
      execute: () => Effect.fail(new McpServerError({ message: 'boom', cause: 'tool_error' }))
    }
  ]
})

const richResultServer = toolServer({
  name: 'test-server',
  version: '0',
  tools: [
    {
      def: ToolDef.make({ name: 'rich', description: 'Rich', parameters: { type: 'object' } }),
      execute: call =>
        Effect.succeed(
          ToolResult.make({
            toolCallId: call.id,
            content: [
              TextPart.make({ text: 'hello' }),
              ImagePart.make({ source: inlineBase64Source('aW1n'), mimeType: 'image/png' }),
              DocumentPart.make({
                source: inlineBase64Source('cGRm'),
                mimeType: 'application/pdf',
                filename: 'brief v1.pdf'
              }),
              AudioPart.make({ source: inlineBase64Source('bXAz'), mimeType: 'audio/mpeg' }),
              FilePart.make({
                source: inlineBase64Source('emlw'),
                mimeType: 'application/zip',
                filename: 'out.zip'
              }),
              FilePart.make({
                source: refAttachmentSource('file_abc'),
                mimeType: 'application/zip',
                filename: 'kept.zip',
                size: 3
              })
            ],
            isError: true,
            structuredContent: { ok: true }
          })
        )
    }
  ]
})

const isJsonObject = (value: Schema.Json): value is Schema.JsonObject =>
  Predicate.isObjectOrArray(value) && !Array.isArray(value)

const requestLine = (value: Schema.Json) =>
  JSON.stringify(
    Option.getOrThrowWith(
      Schema.decodeUnknownOption(Schema.Json)(value),
      () => new Error('Expected JSON fixture')
    )
  )

/** A 2025-era POST with no header but its body's, as `initialize` arrives. */
const plainPost = (target: typeof server, body: string) =>
  Effect.gen(function* () {
    const response = yield* target(new Request('https://example.com/mcp', { method: 'POST', body }))
    const text = yield* Effect.promise(() => response.text())

    return yield* decodeJson(text)
  })

const handleJson = (value: Schema.Json) =>
  Schema.decodeUnknownEffect(Schema.Json)(value).pipe(
    Effect.flatMap(json => plainPost(server, JSON.stringify(json)))
  )

const modernMeta = {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientCapabilities': {},
  'io.modelcontextprotocol/clientInfo': { name: 'test-client', version: '1.0.0' }
}

const modernHttpRequest = (input: {
  readonly method: string
  readonly id?: string | number
  readonly params?: Schema.JsonObject
  readonly headers?: Readonly<Record<string, string>>
  readonly signal?: AbortSignal
}) => {
  const params = Option.getOrThrowWith(
    Option.filter(Schema.decodeUnknownOption(Schema.Json)(input.params ?? {}), isJsonObject),
    () => new Error('Expected JSON object fixture params')
  )

  return new Request('https://example.com/mcp', {
    method: 'POST',
    headers: {
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      'mcp-method': input.method,
      'mcp-protocol-version': '2026-07-28',
      ...(input.headers ?? {})
    },
    body: requestLine({
      jsonrpc: '2.0',
      id: input.id ?? 1,
      method: input.method,
      params: { ...params, _meta: modernMeta }
    }),
    signal: input.signal ?? null
  })
}

/** A 2025-era Streamable HTTP POST without a session. */
const legacyStreamableHttpRequest = (
  body: Schema.Json,
  options?: {
    readonly signal?: AbortSignal
    readonly headers?: Readonly<Record<string, string>>
  }
) =>
  new Request('https://example.com/mcp', {
    method: 'POST',
    headers: {
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      'mcp-protocol-version': '2025-06-18',
      ...options?.headers
    },
    body: requestLine(body),
    signal: options?.signal ?? null
  })

const sseMessages = (body: string) =>
  Effect.forEach(
    body.split('\n').flatMap(line => (line.startsWith('data: ') ? [line.slice(6)] : [])),
    data => decodeJson(data)
  )

/** A host resource that only lives as long as the scope that provides it, like an HTTP agent. */
class ScopedResource extends Context.Service<ScopedResource, { readonly isOpen: () => boolean }>()(
  'test/ScopedResource'
) {}

const ScopedResourceLive = Layer.effect(
  ScopedResource,
  Effect.gen(function* () {
    const state = { open: true }

    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        state.open = false
      })
    )

    return ScopedResource.of({ isOpen: () => state.open })
  })
)

const scopedResourceServer = toolServer({
  name: 'test-server',
  version: '0',
  tools: [
    {
      def: ToolDef.make({ name: 'scoped', description: 'Scoped', parameters: { type: 'object' } }),
      execute: call =>
        Effect.gen(function* () {
          const resource = yield* ScopedResource

          // Real async work, so the tool is still running when the HTTP response is produced.
          yield* Effect.sleep('10 millis')

          return ToolResult.make({
            toolCallId: call.id,
            content: resource.isOpen() ? 'resource open' : 'resource released'
          })
        })
    }
  ]
})

/**
 * A server whose one tool waits until interrupted. Its interruption finalizer does real async work
 * and then reports whether the scoped resource is still open.
 */
const waitingServer = (started: Deferred.Deferred<void>, finalized: Deferred.Deferred<boolean>) =>
  toolServer({
    name: 'test-server',
    version: '0',
    tools: [
      {
        def: ToolDef.make({ name: 'wait', description: 'Wait', parameters: { type: 'object' } }),
        execute: () =>
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Effect.never),
            Effect.onInterrupt(() =>
              Effect.gen(function* () {
                const resource = yield* ScopedResource

                yield* Effect.sleep('10 millis')
                yield* Deferred.succeed(finalized, resource.isOpen())
              })
            )
          )
      }
    ]
  })

/**
 * Cancels a running tool call, by the client aborting its request or by the host interrupting
 * `handleHttpRequest`. The tool must be interrupted, and its finalizer must finish before
 * `handleHttpRequest` ends, while the caller's scope is open.
 */
const expectCancelledToolInterrupted = (
  request: (signal: AbortSignal) => Request,
  cancelledBy: 'client' | 'host' = 'client'
) =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>()
    const finalized = yield* Deferred.make<boolean>()
    const controller = new AbortController()

    const exchange = yield* Effect.forkChild(
      waitingServer(
        started,
        finalized
      )(request(controller.signal)).pipe(Effect.provide(ScopedResourceLive), Effect.scoped)
    )

    yield* Deferred.await(started).pipe(Effect.timeout('1 second'))

    if (cancelledBy === 'client') {
      controller.abort()
      yield* Fiber.join(exchange).pipe(Effect.timeout('1 second'))
    } else {
      yield* Fiber.interrupt(exchange).pipe(Effect.timeout('1 second'))
    }

    expect(yield* Deferred.isDone(finalized)).toBe(true)
    expect(yield* Deferred.await(finalized)).toBe(true)
  })

describe('MCP tool server', () => {
  it.effect('handles initialize', () =>
    Effect.gen(function* () {
      const response = yield* handleJson({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'test-client', version: '1.0.0' }
        }
      })

      expect(response).toMatchObject({
        jsonrpc: '2.0',
        id: 1,
        result: {
          protocolVersion: '2025-03-26',
          serverInfo: { name: 'test-server', version: '0' }
        }
      })
    })
  )

  it.effect('lists tools', () =>
    Effect.gen(function* () {
      const response = yield* handleJson({ jsonrpc: '2.0', id: 2, method: 'tools/list' })

      expect(response).toMatchObject({
        jsonrpc: '2.0',
        id: 2,
        result: { tools: [{ name: 'echo', description: 'Echo' }] }
      })
    })
  )

  it.effect('calls tools', () =>
    Effect.gen(function* () {
      const response = yield* handleJson({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'echo', arguments: { text: 'hello' } }
      })

      expect(response).toMatchObject({
        jsonrpc: '2.0',
        id: 3,
        result: { content: [{ type: 'text', text: 'server result' }] }
      })
    })
  )

  it.effect('returns JSON-RPC errors for unknown methods', () =>
    Effect.gen(function* () {
      const response = yield* handleJson({ jsonrpc: '2.0', id: 4, method: 'unknown' })

      expect(response).toMatchObject({
        jsonrpc: '2.0',
        id: 4,
        error: { code: -32_601 }
      })
    })
  )

  it.effect('returns JSON-RPC errors for unknown tools', () =>
    Effect.gen(function* () {
      const response = yield* handleJson({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'missing' }
      })

      expect(response).toMatchObject({
        jsonrpc: '2.0',
        id: 5,
        error: { code: -32_602 }
      })
    })
  )

  it.effect('returns JSON-RPC errors for invalid tool params', () =>
    Effect.gen(function* () {
      const response = yield* handleJson({
        jsonrpc: '2.0',
        id: 6,
        method: 'tools/call',
        params: { arguments: {} }
      })

      expect(response).toMatchObject({
        jsonrpc: '2.0',
        id: 6,
        error: { code: -32_602 }
      })
    })
  )

  it.effect('returns JSON-RPC errors for malformed JSON', () =>
    Effect.gen(function* () {
      const response = yield* plainPost(server, '{')

      expect(response).toMatchObject({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32_700 }
      })
    })
  )

  it.effect('returns safe MCP error results for tool failures', () =>
    Effect.gen(function* () {
      const response = yield* plainPost(
        failingServer,
        requestLine({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'fail' } })
      )

      expect(response).toMatchObject({
        jsonrpc: '2.0',
        id: 7,
        result: { content: [{ type: 'text', text: 'MCP tool failed: boom' }], isError: true }
      })
    })
  )

  it.effect('preserves protocol media and structured tool results', () =>
    Effect.gen(function* () {
      const response = yield* plainPost(
        richResultServer,
        requestLine({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'rich' } })
      )

      expect(response).toMatchObject({
        jsonrpc: '2.0',
        id: 9,
        result: {
          content: [
            { type: 'text', text: 'hello' },
            { type: 'image', data: 'aW1n', mimeType: 'image/png' },
            {
              type: 'resource',
              resource: {
                uri: 'file:///brief%20v1.pdf',
                mimeType: 'application/pdf',
                blob: 'cGRm'
              }
            },
            { type: 'audio', data: 'bXAz', mimeType: 'audio/mpeg' },
            {
              type: 'resource',
              resource: { uri: 'file:///out.zip', mimeType: 'application/zip', blob: 'emlw' }
            },
            { type: 'text', text: '[file file_abc: kept.zip, application/zip, 3 B]' }
          ],
          isError: true,
          structuredContent: { ok: true }
        }
      })
    })
  )

  it.effect('discovers HTTP tools without inviting a list-change subscription', () =>
    Effect.gen(function* () {
      const response = yield* server(modernHttpRequest({ method: 'server/discover' }))

      const json = yield* Effect.promise(() => response.text()).pipe(Effect.flatMap(decodeJson))

      expect(json).toMatchObject({
        result: { capabilities: { tools: { listChanged: false } } }
      })
    })
  )

  it.effect('does not advertise tool changes at legacy HTTP initialization', () =>
    Effect.gen(function* () {
      const response = yield* server(
        legacyStreamableHttpRequest({
          jsonrpc: '2.0',
          id: 1,
          method: 'initialize',
          params: {
            protocolVersion: '2025-06-18',
            capabilities: {},
            clientInfo: { name: 'test-client', version: '1.0.0' }
          }
        })
      )

      const json = yield* Effect.promise(() => response.text()).pipe(Effect.flatMap(decodeJson))

      expect(json).toMatchObject({
        result: { capabilities: { tools: { listChanged: false } } }
      })
    })
  )

  it.effect('serves stateless 2026-07-28 HTTP requests', () =>
    Effect.gen(function* () {
      const response = yield* server(modernHttpRequest({ method: 'tools/list', id: 10 }))

      const json = yield* Effect.promise(() => response.text()).pipe(Effect.flatMap(decodeJson))

      expect(response.status).toBe(200)
      expect(response.headers.get('mcp-session-id')).toBeNull()
      expect(json).toMatchObject({
        jsonrpc: '2.0',
        id: 10,
        result: {
          resultType: 'complete',
          tools: [{ name: 'echo' }],
          ttlMs: 0,
          cacheScope: 'private'
        }
      })
    })
  )

  // The host's scope (here `Effect.scoped`, in a route its request layer) closes when the Effect
  // returns, so a tool still running then would see released resources. Only a `2026-07-28` request
  // is routed by `Mcp-Method`, so a 2025-era one claiming listen is a tool call.
  for (const [label, headers] of [
    ['tool calls', {}],
    ['tool calls claiming subscriptions/listen', { 'mcp-method': 'subscriptions/listen' }]
  ] as const) {
    it.live(`runs 2025-era ${label} inside the caller scope`, () =>
      Effect.gen(function* () {
        const response = yield* scopedResourceServer(
          legacyStreamableHttpRequest(
            {
              jsonrpc: '2.0',
              id: 11,
              method: 'tools/call',
              params: { name: 'scoped', arguments: {} }
            },
            { headers }
          )
        ).pipe(Effect.provide(ScopedResourceLive), Effect.scoped)

        const json = yield* Effect.promise(() => response.text()).pipe(Effect.flatMap(decodeJson))

        expect(response.status).toBe(200)
        expect(json).toMatchObject({
          jsonrpc: '2.0',
          id: 11,
          result: { content: [{ type: 'text', text: 'resource open' }] }
        })
      })
    )
  }

  it.live('passes accepted 2025-era notifications through as 202', () =>
    Effect.gen(function* () {
      const response = yield* server(
        legacyStreamableHttpRequest({ jsonrpc: '2.0', method: 'notifications/initialized' })
      )

      expect(response.status).toBe(202)
      expect(response.body).toBeNull()
    })
  )

  // Discovery says `listChanged: false`, so no client has a reason to listen; one that does learns
  // that there is nothing to listen to, instead of a stream that ends at once.
  it.live('refuses subscriptions/listen', () =>
    Effect.gen(function* () {
      const response = yield* server(
        modernHttpRequest({
          method: 'subscriptions/listen',
          id: 13,
          params: { notifications: { toolsListChanged: true } }
        })
      ).pipe(Effect.timeout('1 second'))

      const messages = yield* Effect.promise(() => response.text()).pipe(
        Effect.flatMap(sseMessages)
      )

      expect(messages).toMatchObject([{ id: 13, error: { code: -32_601 } }])
    })
  )

  it.live('stops a 2026-07-28 tool call when the client cancels the request', () =>
    expectCancelledToolInterrupted(signal =>
      modernHttpRequest({
        method: 'tools/call',
        params: { name: 'wait', arguments: {} },
        headers: { 'mcp-name': 'wait' },
        signal
      })
    )
  )

  it.live('stops a 2025-era streamed tool call when the client cancels the request', () =>
    expectCancelledToolInterrupted(signal =>
      legacyStreamableHttpRequest(
        { jsonrpc: '2.0', id: 12, method: 'tools/call', params: { name: 'wait', arguments: {} } },
        { signal }
      )
    )
  )

  it.live('stops a streamed tool call when the host interrupts the request', () =>
    expectCancelledToolInterrupted(
      signal =>
        legacyStreamableHttpRequest(
          { jsonrpc: '2.0', id: 14, method: 'tools/call', params: { name: 'wait', arguments: {} } },
          { signal }
        ),
      'host'
    )
  )

  it.effect('rejects mismatched modern HTTP routing headers', () =>
    Effect.gen(function* () {
      const response = yield* server(
        modernHttpRequest({
          method: 'tools/call',
          params: { name: 'echo', arguments: {} },
          headers: { 'mcp-name': 'different' }
        })
      )

      const json = yield* Effect.promise(() => response.text()).pipe(Effect.flatMap(decodeJson))

      expect(response.status).toBe(400)
      expect(json).toMatchObject({ error: { code: -32_020 } })
    })
  )

  it.effect('rejects invalid browser origins', () =>
    Effect.gen(function* () {
      const response = yield* server(
        new Request('https://example.com/mcp', {
          headers: { origin: 'https://attacker.example' }
        })
      )

      expect(response.status).toBe(403)
    })
  )

  it.effect('rejects non-POST HTTP requests', () =>
    Effect.gen(function* () {
      const response = yield* server(new Request('https://example.com/mcp'))

      expect(response.status).toBe(405)
      expect(response.headers.get('allow')).toBe('POST')
    })
  )

  it.effect.each(['application/json', '*/*', 'text/event-stream'])(
    'serves a modern request that accepts %s',
    accept =>
      Effect.gen(function* () {
        const response = yield* server(
          modernHttpRequest({ method: 'tools/list', headers: { accept } })
        )

        expect(response.status).toBe(200)
      })
  )

  it.effect.each(['initialize', 'tools/list'])(
    'takes no notice of a session a 2025-era client brings along (%s)',
    method =>
      Effect.gen(function* () {
        const response = yield* server(
          new Request('https://example.com/mcp', {
            method: 'POST',
            headers: {
              accept: 'application/json, text/event-stream',
              'content-type': 'application/json',
              'mcp-session-id': 'gone'
            },
            body: requestLine({
              jsonrpc: '2.0',
              id: 1,
              method,
              params: {
                protocolVersion: '2025-11-25',
                capabilities: {},
                clientInfo: { name: 'old', version: '1' }
              }
            })
          })
        )

        expect(response.status).toBe(200)
        expect(response.headers.get('mcp-session-id')).toBeNull()
      })
  )

  // What the README says of older clients: Effect's doing, so an upgrade may change it.
  it.effect('refuses version 2024-10-07, which Effect does not serve', () =>
    Effect.gen(function* () {
      const response = yield* server(legacyRequest({ method: 'tools/list', version: '2024-10-07' }))

      expect(response.status).toBe(400)
    })
  )

  it.effect.each([
    ['2024-11-05', false],
    ['2025-03-26', false],
    ['2025-06-18', true]
  ] as const)('lists the root of an input schema to a client of %s', ([version, isWhole]) =>
    Effect.gen(function* () {
      const kept = {
        type: 'object' as const,
        properties: { to: { $ref: '#/$defs/to' } },
        required: ['to'],
        $defs: { to: { type: 'string' } }
      }

      const inputSchema = { ...kept, additionalProperties: false, definitions: {} }

      const listing = toolServer({
        name: 'test-server',
        version: '0',
        tools: [
          {
            def: ToolDef.make({ name: 'send', description: 'Send', parameters: inputSchema }),
            execute: call => Effect.succeed(ToolResult.make({ toolCallId: call.id, content: '' }))
          }
        ]
      })

      const response = yield* listing(legacyRequest({ method: 'tools/list', version }))
      const json = yield* Effect.promise(() => response.text()).pipe(Effect.flatMap(decodeJson))

      expect(json).toHaveProperty('result.tools.0.inputSchema', isWhole ? inputSchema : kept)
    })
  )

  it.effect.each(['PROPFIND', 'HEAD', 'DELETE'])('answers %s 405', method =>
    Effect.gen(function* () {
      const response = yield* server(new Request('https://example.com/mcp', { method }))

      expect(response.status).toBe(405)
      expect(response.headers.get('allow')).toBe('POST')
    })
  )

  it.effect('maps consumed HTTP request bodies to a JSON-RPC bad request', () =>
    Effect.gen(function* () {
      const request = new Request('https://example.com/mcp', {
        method: 'POST',
        body: requestLine({ jsonrpc: '2.0', id: 1, method: 'initialize' })
      })

      yield* Effect.promise(() => request.text())

      const response = yield* server(request)
      const body = yield* Effect.promise(() => response.text())
      const json = yield* decodeJson(body)

      expect(json).toMatchObject({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32_600 }
      })
      expect(JSON.stringify(json)).toContain('Could not read request body')
    })
  )

  it('rejects non-finite JSON requestLine fixtures before stringify', () => {
    expect(() => requestLine(Infinity)).toThrow('Expected JSON fixture')
    expect(() => requestLine({ n: Infinity })).toThrow('Expected JSON fixture')
  })
})
