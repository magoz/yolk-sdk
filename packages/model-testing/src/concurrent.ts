import { isDeepStrictEqual } from 'node:util'
import { Arbitrary, Effect, Scheduler, Schema } from 'effect'
import { ModelDivergence } from './errors.ts'
import { checkResult, followModel } from './run.ts'
import { outcomesOf, show, type DriverFactory, type Model, type Tagged } from './model.ts'
import { seededScheduler } from './scheduler.ts'

/** Every order of `branches` that keeps each branch's own order. */
export const interleavings = <A>(
  branches: ReadonlyArray<ReadonlyArray<A>>
): ReadonlyArray<ReadonlyArray<{ readonly branch: number; readonly item: A }>> => {
  if (branches.every(branch => branch.length === 0)) return [[]]

  return branches.flatMap((branch, index) => {
    const [head, ...rest] = branch

    if (head === undefined) return []

    const remaining = branches.map((other, otherIndex) => (otherIndex === index ? rest : other))

    return interleavings(remaining).map(tail => [{ branch: index, item: head }, ...tail])
  })
}

export type ConcurrentCase<Command> = {
  readonly prefix: ReadonlyArray<Command>
  readonly branches: ReadonlyArray<ReadonlyArray<Command>>
  /** Runs the branches under `seededScheduler(seed)`, so the Effect work interleaves by it. */
  readonly seed?: number
}

type Timed<Response> = {
  readonly response: Response
  /** Logical times: a command that ended before another started must be ordered first. */
  readonly start: number
  readonly end: number
}

/**
 * Runs `prefix` in order, checked as `runModel` checks it, then each branch concurrently against
 * the same driver. Passes when some order of the branch commands explains what the code did: it
 * keeps each branch's order and every command that ended before another started ahead of it, and
 * run on the model (through any of its outcomes) it gives every response the code gave, keeps the
 * invariant, and ends with the code's observation (the history is linearizable). A broken
 * invariant is named in the failure; properties are checked by the sequential runners.
 */
export const runConcurrent = <
  State,
  Command extends Tagged,
  Response extends Tagged,
  Observation,
  E,
  R
>(
  model: Model<State, Command, Response, Observation>,
  driver: DriverFactory<Command, Response, Observation, E, R>,
  { prefix, branches, seed }: ConcurrentCase<Command>
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const sut = yield* driver
      const afterPrefix = yield* followModel(model, sut, prefix)
      let clock = 0

      const tick = Effect.sync(() => {
        clock += 1

        return clock
      })

      const run = Effect.forEach(
        branches,
        branch =>
          Effect.forEach(branch, command =>
            Effect.gen(function* () {
              const start = yield* tick
              const response = yield* sut.send(command)
              const timed: Timed<Response> = { response, start, end: yield* tick }

              return timed
            })
          ),
        { concurrency: 'unbounded' }
      )

      const histories = yield* seed === undefined
        ? run
        : run.pipe(Effect.provideService(Scheduler.Scheduler, seededScheduler(seed)))

      if (sut.settle !== undefined) yield* sut.settle
      const observation = yield* sut.read
      let brokenInvariant: string | undefined

      const explains = (
        order: ReadonlyArray<{ readonly branch: number; readonly item: Command }>
      ) => {
        const positions = branches.map(() => 0)

        const steps = order.map(({ branch, item }) => {
          const position = positions[branch] ?? 0
          positions[branch] = position + 1

          return { command: item, actual: histories[branch]?.[position] }
        })

        // Each command must have ended no earlier than any command placed before it started.
        const respectsRealTime = steps.every(({ actual }, index) =>
          steps
            .slice(0, index)
            .every(earlier =>
              actual === undefined || earlier.actual === undefined
                ? false
                : actual.end >= earlier.actual.start
            )
        )

        if (!respectsRealTime) return false

        const search = (index: number, state: State): boolean => {
          const step = steps[index]

          if (step === undefined) return isDeepStrictEqual(model.observe(state), observation)

          return outcomesOf(model.step(state, step.command)).some(next => {
            if (!isDeepStrictEqual(next.response, step.actual?.response)) return false

            const broken = model.invariant?.(next.state)

            if (broken !== undefined) {
              brokenInvariant ??= broken

              return false
            }

            return search(index + 1, next.state)
          })
        }

        return search(0, afterPrefix)
      }

      if (interleavings(branches).some(explains)) return

      return yield* new ModelDivergence({
        kind: 'linearizability',
        message: [
          'No order of the concurrent commands explains what the code did',
          `prefix: ${show(prefix)}`,
          ...branches.map(
            (branch, index) =>
              `branch ${index + 1}: ${show(branch)} -> ${show(histories[index] ?? [])}`
          ),
          ...(seed === undefined ? [] : [`scheduler seed: ${seed}`]),
          `observed: ${show(observation)}`,
          ...(brokenInvariant === undefined
            ? []
            : [`an order that matched the responses so far broke ${brokenInvariant}`])
        ].join('\n')
      })
    })
  )

const Seed = Schema.Int

/**
 * `runConcurrent` over generated cases, shrinking a failing one. With `schedule: true` each case
 * also gets a generated scheduler seed, so Effect work in the branches interleaves at random
 * points chosen by it; a failure prints the seed, and shrinking tries smaller ones.
 */
export const checkConcurrent = <
  State,
  Command extends Tagged,
  Response extends Tagged,
  Observation,
  E,
  R
>(
  model: Model<State, Command, Response, Observation>,
  driver: DriverFactory<Command, Response, Observation, E, R>,
  cases: Arbitrary.Arbitrary<ConcurrentCase<Command>>,
  options: Arbitrary.CheckOptions & { readonly schedule?: boolean } = {}
) => {
  const generated =
    options.schedule === true
      ? Arbitrary.all({ concurrent: cases, seed: Arbitrary.schema(Seed) }).pipe(
          Arbitrary.map(({ concurrent, seed }) => ({ ...concurrent, seed }))
        )
      : cases

  return Arbitrary.checkEffect(
    generated,
    concurrent => runConcurrent(model, driver, concurrent).pipe(Effect.as(true)),
    options
  ).pipe(Effect.flatMap(result => checkResult(result)))
}
