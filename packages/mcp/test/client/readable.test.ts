/**
 * Answers Effect's client refuses, taken for what they say. The official client is asked too: what
 * it takes has to be taken here.
 */
import { Effect, Layer, Predicate, Result } from 'effect'
import { McpClient, type McpSchema } from 'effect/ai'
import { HttpClient, HttpClientResponse } from 'effect/http'
import { describe, expect, it } from '@effect/vitest'
import { ToolResult } from '@yolk-sdk/agent/protocol'
import { callMcpTool, layerMcpHttp } from '../../src/client/index.ts'
import { officialCall } from '../official-client.ts'

const url = 'https://mcp.example.test/mcp'

const note = { name: 'note', inputSchema: { type: 'object' } }

type Version = '2026-07-28' | '2025-11-25' | '2025-03-26' | '2024-11-05'

const server = (
  version: Version,
  { call = { content: [] }, tools = [note] }: { call?: object; tools?: ReadonlyArray<object> }
) => {
  const isModern = version === '2026-07-28'
  const always = isModern ? { resultType: 'complete', ttlMs: 0, cacheScope: 'private' } : {}

  const answers = new Map<string, object>([
    ['server/discover', { supportedVersions: [version], capabilities: { tools: {} } }],
    [
      'initialize',
      {
        protocolVersion: version,
        capabilities: { tools: {} },
        serverInfo: { name: 'older', version: '1' }
      }
    ],
    ['tools/list', { tools }],
    ['tools/call', call]
  ])

  return Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(request =>
      Effect.sync(() => {
        const { id, method } = Predicate.isTagged(request.body, 'Uint8Array')
          ? JSON.parse(new TextDecoder().decode(request.body.body))
          : { id: undefined, method: '' }

        const result = method === 'server/discover' && !isModern ? undefined : answers.get(method)

        return HttpClientResponse.fromWeb(
          request,
          result === undefined
            ? new Response(null, { status: id === undefined ? 202 : 404 })
            : Response.json({ jsonrpc: '2.0', id, result: { ...always, ...result } })
        )
      })
    )
  )
}

const connected = (layer: Layer.Layer<HttpClient.HttpClient>) =>
  layerMcpHttp({ name: 'yolk', version: '0', url }).pipe(Layer.provide(layer))

const call = (layer: Layer.Layer<HttpClient.HttpClient>) =>
  Effect.gen(function* () {
    const tool: McpSchema.Tool = { name: 'note', inputSchema: { type: 'object' } }

    const outcome = yield* callMcpTool(yield* McpClient.McpClient, {
      server: 'remote',
      tool,
      toolCallId: 'call_1',
      arguments: {},
      timeout: 'Infinity'
    })

    return Predicate.isTagged(outcome, 'Complete')
      ? outcome.result
      : yield* Effect.die(new Error('the call paused'))
  }).pipe(Effect.provide(connected(layer)))

const link = { type: 'resource_link', uri: 'https://example.test/a', name: 'a' }

describe('the answer of a tool that has run', () => {
  const image = (data: string) => ({ content: [{ type: 'image', data, mimeType: 'image/png' }] })
  const blob = { uri: 'file:///a.bin', mimeType: 'application/octet-stream' }

  const answers: ReadonlyArray<readonly [string, Version, object]> = [
    ['only structured content', '2026-07-28', { structuredContent: { total: 1 } }],
    ['only structured content, older server', '2025-11-25', { structuredContent: { total: 1 } }],
    ['base64 without padding', '2026-07-28', image('aW1nMQ')],
    ['base64 in lines', '2025-11-25', image('aW1n\r\nMQ==\n')],
    [
      'a blob without padding',
      '2025-11-25',
      { content: [{ type: 'resource', resource: { ...blob, blob: 'aW1nMQ' } }] }
    ],
    ['a resource link of a server of 2025-03-26', '2025-03-26', { content: [link] }],
    ['a resource link of a server of 2024', '2024-11-05', { content: [link] }]
  ]

  it.effect.each(answers)('is not lost: %s', ([, version, answer]) =>
    Effect.gen(function* () {
      const layer = server(version, { call: answer })

      expect(yield* call(layer)).toBeInstanceOf(ToolResult)

      const official = yield* Effect.result(officialCall(url, layer, 'note'))

      // The official client is stricter with a modern server that leaves the content out.
      expect(Result.isSuccess(official)).toBe(
        !('structuredContent' in answer) || version !== '2026-07-28'
      )
    })
  )

  it.effect('keeps what it says', () =>
    Effect.gen(function* () {
      const structured = yield* call(
        server('2026-07-28', { call: { structuredContent: { a: 1 } } })
      )

      expect(structured.structuredContent).toEqual({ value: { a: 1 }, files: [] })

      const linked = yield* call(server('2025-03-26', { call: { content: [link] } }))
      expect(JSON.stringify(linked.content)).toContain('https://example.test/a')
      // A link is a reference, never the tool's value.
      expect(linked.structuredContent).toEqual({ value: null, files: [] })
    })
  )

  it.effect.each<readonly [string, object]>([
    ['content that is no list', { content: 'done' }],
    ['a task that has only begun', { task: { taskId: 't1', status: 'working' } }],
    ['data that is no base64', image('not base64!')]
  ])('is refused as the official client refuses it: %s', ([, answer]) =>
    Effect.gen(function* () {
      const layer = server('2025-11-25', { call: answer })

      expect(Result.isFailure(yield* Effect.result(officialCall(url, layer, 'note')))).toBe(true)
      expect(yield* Effect.flip(call(layer))).toMatchObject({ reason: { _tag: 'ValidationError' } })
    })
  )
})

describe('a listing', () => {
  const list = (layer: Layer.Layer<HttpClient.HttpClient>) =>
    Effect.gen(function* () {
      return yield* (yield* McpClient.McpClient).listTools()
    }).pipe(Effect.provide(connected(layer)))

  it.effect.each<readonly [string, object, object]>([
    [
      'a property that is null',
      { properties: { a: null, b: { type: 'string' } } },
      { properties: { a: {}, b: { type: 'string' } } }
    ],
    ['a property that is a word', { properties: { a: 'string' } }, { properties: { a: {} } }],
    ['properties in a list', { properties: ['a'] }, {}],
    ['one required name, not in a list', { required: 'a' }, {}],
    ['required as in draft 3', { required: true }, {}],
    ['a required name that is none', { required: ['a', 1] }, { required: ['a'] }]
  ])('keeps every tool when one has %s', ([, schema, read]) =>
    Effect.gen(function* () {
      for (const version of ['2026-07-28', '2025-11-25'] as const) {
        const odd = {
          name: 'odd',
          inputSchema: { type: 'object', ...schema },
          outputSchema: { type: 'object', ...schema }
        }

        const [first, second] = yield* list(server(version, { tools: [odd, note] }))

        expect(first?.inputSchema).toEqual({ type: 'object', ...read })
        expect(first?.outputSchema).toEqual({ type: 'object', ...read })
        expect(second?.name).toBe('note')
      }
    })
  )

  it.effect.each(['2026-07-28', '2025-11-25'] as const)(
    'keeps every tool when one has null in its schema (%s)',
    version =>
      Effect.gen(function* () {
        const odd = {
          name: 'odd',
          inputSchema: { type: 'object', properties: null, required: null, title: 'Odd' },
          outputSchema: { type: 'object', required: null }
        }

        const layer = server(version, { tools: [odd, note] })
        const [first, second] = yield* list(layer)

        expect(first?.inputSchema).toEqual({ type: 'object', title: 'Odd' })
        expect(first?.outputSchema).toEqual({ type: 'object' })
        expect(second?.name).toBe('note')
      })
  )
})
