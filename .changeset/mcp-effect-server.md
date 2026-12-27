---
'@yolk-sdk/mcp': minor
---

Breaking: `@yolk-sdk/mcp` is built on Effect's own MCP client and server (`effect/ai`) and keeps only what those do not have. The official SDK is no longer a dependency and no longer re-exported; `./core`, `./client/node` and `./server/node` are gone. The package README has a table of every old name and its new one ("Coming from the official SDK").

Client:

- `layerMcpHttp` (or `connectMcp`) gives Effect's `McpClient` in the version the server speaks. `callMcpTool` and `resumeMcpTool` take that client. They replace `listRemoteMcpServerTools`, `callRemoteMcpServerTool`, `callRemoteMcpServerToolResumable` and `resumeRemoteMcpServerToolCall`: list with `client.listTools()`, adapt with `resolveMcpTools`, call with the listed tool.
- Every call answers `Complete` or `InputRequired`. Every call names its `timeout` (it was 30 s unless you said otherwise), and one message is bounded at 16 MiB (`maxMessageBytes`).
- Failures are Effect's `McpClientError` with a typed `reason`; `McpError` is gone. An answer that is no valid pause is a `ValidationError`, no longer an `McpInputRequiredError`.
- `mcpToolHints(tool)` answers the four hints as the server sent them. Effect's `tool.annotations` has defaults filled in: do not read "not said" from it.
- An output schema that cannot be read is logged and the answer accepted, instead of failing the call before it is sent.
- A call, listing or test under a `TestClock` now follows that clock.
- When a server asks something while a tool runs (a `ping`), what it makes of the reply no longer matters to the call. After a deadline, an older server that hangs costs 2 s at most, and 250 ms when an interruption closes the connection.
- Local servers over stdio are Effect's `McpClient.layerStdio`.
- `mcpToolToToolDef` and `exposure` take Effect's `McpSchema.Tool`. The `JsonRpc*`, `Initialize*`, `make*` and `decode*` helpers are gone.

Server:

- `makeMcpToolServer({ name, version, tools, approvals })` is now two calls. `mcpServerTools({ tools, approvals })` is a layer that adds Yolk tools to any Effect `McpServer`; `handleMcpHttpRequest({ name, version, registrations }, request)` answers one web request with a server built for it, in both protocol eras and without a session. Skills, resources and prompts are Effect's own layers beside it.
- `approvals` takes the server's name, which its states are bound to: `{ serverName, key, principal, ttlSeconds }`. Prompts that were open during the upgrade are asked again.
- `runStdioMcpServer` is gone: use `McpServer.runStdio` or `McpServer.layerStdio` with `mcpServerTools`. So are `handleLine` and `handleJson`.
- `declaresFormElicitation` is no longer exported, `McpServerCallOutcome` holds Effect's `McpSchema.InputRequired`, and `McpServerError.cause` no longer has `parse` and `protocol`.
- Arguments are checked against the tool's input schema before anyone is asked and before anything runs. Every request body is bounded by `maxRequestBodySize`, those without `MCP-Protocol-Version` too. A 2025-era `tools/call` of an approval tool says why nothing ran, whatever its headers. A tool that dies answers an error result that says nothing of the cause; the log names the tool, and the cause goes to Effect's `ErrorReporter`.
- A request that names version `2024-10-07` is answered `400`. For `2025-03-26` and `2024-11-05`, the root of a listed input schema keeps only `type`, `properties`, `required` and `$defs`.
