import '@/lib/dotenv'
import { Effect } from 'effect'

import * as schema from '@/lib/services/db/schema'
import { Db } from '@/lib/services/db/live-layer'
import { ensureResettableDatabase } from '@/lib/services/db/testing/reset-guard'
import { cleanupTestData } from './utils/cleanup'
import { createTestAuthSession } from './utils/create-test-auth-session'
import { ensureTestEnv } from './utils/ensure-test-env'
import { TestDbLayer } from './utils/test-db'
import { TEST_USER_ID } from './test-ids'

/**
 * Global setup runs once before all Playwright tests.
 *
 * 1. Truncates every table in the Drizzle schema (the one `test:db:push` just pushed)
 * 2. Seeds shared test data: user → auth session
 * 3. Shares signed session token via process.env for test workers
 */
const globalSetup = async () => {
  const token = await Effect.gen(function* () {
    yield* ensureTestEnv('Global Setup')

    // Only `pnpm test:pg`'s container database or a Neon URL is wiped (`ensureResettableDatabase`).
    const resettableUrl = yield* ensureResettableDatabase(process.env)

    yield* Effect.log('Resetting database')
    yield* cleanupTestData(resettableUrl)
    yield* Effect.log('Database reset complete')

    // Seed shared test data and create auth session
    const effectDb = yield* Db

    yield* Effect.log('Creating test user')

    const [user] = yield* effectDb
      .insert(schema.user)
      .values({
        id: TEST_USER_ID,
        name: 'E2E Test User',
        email: 'e2e-test@example.com',
        emailVerified: true
      })
      .returning()

    if (user === undefined) {
      return yield* Effect.die(new Error('Failed to create test user'))
    }

    yield* Effect.log('Creating auth session')
    const { token } = yield* createTestAuthSession(user.id)

    yield* Effect.log(`Setup complete — user: ${user.email}`)

    return token
  }).pipe(Effect.provide(TestDbLayer), Effect.scoped, Effect.runPromise)

  // Share session token with test workers via env
  process.env.TEST_SESSION_TOKEN = token
}

export default globalSetup
