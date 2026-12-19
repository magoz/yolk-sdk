import { Arbitrary, Effect, Predicate, Schema } from 'effect'
import { expect, it } from '@effect/vitest'
import { assertCoverage, makeCoverage } from '@yolk-sdk/model-testing/coverage'
import type { DriverFactory, Model } from '@yolk-sdk/model-testing/model'
import {
  checkModel,
  edgePaths,
  fixtureCommands,
  propertySeeds,
  runModel
} from '@yolk-sdk/model-testing/run'
import { PoolAuthCooldown, PoolQuotaCooldown, type PoolStoreError } from '@yolk-sdk/pool'
import { makeMemoryPoolStore } from '@yolk-sdk/pool/store'
import { poolPropertyOptions } from './property-options'

// Small, deliberately overlapping intervals exercise out-of-order writes, equal timestamps
// and a reader clearing a quota after another worker has reported an auth failure (ADR 0011).
const Command = Schema.Union([
  Schema.TaggedStruct('Fail', {
    auth: Schema.Boolean,
    start: Schema.Literals([0, 1, 2, 3]),
    length: Schema.Literals([1, 2, 3])
  }),
  Schema.TaggedStruct('Read', {}),
  Schema.TaggedStruct('Clear', {})
])

type Command = typeof Command.Type

type Response = { readonly _tag: 'Done' | 'Cleared' | 'Refused' }

type Interval = { readonly start: number; readonly end: number; readonly auth: boolean }

type Observation = (Interval & { readonly guard: number | null }) | null

type State = { readonly current: Observation; readonly seen: Observation }

// Expand the stored interval into its two independent obligations. The latest start is the
// observation version. Only failures still in effect at that instant can affect the decision.
const combine = (current: Observation, incoming: Interval): Observation => {
  const all: Interval[] = [incoming]

  if (current) {
    all.push(current)

    if (current.guard !== null) all.push({ start: current.start, end: current.guard, auth: true })
  }

  const start = Math.max(...all.map(x => x.start))
  const end = Math.max(...all.map(x => x.end))
  const finalists = all.filter(x => x.end === end)
  const latest = Math.max(...finalists.map(x => x.start))
  const auth = finalists.every(x => x.start < latest || x.auth)
  const guard = Math.max(...all.flatMap(x => (x.auth ? [x.end] : [])))

  return { start, end, auth, guard: !auth && guard > start ? guard : null }
}

const model: Model<State, Command, Response, Observation> = {
  initial: { current: null, seen: null },
  step: ({ current, seen }, command) => {
    if (Predicate.isTagged(command, 'Fail')) {
      const { start, auth, length } = command

      return {
        state: { seen, current: combine(current, { start, auth, end: start + length }) },
        response: { _tag: 'Done' }
      }
    }

    if (Predicate.isTagged(command, 'Read'))
      return { state: { current, seen: current }, response: { _tag: 'Done' } }

    const clears =
      seen &&
      !seen.auth &&
      current &&
      !current.auth &&
      current.start === seen.start &&
      current.guard === seen.guard

    return {
      state: { current: clears ? null : current, seen },
      response: { _tag: clears ? 'Cleared' : 'Refused' }
    }
  },
  observe: state => state.current,
  label: ({ current, seen }) => {
    if (!current) return 'empty'

    if (current.auth) return 'auth'

    if (seen && !seen.auth && seen.start === current.start && seen.guard !== current.guard)
      return 'changed guard'

    return current.guard === null ? 'quota' : 'merged'
  }
}

const driver: DriverFactory<Command, Response, Observation, PoolStoreError, never> = Effect.sync(
  () => {
    const store = makeMemoryPoolStore()
    const accountId = 'a'
    const query = { poolId: 'p', accountIds: [accountId] }
    let observed: PoolQuotaCooldown | undefined

    return {
      send: command =>
        Effect.gen(function* () {
          if (Predicate.isTagged(command, 'Fail')) {
            const fields = {
              accountId,
              startedAtMs: command.start,
              untilMs: command.start + command.length
            }

            yield* store.putCooldown(
              command.auth ? PoolAuthCooldown.make(fields) : PoolQuotaCooldown.make(fields)
            )

            return { _tag: 'Done' } as const
          }

          if (Predicate.isTagged(command, 'Read')) {
            const [current] = (yield* store.load({ ...query, route: 'r' })).cooldowns
            observed = Predicate.isTagged(current, 'PoolQuotaCooldown') ? current : undefined

            return { _tag: 'Done' } as const
          }

          const cleared =
            observed &&
            (yield* store.clearCooldown({
              accountId,
              startedAtMs: observed.startedAtMs,
              authUntilMs: observed.authUntilMs
            }))

          return cleared ? ({ _tag: 'Cleared' } as const) : ({ _tag: 'Refused' } as const)
        }),
      read: store.state(query).pipe(
        Effect.map(({ cooldowns: [item] }) =>
          item
            ? {
                start: item.startedAtMs,
                end: item.untilMs,
                auth: Predicate.isTagged(item, 'PoolAuthCooldown'),
                guard: Predicate.isTagged(item, 'PoolQuotaCooldown')
                  ? (item.authUntilMs ?? null)
                  : null
              }
            : null
        )
      )
    }
  }
)

const options = poolPropertyOptions(500)

it.effect('checks every stale-clear edge across two starts, durations and failure kinds', () =>
  Effect.gen(function* () {
    const choices: Command[] = [{ _tag: 'Read' }, { _tag: 'Clear' }]

    for (const start of [0, 1] as const)
      for (const length of [2, 3] as const)
        for (const auth of [true, false]) choices.push({ _tag: 'Fail', auth, start, length })

    const paths = edgePaths(model, { choices: () => choices })

    for (const path of paths) yield* runModel(model, driver, path)
    expect(paths.length).toBe(2_470)
  })
)

it.effect(
  'merges failures and refuses stale quota clears',
  () =>
    Effect.gen(function* () {
      const coverage = makeCoverage()

      for (const seed of propertySeeds(541)) {
        yield* checkModel(
          model,
          driver,
          Arbitrary.array(Arbitrary.schema(Command), { minLength: 1, maxLength: 30 }),
          {
            seed,
            // Removing the auth guard let a stale clear erase a newly absorbed failure.
            regressions: [
              yield* fixtureCommands(
                Command,
                '[{"_tag":"Fail","auth":false,"start":2,"length":3},{"_tag":"Read"},{"_tag":"Fail","auth":true,"start":1,"length":3},{"_tag":"Clear"}]'
              )
            ],
            size: 50,
            runs: options.arbitrary.runs,
            coverage
          }
        )
      }

      yield* assertCoverage(coverage, {
        commands: ['Fail', 'Read', 'Clear'],
        responses: ['Clear->Cleared', 'Clear->Refused'],
        states: ['empty', 'auth', 'quota', 'merged', 'changed guard']
      })
    }),
  options.timeout
)
