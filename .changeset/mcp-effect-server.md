---
'@yolk-sdk/mcp': patch
---

Breaking: `@yolk-sdk/mcp/server` is built on Effect's own MCP server (`effect/ai` `McpServer`) and keeps only what that does not have. The official SDK is no longer re-exported.

- `makeMcpToolServer({ name, version, tools, approvals })` is now two calls. `mcpServerTools({ tools, approvals })` is a layer that adds Yolk tools to any Effect `McpServer`; `handleMcpHttpRequest({ name, version, registrations }, request)` answers one web request with a server built for it, in both protocol eras and without a session. Skills, resources and prompts are Effect's own layers beside it.
- `approvals` takes the server's name, which its states are bound to: `{ serverName, key, principal, ttlSeconds }`. Prompts that were open during the upgrade are asked again.
- `runStdioMcpServer` and `@yolk-sdk/mcp/server/node` are gone: use `McpServer.runStdio` or `McpServer.layerStdio` with `mcpServerTools`. So are `handleLine` and `handleJson`.
- `declaresFormElicitation` is no longer exported, `McpServerCallOutcome` holds Effect's `McpSchema.InputRequired`, and `McpServerError.cause` no longer has `parse` and `protocol`.
- Every request body is bounded by `maxRequestBodySize`, those without `MCP-Protocol-Version` too. A 2025-era `tools/call` of an approval tool says why nothing ran, whatever its headers. A tool that dies answers an error result that says nothing of the cause.
