import { Brand, Effect } from 'effect'
import { TestDatabaseError, testPgUrl } from './test-databases'

/**
 * A `DATABASE_URL` the reset guard allowed. Only `ensureResettableDatabase` makes one, and the
 * destructive e2e resets take it (`resetPublicSchema` in `scripts/database-sql.ts`,
 * `cleanupTestData` in `e2e/utils/cleanup.ts`), so neither can run on a URL nothing checked.
 */
export type ResettableDatabaseUrl = string & Brand.Brand<'ResettableDatabaseUrl'>

const ResettableDatabaseUrl = Brand.nominal<ResettableDatabaseUrl>()

/** A Neon endpoint's host, `<labels>.neon.tech`: lowercase letters, digits and hyphens only. */
const neonHostPattern = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.neon\.tech$/u

/**
 * The query parameters a Neon lease's URL carries: Neon's connection URI (`sslmode=require`,
 * `channel_binding=require`), which `provision` writes into `.env.test` as Neon returns it. Any
 * other parameter refuses the URL, since a driver may obey it (`host`, `hostaddr`, `port`,
 * `dbname`, `options` and the rest).
 */
const neonQueryParameters: ReadonlySet<string> = new Set(['sslmode', 'channel_binding'])

/**
 * Whether `url` is a Neon URL that connects to Neon. A query `host` or `hostaddr` replaces the
 * URL's host when a TCP driver connects. Confirmed for `@effect/sql-pg` 4.2.0, whose URL parser
 * sets the host from `?host=` after the authority (`dist/internal/config.js`), and for `pg`: run
 * against `pnpm test:pg`'s container, a `.neon.tech` URL with `?host=127.0.0.1` reached it through
 * both. So a query parameter outside `neonQueryParameters` refuses the URL. The host is read as the
 * WHATWG parser reads it (the one `@effect/sql-pg` uses), lowercased, and may hold only letters,
 * digits, hyphens and dots, so a percent-encoded socket path that ends in `.neon.tech` is refused
 * too.
 */
const isNeonUrl = (url: string) => {
  if (!URL.canParse(url)) return false

  const parsed = new URL(url)

  return (
    (parsed.protocol === 'postgres:' || parsed.protocol === 'postgresql:') &&
    neonHostPattern.test(parsed.hostname.toLowerCase()) &&
    [...parsed.searchParams.keys()].every(key => neonQueryParameters.has(key))
  )
}

const refusal = (reason: string) =>
  new TestDatabaseError({
    message:
      `Refusing to reset DATABASE_URL: ${reason}. Only pnpm test:pg's container database ` +
      '(pnpm test:e2e) or the Neon URL from .env.test (pnpm test:e2e:provisioned) may be reset.'
  })

/**
 * The `DATABASE_URL` a destructive e2e reset may run on (`scripts/push-test-db.ts`'s schema drop,
 * the table wipe of `e2e/global-setup.ts` and `e2e/global-teardown.ts`), or a refusal. An
 * allowlist: everything not allowed is refused, so a form of local address this does not know
 * (a unix socket, an IPv4 shorthand, an IPv6-mapped address, a hosts alias, a LAN address) is
 * refused, not reset. Two forms are allowed:
 *
 * - `pnpm test:pg`'s container database: the URL `testPgUrl` accepts from `YOLK_TEST_PG_URL`
 *   (`127.0.0.1`, `yolk_test_<hash>`), string-equal, with no query or fragment.
 * - A Neon URL (`isNeonUrl`): `.env.test`'s disposable lease, with no query parameter but
 *   `sslmode` and `channel_binding`. A shell-only URL never qualifies.
 */
export const ensureResettableDatabase = (
  env: Readonly<Record<string, string | undefined>>,
  testFileUrl?: string
): Effect.Effect<ResettableDatabaseUrl, TestDatabaseError> => {
  const url = env.DATABASE_URL ?? ''

  if (url === '') return Effect.fail(refusal('it is not set'))

  if (url !== url.trim()) return Effect.fail(refusal('it has surrounding whitespace'))

  if (isNeonUrl(url)) {
    return url === testFileUrl
      ? Effect.succeed(ResettableDatabaseUrl(url))
      : Effect.fail(refusal('it does not match the database selected from .env.test'))
  }

  return testPgUrl(env).pipe(
    Effect.mapError(error =>
      refusal(`it is not a Neon URL, and ${error.message.replace(/\.$/u, '')}`)
    ),
    Effect.flatMap(containerUrl => {
      const parsed = new URL(containerUrl)

      return url === containerUrl && parsed.search === '' && parsed.hash === ''
        ? Effect.succeed(ResettableDatabaseUrl(url))
        : Effect.fail(
            refusal("it is not a Neon URL, and not exactly the container's YOLK_TEST_PG_URL")
          )
    })
  )
}
