# Streamed MCP result files

Status: accepted.

Builds on [ADR 0013](0013-typed-tool-results.md) (an MCP call's blobs, images and audio are file
fields, `FileStored` a file the host already stored) and [ADR 0009](0009-file-claim-check.md).

_Since [ADR 0029](0029-effect-mcp.md) the client is Effect's: `files` is an input of `callMcpTool`
and `resumeMcpTool`, and a passed bound is a `LimitError`. The scan and the sink are unchanged._

## Context

A remote call answered a file block as base64 inside its JSON-RPC response (an image's or audio's
`data`, an embedded resource's `blob`). Every copy of it was whole at once: the Effect fetch bridge
read the body (`arrayBuffer`), the SDK read its text and parsed it, its schema ran `atob` over each
base64 string, and `mcpToolResult` decoded the bytes (`base64ToBytes`) before the host stored them.
A 60 MiB image cost well over 300 MiB, in a host (a Durable Object's isolate, 128 MB) that may share
that memory with others. Large text (a text block, an embedded text resource) is held the same way:
the body, its text, the parsed string. The SDK (`@modelcontextprotocol/client` 2.4.0) parses each
response whole (`response.json()`, or `JSON.parse` of each SSE event's data) and offers no hook into
that parse.

## Decision

- The remote call functions (`callRemoteMcpServerTool`, `callRemoteMcpServerToolResumable`,
  `resumeRemoteMcpServerToolCall`) take an optional `files: McpResultFileSink`. Without it nothing
  changes.
- With it the fetch bridge streams each response body to the SDK through a rewrite
  (`makeEffectFetch`'s `rewrite`), read only as fast as the SDK reads it. An `application/json`
  body, or each `text/event-stream` event's `data` lines, is scanned as it arrives
  (`result-scan-internal.ts`): the scan follows only strings and containers, and every byte passes
  on unchanged but a divertable string of more than `minStreamedChars` bytes of JSON text (default
  64 KiB), whatever the block's `type` (which may come after it): base64 at `result.content[i].data`
  and `result.content[i].resource.blob`, text at `result.content[i].text` and
  `result.content[i].resource.text`. That string is replaced by a placeholder (a per-call random
  token that is base64 itself, so the SDK's `atob` check passes it) and decoded as it streams into
  the sink's `stage`: base64 as `atob` reads it (JSON escapes resolved), text as the UTF-8 the SDK's
  parse would read (raw bytes decoded as `response.json()` decodes them, an invalid sequence one
  U+FFFD; escapes resolved, an escaped surrogate pair one character even across chunks, a lone
  surrogate U+FFFD, as `TextEncoder` writes it). The sink's `stage` which runs on its own fiber in
  the call's scope behind a one-chunk queue: the scan waits for the sink. A string of at most
  `minStreamedChars` bytes is held and passed on whole, so a small result is exactly what it was.
- The SDK parses what is left. `mcpToolResult` (`mcpToolResultWithFiles`) finds each placeholder's
  staged file, commits it under the block's name and type (only then known: `mimeType` may follow
  `data`) and returns it as `FileStored`, viewed as the sink's `view` decides (default: images and
  audio, as held ones). A streamed text (a text block: `text.txt`, `text/plain`; a resource: its
  URI's name and its `mimeType`, else `text/plain`) is never viewed: the model reads its first
  `textPreviewBytes` (default 16 KiB, cut at a character, kept as they pass) and a note that the
  whole text is the file that follows; it is a file field, never in the value (`mcpTextValue` reads
  only the texts that stayed). An error result shows a streamed text as its preview (the rest not
  kept) and any other streamed block as its fallback text, and commits nothing; text that was no
  base64 is `FileUnavailable` `invalid base64` (the held path's answer); a sink that failed or a
  refused commit is `storage unavailable`.
- What a response may hold outside its streamed strings (its structure, short strings,
  `structuredContent`) is bounded by the sink's `maxInlineBytes`; past it the body fails and the
  call fails `McpError` `too_large` (a new cause), so only a pathological structure reaches it. A
  diverted string holding a raw control byte or a malformed escape fails it `parse`, as `JSON.parse`
  would have.
- Only a top-level response object is scanned for diversion: a JSON-RPC batch response (a top-level
  array) diverts nothing, so it is held whole and counts against `maxInlineBytes` (`too_large` past
  it). MCP Streamable HTTP answers a single `tools/call` with one response object, never a batch, so
  no call this client makes gets one.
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
- A string at those paths of a block that turns out not to carry it is staged and released unused.
- `structuredContent` is not streamed: it counts against `maxInlineBytes`. Scripts get a streamed
  text as a file (`FileRef`), not in `value`: a result that is one large JSON text no longer parses
  into `value`.
- On an SSE answer the SDK reports a broken stream to the transport's `onerror` and settles the call
  by its own rules (it may only time out); the call still fails and stores nothing.
- A text's threshold is its own (`minStreamedTextChars`, default `minStreamedChars`): a host that
  wants a bounded text (a JSON answer) to stay inline, its value parsed as before, raises it, and a
  candidate text is held up to that threshold while it is read.
- The thresholds bound what the scan holds, so they are bounded themselves: each must be finite (a
  `NaN` would divert every string, an `Infinity` hold any string whole; either, or a
  `maxInlineBytes` or `textPreviewBytes` that is not finite, is a host bug and the call dies) and is
  clamped to 4 through `maxInlineBytes` (a string past `maxInlineBytes` could never stay inline: it
  streams instead of being held). The held buffer doubles as it fills but never past the larger
  threshold, and a string passed on is a copy of it, so a call's scan holds at most about twice that
  threshold beside its inline bytes.
