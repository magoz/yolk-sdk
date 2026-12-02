# @yolk-sdk/files

Files as handles for Yolk agents
([ADR 0009](https://github.com/magoz/yolk-sdk/blob/main/docs/adr/0009-file-claim-check.md), the
Claim Check pattern). File bytes a tool returns are stored once by the host; the model, code mode
scripts, the tool ledger and the transcript never see the bytes, only a handle. Tools turn a
`fileId` back into bytes or a link at the edge that needs them.

Capture is part of `@yolk-sdk/agent`, and `resolveTools(modules, context, { files: { store } })`
stores both kinds of file a tool can return:

- typed tools (the primary form,
  [ADR 0013](https://github.com/magoz/yolk-sdk/blob/main/docs/adr/0013-typed-tool-results.md))
  return `new FileBytes({ bytes, name, mimeType })` in a `ToolFile` field of their `output`; scripts
  and the ledger read that field as a `FileRef` `{ fileId, name, mimeType, size }`, or a
  `FileUnavailable` `{ unavailable, name, mimeType }` when it was not stored;
- untyped and legacy tools return `FilePart`s (`filePartFromBytes`), stored and replaced by `File`
  parts with the `fileId` (the model sees `[file file_…: name, mime, size]`); scripts get only such
  a tool's text.

Inline images, documents and audio the model views keep their inline source; capture stores a copy
and adds its label. This package provides the default store and the tools.

A tool that wrote the bytes to storage itself (a streamed download) returns
`new FileStored({ fileId, name, mimeType, size })` in the `ToolFile` field instead: capture checks
it with `store.head` and answers the same `FileRef`, or `FileUnavailable` (`not found`,
`size mismatch`). With `makeObjectStorageFileStore`, write the object under
`<prefix>/<scope>/<fileId>` (`prefix` defaults to `files`; `fileIdFor({ scope, sha256Hex })` of the
content) with the URI-encoded `name` and the hex `sha256` in its metadata, as `put` writes them; a
store of another scope never finds it. The `fileId` depends on the sha256 of the whole content, so a
streaming host writes to a temporary key while hashing, then copies the object to its final key.

## Install

```bash
pnpm add @yolk-sdk/files@canary @yolk-sdk/agent@canary effect@4.2.0
```

Canary APIs are unstable. Keep all `@yolk-sdk/*` packages on the same version. Install the peer
`effect` `~4.2.0` (tested on 4.2.0) in host code. Published package metadata requires Node.js 22+.
The package is runtime-neutral (Web Crypto, no Node builtins).

## Subpaths

| Subpath           | Purpose                                                                                           |
| ----------------- | ------------------------------------------------------------------------------------------------- |
| `@yolk-sdk/files` | Object-storage `FileStoreApi`, `makeFileToolModule`, transport and sandbox ports, file id helpers |

## Store

```ts
import { makeObjectStorageFileStore } from '@yolk-sdk/files'

const store = makeObjectStorageFileStore({
  storage: r2ObjectStorage, // your ObjectStorageApi: put, head, get, signGet, deletePrefix
  scope: `${workspaceId}/${sessionId}` // host-derived, never from the model
})
```

- Keys are `files/<scope>/<fileId>`; name and sha256 live in object metadata (no database).
- The same bytes in the same scope get the same `fileId`: replays and duplicates write nothing.
- A `fileId` from another scope, or a malformed one, does not resolve.
- Scope segments are `/`-separated and use only `A-Z a-z 0-9 . _ -`; the store throws for an invalid
  scope (check untrusted values with `isValidFileScope`).
- `deleteScopeFiles({ storage, scope })` removes a scope's files, for example with its session.

## Tools

```ts
import { makeFileToolModule } from '@yolk-sdk/files'

const files = makeFileToolModule({ store, transport: guardedUploadTransport, sandbox })
```

| Tool                | Input                          | Does                                                                         |
| ------------------- | ------------------------------ | ---------------------------------------------------------------------------- |
| `file_upload`       | `{ fileId, url, headers? }`    | `PUT`s the file to an https URL (for example a presigned upload URL)         |
| `file_url`          | `{ fileId, ttlMinutes? }`      | Signs a temporary download link (default one hour)                           |
| `file_save`         | `{ name, content, mimeType? }` | Saves text (JSON, CSV, Markdown, plain text) as a file                       |
| `file_to_sandbox`   | `{ fileId, path? }`            | Copies the file into the sandbox workspace (default `files/<fileId>/<name>`) |
| `file_from_sandbox` | `{ path, name?, mimeType? }`   | Turns a workspace file into a `fileId`                                       |

All five are `write` tools. `file_save` stores text the model or a script produced as UTF-8 (MIME
type from the name's extension, else `text/plain`; content over `maxTransferBytes` is
`invalid_input`, except a script's streamed content into a store with `FileStoreApi.putStream`,
which opts out of `maxTransferBytes` and is bound only by the store, ADR 0022), so a script hands
computed data to a tool that takes `fileIds` without a sandbox. `file_upload` is left out without a
`FileUploadTransportApi`, and the sandbox tools without a sandbox that has `writeFile`/`readFile`
(`FileSandboxApi`, which the `@yolk-sdk/sandbox` Vercel layer satisfies). `file_upload` results and
errors name only the destination host, never the URL. Options: `maxTransferBytes` (default 50 MiB;
transfers read the whole file into memory, so larger captured files cannot be transferred),
`defaultUrlTtlSeconds` (default one hour, clamped to one minute to seven days) and `isEnabled`.
`file_upload` streams instead when the store has the optional `FileStoreApi.stream` and the
transport the optional `putStream`: the file goes out as the store reads it (`content-length` its
size), never held, so `maxTransferBytes` does not bound it. A read that breaks midway fails the call
as cut short (the destination never got the file whole), told apart from the transport's own unknown
outcome. `makeObjectStorageFileStore` has `stream` when its `ObjectStorageApi` has the optional
`getStream` (the object's bytes as a scoped stream, for example an R2 or S3 `GET` response body):
each stream is held to the stored size (`unavailable` when the object reads back longer or shorter),
and closing its scope cancels the read.

A code mode script moves a file from one tool to another without seeing its bytes:

```js
const attachment = await tools['gmail.get_attachment']({ messageId, attachmentId, filename })
const file = attachment.files[0]
if ('unavailable' in file) return `not stored: ${file.unavailable}`
// MCP tools resolve to { value, files }: the server's result is `value`.
const upload = await tools.mcp_afloat_create_receipt_upload({
  contentLength: file.size,
  contentType: file.mimeType
})
await tools.file_upload({
  fileId: file.fileId,
  url: upload.value.url,
  headers: upload.value.headers
})
```

## Host responsibilities

- Implement `ObjectStorageApi` over your private storage (R2, S3) and derive the scope (for example
  `<workspaceId>/<sessionId>`); give a subagent a store bound to the same scope to share files.
- Pass `files` to `resolveTools` and the file module only on surfaces allowed to capture and move
  files (for example not on automatic continuations).
- Implement `FileUploadTransportApi` over a guarded client: public addresses only (checked on the
  resolved IP), TLS verified, no redirects, no cookies or ambient credentials, no logging or tracing
  of the URL. An unguarded transport allows SSRF. Its optional `putStream` has the same guarantees,
  declares `content-length: body.size` (never chunked: presigned URLs refuse it) and fails with the
  body's own error, the request aborted, when the body fails.
- Claim and ledger the `write` tools like other writes, and own retention (`deleteScopeFiles`) and
  any download UI.

## Boundaries

- Depends only on `@yolk-sdk/agent/{protocol,loop,tools}` and Effect: no Node builtins, provider
  SDKs, storage clients, or `@yolk-sdk/sandbox` (the sandbox is a structural port).
- `@yolk-sdk/agent` never imports this package.
- No users, sessions or retention policy: hosts own scope, authority and lifecycle.
