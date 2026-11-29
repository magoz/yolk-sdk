import { Context, Effect, Stream } from 'effect'
import type { FetchLike } from '@modelcontextprotocol/client'
import { HttpClientRequest } from 'effect/http'
import type { HttpClient } from 'effect/http'

const makeRequest = (request: Request) => {
  switch (request.method) {
    case 'DELETE':
      return HttpClientRequest.delete(request.url)
    case 'GET':
      return HttpClientRequest.get(request.url)
    case 'HEAD':
      return HttpClientRequest.head(request.url)
    case 'OPTIONS':
      return HttpClientRequest.options(request.url)
    case 'PATCH':
      return HttpClientRequest.patch(request.url)
    case 'POST':
      return HttpClientRequest.post(request.url)
    case 'PUT':
      return HttpClientRequest.put(request.url)
    default:
      throw new TypeError(`Unsupported HTTP method: ${request.method}`)
  }
}

const hasResponseBody = (request: Request, status: number) =>
  request.method !== 'HEAD' && status !== 204 && status !== 205 && status !== 304

/**
 * Rewrites a response body as it streams (`makeMcpResultFiles`' `rewrite`): its media type, then
 * the body as it arrives; the SDK reads what it answers.
 */
export type ResponseBodyRewrite = (
  contentType: string | undefined,
  body: Stream.Stream<Uint8Array, unknown>
) => Stream.Stream<Uint8Array, unknown>

/**
 * The SDK's `fetch` over an Effect `HttpClient`. Without `rewrite` a response body is read whole
 * before the SDK gets it; with one it streams to the SDK through `rewrite`, read only as fast as
 * the SDK reads it (and stopped when the request's signal aborts).
 */
export const makeEffectFetch =
  (http: HttpClient.HttpClient, rewrite?: ResponseBodyRewrite): FetchLike =>
  async (input, init) => {
    const webRequest = new Request(input, init)

    const bytes =
      webRequest.method === 'GET' || webRequest.method === 'HEAD'
        ? undefined
        : new Uint8Array(await webRequest.arrayBuffer())

    const headers: Record<string, string> = {}
    webRequest.headers.forEach((value, key) => {
      headers[key] = value
    })
    let request = makeRequest(webRequest).pipe(HttpClientRequest.setHeaders(headers))

    if (bytes !== undefined && bytes.length > 0) {
      request = HttpClientRequest.bodyUint8Array(
        request,
        bytes,
        webRequest.headers.get('content-type') ?? undefined
      )
    }

    const response = await Effect.runPromise(http.execute(request), { signal: webRequest.signal })

    if (!hasResponseBody(webRequest, response.status)) {
      return new Response(undefined, {
        status: response.status,
        headers: Object.entries(response.headers)
      })
    }

    const body =
      rewrite === undefined
        ? new Uint8Array(await Effect.runPromise(response.arrayBuffer))
        : Stream.toReadableStreamWith(
            rewrite(response.headers['content-type'], response.stream),
            Context.empty(),
            { signal: webRequest.signal }
          )

    return new Response(body, {
      status: response.status,
      headers: Object.entries(response.headers)
    })
  }
