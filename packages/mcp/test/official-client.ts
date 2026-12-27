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

/** Uses the official client on `url`, in the version it negotiates. */
const withOfficialClient = <A>(
  url: string,
  layer: Layer.Layer<HttpClient.HttpClient>,
  use: (client: Client) => Promise<A>
) =>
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

    const used = await use(client)

    await client.close()

    return used
  })

export const officialListing = (url: string, layer: Layer.Layer<HttpClient.HttpClient>) =>
  withOfficialClient(url, layer, async client => (await client.listTools()).tools)

/** Lists the tools of `url`, then calls `name`. */
export const officialCall = (
  url: string,
  layer: Layer.Layer<HttpClient.HttpClient>,
  name: string
) =>
  withOfficialClient(url, layer, async client => {
    await client.listTools()

    return client.callTool({ name, arguments: {} })
  })
