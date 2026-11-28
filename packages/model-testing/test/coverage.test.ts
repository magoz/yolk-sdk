import { describe, expect, it } from '@effect/vitest'
import { Arbitrary, Effect } from 'effect'
import { assertCoverage, makeCoverage } from '../src/coverage.ts'
import { checkModel, checkSimulation, runModel, simulate } from '../src/run.ts'
import { Inc, Read, register, registerCommands, registerDriver } from './register-fixture.ts'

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

  it.effect('counts the steps of simulation runs, initial states included', () =>
    Effect.gen(function* () {
      const coverage = makeCoverage()
      const labelled = { ...register, label: (state: number) => (state === 0 ? 'zero' : 'more') }

      yield* simulate(labelled, [], { coverage })
      yield* assertCoverage(coverage, { states: ['zero'] })

      yield* checkSimulation(labelled, registerCommands, { runs: 100, seed: 1, coverage })
      yield* assertCoverage(coverage, {
        commands: ['Write', 'Read', 'Inc'],
        responses: ['Read->Value', 'Inc->Ok'],
        states: ['more']
      })
    })
  )

  // A gate a committed regression satisfies would stay green after the generator stopped reaching
  // what it checks: regressions run, but never count.
  it.effect('never counts a regression: what only a regression reaches fails the gate', () =>
    Effect.gen(function* () {
      const onlyReads = Arbitrary.array(Arbitrary.schema(Read), { maxLength: 3 })
      const regressions = [[Inc.make({})]]
      const modelCoverage = makeCoverage()
      const simulationCoverage = makeCoverage()

      yield* checkModel(register, registerDriver(), onlyReads, {
        runs: 20,
        seed: 1,
        coverage: modelCoverage,
        regressions
      })
      yield* checkSimulation(register, onlyReads, {
        runs: 20,
        seed: 1,
        coverage: simulationCoverage,
        regressions
      })

      for (const coverage of [modelCoverage, simulationCoverage]) {
        yield* assertCoverage(coverage, { responses: ['Read->Value'] })

        const failure = yield* Effect.flip(assertCoverage(coverage, { responses: ['Inc->Ok'] }))

        expect(failure.message).toContain('response:Inc->Ok')
      }
    })
  )
})
