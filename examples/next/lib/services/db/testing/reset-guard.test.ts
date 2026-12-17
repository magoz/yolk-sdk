import { hostname } from 'node:os'
import { describe, expect, expectTypeOf, it } from '@effect/vitest'
import { Effect } from 'effect'
import { cleanupTestData } from '../../../../e2e/utils/cleanup'
import { resetPublicSchema } from '../../../../scripts/database-sql'
import { ensureResettableDatabase } from './reset-guard'
import type { ResettableDatabaseUrl } from './reset-guard'

const containerUrl = 'postgresql://postgres:postgres@127.0.0.1:49153/yolk_test_0123456789'

const neonUrl = 'postgresql://u:p@ep-x-pooler.eu-central-1.aws.neon.tech/neondb?sslmode=require'

/** Every form a TCP driver would take to this machine (or off Neon), none of them allowed. */
const bypasses: ReadonlyArray<readonly [string, string]> = [
  ['unix socket, empty host', 'postgresql:///app'],
  ['percent-encoded socket path', 'postgresql://%2Fvar%2Frun%2Fpostgresql/app'],
  ['percent-encoded socket path ending in .neon.tech', 'postgresql://%2Ftmp%2Fx.neon.tech/app'],
  ['LOCALHOST', 'postgresql://me@LOCALHOST:5432/app'],
  ['localhost with a trailing dot', 'postgresql://me@localhost.:5432/app'],
  ['localhost', 'postgresql://me@localhost:5432/app'],
  ['IPv4 shorthand 127.1', 'postgresql://me@127.1:5432/app'],
  ['IPv4 as one number', 'postgresql://me@2130706433:5432/app'],
  ['0', 'postgresql://me@0:5432/app'],
  ['0.0.0.0', 'postgresql://me@0.0.0.0:5432/app'],
  ['::1', 'postgresql://me@[::1]:5432/app'],
  ['IPv6-mapped IPv4', 'postgresql://me@[::ffff:127.0.0.1]:5432/app'],
  ['a hosts alias', 'postgresql://me@db.local:5432/app'],
  ["the machine's hostname", `postgresql://me@${hostname()}:5432/app`],
  ['a LAN address', 'postgresql://me@192.168.1.10:5432/app'],
  ['Neon with ?host=localhost', `${neonUrl}&host=localhost`],
  ['Neon with ?host= a socket', 'postgresql://u:p@ep-x.neon.tech/neondb?host=/var/run/postgresql'],
  [
    'Neon with a percent-encoded host key',
    'postgresql://u:p@ep-x.neon.tech/neondb?ho%73t=127.0.0.1'
  ],
  ['Neon with ?hostaddr=', 'postgresql://u:p@ep-x.neon.tech/neondb?hostaddr=127.0.0.1'],
  ['Neon with ?HOST= (an unlisted key)', 'postgresql://u:p@ep-x.neon.tech/neondb?HOST=127.0.0.1'],
  ['Neon with ?options=', 'postgresql://u:p@ep-x.neon.tech/neondb?sslmode=require&options=-c%20x'],
  ['Neon with ?port=', 'postgresql://u:p@ep-x.neon.tech/neondb?port=5432'],
  [
    'a Neon name in the userinfo, host 127.0.0.1',
    'postgresql://user@ep-x.neon.tech@127.0.0.1/neondb'
  ],
  ['a host that only contains neon.tech', 'postgresql://u:p@ep-x.neon.tech.evil.test/neondb'],
  [
    'a non-container database on the container server',
    'postgresql://postgres:postgres@127.0.0.1:49153/app'
  ],
  ['the container URL with a query', `${containerUrl}?host=/var/run/postgresql`],
  ['surrounding whitespace', ` ${neonUrl}`],
  ['not a URL', 'not a url']
]

const refusal = (env: Readonly<Record<string, string | undefined>>) =>
  Effect.flip(ensureResettableDatabase(env)).pipe(Effect.map(error => error.message))

describe('ensureResettableDatabase', () => {
  for (const [form, url] of bypasses) {
    it.effect(`refuses ${form}, with or without the container`, () =>
      Effect.gen(function* () {
        expect(yield* refusal({ DATABASE_URL: url })).toContain('Refusing to reset')
        expect(yield* refusal({ DATABASE_URL: url, YOLK_TEST_PG_URL: containerUrl })).toContain(
          'Refusing to reset'
        )
      })
    )
  }

  it.effect('refuses an unset or empty DATABASE_URL', () =>
    Effect.gen(function* () {
      expect(yield* refusal({})).toContain('not set')
      expect(yield* refusal({ DATABASE_URL: '', YOLK_TEST_PG_URL: containerUrl })).toContain(
        'not set'
      )
    })
  )

  it.effect('refuses a YOLK_TEST_PG_URL that is not the container database', () =>
    Effect.gen(function* () {
      const local = 'postgresql://me@127.0.0.1:5432/app'

      expect(yield* refusal({ DATABASE_URL: local, YOLK_TEST_PG_URL: local })).toContain(
        'yolk_test_<hash>'
      )
    })
  )

  it.effect(
    'refuses the container URL with a query even when YOLK_TEST_PG_URL carries it too',
    () =>
      Effect.gen(function* () {
        const withQuery = `${containerUrl}?host=/var/run/postgresql`

        expect(yield* refusal({ DATABASE_URL: withQuery, YOLK_TEST_PG_URL: withQuery })).toContain(
          "not exactly the container's YOLK_TEST_PG_URL"
        )
      })
  )

  it.effect("allows the container's own database, string-equal to YOLK_TEST_PG_URL", () =>
    Effect.gen(function* () {
      expect(
        yield* ensureResettableDatabase({
          DATABASE_URL: containerUrl,
          YOLK_TEST_PG_URL: containerUrl
        })
      ).toBe(containerUrl)
    })
  )

  it.effect('refuses inherited Neon URLs and changes after loading the test file', () =>
    Effect.gen(function* () {
      const env = { DATABASE_URL: neonUrl, NODE_ENV: 'test' }
      expect(yield* refusal(env)).toContain('.env.test')

      const error = yield* Effect.flip(
        ensureResettableDatabase(env, `${neonUrl}&channel_binding=require`)
      )

      expect(error.message).toContain('.env.test')
      expect(error.message).not.toContain(neonUrl)
    })
  )

  it.effect(
    "allows a clean Neon URL from the test file with a lease's sslmode and channel_binding",
    () =>
      Effect.gen(function* () {
        expect(yield* ensureResettableDatabase({ DATABASE_URL: neonUrl }, neonUrl)).toBe(neonUrl)

        const upper = 'postgresql://u:p@EP-X.EU-CENTRAL-1.AWS.NEON.TECH/neondb'
        const lease = `${neonUrl}&channel_binding=require`

        expect(yield* ensureResettableDatabase({ DATABASE_URL: upper }, upper)).toBe(upper)
        expect(yield* ensureResettableDatabase({ DATABASE_URL: lease }, lease)).toBe(lease)
      })
  )

  it('is the only way to the destructive resets: both take its branded URL, not a string', () => {
    expectTypeOf(resetPublicSchema).parameter(0).toEqualTypeOf<ResettableDatabaseUrl>()
    expectTypeOf(cleanupTestData).parameter(0).toEqualTypeOf<ResettableDatabaseUrl>()
    expectTypeOf<string>().not.toExtend<ResettableDatabaseUrl>()
  })
})
