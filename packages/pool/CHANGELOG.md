# @yolk-sdk/pool

## 0.1.0-canary.202

### Patch Changes

- Advance in lockstep with `@yolk-sdk/mcp`. No code changes in this package.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.202

## 0.1.0-canary.201

### Patch Changes

- Advance in lockstep with `@yolk-sdk/agent`, `@yolk-sdk/codemode` and `@yolk-sdk/connectors`. No code changes in this package.
- Updated dependencies [4fa27ef]
- Updated dependencies [db68faf]
  - @yolk-sdk/agent@0.1.0-canary.201

## 0.1.0-canary.200

### Patch Changes

- Advance in lockstep with `@yolk-sdk/mcp`, which is now built on Effect's own MCP client and server. No code changes in this package.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.200

## 0.1.0-canary.199

### Patch Changes

- bfd7086: Advance in lockstep with `@yolk-sdk/connectors`, which adds a person's Telegram account. No code changes in this package.
- Updated dependencies [bfd7086]
  - @yolk-sdk/agent@0.1.0-canary.199

## 0.1.0-canary.198

### Patch Changes

- 59202c5: Advance in lockstep with `@yolk-sdk/agent` and `@yolk-sdk/vercel-workflows`, whose saved names are now the names in code, and with `@yolk-sdk/connectors`, whose Gmail reply drafts answer the sender. No code changes in this package.
- Updated dependencies [59202c5]
  - @yolk-sdk/agent@0.1.0-canary.198

## 0.1.0-canary.197

### Patch Changes

- 5cdb7d4: Advance in lockstep with the other packages: the step, turn and round names, optional field types, built types and plan review answers. No code changes in this package.
- Updated dependencies [c1c5d56]
- Updated dependencies [8f7d145]
- Updated dependencies [77b4f86]
- Updated dependencies [c363d6e]
- Updated dependencies [c1c5d56]
- Updated dependencies [5cdb7d4]
  - @yolk-sdk/agent@0.1.0-canary.197

## 0.1.0-canary.196

### Patch Changes

- cd67f2f: Advance in lockstep with Fastmail scheduled sends. No code changes in these packages.
- Updated dependencies [cd67f2f]
  - @yolk-sdk/agent@0.1.0-canary.196

## 0.1.0-canary.195

### Patch Changes

- 09de63b: Test against Effect 4.2.2, a patch release of Effect 4.2. The peer range stays `~4.2.0`, so hosts can
  move `effect` and the coordinated `@effect/*` packages to 4.2.2 on their own. Yolk APIs are unchanged.
- Updated dependencies [09de63b]
  - @yolk-sdk/agent@0.1.0-canary.195

## 0.1.0-canary.194

### Patch Changes

- 6f37c0c: Advance in lockstep with the media size wording and the stricter Fastmail folder check. No code
  changes in these packages.
- Updated dependencies [d1352b5]
  - @yolk-sdk/agent@0.1.0-canary.194

## 0.1.0-canary.193

### Patch Changes

- 7102326: Advance in lockstep with the agent compaction budgets and the reviewed Fastmail sending. No direct
  changes.
- Updated dependencies [7102326]
  - @yolk-sdk/agent@0.1.0-canary.193

## 0.1.0-canary.192

### Patch Changes

- 9b7835b: Advance in lockstep with the agent chat replay and provider stop reason updates, the code mode
  stack formatting fix and the optional Vercel Sandbox peer. No direct changes.
- Updated dependencies [8dd2cae]
- Updated dependencies [8dd2cae]
  - @yolk-sdk/agent@0.1.0-canary.192

## 0.1.0-canary.191

### Patch Changes

- 1d59be9: Advance in lockstep with the Fastmail connector fixes. No direct changes.
- Updated dependencies [1d59be9]
  - @yolk-sdk/agent@0.1.0-canary.191

## 0.1.0-canary.190

### Patch Changes

- 016ae81: Advance in lockstep with the Fastmail connector and emulator. No direct changes.
- Updated dependencies [016ae81]
  - @yolk-sdk/agent@0.1.0-canary.190

## 0.1.0-canary.189

### Patch Changes

- 48d5f98: Advance in lockstep with microphone input turns in `@yolk-sdk/agent`. No direct changes.
- Updated dependencies [48d5f98]
  - @yolk-sdk/agent@0.1.0-canary.189

## 0.1.0-canary.188

### Patch Changes

- 01e42da: Advance in lockstep with the Gmail multipart fix in `@yolk-sdk/connectors`. No direct changes.
- Updated dependencies [01e42da]
  - @yolk-sdk/agent@0.1.0-canary.188

## 0.1.0-canary.187

### Patch Changes

- a823dcf: Advance in lockstep with the stateless HTTP discovery fix in `@yolk-sdk/mcp`. No direct changes.
- Updated dependencies [a823dcf]
  - @yolk-sdk/agent@0.1.0-canary.187

## 0.1.0-canary.186

### Patch Changes

- 172a49c: Advance in lockstep with the Anthropic response diagnostics in `@yolk-sdk/agent`.
- Updated dependencies [172a49c]
  - @yolk-sdk/agent@0.1.0-canary.186

## 0.1.0-canary.185

### Patch Changes

- a33be84: Advance in lockstep with the DeepSeek tool argument fix in `@yolk-sdk/agent`. No direct changes.
- Updated dependencies [a33be84]
  - @yolk-sdk/agent@0.1.0-canary.185

## 0.1.0-canary.184

### Patch Changes

- Updated dependencies [424d083]
  - @yolk-sdk/agent@0.1.0-canary.184

## 0.1.0-canary.183

### Patch Changes

- Updated dependencies [25655ce]
  - @yolk-sdk/agent@0.1.0-canary.183

## 0.1.0-canary.182

### Patch Changes

- 9931da0: Streaming providers report keepalives (`isLlmHeartbeat` tells them apart), and a stream liveness deadline tells a live-but-silent stream from a dead connection. Breaking (0.x): a new `LLMEvent` member, `LLMHeartbeat` (`_tag: 'Heartbeat'`, no fields), and a new `LLMResponseIssue` member, `connection_idle`, which code matching every member (`Match.exhaustive`, `Match.tagsExhaustive`) must now handle.

  Providers buffer a large tool input and send no delta for minutes (Anthropic: 138–147 s measured), but keep the connection alive meanwhile: Anthropic and OpenCode Go Messages send a `ping` every 30 s, Vercel AI Gateway and Codex an SSE comment. Yolk dropped them while parsing. Every streaming provider (Anthropic Claude and Messages, OpenAI Chat Completions, Vercel AI Gateway and OpenCode Go chat, OpenAI Responses for Codex, Grok and OpenCode Go) now emits one `Heartbeat` for a body read that produced no other event (a `ping`, an SSE comment, an empty, ignored or unknown frame, part of a frame), at most one per read and none for a read with events. It is never model output: the loop emits no agent event for it and keeps it out of the assistant message, and it does not mark a stream as started for the loop's retries, OpenCode Go's reroute, the context-overflow compaction retry or a pool's failover; `withFirstEventDeadline` passes it straight through without ending its wait or holding it back.

  `withStreamLivenessDeadline(provider, { timeoutMs })` (`defaultStreamLivenessTimeoutMs`, 15 minutes, is the suggested value) decorates an `LLMProvider`: a wait of `timeoutMs` for the stream's next event of any kind, `Heartbeat` and `Usage` included, from the request's start to the stream's end, cancels the request and fails with a retryable `provider_error` `LLMError` carrying `responseIssue: 'connection_idle'`. Only the wait for the provider is timed, never the consumer's processing. It only fails. Once a `Usage` (or any event other than a call's streamed input and keepalives) reaches the loop, the loop does not retry; before that, `connection_idle` is eligible for the loop's configured retry. Anthropic Messages report usage at `message_start`, unless `withFirstEventDeadline` holds it back before the first output. Hosts should retry the turn themselves on `connection_idle`. Put it closest to the provider, inside any other decorator (`withFirstEventDeadline(withStreamLivenessDeadline(provider, ...), ...)`): a decorator around it may hold events back, as the first-event deadline holds `Usage` before the first output. A non-streamed (JSON) response sends nothing until it is whole: keep the deadline above its longest wait, or leave it off there.

  `AgentError` has an optional `responseIssue` (the new protocol `AgentResponseIssue`, which `LLMResponseIssue` now is), and `agentLoopErrorToAgentError` copies it from the `LLMError`, so a host can word `missing_done`, `first_event_timeout` and `connection_idle` failures from the agent event.

- Updated dependencies [ab82b31]
- Updated dependencies [9931da0]
  - @yolk-sdk/agent@0.1.0-canary.182

## 0.1.0-canary.181

### Minor Changes

- bb5d9a6: Three changes for hosts that run a pool from one object per pool (a Durable Object, a worker):

  - **Tie-break.** Accounts whose longest window resets at the same time (providers round resets to the hour, so weekly ties are common) now rank by their next shorter applicable window (the five-hour one) the same way, its soonest started reset first and one that has not started after it, before priority and then id. Resets compare by the minute they fall in (floored), so readings that time a reset from their fetch (`resetsAfterSeconds`) seconds apart still tie. The five-hour quota that resets first is the one that would go unused first. Without a tie, ranking is unchanged.
  - **`recordPoolReading({ store, poolId, reading, maxAgeMs? })`.** Records a usage reading straight into a `PoolStoreApi` without building providers, then clears the account's quota cooldown when the store's latest reading shows it to be over (the same rule and compare-and-clear as a pick), and returns the cooldowns it removed. A failed clear is logged and left to the next pick; a failed store read or write fails it with `PoolStoreError`, and an invalid `maxAgeMs` with `PoolConfigError`. `Pool.recordReading` is unchanged.
  - **HTTP 402.** A failure before the first event whose `ProviderErrorInfo.status` is `402` (a lapsed plan or billing) now cools its account down for 30 minutes like `auth` and moves the request to the next account, whatever kind the provider classified it as. `@yolk-sdk/agent`'s classification of a 402 is unchanged.

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.181

## 0.1.0-canary.180

### Patch Changes

- Updated dependencies [b11f01b]
  - @yolk-sdk/agent@0.1.0-canary.180

## 0.1.0-canary.179

### Patch Changes

- Updated dependencies [6bb309e]
- Updated dependencies [86627b8]
- Updated dependencies [6bb309e]
  - @yolk-sdk/agent@0.1.0-canary.179

## 0.1.0-canary.178

### Minor Changes

- 81966e5: Breaking (0.x minor): Effect 4.2.0, and `effect` is now a peer dependency. Every package moves from an exact `effect@4.1.7` dependency to the peer range `~4.2.0` (tested on 4.2.0): the host installs `effect` and every package shares that copy. Effect patch releases satisfy the range; a new Effect minor needs a new Yolk release, because Yolk calls Effect's unstable `http`, `process`, and `socket` modules. Hosts that pin `effect@4.1.7` must move to 4.2: npm fails the install with ERESOLVE, and pnpm warns about the unmet peer. `@yolk-sdk/mcp` takes `@effect/platform-node` as an optional peer (`~4.2.0`): hosts that import `@yolk-sdk/mcp/client/node` install it at the same version as `effect`. `@effect/platform-node` 4.2.0 needs `ws` ^8.23.1; dedupe `ws` if a Workflow build reports duplicate step ids. Adopt Effect 4.2's own breaking changes where host code uses the affected APIs (`ChildProcessSpawner.makeHandle` needs `exitStatus`, `Cookies.cookies` is an array, `HttpClient.withRateLimiter` error type, `FileSystem.glob`, `Yaml.parse`, `RpcServer.layerProtocolStdio()`, `Pool.Stats.acquiring`, `Toolkit.HandlerContext.modelOutput`, `SystemErrorTag` `DirectoryNotEmpty`), and move `@effect/opentelemetry` hosts to the OpenTelemetry SDK v3. Yolk APIs are unchanged; see the canary.178 migration notes.

### Patch Changes

- Updated dependencies [81966e5]
  - @yolk-sdk/agent@0.1.0-canary.178

## 0.1.0-canary.177

### Patch Changes

- Advance in lockstep with `@yolk-sdk/agent` (precomputed tool JSON Schemas: `makeToolWithJsonSchemas`, `precomputeToolJsonSchemas`, `makeTool`'s `precomputedJsonSchemas`). These packages have no direct changes in this release.
- Updated dependencies [d20d6e6]
  - @yolk-sdk/agent@0.1.0-canary.177

## 0.1.0-canary.176

### Patch Changes

- Advance in lockstep with `@yolk-sdk/agent`, `@yolk-sdk/codemode` and `@yolk-sdk/files` (streamed tool arguments: a code mode script's long `file_save` content reaches the host as a stream, ADR 0022). These packages have no direct changes in this release.
- Updated dependencies [2ceb6bc]
  - @yolk-sdk/agent@0.1.0-canary.176

## 0.1.0-canary.175

### Patch Changes

- Advance in lockstep with `@yolk-sdk/connectors` (Dropbox and OneDrive upload sessions past the single upload; `email.get_message` says attachment sizes may be estimates) and `@yolk-sdk/mcp` (`McpResultFileSink.minStreamedTextChars`, a streamed text's own threshold). These packages have no direct changes in this release.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.175

## 0.1.0-canary.174

### Patch Changes

- Advance in lockstep with `@yolk-sdk/connectors` (outgoing email streams: streamed MIME, Gmail send and draft twins, Outlook attachment ranges from a stream). These packages have no direct changes in this release.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.174

## 0.1.0-canary.173

### Patch Changes

- Advance in lockstep with `@yolk-sdk/agent`, `@yolk-sdk/files` and `@yolk-sdk/connectors` (outgoing bytes stream: `FileStoreApi.stream`, `putStream`, `ObjectStorageApi.getStream`, `requestStream`, streamed Dropbox/OneDrive upload bodies) and `@yolk-sdk/mcp` (large remote result files and texts streamed into a host sink). These packages have no direct changes in this release.
- Updated dependencies [b09ba45]
  - @yolk-sdk/agent@0.1.0-canary.173

## 0.1.0-canary.172

### Patch Changes

- Advance in lockstep with `@yolk-sdk/agent` (`FileStored` `view`: a stored file shown to the model by a `Ref` to its `fileId`, without its bytes). These packages have no direct changes in this release.
- Updated dependencies [a943750]
  - @yolk-sdk/agent@0.1.0-canary.172

## 0.1.0-canary.171

### Patch Changes

- Advance in lockstep with `@yolk-sdk/connectors` (streams IMAP/POP3 attachments) and `@yolk-sdk/extractors` (`loadMammoth` for in-thread DOCX). These packages have no direct changes in this release.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.171

## 0.1.0-canary.170

### Patch Changes

- Advance in lockstep with `@yolk-sdk/connectors`, which now streams Gmail and Outlook attachments and Notion, Telegram and Fortnox files so a host never holds one whole. These packages have no direct changes in this release.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.170

## 0.1.0-canary.169

### Patch Changes

- 5752c3c: Advance in lockstep with `@yolk-sdk/agent` and `@yolk-sdk/vercel-workflows`: in `@yolk-sdk/agent`, the chat projection no longer leaves a stuck tool card and every terminal settles the stream, a denial under another approval id wins over an exact approval, and a failed tool-ledger heartbeat retries sooner; in `@yolk-sdk/vercel-workflows/cloudflare`, a run object's alarm keeps the earliest wake-up. These packages have no direct changes in this release.
- Updated dependencies [3566cd7]
- Updated dependencies [68c3e11]
- Updated dependencies [1c6f116]
- Updated dependencies [47c8979]
  - @yolk-sdk/agent@0.1.0-canary.169

## 0.1.0-canary.168

### Patch Changes

- 3db34d8: Advance in lockstep with `@yolk-sdk/agent`: a typed tool can now return a file it already stored without its bytes (`FileStored`, checked with the file store's `head`). These packages have no direct changes in this release.
- Updated dependencies [4ad0382]
- Updated dependencies [e0bec50]
  - @yolk-sdk/agent@0.1.0-canary.168

## 0.1.0-canary.167

### Patch Changes

- b26568e: Upgrade the coordinated Effect runtime and platform dependencies to Effect 4.1.7 (patch releases of Effect 4.1). Every package now depends on exactly `effect@4.1.7` (was 4.1.5), so hosts must move `effect` and the coordinated `@effect/*` runtime packages to 4.1.7 together with Yolk to keep one Effect copy. `@effect/platform-node` 4.1.7 needs `ws` ^8.23.0; dedupe `ws` if a Workflow build reports duplicate step ids. Yolk APIs are unchanged.
- Updated dependencies [b26568e]
  - @yolk-sdk/agent@0.1.0-canary.167

## 0.1.0-canary.166

### Patch Changes

- 17616b8: Advance in lockstep with `@yolk-sdk/agent` and `@yolk-sdk/extractors`: `markChatRunStart` takes the chat Schemas' states under `exactOptionalPropertyTypes`, and `.docx` extraction works where mammoth's browser build is resolved, such as Cloudflare Workers under Vite. These packages have no direct changes in this release.
- Updated dependencies [c6a09c1]
  - @yolk-sdk/agent@0.1.0-canary.166

## 0.1.0-canary.165

### Patch Changes

- 76a643f: Advance in lockstep with `@yolk-sdk/agent`: its new `@yolk-sdk/agent/chat` subpath is the chat projection without React, an event's cost no longer grows with the chat's history, the projection's state has Effect Schemas, and `seenEventIds` is an Effect `HashSet`. These packages have no direct changes in this release.
- Updated dependencies [cfb0e27]
  - @yolk-sdk/agent@0.1.0-canary.165

## 0.1.0-canary.164

### Patch Changes

- 338a76f: Advance in lockstep with `@yolk-sdk/vercel-workflows`: its Cloudflare runtime can prepare a run's object before the run starts (`prepareRun`, `startWithRunId`, `registerRunPreloads`). These packages have no direct changes in this release.
- Updated dependencies [338a76f]
  - @yolk-sdk/agent@0.1.0-canary.164

## 0.1.0-canary.163

### Patch Changes

- f4b28c7: Advance in lockstep with `@yolk-sdk/vercel-workflows` and `@yolk-sdk/codemode`: Workflow `executionId`s must be unique per execution of a step body, cancelled Cloudflare runs abort their running steps (`getStepSignal()`) and settle, and Cloudflare code mode keeps the output a script sent before hitting its CPU limit. These packages have no direct changes in this release.
- Updated dependencies [f4b28c7]
  - @yolk-sdk/agent@0.1.0-canary.163

## 0.1.0-canary.162

### Patch Changes

- aab270f: Advance in lockstep with `@yolk-sdk/codemode`, which upgrades its script engine to `@earendil-works/pi-codemode` 1.6.0 (frozen built-ins, output limits, constraint tags in tool declarations). These packages have no direct changes in this release.
- Updated dependencies [aab270f]
  - @yolk-sdk/agent@0.1.0-canary.162

## 0.1.0-canary.161

### Patch Changes

- 34b7f96: Advance in lockstep with `@yolk-sdk/codemode`: `readOnlyNestedCallGate` can admit model-invoking reads such as `classify` through `admitModelCall`. These packages have no direct changes in this release.
- Updated dependencies [34b7f96]
  - @yolk-sdk/agent@0.1.0-canary.161

## 0.1.0-canary.160

### Patch Changes

- d55175d: Advance in lockstep with `@yolk-sdk/agent` and `@yolk-sdk/codemode`: hosts can run code mode scripts outside a model turn (`runCodeModeScript` over `ResolvedToolSet.nestedExecutor`), gate them to reads (`readOnlyNestedCallGate`), mark tools that call a model (`invokesModel`), and render annotated host messages from chat items. These packages have no direct changes in this release.
- Updated dependencies [6f9a9e3]
  - @yolk-sdk/agent@0.1.0-canary.160

## 0.1.0-canary.159

### Patch Changes

- 0e5d1ac: Advance in lockstep with `@yolk-sdk/agent`, `@yolk-sdk/codemode`, `@yolk-sdk/harness` and `@yolk-sdk/vercel-workflows`: tool results can mark their nested usage incomplete (`ToolResult.usageIncomplete`), and durable model events name their execution's turn (`executionTurn`) so a client rebuilt from a snapshot mid-turn starts that turn. These packages have no direct changes in this release.
- Updated dependencies [0e5d1ac]
- Updated dependencies [628ebd5]
  - @yolk-sdk/agent@0.1.0-canary.159

## 0.1.0-canary.158

### Patch Changes

- d4141e3: Advance in lockstep with `@yolk-sdk/connectors`, which adds Fortnox bookkeeping actions (financial years, accounts, voucher series, vouchers, voucher file connections, and SIE files). These packages have no direct changes in this release.
- Updated dependencies [d4141e3]
  - @yolk-sdk/agent@0.1.0-canary.158

## 0.1.0-canary.157

### Patch Changes

- 7892f30: Advance in lockstep with `@yolk-sdk/connectors`, whose Fortnox supplier invoice reads now accept the JSON forms Fortnox sends beyond its OpenAPI types, and whose Fortnox reads fail an amount past the double range as `validation_failed`. These packages have no direct changes in this release.
- Updated dependencies [7892f30]
  - @yolk-sdk/agent@0.1.0-canary.157

## 0.1.0-canary.156

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.156

## 0.1.0-canary.155

### Patch Changes

- d4d8714: Upgrade the coordinated Effect runtime and platform dependencies to Effect 4.1.5 (patch releases of Effect 4.1). Hosts must move `effect` and the coordinated `@effect/*` runtime packages to 4.1.5 together with Yolk. Yolk APIs are unchanged.
- Updated dependencies [d4d8714]
  - @yolk-sdk/agent@0.1.0-canary.155

## 0.1.0-canary.154

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.154

## 0.1.0-canary.153

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.153

## 0.1.0-canary.152

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.152

## 0.1.0-canary.151

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.151

## 0.1.0-canary.150

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.150

## 0.1.0-canary.149

### Patch Changes

- Updated dependencies [c112350]
- Updated dependencies [c112350]
- Updated dependencies [22f42c0]
- Updated dependencies [5039d29]
  - @yolk-sdk/agent@0.1.0-canary.149

## 0.1.0-canary.148

### Patch Changes

- Updated dependencies [1cd7e4c]
- Updated dependencies [e5bcedb]
- Updated dependencies [b501399]
- Updated dependencies [2c8e618]
- Updated dependencies [cb15a7b]
  - @yolk-sdk/agent@0.1.0-canary.148

## 0.1.0-canary.147

### Patch Changes

- Updated dependencies [e7bb9e6]
- Updated dependencies [6dc0b32]
- Updated dependencies [e7bb9e6]
  - @yolk-sdk/agent@0.1.0-canary.147

## 0.1.0-canary.146

### Patch Changes

- Updated dependencies [0de4b07]
- Updated dependencies [964b602]
- Updated dependencies [ad085cd]
  - @yolk-sdk/agent@0.1.0-canary.146

## 0.1.0-canary.145

### Patch Changes

- Updated dependencies [c1aaaeb]
  - @yolk-sdk/agent@0.1.0-canary.145

## 0.1.0-canary.144

### Patch Changes

- 6afa1c5: Advance in lockstep with `@yolk-sdk/sandbox`, which adds a Cloudflare Containers backend (`@yolk-sdk/sandbox/cloudflare`). These packages have no direct changes in this release.
- Updated dependencies [0bd8166]
- Updated dependencies [d8758cf]
- Updated dependencies [6afa1c5]
  - @yolk-sdk/agent@0.1.0-canary.144

## 0.1.0-canary.143

### Patch Changes

- Updated dependencies [bfbc4e9]
- Updated dependencies [83e4a7b]
  - @yolk-sdk/agent@0.1.0-canary.143

## 0.1.0-canary.142

### Patch Changes

- 8a3c032: Advance in lockstep with `@yolk-sdk/vercel-workflows` and `@yolk-sdk/codemode`, which add Cloudflare Workers runtimes (`@yolk-sdk/vercel-workflows/cloudflare*` and `@yolk-sdk/codemode/cloudflare`). These packages have no direct changes in this release.
- Updated dependencies [8a3c032]
  - @yolk-sdk/agent@0.1.0-canary.142

## 0.1.0-canary.141

### Minor Changes

- 11280d4: `putCooldown` keeps the newest failure with the cooldown it keeps. When an account already cooling down failed again with a cooldown that ends sooner (a quota error or rejected credentials from a concurrent request, or from the loop's retry after a failed store read), the store kept the longer cooldown with its old `startedAtMs`, so a reading taken between the two failures cleared it and the next request went straight back to the account that had just failed (#301).

  Writing a cooldown over an existing one now works like this: a cooldown that ended before the other began gives way to it; two that overlap merge into the later end and that cooldown's kind (of two that end together, the later-started one's; of two that also start together, quota), with the later `startedAtMs` of the two, so only a reading taken after the newest failure can clear the result. A kept quota cooldown records the end of an auth failure it absorbed in the new optional `PoolQuotaCooldown.authUntilMs`, and `staleQuotaCooldowns` does not clear it before then: a reading cannot vouch for the rejected credential (the host may fetch it with another grant). A kept auth cooldown stays auth, and an ended auth cooldown never turns a later quota cooldown into auth.

  Store contract change: every host `PoolStoreApi` must merge cooldowns this way in `putCooldown`, atomically (concurrent writes for one account are exactly the failure above): one statement, for example an upsert that sets the greatest start, picks the end and kind with a `CASE` on which ends later (then which started later, then quota), and sets `authUntilMs` to the greatest auth end of the two when the kept one is quota and that end is after the merged start, else null. `clearCooldown` takes the observed `authUntilMs` (required, `undefined` when absent) and removes only a `PoolQuotaCooldown` whose `startedAtMs` and `authUntilMs` match, so a clear observed before a same-millisecond auth failure merged in fails. `makeMemoryPoolStore` does all this, and `poolStoreContract` checks every merge in both write orders; rerun the contract against your store.

### Patch Changes

- Updated dependencies [d634a02]
- Updated dependencies [38f38cf]
- Updated dependencies [3fe00ec]
  - @yolk-sdk/agent@0.1.0-canary.141

## 0.1.0-canary.140

### Patch Changes

- Updated dependencies [8998b9e]
  - @yolk-sdk/agent@0.1.0-canary.140

## 0.1.0-canary.139

### Patch Changes

- 7c3a30d: Upgrade the coordinated Effect runtime and platform dependencies to Effect 4.1.4 (patch releases of Effect 4.1). Hosts must move `effect` and the coordinated `@effect/*` runtime packages to 4.1.4 together with Yolk. Yolk APIs are unchanged.
- Updated dependencies [7c3a30d]
  - @yolk-sdk/agent@0.1.0-canary.139

## 0.1.0-canary.138

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.138

## 0.1.0-canary.137

### Patch Changes

- Updated dependencies [41ba67b]
  - @yolk-sdk/agent@0.1.0-canary.137

## 0.1.0-canary.136

### Patch Changes

- Updated dependencies [12dfd4e]
  - @yolk-sdk/agent@0.1.0-canary.136

## 0.1.0-canary.135

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.135

## 0.1.0-canary.134

### Patch Changes

- dc74275: Advance in lockstep with `@yolk-sdk/agent`, whose tool argument validation errors now name a number or boolean the model sent as a JSON string, with the literal to send instead. The tools of `@yolk-sdk/connectors`, `@yolk-sdk/knowledge`, `@yolk-sdk/sandbox` and `@yolk-sdk/files` already append that hint, so their errors gain the line. These packages have no direct changes in this release.
- Updated dependencies [21fd3fe]
  - @yolk-sdk/agent@0.1.0-canary.134

## 0.1.0-canary.133

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.133

## 0.1.0-canary.132

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.132

## 0.1.0-canary.131

### Patch Changes

- 6e9bd7d: Advance in lockstep with `@yolk-sdk/agent`, whose providers now fail a returned tool call with an empty or padded id or name as a typed `invalid_response` instead of a defect, and `@yolk-sdk/vercel-workflows`, whose `TestWorkflowWorld` now stores step errors through the platform's serializer and records unstorable ones in `inspect(runId).unstorableStepErrors`. These packages have no direct changes in this release.
- Updated dependencies [59c9747]
  - @yolk-sdk/agent@0.1.0-canary.131

## 0.1.0-canary.130

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.130

## 0.1.0-canary.129

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.129

## 0.1.0-canary.128

### Patch Changes

- cae5998: Advance in lockstep with `@yolk-sdk/connectors`, which adds Microsoft Teams chats, channels, meeting lookup and transcripts to `@yolk-sdk/connectors/microsoft`. These packages have no direct changes in this release.
- Updated dependencies [cae5998]
  - @yolk-sdk/agent@0.1.0-canary.128

## 0.1.0-canary.127

### Patch Changes

- 5a12835: Advance in lockstep with `@yolk-sdk/connectors`, which adds SharePoint site search, site drive listing and sharing-link resolution to `@yolk-sdk/connectors/microsoft`. These packages have no direct changes in this release.
- Updated dependencies [5a12835]
  - @yolk-sdk/agent@0.1.0-canary.127

## 0.1.0-canary.126

### Patch Changes

- 74c1fe5: Advance in lockstep with `@yolk-sdk/agent`, `@yolk-sdk/codemode`, `@yolk-sdk/mcp` and `@yolk-sdk/connectors`, which adopt typed tool results (ADR 0013); `@yolk-sdk/connectors` also adds the Kie connector. These packages have no direct changes in this release.
- Updated dependencies [bcb26c8]
  - @yolk-sdk/agent@0.1.0-canary.126

## 0.1.0-canary.125

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.125

## 0.1.0-canary.124

### Patch Changes

- 6a1c1d4: Upgrade the coordinated Effect runtime and platform dependencies to Effect 4.1.2. Hosts must use the matching Effect version, and adopt Effect 4.1's own breaking changes where their code uses the affected APIs (`effect/Crypto`, `HttpClientRequest.method` as `string`, `KeyValueStore`, `FileSystem.make`, `ChildProcess` templates, `McpServer` registrations). `@effect/platform-node` 4.1 requires `ws` ^8.22.1; dedupe `ws` if a Workflow build reports duplicate step ids.

  Tool JSON Schemas generated from Effect schemas are flatter: Effect 4.1 merges a nested `anyOf` into its parent and no longer duplicates a named definition used by both a required and an optional property. What a schema admits is unchanged, and the `yolk:null-means-omitted` marker still tells the codec-added `null` from a `Schema.NullOr` `null`. Hosts that list tools over MCP serve changed tool schemas once, so grants keyed on a tool snapshot digest return to their default for the affected tools.

- Updated dependencies [6a1c1d4]
- Updated dependencies [4f6cd82]
  - @yolk-sdk/agent@0.1.0-canary.124

## 0.1.0-canary.123

### Patch Changes

- Updated dependencies [fc21cd8]
  - @yolk-sdk/agent@0.1.0-canary.123

## 0.1.0-canary.122

### Patch Changes

- 6d9787f: Advance in lockstep with `@yolk-sdk/connectors`, whose action inputs now advertise only finite numbers (integer counts and page sizes of at least 1, some with upper bounds, and finite GitHub issue-field numbers and Fortnox nullable amounts). These packages have no direct changes in this release.
- Updated dependencies [6d9787f]
  - @yolk-sdk/agent@0.1.0-canary.122

## 0.1.0-canary.121

### Patch Changes

- 59d338d: Advance in lockstep with `@yolk-sdk/mcp`, whose `makeMcpToolServer().handleHttpRequest` now finishes every exchange before it returns, so no tool call runs after the caller's scope has closed. These packages have no direct changes in this release.
- Updated dependencies [59d338d]
  - @yolk-sdk/agent@0.1.0-canary.121

## 0.1.0-canary.120

### Patch Changes

- 79595fc: Advance in lockstep with `@yolk-sdk/agent`, which now shows Claude (compatibility mode) the real type of `Schema.optional` tool params instead of an unconstrained value. These packages have no direct changes in this release.
- Updated dependencies [a9eee1b]
  - @yolk-sdk/agent@0.1.0-canary.120

## 0.1.0-canary.119

### Patch Changes

- Updated dependencies [67cfa52]
  - @yolk-sdk/agent@0.1.0-canary.119

## 0.1.0-canary.118

### Patch Changes

- f7f6d58: Republish every public package in lockstep after an incomplete `0.1.0-canary.117` publish: npm held `@yolk-sdk/extractors@0.1.0-canary.117`, so `@yolk-sdk/extractors`, `@yolk-sdk/pool`, `@yolk-sdk/sandbox` and `@yolk-sdk/vercel-workflows` were never published at that version. This release contains no implementation changes beyond `0.1.0-canary.117`; install this version (with all `@yolk-sdk/*` packages on it) instead of `0.1.0-canary.117`.
- Updated dependencies [f7f6d58]
  - @yolk-sdk/agent@0.1.0-canary.118

## 0.1.0-canary.117

### Patch Changes

- 47827d8: Advance unchanged public packages in lockstep with the `@yolk-sdk/connectors` fix for email attachments above ~3 MB (the attachment base64 is no longer pattern-checked) and the one-copy byte decoding and new `base64ToBytes` in `@yolk-sdk/agent`. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [190c928]
  - @yolk-sdk/agent@0.1.0-canary.117

## 0.1.0-canary.116

### Minor Changes

- 995762e: New package `@yolk-sdk/pool`: subscription account pools (ADR 0011). One `LLMProvider` over several accounts of one provider, the in-process counterpart of CLIProxyAPI with the `expiring-first` scheduler plugin.

  - `makePool({ id, accounts, store, maxAgeMs?, reservePercent? })` returns `{ id, provider, recordReading, state }`. Each request goes to the account whose longest applicable usage window resets soonest and still has quota (readings within `maxAgeMs`, default 30 minutes; model-scoped windows apply only to their models; windows without a length, such as OpenCode Go's month, block a used-up account but never rank); when no account is usable by a fresh reading the route stays on its pinned account, else fill-first (highest priority, then lowest id), skipping accounts a fresh reading shows used up unless nothing else is left. A window that reports only `resetsAfterSeconds` resets that long after its reading. A request without a model id fails `validation_error`.
  - Failover before the first event, only for account-scoped failures (`poolFailureCooldown`): a `rate_limit` with `quotaResetsAtMs` or a `Retry-After` of at least 30 minutes cools the account down until then, `auth` for 30 minutes, and the same request moves to the next account. Hints that are not finite or are more than a year ahead (`poolMaxCooldownMs`) are not trusted. Other failures, and failures after an event, reach the caller unchanged so the loop's retry handles them. With every account out the pool fails `rate_limit`, `retryable: false`, with the earliest quota reset (an auth-only outage fails `auth`).
  - A quota cooldown clears when a fresh reading taken after it began shows quota left on every account-wide window (a spent limit reset).
  - `@yolk-sdk/pool/store`: the `PoolStoreApi` port (pins per pool and route with compare-and-set, one cooldown per account keeping the later end and, on a tie, the later start, latest reading per account), `makeMemoryPoolStore`, and `poolStoreContract` cases for host implementations. Store failures never fail a request.
  - Pure `rankPool`, `staleQuotaCooldowns`, `poolReadingFromSnapshot`, and `poolRoute`; Schemas `PoolAccountId`, `PoolPin`, `PoolQuotaCooldown`, `PoolAuthCooldown`, `PoolCooldown`; errors `PoolConfigError`, `PoolStoreError`, `PoolUnknownAccountError`.

### Patch Changes

- 02953b4: Upgrade the coordinated Effect runtime and platform dependencies to Effect 4.0.5. Hosts must use the matching Effect version.

  Effect 4.0.5 drops a typed failure when an interruption skipped its recovery handler, so a connector conformance run interrupted while a case's cleanup fails, a write's outcome is unknown, or a cleanup is refused now ends interrupt-only instead of with the case's error. The problem still reaches `ConformanceCleanupReporter`. See the migration guide.

- Updated dependencies [02953b4]
- Updated dependencies [995762e]
  - @yolk-sdk/agent@0.1.0-canary.116
