import { Duration, Effect, Option, Predicate, Stream } from 'effect'
import { McpClientError } from 'effect/ai'
import { Sse } from 'effect/encoding'
import * as Schema from 'effect/Schema'
import { HttpBody, HttpClient, HttpClientRequest, type HttpClientResponse } from 'effect/http'
import { mediaType, withBody } from './response-body.ts'
import { McpResultScanError } from './result-files.ts'

/** Tries in a row that bring nothing new before the answer is lost, as in the official SDK. */
const fruitlessTries = 2

/** Until the server names a time (`retry`). */
const defaultRetry = Duration.seconds(1)

/** The least time between two tries, whatever the server names: `retry: 0` asks without a pause. */
const shortestRetry = Duration.millis(500)

const isEventStream = (response: HttpClientResponse.HttpClientResponse) =>
  mediaType(response.headers['content-type']) === 'text/event-stream'

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))

/** A JSON-RPC response, which ends the exchange; what else a server sends does not. */
const isAnswer = (data: string) =>
  Option.exists(
    decodeJson(data),
    message => Predicate.hasProperty(message, 'result') || Predicate.hasProperty(message, 'error')
  )

/**
 * An event has to be whole before it is passed on, so the bound of a message is kept here: the
 * reader behind this one would never see an event that does not end.
 */
const tooLong = new McpClientError.McpClientError({
  reason: new McpClientError.LimitError({ description: 'MCP SSE event exceeds maxMessageBytes' })
})

/** The failure `isOurs` knows, inside those that carried it here. */
const findCause = <A>(error: unknown, isOurs: (cause: unknown) => cause is A): Option.Option<A> => {
  let cause: unknown = error

  while (!isOurs(cause) && Predicate.hasProperty(cause, 'cause')) cause = cause.cause

  return isOurs(cause) ? Option.some(cause) : Option.none()
}

const isTooLong = (cause: unknown): cause is typeof tooLong => cause === tooLong

/** A failure of `readEventStreams` reaches the client inside others: the bound, named again. */
export const nameLimit = (error: McpClientError.McpClientError): McpClientError.McpClientError =>
  Option.getOrElse(findCause(error, isTooLong), () => error)

/** What ends the reading for good. A connection that breaks does not: the rest is asked for. */
type ReadingError = McpClientError.McpClientError | McpResultScanError

const isScanError = Schema.is(McpResultScanError)

type Progress = {
  readonly lastEventId: string | undefined
  readonly retry: Duration.Duration
  readonly answered: boolean
  /** How often in a row the rest was asked for and brought no event. */
  readonly fruitless: number
}

type EventStreamOptions = {
  /** The bound of one event, in characters. */
  readonly maxEventSize: number
  /** Whether the server may close a stream and keep the rest for later. */
  readonly resumes: boolean
}

/**
 * Reads the event streams of answers as the official client does, where Effect's own does not yet:
 *
 * - An event of another type than `message` is no message (servers keep connections open with
 *   them). Effect takes it for one and fails.
 * - In the `initialize` era a server that gives its events ids may close a stream at will, and the
 *   client asks for the rest with a `GET` naming the last one (MCP `2025-11-25` basic/transports,
 *   "Resumability and Redelivery"). Only whole events pass, so what was cut is read from the
 *   redelivery, never in half. A stream without ids ends where it ends, as does one that has its
 *   answer.
 */
export const readEventStreams = (
  http: HttpClient.HttpClient,
  { maxEventSize, resumes }: EventStreamOptions
): HttpClient.HttpClient => {
  const ask = (request: HttpClientRequest.HttpClientRequest, progress: Progress) =>
    !resumes ||
    progress.answered ||
    progress.lastEventId === undefined ||
    progress.fruitless >= fruitlessTries
      ? Stream.empty
      : request.pipe(
          HttpClientRequest.setMethod('GET'),
          HttpClientRequest.setBody(HttpBody.empty),
          HttpClientRequest.removeHeader('content-type'),
          HttpClientRequest.setHeaders({
            accept: 'text/event-stream',
            'last-event-id': progress.lastEventId
          }),
          http.execute,
          Effect.delay(Duration.max(progress.retry, shortestRetry)),
          Effect.map(response =>
            isEventStream(response) ? events(request, response, progress) : Stream.empty
          ),
          Effect.orElseSucceed(() => again(request, progress)),
          Stream.unwrap
        )

  const again = (
    request: HttpClientRequest.HttpClientRequest,
    progress: Progress
  ): Stream.Stream<string, ReadingError> =>
    Stream.suspend(() => ask(request, { ...progress, fruitless: progress.fruitless + 1 }))

  const events = (
    request: HttpClientRequest.HttpClientRequest,
    response: HttpClientResponse.HttpClientResponse,
    before: Progress
  ): Stream.Stream<string, ReadingError> =>
    Stream.suspend(() => {
      let progress = before
      let isFruitless = true
      const whole: Array<string> = []

      const parser = Sse.makeParser(
        event => {
          if (Predicate.isTagged(event, 'Retry')) {
            progress = { ...progress, retry: event.duration }

            return
          }

          const isMessage = event.event === 'message'

          isFruitless = false

          progress = {
            ...progress,
            lastEventId: event.id ?? progress.lastEventId,
            answered: progress.answered || (isMessage && isAnswer(event.data)),
            fruitless: 0
          }

          if (isMessage) whole.push(Sse.encoder.write(event))
        },
        { maxEventSize }
      )

      return response.stream.pipe(
        Stream.decodeText,
        // A connection that breaks is one that ends: what is missing is asked for next.
        Stream.catch(error =>
          Option.match(findCause(error, isScanError), {
            onNone: () => Stream.empty,
            onSome: Stream.fail
          })
        ),
        Stream.flatMap(chunk => {
          const overflow = parser.feed(chunk)
          const events = Stream.fromIterable(whole.splice(0))

          return overflow === undefined ? events : Stream.concat(events, Stream.fail(tooLong))
        }),
        Stream.concat(
          Stream.suspend(() => (isFruitless ? again(request, progress) : ask(request, progress)))
        )
      )
    })

  return HttpClient.transform(http, (sent, request) =>
    Effect.flatMap(sent, response =>
      request.method === 'POST' && isEventStream(response)
        ? withBody(
            request,
            response,
            events(request, response, {
              lastEventId: undefined,
              retry: defaultRetry,
              answered: false,
              fruitless: 0
            }).pipe(Stream.encodeText)
          )
        : Effect.succeed(response)
    )
  )
}
