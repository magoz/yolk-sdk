import { expect, it } from '@effect/vitest'
import { Effect, Layer } from 'effect'
import { decodeWireFixture, scanFixtureForSecrets } from '@yolk-sdk/conformance/fixture'
import { ReplayHttpClient } from '@yolk-sdk/conformance/replay'
import { formatConformanceReport, runConformance } from '@yolk-sdk/conformance/runner'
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

it.effect('replays the synthetic Fastmail reads through the real connector', () =>
  Effect.gen(function* () {
    for (const fixture of fastmailConformanceFixtures) {
      expect(yield* decodeWireFixture(fixture)).toEqual(fixture)
      expect(scanFixtureForSecrets(fixture)).toEqual([])
      expect(fixture.evidence).toBe('unverified')
    }

    const report = yield* runConformance(fastmailConformanceCases, {
      target: { kind: 'replay' },
      now: new Date('2026-12-17'),
      layer: testCase =>
        Layer.mergeAll(
          connectorHttpClientsFromEffectHttpClientLayer.pipe(
            Layer.provide(
              ReplayHttpClient.layer(
                fastmailConformanceFixtures.filter(f => testCase.fixtures.includes(f.id))
              )
            )
          ),
          staticCredentialResolverLayer(
            BearerTokenCredential.make({ token: 'synthetic-practice-key' })
          ),
          Layer.succeed(FastmailConformanceConfig, fastmailConformanceFixtureSeeds)
        )
    })

    expect(report.summary, formatConformanceReport(report)).toEqual({
      passed: 4,
      failed: 0,
      skipped: 0
    })
  })
)
