import { Data, Deferred, Effect, Predicate, Ref, Stream } from 'effect'
import { LLMError, type LLMProviderError } from './error.ts'
import { isLlmHeartbeat, type LLMEvent } from './llm-event.ts'
import type { LLMProvider, LLMRequest } from './services/llm-provider.ts'
import type { LoopConfigSettings } from './services/loop-config.ts'

export type FirstEventDeadlineOptions = {
  /**
   * How long a stream may yield no model output (any event but `Usage` and `Heartbeat`). It must
   * exceed the longest silent prefill plus reasoning before the model's first output
   * (`defaultFirstEventTimeoutMs` is the suggested value). 0, a negative or a non-finite value
   * sets no deadline.
   */
  readonly timeoutMs: number
  /**
   * How many times a stalled request is sent again, unchanged. Default 1, capped at
   * `maxFirstEventDeadlineRetries` (`Infinity` is the cap); a negative value or `NaN` is 0.
   */
  readonly retries?: number
  /**
   * Called before each retry of a stalled request (`stall`: how many attempts stalled so far),
   * never for the final stall, which fails the stream; a host can show "retrying" with it.
   */
  readonly onStall?: (stall: {
    readonly stall: number
    readonly timeoutMs: number
  }) => Effect.Effect<void>
}

/** The most retries `withFirstEventDeadline` makes, whatever `retries` asks for. */
export const maxFirstEventDeadlineRetries = 5

/** `FirstEventDeadlineOptions.retries` as a count: floored, from 0 to the cap. */
const retryCount = (retries: number | undefined) => {
  if (retries === undefined) return 1

  if (Number.isNaN(retries) || retries <= 0) return 0

  return Math.min(Math.floor(retries), maxFirstEventDeadlineRetries)
}

/** One attempt yielded no output in time; only `withFirstEventDeadline` sees it. */
class FirstEventStalled extends Data.TaggedError('FirstEventStalled') {}

/**
 * Whether an event is the model's output, which ends the deadline: anything but `Usage` and a
 * keepalive (`Heartbeat`). A protocol's envelope yields no output (Chat Completions' empty role
 * delta, Responses' `response.created` and a reasoning item), except Messages' `message_start`,
 * whose usage the provider reports as a `Usage` event before any output.
 */
const isModelOutput = (event: LLMEvent) =>
  !Predicate.isTagged(event, 'Usage') && !isLlmHeartbeat(event)

/**
 * One attempt under the deadline: fails `FirstEventStalled` when `stream` yields no model output
 * within `timeoutMs`, interrupting the pending pull, which cancels the request. Once it yielded
 * some, the deadline is gone. `Usage` before the first output is held back until that output (a
 * stalled attempt's is dropped with it, so a retried request's usage is counted once), and
 * released at the end of a stream that yielded none. A `Heartbeat` passes straight through: it
 * neither ends the wait nor is held. A liveness deadline goes inside this one, closest to the
 * provider (`withStreamLivenessDeadline`), where nothing is held back from it.
 */
const attemptWithDeadline = (
  stream: Stream.Stream<LLMEvent, LLMProviderError>,
  timeoutMs: number
): Stream.Stream<LLMEvent, LLMProviderError | FirstEventStalled> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const firstOutput = yield* Deferred.make<void>()
      const heldUsage = yield* Ref.make<ReadonlyArray<LLMEvent>>([])

      const release = (event: LLMEvent) =>
        Effect.gen(function* () {
          if (isLlmHeartbeat(event) || (yield* Deferred.isDone(firstOutput))) {
            return [event]
          }

          if (!isModelOutput(event)) {
            yield* Ref.update(heldUsage, held => [...held, event])

            return []
          }

          yield* Deferred.succeed(firstOutput, undefined)

          return [...(yield* Ref.getAndSet(heldUsage, [])), event]
        })

      return stream.pipe(
        Stream.mapEffect(release),
        Stream.flatMap(Stream.fromIterable),
        Stream.concat(Stream.fromIterableEffect(Ref.getAndSet(heldUsage, []))),
        Stream.interruptWhen(
          Effect.sleep(`${timeoutMs} millis`).pipe(
            Effect.andThen(Deferred.isDone(firstOutput)),
            Effect.flatMap(yielded =>
              yielded ? Effect.never : Effect.fail(new FirstEventStalled())
            )
          )
        )
      )
    })
  )

/** The final stall: non-retryable, so a host can answer it with its fallback model. */
const firstEventTimeoutError = (timeoutMs: number, stalls: number) =>
  new LLMError({
    cause: 'provider_error',
    message:
      stalls === 1
        ? `The model sent nothing within ${timeoutMs} ms (first-event deadline)`
        : `The model sent nothing within ${timeoutMs} ms (first-event deadline), ${stalls} times`,
    retryable: false,
    responseIssue: 'first_event_timeout',
    firstEventStalls: stalls
  })

/**
 * A provider whose streams are under a first-event deadline: a stream that yields no model output
 * (any event but `Usage` and `Heartbeat`) within `timeoutMs` is cancelled, which aborts its
 * request, and the identical request is sent again (`retries` times, default 1, at most
 * `maxFirstEventDeadlineRetries`), logging a warning with the deadline and the stall count and
 * calling `onStall`. When the last attempt stalls too, the stream fails non-retryable
 * with `provider_error`, `responseIssue: 'first_event_timeout'` and `firstEventStalls`, which a
 * host's fallback route can treat as fallback-eligible. A stream that yielded output is never cut,
 * and errors of the provider's own pass through unchanged.
 *
 * Wrap each model's provider under a host's fallback route (`decorateLLMProvider(provider =>
 * withFirstEventDeadline(provider, options))`), or set `LoopConfigSettings.firstEventTimeoutMs`,
 * which applies this to the loop's provider: use one, not both, or each stall is retried twice.
 */
export const withFirstEventDeadline = (
  provider: typeof LLMProvider.Service,
  options: FirstEventDeadlineOptions
): typeof LLMProvider.Service => {
  const { timeoutMs } = options

  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return provider

  const retries = retryCount(options.retries)

  const onStall = options.onStall ?? (() => Effect.void)

  const attempt = (
    request: LLMRequest,
    stalls: number
  ): Stream.Stream<LLMEvent, LLMProviderError> =>
    attemptWithDeadline(provider.stream(request), timeoutMs).pipe(
      Stream.catchTag('FirstEventStalled', () =>
        stalls < retries
          ? Stream.fromEffect(
              Effect.logWarning('Provider stream sent no output before the first-event deadline', {
                firstEventTimeoutMs: timeoutMs,
                stall: stalls + 1
              }).pipe(Effect.andThen(onStall({ stall: stalls + 1, timeoutMs })))
            ).pipe(Stream.drain, Stream.concat(attempt(request, stalls + 1)))
          : Stream.fail(firstEventTimeoutError(timeoutMs, stalls + 1))
      )
    )

  return { stream: request => attempt(request, 0) }
}

/**
 * The loop's provider under `LoopConfigSettings.firstEventTimeoutMs` (`withFirstEventDeadline`,
 * one retry); the provider itself when it is unset.
 */
export const withLoopFirstEventDeadline = (
  provider: typeof LLMProvider.Service,
  loopConfig: LoopConfigSettings
): typeof LLMProvider.Service =>
  loopConfig.firstEventTimeoutMs === undefined
    ? provider
    : withFirstEventDeadline(provider, { timeoutMs: loopConfig.firstEventTimeoutMs, retries: 1 })
