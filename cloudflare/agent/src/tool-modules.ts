import type { Layer } from 'effect'
import type { HttpClient } from 'effect/http'
import type { McpRemoteServerConfig } from '../../../examples/next/lib/agents/mcp/schema.ts'
import { makeTextToolModules } from '../../../examples/next/lib/agents/tools/registry.ts'

export const makeCloudflareTextToolModules = (
  mcpServers: ReadonlyArray<McpRemoteServerConfig>,
  httpClientLayer?: Layer.Layer<HttpClient.HttpClient>
) => makeTextToolModules(mcpServers, httpClientLayer)
