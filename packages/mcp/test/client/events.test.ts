import { Effect, Layer, Predicate, Redacted } from 'effect'
import { McpClient } from 'effect/ai'
import { HttpClient, HttpClientResponse } from 'effect/http'
import { describe, expect, it } from '@effect/vitest'
import { layerMcpHttp, McpEventClient } from '../../src/client/index.ts'

const url = 'https://mcp.example.test/mcp'

const hook = 'https://app.example.test/hooks/1'

const secret = Redacted.make(`whsec_${Buffer.alloc(32, 7).toString('base64')}`)

const descriptor = {
  name: 'feedback.waiting',
  title: 'Feedback is waiting',
  delivery: ['push', 'webhook'],
  inputSchema: {
    type: 'object',
    properties: {
      board: { type: 'string', 'x-mcp-header': 'Board' },
      scope: {
        type: 'object',
        properties: { round: { type: 'integer', 'x-mcp-header': 'Round' } }
      },
      note: { type: 'string' }
    }
  },
  payloadSchema: { type: 'object' }
} as const

type Params = { readonly cursor?: string }

type Sent = {
  readonly method: string
  readonly params: Params
  readonly meta: unknown
  readonly headers: Readonly<Record<string, string>>
}

type Answers = Readonly<Record<string, (params: Params) => object>>

const granted = { id: 'sub_1', refreshBefore: '2027-01-03T00:00:00Z', truncated: false }

/** A server of `2026-07-28` with events. */
const server = (
  answers: Answers = {},
  capabilities: object = { extensions: { 'io.modelcontextprotocol/events': {} } }
) => {
  const sent: Array<Sent> = []

  const all = {
    'server/discover': () => ({
      result: {
        resultType: 'complete',
        supportedVersions: ['2026-07-28'],
        capabilities,
        ttlMs: 0,
        cacheScope: 'private'
      }
    }),
    'events/list': () => ({ result: { resultType: 'complete', events: [descriptor] } }),
    'events/subscribe': () => ({ result: { resultType: 'complete', ...granted } }),
    'events/unsubscribe': () => ({ result: { resultType: 'complete' } }),
    ...answers
  } satisfies Answers

  const answerTo = (method: string, params: Params) =>
    Object.entries<(params: Params) => object>(all).find(([name]) => name === method)?.[1](params)

  const http = HttpClient.make(request =>
    Effect.sync(() => {
      const text = Predicate.isTagged(request.body, 'Uint8Array')
        ? new TextDecoder().decode(request.body.body)
        : '{}'

      const { id, method, params } = JSON.parse(text)
      const { _meta: meta, ...rest } = params
      sent.push({ method, params: rest, meta, headers: request.headers })

      return HttpClientResponse.fromWeb(
        request,
        Response.json({ jsonrpc: '2.0', id, ...answerTo(method, rest) })
      )
    })
  )

  return {
    sent,
    layer: layerMcpHttp({ name: 'yolk', version: '1', url }).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, http))
    )
  }
}

describe('the events of a remote server', () => {
  it.effect('are listed whole, over every page, without those that cannot be used', () => {
    const marked = { type: 'array', items: { type: 'string', 'x-mcp-header': 'Board' } }

    const { layer, sent } = server({
      'events/list': ({ cursor }) => ({
        result:
          cursor === undefined
            ? { resultType: 'complete', events: [descriptor, { name: 'broken' }], nextCursor: '2' }
            : {
                resultType: 'complete',
                events: [
                  { ...descriptor, name: 'misrouted', inputSchema: marked },
                  { ...descriptor, name: 'board.created' }
                ]
              }
      })
    })

    return Effect.gen(function* () {
      const events = yield* (yield* McpEventClient).listEvents()

      expect(events).toEqual([descriptor, { ...descriptor, name: 'board.created' }])
      expect(sent.slice(1).map(({ params }) => params)).toEqual([{}, { cursor: '2' }])
    }).pipe(Effect.provide(layer))
  })

  it.effect('are not listed for ever', () => {
    const { layer } = server({
      'events/list': () => ({ result: { resultType: 'complete', events: [], nextCursor: '1' } })
    })

    return Effect.gen(function* () {
      const { reason } = yield* Effect.flip((yield* McpEventClient).listEvents())

      expect(reason._tag).toBe('LimitError')
    }).pipe(Effect.provide(layer))
  })

  it.effect('are subscribed to, renewed and given up, with their routing headers', () => {
    const { layer, sent } = server()
    const args = { board: 'Skylt för ateljén', scope: { round: 2 }, note: 'mine' }

    return Effect.gen(function* () {
      const client = yield* McpEventClient
      const [event] = yield* client.listEvents()

      if (event === undefined) return expect.unreachable()

      const target = { event, arguments: args, url: hook }

      expect(yield* client.subscribeEvent({ ...target, secret })).toEqual(granted)
      yield* client.subscribeEvent({
        ...target,
        secret,
        cursor: 'c1',
        maxAge: '5 minutes',
        ttl: '1 day'
      })
      yield* client.subscribeEvent({ ...target, secret, maxAge: Infinity, ttl: Infinity })

      for (const negative of [{ ttl: -Infinity }, { maxAge: -1 }]) {
        const refused = client.subscribeEvent({ ...target, secret, ...negative })

        expect((yield* Effect.flip(refused)).reason._tag).toBe('ValidationError')
      }

      yield* client.unsubscribeEvent(target)

      const delivery = { mode: 'webhook', url: hook, secret: Redacted.value(secret) }
      const named = { name: 'feedback.waiting', arguments: args }
      const calls = sent.slice(2)

      expect(calls.map(({ method, params }) => [method, params])).toEqual([
        ['events/subscribe', { ...named, delivery, cursor: null }],
        [
          'events/subscribe',
          { ...named, delivery, cursor: 'c1', maxAgeMs: 300_000, ttlMs: 86_400_000 }
        ],
        ['events/subscribe', { ...named, delivery, cursor: null, ttlMs: null }],
        ['events/unsubscribe', { ...named, delivery: { url: hook } }]
      ])

      for (const { headers, meta } of calls) {
        expect(headers).toMatchObject({
          'mcp-name': 'feedback.waiting',
          'mcp-param-board': `=?base64?${Buffer.from(args.board).toString('base64')}?=`,
          'mcp-param-round': '2'
        })
        expect(meta).toEqual({
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientInfo': { name: 'yolk', version: '1' },
          'io.modelcontextprotocol/clientCapabilities': {
            extensions: { 'io.modelcontextprotocol/events': {} }
          }
        })
      }
    }).pipe(Effect.provide(layer))
  })

  it.effect('leave no routing header on another request of the connection', () => {
    const { layer, sent } = server(
      { 'tools/list': () => ({ result: { resultType: 'complete', ttlMs: 0, tools: [] } }) },
      { tools: {}, extensions: { 'io.modelcontextprotocol/events': {} } }
    )

    return Effect.gen(function* () {
      const events = yield* McpEventClient
      yield* events.unsubscribeEvent({ event: descriptor, url: hook })
      yield* Effect.ignore((yield* McpClient.McpClient).listTools())

      expect(sent.at(-1)?.method).toBe('tools/list')
      expect(sent.at(-1)?.headers).not.toHaveProperty('mcp-name')
    }).pipe(Effect.provide(layer))
  })

  it.effect('are refused with the code of the server', () => {
    const { layer } = server({
      'events/unsubscribe': () => ({
        error: { code: -32_023, message: 'Not found', data: { kind: 'subscription' } }
      })
    })

    return Effect.gen(function* () {
      const client = yield* McpEventClient

      const { reason } = yield* Effect.flip(
        client.unsubscribeEvent({ event: descriptor, url: hook })
      )

      expect(reason).toMatchObject({
        _tag: 'ProtocolError',
        code: -32_023,
        data: { kind: 'subscription' }
      })
    }).pipe(Effect.provide(layer))
  })

  it.effect('are never asked for where the server offers none', () => {
    const { layer, sent } = server({}, { tools: {} })

    return Effect.gen(function* () {
      const client = yield* McpEventClient
      const target = { event: descriptor, url: hook }

      expect(yield* client.listEvents()).toEqual([])

      for (const asked of [
        client.subscribeEvent({ ...target, secret }),
        client.unsubscribeEvent(target)
      ])
        expect((yield* Effect.flip(asked)).reason._tag).toBe('UnsupportedError')

      expect(sent.map(({ method }) => method)).toEqual(['server/discover'])
    }).pipe(Effect.provide(layer))
  })
})
