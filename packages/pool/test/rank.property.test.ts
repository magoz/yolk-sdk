import { Arbitrary, Predicate } from 'effect'
import * as Schema from 'effect/Schema'
import { describe, expect, it } from '@effect/vitest'
import {
  defaultPoolMaxAgeMs,
  rankPool,
  type PoolCandidate,
  type PoolRankInput,
  type PoolReading,
  type PoolWindow
} from '@yolk-sdk/pool'

// `PROPERTY_RUNS` is a floor: the larger of it and this suite's 200.
const runs = Number(process.env.PROPERTY_RUNS)

const propertyRuns = Number.isInteger(runs) && runs > 0 ? Math.max(200, runs) : 200

// The timeout grows with the runs: 40 ms a run, at least Vitest's default 5 s, as the shared
// property options set it (`packages/agent/test/property/property-options.ts`, #483).
const propertyOptions = {
  arbitrary: { runs: propertyRuns },
  timeout: Math.max(5_000, propertyRuns * 40)
}

const nowMs = Date.parse('2026-10-09T12:00:00.000Z')

const hour = 3_600_000

const ids = ['a', 'b', 'c', 'd'] as const

const small = (maximum: number) => Schema.Int.check(Schema.isBetween({ minimum: 0, maximum }))

const WindowCase = Schema.Struct({
  long: Schema.Boolean,
  used: small(100),
  /** Hours from now; negative resets have passed, `null` has not started. */
  resetHours: Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: -5, maximum: 200 }))),
  scoped: Schema.Boolean
})

const AccountCase = Schema.Struct({
  id: Schema.Literals(ids),
  priority: small(3),
  available: Schema.Boolean,
  reading: Schema.NullOr(
    Schema.Struct({ ageMinutes: small(60), windows: Schema.Array(WindowCase) })
  )
})

const Scenario = Schema.Struct({
  accounts: Schema.Array(AccountCase),
  pin: Schema.NullOr(Schema.Literals(ids)),
  route: Schema.Literals(['claude-opus-5-5', 'claude-fable-5']),
  reserve: small(10)
})

type Scenario = typeof Scenario.Type

const window = (current: typeof WindowCase.Type): PoolWindow => {
  const base = {
    durationMinutes: current.long ? 10_080 : 300,
    usedPercent: current.used,
    models: current.scoped ? ['fable'] : []
  }

  return current.resetHours === null
    ? base
    : { ...base, resetsAtMs: nowMs + current.resetHours * hour }
}

const toInput = (scenario: Scenario): PoolRankInput => {
  const seen = new Set<string>()
  const accounts: Array<PoolCandidate> = []
  const unavailable = new Set<string>()
  const readings = new Map<string, PoolReading>()

  for (const account of scenario.accounts) {
    if (seen.has(account.id)) {
      continue
    }

    seen.add(account.id)
    accounts.push({ id: account.id, priority: account.priority })

    if (!account.available) {
      unavailable.add(account.id)
    }

    if (account.reading !== null) {
      readings.set(account.id, {
        fetchedAtMs: nowMs - account.reading.ageMinutes * 60_000,
        windows: account.reading.windows.map(window)
      })
    }
  }

  return {
    accounts,
    unavailable,
    readings,
    pin: scenario.pin ?? undefined,
    route: scenario.route,
    nowMs,
    maxAgeMs: defaultPoolMaxAgeMs,
    reservePercent: scenario.reserve
  }
}

/** An independent statement of "this account may serve the route on quota". */
const usableOnQuota = (input: PoolRankInput, accountId: string) => {
  const reading = input.readings.get(accountId)

  if (reading === undefined || input.nowMs - reading.fetchedAtMs > input.maxAgeMs) {
    return false
  }

  const applicable = reading.windows.filter(
    current =>
      current.models.length === 0 || current.models.some(model => input.route.includes(model))
  )

  return (
    applicable.length > 0 &&
    applicable.every(
      current =>
        current.resetsAtMs === undefined ||
        current.resetsAtMs <= input.nowMs ||
        current.usedPercent < 100 - input.reservePercent
    )
  )
}

/** A fresh reading shows an applicable started window used up to the reserve. */
const exhaustedByReading = (input: PoolRankInput, accountId: string) => {
  const reading = input.readings.get(accountId)

  return (
    reading !== undefined &&
    input.nowMs - reading.fetchedAtMs <= input.maxAgeMs &&
    reading.windows.some(
      current =>
        (current.models.length === 0 ||
          current.models.some(model => input.route.includes(model))) &&
        current.resetsAtMs !== undefined &&
        current.resetsAtMs > input.nowMs &&
        current.usedPercent >= 100 - input.reservePercent
    )
  )
}

/**
 * The resets an account ranks by, longest window first: for each of its two longest lengths among
 * applicable windows, the soonest started reset (`Infinity` when none started or the length is
 * missing, so not-started ranks last).
 */
const rankKey = (input: PoolRankInput, accountId: string): readonly [number, number] => {
  const windows = (input.readings.get(accountId)?.windows ?? []).filter(
    current =>
      current.models.length === 0 || current.models.some(model => input.route.includes(model))
  )

  const lengths = [...new Set(windows.flatMap(current => current.durationMinutes ?? []))].sort(
    (a, b) => b - a
  )

  const soonest = (length: number | undefined) =>
    Math.min(
      ...windows.flatMap(current =>
        length !== undefined &&
        current.durationMinutes === length &&
        current.resetsAtMs !== undefined &&
        current.resetsAtMs > input.nowMs
          ? [current.resetsAtMs]
          : []
      )
    )

  // Resets rank by the minute they fall in.
  const minute = (ms: number) => Math.floor(ms / 60_000)

  return [minute(soonest(lengths[0])), minute(soonest(lengths[1]))]
}

/**
 * Fresh, available accounts with one weekly window resetting in one or two days and one five-hour
 * window (maybe not started): weekly resets tie often, which is what the shorter window decides.
 */
const TieScenario = Schema.Struct({
  accounts: Schema.Array(
    Schema.Struct({
      id: Schema.Literals(ids),
      priority: small(3),
      weeklyDays: Schema.Literals([1, 2]),
      sessionHours: Schema.NullOr(Schema.Literals([1, 2, 3]))
    })
  ).check(Schema.isMinLength(2))
})

const tieInput = (scenario: typeof TieScenario.Type): PoolRankInput =>
  toInput({
    accounts: scenario.accounts.map(account => ({
      id: account.id,
      priority: account.priority,
      available: true,
      reading: {
        ageMinutes: 0,
        windows: [
          { long: true, used: 10, resetHours: account.weeklyDays * 24, scoped: false },
          { long: false, used: 10, resetHours: account.sessionHours, scoped: false }
        ]
      }
    })),
    pin: null,
    route: 'claude-opus-5-5',
    reserve: 0
  })

/** A Quota decision's account has the soonest resets among the usable accounts (`rankKey`). */
const assertRanksBySoonestResets = (input: PoolRankInput) => {
  const decision = rankPool(input)

  if (decision?._tag !== 'Quota') {
    return
  }

  const [longest, next] = rankKey(input, decision.accountId)

  for (const account of input.accounts) {
    if (input.unavailable.has(account.id) || !usableOnQuota(input, account.id)) {
      continue
    }

    const [otherLongest, otherNext] = rankKey(input, account.id)

    expect(otherLongest).toBeGreaterThanOrEqual(longest)

    if (otherLongest === longest) {
      expect(otherNext).toBeGreaterThanOrEqual(next)
    }
  }
}

describe('rankPool properties', () => {
  it.prop(
    'serves the usable account whose longest, then next shorter, window resets soonest',
    [Arbitrary.schema(Scenario), Arbitrary.schema(TieScenario)],
    ([scenario, ties]) => {
      for (const input of [toInput(scenario), tieInput(ties)]) {
        assertRanksBySoonestResets(input)
      }
    },
    propertyOptions
  )

  it.prop(
    'serves an available account whenever one exists, and only then',
    [Arbitrary.schema(Scenario)],
    ([scenario]) => {
      const input = toInput(scenario)
      const decision = rankPool(input)
      const available = input.accounts.filter(account => !input.unavailable.has(account.id))

      if (available.length === 0) {
        expect(decision).toBeUndefined()

        return
      }

      expect(decision).toBeDefined()
      expect(input.unavailable.has(decision?.accountId ?? '')).toBe(false)
      expect(available.map(account => account.id)).toContain(decision?.accountId)
    },
    propertyOptions
  )

  it.prop(
    'never serves a used-up account while a fresh reading makes another one usable',
    [Arbitrary.schema(Scenario)],
    ([scenario]) => {
      const input = toInput(scenario)
      const decision = rankPool(input)

      const usable = input.accounts.filter(
        account => !input.unavailable.has(account.id) && usableOnQuota(input, account.id)
      )

      if (usable.length === 0) {
        expect(decision?._tag).not.toBe('Quota')

        return
      }

      expect(decision?._tag).toBe('Quota')
      expect(usable.map(account => account.id)).toContain(decision?.accountId)
    },
    propertyOptions
  )

  it.prop(
    'does not depend on account order',
    [Arbitrary.schema(Scenario)],
    ([scenario]) => {
      const input = toInput(scenario)

      expect(rankPool({ ...input, accounts: [...input.accounts].reverse() })).toEqual(
        rankPool(input)
      )
    },
    propertyOptions
  )

  it.prop(
    'never falls back to an account a fresh reading shows used up while another remains',
    [Arbitrary.schema(Scenario)],
    ([scenario]) => {
      const input = toInput(scenario)
      const decision = rankPool(input)

      const available = input.accounts.filter(account => !input.unavailable.has(account.id))
      const unexhausted = available.filter(account => !exhaustedByReading(input, account.id))

      if (
        decision === undefined ||
        Predicate.isTagged(decision, 'Quota') ||
        unexhausted.length === 0
      ) {
        return
      }

      expect(unexhausted.map(account => account.id)).toContain(decision.accountId)
    },
    propertyOptions
  )

  it.prop(
    'keeps an available pin when no fresh reading decides',
    [Arbitrary.schema(Scenario)],
    ([scenario]) => {
      const input = toInput(scenario)
      const decision = rankPool(input)

      const available = input.accounts.filter(account => !input.unavailable.has(account.id))
      const anyUnexhausted = available.some(account => !exhaustedByReading(input, account.id))

      if (
        decision?._tag === 'Quota' ||
        input.pin === undefined ||
        input.unavailable.has(input.pin) ||
        !input.accounts.some(account => account.id === input.pin) ||
        (anyUnexhausted && exhaustedByReading(input, input.pin))
      ) {
        return
      }

      expect(decision?._tag).toBe('Sticky')
      expect(decision?.accountId).toBe(input.pin)
    },
    propertyOptions
  )
})
