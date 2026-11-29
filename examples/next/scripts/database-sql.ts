import { neon } from '@neondatabase/serverless'
import pg from 'pg'
import { isLocalDatabaseUrl } from '../lib/services/db/database-url'
import type { ResettableDatabaseUrl } from '../lib/services/db/testing/reset-guard'

/**
 * Runs one SQL statement against `databaseUrl`: over Neon's HTTP driver for Neon, over TCP (`pg`,
 * one short-lived connection) for a server on this machine, such as `pnpm test:pg`'s container,
 * which Neon's driver cannot reach. Not exported: callers run only the statements below.
 */
const runSql = async (databaseUrl: string, statement: string) => {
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

/**
 * Drops and recreates the `public` schema (`scripts/push-test-db.ts`). It takes only a URL the
 * reset guard allowed (`ensureResettableDatabase`), so it cannot run on an unchecked one.
 */
export const resetPublicSchema = async (databaseUrl: ResettableDatabaseUrl) => {
  await runSql(databaseUrl, 'DROP SCHEMA IF EXISTS public CASCADE')
  await runSql(databaseUrl, 'CREATE SCHEMA public')
}

/** Creates the `vector` extension if it is missing (`scripts/setup-db.ts`; drops nothing). */
export const createVectorExtension = (databaseUrl: string) =>
  runSql(databaseUrl, 'CREATE EXTENSION IF NOT EXISTS vector')
