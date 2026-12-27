import { describe, expect, it } from '@effect/vitest'
import { Client, defaultMcpClientInfo } from '@yolk-sdk/mcp/client'
import { DiscoverRequestSchema } from '@yolk-sdk/mcp/core'
import { latestMcpProtocolVersion, makeJsonRpcRequest } from '@yolk-sdk/mcp/protocol'
import { mcpServerTools } from '@yolk-sdk/mcp/server'

describe('@yolk-sdk/mcp subpaths', () => {
  it('imports every public subpath', async () => {
    const [root, client, nodeClient, conformance, core, protocol, server] = await Promise.all([
      import('@yolk-sdk/mcp'),
      import('@yolk-sdk/mcp/client'),
      import('@yolk-sdk/mcp/client/node'),
      import('@yolk-sdk/mcp/conformance'),
      import('@yolk-sdk/mcp/core'),
      import('@yolk-sdk/mcp/protocol'),
      import('@yolk-sdk/mcp/server')
    ])

    expect(root).toBeDefined()
    expect(client.defaultMcpClientInfo).toBeDefined()
    expect(nodeClient.StdioClientTransport).toBeDefined()
    expect(nodeClient.listMcpToolsNode).toBeDefined()
    expect(conformance.mcpConformanceCases).toHaveLength(9)
    expect(core.DiscoverRequestSchema).toBeDefined()
    expect(protocol.makeJsonRpcRequest).toBeDefined()
    expect(server.mcpServerTools).toBeDefined()
    expect(server.handleMcpHttpRequest).toBeDefined()
  })

  it('exports client, protocol, and server subpaths', () => {
    const request = makeJsonRpcRequest({ id: 1, method: 'tools/list', params: {} })
    const tools = mcpServerTools({ tools: [] })

    expect(defaultMcpClientInfo.name).toBe('yolk')
    expect(DiscoverRequestSchema).toBeDefined()
    expect(latestMcpProtocolVersion).toBe('2026-07-28')
    expect(Client).toBeDefined()
    expect(request.method).toBe('tools/list')
    expect(tools).toBeDefined()
  })
})
