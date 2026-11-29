# @yolk-sdk/mcp/client

Full-core MCP v2 client exports plus Effect/Yolk tool adapters.

## What it provides

- Official `Client` and Streamable HTTP APIs for MCP `2026-07-28`.
- Tools, resources, prompts, completions, MRTR, subscriptions, caching, and OAuth protocol helpers.
- Automatic modern-to-legacy negotiation when `versionNegotiation.mode` is `auto`.
- Effect `HttpClient`-backed remote Yolk tool listing and calling.
- Node stdio transports and convenience wrappers through `@yolk-sdk/mcp/client/node`.
- MCP tool-to-Yolk `ToolDef` / `ToolResult` adapters.
- Durable form elicitation (MRTR): `callRemoteMcpServerToolResumable` answers `Complete` or a
  serializable `InputRequired` pause; `resumeRemoteMcpServerToolCall` retries with the exact
  `requestState` and the host's decisions. Opt in with `McpClientOptions.elicitation`.
- Typed results (ADR 0013): calls return `structuredContent` `{ value, files }`; registrations set
  `decodeOutput: mcpToolOutputDecoder`; calls outside `resolveTools` pass `fileCapture` (else blobs
  are `FileUnavailable`). Local calls list before they call and validate `structuredContent`.
- Streamed result files (ADR 0021): pass `files` (`McpResultFileSink`) to the remote call functions
  and an image's or audio's `data`, an embedded resource's `blob` or `text`, or a text block's
  `text`, of more than `minStreamedChars` bytes of JSON text (a text: `minStreamedTextChars`), is
  decoded into the sink as the response streams (JSON or SSE), never whole in memory, and becomes a
  `FileStored` (a text with a bounded preview, `textPreviewBytes`); the rest of the response is
  bounded by `maxInlineBytes` (`McpError` `too_large`). A `resource_link` is never fetched: it stays
  a line of text with its URI.

The official `Client` keeps its upstream legacy default. Select
`versionNegotiation: { mode: 'auto' }` or pin `2026-07-28` for modern MCP.

## Boundaries

- No persisted config, credential store, app auth, or product permissions.
- Effect/Yolk remote helpers require a host-provided `HttpClient` layer.
- Local Yolk helpers require platform process services; Node wrappers provide them at the host
  boundary.
- Local children receive only configured `environment` values with `extendEnv: false`.
- Local servers remain disabled unless `securityPolicy.allowLocalServers` is explicitly true.
