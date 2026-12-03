import { Predicate } from 'effect'
import { LLMToolInputDelta, type LLMEvent } from '@yolk-sdk/agent/loop'

/**
 * One network read's events with each call's streamed input joined: within each run of
 * consecutive `ToolInputDelta`s, one delta per call, at its first fragment's place, its fragments
 * in order. A model streams arguments a few characters an event, so a large input would otherwise
 * be one event per fragment (100 KB: about 12,800); joined, it is at most one per call per read.
 * Any other event (a call's start or end, text) ends a run, so nothing moves across it.
 */
export const coalesceToolInputDeltas = (
  events: ReadonlyArray<LLMEvent>
): ReadonlyArray<LLMEvent> => {
  const joined: Array<LLMEvent> = []
  let run = new Map<string, number>()

  for (const event of events) {
    if (!Predicate.isTagged(event, 'ToolInputDelta')) {
      run = new Map()
      joined.push(event)

      continue
    }

    const at = run.get(event.id)
    const earlier = at === undefined ? undefined : joined[at]

    if (
      at !== undefined &&
      earlier !== undefined &&
      Predicate.isTagged(earlier, 'ToolInputDelta')
    ) {
      joined[at] = LLMToolInputDelta.make({ id: event.id, delta: `${earlier.delta}${event.delta}` })

      continue
    }

    run.set(event.id, joined.length)
    joined.push(event)
  }

  return joined
}
