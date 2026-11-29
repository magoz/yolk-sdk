# Streamed tool arguments

Status: accepted.

Builds on [ADR 0002](0002-code-mode.md) (code mode), [ADR 0009](0009-file-claim-check.md) (files by
`fileId`) and [ADR 0021](0021-streamed-mcp-result-files.md) (the same 64 KiB threshold for the other
direction).

## Context

A script's `tools.file_save({ name, content })` sent `content` the way every argument goes: the
prelude serialized the arguments to JSON in the script's isolate, the Dynamic Worker executor's host
parsed that text, and the nested call carried the string through the registry, the tool ledger (its
arguments), the script's `nestedCalls` record and `file_save`, which encoded it and called `put`. A
host whose memory is shared (a Durable Object's isolate, 128 MB) held a large content two or three
times. Files only ever reached scripts as `FileRef`s: nothing carried bytes the other way.

A Dynamic Worker can hand its host a `ReadableStream` over RPC, to a method of an `RpcTarget` the
host passed in (the executor's `ToolHost` is one); the host reads it a chunk at a time as the
isolate produces it.

## Decision

- A registration may name one string parameter a caller may send as a stream beside the call
  (`ToolRegistration.streamedArgument`, `makeTool`'s `streamedArgument`, a string-valued key of its
  parameters). `resolveTools` copies it to `NestedTool.streamedArgument`, and code mode to
  `CodeModeExecutorTool.streamedArgument`. `file_save` names `content`.
- The Dynamic Worker executor streams it: the tools guard, after its JSON check, takes a string of
  at least `codeModeStreamedArgumentMinChars` (64 Ki characters) of that field out of the checked
  copy and calls `ToolHost.callStreamed(name, argsJson, field, size, stream, output)` instead of
  `call`. `size` is the string's UTF-8 byte count, counted in one pass in the isolate (a lone
  surrogate counts as U+FFFD, 3 bytes, as `TextEncoder` writes it); `stream` is a byte stream whose
  each pull encodes the next 16 Ki characters, never splitting a surrogate pair. A shorter value,
  and every argument of other tools, stays in the JSON. The Node executor sends every argument as
  JSON, as before.
- The host refuses a streamed call of a tool without that `streamedArgument`, or without a valid
  size, unread; it cancels the stream once the call settles, read or not. The tool gets the stream
  as `CodeModeToolContext.streamed`.
- Code mode runs the nested call with `streamedToolArgumentPlaceholder(size)` (a NUL-led string) in
  the field, so parameter validation passes, and the tool ledger, `beforeNestedCall`, the
  `nestedCalls` record and the call's records hold a few characters, never the content. It provides
  the stream to that one call (`provideToolStreamedArgument`, the `ToolStreamedArguments` service),
  held to `size`: past it, or ended before it, the body fails.
- The tool reads it with `toolStreamedArgument({ call, field, value })`: `None` for a value that is
  no placeholder (the model's call, a short value), the body for the placeholder of a stream sent
  beside this call, once. A placeholder with no stream (a replayed call, a placeholder a caller
  wrote, a second read) fails `ToolStreamedArgumentError`.
- `FileStoreApi` gets an optional `putStream({ name, mimeType, body: { size, stream } })` that
  answers what `put` answers for the same bytes (the same `fileId`). `file_save` streams into it
  when the store has it (no bound but the store's); without it, it reads the body whole within
  `maxTransferBytes` (refused unread past it) and calls `put`. A cut body (the script stopped, its
  CPU limit) saves nothing: `unavailable`, "nothing was saved".

## Consequences

- The host holds a chunk of a large `file_save` content (with `putStream`), not the content; the
  content is the script's own string in its isolate, so the isolate's memory and its CPU limit
  (counting and encoding it is the script's CPU) bound what a script can save. A content past either
  fails the script, and nothing is saved.
- `stage()` of a streamed tool is unchanged (its arguments go in the plan as JSON); `file_save` has
  no approval, so it is never staged.
- A host that wraps registrations keeps `streamedArgument` (it is a field of the registration) and
  must keep the call's Effect context around `execute`, where the stream is provided.
- A streamed parameter is validated as its placeholder only, never as the bytes: its schema can say
  nothing beyond "string". `makeTool` refuses (throws, a tool bug) a streamed parameter whose schema
  has a check (a length, a pattern, non-empty), a transformation, a literal or a union, or whose
  parameters struct has checks of its own (they would see the placeholder). A brand adds no runtime
  check, so it is neither refused nor enforced. A tool that needs more checks the bytes as it reads
  the stream.
