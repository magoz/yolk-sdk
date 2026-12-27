import { Effect, Layer } from 'effect'
import { McpProtocol, McpServer } from 'effect/ai'
import { NodeStdio } from '@effect/platform-node'
import { ToolDef, ToolResult } from '@yolk-sdk/agent/protocol'
import { mcpServerTools } from '@yolk-sdk/mcp/server'

const registrations = mcpServerTools({
  tools: [
    {
      def: ToolDef.make({ name: 'echo', description: 'Echo', parameters: { type: 'object' } }),
      execute: call =>
        Effect.succeed(ToolResult.make({ toolCallId: call.id, content: 'local result' }))
    }
  ]
})

const server = McpServer.runStdio({
  name: 'local',
  version: '0',
  protocols: [McpProtocol.v2025_11_25],
  registrations
})

void Effect.runPromise(
  server.pipe(Effect.provide(Layer.mergeAll(McpServer.McpServer.layer, NodeStdio.layer)))
)
