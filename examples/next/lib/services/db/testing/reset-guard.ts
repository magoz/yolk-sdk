import { Effect } from 'effect'
import { isLocalDatabaseUrl } from '../database-url'
import { TestDatabaseError, testPgUrl } from './test-databases'

/**
 * Whether `url` names a server on this machine, for the reset guard: the driver selection's hosts
 * (`isLocalDatabaseUrl`) plus every other loopback address and `0.0.0.0`, which a TCP driver also
 * reaches here. Wider than the driver's set on purpose: a host this misses is not refused.
 */
const isOnThisMachine = (url: string) => {
  if (isLocalDatabaseUrl(url)) return true

  if (!URL.canParse(url)) return false

  const host = new URL(url).hostname

  return host === '0.0.0.0' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/u.test(host)
}

/**
 * Refuses a destructive e2e reset (`scripts/push-test-db.ts`'s schema drop, the table wipe of
 * `e2e/global-setup.ts` and `e2e/global-teardown.ts`) on `env.DATABASE_URL` unless it may be
 * reset. A URL on this machine may only when it is `pnpm test:pg`'s container database: the URL
 * `testPgUrl` accepts from `YOLK_TEST_PG_URL` (`127.0.0.1`, `yolk_test_<hash>`), and
 * `DATABASE_URL` names that same URL. So a developer's own local Postgres in `.env.test` or the
 * shell is never dropped. Any other URL keeps the provisioned path (`.env.test`'s disposable Neon
 * lease, `pnpm test:e2e:provisioned`).
 */
export const ensureResettableDatabase = (env: Readonly<Record<string, string | undefined>>) => {
  const url = (env.DATABASE_URL ?? '').trim()

  if (url === '') {
    return Effect.fail(
      new TestDatabaseError({ message: 'DATABASE_URL is not set: nothing to reset.' })
    )
  }

  if (!isOnThisMachine(url)) return Effect.void

  return testPgUrl(env).pipe(
    Effect.mapError(
      error =>
        new TestDatabaseError({
          message: `Refusing to reset a database on this machine that is not pnpm test:pg's container: ${error.message}`
        })
    ),
    Effect.flatMap(containerUrl =>
      containerUrl === url
        ? Effect.void
        : Effect.fail(
            new TestDatabaseError({
              message:
                "Refusing to reset a database on this machine that is not pnpm test:pg's container: DATABASE_URL does not name YOLK_TEST_PG_URL's database."
            })
          )
    )
  )
}
