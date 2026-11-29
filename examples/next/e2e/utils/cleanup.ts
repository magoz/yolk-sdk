import { layer as pgLayer } from '@effect/sql-pg/PgClient'
import { Effect, Redacted } from 'effect'
import { SqlClient } from 'effect/sql/SqlClient'
import { is } from 'drizzle-orm'
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core'

import * as schema from '@/lib/services/db/schema'
import type { ResettableDatabaseUrl } from '@/lib/services/db/testing/reset-guard'
import { ensureTestEnv } from './ensure-test-env'

/**
 * Truncate every table in the Drizzle schema (global setup and teardown), on `databaseUrl` only:
 * a URL the reset guard allowed (`ensureResettableDatabase`). It opens its own connection to that
 * URL rather than using the app's `Db`, so the wipe cannot reach a database nothing checked.
 */
export const cleanupTestData = (databaseUrl: ResettableDatabaseUrl) =>
  Effect.gen(function* () {
    yield* ensureTestEnv('Cleanup Test Data')

    const sql = yield* SqlClient

    const tablesToTruncate = Object.values(schema)
      .flatMap(value => (is(value, PgTable) ? [value] : []))
      .map(table => {
        const config = getTableConfig(table)

        return `"${config.schema ?? 'public'}"."${config.name}"`
      })

    if (tablesToTruncate.length > 0) {
      yield* sql.unsafe(`TRUNCATE ${tablesToTruncate.join(', ')} CASCADE`)
    }
  }).pipe(Effect.provide(pgLayer({ url: Redacted.make(databaseUrl), maxConnections: 1 })))
