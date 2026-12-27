/** `mcpServerTools` on Effect's own layer: one server for the process, tools per request. */
import { Context, Effect, Layer } from 'effect'
import { McpProtocol, McpServer } from 'effect/ai'
import { HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { describe, expect, it } from 'vitest'
import { ToolDef, ToolResult } from '@yolk-sdk/agent/protocol'
import { mcpServerTools, type McpServerToolSet } from '../../src/server'
import { sdkClient } from './clients'
import { modernRequest } from './mcp-requests'

class OwnerTools extends Context.Service<OwnerTools, McpServerToolSet>()('test/OwnerTools') {}

const toolsOf = (token: string): McpServerToolSet => ({
  tools: [
    {
      def: ToolDef.make({ name: token, description: token, parameters: { type: 'object' } }),
      execute: call =>
        Effect.sleep('5 millis').pipe(
          Effect.as(ToolResult.make({ toolCallId: call.id, content: token }))
        )
    }
  ]
})

const auth = HttpRouter.middleware<{ provides: OwnerTools }>()(effect =>
  Effect.gen(function* () {
    const { headers } = yield* HttpServerRequest.HttpServerRequest

    return headers.authorization === undefined
      ? HttpServerResponse.empty({ status: 401 })
      : yield* Effect.provideService(effect, OwnerTools, toolsOf(headers.authorization))
  })
)

describe('tools of a server shared by many callers', () => {
  it('are each caller’s own', async () => {
    const app = HttpRouter.toWebHandler(
      McpServer.layerHttpRequestScoped({
        name: 'shared',
        version: '1.0.0',
        path: '/mcp',
        protocols: [McpProtocol.v2026_07_28],
        registrations: mcpServerTools(OwnerTools)
      }).pipe(Layer.provide(auth.layer)),
      { disableLogger: true }
    )

    expect((await app.handler(modernRequest({ method: 'tools/list' }))).status).toBe(401)

    const found = await Promise.all(
      Array.from({ length: 10 }, async (_, index) => {
        const token = `t${index}`

        const client = await sdkClient(request => {
          const headers = new Headers(request.headers)

          headers.set('authorization', token)

          return app.handler(new Request(request, { headers }))
        }, 'modern')

        const { tools } = await client.listTools()
        const { content } = await client.callTool({ name: token, arguments: {} })

        return { listed: tools.map(tool => tool.name), content }
      })
    )

    expect(found).toEqual(
      found.map((_, index) => ({
        listed: [`t${index}`],
        content: [{ type: 'text', text: `t${index}` }]
      }))
    )
    await app.dispose()
  })
})
