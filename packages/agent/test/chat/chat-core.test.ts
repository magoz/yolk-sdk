import { describe, expect, it } from '@effect/vitest'
import {
  AgentAwaitingInput,
  AgentEnd,
  AgentError,
  AgentFailed,
  agentStatusRetry,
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
  ProviderErrorInfo,
  QuestionAnswer,
  QuestionPrompt,
  QuestionRequest,
  QuestionResponse,
  QuestionRequested,
  SubagentStarted,
  ToolApprovalRequest,
  ToolApprovalResponse,
  ToolCall,
  ToolExecutionCompleted,
  ToolExecutionStarted,
  ToolInputEnd,
  ToolInputStart,
  ToolResult,
  ToolResultMessage,
  UserMessage,
  UserMessageEvent,
  idleAgentStatus,
  makeSubagentTurnId,
  zeroAgentUsage
} from '@yolk-sdk/agent/protocol'
import { emptyHitlPauses, hitlPauseFor } from '../../src/client/hitl-pauses.ts'
import {
  applyAgentEventToChatProjection,
  getAgentChatLiveActivityCount,
  hasAgentChatReasoningSummary,
  initialAgentChatState,
  makeAgentChatEventProjectionState,
  reduceAgentChatState
} from '../../src/chat/chat-core.ts'
import { Predicate } from 'effect'
import { AgentChatAction } from '../../src/chat/chat-actions.ts'
import { buildAgentChatMessages } from '../../src/chat/chat-messages.ts'
import { AgentChatPart, ChatToolState } from '../../src/chat/chat-schemas.ts'

describe('agent chat core', () => {
  it('keeps message and part keys from streaming to stored history across two polls (#508)', () => {
    const user = UserMessage.make({ content: 'check' })
    const call = ToolCall.make({ id: 'poll', name: 'status', params: {} })
    const poll = AssistantAgentMessage.make({ parts: [HostToolCallPart.make({ call })] })
    const result = ToolResult.make({ toolCallId: call.id, content: 'ok' })
    const storedResult = ToolResultMessage.make({ toolCallId: call.id, content: 'ok' })

    const answer = AssistantAgentMessage.make({
      parts: [
        AssistantReasoningPart.make({ text: 'thought' }),
        AssistantTextPart.make({ content: 'done' })
      ]
    })

    const events = [
      UserMessageEvent.make({ message: user }),
      ...[1, 2].flatMap(step => [
        LLMStreamStart.make({ step }),
        ToolInputEnd.make({ call }),
        AssistantMessageEvent.make({ message: poll }),
        ToolExecutionCompleted.make({ call, result })
      ]),
      LLMStreamStart.make({ step: 3 }),
      LLMReasoningDelta.make({ text: 'thought' }),
      LLMTextDelta.make({ text: 'done' })
    ]

    const live = events.reduce(
      (state, event) => applyAgentEventToChatProjection(state, event),
      makeAgentChatEventProjectionState()
    )

    const final = applyAgentEventToChatProjection(
      live,
      AssistantMessageEvent.make({ message: answer })
    )

    const stored = buildAgentChatMessages({
      messages: [user, poll, storedResult, poll, storedResult, answer],
      userDraft: '',
      assistantDraft: '',
      reasoningDraft: '',
      toolRuns: [],
      error: null
    })

    const keys = (rows: typeof stored) =>
      rows.map(row => [row.id, ...row.parts.map(part => part.id)])

    expect(stored.map(row => row.sequence)).toEqual([0, 1, 3, 5])
    expect(keys(live.chatMessages)).toEqual(keys(stored))
    expect(keys(final.chatMessages)).toEqual(keys(stored))
  })

  it('keeps earlier output once when a steer gets an empty assistant answer (#455)', () => {
    const answer = AssistantAgentMessage.make({
      parts: [AssistantTextPart.make({ content: 'one' })]
    })

    const empty = AssistantAgentMessage.make({ parts: [] })

    const state = [
      AgentStart.make({}),
      LLMStreamStart.make({ step: 1 }),
      AssistantMessageEvent.make({ message: answer }),
      UserMessageEvent.make({ message: UserMessage.make({ content: 'steer' }) }),
      LLMStreamStart.make({ step: 2 }),
      AssistantMessageEvent.make({ message: empty }),
      AgentEnd.make({ steps: 2, messages: [answer, empty], usage: zeroAgentUsage })
    ].reduce(
      (current, event) => applyAgentEventToChatProjection(current, event),
      makeAgentChatEventProjectionState()
    )

    expect(state.chatMessages.map(row => row.role)).toEqual(['assistant', 'user'])
  })

  it('submits user messages through the headless reducer', () => {
    const message = UserMessage.make({ content: 'hello' })
    const state = reduceAgentChatState(initialAgentChatState, AgentChatAction.Submit({ message }))

    expect(state.status._tag).toBe('Working')
    expect(state.chatMessages.map(chatMessage => chatMessage.role)).toEqual(['user'])
  })

  it('stores typed retry and error events on chat state', () => {
    const provider = ProviderErrorInfo.make({
      provider: 'anthropic',
      kind: 'overloaded',
      status: 529
    })

    const retry = AgentRetry.make({
      attempt: 1,
      reason: 'overloaded',
      delayMs: 2000,
      message: 'overloaded',
      provider
    })

    const error = AgentError.make({
      code: 'overloaded',
      message: 'provider overloaded',
      retryable: true,
      provider
    })

    const retrying = reduceAgentChatState(
      initialAgentChatState,
      AgentChatAction.Event({ event: retry })
    )

    const failed = reduceAgentChatState(retrying, AgentChatAction.Event({ event: error }))

    expect(agentStatusRetry(retrying.status)).toEqual(retry)
    expect(failed.status).toEqual(AgentFailed.make({ message: 'provider overloaded', error }))
  })

  it('detects streaming reasoning summaries', () => {
    const state = reduceAgentChatState(
      initialAgentChatState,
      AgentChatAction.Event({ event: LLMReasoningDelta.make({ text: 'Need a tool.' }) })
    )

    expect(hasAgentChatReasoningSummary(state)).toBe(true)
  })

  it('applies text stream events directly to chat parts', () => {
    const state = [LLMTextDelta.make({ text: 'hel' }), LLMTextDelta.make({ text: 'lo' })].reduce(
      (current, event) => reduceAgentChatState(current, AgentChatAction.Event({ event })),
      initialAgentChatState
    )

    expect(state.chatMessages).toEqual([
      {
        id: 'message-0-assistant',
        roundId: 'round-0',
        sequence: 0,
        role: 'assistant',
        parts: [
          AgentChatPart.Text({
            id: 'message-0-assistant-text-0',
            content: 'hello',
            state: 'streaming'
          })
        ]
      }
    ])
  })

  it('ignores duplicate events with the same event id', () => {
    const state = [
      LLMTextDelta.make({ eventId: 'workflow:1:0', text: 'hel' }),
      LLMTextDelta.make({ eventId: 'workflow:1:0', text: 'hel' }),
      LLMTextDelta.make({ eventId: 'workflow:1:1', text: 'lo' })
    ].reduce(
      (current, event) => reduceAgentChatState(current, AgentChatAction.Event({ event })),
      initialAgentChatState
    )

    expect([...state.seenEventIds].sort()).toEqual(['workflow:1:0', 'workflow:1:1'])
    expect(state.chatMessages[0]?.parts).toEqual([
      AgentChatPart.Text({ id: 'message-0-assistant-text-0', content: 'hello', state: 'streaming' })
    ])
  })

  it('dedupes text deltas in replay-safe chat projection state', () => {
    const state = [
      LLMTextDelta.make({ eventId: 'workflow:1:0', text: 'hel' }),
      LLMTextDelta.make({ eventId: 'workflow:1:0', text: 'hel' }),
      LLMTextDelta.make({ eventId: 'workflow:1:1', text: 'lo' })
    ].reduce(
      (current, event) => applyAgentEventToChatProjection(current, event),
      makeAgentChatEventProjectionState()
    )

    expect([...state.seenEventIds].sort()).toEqual(['workflow:1:0', 'workflow:1:1'])
    expect(state.chatMessages[0]?.parts).toEqual([
      AgentChatPart.Text({ id: 'message-0-assistant-text-0', content: 'hello', state: 'streaming' })
    ])
  })

  it('replaces a superseded model-step execution with the one that streams next', () => {
    const state = [
      LLMStreamStart.make({ eventId: 'workflow:1:0:step-1:1', step: 1 }),
      LLMReasoningDelta.make({ eventId: 'workflow:1:1:step-1:1', text: 'Thin' }),
      LLMTextDelta.make({ eventId: 'workflow:1:2:step-1:1', text: 'Hel' }),
      ToolInputStart.make({ eventId: 'workflow:1:3:step-1:1', id: 'call_1', name: 'weather' }),
      LLMStreamStart.make({ eventId: 'workflow:1:0:step-1:2', step: 1 }),
      LLMTextDelta.make({ eventId: 'workflow:1:1:step-1:2', text: 'Sorry' })
    ].reduce(
      (current, event) => applyAgentEventToChatProjection(current, event),
      makeAgentChatEventProjectionState()
    )

    expect(state.chatMessages).toHaveLength(1)
    expect(state.chatMessages[0]?.parts).toEqual([
      AgentChatPart.Text({ id: 'message-0-assistant-text-0', content: 'Sorry', state: 'streaming' })
    ])
  })

  it('keeps finished assistant messages when the next model stream starts', () => {
    const message = AssistantAgentMessage.make({
      parts: [AssistantTextPart.make({ content: 'done' })]
    })

    const settled = [
      LLMStreamStart.make({ step: 1 }),
      LLMTextDelta.make({ text: 'done' }),
      AssistantMessageEvent.make({ message })
    ].reduce(
      (current, event) => applyAgentEventToChatProjection(current, event),
      makeAgentChatEventProjectionState()
    )

    const next = applyAgentEventToChatProjection(settled, LLMStreamStart.make({ step: 2 }))

    expect(next.chatMessages).toBe(settled.chatMessages)
  })

  it('projects promoted durable user messages once across event replay', () => {
    const message = UserMessage.make({
      content: 'Please steer toward the queued follow-up.',
      createdAtMs: 1781260200000,
      author: { displayName: 'Magoz' }
    })

    const event = UserMessageEvent.make({ eventId: 'workflow:1:steer:0', message })

    const state = [event, event].reduce(
      (current, replayedEvent) => applyAgentEventToChatProjection(current, replayedEvent),
      makeAgentChatEventProjectionState()
    )

    expect([...state.seenEventIds].sort()).toEqual(['workflow:1:steer:0'])
    expect(state.chatMessages).toEqual([
      {
        id: 'message-0-user',
        roundId: 'round-0',
        sequence: 0,
        role: 'user',
        createdAtMs: 1781260200000,
        author: { displayName: 'Magoz' },
        parts: [
          AgentChatPart.Text({
            id: 'message-0-user-text',
            content: 'Please steer toward the queued follow-up.',
            state: 'done'
          })
        ]
      }
    ])
  })

  it('dedupes reasoning deltas in replay-safe chat projection state', () => {
    const state = [
      LLMReasoningDelta.make({ eventId: 'workflow:1:0', text: 'Think.' }),
      LLMReasoningDelta.make({ eventId: 'workflow:1:0', text: 'Think.' }),
      LLMReasoningDelta.make({ eventId: 'workflow:1:1', text: ' Done.' })
    ].reduce(
      (current, event) => applyAgentEventToChatProjection(current, event),
      makeAgentChatEventProjectionState()
    )

    expect([...state.seenEventIds].sort()).toEqual(['workflow:1:0', 'workflow:1:1'])
    expect(state.chatMessages[0]?.parts).toEqual([
      AgentChatPart.Reasoning({
        id: 'message-0-reasoning-0',
        text: 'Think. Done.',
        state: 'streaming'
      })
    ])
  })

  it('uses text snapshots when projecting replayed durable deltas', () => {
    const state = [
      LLMTextDelta.make({ eventId: 'workflow:1:0', text: 'hel', textSoFar: 'hel' }),
      LLMTextDelta.make({ eventId: 'workflow:1:1', text: 'hel', textSoFar: 'hel' }),
      LLMTextDelta.make({ eventId: 'workflow:1:2', text: 'lo', textSoFar: 'hello' })
    ].reduce(
      (current, event) => applyAgentEventToChatProjection(current, event),
      makeAgentChatEventProjectionState()
    )

    expect(state.chatMessages[0]?.parts).toEqual([
      AgentChatPart.Text({ id: 'message-0-assistant-text-0', content: 'hello', state: 'streaming' })
    ])
  })

  it('uses reasoning snapshots when projecting replayed durable deltas', () => {
    const state = [
      LLMReasoningDelta.make({ eventId: 'workflow:1:0', text: 'Think', reasoningSoFar: 'Think' }),
      LLMReasoningDelta.make({ eventId: 'workflow:1:1', text: 'Think', reasoningSoFar: 'Think' }),
      LLMReasoningDelta.make({
        eventId: 'workflow:1:2',
        text: ' done',
        reasoningSoFar: 'Think done'
      })
    ].reduce(
      (current, event) => applyAgentEventToChatProjection(current, event),
      makeAgentChatEventProjectionState()
    )

    expect(state.chatMessages[0]?.parts).toEqual([
      AgentChatPart.Reasoning({
        id: 'message-0-reasoning-0',
        text: 'Think done',
        state: 'streaming'
      })
    ])
  })

  it('streams text after reasoning in the same assistant message', () => {
    const state = [
      LLMReasoningDelta.make({ text: 'Thinking.' }),
      LLMTextDelta.make({ text: 'hel' }),
      LLMTextDelta.make({ text: 'lo' })
    ].reduce(
      (current, event) => reduceAgentChatState(current, AgentChatAction.Event({ event })),
      initialAgentChatState
    )

    expect(state.chatMessages).toEqual([
      {
        id: 'message-0-assistant',
        roundId: 'round-0',
        sequence: 0,
        role: 'assistant',
        parts: [
          AgentChatPart.Reasoning({
            id: 'message-0-reasoning-0',
            text: 'Thinking.',
            state: 'streaming'
          }),
          AgentChatPart.Text({
            id: 'message-0-assistant-text-0',
            content: 'hello',
            state: 'streaming'
          })
        ]
      }
    ])
  })

  it('merges final assistant messages with existing streamed tool state', () => {
    const call = ToolCall.make({
      id: 'call_1',
      name: 'web_fetch',
      params: { url: 'https://example.com' }
    })

    const result = ToolResult.make({ toolCallId: call.id, content: 'Example Domain' })

    const state = [
      ToolInputEnd.make({ call }),
      ToolExecutionCompleted.make({ call, result }),
      AssistantMessageEvent.make({
        message: AssistantAgentMessage.make({
          parts: [AssistantTextPart.make({ content: '' }), HostToolCallPart.make({ call })]
        })
      })
    ].reduce(
      (current, event) => reduceAgentChatState(current, AgentChatAction.Event({ event })),
      initialAgentChatState
    )

    expect(state.chatMessages[0]?.parts.at(-1)).toEqual(
      expect.objectContaining({
        id: 'message-0-tool-call-call_1',
        call,
        state: expect.objectContaining(ChatToolState.Completed({ result }))
      })
    )
    expect(Predicate.isTagged(state.chatMessages[0]?.parts.at(-1), 'ToolCall')).toBe(true)
  })

  it('preserves tool execution timing when result event follows completion', () => {
    const call = ToolCall.make({
      id: 'call_1',
      name: 'web_fetch',
      params: { url: 'https://example.com' }
    })

    const result = ToolResult.make({ toolCallId: call.id, content: 'Example Domain' })

    const state = [
      ToolInputEnd.make({ call }),
      ToolExecutionStarted.make({ call }),
      ToolExecutionCompleted.make({ call, result })
    ].reduce(
      (current, event) =>
        reduceAgentChatState(current, AgentChatAction.Event({ event, nowMs: 123 })),
      initialAgentChatState
    )

    const toolPart = state.chatMessages[0]?.parts.find(part => Predicate.isTagged(part, 'ToolCall'))

    expect(toolPart).toMatchObject(
      AgentChatPart.ToolCall({
        id: 'message-0-tool-call-call_1',
        call,
        state: ChatToolState.Completed({ result })
      })
    )

    if (toolPart?._tag !== 'ToolCall' || !Predicate.isTagged(toolPart.state, 'Completed')) {
      throw new Error('Expected completed tool call part')
    }

    expect(toolPart.state.startedAtMs).toBe(123)
    expect(toolPart.state.endedAtMs).toBe(123)
  })

  it('optimistically applies HITL responses', () => {
    const call = ToolCall.make({ id: 'call_question', name: 'question', params: {} })

    const request = QuestionRequest.make({
      requestId: 'question:call_question',
      toolCallId: call.id,
      call,
      questions: [QuestionPrompt.make({ id: 'choice', prompt: 'Pick one' })]
    })

    const response = QuestionResponse.make({
      requestId: request.requestId,
      toolCallId: call.id,
      outcome: 'answered',
      source: 'user',
      answers: [QuestionAnswer.make({ questionId: 'choice', customAnswer: 'A' })]
    })

    const waiting = reduceAgentChatState(
      initialAgentChatState,
      AgentChatAction.Event({ event: QuestionRequested.make({ request }) })
    )

    const submitted = reduceAgentChatState(
      waiting,
      AgentChatAction.SubmitHitlResponse({ response })
    )

    expect(submitted.status._tag).toBe('Working')
    expect(submitted.chatMessages[0]?.parts[0]).toEqual(
      AgentChatPart.ToolCall({
        id: 'message-0-tool-call-call_question',
        call,
        state: ChatToolState.QuestionAnswered({ response, request })
      })
    )
  })

  it('remembers the latest pause of each request, seen or not, and forgets it per stream', () => {
    const call = ToolCall.make({ id: 'call_1', name: 'write', params: {} })

    const request = ToolApprovalRequest.make({
      requestId: 'approval:call_1',
      toolCallId: call.id,
      call
    })

    const paused = (eventId: string) =>
      AgentAwaitingInput.make({
        eventId,
        requests: [request],
        messages: [],
        steps: 1,
        usage: zeroAgentUsage
      })

    const response = ToolApprovalResponse.make({
      requestId: request.requestId,
      toolCallId: call.id,
      decision: 'approved',
      source: 'user'
    })

    // A replay from the start re-reads both pauses, already seen: it ends at the latest.
    const asked = [paused('run:4'), paused('run:9'), paused('run:4'), paused('run:9')].reduce(
      (state, event) => reduceAgentChatState(state, AgentChatAction.Event({ event })),
      reduceAgentChatState(
        initialAgentChatState,
        AgentChatAction.Submit({ message: UserMessage.make({ content: 'go' }) })
      )
    )

    expect(hitlPauseFor(asked.hitlPauses ?? emptyHitlPauses, response)).toBe('run:9')
    expect([...asked.seenEventIds].sort()).toEqual(['run:4', 'run:9'])

    for (const action of [
      AgentChatAction.SubmitHitlResponse({ response }),
      AgentChatAction.Submit({ message: UserMessage.make({ content: 'again' }) })
    ]) {
      expect(reduceAgentChatState(asked, action).hitlPauses).toBeUndefined()
    }
  })

  it('counts active text, tool, and voice work', () => {
    expect(
      getAgentChatLiveActivityCount({
        isTextRunning: true,
        activeToolCallCount: 2,
        isVoiceActive: true
      })
    ).toBe(4)
  })

  it('tracks subagent statuses and settles them when the person stops the turn', () => {
    const started = [
      AgentStart.make({ eventId: 'e0' }),
      SubagentStarted.make({
        eventId: 'e1',
        parentToolCallId: 'call_s',
        subagentTurnId: makeSubagentTurnId('call_s'),
        subagentType: 'research',
        description: 'Look it up',
        model: 'model'
      })
    ].reduce(
      (state, event) => reduceAgentChatState(state, AgentChatAction.Event({ event })),
      initialAgentChatState
    )

    expect(started.subagents.map(entry => entry.status._tag)).toEqual(['Working'])

    const stopped = reduceAgentChatState(started, AgentChatAction.Abort())

    expect(stopped.status).toEqual(idleAgentStatus)
    expect(stopped.subagents.map(entry => entry.status)).toEqual([idleAgentStatus])
  })

  it('clears a failure when the transcript changes without a new turn', () => {
    const failed = reduceAgentChatState(
      initialAgentChatState,
      AgentChatAction.Error({ message: 'network down' })
    )

    expect(failed.status).toEqual(AgentFailed.make({ message: 'network down' }))

    const hydrated = reduceAgentChatState(
      failed,
      AgentChatAction.HydrateMessage({ message: UserMessage.make({ content: 'hi' }) })
    )

    expect(hydrated.status).toEqual(idleAgentStatus)
  })
})
