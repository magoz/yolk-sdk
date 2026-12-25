import { describe, expect, it } from '@effect/vitest'
import {
  AgentAwaitingInput,
  AgentEnd,
  AgentError,
  AgentFailed,
  agentStatusRetry,
  idleAgentStatus,
  AgentRetry,
  AgentStart,
  AssistantAgentMessage,
  AssistantMessageEvent,
  AssistantReasoningPart,
  AssistantTextPart,
  HostToolCallPart,
  LLMReasoningDelta,
  LLMStreamStart,
  LLMTextDelta,
  ToolExecutionCompleted,
  ToolExecutionError,
  ToolExecutionStarted,
  ToolCall,
  ProviderToolResult,
  ProviderErrorInfo,
  QuestionAnswered,
  QuestionPrompt,
  QuestionRequest,
  QuestionRequested,
  QuestionResponse,
  ToolApprovalDenied,
  ToolApprovalRequested,
  ToolInputDelta,
  ToolResult,
  ToolResultMessage,
  ToolInputEnd,
  ToolInputStart,
  UserMessage,
  UserMessageEvent,
  zeroAgentUsage
} from '@yolk-sdk/agent/protocol'
import {
  markAgentAborted,
  markAgentError,
  reduceAgentEvents,
  submitAgentUserMessage
} from '../../src/client'
import { AgentToolRun } from '../../src/client/state.ts'

describe('reduceAgentEvents', () => {
  it('builds client state from streamed events', () => {
    const call = ToolCall.make({ id: 'call_1', name: 'weather', params: {} })
    const result = ToolResult.make({ toolCallId: 'call_1', content: '72F' })

    const message = AssistantAgentMessage.make({
      parts: [AssistantTextPart.make({ content: 'ok' }), HostToolCallPart.make({ call })]
    })

    const toolResultMessage = ToolResultMessage.make({
      toolCallId: call.id,
      content: result.content
    })

    const state = reduceAgentEvents(
      [
        AgentStart.make({}),
        LLMTextDelta.make({ text: 'o' }),
        LLMTextDelta.make({ text: 'k' }),
        ToolInputEnd.make({ call }),
        AssistantMessageEvent.make({ message }),
        ToolExecutionStarted.make({ call }),
        ToolExecutionCompleted.make({ call, result }),
        AgentEnd.make({
          messages: [message, toolResultMessage],
          steps: 1,
          usage: zeroAgentUsage
        })
      ],
      undefined,
      { nowMs: 123 }
    )

    expect(state.status._tag).toBe('Done')
    expect(state.text).toBe('')
    expect(state.liveMessages).toEqual([])
    expect(state.toolRuns).toEqual([
      expect.objectContaining(
        AgentToolRun.Completed({ call, result, startedAtMs: 123, endedAtMs: 123 })
      )
    ])
    expect(state.messages).toEqual([message, toolResultMessage])
  })

  it('keeps tool runs anchored in live messages during active runs', () => {
    const call = ToolCall.make({ id: 'call_1', name: 'weather', params: {} })
    const result = ToolResult.make({ toolCallId: 'call_1', content: '72F' })

    const message = AssistantAgentMessage.make({
      parts: [HostToolCallPart.make({ call })]
    })

    const state = reduceAgentEvents([
      AgentStart.make({}),
      ToolInputEnd.make({ call }),
      AssistantMessageEvent.make({ message }),
      ToolExecutionStarted.make({ call }),
      ToolExecutionCompleted.make({ call, result })
    ])

    expect(state.liveMessages).toEqual([message])
    expect(state.toolRuns).toEqual([
      expect.objectContaining(
        AgentToolRun.Completed({ call, result, startedAtMs: 0, endedAtMs: 0 })
      )
    ])
  })

  it('keeps replayed durable user messages in live turn state once', () => {
    const message = UserMessage.make({ content: 'steer the next step' })
    const event = UserMessageEvent.make({ eventId: 'workflow:1:steer:0', message })
    const state = reduceAgentEvents([AgentStart.make({}), event, event])

    expect(state.liveMessages).toEqual([message])
    expect(state.seenEventIds).toEqual(['workflow:1:steer:0'])
  })

  it('projects rich tool lifecycle states', () => {
    const call = ToolCall.make({
      id: 'call_1',
      name: 'web_fetch',
      params: { url: 'https://e.com' }
    })

    const result = ToolResult.make({ toolCallId: call.id, content: 'Example Domain' })

    const inputStreaming = reduceAgentEvents([
      AgentStart.make({}),
      ToolInputStart.make({ id: call.id, name: call.name }),
      ToolInputDelta.make({ id: call.id, delta: '{"url"' }),
      ToolInputDelta.make({ id: call.id, delta: ':"https://e.com"}' })
    ])

    expect(inputStreaming.toolRuns).toEqual([
      AgentToolRun.InputStreaming({
        id: call.id,
        name: call.name,
        input: '{"url":"https://e.com"}'
      })
    ])

    const approval = reduceAgentEvents([AgentStart.make({}), ToolApprovalRequested.make({ call })])
    expect(approval.toolRuns).toEqual([AgentToolRun.ApprovalRequested({ call })])

    const questionRequest = QuestionRequest.make({
      requestId: 'question:call_1',
      toolCallId: call.id,
      call,
      questions: [QuestionPrompt.make({ id: 'choice', prompt: 'Pick one' })]
    })

    const question = reduceAgentEvents([
      AgentStart.make({}),
      QuestionRequested.make({ request: questionRequest })
    ])

    expect(question.toolRuns).toEqual([
      AgentToolRun.QuestionRequested({ request: questionRequest })
    ])

    const questionResponse = QuestionResponse.make({
      requestId: questionRequest.requestId,
      toolCallId: call.id,
      outcome: 'answered',
      source: 'user'
    })

    const answeredQuestion = reduceAgentEvents([
      AgentStart.make({}),
      QuestionRequested.make({ request: questionRequest }),
      QuestionAnswered.make({ response: questionResponse })
    ])

    expect(answeredQuestion.toolRuns).toEqual([
      AgentToolRun.QuestionAnswered({ response: questionResponse, request: questionRequest })
    ])

    const denied = reduceAgentEvents([
      AgentStart.make({}),
      ToolApprovalRequested.make({ call }),
      ToolApprovalDenied.make({ toolCallId: call.id, reason: 'policy' })
    ])

    expect(denied.toolRuns).toEqual([
      AgentToolRun.Denied({ toolCallId: call.id, reason: 'policy' })
    ])

    const errored = reduceAgentEvents(
      [
        AgentStart.make({}),
        ToolExecutionError.make({ call, message: 'safe failure', code: 'tool_error' })
      ],
      undefined,
      { nowMs: 42 }
    )

    expect(errored.toolRuns).toEqual([
      AgentToolRun.Errored({ call, message: 'safe failure', endedAtMs: 42 })
    ])

    const providerCompleted = reduceAgentEvents([
      AgentStart.make({}),
      ProviderToolResult.make({ call, result })
    ])

    expect(providerCompleted.toolRuns).toEqual([AgentToolRun.ProviderCompleted({ call, result })])
  })

  it('marks client state waiting on HITL input', () => {
    const call = ToolCall.make({ id: 'call_1', name: 'question', params: {} })

    const request = QuestionRequest.make({
      requestId: 'question:call_1',
      toolCallId: call.id,
      call,
      questions: [QuestionPrompt.make({ id: 'choice', prompt: 'Pick one' })]
    })

    const message = AssistantAgentMessage.make({ parts: [HostToolCallPart.make({ call })] })

    const state = reduceAgentEvents([
      AgentStart.make({}),
      AgentAwaitingInput.make({
        requests: [request],
        messages: [message],
        steps: 1,
        usage: zeroAgentUsage
      })
    ])

    expect(state.status._tag).toBe('Blocked')
    expect(state.messages).toEqual([message])
  })

  it('stores in-band agent errors', () => {
    const provider = ProviderErrorInfo.make({ provider: 'openai', kind: 'rate_limit', status: 429 })

    const error = AgentError.make({
      code: 'rate_limit',
      message: 'Provider failed',
      retryable: true,
      provider
    })

    const state = reduceAgentEvents([AgentStart.make({}), error])

    expect(state).toMatchObject({
      status: AgentFailed.make({ message: 'Provider failed', error }),
      toolRuns: []
    })
  })

  it('tracks current retry info until provider output resumes', () => {
    const provider = ProviderErrorInfo.make({
      provider: 'openai',
      kind: 'overloaded',
      status: 529,
      retryAfterMs: 500
    })

    const retry = AgentRetry.make({
      attempt: 1,
      reason: 'overloaded',
      delayMs: 500,
      message: 'overloaded',
      provider
    })

    const retrying = reduceAgentEvents([AgentStart.make({}), retry])

    expect(agentStatusRetry(retrying.status)).toEqual(retry)

    const resumed = reduceAgentEvents([LLMTextDelta.make({ text: 'ok' })], retrying)

    expect(agentStatusRetry(resumed.status)).toBeUndefined()
    expect(resumed.status._tag).toBe('Working')
    expect(resumed.text).toBe('ok')
  })

  // A provider error that cuts a call's streamed input is retried (#514): the retried attempt's
  // input is superseded at `AgentRetry`, so a retry with a new call shows that call alone.
  it('drops a cut call’s streamed input at its retry, leaving only the new call', () => {
    const state = reduceAgentEvents([
      AgentStart.make({}),
      ToolInputStart.make({ id: 'call_1', name: 'lookup' }),
      ToolInputDelta.make({ id: 'call_1', delta: '{"q":' }),
      AgentRetry.make({ attempt: 1, reason: 'overloaded', delayMs: 0, message: 'busy' })
    ])

    expect(state.toolRuns).toEqual([])

    const retried = reduceAgentEvents(
      [
        ToolInputStart.make({ id: 'call_2', name: 'lookup' }),
        ToolInputDelta.make({ id: 'call_2', delta: '{"q":"x"}' })
      ],
      state
    )

    expect(retried.toolRuns).toEqual([
      AgentToolRun.InputStreaming({ id: 'call_2', name: 'lookup', input: '{"q":"x"}' })
    ])
  })

  it('ignores duplicate events with the same event id', () => {
    const state = reduceAgentEvents([
      AgentStart.make({ eventId: 'workflow:1:0' }),
      LLMTextDelta.make({ eventId: 'workflow:1:1', text: 'hel' }),
      LLMTextDelta.make({ eventId: 'workflow:1:1', text: 'hel' }),
      LLMTextDelta.make({ eventId: 'workflow:1:2', text: 'lo' })
    ])

    expect(state.text).toBe('hello')
    expect(state.seenEventIds).toEqual(['workflow:1:0', 'workflow:1:1', 'workflow:1:2'])
  })

  it('discards a superseded model-step execution when the next stream starts', () => {
    const state = reduceAgentEvents([
      AgentStart.make({ eventId: 'workflow:1:0' }),
      LLMStreamStart.make({ eventId: 'workflow:1:1:step-1:1', step: 1 }),
      LLMReasoningDelta.make({ eventId: 'workflow:1:2:step-1:1', text: 'Thin' }),
      LLMTextDelta.make({ eventId: 'workflow:1:3:step-1:1', text: 'Hel' }),
      ToolInputStart.make({ eventId: 'workflow:1:4:step-1:1', id: 'call_1', name: 'weather' }),
      LLMStreamStart.make({ eventId: 'workflow:1:1:step-1:2', step: 1 }),
      LLMTextDelta.make({ eventId: 'workflow:1:2:step-1:2', text: 'Sorry' })
    ])

    expect(state.text).toBe('Sorry')
    expect(state.reasoning).toBe('')
    expect(state.toolRuns).toEqual([])
  })

  it('keeps settled output when the next model stream starts', () => {
    const call = ToolCall.make({ id: 'call_1', name: 'weather', params: {} })

    const message = AssistantAgentMessage.make({
      parts: [AssistantTextPart.make({ content: 'ok' }), HostToolCallPart.make({ call })]
    })

    const settled = reduceAgentEvents([
      LLMStreamStart.make({ step: 1 }),
      LLMTextDelta.make({ text: 'ok' }),
      ToolInputStart.make({ id: call.id, name: call.name }),
      ToolInputEnd.make({ call }),
      AssistantMessageEvent.make({ message })
    ])

    const next = reduceAgentEvents([LLMStreamStart.make({ step: 2 })], settled)

    expect(next.liveMessages).toEqual([message])
    expect(next.toolRuns).toBe(settled.toolRuns)
    expect(next.toolRuns).toEqual([AgentToolRun.InputReady({ call })])
  })

  it('allows duplicate events without event ids', () => {
    const state = reduceAgentEvents([
      AgentStart.make({}),
      LLMTextDelta.make({ text: 'ha' }),
      LLMTextDelta.make({ text: 'ha' })
    ])

    expect(state.text).toBe('haha')
    expect(state.seenEventIds).toEqual([])
  })

  it('marks client state as errored', () => {
    const state = reduceAgentEvents([AgentStart.make({})])

    expect(markAgentError(state)).toMatchObject({
      status: AgentFailed.make({ message: 'Agent request failed' }),
      toolRuns: []
    })
  })

  it('adds submitted user messages to the transcript', () => {
    const message = UserMessage.make({ content: 'hello' })
    const state = submitAgentUserMessage(reduceAgentEvents([]), message)

    expect(state).toMatchObject({
      status: { _tag: 'Working', activity: { _tag: 'Busy' } },
      messages: [message],
      liveMessages: [],
      text: '',
      toolRuns: [],
      reasoning: ''
    })
  })

  it('stores reasoning while streaming and moves final reasoning into messages', () => {
    const message = AssistantAgentMessage.make({
      parts: [
        AssistantReasoningPart.make({ text: 'thinking' }),
        AssistantTextPart.make({ content: 'ok' })
      ]
    })

    const streaming = reduceAgentEvents([
      AgentStart.make({}),
      LLMReasoningDelta.make({ text: 'think' }),
      LLMReasoningDelta.make({ text: 'ing' })
    ])

    expect(streaming.reasoning).toBe('thinking')

    const done = reduceAgentEvents([
      AgentStart.make({}),
      LLMReasoningDelta.make({ text: 'thinking' }),
      AgentEnd.make({ messages: [message], steps: 1, usage: zeroAgentUsage })
    ])

    expect(done.reasoning).toBe('')
    expect(done.messages).toEqual([message])
  })

  it('marks client state as aborted', () => {
    const state = reduceAgentEvents([AgentStart.make({}), LLMTextDelta.make({ text: 'partial' })])

    expect(markAgentAborted(state)).toMatchObject({
      status: idleAgentStatus,
      text: 'partial',
      toolRuns: []
    })
  })
})
