import { Effect, Fiber, Layer, Option, Predicate } from 'effect'
import { McpClient } from 'effect/ai'
import { HttpClient, HttpClientRequest, HttpClientResponse } from 'effect/http'
import { TestClock } from 'effect/testing'
import { describe, expect, it } from '@effect/vitest'
import { layerMcpHttp, type McpConnectOptions } from '../../src/client/index.ts'

const encoder = new TextEncoder()

const event = (id: string | undefined, message?: unknown) =>
  `${id === undefined ? '' : `id: ${id}\n`}data: ${message === undefined ? '' : JSON.stringify(message)}\n\n`

/** A stream that ends, or breaks, after these pieces. */
const stream = (pieces: ReadonlyArray<string>, breaks = false) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start: controller => {
        for (const piece of pieces) controller.enqueue(encoder.encode(piece))

        if (!breaks) controller.close()
      },
      pull: controller => {
        if (breaks) controller.error(new Error('connection reset'))
      }
    }),
    { headers: { 'content-type': 'text/event-stream' } }
  )

const answer = (id: unknown, text = 'done') => ({
  jsonrpc: '2.0',
  id,
  result: { content: [{ type: 'text', text }] }
})

/** A server of the `initialize` era: what it answers the call, then each `GET` for the rest. */
const server = (
  call: (id: unknown) => Response,
  resumes: ReadonlyArray<(id: unknown) => Response>
) => {
  const asked: Array<string> = []
  let calling: unknown

  const json = (id: unknown, result: unknown) =>
    new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), {
      headers: { 'content-type': 'application/json', 'mcp-session-id': 's1' }
    })

  const respond = (method: string, id: unknown, headers: Readonly<Record<string, string>>) => {
    switch (method) {
      case 'initialize':
        return json(id, {
          protocolVersion: '2025-11-25',
          capabilities: { tools: {} },
          serverInfo: { name: 'older', version: '1' }
        })
      case 'tools/call':
        calling = id

        return call(id)
      case 'GET': {
        const resume = resumes[asked.length]

        asked.push(`${headers['last-event-id']} ${headers['mcp-session-id']}`)

        return resume?.(calling) ?? new Response(null, { status: 404 })
      }

      case 'server/discover':
        return new Response(null, { status: 404 })
      default:
        return new Response(null, { status: 202 })
    }
  }

  const client = HttpClient.make(request =>
    Effect.sync(() => {
      const { id, method } = Predicate.isTagged(request.body, 'Uint8Array')
        ? JSON.parse(new TextDecoder().decode(request.body.body))
        : { id: undefined, method: request.method }

      return HttpClientResponse.fromWeb(request, respond(method, id, request.headers))
    })
  )

  return { asked, layer: Layer.succeed(HttpClient.HttpClient, client) }
}

const callOver = (
  layer: Layer.Layer<HttpClient.HttpClient>,
  options: Partial<McpConnectOptions> = {}
) =>
  Effect.gen(function* () {
    const client = yield* McpClient.McpClient

    const { content } = yield* client.callTool({
      tool: { name: 'slow', inputSchema: { type: 'object' } }
    })

    return content.map(block => ('text' in block ? block.text : block.type))
  }).pipe(
    Effect.provide(
      layerMcpHttp({
        name: 'yolk',
        version: '0',
        url: 'https://mcp.example.test/',
        ...options
      }).pipe(Layer.provide(layer))
    ),
    Effect.forkChild,
    Effect.tap(() => TestClock.adjust('1 minute')),
    Effect.flatMap(Fiber.join)
  )

const progress = {
  jsonrpc: '2.0',
  method: 'notifications/message',
  params: { level: 'info', data: 1 }
}

describe('an answer whose connection ended early', () => {
  it.effect('goes on after the last event the server numbered', () =>
    Effect.gen(function* () {
      const { asked, layer } = server(
        () => stream([event('1'), event('2', progress)]),
        [id => stream([event('3', answer(id))])]
      )

      expect(yield* callOver(layer)).toEqual(['done'])
      expect(asked).toEqual(['2 s1'])
    })
  )

  it.effect('reads an event cut in half from its redelivery', () =>
    Effect.gen(function* () {
      const { asked, layer } = server(
        id => stream([event('1'), event('2', answer(id)).slice(0, 40)], true),
        [id => stream([event('2', answer(id, 'whole'))])]
      )

      expect(yield* callOver(layer)).toEqual(['whole'])
      expect(asked).toEqual(['1 s1'])
    })
  )

  it.effect('is asked for again for as long as something new comes', () =>
    Effect.gen(function* () {
      const { asked, layer } = server(
        () => stream([event('1')]),
        [
          () => stream([event('2', progress)]),
          () => stream([event('3', progress)], true),
          () => stream([]),
          id => stream([event('4', answer(id))])
        ]
      )

      expect(yield* callOver(layer)).toEqual(['done'])
      expect(asked).toEqual(['1 s1', '2 s1', '3 s1', '3 s1'])
    })
  )

  it.effect('is lost once two tries bring nothing', () =>
    Effect.gen(function* () {
      const { asked, layer } = server(
        () => stream([event('1')]),
        [() => stream([]), () => stream([]), id => stream([event('2', answer(id))])]
      )

      expect(yield* Effect.flip(callOver(layer))).toMatchObject({
        reason: { _tag: 'TransportError' }
      })
      expect(asked).toEqual(['1 s1', '1 s1'])
    })
  )

  it.effect('is asked for with a pause between, whatever the server says', () =>
    Effect.gen(function* () {
      const endless = Array.from(
        { length: 5_000 },
        (_, index) => () => stream([`retry: 0\n${event(String(index + 2), progress)}`])
      )

      const { asked, layer } = server(() => stream([`retry: 0\n${event('1')}`]), endless)

      yield* callOver(layer).pipe(Effect.timeoutOption('10 seconds'))

      expect(asked.length).toBeGreaterThan(5)
      // `callOver` lets a minute pass.
      expect(asked.length).toBeLessThanOrEqual(121)
    })
  )

  it.effect('is lost at once when the server numbers nothing', () =>
    Effect.gen(function* () {
      const { asked, layer } = server(() => stream([event(undefined, progress)]), [])

      expect(yield* Effect.flip(callOver(layer))).toMatchObject({
        reason: { _tag: 'TransportError' }
      })
      expect(asked).toEqual([])
    })
  )

  it.effect('is not asked for once it is there', () =>
    Effect.gen(function* () {
      const { asked, layer } = server(id => stream([event('1', answer(id))]), [])
      expect(yield* callOver(layer)).toEqual(['done'])
      expect(asked).toEqual([])
    })
  )

  it.effect('keeps to the bound of a message, also for an event that never ends', () =>
    Effect.gen(function* () {
      const chunk = encoder.encode('x'.repeat(1024))
      let sent = 0

      const endless = () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start: controller => controller.enqueue(encoder.encode('id: 1\ndata: ')),
            pull: controller => {
              sent += chunk.byteLength

              if (sent > 1024 * 1024) controller.close()
              else controller.enqueue(chunk)
            }
          }),
          { headers: { 'content-type': 'text/event-stream' } }
        )

      const { asked, layer } = server(endless, [])

      expect(yield* Effect.flip(callOver(layer, { maxMessageBytes: 16 * 1024 }))).toMatchObject({
        reason: { _tag: 'LimitError' }
      })
      expect(sent).toBeLessThan(64 * 1024)
      expect(asked).toEqual([])
    })
  )

  it.effect('is asked for at the same address, query included, and without a body', () =>
    Effect.gen(function* () {
      const seen: Array<HttpClientRequest.HttpClientRequest> = []

      const { layer } = server(() => stream([event('1')]), [id => stream([event('2', answer(id))])])

      const watched = Layer.effect(
        HttpClient.HttpClient,
        Effect.map(
          HttpClient.HttpClient,
          HttpClient.mapRequest(request => {
            seen.push(request)

            return request
          })
        )
      ).pipe(Layer.provide(layer))

      yield* callOver(watched, { url: new URL('https://mcp.example.test/mcp?tenant=1') })

      const get = seen.find(({ method }) => method === 'GET')

      expect(get === undefined ? '' : String(Option.getOrNull(HttpClientRequest.toUrl(get)))).toBe(
        'https://mcp.example.test/mcp?tenant=1'
      )
      expect(get?.body._tag).toBe('Empty')
      expect(get?.headers).not.toHaveProperty('content-type')
    })
  )
})
