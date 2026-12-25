import { Arbitrary, Match, Predicate, Schema } from 'effect'
import { describe, expect, it } from '@effect/vitest'
import {
  AgentEnd,
  AgentError,
  AgentStart,
  AssistantAgentMessage,
  AssistantTextPart,
  InputCancelled,
  InputRequest,
  InputRequested,
  InputResponse,
  InputSubmitted,
  LLMReasoningDelta,
  LLMTextDelta,
  QuestionAnswer,
  QuestionAnswered,
  QuestionCancelled,
  QuestionPrompt,
  QuestionRequested,
  QuestionRequest,
  QuestionResponse,
  ToolApprovalDenied,
  ToolApprovalPolicy,
  ToolApprovalRequested,
  ToolCall,
  ToolApprovalRequest,
  ToolExecutionCompleted,
  ToolExecutionError,
  ToolExecutionStarted,
  ToolResult,
  UserMessage,
  inputRequestId,
  zeroAgentUsage,
  type AgentEvent
} from '@yolk-sdk/agent/protocol'
import {
  isActiveToolRun,
  markAgentAborted,
  markAgentError,
  reduceAgentEvents,
  submitAgentUserMessage,
  toolRunsFromHitlRequests
} from '../../src/client'
import { AgentToolRun } from '../../src/client/state.ts'
import {
  makeAgentChatEventProjectionState,
  stepAgentChatProjection
} from '../../src/chat/chat-core.ts'
import { chatInvariants, settlesChat } from '../chat-invariants.ts'
import { propertyOptions } from './property-options'

const terminalKind = Schema.Literals([
  'approvalDenied',
  'questionAnswered',
  'questionCancelled',
  'inputSubmitted',
  'inputCancelled'
])

const terminalKindArbitrary = Arbitrary.schema(terminalKind)

const clientEventKind = Schema.Literals([
  'text',
  'reasoning',
  'approvalRequested',
  'approvalDenied',
  'questionRequested',
  'questionAnswered',
  'questionCancelled',
  'inputRequested',
  'inputSubmitted',
  'inputCancelled',
  'toolStarted',
  'toolCompleted',
  'toolErrored',
  'agentEnd',
  'agentError'
])

const clientEventCase = Schema.Struct({
  kinds: Schema.Array(clientEventKind)
})

const clientEventCaseArbitrary = Arbitrary.schema(clientEventCase)

const clientEventTarget = Schema.Literals(['one', 'two'])

const multiClientEventCommand = Schema.Struct({
  kind: clientEventKind,
  target: clientEventTarget
})

const multiClientEventCase = Schema.Struct({
  commands: Schema.Array(multiClientEventCommand)
})

const multiClientEventCaseArbitrary = Arbitrary.schema(multiClientEventCase)

const call = ToolCall.make({ id: 'call_1', name: 'question', params: {} })

const approvalRequest = ToolApprovalRequest.make({
  requestId: 'approval:call_1',
  toolCallId: call.id,
  call,
  policy: ToolApprovalPolicy.make({ mode: 'manual' })
})

const questionRequest = QuestionRequest.make({
  requestId: 'question:call_1',
  toolCallId: call.id,
  call,
  questions: [QuestionPrompt.make({ id: 'choice', prompt: 'Pick one' })]
})

const answeredResponse = QuestionResponse.make({
  requestId: questionRequest.requestId,
  toolCallId: call.id,
  outcome: 'answered',
  source: 'user',
  answers: [QuestionAnswer.make({ questionId: 'choice', customAnswer: 'A' })]
})

const cancelledResponse = QuestionResponse.make({
  requestId: questionRequest.requestId,
  toolCallId: call.id,
  outcome: 'cancelled',
  source: 'user',
  reason: 'skip'
})

const inputRequest = InputRequest.make({
  requestId: inputRequestId(call),
  toolCallId: call.id,
  call,
  input: { kind: 'text-field' }
})

const inputSubmittedResponse = InputResponse.make({
  requestId: inputRequest.requestId,
  toolCallId: call.id,
  outcome: 'submitted',
  source: 'user',
  data: 'ok'
})

const inputCancelledResponse = InputResponse.make({
  requestId: inputRequest.requestId,
  toolCallId: call.id,
  outcome: 'cancelled',
  source: 'user',
  reason: 'skip'
})

const terminalEvent = (kind: typeof terminalKind.Type) => {
  switch (kind) {
    case 'approvalDenied':
      return ToolApprovalDenied.make({ toolCallId: call.id, reason: 'denied' })
    case 'questionAnswered':
      return QuestionAnswered.make({ response: answeredResponse })
    case 'questionCancelled':
      return QuestionCancelled.make({ response: cancelledResponse })
    case 'inputSubmitted':
      return InputSubmitted.make({ response: inputSubmittedResponse })
    case 'inputCancelled':
      return InputCancelled.make({ response: inputCancelledResponse })
  }
}

const toolResult = ToolResult.make({ toolCallId: call.id, content: 'ok' })

const assistantMessage = AssistantAgentMessage.make({
  parts: [AssistantTextPart.make({ content: 'done' })]
})

const clientEvent = (kind: typeof clientEventKind.Type, index: number): AgentEvent => {
  switch (kind) {
    case 'text':
      return LLMTextDelta.make({ eventId: `event_${index}`, text: 'a' })
    case 'reasoning':
      return LLMReasoningDelta.make({ eventId: `event_${index}`, text: 'r' })
    case 'approvalRequested':
      return ToolApprovalRequested.make({
        eventId: `event_${index}`,
        call,
        request: approvalRequest
      })
    case 'approvalDenied':
      return ToolApprovalDenied.make({
        eventId: `event_${index}`,
        toolCallId: call.id,
        reason: 'denied'
      })
    case 'questionRequested':
      return QuestionRequested.make({ eventId: `event_${index}`, request: questionRequest })
    case 'questionAnswered':
      return QuestionAnswered.make({ eventId: `event_${index}`, response: answeredResponse })
    case 'questionCancelled':
      return QuestionCancelled.make({ eventId: `event_${index}`, response: cancelledResponse })
    case 'inputRequested':
      return InputRequested.make({ eventId: `event_${index}`, request: inputRequest })
    case 'inputSubmitted':
      return InputSubmitted.make({ eventId: `event_${index}`, response: inputSubmittedResponse })
    case 'inputCancelled':
      return InputCancelled.make({ eventId: `event_${index}`, response: inputCancelledResponse })
    case 'toolStarted':
      return ToolExecutionStarted.make({ eventId: `event_${index}`, call })
    case 'toolCompleted':
      return ToolExecutionCompleted.make({ eventId: `event_${index}`, call, result: toolResult })
    case 'toolErrored':
      return ToolExecutionError.make({
        eventId: `event_${index}`,
        call,
        message: 'failed',
        code: 'tool_error'
      })
    case 'agentEnd':
      return AgentEnd.make({
        eventId: `event_${index}`,
        messages: [assistantMessage],
        steps: 1,
        usage: zeroAgentUsage
      })
    case 'agentError':
      return AgentError.make({
        eventId: `event_${index}`,
        code: 'provider_error',
        message: 'failed',
        retryable: true
      })
  }
}

const eventSequence = (kinds: ReadonlyArray<typeof clientEventKind.Type>) => [
  AgentStart.make({ eventId: 'event_start' }),
  ...kinds.map(clientEvent)
]

const toolRunIds = (runs: ReturnType<typeof reduceAgentEvents>['toolRuns']) =>
  runs.map(run =>
    Match.value(run).pipe(
      Match.tag('InputStreaming', current => current.id),
      Match.tag('Denied', current => current.toolCallId),
      Match.tag('QuestionRequested', current => current.request.toolCallId),
      Match.tag('QuestionAnswered', 'QuestionCancelled', current => current.response.toolCallId),
      Match.tag('InputRequested', current => current.request.toolCallId),
      Match.tag('InputSubmitted', 'InputCancelled', current => current.response.toolCallId),
      Match.tag('InteractionRequested', current => current.request.toolCallId),
      Match.tag(
        'InteractionSubmitted',
        'InteractionCancelled',
        current => current.response.toolCallId
      ),
      Match.tag(
        'InputReady',
        'ApprovalRequested',
        'Executing',
        'Completed',
        'Errored',
        'ProviderCompleted',
        current => current.call.id
      ),
      Match.tag('Accepted', () => undefined),
      Match.exhaustive
    )
  )

const callForTarget = (target: typeof clientEventTarget.Type) =>
  target === 'one'
    ? call
    : ToolCall.make({ id: 'call_2', name: 'weather', params: { city: 'Paris' } })

const approvalRequestFor = (target: typeof clientEventTarget.Type) => {
  const targetCall = callForTarget(target)

  return ToolApprovalRequest.make({
    requestId: `approval:${targetCall.id}`,
    toolCallId: targetCall.id,
    call: targetCall,
    policy: ToolApprovalPolicy.make({ mode: 'manual' })
  })
}

const questionRequestFor = (target: typeof clientEventTarget.Type) => {
  const targetCall = callForTarget(target)

  return QuestionRequest.make({
    requestId: `question:${targetCall.id}`,
    toolCallId: targetCall.id,
    call: targetCall,
    questions: [QuestionPrompt.make({ id: 'choice', prompt: 'Pick one' })]
  })
}

const answeredResponseFor = (target: typeof clientEventTarget.Type) => {
  const request = questionRequestFor(target)

  return QuestionResponse.make({
    requestId: request.requestId,
    toolCallId: request.toolCallId,
    outcome: 'answered',
    source: 'user',
    answers: [QuestionAnswer.make({ questionId: 'choice', customAnswer: 'A' })]
  })
}

const cancelledResponseFor = (target: typeof clientEventTarget.Type) => {
  const request = questionRequestFor(target)

  return QuestionResponse.make({
    requestId: request.requestId,
    toolCallId: request.toolCallId,
    outcome: 'cancelled',
    source: 'user',
    reason: 'skip'
  })
}

const inputRequestFor = (target: typeof clientEventTarget.Type) => {
  const targetCall = callForTarget(target)

  return InputRequest.make({
    requestId: inputRequestId(targetCall),
    toolCallId: targetCall.id,
    call: targetCall,
    input: { kind: 'text-field' }
  })
}

const inputSubmittedResponseFor = (target: typeof clientEventTarget.Type) => {
  const request = inputRequestFor(target)

  return InputResponse.make({
    requestId: request.requestId,
    toolCallId: request.toolCallId,
    outcome: 'submitted',
    source: 'user',
    data: 'ok'
  })
}

const inputCancelledResponseFor = (target: typeof clientEventTarget.Type) => {
  const request = inputRequestFor(target)

  return InputResponse.make({
    requestId: request.requestId,
    toolCallId: request.toolCallId,
    outcome: 'cancelled',
    source: 'user',
    reason: 'skip'
  })
}

const toolResultFor = (target: typeof clientEventTarget.Type) =>
  ToolResult.make({ toolCallId: callForTarget(target).id, content: 'ok' })

const multiClientEvent = (
  command: typeof multiClientEventCommand.Type,
  index: number
): AgentEvent => {
  const targetCall = callForTarget(command.target)
  const eventId = `multi_event_${index}`

  switch (command.kind) {
    case 'text':
      return LLMTextDelta.make({ eventId, text: 'a' })
    case 'reasoning':
      return LLMReasoningDelta.make({ eventId, text: 'r' })
    case 'approvalRequested':
      return ToolApprovalRequested.make({
        eventId,
        call: targetCall,
        request: approvalRequestFor(command.target)
      })
    case 'approvalDenied':
      return ToolApprovalDenied.make({ eventId, toolCallId: targetCall.id, reason: 'denied' })
    case 'questionRequested':
      return QuestionRequested.make({ eventId, request: questionRequestFor(command.target) })
    case 'questionAnswered':
      return QuestionAnswered.make({ eventId, response: answeredResponseFor(command.target) })
    case 'questionCancelled':
      return QuestionCancelled.make({ eventId, response: cancelledResponseFor(command.target) })
    case 'inputRequested':
      return InputRequested.make({ eventId, request: inputRequestFor(command.target) })
    case 'inputSubmitted':
      return InputSubmitted.make({ eventId, response: inputSubmittedResponseFor(command.target) })
    case 'inputCancelled':
      return InputCancelled.make({ eventId, response: inputCancelledResponseFor(command.target) })
    case 'toolStarted':
      return ToolExecutionStarted.make({ eventId, call: targetCall })
    case 'toolCompleted':
      return ToolExecutionCompleted.make({
        eventId,
        call: targetCall,
        result: toolResultFor(command.target)
      })
    case 'toolErrored':
      return ToolExecutionError.make({
        eventId,
        call: targetCall,
        message: 'failed',
        code: 'tool_error'
      })
    case 'agentEnd':
      return AgentEnd.make({
        eventId,
        messages: [assistantMessage],
        steps: 1,
        usage: zeroAgentUsage
      })
    case 'agentError':
      return AgentError.make({
        eventId,
        code: 'provider_error',
        message: 'failed',
        retryable: true
      })
  }
}

/** Folds the events through the chat projection too, checking the chat after every step. */
const foldChatChecked = (events: ReadonlyArray<AgentEvent>) =>
  events.reduce((projection, event) => {
    const next = stepAgentChatProjection(projection, event, { nowMs: 1 }).projection

    chatInvariants(next, { settled: settlesChat(projection, event) })

    return next
  }, makeAgentChatEventProjectionState())

const isTerminalToolRun = (run: ReturnType<typeof reduceAgentEvents>['toolRuns'][number]) =>
  !isActiveToolRun(run)

describe('client HITL property tests', () => {
  it('hydrates active tool runs from HITL requests', () => {
    expect(toolRunsFromHitlRequests([approvalRequest, questionRequest])).toEqual([
      AgentToolRun.ApprovalRequested({ call, request: approvalRequest }),
      AgentToolRun.QuestionRequested({ request: questionRequest })
    ])
  })

  it.prop(
    'terminal HITL states are inactive and unique by tool call',
    [terminalKindArbitrary],
    ([kind]) => {
      const state = reduceAgentEvents([
        AgentStart.make({}),
        // A denial answers only an approval, so for a denial the approval is asked last.
        ...(kind === 'approvalDenied'
          ? [
              QuestionRequested.make({ request: questionRequest }),
              ToolApprovalRequested.make({ call, request: approvalRequest })
            ]
          : [
              ToolApprovalRequested.make({ call, request: approvalRequest }),
              QuestionRequested.make({ request: questionRequest })
            ]),
        // An answer acts on the run holding its request: an input answer needs its request asked.
        ...(kind === 'inputSubmitted' || kind === 'inputCancelled'
          ? [InputRequested.make({ request: inputRequest })]
          : []),
        terminalEvent(kind),
        terminalEvent(kind)
      ])

      expect(state.toolRuns).toHaveLength(1)
      expect(state.toolRuns[0]?._tag).toBe(
        Match.value(kind).pipe(
          Match.when('approvalDenied', () => 'Denied'),
          Match.when('questionAnswered', () => 'QuestionAnswered'),
          Match.when('questionCancelled', () => 'QuestionCancelled'),
          Match.when('inputSubmitted', () => 'InputSubmitted'),
          Match.when('inputCancelled', () => 'InputCancelled'),
          Match.exhaustive
        )
      )
    },
    propertyOptions
  )

  it.prop(
    'generated client event sequences keep tool state legal and dedupe event ids',
    [clientEventCaseArbitrary],
    ([input]) => {
      const events = eventSequence(input.kinds)
      const state = reduceAgentEvents([...events, ...events])

      foldChatChecked([...events, ...events])
      const ids = toolRunIds(state.toolRuns)
      const activeRuns = state.toolRuns.filter(isActiveToolRun)

      expect(new Set(ids).size).toBe(ids.length)
      expect(activeRuns.length).toBeLessThanOrEqual(1)
      expect(state.seenEventIds).toEqual(events.map(event => event.eventId))

      expect(state.text.length).toBeGreaterThanOrEqual(0)
      expect(state.reasoning.length).toBeGreaterThanOrEqual(0)
    },
    propertyOptions
  )

  it.prop(
    'multi-call client event sequences keep tool runs unique and terminal runs inactive',
    [multiClientEventCaseArbitrary],
    ([input]) => {
      const events = [
        AgentStart.make({ eventId: 'multi_event_start' }),
        ...input.commands.slice(0, 64).map(multiClientEvent)
      ]

      const state = reduceAgentEvents([...events, ...events])

      foldChatChecked([...events, ...events])
      const ids = toolRunIds(state.toolRuns)
      const activeRuns = state.toolRuns.filter(isActiveToolRun)
      const terminalTurns = state.toolRuns.filter(isTerminalToolRun)

      expect(new Set(ids).size).toBe(ids.length)
      expect(activeRuns.length).toBeLessThanOrEqual(ids.length)
      expect(terminalTurns.every(run => !isActiveToolRun(run))).toBe(true)
      expect(state.seenEventIds).toEqual(events.map(event => event.eventId))
    },
    propertyOptions
  )

  it.prop(
    'new submissions and terminal local states prune active runs but keep completed runs',
    [multiClientEventCaseArbitrary],
    ([input]) => {
      const resetEvents = [
        AgentStart.make({ eventId: 'reset_event_start' }),
        ...input.commands.slice(0, 64).map(multiClientEvent)
      ]

      const state = reduceAgentEvents(resetEvents)

      foldChatChecked(resetEvents)

      const completedBefore = state.toolRuns.filter(run => Predicate.isTagged(run, 'Completed'))
      const submitted = submitAgentUserMessage(state, UserMessage.make({ content: 'next' }))
      const errored = markAgentError(state, 'failed')
      const aborted = markAgentAborted(state)

      expect(submitted.status._tag).toBe('Working')
      expect(submitted.seenEventIds).toEqual([])
      expect(submitted.toolRuns).toEqual(completedBefore)
      expect(errored.status._tag).toBe('Failed')
      expect(errored.toolRuns).toEqual(completedBefore)
      expect(aborted.status._tag).toBe('Idle')
      expect(aborted.toolRuns).toEqual(completedBefore)
    },
    propertyOptions
  )
})
