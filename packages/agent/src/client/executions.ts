import { Data, Equal, Match, Predicate } from 'effect'
import * as Schema from 'effect/Schema'
import {
  AssistantAgentMessage,
  isTerminalAgentEvent,
  LLMStreamStart,
  type AgentAwaitingInput,
  type AgentEnd,
  type AgentEvent
} from '@yolk-sdk/agent/protocol'

/**
 * One execution of a model step, keyed by the `executionId` its live events carry, at the `step`
 * of its `LLMStreamStart`. A step can run more than once (retry, redelivery); each execution
 * streams its own answer for the same step.
 *
 * - `Live`: its events apply; what it produced stays provisional (`calls`, `output`, `answer`).
 * - `Superseded`: a newer execution of the same step started; its output was removed and its later
 *   events are dropped. It keeps its `answer`: the step may have committed it.
 * - `Settled`: a later step of its run or another run started, a terminal event, user message or
 *   `AgentStart` arrived, or its start was stale; its output stays and its later events are
 *   dropped.
 *
 * A step with a superseded execution ran more than once, and its shown execution (the one that
 * superseded the last) may not be the one the step committed. That execution keeps `calls`,
 * `output` and `answer` once settled, until its run's terminal event shows the committed answer
 * (`disputedAgentSteps`); a superseded one keeps its `answer` until then. Any other settled
 * execution keeps only its identity.
 */
export type AgentExecution<Output> = {
  readonly executionId: string
  readonly step: number
  readonly status: 'Live' | 'Superseded' | 'Settled'
  /** Tool calls it produced that no other event has acted on yet. */
  readonly calls: ReadonlyArray<string>
  /** Reducer output it produced or replaced, for removal. */
  readonly output: ReadonlyArray<Output>
  /** Its `AssistantMessage`, while its step may still be reconciled with the committed answer. */
  readonly answer?: AssistantAgentMessage
}

/**
 * One run's executions, keyed by the events' `streamId` (`''` when they carry none). A run is
 * closed only by terminal events: `AgentEnd` or `AgentError` end it (every later start is stale),
 * and `AgentAwaitingInput` closes its steps so far (a resumed run starts a higher step). An
 * `AgentStart` retires the run: a later start with the same `streamId` opens a fresh one.
 */
export type AgentExecutionRun<Output> = {
  readonly streamId: string
  readonly ended: boolean
  /** Steps up to this one are closed by `AgentAwaitingInput`; `0` when none. */
  readonly closedThroughStep: number
  readonly retired: boolean
  readonly executions: ReadonlyArray<AgentExecution<Output>>
}

export type AgentExecutions<Output> = ReadonlyArray<AgentExecutionRun<Output>>

/**
 * The Schema of `AgentExecutions<Output>` for a reducer's output Schema (the chat's
 * `AgentChatExecutionsSchema`), so hosts can keep or send a projection's executions:
 * `Schema.toCodecJson(AgentExecutionsSchema(output))` is their JSON form. Its type is
 * `AgentExecutions<typeof output.Type>`.
 */
export const AgentExecutionsSchema = <Output extends Schema.Constraint>(output: Output) =>
  Schema.Array(
    Schema.Struct({
      streamId: Schema.String,
      ended: Schema.Boolean,
      closedThroughStep: Schema.Number,
      retired: Schema.Boolean,
      executions: Schema.Array(
        Schema.Struct({
          executionId: Schema.String,
          step: Schema.Number,
          status: Schema.Literals(['Live', 'Superseded', 'Settled']),
          calls: Schema.Array(Schema.String),
          output: Schema.Array(output),
          answer: Schema.optional(AssistantAgentMessage)
        }).pipe(Schema.encodeKeys({ step: 'turn' }))
      )
    }).pipe(Schema.encodeKeys({ closedThroughStep: 'closedThroughTurn' }))
  )

export type AgentExecutionRoute<Output> = Data.TaggedEnum<{
  /** No `executionId`, or one whose `LLMStreamStart` this client never saw. */
  Plain: Record<never, never>
  /** The event belongs to a superseded or settled execution. */
  Drop: Record<never, never>
  /**
   * A start in an ended run, or for a step its run already moved past or closed (a losing
   * execution that started late): recorded as settled so its later events drop too.
   */
  Stale: { readonly executions: AgentExecutions<Output> }
  /** A new execution started; `superseded` lists the executions whose output to remove. */
  Start: {
    readonly executions: AgentExecutions<Output>
    readonly superseded: ReadonlyArray<AgentExecution<Output>>
    readonly started: AgentExecution<Output>
  }
  Owned: { readonly execution: AgentExecution<Output> }
}>

interface AgentExecutionRouteDefinition extends Data.TaggedEnum.WithGenerics<1> {
  readonly taggedEnum: AgentExecutionRoute<this['A']>
}

const AgentExecutionRoute = Data.taggedEnum<AgentExecutionRouteDefinition>()

const withStatus = <Output>(
  execution: AgentExecution<Output>,
  status: 'Superseded' | 'Settled'
): AgentExecution<Output> => ({
  executionId: execution.executionId,
  step: execution.step,
  status,
  calls: [],
  output: []
})

const supersede = <Output>(execution: AgentExecution<Output>): AgentExecution<Output> =>
  execution.answer === undefined
    ? withStatus(execution, 'Superseded')
    : { ...withStatus(execution, 'Superseded'), answer: execution.answer }

/**
 * The execution a step shows when it ran more than once: the one that superseded the last
 * superseded execution of the step (a later one of the step started stale).
 */
const shownExecution = <Output>(run: AgentExecutionRun<Output>, step: number) => {
  const executions = run.executions.filter(execution => execution.step === step)

  const last = executions.reduce(
    (found, execution, index) => (execution.status === 'Superseded' ? index : found),
    -1
  )

  return last === -1 ? undefined : executions[last + 1]
}

/** A live execution settles; the shown one of a step that ran more than once keeps its output. */
const settle = <Output>(
  run: AgentExecutionRun<Output>,
  execution: AgentExecution<Output>
): AgentExecution<Output> =>
  shownExecution(run, execution.step) === execution
    ? { ...execution, status: 'Settled' }
    : withStatus(execution, 'Settled')

const holdsReconcileData = <Output>(execution: AgentExecution<Output>) =>
  execution.status !== 'Live' &&
  (execution.calls.length > 0 || execution.output.length > 0 || execution.answer !== undefined)

/** After its terminal event (or `AgentStart`), a run's executions keep only their identity. */
const releaseRun = <Output>(run: AgentExecutionRun<Output>): AgentExecutionRun<Output> =>
  run.executions.some(holdsReconcileData)
    ? {
        ...run,
        executions: run.executions.map(execution =>
          execution.status === 'Live' || !holdsReconcileData(execution)
            ? execution
            : withStatus(execution, execution.status)
        )
      }
    : run

const openRun = <Output>(streamId: string): AgentExecutionRun<Output> => ({
  streamId,
  ended: false,
  closedThroughStep: 0,
  retired: false,
  executions: []
})

/**
 * The execution with the id (`undefined`: the ledger never saw it). An id is recorded only when it
 * is unseen, so it names one entry; the search runs back from the latest run, which holds the live
 * executions, so a live event's lookup does not grow with the runs folded before it. Only a start
 * of a new execution (once per model step) reads the whole ledger.
 */
const findExecution = <Output>(
  runs: AgentExecutions<Output>,
  executionId: string
): AgentExecution<Output> | undefined => {
  for (let runIndex = runs.length - 1; runIndex >= 0; runIndex -= 1) {
    const executions = runs[runIndex]?.executions ?? []

    for (let index = executions.length - 1; index >= 0; index -= 1) {
      const execution = executions[index]

      if (execution?.executionId === executionId) return execution
    }
  }

  return undefined
}

/**
 * Whether a run can hold no execution data: an ended or retired run was released (its executions
 * keep only their identity) and settled, and nothing adds to it after (a later start in it is
 * stale; only live executions record output, calls or `Until`). Per-event work skips it, so it
 * does not grow with the runs folded before.
 */
export const isReleasedAgentExecutionRun = <Output>(run: AgentExecutionRun<Output>) =>
  run.ended || run.retired

/** The run's current (not retired) entry, appended when there is none. */
const withCurrentRun = <Output>(
  runs: AgentExecutions<Output>,
  streamId: string,
  update: (run: AgentExecutionRun<Output>) => AgentExecutionRun<Output>
): AgentExecutions<Output> => {
  const index = runs.findIndex(run => run.streamId === streamId && !run.retired)

  return index === -1
    ? [...runs, update(openRun(streamId))]
    : runs.map((run, i) => (i === index ? update(run) : run))
}

const settleRun = <Output>(run: AgentExecutionRun<Output>): AgentExecutionRun<Output> =>
  run.executions.some(execution => execution.status === 'Live')
    ? {
        ...run,
        executions: run.executions.map(execution =>
          execution.status === 'Live' ? settle(run, execution) : execution
        )
      }
    : run

const settleLive = <Output>(runs: AgentExecutions<Output>): AgentExecutions<Output> =>
  runs.map(settleRun)

/** Decides how a reducer treats an event, before applying it. */
export const routeAgentExecutionEvent = <Output>(
  runs: AgentExecutions<Output>,
  event: AgentEvent
): AgentExecutionRoute<Output> => {
  const executionId = event.executionId

  if (executionId === undefined) return AgentExecutionRoute.Plain()

  const known = findExecution(runs, executionId)

  if (known !== undefined) {
    return known.status === 'Live'
      ? AgentExecutionRoute.Owned({ execution: known })
      : AgentExecutionRoute.Drop()
  }

  if (!Predicate.isTagged(event, 'LLMStreamStart')) return AgentExecutionRoute.Plain()

  const streamId = event.streamId ?? ''
  const step = event.step
  const run = runs.find(current => current.streamId === streamId && !current.retired)
  const runExecutions = run?.executions ?? []
  const latestStep = Math.max(0, ...runExecutions.map(execution => execution.step))

  const started: AgentExecution<Output> = {
    executionId,
    step,
    status: 'Live',
    calls: [],
    output: []
  }

  if (run !== undefined && (run.ended || step <= run.closedThroughStep || step < latestStep)) {
    return AgentExecutionRoute.Stale({
      executions: withCurrentRun(runs, streamId, current => ({
        ...current,
        executions: [...current.executions, withStatus(started, 'Settled')]
      }))
    })
  }

  const superseded = runExecutions.filter(
    execution => execution.status === 'Live' && execution.step === step
  )

  // Executions of earlier steps of this run, and every other run's, are settled; never later ones
  // (a stale start never gets here).
  const others = runs.map(current =>
    current.streamId === streamId && !current.retired ? current : settleRun(current)
  )

  return AgentExecutionRoute.Start({
    superseded,
    started,
    executions: withCurrentRun(others, streamId, current => ({
      ...current,
      executions: [
        ...current.executions.map(execution =>
          execution.status !== 'Live'
            ? execution
            : execution.step === step
              ? supersede(execution)
              : settle(current, execution)
        ),
        started
      ]
    }))
  })
}

type MissedStartFields = {
  step: number
  executionId: string
  streamId?: string
  createdAtMs?: number
}

/**
 * The events a model call streams after its `LLMStreamStart` (`runModelStep`): only these start a
 * missed execution. Host events (requests, the tool batch, answers, user messages, terminals) are
 * never tagged by contract, and a tagged one from a host that does is not taken for a model start.
 */
const followsModelStreamStart = (event: AgentEvent) =>
  Match.value(event).pipe(
    Match.tag(
      'LLMTextDelta',
      'LLMReasoningDelta',
      'LLMReasoningReplay',
      'ToolInputStart',
      'ToolInputDelta',
      'ToolInputEnd',
      'ProviderToolResult',
      'AssistantMessage',
      'UsageUpdate',
      'AgentRetry',
      'LLMStreamEnd',
      'StepEnd',
      () => true
    ),
    Match.orElse(() => false)
  )

/**
 * The `LLMStreamStart` this client missed for the execution of `event`, for a reducer to apply
 * before it: the event names its execution's step (`executionStep`), and the ledger has never
 * seen that `executionId` (a client rebuilt from a snapshot resumes mid-step, past the start). It
 * carries no `eventId` (never deduped or remembered) and starts the step as the real start would:
 * stale in an ended run or for a step its run closed or moved past, superseding a live execution of
 * the same step, else a new step. `undefined` for a known execution (its start's `step` decides),
 * an event without `executionId` or `executionStep`, and any event a model call does not stream
 * after its start (`followsModelStreamStart`): an `LLMStreamStart` (its own `step` decides), a
 * `StepStart` (it comes before the start) and host events.
 */
export const missedAgentExecutionStart = <Output>(
  runs: AgentExecutions<Output>,
  event: AgentEvent
): LLMStreamStart | undefined => {
  const { executionId, executionStep } = event

  if (
    executionId === undefined ||
    executionStep === undefined ||
    !followsModelStreamStart(event) ||
    findExecution(runs, executionId) !== undefined
  ) {
    return undefined
  }

  const fields: MissedStartFields = { step: executionStep, executionId }

  if (event.streamId !== undefined) fields.streamId = event.streamId

  if (event.createdAtMs !== undefined) fields.createdAtMs = event.createdAtMs

  return LLMStreamStart.make(fields)
}

/** Tool call ids an event refers to. */
export const agentEventToolCallIds = (event: AgentEvent): ReadonlyArray<string> =>
  Match.value(event).pipe(
    Match.tag('ToolInputStart', 'ToolInputDelta', current => [current.id]),
    Match.tag(
      'ToolInputEnd',
      'ToolApprovalRequested',
      'ToolExecutionStarted',
      'ToolExecutionAccepted',
      'ToolExecutionCompleted',
      'ToolExecutionError',
      'ProviderToolResult',
      current => [current.call.id]
    ),
    Match.tag('ToolApprovalGranted', 'ToolApprovalDenied', current => [current.toolCallId]),
    Match.tag('QuestionRequested', 'InputRequested', 'InteractionRequested', current => [
      current.request.toolCallId
    ]),
    Match.tag(
      'QuestionAnswered',
      'QuestionCancelled',
      'InputSubmitted',
      'InputCancelled',
      'InteractionSubmitted',
      'InteractionCancelled',
      current => [current.response.toolCallId]
    ),
    Match.tag('AssistantMessage', current =>
      current.message.parts.flatMap(part =>
        Predicate.isTagged(part, 'HostToolCall') || Predicate.isTagged(part, 'ProviderToolCall')
          ? [part.call.id]
          : []
      )
    ),
    Match.orElse(() => [])
  )

/**
 * The runs a terminal event closes: its own run, else (no `streamId`) every run still streaming or
 * holding a step to reconcile.
 */
const terminalRuns = <Output>(runs: AgentExecutions<Output>, event: AgentEvent) =>
  event.streamId !== undefined
    ? [event.streamId]
    : runs.flatMap(run =>
        !run.retired &&
        run.executions.some(
          execution => execution.status === 'Live' || holdsReconcileData(execution)
        )
          ? [run.streamId]
          : []
      )

const latestRunStep = <Output>(run: AgentExecutionRun<Output>) =>
  Math.max(0, ...run.executions.map(execution => execution.step))

const closeRuns = <Output>(
  runs: AgentExecutions<Output>,
  event: AgentEvent,
  closing: ReadonlyArray<string>
): AgentExecutions<Output> =>
  closing.reduce(
    (current, streamId) =>
      withCurrentRun(current, streamId, run =>
        Predicate.isTagged(event, 'AgentAwaitingInput')
          ? {
              ...run,
              closedThroughStep: Math.max(run.closedThroughStep, event.steps, latestRunStep(run))
            }
          : { ...run, ended: true }
      ),
    runs
  )

const releaseRuns = <Output>(
  runs: AgentExecutions<Output>,
  closing: ReadonlyArray<string>
): AgentExecutions<Output> =>
  runs.map(run => (!run.retired && closing.includes(run.streamId) ? releaseRun(run) : run))

/**
 * `AgentStart` retires its run (no `streamId`: every run), so a reused `streamId` starts afresh.
 */
const retireRuns = <Output>(
  runs: AgentExecutions<Output>,
  event: AgentEvent
): AgentExecutions<Output> =>
  runs.map(run =>
    !run.retired && (event.streamId === undefined || event.streamId === run.streamId)
      ? releaseRun({ ...run, retired: true })
      : run
  )

/**
 * A host event acts on the calls of a live execution, or of one kept for reconciling when it is of
 * its run's latest step (that step's tool batch). A kept earlier step's call is never acknowledged
 * by a later step's event about a call that reuses its id.
 */
const acknowledges = <Output>(
  run: AgentExecutionRun<Output>,
  execution: AgentExecution<Output>,
  event: AgentEvent
) =>
  execution.status === 'Live' ||
  ((event.streamId === undefined || event.streamId === run.streamId) &&
    execution.step === latestRunStep(run))

/**
 * A dropped `AssistantMessage` of a superseded execution, or of the shown execution of a step that
 * ran more than once, is still a candidate for the committed answer (a losing execution keeps
 * streaming after the newer one started).
 */
const recordDroppedAnswer = <Output>(
  runs: AgentExecutions<Output>,
  event: AgentEvent
): AgentExecutions<Output> => {
  if (!Predicate.isTagged(event, 'AssistantMessage')) return runs

  const candidate = (run: AgentExecutionRun<Output>, execution: AgentExecution<Output>) =>
    execution.executionId === event.executionId &&
    !run.retired &&
    !run.ended &&
    execution.step > run.closedThroughStep &&
    (execution.status === 'Superseded' || shownExecution(run, execution.step) === execution)

  return runs.some(run => run.executions.some(execution => candidate(run, execution)))
    ? runs.map(run => ({
        ...run,
        executions: run.executions.map(execution =>
          candidate(run, execution) ? { ...execution, answer: event.message } : execution
        )
      }))
    : runs
}

/**
 * Bookkeeping after a reducer applied an event: an owned event adds its calls, output and answer
 * to its execution; any other event that refers to a call acknowledges it (a host step acted on
 * it, so it is no longer provisional). A terminal event, user message or `AgentStart` settles
 * every live execution; a terminal event also closes its run, and `AgentStart` retires it. Both
 * release what a run kept for reconciling its steps (`disputedAgentSteps` reads it first). A
 * dropped event records only a candidate answer.
 */
export const recordAgentExecutionEvent = <Output>(
  runs: AgentExecutions<Output>,
  event: AgentEvent,
  route: AgentExecutionRoute<Output>,
  output: ReadonlyArray<Output>
): AgentExecutions<Output> => {
  if (Predicate.isTagged(route, 'Drop')) return recordDroppedAnswer(runs, event)

  const calls = agentEventToolCallIds(event)
  const owned = Predicate.isTagged(route, 'Owned') || Predicate.isTagged(route, 'Start')
  const answer = owned && Predicate.isTagged(event, 'AssistantMessage') ? event.message : undefined
  const terminal = isTerminalAgentEvent(event)
  const restart = Predicate.isTagged(event, 'AgentStart')
  const boundary = terminal || restart || Predicate.isTagged(event, 'UserMessage')

  if (calls.length === 0 && output.length === 0 && answer === undefined && !boundary) return runs

  const record = (
    run: AgentExecutionRun<Output>,
    execution: AgentExecution<Output>
  ): AgentExecution<Output> => {
    if (!owned) {
      return acknowledges(run, execution, event) &&
        execution.calls.some(call => calls.includes(call))
        ? { ...execution, calls: execution.calls.filter(call => !calls.includes(call)) }
        : execution
    }

    if (execution.status !== 'Live' || execution.executionId !== event.executionId) {
      return execution
    }

    const produced = {
      ...execution,
      calls: [...execution.calls, ...calls.filter(call => !execution.calls.includes(call))],
      output: [...execution.output, ...output]
    }

    return answer === undefined ? produced : { ...produced, answer }
  }

  // A released run holds no live execution and no calls: it keeps its reference, as does every
  // run and execution the event did not change.
  const recorded = mapChanged(runs, run => {
    if (isReleasedAgentExecutionRun(run)) return run

    const executions = mapChanged(run.executions, execution => record(run, execution))

    return executions === run.executions ? run : { ...run, executions }
  })

  if (!boundary) return recorded

  const closing = terminal ? terminalRuns(recorded, event) : []
  const settled = settleLive(terminal ? closeRuns(recorded, event, closing) : recorded)
  const released = terminal ? releaseRuns(settled, closing) : settled

  return restart ? retireRuns(released, event) : released
}

/** `items` mapped, the same array when every item maps to itself. */
const mapChanged = <Item>(
  items: ReadonlyArray<Item>,
  update: (item: Item) => Item
): ReadonlyArray<Item> => {
  const mapped = items.map(update)

  return mapped.every((item, index) => item === items[index]) ? items : mapped
}

/** A step of a run closed by a terminal event that shows an answer the step did not commit. */
export type AgentDisputedStep<Output> = {
  /** The execution whose output the step shows. */
  readonly shown: AgentExecution<Output>
  /** The committed answer to show instead. */
  readonly committed: AssistantAgentMessage
}

/**
 * At a terminal event that carries the run's committed messages (`AgentEnd`,
 * `AgentAwaitingInput`), every step of its run that ran more than once and shows an answer other
 * than the committed one, latest step first. The committed answer is the step's execution answer
 * found among the messages; for the run's live (final) step, else the messages' last assistant
 * message. A step whose shown answer was committed, or whose committed answer is unknown, keeps
 * what it shows.
 */
export const disputedAgentSteps = <Output>(
  runs: AgentExecutions<Output>,
  event: AgentEnd | AgentAwaitingInput
): ReadonlyArray<AgentDisputedStep<Output>> => {
  const closing = terminalRuns(runs, event)

  const isCommitted = (answer: AssistantAgentMessage | undefined) =>
    answer !== undefined && event.messages.some(message => Equal.equals(message, answer))

  const lastAnswer = event.messages
    .flatMap(message => (Predicate.isTagged(message, 'Assistant') ? [message] : []))
    .at(-1)

  return runs.flatMap(run => {
    if (run.retired || !closing.includes(run.streamId)) return []

    const steps = [
      ...new Set(
        run.executions.flatMap(execution =>
          execution.status === 'Superseded' && execution.step > run.closedThroughStep
            ? [execution.step]
            : []
        )
      )
    ].sort((left, right) => right - left)

    return steps.flatMap(step => {
      const shown = shownExecution(run, step)

      if (shown === undefined || isCommitted(shown.answer)) return []

      const committed =
        run.executions.find(
          execution =>
            execution.step === step &&
            execution.status === 'Superseded' &&
            isCommitted(execution.answer)
        )?.answer ?? (shown.status === 'Live' && step === event.steps ? lastAnswer : undefined)

      return committed === undefined ? [] : [{ shown, committed }]
    })
  })
}
