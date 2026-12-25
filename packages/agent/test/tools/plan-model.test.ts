import { Effect } from 'effect'
import { describe, expect, it } from '@effect/vitest'
import {
  DeliveryPhase,
  makePlanDeliveries,
  planLedgerTiming,
  planOf,
  type BrokenPort,
  type PlanDeliveriesOptions,
  type PlanDelivery
} from './plan-deliveries.ts'

/*
 * Replays of the counterexamples of the staged plan model (`src/tools/formal/StagedPlan.tla`,
 * `patterns/FORMAL_VERIFICATION.md`). Each failing configuration removes one guard, and everystate
 * prints the shortest trace breaking a promise
 * (`pnpm exec everystate -json -config <cfg> StagedPlan.tla`). Each test drives the real tools
 * (`resolveTools`, the plan review, the apply) through that trace's steps, one port operation at a
 * time, and shows the promise holding with the guard in place. Comments name the trace's actions.
 *
 * Where a host port keeps the guard, a second run breaks that port and shows the trace break the
 * promise on the code too, as the model says. The guards that are the runtime's own (`digest`,
 * `ledgeredOnly`, `fenceFirst`) have no such run: each of their tests fails with the guard removed
 * from `plan-runtime.ts`.
 */

const setup = (
  ledger: PlanDeliveriesOptions['ledger'],
  ...broken: ReadonlyArray<BrokenPort>
): ReturnType<typeof makePlanDeliveries> => makePlanDeliveries({ ledger, broken })

type Env = Effect.Success<ReturnType<typeof setup>>

const approved = (env: Env, id: string, keys: ReadonlyArray<number>) =>
  env
    .approve(id, keys)
    .pipe(
      Effect.flatMap(review =>
        review === undefined ? Effect.die(`review ${id} was refused`) : Effect.succeed(review)
      )
    )

const isStopped = DeliveryPhase.$is('Stopped')

/** Steps `delivery` until it stops before `op`. */
const until = (delivery: PlanDelivery, op: string) =>
  Effect.gen(function* () {
    for (let steps = 0; steps < 20; steps++) {
      const phase = delivery.phase()

      if (!isStopped(phase) || phase.op === op) break

      yield* delivery.step()
    }

    expect(delivery.phase()).toEqual({ _tag: 'Stopped', op })
  })

/** Steps `delivery` until it answers, and returns the answer. */
const answerOf = (delivery: PlanDelivery) =>
  Effect.gen(function* () {
    for (let steps = 0; steps < 20 && isStopped(delivery.phase()); steps++) yield* delivery.step()

    const phase = delivery.phase()

    if (!DeliveryPhase.$is('Answered')(phase)) return yield* Effect.die(`it is ${phase._tag}`)

    return phase.answer
  })

describe('the staged plan model’s counterexamples, replayed on the code', () => {
  // Two reviews approved before either applied; the first owns the plan and runs its first call,
  // then the second one claims the plan.
  const twoReviews = (...broken: ReadonlyArray<BrokenPort>) =>
    Effect.gen(function* () {
      const env = yield* setup('calls', ...broken)
      const first = yield* env.deliver(yield* approved(env, 'review_1', [1, 2]))
      const second = yield* env.deliver(yield* approved(env, 'review_2', [2]))

      // `Take`, `Read`, `ApplyFence`, `Own`, `Call`, `Run`.
      yield* until(first, 'call')
      yield* first.step()

      // `Take`, `Read`, `ApplyFence`, `Own`: each review has a fence and call entries of its own.
      const refused = yield* answerOf(second)

      yield* answerOf(first)

      return { env, refused }
    })

  it.effect('StagedPlanClaimUnconditional: a second review claims an owned plan', () =>
    Effect.gen(function* () {
      const { env, refused } = yield* twoReviews()

      expect(env.claims).toEqual(['claimed', 'taken'])
      expect(refused).toMatchObject({ outcome: 'failed', state: 'refused' })
      expect(env.effects).toEqual(['review_1/1:r1', 'review_1/2:r2'])

      const without = yield* twoReviews('planClaim')

      expect(without.env.effects).toEqual(['review_1/1:r1', 'review_2/2:r2', 'review_1/2:r2'])
    })
  )

  // Two deliveries of one review both start its receipt (a host that breaks
  // `InteractionHost.claim`) and both apply; the first has run a call when the second claims the
  // plan.
  const twoAppliers = (
    ledger: PlanDeliveriesOptions['ledger'],
    ...broken: ReadonlyArray<BrokenPort>
  ) =>
    Effect.gen(function* () {
      const env = yield* setup(ledger, 'receiptClaim', ...broken)
      const review = yield* approved(env, 'review_1', [1, 2])

      // `Start`, `Validate`, twice: both read the receipt accepted.
      const first = yield* env.deliver(review)
      const second = yield* env.deliver(review)

      // `Take`, `Read`, `Own`, `Call`, `Run`.
      yield* until(first, 'call')
      yield* first.step()

      // `Take`, `Read`, `Own`, then, without the guard, `Call` and `Run`. A call entry the first
      // apply still holds is waited for, never run.
      for (let steps = 0; steps < 20 && isStopped(second.phase()); steps++) yield* second.step()

      yield* env.advance(planLedgerTiming.maxWait)
      yield* second.crash
      yield* answerOf(first)

      return env
    })

  it.effect('StagedPlanSameRuns: a second apply claims the plan its submission owns', () =>
    Effect.gen(function* () {
      const env = yield* twoAppliers('none')

      expect(env.claims).toEqual(['claimed', 'same'])
      expect(env.effects).toEqual(['review_1/1:r1', 'review_1/2:r2'])

      const without = yield* twoAppliers('none', 'planClaim')

      expect(without.effects).toEqual([
        'review_1/1:r1',
        'review_1/1:r1',
        'review_1/2:r2',
        'review_1/2:r2'
      ])
    })
  )

  it.effect('StagedPlanNoCallLedger: only the calls’ own ledger entries are left', () =>
    Effect.gen(function* () {
      // No fence, and a plan claim that lets the second apply through.
      const env = yield* twoAppliers('calls', 'fence', 'planClaim')

      expect(env.claims).toEqual(['claimed', 'claimed'])
      expect(env.effects).toEqual(['review_1/1:r1', 'review_1/2:r2'])

      const without = yield* twoAppliers('fence-only', 'fence', 'planClaim')

      expect(without.effects.filter(effect => effect === 'review_1/1:r1')).toHaveLength(2)
    })
  )

  it.effect('StagedPlanTwoAppliersList: a second apply is refused while the first applies', () =>
    Effect.gen(function* () {
      const replay = (...broken: ReadonlyArray<BrokenPort>) =>
        Effect.gen(function* () {
          const env = yield* setup('calls', ...broken)
          const review = yield* approved(env, 'review_1', [1, 2])
          const first = yield* env.deliver(review)
          const second = yield* env.deliver(review)

          // `Take`, `Read`, `ApplyFence`, `Own`, `Call`, `Run`.
          yield* until(first, 'call')
          yield* first.step()

          // `Take`. Owning the receipt too, it would read the plan, fail, and settle "nothing was
          // applied" (`Read`, `Settle`). It does not own it, so it waits behind the fence.
          yield* second.step()
          yield* second.step('fail')

          return { env, first, second }
        })

      const { env, first, second } = yield* replay()

      // Its fence claim failed: it lists what it can prove.
      expect(second.phase()).toEqual({
        _tag: 'Answered',
        answer: {
          outcome: 'unknown',
          state: 'interrupted',
          calls: ['applied', 'unknown'],
          reviewable: false
        }
      })
      expect(yield* answerOf(first)).toMatchObject({ calls: ['applied', 'applied'] })
      expect(env.effects).toHaveLength(2)

      const without = yield* replay('receiptClaim')

      expect(yield* answerOf(without.second)).toMatchObject({ state: 'refused', reviewable: true })
      expect(without.env.effects).toEqual(['review_1/1:r1'])
    })
  )

  it.effect('StagedPlanNoFence: a redelivery concludes nothing ran before the apply does', () =>
    Effect.gen(function* () {
      const replay = (...broken: ReadonlyArray<BrokenPort>) =>
        Effect.gen(function* () {
          const env = yield* setup('calls', ...broken)
          const review = yield* approved(env, 'review_1', [1, 2])
          const first = yield* env.deliver(review)

          // `Take`, `Read`: the apply is about to pass the fence.
          yield* until(first, 'fence')

          // `Look`, `ProofCalls`, `ProofClaim`, `Reply`: the redelivery finds no call and no claim.
          const redelivered = yield* answerOf(yield* env.deliver(review))

          // `Own`, `Call`, `Run`: the apply goes on.
          yield* answerOf(first)

          return { env, redelivered }
        })

      const { env, redelivered } = yield* replay()

      expect(redelivered).toMatchObject({ outcome: 'failed', calls: ['not_run', 'not_run'] })
      expect(env.effects).toEqual([])
      // The plan stays unclaimed, for a new review.
      expect(yield* env.claimedBy).toBeUndefined()

      const without = yield* replay('fence')

      expect(without.redelivered.calls).toEqual(['not_run', 'not_run'])
      expect(without.env.effects).toHaveLength(2)
    })
  )

  it.effect('StagedPlanFenceTakenOver: the lease of a stalled apply ends before its claim', () =>
    Effect.gen(function* () {
      const replay = (...broken: ReadonlyArray<BrokenPort>) =>
        Effect.gen(function* () {
          const env = yield* setup('calls', ...broken)
          const review = yield* approved(env, 'review_1', [1, 2])
          const first = yield* env.deliver(review)

          // `Take`, `Read`, `ApplyFence`: the apply holds the fence, and stalls.
          yield* until(first, 'claim')
          first.stall()

          // `Lapse`, `Look`, `ReplayFence`: the redelivery finds the lease ended.
          yield* env.advance(31_000)

          const redelivered = yield* answerOf(yield* env.deliver(review))

          // `Own`, `Call`, `Run`: the stalled apply goes on.
          yield* answerOf(first)

          return { env, redelivered }
        })

      const { env, redelivered } = yield* replay()

      expect(redelivered).toMatchObject({ outcome: 'unknown', calls: ['unknown', 'unknown'] })
      expect(env.effects).toHaveLength(2)

      const without = yield* replay('noTakeover')

      expect(without.redelivered.calls).toEqual(['not_run', 'not_run'])
      expect(without.env.effects).toHaveLength(2)
    })
  )

  it.effect('StagedPlanScopeSplit: a redelivery resolves with another ledger scope', () =>
    Effect.gen(function* () {
      const replay = (...broken: ReadonlyArray<BrokenPort>) =>
        Effect.gen(function* () {
          const env = yield* setup('calls', ...broken)
          const review = yield* approved(env, 'review_1', [1, 2])
          const first = yield* env.deliver(review)

          // `Take`, `Read`, `ApplyFence`: the apply holds the fence of its scope.
          yield* until(first, 'claim')

          // `Look`, `ReplayFence`: in the same scope the redelivery waits for the apply.
          const second = yield* env.deliver(review)

          yield* second.step()

          const waited = second.phase()._tag

          // `Own`, `Call`, `Run`.
          yield* answerOf(first)
          yield* env.advance(1_000)

          return { env, waited, redelivered: yield* answerOf(second) }
        })

      const { env, waited, redelivered } = yield* replay()

      expect(waited).toBe('Waiting')
      expect(redelivered).toMatchObject({ outcome: 'completed', calls: ['applied', 'applied'] })
      expect(env.effects).toHaveLength(2)

      // ADR 0005, "Fence scope": the host requirement is what makes the fence a proof. The answer
      // is read before the apply settles the receipt.
      const split = yield* setup('calls', 'oneScope')
      const review = yield* approved(split, 'review_1', [1, 2])
      const first = yield* split.deliver(review)

      yield* until(first, 'claim')

      const listed = yield* answerOf(yield* split.deliver(review))

      yield* answerOf(first)

      expect(listed.calls).toEqual(['not_run', 'not_run'])
      expect(split.effects).toHaveLength(2)
    })
  )

  it.effect('StagedPlanMissingEntryTrusted: an unledgered call lands, then the apply ends', () =>
    Effect.gen(function* () {
      const env = yield* setup('fence-only')
      const review = yield* approved(env, 'review_1', [1, 2])
      const delivery = yield* env.deliver(review)

      // `Take`, `Read`, `ApplyFence`, `Own`, `Call`, `Run`: the effect lands, unanswered.
      yield* until(delivery, 'call')
      yield* delivery.step('held')
      expect(env.effects).toEqual(['review_1/1:r1'])

      // `Interrupt`, `Seal`: the ledger has no entry of the call, which proves nothing here.
      yield* delivery.interrupt

      expect(env.receiptOf(review)?.status).toBe('settled')
      expect(yield* answerOf(yield* env.deliver(review))).toMatchObject({
        outcome: 'unknown',
        calls: ['unknown', 'unknown']
      })
    })
  )

  it.effect('StagedPlanFenceSecond: the fence’s claim fails', () =>
    Effect.gen(function* () {
      const env = yield* setup('calls')
      const delivery = yield* env.deliver(yield* approved(env, 'review_1', [1, 2]))

      // `Take`, `Read`, `ApplyFence` (failing), `Settle`: with `Own` before the fence, the plan
      // would be locked while the answer says it can be reviewed again.
      yield* until(delivery, 'fence')
      yield* delivery.step('fail')

      expect(yield* answerOf(delivery)).toMatchObject({ state: 'refused', reviewable: true })
      expect(yield* env.claimedBy).toBeUndefined()

      // It can: a new review applies the plan.
      const again = yield* env.deliver(yield* approved(env, 'review_2', [1, 2]))

      expect(yield* answerOf(again)).toMatchObject({ calls: ['applied', 'applied'] })
      expect(env.effects).toEqual(['review_2/1:r1', 'review_2/2:r2'])
    })
  )

  it.effect('StagedPlanOverwritten: the script stages another plan after the approval', () =>
    Effect.gen(function* () {
      const replay = (...broken: ReadonlyArray<BrokenPort>) =>
        Effect.gen(function* () {
          const env = yield* setup('calls', ...broken)
          const delivery = yield* env.deliver(yield* approved(env, 'review_1', [1, 2]))

          // `Take`, `Restage`: a redelivered script saves other calls under the same plan id.
          yield* until(delivery, 'read')

          const put = yield* env.put(planOf(['r1', 'r3'])).pipe(Effect.exit)

          // `Read`, then, unchecked, `ApplyFence`, `Own`, `Call`, `Run`.
          return { env, put: put._tag, answer: yield* answerOf(delivery) }
        })

      const { env, put, answer } = yield* replay()

      expect(put).toBe('Failure')
      expect(answer).toMatchObject({ calls: ['applied', 'applied'] })
      expect(env.effects).toEqual(['review_1/1:r1', 'review_1/2:r2'])

      // A store that overwrites it: apply compares the reviewed digest and runs nothing.
      const overwritten = yield* replay('putCompares')

      expect(overwritten.put).toBe('Success')
      expect(overwritten.answer).toMatchObject({ outcome: 'failed', state: 'refused' })
      expect(overwritten.env.effects).toEqual([])
    })
  )
})
