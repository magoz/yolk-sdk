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
  type PlanAnswer,
  type PlanDeliveriesOptions,
  type PlanDelivery,
  type PlanOp
} from '../tools/plan-deliveries.ts'
import { propertyRuns, propertyTimeout } from './property-options'

/*
 * A model-based test of applying a staged plan (ADR 0005; `src/tools/plan-runtime.ts` through
 * `resolveTools` and the plan review tool). A person approves a plan of two calls in up to two
 * reviews, and they are delivered up to five times in all: deliveries stop before each port
 * operation (`test/tools/plan-deliveries.ts`), so the commands choose how they interleave, which
 * operation fails before or after its effect, and where a delivery crashes or is interrupted.
 *
 * The model is the ADR's, not the code's: the steps of "Apply", the fence's cases ("Apply fence"),
 * what a listing may conclude ("Listing without an outcome"), and what an outage settles ("Storage
 * outages are never verdicts"), with the states of `src/tools/formal/StagedPlan.tla`. The TLA+
 * model checks every order at small bounds and assumes the code follows its steps; this test
 * checks that it does. The order of the port operations is part of the promise here (the fence
 * before the plan's claim, the claim before any call), so the model follows it.
 *
 * The invariants are the TLA+ model's, checked on the model's states, which the code must match:
 * - `plan.applied-at-most-once`: no call's effect lands twice, and no two reviews both apply it.
 * - `plan.only-approved`: only calls the review selected run, with the reviewed arguments.
 * - `plan.listing-true`: a call listed `not_run` or `skipped`, or of a review that failed, never
 *   ran for that review, nor does later; one listed `applied` did.
 * - `plan.still-reviewable`: a review that says the plan can be reviewed again never claims it.
 *
 * Left out: a plan or ledger read that fails (the TLA+ model has them), a settlement that hangs
 * until its own 5 s bound (time does not pass while one is in flight), prechecks, `beforeCall`,
 * `onFailure: 'continue'`, and calls that pause for input (`test/tools/plan.test.ts`).
 */

// ---------------------------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------------------------

const pick = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1_000 }))

/** A person approves the plan in a new review (two at most), selecting these calls. */
const Approve = Schema.TaggedStruct('Approve', {
  keys: Schema.Literals(['both', 'first', 'second'])
})

/** The platform delivers a review's step: the first time, or again. */
const Deliver = Schema.TaggedStruct('Deliver', { review: pick })

/** How an operation goes: `held` lands an external call's effect and keeps its answer back. */
const Outcome = Schema.Literals(['ok', 'fail', 'ambiguous', 'held'])

const Records = Schema.Literals(['ok', 'fail', 'ambiguous'])

/** A stopped delivery's operation happens, and what the ledger records meanwhile may fail. */
const Step = Schema.TaggedStruct('Step', { delivery: pick, outcome: Outcome, records: Records })

/** A delivery's process dies, or its step is interrupted. */
const End = Schema.TaggedStruct('End', {
  delivery: pick,
  how: Schema.Literals(['crash', 'interrupt'])
})

/** The script that staged the plan runs again and stages another one under the same id. */
const Restage = Schema.TaggedStruct('Restage', {})

/** Time passes: one poll, or longer than a lease. */
const Wait = Schema.TaggedStruct('Wait', { seconds: Schema.Literals([1, 31]) })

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
  /** The plan's claim when a redelivery first read it. */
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
  reviews: Array<Review>
  deliveries: Array<DeliveryState>
  /** What the last command reached, for the coverage gate. */
  note: string
}

const maxReviews = 2

const maxDeliveries = 5

const refused = (reviewable: boolean): PlanAnswer => ({
  outcome: 'failed',
  state: 'refused',
  calls: [],
  reviewable
})

const stopped = (op: PlanOp) => DeliveryPhase.Stopped({ op })

/** One command's work on a copy of the state (`structuredClone`), in the ADR's terms. */
const workOn = (state: State) => {
  const hasLedger = state.ledger !== 'none'

  const reviewOf = (delivery: DeliveryState): Review => {
    const review = state.reviews[delivery.review]

    if (review === undefined) throw new Error(`No review ${delivery.review}`)

    return review
  }

  /**
   * "Listing without an outcome": ledger entries give a call's status; a selected call without one
   * is `not_run` only when another review owns the plan, the fence proves it (`fenced`), or the
   * apply itself ended and the ledger records the tool (`ended`). Else it is `unknown`.
   */
  const listing = (
    delivery: DeliveryState,
    basis: 'fenced' | 'ended' | 'uncertain',
    claimedBy: number
  ): PlanAnswer => {
    const review = reviewOf(delivery)

    const neverRuns =
      (claimedBy !== nobody && claimedBy !== delivery.review) ||
      basis === 'fenced' ||
      (basis === 'ended' && state.ledger === 'calls')

    const calls = review.entries.map((entry, index) => {
      if (!review.keys.includes(index + 1)) return 'skipped'

      if (entry === 'claimed') return 'unknown'

      if (entry !== 'none') return entry

      return neverRuns ? 'not_run' : 'unknown'
    })

    const nothingRan = calls.every(call => call === 'not_run' || call === 'skipped')

    return {
      outcome: basis !== 'ended' && nothingRan ? 'failed' : 'unknown',
      state: 'interrupted',
      calls,
      reviewable: false
    }
  }

  /** A redelivery answers: "or the receipt's settlement, when recorded meanwhile". */
  const reply = (delivery: DeliveryState, answer: PlanAnswer) => {
    delivery.phase = DeliveryPhase.Answered({ answer: reviewOf(delivery).answer ?? answer })
  }

  /** The apply's result, about to settle the receipt. */
  const toSettle = (delivery: DeliveryState, result: PlanAnswer) => {
    delivery.result = result
    delivery.phase = stopped('settle')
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
  const look = (delivery: DeliveryState) => {
    delivery.saw = state.claimedBy
    delivery.since = state.now

    if (hasLedger) {
      delivery.phase = stopped('fence')

      return
    }

    // "Without a ledger there is no fence": nothing is proven but another review's claim.
    reply(delivery, listing(delivery, 'uncertain', state.claimedBy))
  }

  const uncertain = (delivery: DeliveryState) => {
    state.note = 'fence/listed'

    if (delivery.applies) toSettle(delivery, listing(delivery, 'uncertain', nobody))
    else reply(delivery, listing(delivery, 'uncertain', delivery.saw))
  }

  const replayed = (delivery: DeliveryState, answer: PlanAnswer) => {
    state.note = 'fence/replayed'

    if (delivery.applies) toSettle(delivery, answer)
    else reply(delivery, answer)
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

  const start = (delivery: DeliveryState) => {
    const review = reviewOf(delivery)

    if (review.receipt === 'settled') {
      if (review.answer !== null) delivery.phase = DeliveryPhase.Answered({ answer: review.answer })
    } else if (review.receipt === 'started') look(delivery)
    else if (state.claimedBy !== nobody)
      delivery.phase = DeliveryPhase.Failed({ cause: 'validation' })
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

    if (state.ledger === 'calls' && records !== 'fail') review.entries[position - 1] = status

    delivery.calls[position - 1] = status

    const next = review.keys.find(key => key > position)

    if (status === 'applied' && next !== undefined) {
      toCall(delivery, next)

      return
    }

    applied(
      delivery,
      { outcome: 'completed', state: 'applied', calls: [...delivery.calls], reviewable: false },
      records
    )
  }

  const toCall = (delivery: DeliveryState, position: number) => {
    delivery.position = position
    delivery.phase = stopped('call')

    if (state.ledger === 'calls') reviewOf(delivery).entries[position - 1] = 'claimed'
  }

  /** The operation `delivery` stopped at goes as `outcome` says. */
  const step = (
    delivery: DeliveryState,
    op: PlanOp,
    outcome: typeof Outcome.Type,
    records: typeof Records.Type
  ) => {
    const review = reviewOf(delivery)
    const failed = outcome === 'fail' || outcome === 'ambiguous'
    const lands = outcome !== 'fail'

    Match.value(op).pipe(
      Match.when('receipt', () => {
        if (failed) {
          if (lands && review.receipt === 'accepted') review.receipt = 'started'

          delivery.phase = DeliveryPhase.Failed({ cause: 'execution' })
        } else if (review.receipt === 'accepted') {
          review.receipt = 'started'
          delivery.applies = true
          delivery.phase = stopped('read')
        } else start(delivery)
      }),
      // "An outage reading the receipt or plan […] settles it `failed` with nothing applied and
      // tells the model the plan is unchanged and can be reviewed again."
      Match.when('read', () => {
        if (failed) toSettle(delivery, refused(true))
        else {
          delivery.since = state.now
          delivery.phase = stopped(hasLedger ? 'fence' : 'claim')
        }
      }),
      Match.when('fence', () => {
        const fence = review.fence

        if (failed) {
          if (lands && fence.state === 'none') claimFence(delivery, false)

          if (delivery.applies) toSettle(delivery, refused(true))
          else uncertain(delivery)
        } else if (fence.state === 'done') replayed(delivery, fence.answer)
        else if (fence.state === 'held') {
          // Classified at the time the claim was sent. The wait counts from there too.
          if (fence.expiresAt <= delivery.since) uncertain(delivery)
          else if (state.now - delivery.since >= planLedgerTiming.maxWait / 1_000)
            uncertain(delivery)
          else delivery.phase = DeliveryPhase.Waiting()
        } else {
          claimFence(delivery, true)

          if (delivery.applies) delivery.phase = stopped('claim')
          else {
            // It holds the fence no apply passed: nothing ran, and nothing will.
            state.note = 'fence/proven'

            const answer = listing(delivery, 'fenced', state.claimedBy)

            recordFence(delivery, answer, records)
            reply(delivery, answer)
          }
        }
      }),
      Match.when('claim', () => {
        const free = state.claimedBy === nobody

        if (free && lands) state.claimedBy = delivery.review

        // "An outage claiming the plan settles it `failed` noting the plan may now be locked."
        if (failed || !free) {
          if (!failed) state.note = 'claim/taken'

          applied(delivery, refused(false), records)

          return
        }

        const [first = 1] = review.keys

        delivery.calls = review.entries.map((_, index) =>
          review.keys.includes(index + 1) ? 'not_run' : 'skipped'
        )
        toCall(delivery, first)
      }),
      Match.when('call', () => {
        if (lands)
          state.effects.push(
            `${delivery.review}/${delivery.position}:${resources[delivery.position - 1]}`
          )

        if (outcome === 'held') delivery.phase = stopped('answer')
        else callEnded(delivery, failed ? 'failed' : 'applied', records)
      }),
      // A lost answer: "A `ToolError` from an applied call is reported `failed`".
      Match.when('answer', () => callEnded(delivery, failed ? 'failed' : 'applied', records)),
      Match.when('settle', () => {
        // A settlement that failed before its effect seals the receipt with the apply's listing.
        const answer = lands ? delivery.result : listing(delivery, 'ended', state.claimedBy)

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

      settleReceipt(delivery, landed ?? listing(delivery, 'ended', state.claimedBy))
      state.note = 'sealed'
    } else state.note = `crashed/${op ?? 'waiting'}`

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

        if (fence.state === 'done') replayed(delivery, fence.answer)
        else if (last(delivery) || (fence.state === 'held' && fence.expiresAt <= state.now))
          uncertain(delivery)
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
    Deliver: ({ review }) => {
      const picked = pickFrom([...state.reviews.keys()], review)

      if (picked === undefined || state.deliveries.length >= maxDeliveries)
        return respond('Nothing')

      const delivery: DeliveryState = {
        review: picked,
        phase: DeliveryPhase.Running(),
        applies: false,
        saw: nobody,
        since: state.now,
        position: 0,
        calls: [],
        result: null
      }

      state.deliveries.push(delivery)
      work.start(delivery)

      return phaseResponse(delivery.phase)
    },
    Step: ({ delivery, outcome, records }) => {
      const picked = pickFrom(
        state.deliveries.filter(({ phase }) => stoppedOp(phase) !== undefined),
        delivery
      )

      const op = picked === undefined ? undefined : stoppedOp(picked.phase)

      if (picked === undefined || op === undefined) return respond('Nothing')

      work.step(picked, op, outcome, records)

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
    Restage: () => respond('Conflict'),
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
  const effectsOf = (review: number) =>
    state.effects.filter(effect => effect.startsWith(`${review}/`))

  const applying = state.reviews.filter((_, review) => effectsOf(review).length > 0)

  if (new Set(state.effects).size !== state.effects.length || applying.length > 1)
    return 'plan.applied-at-most-once'

  for (const [review, { keys, answer }] of state.reviews.entries()) {
    const effects = effectsOf(review)
    const ran = (position: number) => effects.includes(`${review}/${position}:r${position}`)

    if (effects.length !== keys.filter(ran).length) return 'plan.only-approved'

    const told = state.deliveries.flatMap(delivery =>
      delivery.review === review && DeliveryPhase.$is('Answered')(delivery.phase)
        ? [delivery.phase.answer]
        : []
    )

    for (const said of answer === null ? told : [...told, answer]) {
      const untrue = said.calls.some((status, index) =>
        status === 'applied'
          ? !ran(index + 1)
          : (status === 'not_run' || status === 'skipped') && ran(index + 1)
      )

      if (untrue || (said.outcome === 'failed' && effects.length > 0)) return 'plan.listing-true'

      const reviewable =
        said.reviewable || (said.state === 'interrupted' && said.outcome === 'failed')

      if (reviewable && state.claimedBy === review) return 'plan.still-reviewable'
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
    reviews: [],
    deliveries: [],
    note: 'quiet'
  },
  step: stepOf,
  observe: state => ({
    effects: state.effects,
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
          Deliver: ({ review }) =>
            Effect.gen(function* () {
              const picked = pickFrom(reviews, review)

              if (picked === undefined || env.deliveries.length >= maxDeliveries)
                return respond('Nothing')

              return phaseResponse((yield* env.deliver(picked)).phase())
            }),
          Step: ({ delivery, outcome, records }) =>
            Effect.gen(function* () {
              const picked = pickDelivery(phase => stoppedOp(phase) !== undefined, delivery)

              return picked === undefined
                ? respond('Nothing')
                : phaseResponse(yield* picked.step(outcome, records))
            }),
          End: ({ delivery, how }) =>
            Effect.gen(function* () {
              const picked = pickDelivery(isLive, delivery)

              if (picked === undefined) return respond('Nothing')

              yield* how === 'crash' ? picked.crash : picked.interrupt

              return respond(how)
            }),
          Restage: () =>
            env.put(planOf(['r1', 'r3'])).pipe(
              Effect.exit,
              Effect.map(exit => respond(Exit.isSuccess(exit) ? 'Overwritten' : 'Conflict'))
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
        records: draw.fault % 7 === 6 ? draw.records : 'ok'
      })
  ],
  [12, draw => Deliver.make({ review: draw.target })],
  [10, draw => Wait.make({ seconds: draw.seconds })],
  [10, draw => End.make({ delivery: draw.target, how: draw.how })],
  [4, draw => Approve.make({ keys: draw.keys })],
  [2, () => Restage.make({})]
]

const totalWeight = weights.reduce((total, [weight]) => total + weight, 0)

const commandOf = (draw: Draw): PlanCommand => {
  let rest = draw.kind % totalWeight

  for (const [weight, make] of weights) {
    if (rest < weight) return make(draw)

    rest -= weight
  }

  return Restage.make({})
}

/** How a run starts: one review, one redelivered at once, or two approved together. */
const Opening = Schema.Literals(['one', 'redelivered', 'two'])

const openingOf = (opening: typeof Opening.Type, keys: Draw['keys']): ReadonlyArray<PlanCommand> =>
  Match.value(opening).pipe(
    Match.when('one', () => [Approve.make({ keys }), Deliver.make({ review: 0 })]),
    Match.when('redelivered', () => [
      Approve.make({ keys }),
      Deliver.make({ review: 0 }),
      Deliver.make({ review: 0 })
    ]),
    Match.when('two', () => [
      Approve.make({ keys: 'both' }),
      Approve.make({ keys }),
      Deliver.make({ review: 0 }),
      Deliver.make({ review: 1 })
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

const planRuns = Math.max(300, propertyRuns)

type Suite = {
  readonly ledger: Ledger
  readonly name: string
  readonly responses: ReadonlyArray<string>
  readonly states: ReadonlyArray<string>
}

const fenceResponses = [
  'Step->Waiting',
  // The fence proves nothing ran, and lists what it cannot prove.
  'Step->interrupted:failed',
  'Step->interrupted:unknown'
]

const fenceStates = ['fence/proven', 'fence/replayed', 'fence/listed', 'crashed/waiting']

const suites: ReadonlyArray<Suite> = [
  {
    ledger: 'calls',
    name: 'with a tool ledger',
    responses: fenceResponses,
    states: fenceStates
  },
  {
    ledger: 'fence-only',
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
              'Deliver->applied:completed',
              'Step->Failed:execution',
              'Step->Stopped:answer',
              'Step->applied:completed',
              'Step->refused:failed',
              ...suite.responses
            ],
            states: [
              'claim/taken',
              'crashed/claim',
              'crashed/call',
              'crashed/answer',
              'crashed/settle',
              'sealed',
              ...suite.states
            ]
          })
        }),
      propertyTimeout(planRuns)
    )
  }
})
