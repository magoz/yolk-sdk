import {
  Cause,
  Data,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Option,
  Predicate,
  Result,
  Scope
} from 'effect'
import * as Schema from 'effect/Schema'
import { TestClock } from 'effect/testing'
import { ToolError } from '@yolk-sdk/agent/loop'
import {
  contentText,
  InteractionBusinessOutcome,
  InteractionClaim,
  InteractionHostError,
  InteractionRequest,
  InteractionResponse,
  interactionRequestId,
  ToolApprovalPolicy,
  ToolCall,
  ToolResult,
  type InteractionHost,
  type InteractionRef
} from '@yolk-sdk/agent/protocol'
import { faultyCall, makeFaults, type Fault } from '@yolk-sdk/model-testing/faults'
import {
  makeInMemoryToolLedgerStore,
  makeInMemoryToolPlanStore,
  makePlanReviewTool,
  makeTool,
  resolveTools,
  StagedCall,
  stagedCallDigest,
  ToolLedgerClaim,
  ToolLedgerError,
  ToolPlan,
  toolPlanDigest,
  ToolPlanOutcome,
  ToolPlanStoreError,
  type ToolLedgerOptions,
  type ToolLedgerStore,
  type ToolModule,
  type ToolPlanStore
} from '../../src/tools/index.ts'
import { makeFakeInteractionHost } from './interaction-host.ts'

/*
 * Deliveries of a staged plan's reviews, one port operation at a time, for the replays of the TLA+
 * model (`plan-model.test.ts`) and the model-based suite (`property/plan-apply.property.test.ts`).
 * Each delivery is a process of its own: it resolves the real tools over the shared stores, and
 * stops at the operations of `PlanOp`, until `step` lets that one happen, fail before its effect,
 * or fail after it. What runs between two stops is not interleaved with other deliveries: the
 * first receipt read, the validation's plan reads, the reads behind a listing or a refusal, a
 * call's own ledger claim, and every `complete`, heartbeat and later poll of the ledger. The reads
 * and the `complete`s among them can be made to fail (`LostRead`, `records`). The stores are the
 * package's memory implementations; the interaction host is the tests' reference host.
 */

/**
 * Where a delivery stops, in the order of an apply: starting the receipt, reading the plan, the
 * apply fence, the plan's claim, each external call (and its `answer`, when it is held back), and
 * settling the receipt. A redelivery that found the receipt started stops only at the fence.
 */
export type PlanOp = 'receipt' | 'read' | 'fence' | 'claim' | 'call' | 'answer' | 'settle'

/** What a delivery told the model. */
export type PlanAnswer = {
  readonly outcome: InteractionBusinessOutcome
  readonly state: ToolPlanOutcome['state'] | 'undescribed'
  /** Each listed call's status, in staged order. */
  readonly calls: ReadonlyArray<string>
  /** The staged keys of `calls`, as positions in the plan. */
  readonly positions: ReadonlyArray<number>
  /**
   * Whether it says a new review can still apply the plan: a read found it unclaimed (`yes`), only
   * this review is known not to have claimed it (`maybe`), or a review has claimed it (`no`).
   */
  readonly reviewable: 'yes' | 'maybe' | 'no' | 'unsaid'
  readonly ledgerUnavailable: boolean
}

/**
 * Where a delivery is: `Running` (never between two commands), `Stopped` before an operation,
 * `Waiting` behind the fence another delivery holds (it polls the ledger), `Answered`, `Failed`
 * with a `ToolError` (it dispatched nothing), or `Ended` (crashed or interrupted).
 */
export type DeliveryPhase = Data.TaggedEnum<{
  Running: Record<never, never>
  Stopped: { readonly op: PlanOp }
  Waiting: Record<never, never>
  Answered: { readonly answer: PlanAnswer }
  Failed: { readonly cause: ToolError['cause'] }
  Ended: Record<never, never>
}>

export const DeliveryPhase = Data.taggedEnum<DeliveryPhase>()

const isStopped = DeliveryPhase.$is('Stopped')

/** How the operation a delivery stopped at goes: `held` lands an external call's effect only. */
export type StepOutcome = 'ok' | Fault | 'held'

/**
 * The reads that fail while a delivery runs to its next stop: of the plan, of the receipt (after
 * the first one, which starts the delivery), of `both`, or of the ledger's calls.
 */
export type LostRead = 'none' | 'plan' | 'receipt' | 'both' | 'calls'

/**
 * Port contracts a replay breaks on purpose, to show the model's counterexample on the code. Each
 * is a guard of `StagedPlan.tla` the host's side keeps.
 */
export type BrokenPort =
  /** `InteractionHost.claim` starts a receipt for every delivery. */
  | 'receiptClaim'
  /** `ToolPlanStore.claim` answers `claimed` to every submission. */
  | 'planClaim'
  /** `ToolPlanStore.put` overwrites the stored plan, keeping its claim. */
  | 'putCompares'
  /** `ToolPlanStore.put` writes the plan again, losing its claim. */
  | 'putKeepsClaim'
  /** The fence's ledger entry is claimed by every delivery. */
  | 'fence'
  /** The fence's entry is handed over once its lease ended. */
  | 'noTakeover'
  /** An applied call whose recorded outcome is a failure is claimed again. */
  | 'failedKept'
  /** Each delivery resolves with a ledger scope of its own. */
  | 'oneScope'

export type PlanDeliveriesOptions = {
  /**
   * A ledger that records the applied calls (`calls`), one whose policy leaves every tool out
   * (`fence-only`), or none. The policy of `untold-only` leaves the calls out too, but ledgers one
   * whose `readCall` is absent (`ToolLedgerPolicyInput`): whoever asks it without that field gets
   * another answer than the dispatch did.
   */
  readonly ledger: 'calls' | 'fence-only' | 'untold-only' | 'none'
  readonly broken?: ReadonlyArray<BrokenPort>
}

/**
 * The ledger's timing in these tests, in milliseconds. A lease ends half a second off the whole
 * seconds polls and heartbeats fall on, so none of them ties with it.
 */
export const planLedgerTiming = { lease: 30_500, heartbeat: 10_000, poll: 1_000, maxWait: 60_000 }

const Link = Schema.Struct({ resource: Schema.String })

const planId = 'script_1'

export const planOf = (resources: readonly [string, ...Array<string>]) => {
  const staged = (resource: string, index: number) =>
    StagedCall.make({
      key: `${planId}/s${index + 1}`,
      toolName: 'link',
      params: { resource },
      argsDigest: stagedCallDigest({ resource })
    })

  const [first, ...rest] = resources
  const head = staged(first, 0)
  const tail = rest.map((resource, index) => staged(resource, index + 1))

  return ToolPlan.make({
    id: planId,
    scope: 'conversation',
    digest: toolPlanDigest([head, ...tail]),
    calls: [head, ...tail]
  })
}

/** The plan the person reviews: two staged calls. */
export const reviewedPlan = planOf(['r1', 'r2'])

export const reviewCall = (id: string) =>
  ToolCall.make({
    id,
    name: 'review_plan',
    params: { planId: reviewedPlan.id, planDigest: reviewedPlan.digest }
  })

const AnswerContent = Schema.Struct({
  outcome: InteractionBusinessOutcome,
  result: Schema.optional(ToolPlanOutcome)
})

const reviewableIn = (text: string): PlanAnswer['reviewable'] =>
  text.includes('It can still be applied')
    ? 'yes'
    : text.includes('a new one can still apply it')
      ? 'maybe'
      : /already claimed (by a review|this plan)|Another review claimed the plan/.test(text)
        ? 'no'
        : 'unsaid'

const textOf = (result: ToolResult) =>
  Predicate.isString(result.content) ? result.content : contentText(result.content)

/** Reads a review result as the model sees it. */
export const planAnswer = (result: ToolResult): Effect.Effect<PlanAnswer> =>
  Schema.decodeUnknownEffect(AnswerContent)(result.structuredContent).pipe(
    Effect.orDie,
    Effect.map(({ outcome, result: described }) => {
      return {
        outcome,
        state: described?.state ?? 'undescribed',
        calls: described?.calls.map(call => call.status) ?? [],
        positions: described?.calls.map(call => Number(call.key.replace(`${planId}/s`, ''))) ?? [],
        reviewable: reviewableIn(textOf(result)),
        ledgerUnavailable: described?.ledgerUnavailable === true
      }
    })
  )

/** The phase a delivery's `execute` ended in: a defect or an interruption has no `ToolError`. */
const endedPhase = (exit: Exit.Exit<ToolResult, ToolError>): Effect.Effect<DeliveryPhase> =>
  Exit.isSuccess(exit)
    ? planAnswer(exit.value).pipe(Effect.map(answer => DeliveryPhase.Answered({ answer })))
    : Effect.succeed(
        Option.match(Cause.findErrorOption(exit.cause), {
          onNone: () => DeliveryPhase.Ended(),
          onSome: error => DeliveryPhase.Failed({ cause: error.cause })
        })
      )

type Gate = { readonly op: PlanOp; readonly release: Deferred.Deferred<'ok' | Fault> }

/** One delivery of an approved review. */
export type PlanDelivery = {
  readonly phase: () => DeliveryPhase
  /** The text it answered with. */
  readonly text: () => string | undefined
  /**
   * Lets the operation it stopped at go as `outcome` says, and runs it to its next stop. While it
   * runs, the ledger's `complete`s go as `records` says (every retry alike), and the reads of
   * `lost` fail.
   */
  readonly step: (
    outcome?: StepOutcome,
    records?: 'ok' | Fault,
    lost?: LostRead
  ) => Effect.Effect<DeliveryPhase>
  /** The process dies: none of its operations take effect any more. */
  readonly crash: Effect.Effect<void>
  /**
   * The step is interrupted in a live process, which seals the receipt it started. An interruption
   * does not cut a settlement in flight (`registry.ts` waits for it, at most 5 s): it lands.
   */
  readonly interrupt: Effect.Effect<void>
  /** Its heartbeats stop reaching the store while it stays alive (a stalled process). */
  readonly stall: () => void
}

/** Lets every fiber run until it blocks. */
const settle = Effect.forEach(Array.from({ length: 50 }), () => Effect.yieldNow, { discard: true })

export const makePlanDeliveries = (options: PlanDeliveriesOptions) =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope
    const broken = new Set(options.broken ?? [])
    const fake = makeFakeInteractionHost()
    let plans = makeInMemoryToolPlanStore({ scope: 'conversation' })
    const ledger = makeInMemoryToolLedgerStore({ scope: 'run' })
    const tokens = new Map<string, string>()
    const effects: Array<string> = []
    const attempts: Array<string> = []
    const deliveries: Array<PlanDelivery> = []
    const claims: Array<string> = []
    let overwritten: ToolPlan | undefined

    yield* plans.put(reviewedPlan).pipe(Effect.orDie)

    const hostDown = () => new InteractionHostError({ cause: 'storage', message: 'host is down' })

    const plansDown = () => new ToolPlanStoreError({ cause: 'storage', message: 'plans are down' })

    const ledgerDown = () => new ToolLedgerError({ message: 'ledger is down' })

    const callLost = () =>
      new ToolError({ tool: 'link', cause: 'timeout', message: 'no answer from the CMS' })

    const get: ToolPlanStore['get'] = id =>
      plans
        .get(id)
        .pipe(
          Effect.map(stored =>
            stored === undefined || overwritten === undefined
              ? stored
              : { ...stored, plan: overwritten }
          )
        )

    /** A script delivered again saves its plan: `put`, as the staging builder's `finish` does. */
    const put = (plan: ToolPlan) =>
      Effect.suspend(() => {
        if (broken.has('putCompares')) {
          overwritten = plan

          return Effect.void
        }

        if (broken.has('putKeepsClaim'))
          plans = makeInMemoryToolPlanStore({ scope: 'conversation' })

        return plans.put(plan)
      })

    /** Resolves the tools with `host`, `store` and `ledgerStore`, as one process does. */
    const resolve = (ports: {
      readonly host: InteractionHost
      readonly plans: ToolPlanStore
      readonly ledger: ToolLedgerStore
      readonly call: (effect: Effect.Effect<void>) => Effect.Effect<void, ToolError>
    }) => {
      const link = makeTool<undefined, typeof Link>({
        name: 'link',
        description: 'Link a resource',
        parameters: Link,
        access: 'write',
        approval: ToolApprovalPolicy.make({ mode: 'manual' }),
        staging: {},
        execute: ({ call, params }) =>
          Effect.suspend(() => {
            const name = `${call.id}:${params.resource}`

            attempts.push(name)

            return ports.call(Effect.sync(() => void effects.push(name)))
          }).pipe(
            Effect.as(
              ToolResult.make({ toolCallId: call.id, content: `linked ${params.resource}` })
            )
          )
      })

      const modules: ReadonlyArray<ToolModule<undefined>> = [
        { id: 'cms', tools: [link, makePlanReviewTool()] }
      ]

      const ledgerOptions: ToolLedgerOptions = {
        store: ports.ledger,
        leaseMs: planLedgerTiming.lease,
        heartbeatIntervalMs: planLedgerTiming.heartbeat,
        pollIntervalMs: planLedgerTiming.poll,
        maxWaitMs: planLedgerTiming.maxWait,
        isLedgered: input =>
          options.ledger === 'calls' ||
          (options.ledger === 'untold-only' && input.readCall === undefined)
      }

      const base = { interactionHost: ports.host, plans: { store: ports.plans } }

      return resolveTools(
        modules,
        undefined,
        options.ledger === 'none' ? base : { ...base, ledger: ledgerOptions }
      ).pipe(Effect.orDie)
    }

    const admission = yield* resolve({
      host: fake.host,
      plans: { ...plans, get },
      ledger,
      call: effect => effect
    })

    /** A person approves `keys` (staged positions) in a review; `undefined` when refused. */
    const approve = (id: string, keys: ReadonlyArray<number>) =>
      Effect.gen(function* () {
        const call = reviewCall(id)
        const interaction = admission.interactions.review_plan
        const descriptor = interaction?.def.interaction

        if (interaction === undefined || descriptor === undefined)
          return yield* Effect.die('the plan review tool did not resolve')

        const requestId = interactionRequestId(call)

        fake.addPending(
          InteractionRequest.make({
            requestId,
            toolCallId: call.id,
            call,
            interaction: descriptor
          })
        )

        const accepted = yield* fake
          .accept(
            InteractionResponse.make({
              requestId,
              toolCallId: call.id,
              outcome: 'submitted',
              source: 'user',
              actionId: 'apply',
              data: { selectedKeys: keys.map(position => `${planId}/s${position}`) }
            }),
            interaction
          )
          .pipe(Effect.result)

        return Result.isSuccess(accepted) ? { call, ref: accepted.success } : undefined
      })

    const deliver = (
      review: { readonly call: ToolCall; readonly ref: InteractionRef },
      lostAtFirst: LostRead = 'none'
    ) =>
      Effect.gen(function* () {
        const faults = makeFaults()
        let phase: DeliveryPhase = DeliveryPhase.Running()
        let text: string | undefined
        let gate: Gate | undefined
        let records: 'ok' | Fault = 'ok'
        let lost = lostAtFirst
        let held = false
        let delivered = false
        let started = false
        let read = false
        let fenced = false
        let settled = false
        // `free`: an interrupted delivery seals without stopping. `dead`: nothing takes effect.
        let free = false
        let dead = false
        let stalled = false

        /** Stops before `op`; then it happens, or fails before or after its effect. */
        const at = <A, E>(op: PlanOp, effect: Effect.Effect<A, E>, failure: () => E) =>
          Effect.gen(function* () {
            if (dead) return yield* Effect.fail(failure())

            if (free) return yield* effect

            const release = yield* Deferred.make<'ok' | Fault>()

            gate = { op, release }
            phase = DeliveryPhase.Stopped({ op })

            const outcome = yield* Deferred.await(release)

            if (outcome !== 'ok') faults.arm(outcome)

            return yield* faultyCall(faults, effect, failure)
          })

        /** An operation the delivery does not stop at. */
        const alive = <A, E>(effect: Effect.Effect<A, E>, failure: () => E) =>
          Effect.suspend(() => (dead ? Effect.fail(failure()) : effect))

        const claimReceipt = (ref: InteractionRef) =>
          fake.host.claim(ref).pipe(
            Effect.map(claim => {
              if (Predicate.isTagged(claim, 'Owned')) {
                tokens.set(ref.slot, claim.token)

                return claim
              }

              const token = tokens.get(ref.slot)

              return broken.has('receiptClaim') &&
                claim.receipt.status === 'started' &&
                token !== undefined
                ? InteractionClaim.Owned({ token, receipt: claim.receipt })
                : claim
            }),
            Effect.tap(claim =>
              Effect.sync(() => {
                started = Predicate.isTagged(claim, 'Owned')
              })
            )
          )

        const store: ToolLedgerStore = broken.has('oneScope')
          ? makeInMemoryToolLedgerStore({ scope: 'run' })
          : ledger

        const claimCall = (claim: ToolLedgerClaim) =>
          broken.has('failedKept') &&
          Predicate.isTagged(claim, 'Completed') &&
          Predicate.isTagged(claim.outcome, 'Failed')
            ? ToolLedgerClaim.Fresh({ entry: claim.entry })
            : claim

        const claimFence: ToolLedgerStore['claim'] = request =>
          store
            .claim(request)
            .pipe(
              Effect.map(claim =>
                (broken.has('fence') && !Predicate.isTagged(claim, 'Fresh')) ||
                (broken.has('noTakeover') && Predicate.isTagged(claim, 'Abandoned'))
                  ? ToolLedgerClaim.Fresh({ entry: claim.entry })
                  : claim
              )
            )

        const toolSet = yield* resolve({
          host: {
            read: slot =>
              alive(
                Effect.suspend(() => {
                  const fails = delivered && (lost === 'receipt' || lost === 'both')

                  delivered = true

                  if (!fails) return fake.host.read(slot)

                  // An apply that cannot read its receipt never gets to the stop at the plan.
                  read = started

                  return Effect.fail(hostDown())
                }),
                hostDown
              ),
            claim: ref => at('receipt', claimReceipt(ref), hostDown),
            settle: (token, outcome) => {
              // Only the first settlement stops: after a fault the code seals the receipt.
              const effect = fake.host.settle(token, outcome)

              if (settled) return alive(effect, hostDown)

              settled = true

              return at('settle', effect, hostDown)
            }
          },
          plans: {
            scope: 'conversation',
            put,
            get: id => {
              // The apply's own read is the first one after it started the receipt.
              if (!started || read)
                return alive(
                  Effect.suspend(() =>
                    lost === 'plan' || lost === 'both' ? Effect.fail(plansDown()) : get(id)
                  ),
                  plansDown
                )

              read = true

              return at('read', get(id), plansDown)
            },
            claim: input =>
              at(
                'claim',
                Effect.suspend(() => plans.claim(input)).pipe(
                  Effect.map(claim => (broken.has('planClaim') ? 'claimed' : claim)),
                  Effect.tap(claim => Effect.sync(() => void claims.push(claim)))
                ),
                plansDown
              )
          },
          ledger: {
            ...store,
            claim: request => {
              // Applied calls are `<review call>/<n>`; the fence is the review call.
              if (request.key.includes('/'))
                return alive(store.claim(request).pipe(Effect.map(claimCall)), ledgerDown)

              const claim = claimFence(request).pipe(
                Effect.tap(claimed =>
                  Effect.sync(() => {
                    phase = Predicate.isTagged(claimed, 'InFlight')
                      ? DeliveryPhase.Waiting()
                      : DeliveryPhase.Running()
                  })
                )
              )

              if (fenced) return alive(claim, ledgerDown)

              fenced = true

              return at('fence', claim, ledgerDown)
            },
            heartbeat: input =>
              stalled ? Effect.fail(ledgerDown()) : alive(store.heartbeat(input), ledgerDown),
            complete: input =>
              alive(
                Effect.suspend(() => {
                  if (records !== 'ok') faults.arm(records)

                  return faultyCall(faults, store.complete(input), ledgerDown)
                }),
                ledgerDown
              ),
            list: parentKey =>
              alive(
                Effect.suspend(() =>
                  lost === 'calls' ? Effect.fail(ledgerDown()) : store.list(parentKey)
                ),
                ledgerDown
              )
          },
          call: effect =>
            Effect.gen(function* () {
              yield* at('call', effect, callLost)

              if (!held) return

              held = false
              yield* at('answer', Effect.void, callLost)
            })
        })

        const fiber = yield* toolSet.execute(review.call, { interaction: review.ref }).pipe(
          Effect.tap(result =>
            Effect.sync(() => {
              text = textOf(result)
            })
          ),
          Effect.exit,
          Effect.flatMap(endedPhase),
          Effect.tap(ended =>
            Effect.sync(() => {
              phase = ended
            })
          ),
          Effect.forkIn(scope)
        )

        yield* settle
        lost = 'none'

        /** Ends the delivery; the operation it stopped at goes as `pending` says, if it is a wait
         * the interruption does not cut.
         */
        const end = (pending: 'ok' | Fault) =>
          Effect.gen(function* () {
            if (gate?.op === 'settle') yield* Deferred.succeed(gate.release, pending)

            gate = undefined
            yield* Fiber.interrupt(fiber)

            phase = DeliveryPhase.Ended()
          })

        const delivery: PlanDelivery = {
          phase: () => phase,
          text: () => text,
          step: (outcome = 'ok', recorded = 'ok', unread = 'none') =>
            Effect.gen(function* () {
              const stopped = gate

              if (stopped === undefined || !isStopped(phase)) return phase

              gate = undefined
              phase = DeliveryPhase.Running()
              records = recorded
              lost = unread
              held = outcome === 'held' && stopped.op === 'call'

              yield* Deferred.succeed(stopped.release, outcome === 'held' ? 'ok' : outcome)
              yield* settle

              records = 'ok'
              lost = 'none'

              return phase
            }),
          crash: Effect.suspend(() => {
            dead = true

            return end('fail')
          }),
          interrupt: Effect.suspend(() => {
            free = true

            return end('ok')
          }),
          stall: () => {
            stalled = true
          }
        }

        deliveries.push(delivery)

        // A run that ends beside a stopped delivery kills it: its settlement would wait forever.
        yield* Scope.addFinalizer(scope, delivery.crash)

        return delivery
      })

    return {
      approve,
      deliver,
      put,
      /** The host's retention removes the plan. */
      expire: Effect.sync(() => {
        plans = makeInMemoryToolPlanStore({ scope: 'conversation' })
      }),
      deliveries,
      /** The effects that landed, in order: `<review call>/<staged position>:<resource>`. */
      effects,
      /** The calls handed to the tool, in order, whether or not their effect landed. */
      attempts,
      /** What each plan claim answered. */
      claims,
      /** The submission that claimed the plan. */
      claimedBy: Effect.suspend(() => plans.get(planId)).pipe(
        Effect.orDie,
        Effect.map(stored => stored?.claimedBy)
      ),
      receiptOf: (review: { readonly call: ToolCall }) =>
        fake.receiptFor(interactionRequestId(review.call)),
      /** Time passes; waiting deliveries poll. */
      advance: (millis: number) => TestClock.adjust(millis).pipe(Effect.andThen(settle))
    }
  })

export type PlanDeliveries = Effect.Success<ReturnType<typeof makePlanDeliveries>>
