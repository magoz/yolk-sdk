# Package Architecture

Rules for `packages/*` public shape, import boundaries, and tree-shaking.

## Public Shape

The lists below cover feature/API subpaths. Every public package also exports `./package.json` for
metadata.

- `@yolk-sdk/agent` is the main agent package.
- Agent APIs use explicit subpaths:
  - `@yolk-sdk/agent/protocol`
  - `@yolk-sdk/agent/loop`
  - `@yolk-sdk/agent/loop/testing`
  - `@yolk-sdk/agent/runtime`
  - `@yolk-sdk/agent/client`
  - `@yolk-sdk/agent/chat`
  - `@yolk-sdk/agent/compaction`
  - `@yolk-sdk/agent/convert-saved-names`
  - `@yolk-sdk/agent/classification`
  - `@yolk-sdk/agent/tools`
  - `@yolk-sdk/agent/react`
  - `@yolk-sdk/agent/oauth`
  - `@yolk-sdk/agent/providers/openai`
  - `@yolk-sdk/agent/providers/openai/codex`
  - `@yolk-sdk/agent/providers/openai/conformance`
  - `@yolk-sdk/agent/providers/openai/codex-usage`
  - `@yolk-sdk/agent/providers/openai/codex-provider`
  - `@yolk-sdk/agent/providers/openai/provider`
  - `@yolk-sdk/agent/providers/openai/realtime`
  - `@yolk-sdk/agent/providers/openai/speech`
  - `@yolk-sdk/agent/providers/vercel/ai-gateway-provider`
  - `@yolk-sdk/agent/providers/vercel/ai-gateway-classifier`
  - `@yolk-sdk/agent/providers/vercel/conformance`
  - `@yolk-sdk/agent/providers/opencode/go-provider`
  - `@yolk-sdk/agent/providers/opencode/usage`
  - `@yolk-sdk/agent/providers/opencode/conformance`
  - `@yolk-sdk/agent/providers/anthropic`
  - `@yolk-sdk/agent/providers/anthropic/claude`
  - `@yolk-sdk/agent/providers/anthropic/usage`
  - `@yolk-sdk/agent/providers/anthropic/claude-provider`
  - `@yolk-sdk/agent/providers/anthropic/conformance`
  - `@yolk-sdk/agent/providers/google/ai-plan`
  - `@yolk-sdk/agent/providers/google/ai-plan-provider`
  - `@yolk-sdk/agent/providers/xai`
  - `@yolk-sdk/agent/providers/xai/grok`
  - `@yolk-sdk/agent/providers/xai/grok-provider`
  - `@yolk-sdk/agent/providers/xai/usage`
  - `@yolk-sdk/agent/providers/xai/conformance`
  - `@yolk-sdk/agent/providers/subscription-usage`
  - `@yolk-sdk/agent/skillset`
  - `@yolk-sdk/agent/voice`
  - `@yolk-sdk/agent/voice/browser`
  - `@yolk-sdk/agent/voice/react`
- `@yolk-sdk/mcp` is a sibling MCP package, not part of agent core.
- MCP APIs use explicit subpaths:
  - `@yolk-sdk/mcp/client`
  - `@yolk-sdk/mcp/client/node`
  - `@yolk-sdk/mcp/conformance` (experimental: the generic MCP conformance cases, target, seeds,
    observing `HttpClient`, era filter, and synthetic fixtures)
  - `@yolk-sdk/mcp/core`
  - `@yolk-sdk/mcp/protocol`
  - `@yolk-sdk/mcp/server`
  - `@yolk-sdk/mcp/server/node`
- `@yolk-sdk/knowledge` owns knowledge document/file/context/search contracts. Public subpaths:
  `./documents`, `./files`, `./store`, `./context`, `./chunking`, `./embeddings`, `./extraction`,
  `./ingestion`, `./search`, `./summarization`, `./errors`, and `./agent`.
- `@yolk-sdk/connectors` is a sibling connector package. Public subpaths: `./agent`, `./afloat`,
  `./afloat/conformance`, `./conformance`, `./dropbox`, `./dropbox/conformance`, `./email`,
  `./email/conformance`, `./fastmail`, `./fastmail/conformance`, `./figma`, `./figma/conformance`,
  `./fortnox`, `./fortnox/conformance`, `./github`, `./github/conformance`, `./google`,
  `./google/conformance`, `./kie`, `./kie/conformance`, `./linkedin-search`,
  `./linkedin-search/conformance`, `./microsoft`, `./microsoft/conformance`, `./notion`,
  `./notion/conformance`, `./r2-storage`, `./r2-storage/conformance`, `./telegram`,
  `./telegram/conformance`, `./telegram-account`, `./telegram-account/mtcute`, `./todoist`, and
  `./todoist/conformance`. `./conformance` (experimental) holds conformance/testing-only Effect
  `HttpClient` bridges to the connector HTTP ports (string, binary read, and binary write with
  upload sessions) plus a static credential resolver and the `ConformanceCleanupReporter` reference;
  it is not a production adapter.
- `@yolk-sdk/sandbox` owns sandbox execution plane contracts; `./agent` exports the agent tool,
  `./vercel` exports Vercel provider code, `./cloudflare` exports the Cloudflare Containers adapter
  (the `CloudflareSandbox` Durable Object class and `makeCloudflareSandboxLayer`), and `./testing`
  exports fakes/state-store layers.
- `@yolk-sdk/codemode` owns code mode (ADR 0002): the root exports `makeCodeModeTool`,
  `runCodeModeScript` (host-run scripts over `ResolvedToolSet.nestedExecutor`),
  `readOnlyNestedCallGate`, the `CodeModeExecutor` interface, catalog rendering and discovery
  helpers, result bounding, `codeModeStoreFromToolResults`, and `makeClassifierTool`; `./node`
  exports the Node-only pi executor (`makePiCodeModeExecutor`); `./cloudflare` exports the
  Cloudflare Workers executor on Dynamic Workers (`makeDynamicWorkerCodeModeExecutor`,
  `WorkerLoader`).
- `@yolk-sdk/extractors` owns file text extraction (ADR 0004): the root exports the runtime-portable
  contract (`FileInput`, `ExtractedFile`, formats, the `Schema.TaggedError` errors, `fileFormatFor`,
  `defaultFileExtractorLimits`, and the `FileExtractor` service tag) with no parser imports;
  `./node` exports the Node `FileExtractor` layers (PDF via `unpdf`, DOCX via `mammoth`, XLSX via
  the lazily loaded SheetJS optional peer, PPTX and Office archive validation via `fflate` and
  `node:zlib`/`node:stream`) and `normalizeOfficeArchive`; `./knowledge` exports
  `FileKnowledgeExtractorLayer`, a `@yolk-sdk/knowledge/extraction` `KnowledgeExtractor` backed by
  `FileExtractor`. `./node/extraction-worker` is the isolated worker entry point.
- `@yolk-sdk/files` owns the file claim check tools (ADR 0009): the root exports
  `makeObjectStorageFileStore` (a `FileStoreApi` over a host `ObjectStorageApi`, keys
  `<prefix>/<scope>/<fileId>`, no database), `deleteScopeFiles`, `fileIdFor`, and
  `makeFileToolModule` (`file_upload` over a host `FileUploadTransportApi`, `file_url`, `file_save`
  (model or script text as a file), and `file_to_sandbox`/`file_from_sandbox` over the structural
  `FileSandboxApi`, which `@yolk-sdk/sandbox` `SandboxApi` satisfies). Capture itself (`FilePart`,
  `FileStoreApi`, `resolveTools({ files })`) lives in `@yolk-sdk/agent`.
- `@yolk-sdk/pool` owns subscription account pools (ADR 0011): the root exports `makePool` (one
  `LLMProvider` over several accounts of one provider: expiring-first ranking, sticky fill-first,
  account failover before the first event), the pure `rankPool`/`staleQuotaCooldowns`, and the pool
  Schemas and errors; `./store` exports the `PoolStoreApi` port, `makeMemoryPoolStore`, and the
  `poolStoreContract` cases. Hosts own the accounts, their credentials and refresh, the store
  implementation, and reading schedules.
- `@yolk-sdk/vercel-workflows` owns Vercel Workflow orchestration contracts; root and `./workflow`
  export orchestration APIs, `./effect` exports host-side Effect wrappers, `./testing` exports the
  `TestWorkflowWorld` behavioral emulator, and hosts own concrete Workflow directives.
  `./cloudflare`, `./cloudflare/workflow`, `./cloudflare/api`, `./cloudflare/directives`, and
  `./cloudflare/vite` are a Workflow-compatible runtime on Cloudflare Durable Objects
  (`WorkflowRun`), drop-in `workflow` and `workflow/api` modules, the compiled-directive runtime,
  and the directive Vite plugin.
- `@yolk-sdk/harness` owns run lifecycle (coordinator, store, inbox, driver, outcome). Public
  subpaths: `./coordinator`, `./store`, `./inbox`, `./driver`, `./driver/memory`,
  `./driver/durable-object`, and `./outcome`. It does not replace `@yolk-sdk/agent/loop`.
- `@yolk-sdk/conformance` (experimental) owns wire fixtures, port fixtures (`PortFixture`: one
  recorded call through a host port that is not HTTP), offline fail-closed replay, wire faults,
  recording over a host-provided `HttpClient`, conformance case definitions, and the safety-gated
  case runner. Public subpaths: `./fixture`, `./replay`, `./record`, `./case`, and `./runner`; there
  is no root export. It performs no network I/O itself.
- `@yolk-sdk/emulators` (experimental) owns emulators for outside services and the `HttpClient`
  routing to them. Public subpaths: `./router` (Effect `EmulatedHttpClient` / `InProcessHttpClient`
  layers), `./gateway` (Vercel AI Gateway fetch-handler emulator, including the fixture-only
  classifier `/v1/evaluate` route, and their route evidence manifests), `./openai` (OpenAI Chat
  Completions fetch-handler emulator and its manifest; both share the internal `chat-completions.ts`
  core), `./anthropic` (Anthropic Messages fetch-handler emulator and its manifest, on the internal
  `messages.ts` core), `./codex` and `./xai` (ChatGPT Codex and xAI Grok CLI proxy Responses
  fetch-handler emulators and their manifests, on the internal `responses.ts` core), `./opencode`
  (OpenCode Go fetch-handler emulator for chat, Messages, Responses, and usage, and its manifest, on
  the internal fixture-only `fixture-route.ts` core that also serves the Anthropic, Codex, and Grok
  subscription-usage routes; every model and fixture-route fetch-handler emulator shares the
  internal `emulator-kernel.ts`; the stateful emulators do not), `./email` (a fixture-driven fake
  `EmailClient` backend exposed as a plain-JSON `call`, with its seed, faults, ledger, and manifest;
  no socket, TLS, MIME, or mail library), `./r2` (a fixture-driven fake `R2Presigner` and
  `R2ObjectClient` backend exposed as a plain-JSON `call(port, method, request)`, with its seed,
  faults, ledger, and manifest; no SigV4 signer or S3 client), `./node` (loopback server; Node
  subpath), `./fortnox` (experimental stateful Fortnox emulator on the upstream `@emulators/core`
  custom runtime; Node subpath), `./microsoft` (experimental stateful Microsoft Graph emulator on
  the same runtime, including the OneDrive copy monitor URL; Node subpath), `./dropbox` and
  `./notion` (experimental stateful, fixture-only Dropbox and Notion emulators on the same runtime,
  sharing the internal `stateful-emulator.ts` wrapper; Node subpaths), `./todoist` and `./telegram`
  (experimental stateful, fixture-only Todoist API v1 and Telegram Bot API emulators on the same
  runtime and wrapper, in its resolved mode; Node subpaths), `./github` (experimental stateful,
  fixture-only GitHub REST emulator on the same runtime and the `stateful-emulator.ts` wrapper in
  its fail-closed mode; Node subpath), `./google` (experimental stateful, fixture-only Gmail,
  Calendar, and Drive emulator on the same runtime, on the internal `stateful-emulator.ts` wrapper
  in its fail-closed mode; Node subpath), `./fastmail` (experimental fixture-only JMAP reads on the
  same runtime and fail-closed wrapper; Node subpath), `./linkedin-search` (experimental stateful,
  fixture-only Exa and Enrich Layer emulator on the same runtime and wrapper, in its fail-closed
  mode with the per-origin bearer digest; Node subpath), `./mcp` (experimental stateful,
  fixture-only emulator of the two synthetic MCP servers of `@yolk-sdk/mcp/conformance` and the
  Afloat and Figma profiles, on the same runtime and wrapper, in its fail-closed mode with constant
  refusals, the bearer digest, JSON-RPC route variants, and truncation faults; Node subpath), and
  `./kie` (experimental stateful, fixture-only Kie Market API emulator on the same runtime and
  wrapper, in its fail-closed mode with the bearer digest; Node subpath); there is no root export.
- Provider wire fixtures and conformance cases live under
  `@yolk-sdk/agent/providers/<vendor>/conformance` (currently `anthropic` (Messages and Claude
  usage), `openai` (OpenAI chat, Codex Responses, and Codex usage), `opencode` (Go protocols and
  usage), `vercel`, and `xai` (Grok Responses and usage)), `@yolk-sdk/mcp/conformance` (the generic
  MCP cases, run through the real `@yolk-sdk/mcp/client`; products supply only targets and seeds),
  and `@yolk-sdk/connectors/<provider>/conformance` (currently `afloat` and `figma` (MCP targets,
  seeds, and fixtures for the generic MCP cases), `dropbox`, `email`, `fastmail`, `fortnox`,
  `github`, `google`, `kie`, `linkedin-search`, `microsoft`, `notion`, `r2-storage`, `telegram`, and
  `todoist`; `email` and `r2-storage` use port fixtures over host ports (`EmailClient`;
  `R2Presigner` and `R2ObjectClient`) instead of HTTP wire fixtures); see the conformance import
  rule under [Dependency Direction](#dependency-direction).
- OpenAI/Codex, Vercel AI Gateway, OpenCode Go, Anthropic/Claude, and xAI/Grok provider mechanics
  live under `@yolk-sdk/agent/providers/*`; Codex, Claude, Grok, and OpenCode Go also expose
  best-effort subscription-allowance snapshots from private provider endpoints.
- Package roots stay tiny; prefer subpath imports for feature APIs.

## Physical Layout

- Keep repo package shape aligned with public package shape.
- Agent internals live under `packages/agent/src/*`, not separate workspace packages.
- MCP internals live under `packages/mcp/src/*`, not separate workspace packages.
- Sandbox internals live under `packages/sandbox/src/*`, not separate workspace packages.
- Code mode internals live under `packages/codemode/src/*`, not app code.
- File tool internals live under `packages/files/src/*`.
- Pool internals live under `packages/pool/src/*`.
- Extractor internals live under `packages/extractors/src/*`; Node-only code lives under
  `packages/extractors/src/node/*` (entry `src/node/index.ts`).
- Vercel Workflow internals live under `packages/vercel-workflows/src/*`, not app code.
- Harness internals live under `packages/harness/src/*`, not app code.
- Conformance internals live under `packages/conformance/src/*`, not app code.
- Emulator internals live under `packages/emulators/src/*`, not app code.
- Area tests mirror source layout:
  - `packages/agent/test/{protocol,loop,runtime,client,compaction,tools,chat,react,oauth,providers,skillset,voice,property}`
  - `packages/mcp/test/{client,server,conformance}`
  - `packages/sandbox/test/{core,agent,vercel}.test.ts`
  - `packages/codemode/test`
  - `packages/extractors/test`
  - `packages/files/test`
  - `packages/pool/test`
  - `packages/vercel-workflows/test`
  - `packages/harness/test`
  - `packages/conformance/test`
  - `packages/emulators/test`

## Dependency Direction

```txt
examples/next, examples/next/e2e, cloudflare/agent -> @yolk-sdk/* public subpaths
@yolk-sdk/knowledge -> gpt-tokenizer (only src/chunking-tokenizer.ts, loaded lazily by ./chunking) + @yolk-sdk/agent/protocol + @yolk-sdk/agent/tools + @yolk-sdk/agent/loop only for agent adapter
@yolk-sdk/mcp -> official @modelcontextprotocol v2 packages + Effect + @yolk-sdk/agent/protocol only for tool/content adapters; @effect/platform-node stays behind Node subpaths
@yolk-sdk/connectors -> @yolk-sdk/agent/{protocol,loop,tools} only in ./agent; no app/storage/auth/UI policy
@yolk-sdk/sandbox root -> Effect only; ./agent -> sandbox core + @yolk-sdk/agent/{tools,protocol,loop}; ./vercel -> sandbox core/state + Effect + @vercel/sandbox via VercelSandboxClient/layer; ./cloudflare -> sandbox core/state + Effect + cloudflare:workers (Durable Object class only); no Node builtins or Vercel code
@yolk-sdk/codemode root -> @yolk-sdk/agent/{protocol,loop,tools,classification} + Effect + @earendil-works/pi-codemode/declarations (pure); ./node -> codemode core + @earendil-works/pi-codemode (exact 1.6.0) + node:module; ./cloudflare -> codemode core + cloudflare:workers + sucrase + vendored pi prelude; @yolk-sdk/agent never imports code mode
@yolk-sdk/extractors root -> Effect only (no parsers, no Node builtins); ./node -> extractors root + Effect + unpdf + mammoth + fflate + node:zlib/node:stream/node:buffer + lazily imported SheetJS (`xlsx` optional peer >=0.20.3); ./knowledge -> extractors root + @yolk-sdk/knowledge/{documents,errors,extraction}; @yolk-sdk/knowledge never imports extractors
@yolk-sdk/files -> @yolk-sdk/agent/{protocol,loop,tools} + Effect only (no Node builtins, no @yolk-sdk/sandbox: the sandbox is a structural port); hosts provide object storage, the upload transport and the sandbox; @yolk-sdk/agent never imports files
@yolk-sdk/pool -> @yolk-sdk/agent/{loop,protocol,providers/subscription-usage} + Effect only (no Node builtins); hosts provide the accounts' providers and the store; @yolk-sdk/agent never imports pool
@yolk-sdk/vercel-workflows -> workflow runtime APIs + generic durable stream helpers + Effect Workflow client/layer; no @yolk-sdk/agent/protocol or app/auth/provider/tool/storage policy
@yolk-sdk/vercel-workflows/cloudflare* -> cloudflare:workers + devalue + node:async_hooks + Effect (./vite: node:path + vite types); never workflow/@workflow/* or the package's Vercel side
@yolk-sdk/harness core -> Effect only; ./outcome -> @yolk-sdk/agent/{protocol,loop,compaction}; no app/auth/UI/product policy
@yolk-sdk/conformance -> Effect only (no @yolk-sdk/*, Node builtins, React, Next); hosts supply the network HttpClient
@yolk-sdk/emulators ./router -> Effect only; ./gateway, ./openai, ./anthropic, ./codex, ./xai, ./opencode -> Web fetch APIs + Effect Schema; ./email, ./r2 -> plain JSON + Effect Schema; ./node -> node:http; never @yolk-sdk/*, React, or Next (wire shapes come from conformance fixtures copied as data, linked by case id)
@yolk-sdk/emulators/{fortnox,microsoft,dropbox,notion,todoist,telegram,github,google,fastmail,linkedin-search,mcp,kie} -> @emulators/core (exact 0.12.0, Node-only, lazily imported) + Effect Schema; @emulators/core only for stateful connector and MCP emulators
@yolk-sdk/connectors/telegram-account/mtcute -> @mtcute/web (optional peer, one exact version; nowhere else in the package) + Effect; the WASM module comes from the host
@yolk-sdk/connectors -> never @yolk-sdk/emulators (emulators plug into connector ports structurally)
@yolk-sdk/agent/providers/*/conformance -> @yolk-sdk/conformance/* (see conformance import rule below)
@yolk-sdk/connectors/**/conformance -> @yolk-sdk/conformance/* (see conformance import rule below)
@yolk-sdk/mcp/conformance -> @yolk-sdk/conformance/* + @yolk-sdk/mcp/client + eventsource-parser (the client's own ^3.0.0 range, so one copy resolves; verified in-repo by a parity test) (see conformance import rule below)
@yolk-sdk/agent/client -> @yolk-sdk/agent/protocol + Effect HTTP/Stream + runtime-only browser WebSocket/Blob/File/FileReader APIs
@yolk-sdk/agent/chat -> @yolk-sdk/agent/client + @yolk-sdk/agent/protocol + Effect; never React
@yolk-sdk/agent/react -> @yolk-sdk/agent/chat + @yolk-sdk/agent/client + @yolk-sdk/agent/protocol + Effect + React peer
@yolk-sdk/agent/compaction -> @yolk-sdk/agent/{loop,protocol} + Effect
@yolk-sdk/agent/convert-saved-names -> @yolk-sdk/agent/{chat,protocol,runtime} + Effect; never imported by any package or app (hosts' migrations only, ADR 0028)
@yolk-sdk/agent/classification -> @yolk-sdk/agent/protocol + Effect; never provider code
@yolk-sdk/agent/providers/* -> @yolk-sdk/agent/oauth + @yolk-sdk/agent/{loop,protocol} + Effect; openai/realtime + openai/speech may also use @yolk-sdk/agent/voice contracts; vercel/ai-gateway-classifier and vercel/conformance/classifier-cases may use @yolk-sdk/agent/classification
@yolk-sdk/agent/voice -> @yolk-sdk/agent/{loop,protocol}
@yolk-sdk/agent/voice/browser -> voice core + browser WebRTC globals (lazy, behind a runtime seam)
@yolk-sdk/agent/voice/react -> voice core + voice/browser + React peer
@yolk-sdk/agent core -> no @yolk-sdk/knowledge, @yolk-sdk/mcp, app, Next, provider SDKs
```

Conformance import rule (canonical statement; other docs reference it): in `packages/agent/src`,
only code under `providers/*/conformance/` may import `@yolk-sdk/conformance/*` (any subpath); in
`packages/connectors/src`, only code under a `conformance/` directory may; in `packages/mcp/src`,
only code under `src/conformance/` may. Package tests may import it.

## Tree-Shaking Constraints

- ESM only: package manifests use `"type": "module"`.
- Every publishable package declares `"sideEffects": false`.
- Use explicit `exports`; avoid broad root barrels for feature APIs.
- No top-level env reads, service construction, SDK clients, or network calls in packages.
- Import types as types; Oxlint enforces `typescript/consistent-type-imports`.
- Keep Node-specific APIs behind Node subpaths (`@yolk-sdk/codemode/node`,
  `@yolk-sdk/extractors/node`, `@yolk-sdk/mcp/client/node`, `@yolk-sdk/mcp/server/node`,
  `@yolk-sdk/emulators/node`, `@yolk-sdk/emulators/fortnox`, `@yolk-sdk/emulators/microsoft`,
  `@yolk-sdk/emulators/dropbox`, `@yolk-sdk/emulators/notion`, `@yolk-sdk/emulators/todoist`,
  `@yolk-sdk/emulators/telegram`, `@yolk-sdk/emulators/github`, `@yolk-sdk/emulators/google`,
  `@yolk-sdk/emulators/fastmail`, `@yolk-sdk/emulators/linkedin-search`, `@yolk-sdk/emulators/mcp`,
  `@yolk-sdk/emulators/kie`).
- Keep Cloudflare Workers APIs (`cloudflare:workers`) behind Workers subpaths
  (`@yolk-sdk/codemode/cloudflare`, `@yolk-sdk/sandbox/cloudflare`,
  `@yolk-sdk/vercel-workflows/cloudflare`, `@yolk-sdk/vercel-workflows/cloudflare/api`); type them
  with a package-local ambient `cloudflare-workers.d.ts`, not `@cloudflare/workers-types`.
- Prefer runtime-portable Effect APIs in package code.
- Load heavy dependencies a subpath needs only for some calls with a dynamic `import()` at first
  use, not a top-level import: hosts import contracts and layers on every request (a Worker isolate
  evaluates them on each cold start) whether or not the call happens. Keep the dependency in one
  module that only the dynamic import reaches, never re-export it statically, and test that
  importing the subpath does not evaluate it. Current cases: `gpt-tokenizer` behind
  `@yolk-sdk/knowledge/chunking`, Sucrase behind `@yolk-sdk/codemode/cloudflare`, the parsers behind
  `@yolk-sdk/extractors/node`, and `@emulators/core` behind the stateful emulators.
  `pnpm packages:import-cost` reports what each subpath evaluates on import; `pnpm packages:smoke`
  checks the lazy cases on the built packages and in a Vite bundle.

## Workspace Setup

- Shared dependency pins live in `pnpm-workspace.yaml` catalogs; use `catalog:` for Effect-family
  packages, TypeScript, and Vitest.
- Root `packageManager` pins pnpm for reproducible installs.
- Package tsconfigs extend `packages/tsconfig.base.json`; keep package-local configs to `outDir`,
  `rootDir`, and include/exclude overrides.
- Keep package dependencies explicit in each package manifest even when versions come from catalogs.
- Public packages take `effect` and every `@effect/*` package their source imports as
  `peerDependencies` (`~<major>.<minor>.<patch>` on the catalog version's minor) plus a `catalog:`
  `devDependencies` entry, never as `dependencies`, so a host keeps one Effect
  (`PACKAGE_DISTRIBUTION.md#dependency-policy`; `pnpm packages:exports` checks it).
- Internal `@yolk-sdk/*` dependencies use `workspace:^`; Changesets rewrites publish ranges.
- Package-internal relative imports use explicit `.ts` extensions. `packages/tsconfig.base.json`
  enables `rewriteRelativeImportExtensions` for emit.

## Boundary Enforcement

- `pnpm packages:check` runs package typechecks, `scripts/check-package-boundaries.ts`,
  `scripts/check-package-exports.ts`, and `scripts/check-emulator-evidence.ts`.
- Boundary script prevents example app, Cloudflare, and `examples/next/e2e` code from importing
  retired internal package names.
- Boundary script prevents retired package directories from reappearing.
- Boundary script prevents root `@yolk-sdk/agent` and `@yolk-sdk/mcp` imports in example app,
  Cloudflare, and `examples/next/e2e` code; use explicit subpaths.
- Boundary script prevents agent core subpaths from importing knowledge, MCP, retired package names,
  `@yolk-sdk/agent/react`, Next, React, or Node builtins, and `@yolk-sdk/agent/classification` from
  importing provider code. `@yolk-sdk/agent/react` and `@yolk-sdk/agent/voice/react` are the only
  React-using subpaths.
- Providers cannot import tools, runtime, client, chat, skillset, compaction, browser voice or React
  voice. The boundary script limits voice contracts and classification to the adapter files listed
  in [Dependency Direction](#dependency-direction), including through relative imports.
- Boundary script prevents knowledge from importing MCP/React/Next/Node.
- Boundary script prevents sandbox core from importing agent deps and `@vercel/sandbox` outside
  `packages/sandbox/src/vercel`, keeps `cloudflare:workers` in `packages/sandbox/src/cloudflare`,
  and keeps Node builtins and the Vercel SDK/adapter out of that subpath.
- Boundary script keeps `@yolk-sdk/codemode` to `@yolk-sdk/agent` among Yolk packages, keeps Node
  builtins, the pi runtime (`@earendil-works/pi-codemode` root and `/worker`, `quickjs-wasi`), and
  `@yolk-sdk/codemode/node` out of the code mode core (only `packages/codemode/src/node.ts` may use
  them), and prevents `@yolk-sdk/agent` from importing code mode.
- Boundary script keeps `cloudflare:workers` and `sucrase` in `packages/codemode/src/cloudflare.ts`;
  keeps `cloudflare:workers`, `devalue`, and `vite` in
  `packages/vercel-workflows/src/cloudflare/**`; and keeps `workflow`, `@workflow/*`, and the
  package's Vercel subpaths out of that runtime.
- Boundary script keeps `@yolk-sdk/extractors` to `@yolk-sdk/knowledge` among Yolk packages, and
  only in `packages/extractors/src/knowledge.ts`; keeps Node builtins, the parsers (`unpdf`,
  `mammoth`, `xlsx`, `fflate`), and `@yolk-sdk/extractors/node` out of the root and `./knowledge`
  (only `packages/extractors/src/node/**` may use them); and prevents `@yolk-sdk/knowledge` from
  importing extractors.
- Boundary script prevents harness from importing agent/knowledge/MCP/Next/React/Node except
  `packages/harness/src/outcome.ts`, which may import `@yolk-sdk/agent/{loop,protocol,compaction}`.
- Boundary script prevents conformance from importing other `@yolk-sdk/*` packages, Node builtins,
  React, or Next.
- Boundary script enforces the conformance import rule from
  [Dependency Direction](#dependency-direction).
- Boundary script allows `@yolk-sdk/agent` in `packages/connectors/src` only from `src/agent.ts`.
- Boundary script prevents emulators from importing other `@yolk-sdk/*` packages, React, or Next,
  allows Node builtins and `@emulators/core` only in `packages/emulators/src/node.ts`,
  `packages/emulators/src/fortnox.ts`, `packages/emulators/src/fortnox/**`,
  `packages/emulators/src/microsoft.ts`, `packages/emulators/src/microsoft/**`,
  `packages/emulators/src/dropbox.ts`, `packages/emulators/src/dropbox/**`,
  `packages/emulators/src/notion.ts`, `packages/emulators/src/notion/**`,
  `packages/emulators/src/todoist.ts`, `packages/emulators/src/todoist/**`,
  `packages/emulators/src/telegram.ts`, `packages/emulators/src/telegram/**`,
  `packages/emulators/src/github.ts`, `packages/emulators/src/github/**`,
  `packages/emulators/src/google.ts`, `packages/emulators/src/google/**`,
  `packages/emulators/src/linkedin-search.ts`, `packages/emulators/src/linkedin-search/**`,
  `packages/emulators/src/mcp.ts`, `packages/emulators/src/mcp/**`, `packages/emulators/src/kie.ts`,
  `packages/emulators/src/kie/**`, and `packages/emulators/src/stateful-core.ts` (the lazy adapter
  Fastmail uses), and prevents connectors from importing `@yolk-sdk/emulators`.
- Evidence script (`scripts/check-emulator-evidence.ts`, `pnpm packages:evidence`) fails emulator
  route manifests that cite unknown conformance case ids, list a route twice, mark a connector write
  route without verified evidence (unless a non-expired entry in
  `scripts/emulator-evidence-pending.json` names it; an expired entry or a malformed pending file
  fails), mark a verified connector write route with a missing, unreadable, or future `observedAt`
  or with no cited cases, or mark a route verified when none of its cited cases has a verified
  fixture; it warns on unverified and stale (over 30 days) evidence, other routes citing no cases,
  pending routes until their `expires` date, and stale pending entries.
- Export smoke script verifies explicit exports, ESM, `sideEffects: false`, tiny agent/MCP roots,
  and that `@yolk-sdk/conformance` and `@yolk-sdk/emulators` have no root export.
- Vercel Workflow durable event helpers stay generic over JSON-serializable events; do not import
  `@yolk-sdk/agent/protocol` there.

## When Adding A Package API

1. Add the source under the package that owns the public namespace.
2. Add an explicit subpath export in `package.json`.
3. Add tests under the matching `test/*` area.
4. Update `packages/AGENTS.md` and the package-local `AGENTS.md` if the boundary changes.
5. Add each feature subpath to the package's Public Shape bullet, README and API reference. Update
   the export and smoke lists. Add one import sample per new package in
   `scripts/measure-package-imports.ts`.
6. Run `pnpm packages:check`, `pnpm packages:api`, `pnpm packages:report`, `pnpm tsc`, `pnpm lint`,
   and `pnpm test:run`. See [distribution](PACKAGE_DISTRIBUTION.md) for breaking changes.
