import { noteCoverage } from './release-notes.ts'

const missing = noteCoverage(process.cwd())

if (missing.length) {
  console.error(`Missing pending changeset notes: ${missing.join(', ')}`)
  process.exitCode = 1
}
