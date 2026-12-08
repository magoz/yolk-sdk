import { Effect, Fiber, Layer, Predicate, Ref, Stream } from 'effect'
import { describe, expect, it } from '@effect/vitest'
import { TestClock } from 'effect/testing'
import {
  AgentInputUsage,
  AgentOutputUsage,
  AgentUsage,
  assistantContent,
  ToolCall,
  ToolDef,
  UserMessage,
  type AgentEvent,
  type AgentMessage
} from '@yolk-sdk/agent/protocol'
import {
  accumulateAssistantMessage,
  ContextTransformer,
  LLMDone,
  LLMError,
  LLMHeartbeat,
  LLMProvider,
  LLMTextDelta,
  LLMToolCall,
  LLMToolInputDelta,
  LLMToolInputStart,
  LLMUsage,
  LoopConfig,
  run,
  withFirstEventDeadline,
  type LLMEvent,
  type LLMRequest
} from '../../src/loop'
import { TestToolExecutor } from '../../src/loop/testing'
import { makeContextOverflowRetryProvider } from '../../src/compaction'
import { ContextOverflowRetryCompactionResult } from '../../src/compaction/retry.ts'

/** A `Heartbeat` is a keepalive: never output, never an agent event, never held back. */

const heartbeat = () => LLMHeartbeat.make({})

const request: LLMRequest = {
  messages: [UserMessage.make({ content: 'hello' })],
  tools: [],
  model: 'faux',
  systemPrompt: 'Be brief.'
}

const usage = LLMUsage.make({
  usage: AgentUsage.make({
    input: AgentInputUsage.make({ total: 3 }),
    output: AgentOutputUsage.make({ total: 0 })
  })
})

const runLayer = (provider: typeof LLMProvider.Service, tools: Record<string, string> = {}) =>
  Layer.mergeAll(Layer.succeed(LLMProvider, provider), TestToolExecutor.layer(tools)).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        ContextTransformer.identity,
        LoopConfig.layer({ maxTurns: 10, maxRetries: 1, retryBaseDelayMs: 0, toolConcurrency: 4 })
      )
    )
  )

const assistantMessages = (events: ReadonlyArray<AgentEvent>) =>
  events.flatMap(event => (Predicate.isTagged(event, 'AssistantMessage') ? [event.message] : []))

describe('Heartbeat', () => {
  it('adds nothing to the assistant message', () => {
    const call = ToolCall.make({ id: 'call_1', name: 'lookup', params: {} })

    const events: ReadonlyArray<LLMEvent> = [
      LLMTextDelta.make({ text: 'Hel' }),
      heartbeat(),
      LLMTextDelta.make({ text: 'lo' }),
      heartbeat(),
      LLMToolCall.make({ call }),
      heartbeat(),
      LLMDone.make({ stopReason: 'tool_use' })
    ]

    expect(accumulateAssistantMessage(events)).toEqual(
      accumulateAssistantMessage(events.filter(event => !Predicate.isTagged(event, 'Heartbeat')))
    )
  })

  it.effect('never reaches the host as an agent event, and is not in the transcript', () =>
    Effect.gen(function* () {
      const events = Array.from(
        yield* run({ ...request }).pipe(
          Stream.runCollect,
          Effect.provide(
            runLayer({
              stream: () =>
                Stream.make(
                  heartbeat(),
                  LLMTextDelta.make({ text: 'ok' }),
                  heartbeat(),
                  usage,
                  heartbeat(),
                  LLMDone.make({ stopReason: 'stop' }),
                  heartbeat()
                )
            })
          )
        )
      )

      expect(events.map(event => event._tag)).toEqual([
        'AgentStart',
        'TurnStart',
        'LLMStreamStart',
        'LLMTextDelta',
        'UsageUpdate',
        'LLMStreamEnd',
        'AssistantMessage',
        'TurnEnd',
        'AgentEnd'
      ])
      expect(assistantMessages(events).map(assistantContent)).toEqual(['ok'])
    })
  )

  // The loop retries a stream that showed only a call's input; keepalives around it must not make
  // it look started.
  it.effect('does not count as output: an input-only stream with heartbeats is retried', () =>
    Effect.gen(function* () {
      const requests: Array<LLMRequest> = []
      const lookup = ToolDef.make({ name: 'lookup', description: 'Look up.', parameters: {} })
      const call = ToolCall.make({ id: 'call_2', name: 'lookup', params: {} })

      const provider: typeof LLMProvider.Service = {
        stream: current => {
          requests.push(current)

          if (requests.length === 1) {
            return Stream.make(
              heartbeat(),
              LLMToolInputStart.make({ id: 'call_1', name: 'lookup' }),
              heartbeat(),
              LLMToolInputDelta.make({ id: 'call_1', delta: '{' }),
              heartbeat()
            ).pipe(
              Stream.concat(
                Stream.fail(new LLMError({ cause: 'overloaded', message: 'busy', retryable: true }))
              )
            )
          }

          if (requests.length === 2) {
            return Stream.make(LLMToolCall.make({ call }), LLMDone.make({ stopReason: 'tool_use' }))
          }

          return Stream.make(
            LLMTextDelta.make({ text: 'found' }),
            LLMDone.make({ stopReason: 'stop' })
          )
        }
      }

      const events = Array.from(
        yield* run({ ...request, tools: [lookup] }).pipe(
          Stream.runCollect,
          Effect.provide(runLayer(provider, { lookup: 'result' }))
        )
      )

      expect(requests).toHaveLength(3)
      expect(events.find(event => Predicate.isTagged(event, 'AgentRetry'))).toMatchObject({
        attempt: 1,
        reason: 'overloaded'
      })
      expect(events.at(-1)?._tag).toBe('AgentEnd')
    })
  )

  it.effect('neither ends the first-event wait nor is held back with the usage before it', () =>
    Effect.gen(function* () {
      const seen = yield* Ref.make<ReadonlyArray<string>>([])

      // Usage and a keepalive at once, then only keepalives, every 10 s.
      const silent = Stream.make(usage, heartbeat()).pipe(
        Stream.concat(
          Stream.fromEffectRepeat(Effect.sleep('10 seconds').pipe(Effect.as(heartbeat())))
        )
      )

      const provider = withFirstEventDeadline(
        { stream: () => silent },
        { timeoutMs: 30_000, retries: 0 }
      )

      const fiber = yield* provider.stream(request).pipe(
        Stream.runForEach(event => Ref.update(seen, tags => [...tags, event._tag])),
        Effect.flip,
        Effect.forkChild
      )

      yield* Effect.yieldNow
      yield* TestClock.adjust('25 seconds')

      // The keepalives passed through as they came; the usage waits for output.
      expect(yield* Ref.get(seen)).toEqual(['Heartbeat', 'Heartbeat', 'Heartbeat'])

      yield* TestClock.adjust('5 seconds')

      expect(yield* Fiber.join(fiber)).toMatchObject({
        _tag: 'LLMError',
        responseIssue: 'first_event_timeout'
      })
    })
  )

  it.effect('does not count as output for the context-overflow compaction retry', () =>
    Effect.gen(function* () {
      const original: ReadonlyArray<AgentMessage> = [UserMessage.make({ content: 'long' })]
      const compacted: ReadonlyArray<AgentMessage> = [UserMessage.make({ content: 'short' })]
      const requests: Array<ReadonlyArray<AgentMessage>> = []

      const provider = yield* makeContextOverflowRetryProvider({
        provider: {
          stream: current => {
            requests.push(current.messages)

            return current.messages === original
              ? Stream.make(heartbeat()).pipe(
                  Stream.concat(
                    Stream.fail(
                      new LLMError({
                        cause: 'context_overflow',
                        message: 'too long',
                        retryable: false
                      })
                    )
                  )
                )
              : Stream.make(LLMTextDelta.make({ text: 'ok' }))
          }
        },
        compact: () =>
          Effect.succeed(ContextOverflowRetryCompactionResult.Compacted({ messages: compacted }))
      })

      const events = yield* provider
        .stream({ ...request, messages: original })
        .pipe(Stream.runCollect)

      expect(requests).toEqual([original, compacted])
      expect(Array.from(events).map(event => event._tag)).toEqual(['Heartbeat', 'TextDelta'])
    })
  )
})
