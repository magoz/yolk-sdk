---
'@yolk-sdk/agent': minor
'@yolk-sdk/codemode': minor
'@yolk-sdk/files': minor
---

Streamed tool arguments (ADR 0022). A registration may name one string parameter a caller may send as a stream beside the call (`streamedArgument`, on `makeTool` and `ToolRegistration`, copied to `NestedTool`). The Dynamic Worker code mode executor sends a script's value of it of at least `codeModeStreamedArgumentMinChars` (64 Ki characters) as a UTF-8 byte stream over RPC (`ToolHost.callStreamed`, 16 Ki characters a pull), never as JSON; the nested call holds `streamedToolArgumentPlaceholder(size)` there, which validation, the tool ledger and `nestedCalls` see, and the tool reads the bytes once with `toolStreamedArgument` (held to the declared size). `file_save` streams its `content` so, into the new optional `FileStoreApi.putStream` (same `fileId` as `put`) when the store has it, else read whole within `maxTransferBytes`; a cut stream saves nothing. The Node executor and short values are unchanged. `makeTool` throws for a `streamedArgument` whose schema says more than "string" (a check such as a length or pattern, a transformation, a literal or a union) or whose parameters struct has checks of its own: only the placeholder is validated. A store's `putStream` opts `file_save`'s streamed content out of `maxTransferBytes`, bound only by the store.
