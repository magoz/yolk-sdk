import { Predicate } from 'effect'
import { beforeEach, describe, expect, it } from 'vitest'
import { resumeHook, start } from '../src/cloudflare/api.ts'
import { workflowEntry, workflowStep } from '../src/cloudflare/directives.ts'
import { HookNotFoundError } from '../src/cloudflare/errors.ts'
import { stepGuardIntervalMs } from '../src/cloudflare/execution.ts'
import { serialize } from '../src/cloudflare/serialization.ts'
import { createHook, sleep } from '../src/cloudflare/workflow.ts'
import { makeFakeWorkflowRuns, makeGate } from './cloudflare-fakes.ts'

/*
 * Replays of the counterexamples of the hook-claim models (`src/cloudflare/formal/HookClaims.tla`
 * and `RunObject.tla`, `patterns/FORMAL_VERIFICATION.md`). Each failing configuration removes one
 * guard and everystate prints the shortest trace breaking a promise
 * (`pnpm exec everystate -json -config <cfg> <spec>`); each test drives the real `WorkflowRun`
 * objects (the package's fakes, over SQLite) through the same actions, with every guard in place,
 * and shows the promise holding. Comments name the trace's actions (`Apply`, `IndexRead`,
 * `HeldAnswer`, `IndexDecide`, `Reply`, ...). A gate on an RPC holds the code at the trace's
 * interleaving. Each test fails on the code with its configuration's guard removed.
 */

const waitFor = async (condition: () => Promise<boolean> | boolean, timeoutMs = 1000) => {
  for (let tries = 0; tries < timeoutMs / 5; tries++) {
    if (await condition()) return

    await new Promise(resolve => setTimeout(resolve, 5))
  }

  throw new Error('condition not met')
}

/** What a workflow body sees of a refused hook. */
const refusalOf = (error: unknown) => ({
  name: Predicate.hasProperty(error, 'name') ? error.name : undefined,
  conflictingRunId: Predicate.hasProperty(error, 'conflictingRunId')
    ? error.conflictingRunId
    : undefined
})

describe('the hook-claim model’s counterexamples, replayed on the code', () => {
  let runs = makeFakeWorkflowRuns()

  beforeEach(() => {
    runs = makeFakeWorkflowRuns()
    runs.install()
  })

  const holderOf = (token: string) => runs.namespace.getByName(`hook:${token}`).hookRun()

  it('HookClaimsNoChain: the returner claims again while the index awaits its answer', async () => {
    const token = 'model-no-chain'
    const gate = makeGate()
    let gated = ''

    // The index's question to the returner (`HeldAnswer`) is answered, then held at the gate.
    runs.installWith((name, stub) =>
      name === gated
        ? {
            ...stub,
            hookHeld: async held => {
              const answer = await stub.hookHeld(held)

              await gate.wait()

              return answer
            }
          }
        : stub
    )

    let reclaim: () => void = () => undefined

    const reclaimed = new Promise<void>(resolve => {
      reclaim = resolve
    })

    async function returning() {
      const first = createHook({ token })

      await sleep(10)
      first.dispose()
      await sleep(10)
      await reclaimed

      using second = createHook({ token })

      try {
        return { answer: await second }
      } catch (error) {
        return refusalOf(error)
      }
    }

    async function arriving() {
      using hook = createHook({ token })

      return { answer: await hook }
    }

    workflowEntry(returning, 'model#returning')
    workflowEntry(arriving, 'model#arriving')

    // `Step`, `Apply`, `IndexRead`, `Reply`, `Step` (dispose), `Release`: the returner takes the
    // token, disposes its hook, and the release frees its row.
    const returner = await start(returning)
    const returnerObject = runs.namespace.getByName(returner.runId)

    await waitFor(async () => (await holderOf(token)) === returner.runId)
    await waitFor(async () => !(await returnerObject.hookHeld(token)))
    gated = returner.runId

    // `Apply`, `IndexRead`, `HeldAnswer`: the arriver claims; the index asks the returner, which
    // answers that it holds nothing.
    const arriver = await start(arriving)

    await waitFor(() => gate.reached)

    // `Step`, `Apply`: the returner creates its second hook and claims. Without the chain the index
    // would grant it now (`IndexRead`, `Reply`) and then the arriver too (`IndexDecide`, `Reply`).
    // With it, the claim waits its turn.
    reclaim()
    await waitFor(() => returnerObject.hookHeld(token))
    expect(await holderOf(token)).toBe(returner.runId)

    gate.open()

    // One holder: the arriver, granted first; the returner's second hook is refused.
    expect(await returner.returnValue).toEqual({
      name: 'HookConflictError',
      conflictingRunId: arriver.runId
    })
    expect(await holderOf(token)).toBe(arriver.runId)
    await resumeHook(token, 'arrived')
    expect(await arriver.returnValue).toEqual({ answer: 'arrived' })
  })

  it('HookClaimsNoHeldCheck: a second run claims a token a live hook holds', async () => {
    const token = 'model-no-held-check'

    async function holding() {
      const hook = createHook({ token })

      return await hook
    }

    async function taking() {
      using hook = createHook({ token })

      try {
        return { answer: await hook }
      } catch (error) {
        return refusalOf(error)
      }
    }

    workflowEntry(holding, 'model#holding')
    workflowEntry(taking, 'model#taking')

    // `Step`, `Apply`, `IndexRead`, `Reply`: the holder takes the token.
    const holder = await start(holding)

    await waitFor(async () => (await holderOf(token)) === holder.runId)

    // `Step`, `Apply`, `IndexRead`: the taker claims. Without `hookHeld` the index would grant it
    // beside the holder; it asks the holder, which holds the token, and refuses.
    const taker = await start(taking)

    expect(await taker.returnValue).toEqual({
      name: 'HookConflictError',
      conflictingRunId: holder.runId
    })
    expect(await holderOf(token)).toBe(holder.runId)
    await resumeHook(token, 'kept')
    expect(await holder.returnValue).toBe('kept')
  })

  it('HookClaimsNoClaiming: the index asks a run whose grant has not reached it yet', async () => {
    const token = 'model-no-claiming'
    const gate = makeGate()
    let first = ''

    // The index grants the first run (`IndexRead`), and its answer is held on the way back (until
    // its `Reply`).
    runs.installWith((name, stub) =>
      name === `hook:${token}`
        ? {
            ...stub,
            hookClaim: async (claimed, runId) => {
              const claim = await stub.hookClaim(claimed, runId)

              if (runId === first) await gate.wait()

              return claim
            }
          }
        : stub
    )

    async function granted() {
      using hook = createHook({ token })

      return await hook
    }

    async function asking() {
      using hook = createHook({ token })

      try {
        return { answer: await hook }
      } catch (error) {
        return refusalOf(error)
      }
    }

    workflowEntry(granted, 'model#granted')
    workflowEntry(asking, 'model#asking')

    const run = await start(granted)

    first = run.runId
    await waitFor(() => gate.reached)
    expect(await holderOf(token)).toBe(run.runId)

    // `Apply`, `IndexRead`, `HeldAnswer`: the other run claims; the index asks the first run, which
    // has no row yet. Answering from the row alone, it would say no and the token would go to both
    // (`Reply`, `IndexDecide`, `Reply`). Its claim counts.
    const other = await start(asking)

    expect(await other.returnValue).toEqual({
      name: 'HookConflictError',
      conflictingRunId: run.runId
    })

    gate.open()
    await waitFor(() =>
      resumeHook(token, 'first').then(
        () => true,
        () => false
      )
    )
    expect(await run.returnValue).toBe('first')
  })

  it('HookClaimsRowFirst: a payload reaches a hook whose claim is undecided', async () => {
    const token = 'model-row-first'
    const gate = makeGate()
    let claims = 0

    // The index holds the run's second claim (its `Apply`) until the gate opens.
    runs.installWith((name, stub) =>
      name === `hook:${token}`
        ? {
            ...stub,
            hookClaim: async (claimed, runId) => {
              claims += 1

              if (claims === 2) await gate.wait()

              return stub.hookClaim(claimed, runId)
            }
          }
        : stub
    )

    async function rerouting() {
      const first = createHook({ token })

      await sleep(10)
      first.dispose()

      using second = createHook({ token })

      return await second
    }

    workflowEntry(rerouting, 'model#rerouting')

    // `Step`, `Apply`, `IndexRead`: the first hook takes the token. `Route`: a client's
    // `resumeHook` reads the index: this run.
    const run = await start(rerouting)

    await waitFor(async () => (await holderOf(token)) === run.runId)

    const routed = await holderOf(token)

    // `Reply`, `Step` (dispose), `Step`, `Release`, `Apply`: the first hook is disposed and
    // released; the second hook's claim is undecided.
    await waitFor(() => gate.reached)

    // `Deliver`: the client's call reaches the run. Writing the row before the grant would journal
    // this payload for the undecided hook; the run holds nothing, so it refuses the payload.
    expect(routed).toBe(run.runId)
    expect(await runs.namespace.getByName(run.runId).resumeHook(token, serialize('early'))).toBe(
      false
    )
    await expect(resumeHook(token, 'early')).rejects.toSatisfy(HookNotFoundError.is)

    // Once granted, the hook takes payloads (callers retry `HookNotFoundError` meanwhile).
    gate.open()
    await waitFor(() =>
      resumeHook(token, 'granted').then(
        () => true,
        () => false
      )
    )
    expect(await run.returnValue).toBe('granted')
  })

  it('HookClaimsReclaim: a refused hook replays as refused after its run restarted', async () => {
    const token = 'model-reclaim'

    async function holdingThenDisposing() {
      const hook = createHook({ token })

      await sleep(40)
      hook.dispose()

      return await createHook({ token: 'model-reclaim-after' })
    }

    async function refusedThenTaking() {
      const refusal = await createHook({ token }).then(() => undefined, refusalOf)

      await sleep(80)

      using next = createHook({ token })

      return { refusal, next: await next }
    }

    workflowEntry(holdingThenDisposing, 'model#holding-then-disposing')
    workflowEntry(refusedThenTaking, 'model#refused-then-taking')

    // Up to the arriver's first `Reply`: the holder takes the token; the other run's first hook is
    // refused (journaled: the holder).
    const holder = await start(holdingThenDisposing)

    await waitFor(async () => (await holderOf(token)) === holder.runId)

    const refused = await start(refusedThenTaking)

    // `Apply`, `IndexRead`, `Step` (dispose), `HeldAnswer`, `IndexDecide`, `Reply`: the holder
    // disposes its hook; the other run's second hook takes the token.
    await waitFor(async () => (await holderOf(token)) === refused.runId, 2000)

    // `Restart`, `Replay`, `Apply`: the run's object restarts and replays. Claiming the refused
    // hook again would meet the run's own second hook (a refusal by another run); its journal entry
    // replays instead.
    await runs.settleBackground()
    runs.evict(refused.runId)
    await resumeHook(token, 'next')

    expect(await refused.returnValue).toEqual({
      refusal: { name: 'HookConflictError', conflictingRunId: holder.runId },
      next: 'next'
    })
    await resumeHook('model-reclaim-after', 'done')
    expect(await holder.returnValue).toBe('done')
  })

  it('HookClaimsEndHolds: a claim decided after the holder ended takes the token', async () => {
    const token = 'model-end-holds'
    const gate = makeGate()
    let waiting = ''

    // The claiming run's call reaches the index (`IndexRead`) only once the gate opens.
    runs.installWith((name, stub) =>
      name === `hook:${token}`
        ? {
            ...stub,
            hookClaim: async (claimed, runId) => {
              if (runId === waiting) await gate.wait()

              return stub.hookClaim(claimed, runId)
            }
          }
        : stub
    )

    async function answered() {
      // Never disposed: the token is freed when the run ends.
      const hook = createHook({ token })

      return await hook
    }

    async function claiming() {
      using hook = createHook({ token })

      return await hook
    }

    workflowEntry(answered, 'model#answered')
    workflowEntry(claiming, 'model#claiming')

    // `IndexRead`, `Route`, `Reply`, `Deliver`: the holder takes the token and its payload.
    const holder = await start(answered)

    await waitFor(async () => (await holderOf(token)) === holder.runId)

    // The other run's claim is on its way to the index.
    const claimer = await start(claiming)

    waiting = claimer.runId
    await runs.settleBackground()

    await resumeHook(token, 'first')
    // `Step` (end): the holder ends.
    expect(await holder.returnValue).toBe('first')

    // `IndexRead`, `HeldAnswer`, `IndexDecide`, `Reply`: the index asks the holder, which has
    // ended: if it still answered that it holds the token, the claim would be refused and the token
    // never taken again. It is granted.
    gate.open()
    await waitFor(async () => (await holderOf(token)) === claimer.runId)
    await resumeHook(token, 'second')
    expect(await claimer.returnValue).toBe('second')
  })

  it('RunObjectSplitStart: three concurrent startNew calls on one run id', async () => {
    let bodies = 0

    async function once(value: number) {
      bodies += 1

      return value
    }

    workflowEntry(once, 'model#once')

    const stub = runs.namespace.getByName('wrun_model_start')

    const input = (args: ReadonlyArray<number>) => ({
      runId: 'wrun_model_start',
      workflowId: 'model#once',
      args: serialize(args)
    })

    // `StartRead`, `StartRead`, `StartCreate`, `StartCreate`: with an await between its read and
    // its create, the second call would read no run and fail on the insert. One turn each: the run
    // is created once, every caller answered.
    const answers = await Promise.all([
      stub.startNew(input([1])),
      stub.startNew(input([1])),
      stub.startNew(input([2]))
    ])

    expect(answers).toEqual(['created', 'alreadyStarted', 'taken'])
    expect(await stub.settled()).toMatchObject({ status: 'completed' })
    expect(bodies).toBe(1)
  })

  // `RunObjectAlarmUnchained.cfg`'s counterexample (`AlarmRead`, `AlarmRead`, `AlarmSet`,
  // `AlarmSet`), the code before #469: `armAlarm` read the alarm, awaited, then set it, so two
  // wake-ups asked in one turn both read no alarm, the later one was set last, and the step's 30 s
  // guard was lost under an hour's sleep. Each call now reads the alarm the one before set.
  it('#469: a step guard and a sleep asked in one turn keep the guard', async () => {
    let release: () => void = () => undefined

    const held = new Promise<void>(resolve => {
      release = resolve
    })

    async function slow() {
      return workflowStep(slow, 'model#slow', async () => {
        await held

        return 1
      })
    }

    async function guarded() {
      await Promise.all([slow(), sleep('1h')])

      return 'done'
    }

    workflowEntry(guarded, 'model#guarded')

    const startedAt = Date.now()
    const run = await start(guarded)

    await waitFor(() => runs.alarmOf(run.runId) !== null)
    await runs.settleBackground()

    const alarm = runs.alarmOf(run.runId) ?? Number.POSITIVE_INFINITY

    release()

    // The guard's wake-up, not the sleep's an hour out.
    expect(alarm - startedAt).toBeLessThanOrEqual(stepGuardIntervalMs + 1000)
  })

  // The same race in the alarm handler (`alarm`): it re-arms the step guard (`wake` -> `wakeAt`,
  // through `waitUntil`) and then the earliest pending sleep in one turn. The wake-ups are
  // `RunObject.tla`'s `Wakes`, whatever calls `armAlarm`.
  it('#469: the alarm handler re-arms the step guard, not the pending sleep', async () => {
    let release: () => void = () => undefined

    const held = new Promise<void>(resolve => {
      release = resolve
    })

    async function slowStep() {
      return workflowStep(slowStep, 'model#slow-step', async () => {
        await held

        return 1
      })
    }

    async function sleeping() {
      await Promise.all([slowStep(), sleep('1h')])

      return 'done'
    }

    workflowEntry(sleeping, 'model#sleeping')

    const run = await start(sleeping)

    await waitFor(() => runs.alarmOf(run.runId) !== null)
    await runs.settleBackground()

    // The guard fires while the step still runs: the handler arms the next guard and the sleep.
    const firedAt = Date.now()

    await runs.fireAlarm(run.runId)
    await runs.settleBackground()

    const alarm = runs.alarmOf(run.runId) ?? Number.POSITIVE_INFINITY

    release()

    expect(alarm - firedAt).toBeLessThanOrEqual(stepGuardIntervalMs + 1000)
  })

  // The alarm handler awaits its re-arms, so a failed one fails the handler and Cloudflare retries
  // it ("retried automatically when the `alarm()` handler throws", the Durable Objects alarms
  // docs) instead of the run going without a guard.
  it('#469: a re-arm that fails rejects the alarm handler', async () => {
    let release: () => void = () => undefined

    const held = new Promise<void>(resolve => {
      release = resolve
    })

    async function stuckStep() {
      return workflowStep(stuckStep, 'model#stuck-step', async () => {
        await held

        return 1
      })
    }

    async function guardedStep() {
      return await stuckStep()
    }

    workflowEntry(guardedStep, 'model#guarded-step')

    const run = await start(guardedStep)

    await waitFor(() => runs.alarmOf(run.runId) !== null)
    await runs.settleBackground()

    runs.failAlarms(run.runId, true)

    await expect(runs.fireAlarm(run.runId)).rejects.toThrow('setAlarm failed')

    runs.failAlarms(run.runId, false)
    release()
    expect(await run.returnValue).toBe(1)
  })
})
