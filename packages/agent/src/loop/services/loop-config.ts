import { Context, Layer } from 'effect'

export type LoopConfigSettings = {
  readonly maxTurns: number
  readonly maxRetries: number
  readonly retryBaseDelayMs: number
  readonly toolConcurrency: number
  /**
   * How long a provider stream may yield no event before the loop cancels it
   * (`defaultFirstEventTimeoutMs` when unset; `Infinity` or 0 turns it off). The request is sent
   * once more on a fresh route (`LLMRequest.freshRoute`), within `maxRetries`; a second stall fails
   * the turn. Only before the first event: a stream that yielded one is never cut. A model that
   * thinks silently for longer than this before its first event counts as stalled.
   */
  readonly firstEventTimeoutMs?: number
}

/** The first-event deadline when `LoopConfigSettings.firstEventTimeoutMs` is unset. */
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
