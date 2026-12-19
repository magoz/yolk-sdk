import { assert, describe, expect, it } from '@effect/vitest'
import { Arbitrary, Clock, Deferred, Effect, Match, Schema } from 'effect'
import * as TestClock from 'effect/testing/TestClock'
import { oneOf, pickFrom, type Driver, type DriverFactory, type Model } from '../src/model.ts'
import {
  checkExhaustive,
  checkModel,
  checkSimulation,
  edgePaths,
  fixtureCommands,
  propertySeeds,
  runModel
} from '../src/run.ts'
import { always } from '../src/properties.ts'
import {
  Delivered,
  Flush,
  Send,
  outbox,
  outboxDriver,
  type Outbox,
  type QueueCommand,
  type QueueResponse
} from './queue-fixture.ts'
import {
  Inc,
  type Ok,
  RegisterCommand,
  Wait,
  Write,
  ok,
  register,
  registerCommands,
  registerDriver
} from './register-fixture.ts'

describe('model-based testing: sequential runners', () => {
  it.effect('passes when the code follows the model', () =>
    checkModel(register, registerDriver(), registerCommands, { runs: 200, seed: 1 })
  )

  it.effect('fails a divergence and shrinks it to the command that causes it', () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        checkModel(register, registerDriver({ writeTwo: true }), registerCommands, {
          runs: 200,
          seed: 1
        })
      )

      expect(failure.message).toContain('Model and code diverge (observation)')
      expect(failure.message).toContain('Fixture: [{"_tag":"Write","value":2}]')
      expect(failure.message).toContain('Replay token:')
    })
  )

  it.effect('checks the invariant of the initial state', () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        runModel(
          { ...register, invariant: state => (state === 0 ? 'register.never-zero' : undefined) },
          registerDriver(),
          []
        )
      )

      expect(failure.message).toContain('register.never-zero')
    })
  )

  it.effect('fails a simulation whose invariant breaks, shrunk to the shortest sequence', () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        checkSimulation(
          { ...register, invariant: state => (state > 2 ? 'register.at-most-two' : undefined) },
          Arbitrary.array(Arbitrary.schema(Inc), { maxLength: 10 }),
          { runs: 100, seed: 1 }
        )
      )

      expect(failure.message).toContain('register.at-most-two')
      expect(failure.message).toContain('Fixture: [{"_tag":"Inc"},{"_tag":"Inc"},{"_tag":"Inc"}]')
    })
  )

  it.effect('fails a run that breaks a property, on the model alone and against the code', () =>
    Effect.gen(function* () {
      const neverDecreases = always<number, RegisterCommand, unknown>(
        'register.never-decreases',
        transition => transition.after >= transition.before
      )

      const simulated = yield* Effect.flip(
        checkSimulation(register, registerCommands, {
          runs: 200,
          seed: 1,
          properties: [neverDecreases]
        })
      )

      expect(simulated.message).toContain('Run breaks register.never-decreases')

      const checked = yield* Effect.flip(
        checkModel(register, registerDriver(), registerCommands, {
          runs: 200,
          seed: 1,
          properties: [neverDecreases]
        })
      )

      expect(checked.message).toContain('Run breaks register.never-decreases')
    })
  )

  it.effect('replays regressions before generating, and names the one that fails', () =>
    Effect.gen(function* () {
      const regressions = [[Write.make({ value: 1 })], [Write.make({ value: 2 })]]

      yield* checkModel(register, registerDriver(), registerCommands, { runs: 1, regressions })

      const failure = yield* Effect.flip(
        checkModel(register, registerDriver({ writeTwo: true }), registerCommands, {
          runs: 1,
          regressions
        })
      )

      expect(failure.message).toContain('Regression 2 fails')
    })
  )

  it.effect('decodes a printed fixture into commands to replay', () =>
    Effect.gen(function* () {
      const commands = yield* fixtureCommands(RegisterCommand, '[{"_tag":"Write","value":2}]')

      expect(commands).toEqual([Write.make({ value: 2 })])

      const failure = yield* Effect.flip(
        runModel(register, registerDriver({ writeTwo: true }), commands)
      )

      expect(failure.kind).toBe('observation')
    })
  )

  it('picks a candidate by any generated index, or nothing from none', () => {
    expect(pickFrom(['a', 'b', 'c'], 4)).toBe('b')
    expect(pickFrom(['a', 'b', 'c'], -1)).toBe('b')
    expect(pickFrom([], 3)).toBeUndefined()
  })

  it('plans one path per state and command, whatever order a state was built in', () => {
    type Pair = { readonly x: number; readonly y: number }

    const swapModel: Model<Pair, typeof Wait.Type, typeof Ok.Type, Pair> = {
      initial: { x: 0, y: 0 },
      step: state => ({ state: { y: state.y, x: state.x }, response: ok }),
      observe: state => state
    }

    expect(edgePaths(swapModel, { choices: () => [Wait.make({})] })).toHaveLength(1)
  })

  it('bounds an unbounded model with stopWhen, and throws past the path limit', () => {
    expect(
      edgePaths(register, { choices: () => [Inc.make({})], stopWhen: state => state >= 3 })
    ).toHaveLength(3)

    expect(() => edgePaths(register, { choices: () => [Inc.make({})], limit: 5 })).toThrow(
      'More than 5 planned paths'
    )
  })
})

it('shifts a sweep without changing its spacing and refuses invalid replay offsets', () => {
  expect(propertySeeds(311, '0')).toEqual([311])
  expect([311, 312].map(seed => propertySeeds(seed, '1000'))).toEqual([
    [311, 1311],
    [312, 1312]
  ])

  for (const offset of ['', '-1', '0.5', '1e3', ' ', String(Number.MAX_SAFE_INTEGER)])
    expect(() => propertySeeds(1, offset)).toThrow('PROPERTY_SEED_OFFSET')
})

describe('checkExhaustive', () => {
  const counter = {
    initial: 0,
    choices: () => [1, 2],
    step: (state: number, by: number) => state + by,
    invariant: (state: number) => (state > 3 ? 'overflow' : undefined)
  }

  it.effect('checks the initial state before any command', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(checkExhaustive({ ...counter, initial: 4 }))

      expect(error._tag).toBe('ModelCheckFailure')
      expect(error.message).toContain('overflow\nState: 4\nFixture: []')
    })
  )

  it.effect('finds a shortest failure and replays its fixture outside the search bounds', () =>
    Effect.gen(function* () {
      const search = checkExhaustive(counter)
      const error = yield* Effect.flip(search)

      expect(error.message).toContain('overflow\nState: 4\nFixture: [2,2]')
      expect((yield* Effect.flip(search)).message).toBe(error.message)

      const fixture = error.message.split('Fixture: ')[1] ?? ''
      const commands = yield* fixtureCommands(Schema.Number, fixture)

      const replay = yield* Effect.flip(
        checkExhaustive({ ...counter, choices: () => [], regressions: [[1], commands] })
      )

      expect(replay.message).toBe(error.message)
    })
  )

  it.effect('expands equal states once and checks even self-loops and returns', () =>
    Effect.gen(function* () {
      const flip = {
        initial: { a: 0, b: 1 },
        choices: () => [false, true],
        step: ({ a, b }: { a: number; b: number }, swap: boolean) =>
          swap ? { b: a, a: b } : { b, a },
        limit: 4
      }

      const report = yield* checkExhaustive({
        ...flip,
        regressions: [[true, true]],
        invariant: () => undefined
      })

      expect(report).toEqual({ states: 2, transitions: 4 })

      for (const swap of [true, false]) {
        const error = yield* Effect.flip(
          checkExhaustive({
            ...flip,
            invariant: (_, edge) =>
              edge?.before.a === 1 && edge.command === swap ? 'bad edge' : undefined
          })
        )

        expect(error.message).toContain(`Fixture: [true,${swap}]`)
      }
    })
  )

  it.effect('refuses empty, truncated or invalid searches even when regressions pass', () =>
    Effect.gen(function* () {
      for (const options of [{ choices: () => [] }, { limit: 1 }, { limit: NaN }, { limit: 0 }]) {
        const error = yield* Effect.flip(
          checkExhaustive({ ...counter, regressions: [[1]], ...options })
        )

        expect(error._tag).toBe('ModelCoverageError')
      }
    })
  )

  it.effect('reports the path being expanded when a callback throws', () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        checkExhaustive({
          ...counter,
          choices: state => {
            assert(state !== 1, 'no inputs')

            return [1, 2]
          }
        })
      )

      expect(error.message).toContain('no inputs\nFixture: [1]')
    })
  )

  it.effect('rejects numbers that would serialize as null', () =>
    Effect.gen(function* () {
      const state = yield* Effect.flip(checkExhaustive({ ...counter, step: () => NaN }))
      const command = yield* Effect.flip(checkExhaustive({ ...counter, choices: () => [Infinity] }))

      expect(state.message).toContain('State must be JSON\nFixture: [1]')
      expect(command.message).toContain('Command must be JSON')
    })
  )
})

describe('outcomes the code chooses', () => {
  const send = Send.make({})
  const flush = Flush.make({})

  it.effect('follows the outcome the code took, into the steps after it', () =>
    runModel(outbox, outboxDriver(['queue', 'deliver']), [send, send, flush, send])
  )

  it.effect('fails an outcome the model does not allow, naming what differed', () =>
    Effect.gen(function* () {
      const lost = yield* Effect.flip(
        runModel(outbox, outboxDriver(['deliver'], { lostDelivery: true }), [send])
      )

      expect(lost.kind).toBe('observation')
      expect(lost.message).toContain('one of')

      const miscounted = yield* Effect.flip(
        runModel(outbox, outboxDriver(['queue'], { wrongCount: true }), [send, flush])
      )

      expect(miscounted.kind).toBe('response')

      // A response neither outcome of a choice allows is a response divergence too.
      const unexpected = yield* Effect.flip(
        runModel(outbox, outboxDriver(['deliver'], { flushOnSend: true }), [send])
      )

      expect(unexpected.kind).toBe('response')
      expect(unexpected.message).toContain('one of')
    })
  )

  it.effect('checks the invariant of every outcome before sending', () =>
    Effect.gen(function* () {
      const failure = yield* Effect.flip(
        runModel(
          { ...outbox, invariant: state => (state.queued > 0 ? 'outbox.never-queues' : undefined) },
          outboxDriver(['deliver']),
          [send]
        )
      )

      expect(failure.kind).toBe('invariant')
      expect(failure.message).toContain('outbox.never-queues')
    })
  )

  it.effect('rejects outcomes the code cannot tell apart that leave different states', () =>
    Effect.gen(function* () {
      const hidden: Model<
        Outbox & { readonly route: number },
        QueueCommand,
        QueueResponse,
        Outbox
      > = {
        initial: { delivered: 0, queued: 0, route: 0 },
        step: state =>
          oneOf<Outbox & { readonly route: number }, QueueResponse>(
            {
              state: { ...state, delivered: state.delivered + 1, route: 1 },
              response: Delivered.make({})
            },
            {
              state: { ...state, delivered: state.delivered + 1, route: 2 },
              response: Delivered.make({})
            }
          ),
        observe: ({ delivered, queued }) => ({ delivered, queued })
      }

      const failure = yield* Effect.flip(runModel(hidden, outboxDriver(['deliver']), [send]))

      expect(failure.kind).toBe('ambiguity')
    })
  )

  // Two states that print as the same JSON (sets of different numbers) are still different.
  it.effect('tells apart outcome states that serialize the same', () =>
    Effect.gen(function* () {
      type Seen = Outbox & { readonly routes: ReadonlySet<number> }

      const hidden: Model<Seen, QueueCommand, QueueResponse, Outbox> = {
        initial: { delivered: 0, queued: 0, routes: new Set() },
        step: state =>
          oneOf<Seen, QueueResponse>(
            {
              state: { ...state, delivered: state.delivered + 1, routes: new Set([1]) },
              response: Delivered.make({})
            },
            {
              state: { ...state, delivered: state.delivered + 1, routes: new Set([2]) },
              response: Delivered.make({})
            }
          ),
        observe: ({ delivered, queued }) => ({ delivered, queued })
      }

      const failure = yield* Effect.flip(runModel(hidden, outboxDriver(['deliver']), [send]))

      expect(failure.kind).toBe('ambiguity')
    })
  )

  // Only the queued outcome reaches a state with a message waiting; planning must expand it.
  it('plans paths from the states every outcome reaches', () => {
    expect(
      edgePaths(outbox, {
        choices: () => [send, flush],
        stopWhen: state => state.delivered + state.queued >= 2
      })
    ).toHaveLength(6)
  })
})

describe('code that finishes in the background', () => {
  /** A write the code applies in a fiber of its own; `settle` waits for it. */
  const backgroundDriver = (
    settles: boolean
  ): DriverFactory<typeof Write.Type, typeof Ok.Type, number, never, never> =>
    Effect.gen(function* () {
      let value = 0
      // Nothing runs in the background before the first write.
      let done = yield* Deferred.make<void>()
      yield* Deferred.succeed(done, undefined)

      const driver: Driver<typeof Write.Type, typeof Ok.Type, number, never, never> = {
        read: Effect.sync(() => value),
        send: ({ value: written }) =>
          Effect.gen(function* () {
            const applied = yield* Deferred.make<void>()
            done = applied
            yield* Effect.forkDetach(
              Effect.yieldNow.pipe(
                Effect.andThen(
                  Effect.sync(() => {
                    value = written
                  })
                ),
                Effect.andThen(Deferred.succeed(applied, undefined))
              )
            )

            return ok
          })
      }

      if (!settles) return driver

      return { ...driver, settle: Effect.suspend(() => Deferred.await(done)) }
    })

  const writer: Model<number, typeof Write.Type, typeof Ok.Type, number> = {
    initial: 0,
    step: (_state, { value }) => ({ state: value, response: ok }),
    observe: state => state
  }

  it.effect('waits for it with settle before reading', () =>
    Effect.gen(function* () {
      yield* runModel(writer, backgroundDriver(true), [Write.make({ value: 1 })])

      const unsettled = yield* Effect.flip(
        runModel(writer, backgroundDriver(false), [Write.make({ value: 1 })])
      )

      expect(unsettled.kind).toBe('observation')
    })
  )
})

describe('time with TestClock', () => {
  const Acquire = Schema.TaggedStruct('Acquire', {})

  const Advance = Schema.TaggedStruct('Advance', { millis: Schema.Literals([40, 100]) })

  const LeaseCommand = Schema.Union([Acquire, Advance])

  type LeaseCommand = typeof LeaseCommand.Type

  /** Times in the model are the millis since the run started. */
  type Lease = { readonly now: number; readonly acquiredAt: number | null }

  const leaseMillis = 100

  const held = ({ now, acquiredAt }: Lease) => acquiredAt !== null && now - acquiredAt < leaseMillis

  /** A lease that expires `leaseMillis` after it is acquired; acquiring a held one renews it. */
  const lease: Model<Lease, LeaseCommand, typeof Ok.Type, boolean> = {
    initial: { now: 0, acquiredAt: null },
    step: (state, command) =>
      Match.valueTags(command, {
        Acquire: () => ({ state: { ...state, acquiredAt: state.now }, response: ok }),
        Advance: ({ millis }) => ({ state: { ...state, now: state.now + millis }, response: ok })
      }),
    observe: held
  }

  /** The code reads the Effect clock; the driver moves the TestClock for `Advance`. */
  const leaseDriver = (
    expiresAfter: number
  ): DriverFactory<LeaseCommand, typeof Ok.Type, boolean, never, never> =>
    Effect.sync(() => {
      let acquiredAt: number | null = null

      return {
        read: Clock.currentTimeMillis.pipe(
          Effect.map(now => acquiredAt !== null && now - acquiredAt < expiresAfter)
        ),
        send: command =>
          Match.valueTags(command, {
            Acquire: () =>
              Clock.currentTimeMillis.pipe(
                Effect.map(now => {
                  acquiredAt = now

                  return ok
                })
              ),
            Advance: ({ millis }) => TestClock.adjust(millis).pipe(Effect.as(ok))
          })
      }
    })

  const leaseCommands = Arbitrary.array(Arbitrary.schema(LeaseCommand), { maxLength: 8 })

  it.effect('checks a lease expiring as the model says', () =>
    Effect.gen(function* () {
      yield* checkModel(lease, leaseDriver(leaseMillis), leaseCommands, { runs: 100, seed: 1 })

      const late = yield* Effect.flip(
        checkModel(lease, leaseDriver(150), leaseCommands, { runs: 100, seed: 1 })
      )

      expect(late.message).toContain('Model and code diverge (observation)')
    })
  )
})
