import { LLMHeartbeat, type LLMEvent } from '@yolk-sdk/agent/loop'
import { coalesceToolInputDeltas } from './tool-input-internal.ts'

/**
 * One body read's events as a streaming provider emits them: each call's streamed input joined
 * (`coalesceToolInputDeltas`), or, when the read produced no event (a `ping`, an SSE comment, an
 * empty, ignored or unknown frame, part of one), one `Heartbeat`, so a liveness deadline sees the
 * connection is alive. Never more than one per read, and none for a read with events.
 */
export const bodyChunkEvents = (events: ReadonlyArray<LLMEvent>): ReadonlyArray<LLMEvent> =>
  events.length === 0 ? [LLMHeartbeat.make({})] : coalesceToolInputDeltas(events)
