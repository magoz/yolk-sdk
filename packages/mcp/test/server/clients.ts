/** The official SDK client and Effect's, over a server in the same process. */
import { Effect, Layer, Option, Predicate } from 'effect'
import * as Schema from 'effect/Schema'
import { McpClient, McpProtocol } from 'effect/ai'
import { HttpClient, HttpClientResponse } from 'effect/http'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'

export type Handler = (request: Request) => Promise<Response>

export const endpoint = 'https://mcp.example.test/mcp'

export type Era = 'modern' | 'legacy'

export type Exchange = {
  readonly method: string
  readonly rpc: string | undefined
  readonly status: number
  readonly session: string | null
}

const decodeMethod = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ method: Schema.String }))
)

/** The handler, and what it was asked and answered. */
export const recorded = (handler: Handler) => {
  const exchanges: Array<Exchange> = []

  const recording: Handler = async request => {
    const body = await request.clone().text()
    const response = await handler(request)

    exchanges.push({
      method: request.method,
      rpc: Option.getOrUndefined(Option.map(decodeMethod(body), ({ method }) => method)),
      status: response.status,
      session: response.headers.get('mcp-session-id')
    })

    return response
  }

  return { handler: recording, exchanges }
}

/** The official client, connected; it approves every form it is shown. */
export const sdkClient = async (
  handler: Handler,
  era: Era,
  options: {
    readonly url?: string
    readonly onForm?: (params: unknown) => void
    readonly onToolsChanged?: () => void
  } = {}
) => {
  const { onForm, onToolsChanged } = options

  const client = new Client(
    { name: 'sdk', version: '1' },
    {
      capabilities: onForm === undefined ? {} : { elicitation: { form: {} } },
      versionNegotiation: { mode: era === 'modern' ? { pin: '2026-07-28' } : 'legacy' },
      listChanged: onToolsChanged === undefined ? {} : { tools: { onChanged: onToolsChanged } }
    }
  )

  if (onForm !== undefined) {
    client.setRequestHandler('elicitation/create', async ({ params }) => {
      onForm(params)

      return { action: 'accept', content: { decision: 'approve' } }
    })
  }

  await client.connect(
    new StreamableHTTPClientTransport(new URL(options.url ?? endpoint), {
      fetch: (input, init) => handler(new Request(input, init))
    })
  )

  return client
}

export const effectProtocols = [
  McpProtocol.v2026_07_28,
  McpProtocol.v2025_11_25,
  McpProtocol.v2025_06_18,
  McpProtocol.v2025_03_26
]

export const effectClient = (handler: Handler, protocol: (typeof effectProtocols)[number]) =>
  McpClient.layerHttp({
    name: 'effect',
    version: '1',
    url: endpoint,
    protocol,
    extensions: { skills: true }
  }).pipe(
    Layer.provide(
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make(request =>
          Effect.promise(() =>
            handler(
              new Request(request.url, {
                method: request.method,
                headers: request.headers,
                body: Predicate.isTagged(request.body, 'Uint8Array')
                  ? new TextDecoder().decode(request.body.body)
                  : null
              })
            )
          ).pipe(Effect.map(response => HttpClientResponse.fromWeb(request, response)))
        )
      )
    )
  )
