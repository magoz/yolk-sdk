import { describe, expect, it } from '@effect/vitest'
import { Option, Predicate } from 'effect'
import {
  AgentAwaitingInput,
  AgentEnd,
  AgentError,
  AgentStart,
  AssistantAgentMessage,
  AssistantMessageEvent,
  AssistantTextPart,
  HostToolCallPart,
  LLMStreamStart,
  LLMTextDelta,
  QuestionPrompt,
  QuestionRequest,
  ToolApprovalPolicy,
  ToolApprovalRequest,
  ToolApprovalRequested,
  ToolCall,
  ToolExecutionCompleted,
  ToolExecutionError,
  ToolExecutionStarted,
  ToolInputDelta,
  ToolInputEnd,
  ToolInputStart,
  ToolResult,
  ToolResultMessage,
  UserMessage,
  UserMessageEvent,
  zeroAgentUsage,
  type AgentEvent
} from '@yolk-sdk/agent/protocol'
import { AgentChatAction } from '../../src/chat/chat-actions.ts'
import { initialAgentChatState, reduceAgentChatState } from '../../src/chat/chat-core.ts'
import {
  applyAgentEventToChatMessages,
  buildAgentChatMessages
} from '../../src/chat/chat-messages.ts'
import type { AgentChatMessage, AgentChatState } from '../../src/chat/chat-schemas.ts'
import { chatInvariants } from '../chat-invariants.ts'

// #449: a model tool-input event reached a finished call of its id and moved it back to input
// streaming, and an `AgentError` left a draft streaming; no later event settled either.

const fold = (events: ReadonlyArray<AgentEvent>) =>
  events.reduce<ReadonlyArray<AgentChatMessage>>(
    (messages, event) => applyAgentEventToChatMessages(messages, event, { nowMs: 1 }),
    []
  )

const call = (params: Record<string, string> = {}) =>
  ToolCall.make({ id: 'call_0', name: 'search', params })

/** Each tool part of `call_0`, in chat order, with its state. */
const callStates = (messages: ReadonlyArray<AgentChatMessage>) =>
  messages.flatMap(message =>
    message.parts.flatMap(part =>
      Predicate.isTagged(part, 'ToolCall') && part.call.id === 'call_0'
        ? [{ messageId: message.id, state: part.state._tag, params: part.call.params }]
        : []
    )
  )

const finished = [
  UserMessageEvent.make({ message: UserMessage.make({ content: 'find it' }) }),
  AssistantMessageEvent.make({
    message: AssistantAgentMessage.make({
      parts: [
        AssistantTextPart.make({ content: 'looking' }),
        HostToolCallPart.make({ call: call() })
      ]
    })
  }),
  ToolExecutionStarted.make({ call: call() }),
  ToolExecutionCompleted.make({
    call: call(),
    result: ToolResult.make({ toolCallId: 'call_0', content: 'found' })
  })
]

describe('a finished call stays finished (#449)', () => {
  it('keeps the finished call when a model tool input names its id; the input gets its own part', () => {
    const messages = fold([
      ...finished,
      LLMTextDelta.make({ text: 'and again' }),
      ToolInputStart.make({ id: 'call_0', name: 'search' })
    ])

    const [first, second] = callStates(messages)

    expect(first?.state).toBe('Completed')
    expect(second?.state).toBe('InputStreaming')
    expect(second?.messageId).not.toBe(first?.messageId)
  })

  it('lets a provider reuse the id for a new call: its input reaches the new part only', () => {
    // A provider reusing `call_0` after the first call finished: the new call streams its input
    // and is placed on its own part, while the finished one keeps its result.
    const messages = fold([
      ...finished,
      LLMTextDelta.make({ text: 'and again' }),
      ToolInputStart.make({ id: 'call_0', name: 'search' }),
      ToolInputDelta.make({ id: 'call_0', delta: '{"q":"more"}' }),
      ToolInputEnd.make({ call: call({ q: 'more' }) })
    ])

    expect(callStates(messages).map(({ state, params }) => [state, params])).toEqual([
      ['Completed', {}],
      ['Called', { q: 'more' }]
    ])
    chatInvariants({ chatMessages: messages })
  })

  it('never moves a finished call to Called when only the input end arrives', () => {
    const messages = fold([
      ...finished,
      LLMTextDelta.make({ text: 'and again' }),
      ToolInputEnd.make({ call: call({ q: 'more' }) })
    ])

    expect(callStates(messages).map(({ state }) => state)).toEqual(['Completed', 'Called'])
  })
})

describe('an AgentError settles the stream (#449)', () => {
  it('finishes streaming text and drops tool input that never finished', () => {
    const messages = fold([
      UserMessageEvent.make({ message: UserMessage.make({ content: 'find it' }) }),
      AgentStart.make({}),
      LLMTextDelta.make({ text: 'looking' }),
      ToolInputStart.make({ id: 'call_0', name: 'search' }),
      AgentError.make({ code: 'provider_error', message: 'boom', retryable: true })
    ])

    chatInvariants({ chatMessages: messages }, { settled: true })
    expect(messages.map(message => message.role)).toEqual(['user', 'assistant', 'system'])
    expect(callStates(messages)).toEqual([])
  })
})

const rendered = (messages: ReadonlyArray<AgentChatMessage>) =>
  messages.map(message => [
    message.role,
    message.parts.map(part =>
      Predicate.isTagged(part, 'ToolCall')
        ? ['ToolCall', part.call.id, part.call.params, part.state._tag]
        : Predicate.isTagged(part, 'Text')
          ? ['Text', part.content, part.state]
          : [part._tag]
    )
  ])

const answer = (params: Record<string, string> = {}) =>
  AssistantAgentMessage.make({
    parts: [
      AssistantTextPart.make({ content: 'looking' }),
      HostToolCallPart.make({ call: call(params) })
    ]
  })

const ran = (params: Record<string, string> = {}) => [
  ToolExecutionStarted.make({ call: call(params) }),
  ToolExecutionCompleted.make({
    call: call(params),
    result: ToolResult.make({ toolCallId: 'call_0', content: 'found' })
  })
]

/** The chat `buildAgentChatMessages` builds from what the turn stored. */
const stored = (params: Record<string, string> = {}) =>
  buildAgentChatMessages({
    messages: [
      UserMessage.make({ content: 'find it' }),
      answer(params),
      ToolResultMessage.make({ toolCallId: 'call_0', content: 'found' })
    ],
    userDraft: '',
    assistantDraft: '',
    reasoningDraft: '',
    toolRuns: [],
    error: null
  })

const streamed = (params: Record<string, string> = {}) => [
  LLMTextDelta.make({ text: 'looking' }),
  ToolInputStart.make({ id: 'call_0', name: 'search' }),
  ToolInputDelta.make({ id: 'call_0', delta: '{}' }),
  ToolInputEnd.make({ call: call(params) }),
  AssistantMessageEvent.make({ message: answer(params) })
]

const end = AgentEnd.make({ messages: [answer()], steps: 1, usage: zeroAgentUsage })

describe('the same call arriving after its tool batch (#449 review)', () => {
  const ask = UserMessageEvent.make({ message: UserMessage.make({ content: 'find it' }) })

  it('keeps one finished card and folds as the stored turn builds (batch first)', () => {
    const messages = fold([ask, ...ran(), ...streamed(), end])

    chatInvariants({ chatMessages: messages }, { settled: true })
    expect(callStates(messages).map(({ state }) => state)).toEqual(['Completed'])
    expect(rendered(messages)).toEqual(rendered(stored()))
  })

  it('keeps its result when the batch lands in the streaming draft (mid-stream)', () => {
    const [text, ...rest] = streamed()
    const messages = fold([ask, ...(text === undefined ? [] : [text]), ...ran(), ...rest, end])

    chatInvariants({ chatMessages: messages }, { settled: true })
    expect(callStates(messages).map(({ state }) => state)).toEqual(['Completed'])
    expect(rendered(messages)).toEqual(rendered(stored()))
  })

  it('gives an appended part an id of its own when its message holds the call', () => {
    const [text] = streamed()

    const messages = fold([
      ask,
      ...(text === undefined ? [] : [text]),
      ...ran(),
      ToolInputStart.make({ id: 'call_0', name: 'search' })
    ])

    const ids = messages.flatMap(message => message.parts.map(part => part.id))

    expect(callStates(messages).map(({ state }) => state)).toEqual(['Completed', 'InputStreaming'])
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('folds the same when its events are tagged (the step starts before the batch)', () => {
    const ids = { executionId: 'stream:1:1', executionStep: 1, streamId: 'stream' }

    const events: ReadonlyArray<AgentEvent> = [
      UserMessageEvent.make({ ...ids, message: UserMessage.make({ content: 'find it' }) }),
      AgentStart.make({ streamId: 'stream' }),
      LLMStreamStart.make({ ...ids, step: 1 }),
      ...ran().map(event => ({ ...event, streamId: 'stream' })),
      LLMTextDelta.make({ ...ids, text: 'looking' }),
      ToolInputStart.make({ ...ids, id: 'call_0', name: 'search' }),
      ToolInputEnd.make({ ...ids, call: call() }),
      AssistantMessageEvent.make({ ...ids, message: answer() }),
      AgentEnd.make({ streamId: 'stream', messages: [answer()], steps: 1, usage: zeroAgentUsage })
    ]

    const state = events.reduce(
      (current, event) => reduceAgentChatState(current, AgentChatAction.Event({ event, nowMs: 1 })),
      initialAgentChatState
    )

    chatInvariants(state, { settled: true })
    expect(callStates(state.chatMessages).map(({ state: tag }) => tag)).toEqual(['Completed'])
  })

  it('keeps a reused id with other params as a new call', () => {
    const messages = fold([ask, ...ran(), ...streamed({ q: 'more' })])

    expect(callStates(messages).map(({ state, params }) => [state, params])).toEqual([
      ['Completed', {}],
      ['Called', { q: 'more' }]
    ])
  })

  it('gives an errored call a new part for a reused id, and none for the same call late', () => {
    const errored = [
      ToolExecutionStarted.make({ call: call() }),
      ToolExecutionError.make({ call: call(), message: 'no network', code: 'tool_error' })
    ]

    const reused = fold([ask, ...errored, ...streamed({ q: 'more' })])

    expect(callStates(reused).map(({ state }) => state)).toEqual(['Errored', 'Called'])

    const late = fold([ask, ...errored, ...streamed()])

    expect(callStates(late).map(({ state }) => state)).toEqual(['Errored'])
  })
})

describe('before a turn’s first model step (#449 review)', () => {
  // A host without `LLMStreamStart`: the turn's model events come before any model step starts.
  const earlier = (): AgentChatState => {
    const events: ReadonlyArray<AgentEvent> = [
      UserMessageEvent.make({ message: UserMessage.make({ content: 'find it' }) }),
      AssistantMessageEvent.make({ message: answer() }),
      ...ran(),
      AgentEnd.make({ messages: [answer()], steps: 1, usage: zeroAgentUsage }),
      UserMessageEvent.make({ message: UserMessage.make({ content: 'again' }) }),
      AgentStart.make({})
    ]

    return events.reduce(
      (current, event) => reduceAgentChatState(current, AgentChatAction.Event({ event, nowMs: 1 })),
      initialAgentChatState
    )
  }

  const apply = (state: AgentChatState, events: ReadonlyArray<AgentEvent>) =>
    events.reduce(
      (current, event) => reduceAgentChatState(current, AgentChatAction.Event({ event, nowMs: 1 })),
      state
    )

  it('shows a new call reusing the id an earlier run finished', () => {
    const state = apply(earlier(), [
      ToolInputStart.make({ id: 'call_0', name: 'search' }),
      ToolInputEnd.make({ call: call({ q: 'more' }) })
    ])

    expect(callStates(state.chatMessages).map(({ state: tag, params }) => [tag, params])).toEqual([
      ['Completed', {}],
      ['Called', { q: 'more' }]
    ])
  })

  it('leaves the earlier call as it is for a replay of it', () => {
    const state = apply(earlier(), [
      ToolInputStart.make({ id: 'call_0', name: 'search' }),
      ToolInputEnd.make({ call: call() })
    ])

    expect(callStates(state.chatMessages).map(({ state: tag }) => tag)).toEqual(['Completed'])
  })
})

// Both tests below guard the settle order of the fix's first version (it settled the stream before
// applying an `AgentAwaitingInput`'s requests, and dropped a request card whose input still
// streamed). They pass on the code before #449's fix too, where no terminal settled anything.
describe('terminals keep the cards still waiting (#449 review)', () => {
  const ask = UserMessageEvent.make({ message: UserMessage.make({ content: 'find it' }) })

  it('keeps an approval card through an AgentError (settle-order guard)', () => {
    const messages = fold([
      ask,
      AssistantMessageEvent.make({ message: answer() }),
      ToolApprovalRequested.make({
        call: call(),
        request: ToolApprovalRequest.make({
          requestId: 'approval:call_0',
          toolCallId: 'call_0',
          call: call(),
          policy: ToolApprovalPolicy.make({ mode: 'manual' })
        })
      }),
      AgentError.make({ code: 'provider_error', message: 'boom', retryable: true })
    ])

    expect(callStates(messages).map(({ state }) => state)).toEqual(['ApprovalRequested'])
  })

  it('shows the request card of a call whose input still streams, where it streamed (settle-order guard)', () => {
    const request = QuestionRequest.make({
      requestId: 'question:call_0',
      toolCallId: 'call_0',
      call: call(),
      questions: [QuestionPrompt.make({ id: 'choice', prompt: 'Go on?' })]
    })

    const before = fold([
      ask,
      LLMTextDelta.make({ text: 'asking' }),
      ToolInputStart.make({ id: 'call_0', name: 'search' })
    ])

    const draft = callStates(before)[0]?.messageId

    const messages = applyAgentEventToChatMessages(
      before,
      AgentAwaitingInput.make({
        requests: [request],
        messages: [answer()],
        steps: 1,
        usage: zeroAgentUsage
      })
    )

    expect(callStates(messages)).toEqual([
      { messageId: draft, state: 'QuestionRequested', params: {} }
    ])
    chatInvariants({ chatMessages: messages }, { settled: true })
  })
})

describe('the fixes the #449 review found (#456)', () => {
  const tagged = (attempt: number) => ({
    executionId: `stream:1:${attempt}`,
    executionStep: 1,
    streamId: 'stream'
  })

  const host = { streamId: 'stream' }

  const reduce = (events: ReadonlyArray<AgentEvent>, state = initialAgentChatState) =>
    events.reduce(
      (current, event) => reduceAgentChatState(current, AgentChatAction.Event({ event, nowMs: 1 })),
      state
    )

  const ask = UserMessageEvent.make({ ...host, message: UserMessage.make({ content: 'find it' }) })

  it('a superseded execution rolls back to one part per call (its extra input part goes)', () => {
    // The batch lands in the first execution's draft, whose tool input then appends a part of its
    // own beside the finished one; the retry's start rolls that execution back.
    const state = reduce([
      ask,
      LLMStreamStart.make({ ...tagged(1), step: 1 }),
      LLMTextDelta.make({ ...tagged(1), text: 'looking' }),
      ...ran().map(event => ({ ...event, ...host })),
      ToolInputStart.make({ ...tagged(1), id: 'call_0', name: 'search' }),
      LLMStreamStart.make({ ...tagged(2), step: 1 })
    ])

    chatInvariants(state)
    expect(callStates(state.chatMessages).map(({ state: tag }) => tag)).toEqual(['Completed'])
  })

  it('shows a call once when an untagged retry of its step places it again', () => {
    const attempt = (text: string) => [
      LLMStreamStart.make({ ...host, step: 1 }),
      LLMTextDelta.make({ ...host, text }),
      ToolInputStart.make({ ...host, id: 'call_0', name: 'search' }),
      ToolInputEnd.make({ ...host, call: call() }),
      AssistantMessageEvent.make({ ...host, message: answer() })
    ]

    const state = reduce([ask, ...attempt('looking'), ...attempt('looking again')])

    chatInvariants(state)
    expect(callStates(state.chatMessages).map(({ state: tag }) => tag)).toEqual(['Called'])
  })

  it('starts a step whose start it missed before the tool batch delivered ahead of its answer', () => {
    const state = reduce([
      ask,
      AgentStart.make(host),
      ...ran().map(event => ({ ...event, ...host })),
      AssistantMessageEvent.make({ ...tagged(1), message: answer() })
    ])

    chatInvariants(state)
    expect(callStates(state.chatMessages).map(({ state: tag }) => tag)).toEqual(['Completed'])
    expect(state.chatMessages.map(message => message.role)).toEqual(['user', 'assistant'])
  })

  it('never lets a host event naming another call with the id overwrite a finished part', () => {
    const messages = fold([
      UserMessageEvent.make({ message: UserMessage.make({ content: 'find it' }) }),
      AssistantMessageEvent.make({ message: answer() }),
      ...ran(),
      ToolExecutionStarted.make({ call: call({ q: 'more' }) })
    ])

    expect(callStates(messages).map(({ state, params }) => [state, params])).toEqual([
      ['Completed', {}],
      ['Running', { q: 'more' }]
    ])
    chatInvariants({ chatMessages: messages })
  })

  it('a delete forgets the messages it removed: the step start and executions name none', () => {
    const before = reduce([
      ask,
      LLMStreamStart.make({ ...tagged(1), step: 1 }),
      AssistantMessageEvent.make({ ...tagged(1), message: answer() }),
      LLMStreamStart.make({ ...tagged(2), step: 1 })
    ])

    const userId = before.chatMessages[0]?.id ?? ''

    const deleted = reduceAgentChatState(before, AgentChatAction.DeleteRound({ messageId: userId }))

    const named = (deleted.executions ?? []).flatMap(turn =>
      turn.executions.flatMap(execution =>
        execution.output.flatMap(output =>
          Predicate.isTagged(output, 'Message') || Predicate.isTagged(output, 'ToolPart')
            ? [output.messageId]
            : Predicate.isTagged(output, 'After') || Predicate.isTagged(output, 'Until')
              ? Option.toArray(output.messageId)
              : []
        )
      )
    )

    expect(deleted.chatMessages).toEqual([])
    expect(named).toEqual([])
    expect(deleted.stepStart?.after).toEqual(Option.none())
  })
})

describe('model steps that poll the same call (#456 re-review)', () => {
  const host = { streamId: 'stream' }

  const tagged = (step: number) => ({
    executionId: `stream:${step}:1`,
    executionStep: step,
    streamId: 'stream'
  })

  const reduce = (events: ReadonlyArray<AgentEvent>) =>
    events.reduce(
      (current, event) => reduceAgentChatState(current, AgentChatAction.Event({ event, nowMs: 1 })),
      initialAgentChatState
    )

  const poll = call({ q: 'status' })

  // A call-only answer (no text, as a Gateway model answering in JSON gives it).
  const callOnly = AssistantAgentMessage.make({ parts: [HostToolCallPart.make({ call: poll })] })

  const polled = (identity: object) => [
    ToolExecutionStarted.make({ ...identity, call: poll }),
    ToolExecutionCompleted.make({
      ...identity,
      call: poll,
      result: ToolResult.make({ toolCallId: 'call_0', content: 'pending' })
    })
  ]

  const ask = UserMessageEvent.make({ ...host, message: UserMessage.make({ content: 'wait' }) })

  const states = (messages: ReadonlyArray<AgentChatMessage>) =>
    callStates(messages).map(({ messageId, state }) => [messageId, state])

  it("keeps each untagged step's card when call-only answers poll the same call", () => {
    const state = reduce([
      ask,
      LLMStreamStart.make({ ...host, step: 1 }),
      AssistantMessageEvent.make({ ...host, message: callOnly }),
      ...polled(host),
      LLMStreamStart.make({ ...host, step: 2 }),
      AssistantMessageEvent.make({ ...host, message: callOnly })
    ])

    chatInvariants(state, { distinctCalls: false })
    expect(states(state.chatMessages)).toEqual([
      ['message-1-assistant', 'Completed'],
      ['message-3-assistant', 'Called']
    ])
  })

  it("keeps the earlier step's card when a step whose start was missed polls the same call", () => {
    const state = reduce([
      ask,
      LLMStreamStart.make({ ...tagged(1), step: 1 }),
      AssistantMessageEvent.make({ ...tagged(1), message: callOnly }),
      ...polled(host),
      AssistantMessageEvent.make({ ...tagged(2), message: callOnly })
    ])

    expect(states(state.chatMessages)).toEqual([
      ['message-1-assistant', 'Completed'],
      ['message-3-assistant', 'Called']
    ])
  })

  it("keeps an earlier step's card when the step start is unknown (no projection)", () => {
    const messages = fold([
      UserMessageEvent.make({ message: UserMessage.make({ content: 'wait' }) }),
      AssistantMessageEvent.make({ message: callOnly }),
      ...polled({}),
      ToolInputStart.make({ id: 'call_0', name: 'search' }),
      ToolInputEnd.make({ call: poll }),
      AssistantMessageEvent.make({ message: callOnly })
    ])

    expect(states(messages)).toEqual([
      ['message-1-assistant', 'Completed'],
      ['message-3-assistant', 'Called']
    ])
  })

  it("keeps an earlier step's card before a turn's first model step (a turn start, no LLMStreamStart)", () => {
    const state = reduce([
      ask,
      AgentStart.make(host),
      AssistantMessageEvent.make({ ...host, message: callOnly }),
      ...polled(host),
      // The loop streams every call's input (an answer alone would read as a replay of the last).
      ToolInputStart.make({ ...host, id: 'call_0', name: 'search' }),
      ToolInputEnd.make({ ...host, call: poll }),
      AssistantMessageEvent.make({ ...host, message: callOnly })
    ])

    expect(states(state.chatMessages)).toEqual([
      ['message-1-assistant', 'Completed'],
      ['message-3-assistant', 'Called']
    ])
  })
})
