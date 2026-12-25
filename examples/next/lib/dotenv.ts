import dotenv from 'dotenv'
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

/** Reads one env file's values, or undefined when it does not exist. Never writes the env. */
export type EnvFileReader = (path: string) => Readonly<Record<string, string>> | undefined

/** The environment `loadAppEnv` reads and writes (`process.env` at import). */
export type AppEnv = Record<string, string | undefined>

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
const testPgDatabaseUrl = (env: AppEnv) => {
  const source = env.YOLK_TEST_PG_URL

  if (source === undefined || source === '') return undefined

  const databaseUrl = env.DATABASE_URL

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

/** Copies `values` into `env`; with `override`, over what `env` already holds (dotenv's rule). */
const apply = (env: AppEnv, values: Readonly<Record<string, string>>, override: boolean) => {
  for (const [key, value] of Object.entries(values)) {
    if (override || env[key] === undefined) env[key] = value
  }
}

/**
 * Loads the app's env files from `appDir` into `env`. In `NODE_ENV=test`, only `.env.test`, over
 * inherited values; otherwise `.env.local`, then `.env`, under them. Return the selected test
 * file URL separately so destructive commands can distinguish it from inherited credentials.
 */
export const loadAppEnv = (env: AppEnv, read: EnvFileReader, appDir: string) => {
  if (env.NODE_ENV === 'test') {
    const testPgUrl = testPgDatabaseUrl(env)
    const testEnv = read(join(appDir, '.env.test'))

    if (testEnv !== undefined) apply(env, testEnv, true)

    // Schema resets recreate enum OIDs. Avoid pooler-cached prepared statements,
    // using only this test file's URL, never an inherited development credential.
    const unpooledUrl = testEnv?.DATABASE_URL_UNPOOLED

    if (testPgUrl !== undefined) {
      env.DATABASE_URL = testPgUrl
      delete env.DATABASE_URL_UNPOOLED

      return undefined
    } else if (unpooledUrl !== undefined && unpooledUrl.length > 0) {
      env.DATABASE_URL = unpooledUrl

      return unpooledUrl
    } else {
      return testEnv?.DATABASE_URL
    }
  } else {
    for (const file of ['.env.local', '.env']) {
      const values = read(join(appDir, file))

      if (values !== undefined) apply(env, values, false)
    }

    return undefined
  }
}

/**
 * The env files on disk, parsed by `dotenv.parse`. Two differences from the `dotenv.config` it
 * replaced: a file that exists but cannot be read (permissions, a directory) throws instead of
 * loading nothing, and there is no `.env.vault` decryption (this app keeps none).
 */
export const readEnvFile: EnvFileReader = path =>
  existsSync(path) ? dotenv.parse(readFileSync(path)) : undefined

export const testFileDatabaseUrl = loadAppEnv(
  process.env,
  readEnvFile,
  join(dirname(fileURLToPath(import.meta.url)), '..')
)
