import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import {
  copiesToDrop,
  redactedLastLine,
  templateName,
  testDatabaseUrl,
  testPgUrl,
  workerDatabase,
  workerDatabaseName
} from './test-databases'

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

describe('the destructive operations guard themselves', () => {
  it.effect('only the container database is ever a test-pg URL, never a local Postgres', () =>
    Effect.gen(function* () {
      for (const url of [
        'postgresql://postgres:postgres@127.0.0.1:5432/postgres',
        'postgresql://me@127.0.0.1:5432/myapp_development',
        'postgresql://postgres:postgres@127.0.0.1:49153/yolk_test_0123456789_w1',
        'postgresql://postgres:postgres@127.0.0.1:49153/yolk_test_xyz'
      ]) {
        const error = yield* Effect.flip(testPgUrl({ YOLK_TEST_PG_URL: url }))

        expect(error.message, url).toContain('yolk_test_')
      }
    })
  )

  it.effect('drops only well-formed copies of the run, refusing any other name it reads back', () =>
    Effect.gen(function* () {
      const prefix = 'yolk_test_0123456789_w'

      const kept = yield* copiesToDrop(prefix, [
        'yolk_test_0123456789_w1',
        'yolk_test_0123456789_w12'
      ])

      expect(kept).toEqual(['yolk_test_0123456789_w1', 'yolk_test_0123456789_w12'])

      for (const name of [
        'yolk_test_0123456789_w1"; DROP DATABASE postgres; --',
        'yolk_test_0123456789_W1',
        'postgres'
      ]) {
        const error = yield* Effect.flip(copiesToDrop(prefix, [name]))

        expect(error.message, name).toContain('Not a test database copy')
      }
    })
  )

  it('take only a URL testPgUrl built', () => {
    // Never run: the call below must not type-check.
    const plain = () =>
      // @ts-expect-error A plain string is not a TestPgUrl; only testPgUrl makes one.
      workerDatabase('postgresql://postgres:postgres@127.0.0.1:5432/postgres', 1)

    expect(plain).toBeTypeOf('function')
  })
})

describe('redactedLastLine', () => {
  it('keeps the last line of a failure, without the URLs in it', () => {
    expect(
      redactedLastLine('warming up\nError: connect postgresql://u:secret@127.0.0.1:5/db failed\n\n')
    ).toBe('Error: connect <url> failed')
    expect(redactedLastLine('')).toBe('no output')
  })
})
