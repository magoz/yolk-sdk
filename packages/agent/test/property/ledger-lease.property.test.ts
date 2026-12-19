import { Arbitrary, Clock, Deferred, Effect, Fiber, Match, Predicate, Schema } from 'effect'
import { describe, expect, it } from '@effect/vitest'
import * as TestClock from 'effect/testing/TestClock'
import { ToolCall, ToolResult } from '@yolk-sdk/agent/protocol'
import { assertCoverage, makeCoverage } from '@yolk-sdk/model-testing/coverage'
import type { DriverFactory, Model } from '@yolk-sdk/model-testing/model'
import { never } from '@yolk-sdk/model-testing/properties'
import {
  checkModel,
  fixtureCommands,
  modelTrace,
  propertySeeds,
  runModel
} from '@yolk-sdk/model-testing/run'
import {
  ToolLedgerError,
  executeLedgered,
  makeInMemoryToolLedgerStore,
  resolveToolLedgerOptions,
  toolLedgerArgs,
  type ToolLedgerOptions,
  type ToolLedgerStore
} from '../../src/tools/ledger.ts'
import { propertyRuns, propertyTimeout } from './property-options'

/*
 * A model-based test of the tool ledger's lease (`executeLedgered` in
 * `packages/agent/src/tools/ledger.ts`) on `TestClock`: a ledgered call runs and heartbeats while
 * time passes, its heartbeats are fast, slow, hung or failing, and a duplicate (a redelivered
 * step) claims the same key at any moment and reads the entry as in flight, abandoned or
 * completed.
 *
 * The model is the timing the tools README states ("Durable tool ledger": one clock per store,
 * "Renewal margin", "Store latency"), not the code: a claim leases `leaseMs` from its start; each
 * heartbeat starts one interval after the previous one renewed the lease (one timeout, or one
 * interval when shorter, after one that failed or timed out), leases `leaseMs` from its own start
 * when it lands, and is cut at `min(5 s, leaseMs / 6)`; the interval (a third of the lease by
 * default) is clamped to half the lease minus that timeout; an entry without an outcome whose
 * lease has ended reads as abandoned.
 *
 * The promise: a running call heartbeating inside its bound never reads `Abandoned`. The bound is
 * the README's: the claim is fast; between two fast heartbeats at most one fails or hangs, and only
 * the heartbeat right after it may be slow (landing within its timeout). The window that matters
 * is after such a fault, before a fast heartbeat lands again (`recovering`): the coverage gate
 * requires runs that reach it and a duplicate claiming in it.
 *
 * The margin: a heartbeat that failed or timed out is retried one timeout later, or one interval
 * when shorter (#473), so after one late heartbeat the retry lands within
 * `interval + 2 × timeout + min(interval, timeout)` of the last renewal, about a sixth of the lease
 * or more before its end (5 s at the defaults; 18 s at a 1 s interval). A separate test runs the
 * schedule that left 1 ms before #473: the retry lands 5_001 ms before the lease ends, and a claim
 * 2 ms slower no longer lets it lapse.
 */

// ---------------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------------

/**
 * Time passes: one millisecond, just under or at a heartbeat's timeout, an interval, half a lease.
 */
const Advance = Schema.TaggedStruct('Advance', {
  by: Schema.Literals(['tick', 'nearlyTimeout', 'timeout', 'interval', 'halfLease'])
})

/** How the next heartbeat goes: lands at once, lands just within its timeout, hangs, fails. */
const HeartbeatFault = Schema.Literals(['slow', 'hang', 'fail'])

type HeartbeatFault = typeof HeartbeatFault.Type

/** Arms the next heartbeat that has no fault yet (at most three queued). */
const Fault = Schema.TaggedStruct('Fault', { fault: HeartbeatFault })

/** A duplicate execution claims the call's key now. */
const Duplicate = Schema.TaggedStruct('Duplicate', {})

/** The call returns; its outcome is recorded. */
const Finish = Schema.TaggedStruct('Finish', {})

const LeaseCommand = Schema.Union([Advance, Fault, Duplicate, Finish])

type LeaseCommand = typeof LeaseCommand.Type

type LeaseResponse =
  | { readonly _tag: 'Advanced' }
  | { readonly _tag: 'Armed' }
  | { readonly _tag: 'Full' }
  | { readonly _tag: 'InFlight' }
  | { readonly _tag: 'Abandoned' }
  | { readonly _tag: 'Completed' }
  | { readonly _tag: 'Fresh' }
  | { readonly _tag: 'Finished' }

type Observation = {
  /** Milliseconds since the run's claim started. */
  readonly now: number
  /** The entry's `leaseExpiresAtMs`, from the same start. */
  readonly expiresAt: number
  readonly completed: boolean
}

// ---------------------------------------------------------------------------------------------
// The model: the README's timing
// ---------------------------------------------------------------------------------------------

type Config = {
  readonly name: string
  readonly ledger: Omit<ToolLedgerOptions, 'store'>
  /** How long the claim takes (the README's "slow claim"). */
  readonly claimLatencyMs: number
  /**
   * What the gate requires a duplicate to read: `Abandoned` too (a lapse), or only `InFlight`
   * (a lease that rarely lapses: about five faults in a row at a 1 s interval, two at the
   * defaults with a slow claim).
   */
  readonly lapses: boolean
}

type Timing = { readonly lease: number; readonly interval: number; readonly timeout: number }

/** The README's "Renewal margin": the heartbeat timeout and the clamped interval. */
const timingOf = (config: Config): Timing => {
  const lease = config.ledger.leaseMs ?? 30_000
  const timeout = Math.min(5_000, Math.max(1, Math.floor(lease / 6)))

  const interval = Math.min(
    config.ledger.heartbeatIntervalMs ?? Math.max(1, Math.floor(lease / 3)),
    Math.max(1, Math.floor(lease / 2) - timeout)
  )

  return { lease, interval, timeout }
}

/** How far each `Advance` moves the clock, from the README's timing (model and driver alike). */
const advanceMillis = (by: (typeof Advance.Type)['by'], timing: Timing) =>
  Match.value(by).pipe(
    Match.when('tick', () => 1),
    Match.when('nearlyTimeout', () => timing.timeout - 1),
    Match.when('timeout', () => timing.timeout),
    Match.when('interval', () => timing.interval),
    Match.when('halfLease', () => Math.floor(timing.lease / 2)),
    Match.exhaustive
  )

/** A heartbeat's latency: how long its store call takes before it lands or fails. */
const latencyOf = (fault: HeartbeatFault | 'fast', timing: Timing) =>
  Match.value(fault).pipe(
    Match.when('fast', () => 0),
    Match.when('slow', () => timing.timeout - 1),
    Match.when('hang', () => timing.timeout),
    Match.when('fail', () => Math.floor(timing.timeout / 2)),
    Match.exhaustive
  )

type Heartbeat =
  | { readonly phase: 'sleeping'; readonly startsAt: number }
  | { readonly phase: 'busy'; readonly endsAt: number; readonly renewsTo: number | undefined }

type State = {
  readonly timing: Timing
  readonly now: number
  readonly expiresAt: number
  readonly running: boolean
  readonly heartbeat: Heartbeat
  readonly queued: ReadonlyArray<HeartbeatFault>
  /** Heartbeats that failed or hung since a fast one last landed. */
  readonly faults: number
  /** The last heartbeat failed or hung: the next one may be slow within the bound. */
  readonly afterFault: boolean
  /** The run left the README's bound (a slow claim, a second fault, a slow heartbeat elsewhere). */
  readonly beyond: boolean
  /** The last command was a duplicate's claim. */
  readonly duplicated: boolean
}

const initialState = (config: Config): State => {
  const timing = timingOf(config)

  return {
    timing,
    now: config.claimLatencyMs,
    // The claim leases from its own start; heartbeats start once it returned.
    expiresAt: timing.lease,
    running: true,
    heartbeat: { phase: 'sleeping', startsAt: config.claimLatencyMs + timing.interval },
    queued: [],
    faults: 0,
    afterFault: false,
    beyond: config.claimLatencyMs > 0,
    duplicated: false
  }
}

/** One heartbeat starting at `at`: it lands at once, or later, or never renews. */
const startHeartbeat = (state: State, at: number): State => {
  const [fault = 'fast', ...queued] = state.queued
  const latency = latencyOf(fault, state.timing)
  const faulty = fault === 'hang' || fault === 'fail'

  // A fast heartbeat lands at once and starts a fresh window: the bound allows one fault again.
  const bounded = {
    ...state,
    queued,
    faults: fault === 'fast' ? 0 : state.faults + (faulty ? 1 : 0),
    afterFault: faulty,
    beyond: state.beyond || (faulty && state.faults > 0) || (fault === 'slow' && !state.afterFault)
  }

  // It leases from its start, when it lands.
  const renewsTo = faulty ? undefined : at + state.timing.lease

  if (latency === 0) {
    return {
      ...bounded,
      expiresAt: Math.max(state.expiresAt, renewsTo ?? state.expiresAt),
      heartbeat: { phase: 'sleeping', startsAt: at + state.timing.interval }
    }
  }

  return { ...bounded, heartbeat: { phase: 'busy', endsAt: at + latency, renewsTo } }
}

/** Time passes to `target`: heartbeats start, land and end in order. */
const advanceTo = (state: State, target: number): State => {
  let current = state

  for (;;) {
    if (!current.running) break

    const heartbeat = current.heartbeat

    if (heartbeat.phase === 'sleeping' && heartbeat.startsAt <= target) {
      current = startHeartbeat(current, heartbeat.startsAt)
      continue
    }

    if (heartbeat.phase === 'busy' && heartbeat.endsAt <= target) {
      current = {
        ...current,
        expiresAt: Math.max(current.expiresAt, heartbeat.renewsTo ?? current.expiresAt),
        // One interval after a renewal; one timeout after a heartbeat that failed or timed out.
        heartbeat: {
          phase: 'sleeping',
          startsAt:
            heartbeat.endsAt +
            (heartbeat.renewsTo === undefined
              ? Math.min(current.timing.interval, current.timing.timeout)
              : current.timing.interval)
        }
      }
      continue
    }

    break
  }

  return { ...current, now: target }
}

type Stepped = { readonly state: State; readonly response: LeaseResponse }

const stepOf = (before: State, command: LeaseCommand): Stepped => {
  const state = { ...before, duplicated: false }

  return Match.valueTags(command, {
    Advance: ({ by }): Stepped => ({
      state: advanceTo(state, state.now + advanceMillis(by, state.timing)),
      response: { _tag: 'Advanced' }
    }),
    Fault: ({ fault }): Stepped =>
      state.queued.length >= 3
        ? { state, response: { _tag: 'Full' } }
        : { state: { ...state, queued: [...state.queued, fault] }, response: { _tag: 'Armed' } },
    // `classifyToolLedgerEntry`: no outcome and the lease ended at or before now reads abandoned.
    Duplicate: (): Stepped => ({
      state: { ...state, duplicated: true },
      response: !state.running
        ? { _tag: 'Completed' }
        : state.expiresAt > state.now
          ? { _tag: 'InFlight' }
          : { _tag: 'Abandoned' }
    }),
    Finish: (): Stepped =>
      state.running
        ? { state: { ...state, running: false }, response: { _tag: 'Finished' } }
        : { state, response: { _tag: 'Finished' } }
  })
}

const leaseModel = (config: Config): Model<State, LeaseCommand, LeaseResponse, Observation> => ({
  initial: initialState(config),
  step: stepOf,
  observe: state => ({ now: state.now, expiresAt: state.expiresAt, completed: !state.running }),
  label: state => {
    const phase = !state.running ? 'done' : state.expiresAt > state.now ? 'live' : 'lapsed'

    // Within the bound after a fault, before a fast heartbeat lands: the window the margin covers.
    if (!state.beyond && state.faults > 0 && phase === 'live')
      return state.duplicated ? 'recovering/duplicate' : 'recovering/live'

    return `${state.beyond ? 'beyond' : 'within'}/${phase}`
  }
})

/** The promise: inside the bound, a duplicate never reads a running call as abandoned. */
const noAbandonedWithinBound = never<State, LeaseCommand, LeaseResponse>(
  'lease.abandoned-within-bound',
  transition => Predicate.isTagged(transition.response, 'Abandoned') && !transition.before.beyond
)

// ---------------------------------------------------------------------------------------------
// The driver: `executeLedgered` over the in-memory store, heartbeats faulted, on `TestClock`
// ---------------------------------------------------------------------------------------------

const call = ToolCall.make({ id: 'call_1', name: 'append_note', params: { text: 'hot lead' } })

const leaseDriver = (
  config: Config
): DriverFactory<LeaseCommand, LeaseResponse, Observation, never, never> =>
  Effect.gen(function* () {
    const memory = makeInMemoryToolLedgerStore()
    const queued: Array<HeartbeatFault> = []
    const options = resolveToolLedgerOptions({ ...config.ledger, store: memory })

    // The commands' durations and the faults' latencies are the README's, never read off the code.
    const timing = timingOf(config)

    const store: ToolLedgerStore = {
      ...memory,
      claim: request =>
        Effect.sleep(config.claimLatencyMs).pipe(Effect.andThen(memory.claim(request))),
      heartbeat: request =>
        Match.value(queued.shift() ?? 'fast').pipe(
          Match.when('fast', () => memory.heartbeat(request)),
          Match.when('slow', () =>
            Effect.sleep(timing.timeout - 1).pipe(Effect.andThen(memory.heartbeat(request)))
          ),
          Match.when('hang', () => Effect.never),
          Match.when('fail', () =>
            Effect.sleep(Math.floor(timing.timeout / 2)).pipe(
              Effect.andThen(Effect.fail(new ToolLedgerError({ message: 'connection reset' })))
            )
          ),
          Match.exhaustive
        )
    }

    const done = yield* Deferred.make<void>()

    // Every run of a check shares one `TestClock`: times are read from this run's start.
    const startedAt = yield* Clock.currentTimeMillis

    const running = yield* executeLedgered({
      options: { ...options, store },
      call,
      parentKey: undefined,
      execute: Deferred.await(done).pipe(
        Effect.as(ToolResult.make({ toolCallId: call.id, content: 'appended' }))
      )
    }).pipe(Effect.forkScoped)

    // The claim and the first heartbeat's timer, before any command.
    yield* TestClock.adjust(config.claimLatencyMs)

    const { args, argsTruncated, argsDigest } = toolLedgerArgs(call.params)

    const entry = Effect.map(memory.entries, ([first]) => first)

    return {
      send: (command: LeaseCommand): Effect.Effect<LeaseResponse> =>
        Match.valueTags(command, {
          Advance: ({ by }) => {
            return TestClock.adjust(advanceMillis(by, timing)).pipe(
              Effect.as<LeaseResponse>({ _tag: 'Advanced' })
            )
          },
          Fault: ({ fault }) =>
            Effect.sync((): LeaseResponse => {
              if (queued.length >= 3) return { _tag: 'Full' }

              queued.push(fault)

              return { _tag: 'Armed' }
            }),
          Duplicate: () =>
            Effect.gen(function* () {
              const nowMs = yield* Clock.currentTimeMillis

              const claim = yield* memory
                .claim({
                  key: call.id,
                  toolName: call.name,
                  args,
                  argsTruncated,
                  argsDigest,
                  nowMs,
                  leaseExpiresAtMs: nowMs + timing.lease,
                  leaseMs: timing.lease
                })
                .pipe(Effect.orDie)

              return { _tag: claim._tag } satisfies LeaseResponse
            }),
          Finish: () =>
            Deferred.succeed(done, undefined).pipe(
              Effect.andThen(Fiber.await(running)),
              Effect.as<LeaseResponse>({ _tag: 'Finished' })
            )
        }),
      read: Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const current = yield* entry

        return {
          now: now - startedAt,
          expiresAt: current === undefined ? -1 : current.leaseExpiresAtMs - startedAt,
          completed: current?.outcome !== undefined
        }
      })
    }
  })

// ---------------------------------------------------------------------------------------------
// Generation and the suite
// ---------------------------------------------------------------------------------------------

const Draw = Schema.Struct({
  kind: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000 })),
  by: Advance.fields.by,
  fault: HeartbeatFault
})

type Draw = typeof Draw.Type

/** Weighted toward time passing and duplicates; a finish is rare, so runs stay running. */
const weights: ReadonlyArray<readonly [number, (draw: Draw) => LeaseCommand]> = [
  [46, draw => Advance.make({ by: draw.by })],
  [26, () => Duplicate.make({})],
  [24, draw => Fault.make({ fault: draw.fault })],
  [2, () => Finish.make({})]
]

const totalWeight = weights.reduce((total, [weight]) => total + weight, 0)

const commandOf = (draw: Draw): LeaseCommand => {
  let rest = draw.kind % totalWeight

  for (const [weight, make] of weights) {
    if (rest < weight) return make(draw)

    rest -= weight
  }

  return Advance.make({ by: draw.by })
}

const commands = Arbitrary.array(Arbitrary.map(Arbitrary.schema(Draw), commandOf), {
  minLength: 12,
  maxLength: 36
})

const configs: ReadonlyArray<Config> = [
  {
    name: 'the defaults (30 s lease, 10 s interval, 5 s timeout)',
    ledger: {},
    claimLatencyMs: 0,
    lapses: true
  },
  {
    name: 'a 6 s lease (2 s interval, 1 s timeout)',
    ledger: { leaseMs: 6_000 },
    claimLatencyMs: 0,
    lapses: true
  },
  { name: 'a 14 s lease', ledger: { leaseMs: 14_000 }, claimLatencyMs: 0, lapses: true },
  {
    name: 'a 15 s interval, clamped to 10 s',
    ledger: { heartbeatIntervalMs: 15_000 },
    claimLatencyMs: 0,
    lapses: true
  },
  // Lapses only after two late heartbeats in a row since #473: the gate leaves `Abandoned` out.
  { name: 'the defaults with a claim 2 ms slow', ledger: {}, claimLatencyMs: 2, lapses: false },
  {
    name: 'a 1 s interval (a late heartbeat retried after the interval, not the timeout)',
    ledger: { heartbeatIntervalMs: 1_000 },
    claimLatencyMs: 0,
    lapses: false
  }
]

// A session takes about a millisecond: 500 runs keep the coverage gate met (a lapse is rare), and
// `PROPERTY_RUNS` is a floor over them (`patterns/MODEL_BASED_TESTING.md`).
const leaseRuns = Math.max(500, propertyRuns)

/**
 * A hung heartbeat, then one just under its timeout: the schedule that left the defaults a 1 ms
 * margin before #473 (the retry at 25 s landing at 29_999). Duplicates claim at 29_998 and 29_999.
 */
const lateRenewalFixture =
  '[{"_tag":"Fault","fault":"hang"},{"_tag":"Fault","fault":"slow"},{"_tag":"Advance","by":"interval"},{"_tag":"Advance","by":"interval"},{"_tag":"Advance","by":"nearlyTimeout"},{"_tag":"Advance","by":"nearlyTimeout"},{"_tag":"Duplicate"},{"_tag":"Advance","by":"tick"},{"_tag":"Duplicate"}]'

/**
 * Found on the code before #311 (`d634a026^`), whose heartbeats were cut at 5 s whatever the
 * lease: on a 6 s lease the heartbeat at 2 s hangs past the lease's end, and a duplicate at 6 s
 * reads the running call as abandoned (the generated runs found it on the 6 s, 14 s and clamped
 * interval configurations within nine runs; this is the shortest form).
 */
const hungHeartbeatFixture =
  '[{"_tag":"Fault","fault":"hang"},{"_tag":"Advance","by":"interval"},{"_tag":"Advance","by":"interval"},{"_tag":"Advance","by":"interval"},{"_tag":"Duplicate"}]'

const fixtures = Effect.all([
  fixtureCommands(LeaseCommand, lateRenewalFixture),
  fixtureCommands(LeaseCommand, hungHeartbeatFixture)
])

const duplicateReads = (config: Config, fixture: ReadonlyArray<LeaseCommand>) =>
  modelTrace(leaseModel(config), fixture).steps.flatMap(step =>
    Predicate.isTagged(step.command, 'Duplicate')
      ? [`${step.observation.now}: ${step.response._tag}`]
      : []
  )

describe('the tool ledger lease (model-based testing)', () => {
  for (const [index, config] of configs.entries()) {
    it.effect(
      `follows the README's timing with ${config.name}`,
      () =>
        Effect.gen(function* () {
          const coverage = makeCoverage()

          for (const seed of propertySeeds(311 + index)) {
            yield* checkModel(leaseModel(config), leaseDriver(config), commands, {
              runs: leaseRuns,
              seed,
              properties: [noAbandonedWithinBound],
              regressions: yield* fixtures,
              coverage
            })
          }

          yield* assertCoverage(coverage, {
            commands: ['Advance', 'Fault', 'Duplicate', 'Finish'],
            responses: [
              'Duplicate->InFlight',
              ...(config.lapses ? ['Duplicate->Abandoned'] : []),
              'Duplicate->Completed',
              'Fault->Armed'
            ],
            states: [
              ...(config.claimLatencyMs > 0
                ? ['beyond/done']
                : ['within/live', 'within/done', 'recovering/live', 'recovering/duplicate']),
              'beyond/live',
              ...(config.lapses || config.claimLatencyMs > 0 ? ['beyond/lapsed'] : [])
            ]
          })
        }),
      propertyTimeout(leaseRuns)
    )
  }

  it.effect('keeps a timeout of margin after a late heartbeat at the defaults (#473)', () =>
    Effect.gen(function* () {
      const [lateRenewal] = yield* fixtures
      const [defaults, slowClaim] = [configs[0], configs[4]]

      if (lateRenewal === undefined || defaults === undefined || slowClaim === undefined)
        return expect.fail('missing fixture or configuration')

      // The heartbeat at 10 s hangs until 15 s; its retry starts at 20 s and lands at 24_999, just
      // under its timeout: 5_001 ms before the claim's lease ends at 30_000.
      const retried = [
        Fault.make({ fault: 'hang' }),
        Fault.make({ fault: 'slow' }),
        Advance.make({ by: 'interval' }),
        Advance.make({ by: 'timeout' }),
        Advance.make({ by: 'timeout' }),
        Advance.make({ by: 'nearlyTimeout' })
      ]

      const observed = modelTrace(leaseModel(defaults), retried).steps.map(step => step.observation)

      expect(observed.slice(4)).toEqual([
        { now: 20_000, expiresAt: 30_000, completed: false },
        { now: 24_999, expiresAt: 50_000, completed: false }
      ])

      // The schedule that left 1 ms, and a claim 2 ms slow, which let the lease lapse before #473.
      expect(duplicateReads(defaults, lateRenewal)).toEqual(['29998: InFlight', '29999: InFlight'])
      expect(duplicateReads(slowClaim, lateRenewal)).toEqual(['30000: InFlight', '30001: InFlight'])

      // The code reads the same at every step.
      for (const config of [defaults, slowClaim]) {
        for (const fixture of [retried, lateRenewal]) {
          yield* runModel(leaseModel(config), leaseDriver(config), fixture, {
            properties: [noAbandonedWithinBound]
          })
        }
      }
    })
  )
})
