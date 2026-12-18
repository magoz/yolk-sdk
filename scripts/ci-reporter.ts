import { appendFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { Option, Schema } from 'effect'
import type { Reporter, TestModule } from 'vitest/node'

const Outcome = Schema.Literals(['pass', 'flake', 'fail'])

type Outcome = typeof Outcome.Type

const Observation = Schema.Struct({
  name: Schema.String,
  ms: Schema.Finite,
  history: Schema.Array(Outcome)
})

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Observation)))

const eligible = (history: readonly Outcome[]) =>
  history.slice(-10).filter(outcome => outcome === 'flake').length >= 2

export const readHistory = (dir: string) => {
  if (!existsSync(dir)) return []

  return readdirSync(dir).flatMap(name => {
    if (!/^vitest-\d+-a1$/.test(name)) return []
    const file = join(dir, name, 'history.json')

    return existsSync(file) ? Option.getOrElse(decode(readFileSync(file, 'utf8')), () => []) : []
  })
}

// Every test still runs. A retry can pass only while at least two recovered failures
// remain in the previous ten main observations. Persistent failures always fail Vitest.
export const record = (previous: readonly Outcome[], result: Outcome) => {
  const recent = previous.slice(-10)
  const quarantined = eligible(recent)
  const history = [...recent, result].slice(-10)

  return {
    history,
    quarantined,
    next: eligible(history),
    blocks: result === 'fail' || (result === 'flake' && !quarantined)
  }
}

// Vitest loads an external reporter through its default export.
export default class HistoryReporter implements Reporter {
  onTestRunEnd(modules: readonly TestModule[]) {
    const root = process.env.RUNNER_TEMP

    if (!root) throw new Error('The CI reporter needs RUNNER_TEMP')

    const prior = readHistory(join(root, 'previous'))

    // Parameterized tests can share a full name. Never borrow another case's quarantine,
    // even when a formerly unique name becomes ambiguous (or the reverse).
    const history = new Map<string, readonly Outcome[]>()

    for (const row of prior) history.set(row.name, history.has(row.name) ? [] : row.history)
    const rows: Array<typeof Observation.Type> = []
    let blocked = 0
    let flakes = 0
    let previousFlakes = 0
    let active = 0
    let entering = 0
    let leaving = 0

    for (const file of modules) {
      const tests = [...file.children.allTests()]
      const names = new Map<string, number>()

      for (const test of tests) names.set(test.fullName, (names.get(test.fullName) ?? 0) + 1)

      for (const test of tests) {
        const state = test.result().state

        if (state !== 'passed' && state !== 'failed') continue

        const diagnostic = test.diagnostic()

        const name = JSON.stringify([
          test.project.name,
          relative(process.cwd(), file.moduleId),
          test.fullName
        ])

        const outcome = state === 'failed' ? 'fail' : diagnostic?.flaky ? 'flake' : 'pass'
        const unique = names.get(test.fullName) === 1
        const previous = unique ? (history.get(name) ?? []) : []
        const row = record(previous, outcome)

        if (previous.at(-1) === 'flake') previousFlakes++

        if (row.quarantined) active++

        if (row.next !== row.quarantined) {
          if (row.next) entering++
          else leaving++
          console.log(`Quarantine ${row.next ? 'entry' : 'exit'} if recorded on main: ${name}`)
        }

        // A skipped sibling leaves no row. Keep timing but never export ambiguous evidence.
        rows.push({ name, ms: diagnostic?.duration ?? 0, history: unique ? row.history : [] })

        if (outcome === 'flake') {
          flakes++
          console.error(`Retry passed (${row.blocks ? 'blocking' : 'quarantined'}): ${name}`)

          if (row.blocks) blocked++
        }
      }
    }

    writeFileSync(join(root, 'history.json'), JSON.stringify(rows.sort((a, b) => b.ms - a.ms)))

    if (process.env.GITHUB_STEP_SUMMARY) {
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        `${rows.length} tests, ${flakes} flakes (previous main observations: ${previousFlakes}), ${blocked} blocking. ` +
          `Quarantined: ${active}. If recorded on main: +${entering}, −${leaving}.\n`
      )
    }

    if (blocked > 0) throw new Error(`${blocked} test(s) passed only on retry outside quarantine`)
  }
}
