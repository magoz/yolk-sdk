# MCP Transports

Patterns for MCP client/server transport boundaries.

## Scope

- `@yolk-sdk/mcp/client`: what Effect's own MCP client (`effect/ai` `McpClient`) lacks: the version
  a server speaks, calls that pause and resume, checked and streamed results, a server's events by
  webhook. App owns config, credentials, and policy.
- `@yolk-sdk/mcp/server`: Yolk tools on Effect's own MCP server (`effect/ai` `McpServer`), and a
  per-request HTTP host. Skills, resources, prompts and stdio are Effect's, used directly
  (`docs/adr/0029-effect-mcp.md`).
- Wire schemas are Effect's (`McpSchema`).
- No app auth implementation, credential storage, product permissions, or provider SDKs in MCP
  packages.

## JSON Boundaries

Decode wire JSON in two steps:

```typescript
const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))
const decodeJsonRpcMessage = Schema.decodeUnknownEffect(JsonRpcMessageSchema)

const decodeMessage = (line: string) => decodeJson(line).pipe(Effect.flatMap(decodeJsonRpcMessage))
```

Rules:

- Use `Schema.fromJsonString(Schema.Unknown)` for JSON encode/decode.
- Do not use raw `JSON.parse/stringify` in production MCP paths.
- Parse errors map to JSON-RPC `-32700`.
- Invalid JSON-RPC shape or params map to `-32600`.
- Tool failures map to safe protocol-shaped errors/results; never leak secrets.

## Protocol eras

- HTTP clients connect with `connectMcp` or `layerMcpHttp`, which find out the version.
- MCP `2026-07-28` requests are stateless and carry version, client identity, and capabilities per
  request.
- Modern HTTP requests carry `MCP-Protocol-Version`, `Mcp-Method`, and applicable `Mcp-Name` /
  `Mcp-Param-*` headers.
- An event request (`events/subscribe`, `events/unsubscribe`) carries them too; the webhook it asks
  for is no MCP request, and `verifyMcpWebhook` checks it over the raw body.
- A dual-era HTTP server that keeps no session uses `handleMcpHttpRequest`; one that serves only
  `2026-07-28` may use Effect's `McpServer.layerHttpRequestScoped`.
- An Effect HTTP entrypoint that runs tools with its caller's context lets no tool outlive it: a
  streamed `Response` filled later would run them after the caller's scope closed. Read such streams
  to their end before returning, and await a cancelled call's finalizers (`handleMcpHttpRequest`,
  `packages/mcp/AGENTS.md`).
- Legacy `initialize` support remains available for `2025-11-25` and earlier peers.
- Modern results use `resultType`; cacheable operations preserve `ttlMs` and `cacheScope`.

## Stdio Boundaries

A stdio server is Effect's `McpServer.runStdio`, with the platform's `Stdio` provided at the edge:

```typescript
const server = McpServer.runStdio({
  name: 'local',
  version: '1.0.0',
  protocols: [McpProtocol.v2026_07_28, McpProtocol.v2025_11_25],
  registrations: mcpServerTools({ tools })
}).pipe(Effect.provide(Layer.mergeAll(McpServer.McpServer.layer, NodeStdio.layer)))
```

Rules:

- Use `Stdio.Stdio`, `Stream`, and `@effect/platform-node` layers.
- Do not use raw `node:readline`, `node:child_process`, or direct `process.stdin/stdout/stderr` in
  package code.
- Node CLI/test boundaries provide `NodeStdio.layer` explicitly.
- Do not write internal errors to stderr; return JSON-RPC errors when possible.
- A local server is reached with Effect's `McpClient.layerStdio`; its child process receives
  explicit env only (`extendEnv: false`).

## Error Model

Keep MCP errors typed and granular enough to map protocol codes:

```typescript
export class McpServerError extends Schema.TaggedError<McpServerError>()('McpServerError', {
  message: Schema.String,
  cause: Schema.Literals(['validation', 'tool_error', 'encoding'])
}) {}
```

Rules:

- Prefer tagged errors over untyped exceptions.
- Preserve JSON-RPC id exactly in responses/errors.
- Unknown methods return `-32601`.
- Unknown tools return `-32602`.
- A tool that fails, dies or is called with unfit arguments answers a result with `isError`, so the
  calling model can read it; a defect's cause is logged, never sent.

## Testing

- Test transports below UI level.
- Remote: fake `HttpClient` layers.
- Stdio servers: tiny fixture servers, with `NodeStdio.layer` at fixture boundary.
- Cover malformed JSON, invalid params, JSON-RPC error responses, non-2xx remote responses, unknown
  methods/tools, and tool failures.
- Where the protocol leaves room, the official SDK (a devDependency) is the referee: run it against
  the same server or client and compare.
