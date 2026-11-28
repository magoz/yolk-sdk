import { Effect } from 'effect'
import { testPgUrl, workerDatabase } from './test-databases'

/**
 * The `db` project's setup file, before every suite: the suite runs on its Vitest worker's own copy
 * of the test database (`<database>_w<pool id>`), cloned on the worker's first suite from the
 * template this run's global setup made (`db-global-setup.ts`). A worker runs one suite at a time,
 * so suites share no rows with suites running beside them.
 */
const poolId = Number.parseInt(process.env.VITEST_POOL_ID ?? '', 10)

// Each worker's own copy is named by it: without it, workers would share one database.
if (!Number.isInteger(poolId)) {
  throw new Error('The db setup runs in a Vitest worker, which sets VITEST_POOL_ID.')
}

process.env.DATABASE_URL = await Effect.runPromise(
  testPgUrl(process.env).pipe(Effect.flatMap(base => workerDatabase(base, poolId)))
)
