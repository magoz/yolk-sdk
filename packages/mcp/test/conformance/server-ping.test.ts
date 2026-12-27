/**
 * The opt-in `mcp.legacy.server-ping` case: replay on the synthetic legacy server (exact
 * requests), disagreement drills, passing variants of real client behaviour, and the default
 * listing cases against a pinging server. It does not run in-process against
 * `handleMcpHttpRequest`: the client negotiates the modern era with that server (no `ping` in
 * `2026-07-28`), and the server never pings. The emulator's cross-checks (`@yolk-sdk/emulators`,
 * `test/mcp-conformance.test.ts`) run it in-process and over loopback against the synthetic legacy
 * profile.
 */
import { isDeepStrictEqual } from 'node:util'
import { Deferred, Effect, Layer, Predicate, Ref } from 'effect'
import {
  HttpClient,
  HttpClientError,
  type HttpClientRequest,
  HttpClientResponse
} from 'effect/http'
import { describe, expect, it } from '@effect/vitest'
import {
  decodeWireFixture,
  isWireStreamResponse,
  scanFixtureForSecrets,
  type WireExchange,
  type WireFixture
} from '@yolk-sdk/conformance/fixture'
import { WireFault, makeReplayHttpClient, type ReplayLedgerApi } from '@yolk-sdk/conformance/replay'
import { formatConformanceReport, runConformance } from '@yolk-sdk/conformance/runner'
import {
  legacyListingExchanges,
  legacyServerPingListingExchanges,
  mcpConformanceCases,
  mcpConformanceFixtures,
  mcpConformanceServerPingFixtures,
  mcpConformanceSyntheticTarget,
  mcpConformanceServerPingRequestId,
  mcpLegacySessionCase,
  mcpNegotiationEraCase,
  mcpResponseEncodingCase,
  mcpServerPingCase,
  mcpServerPingLegacyFixture,
  mcpToolsListCase,
  type McpConformanceCase,
  type McpConformanceRequirements
} from '../../src/conformance/index.ts'
import { caseServices, drillFixture, replayLayer } from './helpers.ts'

const now = new Date('2026-10-01T12:00:00.000Z')

const caseId = mcpServerPingCase.id

/** Whether a JSON body is a client-sent response (a body with `result` and without `method`). */
const isClientResponse = (body: unknown): boolean =>
  Predicate.hasProperty(body, 'result') && !Predicate.hasProperty(body, 'method')

/** Index of the client's answer to the server ping (a POST body without `method`). */
const pingAnswerIndex = mcpServerPingLegacyFixture.exchanges.findIndex(exchange =>
  isClientResponse(exchange.request.body)
)

const run = (
  cases: ReadonlyArray<McpConformanceCase>,
  fixtures: ReadonlyArray<WireFixture>,
  layer: Layer.Layer<McpConformanceRequirements>
) =>
  runConformance(cases, {
    target: { kind: 'replay' },
    now,
    fixtures,
    layer: () => layer
  })

const runCase = (fixture: WireFixture, era: 'modern' | 'legacy' = 'legacy') =>
  run([mcpServerPingCase], [fixture], replayLayer([fixture], era))

/** Whether a request is the client's answer to a server request (a body without `method`). */
const isPingAnswer = (request: HttpClientRequest.HttpClientRequest): boolean => {
  if (!Predicate.isTagged(request.body, 'Uint8Array')) return false

  const text = new TextDecoder().decode(request.body.body)

  return text.includes('"result"') && !text.includes('"method"')
}

/**
 * The fixture's replay, except that the client's answer to the ping, once the replay has consumed
 * its recorded exchange (replay matches per method and URL in order), is answered by `pingAnswer`
 * (with `faults` on the replay and the synthetic legacy target with `timeoutMs`). It picks the
 * answer by its body.
 */
const pingAnswerLayer = (
  pingAnswer: (
    request: HttpClientRequest.HttpClientRequest
  ) => Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError>,
  options: { readonly faults?: ReadonlyArray<WireFault>; readonly timeoutMs?: number } = {}
) =>
  Layer.mergeAll(
    Layer.effect(
      HttpClient.HttpClient,
      Effect.gen(function* () {
        const replay = yield* makeReplayHttpClient([mcpServerPingLegacyFixture], {
          faults: options.faults ?? []
        })

        return HttpClient.make(request =>
          isPingAnswer(request)
            ? replay.client.execute(request).pipe(Effect.andThen(pingAnswer(request)))
            : replay.client.execute(request)
        )
      })
    ),
    caseServices({
      ...mcpConformanceSyntheticTarget('legacy'),
      timeoutMs: options.timeoutMs ?? 5_000
    })
  )

const answerWith =
  (status: number, body: string | null, headers: Record<string, string> = {}) =>
  (request: HttpClientRequest.HttpClientRequest) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, new Response(body, { status, headers })))

const transportFailure = (request: HttpClientRequest.HttpClientRequest) =>
  Effect.fail(
    new HttpClientError.HttpClientError({
      reason: new HttpClientError.TransportError({ request, description: 'synthetic drop' })
    })
  )

/** The ping fixture with the server's ping (and so the client's answer) under another id. */
const withPingId = (id: string | number): WireFixture => {
  const exchanges: ReadonlyArray<WireExchange> = legacyServerPingListingExchanges().map(
    (exchange, index) => {
      if (index === pingAnswerIndex) {
        return {
          ...exchange,
          request: { ...exchange.request, body: { jsonrpc: '2.0', id, result: {} } }
        }
      }

      const response = exchange.response
      const recordedId = JSON.stringify(mcpConformanceServerPingRequestId)

      return isWireStreamResponse(response)
        ? {
            ...exchange,
            response: {
              ...response,
              chunks: response.chunks.map(chunk =>
                Predicate.isString(chunk) ? chunk.replace(recordedId, JSON.stringify(id)) : chunk
              )
            }
          }
        : exchange
    }
  )

  return drillFixture(caseId, 'legacy', exchanges)
}

describe('mcp.legacy.server-ping (opt-in)', () => {
  it.effect('is a read case outside the default suite, with one synthetic legacy fixture', () =>
    Effect.gen(function* () {
      expect(mcpServerPingCase.safety).toBe('read')
      expect(mcpServerPingCase.observed).toBeUndefined()
      expect(mcpConformanceCases).not.toContain(mcpServerPingCase)
      expect(mcpServerPingCase.fixtures).toEqual(
        mcpConformanceServerPingFixtures.map(fixture => fixture.id)
      )
      expect(mcpConformanceServerPingFixtures).toEqual([mcpServerPingLegacyFixture])
      expect(mcpConformanceFixtures).not.toContain(mcpServerPingLegacyFixture)
      expect((yield* decodeWireFixture(mcpServerPingLegacyFixture)).caseId).toBe(caseId)
      expect(scanFixtureForSecrets(mcpServerPingLegacyFixture)).toEqual([])
      expect(mcpServerPingLegacyFixture).toMatchObject({
        id: 'mcp.legacy.server-ping.legacy.synthetic',
        evidence: 'unverified',
        account: 'synthetic',
        endpoint: 'https://mcp.example.test/legacy/mcp'
      })
      expect(mcpServerPingLegacyFixture.note).toContain('MCP 2025-11-25')
      expect(pingAnswerIndex).toBe(2)
    })
  )

  it.effect('passes on the synthetic legacy server, sending exactly the fixture requests', () =>
    Effect.gen(function* () {
      const fixture = mcpServerPingLegacyFixture
      const report = yield* runCase(fixture)

      expect(report.summary, formatConformanceReport(report)).toEqual({
        passed: 1,
        failed: 0,
        skipped: 0
      })

      const ledger = yield* Ref.make<ReplayLedgerApi | undefined>(undefined)

      yield* mcpServerPingCase.run.pipe(
        Effect.provide(replayLayer([fixture], 'legacy', { ledger }))
      )

      const api = yield* Ref.get(ledger)

      if (api === undefined) return expect.fail('no ledger')

      expect(yield* api.remaining).toEqual([])

      const entries = yield* api.entries

      // Every request in the fixture's order: the client reads on once its answer to the ping was
      // taken, so that answer comes before notifications/initialized.
      expect(entries.map(entry => [entry.method, entry.bodyJson])).toEqual(
        fixture.exchanges.map(({ request }) => [request.method, request.body])
      )

      for (const entry of entries) {
        if (entry.match.outcome !== 'matched') {
          return expect.fail(`unmatched ${entry.method} ${entry.url}`)
        }

        // The recorded request with this body (replay matches by position, not by body).
        const exchange = fixture.exchanges.find(
          recorded =>
            recorded.request.method === entry.method &&
            isDeepStrictEqual(recorded.request.body, entry.bodyJson)
        )

        // The headers the fixture records are the MCP ones the client sends, exactly.
        expect(
          Object.fromEntries(
            Object.entries(entry.headers).filter(
              ([name]) => name === 'accept' || name === 'content-type' || name.startsWith('mcp-')
            )
          )
        ).toEqual(exchange?.request.headers)
      }
    })
  )

  it.effect('fails when the server rejects the answer to its ping', () =>
    Effect.gen(function* () {
      const report = yield* run(
        [mcpServerPingCase],
        [mcpServerPingLegacyFixture],
        pingAnswerLayer(answerWith(400, null))
      )

      expect(report.summary.failed, formatConformanceReport(report)).toBe(1)
      expect(formatConformanceReport(report)).toContain('202')
    })
  )

  it.effect('fails when the server answers the ping answer 202 with a body', () =>
    Effect.gen(function* () {
      const report = yield* run(
        [mcpServerPingCase],
        [mcpServerPingLegacyFixture],
        pingAnswerLayer(answerWith(202, '{}', { 'content-type': 'application/json' }))
      )

      expect(report.summary.failed, formatConformanceReport(report)).toBe(1)
    })
  )

  // The observer records a request before the transport answers it: missing acceptance evidence
  // must fail.
  it.effect('fails when the answer to the ping never reaches the server (transport failure)', () =>
    Effect.gen(function* () {
      const report = yield* run(
        [mcpServerPingCase],
        [mcpServerPingLegacyFixture],
        pingAnswerLayer(transportFailure)
      )

      expect(report.summary.failed, formatConformanceReport(report)).toBe(1)
      expect(formatConformanceReport(report)).toContain('no answer was observed')
    })
  )

  it.live('fails when the server never answers the ping answer', () =>
    Effect.gen(function* () {
      const report = yield* run(
        [mcpServerPingCase],
        [mcpServerPingLegacyFixture],
        pingAnswerLayer(() => Effect.never, { timeoutMs: 300 })
      )

      expect(report.summary.failed, formatConformanceReport(report)).toBe(1)
      expect(formatConformanceReport(report)).toContain('no answer was observed')
    })
  )

  it.effect('serves a server that waits for the ping answer before it goes on', () =>
    Effect.gen(function* () {
      // The `initialize` stream (POST attempt 2) is held after the ping until the answer arrives.
      const answered = yield* Deferred.make<void>()

      const report = yield* run(
        [mcpServerPingCase],
        [mcpServerPingLegacyFixture],
        pingAnswerLayer(
          request =>
            Deferred.succeed(answered, undefined).pipe(
              Effect.andThen(answerWith(202, null)(request))
            ),
          {
            faults: [
              WireFault.HoldAfterChunks({
                match: { method: 'POST' },
                attempt: 2,
                chunks: 1,
                release: Deferred.await(answered)
              })
            ]
          }
        )
      )

      expect(report.summary, formatConformanceReport(report)).toEqual({
        passed: 1,
        failed: 0,
        skipped: 0
      })
    })
  )

  it.effect('fails its precondition on a server that never pings', () =>
    Effect.gen(function* () {
      const plain = drillFixture(caseId, 'legacy', legacyListingExchanges())
      const report = yield* runCase(plain)

      expect(report.summary.failed, formatConformanceReport(report)).toBe(1)
      expect(formatConformanceReport(report)).toContain('precondition: no answer')
    })
  )

  it.effect('fails its precondition on a modern target before any request', () =>
    Effect.gen(function* () {
      const report = yield* runCase(mcpServerPingLegacyFixture, 'modern')

      expect(report.summary.failed, formatConformanceReport(report)).toBe(1)
      expect(formatConformanceReport(report)).toContain('needs a legacy target')
    })
  )

  for (const id of [7, 'ping 0001'] as const) {
    it.effect(`passes when the server pings with id ${JSON.stringify(id)} (echoed as sent)`, () =>
      Effect.gen(function* () {
        const report = yield* runCase(withPingId(id))

        expect(report.summary, formatConformanceReport(report)).toEqual({
          passed: 1,
          failed: 0,
          skipped: 0
        })
      })
    )
  }

  it.effect('the client answers the ping on a POST without mcp-protocol-version', () =>
    Effect.gen(function* () {
      const answer = mcpServerPingLegacyFixture.exchanges[pingAnswerIndex]

      expect(answer?.request.headers).toEqual({
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        'mcp-session-id': 'yolk-synthetic-session-0001'
      })
      expect(answer?.request.body).toEqual({
        jsonrpc: '2.0',
        id: mcpConformanceServerPingRequestId,
        result: {}
      })
    })
  )

  it.effect('the default listing cases pass against the pinging server', () =>
    Effect.gen(function* () {
      const cases = [
        mcpNegotiationEraCase,
        mcpLegacySessionCase,
        mcpResponseEncodingCase,
        mcpToolsListCase
      ]

      // Without skipping client-sent responses, `mcp.transport.response-encoding` read the 202 to
      // the ping answer as an answer to a request and failed.
      for (const testCase of cases) {
        const fixture = drillFixture(testCase.id, 'legacy', legacyServerPingListingExchanges())
        const report = yield* run([testCase], [fixture], replayLayer([fixture], 'legacy'))

        expect(report.summary, `${testCase.id}\n${formatConformanceReport(report)}`).toEqual({
          passed: 1,
          failed: 0,
          skipped: 0
        })
      }
    })
  )
})
