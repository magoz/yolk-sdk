/**
 * The official MCP client over an Effect `HttpClient`: an independent party that says how a server
 * is to be treated. Only tests have it.
 */
import { Effect, type Layer } from 'effect'
import { HttpClient, HttpClientRequest } from 'effect/http'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'

const requestOf = async (request: Request) => {
  const headers = Object.fromEntries(request.headers.entries())
  const body = new Uint8Array(await request.arrayBuffer())

  const empty = HttpClientRequest.empty.pipe(
    HttpClientRequest.setMethod(request.method === 'POST' ? 'POST' : 'GET'),
    HttpClientRequest.setUrl(request.url),
    HttpClientRequest.setHeaders(headers)
  )

  return body.byteLength === 0
    ? empty
    : HttpClientRequest.bodyUint8Array(empty, body, 'application/json')
}

/** Lists the tools of `url` as the official client does, in the version it negotiates. */
export const officialListing = (url: string, layer: Layer.Layer<HttpClient.HttpClient>) =>
  Effect.tryPromise(async () => {
    const client = new Client(
      { name: 'official', version: '0' },
      { versionNegotiation: { mode: 'auto' } }
    )

    await client.connect(
      new StreamableHTTPClientTransport(new URL(url), {
        fetch: async (input, init) => {
          const request = await requestOf(new Request(input, init))

          return Effect.runPromise(
            Effect.gen(function* () {
              const response = yield* HttpClient.execute(request)
              const bytes = yield* response.arrayBuffer
              const isBare = response.status === 204 || response.status === 202

              return new Response(isBare ? null : bytes, {
                status: response.status,
                headers: response.headers
              })
            }).pipe(Effect.provide(layer))
          )
        }
      }),
      { timeout: 5_000 }
    )

    const { tools } = await client.listTools()

    await client.close()

    return tools
  })
