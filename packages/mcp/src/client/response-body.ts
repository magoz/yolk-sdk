import { Effect, Stream } from 'effect'
import { type HttpClientRequest, HttpClientResponse } from 'effect/http'

export const mediaTypeOf = (response: HttpClientResponse.HttpClientResponse) =>
  response.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase()

/** Statuses whose answer has no body, and which a web `Response` refuses to make with one. */
const bodiless: ReadonlySet<number> = new Set([204, 205, 304])

/**
 * The same response with another body, read only as fast as whoever reads it, with the services
 * (clock, tracer, logger) of whoever asked for it.
 */
export const withBody = (
  request: HttpClientRequest.HttpClientRequest,
  response: HttpClientResponse.HttpClientResponse,
  body: Stream.Stream<Uint8Array, unknown>
) =>
  bodiless.has(response.status)
    ? Effect.succeed(response)
    : Effect.map(Effect.context<never>(), context =>
        HttpClientResponse.fromWeb(
          request,
          new Response(
            Stream.toReadableStreamWith(body, context, { strategy: { highWaterMark: 0 } }),
            {
              status: response.status,
              headers: Object.entries(response.headers)
            }
          )
        )
      )
