import '../lib/dotenv'
import { runSql } from './database-sql'

const DATABASE_URL = process.env.DATABASE_URL

if (DATABASE_URL === undefined || DATABASE_URL.length === 0) {
  throw new Error('DATABASE_URL env variable not found')
}

const main = async () => {
  await runSql(DATABASE_URL, 'CREATE EXTENSION IF NOT EXISTS vector')

  console.log('Database extensions ready')
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
