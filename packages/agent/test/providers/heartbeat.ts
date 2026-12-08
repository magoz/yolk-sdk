import { Stream } from 'effect'
import { isLlmHeartbeat, type LLMEvent, type LLMHeartbeat } from '@yolk-sdk/agent/loop'

/** Every event but a keepalive (`Heartbeat`): what a provider test asserts about the model. */
export type ModelEvent = Exclude<LLMEvent, LLMHeartbeat>

export const isModelEvent = (event: LLMEvent): event is ModelEvent => !isLlmHeartbeat(event)

/**
 * A provider stream without its keepalives, for tests of what the model said: how many
 * `Heartbeat`s a scripted body yields depends on its chunking, which `heartbeat.test.ts` covers.
 */
export const withoutHeartbeats = <E, R>(
  stream: Stream.Stream<LLMEvent, E, R>
): Stream.Stream<ModelEvent, E, R> => Stream.filter(stream, isModelEvent)
