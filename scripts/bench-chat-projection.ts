/**
 * Per-event cost of the chat projection (`@yolk-sdk/agent/chat`) against the length of the chat
 * it folds into: `pnpm bench:chat [--runs N]`.
 *
 * Builds a synthetic history of user questions, tool calls with results and answers
 * (`buildAgentChatMessages`, a run start marked after it, as a host rebuilding a session does),
 * then folds one live durable run into it event by event with `stepAgentChatProjection`: tagged
 * model steps (text and reasoning deltas, a streamed tool call, the `AssistantMessage`), an
 * untagged tool batch, and the terminal `AgentEnd`, with ids as the durable sequencer writes them.
 * Reports the median over `--runs` folds of the microseconds per event (all events, text deltas,
 * the other events), per history length. Flat rows mean the per-event cost does not grow with the
 * chat; `--steps` (default 16, about 240 events each) lengthens the run, which shows whether it
 * grows with the events already seen (the `eventId` dedupe).
 *
 * A second table folds the same run into a projection that already folded N earlier runs of the
 * session (each with its own `streamId`, `--steps` short model steps and `AgentEnd`), as a host
 * folding a whole session log does: the chat grows with them, and so does the executions ledger
 * (one entry per folded model step), which every tagged event looks its execution up in.
 */
import process from 'node:process'
import { Predicate } from 'effect'
import {
  AgentEnd,
  AgentInputUsage,
  AgentOutputUsage,
  AgentUsage,
  AssistantAgentMessage,
  AssistantMessageEvent,
  AssistantTextPart,
  HostToolCallPart,
  LLMReasoningDelta,
  LLMStreamEnd,
  LLMStreamStart,
  LLMTextDelta,
  ToolCall,
  ToolExecutionCompleted,
  ToolExecutionStarted,
  ToolInputDelta,
  ToolInputEnd,
  ToolInputStart,
  ToolResult,
  ToolResultMessage,
  StepEnd,
  UserMessage,
  UserMessageEvent,
  type AgentEvent,
  type AgentMessage
} from '../packages/agent/src/protocol/index.ts'
import {
  buildAgentChatMessages,
  makeAgentChatEventProjectionState,
  markChatTurnStart,
  stepAgentChatProjection,
  type AgentChatEventProjectionState
} from '../packages/agent/src/chat/index.ts'

const historyLengths = [0, 500, 2_000, 8_000] as const

const priorRunCounts = [0, 50, 200, 800] as const

const numberArgument = (name: string, fallback: number) => {
  const index = process.argv.indexOf(name)

  return index === -1 ? fallback : Number(process.argv[index + 1] ?? fallback)
}

const liveSteps = numberArgument('--steps', 16)

const runs = numberArgument('--runs', 5)

const sentence = (seed: number) => `Sentence ${seed} about the session, its stream and its cursor.`

const usage = AgentUsage.make({
  input: AgentInputUsage.make({ total: 1_000 }),
  output: AgentOutputUsage.make({ total: 100 })
})

/** About `rows` chat rows: each exchange is a question, a call with its result, and an answer. */
const history = (rows: number): ReadonlyArray<AgentMessage> =>
  Array.from({ length: Math.ceil(rows / 3) }, (_, exchange) => {
    const call = ToolCall.make({
      id: `history-call-${exchange}`,
      name: 'search',
      params: { query: sentence(exchange) }
    })

    return [
      UserMessage.make({ content: sentence(exchange) }),
      AssistantAgentMessage.make({
        parts: [
          AssistantTextPart.make({ content: sentence(exchange) }),
          HostToolCallPart.make({ call })
        ]
      }),
      ToolResultMessage.make({ toolCallId: call.id, content: sentence(exchange) }),
      AssistantAgentMessage.make({
        parts: [AssistantTextPart.make({ content: sentence(exchange) })]
      })
    ]
  }).flat()

type RunStream = {
  readonly streamId: string
  /** Reasoning deltas, text deltas and tool input deltas per model step. */
  readonly reasoning: number
  readonly deltas: number
  readonly inputDeltas: number
}

const live: RunStream = { streamId: 'workflow:bench', reasoning: 20, deltas: 200, inputDeltas: 10 }

/** An earlier run of the session: the same steps, streaming a few deltas each. */
const prior = (index: number): RunStream => ({
  streamId: `workflow:bench:prior-${index}`,
  reasoning: 1,
  deltas: 4,
  inputDeltas: 1
})

/** One durable run: tagged model steps, an untagged tool batch per step, and `AgentEnd`. */
const durableRun = (run: RunStream): ReadonlyArray<AgentEvent> => {
  const { streamId } = run
  const events: Array<AgentEvent> = []
  let sequence = 0

  const ids = (step: number, executionId?: string) => {
    const eventId = `${streamId}:${step}:${sequence}`

    sequence += 1

    return executionId === undefined
      ? { eventId, streamId }
      : { eventId, streamId, executionId, executionStep: step }
  }

  const question = UserMessage.make({ content: sentence(-1) })

  events.push(UserMessageEvent.make({ ...ids(1), message: question }))

  for (let step = 1; step <= liveSteps; step += 1) {
    const executionId = `${streamId}:step_model:${step}:1`
    const tagged = () => ids(step, executionId)
    const call = ToolCall.make({ id: `call-${step}`, name: 'search', params: { step } })
    let text = ''

    events.push(LLMStreamStart.make({ ...tagged(), step }))

    for (let index = 0; index < run.reasoning; index += 1) {
      events.push(LLMReasoningDelta.make({ ...tagged(), text: 'thinking ' }))
    }

    for (let index = 0; index < run.deltas; index += 1) {
      const delta = `word${index} `

      text += delta
      events.push(LLMTextDelta.make({ ...tagged(), text: delta }))
    }

    events.push(ToolInputStart.make({ ...tagged(), id: call.id, name: call.name }))

    for (let index = 0; index < run.inputDeltas; index += 1) {
      events.push(ToolInputDelta.make({ ...tagged(), id: call.id, delta: '{' }))
    }

    events.push(ToolInputEnd.make({ ...tagged(), call }))

    const message = AssistantAgentMessage.make({
      parts: [AssistantTextPart.make({ content: text }), HostToolCallPart.make({ call })]
    })

    events.push(AssistantMessageEvent.make({ ...tagged(), message }))
    events.push(LLMStreamEnd.make({ ...tagged(), step }))
    events.push(StepEnd.make({ ...tagged(), step, reason: 'tool_use' }))
    events.push(ToolExecutionStarted.make({ ...ids(step), call }))

    events.push(
      ToolExecutionCompleted.make({
        ...ids(step),
        call,
        result: ToolResult.make({ toolCallId: call.id, content: sentence(step) })
      })
    )
  }

  events.push(AgentEnd.make({ ...ids(liveSteps), messages: [question], steps: liveSteps, usage }))

  return events
}

const median = (values: ReadonlyArray<number>) => {
  const sorted = [...values].sort((left, right) => left - right)

  return sorted[Math.floor(sorted.length / 2)] ?? 0
}

const events = durableRun(live)

const fold = (start: AgentChatEventProjectionState) => {
  let projection = start
  let deltaMs = 0
  let otherMs = 0
  let deltas = 0

  for (const event of events) {
    const started = performance.now()

    projection = stepAgentChatProjection(projection, event, { nowMs: 0 }).projection

    const elapsed = performance.now() - started

    if (
      Predicate.isTagged(event, 'LLMTextDelta') ||
      Predicate.isTagged(event, 'LLMReasoningDelta')
    ) {
      deltaMs += elapsed
      deltas += 1
    } else {
      otherMs += elapsed
    }
  }

  return {
    rows: projection.chatMessages.length,
    all: ((deltaMs + otherMs) * 1_000) / events.length,
    delta: (deltaMs * 1_000) / deltas,
    other: (otherMs * 1_000) / (events.length - deltas)
  }
}

/** The median of `--runs` folds into `start`, after one warm-up fold. */
const measure = (start: AgentChatEventProjectionState) => {
  fold(start)

  const results = Array.from({ length: runs }, () => fold(start))

  return {
    'µs/event': median(results.map(result => result.all)).toFixed(2),
    'µs/delta': median(results.map(result => result.delta)).toFixed(2),
    'µs/other event': median(results.map(result => result.other)).toFixed(2),
    'rows after': results[0]?.rows ?? 0
  }
}

const historyTable = historyLengths.map(rows => {
  const start = markChatTurnStart(
    makeAgentChatEventProjectionState(
      buildAgentChatMessages({
        messages: history(rows),
        userDraft: '',
        assistantDraft: '',
        reasoningDraft: '',
        toolRuns: [],
        error: null
      })
    )
  )

  return { 'history rows': start.chatMessages.length, ...measure(start) }
})

const priorRunsTable = priorRunCounts.map(count => {
  const start = Array.from({ length: count }, (_, index) => durableRun(prior(index)))
    .flat()
    .reduce(
      (projection, event) => stepAgentChatProjection(projection, event, { nowMs: 0 }).projection,
      makeAgentChatEventProjectionState()
    )

  const ledger = (start.executions ?? []).reduce((total, run) => total + run.executions.length, 0)

  return {
    'prior runs': count,
    'ledger entries': ledger,
    'history rows': start.chatMessages.length,
    ...measure(start)
  }
})

console.log(`${events.length} events per fold (${liveSteps} steps), median of ${runs} folds`)

console.log('Into a rebuilt history (a run start after it):')

console.table(historyTable)

console.log(`Into a projection that folded earlier runs (${liveSteps} model steps each):`)

console.table(priorRunsTable)
