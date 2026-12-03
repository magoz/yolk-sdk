import { Context, Layer } from 'effect'

export type LoopConfigSettings = {
  readonly maxTurns: number
  readonly maxRetries: number
  readonly retryBaseDelayMs: number
  readonly toolConcurrency: number
  /**
   * Opt-in first-event deadline: how long a provider stream may yield no model output (any event
   * but `Usage`) before the loop cancels it. Unset, 0 or `Infinity`: none. The request is sent once
   * more on a fresh route (`LLMRequest.freshRoute`), within `maxRetries`; a second stall fails the
   * turn. Only before the first output: a stream that yielded some is never cut. Set it for
   * streaming providers whose output starts early, above all one that pins a conversation to a
   * server (OpenCode Go); a model that thinks silently past it (late reasoning summaries) or a
   * non-streaming transport counts as stalled.
   */
  readonly firstEventTimeoutMs?: number
}

/** The suggested `LoopConfigSettings.firstEventTimeoutMs` for a host that sets one: 60 s. */
export const defaultFirstEventTimeoutMs = 60_000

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
