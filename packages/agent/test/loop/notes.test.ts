import { Effect, Layer, Predicate, Result, Stream } from 'effect'
import { describe, expect, it } from '@effect/vitest'
import {
  AgentContentCapabilities,
  AgentModelCapabilities,
  AssistantAgentMessage,
  HostToolCallPart,
  ImagePart,
  NoteFromSubagent,
  NoteMessage,
  ToolCall,
  ToolResultMessage,
  ToolDef,
  UserMessage,
  inlineBase64Source,
  type AgentEvent,
  type AgentMessage
} from '@yolk-sdk/agent/protocol'
import { ContextTransformer, LoopConfig, run, type LLMRequest } from '../../src/loop'
import { FauxProvider, Reply, TestToolExecutor } from '../../src/loop/testing'

const BaseLayer = Layer.mergeAll(ContextTransformer.identity, LoopConfig.defaultLayer)

const from = NoteFromSubagent.make({ toolCallId: 'toolu_1', parentTurnId: 'run_1', title: 'Sub' })

const call = ToolCall.make({ id: 'call_1', name: 'weather', params: { city: 'Paris' } })

describe('loop with notes (ADR 0023)', () => {
  const resumeRun = (messages: ReadonlyArray<AgentMessage>, requests: Array<LLMRequest>) =>
    run({
      messages,
      systemPrompt: 'Be brief.',
      tools: [ToolDef.make({ name: 'weather', description: 'Weather.', parameters: {} })],
      model: 'faux',
      resume: true
    }).pipe(
      Stream.runCollect,
      Effect.provide(
        Layer.mergeAll(
          FauxProvider.layerWithRequests({ responses: [Reply.text('Sunny.')], requests }),
          TestToolExecutor.layer({ weather: 'Sunny' })
        ).pipe(Layer.provideMerge(BaseLayer))
      )
    )

  const started = (events: Iterable<AgentEvent>) =>
    Array.from(events).filter(event => Predicate.isTagged(event, 'ToolExecutionStarted')).length

  it.effect('on resume, a note among tool results never re-runs the settled call', () =>
    Effect.gen(function* () {
      const requests: Array<LLMRequest> = []
      const note = NoteMessage.make({ from, content: 'Done.' })

      const events = yield* resumeRun(
        [
          UserMessage.make({ content: 'Weather?' }),
          AssistantAgentMessage.make({ parts: [HostToolCallPart.make({ call })] }),
          note,
          ToolResultMessage.make({ toolCallId: call.id, content: 'Sunny' })
        ],
        requests
      )

      expect(started(events)).toBe(0)
      expect(requests).toHaveLength(1)
      expect(requests[0]?.messages).toContain(note)
      // The loop never emits a user message for a note it was given.
      expect(Array.from(events).some(event => Predicate.isTagged(event, 'UserMessage'))).toBe(false)
    })
  )

  it.effect('on resume, a call only a note follows is still pending and runs', () =>
    Effect.gen(function* () {
      const requests: Array<LLMRequest> = []
      const note = NoteMessage.make({ from, content: 'Done.' })

      const events = yield* resumeRun(
        [
          UserMessage.make({ content: 'Weather?' }),
          AssistantAgentMessage.make({ parts: [HostToolCallPart.make({ call })] }),
          note
        ],
        requests
      )

      expect(started(events)).toBe(1)
      expect(requests).toHaveLength(1)
    })
  )

  it.effect('checks a note body against the model input capabilities', () =>
    Effect.gen(function* () {
      const requests: Array<LLMRequest> = []

      const result = yield* run({
        messages: [
          UserMessage.make({ content: 'Look.' }),
          NoteMessage.make({
            from,
            content: [ImagePart.make({ source: inlineBase64Source('abc'), mimeType: 'image/png' })]
          })
        ],
        systemPrompt: 'Be brief.',
        tools: [],
        model: 'faux',
        capabilities: AgentModelCapabilities.make({
          input: AgentContentCapabilities.make({
            text: true,
            image: false,
            document: false,
            audio: false
          }),
          tools: false,
          reasoning: false
        })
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

      expect(Result.isFailure(result) && result.failure).toMatchObject({
        cause: 'validation_error',
        message: 'Image input is not supported by this model'
      })
      expect(requests).toEqual([])
    })
  )
})
