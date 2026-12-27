import { Context, Stream } from 'effect'
import { type HttpClientRequest, HttpClientResponse } from 'effect/http'

export const mediaTypeOf = (response: HttpClientResponse.HttpClientResponse) =>
  response.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase()

/** The same response with another body, read only as fast as whoever reads it. */
export const withBody = (
  request: HttpClientRequest.HttpClientRequest,
  response: HttpClientResponse.HttpClientResponse,
  body: Stream.Stream<Uint8Array, unknown>
) =>
  HttpClientResponse.fromWeb(
    request,
    new Response(Stream.toReadableStreamWith(body, Context.empty()), {
      status: response.status,
      headers: Object.entries(response.headers)
    })
  )
