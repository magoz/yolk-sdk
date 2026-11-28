import { execFile } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { layer as pgLayer } from '@effect/sql-pg/PgClient'
import { Brand, Data, Duration, Effect, Redacted, Schedule, Schema } from 'effect'
import { SqlClient } from 'effect/sql/SqlClient'

/**
 * Disposable copies of the test database, so DB suites run in parallel without sharing rows
 * (`docs/adr/0018-local-test-database.md`): one template per run (the app's schema applied to
 * it) and one clone of it per Vitest worker, each `CREATE DATABASE … TEMPLATE … STRATEGY
 * FILE_COPY` (a file copy, milliseconds on tmpfs). Every copy lives beside the test database in
 * `pnpm test:pg`'s container, named after it (`<database>_<suffix>`).
 */

/** The variable `pnpm test:pg run` sets (`scripts/test-pg.ts`): the only source of the URL. */
export const testPgUrlVariable = 'YOLK_TEST_PG_URL'

export class TestDatabaseError extends Data.TaggedError('TestDatabaseError')<{
  readonly message: string
}> {}

/** Whether `value` is a PostgreSQL URL on `127.0.0.1`, where `pnpm test:pg` publishes. */
export const isLoopbackUrl = (value: string) =>
  URL.canParse(value) && new URL(value).hostname === '127.0.0.1'

/** The name `scripts/test-pg.ts` gives the container's database: `yolk_test_<checkout hash>`. */
const containerDatabasePattern = /^yolk_test_[0-9a-f]{10}$/

/**
 * A URL that names `pnpm test:pg`'s container database. Only `testPgUrl` makes one, so every
 * operation that drops or creates databases takes it and cannot be handed any other URL.
 */
export type TestPgUrl = string & Brand.Brand<'TestPgUrl'>

const TestPgUrl = Brand.nominal<TestPgUrl>()

/**
 * `YOLK_TEST_PG_URL`, or a failure saying how to get it. A value that does not name `127.0.0.1`
 * (where the CLI publishes the container) or whose database is not the container's own
 * (`yolk_test_<hash>`) fails: it did not come from the CLI, and nothing here drops databases on
 * any other server, a developer's own local Postgres included.
 */
export const testPgUrl = (
  env: Readonly<Record<string, string | undefined>>
): Effect.Effect<TestPgUrl, TestDatabaseError> => {
  const value = (env[testPgUrlVariable] ?? '').trim()

  if (value === '') {
    return Effect.fail(
      new TestDatabaseError({
        message: `${testPgUrlVariable} is not set: run the DB suites through \`pnpm test:db\`.`
      })
    )
  }

  if (!isLoopbackUrl(value)) {
    return Effect.fail(
      new TestDatabaseError({
        message: `${testPgUrlVariable} must name the local test-pg container (pnpm test:pg).`
      })
    )
  }

  return containerDatabasePattern.test(decodeURIComponent(new URL(value).pathname.slice(1)))
    ? Effect.succeed(TestPgUrl(value))
    : Effect.fail(
        new TestDatabaseError({
          message: `${testPgUrlVariable} must name the container's yolk_test_<hash> database (pnpm test:pg).`
        })
      )
}

const databaseNamePattern = /^[a-z0-9_]{1,63}$/

/** `<database>_<suffix>`: a copy's name, beside the test database it comes from. */
export const testDatabaseName = (
  baseUrl: string,
  suffix: string
): Effect.Effect<string, TestDatabaseError> => {
  const name = `${decodeURIComponent(new URL(baseUrl).pathname.slice(1))}_${suffix}`.toLowerCase()

  return databaseNamePattern.test(name)
    ? Effect.succeed(name)
    : Effect.fail(new TestDatabaseError({ message: `Not a test database name: ${name}` }))
}

/** The test database's URL with its database replaced by `name` (same server and role). */
export const testDatabaseUrl = (baseUrl: string, name: string) => {
  const url = new URL(baseUrl)

  url.pathname = `/${name}`

  return url.toString()
}

/** The run's template: the schema applied once, every worker's copy cloned from it. */
export const templateName = (baseUrl: string) => testDatabaseName(baseUrl, 'template')

/** Vitest worker `poolId`'s copy of the template. */
export const workerDatabaseName = (baseUrl: string, poolId: number) =>
  testDatabaseName(baseUrl, `w${poolId}`)

/**
 * The run's copies among the `names` read back from `pg_database`, each checked before its `DROP`:
 * a name SQL would have to quote, or one that is not `<prefix><n>`, fails the run instead.
 */
export const copiesToDrop = (prefix: string, names: ReadonlyArray<string>) =>
  Effect.forEach(names, name =>
    databaseNamePattern.test(name) && new RegExp(`^${prefix}[0-9]+$`).test(name)
      ? Effect.succeed(name)
      : Effect.fail(new TestDatabaseError({ message: `Not a test database copy: ${name}` }))
  )

const decodeDatabaseNames = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ datname: Schema.String }))
)

/** Runs `statements` one by one over one connection to `databaseUrl`, outside a transaction. */
const executeOn = (databaseUrl: string, statements: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient
    const results: Array<ReadonlyArray<unknown>> = []

    for (const statement of statements) {
      results.push(yield* sql.unsafe(statement))
    }

    return results
  }).pipe(
    Effect.provide(pgLayer({ url: Redacted.make(databaseUrl), maxConnections: 1 })),
    Effect.mapError(
      error => new TestDatabaseError({ message: `test database SQL failed: ${error.message}` })
    )
  )

// A template a connection just left can still count as in use for a moment (`CREATE DATABASE`
// refuses a template with a session on it), as can a server busy creating another copy.
const briefly = { schedule: Schedule.spaced(Duration.millis(100)), times: 30 }

const exampleRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')

/** The last non-empty line of a tool's output, every URL in it replaced by `<url>`. */
export const redactedLastLine = (text: string) =>
  (
    text
      .split('\n')
      .map(line => line.trim())
      .findLast(line => line !== '') ?? 'no output'
  ).replaceAll(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<url>')

/**
 * The app's schema as SQL statements: `drizzle-kit export` of `lib/services/db/schema.ts`, the DDL
 * `drizzle-kit push` would apply to an empty database, without connecting to one. It ends every
 * statement with `;` at a line's end and holds no function bodies, so it splits there (a body
 * would fail the template loudly, never apply half a schema in silence).
 */
const exportSchema = (databaseUrl: string) =>
  Effect.callback<ReadonlyArray<string>, TestDatabaseError>(resume => {
    const child = execFile(
      'pnpm',
      ['exec', 'drizzle-kit', 'export', '--config', 'drizzle.config.ts'],
      {
        cwd: exampleRoot,
        encoding: 'utf8',
        maxBuffer: 16 << 20,
        env: { ...process.env, NODE_ENV: 'test', DATABASE_URL: databaseUrl }
      },
      (error, stdout, stderr) =>
        resume(
          error === null
            ? Effect.succeed(
                stdout
                  .split(/;\s*$/m)
                  .map(statement => statement.trim())
                  .filter(statement => statement !== '')
              )
            : Effect.fail(
                new TestDatabaseError({
                  message: `drizzle-kit export failed (${redactedLastLine(stderr)})`
                })
              )
        )
    )

    return Effect.sync(() => {
      child.kill()
    })
  })

/**
 * The start of a run: drops the last run's worker copies and the template, creates the template
 * with the `vector` extension and the app's schema. Resolves to the template's name.
 */
export const startTestDatabaseRun = (baseUrl: TestPgUrl) =>
  Effect.gen(function* () {
    const template = yield* templateName(baseUrl)
    const copyPrefix = yield* testDatabaseName(baseUrl, 'w')

    const [rows = []] = yield* executeOn(baseUrl, [
      `SELECT datname FROM pg_database WHERE starts_with(datname, '${copyPrefix}')`
    ])

    const copies = yield* copiesToDrop(
      copyPrefix,
      (yield* decodeDatabaseNames(rows).pipe(Effect.orDie)).map(row => row.datname)
    )

    yield* executeOn(baseUrl, [
      ...[...copies, template].map(name => `DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`),
      `CREATE DATABASE "${template}"`
    ])

    const templateUrl = testDatabaseUrl(baseUrl, template)
    const schema = yield* exportSchema(templateUrl)

    yield* executeOn(templateUrl, ['CREATE EXTENSION IF NOT EXISTS vector', ...schema])

    return template
  })

/**
 * Worker `poolId`'s copy of the run's template, cloned on the worker's first suite: its URL.
 * Later suites on the same worker reuse it (each test seeds and removes its own rows).
 */
export const workerDatabase = (baseUrl: TestPgUrl, poolId: number) =>
  Effect.gen(function* () {
    const template = yield* templateName(baseUrl)
    const name = yield* workerDatabaseName(baseUrl, poolId)

    const [found = []] = yield* executeOn(baseUrl, [
      `SELECT 1 FROM pg_database WHERE datname = '${name}'`
    ])

    if (found.length === 0) {
      yield* executeOn(baseUrl, [
        `CREATE DATABASE "${name}" TEMPLATE "${template}" STRATEGY FILE_COPY`
      ]).pipe(Effect.retry(briefly))
    }

    return testDatabaseUrl(baseUrl, name)
  })
