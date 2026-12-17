/** A final microphone transcript, valid for one host request on this connection. */
export type VoiceInputTurn = {
  readonly itemId: string
  readonly transcript: string
  /** Check again before publishing a delayed answer. Does not cancel host work. */
  readonly current: () => boolean
}

/**
 * One per connection. Only microphone finals open a turn, never injected text or model arguments.
 * Hosts must order events and drop stale finals: an unseen item ID starts a new turn on arrival.
 * Call `interrupt` on barge-in or teardown and `endResponse` after the first model response.
 * Providers without speech-start events still supersede the previous turn on the next final.
 * This is a presentation guard, not a substitute for host authorization or durable receipts.
 */
export const makeVoiceInputTurns = () => {
  const items = new Set<string>()
  const calls = new Set<string>()
  let latest: VoiceInputTurn | undefined
  let available = false

  const interrupt = () => {
    latest = undefined
    available = false
  }

  return {
    interrupt,
    heard(itemId: string, transcript: string) {
      if (items.has(itemId)) return
      interrupt()
      items.add(itemId)

      if (!itemId.trim() || !transcript.trim()) return
      latest = { itemId, transcript: transcript.trim(), current: () => latest?.itemId === itemId }
      available = true
    },
    take(callId: string): VoiceInputTurn | undefined {
      if (!callId.trim() || calls.has(callId)) return undefined
      calls.add(callId)

      if (!available) return undefined
      available = false

      return latest
    },
    endResponse() {
      available = false
    }
  }
}
