import { inspect } from 'node:util'
import { Context, Effect, Exit, Fiber, Layer, Option, Predicate, Redacted, Scope } from 'effect'
import { McpClient } from 'effect/ai'
import { HttpClient, HttpClientError, HttpClientResponse } from 'effect/http'
import { describe, expect, it } from '@effect/vitest'
import { layerMcpHttp, McpEventClient, type McpConnectOptions } from '../../src/client/index.ts'

const url = 'https://mcp.example.test/mcp'

const hook = 'https://app.example.test/hooks/1'

/** Its base64 has `+` and `/`, which an address carries as something else. */
const secret = Redacted.make(`whsec_${Buffer.alloc(32, 0xfb).toString('base64')}`)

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
  readonly id: string | number | undefined
  readonly method: string
  readonly params: Params
  readonly meta: unknown
  readonly headers: Readonly<Record<string, string>>
}

/** What a server answers: the body of a JSON-RPC answer, or a response of its own making. */
type Answer = (params: Params, id: string | number) => object

type Answers = Readonly<Record<string, Answer>>

const granted = { id: 'sub_1', refreshBefore: '2027-01-03T00:00:00Z', truncated: false }

/** A server of `2026-07-28` with events. */
const server = (
  answers: Answers = {},
  capabilities: object = { extensions: { 'io.modelcontextprotocol/events': {} } },
  options: Partial<McpConnectOptions> = {},
  /** The method it never answers. */
  silent?: string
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

  const answerTo = (method: string, params: Params, id: string | number) =>
    Object.entries<Answer>(all).find(([name]) => name === method)?.[1](params, id)

  const http = HttpClient.make(request =>
    Effect.suspend(() => {
      const text = Predicate.isTagged(request.body, 'Uint8Array')
        ? new TextDecoder().decode(request.body.body)
        : '{}'

      const { id, method = 'reply', params = {} } = JSON.parse(text)
      const { _meta: meta, ...rest } = params
      sent.push({ id, method, params: rest, meta, headers: request.headers })

      if (method === silent) return Effect.never

      const answer = answerTo(method, rest, id)

      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          answer instanceof Response ? answer : Response.json({ jsonrpc: '2.0', id, ...answer })
        )
      )
    })
  )

  return {
    sent,
    layer: layerMcpHttp({ name: 'yolk', version: '1', url, ...options }).pipe(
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

  it.effect.each([
    [{ maxPages: 2 }, 'MCP events discovery exceeded its page limit'],
    [{ maxItems: 2 }, 'MCP events discovery exceeded its item limit']
  ] as const)('are listed within %j', ([discoveryLimits, message]) => {
    const { layer } = server(
      {
        'events/list': ({ cursor = '0' }) => ({
          result: {
            resultType: 'complete',
            events: [descriptor],
            ...(cursor !== '2' && { nextCursor: String(Number(cursor) + 1) })
          }
        })
      },
      undefined,
      { discoveryLimits }
    )

    return Effect.gen(function* () {
      expect((yield* Effect.flip((yield* McpEventClient).listEvents())).message).toBe(message)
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

  it.effect('keep the headers of each request apart when several run at once', () => {
    const { layer, sent } = server()
    const boards = ['one', 'two', 'three']

    return Effect.gen(function* () {
      const client = yield* McpEventClient

      yield* Effect.forEach(
        boards,
        board =>
          client.subscribeEvent({ event: descriptor, arguments: { board }, url: hook, secret }),
        { concurrency: 'unbounded' }
      )

      const calls = sent.slice(1)

      expect(calls.map(({ headers }) => headers['mcp-param-board'])).toEqual(boards)
      expect(calls.map(({ params }) => params)).toMatchObject(
        boards.map(board => ({ arguments: { board } }))
      )
      expect(new Set(calls.map(({ id }) => id)).size).toBe(boards.length)
    }).pipe(Effect.provide(layer))
  })

  it.effect('leave no routing header on the answer to a question of the server', () => {
    const { layer, sent } = server({
      'events/subscribe': (_, id) =>
        new Response(
          [
            { jsonrpc: '2.0', id: 'q', method: 'ping' },
            { jsonrpc: '2.0', id, result: { resultType: 'complete', ...granted } }
          ]
            .map(message => `data: ${JSON.stringify(message)}\n\n`)
            .join(''),
          { headers: { 'content-type': 'text/event-stream' } }
        )
    })

    return Effect.gen(function* () {
      const client = yield* McpEventClient

      expect(
        yield* client.subscribeEvent({
          event: descriptor,
          arguments: { board: 'b' },
          url: hook,
          secret
        })
      ).toEqual(granted)

      const reply = sent.find(({ method }) => method === 'reply')

      expect(reply?.id).toBe('q')
      expect(reply?.headers).not.toHaveProperty('mcp-name')
      expect(reply?.headers).not.toHaveProperty('mcp-param-board')
    }).pipe(Effect.provide(layer))
  })

  /** The secret as servers might write it: whole, without padding, in an address. */
  const quoted = [
    Redacted.value(secret),
    Redacted.value(secret).replace('=', ''),
    encodeURIComponent(Redacted.value(secret))
  ].join(' ')

  const quoting = (text: string) => ({
    code: -32_602,
    message: `Bad secret ${text}`,
    data: { delivery: { secret: text }, field: 'secret' }
  })

  it.effect.each([
    ['ProtocolError', () => ({ error: quoting(quoted) })],
    [
      'HttpError',
      (_: Params, id: string | number) =>
        Response.json(
          { jsonrpc: '2.0', id, error: quoting(quoted) },
          { status: 400, headers: { 'www-authenticate': quoted, 'retry-after': quoted } }
        )
    ],
    ['ValidationError', () => ({ result: { resultType: 'complete', id: 1, secret: quoted } })]
  ] as const)('never give the secret back in a %s', ([tag, answer]) => {
    const { layer } = server({ 'events/subscribe': answer })

    return Effect.gen(function* () {
      const client = yield* McpEventClient

      const error = yield* Effect.flip(
        client.subscribeEvent({ event: descriptor, url: hook, secret })
      )

      expect(error.reason._tag).toBe(tag)

      if (tag !== 'ValidationError')
        expect(error.reason).toMatchObject({ code: -32_602, data: { field: 'secret' } })

      const key = Redacted.value(secret).slice(6, -1)

      for (const shown of [String(error), JSON.stringify(error), inspect(error, { depth: 20 })])
        for (const written of [key, encodeURIComponent(key)]) expect(shown).not.toContain(written)
    }).pipe(Effect.provide(layer))
  })

  it.effect('are not given up by an answer that is not complete', () => {
    const { layer } = server({
      'events/unsubscribe': () => ({ result: { resultType: 'input_required' } })
    })

    return Effect.gen(function* () {
      const client = yield* McpEventClient

      const { reason } = yield* Effect.flip(
        client.unsubscribeEvent({ event: descriptor, url: hook })
      )

      expect(reason._tag).toBe('ValidationError')
    }).pipe(Effect.provide(layer))
  })

  it.live.each([
    ['100 millis', undefined, true],
    ['1 minute', '5 millis', true],
    ['100 millis', '1 minute', false]
  ] as const)(
    'are waited for as the connection says (%s), or else the call (%s)',
    ([connection, call, ends]) => {
      const { layer } = server({}, undefined, { timeout: connection }, 'events/subscribe')

      return Effect.gen(function* () {
        const client = yield* McpEventClient

        const asked = yield* client
          .subscribeEvent(
            { event: descriptor, url: hook, secret },
            call === undefined ? undefined : { timeout: call }
          )
          .pipe(
            Effect.flip,
            Effect.map(({ reason }) => reason._tag),
            Effect.timeoutOption('300 millis')
          )

        expect(asked).toEqual(ends ? Option.some('TimeoutError') : Option.none())
      }).pipe(Effect.provide(layer))
    }
  )

  it.effect('never give the secret back in the request of a connection that failed', () => {
    const broken = HttpClient.make(request => {
      const body = Predicate.isTagged(request.body, 'Uint8Array')
        ? new TextDecoder().decode(request.body.body)
        : ''

      return body.includes('events/subscribe')
        ? Effect.fail(
            new HttpClientError.HttpClientError({
              reason: new HttpClientError.TransportError({ request, description: 'Lost' })
            })
          )
        : Effect.sync(() =>
            HttpClientResponse.fromWeb(
              request,
              Response.json({
                jsonrpc: '2.0',
                id: JSON.parse(body).id,
                result: {
                  resultType: 'complete',
                  supportedVersions: ['2026-07-28'],
                  capabilities: { extensions: { 'io.modelcontextprotocol/events': {} } },
                  ttlMs: 0,
                  cacheScope: 'private'
                }
              })
            )
          )
    })

    return Effect.gen(function* () {
      const client = yield* McpEventClient

      const { reason } = yield* Effect.flip(
        client.subscribeEvent({ event: descriptor, url: hook, secret })
      )

      expect(reason._tag).toBe('TransportError')
      expect(reason).not.toHaveProperty('cause.request')
    }).pipe(
      Effect.provide(
        layerMcpHttp({ name: 'yolk', version: '1', url }).pipe(
          Layer.provide(Layer.succeed(HttpClient.HttpClient, broken))
        )
      )
    )
  })

  it.live('are let go of when the connection closes', () => {
    const { layer, sent } = server({}, undefined, {}, 'events/subscribe')

    return Effect.gen(function* () {
      const scope = yield* Scope.make()
      const client = Context.get(yield* Layer.buildWithScope(layer, scope), McpEventClient)

      const asking = yield* Effect.forkChild(
        Effect.flip(client.subscribeEvent({ event: descriptor, url: hook, secret })),
        { startImmediately: true }
      )

      yield* Effect.sleep('10 millis')
      expect(sent.at(-1)?.method).toBe('events/subscribe')
      yield* Scope.close(scope, Exit.void)

      expect((yield* Fiber.join(asking)).reason._tag).toBe('ClosedError')
    })
  })

  it.effect('are never asked for of a server of the `initialize` era', () => {
    const { layer, sent } = server({
      'server/discover': () => ({ error: { code: -32_601, message: 'Method not found' } }),
      initialize: () => ({
        result: {
          protocolVersion: '2025-11-25',
          capabilities: { extensions: { 'io.modelcontextprotocol/events': {} } },
          serverInfo: { name: 'older', version: '1' }
        }
      }),
      'notifications/initialized': () => new Response(null, { status: 202 })
    })

    return Effect.gen(function* () {
      const client = yield* McpEventClient
      const asked = client.subscribeEvent({ event: descriptor, url: hook, secret })

      expect(yield* client.listEvents()).toEqual([])
      expect((yield* Effect.flip(asked)).reason._tag).toBe('UnsupportedError')
      expect(sent.filter(({ method }) => method.startsWith('events/'))).toEqual([])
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
