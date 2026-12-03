import { Effect, Layer, Predicate, Stream } from 'effect'
import { describe, expect, it } from '@effect/vitest'
import { assistantContent, UserMessage } from '@yolk-sdk/agent/protocol'
import {
  ContextTransformer,
  LLMError,
  LLMProvider,
  LoopConfig,
  maxFirstEventDeadlineRetries,
  run,
  withFirstEventDeadline,
  type LLMEvent,
  type LLMRequest
} from '../../src/loop'
import { Reply, TestToolExecutor } from '../../src/loop/testing'

const request: LLMRequest = {
  messages: [UserMessage.make({ content: 'hello' })],
  tools: [],
  model: 'faux',
  systemPrompt: 'Be brief.',
  cacheKey: 'session-1'
}

/** A provider answering each call with `streams[call]` (`'reply'`: text `ok`); it records calls. */
const scripted = (
  streams: ReadonlyArray<Stream.Stream<LLMEvent, LLMError> | 'reply'>,
  requests: Array<LLMRequest>
): typeof LLMProvider.Service => ({
  stream: current => {
    requests.push(current)

    const stream = streams[requests.length - 1] ?? 'reply'

    return stream === 'reply' ? Stream.fromIterable(Reply.text('ok').events) : stream
  }
})

describe('withFirstEventDeadline', () => {
  it.live('fails non-retryable after its last attempt stalls, counting the stalls', () =>
    Effect.gen(function* () {
      const requests: Array<LLMRequest> = []

      const provider = withFirstEventDeadline(scripted([Stream.never], requests), {
        timeoutMs: 50,
        retries: 0
      })

      const error = yield* provider.stream(request).pipe(Stream.runCollect, Effect.flip)

      expect(requests).toHaveLength(1)
      expect(error).toMatchObject({
        _tag: 'LLMError',
        cause: 'provider_error',
        retryable: false,
        responseIssue: 'first_event_timeout',
        firstEventStalls: 1
      })
    })
  )

  it.live("passes the provider's own errors through, unretried", () =>
    Effect.gen(function* () {
      const requests: Array<LLMRequest> = []

      const rateLimited = new LLMError({
        cause: 'rate_limit',
        message: 'slow down',
        retryable: true
      })

      const provider = withFirstEventDeadline(scripted([Stream.fail(rateLimited)], requests), {
        timeoutMs: 50
      })

      const error = yield* provider.stream(request).pipe(Stream.runCollect, Effect.flip)

      expect(requests).toHaveLength(1)
      expect(error).toBe(rateLimited)
    })
  )

  it.live('sets no deadline for a timeout that is not positive and finite', () =>
    Effect.gen(function* () {
      const inner = scripted([], [])

      expect(withFirstEventDeadline(inner, { timeoutMs: 0 })).toBe(inner)
      expect(withFirstEventDeadline(inner, { timeoutMs: Number.POSITIVE_INFINITY })).toBe(inner)
    })
  )

  it.live('caps its retries: `Infinity` retries five times, then fails', () =>
    Effect.gen(function* () {
      const requests: Array<LLMRequest> = []

      const provider = withFirstEventDeadline(
        scripted(
          Array.from({ length: 10 }, () => Stream.never),
          requests
        ),
        { timeoutMs: 20, retries: Number.POSITIVE_INFINITY }
      )

      const error = yield* provider.stream(request).pipe(Stream.runCollect, Effect.flip)

      expect(requests).toHaveLength(1 + maxFirstEventDeadlineRetries)
      expect(error).toMatchObject({
        responseIssue: 'first_event_timeout',
        firstEventStalls: 1 + maxFirstEventDeadlineRetries
      })
    })
  )

  it.live('calls onStall before each retry, never for the final stall', () =>
    Effect.gen(function* () {
      const stalls: Array<{ readonly stall: number; readonly timeoutMs: number }> = []
      const requests: Array<LLMRequest> = []

      const provider = withFirstEventDeadline(
        scripted([Stream.never, Stream.never, Stream.never], requests),
        {
          timeoutMs: 20,
          retries: 2,
          onStall: stall => Effect.sync(() => stalls.push(stall))
        }
      )

      yield* provider.stream(request).pipe(Stream.runCollect, Effect.flip)

      expect(requests).toHaveLength(3)
      expect(stalls).toEqual([
        { stall: 1, timeoutMs: 20 },
        { stall: 2, timeoutMs: 20 }
      ])
    })
  )

  // How a host composes it: each model wrapped, under its fallback route, which treats the final
  // stall as fallback-eligible. The loop sets no deadline of its own (use one, not both).
  it.live('under a fallback route: the primary stalls twice, the fallback answers', () =>
    Effect.gen(function* () {
      const primaryRequests: Array<LLMRequest> = []
      const fallbackRequests: Array<LLMRequest> = []

      const primary = withFirstEventDeadline(
        scripted([Stream.never, Stream.never], primaryRequests),
        { timeoutMs: 50, retries: 1 }
      )

      const fallback = withFirstEventDeadline(scripted(['reply'], fallbackRequests), {
        timeoutMs: 50,
        retries: 1
      })

      const fallbackRoute: typeof LLMProvider.Service = {
        stream: current =>
          primary
            .stream(current)
            .pipe(
              Stream.catchTag('LLMError', error =>
                error.responseIssue === 'first_event_timeout'
                  ? fallback.stream({ ...current, model: 'fallback' })
                  : Stream.fail(error)
              )
            )
      }

      const events = yield* run({
        messages: request.messages,
        systemPrompt: request.systemPrompt,
        tools: [],
        model: 'primary',
        cacheKey: 'session-1'
      }).pipe(
        Stream.runCollect,
        Effect.map(chunk => Array.from(chunk)),
        Effect.provide(
          Layer.mergeAll(
            Layer.succeed(LLMProvider, LLMProvider.of(fallbackRoute)),
            TestToolExecutor.layer({})
          ).pipe(
            Layer.provideMerge(Layer.mergeAll(ContextTransformer.identity, LoopConfig.defaultLayer))
          )
        )
      )

      // The primary twice, the identical request under the same session; then the fallback.
      expect(primaryRequests).toHaveLength(2)
      expect(primaryRequests[1]).toEqual(primaryRequests[0])
      expect(fallbackRequests.map(current => current.model)).toEqual(['fallback'])
      expect(events.some(event => Predicate.isTagged(event, 'AgentRetry'))).toBe(false)

      const message = events.find(event => Predicate.isTagged(event, 'AssistantMessage'))

      expect(message !== undefined && assistantContent(message.message)).toBe('ok')
    })
  )
})
