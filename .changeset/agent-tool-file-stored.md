---
'@yolk-sdk/agent': minor
---

A typed tool can return a file it already stored without its bytes (#444). A `ToolFile` field now takes `FileStored { fileId, name, mimeType, size }` beside `FileBytes` (together `ToolFileOutput`), for example a connector download the host streamed straight to object storage.

- **Checked, never stored or read:** `makeToolFileCapture` calls `store.head(fileId)` only. A file the store holds with that `size` answers the same `FileRef`, label and `ToolResult.files` entry as `FileBytes` with the same content would get.
- **Never a dangling reference:** a malformed `fileId`, a file the store's scope does not hold (another scope's included) or a descriptor naming another file answers `FileUnavailable` `not found`; another stored size answers `size mismatch`. Over `maxFileBytes`, a failing `head` and no store answer `too large`, `storage unavailable` and `no file store`, as for bytes.
- **Scope:** authorization is the store's: `FileStoreApi` is bound to one host-derived scope and `head` resolves only that scope's files (`makeObjectStorageFileStore` builds every key from its own scope).
- The encoded side (`FileRef | FileUnavailable`, the JSON Schema `$defs`) is unchanged, so scripts, the ledger, MCP and code mode see nothing new. A `FileStored` cannot be viewed; return `FileBytes` with `view: true` for that.
- **Breaking (types):** a host `ToolFileCapture` typed `(file: FileBytes) => …` no longer compiles; `ToolFileCapture.capture`, `fileUnavailable`, `capturedFileParts`, `CapturedToolFile.file` and `ToolOutputRenderFiles` take `ToolFileOutput`, so a host's own capture handles `FileStored` too. Code that reads `.bytes` from a `ToolFile` field's type (a `render` callback) or from `CapturedToolFile.file` (`EncodedToolOutput.captured`) narrows first by tag (`Predicate.isTagged(file, 'FileBytes')`). Capture tells the variants apart by tag, so a file of another installed copy of the package is still verified, never read as bytes.
