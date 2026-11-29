import { Effect } from 'effect'
import { is, sql } from 'drizzle-orm'
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core'

import { Db } from '@/lib/services/db/live-layer'
import * as schema from '@/lib/services/db/schema'
import { ensureResettableDatabase } from '@/lib/services/db/testing/reset-guard'
import { ensureTestEnv } from './ensure-test-env'

/**
 * Truncate every table in the Drizzle schema (global setup and teardown). `Db` reaches any server
 * over TCP, so a database on this machine is wiped only when it is `pnpm test:pg`'s container
 * (`ensureResettableDatabase`).
 */
export const cleanupTestData = Effect.gen(function* () {
  yield* ensureTestEnv('Cleanup Test Data')
  yield* ensureResettableDatabase(process.env).pipe(Effect.orDie)
  const db = yield* Db

  const pgTables = Object.entries(schema).flatMap(([, value]) =>
    is(value, PgTable) ? [value] : []
  )

  const tablesToTruncate = pgTables.map(table => {
    const config = getTableConfig(table)
    const schemaName = config.schema ?? 'public'

    return `"${schemaName}"."${config.name}"`
  })

  if (tablesToTruncate.length > 0) {
    yield* db.execute(sql.raw(`TRUNCATE ${tablesToTruncate.join(', ')} CASCADE`))
  }
})
