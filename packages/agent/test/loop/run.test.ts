import { Deferred, Effect, Fiber, Layer, Option, Predicate, Result, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { assert, describe, expect, it } from '@effect/vitest'
import {
  AgentContentCapabilities,
  AssistantAgentMessage,
  assistantContent,
  HostToolCallPart,
  assistantReasoningText,
  CompactionEnd,
  CompactionStart,
  AgentModelCapabilities,
  DocumentPart,
  ImagePart,
  inlineBase64Source,
  makeSubagentTurnId,
  ProviderErrorInfo,
  QuestionAnswer,
  QuestionResponse,
  SignedReasoningReplay,
  ToolCall,
  ToolApprovalPolicy,
  ToolApprovalResponse,
  ToolDef,
  ToolResult,
  ToolResultMessage,
  UserMessage
} from '@yolk-sdk/agent/protocol'
import type { AgentEvent } from '@yolk-sdk/agent/protocol'
import {
  ContextTransformer,
  LLMDone,
  LLMError,
  LLMProvider,
  LLMProviderToolResult,
  LLMReasoningDelta,
  LLMReasoningReplay,
  LLMTextDelta,
  LLMToolInputDelta,
  LLMToolInputStart,
  LLMToolCall,
  LoopConfig,
  run,
  runModelStep,
  runToolBatch,
  ToolError,
  ToolExecutor,
  type LLMRequest,
  type TurnConfig
} from '../../src/loop'
import { FauxProvider, Reply, TestToolExecutor } from '../../src/loop/testing'
import {
  buildAgentChatMessages,
  makeAgentChatEventProjectionState,
  markChatTurnStart,
  stepAgentChatProjectionAll
} from '@yolk-sdk/agent/chat'

const BaseLayer = Layer.mergeAll(ContextTransformer.identity, LoopConfig.defaultLayer)

const failingToolExecutorLayer = Layer.succeed(
  ToolExecutor,
  ToolExecutor.of({
    execute: call =>
      Effect.fail(
        new ToolError({
          tool: call.name,
          message: `Tool failed: ${call.name}`,
          cause: 'execution'
        })
      )
  })
)

const noToolReasoningCapabilities = AgentModelCapabilities.make({
  input: AgentContentCapabilities.make({ text: true, image: false, document: false, audio: false }),
  tools: false,
  reasoning: false
})

/** The paused manual-approval call, as the transcript holds it while the human answers. */
const pausedWeatherCall = AssistantAgentMessage.make({
  parts: [
    HostToolCallPart.make({
      call: ToolCall.make({ id: 'call_1', name: 'weather', params: { city: 'Paris' } })
    })
  ]
})

const assistantMessageFromEvents = (events: ReadonlyArray<AgentEvent>) => {
  const event = events.find(
    (candidate): candidate is Extract<AgentEvent, { readonly _tag: 'AssistantMessage' }> =>
      Predicate.isTagged(candidate, 'AssistantMessage')
  )

  if (event === undefined) {
    throw new Error('Expected assistant message')
  }

  return event.message
}

describe('run', () => {
  it.effect('emits a text-only event sequence', () =>
    Effect.gen(function* () {
      const eventsChunk = yield* run({
        messages: [UserMessage.make({ content: 'hello' })],
        systemPrompt: 'Be brief.',
        tools: [],
        model: 'faux'
      }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(FauxProvider.layer(Reply.text('ok')), TestToolExecutor.layer({})).pipe(
            Layer.provideMerge(BaseLayer)
          )
        )
      )

      const events = Array.from(eventsChunk)
      expect(events.map(event => event._tag)).toEqual([
        'AgentStart',
        'StepStart',
        'LLMStreamStart',
        'LLMTextDelta',
        'LLMTextDelta',
        'LLMStreamEnd',
        'AssistantMessage',
        'StepEnd',
        'AgentEnd'
      ])

      expect(assistantContent(assistantMessageFromEvents(events))).toBe('ok')
    })
  )

  it.effect('forwards the turn cache key on every model request and omits it when unset', () =>
    Effect.gen(function* () {
      const keyed: Array<LLMRequest> = []
      const unkeyed: Array<LLMRequest> = []

      const config = {
        messages: [UserMessage.make({ content: 'hello' })],
        systemPrompt: 'Be brief.',
        tools: [],
        model: 'faux'
      }

      const runWith = (requests: Array<LLMRequest>, turnConfig: TurnConfig) =>
        run(turnConfig).pipe(
          Stream.runCollect,
          Effect.provide(
            Layer.mergeAll(
              FauxProvider.layerWithRequests({
                responses: [
                  Reply.toolCall({ id: 'call_1', name: 'weather', params: {} }),
                  Reply.text('done')
                ],
                requests
              }),
              TestToolExecutor.layer({ weather: 'sunny' })
            ).pipe(Layer.provideMerge(BaseLayer))
          )
        )

      yield* runWith(keyed, { ...config, cacheKey: 'session-1' })
      yield* runWith(unkeyed, config)

      expect(keyed.map(request => request.cacheKey)).toEqual(['session-1', 'session-1'])
      expect(unkeyed).toHaveLength(2)
      expect(unkeyed.every(request => !('cacheKey' in request))).toBe(true)
    })
  )

  it.effect('emits reasoning deltas and stores assistant reasoning', () =>
    Effect.gen(function* () {
      const eventsChunk = yield* run({
        messages: [UserMessage.make({ content: 'hello' })],
        systemPrompt: 'Be brief.',
        tools: [],
        model: 'faux'
      }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(
            FauxProvider.layer(Reply.reasoningText('thinking', 'ok')),
            TestToolExecutor.layer({})
          ).pipe(Layer.provideMerge(BaseLayer))
        )
      )

      const events = Array.from(eventsChunk)
      expect(events.map(event => event._tag)).toEqual([
        'AgentStart',
        'StepStart',
        'LLMStreamStart',
        'LLMReasoningDelta',
        'LLMTextDelta',
        'LLMTextDelta',
        'LLMStreamEnd',
        'AssistantMessage',
        'StepEnd',
        'AgentEnd'
      ])
      const assistant = assistantMessageFromEvents(events)
      expect(assistantContent(assistant)).toBe('ok')
      expect(assistantReasoningText(assistant)).toBe('thinking')
    })
  )

  it.effect('streams reasoning replay state and keeps it on the assistant message', () =>
    Effect.gen(function* () {
      const replay = SignedReasoningReplay.make({ provider: 'anthropic_claude', signature: 'sig' })

      const provider = Layer.succeed(
        LLMProvider,
        LLMProvider.of({
          stream: () =>
            Stream.make(
              LLMReasoningDelta.make({ text: 'thinking' }),
              LLMReasoningReplay.make({ replay }),
              LLMTextDelta.make({ text: 'ok' }),
              LLMDone.make({ stopReason: 'stop', providerStopReason: 'end_turn' })
            )
        })
      )

      const events = Array.from(
        yield* run({
          messages: [UserMessage.make({ content: 'hello' })],
          systemPrompt: 'Be brief.',
          tools: [],
          model: 'faux'
        }).pipe(
          Stream.runCollect,
          Effect.provide(
            Layer.mergeAll(provider, TestToolExecutor.layer({})).pipe(Layer.provideMerge(BaseLayer))
          )
        )
      )

      expect(
        events.find(event => Predicate.isTagged(event, 'LLMStreamEnd'))?.providerStopReason
      ).toBe('end_turn')
      expect(events.map(event => event._tag)).toEqual([
        'AgentStart',
        'StepStart',
        'LLMStreamStart',
        'LLMReasoningDelta',
        'LLMReasoningReplay',
        'LLMTextDelta',
        'LLMStreamEnd',
        'AssistantMessage',
        'StepEnd',
        'AgentEnd'
      ])
      expect(assistantMessageFromEvents(events).parts[0]).toMatchObject({
        _tag: 'Reasoning',
        text: 'thinking',
        replay
      })
    })
  )

  it.effect('emits LLM deltas before provider completes', () =>
    Effect.gen(function* () {
      const streamingProvider = Layer.succeed(
        LLMProvider,
        LLMProvider.of({
          stream: () =>
            Stream.make(LLMTextDelta.make({ text: 'o' })).pipe(Stream.concat(Stream.never))
        })
      )

      const eventsOption = yield* run({
        messages: [UserMessage.make({ content: 'hello' })],
        systemPrompt: 'Be brief.',
        tools: [],
        model: 'faux'
      }).pipe(
        Stream.take(4),
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(streamingProvider, TestToolExecutor.layer({})).pipe(
            Layer.provideMerge(BaseLayer)
          )
        ),
        Effect.timeoutOption('1 second')
      )

      if (Option.isNone(eventsOption)) {
        expect.fail('Expected LLM delta before provider completion')
      }

      const events = Array.from(eventsOption.value)
      expect(events.map(event => event._tag)).toEqual([
        'AgentStart',
        'StepStart',
        'LLMStreamStart',
        'LLMTextDelta'
      ])
      expect(events[3]).toMatchObject({ text: 'o' })
    })
  )

  it.effect('executes tools and continues until stop', () =>
    Effect.gen(function* () {
      const eventsChunk = yield* run({
        messages: [UserMessage.make({ content: 'what is the weather?' })],
        systemPrompt: 'Use tools when useful.',
        tools: [
          ToolDef.make({
            name: 'weather',
            description: 'Get weather.',
            parameters: {}
          })
        ],
        model: 'faux'
      }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(
            FauxProvider.layer(
              Reply.toolCall({ id: 'call_1', name: 'weather', params: { city: 'Paris' } }),
              Reply.text('sunny')
            ),
            TestToolExecutor.layer({ weather: '72F' })
          ).pipe(Layer.provideMerge(BaseLayer))
        )
      )

      const events = Array.from(eventsChunk)
      expect(events.map(event => event._tag)).toEqual([
        'AgentStart',
        'StepStart',
        'LLMStreamStart',
        'ToolInputEnd',
        'LLMStreamEnd',
        'AssistantMessage',
        'ToolExecutionStarted',
        'ToolExecutionCompleted',
        'StepEnd',
        'StepStart',
        'LLMStreamStart',
        'LLMTextDelta',
        'LLMTextDelta',
        'LLMTextDelta',
        'LLMTextDelta',
        'LLMTextDelta',
        'LLMStreamEnd',
        'AssistantMessage',
        'StepEnd',
        'AgentEnd'
      ])

      const agentEnd = events.find(event => Predicate.isTagged(event, 'AgentEnd'))
      expect(agentEnd).toMatchObject({ steps: 2 })
    })
  )

  it.effect('preserves structured tool metadata in events and the next-step transcript', () =>
    Effect.gen(function* () {
      const requests: Array<LLMRequest> = []

      const structuredContent = {
        events: [{ id: 'event-1', subject: 'Planning' }],
        nextCursor: 'cursor-2'
      }

      const executor = Layer.succeed(
        ToolExecutor,
        ToolExecutor.of({
          execute: call =>
            Effect.succeed(
              ToolResult.make({
                toolCallId: call.id,
                content: 'Calendar page loaded.',
                structuredContent
              })
            )
        })
      )

      const eventsChunk = yield* run({
        messages: [UserMessage.make({ content: 'list calendar events' })],
        systemPrompt: 'Use tools when useful.',
        tools: [
          ToolDef.make({
            name: 'calendar',
            description: 'List one calendar page.',
            parameters: {}
          })
        ],
        model: 'faux'
      }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(
            FauxProvider.layerWithRequests({
              responses: [
                Reply.toolCall({ id: 'call_1', name: 'calendar', params: {} }),
                Reply.text('done')
              ],
              requests
            }),
            executor
          ).pipe(Layer.provideMerge(BaseLayer))
        )
      )

      const events = Array.from(eventsChunk)

      const completed = events.find(event => Predicate.isTagged(event, 'ToolExecutionCompleted'))

      expect(completed?.result.structuredContent).toBe(structuredContent)

      const nextStepResult = requests[1]?.messages.find(message =>
        Predicate.isTagged(message, 'ToolResult')
      )

      expect(nextStepResult).toMatchObject({
        toolCallId: 'call_1',
        content: 'Calendar page loaded.',
        structuredContent
      })
    })
  )

  it.effect('pauses before manually approved tool execution', () =>
    Effect.gen(function* () {
      const eventsChunk = yield* run({
        messages: [UserMessage.make({ content: 'what is the weather?' })],
        systemPrompt: 'Use tools when useful.',
        tools: [
          ToolDef.make({
            name: 'weather',
            description: 'Get weather.',
            parameters: {},
            approval: ToolApprovalPolicy.make({ mode: 'manual', reason: 'external lookup' })
          })
        ],
        model: 'faux'
      }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(
            FauxProvider.layer(
              Reply.toolCall({ id: 'call_1', name: 'weather', params: { city: 'Paris' } })
            ),
            TestToolExecutor.layer({ weather: '72F' })
          ).pipe(Layer.provideMerge(BaseLayer))
        )
      )

      const events = Array.from(eventsChunk)
      expect(events.map(event => event._tag)).toEqual([
        'AgentStart',
        'StepStart',
        'LLMStreamStart',
        'ToolInputEnd',
        'LLMStreamEnd',
        'AssistantMessage',
        'ToolApprovalRequested',
        'StepEnd',
        'AgentAwaitingInput'
      ])
      expect(
        events.find(event => Predicate.isTagged(event, 'ToolExecutionStarted'))
      ).toBeUndefined()
      expect(
        events.find(event => Predicate.isTagged(event, 'ToolApprovalRequested'))
      ).toMatchObject({
        request: { requestId: 'approval:call_1', toolCallId: 'call_1' }
      })
    })
  )

  it.effect('executes an approved tool response exactly once', () =>
    Effect.gen(function* () {
      const response = ToolApprovalResponse.make({
        requestId: 'approval:call_1',
        toolCallId: 'call_1',
        decision: 'approved',
        source: 'user'
      })

      // The answer resumes the paused call in the transcript (an answer never settles a call
      // a new model step produces: a provider may reuse call ids).
      const eventsChunk = yield* run({
        messages: [UserMessage.make({ content: 'what is the weather?' }), pausedWeatherCall],
        systemPrompt: 'Use tools when useful.',
        tools: [
          ToolDef.make({
            name: 'weather',
            description: 'Get weather.',
            parameters: {},
            approval: ToolApprovalPolicy.make({ mode: 'manual', reason: 'external lookup' })
          })
        ],
        hitlResponses: [response],
        model: 'faux'
      }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(
            FauxProvider.layer(Reply.text('sunny')),
            TestToolExecutor.layer({ weather: '72F' })
          ).pipe(Layer.provideMerge(BaseLayer))
        )
      )

      const events = Array.from(eventsChunk)
      expect(events.map(event => event._tag)).toContain('ToolApprovalGranted')
      expect(events.map(event => event._tag)).toContain('ToolExecutionStarted')
      expect(
        events.flatMap(event =>
          Predicate.isTagged(event, 'ToolExecutionStarted') ? [event.call.id] : []
        )
      ).toEqual(['call_1'])
      expect(events.find(event => Predicate.isTagged(event, 'AgentEnd'))).toBeDefined()
    })
  )

  it.effect('turns denied approval into a model-visible tool result', () =>
    Effect.gen(function* () {
      const requests: Array<LLMRequest> = []

      const response = ToolApprovalResponse.make({
        requestId: 'approval:call_1',
        toolCallId: 'call_1',
        decision: 'denied',
        source: 'user',
        reason: 'not needed'
      })

      const eventsChunk = yield* run({
        messages: [UserMessage.make({ content: 'what is the weather?' }), pausedWeatherCall],
        systemPrompt: 'Use tools when useful.',
        tools: [
          ToolDef.make({
            name: 'weather',
            description: 'Get weather.',
            parameters: {},
            approval: ToolApprovalPolicy.make({ mode: 'manual', reason: 'external lookup' })
          })
        ],
        hitlResponses: [response],
        model: 'faux'
      }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(
            FauxProvider.layerWithRequests({
              responses: [Reply.text('ok')],
              requests
            }),
            TestToolExecutor.layer({ weather: 'should not run' })
          ).pipe(Layer.provideMerge(BaseLayer))
        )
      )

      const events = Array.from(eventsChunk)
      expect(events.map(event => event._tag)).toContain('ToolApprovalDenied')
      expect(
        events.find(event => Predicate.isTagged(event, 'ToolExecutionStarted'))
      ).toBeUndefined()
      expect(requests[0]?.messages.at(-1)).toMatchObject(
        ToolResultMessage.make({
          toolCallId: 'call_1',
          isError: true,
          content: 'Tool call denied: not needed'
        })
      )
    })
  )

  it.effect('pauses and resumes structured question tool calls', () =>
    Effect.gen(function* () {
      const call = ToolCall.make({
        id: 'call_question',
        name: 'question',
        params: {
          questions: [
            {
              id: 'choice',
              prompt: 'Pick one',
              options: [{ id: 'a', label: 'A' }],
              allowCustom: true
            }
          ]
        }
      })

      const pausedChunk = yield* run({
        messages: [UserMessage.make({ content: 'ask me' })],
        systemPrompt: 'Ask a question.',
        tools: [ToolDef.make({ name: 'question', description: 'Ask.', parameters: {} })],
        model: 'faux'
      }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(FauxProvider.layer(Reply.toolCall(call)), TestToolExecutor.layer({})).pipe(
            Layer.provideMerge(BaseLayer)
          )
        )
      )

      const paused = Array.from(pausedChunk)
      expect(paused.map(event => event._tag)).toContain('QuestionRequested')
      expect(paused.map(event => event._tag)).toContain('AgentAwaitingInput')

      const requests: Array<LLMRequest> = []

      const answer = QuestionResponse.make({
        requestId: 'question:call_question',
        toolCallId: call.id,
        outcome: 'answered',
        source: 'user',
        answers: [QuestionAnswer.make({ questionId: 'choice', optionIds: ['a'] })]
      })

      const resumedChunk = yield* run({
        messages: [UserMessage.make({ content: 'ask me' })],
        systemPrompt: 'Ask a question.',
        tools: [ToolDef.make({ name: 'question', description: 'Ask.', parameters: {} })],
        hitlResponses: [answer],
        model: 'faux'
      }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(
            FauxProvider.layerWithRequests({
              responses: [Reply.toolCall(call), Reply.text('thanks')],
              requests
            }),
            TestToolExecutor.layer({})
          ).pipe(Layer.provideMerge(BaseLayer))
        )
      )

      const resumed = Array.from(resumedChunk)
      const resultMessage = requests[1]?.messages.at(-1)

      if (resultMessage?._tag !== 'ToolResult') {
        throw new Error('Expected tool result message')
      }

      expect(resumed.map(event => event._tag)).toContain('QuestionAnswered')
      expect(resultMessage).toMatchObject({
        toolCallId: 'call_question',
        content:
          "User has answered your question: Pick one: A. Continue with the user's answers in mind."
      })
      expect(resultMessage.structuredContent).toEqual({
        type: 'question_response',
        outcome: 'answered',
        source: 'user',
        answers: [{ questionId: 'choice', optionIds: ['a'] }]
      })
    })
  )

  it.effect(
    'streams provider tool input and preserves provider-executed results without local dispatch',
    () =>
      Effect.gen(function* () {
        const call = ToolCall.make({ id: 'call_1', name: 'web_search', params: { q: 'weather' } })
        const result = ToolResult.make({ toolCallId: call.id, content: 'sunny' })

        const provider = Layer.succeed(
          LLMProvider,
          LLMProvider.of({
            stream: () =>
              Stream.fromIterable([
                LLMToolInputStart.make({ id: call.id, name: call.name }),
                LLMToolInputDelta.make({ id: call.id, delta: '{"q":"weather"}' }),
                LLMProviderToolResult.make({ call, result }),
                LLMDone.make({ stopReason: 'stop' })
              ])
          })
        )

        const eventsChunk = yield* run({
          messages: [UserMessage.make({ content: 'search' })],
          systemPrompt: 'Use hosted tools when useful.',
          tools: [],
          model: 'faux'
        }).pipe(
          Stream.runCollect,
          Effect.provide(
            Layer.mergeAll(provider, TestToolExecutor.layer({ web_search: 'should not run' })).pipe(
              Layer.provideMerge(BaseLayer)
            )
          )
        )

        const events = Array.from(eventsChunk)
        const assistant = assistantMessageFromEvents(events)

        expect(events.map(event => event._tag)).toEqual([
          'AgentStart',
          'StepStart',
          'LLMStreamStart',
          'ToolInputStart',
          'ToolInputDelta',
          'ProviderToolResult',
          'LLMStreamEnd',
          'AssistantMessage',
          'StepEnd',
          'AgentEnd'
        ])
        expect(assistant.parts.map(part => part._tag)).toEqual([
          'ProviderToolCall',
          'ProviderToolResult'
        ])
        expect(
          events.find(event => Predicate.isTagged(event, 'ToolExecutionStarted'))
        ).toBeUndefined()
      })
  )

  it.effect('fails when faux responses are exhausted', () =>
    Effect.gen(function* () {
      const result = yield* run({
        messages: [UserMessage.make({ content: 'loop' })],
        systemPrompt: 'Use tools forever.',
        tools: [ToolDef.make({ name: 'repeat', description: 'Repeat.', parameters: {} })],
        model: 'faux'
      }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(
            FauxProvider.layer(Reply.toolCall({ id: 'call_1', name: 'repeat', params: {} })),
            TestToolExecutor.layer({ repeat: 'again' })
          ).pipe(Layer.provideMerge(BaseLayer))
        ),
        Effect.result
      )

      expect(
        Result.isFailure(result) && Predicate.isTagged(result.failure, 'FauxExhaustedError')
      ).toBe(true)
    })
  )

  it.effect('fails when max steps is reached', () =>
    Effect.gen(function* () {
      const result = yield* run({
        messages: [UserMessage.make({ content: 'loop' })],
        systemPrompt: 'Use tools forever.',
        tools: [ToolDef.make({ name: 'repeat', description: 'Repeat.', parameters: {} })],
        model: 'faux'
      }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(
            FauxProvider.layer(
              Reply.toolCall({ id: 'call_1', name: 'repeat', params: {} }),
              Reply.toolCall({ id: 'call_2', name: 'repeat', params: {} })
            ),
            TestToolExecutor.layer({ repeat: 'again' })
          ).pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                ContextTransformer.identity,
                LoopConfig.layer({
                  maxSteps: 1,
                  maxRetries: 2,
                  retryBaseDelayMs: 1000,
                  toolConcurrency: 4
                })
              )
            )
          )
        ),
        Effect.result
      )

      expect(Result.isFailure(result) && Predicate.isTagged(result.failure, 'AbortError')).toBe(
        true
      )
    })
  )

  it.effect('fails before provider call when input exceeds model capabilities', () =>
    Effect.gen(function* () {
      const requests: Array<LLMRequest> = []

      const result = yield* run({
        messages: [
          UserMessage.make({
            content: [ImagePart.make({ source: inlineBase64Source('abc'), mimeType: 'image/png' })]
          })
        ],
        systemPrompt: 'Be brief.',
        tools: [],
        model: 'faux',
        capabilities: noToolReasoningCapabilities
      }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(
            FauxProvider.layerWithRequests({ responses: [Reply.text('ok')], requests }),
            TestToolExecutor.layer({})
          ).pipe(Layer.provideMerge(BaseLayer))
        ),
        Effect.result
      )

      expect(Result.isFailure(result) && Predicate.isTagged(result.failure, 'LLMError')).toBe(true)
      expect(Result.isFailure(result) && result.failure).toMatchObject({
        cause: 'validation_error',
        message: 'Image input is not supported by this model',
        retryable: false
      })
      expect(requests).toEqual([])
    })
  )

  it.effect('fails before provider call when document input is unsupported', () =>
    Effect.gen(function* () {
      const requests: Array<LLMRequest> = []

      const result = yield* run({
        messages: [
          UserMessage.make({
            content: [
              DocumentPart.make({
                source: inlineBase64Source('abc='),
                mimeType: 'application/pdf',
                filename: 'brief.pdf'
              })
            ]
          })
        ],
        systemPrompt: 'Be brief.',
        tools: [],
        model: 'faux',
        capabilities: noToolReasoningCapabilities
      }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(
            FauxProvider.layerWithRequests({ responses: [Reply.text('ok')], requests }),
            TestToolExecutor.layer({})
          ).pipe(Layer.provideMerge(BaseLayer))
        ),
        Effect.result
      )

      expect(Result.isFailure(result) && Predicate.isTagged(result.failure, 'LLMError')).toBe(true)
      expect(Result.isFailure(result) && result.failure).toMatchObject({
        cause: 'validation_error',
        message: 'Document input is not supported by this model',
        retryable: false
      })
      expect(requests).toEqual([])
    })
  )

  it.effect('fails before provider call when tools are unsupported', () =>
    Effect.gen(function* () {
      const result = yield* run({
        messages: [UserMessage.make({ content: 'hello' })],
        systemPrompt: 'Be brief.',
        tools: [ToolDef.make({ name: 'weather', description: 'Get weather.', parameters: {} })],
        model: 'faux',
        capabilities: noToolReasoningCapabilities
      }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(FauxProvider.layer(Reply.text('ok')), TestToolExecutor.layer({})).pipe(
            Layer.provideMerge(BaseLayer)
          )
        ),
        Effect.result
      )

      expect(Result.isFailure(result) && Predicate.isTagged(result.failure, 'LLMError')).toBe(true)
      expect(Result.isFailure(result) && result.failure).toMatchObject({
        cause: 'validation_error',
        message: 'Tools are not supported by this model'
      })
    })
  )

  it.effect('transforms context before LLM requests', () =>
    Effect.gen(function* () {
      const requests: Array<LLMRequest> = []

      const eventsChunk = yield* run({
        messages: [UserMessage.make({ content: 'hello' })],
        systemPrompt: 'Be brief.',
        tools: [],
        model: 'faux'
      }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(
            FauxProvider.layerWithRequests({ responses: [Reply.text('ok')], requests }),
            TestToolExecutor.layer({})
          ).pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                LoopConfig.defaultLayer,
                Layer.succeed(
                  ContextTransformer,
                  ContextTransformer.of({
                    transform: messages =>
                      Effect.succeed({
                        messages: [UserMessage.make({ content: 'context' }), ...messages],
                        events: []
                      })
                  })
                )
              )
            )
          )
        )
      )

      const events = Array.from(eventsChunk)
      expect(requests).toMatchObject([{ messages: [{ content: 'context' }, { content: 'hello' }] }])
      expect(assistantContent(assistantMessageFromEvents(events))).toBe('ok')
    })
  )

  it.effect('emits context transform lifecycle events', () =>
    Effect.gen(function* () {
      const eventsChunk = yield* run({
        messages: [UserMessage.make({ content: 'hello' })],
        systemPrompt: 'Be brief.',
        tools: [],
        model: 'faux'
      }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(FauxProvider.layer(Reply.text('ok')), TestToolExecutor.layer({})).pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                LoopConfig.defaultLayer,
                Layer.succeed(
                  ContextTransformer,
                  ContextTransformer.of({
                    transform: messages =>
                      Effect.succeed({
                        messages,
                        events: [
                          CompactionStart.make({ strategy: 'test' }),
                          CompactionEnd.make({
                            strategy: 'test',
                            beforeTokens: 100,
                            afterTokens: 50
                          })
                        ]
                      })
                  })
                )
              )
            )
          )
        )
      )

      const events = Array.from(eventsChunk)
      expect(events.map(event => event._tag)).toEqual([
        'AgentStart',
        'StepStart',
        'LLMStreamStart',
        'CompactionStart',
        'CompactionEnd',
        'LLMTextDelta',
        'LLMTextDelta',
        'LLMStreamEnd',
        'AssistantMessage',
        'StepEnd',
        'AgentEnd'
      ])
    })
  )

  it.effect('emits usage updates and final usage totals', () =>
    Effect.gen(function* () {
      const eventsChunk = yield* run({
        messages: [UserMessage.make({ content: 'hello' })],
        systemPrompt: 'Be brief.',
        tools: [],
        model: 'faux'
      }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(
            FauxProvider.layer(Reply.usage({ input: 10, output: 3 })),
            TestToolExecutor.layer({})
          ).pipe(Layer.provideMerge(BaseLayer))
        )
      )

      const events = Array.from(eventsChunk)
      expect(events.map(event => event._tag)).toContain('UsageUpdate')
      expect(events.find(event => Predicate.isTagged(event, 'AgentEnd'))).toMatchObject({
        usage: { input: { total: 10 }, output: { total: 3 } }
      })
    })
  )

  it.effect('retries retryable provider errors before failing the step', () =>
    Effect.gen(function* () {
      let calls = 0

      const provider = Layer.succeed(
        LLMProvider,
        LLMProvider.of({
          stream: () => {
            calls++

            if (calls === 1) {
              return Stream.fail(
                new LLMError({
                  cause: 'rate_limit',
                  message: 'slow down',
                  retryable: true
                })
              )
            }

            return Stream.fromIterable(Reply.text('ok').events)
          }
        })
      )

      const eventsChunk = yield* run({
        messages: [UserMessage.make({ content: 'hello' })],
        systemPrompt: 'Be brief.',
        tools: [],
        model: 'faux'
      }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(provider, TestToolExecutor.layer({})).pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                ContextTransformer.identity,
                LoopConfig.layer({
                  maxSteps: 500,
                  maxRetries: 1,
                  retryBaseDelayMs: 0,
                  toolConcurrency: 4
                })
              )
            )
          )
        )
      )

      const events = Array.from(eventsChunk)
      expect(calls).toBe(2)
      expect(events.find(event => Predicate.isTagged(event, 'AgentRetry'))).toMatchObject({
        attempt: 1,
        reason: 'rate_limit',
        delayMs: 0
      })
      expect(assistantContent(assistantMessageFromEvents(events))).toBe('ok')
    })
  )

  // A call's streamed input is display only: a stream cut mid input is retried like one that sent
  // nothing, and the host, which drops shown input at `AgentRetry`, shows the retry's call alone.
  it.effect('retries a stream cut mid tool input, and the retry’s call stands alone', () =>
    Effect.gen(function* () {
      let calls = 0

      const lookup = ToolDef.make({ name: 'lookup', description: 'Look up.', parameters: {} })
      const retried = ToolCall.make({ id: 'call_2', name: 'lookup', params: { q: 'x' } })

      const provider = Layer.succeed(
        LLMProvider,
        LLMProvider.of({
          stream: () => {
            calls++

            if (calls === 1) {
              return Stream.make(
                LLMToolInputStart.make({ id: 'call_1', name: 'lookup' }),
                LLMToolInputDelta.make({ id: 'call_1', delta: '{"q":' })
              ).pipe(
                Stream.concat(
                  Stream.fail(
                    new LLMError({ cause: 'overloaded', message: 'busy', retryable: true })
                  )
                )
              )
            }

            if (calls === 2) {
              return Stream.make(
                LLMToolInputStart.make({ id: retried.id, name: retried.name }),
                LLMToolInputDelta.make({ id: retried.id, delta: '{"q":"x"}' }),
                LLMToolCall.make({ call: retried }),
                LLMDone.make({ stopReason: 'tool_use' })
              )
            }

            return Stream.fromIterable(Reply.text('found it').events)
          }
        })
      )

      const events = Array.from(
        yield* run({
          messages: [UserMessage.make({ content: 'look it up' })],
          systemPrompt: 'Use tools.',
          tools: [lookup],
          model: 'faux'
        }).pipe(
          Stream.runCollect,
          Effect.provide(
            Layer.mergeAll(provider, TestToolExecutor.layer({ lookup: 'found' })).pipe(
              Layer.provideMerge(
                Layer.mergeAll(
                  ContextTransformer.identity,
                  LoopConfig.layer({
                    maxSteps: 500,
                    maxRetries: 1,
                    retryBaseDelayMs: 0,
                    toolConcurrency: 4
                  })
                )
              )
            )
          )
        )
      )

      expect(calls).toBe(3)
      expect(events.find(event => Predicate.isTagged(event, 'AgentRetry'))).toMatchObject({
        attempt: 1,
        reason: 'overloaded'
      })

      const chat = stepAgentChatProjectionAll(
        markChatTurnStart(
          makeAgentChatEventProjectionState(
            buildAgentChatMessages({
              messages: [],
              userDraft: '',
              assistantDraft: '',
              reasoningDraft: '',
              toolRuns: [],
              error: null
            })
          )
        ),
        events
      ).projection

      const calledIds = chat.chatMessages.flatMap(message =>
        message.parts.flatMap(part => (Predicate.isTagged(part, 'ToolCall') ? [part.call.id] : []))
      )

      expect(calledIds).toEqual([retried.id])
    })
  )

  describe('first-event deadline', () => {
    /** A provider whose stream for each call is `streams[call]`; it records each request. */
    const scripted = (
      streams: ReadonlyArray<Stream.Stream<never> | 'reply'>,
      requests: Array<LLMRequest>
    ) =>
      Layer.succeed(
        LLMProvider,
        LLMProvider.of({
          stream: request => {
            requests.push(request)

            const stream = streams[requests.length - 1] ?? 'reply'

            return stream === 'reply' ? Stream.fromIterable(Reply.text('ok').events) : stream
          }
        })
      )

    const step = (
      provider: Layer.Layer<LLMProvider>,
      settings: { readonly maxRetries: number; readonly firstEventTimeoutMs: number }
    ) =>
      run({
        messages: [UserMessage.make({ content: 'hello' })],
        systemPrompt: 'Be brief.',
        tools: [],
        model: 'faux',
        cacheKey: 'session-1'
      }).pipe(
        Stream.runCollect,
        Effect.map(chunk => Array.from(chunk)),
        Effect.result,
        Effect.provide(
          Layer.mergeAll(provider, TestToolExecutor.layer({})).pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                ContextTransformer.identity,
                LoopConfig.layer({
                  maxSteps: 500,
                  maxRetries: settings.maxRetries,
                  retryBaseDelayMs: 0,
                  toolConcurrency: 4,
                  firstEventTimeoutMs: settings.firstEventTimeoutMs
                })
              )
            )
          )
        )
      )

    it.effect('has no deadline unless the config sets one', () =>
      Effect.gen(function* () {
        const requests: Array<LLMRequest> = []

        // Silent for two minutes (well past the suggested 60 s), then answers.
        const silent = Stream.fromEffect(Effect.sleep('2 minutes')).pipe(
          Stream.drain,
          Stream.concat(Stream.fromIterable(Reply.text('ok').events))
        )

        const provider = Layer.succeed(
          LLMProvider,
          LLMProvider.of({
            stream: request => {
              requests.push(request)

              return silent
            }
          })
        )

        const fiber = yield* run({
          messages: [UserMessage.make({ content: 'hello' })],
          systemPrompt: 'Be brief.',
          tools: [],
          model: 'faux'
        }).pipe(
          Stream.runCollect,
          Effect.provide(
            Layer.mergeAll(provider, TestToolExecutor.layer({})).pipe(
              Layer.provideMerge(
                Layer.mergeAll(
                  ContextTransformer.identity,
                  LoopConfig.layer({
                    maxSteps: 500,
                    maxRetries: 2,
                    retryBaseDelayMs: 0,
                    toolConcurrency: 4
                  })
                )
              )
            )
          ),
          Effect.forkChild
        )

        yield* Effect.yieldNow
        yield* TestClock.adjust('5 minutes')

        const events = Array.from(yield* Fiber.join(fiber))

        expect(requests).toHaveLength(1)
        expect(events.some(event => Predicate.isTagged(event, 'AgentRetry'))).toBe(false)
        expect(assistantContent(assistantMessageFromEvents(events))).toBe('ok')
      })
    )

    it.live('retries a stream that yields nothing in time once, as the same request', () =>
      Effect.gen(function* () {
        const requests: Array<LLMRequest> = []

        const result = yield* step(scripted([Stream.never], requests), {
          maxRetries: 2,
          firstEventTimeoutMs: 50
        })

        assert(Result.isSuccess(result), 'Expected the retry to answer')
        expect(requests).toHaveLength(2)
        expect(requests[1]).toEqual(requests[0])
        // The decorator's own retry: no loop retry event (it logs a warning instead).
        expect(result.success.some(event => Predicate.isTagged(event, 'AgentRetry'))).toBe(false)
        expect(assistantContent(assistantMessageFromEvents(result.success))).toBe('ok')
      })
    )

    it.live('fails non-retryable when the retry stalls too, for a host fallback', () =>
      Effect.gen(function* () {
        const requests: Array<LLMRequest> = []

        const result = yield* step(scripted([Stream.never, Stream.never], requests), {
          maxRetries: 2,
          firstEventTimeoutMs: 50
        })

        assert(Result.isFailure(result), 'Expected the step to fail')
        expect(requests).toHaveLength(2)
        expect(result.failure).toMatchObject({
          _tag: 'LLMError',
          cause: 'provider_error',
          retryable: false,
          responseIssue: 'first_event_timeout',
          firstEventStalls: 2,
          message: expect.stringContaining('2 times')
        })
      })
    )

    it.live("retries a stall itself, apart from the loop's retry budget", () =>
      Effect.gen(function* () {
        const requests: Array<LLMRequest> = []

        const result = yield* step(scripted([Stream.never], requests), {
          maxRetries: 0,
          firstEventTimeoutMs: 50
        })

        // `maxRetries: 0` leaves the loop no retries; the deadline's one is the decorator's.
        expect(requests).toHaveLength(2)
        expect(Result.isSuccess(result)).toBe(true)
      })
    )

    it.live('counts the usage of a stalled attempt once: held back, then dropped', () =>
      Effect.gen(function* () {
        const requests: Array<LLMRequest> = []

        const [usage] = Reply.usage({ input: 10, output: 0 }).events

        // Usage before any output (as Messages' `message_start`), then nothing.
        const stalledAfterUsage = Stream.fromIterable(usage === undefined ? [] : [usage]).pipe(
          Stream.concat(Stream.never)
        )

        const provider = Layer.succeed(
          LLMProvider,
          LLMProvider.of({
            stream: request => {
              requests.push(request)

              return requests.length === 1
                ? stalledAfterUsage
                : Stream.fromIterable(Reply.usage({ input: 10, output: 3 }).events)
            }
          })
        )

        const result = yield* step(provider, { maxRetries: 2, firstEventTimeoutMs: 50 })

        assert(Result.isSuccess(result), 'Expected the retry to answer')
        expect(requests).toHaveLength(2)
        expect(result.success.find(event => Predicate.isTagged(event, 'AgentEnd'))).toMatchObject({
          usage: { input: { total: 10 }, output: { total: 3 } }
        })
      })
    )

    it.live('never cuts a stream once it yielded an event', () =>
      Effect.gen(function* () {
        const requests: Array<LLMRequest> = []

        const [first, ...rest] = Reply.text('ok').events

        // Silent for longer than the deadline, but after its first event.
        const slowAfterFirst = Stream.fromIterable(first === undefined ? [] : [first]).pipe(
          Stream.concat(Stream.fromEffect(Effect.sleep('120 millis')).pipe(Stream.drain)),
          Stream.concat(Stream.fromIterable(rest))
        )

        const provider = Layer.succeed(
          LLMProvider,
          LLMProvider.of({
            stream: request => {
              requests.push(request)

              return slowAfterFirst
            }
          })
        )

        const result = yield* step(provider, { maxRetries: 2, firstEventTimeoutMs: 50 })

        assert(Result.isSuccess(result), 'Expected the slow stream to finish')
        expect(requests).toHaveLength(1)
      })
    )
  })

  it.effect('uses provider retry-after metadata for retry delay', () =>
    Effect.gen(function* () {
      let calls = 0

      const providerInfo = ProviderErrorInfo.make({
        provider: 'openai',
        kind: 'rate_limit',
        status: 429,
        retryAfterMs: 0
      })

      const provider = Layer.succeed(
        LLMProvider,
        LLMProvider.of({
          stream: () => {
            calls++

            return calls === 1
              ? Stream.fail(
                  new LLMError({
                    cause: 'rate_limit',
                    message: 'slow down',
                    retryable: true,
                    provider: providerInfo
                  })
                )
              : Stream.fromIterable(Reply.text('ok').events)
          }
        })
      )

      const eventsChunk = yield* run({
        messages: [UserMessage.make({ content: 'hello' })],
        systemPrompt: 'Be brief.',
        tools: [],
        model: 'faux'
      }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(provider, TestToolExecutor.layer({})).pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                ContextTransformer.identity,
                LoopConfig.layer({
                  maxSteps: 500,
                  maxRetries: 1,
                  retryBaseDelayMs: 999,
                  toolConcurrency: 4
                })
              )
            )
          )
        )
      )

      const events = Array.from(eventsChunk)
      expect(calls).toBe(2)
      expect(events.find(event => Predicate.isTagged(event, 'AgentRetry'))).toMatchObject({
        attempt: 1,
        reason: 'rate_limit',
        delayMs: 0,
        provider: providerInfo
      })
    })
  )

  it.effect('caps default retry attempts at three provider calls', () =>
    Effect.gen(function* () {
      let calls = 0

      const provider = Layer.succeed(
        LLMProvider,
        LLMProvider.of({
          stream: () => {
            calls++

            return Stream.fail(
              new LLMError({
                cause: 'overloaded',
                message: 'provider overloaded',
                retryable: true,
                provider: ProviderErrorInfo.make({ provider: 'anthropic', kind: 'overloaded' })
              })
            )
          }
        })
      )

      const result = yield* run({
        messages: [UserMessage.make({ content: 'hello' })],
        systemPrompt: 'Be brief.',
        tools: [],
        model: 'faux'
      }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(provider, TestToolExecutor.layer({})).pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                ContextTransformer.identity,
                LoopConfig.layer({
                  maxSteps: 500,
                  maxRetries: 2,
                  retryBaseDelayMs: 0,
                  toolConcurrency: 4
                })
              )
            )
          )
        ),
        Effect.result
      )

      expect(calls).toBe(3)
      expect(Result.isFailure(result) && Predicate.isTagged(result.failure, 'LLMError')).toBe(true)
      expect(Result.isFailure(result) && result.failure).toMatchObject({
        cause: 'overloaded',
        retryable: true
      })
    })
  )

  it.effect('does not retry post-emission provider failures', () =>
    Effect.gen(function* () {
      let calls = 0

      const provider = Layer.succeed(
        LLMProvider,
        LLMProvider.of({
          stream: () => {
            calls++

            return Stream.make(LLMTextDelta.make({ text: 'partial' })).pipe(
              Stream.concat(
                Stream.fail(
                  new LLMError({
                    cause: 'rate_limit',
                    message: 'late rate limit',
                    retryable: true,
                    provider: ProviderErrorInfo.make({ provider: 'openai', kind: 'rate_limit' })
                  })
                )
              )
            )
          }
        })
      )

      const result = yield* run({
        messages: [UserMessage.make({ content: 'hello' })],
        systemPrompt: 'Be brief.',
        tools: [],
        model: 'faux'
      }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(provider, TestToolExecutor.layer({})).pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                ContextTransformer.identity,
                LoopConfig.layer({
                  maxSteps: 500,
                  maxRetries: 2,
                  retryBaseDelayMs: 0,
                  toolConcurrency: 4
                })
              )
            )
          )
        ),
        Effect.result
      )

      expect(calls).toBe(1)
      expect(Result.isFailure(result) && Predicate.isTagged(result.failure, 'LLMError')).toBe(true)
      expect(Result.isFailure(result) && result.failure).toMatchObject({
        message: 'late rate limit'
      })
    })
  )

  it.effect('fails an empty provider stream as missing_done', () =>
    Effect.gen(function* () {
      const provider = Layer.succeed(
        LLMProvider,
        LLMProvider.of({
          stream: () => Stream.empty
        })
      )

      const result = yield* run({
        messages: [UserMessage.make({ content: 'hello' })],
        systemPrompt: 'Be brief.',
        tools: [],
        model: 'faux'
      }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(provider, TestToolExecutor.layer({})).pipe(Layer.provideMerge(BaseLayer))
        ),
        Effect.result
      )

      expect(Result.isFailure(result) && Predicate.isTagged(result.failure, 'LLMError')).toBe(true)
      expect(Result.isFailure(result) && result.failure).toMatchObject({
        cause: 'invalid_response',
        retryable: false,
        responseIssue: 'missing_done',
        message: 'Expected exactly one LLM done event, received 0'
      })
    })
  )

  it.effect('fails invalid provider stream without done event', () =>
    Effect.gen(function* () {
      const provider = Layer.succeed(
        LLMProvider,
        LLMProvider.of({
          stream: () => Stream.make(LLMTextDelta.make({ text: 'o' }))
        })
      )

      const result = yield* run({
        messages: [UserMessage.make({ content: 'hello' })],
        systemPrompt: 'Be brief.',
        tools: [],
        model: 'faux'
      }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(provider, TestToolExecutor.layer({})).pipe(Layer.provideMerge(BaseLayer))
        ),
        Effect.result
      )

      expect(Result.isFailure(result) && Predicate.isTagged(result.failure, 'LLMError')).toBe(true)
      expect(Result.isFailure(result) && result.failure).toMatchObject({
        cause: 'invalid_response',
        retryable: false,
        responseIssue: 'missing_done',
        message: 'Expected exactly one LLM done event, received 0'
      })
    })
  )

  it.effect('fails invalid provider done reason', () =>
    Effect.gen(function* () {
      const provider = Layer.succeed(
        LLMProvider,
        LLMProvider.of({
          stream: () =>
            Stream.fromIterable([
              LLMToolCall.make({
                call: ToolCall.make({ id: 'call_1', name: 'weather', params: {} })
              }),
              LLMDone.make({ stopReason: 'stop' })
            ])
        })
      )

      const result = yield* run({
        messages: [UserMessage.make({ content: 'hello' })],
        systemPrompt: 'Be brief.',
        tools: [ToolDef.make({ name: 'weather', description: 'Get weather.', parameters: {} })],
        model: 'faux'
      }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(provider, TestToolExecutor.layer({ weather: '72F' })).pipe(
            Layer.provideMerge(BaseLayer)
          )
        ),
        Effect.result
      )

      expect(Result.isFailure(result) && Predicate.isTagged(result.failure, 'LLMError')).toBe(true)
      expect(Result.isFailure(result) && result.failure).toMatchObject({
        cause: 'invalid_response',
        message: 'LLM done reason must be tool_use'
      })

      expect(Result.isFailure(result)).toBe(true)

      if (Result.isFailure(result)) {
        expect('responseIssue' in result.failure ? result.failure.responseIssue : undefined).toBe(
          undefined
        )
      }
    })
  )

  it.effect('runs one model step without executing requested tools', () =>
    Effect.gen(function* () {
      const eventsChunk = yield* runModelStep({
        messages: [UserMessage.make({ content: 'what is the weather?' })],
        systemPrompt: 'Use tools when useful.',
        tools: [ToolDef.make({ name: 'weather', description: 'Get weather.', parameters: {} })],
        model: 'faux',
        step: 1
      }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(
            FauxProvider.layer(Reply.toolCall({ id: 'call_1', name: 'weather', params: {} })),
            BaseLayer
          )
        )
      )

      const events = Array.from(eventsChunk)
      expect(events.map(event => event._tag)).toEqual([
        'StepStart',
        'LLMStreamStart',
        'ToolInputEnd',
        'LLMStreamEnd',
        'AssistantMessage',
        'StepEnd'
      ])
      expect(events.find(event => Predicate.isTagged(event, 'StepEnd'))).toMatchObject({
        reason: 'tool_use'
      })
    })
  )

  it.effect('runs a tool batch as a separate stateless step', () =>
    Effect.gen(function* () {
      const call = ToolCall.make({ id: 'call_1', name: 'weather', params: { city: 'Paris' } })

      const eventsChunk = yield* runToolBatch({ calls: [call] }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(TestToolExecutor.layer({ weather: '72F' }), LoopConfig.defaultLayer)
        )
      )

      const events = Array.from(eventsChunk)
      expect(events.map(event => event._tag)).toEqual([
        'ToolExecutionStarted',
        'ToolExecutionCompleted'
      ])
      expect(
        events.find(event => Predicate.isTagged(event, 'ToolExecutionCompleted'))
      ).toMatchObject({
        result: { toolCallId: 'call_1', content: '72F' }
      })
    })
  )

  it.effect('turns tool batch failures into model-visible error tool results', () =>
    Effect.gen(function* () {
      const call = ToolCall.make({ id: 'call_1', name: 'weather', params: { city: 'Paris' } })

      const eventsChunk = yield* runToolBatch({ calls: [call] }).pipe(
        Stream.runCollect,
        Effect.provide(Layer.mergeAll(failingToolExecutorLayer, LoopConfig.defaultLayer))
      )

      const events = Array.from(eventsChunk)
      expect(events.map(event => event._tag)).toEqual([
        'ToolExecutionStarted',
        'ToolExecutionError',
        'ToolExecutionCompleted'
      ])
      expect(events.find(event => Predicate.isTagged(event, 'ToolExecutionError'))).toMatchObject({
        call,
        message: 'Tool failed: weather',
        code: 'tool_error'
      })
      expect(
        events.find(event => Predicate.isTagged(event, 'ToolExecutionCompleted'))
      ).toMatchObject({
        call,
        result: {
          toolCallId: call.id,
          content: 'Tool failed: weather',
          isError: true
        }
      })
    })
  )

  it.effect('continues sibling tool calls when one tool fails', () =>
    Effect.gen(function* () {
      const failingCall = ToolCall.make({ id: 'call_fail', name: 'weather', params: {} })
      const successCall = ToolCall.make({ id: 'call_ok', name: 'time', params: {} })

      const executorLayer = Layer.succeed(
        ToolExecutor,
        ToolExecutor.of({
          execute: call =>
            call.id === failingCall.id
              ? Effect.fail(
                  new ToolError({
                    tool: call.name,
                    message: 'Weather unavailable',
                    cause: 'unavailable'
                  })
                )
              : Effect.succeed(ToolResult.make({ toolCallId: call.id, content: 'noon' }))
        })
      )

      const eventsChunk = yield* runToolBatch({ calls: [failingCall, successCall] }).pipe(
        Stream.runCollect,
        Effect.provide(Layer.mergeAll(executorLayer, LoopConfig.defaultLayer))
      )

      const events = Array.from(eventsChunk)

      const completed = events.flatMap(event =>
        Predicate.isTagged(event, 'ToolExecutionCompleted') ? [event] : []
      )

      expect(events.find(event => Predicate.isTagged(event, 'ToolExecutionError'))).toMatchObject({
        call: failingCall,
        message: 'Weather unavailable'
      })
      expect(completed).toHaveLength(2)
      expect(completed.find(event => event.call.id === failingCall.id)).toMatchObject({
        result: { toolCallId: failingCall.id, content: 'Weather unavailable', isError: true }
      })
      expect(completed.find(event => event.call.id === successCall.id)).toMatchObject({
        result: { toolCallId: successCall.id, content: 'noon' }
      })
    })
  )

  it.effect('continues the agent turn after a tool failure result', () =>
    Effect.gen(function* () {
      const requests: Array<LLMRequest> = []

      const eventsChunk = yield* run({
        messages: [UserMessage.make({ content: 'check weather' })],
        systemPrompt: 'Be brief.',
        tools: [
          ToolDef.make({ name: 'weather', description: 'Weather.', parameters: { type: 'object' } })
        ],
        model: 'faux'
      }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(
            FauxProvider.layerWithRequests({
              responses: [
                Reply.toolCall({ id: 'call_1', name: 'weather', params: { city: 'Paris' } }),
                Reply.text('retry later')
              ],
              requests
            }),
            failingToolExecutorLayer
          ).pipe(Layer.provideMerge(BaseLayer))
        )
      )

      const events = Array.from(eventsChunk)
      const secondRequest = requests[1]
      expect(events.some(event => Predicate.isTagged(event, 'AgentEnd'))).toBe(true)
      expect(
        events.find(event => Predicate.isTagged(event, 'ToolExecutionCompleted'))
      ).toMatchObject({
        result: { toolCallId: 'call_1', isError: true }
      })
      expect(secondRequest?.messages.map(message => message._tag)).toEqual([
        'User',
        'Assistant',
        'ToolResult'
      ])
      expect(secondRequest?.messages[2]).toMatchObject(
        ToolResultMessage.make({
          toolCallId: 'call_1',
          content: 'Tool failed: weather',
          isError: true
        })
      )
    })
  )

  it.effect('pauses a tool batch before manual approval', () =>
    Effect.gen(function* () {
      const call = ToolCall.make({ id: 'call_1', name: 'weather', params: { city: 'Paris' } })
      const created = UserMessage.make({ content: 'created' })

      const eventsChunk = yield* runToolBatch({
        calls: [call],
        tools: [
          ToolDef.make({
            name: 'weather',
            description: 'Weather.',
            parameters: {},
            approval: ToolApprovalPolicy.make({ mode: 'manual' })
          })
        ],
        createdMessages: [created],
        step: 1
      }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(
            TestToolExecutor.layer({ weather: 'should not run' }),
            LoopConfig.defaultLayer
          )
        )
      )

      const events = Array.from(eventsChunk)
      expect(events.map(event => event._tag)).toEqual([
        'ToolApprovalRequested',
        'AgentAwaitingInput'
      ])
      expect(
        events.find(event => Predicate.isTagged(event, 'ToolExecutionStarted'))
      ).toBeUndefined()
      expect(events.find(event => Predicate.isTagged(event, 'AgentAwaitingInput'))).toMatchObject({
        requests: [{ requestId: 'approval:call_1' }],
        messages: [created],
        steps: 1
      })
    })
  )

  it.effect('turns denied tool batch approval into a synthetic completion', () =>
    Effect.gen(function* () {
      const call = ToolCall.make({ id: 'call_1', name: 'weather', params: { city: 'Paris' } })

      const response = ToolApprovalResponse.make({
        requestId: 'approval:call_1',
        toolCallId: call.id,
        decision: 'denied',
        source: 'user',
        reason: 'skip'
      })

      const eventsChunk = yield* runToolBatch({
        calls: [call],
        tools: [
          ToolDef.make({
            name: 'weather',
            description: 'Weather.',
            parameters: {},
            approval: ToolApprovalPolicy.make({ mode: 'manual' })
          })
        ],
        hitlResponses: [response]
      }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(
            TestToolExecutor.layer({ weather: 'should not run' }),
            LoopConfig.defaultLayer
          )
        )
      )

      const events = Array.from(eventsChunk)
      expect(events.map(event => event._tag)).toEqual([
        'ToolApprovalDenied',
        'ToolExecutionCompleted'
      ])
      expect(
        events.find(event => Predicate.isTagged(event, 'ToolExecutionStarted'))
      ).toBeUndefined()
      expect(
        events.find(event => Predicate.isTagged(event, 'ToolExecutionCompleted'))
      ).toMatchObject({
        result: {
          toolCallId: call.id,
          isError: true,
          content: 'Tool call denied: skip'
        }
      })
    })
  )

  it.effect('runs tool batches concurrently with bounded concurrency', () =>
    Effect.gen(function* () {
      const slow = ToolCall.make({ id: 'call_slow', name: 'slow', params: {} })
      const fast = ToolCall.make({ id: 'call_fast', name: 'fast', params: {} })
      const slowGate = yield* Deferred.make<void>()
      const started: Array<string> = []

      const executor = Layer.succeed(
        ToolExecutor,
        ToolExecutor.of({
          execute: call => {
            started.push(call.name)
            const result = ToolResult.make({ toolCallId: call.id, content: call.name })

            return call.name === 'slow'
              ? Deferred.await(slowGate).pipe(Effect.as(result))
              : Deferred.succeed(slowGate, undefined).pipe(Effect.as(result))
          }
        })
      )

      const eventsChunk = yield* runToolBatch({ calls: [slow, fast] }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(
            executor,
            LoopConfig.layer({
              maxSteps: 500,
              maxRetries: 2,
              retryBaseDelayMs: 1000,
              toolConcurrency: 2
            })
          )
        )
      )

      const events = Array.from(eventsChunk)
      expect(events.map(event => event._tag)).toEqual([
        'ToolExecutionStarted',
        'ToolExecutionStarted',
        'ToolExecutionCompleted',
        'ToolExecutionCompleted'
      ])
      expect(
        events.flatMap(event =>
          Predicate.isTagged(event, 'ToolExecutionCompleted') ? [event.result.toolCallId] : []
        )
      ).toEqual(['call_slow', 'call_fast'])
      expect(started).toEqual(['slow', 'fast'])
    })
  )

  it.effect('emits subagent lifecycle events for subagent tool calls', () =>
    Effect.gen(function* () {
      const call = ToolCall.make({
        id: 'call_subagent',
        name: 'subagent',
        params: { description: 'inspect bug', prompt: 'inspect', subagent_type: 'general' }
      })

      const eventsChunk = yield* runToolBatch({ calls: [call], model: 'gpt-test' }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(TestToolExecutor.layer({ subagent: 'done' }), LoopConfig.defaultLayer)
        )
      )

      const events = Array.from(eventsChunk)
      expect(events.map(event => event._tag)).toEqual([
        'ToolExecutionStarted',
        'SubagentStarted',
        'ToolExecutionCompleted',
        'SubagentCompleted'
      ])
      expect(events[1]).toMatchObject({
        parentToolCallId: 'call_subagent',
        subagentTurnId: makeSubagentTurnId(call.id),
        subagentType: 'general',
        description: 'inspect bug',
        model: 'gpt-test'
      })
      expect(events[3]).toMatchObject({
        subagentTurnId: makeSubagentTurnId(call.id),
        status: 'completed',
        summary: 'done'
      })
    })
  )

  it.effect('starts same-step subagents before waiting for completions', () =>
    Effect.gen(function* () {
      const slow = ToolCall.make({
        id: 'call_slow_subagent',
        name: 'subagent',
        params: { description: 'slow task', prompt: 'slow', subagent_type: 'general' }
      })

      const fast = ToolCall.make({
        id: 'call_fast_subagent',
        name: 'subagent',
        params: { description: 'fast task', prompt: 'fast', subagent_type: 'general' }
      })

      const slowGate = yield* Deferred.make<void>()

      const executor = Layer.succeed(
        ToolExecutor,
        ToolExecutor.of({
          execute: call => {
            const result = ToolResult.make({ toolCallId: call.id, content: call.id })

            return call.id === slow.id
              ? Deferred.await(slowGate).pipe(Effect.as(result))
              : Deferred.succeed(slowGate, undefined).pipe(Effect.as(result))
          }
        })
      )

      const eventsChunk = yield* runToolBatch({ calls: [slow, fast], model: 'gpt-test' }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(
            executor,
            LoopConfig.layer({
              maxSteps: 500,
              maxRetries: 2,
              retryBaseDelayMs: 1000,
              toolConcurrency: 2
            })
          )
        )
      )

      const lifecycle = Array.from(eventsChunk).map(event => event._tag)

      const firstCompletion = lifecycle.findIndex(
        tag => tag === 'ToolExecutionCompleted' || tag === 'SubagentCompleted'
      )

      expect(
        lifecycle.slice(0, firstCompletion).filter(tag => tag === 'ToolExecutionStarted')
      ).toHaveLength(2)
      expect(
        lifecycle.slice(0, firstCompletion).filter(tag => tag === 'SubagentStarted')
      ).toHaveLength(2)
    })
  )

  it.effect('preserves transcript tool result order after concurrent execution', () =>
    Effect.gen(function* () {
      const slow = ToolCall.make({ id: 'call_slow', name: 'slow', params: {} })
      const fast = ToolCall.make({ id: 'call_fast', name: 'fast', params: {} })
      const slowGate = yield* Deferred.make<void>()
      const requests: Array<LLMRequest> = []
      const started: Array<string> = []

      const provider = Layer.succeed(
        LLMProvider,
        LLMProvider.of({
          stream: request => {
            requests.push(request)

            return requests.length === 1
              ? Stream.fromIterable([
                  LLMToolCall.make({ call: slow }),
                  LLMToolCall.make({ call: fast }),
                  LLMDone.make({ stopReason: 'tool_use' })
                ])
              : Stream.fromIterable([
                  LLMTextDelta.make({ text: 'done' }),
                  LLMDone.make({ stopReason: 'stop' })
                ])
          }
        })
      )

      const executor = Layer.succeed(
        ToolExecutor,
        ToolExecutor.of({
          execute: call => {
            started.push(call.name)
            const result = ToolResult.make({ toolCallId: call.id, content: call.name })

            return call.name === 'slow'
              ? Deferred.await(slowGate).pipe(Effect.as(result))
              : Deferred.succeed(slowGate, undefined).pipe(Effect.as(result))
          }
        })
      )

      const eventsChunk = yield* run({
        messages: [UserMessage.make({ content: 'use both tools' })],
        systemPrompt: 'Use tools.',
        tools: [
          ToolDef.make({ name: 'slow', description: 'Slow.', parameters: {} }),
          ToolDef.make({ name: 'fast', description: 'Fast.', parameters: {} })
        ],
        model: 'faux'
      }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(provider, executor).pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                ContextTransformer.identity,
                LoopConfig.layer({
                  maxSteps: 500,
                  maxRetries: 2,
                  retryBaseDelayMs: 1000,
                  toolConcurrency: 2
                })
              )
            )
          )
        )
      )

      const events = Array.from(eventsChunk)
      expect(
        events.flatMap(event =>
          Predicate.isTagged(event, 'ToolExecutionCompleted') ? [event.result.toolCallId] : []
        )
      ).toEqual(['call_slow', 'call_fast'])
      expect(started).toEqual(['slow', 'fast'])
      expect(requests[1]?.messages.map(message => message._tag)).toEqual([
        'User',
        'Assistant',
        'ToolResult',
        'ToolResult'
      ])
      expect(
        requests[1]?.messages.flatMap(message =>
          Predicate.isTagged(message, 'ToolResult') ? [message.toolCallId] : []
        )
      ).toEqual(['call_slow', 'call_fast'])
    })
  )
})
