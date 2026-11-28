import { assert, describe, expect, it } from '@effect/vitest'
import { Arbitrary, Cause, Effect, Exit, Fiber } from 'effect'
import * as TestClock from 'effect/testing/TestClock'
import { checkConcurrent, interleavings, runConcurrent } from '../src/concurrent.ts'
import {
  Inc,
  Read,
  Wait,
  Write,
  register,
  registerDriver,
  type RegisterBugs
} from './register-fixture.ts'
import { Send, outbox, outboxDriver } from './queue-fixture.ts'

/** Two or three increments split over two branches. */
const increments = Arbitrary.all({
  prefix: Arbitrary.array(Arbitrary.schema(Write), { maxLength: 1 }),
  branches: Arbitrary.all([
    Arbitrary.array(Arbitrary.schema(Inc), { minLength: 1, maxLength: 2 }),
    Arbitrary.array(Arbitrary.schema(Inc), { minLength: 1, maxLength: 1 })
  ])
})

describe('model-based testing: concurrent runner', () => {
  it('lists every order that keeps each branch in order', () => {
    expect(interleavings([['a', 'b'], ['c']]).map(order => order.map(({ item }) => item))).toEqual([
      ['a', 'b', 'c'],
      ['a', 'c', 'b'],
      ['c', 'a', 'b']
    ])
  })

  it.effect('accepts concurrent increments that some order explains', () =>
    runConcurrent(register, registerDriver(), {
      prefix: [Write.make({ value: 1 })],
      branches: [[Inc.make({})], [Inc.make({})]]
    })
  )

  it.effect('rejects a lost update', () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        runConcurrent(register, registerDriver({ lostUpdate: true }), {
          prefix: [],
          branches: [[Inc.make({})], [Inc.make({})]]
        })
      )

      expect(failure.kind).toBe('linearizability')
    })
  )

  // The read starts after the write ended, so no order may put it first; the stale value it
  // answers is explained only by an order that breaks real time.
  it.effect('rejects a read that misses a write which ended before it started', () =>
    Effect.gen(function* () {
      const staleCase = {
        prefix: [],
        branches: [[Write.make({ value: 1 })], [Wait.make({}), Read.make({})]]
      }

      const run = (bugs: RegisterBugs) =>
        Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(
            Effect.exit(runConcurrent(register, registerDriver(bugs), staleCase))
          )

          yield* TestClock.adjust('20 millis')

          return yield* Fiber.join(fiber)
        })

      expect(Exit.isSuccess(yield* run({}))).toBe(true)

      const stale = yield* run({ staleRead: true })

      assert(Exit.isFailure(stale), 'Expected the stale read to fail the check')
      expect(Cause.squash(stale.cause)).toMatchObject({ kind: 'linearizability' })
    })
  )

  // Every order of the two writes passes through 1, which the invariant forbids, so nothing may
  // explain the history even though the code did what the model says.
  it.effect('rejects concurrent orders whose model states break the invariant', () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        runConcurrent(
          { ...register, invariant: state => (state === 1 ? 'register.never-one' : undefined) },
          registerDriver(),
          { prefix: [], branches: [[Write.make({ value: 1 })], [Write.make({ value: 2 })]] }
        )
      )

      expect(failure.kind).toBe('linearizability')
      expect(failure.message).toContain('broke register.never-one')
    })
  )

  it.effect('checks the prefix of a concurrent case step by step', () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        runConcurrent(register, registerDriver({ writeTwo: true }), {
          prefix: [Write.make({ value: 2 })],
          branches: [[Read.make({})], [Read.make({})]]
        })
      )

      expect(failure.kind).toBe('observation')
    })
  )

  // The split increment never yields on its own, so the default scheduler runs each one whole and
  // the race stays hidden; the seeded scheduler yields between its two steps and finds it.
  it.live('finds a race only a seeded scheduler interleaves', () =>
    Effect.gen(function* () {
      const driver = registerDriver({ splitIncrement: true })

      yield* checkConcurrent(register, driver, increments, { runs: 50, seed: 1 })

      const failure = yield* Effect.flip(
        checkConcurrent(register, driver, increments, { runs: 50, seed: 1, schedule: true })
      )

      expect(failure.message).toContain('No order of the concurrent commands explains')
      expect(failure.message).toContain('scheduler seed:')
    })
  )

  it.live('replays the same interleaving from the same seed', () =>
    Effect.gen(function* () {
      const concurrent = {
        prefix: [],
        branches: [
          [Write.make({ value: 1 }), Write.make({ value: 1 }), Write.make({ value: 1 })],
          [Write.make({ value: 2 }), Write.make({ value: 2 }), Write.make({ value: 2 })]
        ]
      }

      /** The order the writes landed in under `seed`. */
      const order = (seed: number) =>
        Effect.gen(function* () {
          const log: Array<number> = []

          yield* runConcurrent(register, registerDriver({}, log), { ...concurrent, seed })

          return log.join('')
        })

      const orders = yield* Effect.forEach([1, 2, 3, 4, 5, 6, 7, 8], seed =>
        Effect.all([order(seed), order(seed)])
      )

      expect(orders.every(([first, second]) => first === second)).toBe(true)
      expect(new Set(orders.map(([first]) => first)).size).toBeGreaterThan(1)
    })
  )

  // Concurrent sends may each be delivered or queued; only a search over both outcomes of each
  // send explains a history where the code queued them.
  it.effect('searches every outcome of a concurrent step', () =>
    runConcurrent(outbox, outboxDriver(['queue']), {
      prefix: [],
      branches: [[Send.make({})], [Send.make({})]]
    })
  )
})
