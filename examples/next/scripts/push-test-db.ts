import '../lib/dotenv'
import { Effect } from 'effect'
import { ensureResettableDatabase } from '../lib/services/db/testing/reset-guard'
import { resetPublicSchema } from './database-sql'
import { spawnSync } from 'node:child_process'

const DATABASE_URL = process.env.DATABASE_URL

if (process.env.NODE_ENV !== 'test') {
  throw new Error('Refusing to reset database outside NODE_ENV=test')
}

if (DATABASE_URL === undefined || DATABASE_URL.length === 0) {
  console.log('No test DATABASE_URL; skipping test DB push')
  process.exit(0)
}

// Only `pnpm test:pg`'s container database or a Neon URL is reset (`ensureResettableDatabase`);
// the reset takes the URL the guard returned, and the children below are handed it.
const resettableUrl = await Effect.runPromise(ensureResettableDatabase(process.env))

await resetPublicSchema(resettableUrl)

const setupResult = spawnSync('pnpm', ['db:setup'], {
  stdio: 'inherit',
  env: { ...process.env, NODE_ENV: 'test', DATABASE_URL: resettableUrl }
})

if (setupResult.error !== undefined) throw setupResult.error

if (setupResult.status !== 0) {
  process.exitCode = setupResult.status ?? 1
  process.exit()
}

const pushResult = spawnSync('drizzle-kit', ['push', '--config', 'drizzle.config.ts', '--force'], {
  stdio: 'inherit',
  env: { ...process.env, NODE_ENV: 'test', DATABASE_URL: resettableUrl }
})

if (pushResult.error !== undefined) throw pushResult.error

process.exitCode = pushResult.status ?? 1
