import { neon } from '@neondatabase/serverless'
import pg from 'pg'
import { isLocalDatabaseUrl } from '../lib/services/db/database-url'

/**
 * Runs one SQL statement against `databaseUrl` for the DB scripts: over Neon's HTTP driver for
 * Neon, over TCP (`pg`, one short-lived connection) for a server on this machine, such as
 * `pnpm test:pg`'s container, which Neon's driver cannot reach.
 */
export const runSql = async (databaseUrl: string, statement: string) => {
  if (!isLocalDatabaseUrl(databaseUrl)) {
    await neon(databaseUrl).query(statement)

    return
  }

  const client = new pg.Client({ connectionString: databaseUrl })

  await client.connect()

  try {
    await client.query(statement)
  } finally {
    await client.end()
  }
}
