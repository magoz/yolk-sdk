import { testFileDatabaseUrl } from './lib/dotenv'
import { defineConfig } from 'drizzle-kit'
import { Effect } from 'effect'
import { ensureResettableDatabase } from './lib/services/db/testing/reset-guard'

const DATABASE_URL = process.env.DATABASE_URL

if (!DATABASE_URL) throw new Error('DATABASE_URL env variable not found')

// Recheck here: drizzle-kit can also be invoked directly, outside push-test-db.ts.
const forced = process.argv.some(arg => arg === '--force' || arg.startsWith('--force='))

export default defineConfig({
  schema: './lib/services/db/schema.ts',
  out: './lib/services/db/migrations',
  dialect: 'postgresql',
  dbCredentials: {
    url: forced
      ? Effect.runSync(ensureResettableDatabase(process.env, testFileDatabaseUrl))
      : DATABASE_URL
  }
})
