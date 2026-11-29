import { describe, expect, it } from '@effect/vitest'
import { Effect, Exit } from 'effect'
import { ensureResettableDatabase } from './reset-guard'

const containerUrl = 'postgresql://postgres:postgres@127.0.0.1:49153/yolk_test_0123456789'

const neonUrl = 'postgresql://u:p@ep-x-pooler.eu-central-1.aws.neon.tech/neondb'

const refusal = (env: Readonly<Record<string, string | undefined>>) =>
  Effect.flip(ensureResettableDatabase(env)).pipe(Effect.map(error => error.message))

describe('ensureResettableDatabase', () => {
  it.effect("refuses a local URL without pnpm test:pg's container", () =>
    Effect.gen(function* () {
      for (const url of [
        'postgresql://me@localhost:5432/app',
        'postgresql://me@127.0.0.1:5432/app',
        'postgresql://me@[::1]:5432/app',
        'postgresql://me@127.0.1.1:5432/app',
        'postgresql://me@0.0.0.0:5432/app',
        containerUrl
      ]) {
        expect(yield* refusal({ DATABASE_URL: url })).toContain('Refusing to reset')
      }
    })
  )

  it.effect(
    "refuses a local URL that is not the container's database, with the container set",
    () =>
      Effect.gen(function* () {
        expect(
          yield* refusal({
            DATABASE_URL: 'postgresql://me@localhost:5432/app',
            YOLK_TEST_PG_URL: containerUrl
          })
        ).toContain('does not name')

        expect(
          yield* refusal({
            DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:49153/app',
            YOLK_TEST_PG_URL: containerUrl
          })
        ).toContain('does not name')

        expect(
          yield* refusal({
            DATABASE_URL: 'postgresql://me@127.0.0.1:5432/app',
            YOLK_TEST_PG_URL: 'postgresql://me@127.0.0.1:5432/app'
          })
        ).toContain('yolk_test_<hash>')
      })
  )

  it.effect("allows the container's own database, and Neon as before", () =>
    Effect.gen(function* () {
      const container = yield* Effect.exit(
        ensureResettableDatabase({ DATABASE_URL: containerUrl, YOLK_TEST_PG_URL: containerUrl })
      )

      const neon = yield* Effect.exit(ensureResettableDatabase({ DATABASE_URL: neonUrl }))

      expect(Exit.isSuccess(container)).toBe(true)
      expect(Exit.isSuccess(neon)).toBe(true)
    })
  )

  it.effect('refuses when DATABASE_URL is unset', () =>
    Effect.gen(function* () {
      expect(yield* refusal({})).toContain('not set')
    })
  )
})
