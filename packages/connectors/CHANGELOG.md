# @yolk-sdk/connectors

## 0.1.0-canary.202

### Patch Changes

- Advance in lockstep with `@yolk-sdk/mcp`. No code changes in this package.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.202
  - @yolk-sdk/conformance@0.1.0-canary.202

## 0.1.0-canary.201

### Patch Changes

- 4fa27ef: Cancelling a scheduled Fastmail email first checks that the live account has writable mail and submission access, and asks the server nothing when it does not.
- Updated dependencies
- Updated dependencies [4fa27ef]
- Updated dependencies [db68faf]
  - @yolk-sdk/conformance@0.1.0-canary.201
  - @yolk-sdk/agent@0.1.0-canary.201

## 0.1.0-canary.200

### Patch Changes

- 189a8f8: Breaking for `@yolk-sdk/mcp/conformance`, `@yolk-sdk/connectors/{afloat,figma}/conformance` and `@yolk-sdk/emulators/mcp`: the MCP conformance cases run Effect's client, and their fixtures record its wire. Case ids and the number of fixtures are the same; `mcp.legacy.session` no longer claims anything of a standing `GET`. What the recorded requests say differently: JSON-RPC ids are numbers counted from 1 on each connection (`mcpConformanceDiscoverRequestId` is `1`, it was `'server-discover-probe-1'`; `initialize` is `1`, a listing `2`, a call `3`), a legacy `tools/list` carries `params: {}`, the `DELETE` that ends a session carries `accept`, the era probe declares form elicitation too when the host does, and no standing `GET` is opened. A case's client failure is an `McpClientError`.

  The observer's exchanges lose `responseFeeds` and gain `responseOpen`: the client stops reading an event stream at its response, and `responseBody` then holds what arrived. The call gate counts that, and refuses a stream with a line that means nothing in SSE. `eventsource-parser` is no longer a dependency.

  `@yolk-sdk/emulators/mcp` answers these requests. The two `GET` rows are gone (nineteen rows), as no fixture records one, and the closing `DELETE` must carry the recorded `accept`.

- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.200
  - @yolk-sdk/conformance@0.1.0-canary.200

## 0.1.0-canary.199

### Minor Changes

- bfd7086: Add a person's own Telegram account over MTProto, beside the bot connector.

  - `@yolk-sdk/connectors/telegram-account`: the Schemas of an account's state and sign-in, chats, messages, reads, downloads, sends, edits and deletes. `effect` only.
  - `@yolk-sdk/connectors/telegram-account/mtcute`: `makeTelegramAccountEngine`, one account's sign-in, shared connection, reads, streamed files, sends that go once and changes of the exact message that was approved. It needs the new optional peer `@mtcute/web` at exactly `0.32.9`; hosts that do not import this subpath install nothing.

  The host brings the storage (`TelegramAccountStorage`) and seals it, an alarm, `@mtcute/wasm`'s compiled module and what Telegram is told of the device. There are no connector actions or agent tools: what an agent may do with an account is the host's policy.

### Patch Changes

- Updated dependencies [bfd7086]
  - @yolk-sdk/agent@0.1.0-canary.199
  - @yolk-sdk/conformance@0.1.0-canary.199

## 0.1.0-canary.198

### Minor Changes

- 8ec85c6: Breaking (0.x minor): `gmail.draft_reply` and `replyGmailDraftStreamed` answer only the sender. They used to put everyone from the original's From, To and Cc in To, and ignored Reply-To.

  - `To` is the original's Reply-To, else its From. For a message the user sent (Gmail's `SENT` label), it is that message's To recipients.
  - The new optional input `replyAll: true` answers everyone: the sender in To, the other To and Cc recipients in Cc.
  - The user's own addresses (the account, its send-as aliases, their `+tag` forms and, at gmail.com, other dots) are left out, and nobody is named twice. A header that names only the user is passed over for the next one, so a contact form that sends as the user is answered at its Reply-To. A note to self is still addressed to the user.
  - The output is now `GmailDraftReplyOutput` (new export): Gmail's `id` and, when Gmail returns it, `message` (`id`, `threadId`, `labelIds`), plus the draft's recipients in `to` and `cc`. It was Gmail's undecoded answer. An accepted write whose answer cannot be read, or names no draft, fails with a `ConnectorError` whose `underlying` is `{ outcome: 'unknown', retryable: false }`: check the drafts before trying again.
  - No reply draft is written when the send-as aliases cannot be read, or the answer names none: the result is the lookup's failure. A missing alias would be taken for someone to answer. Nor is one written for a message From the user that Gmail did not send, to others, without a Reply-To that names someone else: whom to answer is not known. `replyAll: true` answers its list, unless a Reply-To is there that cannot be read.
  - Address headers are read by their structure, for draft recipients too: an address, a comma or an escaped quote inside a name is not a recipient, and a group (`Team: a@x.org, b@x.org;`) counts as its members. A name that needs quotes gets them, an address header that names nobody is left out, and `from` must be one address.

  What hosts do: a host with its own input schema for this action adds `replyAll` and passes it on, or its users can no longer answer everyone. Tell the model which of the two happens, and update tests that expect the other recipients in To. The tool's description, input and output schemas change, so hosts that key grants or caches on a tool's listing see one change.

### Patch Changes

- Updated dependencies [59202c5]
- Updated dependencies [59202c5]
  - @yolk-sdk/conformance@0.1.0-canary.198
  - @yolk-sdk/agent@0.1.0-canary.198

## 0.1.0-canary.197

### Minor Changes

- c1c5d56: Optional inputs that accept `undefined` now say so in their type (`field?: T | undefined`), and so do the few outputs that can hold it. The packages compile with `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess`, as most hosts do, so a type that breaks under them fails here first.

  - A host that compiles with `exactOptionalPropertyTypes` can pass `undefined` for these fields. Where it copies such a field into its own type, that type needs `| undefined` too, or the field left out.
  - `@yolk-sdk/codemode`: `CodeModeCatalogSummary` rejects a namespace with `description: undefined`. Leave `description` out when there is none.
  - `@yolk-sdk/sandbox`: options that are not set are left out of the Vercel SDK's `Sandbox.create` call. They were passed as `undefined`.
  - `@yolk-sdk/agent`: an OpenCode Go protocol the types do not allow is no longer answered with an `LLMError`; the compiler refuses it.
  - `@yolk-sdk/conformance`, `@yolk-sdk/emulators`: internal changes only.

  Breaking API: `Incompatible type: @yolk-sdk/agent/chat: AgentExecution`
  Breaking API: `Incompatible type: @yolk-sdk/agent/client: AgentExecution`
  Breaking API: `Incompatible type: @yolk-sdk/agent/tools: MakeInputToolOptions`
  Breaking API: `Incompatible type: @yolk-sdk/agent/tools: MakeInteractionToolOptions`
  Breaking API: `Incompatible type: @yolk-sdk/agent/tools: MakeToolResultToolOptions`
  Breaking API: `Incompatible type: @yolk-sdk/agent/tools: ToolRegistration`
  Breaking API: `Incompatible type: @yolk-sdk/agent/tools: SubagentToolOptions`
  Breaking API: `Incompatible type: @yolk-sdk/agent/react: AgentExecution`
  Breaking API: `Incompatible type: @yolk-sdk/agent/voice: VoiceSessionOptions`
  Breaking API: `Incompatible value: @yolk-sdk/codemode: CodeModeCatalogSummary`
  Breaking API: `Incompatible type: @yolk-sdk/connectors: ConnectorAction`
  Breaking API: `Incompatible type: @yolk-sdk/connectors: Connector`
  Breaking API: `Incompatible type: @yolk-sdk/files: FileToolModuleOptions`
  Breaking API: `Incompatible type: @yolk-sdk/knowledge/agent: KnowledgeLookupHandlers`
  Breaking API: `Incompatible type: @yolk-sdk/sandbox/agent: SandboxToolModuleOptions`
  Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows: SequenceDurableAgentEventInput`
  Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows/workflow: SequenceDurableAgentEventInput`

### Patch Changes

- Updated dependencies [c1c5d56]
- Updated dependencies [8f7d145]
- Updated dependencies [77b4f86]
- Updated dependencies [c363d6e]
- Updated dependencies [c1c5d56]
- Updated dependencies [5cdb7d4]
  - @yolk-sdk/agent@0.1.0-canary.197
  - @yolk-sdk/conformance@0.1.0-canary.197

## 0.1.0-canary.196

### Minor Changes

- cd67f2f: Schedule Fastmail emails. Drafts and `fastmail.send_verified_message` accept an optional
  `scheduledSendAt`, an exact time with an offset. Fastmail holds the email in Scheduled and sends it
  at that time. Omit it to send immediately, as before. `fastmail_schedule_refused` means nothing was
  sent; after `fastmail_schedule_unconfirmed`, look in Scheduled and Sent and do not resend.

  `fastmail.cancel_scheduled_send` stops a scheduled email and moves it back to Drafts.

  `fastmail.send_verified_message` now also refuses a draft dated in the future when
  `scheduledSendAt` is omitted, and any draft with a repeated or unreadable `Date` header. The typed outputs of the send actions include `sendAt` and
  `undoStatus`.

### Patch Changes

- Updated dependencies [cd67f2f]
  - @yolk-sdk/agent@0.1.0-canary.196
  - @yolk-sdk/conformance@0.1.0-canary.196

## 0.1.0-canary.195

### Patch Changes

- 09de63b: Test against Effect 4.2.2, a patch release of Effect 4.2. The peer range stays `~4.2.0`, so hosts can
  move `effect` and the coordinated `@effect/*` packages to 4.2.2 on their own. Yolk APIs are unchanged.
- cb4e009: After an unclear Fastmail send, the action descriptions and docs now say to look in Sent instead of
  checking submissions, and never to resend automatically. Fastmail can drop a submission record
  within moments of sending and the move to Sent can fail, so a missing record or Sent copy does not
  prove the email was not sent. The error messages of an unclear send say the same. Their codes are
  unchanged.
- Updated dependencies [09de63b]
  - @yolk-sdk/agent@0.1.0-canary.195
  - @yolk-sdk/conformance@0.1.0-canary.195

## 0.1.0-canary.194

### Patch Changes

- d19d16b: Normalized Fastmail reads, draft checks and restores from Trash reject a message whose `mailboxIds`
  holds a key that is not a JMAP ID. The key was dropped, so a draft filed in a second folder could
  pass the reviewed send, draft replacement and draft deletion checks.
- Updated dependencies [d1352b5]
- Updated dependencies [6f37c0c]
  - @yolk-sdk/agent@0.1.0-canary.194
  - @yolk-sdk/conformance@0.1.0-canary.194

## 0.1.0-canary.193

### Minor Changes

- 980ea0d: Fastmail drafts accept `fromName`, the sender's display name. `fastmailFindSendingIdentity` finds the
  one identity that matches an address.

  `fastmail.send_verified_message` re-reads a saved draft and submits it only if the sender,
  recipients, subject, body, reply headers, files, folders and identity match what was reviewed. A
  repeated or hidden address, subject or reply header does not match.
  `fastmailVerifyDraft` runs the same check without sending, for previews. `fastmail_draft_mismatch`,
  `fastmail_draft_unverified` and `fastmail_send_unavailable` mean nothing was sent.
  `fastmail.send_message` is unchanged. `fastmailAccountCanSend` checks one account for writable mail
  and submission.

  New drafts mark their files with an `attachment` disposition.

  `fastmailJmapOutputs` types the documented fields of the native actions, including common triage
  headers. `downloadFastmailAttachment` and `streamFastmailAttachment` read a file only if the message
  lists it, and only at its listed size. `ConnectorError` gains an optional `code`, which Fastmail sets
  for transport, credential, endpoint and response failures.

  Breaking (0.x): each address book in `fastmail.set_address_books` accepts only `name`,
  `description`, `sortOrder` and `isSubscribed`, so it can no longer share an address book. To change
  sharing, call `fastmailJmapRequest` from the host.

### Patch Changes

- Updated dependencies [7102326]
- Updated dependencies [7102326]
  - @yolk-sdk/agent@0.1.0-canary.193
  - @yolk-sdk/conformance@0.1.0-canary.193

## 0.1.0-canary.192

### Patch Changes

- 9b7835b: Advance in lockstep with the agent chat replay and provider stop reason updates, the code mode
  stack formatting fix and the optional Vercel Sandbox peer. No direct changes.
- Updated dependencies [8dd2cae]
- Updated dependencies [8dd2cae]
- Updated dependencies [9b7835b]
  - @yolk-sdk/agent@0.1.0-canary.192
  - @yolk-sdk/conformance@0.1.0-canary.192

## 0.1.0-canary.191

### Patch Changes

- 1d59be9: Accept Fastmail's regional JMAP and blob endpoints and preserve empty state strings when reading
  vacation replies and masked addresses. Explain when to rerun a query or list files if the server
  does not support incremental sync.
- Updated dependencies [1d59be9]
  - @yolk-sdk/agent@0.1.0-canary.191
  - @yolk-sdk/conformance@0.1.0-canary.191

## 0.1.0-canary.190

### Minor Changes

- f900e29: Add `@yolk-sdk/connectors/fastmail` for mail, Masked Email, vacation replies, contacts, calendars
  and files. Hosts can also run JMAP batches, issue DAV requests and transfer blobs and files.
  Includes structured events, message and thread reads, reply drafts, attachment files, batch
  outcomes, read-only conformance cases and a synthetic JMAP emulator.

### Patch Changes

- Updated dependencies [016ae81]
  - @yolk-sdk/agent@0.1.0-canary.190
  - @yolk-sdk/conformance@0.1.0-canary.190

## 0.1.0-canary.189

### Patch Changes

- 48d5f98: Advance in lockstep with microphone input turns in `@yolk-sdk/agent`. No direct changes.
- Updated dependencies [48d5f98]
- Updated dependencies [48d5f98]
  - @yolk-sdk/agent@0.1.0-canary.189
  - @yolk-sdk/conformance@0.1.0-canary.189

## 0.1.0-canary.188

### Patch Changes

- 01e42da: Gmail now finds message bodies and attachments inside multipart containers marked inline or
  given a `Content-ID`. Previously, the container itself could appear as an empty attachment.
- Updated dependencies [01e42da]
  - @yolk-sdk/agent@0.1.0-canary.188
  - @yolk-sdk/conformance@0.1.0-canary.188

## 0.1.0-canary.187

### Patch Changes

- a823dcf: Advance in lockstep with the stateless HTTP discovery fix in `@yolk-sdk/mcp`. No direct changes.
- Updated dependencies [a823dcf]
  - @yolk-sdk/agent@0.1.0-canary.187
  - @yolk-sdk/conformance@0.1.0-canary.187

## 0.1.0-canary.186

### Patch Changes

- 172a49c: Advance in lockstep with the Anthropic response diagnostics in `@yolk-sdk/agent`.
- Updated dependencies [172a49c]
- Updated dependencies [172a49c]
  - @yolk-sdk/agent@0.1.0-canary.186
  - @yolk-sdk/conformance@0.1.0-canary.186

## 0.1.0-canary.185

### Patch Changes

- a33be84: Advance in lockstep with the DeepSeek tool argument fix in `@yolk-sdk/agent`. No direct changes.
- Updated dependencies [a33be84]
- Updated dependencies [a33be84]
  - @yolk-sdk/conformance@0.1.0-canary.185
  - @yolk-sdk/agent@0.1.0-canary.185

## 0.1.0-canary.184

### Patch Changes

- Updated dependencies [424d083]
  - @yolk-sdk/agent@0.1.0-canary.184
  - @yolk-sdk/conformance@0.1.0-canary.184

## 0.1.0-canary.183

### Patch Changes

- Updated dependencies [25655ce]
  - @yolk-sdk/agent@0.1.0-canary.183
  - @yolk-sdk/conformance@0.1.0-canary.183

## 0.1.0-canary.182

### Patch Changes

- Updated dependencies [ab82b31]
- Updated dependencies [9931da0]
  - @yolk-sdk/agent@0.1.0-canary.182
  - @yolk-sdk/conformance@0.1.0-canary.182

## 0.1.0-canary.181

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.181
- @yolk-sdk/conformance@0.1.0-canary.181

## 0.1.0-canary.180

### Patch Changes

- Updated dependencies [b11f01b]
  - @yolk-sdk/agent@0.1.0-canary.180
  - @yolk-sdk/conformance@0.1.0-canary.180

## 0.1.0-canary.179

### Patch Changes

- Updated dependencies [6bb309e]
- Updated dependencies [86627b8]
- Updated dependencies [6bb309e]
  - @yolk-sdk/agent@0.1.0-canary.179
  - @yolk-sdk/conformance@0.1.0-canary.179

## 0.1.0-canary.178

### Minor Changes

- 81966e5: Breaking (0.x minor): Effect 4.2.0, and `effect` is now a peer dependency. Every package moves from an exact `effect@4.1.7` dependency to the peer range `~4.2.0` (tested on 4.2.0): the host installs `effect` and every package shares that copy. Effect patch releases satisfy the range; a new Effect minor needs a new Yolk release, because Yolk calls Effect's unstable `http`, `process`, and `socket` modules. Hosts that pin `effect@4.1.7` must move to 4.2: npm fails the install with ERESOLVE, and pnpm warns about the unmet peer. `@yolk-sdk/mcp` takes `@effect/platform-node` as an optional peer (`~4.2.0`): hosts that import `@yolk-sdk/mcp/client/node` install it at the same version as `effect`. `@effect/platform-node` 4.2.0 needs `ws` ^8.23.1; dedupe `ws` if a Workflow build reports duplicate step ids. Adopt Effect 4.2's own breaking changes where host code uses the affected APIs (`ChildProcessSpawner.makeHandle` needs `exitStatus`, `Cookies.cookies` is an array, `HttpClient.withRateLimiter` error type, `FileSystem.glob`, `Yaml.parse`, `RpcServer.layerProtocolStdio()`, `Pool.Stats.acquiring`, `Toolkit.HandlerContext.modelOutput`, `SystemErrorTag` `DirectoryNotEmpty`), and move `@effect/opentelemetry` hosts to the OpenTelemetry SDK v3. Yolk APIs are unchanged; see the canary.178 migration notes.

### Patch Changes

- Updated dependencies [81966e5]
  - @yolk-sdk/agent@0.1.0-canary.178
  - @yolk-sdk/conformance@0.1.0-canary.178

## 0.1.0-canary.177

### Patch Changes

- Advance in lockstep with `@yolk-sdk/agent` (precomputed tool JSON Schemas: `makeToolWithJsonSchemas`, `precomputeToolJsonSchemas`, `makeTool`'s `precomputedJsonSchemas`). These packages have no direct changes in this release.
- Updated dependencies [d20d6e6]
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.177
  - @yolk-sdk/conformance@0.1.0-canary.177

## 0.1.0-canary.176

### Patch Changes

- Advance in lockstep with `@yolk-sdk/agent`, `@yolk-sdk/codemode` and `@yolk-sdk/files` (streamed tool arguments: a code mode script's long `file_save` content reaches the host as a stream, ADR 0022). These packages have no direct changes in this release.
- Updated dependencies
- Updated dependencies [2ceb6bc]
  - @yolk-sdk/conformance@0.1.0-canary.176
  - @yolk-sdk/agent@0.1.0-canary.176

## 0.1.0-canary.175

### Minor Changes

- b698e59: Upload sessions past the single upload. `createDropboxFile`/`updateDropboxFile` past 150,000,000 bytes use a Dropbox upload session (`upload_session/start`, `append_v2`, `finish`; 8 MiB parts, `dropboxUploadSessionPartBytes`; at most 350 GB, `dropboxUploadSessionMaxBytes`) through the write port's `request`, one part held at a time (a 409 before `finish` is the session's own error, `upstream_failed`; on `finish`, `conflict`; a session lasts at most 7 days). `createOneDriveFile`/`updateOneDriveFile` past 250,000,000 bytes use Graph's `createUploadSession` (through `ConnectorHttpClient`) and 10 MiB ranges (`oneDriveUploadSessionRangeBytes`) through `uploadSession` (at most 250 GB, `oneDriveUploadSessionMaxBytes`), the `uploadUrl` allowlisted by host (`oneDriveUploadSessionHosts`; https, no userinfo or port; the path is not checked), a range's error status mapped as the single upload's, a failed session cancelled; without `uploadSession` or `ConnectorHttpClient` they fail `upload_session_required` as before. `ConnectorBinaryUploadSessionRequest.successStatuses` adds `[200, 201, 202]` (OneDrive's ranges). Past the session limits the helpers fail `response_too_large` (Dropbox was `upload_session_required` past its single upload).

### Patch Changes

- 8632acc: Say in `email.get_message`'s description that an attachment's size may be an estimate from the message's structure (its encoded size), and that `email.get_attachment` reads the exact bytes.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.175
  - @yolk-sdk/conformance@0.1.0-canary.175

## 0.1.0-canary.174

### Minor Changes

- bfecdf8: Outgoing email streams. `streamBase64MimeLines`, `base64MimeLinesLength`, `streamedMime` and `StreamedMimePiece` build a message of streamed parts (base64 in 76-character CRLF lines, a chunk at a time) whose size is known before its first byte. Host-only `sendGmailMimeStreamed` (`gmail.send_message`'s twin for a host-streamed MIME) and `composeGmailDraftStreamed`, `updateGmailDraftStreamed`, `replyGmailDraftStreamed` (the draft actions' twins with `GmailDraftStreamedAttachment`s, writing the held draft's bytes) send one multipart media upload through `ConnectorBinaryWriteHttpClient` (`requestStream`; collected and sent through `request` when the host has none), the same checks and outcomes as the actions; a message that is not its declared size or holds the upload's boundary is refused as rejected (nothing sent), a failing body fails with its own error. `addOutlookAttachment` also takes `body: { size, stream }` as an alternative to `bytes` (callers passing `bytes` are unaffected): upload-session ranges are read from the stream a range at a time (a small file is collected, at most 3 MiB), the body held to its size (`partial_content`), a failing body cancelling the session. `OutlookAddAttachmentInput` is now a generic type alias (`OutlookAddAttachmentInput<E = never>`, `{ … } & ConnectorUploadContent<E>`), no longer an interface: host code that extends or merges it uses an intersection instead.

### Patch Changes

- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.174
  - @yolk-sdk/conformance@0.1.0-canary.174

## 0.1.0-canary.173

### Minor Changes

- b09ba45: Outgoing bytes stream. `FileStoreApi.stream` (optional, `@yolk-sdk/agent/tools`) answers a stored file as a scoped stream of known size (`FileStoreStream`), and `FileUploadTransportApi.putStream` (optional, `@yolk-sdk/files`) sends one: `file_upload` streams when both are there (no `maxTransferBytes` bound; a read that breaks fails as cut short, apart from the transport's unknown outcome). `makeObjectStorageFileStore` has `stream` when its `ObjectStorageApi` has the new optional `getStream` (the object's bytes as a scoped stream), each stream held to the stored size (`unavailable` otherwise). `createDropboxFile`, `updateDropboxFile`, `createOneDriveFile` and `updateOneDriveFile` also take `body: { size, stream }` (`ConnectorUploadBody<E>`) as an alternative to `bytes` (`ConnectorUploadContent<E>`; callers passing `bytes` are unaffected), sent through the write port's new optional `requestStream` (`ConnectorBinaryWriteStreamRequest<E>`: `content-length: size`, never chunked) in the same one request, held to exactly `size` (`partial_content`), a failing body failing the write with its own error; hosts without `requestStream` get the body collected and sent through `request`. Their input types (`DropboxCreateFileInput`, `DropboxUpdateFileInput`, `OneDriveCreateFileInput`, `OneDriveUpdateFileInput`) are now generic type aliases (`<E = never>`), no longer interfaces: host code that extends or merges them uses an intersection instead.

### Patch Changes

- Updated dependencies
- Updated dependencies [b09ba45]
  - @yolk-sdk/conformance@0.1.0-canary.173
  - @yolk-sdk/agent@0.1.0-canary.173

## 0.1.0-canary.172

### Patch Changes

- Advance in lockstep with `@yolk-sdk/agent` (`FileStored` `view`: a stored file shown to the model by a `Ref` to its `fileId`, without its bytes). These packages have no direct changes in this release.
- Updated dependencies [a943750]
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.172
  - @yolk-sdk/conformance@0.1.0-canary.172

## 0.1.0-canary.171

### Minor Changes

- 9e5bd21: Stream IMAP/POP3 attachments: `EmailClientApi.streamAttachmentBytes` (optional, host-only) answers an attachment's decoded bytes as a scoped stream, and **`streamEmailAttachment`** (`email`) checks the request as `downloadEmailAttachment` does, refuses a host answer naming another message or attachment before reading its body (`invalid_metadata`), and counts the body again against `maxBytes` (`response_too_large`) and a declared `contentLength` (`partial_content`). `checkedBody` is shared with the other streamed downloads.

### Patch Changes

- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.171
  - @yolk-sdk/conformance@0.1.0-canary.171

## 0.1.0-canary.170

### Minor Changes

- 184eedd: Stream Gmail and Outlook attachments and Notion, Telegram and Fortnox files, so a host never holds one whole:

  - **`streamGmailAttachment`** (`google`): Gmail answers base64url inside JSON; the response streams through `ConnectorBinaryHttpClient.stream` and `data` is decoded as it arrives (an internal top-level JSON scanner and a streaming base64url decoder), so neither the JSON, nor its base64, nor the file is ever whole. It sends `downloadGmailAttachment`'s URL and headers with a larger bound, the base64 of `maxBytes` plus `maxMetadataBytes` (every byte but `data`'s base64 counts against `maxMetadataBytes`). The body fails with `response_too_large` past either limit or on a `size` over `maxBytes`, and with `invalid_metadata` on JSON or base64 that is not Gmail's or a length other than Gmail's `size`; a `size` before `data` is checked before any byte and binds the decoding at once. No `contentLength` (known only at the end).
  - **`streamOutlookAttachment`** (`microsoft`): `downloadOutlookAttachment`'s metadata checks and slots, then the raw `/$value` bytes streamed. Exports `OutlookAttachmentSource` and `OutlookAttachmentStream`.
  - **`streamNotionFile`** (`notion`), **`streamTelegramFile`** (`telegram`; bound to `file_size` when `getFile` reports one), and on `fortnox` **`streamFortnoxInvoicePreview`** and **`streamFortnoxOfferPreview`** (PDF magic checked as they stream), **`streamFortnoxArchiveFile`** and **`streamFortnoxInboxFile`** (exports `FortnoxInboxFileStream`): each its buffered twin's checks and requests, the body streamed.

  Apart from Gmail's bound and checks above, each answers what its buffered twin answers over a host with and without `stream` (`test/download-streams.test.ts`, which now fails on an exported `stream*` helper without a twin case). `downloadEmailAttachment`, `downloadTeamsMeetingTranscript` and `getR2Object` stay buffered.

### Patch Changes

- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.170
  - @yolk-sdk/conformance@0.1.0-canary.170

## 0.1.0-canary.169

### Patch Changes

- 5752c3c: Advance in lockstep with `@yolk-sdk/agent` and `@yolk-sdk/vercel-workflows`: in `@yolk-sdk/agent`, the chat projection no longer leaves a stuck tool card and every terminal settles the stream, a denial under another approval id wins over an exact approval, and a failed tool-ledger heartbeat retries sooner; in `@yolk-sdk/vercel-workflows/cloudflare`, a run object's alarm keeps the earliest wake-up. These packages have no direct changes in this release.
- Updated dependencies [3566cd7]
- Updated dependencies [68c3e11]
- Updated dependencies [5752c3c]
- Updated dependencies [1c6f116]
- Updated dependencies [47c8979]
  - @yolk-sdk/agent@0.1.0-canary.169
  - @yolk-sdk/conformance@0.1.0-canary.169

## 0.1.0-canary.168

### Patch Changes

- 3db34d8: Advance in lockstep with `@yolk-sdk/agent`: a typed tool can now return a file it already stored without its bytes (`FileStored`, checked with the file store's `head`). These packages have no direct changes in this release.
- Updated dependencies [4ad0382]
- Updated dependencies [e0bec50]
- Updated dependencies [3db34d8]
  - @yolk-sdk/agent@0.1.0-canary.168
  - @yolk-sdk/conformance@0.1.0-canary.168

## 0.1.0-canary.167

### Minor Changes

- 44cd92e: Keep host-only downloads out of the host's memory (#439). All of it is additive: existing ports, helpers, signatures and errors are unchanged.

  - **Pre-authorized links:** `getDropboxTemporaryLink` (`/2/files/get_temporary_link`, 4 hours) and `getOneDriveDownloadUrl` (Graph's `@microsoft.graph.downloadUrl`, about 1 hour, treated as an upper bound) answer the provider's link as a `Redacted` `url`, with `source` and `requested`. Another component can then fetch the file without the host downloading it. Their `expiresAt` is conservative: the documented lifetime minus `connectorLinkExpiryMarginMs` (5 minutes).
  - **Drive text export:** `exportGoogleDriveText` exports Google Docs as Markdown, Sheets as CSV and Slides as plain text, decoded as UTF-8.
  - **Streaming port:** `ConnectorBinaryHttpClientApi` gains an optional, scoped `stream` method. It answers `ConnectorBinaryHttpStreamResponse.Stream` for HTTP 200 (body as `Stream<Uint8Array>`, `maxBytes` enforced while streaming, `contentLength` the decoded length, omitted for an encoded body) or the bounded `Bytes` for any other status.
  - **Streamed helpers:** `streamDropboxFile`, `streamOneDriveItem`, `streamGoogleDriveFile`, `streamGoogleDriveExport` and `streamTodoistAttachment` answer their buffered twin's metadata plus `body` and `contentLength` (`ConnectorFileStream`).
    - The body fails with `response_too_large` past `maxBytes`, and with `partial_content` when it does not end at the provider's byte size (Dropbox, Drive blobs) or the declared length.
    - Each redirect hop and each answer that fails before the body closes its connection at once.
    - A host without `stream` gets the body from `request` as one chunk.
  - **Revisions:** Drive download and export results gain optional `version` and `headRevisionId` fields in `source`, beside Dropbox `rev` and OneDrive `eTag`/`cTag`, for host reuse caches. They are read leniently: a missing or odd value is omitted and never fails a download, so the existing helpers behave as before.
  - **Conformance bridge:** `connectorBinaryHttpClientFromEffectHttpClientLayer` implements `stream`. Both of its methods now read non-200 bodies only up to `maxErrorBodyBytes`.

### Patch Changes

- b26568e: Upgrade the coordinated Effect runtime and platform dependencies to Effect 4.1.7 (patch releases of Effect 4.1). Every package now depends on exactly `effect@4.1.7` (was 4.1.5), so hosts must move `effect` and the coordinated `@effect/*` runtime packages to 4.1.7 together with Yolk to keep one Effect copy. `@effect/platform-node` 4.1.7 needs `ws` ^8.23.0; dedupe `ws` if a Workflow build reports duplicate step ids. Yolk APIs are unchanged.
- Updated dependencies [b26568e]
  - @yolk-sdk/agent@0.1.0-canary.167
  - @yolk-sdk/conformance@0.1.0-canary.167

## 0.1.0-canary.166

### Patch Changes

- 17616b8: Advance in lockstep with `@yolk-sdk/agent` and `@yolk-sdk/extractors`: `markChatRunStart` takes the chat Schemas' states under `exactOptionalPropertyTypes`, and `.docx` extraction works where mammoth's browser build is resolved, such as Cloudflare Workers under Vite. These packages have no direct changes in this release.
- Updated dependencies [c6a09c1]
- Updated dependencies [17616b8]
  - @yolk-sdk/agent@0.1.0-canary.166
  - @yolk-sdk/conformance@0.1.0-canary.166

## 0.1.0-canary.165

### Patch Changes

- 76a643f: Advance in lockstep with `@yolk-sdk/agent`: its new `@yolk-sdk/agent/chat` subpath is the chat projection without React, an event's cost no longer grows with the chat's history, the projection's state has Effect Schemas, and `seenEventIds` is an Effect `HashSet`. These packages have no direct changes in this release.
- Updated dependencies [cfb0e27]
- Updated dependencies [76a643f]
  - @yolk-sdk/agent@0.1.0-canary.165
  - @yolk-sdk/conformance@0.1.0-canary.165

## 0.1.0-canary.164

### Patch Changes

- 338a76f: Advance in lockstep with `@yolk-sdk/vercel-workflows`: its Cloudflare runtime can prepare a run's object before the run starts (`prepareRun`, `startWithRunId`, `registerRunPreloads`). These packages have no direct changes in this release.
- Updated dependencies [338a76f]
  - @yolk-sdk/agent@0.1.0-canary.164
  - @yolk-sdk/conformance@0.1.0-canary.164

## 0.1.0-canary.163

### Patch Changes

- f4b28c7: Advance in lockstep with `@yolk-sdk/vercel-workflows` and `@yolk-sdk/codemode`: Workflow `executionId`s must be unique per execution of a step body, cancelled Cloudflare runs abort their running steps (`getStepSignal()`) and settle, and Cloudflare code mode keeps the output a script sent before hitting its CPU limit. These packages have no direct changes in this release.
- Updated dependencies [f4b28c7]
  - @yolk-sdk/agent@0.1.0-canary.163
  - @yolk-sdk/conformance@0.1.0-canary.163

## 0.1.0-canary.162

### Patch Changes

- aab270f: Advance in lockstep with `@yolk-sdk/codemode`, which upgrades its script engine to `@earendil-works/pi-codemode` 1.6.0 (frozen built-ins, output limits, constraint tags in tool declarations). These packages have no direct changes in this release.
- Updated dependencies [aab270f]
  - @yolk-sdk/agent@0.1.0-canary.162
  - @yolk-sdk/conformance@0.1.0-canary.162

## 0.1.0-canary.161

### Patch Changes

- 34b7f96: Advance in lockstep with `@yolk-sdk/codemode`: `readOnlyNestedCallGate` can admit model-invoking reads such as `classify` through `admitModelCall`. These packages have no direct changes in this release.
- Updated dependencies [34b7f96]
  - @yolk-sdk/agent@0.1.0-canary.161
  - @yolk-sdk/conformance@0.1.0-canary.161

## 0.1.0-canary.160

### Patch Changes

- d55175d: Advance in lockstep with `@yolk-sdk/agent` and `@yolk-sdk/codemode`: hosts can run code mode scripts outside a model turn (`runCodeModeScript` over `ResolvedToolSet.nestedExecutor`), gate them to reads (`readOnlyNestedCallGate`), mark tools that call a model (`invokesModel`), and render annotated host messages from chat items. These packages have no direct changes in this release.
- Updated dependencies [d55175d]
- Updated dependencies [6f9a9e3]
  - @yolk-sdk/conformance@0.1.0-canary.160
  - @yolk-sdk/agent@0.1.0-canary.160

## 0.1.0-canary.159

### Patch Changes

- 0e5d1ac: Advance in lockstep with `@yolk-sdk/agent`, `@yolk-sdk/codemode`, `@yolk-sdk/harness` and `@yolk-sdk/vercel-workflows`: tool results can mark their nested usage incomplete (`ToolResult.usageIncomplete`), and durable model events name their execution's turn (`executionTurn`) so a client rebuilt from a snapshot mid-turn starts that turn. These packages have no direct changes in this release.
- Updated dependencies [0e5d1ac]
- Updated dependencies [0e5d1ac]
- Updated dependencies [628ebd5]
  - @yolk-sdk/conformance@0.1.0-canary.159
  - @yolk-sdk/agent@0.1.0-canary.159

## 0.1.0-canary.158

### Minor Changes

- d4141e3: Fortnox bookkeeping: eleven new actions behind the opt-in `bookkeeping` scope (`FortnoxBookkeepingOAuthCredentialSlot`, not on the combined slot) and the existing `connectfile` scope.

  - Reads: `fortnox.list_financial_years`, `fortnox.get_financial_year` (by `id` or by a `date` it contains), `fortnox.list_accounts` and `fortnox.get_account` (per financial year, with the opening `BalanceBroughtForward` and closing `BalanceCarriedForward` balances), `fortnox.list_voucher_series`, `fortnox.list_vouchers` (per financial year and series, with date and cost center filters and pagination), `fortnox.get_voucher` (series, number, and financial year, with rows), and `fortnox.list_voucher_file_connections`.
  - `fortnox.create_voucher` is `destructive`: Fortnox books the voucher at once and its API documents no voucher delete or update. Its closed input is checked before sending: at least two rows, exactly one positive `Debit` or `Credit` per row with at most two decimals, and total debit equal to total credit.
  - `fortnox.create_voucher_file_connection` (`write`, `connectfile`) attaches an archive file to a voucher. The new host-only `uploadFortnoxArchiveFile` uploads a file to the archive (`archive` scope) and returns its `Id`.
  - `fortnox.get_sie_file` returns a financial year's SIE file (types 1 to 4) as untouched IBM437 bytes. As an agent tool the bytes become a file (`fileOutput`), never text in the model's context. It reads the optional host `ConnectorBinaryHttpClient` and fails with `validation_failed` when the host provides none.

  Responses accept the JSON forms of Fortnox's archived examples beyond its OpenAPI types (for example `Project: 0`). None of these endpoints is observed against a live company yet.

### Patch Changes

- 86636a3: Fortnox bookkeeping conformance and emulation. `@yolk-sdk/connectors/fortnox/conformance` adds four seedless `read` cases (25 cases in all): `fortnox.bookkeeping.financial-year-id-and-date`, `fortnox.bookkeeping.account-balances-list-get` (a populated account page and its balances), `fortnox.bookkeeping.voucher-list-get-balanced` (a populated voucher page, its series, a voucher whose rows balance, and its file connections), and `fortnox.bookkeeping.sie-file-ibm437` (a type 1 SIE file as PC8 bytes), with synthetic, unverified fixtures. The Fortnox emulator serves the ten bookkeeping reads (`/3/financialyears`, `/3/accounts`, `/3/voucherseries`, `/3/vouchers` and its sublist, `/3/voucherfileconnections`, `/3/sie/{Type}`; 54 routes in all) from new seed keys (`financialYears`, `accounts`, `voucherSeries`, `vouchers`, `voucherFileConnections`, `sieFiles`); voucher and voucher file connection creates stay unemulated.
- Updated dependencies [d4141e3]
  - @yolk-sdk/agent@0.1.0-canary.158
  - @yolk-sdk/conformance@0.1.0-canary.158

## 0.1.0-canary.157

### Patch Changes

- e797870: Fortnox supplier invoice reads accept JSON forms the OpenAPI types do not list. On a live company, `fortnox.list_supplier_invoices` and `fortnox.get_supplier_invoice` failed with `validation_failed` ("Invalid response shape") whenever a reply held at least one invoice. `GivenNumber`, `SupplierNumber`, `InvoiceNumber`, `OCR`, `CostCenter`, `Project` and the row `ArticleNumber`, `CostCenter` and `Project` now decode from strings or integers. `VoucherNumber` and row `Account` decode from integers or integer strings (`""` is unset). The `Booked`, `Cancelled`, `Credit` and `PaymentPending` flags decode from booleans or `"true"`/`"false"` (`""` is unset). Row amounts decode from numbers or numeric strings, as for customer invoices and payments. Public `FortnoxSupplierInvoice` types are unchanged.

  For customer invoices, payments, offers, articles and inbox file sizes, a Fortnox amount sent as a JSON number past the double range (which parses to `Infinity`) now fails the read with `validation_failed` instead of throwing when the public schema re-checked it. Supplier invoice reads already failed this way.

- Updated dependencies [7892f30]
  - @yolk-sdk/agent@0.1.0-canary.157
  - @yolk-sdk/conformance@0.1.0-canary.157

## 0.1.0-canary.156

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.156
- @yolk-sdk/conformance@0.1.0-canary.156

## 0.1.0-canary.155

### Patch Changes

- d4d8714: Upgrade the coordinated Effect runtime and platform dependencies to Effect 4.1.5 (patch releases of Effect 4.1). Hosts must move `effect` and the coordinated `@effect/*` runtime packages to 4.1.5 together with Yolk. Yolk APIs are unchanged.
- Updated dependencies [d4d8714]
  - @yolk-sdk/agent@0.1.0-canary.155
  - @yolk-sdk/conformance@0.1.0-canary.155

## 0.1.0-canary.154

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.154
- @yolk-sdk/conformance@0.1.0-canary.154

## 0.1.0-canary.153

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.153
- @yolk-sdk/conformance@0.1.0-canary.153

## 0.1.0-canary.152

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.152
- @yolk-sdk/conformance@0.1.0-canary.152

## 0.1.0-canary.151

### Patch Changes

- 2055d60: The local stdio MCP client (`listLocalMcpServerTools`, `callLocalMcpServerTool`) no longer treats a server's own messages as a broken session (#386). Each stdout line is read as one JSON-RPC message (MCP `2025-11-25` basic/transports, stdio): a server `ping` is answered `{"jsonrpc":"2.0","id":<id>,"result":{}}` on stdin (basic/utilities/ping), any other server request gets JSON-RPC error `-32601` (the client declares no client capability), and notifications such as `notifications/message` are ignored. A line that is not a JSON-RPC message, including a request or notification whose `params` is not an object, still fails the operation. Listings now run in the same session as calls, so the client keeps the server's stdin open until it has its answers. Behaviour change: a server that only answers after stdin closes now fails listings (it already failed calls).

  The remote client ends a legacy-era session when it closes (#381): after each operation on a `2025-11-25` connection that holds an `MCP-Session-Id`, it sends `DELETE` with it (basic/transports, "Session Management" item 5) through the SDK's `terminateSession()`. The `DELETE` is awaited, so every legacy operation that holds a session takes one more round trip before it returns (at most 2 s, or the operation's `timeoutMs` if shorter). It is best effort: a 405 (the server does not let clients end sessions) or 404 (the session is already gone) is accepted silently, any other failure (or the timeout) is only logged at debug level, and the operation's result never changes. Modern (`2026-07-28`) connections, legacy servers that issue no session id, and operations interrupted before closing (the session is left to expire) send no `DELETE`; an interrupt that arrives during the `DELETE` waits at most 2 s. `mcp.legacy.session` now also checks the session end (exactly one `DELETE` after the last POST, carrying the session id, answered 2xx, 404 or 405; none without a session), and every legacy conformance fixture with a session ends with the `DELETE` (answered 200, as the official server SDK answers it); the synthetic builders gain `legacySessionEndExchange`.

  `@yolk-sdk/emulators/mcp` answers that `DELETE` on the synthetic legacy and Figma profiles: two new manifest rows (`DELETE <origin><path>#session-end`, twenty-one rows), the recorded 200 on a ready session, whose commit ends the session (later requests on it are refused), an `accept` of `*/*` tolerated (the fetch default), and the drill knob `sessionEndRejected` (the `DELETE` answered 500, failing only `mcp.legacy.session`). The fixture copies (`mcpEmulatorFixtures`, `mcpEmulatorServerPingFixtures`, `mcpEmulatorFigmaFixtures`) carry the new exchanges, and the conformance cross-checks now end exactly at the seed. `@yolk-sdk/connectors/figma/conformance` fixtures end each operation with the same `DELETE`.

  - @yolk-sdk/agent@0.1.0-canary.151
  - @yolk-sdk/conformance@0.1.0-canary.151

## 0.1.0-canary.150

### Minor Changes

- bd19297: Add six `read` conformance cases that send exactly the requests of the read-only leftover lookups, each with a synthetic `unverified` fixture shaped from the provider's API reference: `todoist.projects.list-cursor-paging` (the `limit=200` project listing, then one project per page through `next_cursor`), `github.issues.open-listing` (the open-issue listing and the work issue's first comment page, `per_page=100`, `page=1`), and `google.gmail.label-listing`, `google.gmail.draft-search`, `google.calendar.free-text-query` (it claims only that each answered event mentions `yolk` or `conformance` somewhere Google searches, organizer, creator, and working location included, observed at the port), and `google.drive.list-includes-trashed` (with a new `driveTrashedFileId` seed, a file in Trash inside `driveFolderId`, which the listing must answer; a seed Drive has purged from Trash after 30 days is a `precondition:` failure). The Google draft and event lifecycle cases also check, live only, that the lookup's search finds their own item before they delete it: the new `GoogleConformanceLookupRecall` reference (default off) turns that on, and the repository's live runner sets it; the search is retried up to three times over about 6 seconds, since indexing can lag.

  The Todoist, GitHub, and Google emulators now serve those requests, citing the new cases, so `findTodoistConformanceLeftovers`, `findGithubConformanceLeftovers`, and `findGoogleConformanceLeftovers` run against them and report what the state holds. This supersedes the earlier changesets `emulators-todoist-telegram`, `emulators-github`, and `emulators-google`, which say these lookups fail closed against the emulators. The routes: `GET /api/v1/projects` with cursor paging on `/todoist` (its task and project cursor counters now never reset, so no cursor value crosses a `reset` or `seed`); `GET /repos/{owner}/{repo}/issues` (`state=open`, `page=1`) and a `page=1` comment listing on `/github`, whose seed gains `impliedIssues` (`closed` only on the default seed as the listing fixture records it; a seed that replaces `repository` or `issues` or sets `nextIssueNumber` gets `unknown`, which refuses the listing while implied numbers exist, unless it names `closed` itself); and `GET .../labels`, `GET .../drafts`, the `q` event query, and the Drive listing with trashed items on `/google`, whose seed gains `listedLabels` (the system and paging labels as the listing fixture records them) and whose default practice folder now holds the seeded trashed file. The Google draft search and event query are recorded only empty and stay fixture-only: the draft search answers only while the state holds no draft and no message labelled `DRAFT`, and the event query only while no event of the calendar, cancelled ones included, holds `yolk` or `conformance` in its summary or description, nor, while the calendar holds events, its id or summary (the organizer) or the practice address (the creator), since Gmail's search syntax and Calendar's free-text matching cannot be emulated honestly; otherwise they fail closed (for example after the event cases, whose cancelled run events stay in the state). New test-only drill knobs: `projectCursorRestarts` (Todoist), `issueListingLinksNext` (GitHub), and `labelListingOmitsUserLabels`, `draftSearchDraftsNull`, `eventQueryIgnored`, `trashedListingOmitsTrashed` (Google); `listIncludesTrashed` now adds only trashed folders created here to a listing without trashed items.

### Patch Changes

- 29ad461: Add eight SharePoint site and Teams conformance cases to the experimental `@yolk-sdk/connectors/microsoft/conformance` subpath (nineteen cases in all), each with a synthetic `unverified` fixture shaped from the Microsoft Graph v1.0 docs examples (each fixture's note names its pages). Reads: `microsoft.sharepoint.search-finds-site` (a keyword search lists the seeded site by its comma-separated id), `microsoft.sharepoint.site-drives-libraries` (the site's drives include a document library; a `null` description decodes), `microsoft.teams.chats-list-members` (listed chats carry their members; a listed id reads back), `microsoft.teams.chat-messages-paging` (a `nextLink` naming the chat id unencoded is accepted and leads to new messages), `microsoft.teams.team-channels` (the joined team and its channel read back by id as listed), `microsoft.teams.channel-message-replies` (channel listings hold top-level posts; replies name their post), and `microsoft.teams.meeting-transcripts` (a join link finds its meeting, whose transcripts name it). Write: `microsoft.teams.send-chat-message` is write-irreversible (the connector cannot remove a sent message), runs live only by its exact id, posts plain text naming the per-invocation `runId` and claims the escaped HTML body reads back by the returned id; an ambiguous send fails `MicrosoftConformanceActionFailed` with `sendOutcome: 'unknown'` naming the run id. `MicrosoftConformanceSeeds` gains `siteSearchQuery`, `siteId`, `chatId`, `sendChatId` (a dedicated practice chat the send posts to, kept apart from the paging `chatId`), `teamId`, `channelId`, `channelMessageId`, `meetingJoinWebUrl`, and `runId`. `@yolk-sdk/emulators/microsoft` adds sixteen fixture-only SharePoint site and Teams routes (35 in all) that answer only the recorded exchanges byte for byte, citing their cases; the chat send (a pending write route) answers the recorded send under a minted message id and keeps it in the new `chatMessagesSent` state, with one drill knob per new case. No case is observed live yet. The already released `teams.send_chat_message`, `teams.send_channel_message`, and `teams.reply_to_channel_message` now send with `redirect: 'manual'` and `credentials: 'omit'`, so a 307 or 308 never posts the message twice; host adapters must honor both (a 3xx answer is a send failure). The Microsoft emulator's `empty` profile now refuses every Teams and SharePoint site route with the 400 not emulated (no fixture records an empty listing): the state gains the required `recordedTeamsSites` flag (`true` only under `default`) and `chatMessagesSent`, so a state snapshot taken before this change (from `/_emulate/state` or `snapshot()`) no longer decodes as `MicrosoftEmulatorStateSchema` and is refused.
  - @yolk-sdk/agent@0.1.0-canary.150
  - @yolk-sdk/conformance@0.1.0-canary.150

## 0.1.0-canary.149

### Minor Changes

- 6935d1e: Add the experimental `@yolk-sdk/connectors/kie/conformance` subpath: six Kie conformance cases (`kieConformanceCases`) with `KieConformanceConfig` seeds and minimal synthetic replay fixtures (`kieConformanceFixtures`, `evidence: 'unverified'`; an allowlist test checks every body). Four reads run the real `kie.get_task`: a finished task reads back `success` with https result URLs parsed from `resultJson`, a failed task is a successful read with a failure detail, an unknown task id answers Kie code 404 or 422 (Kie answers most failures with HTTP 200 and a non-200 envelope `code`), never a success or another code such as a 429 or 455, and a synthetic invalid key answers `kie_unauthorized`. Two `write-irreversible` cases run the real `kie.create_image_task` (GPT Image 2, square at `1K`) and `kie.create_video_task` (Wan 2.7, `720p` for 5 seconds): every task spends credits and the connector cannot cancel one, so each runs only by its exact id, uninterruptibly with its classification (a definitive HTTP or envelope 4xx other than 408 and 455 created nothing; anything else that is not HTTP 2xx with envelope `code` 200 and a non-empty task id is an unknown task outcome naming the run id; a created task must then answer exactly HTTP 200). Add the experimental `@yolk-sdk/connectors/figma/conformance` subpath, following the Afloat pattern: no case code and no `@yolk-sdk/mcp` import; `makeFigmaMcpConformanceTarget()` runs the real `figma.mcp_auth` and answers the target value (`https://mcp.figma.com/mcp`, the access token as `Authorization: Bearer`, never the refresh token or client credentials, the legacy era with protocol `2025-11-25`, unverified), seeds naming six known Figma tool names with synthetic schemas, and eight synthetic placeholder fixtures (every case but `mcp.modern.stateless`). Add the experimental, Node-only `@yolk-sdk/emulators/kie` subpath: `makeKieEmulator`, a stateful, fixture-only emulator of the Kie task read and create routes on the shared wrapper's fail-closed mode with the bearer digest (the recorded records, the not-found envelope, and the 401 for a rejected key kept only as its digest; creates answer a minted task id and are recorded in state, never readable), with status faults, a control plane, one drill knob per case, and a route evidence manifest (`kieEmulatorRoutes`; `POST /api/v1/jobs/createTask` is a connector write pending an owner-approved live run). `@yolk-sdk/emulators/mcp` gains a fourth profile, `figma`, on `https://mcp.figma.com/mcp` (the legacy era, answering the Figma fixtures copied as data in `mcpEmulatorFigmaFixtures`; new exports `mcpEmulatorFigmaOrigin` and `mcpEmulatorFigmaPath`): every legacy session is now bound to the profile that minted it (Figma sessions carry `profile: 'figma'` in the state), and the shared stateful wrapper's route matcher allows one method and template on two recorded origins, picking the route recorded on the arrival origin (tables without such a pair match as before; a `GET` on the Afloat profile's `/mcp` is now refused as recorded on the Figma origin only). No case is observed live yet.

### Patch Changes

- 88e6c48: Add fourteen `read` Fortnox conformance cases to `@yolk-sdk/connectors/fortnox/conformance` (company information, the customer list, and the article, price, cost center, invoice and supplier invoice payment, offer and offer preview, print template, inbox and inbox file, company settings and locked period, predefined account and label, settings register, and profile reads), each with a synthetic `unverified` fixture shaped from the Fortnox API reference and its archived examples (the fixtures are the source of the emulator's read answers). They take no seed: each reads back the first row a list answers through the real connector actions and claims only decoding and read-back. Every `@yolk-sdk/emulators/fortnox` route now cites a conformance case in `fortnoxEmulatorRoutes`: `GET /3/companyinformation`, `GET /3/customers`, and the 34 read-only routes no longer cite none, and the default emulator answers every read fixture request with the fixture's body byte for byte. The default supplier invoice payment now carries a voucher (`VoucherNumber` 2, `VoucherSeries` `D`, `VoucherYear` 3).
- Updated dependencies [c112350]
- Updated dependencies [c112350]
- Updated dependencies [22f42c0]
- Updated dependencies [5039d29]
  - @yolk-sdk/agent@0.1.0-canary.149
  - @yolk-sdk/conformance@0.1.0-canary.149

## 0.1.0-canary.148

### Patch Changes

- Updated dependencies [1cd7e4c]
- Updated dependencies [e5bcedb]
- Updated dependencies [b501399]
- Updated dependencies [2c8e618]
- Updated dependencies [cb15a7b]
  - @yolk-sdk/agent@0.1.0-canary.148
  - @yolk-sdk/conformance@0.1.0-canary.148

## 0.1.0-canary.147

### Patch Changes

- Updated dependencies [e7bb9e6]
- Updated dependencies [6dc0b32]
- Updated dependencies [e7bb9e6]
  - @yolk-sdk/agent@0.1.0-canary.147
  - @yolk-sdk/conformance@0.1.0-canary.147

## 0.1.0-canary.146

### Patch Changes

- Updated dependencies [0de4b07]
- Updated dependencies [964b602]
- Updated dependencies [ad085cd]
  - @yolk-sdk/agent@0.1.0-canary.146
  - @yolk-sdk/conformance@0.1.0-canary.146

## 0.1.0-canary.145

### Patch Changes

- Updated dependencies [c1aaaeb]
  - @yolk-sdk/agent@0.1.0-canary.145
  - @yolk-sdk/conformance@0.1.0-canary.145

## 0.1.0-canary.144

### Patch Changes

- 6afa1c5: Advance in lockstep with `@yolk-sdk/sandbox`, which adds a Cloudflare Containers backend (`@yolk-sdk/sandbox/cloudflare`). These packages have no direct changes in this release.
- Updated dependencies [0bd8166]
- Updated dependencies [d8758cf]
- Updated dependencies [6afa1c5]
  - @yolk-sdk/agent@0.1.0-canary.144
  - @yolk-sdk/conformance@0.1.0-canary.144

## 0.1.0-canary.143

### Patch Changes

- Updated dependencies [bfbc4e9]
- Updated dependencies [83e4a7b]
  - @yolk-sdk/agent@0.1.0-canary.143
  - @yolk-sdk/conformance@0.1.0-canary.143

## 0.1.0-canary.142

### Patch Changes

- 8a3c032: Advance in lockstep with `@yolk-sdk/vercel-workflows` and `@yolk-sdk/codemode`, which add Cloudflare Workers runtimes (`@yolk-sdk/vercel-workflows/cloudflare*` and `@yolk-sdk/codemode/cloudflare`). These packages have no direct changes in this release.
- Updated dependencies [8a3c032]
  - @yolk-sdk/agent@0.1.0-canary.142
  - @yolk-sdk/conformance@0.1.0-canary.142

## 0.1.0-canary.141

### Patch Changes

- Updated dependencies [d634a02]
- Updated dependencies [38f38cf]
- Updated dependencies [3fe00ec]
  - @yolk-sdk/agent@0.1.0-canary.141
  - @yolk-sdk/conformance@0.1.0-canary.141

## 0.1.0-canary.140

### Patch Changes

- Updated dependencies [8998b9e]
  - @yolk-sdk/agent@0.1.0-canary.140
  - @yolk-sdk/conformance@0.1.0-canary.140

## 0.1.0-canary.139

### Patch Changes

- 7c3a30d: Upgrade the coordinated Effect runtime and platform dependencies to Effect 4.1.4 (patch releases of Effect 4.1). Hosts must move `effect` and the coordinated `@effect/*` runtime packages to 4.1.4 together with Yolk. Yolk APIs are unchanged.
- Updated dependencies [7c3a30d]
  - @yolk-sdk/agent@0.1.0-canary.139
  - @yolk-sdk/conformance@0.1.0-canary.139

## 0.1.0-canary.138

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.138
- @yolk-sdk/conformance@0.1.0-canary.138

## 0.1.0-canary.137

### Patch Changes

- Updated dependencies [41ba67b]
  - @yolk-sdk/agent@0.1.0-canary.137
  - @yolk-sdk/conformance@0.1.0-canary.137

## 0.1.0-canary.136

### Patch Changes

- Updated dependencies [12dfd4e]
  - @yolk-sdk/agent@0.1.0-canary.136
  - @yolk-sdk/conformance@0.1.0-canary.136

## 0.1.0-canary.135

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.135
- @yolk-sdk/conformance@0.1.0-canary.135

## 0.1.0-canary.134

### Patch Changes

- dc74275: Advance in lockstep with `@yolk-sdk/agent`, whose tool argument validation errors now name a number or boolean the model sent as a JSON string, with the literal to send instead. The tools of `@yolk-sdk/connectors`, `@yolk-sdk/knowledge`, `@yolk-sdk/sandbox` and `@yolk-sdk/files` already append that hint, so their errors gain the line. These packages have no direct changes in this release.
- Updated dependencies [21fd3fe]
- Updated dependencies [dc74275]
  - @yolk-sdk/agent@0.1.0-canary.134
  - @yolk-sdk/conformance@0.1.0-canary.134

## 0.1.0-canary.133

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.133
- @yolk-sdk/conformance@0.1.0-canary.133

## 0.1.0-canary.132

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.132
- @yolk-sdk/conformance@0.1.0-canary.132

## 0.1.0-canary.131

### Patch Changes

- 6e9bd7d: Advance in lockstep with `@yolk-sdk/agent`, whose providers now fail a returned tool call with an empty or padded id or name as a typed `invalid_response` instead of a defect, and `@yolk-sdk/vercel-workflows`, whose `TestWorkflowWorld` now stores step errors through the platform's serializer and records unstorable ones in `inspect(runId).unstorableStepErrors`. These packages have no direct changes in this release.
- Updated dependencies [59c9747]
- Updated dependencies [6e9bd7d]
  - @yolk-sdk/agent@0.1.0-canary.131
  - @yolk-sdk/conformance@0.1.0-canary.131

## 0.1.0-canary.130

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.130
- @yolk-sdk/conformance@0.1.0-canary.130

## 0.1.0-canary.129

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.129
- @yolk-sdk/conformance@0.1.0-canary.129

## 0.1.0-canary.128

### Minor Changes

- cae5998: Add Microsoft Teams to `@yolk-sdk/connectors/microsoft`, delegated only. Reads: `teams.list_chats` (members or latest-message preview), `teams.get_chat`, `teams.list_chat_messages` (optional `modifiedSince`), `teams.get_chat_message`, `teams.list_joined_teams`, `teams.get_team`, `teams.list_channels`, `teams.get_channel`, `teams.list_channel_messages`, `teams.get_channel_message`, `teams.list_channel_message_replies`, `teams.find_online_meeting` (by `https://teams.microsoft.com` join link) and `teams.list_meeting_transcripts`. Destructive sends: `teams.send_chat_message`, `teams.send_channel_message` (optional subject) and `teams.reply_to_channel_message` take plain text, sent as escaped HTML with `<br>` line breaks within `teamsMessageMaxBytes` (28 KiB). Host-only `downloadTeamsMeetingTranscript` returns a transcript's WebVTT bytes through the binary port. Each action uses a new opt-in slot (`MicrosoftTeamsChatReadOAuthCredentialSlot`, `…ChatSend…`, `…TeamRead…`, `…ChannelRead…`, `…ChannelMessageRead…`, `…ChannelMessageSend…`, `…MeetingRead…`, `…TranscriptRead…`; scope constants and `microsoftTeamsScopes`), none in `MicrosoftCombinedOAuthCredentialSlot`. `MicrosoftConnector.actions` gains the Teams actions last.

### Patch Changes

- Updated dependencies [cae5998]
  - @yolk-sdk/agent@0.1.0-canary.128
  - @yolk-sdk/conformance@0.1.0-canary.128

## 0.1.0-canary.127

### Minor Changes

- 5a12835: Reach SharePoint team-site document libraries through `@yolk-sdk/connectors/microsoft`. New read actions: `sharepoint.search_sites` (`GET /sites?search=`, opaque paging) and `sharepoint.list_site_drives` (`GET /sites/{siteId}/drives`) find library drive ids for the existing OneDrive actions' `driveId`, and `onedrive.resolve_sharing_link` resolves a OneDrive or SharePoint sharing link (https on `*.sharepoint.com`, `1drv.ms`, or `onedrive.live.com`) to its `OneDriveItem` through `GET /shares/{u!shareId}/driveItem` with `Prefer: redeemSharingLinkIfNecessary`, so the link is never redeemed. The site actions use the new opt-in `MicrosoftSharePointSitesReadOAuthCredentialSlot` (`Sites.Read.All`, exported as `microsoftGraphSitesReadAllScope` and `microsoftSharePointSitesReadScopes`), which `MicrosoftCombinedOAuthCredentialSlot` does not include; link resolution uses the `Files.Read.All` slot in both delegated modes and `Files.ReadWrite.All` in `application` mode. `oneDriveSharingUrlShareId` exposes the share-id encoding. `MicrosoftConnector.actions` gains the three actions (`onedrive.resolve_sharing_link` after `onedrive.get_item`, the SharePoint actions last).

### Patch Changes

- Updated dependencies [5a12835]
  - @yolk-sdk/agent@0.1.0-canary.127
  - @yolk-sdk/conformance@0.1.0-canary.127

## 0.1.0-canary.126

### Minor Changes

- 89a46ee: Add the `@yolk-sdk/connectors/kie` subpath: `KieConnector` with `KieApiKeySlot` (`kie.api_key`) and three actions over the Kie Market API. `kie.create_image_task` (`write`) submits a GPT Image 2 task (text-to-image, or image-to-image when `inputUrls` are given), `kie.create_video_task` (`write`) submits a Wan 2.7 image-to-video task from a first frame (optionally with a last frame) or a first clip, and `kie.get_task` (`read`) returns a task's state, raw `resultJson`, de-duplicated result URLs, and failure detail. Input URLs get a syntax check only (absolute http(s), no credentials). Kie's HTTP 200 error envelopes and non-2xx statuses become `ProviderFailure`s with Kie-specific codes (`kie_unauthorized`, `kie_insufficient_credits`, `kie_validation`, `kie_rate_limited`, `kie_generation_failed`, ...) and `underlying` `{ kieCode, msg }` (the Kie envelope `code`, or the HTTP status for a non-2xx answer without an envelope, and Kie's `msg` when present).
- bcb26c8: Typed tool results (ADR 0013): a tool's typed output is the single contract for code mode scripts, files are typed fields of that output, and script values never contain file labels.

  - `@yolk-sdk/agent`: `makeTool` overloads. With `output`, `execute` returns `{ output }`; Yolk encodes it with `Schema.toCodecJson(output)` (a value that does not encode is a value-free `execution` `ToolError`) and shows the model `render(value, files)` when given, else a string output as is, else the compact JSON of the encoding with file labels. Without `output`, `execute` returns `{ content }`. Returning a raw `ToolResult` still works this canary but is deprecated. `resolveTools` checks every successful result of a registration with an output schema through `ToolRegistration.decodeOutput` (`makeTool` sets it from `output`; `toolOutputDecoder` for raw registrations): excess properties rejected, plain JSON only, the checked value passed on, a mismatch dropped with a value-free warning; a registration with `def.outputSchema` but no decoder fails `output_validation_required`. Encodings that are not plain JSON (bytes in a `Schema.Any` field) fail closed; `Schema.Void` encodes as `null`. `output` schemas must encode without services (`ToolOutputSchema`). With explicit type arguments the typed `makeTool` takes three (context, parameters, output); `ToolFile` in `parameters` throws. Files returned as `FilePart` by tools without `output` no longer reach scripts. New protocol file fields: `ToolFile` (tools return `FileBytes`, optionally `view: true`; the encoding holds `FileRef` or `FileUnavailable`), `ToolFileCapture` (provided by `resolveTools` to every registration; `makeToolFileCapture`), `typedToolResult`, `encodeToolOutput`, `toolFileJsonSchemaDefinitions`. `ToolResult.files` is derived from file fields. Capture no longer inserts text labels: captured image/document/audio parts are followed by a `File` part with a `Ref` source, an inline image/document/audio part that cannot be stored stays inline (without a `File` part), and unstored `File` parts become `File` parts with the new `Omitted { reason }` source (`FileSource`); providers render the same text, but readers older than this release cannot decode transcripts holding `Omitted`. Capture is idempotent. `ModelVisibleToolError` gains `code`. For raw interaction registrations, `def.outputSchema`/`decodeOutput` describe the completed action's own value (`structuredContent.result`), checked before the receipt is settled (bounded to 5 s; past it the value is dropped). The tool ledger stores typed values whole (content cut first) or, when the value alone is over the bound, a fixed error result, and keeps `File` parts structural through every reduction.
  - `@yolk-sdk/codemode`: typed tools resolve to their declared value (arrays and primitives included, nothing merged); a typed result without a value rejects `<label>: returned an invalid result`; untyped tools resolve to their text parts only; failures reject with the text and `error.code` (also through the pi executor). Breaking for scripts: no more `files` merged into values or `{ text, files }`. The description declares `FileRef`/`FileUnavailable` and says `string` results are text; signatures show file fields by name.
  - `@yolk-sdk/mcp`: adapted tools declare `{ value, files }` and `callRemoteMcpServerTool`/`callLocalMcpServerTool`/resumable calls return `mcpToolResult`: `value` is `structuredContent`, else the text of text blocks and embedded text resources parsed once when it is one JSON object or array, else the text; blobs, images and audio are file fields, stored through the new `fileCapture` call option or the ambient capture. Hosts building registrations from `mcpToolToToolDef` defs must set `decodeOutput: mcpToolOutputDecoder`: `resolveTools` requires a decoder for a declared `outputSchema` (`output_validation_required`). Local calls now list tools in the same session and validate `structuredContent` against the listed `outputSchema`. Breaking for scripts and for hosts reading MCP `structuredContent`.
  - `@yolk-sdk/connectors`: `fileOutput` actions (`gmail`/`outlook`/`email` `get_attachment`) declare `{ value, files }` with file fields instead of trailing `FilePart`s, and their descriptions say so. Breaking for scripts reading `{ ...metadata, files }`. Their tool listings (output schemas and descriptions) change once, so hosts that key grants or caches on a tool's listing see one change.

### Patch Changes

- Updated dependencies [74c1fe5]
- Updated dependencies [bcb26c8]
  - @yolk-sdk/conformance@0.1.0-canary.126
  - @yolk-sdk/agent@0.1.0-canary.126

## 0.1.0-canary.125

### Minor Changes

- 3040e5a: Fortnox customer invoices expose `Remarks`, the invoice text (Fakturatext) printed on the invoice. `fortnox.create_invoice` and `fortnox.update_invoice` accept it (at most 1024 characters, like `Comments` now), `FortnoxInvoice` returns it, and the action descriptions tell agents that `Remarks` is printed while `Comments` is an internal note. The Fortnox emulator stores and returns invoice `Remarks` on create, update, and read.

  Invoice write rows now use the new `FortnoxInvoiceRowInput`, the writable fields of Fortnox's row payload, instead of the read schema `FortnoxInvoiceRow`. Read-only `PriceExcludingVAT`, `Total`, and `TotalExcludingVAT` are no longer advertised as inputs (Fortnox rejected a written `PriceExcludingVAT` with code 2000321), rows are closed (an unknown row key fails `execute`, agent tool calls, and the invoice input classes' `make` instead of being dropped, which would send a row without its price), `VAT` is an integer, `DiscountType` is `AMOUNT` or `PERCENT`, `Description` and `Unit` follow Fortnox's 255 and 20 character limits, and row fields no longer accept `null`. `FortnoxInvoiceRowInput` is a closed schema with a matching type, not a class: code that built write rows with `FortnoxInvoiceRow.make` must build plain `FortnoxInvoiceRowInput` objects.

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.125
- @yolk-sdk/conformance@0.1.0-canary.125

## 0.1.0-canary.124

### Patch Changes

- 6a1c1d4: Upgrade the coordinated Effect runtime and platform dependencies to Effect 4.1.2. Hosts must use the matching Effect version, and adopt Effect 4.1's own breaking changes where their code uses the affected APIs (`effect/Crypto`, `HttpClientRequest.method` as `string`, `KeyValueStore`, `FileSystem.make`, `ChildProcess` templates, `McpServer` registrations). `@effect/platform-node` 4.1 requires `ws` ^8.22.1; dedupe `ws` if a Workflow build reports duplicate step ids.

  Tool JSON Schemas generated from Effect schemas are flatter: Effect 4.1 merges a nested `anyOf` into its parent and no longer duplicates a named definition used by both a required and an optional property. What a schema admits is unchanged, and the `yolk:null-means-omitted` marker still tells the codec-added `null` from a `Schema.NullOr` `null`. Hosts that list tools over MCP serve changed tool schemas once, so grants keyed on a tool snapshot digest return to their default for the affected tools.

- Updated dependencies [6a1c1d4]
- Updated dependencies [4f6cd82]
  - @yolk-sdk/agent@0.1.0-canary.124
  - @yolk-sdk/conformance@0.1.0-canary.124

## 0.1.0-canary.123

### Patch Changes

- Updated dependencies [fc21cd8]
  - @yolk-sdk/agent@0.1.0-canary.123
  - @yolk-sdk/conformance@0.1.0-canary.123

## 0.1.0-canary.122

### Patch Changes

- 5f1b4d8: Connector action inputs no longer advertise non-finite numbers. A bare `Schema.Number` lowers to `number | "NaN" | "Infinity" | "-Infinity"`, which the tool argument decoder then rejects, and providers that flatten the union lost the field description. Count and page-size inputs are now integers: Gmail `maxResults` (search, list, list_threads, list_drafts), Google Calendar `maxResults` (list_calendars, list_events) and LinkedIn search `numResults` are at least 1 (Gmail and Calendar clamp larger values); Notion `pageSize` is 1 to 100, which Notion enforces; Todoist `limit` (list_tasks and the paginated lists) is 1 to 200, like the comment list's; Todoist `duration` (create_task, update_task) is at least 1 and `priority` is 1 to 4. GitHub issue field `number` inputs and Fortnox nullable amounts (`NullableNumber`, including invoice row prices and totals) are finite numbers. Validation is stricter: a zero, negative, fractional or over-limit count, or a priority outside 1–4, now fails with a validation error instead of reaching the provider. Hosts whose MCP servers list these tools see changed tool schemas once (the inputs above, and the declared outputs of Fortnox tools whose results carry nullable amounts), so grants keyed on a tool snapshot digest return to their default for those tools.
- Updated dependencies [6d9787f]
  - @yolk-sdk/agent@0.1.0-canary.122
  - @yolk-sdk/conformance@0.1.0-canary.122

## 0.1.0-canary.121

### Patch Changes

- 59d338d: Advance in lockstep with `@yolk-sdk/mcp`, whose `makeMcpToolServer().handleHttpRequest` now finishes every exchange before it returns, so no tool call runs after the caller's scope has closed. These packages have no direct changes in this release.
- Updated dependencies [59d338d]
  - @yolk-sdk/agent@0.1.0-canary.121
  - @yolk-sdk/conformance@0.1.0-canary.121

## 0.1.0-canary.120

### Patch Changes

- 79595fc: Advance in lockstep with `@yolk-sdk/agent`, which now shows Claude (compatibility mode) the real type of `Schema.optional` tool params instead of an unconstrained value. These packages have no direct changes in this release.
- Updated dependencies [a9eee1b]
- Updated dependencies [79595fc]
  - @yolk-sdk/agent@0.1.0-canary.120
  - @yolk-sdk/conformance@0.1.0-canary.120

## 0.1.0-canary.119

### Patch Changes

- Updated dependencies [67cfa52]
  - @yolk-sdk/agent@0.1.0-canary.119
  - @yolk-sdk/conformance@0.1.0-canary.119

## 0.1.0-canary.118

### Patch Changes

- f7f6d58: Republish every public package in lockstep after an incomplete `0.1.0-canary.117` publish: npm held `@yolk-sdk/extractors@0.1.0-canary.117`, so `@yolk-sdk/extractors`, `@yolk-sdk/pool`, `@yolk-sdk/sandbox` and `@yolk-sdk/vercel-workflows` were never published at that version. This release contains no implementation changes beyond `0.1.0-canary.117`; install this version (with all `@yolk-sdk/*` packages on it) instead of `0.1.0-canary.117`.
- Updated dependencies [f7f6d58]
  - @yolk-sdk/agent@0.1.0-canary.118
  - @yolk-sdk/conformance@0.1.0-canary.118

## 0.1.0-canary.117

### Patch Changes

- 190c928: Fix attachments above ~3 MB. `gmail.get_attachment`, `email.get_attachment` and `outlook.get_attachment` no longer pattern-check the attachment base64: the grouped regex overflowed V8's regexp stack somewhere past ~3.7–4.4M characters (`RangeError: Maximum call stack size exceeded`; the threshold varies with the environment), so every larger attachment failed. `GmailAttachmentBase64Url`, `GmailAttachmentBase64` and `EmailAttachmentBase64` are now plain strings (no published `pattern`); whoever decodes the bytes validates them. `downloadGmailAttachment` keeps its alphabet, padding and size checks but no longer re-encodes to compare (unused pad bits are accepted). Tool file capture, `attachmentSourceText` and the Gmail decoders copy decoded bytes into one preallocated array instead of `Uint8Array.from(binary, mapFn)` (about 0.7 GB of memory for a 20 MiB file). New `base64ToBytes` in `@yolk-sdk/agent/protocol`.
- Updated dependencies [190c928]
- Updated dependencies [47827d8]
  - @yolk-sdk/agent@0.1.0-canary.117
  - @yolk-sdk/conformance@0.1.0-canary.117

## 0.1.0-canary.116

### Patch Changes

- 02953b4: Upgrade the coordinated Effect runtime and platform dependencies to Effect 4.0.5. Hosts must use the matching Effect version.

  Effect 4.0.5 drops a typed failure when an interruption skipped its recovery handler, so a connector conformance run interrupted while a case's cleanup fails, a write's outcome is unknown, or a cleanup is refused now ends interrupt-only instead of with the case's error. The problem still reaches `ConformanceCleanupReporter`. See the migration guide.

- 43ce99e: Fix `outlook.get_message` failing with `validation_failed` on Sent Items and drafts: Microsoft Graph omits or nulls `internetMessageHeaders` for messages that did not arrive through transport. The connector now returns `internetMessageHeaders: []` for them; malformed headers still fail.
- Updated dependencies [02953b4]
- Updated dependencies [995762e]
  - @yolk-sdk/agent@0.1.0-canary.116
  - @yolk-sdk/conformance@0.1.0-canary.116

## 0.1.0-canary.115

### Patch Changes

- e662c70: Advance unchanged public packages in lockstep with `@yolk-sdk/agent`, which now reports one typed `AgentStatus` per run and per subagent (ADR 0010). These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [5f08b0f]
- Updated dependencies [e662c70]
  - @yolk-sdk/agent@0.1.0-canary.115
  - @yolk-sdk/conformance@0.1.0-canary.115

## 0.1.0-canary.114

### Minor Changes

- fddf4a6: File claim check (ADR 0009): agents move files between tools by `fileId`; `File` bytes never reach
  the model, scripts, the tool ledger or the transcript (inline images, documents and audio the model
  views keep their inline source for now).

  - `@yolk-sdk/agent/protocol`: `FilePart` joins `ContentPart` (bytes to move, lowered by every
    provider as its text label only), `filePartFromBytes`, `bytesToBase64`, `filePartText`,
    `FileDescriptor`, `FileId`, `fileLabel`, `fileNotCapturedLabel`, `formatFileSize`, `isFileId`, `normalizeFileMimeType`,
    and `ToolResult.files` (captured descriptors, not sent to providers).
  - `@yolk-sdk/agent/tools`: `resolveTools(modules, context, { files: { store, maxFileBytes? } })`
    captures every executed result (direct, nested and staged) before the ledger: inline `File`
    parts are stored through the host `FileStoreApi` and rewritten to `Ref { id: fileId }`; inline
    image, document and audio parts are stored and followed by their label (the model still sees
    them). Without `files`, or when storing fails or a file is over the bound (default 100 MiB),
    inline `File` parts become a "file not captured" label. Exports `FileStoreApi`,
    `FileStoreError`, `ToolFileCaptureOptions`, `captureToolResultFiles`, and
    `defaultMaxCapturedFileBytes`. The tool ledger keeps `files` through every reduction step and on
    replay.
  - `@yolk-sdk/codemode`: a nested call that captured files also resolves `files: [{ fileId, name,
mimeType, size }]`, merged into an object result or as `{ text, files }`; the code mode
    description says so.
  - `@yolk-sdk/mcp`: embedded resource blobs in tool results become `FilePart`s instead of base64
    text; the MCP server lowers a `FilePart` with inline bytes to an embedded resource blob and a
    captured one to its label.
  - New `@yolk-sdk/files`: `makeObjectStorageFileStore` (a `FileStoreApi` over a host
    `ObjectStorageApi`: keys `<prefix>/<scope>/<fileId>`, `fileId` derived from scope and content
    hash, no database), `deleteScopeFiles`, `fileIdFor`, `isValidFileScope`, and `makeFileToolModule` with `file_upload`
    (`PUT` to an https URL over a host `FileUploadTransportApi`) and `file_url` (signed download
    link).
  - New `@yolk-sdk/files` tools `file_to_sandbox` (copy a file into the workspace, default
    `files/<fileId>/<name>`) and `file_from_sandbox` (turn a workspace file into a `fileId`, MIME type inferred
    from the extension), present when the host passes a sandbox with file transfer (the structural
    `FileSandboxApi`/`FileSandboxError` port, which `@yolk-sdk/sandbox` `SandboxApi` satisfies).
  - `@yolk-sdk/sandbox`: optional binary `SandboxApi.writeFile`/`readFile` on workspace-relative
    paths (`normalizeWorkspacePath`, `NormalizedWorkspacePath`), implemented by the Vercel layer (streamed, bounded reads) and
    `makeFakeSandboxFiles`; `SandboxInputErrorCause` gains `invalid_path`, `file_not_found` and
    `file_too_large`; `VercelSandboxHandle` gains `readFile` and `VercelSandboxFile.content` accepts
    bytes.
  - `@yolk-sdk/connectors`: actions may declare `fileOutput` (a byte-free tool output schema and a
    `split` into files). The agent bridge declares that schema and returns the bytes as `FilePart`s.
    `gmail.get_attachment`, `outlook.get_attachment` and `email.get_attachment` use it, so as agent
    tools they return a file instead of base64 (`connector.invoke` is unchanged).
    `gmail.get_attachment` takes optional `filename` and `mimeType` (from `gmail.list_attachments`,
    echoed unverified in the output) to name and type the file. New
    `connectorActionFile`, `sniffBase64MimeType`, `GmailGetAttachmentFileOutput`,
    `OutlookGetAttachmentFileOutput` and `EmailGetAttachmentFileOutput`.

  Host migration:

  - `ContentPart` has a new `File` member: exhaustive `Match`es over content parts need a case
    (render `filePartText`).
  - Custom `VercelSandboxHandle` implementations and fakes need `readFile`.
  - As agent tools, `gmail.get_attachment`, `outlook.get_attachment` and `email.get_attachment` now
    return a file instead of base64 (`structuredContent` keeps only metadata), and connector sinks
    such as Gmail draft attachments do not take `fileId`s yet: hosts that forwarded attachment
    base64 through the model need their own file-aware tool.
  - MCP embedded blobs reach the model as a file label instead of base64 text.
  - The code mode description gains one line (one cache prefix change).

### Patch Changes

- Updated dependencies [e2de782]
- Updated dependencies [fddf4a6]
  - @yolk-sdk/conformance@0.1.0-canary.114
  - @yolk-sdk/agent@0.1.0-canary.114

## 0.1.0-canary.113

### Patch Changes

- 2b74f9c: Advance unchanged public packages in lockstep with `@yolk-sdk/agent`, which now streams Claude thinking summaries and replays signed thinking. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [67ec15e]
- Updated dependencies [2b74f9c]
  - @yolk-sdk/agent@0.1.0-canary.113
  - @yolk-sdk/conformance@0.1.0-canary.113

## 0.1.0-canary.112

### Patch Changes

- Updated dependencies [c3da661]
- Updated dependencies [c3da661]
  - @yolk-sdk/agent@0.1.0-canary.112
  - @yolk-sdk/conformance@0.1.0-canary.112

## 0.1.0-canary.111

### Patch Changes

- a1e32bb: Advance unchanged public packages in lockstep with `@yolk-sdk/codemode`, whose description now tells the model to call known tools without searching again. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [a1e32bb]
  - @yolk-sdk/agent@0.1.0-canary.111
  - @yolk-sdk/conformance@0.1.0-canary.111

## 0.1.0-canary.110

### Patch Changes

- 47e7fb3: Advance unchanged public packages in lockstep with `@yolk-sdk/codemode`, whose `searchTools` hits now include each tool's call signature. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [47e7fb3]
  - @yolk-sdk/agent@0.1.0-canary.110
  - @yolk-sdk/conformance@0.1.0-canary.110

## 0.1.0-canary.109

### Patch Changes

- 8bb8c83: Advance unchanged public packages in lockstep with the `@yolk-sdk/codemode` fix that makes every stageable tool searchable and describable from code mode scripts, including model-callable and deferred ones. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [8bb8c83]
  - @yolk-sdk/agent@0.1.0-canary.109
  - @yolk-sdk/conformance@0.1.0-canary.109

## 0.1.0-canary.108

### Minor Changes

- 013b918: Add deferred tool loading (ADR 0007). `ToolDef.loading: 'deferred'` keeps a model-callable tool out of provider requests until the package `tool_search` tool (added by `resolveTools` when deferred tools resolve; opt out with `toolSearch: false`) activates it; the loop then declares it from the next request on (`declaredToolDefs`). Activation is derived from `tool_search` results in the transcript, never stored, so every step and redelivery declares the same tools. Approval-gated tools may be deferred and keep their approval. `rankToolSearchDocuments` (BM25) is shared by `tool_search` and code mode `searchTools`; code mode treats deferred tools like `search` tools. Activation counts only results answering a `tool_search` call of the assistant message they follow, so reused call ids never activate tools. `ToolExposure` (the `makeTool`, connector, and MCP `exposure` options) gains `loading`, typed only for model-callable tools; `mcpToolToToolDef` passes it through. `resolveTools` rejects `loading` on raw `callableBy: 'codemode'` definitions (`invalid_tool_exposure`) and deferral of `tool_search`, `question`, `subagent`, input, interaction, plan-review, background, and nested-access tools (`deferred_unsupported_tool`). `tool_search` rejects unknown arguments like other tools. New exports: `ToolLoading`, `isDeferredTool`, `declaredToolDefs`, `activatedToolNames`, `ToolSearchActivation`, `toolSearchToolName` (protocol); `makeToolSearchTool`, `rankToolSearchDocuments`, `toolSearchTokens`, `defaultToolSearchLimit`, `maxToolSearchLimit` (tools).

### Patch Changes

- Updated dependencies [013b918]
- Updated dependencies [013b918]
- Updated dependencies [3e34c1b]
- Updated dependencies [013b918]
- Updated dependencies [013b918]
  - @yolk-sdk/conformance@0.1.0-canary.108
  - @yolk-sdk/agent@0.1.0-canary.108

## 0.1.0-canary.107

### Minor Changes

- d0ed3bc: Expand `@yolk-sdk/connectors/fortnox` from 14 to 91 actions (42 `read`, 31 `write`, 18 `destructive`) covering nine more Fortnox scopes, each with an opt-in slot kept off `FortnoxCombinedOAuthCredentialSlot`: articles (`article`), price lists and prices (`price`), cost centers (`costcenter`), invoice and supplier-invoice payments including bookkeeping (`payment`), offers including convert to order/invoice, cancel, email, and mark sent (`offer`), print templates (`print`), inbox folders and deletion (`inbox`), company settings, locked period, predefined accounts, labels, modes of payment, terms of payment and delivery, ways of delivery, and units (`settings`), and the token's user profile (`profile`). Deletes, payment bookkeeping, and offer lifecycle actions are `destructive` because the Fortnox API cannot undo them; new write inputs reject unknown keys. New host-only helpers: `downloadFortnoxOfferPreview`, `downloadFortnoxInboxFile`, and `uploadFortnoxInboxFile` (one multipart POST through `ConnectorBinaryWriteHttpClient`, capped at `fortnoxInboxUploadMaxBytes`). Customer-invoice send, book, cancel, and credit stay absent; Company Logo and the sales API are not modeled (no documented endpoints). Endpoints follow Fortnox's API reference and archived resource pages and are not yet observed live; the Fortnox emulator serves their reads with unverified synthetic shapes and none of their writes.

### Patch Changes

- Updated dependencies [d3c2f98]
- Updated dependencies [8972e3c]
  - @yolk-sdk/conformance@0.1.0-canary.107
  - @yolk-sdk/agent@0.1.0-canary.107

## 0.1.0-canary.106

### Patch Changes

- Updated dependencies [1cc86e7]
  - @yolk-sdk/agent@0.1.0-canary.106
  - @yolk-sdk/conformance@0.1.0-canary.106

## 0.1.0-canary.105

### Minor Changes

- 678630a: `gmail.draft_compose`, `gmail.draft_update`, and `gmail.draft_reply` take optional `attachments`: an array of `{ filename, mimeType, contentBase64 }` (new exports `GmailDraftAttachment`, `GmailDraftAttachments`, `GmailDraftAttachmentFilename`, `GmailDraftAttachmentMimeType`, `GmailDraftAttachmentBase64`), matching the `filename`/`mimeType` `gmail.list_attachments` reports and the standard-base64 `contentBase64` `gmail.get_attachment` returns. At most 10 attachments (`gmailDraftAttachmentsMaxItems`) and 25 MiB decoded in total (`gmailDraftAttachmentsMaxBytes`); filenames without control characters, path separators, bidirectional controls, line separators, or lone surrogates, and not only dots; parameterless `type/subtype` media types other than `multipart/*` and `message/*`; canonical padded base64. With attachments the draft body is 7-bit `multipart/mixed` (the unchanged body first, then base64 attachment parts; non-ASCII or long names use RFC 2047 `name` and RFC 2231 `filename*`) written with one never-retried simple multipart media upload to `upload/gmail/v1/users/me/drafts?uploadType=multipart` (`PUT .../drafts/{id}?uploadType=multipart` for updates); headers, send-as checks, and reply derivation are unchanged. Host HTTP adapters must forward the `multipart/related` body exactly as UTF-8 and accept outgoing bodies up to about 35 MiB; header text left unencoded (such as a non-ASCII address) is uploaded as UTF-8. Decoded MIME over 35 MiB (`gmailDraftMessageMaxBytes`) fails with `validation_failed` and `underlying: { outcome: 'rejected', retryable: false, reason: 'too_large' }`: before credentials or any request for compose and update; a reply checks its body MIME before any request and the whole message after reading the original, before writing. Drafts without attachments (absent or empty) are written exactly as before through the JSON endpoint. `gmail.draft_update` replaces the whole message, so attachments not sent again are removed.

### Patch Changes

- Updated dependencies [c1b73d3]
  - @yolk-sdk/agent@0.1.0-canary.105
  - @yolk-sdk/conformance@0.1.0-canary.105

## 0.1.0-canary.104

### Patch Changes

- 31b7e48: Advance unchanged public packages in lockstep with tool change previews in `@yolk-sdk/agent` (one before → after preview for approval-gated calls, shown on direct approvals and staged plan reviews). These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [31b7e48]
- Updated dependencies [d5d557e]
  - @yolk-sdk/conformance@0.1.0-canary.104
  - @yolk-sdk/agent@0.1.0-canary.104

## 0.1.0-canary.103

### Patch Changes

- 1d51430: Advance unchanged public packages in lockstep with staged tool plans in `@yolk-sdk/agent` and `@yolk-sdk/codemode` (code mode scripts stage approval-gated tool calls that a person reviews once before they are applied). These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [1d51430]
- Updated dependencies [e4ca456]
  - @yolk-sdk/conformance@0.1.0-canary.103
  - @yolk-sdk/agent@0.1.0-canary.103

## 0.1.0-canary.102

### Patch Changes

- fc0c93c: Stop Gmail web from hard-wrapping drafts at about 70 columns when a person opens one and clicks Send. `gmail.draft_compose`, `gmail.draft_update`, and `gmail.draft_reply` used to write a single unencoded `text/plain` part, which Gmail web opens in its plain-text composer. A plain-text body is now sent as 7-bit `multipart/alternative` with `MIME-Version: 1.0`: a text/plain part with the body (line breaks as CRLF) and a text/html part derived from it (HTML-escaped, `<br>` per line break, runs of spaces kept, `http(s)` URLs linked to themselves, inside one `<div dir="ltr">`), both `charset=UTF-8` quoted-printable with lines of at most 76 characters, under the constant boundary `=_yolk-draft-alternative`. Recipients see the HTML with paragraphs unwrapped; on send, Gmail web still regenerates the text/plain alternative and wraps it at about 76 columns. The three actions take an optional `contentType: 'text' | 'html'` (`text` when omitted, as on the Outlook draft actions; new export `GmailDraftContentType`); `html` sends the body as one quoted-printable text/html part. Their descriptions now tell the model to write each paragraph as one line. `gmail.get_thread` no longer applies a part's `Content-Transfer-Encoding` to `body.data` again (Gmail answers it already transfer-decoded), which corrupted quoted-printable text holding `=XX` (such as `?date=2026`) and dropped base64-encoded bodies. `gmail.send_message` is unchanged. The synthetic draft conformance fixture and `@yolk-sdk/emulators/google` follow the new draft MIME (the draft payload is `multipart/alternative`, its metadata `body.size` 0); the emulator answers only the recorded text drafts, so `contentType: 'html'` drafts are not emulated.
- Updated dependencies [b3584f5]
  - @yolk-sdk/agent@0.1.0-canary.102
  - @yolk-sdk/conformance@0.1.0-canary.102

## 0.1.0-canary.101

### Patch Changes

- 0a0067e: Add `gmail.list_threads` (`gmailListThreadsAction`): `GET /users/me/threads` with the `gmail.list` filters (`GmailListThreadsInput`: `query`, `labelId`, `maxResults`, `pageToken`, `isRead`, `isFlagged`), returning decoded `GmailListThreadsOutput` `{ threads?: [{ id, snippet?, historyId? }], nextPageToken?, resultSizeEstimate? }` through the `gmail.readonly` slot; failures map like the other Gmail reads (`gmail_list_threads_failed`). `gmail.get_message` and `gmail.get_thread` accept optional `metadataHeaders` (`GmailMetadataHeaders`: 1 to 50 `GmailMetadataHeaderName` values), sent as repeated `metadataHeaders` query parameters and valid only with `format: 'metadata'` (other combinations fail decoding, and `make` throws); with a selection `gmail.get_thread` keeps exactly the selected headers instead of its default allowlist. Omitted, requests and outputs are unchanged. New Google conformance cases `google.gmail.list-threads-page-token` and `google.gmail.metadata-headers` with synthetic fixtures; the Google emulator serves the thread listing (`impliedThreads` seed entities, `gmailThreadPageRepeats` drill) and `metadataHeaders` selections on message and metadata thread reads (`metadataHeadersIgnored` drill), and the attachment message gains a `From` header and a recorded metadata rendering.
- Updated dependencies [6afe855]
  - @yolk-sdk/agent@0.1.0-canary.101
  - @yolk-sdk/conformance@0.1.0-canary.101

## 0.1.0-canary.100

### Patch Changes

- 6af6e4c: Add optional `sendUpdates` (`GoogleCalendarSendUpdates`: `all`, `externalOnly`, `none`) to Google Calendar `create_event`, `update_event`, and `delete_event`, sent as Google's `sendUpdates` query parameter so guests can be emailed invitations, updates, and cancellations. `GoogleCalendarDeleteEventInput` builds a typed delete with `sendUpdates`; existing `GoogleCalendarEventIdInput` delete inputs keep working. Action descriptions now state that omitted `sendUpdates` normally sends no email and that `update_event` attendees replace the whole guest list.
- Updated dependencies [36620a8]
  - @yolk-sdk/agent@0.1.0-canary.100
  - @yolk-sdk/conformance@0.1.0-canary.100

## 0.1.0-canary.99

### Patch Changes

- ee80a4a: Advance unchanged public packages in lockstep with the durable tool-call ledger in `@yolk-sdk/agent` and `@yolk-sdk/codemode`, the at-least-once tool step guidance in `@yolk-sdk/vercel-workflows`, and the README updates in `@yolk-sdk/extractors`. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [ee80a4a]
- Updated dependencies [c248eb0]
  - @yolk-sdk/conformance@0.1.0-canary.99
  - @yolk-sdk/agent@0.1.0-canary.99

## 0.1.0-canary.98

### Patch Changes

- def9f9c: Advance unchanged public packages in lockstep with the new `@yolk-sdk/extractors` package. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [def9f9c]
  - @yolk-sdk/agent@0.1.0-canary.98
  - @yolk-sdk/conformance@0.1.0-canary.98

## 0.1.0-canary.97

### Minor Changes

- 6567cc9: Add the experimental `@yolk-sdk/connectors/afloat/conformance` subpath: the Afloat target, seeds, and fixtures for the generic `@yolk-sdk/mcp/conformance` cases. It holds no case code and never imports `@yolk-sdk/mcp` (a devDependency for its tests only). `makeAfloatMcpConformanceTarget()` runs the real `afloat.mcp_auth` action over the host's `CredentialResolver` and answers the target value: `https://useafloat.com/mcp`, the modern `2026-07-28` era, `Authorization: Bearer <afloat_ key>`, and the public reserved invalid key `afloat_yolkconformanceinvalid0000` for the auth case. `afloatMcpConformanceLiveSeeds` name a published nine-tool subset of the provider's catalog (`afloatMcpConformanceTools`, in the provider's listing order: two invoice reads (`list-invoices`, `get-invoice`), five download-grant tools, and two receipt-upload tools, with the source's names, titles, schemas, and annotations; the descriptions and server instructions are rewritten generically) and the two tools that write, and no read tool; `afloatMcpConformanceFixtureSeeds` add a synthetic `list-invoices` call and invalid arguments. The eight fixtures (`afloatMcpConformanceFixtures`; every case but `mcp.legacy.session`, which does not apply to a modern server) are derived from the provider's source, not a live recording: the pinned official MCP server SDK run in-process with the provider's handler options over synthetic data, `evidence: 'unverified'`. The shared fixture credential scan and the runner's report sanitizer now also flag Afloat-shaped keys (`afloat_` followed by 16 or more letters and digits), as does the R2 emulator's copied token list. `@yolk-sdk/emulators/mcp` gains a third profile, `afloat`, on `https://useafloat.com/mcp`, answering the Afloat fixtures (copied as data in `mcpEmulatorAfloatFixtures`, with a drift test, including its two derived `tools/call` answers) with every existing guarantee (fail-closed constant refusals, the output guard, canonical recordings, three more unverified read rows); its credential rule recognises a bearer there only as `afloat_<remainder>` whose remainder is a recognisable bearer, and guards the remainder. New exports: `mcpEmulatorAfloatOrigin`, `mcpEmulatorAfloatPath`, `mcpEmulatorAfloatKeyPrefix`, `mcpEmulatorAfloatReservedInvalidCredential`, and `mcpEmulatorAfloatFixtures`. No case is observed live yet.
- bdb29d0: Connector agent tools return JSON that matches their declared output. `makeConnectorToolRegistration` now Effect-encodes a successful action value with `Schema.toCodecJson(action.outputSchema)` before building the text content and `structuredContent`, so both match `ToolDef.outputSchema`: a `Chunk` becomes an array (instead of `{"_id":"Chunk","values":[...]}`), a `DateTime` an ISO string, and class instances plain objects. Fields not declared in `outputSchema` are not returned (Effect `toCodecJson` encoding drops undeclared keys and requires JSON values for `Schema.Unknown`). A value that does not encode fails the call with an `execution` `ToolError` with a value-free message. Provider failures keep their text, and their `structuredContent` is the JSON-encoded `ProviderFailure`; a non-JSON `underlying` (for example a wrapped error) is dropped. Unknown actions keep returning the value as is.

  `makeConnectorToolModule` passes the connector's `description` as the `ToolModule.description` (shown by code mode under the namespace and indexed for tool search); the new `description` option overrides it.

- b5c2b69: Upgrade the coordinated Effect runtime and platform dependencies to the stable Effect 4.0.0 release. Hosts must use the matching Effect version.

  Effect 4.0.0 removes the `effect/unstable/*` entrypoints: import from `effect/http`, `effect/socket`, `effect/sql`, `effect/process` and the other `effect/<area>` paths, and take `Arbitrary` from `effect`. The former `effect/Encoding` module is split into `effect/encoding/*` (for example `Base64.encode` from `effect/encoding/Base64`).

  Effect 4.0.0 exports `Schema.isPattern` to JSON Schema only when the regex flags are `u` (optionally with `d`, `g` or `y`; not `v`, and not `u` with `i`, `m` or `s`). Yolk's connector, emulator and conformance patterns now use `u`, so connector tool parameters keep their model-visible `pattern` hints with unchanged runtime validation; the Fortnox identifier pattern is advertised as its equivalent BMP-only character class. Add `u` to `Schema.isPattern` regexes in host tool parameter schemas to keep their patterns. String `Schema.isMinLength(n)` and the `Schema.isBetweenLength` minimum (n ≥ 2) are now advertised as `minLength: ceil(n / 2)`. See the migration guide.

- 4f24fe8: Accept tool arguments exactly as advertised: `null` for optional fields is accepted, and unknown keys are rejected. `ToolDef.parameters` describes the schema's canonical JSON codec, which advertises every `Schema.optional(X)` field as `X | null` and every object as closed (`additionalProperties: false`), but `makeTool` decoded calls with the type-side schema: it rejected the advertised `null`, so models (especially strict-mode providers) failed validation on unused optional fields, and it silently stripped unknown keys.

  `makeTool` (`validate` and `execute`, so background calls too), `makeInputTool`/`makeInteractionTool` call parameters, and the loop-owned `question` decode now use `Schema.toCodecJson(parameters)`. `null` on `Schema.optional(X)` decodes as omitted and `Schema.withDecodingDefault` still applies; `Schema.optional(Schema.NullOr(X))` keeps `null`; required non-nullable fields still reject it with a model-visible validation error. Non-finite numbers, which the JSON codec decodes from `"NaN"`/`"Infinity"`/`"-Infinity"`, remain validation errors. `undefined`-valued keys from in-process callers count as absent. Advertised schemas are unchanged.

  Breaking (0.x minor): unknown keys at any depth are now model-visible validation errors (`onExcessProperty: 'error'`) instead of being silently stripped, so a model never believes it set a field (a filter, a start time) that was ignored. This also selects the union member that declares every sent key and keeps closed-input declarations closed through the JSON codec. Callers or fixtures that sent extra keys now get a validation error. Argument errors (the default `makeTool` message, interaction/input/`question` errors, and Yolk's own tool overrides) report every issue at once and name each unknown key with the allowed keys at that path; the new `withToolArgumentsErrorHint` export lets custom `invalidParamsMessage` callbacks do the same.

  `resolveTools` also drops `null` where the advertised schema marks a property optional without admitting `null` (`Schema.optionalKey(X)`, the subagent `model`/`reasoning_effort`, raw MCP schemas) before any registration validates, executes, or forwards the call. The new `omitNullOptionalToolArguments` export on `@yolk-sdk/agent/tools` exposes that step for hosts that dispatch registrations themselves. User-submitted input/interaction responses keep strict decoding.

  Connector agent tools (`makeConnectorToolModule`) follow the same policy: unknown keys are rejected instead of stripped. For example, `outlook.list_messages` rejects the search-only `query`, and Fortnox invoice update tools reject provider-managed fields such as `Booked` or `Sent`. `execute` and `executeTyped` are unchanged.

  The knowledge (`knowledge_lookup`, `knowledge_manage`) and sandbox agent tools follow the same policy: unknown keys are rejected with a hint instead of being stripped.

### Patch Changes

- Updated dependencies [6567cc9]
- Updated dependencies [b5c2b69]
- Updated dependencies [4f24fe8]
  - @yolk-sdk/conformance@0.1.0-canary.97
  - @yolk-sdk/agent@0.1.0-canary.97

## 0.1.0-canary.96

### Patch Changes

- 367aceb: Add the code mode tool contract (ADR 0002, step 1) without adding code mode itself.

  - Output schemas: `makeTool({ output })` lowers an Effect Schema into declaration-only
    `ToolDef.outputSchema` the same way as `parameters`. Connector tool registrations pass the action
    `outputSchema` through, and `mcpToolToToolDef` passes a plain-object MCP `outputSchema` through.
    Output schemas are never sent to providers and never validate results.
  - Exposure: `ToolDef.callableBy` (`all` default, `model`, `codemode`) and, for `codemode` only,
    `discovery` (`listed` default, `search`), typed on `makeTool` options as the `ToolExposure`
    union. Protocol helpers `isCodeModeCallable`, `isCodeModeFailClosed`, `providerToolDefs`,
    `isProviderToolDef`, and `toolDiscovery` implement the rules. Approval, input, interaction,
    activated background, `question`, and `subagent` tools never run from code mode; `resolveTools`
    fails `codemode_unsupported_tool` when they are marked `codemode` and `invalid_tool_exposure` for
    `discovery` without `codemode`, and warns when codemode-only tools have no nested-access tool.
  - Exposure for generated tools: `makeConnectorToolRegistration` and `makeConnectorToolModule`
    accept `exposure`, a `ToolExposure` value or a resolver `(actionId, action) => ToolExposure`
    (`ConnectorToolExposureResolver`; `action` is the declared `id`/`description`/`access`, or
    `undefined` for an undeclared action id). `mcpToolToToolDef` and the MCP listing functions
    (`McpClientOptions.exposure`) accept the same option as `McpToolExposureResolver`, a value or
    `(tool, serverName) => ToolExposure`. Without it neither adapter sets `callableBy`/`discovery`;
    the fail-closed rules above still apply at resolution.
  - Codemode-only tools never reach providers: `run`, `runModelTurn`, capability checks, and the
    OpenAI Realtime session builders omit them. Provider-issued calls to them fail closed as unknown
    tools (`prepareToolBatch` synthetic error result, `ResolvedToolSet.execute` `not_found`, voice
    denial) without dispatch.
  - Nested tool access: registrations with `nestedToolAccess: true` receive a `nested`
    `NestedToolExecutor` scoped to the same resolution and host context. Its `tools` list the
    code-mode-callable tools (excluding nested-access registrations) with their module ids; its
    `execute` runs through the resolved execute path and returns model-visible error results for
    unknown, disabled, or non-callable tools and tool failures. Nested call ids follow
    `<parentToolCallId>/<seq>`. Decorators outside `ResolvedToolSet.execute` (for example a wrapped
    `ToolExecutor`) do not see nested calls.
  - Module descriptions: `ToolModule` accepts an optional `description`, carried on `NestedTool` as
    `moduleDescription` for code mode listing and search.
  - Nested-call record: optional `ToolResult.nestedCalls` (`NestedToolCalls`) and summed
    `ToolResult.usage`, built with `recordNestedToolCall` / `nestedToolCallResultFields` within
    exported bounds (256 calls, 8 KiB arguments per call, 32 KiB in total, 500-character errors).
    They round-trip as plain JSON and are dropped by `toolResultMessageFromResult`, so transcripts
    and providers never see them.

- 9ae886c: The Microsoft and Notion conformance cases now classify a failed create of their own item with the shared write classification: an HTTP 408 is ambiguous (the item may exist, so the failure carries the manual-recovery advice), like a transport or decoding failure, no status, or a 5xx; any other 4xx stays a definitive rejection.
- d68d42d: Add the experimental `@yolk-sdk/connectors/dropbox/conformance` and `@yolk-sdk/connectors/notion/conformance` subpaths. Dropbox: eight cases (list folder and search cursor paging, case-insensitive path lookups with `path_lower`, the HTTP 409 `path/not_found` error envelope, folder create conflicts, delete then not-found, single-item copy/move metadata, and the upload rev precondition) with `DropboxConformanceConfig` seeds. Write cases work only inside an invocation-unique `yolk-conformance-<runId>-*` folder (the live runner generates a fresh run id each time): a definitive create rejection deletes nothing, an ambiguous create is reported with the exact path to check by hand, successful creates are cleaned up by id and verified, and a create answering a path outside the case folder is never deleted. Run ids must start with `run-` so leftover detection covers every run. Add `ConformanceCleanupReporter` to `@yolk-sdk/connectors/conformance`: write cases hand it a cleanup failure or unknown-outcome create raised while being interrupted, which the interruption could otherwise hide. The live runners turn the first SIGINT/SIGTERM into an interruption that attempts the cleanup (ignoring duplicate signals from one keypress), print such problems as WARN lines, and warn read-only about leftovers before the run and after an interruption (`findDropboxConformanceLeftovers`, `findNotionConformanceLeftovers`). Notion: eight cases (search, block children, and page property cursor paging including the second percent-encoding of property ids, the pinned `Notion-Version`, the error envelope, title rich text, the 2025-09-03 database/data source split, and archiving a page) with `NotionConformanceConfig` seed ids and a self-cleaning write case. Both ship synthetic replay fixtures; no case is observed live yet.
- a4ba6db: Add `PortFixture` to the experimental `@yolk-sdk/conformance/fixture` subpath: one recorded call through a host port that is not HTTP (`id`, `port`, `method`, a credential-free JSON `request`, exactly one of `response` or `failure`, optional `observed`), with `decodePortFixture`, `redactPortPayload`, `scanPortFixtureForSecrets`, and `conformanceFixtureEvidence`. The runner's `fixtures` option accepts port fixtures next to `WireFixture`s; `WireFixture` and HTTP replay are unchanged. Add the experimental `@yolk-sdk/connectors/email/conformance` subpath: ten port-level cases for the generic `EmailClient` (required headers without marking read, filtered listing without fallback, `\Drafts` discovery, `set_read`/`set_flag`, trash and untrash to INBOX, destination ids after a move with the stale source id answering the documented `message_not_found` failure code, POP3 rejections of every mutation action, Sent-copy statuses including the legacy synthesis, and SMTP acceptance that is not delivery), `EmailConformanceConfig` seeds, synthetic port fixtures, `makeEmailReplayBackend`, and `emailClientLayerFromBackend`, a testing-only bridge from a plain-JSON backend to `EmailClient`. Add the experimental `@yolk-sdk/emulators/email` subpath: `makeEmailEmulator`, a fixture-driven in-memory fake `EmailClient` backend (no socket, TLS, MIME, or mail library) with a mailbox seed, ledger, faults (applied only to calls a state-consistent fixture would answer), reset, coverage, and an unverified route manifest; anything the fixtures do not cover fails closed, and the only request-shape latitude is ignoring credentials and `connection.host`. Yolk still never speaks IMAP or SMTP; live verification needs a host `EmailClient` implementation.
- c40cc6f: Add the experimental, Node-only `@yolk-sdk/emulators/github` subpath: `makeGithubEmulator`, a stateful emulator on the pinned `@emulators/core` custom runtime (loaded lazily) that follows the fixture-only rule. It serves exactly the GitHub REST routes the seven GitHub conformance cases send, on the recorded origin `https://api.github.com`: the label listing with the paging fixture's `Link` header (minted in its exact form; a listing that fits one page carries none), issue read (the recorded 404 for a number the repository has not reached), the issue search the validation fixture refuses (the recorded 422), file contents (base64 folded every 60 characters), comment create, listing `since`, and delete (then the recorded 404), issue label add and remove (the recorded 404 for a label not on the issue), and issue create, rename, and close as completed. It is seeded by default with the synthetic fixture entities, so the cases run unmodified; error bodies are the fixtures' byte for byte (`githubEmulatorErrorBodies`); created issue numbers and comment ids come from counters that only advance and start at the fixtures' created values. Anything the fixtures do not record answers a ledgered 400 not-emulated before anything is written or any fault is chosen, including the leftover lookup's open-issue listing (so `findGithubConformanceLeftovers` fails closed against it). It fails closed: a request is recognised only when its raw path is exactly an emulated route shape and any `Authorization` header is one recognisable bearer; every other request is ledgered and answered with constant text only. The bearer value is never stored, forwarded, ledgered, or echoed, and a path, query, or body that repeats it is refused. It adds status faults (400-599), clock-free error recovery, an `/_emulate/*` control plane, test-only drill knobs, and a route evidence manifest (`githubEmulatorRoutes`, all routes unverified; the six write routes are pending evidence until an owner-approved live run). The shared stateful wrapper gains an opt-in fail-closed mode (a bearer must match the RFC 6750 `b64token` syntax, start with a character that completes no escape, and hold a character outside the JSON-number alphabet `[0-9.eE+-]`, and a request that repeats it in its path, query, recorded headers, or body, found through the fixpoint closure of total, lexical percent-decoding and JSON-unescaping (a closure that hits its work cap counts as a repeat), is ledgered with constant text only), raw path-parameter patterns matched in full, multi-segment `{name+}` parameters, and constant-reason shape checks (`exactBodyKeys`, `exactQuery`); Dropbox and Notion are unchanged.

  Fix: consistent synthetic GitHub fixtures. The `github.labels.add-remove` fixture's repository label listing (`per_page=100`) now answers the same five labels as the `github.labels.list-link-paging` fixture, so one repository state answers every GitHub fixture.

- abaa7fd: Add the experimental, Node-only `@yolk-sdk/emulators/todoist` and `@yolk-sdk/emulators/telegram` subpaths: `makeTodoistEmulator` and `makeTelegramEmulator`, stateful emulators on the pinned `@emulators/core` custom runtime (loaded lazily) that follow the fixture-only rule. Todoist serves the API v1 routes the Todoist conformance cases and their cleanup use (task listing with REST v1 cursor paging, task create/read/update/close, label listing, project create/read/delete with run-scoped `yolk-conformance-run-*` case projects; the leftover lookup's project listing has no fixture, so it answers 400 not-emulated and the lookup fails closed); Telegram serves `getChat`, `getFile`, the hosted file download, and `sendMessage` (recorded in its state, never delivered). Both are seeded by default with the synthetic fixture entities so the conformance cases run unmodified; anything the fixtures do not record answers a ledgered 400 not-emulated (nothing is synthesised: seeded Todoist projects are never answered, and only items created through the recorded create flow are written), the request and state are checked before any fault is chosen (a refused request never uses a fault), and the documented request-shape latitude is the only accepted deviation. Created Todoist ids use a reserved `6XEmu` prefix that seeds may not use. Both fail closed: a request is recognised only when its raw path is exactly an emulated route shape (and, for Todoist, any `Authorization` header is one recognisable bearer), and every other request is ledgered and answered with constant text only (`/<unrecognised>`, no query or body, a constant reason). The Telegram bot token travels in the URL path: it is required but never stored, forwarded, ledgered, or echoed (for a recognised request it is taken from its exact path segment, the token and its secret part are scrubbed from the ledger and every refusal, and a query, path, or body that repeats them, JSON-escaped strings and normalised numbers included, is refused); the Todoist bearer value is guarded the same way. Both add status faults (400-599), a credential-free ledger, clock-free error recovery, an `/_emulate/*` control plane, test-only drill knobs, and route evidence manifests (`todoistEmulatorRoutes`, `telegramEmulatorRoutes`) linked to the conformance case ids (all routes unverified).

  Fix: consistent synthetic Todoist fixtures. The `todoist.labels.task-labels-are-names` fixture now answers the labeled task in the work project (`6XSyntheticWork0`), since the paging fixture's listing of the paging project never includes it.

- 9ca449c: Add experimental connector conformance subpaths. `@yolk-sdk/connectors/conformance` bridges an Effect `HttpClient` to `ConnectorHttpClient` and `ConnectorBinaryHttpClient` and adds `staticCredentialResolverLayer`, for conformance and tests only (no streamed byte limits, redirect, or DNS policy; not a production adapter). `@yolk-sdk/connectors/fortnox/conformance` adds seven Fortnox conformance cases (invoice list decoding, preview PDF, payment filters excluding unbooked invoices, sticky row discounts, empty strings not clearing customer fields, rejected-write `ErrorInformation`, and a manual-only invoice email send) with `FortnoxConformanceConfig` seed identities, exact restore-and-verify for the row and customer mutation cases, an absence check before the rejection case writes, a recipient check before the email case sends, and synthetic replay fixtures. `@yolk-sdk/connectors` now depends on `@yolk-sdk/conformance`, which only its conformance subpaths import.
- f3660d5: Report Fortnox and Microsoft conformance cleanup problems raised during an interruption through `ConformanceCleanupReporter`, as the Dropbox, Notion, Todoist, and Telegram cases already do. Failed restores in the Fortnox row/customer mutation cases, and failed removals, id-less creates, and ambiguous (`createOutcome: 'unknown'`) creates in the Microsoft write cases, now hand their message to the reporter when the case fiber is interrupted or an interruption is pending, then fail exactly as before; a Microsoft ambiguous create is reported with its case id in front. Uninterrupted failures, definitive create rejections, the Fortnox rejection case, and the Fortnox email send are not reported.
- 575a282: Add the experimental `@yolk-sdk/connectors/github/conformance` and `@yolk-sdk/connectors/r2-storage/conformance` subpaths. GitHub: seven cases (label list paging through `Link` `rel="next"`, the not-found and validation error envelopes the connector maps, base64 file contents decoding to exactly `size` UTF-8 bytes, a comment created and deleted by id, a label added to and removed from a seeded work issue (both write-reversible; their notification and timeline residue is documented, and the work issue must be a practice issue nobody else watches), and the issue create/get/update/close lifecycle) with `GithubConformanceConfig` seeds. Every write names an invocation-unique run id or touches only the seeded work issue and label; the create, its decoding, and its registration are masked together; a definitive rejection undoes nothing; an ambiguous write is reported with the exact item to check by hand; an answer outside the run namespace is never adopted; cleanups undo by id and verify. The issue lifecycle case is write-irreversible (GitHub issues cannot be deleted through the REST API, so the closed issue stays) and runs only when requested by its exact id. `findGithubConformanceLeftovers` lists leftovers read-only. R2: six port-level cases over the host `R2Presigner` and `R2ObjectClient` (the presigned PUT URL for the bucket and key with SigV4 parameters, a credential for the access key id the connector passed, an expiry within the SigV4 limit, and the signed content type; `maxBytes` and `expectedEtag` on get; a missing key; an absent-only create; an `If-Match` update) with `R2ConformanceConfig` seeds, synthetic `PortFixture`s, and a plain-JSON bridge (`r2PortsLayerFromBackend`, `makeR2ReplayBackend`) that never hands the credentials to a backend. Both R2 write cases are write-irreversible (the connector cannot delete R2 objects). Presigned URLs in fixtures carry only synthetic credential placeholders: next to the shared `scanPortFixtureForSecrets`, the fail-closed `findR2PortFixtureSecrets` blanks out only the canonical placeholder occurrences (a raw `X-Amz-Signature` or `X-Amz-Credential` name with exactly the written placeholder value) and refuses any `X-Amz-Signature`, `X-Amz-Credential`, or `X-Amz-Security-Token` name left in the text or in any variant reachable with up to three percent-decoding and three escape-decoding rounds (JSON, `\x`, and numeric HTML escapes) in any order, encoded or escaped names and prose included, and `scrubR2PortFixture` rewrites them (not escaped URLs). No case is observed live yet.
- 8a54702: Fix `gmail.draft_delete`: Gmail answers a draft delete with HTTP 204 and an empty body, which the action used to JSON-decode, so every successful delete failed with `validation_failed` ("Invalid JSON response"). It now treats any 2xx as success without reading the body and returns `{ id, deleted: true }`, like `gmail.delete_label`; non-2xx answers still map to provider failures. The other Google actions whose endpoints answer an empty body (`gmail.delete_label`, `gmail.delete_permanently`, `calendar.delete_event`, `drive.delete_file`) already never decode it.
- 8a54702: Add the experimental `@yolk-sdk/connectors/google/conformance` subpath: thirteen Gmail, Calendar, and Drive conformance cases (`googleConformanceCases`) with `GoogleConformanceConfig` seeds and synthetic replay fixtures. Gmail: `gmail.list` paging through `nextPageToken` to the same messages as one large page, base64url attachment data of exactly `size` bytes, the 404 error envelope, a run label created, applied to a seeded work message, and deleted, a draft without recipients (proven the run's own before it is adopted) composed, updated, read back through `get_thread`, and deleted, and the work message trashed and untrashed with its labels restored by the cleanup (all write-reversible). Calendar: range listing and paging, an event without attendees (no invitation is ever sent) created, read, renamed, and deleted, and a deleted event reading gone (write-reversible). Drive: folder listing and paging, the `get_file` field selection, and a run folder trashed and then deleted permanently (write-reversible; nothing stays in Trash unless the cleanup fails). Every write names an invocation-unique run id or touches only the seeded work message; the create, its decoding, and its registration are masked together; a definitive rejection undoes nothing; an ambiguous write is reported with the exact item to check by hand (with the case id in front when reported during an interruption); an answer outside the run namespace is never adopted; cleanups undo by id and verify. The Gmail send is write-irreversible (Gmail cannot unsend), sends one message whose only recipient is the seeded practice address, and runs only when requested by its exact id; `practiceAddress` and `runId` are branded seed types (`GooglePracticeAddress`, `GoogleConformanceRunId`), and the cases decode every seed again before any request, so a list, display name, header injection, or control character is refused with a precondition and no request. `findGoogleConformanceLeftovers` lists leftovers read-only. No case is observed live yet.
- fdcdd49: Add the experimental `@yolk-sdk/connectors/linkedin-search/conformance` subpath: seven read cases for the LinkedIn search connector (Exa people results with every decoded field a string and never `null`, the `numResults` limit honoured after a control search with `numResults: 3` shows more than two matches, the Enrich Layer profile answered as a non-empty object, the email lookup answering an `email` or a queued `email_queue_count` with the connector never reporting `status: "unknown"`, an unknown Exa key and an unknown Enrich Layer key each answering a 4xx status, and a profile URL that names no profile answering a 4xx status rather than an empty 2xx profile) with `LinkedInSearchConformanceConfig` seeds, `linkedInSearchConformanceCredentials` for the two API key slots, and minimal synthetic replay fixtures (a word-level allowlist test checks their 2xx bodies, request queries, and seeds). Rate limiting is not a case (the connector maps a 429 like any other non-2xx answer and reads no `Retry-After`). No case is observed live yet.
- 9f5f80a: Add `connectorBinaryWriteHttpClientFromEffectHttpClientLayer` to the experimental `@yolk-sdk/connectors/conformance` bridges (POST/PUT bytes plus `uploadSession` ranges and cancellation to pre-authenticated session URLs, refusing credential headers there; conformance and tests only, no byte, redirect, or DNS policy) and include it in `connectorHttpClientsFromEffectHttpClientLayer`. The conformance bridges create no client span for upload-session requests or requests without an `authorization` header, since the span would record a URL that may carry the credential; a host `HttpClient.TracerDisabledWhen` still applies. Add the experimental `@yolk-sdk/connectors/microsoft/conformance` subpath: eleven Microsoft Graph conformance cases (calendar range listing, seven-digit timestamps, event create and cancel semantics, attachment ids and `contentId`, `nextLink` paging, immutable ids across moves, concurrent draft writes, OneDrive folder round trip, and copy monitors) with `MicrosoftConformanceConfig` seeds, self-cleaning write cases, and synthetic replay fixtures. The connector has no calendar actions; the calendar cases send raw Graph requests through the connector ports.
- 685efdb: Add the experimental `@yolk-sdk/connectors/todoist/conformance` and `@yolk-sdk/connectors/telegram/conformance` subpaths. Todoist: seven cases (filtered task list cursor paging, the HTTP 404 error body, task labels as label names, the create/get/update/close task lifecycle, `due_date` / `due_datetime` as the connector sends them answering a due on the requested day, project `parent_id`, and project delete then not-found) with `TodoistConformanceConfig` seed ids. Write cases work only inside an invocation-unique `yolk-conformance-<runId>-<case>` project under `workProjectId` (the live runner generates a fresh run id each time): a definitive create rejection deletes nothing, an ambiguous create is reported with the exact project or task to check by hand, successful creates are deleted by id and verified, and a project without the requested name or with a seeded project's id, or a task outside the case project, is never deleted. `findTodoistConformanceLeftovers` lists leftover `yolk-conformance-run-*` projects read-only. Telegram: four cases (`telegram.validate` as one `getChat`, errors as a 4xx status with `ok: false` rather than `200`, `getFile` for `downloadTelegramFile` (the seeded file must report a size), and `telegram.send_message`) with `TelegramConformanceConfig` seeds; the Telegram actions read only HTTP statuses (the host-only `downloadTelegramFile` decodes the `getFile` result), so claims about the `ok` field are observed at the ports. The send case is write-irreversible (a sent message cannot be deleted through the connector) and runs only when requested by its exact id; an ambiguous send, including a 2xx without `ok: true`, is reported with the text to look for in the chat. Both ship synthetic replay fixtures (Telegram URLs carry the synthetic `telegramConformanceReplayBotToken`); no case is observed live yet. The Dropbox, Todoist, and Telegram write cases share one create/send classifier, which now treats an HTTP 408 answer like a 5xx: an outcome to check by hand, never a definitive rejection.
- 92f016f: Add the experimental `@yolk-sdk/conformance` package: Effect-only wire fixtures (`./fixture`) with schema decode, staleness helpers, and a secret scan; an offline, fail-closed replay `HttpClient` with a request ledger and wire faults for status-on-attempt, mid-stream failure, truncation, and held chunks (`./replay`); and a recorder that wraps a host-provided `HttpClient` to capture exchanges losslessly (text or base64 bodies and per-chunk stream bytes with original boundaries) with allowlisted headers (`./record`). The package performs no network I/O itself.

  `@yolk-sdk/agent` subscription-usage fetchers for Claude, Codex, Grok, and OpenCode Go accept an optional `url` endpoint override (default unchanged); only point it at a trusted proxy or local emulator because the credential is sent there. The new `@yolk-sdk/agent/providers/vercel/conformance` subpath exports synthetic Vercel AI Gateway wire fixtures (plain text, DeepSeek-style reasoning, split tool-call deltas, and an error envelope) for replay tests. `@yolk-sdk/agent` now depends on `@yolk-sdk/conformance`, which only its conformance subpaths import.

  `@yolk-sdk/connectors` Fortnox archive and invoice-preview downloads now build their URL from the shared `fortnoxApiBaseUrl` instead of a duplicated literal; requests are unchanged.

- Updated dependencies [367aceb]
- Updated dependencies [367aceb]
- Updated dependencies [367aceb]
- Updated dependencies [0ce9c3e]
- Updated dependencies [575a282]
- Updated dependencies [a4ba6db]
- Updated dependencies [00904fd]
- Updated dependencies [425c172]
- Updated dependencies [9f7aba3]
- Updated dependencies [ccc64a3]
- Updated dependencies [6d3b497]
- Updated dependencies [9ff96b8]
- Updated dependencies [0c58a89]
- Updated dependencies [92f016f]
  - @yolk-sdk/agent@0.1.0-canary.96
  - @yolk-sdk/conformance@0.1.0-canary.96

## 0.1.0-canary.95

### Minor Changes

- 8d919b4: Send 7-bit `gmail.send_message` MIME as one simple multipart media upload to `upload/gmail/v1/users/me/messages/send?uploadType=multipart` (`multipart/related` JSON metadata with `threadId` only when provided, then the decoded `message/rfc822` MIME) so messages with attachments up to Gmail's 35 MiB cap are accepted. MIME containing bytes `>= 0x80` keeps the previous JSON `raw` request. Host HTTP adapters must preserve the `multipart/related` content type and forward the string body exactly (CRLF, no re-encoding); prefer quoted-printable or base64 transfer encodings for large messages. Every send is exactly one request, never resumable or retried; input/output schemas and rejected/unknown status classification are unchanged. Decoded MIME over 35 MiB (`gmailSendMessageMaxBytes`) now fails before credentials or network with `validation_failed` and `underlying: { outcome: 'rejected', retryable: false, reason: 'too_large' }`. `GmailRawMessage` now validates in linear time (same accepted strings and published JSON Schema pattern): the previous regex overflowed the stack on multi-megabyte messages.
- 8d919b4: Add host-only `addOutlookAttachment` on `@yolk-sdk/connectors/microsoft` (not a connector action) to attach one file to an existing Outlook draft with the Outlook write slot and mailbox guards; it returns `{ attachmentId?, name, size }` and never sends. Files under 3 MiB (`outlookAttachmentSingleRequestMaxBytes`) use one Graph `fileAttachment` POST; 3 MiB to 150 MiB (`outlookAttachmentUploadSessionMaxBytes`) use `createUploadSession` and sequential pre-authenticated `PUT` ranges of `outlookAttachmentUploadChunkBytes` with validated `nextExpectedRanges` and a final 201 `Location` attachment ID. Once a valid, allowlisted session URL is obtained, any later failure or interruption triggers best-effort, time-bounded session cancellation; unusable session URLs are never contacted. Larger files or budgets fail with `response_too_large`. Input and result types are exported as `OutlookAddAttachmentInput` and `OutlookAddAttachmentResult`. The helper requires `CredentialResolver | ConnectorHttpClient`: both authenticated Graph JSON POSTs go through the regular `ConnectorHttpClient`, so hosts without any binary write port can attach files under 3 MiB. That string HTTP adapter must allow success bodies of `maxMetadataBytes` plus the echoed base64 content and must not log, trace or persist these request/response bodies (file content and the token-bearing `uploadUrl`). Add the optional `ConnectorBinaryWriteHttpClient.uploadSession` method and `ConnectorBinaryUploadSessionRequest` type, used only for session ranges and cancellation; existing adapters still compile, and hosts without the method or the port fail session-sized uploads with `upload_session_required` before any request. Session URLs are allowlisted to `https://outlook.office.com/api/{v1.0,v2.0,gv1.0,beta}/.../AttachmentSessions(...)` and never appear in results or errors.

### Patch Changes

- Updated dependencies [8d919b4]
  - @yolk-sdk/agent@0.1.0-canary.95

## 0.1.0-canary.94

### Minor Changes

- 32b90b3: Align Fortnox customer writes with the Fortnox Customer resource. `FortnoxCreateCustomerInput` and `FortnoxUpdateCustomerInput` no longer accept `Country` (read-only, derived from `CountryCode`) or `Phone` (customers use `Phone1`/`Phone2`), and `fortnox.create_customer` / `fortnox.update_customer` reject unknown keys instead of stripping them, including through `executeTyped`. Those actions' `inputSchema` is now a closed wrapper rather than the Class; construct inputs with the exported `FortnoxCreateCustomerInput` / `FortnoxUpdateCustomerInput` classes. `FortnoxCustomer` and `FortnoxSupplier` responses still include both fields. Fortnox action descriptions now document partial customer updates, invoice row replacement and RowId matching, required pre-existing referenced records, and the observed exclusion of unbooked invoices from payment-status filters.

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.94

## 0.1.0-canary.93

### Patch Changes

- e744353: Accept Fortnox invoice amounts sent as numeric strings at the wire boundary. Invoice list rows send fields like `CurrencyRate` as strings while single-invoice reads send numbers, so `FortnoxInvoiceApi` now decodes numbers, trimmed numeric strings, null, or absence for `Total`, `Balance`, `TotalVAT`, `TotalToPay`, `Net`, `Gross`, and `CurrencyRate` (`""` means unset; other non-numeric strings still fail). `FortnoxSupplierInvoiceApi` additionally accepts finite JSON numbers for `Total`, `Balance`, and `CurrencyRate` and records their string form. Public invoice types are unchanged. Also harden the invoice preview download: it sends no `Accept` header and verifies `%PDF-` magic bytes instead of requiring an `application/pdf` content type. `ConnectorFileTransferError` gains an optional HTTP `status` number set for every non-success status branch.
  - @yolk-sdk/agent@0.1.0-canary.93

## 0.1.0-canary.92

### Minor Changes

- 824206e: Add a GitHub connector at `@yolk-sdk/connectors/github`, scoped to one integration-configured `owner`/`repo` (the model never supplies either). It covers issues (search, list, get, create, update, lock/unlock, assignees, timeline), comments, labels, milestones, reactions, sub-issues, issue dependencies, org issue types and issue fields, pull requests (list, get, files, commits, checks, reviews, review comments, create, update, request reviewers, review, inline comment, merge with a required `expectedHeadSha`), and repository context (compare, releases, text file contents, code search). Every action declares `read`/`write`/`destructive` access, returns normalized outputs with truncation flags and `hasNextPage` pagination, and maps provider errors to stable `github_*` failure codes with rate-limit `retryAfterMs`. It sends GitHub REST API version `2026-03-10`. Host-only helpers: `createGithubAppInstallationToken` mints down-scopable installation tokens from an RS256 App JWT signed with WebCrypto (accepts PKCS#1 and PKCS#8 keys), and `uploadGithubAttachment` uploads images and videos through GitHub's undocumented user-attachments endpoint. That endpoint requires a user token and pushes bytes through the binary write port.

### Patch Changes

- Updated dependencies [7bc4f70]
  - @yolk-sdk/agent@0.1.0-canary.92

## 0.1.0-canary.91

### Patch Changes

- b9c5610: Add IMAP Sent-copy configuration to generic email submission. Sent saving is requested by default; `saveToSentItems: false` skips it. Legacy hosts receive synthesized `unsupported` or `skipped` status instead of an implied save. Confirmed SMTP acceptance is preserved when ancillary metadata is invalid. Hosts still own MIME rendering and Sent storage; storage failures must not trigger resubmission.

  Support tool-result images, readable text documents, and PDFs when `supportsPdfAttachments` is enabled in OpenAI-compatible Chat Completions. Those parts are lowered to origin-labeled supplementary user content after the complete tool-result block. Other native document formats and audio remain unsupported. Validate all content before resolving URL-backed PDFs, preserve canonical history, and continue rejecting unresolved references.

- 1478827: Accept JSON null on optional Fortnox response fields. Fortnox uses null for unset values, so strict optional schemas rejected successful company, customer, invoice, and supplier responses.
- 6a96606: Add Microsoft OneDrive same-drive move, asynchronous copy acceptance, and copy-status polling. Polling sends no credential to the monitor URL and requires host adapters to honor `redirect: 'manual'` and `credentials: 'omit'`. Monitor URLs are secrets. Microsoft failures now match `Retry-After` case-insensitively and ignore ambiguous, non-integer, or unsafe delay values.
- Updated dependencies [b9c5610]
  - @yolk-sdk/agent@0.1.0-canary.91

## 0.1.0-canary.90

### Patch Changes

- 76d6c5c: Add Fortnox customer and invoice write capabilities alongside the ten read actions. The new `fortnox.create_customer`, `fortnox.update_customer`, `fortnox.create_invoice`, and `fortnox.update_invoice` actions use `write` access metadata, typed schemas, JSON request envelopes, and resource-scoped OAuth hints. Sending, booking, cancellation, and payment actions remain absent so hosts can keep outbound invoice approval policy separate. Hosts retain HTTP execution, OAuth lifecycle, credentials, and policy; Fortnox OAuth scopes themselves still grant read and write access.
- Updated dependencies [6c7efcb]
  - @yolk-sdk/agent@0.1.0-canary.90

## 0.1.0-canary.89

### Patch Changes

- 2af6ed0: Accept the official untagged Dropbox `create_folder_v2` metadata response while retaining compatibility with tagged folder responses and strict tagged metadata validation for other Dropbox actions.
- Updated dependencies [4188847]
  - @yolk-sdk/agent@0.1.0-canary.89

## 0.1.0-canary.88

### Minor Changes

- 3bcbcd5: Add portable email read/flag discovery and filtered listing, explicit batch mailbox mutations, and UID-scoped permanent deletion contracts with additive host methods and validated per-message outcomes.

  Gmail reports read state from the `UNREAD` label and flag state from the `STARRED` label (absent when labels are omitted), with matching typed filters on search/list, an explicit `gmail.set_read`, and individually addressed batch mutations plus immediate permanent deletion behind opt-in full-mail consent. Outlook reports `isRead` with follow-up flag state as `isFlagged`, typed list filters composed into `$filter`, and Graph JSON-batched mutations plus `permanentDelete`, which enters Recoverable Items rather than erasing retained data. Providers keep their native organization models (Gmail labels, Outlook flags/folders/categories, IMAP flags/keywords/folders); batch reports return complete per-ID outcomes with exact counts and sanitized codes only, and every succeeded generic move-shaped result requires destination `folder`.

### Patch Changes

- Updated dependencies [879f27b]
  - @yolk-sdk/agent@0.1.0-canary.88

## 0.1.0-canary.87

### Patch Changes

- 1e4cc7d: Add reviewed-email provider primitives: `gmail.send_message` submits complete host-generated base64url MIME for new emails or properly threaded replies, `outlook.update_draft` edits recipients, subject, and full replacement body on an existing draft, and `outlook.reply` sends the complete reviewed reply in one Graph `POST .../reply` with no intermediate mutable draft.

  The new `outlook.update_draft` and `outlook.reply` actions reject malformed UTF-16 (lone surrogates) in message and mailbox identities at the schema boundary, before credential or network access, so path encoding can no longer throw outside the typed failure channel. Valid Unicode, including valid surrogate pairs, and slash-containing opaque Graph IDs still encode as complete path segments.

  Gmail sending declares destructive access and reports accepted submission, not delivery. It uses the existing Google credential binding with a least-privilege send-scope hint; when OAuth scope metadata carries an existing compose/modify/full-mail grant, the action selects and re-resolves through that operation slot, preserving strict host enforcement without requesting unnecessary consent. The combined scope set is unchanged. MIME construction, header safety, sender/account binding, content review, and authorization remain host-owned.

  Outlook draft editing declares write access, preserves existing mailbox permission selection and immutable-ID headers, and retains the existing draft identity for recovery. Omitted fields remain unchanged and empty recipient arrays clear them. Update followed by send is not atomic or compare-and-swap. Neither operation retries automatically; uncertain sends require reconciliation before another attempt.

  Outlook direct reply declares destructive access and reuses the existing send-slot mailbox permission selection, mailbox guard, and immutable-ID headers. A required nonempty `to` array, required `cc` and `bcc` arrays that may be empty, `subject`, and the complete `body` travel in the single send request with text defaulting only in the outbound representation; no `comment`, `from`, quoted history, or draft round-trip is involved. Only HTTP 202 Accepted reports `{ accepted: true }`, meaning submission rather than delivery, with no message ID or exactly-once claim. Recognized rejections and ambiguous outcomes carry `underlying: { outcome: 'rejected' | 'unknown', retryable: false }` without retry hints or provider bodies.

- Updated dependencies [30f73f0]
  - @yolk-sdk/agent@0.1.0-canary.87

## 0.1.0-canary.86

### Patch Changes

- c8d74d8: Advance unchanged public packages in lockstep with action-backed interactions in the agent and harness packages. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [275d402]
  - @yolk-sdk/agent@0.1.0-canary.86

## 0.1.0-canary.85

### Minor Changes

- 5ea3b88: Add Gmail label create/get/update/delete plus starring, `outlook.move_message` and flagging plus Outlook master-category list/get/create/update/delete and message category assignment with required internet headers on get, plus required RFC 5322 headers on generic IMAP/POP3 get (breaking for existing `EmailClient` hosts that omit `headers`, now runtime-validated), optional host-backed IMAP keyword label mutations (`email.modify_labels`), flagging (`email.set_flag`), generic IMAP message relocation (`email.move`), and a pure `List-Unsubscribe` parser with spam-report and unsubscribe recipes. Preserve existing email adapters and document provider-specific permissions, non-atomic Outlook merges, destination UID remapping, and POP3/SMTP limitations.

### Patch Changes

- Updated dependencies [979db9e]
  - @yolk-sdk/agent@0.1.0-canary.85

## 0.1.0-canary.84

### Patch Changes

- Advance unchanged public packages in lockstep with the agent's normalized reasoning parsing fix for OpenAI-compatible chat completions. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [a627921]
  - @yolk-sdk/agent@0.1.0-canary.84

## 0.1.0-canary.83

### Patch Changes

- Advance unchanged public packages in lockstep with the agent's Vercel AI Gateway DeepSeek thinking-parameter fix. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [245e0b0]
  - @yolk-sdk/agent@0.1.0-canary.83

## 0.1.0-canary.82

### Patch Changes

- 0561764: Advance unchanged public packages in lockstep with typed input interactions and Vercel AI Gateway streaming/reasoning options. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [16fa58c]
- Updated dependencies [79a074a]
  - @yolk-sdk/agent@0.1.0-canary.82

## 0.1.0-canary.81

### Patch Changes

- 0cb0ec8: Fix Microsoft Outlook mailbox scope selection, reply-draft history preservation, and attachment listing compatibility.

  - Delegated access to an explicit `mailbox` now selects ordinary `Mail.Read` / `Mail.ReadWrite` / `Mail.Send` slots when the mailbox case-insensitively equals the resolved `OAuthCredential.accountId` (still addressed at `/users/{mailbox}`); Bearer credentials, missing account identity, or any mismatch keep `Mail.*.Shared` slots, and application-mode guards are unchanged. Explicit-mailbox delegated actions resolve identity through the scope-free `microsoft.oauth` binding slot before the enforcing operation slot.
  - `outlook.create_reply_draft` no longer posts a replacement `message.body`. It creates the reply draft without a body so Graph generates the quoted history, then PATCHes the draft with the supplied reply prepended (inside the generated HTML body element for HTML, newline-joined for text). If saving or reading back the generated body fails after creation, it retains sanitized `underlying: { draftId, retryable: false, recovery: 'read_edit_existing_draft' }` when the id is known, including typed transport/decode errors. Post-create HTTP failures use `outlook_create_reply_draft_partial` with the HTTP status but no `retryAfterMs`; read/edit the existing draft, never retry creation or delete it.
  - `outlook.list_attachments` selects only base attachment properties (`contentId` is a `fileAttachment`-derived property and is no longer selected across the polymorphic collection) and tolerates explicit null `lastModifiedDateTime` values in list and single-attachment responses.

- Updated dependencies [9f85933]
  - @yolk-sdk/agent@0.1.0-canary.81

## 0.1.0-canary.80

### Patch Changes

- Updated dependencies [82c3cad]
- Updated dependencies [df007e7]
- Updated dependencies [b3acb64]
  - @yolk-sdk/agent@0.1.0-canary.80

## 0.1.0-canary.79

### Minor Changes

- 746648a: Introduce selected branded identities while preserving string wire representations. This is a breaking pre-1.0 TypeScript API migration for hosts constructing the affected inputs or implementing adapters.

  - Knowledge scope/document references use `KnowledgeScopeId` and `KnowledgeDocumentId` from `@yolk-sdk/knowledge/documents`, including store, chunking, ingestion, and search contracts. Decode external/persisted IDs with their schemas; construct trusted constants with `.make`.
  - Harness Inbox/Driver lifecycle contracts distinguish `DrainToken` and `ParkGeneration` from `@yolk-sdk/harness/inbox`. Forward live returned values. These brands deliberately accept arbitrary strings and do not replace freshness, instance, or run-ownership checks.
  - Sandbox `normalizeWorkspaceCwd` returns `NormalizedWorkspaceCwd`, exported from the root. Raw command cwd inputs remain strings; normalization preserves directory-name whitespace and proves lexical shape only, not filesystem confinement.
  - Fortnox file discovery uses canonical `FortnoxGivenNumber` in both input and metadata; nonnumeric metadata is rejected. Invoice previews require `FortnoxDocumentNumber` and share invoice-read validation plus URL encoding rather than archive-ID restrictions. Archive IDs remain strings.
  - `defineAction` returns additive `TypedConnectorAction` with `executeTyped`, accepting and validating decoded input without replaying wire transforms, and retaining output types. Existing dynamic `execute`/`invoke` paths remain compatible. Implementations still validate external output data.

  Brands do not establish authorization or ownership. No database schema migration or agent-protocol ID changes are required.

### Patch Changes

- 3c243ee: Align all public SDK packages for the Go Responses replay fix and the branded-identity TypeScript migration. MCP and Vercel Workflows have no direct API or runtime changes in this release; they advance with the fixed SDK package group.
- Updated dependencies [3c243ee]
- Updated dependencies [2ab26c7]
  - @yolk-sdk/agent@0.1.0-canary.79

## 0.1.0-canary.78

### Minor Changes

- 5ff44d6: Upgrade the coordinated Effect runtime and platform dependencies to 4.0.0-rc.115. Hosts must use the matching Effect version.

  Adopt rc.115 schema-order construction, including `_tag` first: JSON field values and optional presence remain unchanged, but serialized property order can change. Schema errors now use the rc.115 native Error/SchemaIssue representation. Preserve strict Calendar boundary validation, closed empty tool schemas, portable custom JSON Schema output, and explicit WebSocket close semantics.

  Contributor property tests use native Effect arbitraries and Vitest 5. See the migration guide for API replacements and JSON Schema definition-name changes.

- 5ff44d6: `ConnectorIntegration` and `CredentialBinding` `metadata` is now `PortableMetadata`. Decode and `make` return a **snapshot copy** (null-prototype objects, new dense arrays; DAG aliases share snapshot nodes; input identity is not kept; snapshots are not frozen).

  Admitted data: own enumerable data keys (including `__proto__` / `constructor`), unknown extension keys, JSON `null` values, booleans, strings, finite numbers, nested plain/`null`-prototype objects, and dense arrays. Omitted metadata is absent.

  Rejected at every depth (no silent Date/Map/class→`{}`): root `null`/arrays/primitives, inherited or class prototypes, `Date`, `Map`, functions, `undefined` values, nonfinite numbers, cycles, sparse arrays, hidden/symbol keys, and accessor payload fields (getters are not invoked). `decodeUnknownEffect` fails with `SchemaError`; synchronous constructors/factories throw `Error` with a `SchemaIssue` cause. Proxy reflection traps are not covered by a general immunity claim.

  Integration `config` stays `Record<string, unknown>`. Credential secrets stay `credentialRef` + host `CredentialResolver`. Error `underlying` stays `unknown`. Hosts loading untrusted JSON should decode `PortableMetadata` (or the parent class).

### Patch Changes

- 5ff44d6: OpenAI Chat Completions and Responses admit `ToolDef.parameters` and tool-call `params` as `Schema.Json` before transport. Non-JSON fails non-retryable `LLMError` `provider_error`. `ToolDef.parameters` admits a `ToolJsonSchema` representation at construction; tool-call params and results stay opaque. Public Codex `OpenAiCodexTool.parameters` remains `unknown`. Inbound HTTP JSON and Responses SSE JSON admit `Schema.Json`; non-object SSE JSON is ignored, malformed non-JSON event text fails `invalid_response`, and HTTP error bodies stay raw text.

  `OpenAiProviderConfig.extraBody` now takes `OpenAiRequestExtras` JSON-object input, also used by Gateway. Request lowering snapshots surviving fields and discards canonical keys without reading their values. Surviving accessors and non-JSON values fail non-retryable `provider_error` with `Invalid … extraBody JSON: expected a JSON object`; getters are not invoked. Composed-body `Schema.Json` serialization after lone-surrogate rewriting remains the final finite-JSON defense.

  Public Realtime `OpenAiRealtimeFunctionTool.parameters` and `openAiRealtimeToolParameters` now require `Schema.Json`. Non-JSON advertisement fails `VoiceToolBridgeError` (sync throw / Effect fail). Mapper defects stay defects. Union-root lowering merges own `__proto__` / `constructor` via `Map`.

  Gmail `get_thread` / `list_attachments` MIME `payload` admits `Schema.Json` after JSON parse. Best-effort optional size omission and sibling preservation are unchanged. Raw HTTP `1e999` → `Infinity` rejects the whole payload (`ConnectorError` `validation_failed`). Public Gmail action classes and `gmail.get_attachment` are unchanged.

- Updated dependencies [5ff44d6]
- Updated dependencies [5ff44d6]
- Updated dependencies [00e4d60]
- Updated dependencies [5ff44d6]
- Updated dependencies [5ff44d6]
- Updated dependencies [5ff44d6]
- Updated dependencies [5ff44d6]
- Updated dependencies [5ff44d6]
- Updated dependencies [5ff44d6]
- Updated dependencies [5ff44d6]
- Updated dependencies [5ff44d6]
- Updated dependencies [5ff44d6]
  - @yolk-sdk/agent@0.1.0-canary.78

## 0.1.0-canary.77

### Patch Changes

- 6b9c60b: Release all seven public packages together.

  This canary introduces `@yolk-sdk/harness` run lifecycle and related agent loop composition, collection, Codex missing-final-output, and overflow-after-output changes. `@yolk-sdk/connectors`, `@yolk-sdk/knowledge`, `@yolk-sdk/mcp`, `@yolk-sdk/sandbox`, and `@yolk-sdk/vercel-workflows` are unchanged except for lockstep compatibility.

- Updated dependencies [978ea8f]
- Updated dependencies [978ea8f]
- Updated dependencies [7827908]
- Updated dependencies [6b9c60b]
  - @yolk-sdk/agent@0.1.0-canary.77

## 0.1.0-canary.76

### Patch Changes

- 8f5ea35: Add host-only retrieval for Google Drive download/export, Gmail, Outlook, IMAP/POP3, Notion, Telegram, Todoist attachments, Fortnox preview/archive, and R2 gets, plus bounded Dropbox/OneDrive writes and conditional R2 puts. Preserve GET-only binary adapters, base64 attachment actions, and R2 presigning. OneDrive update requires acknowledgeOverwrite and is unconditional, not CAS; Dropbox revision and R2 ETag preconditions stay strict. Add Fortnox list_supplier_invoice_files and Todoist list_comments read actions. Drive bytes default to drive.file with host-only drive.readonly opt-in; Fortnox archive/connectfile slots are opt-in and not added to the combined hint. No generic agent byte actions or app wiring.
- 34b4275: Add a host-only Dropbox original-byte download helper, `downloadDropboxFile`, on `@yolk-sdk/connectors/dropbox`. It mirrors the host-only OneDrive original-byte helper, but Dropbox never follows content redirects. It reuses the existing `dropbox.oauth` binding through a new `files.content.read` scope and `DropboxContentReadOAuthCredentialSlot` (now also included in `DropboxCombinedOAuthCredentialSlot`), calls the Dropbox content endpoint once through the optional bounded binary HTTP port, returns allowlisted `Dropbox-API-Result` metadata plus untouched bytes, and sanitizes failures to typed codes. Default Dropbox actions and agent serialization are unchanged. Hosts still implement connection-time network policy, streamed limits, and app-owned file materialization/read tools.
- Updated dependencies [8f5ea35]
- Updated dependencies [34b4275]
  - @yolk-sdk/agent@0.1.0-canary.76

## 0.1.0-canary.75

### Minor Changes

- 7f238d8: Add a host-only OneDrive/SharePoint original-byte download helper and an optional bounded binary HTTP port. Reuse existing Microsoft read credentials, resolve remote item identities, sanitize failures, and strip all original headers on download redirects. Default Microsoft actions and agent serialization are unchanged. Hosts still implement connection-time network policy, streamed limits, and app-owned file materialization/read tools.

### Patch Changes

- Updated dependencies [7f238d8]
  - @yolk-sdk/agent@0.1.0-canary.75

## 0.1.0-canary.74

### Patch Changes

- 20588d9: Keep package versions aligned with the agent's opt-in background tool execution and the
  Workflow child-observation updates. No additional implementation changes in these packages.
- Updated dependencies [79fe70b]
- Updated dependencies [79fe70b]
  - @yolk-sdk/agent@0.1.0-canary.74

## 0.1.0-canary.73

### Patch Changes

- 6672571: Add opt-in background subagent acknowledgements without premature child-completion events,
  public whole-batch HITL preflight, and generic bounded Workflow tool orchestration and durable
  child read/sleep seams. Preserve inline subagent compatibility and logical usage identity.
  The Next example wires independent foreground/background child workflows with owned durable
  reservations/results and tombstone-first explicit Stop cancellation.
- 2749df0: Add Effect-native `resolveMessageAttachmentSources` and `resolveMessagesAttachmentSources` protocol helpers. Traverse user, assistant, and tool-result media, including nested assistant provider tool results, while preserving metadata and ordering without mutation or caching. Document host-owned fresh signing inside provider retries, native PDF/image tool results, and bounded attachment transport.

  Validate Gmail discovery attachment sizes as nonnegative integers and omit malformed optional size metadata. Keep download limits, decoded-byte validation, authorization, storage, and extraction policy host-owned.

- Updated dependencies [6672571]
- Updated dependencies [2749df0]
  - @yolk-sdk/agent@0.1.0-canary.73

## 0.1.0-canary.72

### Patch Changes

- 79b6ff8: Align installation examples with the SDK's Effect version, correct Google connector tool wiring, document Outlook optional read inputs, and date previously released canary migrations.
- 9897531: Add `@yolk-sdk/connectors/fortnox` with nine read-only actions for company information and list/get customers, invoices, suppliers, and supplier invoices. Include typed schemas, pagination, resource-scoped OAuth credential hints, provider failure handling, and agent-tool access metadata. Hosts retain HTTP execution, OAuth lifecycle, credentials, and policy; Fortnox OAuth scopes themselves still grant read and write access.
- 782092d: Normalize null and blank optional inputs for Outlook message search and listing, including null page sizes, before execution. Direct connector callers and generated agent tools now share the compatibility behavior while preserving real cursors, input validation, application-mailbox guards, and provider failures.
- Updated dependencies [79b6ff8]
- Updated dependencies [9897531]
- Updated dependencies [782092d]
  - @yolk-sdk/agent@0.1.0-canary.72

## 0.1.0-canary.71

### Minor Changes

- 5967590: Add `outlook.set_read`, `outlook.trash`, and `outlook.untrash` actions through Microsoft Graph with mailbox-aware write permissions. Add matching generic email actions for IMAP through optional `EmailClient.setRead`, `trash`, and `untrash` host methods, preserving existing adapters and rejecting POP3 mutations. Restore defaults to the inbox or an explicit destination, not the original folder.

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.71

## 0.1.0-canary.70

### Patch Changes

- Updated dependencies [7c636c9]
  - @yolk-sdk/agent@0.1.0-canary.70

## 0.1.0-canary.69

### Patch Changes

- Updated dependencies [9747ec9]
  - @yolk-sdk/agent@0.1.0-canary.69

## 0.1.0-canary.68

### Minor Changes

- 4b3c984: Require Google Calendar event boundaries to contain exactly one non-empty date or date-time value, and expose strict non-null alternatives to agent tool providers.

### Patch Changes

- 73e7a9b: Refresh public guidance for durable user-message events, voice WebSocket wiring, Calendar event boundaries, and Workflow testing.
- Updated dependencies [73e7a9b]
  - @yolk-sdk/agent@0.1.0-canary.68

## 0.1.0-canary.67

### Patch Changes

- 57795cf: Add single-message Gmail attachment discovery and typed retrieval output with validated Gmail base64url data plus standard-base64 content while preserving existing wire fields.
- 57795cf: Add Outlook attachment metadata listing and file attachment retrieval through Microsoft Graph, including inline attachment discovery and shared-mailbox permission selection.
- 57795cf: Refresh public package descriptions, connector access guidance, and documented package subpaths.
- 57795cf: Add generic IMAP and POP3 attachment retrieval through an optional host email port method, returning decoded file bytes as base64 with normalized attachment metadata while preserving existing host adapters.
- Updated dependencies [0da67d1]
- Updated dependencies [57795cf]
  - @yolk-sdk/agent@0.1.0-canary.67

## 0.1.0-canary.66

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.66

## 0.1.0-canary.65

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.65

## 0.1.0-canary.64

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.64

## 0.1.0-canary.63

### Minor Changes

- 9085104: Add Google Drive metadata listing, search, lookup, folder creation, trash, and permanent deletion actions with action-scoped Google OAuth consent hints.

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.63

## 0.1.0-canary.62

### Patch Changes

- Updated dependencies [7677e18]
  - @yolk-sdk/agent@0.1.0-canary.62

## 0.1.0-canary.61

### Patch Changes

- Updated dependencies [025b16b]
- Updated dependencies [f495460]
  - @yolk-sdk/agent@0.1.0-canary.61

## 0.1.0-canary.60

### Patch Changes

- c4eea3f: Add a portable generic email connector with host-provided IMAP, POP3, and SMTP transport, normalized message schemas, IMAP draft creation, separate incoming and SMTP credential slots, and username/password runtime credentials.
- Updated dependencies [8ac2ad9]
  - @yolk-sdk/agent@0.1.0-canary.60

## 0.1.0-canary.59

### Minor Changes

- 3770fcd: Add the Dropbox OAuth connector with metadata, search, pagination, and file-management actions.
- 8c9ba43: Add a Microsoft Graph v1.0 connector with one shared `microsoft.oauth` credential binding, scoped Outlook and OneDrive OAuth slots, delegated/application Exchange and drive targeting, typed Outlook mail actions, and OneDrive list, search, metadata, folder-create, and recycle-bin actions. Connector actions can now declare default read, write, or destructive access metadata for agent adapters.

### Patch Changes

- a5581f7: Refresh public package documentation with verified imports, runtime boundaries, and host responsibilities.
- Updated dependencies [eb908b7]
- Updated dependencies [a5581f7]
  - @yolk-sdk/agent@0.1.0-canary.59

## 0.1.0-canary.58

### Patch Changes

- Updated dependencies [a4a3d52]
  - @yolk-sdk/agent@0.1.0-canary.58

## 0.1.0-canary.57

### Patch Changes

- da9e8ba: Refresh package documentation with runtime requirements, host responsibilities, subpath boundaries, and corrected usage examples.
- Updated dependencies [da9e8ba]
- Updated dependencies [de55946]
  - @yolk-sdk/agent@0.1.0-canary.57

## 0.1.0-canary.56

### Patch Changes

- Updated dependencies [2013d5e]
  - @yolk-sdk/agent@0.1.0-canary.56

## 0.1.0-canary.55

### Patch Changes

- Updated dependencies [6297363]
  - @yolk-sdk/agent@0.1.0-canary.55

## 0.1.0-canary.54

### Patch Changes

- Updated dependencies
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.54

## 0.1.0-canary.53

### Patch Changes

- Updated dependencies [a47adb1]
  - @yolk-sdk/agent@0.1.0-canary.53

## 0.1.0-canary.52

### Patch Changes

- Updated dependencies [15d0159]
  - @yolk-sdk/agent@0.1.0-canary.52

## 0.1.0-canary.51

### Patch Changes

- d0f1744: Use Afloat's deployed `https://useafloat.com/mcp` endpoint for remote MCP connections.
  - @yolk-sdk/agent@0.1.0-canary.51

## 0.1.0-canary.50

### Minor Changes

- 123dabf: Add an official Afloat remote MCP connector contract with the canonical endpoint, required MCP protocol version, API-key credential slot, and server-side auth-data action.

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.50

## 0.1.0-canary.49

### Patch Changes

- 9b50918: Resolve Figma refresh tokens and OAuth client secrets through host runtime credentials instead of integration config.
- b1f81eb: Keep Gmail attachment content out of normalized thread bodies and tolerate malformed body encoding.
  - @yolk-sdk/agent@0.1.0-canary.49

## 0.1.0-canary.48

### Patch Changes

- 300d4ef: Clarify that Gmail thread tools return normalized output and require `full` for decoded bodies.
- Updated dependencies [6cfc7fb]
  - @yolk-sdk/agent@0.1.0-canary.48

## 0.1.0-canary.47

### Patch Changes

- Updated dependencies [b0576d3]
  - @yolk-sdk/agent@0.1.0-canary.47

## 0.1.0-canary.46

### Patch Changes

- Classify Anthropic context overflow, support tokenizer-backed compaction estimates, and return
  normalized Gmail threads without raw MIME or attachment bytes.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.46

## 0.1.0-canary.45

### Patch Changes

- Updated dependencies [d8c0b7a]
  - @yolk-sdk/agent@0.1.0-canary.45

## 0.1.0-canary.44

### Patch Changes

- Updated dependencies [607255e]
  - @yolk-sdk/agent@0.1.0-canary.44

## 0.1.0-canary.43

### Patch Changes

- Updated dependencies [5c53852]
  - @yolk-sdk/agent@0.1.0-canary.43

## 0.1.0-canary.42

### Patch Changes

- Add compaction checkpoint formatting and one-shot context-overflow retry helpers.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.42

## 0.1.0-canary.41

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.41

## 0.1.0-canary.40

### Patch Changes

- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.40

## 0.1.0-canary.39

### Patch Changes

- Expose Effect-native attachment and durable workflow helpers, and refresh package documentation for current public exports.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.39

## 0.1.0-canary.38

### Patch Changes

- Harden agent transport and voice Effect boundaries.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.38

## 0.1.0-canary.37

### Patch Changes

- Publish canary with agent client stream continuation fixes and package docs updates.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.37

## 0.1.0-canary.36

### Patch Changes

- Updated dependencies [afb30a0]
  - @yolk-sdk/agent@0.1.0-canary.36

## 0.1.0-canary.35

### Patch Changes

- Updated dependencies [e9d235d]
- Updated dependencies [26b8b4d]
  - @yolk-sdk/agent@0.1.0-canary.35

## 0.1.0-canary.34

### Patch Changes

- Updated dependencies [01719c0]
  - @yolk-sdk/agent@0.1.0-canary.34

## 0.1.0-canary.33

### Patch Changes

- Voice as a first-class agent modality in `@yolk-sdk/agent`:

  - `@yolk-sdk/agent/voice`: provider-neutral voice protocol, client controller, server tool handler with approval HITL, transcript projection, durable voice event ids, WebSocket transport, and one-shot TTS/STT service contracts (`VoiceSpeechSynthesizer`, `VoiceTranscriber`, `VoiceSpeechRequest.instructions` for delivery-style steering).
  - `@yolk-sdk/agent/voice/browser`: Effect-native browser WebRTC voice transport with a fakeable runtime seam.
  - `@yolk-sdk/agent/voice/react`: headless `useYolkVoice` browser hook.
  - `@yolk-sdk/agent/providers/openai/realtime`: OpenAI Realtime session config, event codecs, and voice client codec.
  - `@yolk-sdk/agent/providers/openai/speech`: OpenAI TTS/STT adapters; 429 responses surface as `VoiceSpeechError` code `rate_limited` so hosts can distinguish quota exhaustion from outages.
  - Projection keys assistant drafts per provider output item (falling back to response id): back-to-back responses, multi-item responses, and duplicate final transcript event families no longer concatenate, wipe, or duplicate projected messages.

  Other `@yolk-sdk/*` packages ship as part of the lockstep canary release.

- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.33

## 0.1.0-canary.32

### Patch Changes

- Add Effect-native Vercel Workflow host wrappers and refresh package documentation.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.32

## 0.1.0-canary.31

### Patch Changes

- Simplify knowledge to document, file, chunk, context, and search contracts.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.31

## 0.1.0-canary.30

### Patch Changes

- Updated dependencies [4148be9]
  - @yolk-sdk/agent@0.1.0-canary.30

## 0.1.0-canary.29

### Patch Changes

- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.29

## 0.1.0-canary.28

### Patch Changes

- Updated dependencies [90b0558]
  - @yolk-sdk/agent@0.1.0-canary.28

## 0.1.0-canary.27

### Patch Changes

- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.27

## 0.1.0-canary.26

### Patch Changes

- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.26

## 0.1.0-canary.25

### Patch Changes

- Fix connector provider pagination, Google scoped OAuth, Gmail drafts/send-as, LinkedIn queued email lookup, and R2 public URL handling.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.25

## 0.1.0-canary.24

### Patch Changes

- Add Gmail send-as alias support for draft actions.
  - @yolk-sdk/agent@0.1.0-canary.24

## 0.1.0-canary.23

### Patch Changes

- Updated dependencies [e8ac8ce]
  - @yolk-sdk/agent@0.1.0-canary.23

## 0.1.0-canary.22

### Patch Changes

- Updated dependencies [378cd92]
  - @yolk-sdk/agent@0.1.0-canary.22

## 0.1.0-canary.21

### Patch Changes

- Surface typed provider failure metadata, retry state, and retry-aware chat items.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.21

## 0.1.0-canary.20

### Patch Changes

- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.20

## 0.1.0-canary.19

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.19

## 0.1.0-canary.18

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.18

## 0.1.0-canary.17

### Patch Changes

- 92d966b: Expose structured model-visible tool error details.
- Updated dependencies [92d966b]
- Updated dependencies [6a6d7a6]
  - @yolk-sdk/agent@0.1.0-canary.17

## 0.1.0-canary.16

### Patch Changes

- Updated dependencies [ca545a6]
  - @yolk-sdk/agent@0.1.0-canary.16

## 0.1.0-canary.15

### Minor Changes

- Unify public package shape around `@yolk-sdk/agent` subpaths, fold React/OAuth/provider/skillset/voice APIs into the agent package, and rename Vercel Workflow imports to `@yolk-sdk/vercel-workflows`.

### Patch Changes

- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.15

## 0.1.0-canary.14

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.14

## 0.1.0-canary.13

### Minor Changes

- Add model-visible message envelopes with timestamps, author display names, and annotations.

### Patch Changes

- Updated dependencies
- Updated dependencies [3797339]
  - @yolk-sdk/agent@0.1.0-canary.13

## 0.0.1-canary.12

### Patch Changes

- Updated dependencies [b5a297a]
  - @yolk-sdk/agent@0.0.1-canary.12

## 0.0.1-canary.11

### Patch Changes

- Updated dependencies [0c7ed24]
  - @yolk-sdk/agent@0.0.1-canary.11

## 0.0.1-canary.10

### Patch Changes

- @yolk-sdk/agent@0.0.1-canary.10

## 0.0.1-canary.9

### Patch Changes

- Updated dependencies
  - @yolk-sdk/agent@0.0.1-canary.9

## 0.0.1-canary.8

### Patch Changes

- Updated dependencies [76d5c21]
  - @yolk-sdk/agent@0.0.1-canary.8

## 0.0.1-canary.7

### Patch Changes

- @yolk-sdk/agent@0.0.1-canary.7

## 0.0.1-canary.6

### Patch Changes

- Updated dependencies
  - @yolk-sdk/agent@0.0.1-canary.6

## 0.0.1-canary.5

### Patch Changes

- @yolk-sdk/agent@0.0.1-canary.5

## 0.0.1-canary.4

### Patch Changes

- Updated dependencies [992ae2c]
  - @yolk-sdk/agent@0.0.1-canary.4

## 0.0.1-canary.3

### Patch Changes

- @yolk-sdk/agent@0.0.1-canary.3

## 0.0.1-canary.2

### Patch Changes

- 55bc6c7: Prepare next canary release.
- Updated dependencies [55bc6c7]
  - @yolk-sdk/agent@0.0.1-canary.2

## 0.0.1-canary.1

### Patch Changes

- Prepare next canary release.
- Updated dependencies
  - @yolk-sdk/agent@0.0.1-canary.1

## 0.0.1-canary.0

### Patch Changes

- 4232c86: Prepare first public canary release.
- Updated dependencies [4232c86]
  - @yolk-sdk/agent@0.0.1-canary.0
