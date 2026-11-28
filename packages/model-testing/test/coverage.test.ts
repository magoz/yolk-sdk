import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { assertCoverage, makeCoverage } from '../src/coverage.ts'
import { checkModel, runModel } from '../src/run.ts'
import { register, registerCommands, registerDriver } from './register-fixture.ts'

describe('model-based testing: coverage', () => {
  it.effect('passes when every required command, response and state ran', () =>
    Effect.gen(function* () {
      const coverage = makeCoverage()

      yield* checkModel(register, registerDriver(), registerCommands, {
        runs: 100,
        seed: 1,
        coverage
      })

      yield* assertCoverage(coverage, {
        commands: ['Write', 'Read', 'Inc'],
        responses: ['Read->Value', 'Inc->Ok']
      })
    })
  )

  // Built before the runs it follows, so it must count when it runs, not when it is built.
  it.effect('counts when it runs, composed in a pipe', () =>
    Effect.gen(function* () {
      const coverage = makeCoverage()

      yield* checkModel(register, registerDriver(), registerCommands, {
        runs: 50,
        seed: 1,
        coverage
      }).pipe(Effect.andThen(assertCoverage(coverage, { commands: ['Write', 'Inc'] })))
    })
  )

  it.effect('counts the initial state of each run', () =>
    Effect.gen(function* () {
      const coverage = makeCoverage()
      const labelled = { ...register, label: (state: number) => (state === 0 ? 'zero' : 'more') }

      yield* runModel(labelled, registerDriver(), [], { coverage })
      yield* assertCoverage(coverage, { states: ['zero'] })
    })
  )

  it.effect('names what never ran, with the full report', () =>
    Effect.gen(function* () {
      const coverage = makeCoverage()

      yield* checkModel(register, registerDriver(), registerCommands, {
        runs: 100,
        seed: 1,
        coverage
      })

      const failure = yield* Effect.flip(
        assertCoverage(coverage, { commands: ['Wait'], states: ['full'] })
      )

      expect(failure.message).toContain('command:Wait')
      expect(failure.message).toContain('state:full')
      expect(failure.message).toContain('command:Write')
    })
  )
})
