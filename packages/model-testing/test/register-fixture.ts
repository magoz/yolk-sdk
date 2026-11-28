import { Arbitrary, Effect, Match, Predicate, Schema } from 'effect'
import type { DriverFactory, Model } from '../src/model.ts'

/**
 * A toy register the runner's own tests check, with a driver whose bugs each test plants. Its
 * commands also serve as examples in `packages/model-testing/README.md`.
 */

export const Write = Schema.TaggedStruct('Write', { value: Schema.Literals([0, 1, 2]) })

export const Read = Schema.TaggedStruct('Read', {})

export const Inc = Schema.TaggedStruct('Inc', {})

/** Takes time in the code and does nothing in the model. */
export const Wait = Schema.TaggedStruct('Wait', {})

export const RegisterCommand = Schema.Union([Write, Read, Inc, Wait])

export type RegisterCommand = typeof RegisterCommand.Type

export const Ok = Schema.TaggedStruct('Ok', {})

export const Value = Schema.TaggedStruct('Value', { value: Schema.Number })

export type RegisterResponse = typeof Ok.Type | typeof Value.Type

export const ok = Ok.make({})

/** A register: write it, read it, increment it. */
export const register: Model<number, RegisterCommand, RegisterResponse, number> = {
  initial: 0,
  step: (state, command) =>
    Match.valueTags(command, {
      Write: ({ value }) => ({ state: value, response: ok }),
      Read: () => ({ state, response: Value.make({ value: state }) }),
      Inc: () => ({ state: state + 1, response: ok }),
      Wait: () => ({ state, response: ok })
    }),
  observe: state => state
}

export type RegisterBugs = {
  /** A write of 2 stores 1. */
  readonly writeTwo?: boolean
  /** An increment reads, yields, then writes: two at once lose one. */
  readonly lostUpdate?: boolean
  /**
   * An increment reads and writes in two Effect steps without yielding: only a scheduler that
   * yields between steps (`seededScheduler`) runs another increment in between.
   */
  readonly splitIncrement?: boolean
  /** A read answers the value the register held when it was created. */
  readonly staleRead?: boolean
}

const increment = (bugs: RegisterBugs, cell: { value: number }) => {
  if (bugs.lostUpdate === true)
    return Effect.gen(function* () {
      const read = cell.value

      yield* Effect.yieldNow

      cell.value = read + 1
    })

  if (bugs.splitIncrement === true)
    return Effect.sync(() => cell.value).pipe(
      Effect.flatMap(read =>
        Effect.sync(() => {
          cell.value = read + 1
        })
      )
    )

  return Effect.sync(() => {
    cell.value += 1
  })
}

/** `log` records each write's value as it lands, so a test can compare orders of execution. */
export const registerDriver = (
  bugs: RegisterBugs = {},
  log: Array<number> = []
): DriverFactory<RegisterCommand, RegisterResponse, number, never, never> =>
  Effect.sync(() => {
    const cell = { value: 0 }
    const created = cell.value

    return {
      read: Effect.sync(() => cell.value),
      send: command =>
        Match.valueTags(command, {
          Write: written =>
            Effect.sync(() => {
              cell.value = bugs.writeTwo === true && written.value === 2 ? 1 : written.value
              log.push(written.value)

              return ok
            }),
          Read: () =>
            Effect.sync(() =>
              Value.make({ value: bugs.staleRead === true ? created : cell.value })
            ),
          Inc: () => increment(bugs, cell).pipe(Effect.as(ok)),
          Wait: () => Effect.sleep('20 millis').pipe(Effect.as(ok))
        })
    }
  })

/** Every command but `Wait`, which only real time or a `TestClock` can run. */
export const registerCommands = Arbitrary.array(
  Arbitrary.schema(RegisterCommand).pipe(
    Arbitrary.filter(command => !Predicate.isTagged(command, 'Wait'))
  ),
  { maxLength: 10 }
)
