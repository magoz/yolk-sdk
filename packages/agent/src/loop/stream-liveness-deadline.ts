import { Duration, Effect, Stream } from 'effect'
import { LLMError } from './error.ts'
import type { LLMProvider } from './services/llm-provider.ts'

export type StreamLivenessDeadlineOptions = {
  /**
   * How long a stream may send no event at all (`Heartbeat` and `Usage` included) before its
   * connection is presumed dead. It must exceed the longest gap between two body reads of a live
   * stream: providers send keepalives during a model's silences (Anthropic and OpenCode Go
   * Messages a `ping` every 30 s, Vercel AI Gateway an SSE comment every 15 s), but a provider that
   * sends none is only as live as its longest silence (`defaultStreamLivenessTimeoutMs` is the
   * suggested value). 0, a negative or a non-finite value sets no deadline.
   */
  readonly timeoutMs: number
}

/**
 * The suggested `StreamLivenessDeadlineOptions.timeoutMs`: 15 minutes, OpenCode's chunk timeout
 * (raised from 5 minutes for models that pause while reasoning), far above any keepalive interval.
 */
export const defaultStreamLivenessTimeoutMs = 15 * 60_000

/** A stream that sent nothing within the liveness deadline: retryable, the request is gone. */
const streamLivenessError = (timeoutMs: number) =>
  new LLMError({
    cause: 'provider_error',
    message: `The provider sent nothing for ${timeoutMs} ms (stream liveness deadline)`,
    retryable: true,
    responseIssue: 'connection_idle'
  })

/**
 * A provider whose streams are under a liveness deadline: a wait of `timeoutMs` for the stream's
 * next event, of any kind (`Heartbeat` and `Usage` included), from the request's start to the
 * stream's end, interrupts the pending pull, which cancels the request, and fails the stream with a
 * retryable `provider_error` `LLMError` (`responseIssue: 'connection_idle'`). Only the wait for
 * the provider is timed, never the consumer's: while the consumer holds an event, the stream is
 * not pulled, and that time is not the provider's silence.
 *
 * It only fails: retrying is the caller's (the loop's `withProviderRetries` retries it while the
 * stream showed no output; a host retries the turn otherwise). It reads the keepalives streaming
 * providers emit as `Heartbeat`, so it tells a live-but-silent stream (a model writing a large
 * tool input, which providers buffer) from a dead connection. A non-streamed (JSON) response sends
 * nothing until it is whole: keep the deadline above its longest wait, or leave it off there.
 * Composes with `withFirstEventDeadline` either way round: that deadline passes `Heartbeat`
 * through.
 */
export const withStreamLivenessDeadline = (
  provider: typeof LLMProvider.Service,
  options: StreamLivenessDeadlineOptions
): typeof LLMProvider.Service => {
  const { timeoutMs } = options

  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return provider

  return {
    stream: request =>
      // Each pull is timed, not the time between events (see above).
      Stream.transformPull(provider.stream(request), pull =>
        Effect.succeed(
          pull.pipe(
            Effect.timeoutOrElse({
              duration: Duration.millis(timeoutMs),
              orElse: () => Effect.fail(streamLivenessError(timeoutMs))
            })
          )
        )
      )
  }
}
