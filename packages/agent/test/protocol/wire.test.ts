import { Effect } from 'effect'
import * as Schema from 'effect/Schema'
import { describe, expect, it } from '@effect/vitest'
import {
  AgentContentCapabilities,
  AgentAwaitingInput,
  AgentEnd,
  AgentError,
  AgentEvent,
  AgentMessage,
  AgentModelCapabilities,
  AgentReasoningEffort,
  AgentRetry,
  AgentStart,
  AgentWebSocketClientMessage,
  AgentWebSocketServerMessage,
  AgentUsage,
  AssistantAgentMessage,
  AssistantMessageEvent,
  AssistantReasoningPart,
  AssistantTextPart,
  AudioPart,
  CompactionEnd,
  CompactionStart,
  Content,
  ContentPart,
  DocumentPart,
  ImagePart,
  LLMReasoningDelta,
  LLMReasoningReplay,
  LLMStreamEnd,
  LLMStreamStart,
  LLMTextDelta,
  HostToolCallPart,
  ProviderToolCallPart,
  ProviderToolResult,
  ProviderToolResultPart,
  QuestionAnswered,
  QuestionAnswer,
  QuestionCancelled,
  QuestionOption,
  QuestionPrompt,
  QuestionRequest,
  QuestionResponse,
  QuestionResponseInput,
  QuestionRequested,
  RedactedReasoningReplay,
  SessionSnapshot,
  SignedReasoningReplay,
  SubagentCompleted,
  SubagentStarted,
  TextPart,
  ToolApprovalDenied,
  ToolApprovalGranted,
  ToolApprovalPolicy,
  ToolApprovalRequested,
  ToolApprovalRequest,
  ToolApprovalResponse,
  ToolApprovalResponseInput,
  ToolCall,
  ToolDef,
  ToolExecutionCompleted,
  ToolExecutionError,
  ToolExecutionStarted,
  ToolInputDelta,
  ToolInputEnd,
  ToolInputStart,
  ToolResult,
  ToolResultMessage,
  StepEnd,
  StepStart,
  UsageUpdate,
  UserInput,
  UserMessage,
  UserMessageEvent,
  addAgentUsage,
  hitlResponseEvent,
  inlineBase64Source,
  PlainHitlResponse,
  plainHitlResponse,
  questionResponseStructuredContent,
  textImageModelCapabilities,
  textImageDocumentModelCapabilities,
  textOnlyModelCapabilities,
  zeroAgentUsage,
  type AgentEvent as AgentEventType,
  type AgentMessage as AgentMessageType
} from '../../src/protocol'

const encodeEvent = Schema.encodeEffect(Schema.fromJsonString(AgentEvent))

const encodeMessage = Schema.encodeEffect(Schema.fromJsonString(AgentMessage))

const encodeClientMessage = Schema.encodeEffect(Schema.fromJsonString(AgentWebSocketClientMessage))

const encodeServerMessage = Schema.encodeEffect(Schema.fromJsonString(AgentWebSocketServerMessage))

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))

const decodeAgentEvent = Schema.decodeUnknownEffect(AgentEvent)

const decodeAgentMessage = Schema.decodeUnknownEffect(AgentMessage)

const decodeClientMessage = Schema.decodeUnknownEffect(AgentWebSocketClientMessage)

const decodeServerMessage = Schema.decodeUnknownEffect(AgentWebSocketServerMessage)

const roundTripEvent = (event: AgentEventType) =>
  Effect.gen(function* () {
    const json = yield* encodeEvent(event)
    const value = yield* decodeJson(json)

    return yield* decodeAgentEvent(value)
  })

const roundTripMessage = (message: AgentMessageType) =>
  Effect.gen(function* () {
    const json = yield* encodeMessage(message)
    const value = yield* decodeJson(json)

    return yield* decodeAgentMessage(value)
  })

describe('protocol wire schemas', () => {
  it.effect('round-trips agent message variants through JSON wire values', () =>
    Effect.gen(function* () {
      const call = ToolCall.make({
        id: 'call_1',
        name: 'web_fetch',
        params: { url: 'https://e.com' }
      })

      const messages: ReadonlyArray<AgentMessageType> = [
        UserMessage.make({
          createdAtMs: 1781260200000,
          author: { displayName: 'Magoz' },
          annotations: {
            source: 'web',
            ui_origin: 'document_toolbar',
            timezone: 'Europe/Madrid',
            locale: 'en-US',
            input_method: 'keyboard',
            message_kind: 'question',
            client_sent_at: '2026-06-12T10:30:00.000Z'
          },
          content: [
            TextPart.make({ text: 'describe' }),
            ImagePart.make({ source: inlineBase64Source('abc'), mimeType: 'image/png' }),
            DocumentPart.make({
              source: inlineBase64Source('ghi='),
              mimeType: 'application/pdf',
              filename: 'brief.pdf'
            }),
            AudioPart.make({ source: inlineBase64Source('def'), mimeType: 'audio/wav' })
          ]
        }),
        AssistantAgentMessage.make({
          createdAtMs: 1781260201000,
          parts: [
            AssistantReasoningPart.make({ text: 'summary' }),
            AssistantTextPart.make({ content: 'ok' }),
            HostToolCallPart.make({ call }),
            ProviderToolCallPart.make({ call }),
            ProviderToolResultPart.make({
              toolCallId: call.id,
              result: ToolResult.make({
                toolCallId: call.id,
                content: 'provider result',
                isError: true
              })
            })
          ]
        }),
        ToolResultMessage.make({
          toolCallId: call.id,
          content: 'result',
          isError: true,
          annotations: { source: 'host_tool' }
        })
      ]

      const decoded = yield* Effect.forEach(messages, roundTripMessage)

      expect(decoded).toEqual(messages)
    })
  )

  it.effect('round-trips all agent event variants through JSON wire values', () =>
    Effect.gen(function* () {
      const call = ToolCall.make({
        id: 'call_1',
        name: 'web_fetch',
        params: { url: 'https://e.com' }
      })

      const result = ToolResult.make({
        toolCallId: call.id,
        content: 'Example Domain',
        isError: true,
        structuredContent: { title: 'Example Domain' }
      })

      const approvalPolicy = ToolApprovalPolicy.make({ mode: 'manual', reason: 'write access' })

      const approvalRequest = ToolApprovalRequest.make({
        requestId: 'approval:call_1',
        toolCallId: call.id,
        call,
        policy: approvalPolicy
      })

      const approvalResponse = ToolApprovalResponse.make({
        requestId: approvalRequest.requestId,
        toolCallId: call.id,
        decision: 'approved',
        source: 'user'
      })

      const denialResponse = ToolApprovalResponse.make({
        requestId: approvalRequest.requestId,
        toolCallId: call.id,
        decision: 'denied',
        source: 'user',
        reason: 'not now'
      })

      const questionRequest = QuestionRequest.make({
        requestId: 'question:call_1',
        toolCallId: call.id,
        call,
        questions: [
          QuestionPrompt.make({
            id: 'choice',
            prompt: 'Pick one',
            options: [QuestionOption.make({ id: 'a', label: 'A' })],
            allowCustom: true
          })
        ]
      })

      const questionResponse = QuestionResponse.make({
        requestId: questionRequest.requestId,
        toolCallId: call.id,
        outcome: 'answered',
        source: 'user',
        answers: [QuestionAnswer.make({ questionId: 'choice', optionIds: ['a'] })]
      })

      const questionCancelled = QuestionResponse.make({
        requestId: questionRequest.requestId,
        toolCallId: call.id,
        outcome: 'cancelled',
        source: 'user',
        reason: 'skip'
      })

      const user = UserMessage.make({
        content: 'steer toward the durable queue',
        createdAtMs: 1781260200000,
        author: { displayName: 'Magoz' }
      })

      const assistant = AssistantAgentMessage.make({
        parts: [AssistantTextPart.make({ content: 'done' }), HostToolCallPart.make({ call })]
      })

      const events: ReadonlyArray<AgentEventType> = [
        AgentStart.make({}),
        AgentError.make({ code: 'provider_error', message: 'slow down', retryable: true }),
        AgentEnd.make({ messages: [assistant], steps: 1, usage: zeroAgentUsage }),
        AgentAwaitingInput.make({
          requests: [approvalRequest],
          messages: [assistant],
          steps: 1,
          usage: zeroAgentUsage
        }),
        UsageUpdate.make({ usage: zeroAgentUsage }),
        AgentRetry.make({ attempt: 1, reason: 'rate_limit', delayMs: 250, message: 'retrying' }),
        CompactionStart.make({ strategy: 'summarize' }),
        CompactionEnd.make({ strategy: 'summarize', beforeTokens: 100, afterTokens: 20 }),
        StepStart.make({ step: 1 }),
        StepEnd.make({ step: 1, reason: 'tool_use' }),
        LLMStreamStart.make({ step: 1 }),
        LLMTextDelta.make({ text: 'hello' }),
        LLMReasoningDelta.make({ text: 'thinking' }),
        LLMReasoningReplay.make({
          replay: SignedReasoningReplay.make({ provider: 'anthropic_claude', signature: 'sig' })
        }),
        LLMReasoningReplay.make({
          replay: RedactedReasoningReplay.make({ provider: 'anthropic_claude', data: 'opaque' })
        }),
        ToolInputStart.make({ id: call.id, name: call.name }),
        ToolInputDelta.make({ id: call.id, delta: '{"url"' }),
        ToolInputEnd.make({ call }),
        LLMStreamEnd.make({ step: 1 }),
        UserMessageEvent.make({
          eventId: 'workflow:1:user-message',
          createdAtMs: 1781260201000,
          message: user
        }),
        AssistantMessageEvent.make({ message: assistant }),
        ToolApprovalRequested.make({ call, request: approvalRequest }),
        ToolApprovalGranted.make({ toolCallId: call.id, response: approvalResponse }),
        ToolApprovalDenied.make({
          toolCallId: call.id,
          reason: 'policy',
          response: denialResponse
        }),
        QuestionRequested.make({ request: questionRequest }),
        QuestionAnswered.make({ response: questionResponse }),
        QuestionCancelled.make({ response: questionCancelled }),
        ToolExecutionStarted.make({ call }),
        ToolExecutionCompleted.make({ call, result }),
        ToolExecutionError.make({ call, message: 'failed safely', code: 'tool_error' }),
        ProviderToolResult.make({ call, result }),
        SubagentStarted.make({
          parentToolCallId: call.id,
          subagentTurnId: 'subagent:call_1',
          subagentType: 'general',
          description: 'inspect bug',
          model: 'gpt-test',
          createdAtMs: 100
        }),
        SubagentCompleted.make({
          parentToolCallId: call.id,
          subagentTurnId: 'subagent:call_1',
          subagentType: 'general',
          description: 'inspect bug',
          model: 'gpt-test',
          status: 'completed',
          durationMs: 25,
          summary: 'done',
          createdAtMs: 125
        })
      ]

      const decoded = yield* Effect.forEach(events, roundTripEvent)

      expect(decoded).toEqual(events)
    })
  )

  it.effect('round-trips optional event identity', () =>
    Effect.gen(function* () {
      const event = LLMTextDelta.make({ eventId: 'workflow:1:0', createdAtMs: 123, text: 'hello' })

      expect(yield* roundTripEvent(event)).toEqual(event)
    })
  )

  it.effect('round-trips the stream end usage mark, and decodes events recorded without it', () =>
    Effect.gen(function* () {
      const marked = LLMStreamEnd.make({ step: 2, usageUnavailable: true })

      expect(yield* encodeEvent(marked)).toBe(
        '{"_tag":"LLMStreamEnd","step":2,"usageUnavailable":true}'
      )
      expect(yield* roundTripEvent(marked)).toEqual(marked)

      const recordedBefore = yield* decodeAgentEvent(
        yield* decodeJson('{"_tag":"LLMStreamEnd","step":2}')
      )

      expect(recordedBefore).toEqual(LLMStreamEnd.make({ step: 2 }))
      expect(yield* encodeEvent(recordedBefore)).toBe('{"_tag":"LLMStreamEnd","step":2}')
    })
  )

  it('creates plain HITL payloads and response events', () => {
    const answered = QuestionResponse.make({
      requestId: 'question:call_1',
      toolCallId: 'call_1',
      outcome: 'answered',
      source: 'user',
      answers: [QuestionAnswer.make({ questionId: 'choice', optionIds: ['a'] })]
    })

    const cancelled = QuestionResponse.make({
      requestId: 'question:call_2',
      toolCallId: 'call_2',
      outcome: 'cancelled',
      source: 'user',
      reason: 'skip'
    })

    const denied = ToolApprovalResponse.make({
      requestId: 'approval:call_3',
      toolCallId: 'call_3',
      decision: 'denied',
      source: 'user',
      reason: 'unsafe'
    })

    expect(plainHitlResponse(answered)).toEqual(
      PlainHitlResponse.QuestionResponse({
        requestId: 'question:call_1',
        toolCallId: 'call_1',
        outcome: 'answered',
        source: 'user',
        answers: [{ questionId: 'choice', optionIds: ['a'] }]
      })
    )
    expect(questionResponseStructuredContent(answered)).toEqual({
      type: 'question_response',
      outcome: 'answered',
      source: 'user',
      answers: [{ questionId: 'choice', optionIds: ['a'] }]
    })
    expect(hitlResponseEvent(answered)._tag).toBe('QuestionAnswered')
    expect(hitlResponseEvent(cancelled)._tag).toBe('QuestionCancelled')
    expect(hitlResponseEvent(denied)).toEqual(
      ToolApprovalDenied.make({ toolCallId: 'call_3', reason: 'unsafe', response: denied })
    )
  })

  it.effect('round-trips session websocket envelope variants', () =>
    Effect.gen(function* () {
      const user = UserMessage.make({ content: 'hello' })

      const approval = ToolApprovalResponse.make({
        requestId: 'approval:call_1',
        toolCallId: 'call_1',
        decision: 'approved',
        source: 'user'
      })

      const question = QuestionResponse.make({
        requestId: 'question:call_1',
        toolCallId: 'call_1',
        outcome: 'answered',
        source: 'user',
        answers: [QuestionAnswer.make({ questionId: 'choice', customAnswer: 'A' })]
      })

      const clientMessages = [
        UserInput.make({ message: user }),
        UserInput.make({
          message: user,
          expectedRevision: 3,
          model: 'gpt-test',
          reasoningEffort: 'medium'
        }),
        ToolApprovalResponseInput.make({ response: approval, expectedRevision: 4 }),
        QuestionResponseInput.make({ response: question, expectedRevision: 5 })
      ]

      const serverMessages = [
        SessionSnapshot.make({ revision: 3, messages: [user] }),
        LLMTextDelta.make({ eventId: 'evt_1', text: 'hi' })
      ]

      const decodedClientMessages = yield* Effect.forEach(clientMessages, message =>
        Effect.gen(function* () {
          const json = yield* encodeClientMessage(message)
          const value = yield* decodeJson(json)

          return yield* decodeClientMessage(value)
        })
      )

      const decodedServerMessages = yield* Effect.forEach(serverMessages, message =>
        Effect.gen(function* () {
          const json = yield* encodeServerMessage(message)
          const value = yield* decodeJson(json)

          return yield* decodeServerMessage(value)
        })
      )

      expect(decodedClientMessages).toEqual(clientMessages)
      expect(decodedServerMessages).toEqual(serverMessages)
    })
  )

  it.effect('round-trips exported tool, content, capability, reasoning, and usage schemas', () =>
    Effect.gen(function* () {
      const call = ToolCall.make({
        id: 'call_1',
        name: 'web_fetch',
        params: { url: 'https://e.com' }
      })

      const def = ToolDef.make({
        name: 'web_fetch',
        description: 'Fetch URL',
        parameters: { type: 'object' },
        approval: ToolApprovalPolicy.make({ mode: 'manual', reason: 'network write' })
      })

      const result = ToolResult.make({
        toolCallId: call.id,
        content: 'ok',
        isError: true,
        structuredContent: { ok: true }
      })

      const content = [
        TextPart.make({ text: 'hi' }),
        DocumentPart.make({
          source: inlineBase64Source('abc='),
          mimeType: 'application/pdf',
          filename: 'brief.pdf'
        }),
        AudioPart.make({ source: inlineBase64Source('abc'), mimeType: 'audio/mpeg' })
      ]

      const capabilities = AgentModelCapabilities.make({
        input: AgentContentCapabilities.make({
          text: true,
          image: true,
          document: true,
          audio: false
        }),
        tools: true,
        reasoning: true
      })

      const usage = addAgentUsage(
        AgentUsage.make({
          input: { total: 10, uncached: 4, cacheRead: 3, cacheWrite: 3 },
          output: { total: 8, text: 5, reasoning: 3 }
        }),
        zeroAgentUsage
      )

      expect(yield* Schema.decodeUnknownEffect(ToolCall)(call)).toEqual(call)
      expect(yield* Schema.decodeUnknownEffect(ToolDef)(def)).toEqual(def)
      expect(yield* Schema.decodeUnknownEffect(ToolResult)(result)).toEqual(result)
      expect(yield* Schema.decodeUnknownEffect(ContentPart)(content[0])).toEqual(content[0])
      expect(yield* Schema.decodeUnknownEffect(Content)(content)).toEqual(content)
      expect(yield* Schema.decodeUnknownEffect(AgentModelCapabilities)(capabilities)).toEqual(
        capabilities
      )

      // Every level decodes, the earlier five included (stored efforts keep decoding).
      for (const effort of ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']) {
        expect(yield* Schema.decodeUnknownEffect(AgentReasoningEffort)(effort)).toBe(effort)
      }

      expect(yield* Schema.decodeUnknownEffect(AgentUsage)(usage)).toEqual(usage)
      expect(textOnlyModelCapabilities.input.image).toBe(false)
      expect(textImageModelCapabilities.input.image).toBe(true)
      expect(textImageDocumentModelCapabilities.input.document).toBe(true)
    })
  )

  it.effect('rejects invalid wire payloads at protocol boundaries', () =>
    Effect.gen(function* () {
      const invalidEvent = yield* decodeAgentEvent({ _tag: 'Nope' }).pipe(Effect.result)

      const emptyToolName = yield* Schema.decodeUnknownEffect(ToolCall)({
        id: 'call_1',
        name: '   ',
        params: {}
      }).pipe(Effect.result)

      const invalidAudio = yield* Schema.decodeUnknownEffect(ContentPart)({
        _tag: 'Audio',
        mimeType: 'audio/flac'
      }).pipe(Effect.result)

      const invalidUsage = yield* Schema.decodeUnknownEffect(AgentUsage)({
        input: { total: '10' },
        output: { total: 0 }
      }).pipe(Effect.result)

      const invalidReasoning = yield* Schema.decodeUnknownEffect(AgentReasoningEffort)(
        'extreme'
      ).pipe(Effect.result)

      const invalidClientEnvelope = yield* decodeClientMessage({
        _tag: 'UserInput',
        message: { _tag: 'Assistant', parts: [] }
      }).pipe(Effect.result)

      const invalidServerEnvelope = yield* decodeServerMessage({
        _tag: 'SessionSnapshot',
        revision: 1,
        messages: [{ _tag: 'Nope' }]
      }).pipe(Effect.result)

      const invalidNestedToolResult = yield* decodeAgentEvent({
        _tag: 'ToolExecutionCompleted',
        call: { id: 'call_1', name: 'web_fetch', params: {} },
        result: { toolCallId: '   ', content: 'ok' }
      }).pipe(Effect.result)

      const subagentCompleted = (status: string) =>
        decodeAgentEvent({
          _tag: 'SubagentCompleted',
          parentToolCallId: 'call_1',
          subagentTurnId: 'subagent_1',
          subagentType: 'general',
          description: 'inspect',
          model: 'gpt-test',
          status,
          durationMs: 10
        }).pipe(Effect.result)

      const validSubagentStatus = yield* subagentCompleted('completed')
      const invalidSubagentStatus = yield* subagentCompleted('cancelled')

      expect(invalidEvent._tag).toBe('Failure')
      expect(emptyToolName._tag).toBe('Failure')
      expect(invalidAudio._tag).toBe('Failure')
      expect(invalidUsage._tag).toBe('Failure')
      expect(invalidReasoning._tag).toBe('Failure')
      expect(invalidClientEnvelope._tag).toBe('Failure')
      expect(invalidServerEnvelope._tag).toBe('Failure')
      expect(invalidNestedToolResult._tag).toBe('Failure')
      expect(validSubagentStatus._tag).toBe('Success')
      expect(invalidSubagentStatus._tag).toBe('Failure')
    })
  )
})
