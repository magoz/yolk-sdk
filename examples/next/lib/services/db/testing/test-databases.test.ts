import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { templateName, testDatabaseUrl, testPgUrl, workerDatabaseName } from './test-databases'

const baseUrl = 'postgresql://postgres:postgres@127.0.0.1:49153/yolk_test_0123456789'

describe('test database copies', () => {
  it.effect('take the container URL only from pnpm test:pg, on loopback', () =>
    Effect.gen(function* () {
      expect(yield* testPgUrl({ YOLK_TEST_PG_URL: baseUrl })).toBe(baseUrl)

      const unset = yield* Effect.flip(testPgUrl({ DATABASE_URL: baseUrl }))

      const remote = yield* Effect.flip(
        testPgUrl({ YOLK_TEST_PG_URL: 'postgresql://u:p@db.example.test/neondb' })
      )

      expect(unset.message).toContain('pnpm test:db')
      expect(remote.message).toContain('must name the local test-pg container')
    })
  )

  it.effect('are named beside the test database, one per worker', () =>
    Effect.gen(function* () {
      expect(yield* templateName(baseUrl)).toBe('yolk_test_0123456789_template')
      expect(yield* workerDatabaseName(baseUrl, 3)).toBe('yolk_test_0123456789_w3')
      expect(testDatabaseUrl(baseUrl, 'yolk_test_0123456789_w3')).toBe(
        'postgresql://postgres:postgres@127.0.0.1:49153/yolk_test_0123456789_w3'
      )
    })
  )

  it.effect('refuse a name SQL would have to quote', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(templateName('postgresql://u@127.0.0.1:1/db"; DROP'))

      expect(error.message).toContain('Not a test database name')
    })
  )
})
