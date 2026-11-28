import { Effect } from 'effect'
import { ModelCoverageError } from './errors.ts'
import type { Tagged } from './model.ts'

/** Counts what the runs exercised: commands, responses (`Command->Response`) and state labels. */
export const makeCoverage = () => {
  const counts = new Map<string, number>()
  const bump = (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1)

  return {
    record: (command: Tagged, response: Tagged, label: string | undefined) => {
      bump(`command:${command._tag}`)
      bump(`response:${command._tag}->${response._tag}`)

      if (label !== undefined) bump(`state:${label}`)
    },
    /** A state reached without a step: the initial state of a run. */
    recordState: (label: string | undefined) => {
      if (label !== undefined) bump(`state:${label}`)
    },
    count: (key: string) => counts.get(key) ?? 0,
    report: () =>
      [...counts.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, count]) => `${key} ${count}`)
        .join('\n')
  }
}

export type Coverage = ReturnType<typeof makeCoverage>

/**
 * Fails with `ModelCoverageError` naming every required command, response (`Command->Response`)
 * or state label the runs never reached, with the full report. Coverage shows what ran, not
 * that the model is complete.
 */
export const assertCoverage = (
  coverage: Coverage,
  required: {
    readonly commands?: Iterable<string>
    readonly responses?: Iterable<string>
    readonly states?: Iterable<string>
  }
) => {
  // Counted when the Effect runs, after the runs it follows, not when it is built.
  return Effect.suspend(() => {
    const missing = [
      ...[...(required.commands ?? [])].map(name => `command:${name}`),
      ...[...(required.responses ?? [])].map(name => `response:${name}`),
      ...[...(required.states ?? [])].map(name => `state:${name}`)
    ].filter(key => coverage.count(key) === 0)

    return missing.length === 0
      ? Effect.void
      : Effect.fail(
          new ModelCoverageError({
            message: ['Not covered:', ...missing, '', 'Covered:', coverage.report()].join('\n')
          })
        )
  })
}
