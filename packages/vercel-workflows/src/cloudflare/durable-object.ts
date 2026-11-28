import { DurableObject } from 'cloudflare:workers'
import { WorkflowExecution, type ExecutionHost, type HookClaim } from './execution.ts'
import {
  runNamespace,
  type RunOutcome,
  type StartNewOutcome,
  type StartRunInput
} from './namespace.ts'
import { prepareWorkflow } from './registry.ts'
import { makeHookIndex, makeSqliteRunStore } from './sqlite-store.ts'
import type { RunStore } from './store.ts'

type Reader = {
  readonly controller: ReadableStreamDefaultController<Uint8Array>
}

/**
 * How long a hook index waits for the run it names to say whether it holds the token. Past it the
 * claim fails without a decision (the claiming run retries), so a hung run holds up its token's
 * claims for this long at most, and the token is never granted on a missing answer.
 */
const hookHeldTimeoutMs = 10_000

const answerWithin = async <A>(answer: Promise<A>, ms: number, message: string): Promise<A> => {
  let timer: ReturnType<typeof setTimeout> | undefined

  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms)
  })

  try {
    return await Promise.race([answer, timeout])
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The Durable Object class behind the `WORKFLOW_RUNS` binding (SQLite-backed). One workflow run
 * per instance (named by its run id), or one hook index per instance (named `hook:<token>`). The
 * run executes in this object (`./execution.ts`); its stream lives here too, so readers follow it
 * live. Export it from the Worker entry and declare it as a SQLite class in the Worker's
 * migrations.
 */
export class WorkflowRun extends DurableObject {
  private storeInstance: RunStore | undefined
  private executionInstance: WorkflowExecution | undefined
  private readonly readers = new Set<Reader>()
  private readonly settledWaiters = new Set<() => void>()
  /** On a hook index: the claim decided last, which the next one waits for. */
  private hookClaims: Promise<unknown> = Promise.resolve()
  /** The alarm armed last, which the next `armAlarm` waits for. */
  private alarms: Promise<unknown> = Promise.resolve()
  /** While the alarm handler runs: the alarms it arms, which it awaits. */
  private handlerArms: Array<Promise<void>> | undefined

  private get store(): RunStore {
    this.storeInstance ??= makeSqliteRunStore(this.ctx.storage.sql)

    return this.storeInstance
  }

  private get execution(): WorkflowExecution {
    if (this.executionInstance !== undefined) return this.executionInstance

    const host: ExecutionHost = {
      store: this.store,
      wakeAt: time => {
        const armed = this.armAlarm(time)

        this.handlerArms?.push(armed)
        this.ctx.waitUntil(armed)
      },
      claimHook: async token => {
        const runId = this.store.readRun()?.runId

        if (runId === undefined) throw new Error('Workflow run not found')

        return runNamespace().getByName(`hook:${token}`).hookClaim(token, runId)
      },
      chunkAppended: (_index, chunk) => {
        for (const reader of this.readers) reader.controller.enqueue(new Uint8Array(chunk))
      },
      streamClosed: () => {
        for (const reader of this.readers) reader.controller.close()

        this.readers.clear()
      },
      runSettled: () => {
        for (const resolve of this.settledWaiters) resolve()

        this.settledWaiters.clear()
      },
      log: (message, error) => {
        console.error(message, error)
      }
    }

    this.executionInstance = new WorkflowExecution(host)

    return this.executionInstance
  }

  // Arms the alarm no later than `time`. Calls run one at a time: each reads the alarm the one
  // before set, so two wake-ups asked in one turn (a step's guard and a sleep) keep the earlier
  // instead of whichever is set last (#469).
  private armAlarm(time: number): Promise<void> {
    const armed = this.alarms.then(async () => {
      const current = await this.ctx.storage.getAlarm()

      if (current === null || current > time) await this.ctx.storage.setAlarm(time)
    })

    this.alarms = armed.catch(() => undefined)

    return armed
  }

  private createRun(input: StartRunInput) {
    this.store.createRun({
      runId: input.runId,
      workflowId: input.workflowId,
      args: input.args,
      status: 'pending',
      outcome: undefined,
      createdAt: Date.now(),
      completedAt: undefined
    })
  }

  async start(input: StartRunInput): Promise<void> {
    if (this.store.readRun() === undefined) this.createRun(input)

    void this.execution.kick()
  }

  // The read and the create run with no await between them, so two calls never both create.
  async startNew(input: StartRunInput): Promise<StartNewOutcome> {
    const existing = this.store.readRun()

    if (existing !== undefined) {
      return existing.workflowId === input.workflowId && existing.args === input.args
        ? 'alreadyStarted'
        : 'taken'
    }

    this.createRun(input)
    void this.execution.kick()

    return 'created'
  }

  /**
   * Warms this object for a run that has not started: loads the workflow's module and the run
   * preloads (`registerRunPreloads`). Never touches storage, so an object prepared and never
   * started keeps nothing once evicted.
   */
  async prepare(workflowId: string): Promise<void> {
    await prepareWorkflow(workflowId)
  }

  async status(): Promise<RunOutcome> {
    const run = this.store.readRun()

    if (run === undefined) throw new Error('Workflow run not found')

    return { status: run.status, outcome: run.outcome }
  }

  /** Resolves once the run ended (or immediately when it already has). */
  async settled(): Promise<RunOutcome> {
    const run = this.store.readRun()

    if (run === undefined) throw new Error('Workflow run not found')

    if (run.status === 'pending' || run.status === 'running') {
      void this.execution.kick()
      await new Promise<void>(resolve => this.settledWaiters.add(resolve))
    }

    return this.status()
  }

  async cancel(): Promise<void> {
    this.execution.cancel()
  }

  /** Delivers a hook payload (devalue text); false when no live hook of this run holds `token`. */
  async resumeHook(token: string, payload: string): Promise<boolean> {
    if (!this.execution.holdsHook(token)) return false

    this.execution.deliverHook(token, payload)

    return true
  }

  async tailIndex(): Promise<number> {
    return this.store.chunkCount() - 1
  }

  async readable(startIndex?: number): Promise<ReadableStream<Uint8Array>> {
    const count = this.store.chunkCount()

    const from =
      startIndex === undefined ? 0 : startIndex < 0 ? Math.max(0, count + startIndex) : startIndex

    const store = this.store
    const readers = this.readers
    let reader: Reader | undefined

    return new ReadableStream<Uint8Array>({
      start: controller => {
        for (const chunk of store.readChunks(from)) controller.enqueue(chunk)

        if (store.isStreamClosed()) {
          controller.close()

          return
        }

        reader = { controller }
        readers.add(reader)
      },
      cancel: () => {
        if (reader !== undefined) readers.delete(reader)
      }
    })
  }

  /**
   * Whether this run holds `token` (a live hook of the run, neither disposed nor ended with the
   * run) or awaits the answer to its own claim on it.
   */
  async hookHeld(token: string): Promise<boolean> {
    return this.execution.claimsHook(token)
  }

  /**
   * On a hook index: routes `token` to `runId` unless a live hook of another run holds it. The
   * index names the run that took the token last; a disposed hook or an ended run frees it without
   * telling the index, so the index asks that run whether it still holds the token. Claims are
   * decided one at a time: while the index awaits that answer its input gate is open, and a claim
   * the named run made meanwhile would otherwise be granted beside this one. `hookHeld` never calls
   * an index, so a claim never waits on itself, and an unanswered `hookHeld` fails the claim after
   * `hookHeldTimeoutMs` instead of holding up the token's later claims.
   */
  async hookClaim(token: string, runId: string): Promise<HookClaim> {
    const claim = this.hookClaims.then(() => this.decideHookClaim(token, runId))

    this.hookClaims = claim.catch(() => undefined)

    return claim
  }

  private async decideHookClaim(token: string, runId: string): Promise<HookClaim> {
    const index = makeHookIndex(this.ctx.storage.sql)
    const holder = index.read()

    // The run claiming again (its earlier hook freed the token, or a replay asks again) takes it.
    if (
      holder !== undefined &&
      holder !== runId &&
      (await answerWithin(
        runNamespace().getByName(holder).hookHeld(token),
        hookHeldTimeoutMs,
        `Workflow run ${holder} did not say whether it holds hook ${token}`
      ))
    ) {
      return { claimed: false, holderRunId: holder }
    }

    index.write(runId)

    return { claimed: true }
  }

  async hookRun(): Promise<string | undefined> {
    return makeHookIndex(this.ctx.storage.sql).read()
  }

  async alarm(): Promise<void> {
    const run = this.store.readRun()

    if (run === undefined) return

    // `wake` may re-arm the step guard (`wakeAt`); the sleep's `armAlarm` waits for it. The handler
    // awaits both, so a re-arm that fails fails the handler, and Cloudflare retries it.
    const arms: Array<Promise<void>> = []

    this.handlerArms = arms

    try {
      this.execution.wake()
    } finally {
      this.handlerArms = undefined
    }

    const sleep = this.store.earliestPendingSleep()

    if (sleep !== undefined && (run.status === 'running' || run.status === 'pending')) {
      arms.push(this.armAlarm(sleep))
    }

    await Promise.all(arms)
  }
}
