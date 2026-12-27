/**
 * Server-sent event reading shared by the MCP conformance cases and the observer (internal).
 *
 * It does not mirror the SSE grammar by hand: it runs the parser the client reads with, Effect's
 * (`effect/encoding`), so every rule of it applies as the client applies it. The text is the bytes
 * the client got, decoded as it decodes them (UTF-8, a leading BOM removed). How they were cut
 * into chunks does not matter to that parser.
 *
 * @experimental
 */
import { Predicate } from 'effect'
import { Sse } from 'effect/encoding'

/** Every event the parser dispatches for `text`; an event that has not ended is none. */
const parsedEvents = (text: string): ReadonlyArray<Sse.Event> => {
  const events: Array<Sse.Event> = []

  const parser = Sse.makeParser(
    event => {
      if (Predicate.isTagged(event, 'Event')) events.push(event)
    },
    { maxEventSize: Number.MAX_SAFE_INTEGER }
  )

  parser.feed(text)

  return events
}

/**
 * The `data` of the events the client reads, in order: it skips an event with empty data (a
 * priming event) and one of another type than `message` (`readEventStreams`).
 */
export const sseMessagePayloads = (text: string): ReadonlyArray<string> =>
  parsedEvents(text)
    .filter(event => event.data.length > 0 && event.event === 'message')
    .map(event => event.data)

/** The `data` of every dispatched event with data, whatever its type (the conservative view). */
export const sseAllPayloads = (text: string): ReadonlyArray<string> =>
  parsedEvents(text)
    .filter(event => event.data.length > 0)
    .map(event => event.data)

const knownLine = /^(?:$|:|(?:data|event|id|retry)(?::|$))/

/**
 * Whether every line is one the SSE grammar gives a meaning. A parser skips any other line, so a
 * message hidden behind one is there for one reader and not for another.
 */
export const hasOnlyKnownSseLines = (text: string): boolean =>
  text.split(/\r\n|\r|\n/).every(line => knownLine.test(line))
