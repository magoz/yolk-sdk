import { Effect, Layer, Predicate, Result } from 'effect'
import { McpClient } from 'effect/ai'
import { HttpClient, HttpClientResponse } from 'effect/http'
import { describe, expect, it } from '@effect/vitest'
import { layerMcpHttp } from '../../src/client/index.ts'
import { officialListing } from '../official-client.ts'

const url = 'https://mcp.example.test/mcp'

const reply = (body: unknown, status = 200, headers: Readonly<Record<string, string>> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers }
  })

const error =
  (code: number, data?: unknown, status = 200) =>
  (id: unknown) =>
    reply({ jsonrpc: '2.0', id, error: { code, message: 'Refused', data } }, status)

const discovery = (supportedVersions: ReadonlyArray<string>) => (id: unknown) =>
  reply({
    jsonrpc: '2.0',
    id,
    result: {
      resultType: 'complete',
      supportedVersions,
      capabilities: { tools: {} },
      ttlMs: 0,
      cacheScope: 'private'
    }
  })

type Answer = (id: unknown) => Response

/** A server with one tool: how it answers the probe, and the version it initializes in. */
const server = (discover: Answer, version = '2025-11-25') => {
  const seen: Array<string> = []

  const client = HttpClient.make(request =>
    Effect.sync(() => {
      const text = Predicate.isTagged(request.body, 'Uint8Array')
        ? new TextDecoder().decode(request.body.body)
        : '{}'

      const { id, method } = JSON.parse(text)
      const session = request.headers['mcp-session-id'] ?? '-'
      seen.push(
        `${method ?? request.method} ${request.headers['mcp-protocol-version'] ?? '-'} ${session}`
      )

      const answer = (): Response => {
        switch (method) {
          case 'server/discover':
            return discover(id)
          case 'initialize':
            return reply(
              {
                jsonrpc: '2.0',
                id,
                result: {
                  protocolVersion: version,
                  capabilities: { tools: {} },
                  serverInfo: { name: 'older', version: '1' }
                }
              },
              200,
              { 'mcp-session-id': 's1' }
            )
          case 'tools/list':
            return reply({
              jsonrpc: '2.0',
              id,
              result: {
                resultType: 'complete',
                ttlMs: 0,
                cacheScope: 'private',
                tools: [{ name: 'note', inputSchema: { type: 'object' } }]
              }
            })
          default:
            return new Response(null, { status: 202 })
        }
      }

      return HttpClientResponse.fromWeb(request, answer())
    })
  )

  return { seen, layer: Layer.succeed(HttpClient.HttpClient, client) }
}

const listed = Effect.gen(function* () {
  const client = yield* McpClient.McpClient
  const tools = yield* client.listTools()

  return { version: client.protocolVersion, tools: tools.map(({ name }) => name) }
})

const listIn = (
  layer: Layer.Layer<HttpClient.HttpClient>,
  options: { readonly capabilities?: McpClient.InputCapabilities } = {}
) =>
  listed.pipe(
    Effect.provide(
      layerMcpHttp({ name: 'yolk', version: '0', url, ...options }).pipe(Layer.provide(layer))
    )
  )

describe('connecting in the version a server speaks', () => {
  it.effect('a modern server is asked once and keeps no session', () =>
    Effect.gen(function* () {
      const { layer, seen } = server(discovery(['2026-07-28']))
      expect(yield* listIn(layer)).toEqual({ version: '2026-07-28', tools: ['note'] })
      expect(seen).toEqual(['server/discover 2026-07-28 -', 'tools/list 2026-07-28 -'])
    })
  )

  it.effect.each(['2025-11-25', '2025-06-18', '2025-03-26'])(
    'an older one goes on in the %s it answers, initialized once',
    version =>
      Effect.gen(function* () {
        const { layer, seen } = server(error(-32_601), version)
        expect(yield* listIn(layer)).toEqual({ version, tools: ['note'] })
        expect(seen).toEqual([
          'server/discover 2026-07-28 -',
          // No version is agreed yet, so none is named.
          'initialize - -',
          `notifications/initialized ${version} s1`,
          `tools/list ${version} s1`,
          `DELETE ${version} s1`
        ])
      })
  )

  it.effect.each(['2024-11-05', '2024-10-07'])(
    'a server that still answers %s is served, as the official client serves it',
    version =>
      Effect.gen(function* () {
        const [theirs, ours] = [server(error(-32_601), version), server(error(-32_601), version)]

        expect(yield* officialListing(url, theirs.layer)).toHaveLength(1)
        // Effect's client has no version of 2024; the oldest it has is what they speak.
        expect(yield* listIn(ours.layer)).toEqual({ version: '2025-03-26', tools: ['note'] })
        // On the wire the session goes on in the version the server named.
        expect(ours.seen.slice(1)).toEqual([
          'initialize - -',
          `notifications/initialized ${version} s1`,
          `tools/list ${version} s1`,
          `DELETE ${version} s1`
        ])
      })
  )

  it.effect('a refusal that lists our version is asked about once more', () =>
    Effect.gen(function* () {
      let asked = 0

      const { layer, seen } = server(id => {
        asked += 1

        return asked === 1
          ? error(-32_022, { requested: '2026-07-28', supported: ['2026-07-28'] }, 400)(id)
          : discovery(['2026-07-28'])(id)
      })

      expect(yield* listIn(layer)).toEqual({ version: '2026-07-28', tools: ['note'] })
      expect(seen).toHaveLength(3)
    })
  )

  it.effect('a version nobody knows is refused, and its session ended', () =>
    Effect.gen(function* () {
      const { layer, seen } = server(error(-32_601), '2031-01-01')
      const refused = yield* Effect.flip(listIn(layer))
      expect(refused.reason._tag).toBe('UnsupportedError')
      expect(seen.at(-1)).toBe('DELETE 2031-01-01 s1')
    })
  )

  it.effect('forms are declared to a modern server alone', () =>
    Effect.gen(function* () {
      const { layer } = server(error(-32_601))
      const capabilities = { elicitation: { form: {} } }
      expect(yield* listIn(layer, { capabilities })).toMatchObject({ version: '2025-11-25' })
    })
  )

  const probes: ReadonlyArray<readonly [string, Answer]> = [
    ['lists our version', discovery(['2025-11-25', '2026-07-28'])],
    ['lists only older versions', discovery(['2025-11-25'])],
    ['lists only newer versions', discovery(['2027-01-01'])],
    [
      'lists our version, says nothing of keeping it',
      id =>
        reply({
          jsonrpc: '2.0',
          id,
          result: { supportedVersions: ['2026-07-28'], capabilities: { tools: {} }, ttlMs: -1 }
        })
    ],
    ['answers no discovery', id => reply({ jsonrpc: '2.0', id, result: {} })],
    ['method not found', error(-32_601)],
    ['method not found, 404', error(-32_601, undefined, 404)],
    ['session not found', error(-32_001, undefined, 404)],
    ['header mismatch', error(-32_020, undefined, 400)],
    ['version refused, older ones listed', error(-32_022, { supported: ['2025-06-18'] }, 400)],
    ['version refused, newer ones listed', error(-32_022, { supported: ['2027-01-01'] }, 400)],
    ['version refused, ours listed', error(-32_022, { supported: ['2026-07-28'] }, 400)],
    ['version refused, nothing listed', error(-32_022, undefined, 400)],
    ['400 without a word', () => new Response(null, { status: 400 })],
    ['404 as a page', () => new Response('<h1>No</h1>', { status: 404 })],
    ['405', () => new Response(null, { status: 405 })],
    ['401', () => new Response(null, { status: 401 })],
    ['403', () => new Response(null, { status: 403 })],
    ['500', () => new Response(null, { status: 500 })],
    ['503', () => new Response(null, { status: 503 })],
    [
      'a page, 200',
      () => new Response('<h1>Hi</h1>', { headers: { 'content-type': 'text/html' } })
    ],
    ['no JSON', () => new Response('{', { headers: { 'content-type': 'application/json' } })]
  ]

  it.effect('an empty 202 is an answer, not something to wait for', () =>
    Effect.gen(function* () {
      const { layer } = server(() => new Response(null, { status: 202 }))
      expect((yield* Effect.flip(listIn(layer))).reason._tag).toBe('ProtocolError')
    })
  )

  it.effect.each(probes)('falls back as the official client does: %s', ([, discover]) =>
    Effect.gen(function* () {
      const [theirs, ours] = [server(discover), server(discover)]

      const official = yield* Effect.result(officialListing(url, theirs.layer))

      const effect = yield* Effect.result(listIn(ours.layer))
      expect(Result.isSuccess(effect)).toBe(Result.isSuccess(official))

      const eras = (seen: ReadonlyArray<string>) =>
        seen.some(line => line.startsWith('initialize')) ? 'legacy' : 'modern'

      expect(eras(ours.seen)).toBe(eras(theirs.seen))
    })
  )
})
