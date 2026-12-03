import { Context, Layer } from 'effect'

export type LoopConfigSettings = {
  readonly maxTurns: number
  readonly maxRetries: number
  readonly retryBaseDelayMs: number
  readonly toolConcurrency: number
  /**
   * Opt-in first-event deadline: how long a provider stream may yield no model output (any event
   * but `Usage`) before the loop cancels it. Unset, 0 or `Infinity`: none. The same request is
   * sent once more, within `maxRetries`; a second stall, or a stall with no retry left, fails
   * non-retryable (`responseIssue: 'first_event_timeout'`), which a host may answer with its
   * fallback model. Only before the first output: a stream that yielded some is never cut. It must
   * exceed the longest silent prefill plus reasoning the host's models take before their first
   * output, or a slow but healthy request counts as stalled; leave it unset for a non-streaming
   * transport.
   */
  readonly firstEventTimeoutMs?: number
}

/**
 * The suggested `LoopConfigSettings.firstEventTimeoutMs`: 90 s, above a long prompt's prefill and
 * the reasoning a streaming model does before its first output.
 */
export const defaultFirstEventTimeoutMs = 90_000

export class LoopConfig extends Context.Service<LoopConfig, LoopConfigSettings>()(
  '@yolk-sdk/agent/loop/LoopConfig'
) {
  static layer = (config: LoopConfigSettings) => Layer.succeed(this, config)
  static defaultLayer = this.layer({
    maxTurns: 500,
    maxRetries: 2,
    retryBaseDelayMs: 2000,
    toolConcurrency: 4
  })
}
