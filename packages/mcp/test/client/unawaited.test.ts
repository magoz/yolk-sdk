/**
 * A call that is interrupted over the HTTP clients hosts use, which close with the connection and
 * then drop every request that has only begun. The server is a real one on this computer.
 */
import { createServer } from 'node:http'
import { NodeHttpClient } from '@effect/platform-node'
import { Effect, Exit, Fiber, Layer, Predicate, Scope } from 'effect'
import { McpClient, type McpSchema } from 'effect/ai'
import { FetchHttpClient } from 'effect/http'
import { describe, expect, it } from '@effect/vitest'
import { callMcpTool, layerMcpHttp } from '../../src/client/index.ts'

/** A server of the `initialize` era whose tool never ends. */
const listening = (takesCancellations: boolean) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const seen: Array<string> = []

      const server = createServer((request, response) => {
        const chunks: Array<Buffer> = []

        request.on('data', chunk => chunks.push(chunk))
        request.on('end', () => {
          const { id, method = request.method } = JSON.parse(
            Buffer.concat(chunks).toString() || '{}'
          )

          seen.push(method)

          const isLeftOpen =
            method === 'tools/call' || (method === 'notifications/cancelled' && !takesCancellations)

          if (isLeftOpen) return

          if (method !== 'initialize') {
            response.writeHead(method === 'server/discover' ? 404 : 202).end()

            return
          }

          const result = {
            protocolVersion: '2025-11-25',
            capabilities: { tools: {} },
            serverInfo: { name: 'older', version: '1' }
          }

          response
            .writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 's1' })
            .end(JSON.stringify({ jsonrpc: '2.0', id, result }))
        })
      })

      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))

      return { seen, server }
    }),
    ({ server }) =>
      Effect.promise(async () => {
        server.closeAllConnections()
        await new Promise(resolve => server.close(resolve))
      })
  ).pipe(
    Effect.map(({ seen, server }) => {
      const address = server.address()
      const port = address === null || Predicate.isString(address) ? 0 : address.port

      return { seen, url: `http://127.0.0.1:${port}/` }
    })
  )

const slow: McpSchema.Tool = { name: 'slow', inputSchema: { type: 'object' } }

const call = Effect.gen(function* () {
  return yield* callMcpTool(yield* McpClient.McpClient, {
    server: 'local',
    tool: slow,
    toolCallId: 'call_1',
    arguments: {},
    timeout: 'Infinity'
  })
})

const connected = (url: string, http: (typeof clients)[number][1]) =>
  layerMcpHttp({ name: 'yolk', version: '0', url, allowHttpLocalhost: true }).pipe(
    Layer.provide(http)
  )

/** Interrupts a call once the server has it: how long that took. */
const interrupted = <A, E>(calling: Effect.Effect<A, E>, seen: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fiber = yield* Effect.forkChild(calling)

    while (!seen.includes('tools/call')) yield* Effect.sleep('5 millis')

    const started = Date.now()

    yield* Fiber.interrupt(fiber)

    return Date.now() - started
  })

const clients = [
  ['fetch', FetchHttpClient.layer],
  ['undici', NodeHttpClient.layerUndici],
  ['node:http', NodeHttpClient.layerNodeHttp]
] as const

describe.each(clients)('an interrupted call over %s', (_, http) => {
  it.live('tells the server, though the client closes with it', () =>
    Effect.gen(function* () {
      const { seen, url } = yield* listening(true)
      const took = yield* interrupted(call.pipe(Effect.provide(connected(url, http))), seen)

      expect(took).toBeLessThan(250)
      expect(seen.slice(-2)).toEqual(['tools/call', 'notifications/cancelled'])
    }).pipe(Effect.scoped)
  )

  it.live('waits only shortly for a server that does not answer', () =>
    Effect.gen(function* () {
      const { seen, url } = yield* listening(false)
      const took = yield* interrupted(call.pipe(Effect.provide(connected(url, http))), seen)

      expect(took).toBeLessThan(500)
      expect(seen.slice(-2)).toEqual(['tools/call', 'notifications/cancelled'])
    }).pipe(Effect.scoped)
  )

  it.live('is over at once where the connection stays open', () =>
    Effect.gen(function* () {
      const { seen, url } = yield* listening(false)
      const scope = yield* Scope.make()
      const context = yield* Layer.buildWithScope(connected(url, http), scope)
      const took = yield* interrupted(call.pipe(Effect.provideContext(context)), seen)

      expect(took).toBeLessThan(150)
      yield* Scope.close(scope, Exit.void)
      expect(seen).toContain('notifications/cancelled')
    }).pipe(Effect.scoped)
  )
})
