import { Effect } from 'effect'
import { describe, expect, it } from '@effect/vitest'
import {
  DeliveryPhase,
  makePlanDeliveries,
  planLedgerTiming,
  planOf,
  reviewedPlan,
  type BrokenPort,
  type LostRead,
  type PlanAnswer,
  type PlanDeliveriesOptions,
  type PlanDelivery
} from './plan-deliveries.ts'

/*
 * Replays of the counterexamples of the staged plan model (`src/tools/formal/StagedPlan.tla`,
 * `patterns/FORMAL_VERIFICATION.md`). Each failing configuration removes one or more guards, and
 * everystate prints the shortest trace breaking a promise
 * (`pnpm exec everystate -json -config <cfg> StagedPlan.tla`). Each test drives the real tools
 * (`resolveTools`, the plan review, the apply) through that trace's steps, from stop to stop
 * (`plan-deliveries.ts`), and shows the promise holding with the guards in place, or with the one
 * the configuration is about. Comments name the trace's actions.
 *
 * Where a host port keeps the guard, a second run breaks that port and shows the trace break the
 * promise on the code too, as the model says. The guards that are the runtime's own (`digest`,
 * `selection`, `ledgeredOnly`, `samePolicy`, `listsUnread`, `againRead`, `fenceFirst`) have no such
 * run: each of their tests fails with the guard removed from `src/tools`.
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

      // `Take`, `Read`, `ApplyFence`: it read the plan before the first one owned it.
      yield* until(second, 'claim')

      // `Take`, `Read`, `ApplyFence`, `Own`, `Call`, `Run`.
      yield* until(first, 'call')
      yield* first.step()

      // `Own`: each review has a fence and call entries of its own.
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
          positions: [1, 2],
          reviewable: 'unsaid',
          ledgerUnavailable: false
        }
      })
      expect(yield* answerOf(first)).toMatchObject({ calls: ['applied', 'applied'] })
      expect(env.effects).toHaveLength(2)

      const without = yield* replay('receiptClaim')

      expect(yield* answerOf(without.second)).toMatchObject({ state: 'refused' })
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
      const env = yield* setup('calls')
      const review = yield* approved(env, 'review_1', [1, 2])
      const first = yield* env.deliver(review)

      // `Take`, `Read`, `ApplyFence`: the apply holds the fence of its scope.
      yield* until(first, 'claim')

      // `Look`, `ReplayFence`: in the same scope the redelivery waits for the apply.
      const second = yield* env.deliver(review)

      yield* second.step()
      expect(second.phase()).toEqual(DeliveryPhase.Waiting())

      // `Own`, `Call`, `Run`.
      yield* answerOf(first)
      yield* env.advance(1_000)

      expect(yield* answerOf(second)).toMatchObject({
        outcome: 'completed',
        calls: ['applied', 'applied']
      })
      expect(env.effects).toHaveLength(2)

      // ADR 0005, "Fence scope": the host requirement is what makes the fence a proof.
      const split = yield* setup('calls', 'oneScope')
      const splitReview = yield* approved(split, 'review_1', [1, 2])
      const apply = yield* split.deliver(splitReview)

      yield* until(apply, 'claim')

      // `ProofCalls`, `ProofClaim`, `Reply`, then `Own`, `Call`, `Run`.
      const listed = yield* answerOf(yield* split.deliver(splitReview))

      yield* answerOf(apply)

      expect(listed.calls).toEqual(['not_run', 'not_run'])
      expect(split.effects).toHaveLength(2)
    })
  )

  // An unledgered call lands, unanswered, and the apply ends; the redelivery's answer.
  const landedUnledgered = (ledger: PlanDeliveriesOptions['ledger']) =>
    Effect.gen(function* () {
      const env = yield* setup(ledger)
      const review = yield* approved(env, 'review_1', [1, 2])
      const delivery = yield* env.deliver(review)

      // `Take`, `Read`, `ApplyFence`, `Own`, `Call`, `Run`.
      yield* until(delivery, 'call')
      yield* delivery.step('held')
      expect(env.effects).toEqual(['review_1/1:r1'])

      // `Interrupt`, `Seal`.
      yield* delivery.interrupt
      expect(env.receiptOf(review)?.status).toBe('settled')

      return yield* answerOf(yield* env.deliver(review))
    })

  it.effect('StagedPlanMissingEntryTrusted: the policy ledgers nothing, the seal asks it', () =>
    Effect.gen(function* () {
      expect(yield* landedUnledgered('fence-only')).toMatchObject({
        outcome: 'unknown',
        calls: ['unknown', 'unknown']
      })
    })
  )

  // The policy ledgers only calls it is not told about (`readCall` absent). The dispatch tells it;
  // before #567 the seal did not, and took the call for a ledgered one that never started.
  it.effect('StagedPlanSealAsksOtherwise: the policy tells an untold call from a write', () =>
    Effect.gen(function* () {
      expect(yield* landedUnledgered('untold-only')).toMatchObject({
        outcome: 'unknown',
        calls: ['unknown', 'unknown']
      })
    })
  )

  // ADR 0005, "Listing without an outcome": never an empty listing. The first call landed and its
  // apply died; the redelivery cannot read the plan, the selection, or either.
  const unread = (
    ledger: PlanDeliveriesOptions['ledger'],
    lost: LostRead,
    listed: Partial<PlanAnswer>
  ) =>
    Effect.gen(function* () {
      const env = yield* setup(ledger)
      const review = yield* approved(env, 'review_1', [1])
      const first = yield* env.deliver(review)

      yield* until(first, 'call')
      yield* first.step('held')
      yield* first.crash
      yield* env.advance(31_000)

      // `Look`, with the lost read, then the listing.
      const answer = yield* answerOf(yield* env.deliver(review, lost))

      expect(env.effects).toEqual(['review_1/1:r1'])
      expect(answer).toMatchObject({
        outcome: 'unknown',
        ledgerUnavailable: ledger === 'none',
        ...listed
      })
    })

  it.effect('StagedPlanUnreadUnlisted: the plan cannot be read, the selected call is listed', () =>
    Effect.forEach(['none', 'fence-only', 'calls'] as const, ledger =>
      unread(ledger, 'plan', { positions: [1], calls: ['unknown'] })
    )
  )

  it.effect('StagedPlanUnreadUnlisted: the selection cannot be read, every call is listed', () =>
    Effect.forEach(['none', 'fence-only', 'calls'] as const, ledger =>
      unread(ledger, 'receipt', { positions: [1, 2], calls: ['unknown', 'unknown'] })
    )
  )

  it.effect('with neither, only the ledger’s calls are listed, by their staged keys', () =>
    Effect.gen(function* () {
      yield* unread('none', 'both', { positions: [], calls: [] })
      yield* unread('fence-only', 'both', { positions: [], calls: [] })
      yield* unread('calls', 'both', { positions: [1], calls: ['unknown'] })
    })
  )

  it.effect('a plan the fence’s second read finds is listed, and proves nothing ran', () =>
    Effect.gen(function* () {
      const env = yield* setup('calls')
      const review = yield* approved(env, 'review_1', [1])
      const first = yield* env.deliver(review)

      yield* until(first, 'fence')
      yield* first.crash

      // `Look`, losing its read of the plan; `ReplayFence`, `ProofCalls`, `ProofClaim`.
      const second = yield* env.deliver(review, 'plan')

      expect(yield* answerOf(second)).toMatchObject({
        outcome: 'failed',
        positions: [1, 2],
        calls: ['not_run', 'skipped']
      })
      expect(second.text()).not.toContain('could not be read')
    })
  )

  it.effect('a plan that is gone is said to be not found, not unreadable', () =>
    Effect.gen(function* () {
      const env = yield* setup('none')
      const review = yield* approved(env, 'review_1', [1])
      const first = yield* env.deliver(review)

      yield* until(first, 'call')
      yield* first.step('held')
      yield* first.crash
      yield* env.expire

      const second = yield* env.deliver(review)

      expect(yield* answerOf(second)).toMatchObject({ positions: [1], calls: ['unknown'] })
      expect(second.text()).toContain('The plan was not found: only the selected calls are listed.')
    })
  )

  // Both reviews validate; the first starts its receipt and dies before the fence; the second
  // applies the plan. The first one's redelivery holds the fence: it knows of its own review only.
  it.effect('the fence’s proof speaks of its own review, and names the plan’s owner', () =>
    Effect.gen(function* () {
      const env = yield* setup('calls')
      const review = yield* approved(env, 'review_1', [1])
      const first = yield* env.deliver(review)
      const second = yield* env.deliver(yield* approved(env, 'review_2', [1, 2]))

      yield* until(first, 'fence')
      yield* first.crash
      yield* answerOf(second)
      expect(env.effects).toEqual(['review_2/1:r1', 'review_2/2:r2'])

      const redelivered = yield* env.deliver(review)

      expect(yield* answerOf(redelivered)).toMatchObject({ outcome: 'failed', reviewable: 'no' })
      expect(redelivered.text()).toBe(
        [
          'This review of plan script_1 never started applying it: the execution that accepted the review stopped before any call. It applied nothing, and nothing will run for it. Another review claimed the plan, so this one cannot apply it.',
          'Calls as recorded now (none were undone): 0 applied, 0 failed, 0 unknown, 1 not started.\n- script_1/s1 link: not run',
          'Unknown calls may have been applied, possibly by an execution that is still running; calls not started were not applied by this review and never will be. Verify the current state before staging any of them again.'
        ].join('\n\n')
      )
    })
  )

  it.effect('StagedPlanFailedRetried: a call that failed is not tried again', () =>
    Effect.gen(function* () {
      const replay = (...broken: ReadonlyArray<BrokenPort>) =>
        Effect.gen(function* () {
          // Two deliveries apply, with only the calls' own ledger entries left.
          const env = yield* setup('calls', 'receiptClaim', 'fence', 'planClaim', ...broken)
          const review = yield* approved(env, 'review_1', [1])
          const first = yield* env.deliver(review)
          const second = yield* env.deliver(review)

          // `Take`, `Read`, `Own`, `Call`, `Run` failing without an effect, `Return`.
          yield* until(first, 'call')
          yield* first.step('fail')

          // `Take`, `Read`, `Own`, `Call`: the entry's failure is replayed.
          for (let steps = 0; steps < 20 && isStopped(second.phase()); steps++) yield* second.step()

          return env
        })

      const env = yield* replay()

      expect(env.attempts).toEqual(['review_1/1:r1'])
      expect(env.effects).toEqual([])

      // One effect, but two attempts: at most once is about both.
      const without = yield* replay('failedKept')

      expect(without.attempts).toEqual(['review_1/1:r1', 'review_1/1:r1'])
      expect(without.effects).toEqual(['review_1/1:r1'])
    })
  )

  it.effect('StagedPlanUnreadUnlisted: an apply seals with the plan unread', () =>
    Effect.gen(function* () {
      const env = yield* setup('fence-only')
      const delivery = yield* env.deliver(yield* approved(env, 'review_1', [2]))

      yield* until(delivery, 'settle')
      yield* delivery.step('fail', 'ok', 'plan')

      expect(yield* answerOf(delivery)).toMatchObject({ positions: [2], calls: ['unknown'] })
    })
  )

  it.effect('StagedPlanOutageSaysOpen: another review applied the plan before the outage', () =>
    Effect.gen(function* () {
      for (const op of ['read', 'fence'] as const) {
        const env = yield* setup('calls')
        const first = yield* env.deliver(yield* approved(env, 'review_1', [1, 2]))
        const second = yield* env.deliver(yield* approved(env, 'review_2', [1, 2]))

        yield* until(second, op)

        // `Take`, `Read`, `ApplyFence`, `Own`: the other review owns the plan (here, to its end).
        yield* answerOf(first)

        // `Read` (or `ApplyFence`) failing: before #567 it said, without reading it, that the plan
        // could still be applied.
        yield* second.step('fail')

        expect(yield* answerOf(second)).toMatchObject({ state: 'refused', reviewable: 'no' })
        expect(second.text()).toBe(
          `This review of plan script_1 applied nothing: ${op === 'read' ? 'the plan store is unavailable (plans are down)' : 'the tool ledger is unavailable (The tool ledger is unavailable (ledger is down); review_plan was not run.)'}. A new review of the same plan cannot apply it: Plan script_1 was already claimed by a review; a plan is applied at most once.`
        )
        expect(env.effects).toEqual(['review_1/1:r1', 'review_1/2:r2'])

        // When that read fails too, it says only what it knows.
        const third = yield* setup('calls')
        const alone = yield* third.deliver(yield* approved(third, 'review_1', [1, 2]))

        yield* until(alone, op)
        yield* alone.step('fail', 'ok', 'plan')

        expect(yield* answerOf(alone)).toMatchObject({ state: 'refused', reviewable: 'maybe' })
      }
    })
  )

  it.effect('a review that read another’s claim refuses there, before the fence', () =>
    Effect.gen(function* () {
      const env = yield* setup('calls')
      const first = yield* env.deliver(yield* approved(env, 'review_1', [1, 2]))
      const second = yield* env.deliver(yield* approved(env, 'review_2', [1, 2]))

      yield* answerOf(first)
      yield* until(second, 'read')
      // `Read` finds the plan owned. Going on to the fence, an outage there and of the plan would
      // have it say "if no other review did", though it had seen that one did.
      yield* second.step()

      expect(second.phase()).toEqual({ _tag: 'Stopped', op: 'settle' })
      expect(yield* answerOf(second)).toMatchObject({ state: 'refused', reviewable: 'no' })
      expect(second.text()).toBe(
        'This review of plan script_1 applied nothing: another review already claimed this plan; a plan is applied at most once.'
      )
      expect(env.effects).toEqual(['review_1/1:r1', 'review_1/2:r2'])
    })
  )

  it.effect('a review that claims the plan after the outage’s read is a later one', () =>
    Effect.gen(function* () {
      const env = yield* setup('calls')
      const first = yield* env.deliver(yield* approved(env, 'review_1', [1, 2]))
      const second = yield* env.deliver(yield* approved(env, 'review_2', [1, 2]))

      yield* until(first, 'read')
      yield* first.step('fail')

      // The answer is formed; another review applies the plan before it is settled and read. It
      // says "when last read", and "unless another review claims it first".
      yield* answerOf(second)

      expect(yield* answerOf(first)).toMatchObject({ state: 'refused', reviewable: 'yes' })
      expect(env.effects).toEqual(['review_2/1:r1', 'review_2/2:r2'])
    })
  )

  it.effect('StagedPlanFenceSecond: the fence’s claim fails', () =>
    Effect.gen(function* () {
      const env = yield* setup('calls')
      const delivery = yield* env.deliver(yield* approved(env, 'review_1', [1, 2]))

      // `Take`, `Read`, `ApplyFence` and `Again` (both failing), `Settle`: with `Own` before the
      // fence, the plan would be locked while the answer says this review did not claim it.
      yield* until(delivery, 'fence')
      yield* delivery.step('fail', 'ok', 'plan')

      expect(yield* answerOf(delivery)).toMatchObject({ state: 'refused', reviewable: 'maybe' })
      expect(yield* env.claimedBy).toBeUndefined()

      // It did not: a new review applies the plan.
      const again = yield* env.deliver(yield* approved(env, 'review_2', [1, 2]))

      expect(yield* answerOf(again)).toMatchObject({ calls: ['applied', 'applied'] })
      expect(env.effects).toEqual(['review_2/1:r1', 'review_2/2:r2'])
    })
  )

  it.effect('StagedPlanUntickedRuns: a review selects only the second call', () =>
    Effect.gen(function* () {
      const env = yield* setup('calls')
      const delivery = yield* env.deliver(yield* approved(env, 'review_1', [2]))

      // `Take`, `Read`, `ApplyFence`, `Own`, `Call`, `Run`, the call failing without an effect: an
      // unticked call shows among the calls handed to the tool, landed or not.
      yield* until(delivery, 'call')
      yield* delivery.step('fail')

      expect(yield* answerOf(delivery)).toMatchObject({ calls: ['skipped', 'failed'] })
      expect(env.attempts).toEqual(['review_1/2:r2'])
      expect(env.effects).toEqual([])
    })
  )

  it.effect('StagedPlanPutResetsClaim: the script saves the same plan again', () =>
    Effect.gen(function* () {
      const replay = (...broken: ReadonlyArray<BrokenPort>) =>
        Effect.gen(function* () {
          const env = yield* setup('calls', ...broken)
          const first = yield* env.deliver(yield* approved(env, 'review_1', [1, 2]))
          const review = yield* approved(env, 'review_2', [2])

          // `Take`, `Read`, `ApplyFence`, `Own`, `Call`, `Run`: the first review applies the plan.
          yield* answerOf(first)

          // `Restage`: a redelivered script saves its plan, the same one, again.
          yield* env.put(reviewedPlan)

          // `Start`, `Validate`, `Take`, `Read`, `ApplyFence`, `Own`, `Call`, `Run`.
          const second = yield* env.deliver(review)

          for (let steps = 0; steps < 20 && isStopped(second.phase()); steps++) yield* second.step()

          return { env, second }
        })

      const { env, second } = yield* replay()

      expect(second.phase()).toEqual(DeliveryPhase.Failed({ cause: 'validation' }))
      expect(env.effects).toEqual(['review_1/1:r1', 'review_1/2:r2'])

      const without = yield* replay('putKeepsClaim')

      expect(without.env.effects).toEqual(['review_1/1:r1', 'review_1/2:r2', 'review_2/2:r2'])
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
