import { testFileDatabaseUrl } from '@/lib/dotenv'
import { Effect } from 'effect'
import { ensureResettableDatabase } from '@/lib/services/db/testing/reset-guard'
import { cleanupTestData } from './utils/cleanup'

/**
 * Global teardown runs once after all Playwright tests.
 * Truncates all tables so the test DB doesn't accumulate stale rows between runs.
 */
const globalTeardown = async () => {
  await Effect.gen(function* () {
    yield* cleanupTestData(yield* ensureResettableDatabase(process.env, testFileDatabaseUrl))
    yield* Effect.log('Teardown complete')
  }).pipe(Effect.runPromise)
}

export default globalTeardown
