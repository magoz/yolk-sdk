import dotenv from 'dotenv'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const appEnv = (fileName: string) => join(dirname(fileURLToPath(import.meta.url)), '..', fileName)

// A copy of `isLoopbackUrl` in `lib/services/db/testing/test-databases.ts`: this module loads the
// env for Playwright, drizzle-kit and every Vitest setup file, so it imports nothing of the app's.
const isLoopback = (value: string | undefined) =>
  value !== undefined && URL.canParse(value) && new URL(value).hostname === '127.0.0.1'

/**
 * The database `pnpm test:pg run` chose (`scripts/test-pg.ts`), or undefined outside it. The CLI
 * sets `YOLK_TEST_PG_URL` and `DATABASE_URL` together; a DB suite's worker then moves
 * `DATABASE_URL` to its own copy on the same server. Both must name that loopback server, so a
 * shell or env-file URL never pairs with the container's reset permission.
 */
const testPgDatabaseUrl = () => {
  const source = process.env.YOLK_TEST_PG_URL

  if (source === undefined || source === '') return undefined

  const databaseUrl = process.env.DATABASE_URL

  if (
    databaseUrl === undefined ||
    !isLoopback(source) ||
    !isLoopback(databaseUrl) ||
    new URL(databaseUrl).host !== new URL(source).host
  ) {
    throw new Error('YOLK_TEST_PG_URL and DATABASE_URL must name the test-pg container.')
  }

  return databaseUrl
}

if (process.env.NODE_ENV === 'test') {
  const testPgUrl = testPgDatabaseUrl()
  const testEnv = dotenv.config({ path: appEnv('.env.test'), override: true, quiet: true }).parsed

  // Schema resets recreate enum OIDs. Avoid pooler-cached prepared statements,
  // using only this test file's URL, never an inherited development credential.
  const unpooledUrl = testEnv?.DATABASE_URL_UNPOOLED

  if (testPgUrl !== undefined) {
    process.env.DATABASE_URL = testPgUrl
    delete process.env.DATABASE_URL_UNPOOLED
  } else if (unpooledUrl !== undefined && unpooledUrl.length > 0) {
    process.env.DATABASE_URL = unpooledUrl
  }
} else {
  dotenv.config({ path: appEnv('.env.local'), quiet: true })
  dotenv.config({ path: appEnv('.env'), quiet: true })
}
