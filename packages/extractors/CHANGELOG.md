# @yolk-sdk/extractors

## 0.1.0-canary.202

### Patch Changes

- Advance in lockstep with `@yolk-sdk/mcp`. No code changes in this package.
- Updated dependencies
  - @yolk-sdk/knowledge@0.1.0-canary.202

## 0.1.0-canary.201

### Patch Changes

- Advance in lockstep with `@yolk-sdk/agent`, `@yolk-sdk/codemode` and `@yolk-sdk/connectors`. No code changes in this package.
- Updated dependencies
  - @yolk-sdk/knowledge@0.1.0-canary.201

## 0.1.0-canary.200

### Patch Changes

- Advance in lockstep with `@yolk-sdk/mcp`, which is now built on Effect's own MCP client and server. No code changes in this package.
- Updated dependencies
  - @yolk-sdk/knowledge@0.1.0-canary.200

## 0.1.0-canary.199

### Patch Changes

- bfd7086: Advance in lockstep with `@yolk-sdk/connectors`, which adds a person's Telegram account. No code changes in this package.
- Updated dependencies [bfd7086]
  - @yolk-sdk/knowledge@0.1.0-canary.199

## 0.1.0-canary.198

### Patch Changes

- 59202c5: Advance in lockstep with `@yolk-sdk/agent` and `@yolk-sdk/vercel-workflows`, whose saved names are now the names in code, and with `@yolk-sdk/connectors`, whose Gmail reply drafts answer the sender. No code changes in this package.
- Updated dependencies [59202c5]
  - @yolk-sdk/knowledge@0.1.0-canary.198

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
  - @yolk-sdk/knowledge@0.1.0-canary.197

## 0.1.0-canary.196

### Patch Changes

- cd67f2f: Advance in lockstep with Fastmail scheduled sends. No code changes in these packages.
- Updated dependencies [cd67f2f]
  - @yolk-sdk/knowledge@0.1.0-canary.196

## 0.1.0-canary.195

### Patch Changes

- 09de63b: Test against Effect 4.2.2, a patch release of Effect 4.2. The peer range stays `~4.2.0`, so hosts can
  move `effect` and the coordinated `@effect/*` packages to 4.2.2 on their own. Yolk APIs are unchanged.
- Updated dependencies [09de63b]
  - @yolk-sdk/knowledge@0.1.0-canary.195

## 0.1.0-canary.194

### Patch Changes

- 6f37c0c: Advance in lockstep with the media size wording and the stricter Fastmail folder check. No code
  changes in these packages.
- Updated dependencies [6f37c0c]
  - @yolk-sdk/knowledge@0.1.0-canary.194

## 0.1.0-canary.193

### Patch Changes

- 7102326: Advance in lockstep with the agent compaction budgets and the reviewed Fastmail sending. No direct
  changes.
- Updated dependencies [7102326]
  - @yolk-sdk/knowledge@0.1.0-canary.193

## 0.1.0-canary.192

### Patch Changes

- 9b7835b: Advance in lockstep with the agent chat replay and provider stop reason updates, the code mode
  stack formatting fix and the optional Vercel Sandbox peer. No direct changes.
- Updated dependencies [9b7835b]
  - @yolk-sdk/knowledge@0.1.0-canary.192

## 0.1.0-canary.191

### Patch Changes

- 1d59be9: Advance in lockstep with the Fastmail connector fixes. No direct changes.
- Updated dependencies [1d59be9]
  - @yolk-sdk/knowledge@0.1.0-canary.191

## 0.1.0-canary.190

### Patch Changes

- 016ae81: Advance in lockstep with the Fastmail connector and emulator. No direct changes.
- Updated dependencies [016ae81]
  - @yolk-sdk/knowledge@0.1.0-canary.190

## 0.1.0-canary.189

### Patch Changes

- 48d5f98: Advance in lockstep with microphone input turns in `@yolk-sdk/agent`. No direct changes.
- Updated dependencies [48d5f98]
  - @yolk-sdk/knowledge@0.1.0-canary.189

## 0.1.0-canary.188

### Patch Changes

- 01e42da: Advance in lockstep with the Gmail multipart fix in `@yolk-sdk/connectors`. No direct changes.
- Updated dependencies [01e42da]
  - @yolk-sdk/knowledge@0.1.0-canary.188

## 0.1.0-canary.187

### Patch Changes

- a823dcf: Advance in lockstep with the stateless HTTP discovery fix in `@yolk-sdk/mcp`. No direct changes.
- Updated dependencies [a823dcf]
  - @yolk-sdk/knowledge@0.1.0-canary.187

## 0.1.0-canary.186

### Patch Changes

- 172a49c: Advance in lockstep with the Anthropic response diagnostics in `@yolk-sdk/agent`.
- Updated dependencies [172a49c]
  - @yolk-sdk/knowledge@0.1.0-canary.186

## 0.1.0-canary.185

### Patch Changes

- a33be84: Advance in lockstep with the DeepSeek tool argument fix in `@yolk-sdk/agent`. No direct changes.
- Updated dependencies [a33be84]
  - @yolk-sdk/knowledge@0.1.0-canary.185

## 0.1.0-canary.184

### Patch Changes

- @yolk-sdk/knowledge@0.1.0-canary.184

## 0.1.0-canary.183

### Patch Changes

- @yolk-sdk/knowledge@0.1.0-canary.183

## 0.1.0-canary.182

### Patch Changes

- @yolk-sdk/knowledge@0.1.0-canary.182

## 0.1.0-canary.181

### Patch Changes

- @yolk-sdk/knowledge@0.1.0-canary.181

## 0.1.0-canary.180

### Patch Changes

- @yolk-sdk/knowledge@0.1.0-canary.180

## 0.1.0-canary.179

### Patch Changes

- @yolk-sdk/knowledge@0.1.0-canary.179

## 0.1.0-canary.178

### Minor Changes

- 81966e5: Breaking (0.x minor): Effect 4.2.0, and `effect` is now a peer dependency. Every package moves from an exact `effect@4.1.7` dependency to the peer range `~4.2.0` (tested on 4.2.0): the host installs `effect` and every package shares that copy. Effect patch releases satisfy the range; a new Effect minor needs a new Yolk release, because Yolk calls Effect's unstable `http`, `process`, and `socket` modules. Hosts that pin `effect@4.1.7` must move to 4.2: npm fails the install with ERESOLVE, and pnpm warns about the unmet peer. `@yolk-sdk/mcp` takes `@effect/platform-node` as an optional peer (`~4.2.0`): hosts that import `@yolk-sdk/mcp/client/node` install it at the same version as `effect`. `@effect/platform-node` 4.2.0 needs `ws` ^8.23.1; dedupe `ws` if a Workflow build reports duplicate step ids. Adopt Effect 4.2's own breaking changes where host code uses the affected APIs (`ChildProcessSpawner.makeHandle` needs `exitStatus`, `Cookies.cookies` is an array, `HttpClient.withRateLimiter` error type, `FileSystem.glob`, `Yaml.parse`, `RpcServer.layerProtocolStdio()`, `Pool.Stats.acquiring`, `Toolkit.HandlerContext.modelOutput`, `SystemErrorTag` `DirectoryNotEmpty`), and move `@effect/opentelemetry` hosts to the OpenTelemetry SDK v3. Yolk APIs are unchanged; see the canary.178 migration notes.

### Patch Changes

- Updated dependencies [81966e5]
  - @yolk-sdk/knowledge@0.1.0-canary.178

## 0.1.0-canary.177

### Patch Changes

- Advance in lockstep with `@yolk-sdk/agent` (precomputed tool JSON Schemas: `makeToolWithJsonSchemas`, `precomputeToolJsonSchemas`, `makeTool`'s `precomputedJsonSchemas`). These packages have no direct changes in this release.
- Updated dependencies
  - @yolk-sdk/knowledge@0.1.0-canary.177

## 0.1.0-canary.176

### Patch Changes

- Advance in lockstep with `@yolk-sdk/agent`, `@yolk-sdk/codemode` and `@yolk-sdk/files` (streamed tool arguments: a code mode script's long `file_save` content reaches the host as a stream, ADR 0022). These packages have no direct changes in this release.
- Updated dependencies
  - @yolk-sdk/knowledge@0.1.0-canary.176

## 0.1.0-canary.175

### Patch Changes

- Advance in lockstep with `@yolk-sdk/connectors` (Dropbox and OneDrive upload sessions past the single upload; `email.get_message` says attachment sizes may be estimates) and `@yolk-sdk/mcp` (`McpResultFileSink.minStreamedTextChars`, a streamed text's own threshold). These packages have no direct changes in this release.
- Updated dependencies
  - @yolk-sdk/knowledge@0.1.0-canary.175

## 0.1.0-canary.174

### Patch Changes

- Advance in lockstep with `@yolk-sdk/connectors` (outgoing email streams: streamed MIME, Gmail send and draft twins, Outlook attachment ranges from a stream). These packages have no direct changes in this release.
- Updated dependencies
  - @yolk-sdk/knowledge@0.1.0-canary.174

## 0.1.0-canary.173

### Patch Changes

- Advance in lockstep with `@yolk-sdk/agent`, `@yolk-sdk/files` and `@yolk-sdk/connectors` (outgoing bytes stream: `FileStoreApi.stream`, `putStream`, `ObjectStorageApi.getStream`, `requestStream`, streamed Dropbox/OneDrive upload bodies) and `@yolk-sdk/mcp` (large remote result files and texts streamed into a host sink). These packages have no direct changes in this release.
- Updated dependencies
  - @yolk-sdk/knowledge@0.1.0-canary.173

## 0.1.0-canary.172

### Patch Changes

- Advance in lockstep with `@yolk-sdk/agent` (`FileStored` `view`: a stored file shown to the model by a `Ref` to its `fileId`, without its bytes). These packages have no direct changes in this release.
- Updated dependencies
  - @yolk-sdk/knowledge@0.1.0-canary.172

## 0.1.0-canary.171

### Minor Changes

- 3a47645: `FileExtractorOptions.loadMammoth` loads mammoth in the calling thread for DOCX, as `loadSheetJs` does for SheetJS: only with `isolation: 'none'` (any other isolation is a defect when the layer is built), defaulting to a lazy `import('mammoth')`. A host can pass mammoth's browser build, which reads the archive from `arrayBuffer` only. `MammothLoader` and `MammothModule` are exported from `@yolk-sdk/extractors/node`.

### Patch Changes

- Updated dependencies
  - @yolk-sdk/knowledge@0.1.0-canary.171

## 0.1.0-canary.170

### Patch Changes

- Advance in lockstep with `@yolk-sdk/connectors`, which now streams Gmail and Outlook attachments and Notion, Telegram and Fortnox files so a host never holds one whole. These packages have no direct changes in this release.
- Updated dependencies
  - @yolk-sdk/knowledge@0.1.0-canary.170

## 0.1.0-canary.169

### Patch Changes

- 5752c3c: Advance in lockstep with `@yolk-sdk/agent` and `@yolk-sdk/vercel-workflows`: in `@yolk-sdk/agent`, the chat projection no longer leaves a stuck tool card and every terminal settles the stream, a denial under another approval id wins over an exact approval, and a failed tool-ledger heartbeat retries sooner; in `@yolk-sdk/vercel-workflows/cloudflare`, a run object's alarm keeps the earliest wake-up. These packages have no direct changes in this release.
- Updated dependencies [5752c3c]
  - @yolk-sdk/knowledge@0.1.0-canary.169

## 0.1.0-canary.168

### Patch Changes

- 3db34d8: Advance in lockstep with `@yolk-sdk/agent`: a typed tool can now return a file it already stored without its bytes (`FileStored`, checked with the file store's `head`). These packages have no direct changes in this release.
- Updated dependencies [3db34d8]
  - @yolk-sdk/knowledge@0.1.0-canary.168

## 0.1.0-canary.167

### Patch Changes

- b26568e: Upgrade the coordinated Effect runtime and platform dependencies to Effect 4.1.7 (patch releases of Effect 4.1). Every package now depends on exactly `effect@4.1.7` (was 4.1.5), so hosts must move `effect` and the coordinated `@effect/*` runtime packages to 4.1.7 together with Yolk to keep one Effect copy. `@effect/platform-node` 4.1.7 needs `ws` ^8.23.0; dedupe `ws` if a Workflow build reports duplicate step ids. Yolk APIs are unchanged.
- Updated dependencies [b26568e]
  - @yolk-sdk/knowledge@0.1.0-canary.167

## 0.1.0-canary.166

### Patch Changes

- 42816bb: Extract `.docx` text where mammoth's browser build is resolved, such as Cloudflare Workers under Vite. Its browser unzip reads only `arrayBuffer`, so every DOCX failed there with "Could not extract DOCX text" (cause "Could not find file in options"). The extractor now gives mammoth the stored archive as both `buffer` (Node) and `arrayBuffer` (browser).
- Updated dependencies [17616b8]
  - @yolk-sdk/knowledge@0.1.0-canary.166

## 0.1.0-canary.165

### Patch Changes

- 76a643f: Advance in lockstep with `@yolk-sdk/agent`: its new `@yolk-sdk/agent/chat` subpath is the chat projection without React, an event's cost no longer grows with the chat's history, the projection's state has Effect Schemas, and `seenEventIds` is an Effect `HashSet`. These packages have no direct changes in this release.
- Updated dependencies [76a643f]
  - @yolk-sdk/knowledge@0.1.0-canary.165

## 0.1.0-canary.164

### Patch Changes

- 338a76f: Advance in lockstep with `@yolk-sdk/vercel-workflows`: its Cloudflare runtime can prepare a run's object before the run starts (`prepareRun`, `startWithRunId`, `registerRunPreloads`). These packages have no direct changes in this release.
- Updated dependencies [338a76f]
  - @yolk-sdk/knowledge@0.1.0-canary.164

## 0.1.0-canary.163

### Patch Changes

- f4b28c7: Advance in lockstep with `@yolk-sdk/vercel-workflows` and `@yolk-sdk/codemode`: Workflow `executionId`s must be unique per execution of a step body, cancelled Cloudflare runs abort their running steps (`getStepSignal()`) and settle, and Cloudflare code mode keeps the output a script sent before hitting its CPU limit. These packages have no direct changes in this release.
- Updated dependencies [f4b28c7]
  - @yolk-sdk/knowledge@0.1.0-canary.163

## 0.1.0-canary.162

### Patch Changes

- aab270f: Advance in lockstep with `@yolk-sdk/codemode`, which upgrades its script engine to `@earendil-works/pi-codemode` 1.6.0 (frozen built-ins, output limits, constraint tags in tool declarations). These packages have no direct changes in this release.
- Updated dependencies [aab270f]
  - @yolk-sdk/knowledge@0.1.0-canary.162

## 0.1.0-canary.161

### Patch Changes

- 34b7f96: Advance in lockstep with `@yolk-sdk/codemode`: `readOnlyNestedCallGate` can admit model-invoking reads such as `classify` through `admitModelCall`. These packages have no direct changes in this release.
- Updated dependencies [34b7f96]
  - @yolk-sdk/knowledge@0.1.0-canary.161

## 0.1.0-canary.160

### Patch Changes

- d55175d: Advance in lockstep with `@yolk-sdk/agent` and `@yolk-sdk/codemode`: hosts can run code mode scripts outside a model turn (`runCodeModeScript` over `ResolvedToolSet.nestedExecutor`), gate them to reads (`readOnlyNestedCallGate`), mark tools that call a model (`invokesModel`), and render annotated host messages from chat items. These packages have no direct changes in this release.
- Updated dependencies [d55175d]
  - @yolk-sdk/knowledge@0.1.0-canary.160

## 0.1.0-canary.159

### Patch Changes

- 0e5d1ac: Advance in lockstep with `@yolk-sdk/agent`, `@yolk-sdk/codemode`, `@yolk-sdk/harness` and `@yolk-sdk/vercel-workflows`: tool results can mark their nested usage incomplete (`ToolResult.usageIncomplete`), and durable model events name their execution's turn (`executionTurn`) so a client rebuilt from a snapshot mid-turn starts that turn. These packages have no direct changes in this release.
- Updated dependencies [0e5d1ac]
  - @yolk-sdk/knowledge@0.1.0-canary.159

## 0.1.0-canary.158

### Patch Changes

- d4141e3: Advance in lockstep with `@yolk-sdk/connectors`, which adds Fortnox bookkeeping actions (financial years, accounts, voucher series, vouchers, voucher file connections, and SIE files). These packages have no direct changes in this release.
- Updated dependencies [d4141e3]
  - @yolk-sdk/knowledge@0.1.0-canary.158

## 0.1.0-canary.157

### Patch Changes

- 7892f30: Advance in lockstep with `@yolk-sdk/connectors`, whose Fortnox supplier invoice reads now accept the JSON forms Fortnox sends beyond its OpenAPI types, and whose Fortnox reads fail an amount past the double range as `validation_failed`. These packages have no direct changes in this release.
- Updated dependencies [7892f30]
  - @yolk-sdk/knowledge@0.1.0-canary.157

## 0.1.0-canary.156

### Patch Changes

- @yolk-sdk/knowledge@0.1.0-canary.156

## 0.1.0-canary.155

### Patch Changes

- d4d8714: Upgrade the coordinated Effect runtime and platform dependencies to Effect 4.1.5 (patch releases of Effect 4.1). Hosts must move `effect` and the coordinated `@effect/*` runtime packages to 4.1.5 together with Yolk. Yolk APIs are unchanged.
- Updated dependencies [d4d8714]
  - @yolk-sdk/knowledge@0.1.0-canary.155

## 0.1.0-canary.154

### Patch Changes

- Updated dependencies [07baee0]
  - @yolk-sdk/knowledge@0.1.0-canary.154

## 0.1.0-canary.153

### Patch Changes

- Updated dependencies [42168ba]
  - @yolk-sdk/knowledge@0.1.0-canary.153

## 0.1.0-canary.152

### Patch Changes

- Updated dependencies [3b47dce]
  - @yolk-sdk/knowledge@0.1.0-canary.152

## 0.1.0-canary.151

### Patch Changes

- @yolk-sdk/knowledge@0.1.0-canary.151

## 0.1.0-canary.150

### Patch Changes

- @yolk-sdk/knowledge@0.1.0-canary.150

## 0.1.0-canary.149

### Patch Changes

- @yolk-sdk/knowledge@0.1.0-canary.149

## 0.1.0-canary.148

### Patch Changes

- @yolk-sdk/knowledge@0.1.0-canary.148

## 0.1.0-canary.147

### Patch Changes

- @yolk-sdk/knowledge@0.1.0-canary.147

## 0.1.0-canary.146

### Patch Changes

- @yolk-sdk/knowledge@0.1.0-canary.146

## 0.1.0-canary.145

### Patch Changes

- @yolk-sdk/knowledge@0.1.0-canary.145

## 0.1.0-canary.144

### Patch Changes

- 6afa1c5: Advance in lockstep with `@yolk-sdk/sandbox`, which adds a Cloudflare Containers backend (`@yolk-sdk/sandbox/cloudflare`). These packages have no direct changes in this release.
- Updated dependencies [6afa1c5]
  - @yolk-sdk/knowledge@0.1.0-canary.144

## 0.1.0-canary.143

### Patch Changes

- @yolk-sdk/knowledge@0.1.0-canary.143

## 0.1.0-canary.142

### Patch Changes

- 8a3c032: Advance in lockstep with `@yolk-sdk/vercel-workflows` and `@yolk-sdk/codemode`, which add Cloudflare Workers runtimes (`@yolk-sdk/vercel-workflows/cloudflare*` and `@yolk-sdk/codemode/cloudflare`). These packages have no direct changes in this release.
- Updated dependencies [8a3c032]
  - @yolk-sdk/knowledge@0.1.0-canary.142

## 0.1.0-canary.141

### Patch Changes

- @yolk-sdk/knowledge@0.1.0-canary.141

## 0.1.0-canary.140

### Patch Changes

- @yolk-sdk/knowledge@0.1.0-canary.140

## 0.1.0-canary.139

### Patch Changes

- 7c3a30d: Upgrade the coordinated Effect runtime and platform dependencies to Effect 4.1.4 (patch releases of Effect 4.1). Hosts must move `effect` and the coordinated `@effect/*` runtime packages to 4.1.4 together with Yolk. Yolk APIs are unchanged.
- Updated dependencies [7c3a30d]
  - @yolk-sdk/knowledge@0.1.0-canary.139

## 0.1.0-canary.138

### Patch Changes

- @yolk-sdk/knowledge@0.1.0-canary.138

## 0.1.0-canary.137

### Patch Changes

- @yolk-sdk/knowledge@0.1.0-canary.137

## 0.1.0-canary.136

### Patch Changes

- @yolk-sdk/knowledge@0.1.0-canary.136

## 0.1.0-canary.135

### Patch Changes

- @yolk-sdk/knowledge@0.1.0-canary.135

## 0.1.0-canary.134

### Patch Changes

- dc74275: Advance in lockstep with `@yolk-sdk/agent`, whose tool argument validation errors now name a number or boolean the model sent as a JSON string, with the literal to send instead. The tools of `@yolk-sdk/connectors`, `@yolk-sdk/knowledge`, `@yolk-sdk/sandbox` and `@yolk-sdk/files` already append that hint, so their errors gain the line. These packages have no direct changes in this release.
- Updated dependencies [dc74275]
  - @yolk-sdk/knowledge@0.1.0-canary.134

## 0.1.0-canary.133

### Patch Changes

- @yolk-sdk/knowledge@0.1.0-canary.133

## 0.1.0-canary.132

### Patch Changes

- @yolk-sdk/knowledge@0.1.0-canary.132

## 0.1.0-canary.131

### Patch Changes

- 6e9bd7d: Advance in lockstep with `@yolk-sdk/agent`, whose providers now fail a returned tool call with an empty or padded id or name as a typed `invalid_response` instead of a defect, and `@yolk-sdk/vercel-workflows`, whose `TestWorkflowWorld` now stores step errors through the platform's serializer and records unstorable ones in `inspect(runId).unstorableStepErrors`. These packages have no direct changes in this release.
- Updated dependencies [6e9bd7d]
  - @yolk-sdk/knowledge@0.1.0-canary.131

## 0.1.0-canary.130

### Patch Changes

- @yolk-sdk/knowledge@0.1.0-canary.130

## 0.1.0-canary.129

### Patch Changes

- @yolk-sdk/knowledge@0.1.0-canary.129

## 0.1.0-canary.128

### Patch Changes

- cae5998: Advance in lockstep with `@yolk-sdk/connectors`, which adds Microsoft Teams chats, channels, meeting lookup and transcripts to `@yolk-sdk/connectors/microsoft`. These packages have no direct changes in this release.
- Updated dependencies [cae5998]
  - @yolk-sdk/knowledge@0.1.0-canary.128

## 0.1.0-canary.127

### Patch Changes

- 5a12835: Advance in lockstep with `@yolk-sdk/connectors`, which adds SharePoint site search, site drive listing and sharing-link resolution to `@yolk-sdk/connectors/microsoft`. These packages have no direct changes in this release.
- Updated dependencies [5a12835]
  - @yolk-sdk/knowledge@0.1.0-canary.127

## 0.1.0-canary.126

### Patch Changes

- 74c1fe5: Advance in lockstep with `@yolk-sdk/agent`, `@yolk-sdk/codemode`, `@yolk-sdk/mcp` and `@yolk-sdk/connectors`, which adopt typed tool results (ADR 0013); `@yolk-sdk/connectors` also adds the Kie connector. These packages have no direct changes in this release.
- Updated dependencies [74c1fe5]
  - @yolk-sdk/knowledge@0.1.0-canary.126

## 0.1.0-canary.125

### Patch Changes

- @yolk-sdk/knowledge@0.1.0-canary.125

## 0.1.0-canary.124

### Patch Changes

- 6a1c1d4: Upgrade the coordinated Effect runtime and platform dependencies to Effect 4.1.2. Hosts must use the matching Effect version, and adopt Effect 4.1's own breaking changes where their code uses the affected APIs (`effect/Crypto`, `HttpClientRequest.method` as `string`, `KeyValueStore`, `FileSystem.make`, `ChildProcess` templates, `McpServer` registrations). `@effect/platform-node` 4.1 requires `ws` ^8.22.1; dedupe `ws` if a Workflow build reports duplicate step ids.

  Tool JSON Schemas generated from Effect schemas are flatter: Effect 4.1 merges a nested `anyOf` into its parent and no longer duplicates a named definition used by both a required and an optional property. What a schema admits is unchanged, and the `yolk:null-means-omitted` marker still tells the codec-added `null` from a `Schema.NullOr` `null`. Hosts that list tools over MCP serve changed tool schemas once, so grants keyed on a tool snapshot digest return to their default for the affected tools.

- Updated dependencies [6a1c1d4]
  - @yolk-sdk/knowledge@0.1.0-canary.124

## 0.1.0-canary.123

### Patch Changes

- @yolk-sdk/knowledge@0.1.0-canary.123

## 0.1.0-canary.122

### Patch Changes

- 6d9787f: Advance in lockstep with `@yolk-sdk/connectors`, whose action inputs now advertise only finite numbers (integer counts and page sizes of at least 1, some with upper bounds, and finite GitHub issue-field numbers and Fortnox nullable amounts). These packages have no direct changes in this release.
- Updated dependencies [6d9787f]
  - @yolk-sdk/knowledge@0.1.0-canary.122

## 0.1.0-canary.121

### Patch Changes

- 59d338d: Advance in lockstep with `@yolk-sdk/mcp`, whose `makeMcpToolServer().handleHttpRequest` now finishes every exchange before it returns, so no tool call runs after the caller's scope has closed. These packages have no direct changes in this release.
- Updated dependencies [59d338d]
  - @yolk-sdk/knowledge@0.1.0-canary.121

## 0.1.0-canary.120

### Patch Changes

- 79595fc: Advance in lockstep with `@yolk-sdk/agent`, which now shows Claude (compatibility mode) the real type of `Schema.optional` tool params instead of an unconstrained value. These packages have no direct changes in this release.
- Updated dependencies [79595fc]
  - @yolk-sdk/knowledge@0.1.0-canary.120

## 0.1.0-canary.119

### Patch Changes

- @yolk-sdk/knowledge@0.1.0-canary.119

## 0.1.0-canary.118

### Patch Changes

- f7f6d58: Republish every public package in lockstep after an incomplete `0.1.0-canary.117` publish: npm held `@yolk-sdk/extractors@0.1.0-canary.117`, so `@yolk-sdk/extractors`, `@yolk-sdk/pool`, `@yolk-sdk/sandbox` and `@yolk-sdk/vercel-workflows` were never published at that version. This release contains no implementation changes beyond `0.1.0-canary.117`; install this version (with all `@yolk-sdk/*` packages on it) instead of `0.1.0-canary.117`.
- Updated dependencies [f7f6d58]
  - @yolk-sdk/knowledge@0.1.0-canary.118

## 0.1.0-canary.117

### Patch Changes

- 47827d8: Advance unchanged public packages in lockstep with the `@yolk-sdk/connectors` fix for email attachments above ~3 MB (the attachment base64 is no longer pattern-checked) and the one-copy byte decoding and new `base64ToBytes` in `@yolk-sdk/agent`. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [47827d8]
  - @yolk-sdk/knowledge@0.1.0-canary.117

## 0.1.0-canary.116

### Patch Changes

- 02953b4: Upgrade the coordinated Effect runtime and platform dependencies to Effect 4.0.5. Hosts must use the matching Effect version.

  Effect 4.0.5 drops a typed failure when an interruption skipped its recovery handler, so a connector conformance run interrupted while a case's cleanup fails, a write's outcome is unknown, or a cleanup is refused now ends interrupt-only instead of with the case's error. The problem still reaches `ConformanceCleanupReporter`. See the migration guide.

- Updated dependencies [02953b4]
  - @yolk-sdk/knowledge@0.1.0-canary.116

## 0.1.0-canary.115

### Patch Changes

- e662c70: Advance unchanged public packages in lockstep with `@yolk-sdk/agent`, which now reports one typed `AgentStatus` per run and per subagent (ADR 0010). These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [e662c70]
  - @yolk-sdk/knowledge@0.1.0-canary.115

## 0.1.0-canary.114

### Patch Changes

- e2de782: Advance unchanged public packages in lockstep with the file claim check (ADR 0009): agents move
  files between tools by `fileId`, and the new `@yolk-sdk/files` package provides the object-storage
  file store and file tools. These packages have no direct implementation changes in this release;
  keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [e2de782]
  - @yolk-sdk/knowledge@0.1.0-canary.114

## 0.1.0-canary.113

### Patch Changes

- 2b74f9c: Advance unchanged public packages in lockstep with `@yolk-sdk/agent`, which now streams Claude thinking summaries and replays signed thinking. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [2b74f9c]
  - @yolk-sdk/knowledge@0.1.0-canary.113

## 0.1.0-canary.112

### Patch Changes

- @yolk-sdk/knowledge@0.1.0-canary.112

## 0.1.0-canary.111

### Patch Changes

- a1e32bb: Advance unchanged public packages in lockstep with `@yolk-sdk/codemode`, whose description now tells the model to call known tools without searching again. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [a1e32bb]
  - @yolk-sdk/knowledge@0.1.0-canary.111

## 0.1.0-canary.110

### Patch Changes

- 47e7fb3: Advance unchanged public packages in lockstep with `@yolk-sdk/codemode`, whose `searchTools` hits now include each tool's call signature. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [47e7fb3]
  - @yolk-sdk/knowledge@0.1.0-canary.110

## 0.1.0-canary.109

### Patch Changes

- 8bb8c83: Advance unchanged public packages in lockstep with the `@yolk-sdk/codemode` fix that makes every stageable tool searchable and describable from code mode scripts, including model-callable and deferred ones. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [8bb8c83]
  - @yolk-sdk/knowledge@0.1.0-canary.109

## 0.1.0-canary.108

### Patch Changes

- 013b918: Advance unchanged public packages in lockstep with tool exposure and catalog instructions in `@yolk-sdk/agent` and `@yolk-sdk/codemode` (ADR 0007: deferred tool loading with `tool_search`, stage-only tools, the code mode catalog as a host instruction), deferred loading through `@yolk-sdk/mcp` and `@yolk-sdk/connectors` exposure, and the Claude Code 2.1.299 identity in `@yolk-sdk/agent`. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [013b918]
  - @yolk-sdk/knowledge@0.1.0-canary.108

## 0.1.0-canary.107

### Patch Changes

- d3c2f98: Advance unchanged public packages in lockstep with the Fortnox Developer Portal scopes in `@yolk-sdk/connectors` (91 actions across the article, price, costcenter, payment, offer, print, inbox, settings, and profile scopes), the matching `@yolk-sdk/emulators` Fortnox read routes, and provider prompt caching in `@yolk-sdk/agent` (ADR 0008). These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [d3c2f98]
  - @yolk-sdk/knowledge@0.1.0-canary.107

## 0.1.0-canary.106

### Patch Changes

- @yolk-sdk/knowledge@0.1.0-canary.106

## 0.1.0-canary.105

### Patch Changes

- c1b73d3: Advance unchanged public packages in lockstep with Gmail draft attachments in `@yolk-sdk/connectors` (optional `attachments` on `gmail.draft_compose`, `gmail.draft_update`, and `gmail.draft_reply`) and the matching `@yolk-sdk/emulators` README note: the Google emulator does not emulate the Gmail draft media upload, so a draft with attachments answers its unrecognised 400. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [c1b73d3]
  - @yolk-sdk/knowledge@0.1.0-canary.105

## 0.1.0-canary.104

### Patch Changes

- 31b7e48: Advance unchanged public packages in lockstep with tool change previews in `@yolk-sdk/agent` (one before → after preview for approval-gated calls, shown on direct approvals and staged plan reviews). These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [31b7e48]
  - @yolk-sdk/knowledge@0.1.0-canary.104

## 0.1.0-canary.103

### Patch Changes

- 1d51430: Advance unchanged public packages in lockstep with staged tool plans in `@yolk-sdk/agent` and `@yolk-sdk/codemode` (code mode scripts stage approval-gated tool calls that a person reviews once before they are applied). These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [1d51430]
  - @yolk-sdk/knowledge@0.1.0-canary.103

## 0.1.0-canary.102

### Patch Changes

- b3584f5: Advance unchanged public packages in lockstep with the Gmail draft `multipart/alternative` bodies, the optional draft `contentType`, and the `gmail.get_thread` decoding fix in `@yolk-sdk/connectors`, and the matching Google emulator draft MIME in `@yolk-sdk/emulators`. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [b3584f5]
  - @yolk-sdk/knowledge@0.1.0-canary.102

## 0.1.0-canary.101

### Patch Changes

- 6afe855: Advance unchanged public packages in lockstep with the `gmail.list_threads` thread listing and `metadataHeaders` selections in `@yolk-sdk/connectors` and the matching Google emulator support in `@yolk-sdk/emulators`. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [6afe855]
  - @yolk-sdk/knowledge@0.1.0-canary.101

## 0.1.0-canary.100

### Patch Changes

- 36620a8: Advance unchanged public packages in lockstep with the Google Calendar `sendUpdates` support in `@yolk-sdk/connectors`. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [36620a8]
  - @yolk-sdk/knowledge@0.1.0-canary.100

## 0.1.0-canary.99

### Patch Changes

- 1af11ff: Document the package boundaries in the README, add an install command for knowledge ingestion (`@yolk-sdk/extractors` with `@yolk-sdk/knowledge`), and list the public exports in the Subpaths table, including `extractedFileFormats`, `isOfficeFileFormat`, `minimumSheetJsVersion`, `sheetJsInstallCommand`, `FileExtractionFailureReason`, the `FileExtractorLimits` schema, the `FileExtractorApi` type, and the `./node` types `FileExtractorOptions`, `OfficeArchiveLimits`, and `SheetJsLoader`. The Output table now says that PPTX slides are read by slide part number and that only worksheets get a text section, and the worker timeout note no longer claims a typical parse time.
- Updated dependencies [ee80a4a]
  - @yolk-sdk/knowledge@0.1.0-canary.99

## 0.1.0-canary.98

### Minor Changes

- 9a2a115: Add `@yolk-sdk/extractors` (ADR 0004): bounded text extraction for PDF, DOCX, XLSX, PPTX, CSV, JSON, Markdown, and plain-text files.

  - `@yolk-sdk/extractors` (runtime-portable): `FileInput`, `ExtractedFile`, formats, `fileFormatFor`, `defaultFileExtractorLimits`, `sanitizeExtractedText`, the `FileExtractor` service tag, the `Schema.TaggedError` errors `FileExtractionError` (with an optional `reason`), `UnsupportedFileFormatError`, `OfficeArchiveError`, and `SheetJsUnavailableError`, and the `FileExtractionFailureReason` schema (`resource-limit`, `timeout`, `worker-unavailable`, `worker-failed`, `busy`).
  - `@yolk-sdk/extractors/node`: `FileExtractorLayer`, `makeFileExtractorLayer({ limits?, isolation?, loadSheetJs? })`, `defaultWorkerIsolation`, and the `FileExtractorIsolation` and `WorkerIsolationOptions` types (`maxOldGenerationSizeMb`, `maxYoungGenerationSizeMb`, `stackSizeMb`, `timeoutMs`, `maxConcurrentWorkers`, `maxQueueWaitMs`, `workerUrl`), on unpdf 1.8 (PDF.js 6.1), mammoth 1.13, fflate 0.8, and SheetJS, plus `normalizeOfficeArchive`, which returns a validated, rebuilt archive for storage or other parsers (never SheetJS input). The default limits are: 50 MiB input and expanded archive, 10,000 archive entries, 100 sheets, 100,000 cell visits, 512 Ki characters, and 10,000 hyperlinks. Invalid limits are a defect, including a `maxXlsxTextCharacters` below 62 (too small for the omitted-links marker).
  - Every DOCX, XLSX, and PPTX archive is validated with bounded inflation and rebuilt as a stored archive before parsing. OOXML input missing `[Content_Types].xml` or its main part fails, as do entry names containing `//` and names that differ only in case.
  - SheetJS (`xlsx >=0.20.3`) is an optional peer, loaded lazily and only for XLSX files. Install it from `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`, because npm `xlsx@0.18.5` has CVE-2023-30533 and CVE-2024-22363. A missing or foreign module, a version that is not strict SemVer, or anything below 0.20.3 (including 0.20.3 prereleases) fails with `SheetJsUnavailableError`.
  - PDF, DOCX, XLSX, and PPTX parsing runs in a fresh `worker_threads` worker per extraction (`isolation`, default `'worker'`): 256 MB old generation, 32 MB young generation, 4 MB stack, and a 30 s wall-clock timeout, all configurable. At most 4 workers run at once per JavaScript realm (the main thread, or each worker thread that builds the layer), however often the layer is built: the pool is shared through `globalThis`, a layer's `maxConcurrentWorkers` (1 to 4) can only lower its own share, slots are handed out first come, first served, and an extraction that waits longer than `maxQueueWaitMs` (default: `timeoutMs`) for a slot fails with `reason: 'busy'` without starting a worker (the deadline is checked again whenever a slot would be taken). A worker that runs out of heap, times out, cannot start, or crashes is terminated and fails with `FileExtractionError` and a `reason` (`resource-limit`, `timeout`, `worker-unavailable`, `worker-failed`); there is no in-process fallback. The worker bounds V8 heap, stack, and running time only: total RSS and memory outside the heap are limited only by the 50 MiB input and expanded-size limits, PDF.js's decoded buffers have no separate cap, and the host's memory limit is the outer bound. The worker entry, `@yolk-sdk/extractors/node/extraction-worker`, is one self-contained `dist/node/extraction-worker.mjs` (Effect, fflate, mammoth, unpdf, and the package inlined; only the optional `xlsx` peer stays a dynamic import), found from the package's own location; when the package is bundled into another file name there is no default and extraction fails closed with `worker-unavailable` (`isolation.workerUrl` overrides it). Keep the package unbundled (Next.js: `serverExternalPackages: ['@yolk-sdk/extractors', 'xlsx']`). `isolation: 'none'` parses in the calling thread, is unsafe for untrusted input, and is the only mode that accepts a `loadSheetJs` function (a worker always imports the installed `xlsx` itself; other combinations are a defect).
  - SheetJS never reads the uploaded XLSX archive. It gets an archive the extractor builds with generated content types, relationships, `xl/workbook.xml` (sheet names, order, hidden state, the 1904 date system; no defined names), and `xl/styles.xml` (number formats of at most 255 characters, up to 1,000 of them, and up to 64,000 cell formats; longer or extra formats show as General), plus the worksheets and shared strings, which must not contain anything SheetJS could turn into a CDATA marker: a literal `<<` or `<!` (also after `utf8read`), which SheetJS's removal of `<si>` and `<r>` tags before decoding could join into a marker (inline strings take that rich-text path even with `cellHTML: false`), or a marker in the text, as is or without simple opening tags, raw or after any chain of up to two of SheetJS's `unescapexml` and `utf8read` conversions (`utf8read` keeps only each character's low byte, so `&#x13C;` in a `str` cell becomes `<`). This fails closed on purpose: XML comments, `<!DOCTYPE` and other `<!…` declarations, and a literal `<<` in those parts are rejected as unsupported markup; Excel, LibreOffice, and Google Sheets never write them there. The title is read by the extractor, not SheetJS. Workbooks whose sheet list is ambiguous (SheetJS and the extractor disagree, names repeat ignoring case, or two sheets share a worksheet part) are rejected. Comments, drawings, `.bin` parts, and other parts are never parsed. Any `.xml` part related as a worksheet is read. XLSX input SheetJS would route to its binary (XLSB), ODS, or Numbers parsers is also rejected early with a clear error, matched the way SheetJS normalizes paths and attributes.
  - SheetJS runs with `cellFormula: false`: cells show cached values, and formula cells without a cached value are empty (no `=formula` text), as MarkItDown/pandas (`data_only=True`) do. Shared and array formulas cannot make SheetJS copy or rescan formulas per cell.
  - XLSX hyperlinks are read and removed before SheetJS parses. A full-sheet `ref` does not exhaust memory. External `http`, `https`, and `mailto` targets appear as `text <url>` on the cells they cover, within the character budget (targets up to 2,048 characters, labels capped at 1,024), with an `[Some hyperlinks omitted: …]` marker when some do not fit. Internal locations are omitted. XLSX parts that hide hyperlinks in BOM-marked UTF-16 are rejected.
  - `@yolk-sdk/extractors/knowledge`: `FileKnowledgeExtractorLayer` and `makeFileKnowledgeExtractor` provide a `@yolk-sdk/knowledge/extraction` `KnowledgeExtractor` backed by `FileExtractor`. String content passes through, and bytes are extracted by source name and media type.

### Patch Changes

- Updated dependencies [def9f9c]
  - @yolk-sdk/knowledge@0.1.0-canary.98
