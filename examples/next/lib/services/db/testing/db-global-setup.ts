import { Effect } from 'effect'
import { startTestDatabaseRun, testPgUrl } from './test-databases'

/**
 * The `db` project's global setup (once per run, before any worker): drops the last run's worker
 * copies and pushes the schema into a fresh template for this run's (`db-worker-database.ts`).
 */
export const setup = () =>
  Effect.runPromise(
    testPgUrl(process.env).pipe(
      Effect.flatMap(startTestDatabaseRun),
      // Vitest takes what a global setup resolves to as its teardown: nothing.
      Effect.asVoid
    )
  )
