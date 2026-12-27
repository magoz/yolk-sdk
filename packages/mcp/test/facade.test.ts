import { describe, expect, it } from '@effect/vitest'

describe('@yolk-sdk/mcp subpaths', () => {
  it('imports every public subpath', async () => {
    const [root, client, conformance, protocol, server] = await Promise.all([
      import('@yolk-sdk/mcp'),
      import('@yolk-sdk/mcp/client'),
      import('@yolk-sdk/mcp/conformance'),
      import('@yolk-sdk/mcp/protocol'),
      import('@yolk-sdk/mcp/server')
    ])

    expect(root).toBeDefined()
    expect(client.layerMcpHttp).toBeDefined()
    expect(client.callMcpTool).toBeDefined()
    expect(client.resumeMcpTool).toBeDefined()
    expect(conformance.mcpConformanceCases).toHaveLength(9)
    expect(protocol.latestMcpProtocolVersion).toBe('2026-07-28')
    expect(server.mcpServerTools).toBeDefined()
    expect(server.handleMcpHttpRequest).toBeDefined()
  })
})
