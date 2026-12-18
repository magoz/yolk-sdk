import { writeFileSync } from 'node:fs'
import { Option, Schema } from 'effect'
import { readHistory } from './ci-reporter.ts'

const directory = process.argv[2]

if (!directory) throw new Error('Expected the directory containing downloaded main artifacts')

const identity = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Tuple([Schema.String, Schema.String, Schema.String]))
)

const totals = new Map<string, number>()

for (const row of readHistory(directory)) {
  const key = identity(row.name)

  if (Option.isNone(key)) throw new Error('Invalid test identity')
  const [project, path] = key.value

  if (project !== 'db') totals.set(path, (totals.get(path) ?? 0) + row.ms)
}

const slow = [...totals].filter(([, ms]) => ms >= 500).sort(([a], [b]) => a.localeCompare(b, 'en'))

if (slow.length === 0) throw new Error('No unit timings found')

writeFileSync(
  'scripts/unit-durations.json',
  JSON.stringify(Object.fromEntries(slow.map(([path, ms]) => [path, Math.round(ms)])), null, 2) +
    '\n'
)
