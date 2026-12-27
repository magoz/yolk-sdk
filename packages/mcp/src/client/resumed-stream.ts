import { Duration, Effect, Option, Predicate, Stream } from 'effect'
import { Sse } from 'effect/encoding'
import * as Schema from 'effect/Schema'
import { HttpClient, HttpClientRequest, type HttpClientResponse } from 'effect/http'
import { mediaTypeOf, withBody } from './response-body.ts'

/** Tries in a row that bring nothing new before the answer counts as lost, as in the official SDK. */
const fruitlessTries = 2

/** Until the server names a time (`retry`). */
const defaultRetry = Duration.seconds(1)

const isEventStream = (response: HttpClientResponse.HttpClientResponse) =>
  mediaTypeOf(response) === 'text/event-stream'

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))

/** A JSON-RPC response, which ends the exchange; requests and notifications of the server do not. */
const isAnswer = (data: string) =>
  Option.exists(
    decodeJson(data),
    message => Predicate.hasProperty(message, 'result') || Predicate.hasProperty(message, 'error')
  )

type Progress = {
  readonly lastEventId: string | undefined
  readonly retry: Duration.Duration
  readonly answered: boolean
  /** How often in a row the rest was asked for and brought no event. */
  readonly fruitless: number
}

/**
 * Goes on with an answer whose connection ended early. In the `initialize` era a server that gives
 * its events ids may close a stream at will, and the client asks for the rest with a `GET` naming
 * the last one (MCP `2025-11-25` basic/transports, "Resumability and Redelivery"). Only whole
 * events pass, so what was cut is read from the redelivery, never in half. A stream without ids
 * ends where it ends, as does one that has its answer.
 *
 * Effect's client does not resume. This stands in until it does.
 */
export const resumeEventStreams = (http: HttpClient.HttpClient): HttpClient.HttpClient => {
  const ask = (request: HttpClientRequest.HttpClientRequest, progress: Progress) =>
    progress.answered || progress.lastEventId === undefined || progress.fruitless >= fruitlessTries
      ? Stream.empty
      : HttpClientRequest.get(request.url).pipe(
          HttpClientRequest.setHeaders({
            ...request.headers,
            accept: 'text/event-stream',
            'last-event-id': progress.lastEventId
          }),
          http.execute,
          Effect.delay(progress.retry),
          Effect.map(response =>
            isEventStream(response) ? events(request, response, progress) : Stream.empty
          ),
          Effect.orElseSucceed(() => again(request, progress)),
          Stream.unwrap
        )

  const again = (
    request: HttpClientRequest.HttpClientRequest,
    progress: Progress
  ): Stream.Stream<string> =>
    Stream.suspend(() => ask(request, { ...progress, fruitless: progress.fruitless + 1 }))

  const events = (
    request: HttpClientRequest.HttpClientRequest,
    response: HttpClientResponse.HttpClientResponse,
    before: Progress
  ): Stream.Stream<string> =>
    Stream.suspend(() => {
      let progress = before
      let isFruitless = true
      const whole: Array<string> = []

      const parser = Sse.makeParser(
        event => {
          if (event._tag === 'Retry') {
            progress = { ...progress, retry: event.duration }

            return
          }

          isFruitless = false

          progress = {
            ...progress,
            lastEventId: event.id ?? progress.lastEventId,
            answered: progress.answered || isAnswer(event.data),
            fruitless: 0
          }

          whole.push(Sse.encoder.write(event))
        },
        // The reader has a bound of its own.
        { maxEventSize: Number.MAX_SAFE_INTEGER }
      )

      return response.stream.pipe(
        Stream.decodeText,
        // A connection that breaks is one that ends: what is missing is asked for next.
        Stream.catch(() => Stream.empty),
        Stream.flatMap(chunk => {
          parser.feed(chunk)

          return Stream.fromIterable(whole.splice(0))
        }),
        Stream.concat(
          Stream.suspend(() => (isFruitless ? again(request, progress) : ask(request, progress)))
        )
      )
    })

  return HttpClient.transform(http, (sent, request) =>
    Effect.map(sent, response =>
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
        : response
    )
  )
}
