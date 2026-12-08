import { Stream } from 'effect'
import { LLMHeartbeat, type LLMEvent } from '@yolk-sdk/agent/loop'
import { coalesceToolInputDeltas } from './tool-input-internal.ts'

/**
 * A response body's text: one element per network read (`read: true`), then, when the body ended
 * inside a multi-byte character, the decoder's flush of it (`read: false`, U+FFFD), which is no
 * read. `Stream.decodeText` gives the same text but cannot tell the flush from a read, which would
 * make one read two heartbeats.
 */
export type BodyText = {
  readonly text: string
  readonly read: boolean
}

export const decodeBodyReads = <E, R>(
  body: Stream.Stream<Uint8Array, E, R>
): Stream.Stream<BodyText, E, R> =>
  Stream.suspend(() => {
    const decoder = new TextDecoder()

    return body.pipe(
      Stream.map((bytes): BodyText => ({
        text: decoder.decode(bytes, { stream: true }),
        read: true
      })),
      Stream.concat(
        Stream.suspend((): Stream.Stream<BodyText> => {
          const flushed: BodyText = { text: decoder.decode(), read: false }

          return flushed.text.length > 0 ? Stream.make(flushed) : Stream.empty
        })
      )
    )
  })

/**
 * One body read's events as a streaming provider emits them: each call's streamed input joined
 * (`coalesceToolInputDeltas`), or, when the read produced no event (a `ping`, an SSE comment, an
 * empty, ignored or unknown frame, part of one), one `Heartbeat`, so a liveness deadline sees the
 * connection is alive. Never more than one per read, none for a read with events, and none for the
 * decoder's final flush, which is no read (`BodyText.read`).
 */
export const bodyChunkEvents = (
  events: ReadonlyArray<LLMEvent>,
  body: BodyText
): ReadonlyArray<LLMEvent> =>
  events.length > 0 ? coalesceToolInputDeltas(events) : body.read ? [LLMHeartbeat.make({})] : []
