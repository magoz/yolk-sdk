import { Arbitrary, Effect, Exit, Match, Schema } from 'effect'
import { describe, it } from '@effect/vitest'
import { assertCoverage, makeCoverage } from '@yolk-sdk/model-testing/coverage'
import { pickFrom, type DriverFactory, type Model } from '@yolk-sdk/model-testing/model'
import { checkModel, propertySeeds } from '@yolk-sdk/model-testing/run'
import {
  DeliveryPhase,
  makePlanDeliveries,
  planAnswer,
  planLedgerTiming,
  planOf,
  reviewedPlan,
  type LostRead,
  type PlanAnswer,
  type PlanDeliveriesOptions,
  type PlanDelivery,
  type PlanOp
} from '../tools/plan-deliveries.ts'
import { propertyRuns, propertyTimeout } from './property-options'

/*
 * A model-based test of applying a staged plan (ADR 0005; `src/tools/plan-runtime.ts` through
 * `resolveTools` and the plan review tool). A person approves a plan of two calls in up to two
 * reviews, and they are delivered up to five times in all: deliveries stop at the operations
 * `PlanOp` names (`test/tools/plan-deliveries.ts`, which also says what runs between two stops), so
 * the commands choose how those interleave, which operation fails before or after its effect, which
 * reads between them fail, and where a delivery crashes or is interrupted.
 *
 * The model is the ADR's, not the code's: the steps of "Apply", the fence's cases ("Apply fence"),
 * what a listing may conclude ("Listing without an outcome"), and what an outage settles ("Storage
 * outages are never verdicts"), with the states of `src/tools/formal/StagedPlan.tla`. The TLA+
 * model checks every order at small bounds and assumes the code follows its steps; this test
 * checks that it does. The order of the port operations is part of the promise here (the fence
 * before the plan's claim, the claim before any call), so the model follows it.
 *
 * The invariants are the TLA+ model's, checked on the model's states, which the code must match:
 * - `plan.applied-at-most-once`: no call is handed to the tool twice, and no two reviews both hand
 *   it calls, whether or not an effect lands.
 * - `plan.only-approved`: only calls the review selected are handed to the tool, whether or not
 *   their effect lands, with the reviewed arguments.
 * - `plan.listing-true`: a call listed `not_run` or `skipped`, or of a review that failed, was
 *   never handed to the tool for that review, nor is later; the effect of one listed `applied`
 *   landed.
 * - `plan.listing-complete`: a listing names every selected call.
 * - `plan.leaves-the-plan`: a review that says it did not claim the plan, or proved that nothing
 *   ran, never claims it, and one that says another review did is right.
 *
 * That an answer offers the plan only when it was unclaimed (`StillReviewable` in the TLA+ model)
 * is no invariant here: the model computes each answer from the plan's owner at that moment, so it
 * could not break one. The comparison of the code's answer with the model's is the check.
 *
 * Left out: a listing with neither the plan nor the selection (`test/tools/plan-model.test.ts`), a
 * settlement that hangs until its own 5 s bound (time does not pass while one is in flight),
 * prechecks, `beforeCall`, `onFailure: 'continue'`, and calls that pause for input
 * (`test/tools/plan.test.ts`).
 */

// ---------------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------------

const pick = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000 }))

/** A person approves the plan in a new review (two at most), selecting these calls. */
const Approve = Schema.TaggedStruct('Approve', {
  keys: Schema.Literals(['both', 'first', 'second'])
})

/** The reads that fail while the command runs (`LostRead`). */
const Lost = Schema.Literals(['none', 'plan', 'receipt', 'calls'])

/** The platform delivers a review's step: the first time, or again. */
const Deliver = Schema.TaggedStruct('Deliver', { review: pick, lost: Lost })

/** How an operation goes: `held` lands an external call's effect and keeps its answer back. */
const Outcome = Schema.Literals(['ok', 'fail', 'ambiguous', 'held'])

const Records = Schema.Literals(['ok', 'fail', 'ambiguous'])

/** A stopped delivery's operation happens, and what the ledger records meanwhile may fail. */
const Step = Schema.TaggedStruct('Step', {
  delivery: pick,
  outcome: Outcome,
  records: Records,
  lost: Lost
})

/** A delivery's process dies, or its step is interrupted. */
const End = Schema.TaggedStruct('End', {
  delivery: pick,
  how: Schema.Literals(['crash', 'interrupt'])
})

/** The script that staged the plan runs again, and stages the same one or another under its id. */
const Restage = Schema.TaggedStruct('Restage', { plan: Schema.Literals(['same', 'other']) })

/** Time passes: one poll, longer than a lease, or longer than a wait behind the fence. */
const Wait = Schema.TaggedStruct('Wait', { seconds: Schema.Literals([1, 31, 61]) })

const PlanCommand = Schema.Union([Approve, Deliver, Step, End, Restage, Wait])

type PlanCommand = typeof PlanCommand.Type

type PlanResponse = { readonly _tag: string }

const respond = (tag: string): PlanResponse => ({ _tag: tag })

/** A delivery's phase as a response: the operation it stopped at, or what it answered. */
const phaseResponse = (phase: DeliveryPhase) =>
  respond(
    DeliveryPhase.$match(phase, {
      Running: () => 'Running',
      Stopped: ({ op }) => `Stopped:${op}`,
      Waiting: () => 'Waiting',
      Answered: ({ answer }) => `${answer.state}:${answer.outcome}`,
      Failed: ({ cause }) => `Failed:${cause}`,
      Ended: () => 'Ended'
    })
  )

type Observation = {
  readonly effects: ReadonlyArray<string>
  readonly attempts: ReadonlyArray<string>
  /** The review that claimed the plan (its number), or -1. */
  readonly claimedBy: number
  readonly receipts: ReadonlyArray<{
    readonly status: 'accepted' | 'started' | 'settled'
    readonly answer: PlanAnswer | null
  }>
  readonly deliveries: ReadonlyArray<DeliveryPhase>
}

// ---------------------------------------------------------------------------------------------
// The model: ADR 0005
// ---------------------------------------------------------------------------------------------

type Ledger = PlanDeliveriesOptions['ledger']

const nobody = -1

const resources = ['r1', 'r2']

const positionsOf = (keys: (typeof Approve.Type)['keys']) =>
  Match.value(keys).pipe(
    Match.when('both', () => [1, 2]),
    Match.when('first', () => [1]),
    Match.when('second', () => [2]),
    Match.exhaustive
  )

/** The review call's ledger entry. Its holder renews it every 10 s from `beatsFrom` (or never). */
type Fence =
  | { readonly state: 'none' }
  | { readonly state: 'held'; readonly expiresAt: number; readonly beatsFrom: number | null }
  | { readonly state: 'done'; readonly answer: PlanAnswer }

type Entry = 'none' | 'claimed' | 'applied' | 'failed'

type Review = {
  keys: ReadonlyArray<number>
  receipt: 'accepted' | 'started' | 'settled'
  answer: PlanAnswer | null
  fence: Fence
  /** The applied calls' ledger entries, in staged order. */
  entries: Array<Entry>
}

type DeliveryState = {
  readonly review: number
  phase: DeliveryPhase
  /** It started the receipt, so it applies the plan; the others only report on it. */
  applies: boolean
  /** What a redelivery could read first: the plan (with its claim, `saw`) and the selection. */
  readsPlan: boolean
  readsSelection: boolean
  saw: number
  /** When it reached the fence: its wait and its lease count from there. */
  since: number
  /** The staged call it is at. */
  position: number
  calls: Array<string>
  /** The result it is about to settle. */
  result: PlanAnswer | null
}

type State = {
  readonly ledger: Ledger
  now: number
  claimedBy: number
  effects: Array<string>
  /** The calls handed to the tool. */
  attempts: Array<string>
  reviews: Array<Review>
  deliveries: Array<DeliveryState>
  /** What the last command reached, for the coverage gate. */
  note: string
}

const maxReviews = 2

const maxDeliveries = 5

const refused = (reviewable: PlanAnswer['reviewable']): PlanAnswer => ({
  outcome: 'failed',
  state: 'refused',
  calls: [],
  positions: [],
  reviewable,
  ledgerUnavailable: false
})

const stopped = (op: PlanOp) => DeliveryPhase.Stopped({ op })

/** One command's work on a copy of the state (`structuredClone`), in the ADR's terms. */
const workOn = (state: State) => {
  const hasLedger = state.ledger !== 'none'

  /** Names what the command reached, for the coverage gate: the first cause wins. */
  const note = (reached: string) => {
    if (state.note === 'quiet') state.note = reached
  }

  const roleOf = (delivery: DeliveryState) => (delivery.applies ? 'apply' : 'redelivery')

  /** Where a delivery ended: before the receipt's claim it has no role yet. */
  const placeOf = (delivery: DeliveryState, op: PlanOp | undefined) =>
    op === 'receipt' ? op : `${op ?? 'waiting'}:${roleOf(delivery)}`

  const reviewOf = (delivery: DeliveryState): Review => {
    const review = state.reviews[delivery.review]

    if (review === undefined) throw new Error(`No review ${delivery.review}`)

    return review
  }

  /**
   * "Listing without an outcome": ledger entries give a call's status; a selected call without one
   * is `not_run` only when another review owns the plan, the fence proves it (`fenced`), or the
   * apply itself ended and the ledger records the tool (`ended`). Else it is `unknown`. A read that
   * failed makes it less precise, "never an empty listing": without the plan it names the selected
   * calls, without the selection every call.
   */
  const listing = (
    delivery: DeliveryState,
    basis: 'fenced' | 'ended' | 'uncertain',
    claimedBy: number,
    reads: { readonly plan: boolean; readonly selection: boolean; readonly calls: boolean }
  ): PlanAnswer => {
    const review = reviewOf(delivery)
    const ledgerReads = hasLedger && reads.calls

    const otherOwner = claimedBy !== nobody && claimedBy !== delivery.review

    const neverRuns =
      otherOwner ||
      basis === 'fenced' ||
      (basis === 'ended' && state.ledger === 'calls' && ledgerReads && reads.plan)

    const positions = [1, 2].filter(
      position => reads.plan || !reads.selection || review.keys.includes(position)
    )

    const calls = positions.map(position => {
      if (reads.selection && !review.keys.includes(position)) return 'skipped'

      const entry = ledgerReads ? (review.entries[position - 1] ?? 'none') : 'none'

      if (entry === 'claimed') return 'unknown'

      if (entry !== 'none') return entry

      return neverRuns ? 'not_run' : 'unknown'
    })

    const nothingRan = calls.every(call => call === 'not_run' || call === 'skipped')

    if (!reads.plan) note(`listing/plan-unread:${roleOf(delivery)}`)

    if (!reads.selection) note(`listing/selection-unread:${roleOf(delivery)}`)

    if (hasLedger && !reads.calls) note(`listing/calls-unread:${roleOf(delivery)}`)

    return {
      outcome: basis !== 'ended' && nothingRan ? 'failed' : 'unknown',
      state: 'interrupted',
      calls,
      positions,
      reviewable: otherOwner ? 'no' : 'unsaid',
      ledgerUnavailable: !ledgerReads
    }
  }

  /** A redelivery answers: "or the receipt's settlement, when recorded meanwhile". */
  const reply = (delivery: DeliveryState, answer: PlanAnswer, lost: LostRead) => {
    const settled = lost === 'receipt' ? null : reviewOf(delivery).answer

    delivery.phase = DeliveryPhase.Answered({ answer: settled ?? answer })
  }

  /** The apply's result, about to settle the receipt. */
  const toSettle = (delivery: DeliveryState, result: PlanAnswer) => {
    delivery.result = result
    delivery.phase = stopped('settle')
  }

  /**
   * An outage before this review claimed the plan: nothing was applied by it, and a new review can
   * apply the plan if a read finds it unclaimed, or, when that read fails too, if no other did.
   */
  const outage = (delivery: DeliveryState, lost: LostRead) => {
    const reviewable = lost === 'plan' ? 'maybe' : state.claimedBy === nobody ? 'yes' : 'no'

    note(`outage/${reviewable}`)

    toSettle(delivery, refused(reviewable))
  }

  const settleReceipt = (delivery: DeliveryState, answer: PlanAnswer) => {
    const review = reviewOf(delivery)

    review.receipt = 'settled'
    review.answer = answer
  }

  /** The fence's outcome is recorded once; when that fails, the entry stays claimed. */
  const recordFence = (
    delivery: DeliveryState,
    answer: PlanAnswer,
    records: typeof Records.Type
  ) => {
    const review = reviewOf(delivery)

    if (review.fence.state !== 'held') return

    // Over what led to it: that is reached without this failure too.
    if (records === 'fail') state.note = `record/fence-failed:${roleOf(delivery)}`

    review.fence =
      records === 'fail' ? { ...review.fence, beatsFrom: null } : { state: 'done', answer }
  }

  const claimFence = (delivery: DeliveryState, beats: boolean) => {
    reviewOf(delivery).fence = {
      state: 'held',
      expiresAt: delivery.since + planLedgerTiming.lease / 1_000,
      beatsFrom: beats ? state.now : null
    }
  }

  /** A redelivery found the receipt started: it never applies. */
  const look = (delivery: DeliveryState, lost: LostRead) => {
    delivery.readsPlan = lost !== 'plan'
    delivery.readsSelection = lost !== 'receipt'
    delivery.saw = delivery.readsPlan ? state.claimedBy : nobody
    delivery.since = state.now

    if (hasLedger) {
      delivery.phase = stopped('fence')

      return
    }

    // "Without a ledger there is no fence": nothing is proven but another review's claim.
    reply(delivery, listing(delivery, 'uncertain', delivery.saw, readsOf(delivery, lost)), lost)
  }

  const readsOf = (delivery: DeliveryState, lost: LostRead) => ({
    plan: delivery.readsPlan,
    selection: delivery.readsSelection,
    calls: lost !== 'calls'
  })

  /** Behind a fence that failed, whose lease ended (`expired`), or whose wait did (`timed-out`). */
  const uncertain = (
    delivery: DeliveryState,
    cause: 'failed' | 'expired' | 'timed-out',
    lost: LostRead
  ) => {
    note(`fence/${cause}:${roleOf(delivery)}`)

    const claimedBy = delivery.applies ? nobody : delivery.saw
    const answer = listing(delivery, 'uncertain', claimedBy, readsOf(delivery, lost))

    if (delivery.applies) toSettle(delivery, answer)
    else reply(delivery, answer, lost)
  }

  const replayed = (delivery: DeliveryState, answer: PlanAnswer, lost: LostRead) => {
    const proof = answer.state === 'interrupted' && answer.outcome === 'failed'

    note(`fence/${proof ? 'replayed-proof' : 'replayed'}:${roleOf(delivery)}`)

    if (delivery.applies) toSettle(delivery, answer)
    else reply(delivery, answer, lost)
  }

  /** The apply behind the fence ended with `result`. */
  const applied = (
    delivery: DeliveryState,
    result: PlanAnswer,
    records: typeof Records.Type = 'ok'
  ) => {
    recordFence(delivery, result, records)
    toSettle(delivery, result)
  }

  const start = (delivery: DeliveryState, lost: LostRead) => {
    const review = reviewOf(delivery)

    if (review.receipt === 'settled') {
      if (review.answer !== null) delivery.phase = DeliveryPhase.Answered({ answer: review.answer })
    } else if (review.receipt === 'started') look(delivery, lost)
    // "An outage fails closed as a model-visible `unavailable` `ToolError`": nothing is consumed.
    else if (lost === 'plan') delivery.phase = DeliveryPhase.Failed({ cause: 'unavailable' })
    else if (state.claimedBy !== nobody)
      delivery.phase = DeliveryPhase.Failed({
        cause: lost === 'receipt' ? 'execution' : 'validation'
      })
    else delivery.phase = stopped('receipt')
  }

  /** The external call answered `status`: the ledger records it, and the apply goes on or ends. */
  const callEnded = (
    delivery: DeliveryState,
    status: 'applied' | 'failed',
    records: typeof Records.Type
  ) => {
    const review = reviewOf(delivery)
    const position = delivery.position

    if (state.ledger === 'calls') {
      if (records === 'fail') note('record/call-failed')
      else review.entries[position - 1] = status
    }

    delivery.calls[position - 1] = status

    const next = review.keys.find(key => key > position)

    if (status === 'applied' && next !== undefined) {
      toCall(delivery, next)

      return
    }

    applied(
      delivery,
      {
        outcome: 'completed',
        state: 'applied',
        calls: [...delivery.calls],
        positions: [1, 2],
        reviewable: 'unsaid',
        ledgerUnavailable: false
      },
      records
    )
  }

  const callName = ({ review, position }: DeliveryState) =>
    `${review}/${position}:${resources[position - 1]}`

  const toCall = (delivery: DeliveryState, position: number) => {
    delivery.position = position
    delivery.phase = stopped('call')
    state.attempts.push(callName(delivery))

    if (state.ledger === 'calls') reviewOf(delivery).entries[position - 1] = 'claimed'
  }

  /** The operation `delivery` stopped at goes as `outcome` says. */
  const step = (
    delivery: DeliveryState,
    op: PlanOp,
    { outcome, records, lost }: Pick<typeof Step.Type, 'outcome' | 'records' | 'lost'>
  ) => {
    const review = reviewOf(delivery)
    const failed = outcome === 'fail' || outcome === 'ambiguous'
    const lands = outcome !== 'fail'

    Match.value(op).pipe(
      Match.when('receipt', () => {
        if (failed) {
          if (lands && review.receipt === 'accepted') {
            review.receipt = 'started'
            note('receipt/ambiguous')
          }

          delivery.phase = DeliveryPhase.Failed({ cause: 'execution' })
        } else if (review.receipt === 'accepted') {
          review.receipt = 'started'
          delivery.applies = true

          // The apply reads its receipt again first.
          if (lost === 'receipt') outage(delivery, lost)
          else delivery.phase = stopped('read')
        } else start(delivery, lost)
      }),
      Match.when('read', () => {
        if (failed) outage(delivery, lost)
        else if (state.claimedBy !== nobody && state.claimedBy !== delivery.review) {
          note('read/taken')
          toSettle(delivery, refused('no'))
        } else {
          delivery.since = state.now
          delivery.phase = stopped(hasLedger ? 'fence' : 'claim')
        }
      }),
      Match.when('fence', () => {
        const fence = review.fence

        if (failed) {
          if (lands && fence.state === 'none') claimFence(delivery, false)

          if (delivery.applies) outage(delivery, lost)
          else uncertain(delivery, 'failed', lost)
        } else if (fence.state === 'done') replayed(delivery, fence.answer, lost)
        else if (fence.state === 'held') {
          // Classified at the time the claim was sent. The wait counts from there too.
          if (fence.expiresAt <= delivery.since) uncertain(delivery, 'expired', lost)
          else if (state.now - delivery.since >= planLedgerTiming.maxWait / 1_000)
            uncertain(delivery, 'timed-out', lost)
          else delivery.phase = DeliveryPhase.Waiting()
        } else {
          claimFence(delivery, true)

          if (delivery.applies) delivery.phase = stopped('claim')
          else {
            // It holds the fence no apply passed. It reads the plan again, which makes up for a
            // first read that failed. Knowing the plan and the selection, with no call listed and
            // this review not the owner, nothing ran and nothing will.
            const proven = delivery.readsSelection && lost !== 'plan'

            delivery.readsPlan ||= lost !== 'plan'

            const answer = listing(
              delivery,
              proven && lost !== 'calls' ? 'fenced' : 'uncertain',
              lost === 'plan' ? delivery.saw : state.claimedBy,
              readsOf(delivery, lost)
            )

            recordFence(delivery, answer, records)
            note(answer.outcome === 'failed' ? 'fence/proven' : 'fence/unproven')
            reply(delivery, answer, lost)
          }
        }
      }),
      Match.when('claim', () => {
        const free = state.claimedBy === nobody

        if (free && lands) state.claimedBy = delivery.review

        // "An outage claiming the plan settles it `failed` noting the plan may now be locked."
        if (failed || !free) {
          note(failed ? `claim/${outcome}` : 'claim/taken')
          applied(delivery, refused(failed ? 'unsaid' : 'no'), records)

          return
        }

        const [first = 1] = review.keys

        delivery.calls = review.entries.map((_, index) =>
          review.keys.includes(index + 1) ? 'not_run' : 'skipped'
        )
        toCall(delivery, first)
      }),
      Match.when('call', () => {
        if (lands) state.effects.push(callName(delivery))

        if (outcome === 'ambiguous') note('call/answer-lost')

        if (outcome === 'held') delivery.phase = stopped('answer')
        else callEnded(delivery, failed ? 'failed' : 'applied', records)
      }),
      // A lost answer: "A `ToolError` from an applied call is reported `failed`".
      Match.when('answer', () => {
        if (failed) note('call/answer-lost')

        callEnded(delivery, failed ? 'failed' : 'applied', records)
      }),
      Match.when('settle', () => {
        if (failed) note(`settle/${outcome}`)

        // A settlement that failed before its effect seals the receipt with the apply's listing.
        const answer = lands
          ? delivery.result
          : listing(delivery, 'ended', lost === 'plan' ? nobody : state.claimedBy, {
              plan: lost !== 'plan',
              selection: lost !== 'receipt',
              calls: lost !== 'calls'
            })

        if (answer === null) return

        settleReceipt(delivery, answer)
        delivery.phase = DeliveryPhase.Answered({ answer })
      }),
      Match.exhaustive
    )
  }

  /** The delivery ends without an answer: nothing renews the fence it holds any more. */
  const end = (delivery: DeliveryState, op: PlanOp | undefined, how: (typeof End.Type)['how']) => {
    const review = reviewOf(delivery)

    // Only the apply past the fence holds it: the others hold it within one step.
    const holds = op === 'claim' || op === 'call' || op === 'answer'

    if (holds && review.fence.state === 'held') review.fence = { ...review.fence, beatsFrom: null }

    if (how === 'interrupt' && delivery.applies) {
      const landed = op === 'settle' ? delivery.result : null

      note(`sealed/${op ?? 'waiting'}`)
      settleReceipt(
        delivery,
        landed ??
          listing(delivery, 'ended', state.claimedBy, { plan: true, selection: true, calls: true })
      )
    } else note(`${how}/${placeOf(delivery, op)}`)

    delivery.phase = DeliveryPhase.Ended()
  }

  /**
   * Time passes second by second, until a settlement is in flight: the holder renews its lease, and
   * waiting deliveries poll.
   */
  const wait = (seconds: number) => {
    for (let passed = 0; passed < seconds; passed++) {
      if (state.deliveries.some(({ phase }) => isSettling(phase))) return

      state.now += 1

      const waiting = state.deliveries.filter(delivery =>
        DeliveryPhase.$is('Waiting')(delivery.phase)
      )

      // A wait's last poll comes half a second before its end.
      const last = (delivery: DeliveryState) =>
        delivery.since + planLedgerTiming.maxWait / 1_000 === state.now

      const poll = (delivery: DeliveryState) => {
        const fence = reviewOf(delivery).fence

        if (fence.state === 'done') replayed(delivery, fence.answer, 'none')
        else if (fence.state === 'held' && fence.expiresAt <= state.now)
          uncertain(delivery, 'expired', 'none')
        else if (last(delivery)) uncertain(delivery, 'timed-out', 'none')
      }

      waiting.filter(last).forEach(poll)

      for (const review of state.reviews) {
        const fence = review.fence

        if (fence.state !== 'held' || fence.beatsFrom === null) continue

        const beating = state.now - fence.beatsFrom

        if (beating % (planLedgerTiming.heartbeat / 1_000) === 0)
          review.fence = {
            ...fence,
            expiresAt: Math.max(fence.expiresAt, state.now + planLedgerTiming.lease / 1_000)
          }
      }

      waiting.filter(delivery => !last(delivery)).forEach(poll)
    }
  }

  return { start, step, end, wait }
}

const stoppedOp = (phase: DeliveryPhase) =>
  DeliveryPhase.$is('Stopped')(phase) ? phase.op : undefined

const isLive = (phase: DeliveryPhase) =>
  stoppedOp(phase) !== undefined || DeliveryPhase.$is('Waiting')(phase)

/** A settlement in flight ends within its own bound: time does not pass beside it here. */
const isSettling = (phase: DeliveryPhase) => stoppedOp(phase) === 'settle'

const stepOf = (before: State, command: PlanCommand) => {
  const state: State = { ...structuredClone(before), note: 'quiet' }
  const work = workOn(state)

  const response = Match.valueTags(command, {
    Approve: ({ keys }) => {
      if (state.reviews.length >= maxReviews) return respond('Full')

      // Admission validates the call: a claimed plan is refused.
      if (state.claimedBy !== nobody) return respond('Refused')

      state.reviews.push({
        keys: positionsOf(keys),
        receipt: 'accepted',
        answer: null,
        fence: { state: 'none' },
        entries: ['none', 'none']
      })

      return respond('Approved')
    },
    Deliver: ({ review, lost }) => {
      const picked = pickFrom([...state.reviews.keys()], review)

      if (picked === undefined || state.deliveries.length >= maxDeliveries)
        return respond('Nothing')

      const delivery: DeliveryState = {
        review: picked,
        phase: DeliveryPhase.Running(),
        applies: false,
        readsPlan: true,
        readsSelection: true,
        saw: nobody,
        since: state.now,
        position: 0,
        calls: [],
        result: null
      }

      state.deliveries.push(delivery)
      work.start(delivery, lost)

      return phaseResponse(delivery.phase)
    },
    Step: ({ delivery, ...going }) => {
      const picked = pickFrom(
        state.deliveries.filter(({ phase }) => stoppedOp(phase) !== undefined),
        delivery
      )

      const op = picked === undefined ? undefined : stoppedOp(picked.phase)

      if (picked === undefined || op === undefined) return respond('Nothing')

      work.step(picked, op, going)

      return phaseResponse(picked.phase)
    },
    End: ({ delivery, how }) => {
      const picked = pickFrom(
        state.deliveries.filter(({ phase }) => isLive(phase)),
        delivery
      )

      if (picked === undefined) return respond('Nothing')

      work.end(picked, stoppedOp(picked.phase), how)

      return respond(how)
    },
    // Neither changes the stored plan or its claim.
    Restage: ({ plan }) => respond(plan === 'same' ? 'Saved' : 'Conflict'),
    Wait: ({ seconds }) => {
      if (state.deliveries.some(({ phase }) => isSettling(phase))) return respond('Nothing')

      work.wait(seconds)

      return respond('Passed')
    }
  })

  return { state, response }
}

/** The TLA+ model's invariants, over everything each review was told. */
const brokenPromise = (state: State): string | undefined => {
  const attemptsOf = (review: number) =>
    state.attempts.filter(attempt => attempt.startsWith(`${review}/`))

  const applying = state.reviews.filter((_, review) => attemptsOf(review).length > 0)

  if (new Set(state.attempts).size !== state.attempts.length || applying.length > 1)
    return 'plan.applied-at-most-once'

  for (const [review, { keys, answer }] of state.reviews.entries()) {
    const attempts = attemptsOf(review)
    const nameOf = (position: number) => `${review}/${position}:r${position}`
    const approved = keys.map(nameOf)

    if (attempts.some(attempt => !approved.includes(attempt))) return 'plan.only-approved'

    const told = state.deliveries.flatMap(delivery =>
      delivery.review === review && DeliveryPhase.$is('Answered')(delivery.phase)
        ? [delivery.phase.answer]
        : []
    )

    for (const said of answer === null ? told : [...told, answer]) {
      const untrue = said.calls.some((status, index) => {
        const name = nameOf(said.positions[index] ?? 0)

        return status === 'applied'
          ? !state.effects.includes(name)
          : (status === 'not_run' || status === 'skipped') && attempts.includes(name)
      })

      if (untrue || (said.outcome === 'failed' && attempts.length > 0)) return 'plan.listing-true'

      if (said.state === 'interrupted' && !keys.every(key => said.positions.includes(key)))
        return 'plan.listing-complete'

      const leaves =
        said.reviewable !== 'unsaid' || (said.state === 'interrupted' && said.outcome === 'failed')

      if (leaves && state.claimedBy === review) return 'plan.leaves-the-plan'

      if (said.reviewable === 'no' && state.claimedBy === nobody) return 'plan.leaves-the-plan'
    }
  }

  return undefined
}

const planModel = (ledger: Ledger): Model<State, PlanCommand, PlanResponse, Observation> => ({
  initial: {
    ledger,
    now: 0,
    claimedBy: nobody,
    effects: [],
    attempts: [],
    reviews: [],
    deliveries: [],
    note: 'quiet'
  },
  step: stepOf,
  observe: state => ({
    effects: state.effects,
    attempts: state.attempts,
    claimedBy: state.claimedBy,
    receipts: state.reviews.map(({ receipt, answer }) => ({ status: receipt, answer })),
    deliveries: state.deliveries.map(({ phase }) => phase)
  }),
  invariant: brokenPromise,
  label: state => state.note
})

// ---------------------------------------------------------------------------------------------
// The driver: the real tools over the shared stores (`plan-deliveries.ts`)
// ---------------------------------------------------------------------------------------------

const planDriver = (
  ledger: Ledger
): DriverFactory<PlanCommand, PlanResponse, Observation, never, never> =>
  Effect.gen(function* () {
    const env = yield* makePlanDeliveries({ ledger })

    type Approved = Exclude<Effect.Success<ReturnType<typeof env.approve>>, undefined>

    const reviews: Array<Approved> = []

    const pickDelivery = (live: (phase: DeliveryPhase) => boolean, index: number) =>
      pickFrom<PlanDelivery>(
        env.deliveries.filter(delivery => live(delivery.phase())),
        index
      )

    return {
      send: command =>
        Match.valueTags(command, {
          Approve: ({ keys }) =>
            Effect.gen(function* () {
              if (reviews.length >= maxReviews) return respond('Full')

              const review = yield* env.approve(`${reviews.length}`, positionsOf(keys))

              if (review === undefined) return respond('Refused')

              reviews.push(review)

              return respond('Approved')
            }),
          Deliver: ({ review, lost }) =>
            Effect.gen(function* () {
              const picked = pickFrom(reviews, review)

              if (picked === undefined || env.deliveries.length >= maxDeliveries)
                return respond('Nothing')

              return phaseResponse((yield* env.deliver(picked, lost)).phase())
            }),
          Step: ({ delivery, outcome, records, lost }) =>
            Effect.gen(function* () {
              const picked = pickDelivery(phase => stoppedOp(phase) !== undefined, delivery)

              return picked === undefined
                ? respond('Nothing')
                : phaseResponse(yield* picked.step(outcome, records, lost))
            }),
          End: ({ delivery, how }) =>
            Effect.gen(function* () {
              const picked = pickDelivery(isLive, delivery)

              if (picked === undefined) return respond('Nothing')

              yield* how === 'crash' ? picked.crash : picked.interrupt

              return respond(how)
            }),
          Restage: ({ plan }) =>
            env.put(plan === 'same' ? reviewedPlan : planOf(['r1', 'r3'])).pipe(
              Effect.exit,
              Effect.map(exit => respond(Exit.isSuccess(exit) ? 'Saved' : 'Conflict'))
            ),
          Wait: ({ seconds }) =>
            env.deliveries.some(delivery => isSettling(delivery.phase()))
              ? Effect.succeed(respond('Nothing'))
              : Effect.gen(function* () {
                  for (let passed = 0; passed < seconds; passed++) {
                    if (env.deliveries.some(delivery => isSettling(delivery.phase()))) break

                    yield* env.advance(1_000)
                  }

                  return respond('Passed')
                })
        }),
      read: Effect.gen(function* () {
        const claimedBy = yield* env.claimedBy

        const receipts = yield* Effect.forEach(reviews, review =>
          Effect.gen(function* () {
            const receipt = env.receiptOf(review)

            if (receipt === undefined) return yield* Effect.die('a review has no receipt')

            return {
              status: receipt.status,
              answer: receipt.result === undefined ? null : yield* planAnswer(receipt.result)
            }
          })
        )

        return {
          effects: [...env.effects],
          attempts: [...env.attempts],
          claimedBy: reviews.findIndex(({ ref }) => ref.submissionId === claimedBy),
          receipts,
          deliveries: env.deliveries.map(delivery => delivery.phase())
        }
      })
    }
  })

// ---------------------------------------------------------------------------------------------
// Generation and the suite
// ---------------------------------------------------------------------------------------------

const Draw = Schema.Struct({
  kind: pick,
  target: pick,
  fault: pick,
  keys: Approve.fields.keys,
  how: End.fields.how,
  outcome: Outcome,
  records: Records,
  lost: Lost,
  plan: Restage.fields.plan,
  seconds: Wait.fields.seconds
})

type Draw = typeof Draw.Type

/** Of five steps three succeed and one holds an answer back; the fifth takes the drawn outcome. */
const outcomes: ReadonlyArray<typeof Outcome.Type> = ['ok', 'ok', 'ok', 'held']

/**
 * Weighted toward steps that succeed, so applies get past the fence and the claim. Small draws are
 * the most likely ones: they step without a fault.
 */
const weights: ReadonlyArray<readonly [number, (draw: Draw) => PlanCommand]> = [
  [
    62,
    draw =>
      Step.make({
        delivery: draw.target,
        outcome: outcomes[draw.fault % 5] ?? draw.outcome,
        records: draw.fault % 7 === 6 ? draw.records : 'ok',
        lost: draw.fault % 4 === 3 ? draw.lost : 'none'
      })
  ],
  [
    12,
    draw =>
      Deliver.make({
        review: draw.target,
        lost: draw.fault % 4 === 3 ? draw.lost : 'none'
      })
  ],
  [10, draw => Wait.make({ seconds: draw.seconds })],
  [10, draw => End.make({ delivery: draw.target, how: draw.how })],
  [4, draw => Approve.make({ keys: draw.keys })],
  [4, draw => Restage.make({ plan: draw.plan })]
]

const totalWeight = weights.reduce((total, [weight]) => total + weight, 0)

const commandOf = (draw: Draw): PlanCommand => {
  let rest = draw.kind % totalWeight

  for (const [weight, make] of weights) {
    if (rest < weight) return make(draw)

    rest -= weight
  }

  return Restage.make({ plan: draw.plan })
}

/** How a run starts: one review, one redelivered at once, or two approved together. */
const Opening = Schema.Literals(['one', 'redelivered', 'two'])

const openingOf = (opening: typeof Opening.Type, keys: Draw['keys']): ReadonlyArray<PlanCommand> =>
  Match.value(opening).pipe(
    Match.when('one', () => [Approve.make({ keys }), Deliver.make({ review: 0, lost: 'none' })]),
    Match.when('redelivered', () => [
      Approve.make({ keys }),
      Deliver.make({ review: 0, lost: 'none' }),
      Deliver.make({ review: 0, lost: 'none' })
    ]),
    Match.when('two', () => [
      Approve.make({ keys: 'both' }),
      Approve.make({ keys }),
      Deliver.make({ review: 0, lost: 'none' }),
      Deliver.make({ review: 1, lost: 'none' })
    ]),
    Match.exhaustive
  )

const commands = Arbitrary.all({
  opening: Arbitrary.schema(Opening),
  keys: Arbitrary.schema(Approve.fields.keys),
  rest: Arbitrary.array(Arbitrary.map(Arbitrary.schema(Draw), commandOf), {
    minLength: 14,
    maxLength: 40
  })
}).pipe(Arbitrary.map(({ opening, keys, rest }) => [...openingOf(opening, keys), ...rest]))

const planRuns = Math.max(500, propertyRuns)

type Suite = {
  readonly ledger: Ledger
  readonly name: string
  readonly responses: ReadonlyArray<string>
  readonly states: ReadonlyArray<string>
}

/** On every host: each failure by its cause, and each place where an apply can end. */
const states = [
  'receipt/ambiguous',
  'claim/ambiguous',
  'claim/taken',
  'read/taken',
  'call/answer-lost',
  'settle/fail',
  'settle/ambiguous',
  // The refusal's read finds the plan unclaimed, owned by another review, or fails.
  'outage/yes',
  'outage/no',
  'outage/maybe',
  'crash/claim:apply',
  'crash/call:apply',
  'crash/answer:apply',
  'crash/settle:apply',
  'sealed/claim',
  'sealed/call',
  'sealed/answer',
  'sealed/settle',
  'listing/plan-unread:redelivery',
  'listing/selection-unread:redelivery'
]

/** With a ledger: each way through the fence, by who takes it. */
const fenceStates = [
  'fence/proven',
  'fence/failed:redelivery',
  'fence/replayed:redelivery',
  // An apply that arrives after a redelivery proved that nothing ran.
  'fence/replayed-proof:apply',
  'fence/expired:apply',
  'fence/expired:redelivery',
  'fence/timed-out:redelivery',
  'record/fence-failed:apply',
  'record/fence-failed:redelivery',
  'listing/calls-unread:redelivery',
  'crash/waiting:redelivery'
]

const fenceResponses = [
  'Step->Waiting',
  // The fence proves nothing ran, and lists what it cannot prove.
  'Step->interrupted:failed',
  'Step->interrupted:unknown'
]

const suites: ReadonlyArray<Suite> = [
  {
    ledger: 'calls',
    name: 'with a tool ledger',
    responses: fenceResponses,
    states: [...fenceStates, 'record/call-failed']
  },
  {
    // The policy that also tells a call it is not told about from one that writes.
    ledger: 'untold-only',
    name: 'with a ledger whose policy leaves the staged tool out',
    responses: fenceResponses,
    states: fenceStates
  },
  {
    ledger: 'none',
    name: 'without a ledger',
    responses: ['Deliver->interrupted:unknown'],
    states: []
  }
]

describe('applying a staged plan (model-based testing)', () => {
  for (const [index, suite] of suites.entries()) {
    it.effect(
      `applies it at most once and lists it truthfully ${suite.name}`,
      () =>
        Effect.gen(function* () {
          const coverage = makeCoverage()

          for (const seed of propertySeeds(5 + index)) {
            yield* checkModel(planModel(suite.ledger), planDriver(suite.ledger), commands, {
              runs: planRuns,
              seed,
              coverage
            })
          }

          yield* assertCoverage(coverage, {
            commands: ['Approve', 'Deliver', 'Step', 'End', 'Restage', 'Wait'],
            responses: [
              'Approve->Refused',
              'Deliver->Failed:validation',
              'Deliver->Failed:unavailable',
              'Deliver->applied:completed',
              'Restage->Saved',
              'Restage->Conflict',
              'Step->Failed:execution',
              'Step->Stopped:answer',
              'Step->applied:completed',
              'Step->refused:failed',
              ...suite.responses
            ],
            states: [...states, ...suite.states]
          })
        }),
      propertyTimeout(planRuns)
    )
  }
})
