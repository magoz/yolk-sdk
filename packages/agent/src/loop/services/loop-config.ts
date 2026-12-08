import { Context, Layer } from 'effect'

export type LoopConfigSettings = {
  readonly maxTurns: number
  readonly maxRetries: number
  readonly retryBaseDelayMs: number
  readonly toolConcurrency: number
  /**
   * Opt-in first-event deadline for the loop's provider: `withFirstEventDeadline` with this
   * `timeoutMs` and one retry (unset: none). A stream with no model output (any event but `Usage`
   * and `Heartbeat`) within it is cancelled and the identical request sent once more; a second
   * stall fails non-retryable (`responseIssue: 'first_event_timeout'`), which a host may answer
   * with its fallback model. It must exceed the longest silent prefill plus reasoning before a
   * model's first output. A host that wraps its models with `withFirstEventDeadline` itself (under
   * its fallback route) leaves this unset: use one, not both.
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
