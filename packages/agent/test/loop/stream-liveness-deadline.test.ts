import { Effect, Exit, Fiber, Layer, Predicate, Ref, Stream, type Duration } from 'effect'
import type * as Schema from 'effect/Schema'
import { describe, expect, it } from '@effect/vitest'
import { TestClock } from 'effect/testing'
import { HttpClient, HttpClientResponse } from 'effect/http'
import { OAuthAccessToken } from '@yolk-sdk/agent/oauth'
import {
  AgentError,
  AgentInputUsage,
  AgentOutputUsage,
  AgentUsage,
  UserMessage
} from '@yolk-sdk/agent/protocol'
import {
  agentLoopErrorToAgentError,
  ContextTransformer,
  defaultStreamLivenessTimeoutMs,
  LLMDone,
  LLMHeartbeat,
  LLMProvider,
  LLMTextDelta,
  LLMToolInputStart,
  LLMUsage,
  LoopConfig,
  run,
  withFirstEventDeadline,
  isLlmHeartbeat,
  withStreamLivenessDeadline,
  type LLMError,
  type LLMEvent,
  type LLMRequest
} from '../../src/loop'
import { TestToolExecutor } from '../../src/loop/testing'
import { makeAnthropicClaudeProviderLayer } from '../../src/providers/anthropic/claude-provider.ts'

const request: LLMRequest = {
  messages: [UserMessage.make({ content: 'hello' })],
  tools: [],
  model: 'faux',
  systemPrompt: 'Be brief.'
}

const heartbeat = () => LLMHeartbeat.make({})

const answer = Stream.make(LLMTextDelta.make({ text: 'ok' }), LLMDone.make({ stopReason: 'stop' }))

/** `event` after `delay`, once. */
const after = (delay: Duration.Input, event: LLMEvent) =>
  Stream.fromEffect(Effect.sleep(delay).pipe(Effect.as(event)))

const provider = (stream: Stream.Stream<LLMEvent, LLMError>): typeof LLMProvider.Service => ({
  stream: () => stream
})

const timeoutMs = defaultStreamLivenessTimeoutMs

/** Messages' `message_start` usage, before any output. */
const startUsage = LLMUsage.make({
  usage: AgentUsage.make({
    input: AgentInputUsage.make({ total: 3 }),
    output: AgentOutputUsage.make({ total: 0 })
  })
})

const expectConnectionIdle = (error: unknown) =>
  expect(error).toMatchObject({
    _tag: 'LLMError',
    cause: 'provider_error',
    retryable: true,
    responseIssue: 'connection_idle',
    message: `The provider sent nothing for ${timeoutMs} ms (stream liveness deadline)`
  })

describe('withStreamLivenessDeadline', () => {
  it('suggests 15 minutes', () => {
    expect(defaultStreamLivenessTimeoutMs).toBe(15 * 60_000)
  })

  it('sets no deadline for 0, a negative or a non-finite timeout', () => {
    const inner = provider(Stream.never)

    for (const disabled of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(withStreamLivenessDeadline(inner, { timeoutMs: disabled })).toBe(inner)
    }
  })

  it.effect('lets a stream live on heartbeats: one every 30 s for 20 minutes, no output', () =>
    Effect.gen(function* () {
      const keepalives = Stream.fromEffectRepeat(
        Effect.sleep('30 seconds').pipe(Effect.as(heartbeat()))
      ).pipe(Stream.take(40))

      const fiber = yield* withStreamLivenessDeadline(
        provider(keepalives.pipe(Stream.concat(answer))),
        { timeoutMs }
      )
        .stream(request)
        .pipe(Stream.runCollect, Effect.forkChild)

      yield* Effect.yieldNow
      yield* TestClock.adjust('20 minutes')

      const events = Array.from(yield* Fiber.join(fiber))

      expect(events.filter(isLlmHeartbeat)).toHaveLength(40)
      expect(events.slice(-2).map(event => event._tag)).toEqual(['TextDelta', 'Done'])
    })
  )

  it.effect('fails a stream silent for the deadline with a retryable connection_idle', () =>
    Effect.gen(function* () {
      const fiber = yield* withStreamLivenessDeadline(
        provider(
          Stream.make(LLMTextDelta.make({ text: 'partial' })).pipe(Stream.concat(Stream.never))
        ),
        { timeoutMs }
      )
        .stream(request)
        .pipe(Stream.runCollect, Effect.flip, Effect.forkChild)

      yield* Effect.yieldNow
      yield* TestClock.adjust(timeoutMs - 1)

      expect(fiber.pollUnsafe()).toBeUndefined()

      yield* TestClock.adjust(1)

      expectConnectionIdle(yield* Fiber.join(fiber))
    })
  )

  it.effect('counts the wait before the first event, and cancels the request', () =>
    Effect.gen(function* () {
      const interrupted = yield* Ref.make(false)

      // A request whose response takes 16 minutes to start.
      const slowStart = Stream.unwrap(
        Effect.sleep('16 minutes').pipe(
          Effect.as(answer),
          Effect.onInterrupt(() => Ref.set(interrupted, true))
        )
      )

      const fiber = yield* withStreamLivenessDeadline(provider(slowStart), { timeoutMs })
        .stream(request)
        .pipe(Stream.runCollect, Effect.flip, Effect.forkChild)

      yield* Effect.yieldNow
      yield* TestClock.adjust(timeoutMs)

      expectConnectionIdle(yield* Fiber.join(fiber))
      expect(yield* Ref.get(interrupted)).toBe(true)
    })
  )

  // `Stream.fromPull` runs its effect when its pull is acquired, before any pull: the deadline must
  // time that acquisition too (Effect's `transformPull` acquires before the first timed pull).
  it.effect('counts a stream whose pull acquisition stalls, and interrupts the acquisition', () =>
    Effect.gen(function* () {
      const interrupted = yield* Ref.make(false)

      const stalledAcquisition: Stream.Stream<LLMEvent, LLMError> = Stream.fromPull(
        Effect.never.pipe(Effect.onInterrupt(() => Ref.set(interrupted, true)))
      )

      const fiber = yield* withStreamLivenessDeadline(provider(stalledAcquisition), { timeoutMs })
        .stream(request)
        .pipe(Stream.runCollect, Effect.flip, Effect.forkChild)

      yield* Effect.yieldNow
      yield* TestClock.adjust(timeoutMs)

      expectConnectionIdle(yield* Fiber.join(fiber))
      expect(yield* Ref.get(interrupted)).toBe(true)
    })
  )

  it.effect('counts usage as a sign of life too', () =>
    Effect.gen(function* () {
      const usage = LLMUsage.make({
        usage: AgentUsage.make({
          input: AgentInputUsage.make({ total: 1 }),
          output: AgentOutputUsage.make({ total: 0 })
        })
      })

      const reports = Stream.fromEffectRepeat(
        Effect.sleep('10 minutes').pipe(Effect.as(usage))
      ).pipe(Stream.take(3))

      const fiber = yield* withStreamLivenessDeadline(
        provider(reports.pipe(Stream.concat(answer))),
        { timeoutMs }
      )
        .stream(request)
        .pipe(Stream.runCollect, Effect.forkChild)

      yield* Effect.yieldNow
      yield* TestClock.adjust('30 minutes')

      expect(Array.from(yield* Fiber.join(fiber)).map(event => event._tag)).toEqual([
        'Usage',
        'Usage',
        'Usage',
        'TextDelta',
        'Done'
      ])
    })
  )

  it.effect("does not count the consumer's time as silence", () =>
    Effect.gen(function* () {
      // The provider answers each pull within a minute; the consumer holds each event 20 minutes.
      const prompt = after('1 minute', LLMTextDelta.make({ text: 'a' })).pipe(
        Stream.concat(after('1 minute', LLMTextDelta.make({ text: 'b' }))),
        Stream.concat(after('1 minute', LLMDone.make({ stopReason: 'stop' })))
      )

      const fiber = yield* withStreamLivenessDeadline(provider(prompt), { timeoutMs })
        .stream(request)
        .pipe(
          Stream.mapEffect(event => Effect.sleep('20 minutes').pipe(Effect.as(event))),
          Stream.runCollect,
          Effect.forkChild
        )

      yield* Effect.yieldNow

      for (let minute = 0; minute < 70; minute++) {
        yield* TestClock.adjust('1 minute')
      }

      const events = Array.from(yield* Fiber.join(fiber))

      expect(events.map(event => event._tag)).toEqual(['TextDelta', 'TextDelta', 'Done'])
    })
  )

  // The recommended order: the liveness deadline closest to the provider. Outside the first-event
  // deadline it would not see the `Usage` that deadline holds back before the first output.
  it.effect('inside a first-event deadline: keepalives keep it quiet, the other still fires', () =>
    Effect.gen(function* () {
      const keepalives = Stream.fromEffectRepeat(
        Effect.sleep('30 seconds').pipe(Effect.as(heartbeat()))
      )

      const fiber = yield* withFirstEventDeadline(
        withStreamLivenessDeadline(provider(keepalives), { timeoutMs: 60_000 }),
        { timeoutMs: 90_000, retries: 0 }
      )
        .stream(request)
        .pipe(Stream.runCollect, Effect.flip, Effect.forkChild)

      yield* Effect.yieldNow
      yield* TestClock.adjust('90 seconds')

      expect(yield* Fiber.join(fiber)).toMatchObject({ responseIssue: 'first_event_timeout' })
    })
  )

  it.effect('inside a first-event deadline: a silent connection fails connection_idle', () =>
    Effect.gen(function* () {
      const fiber = yield* withFirstEventDeadline(
        withStreamLivenessDeadline(provider(Stream.never), { timeoutMs: 60_000 }),
        { timeoutMs: 90_000, retries: 0 }
      )
        .stream(request)
        .pipe(Stream.runCollect, Effect.flip, Effect.forkChild)

      yield* Effect.yieldNow
      yield* TestClock.adjust('60 seconds')

      expect(yield* Fiber.join(fiber)).toMatchObject({
        responseIssue: 'connection_idle',
        retryable: true
      })
    })
  )
})

describe('withStreamLivenessDeadline in the loop', () => {
  const loopLayer = (inner: typeof LLMProvider.Service) =>
    Layer.mergeAll(
      Layer.succeed(LLMProvider, withStreamLivenessDeadline(inner, { timeoutMs })),
      TestToolExecutor.layer({})
    ).pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          ContextTransformer.identity,
          LoopConfig.layer({ maxTurns: 10, maxRetries: 1, retryBaseDelayMs: 0, toolConcurrency: 4 })
        )
      )
    )

  it.effect('a silence after output ends the run; its AgentError says connection_idle', () =>
    Effect.gen(function* () {
      const fiber = yield* run({ ...request }).pipe(
        Stream.runCollect,
        Effect.flip,
        Effect.provide(
          loopLayer(
            provider(
              Stream.make(LLMTextDelta.make({ text: 'partial' })).pipe(Stream.concat(Stream.never))
            )
          )
        ),
        Effect.forkChild
      )

      yield* Effect.yieldNow
      yield* TestClock.adjust(timeoutMs)

      const error = yield* Fiber.join(fiber)

      expectConnectionIdle(error)

      const agentError = agentLoopErrorToAgentError(error)

      expect(agentError).toBeInstanceOf(AgentError)
      expect(agentError).toMatchObject({
        code: 'provider_error',
        retryable: true,
        responseIssue: 'connection_idle'
      })
    })
  )

  // Once a `Usage` (or any event but a call's streamed input and keepalives) reached the loop, its
  // retry counts the stream as started: Messages report usage at `message_start`.
  it.effect('a silence after usage reached the loop is not retried by the loop', () =>
    Effect.gen(function* () {
      const requests: Array<LLMRequest> = []

      const inner: typeof LLMProvider.Service = {
        stream: current => {
          requests.push(current)

          return requests.length === 1
            ? Stream.make(startUsage, heartbeat()).pipe(Stream.concat(Stream.never))
            : answer
        }
      }

      const fiber = yield* run({ ...request }).pipe(
        Stream.runCollect,
        Effect.flip,
        Effect.provide(loopLayer(inner)),
        Effect.forkChild
      )

      yield* Effect.yieldNow
      yield* TestClock.adjust(timeoutMs)

      expectConnectionIdle(yield* Fiber.join(fiber))
      expect(requests).toHaveLength(1)
    })
  )

  // In the recommended composition the first-event deadline holds that `Usage` back before the
  // first output, so nothing reached the loop: the silence is eligible for its retry, and the
  // stalled attempt's usage is dropped with it.
  it.effect('liveness inside a first-event deadline: usage, then a silence, is retried', () =>
    Effect.gen(function* () {
      const requests: Array<LLMRequest> = []

      const inner: typeof LLMProvider.Service = {
        stream: current => {
          requests.push(current)

          return requests.length === 1
            ? Stream.make(startUsage, heartbeat()).pipe(Stream.concat(Stream.never))
            : answer
        }
      }

      const composed = withFirstEventDeadline(
        withStreamLivenessDeadline(inner, { timeoutMs: 60_000 }),
        { timeoutMs: 90_000, retries: 0 }
      )

      const fiber = yield* run({ ...request }).pipe(
        Stream.runCollect,
        Effect.provide(
          Layer.mergeAll(Layer.succeed(LLMProvider, composed), TestToolExecutor.layer({})).pipe(
            Layer.provideMerge(
              Layer.mergeAll(
                ContextTransformer.identity,
                LoopConfig.layer({
                  maxTurns: 10,
                  maxRetries: 1,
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
      yield* TestClock.adjust('60 seconds')

      const events = Array.from(yield* Fiber.join(fiber))
      const retryAt = events.findIndex(event => Predicate.isTagged(event, 'AgentRetry'))

      expect(requests).toHaveLength(2)
      expect(events[retryAt]).toMatchObject({ reason: 'provider_error' })
      expect(events.slice(0, retryAt).some(event => Predicate.isTagged(event, 'UsageUpdate'))).toBe(
        false
      )
      expect(events.at(-1)?._tag).toBe('AgentEnd')
    })
  )

  it.effect('a silence after only a call’s input is retried by the loop', () =>
    Effect.gen(function* () {
      const requests: Array<LLMRequest> = []

      const inner: typeof LLMProvider.Service = {
        stream: current => {
          requests.push(current)

          return requests.length === 1
            ? Stream.make(
                LLMToolInputStart.make({ id: 'call_1', name: 'lookup' }),
                heartbeat()
              ).pipe(Stream.concat(Stream.never))
            : answer
        }
      }

      const fiber = yield* run({ ...request }).pipe(
        Stream.runCollect,
        Effect.provide(loopLayer(inner)),
        Effect.forkChild
      )

      yield* Effect.yieldNow
      yield* TestClock.adjust(timeoutMs)

      const events = Array.from(yield* Fiber.join(fiber))

      expect(requests).toHaveLength(2)
      expect(events.find(event => Predicate.isTagged(event, 'AgentRetry'))).toMatchObject({
        reason: 'provider_error'
      })
      expect(events.at(-1)?._tag).toBe('AgentEnd')
    })
  )
})

// Through the real Claude provider, on the test clock: Anthropic `ping`s every 30 s keep the
// default deadline from firing over a 20-minute silence of the model (without heartbeats the
// provider emits nothing then, and it fails); the same silence without pings fails it.
describe('withStreamLivenessDeadline over Anthropic pings', () => {
  const encoder = new TextEncoder()

  const sse = (data: Schema.JsonObject) =>
    encoder.encode(`event: ${String(data['type'])}\ndata: ${JSON.stringify(data)}\n\n`)

  const body = (pings: boolean) =>
    Stream.make(
      sse({ type: 'message_start', message: { usage: { input_tokens: 3 } } }),
      sse({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } })
    ).pipe(
      Stream.concat(
        pings
          ? Stream.fromEffectRepeat(
              Effect.sleep('30 seconds').pipe(Effect.as(sse({ type: 'ping' })))
            ).pipe(Stream.take(40))
          : Stream.fromEffect(Effect.sleep('20 minutes')).pipe(Stream.drain)
      ),
      Stream.concat(
        Stream.make(
          sse({
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'text_delta', text: 'ok' }
          }),
          sse({ type: 'content_block_stop', index: 0 }),
          sse({
            type: 'message_delta',
            delta: { stop_reason: 'end_turn' },
            usage: { output_tokens: 1 }
          }),
          sse({ type: 'message_stop' })
        )
      )
    )

  // The body runs on the test's services (its `TestClock`), through a web `ReadableStream`.
  const claude = (pings: boolean) =>
    makeAnthropicClaudeProviderLayer({
      token: new OAuthAccessToken({
        provider: 'anthropic-claude',
        accessToken: 'token',
        expiresAt: Date.now() + 60_000
      }),
      maxTokens: 64
    }).pipe(
      Layer.provide(
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make(current =>
            Stream.toReadableStreamEffect(body(pings)).pipe(
              Effect.map(readable =>
                HttpClientResponse.fromWeb(
                  current,
                  new Response(readable, {
                    status: 200,
                    headers: { 'content-type': 'text/event-stream' }
                  })
                )
              )
            )
          )
        )
      )
    )

  // A web stream hands each read over through promises, which the test clock does not drive. After
  // each step the test waits, a real millisecond at a time, for proof the step was taken: a sleep
  // pending at each offset in `dueIn` from now (the body's next ping; the deadline re-armed by the
  // pull after the last event), or the stream ended. Every deadline runs on the test clock, so the
  // outcome never depends on how long a turn takes.
  const settle = (fiber: Fiber.Fiber<unknown>, dueIn: ReadonlyArray<number>) =>
    TestClock.testClockWith(clock =>
      Effect.gen(function* () {
        for (let turn = 0; turn < 1000; turn++) {
          const state = clock.stateUnsafe()

          const taken = dueIn.every(offset =>
            state.sleeps.some(([at]) => at === state.timestamp + offset)
          )

          if (taken || fiber.pollUnsafe() !== undefined) return

          yield* TestClock.withLive(Effect.sleep('1 millis'))
        }

        return expect.fail('the stream did not take the step within 1000 turns')
      })
    )

  const pingMs = 30_000

  const stream = (pings: boolean) =>
    Effect.gen(function* () {
      const inner = yield* LLMProvider

      const fiber = yield* withStreamLivenessDeadline(inner, { timeoutMs })
        .stream(request)
        .pipe(Stream.runCollect, Effect.exit, Effect.forkChild)

      if (!pings) {
        // The model's silence: the first pull's deadline fires, nothing re-arms it.
        yield* TestClock.adjust(timeoutMs)

        return yield* Fiber.join(fiber)
      }

      yield* settle(fiber, [pingMs])

      for (let ping = 1; ping <= 40; ping++) {
        yield* TestClock.adjust(pingMs)
        yield* settle(fiber, ping < 40 ? [pingMs, timeoutMs] : [])
      }

      return yield* Fiber.join(fiber)
    }).pipe(Effect.provide(claude(pings)))

  it.effect('pings keep a silent model alive', () =>
    Effect.gen(function* () {
      const exit = yield* stream(true)

      expect(Exit.isSuccess(exit)).toBe(true)

      if (Exit.isSuccess(exit)) {
        const events = Array.from(exit.value)

        expect(events.filter(isLlmHeartbeat).length).toBeGreaterThanOrEqual(40)
        expect(events.filter(event => !isLlmHeartbeat(event)).map(event => event._tag)).toEqual([
          'Usage',
          'TextDelta',
          'Usage',
          'Done'
        ])
      }
    })
  )

  it.effect('the same silence without pings fails connection_idle', () =>
    Effect.gen(function* () {
      const exit = yield* stream(false)

      expect(exit).toMatchObject({
        _tag: 'Failure',
        cause: { reasons: [{ error: { responseIssue: 'connection_idle' } }] }
      })
    })
  )
})
