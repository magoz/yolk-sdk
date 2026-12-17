import { describe, expect, it } from '@effect/vitest'
import { Effect, Layer } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { BearerTokenCredential } from '@yolk-sdk/connectors'
import {
  connectorHttpClientsFromEffectHttpClientLayer,
  staticCredentialResolverLayer
} from '@yolk-sdk/connectors/conformance'
import {
  FastmailConformanceConfig,
  fastmailConformanceCases,
  fastmailConformanceFixtures,
  fastmailConformanceFixtureSeeds
} from '@yolk-sdk/connectors/fastmail/conformance'
import { formatConformanceReport, runConformance } from '@yolk-sdk/conformance/runner'
import { fastmailEmulatorOrigin, makeFastmailEmulator } from '../src/fastmail.ts'
import { serveFetchHandler } from '../src/node.ts'
import { EmulatedHttpClient, EmulatorRoute, InProcessHttpClient } from '../src/router.ts'

const token = 'synthetic-practice-key'

const authorization = `Bearer ${token}`

const origin = fastmailEmulatorOrigin

const open = Effect.acquireRelease(Effect.promise(makeFastmailEmulator), emulator =>
  Effect.promise(() => emulator.close())
)

describe('Fastmail JMAP', () => {
  for (const kind of ['in-process', 'emulated'] as const) {
    it.effect(`runs the connector ${kind}`, () =>
      Effect.scoped(
        Effect.gen(function* () {
          const emulator = yield* open

          const http =
            kind === 'in-process'
              ? InProcessHttpClient.layer([EmulatorRoute.handler(origin, emulator.fetch)])
              : EmulatedHttpClient.layer([
                  EmulatorRoute.url(
                    origin,
                    (yield* serveFetchHandler(emulator.fetchOn(origin))).url
                  )
                ]).pipe(Layer.provide(FetchHttpClient.layer))

          const report = yield* runConformance(fastmailConformanceCases, {
            target: { kind },
            now: new Date('2026-12-17'),
            layer: () =>
              Layer.mergeAll(
                connectorHttpClientsFromEffectHttpClientLayer.pipe(Layer.provide(http)),
                staticCredentialResolverLayer(BearerTokenCredential.make({ token })),
                Layer.succeed(FastmailConformanceConfig, fastmailConformanceFixtureSeeds)
              )
          })

          expect(report.summary, formatConformanceReport(report)).toEqual({
            passed: 4,
            failed: 0,
            skipped: 0
          })
          expect(emulator.ledger.entries()).toHaveLength(8)
          expect(JSON.stringify(emulator.ledger.entries())).not.toContain(token)
          expect(emulator.snapshot()).toEqual({})
        })
      )
    )
  }

  it.effect(
    'matches every response byte for byte and rejects writes without consuming a fault',
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const emulator = yield* open

          for (const fixture of fastmailConformanceFixtures)
            for (const { request, response } of fixture.exchanges) {
              const result = yield* Effect.promise(() =>
                emulator.fetch(
                  new Request(request.url, {
                    method: request.method,
                    headers: { ...request.headers, authorization },
                    body: JSON.stringify(request.body)
                  })
                )
              )

              expect(result.status).toBe(response.status)
              expect(result.headers.get('content-type')).toBe('application/json')
              expect(result.headers.get('x-emulator-evidence')).toBe('unverified')
              expect(yield* Effect.promise(() => result.text())).toEqual(
                'body' in response ? response.body : undefined
              )
            }

          emulator.faults.add({ kind: 'status', status: 429, count: 1 })

          for (const request of [
            new Request(`${origin}/jmap/session`),
            new Request(`${origin}/jmap/session?q=${token}`, { headers: { authorization } }),
            new Request(`${origin}/jmap/api/`, {
              method: 'POST',
              headers: { authorization, 'content-type': 'application/json' },
              body: JSON.stringify({
                methodCalls: [['Email/set', { destroy: ['Mpractice'] }, '0']]
              })
            })
          ]) {
            expect((yield* Effect.promise(() => emulator.fetch(request))).status).toBe(400)
          }

          expect(
            (yield* Effect.promise(() =>
              emulator.fetch(new Request(`${origin}/jmap/session`, { headers: { authorization } }))
            )).status
          ).toBe(429)
          expect(JSON.stringify(emulator.ledger.entries())).not.toContain(token)
        })
      )
  )
})
