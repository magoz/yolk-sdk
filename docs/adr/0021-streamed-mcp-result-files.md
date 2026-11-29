# Streamed MCP result files

Status: accepted.

Builds on [ADR 0013](0013-typed-tool-results.md) (an MCP call's blobs, images and audio are file
fields, `FileStored` a file the host already stored) and [ADR 0009](0009-file-claim-check.md).

## Context

A remote call answered a file block as base64 inside its JSON-RPC response (an image's or audio's
`data`, an embedded resource's `blob`). Every copy of it was whole at once: the Effect fetch bridge
read the body (`arrayBuffer`), the SDK read its text and parsed it, its schema ran `atob` over each
base64 string, and `mcpToolResult` decoded the bytes (`base64ToBytes`) before the host stored them.
A 60 MiB image cost well over 300 MiB, in a host (a Durable Object's isolate, 128 MB) that may share
that memory with others. The SDK (`@modelcontextprotocol/client` 2.4.0) parses each response whole
(`response.json()`, or `JSON.parse` of each SSE event's data) and offers no hook into that parse.

## Decision

- The remote call functions (`callRemoteMcpServerTool`, `callRemoteMcpServerToolResumable`,
  `resumeRemoteMcpServerToolCall`) take an optional `files: McpResultFileSink`. Without it nothing
  changes.
- With it the fetch bridge streams each response body to the SDK through a rewrite
  (`makeEffectFetch`'s `rewrite`), read only as fast as the SDK reads it. An `application/json`
  body, or each `text/event-stream` event's `data` lines, is scanned as it arrives
  (`result-scan-internal.ts`): the scan follows only strings and containers, and every byte passes
  on unchanged but the string of `result.content[i].data` or `result.content[i].resource.blob`
  (whatever the block's `type`, which may come after it) of at least `minStreamedChars` base64
  characters (default 64 KiB). That string is replaced by a placeholder (a per-call random token
  that is base64 itself, so the SDK's `atob` check passes it) and decoded as it streams (JSON
  escapes resolved, base64 as `atob` reads it) into the sink's `stage`, which runs on its own fiber
  in the call's scope behind a one-chunk queue: the scan waits for the sink. A shorter string is
  held (at most `minStreamedChars` bytes) and passed on whole, so a small result is exactly what it
  was.
- The SDK parses what is left. `mcpToolResult` (`mcpToolResultWithFiles`) finds each placeholder's
  staged file, commits it under the block's name and type (only then known: `mimeType` may follow
  `data`) and returns it as `FileStored`, viewed as the sink's `view` decides (default: images and
  audio, as held ones). An error result shows such a block as its fallback text and commits nothing;
  text that was no base64 is `FileUnavailable` `invalid base64` (the held path's answer); a sink
  that failed or a refused commit is `storage unavailable`.
- What a response may hold outside its streamed strings is bounded by the sink's `maxInlineBytes`;
  past it the body fails and the call fails `McpError` `too_large` (a new cause). A diverted string
  holding a raw control byte fails it `parse`, as `JSON.parse` would have.
- A body that fails, ends or is stopped inside a diverted string fails that file's stream (`cut`),
  so its sink stores nothing; the call fails as the SDK reports the broken body. Staged files are
  committed only once the result is adapted, and the call's scope closes after that, releasing every
  staging: a call that never adapts its result (an error answer, a pause, a failure, an
  interruption) stores nothing.
- `resource_link` blocks are never fetched by the client: they stay a line of text with the link.

## Consequences

- At most a few chunks of a file are in flight in the client (a 60 MiB image streams through in
  under a second in `packages/mcp/test/client/streamed-files.test.ts`, with at most eight 48 KiB
  chunks decoded but not yet taken); what the sink holds is the host's (a multipart part, for an R2
  sink).
- The scan is a byte loop in JavaScript over every response of a call with `files` (its listing
  too), about 100 MiB of base64 a second on a laptop.
- A `data` or `blob` string at those paths of a block that turns out not to be a file block is
  staged and released unused.
- `structuredContent` or text holding large base64 is not streamed: it counts against
  `maxInlineBytes`.
- On an SSE answer the SDK reports a broken stream to the transport's `onerror` and settles the call
  by its own rules (it may only time out); the call still fails and stores nothing.
