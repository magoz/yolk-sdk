# @yolk-sdk/mcp/client

What Effect's MCP client (`effect/ai` `McpClient`) does not have.

- `connectMcp`, `layerMcpHttp`: that client over Streamable HTTP, in the version the server speaks.
- `callMcpTool`, `resumeMcpTool`: a call that answers a Yolk `ToolResult`, or a paused call to
  store, ask a person about and go on with, possibly in another process. Results are checked against
  the tool's output schema, and large files can stream into the host's storage (`files`).
- `resolveMcpTools`, `mcpToolToToolDef`: listed tools as Yolk tool definitions.
- `McpEventClient`, `verifyMcpWebhook`: a server's events by webhook, and the check of a delivery.
- `mcpToolHints`: a tool's annotations as the server sent them, not as Effect completes them.

Resources, prompts, skills and stdio come from `effect/ai`. Server config, credentials, permissions
and where pauses are stored are the host's. See the package README.
