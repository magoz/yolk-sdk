# Code Mode Package

`@yolk-sdk/codemode` implements code mode (`docs/adr/0002-code-mode.md`): a tool whose scripts call
the other code-mode-callable tools of the same `resolveTools` resolution. The agent tool contract
(`callableBy`, `discovery`, `loading`, output schemas, nested tool access, nested-call records, the
`describe` and `instruct` hooks) lives in `@yolk-sdk/agent`; this package never redefines it.

## Subpaths

| Subpath                         | Source              | Role                                                                                                                           |
| ------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `@yolk-sdk/codemode`            | `src/index.ts`      | Executor interface, `makeCodeModeTool`, `runCodeModeScript`, read-only gate, catalog, search, bounding, store, classifier tool |
| `@yolk-sdk/codemode/node`       | `src/node.ts`       | `makePiCodeModeExecutor` over `@earendil-works/pi-codemode` (exact 1.6.0)                                                      |
| `@yolk-sdk/codemode/cloudflare` | `src/cloudflare.ts` | `makeDynamicWorkerCodeModeExecutor` on Cloudflare Dynamic Workers (Worker Loader)                                              |

Files: `executor.ts` (engine-neutral `CodeModeExecutor` types, `reportInternalError`), `catalog.ts`
(nested tool catalog, fair listing, description), `search.ts` (BM25 `searchTools`), `output.ts`
(result text, head-and-tail bounding, call summary), `store.ts` (`codeModeStoreFromToolResults`),
`script.ts` (`runCodeModeScript`, limits, hook and refusal types: the one script runner),
`read-only.ts` (`readOnlyNestedCallGate`), `tool.ts` (`makeCodeModeTool` over `runCodeModeScript`,
its result text and the abandoned-script result), `classifier-tool.ts` (`makeClassifierTool`),
`node.ts` (pi executor), `guard.ts` (the in-VM tools guard and tool-rejection encoding both
executors share), `cloudflare.ts` (Dynamic Worker executor), `cloudflare-reusable.ts` (the modules
of one that is used again), `pi-prelude.ts` (pi's in-VM prelude, vendored: pi does not export it;
`test/pi-prelude.test.ts` fails when the installed pi's copy differs, so a pi upgrade re-copies it),
`cloudflare-workers.d.ts` (type-check-only `cloudflare:workers` stand-in).

## Boundaries

- Root code is runtime-neutral: no Node builtins, no pi runtime (`@earendil-works/pi-codemode` root
  or `/worker`, `quickjs-wasi`), and no `./node` import. Only the pure
  `@earendil-works/pi-codemode/declarations` (and `/source`) subpaths are allowed.
  Boundary-enforced.
- `cloudflare:workers` and Sucrase stay in `src/cloudflare.ts` (boundary-enforced). Sucrase is a
  type-only static import plus a dynamic `import('sucrase')` when a script runs, so the subpath does
  not evaluate it on import (`test/cloudflare-executor.test.ts` checks); the package's Vitest
  aliases `cloudflare:workers` to `test/cloudflare-workers-stub.ts`. Type `cloudflare:workers` only
  through `src/cloudflare-workers.d.ts`, never `@cloudflare/workers-types` (its globals clash with
  the DOM library).
- Among Yolk packages, code mode depends only on `@yolk-sdk/agent` (`protocol`, `loop`, `tools`,
  `classification`); `@yolk-sdk/agent` never imports code mode.
- The executor interface is Promise-based on purpose: engines (pi, a Workers executor) plug in
  without Effect. `runCodeModeScript` bridges with `Effect.tryPromise` (its signal aborts the script
  on interruption) and runs nested calls as fibers of a `FiberSet` scoped to the tool call, forked
  with the call's services and interrupted through the nested call's signal; never use a detached
  `Effect.runPromise`.

## Design rules

- Nested calls go only through `nested.execute` (the resolved execute path). Never call tool
  executors directly; never bypass input decoding or registration wrappers.
- One script runner: `runCodeModeScript` (`script.ts`) owns dispatch, limits, the deadline clamp,
  the backstop, the store, staging and both hooks; `makeCodeModeTool` only loads the store,
  evaluates `deadline`, adds `context` to the hooks, and turns its `CodeModeScriptResult` into the
  tool result (`scriptToolResult`); it calls `loadStore`, then reads `deadline`, before the runner
  samples its start time (`wallTimeMs` and the clamp exclude `loadStore`). Never add a second
  dispatch path. Host-run scripts use `ResolvedToolSet.nestedExecutor({ parentCallId })` (no
  staging). The run result keeps the return value, the unbounded `output` and `calls` (with
  `refusal`); the tool result keeps the return value in text only (`structuredContent.codemode`
  shape unchanged, ADR 0002).
- Nested results follow ADR 0013 (`resolveNestedResult` in `script.ts`): a typed tool (output
  schema) resolves to its `structuredContent` as declared, file fields `FileRef | FileUnavailable`,
  nothing merged; a typed success without a value rejects `<label>: returned an invalid result` (and
  logs a warning), never falls back to text. Code mode does not validate values: the `resolveTools`
  result boundary (`ToolRegistration.decodeOutput`) already replaced the value with the checked one
  or dropped it, for every registration; an untyped tool resolves to its `Text` parts joined with
  `\n` (file, image, document and audio parts contribute nothing, so labels never reach scripts);
  failures reject `<label>: <text parts>` with `.code` from a structured error's string `code`
  (`ModelVisibleToolError.code`, a connector `ProviderFailure`). Scripts pass `fileId`s, never
  bytes.
- Host decorators around the `ToolExecutor` (outside `ResolvedToolSet.execute`) never see nested
  calls. Per-call run-authority checks belong in `beforeNestedCall` (a failure rejects the call in
  the script and records it as `error` with its `refusal` without executing) or registration-level
  wrappers. The hook sees `{ call, tool, access }` (plus `context` from the tool): access is
  computed once, before it. It fails with a string or
  `CodeModeNestedCallRefused({ code, message })`; the refused call answers an error result whose
  `structuredContent` is `{ code }`, so the script sees `error.code`. `readOnlyNestedCallGate`
  (`read-only.ts`) admits only effective `read` access and refuses approval-gated and `invokesModel`
  tools (codes `unavailable`, `approval_required`, `invokes_model`, `not_read`; fail-closed; `admit`
  relaxes only the access check, `admitModelCall` only the model check and is asked only about
  `invokesModel` tools; checks run in that code order, so an admitted model call still needs `read`
  or `admit`). Keep each option to one check. A hook that throws or dies (an `admit` or
  `admitModelCall` that throws included) refuses the call with the fixed refusal
  `The call could not be admitted.` (logged, no code): it never runs and its `refusal` is set, so
  hosts counting refusals count it.
- A nested fiber that ends with interrupts only rejects with `was cancelled`; any other failure (a
  defect) rejects with `failed unexpectedly` and records `error`.
- `executor.execute` has an Effect backstop at `timeoutMs` + 5 s (`timeout` failure, signal
  aborted); waits for nested fibers to stop after interruption are bounded by 5 s each.
- Nested call ids are `<toolCallId>/<seq>` (1-based); they are the nested calls' ledger keys
  (`@yolk-sdk/agent/tools` ledger, parent key `<toolCallId>`), and executors get a stable
  `idempotencyKey`. Calls rejected by `maxNestedCalls` get no id and are not recorded.
- The tool ledger lives in `@yolk-sdk/agent/tools` (`resolveTools(..., { ledger })`); code mode
  never talks to the store. It supplies `abandonedResult` (`abandonedScriptResult` in `tool.ts`): an
  abandoned `codemode` call returns an interrupted `isError` result listing its ledgered nested
  entries as applied, failed, or unknown, bounded by `maxOutputChars`, with
  `structuredContent.codemode` `{ ok: false, interrupted: true, interruptedCalls }`
  (`CodeModeInterruptedCalls` in `store.ts`: `{ key, toolName, args, status }` per call, plain JSON,
  bounded like `nestedCalls` by `maxNestedCalls` and the protocol's 8/32 KiB argument budgets via
  `boundNestedToolCallArgs`, with `complete` (also false for `ToolLedgerEntry.argsTruncated`) and
  per-status `counts` over every entry). When the ledger's `list` fails (`nested` is `undefined`),
  keep the interrupted result, say the nested calls may have been applied, and set
  `interruptedCallsUnavailable: true` instead; never an empty listing. When the execution saved its
  staged plan before it was abandoned, the ledger passes it as `plan` (read from the plan store
  under the call's plan id, never from model data) and the result names it as a finished script
  does: `codemode.plan` and `stagedToolPlanNotice` after the bounded text, before any input-required
  notice. Never re-run a script on re-execution; deterministic replay is phase 2 (ADR 0002). Use the
  protocol's bounded-text helpers (`truncateCodePoints`, `boundNestedToolCallArgs`), never local
  copies.
- Record every executed nested call with `recordNestedToolCall` over
  `makeNestedToolCallRecorder({ maxCalls: limits.maxNestedCalls })` (per-status counts survive
  dropped entries), with its effective `access` from `nested.access` (hosts audit writes by it);
  calls still running when the script ends are interrupted (`FiberSet.clear`) and recorded
  `cancelled`. Never store nested results.
- `afterNestedCall` wraps only `nested.execute` (not `beforeNestedCall` rejections) in `onExit`:
  outcome `success` (no `isError`), `failure` (error result or non-interrupt failure), or
  `interrupted` (interrupts only); the script sees the call settle after the hook. A hook failure
  (defects and synchronous throws included: the invocation runs inside `Effect.suspend`) is logged
  and never changes the call's result or record.
- Description: intro, globals one line each, nested tools by namespace (with the module
  `description` under the heading), then one fixed line pointing to `searchTools` (hits carry
  signatures) and `describeNamespace`. `codemode` + `listed` tools are declared with pi's renderer
  within `inlineBudget` (four characters per estimated token), chosen fairly (each round every
  namespace places its cheapest remaining tool; a namespace whose next tool does not fit drops out).
  `all` tools get one line each outside the budget. `search` tools never contribute anything (no
  headings, hints, or counts), so adding or removing them, even whole namespaces, leaves the text
  byte-identical.
- Globals (`searchTools`, `describeTool`, `describeNamespace`) cover every nested tool and are not
  recorded as calls. `searchTools` hits carry `signature` (`codeModeToolSignature`: the call on one
  line without description comments, cut at `maxCodeModeSearchSignatureChars`), so a found tool is
  called without a `describeTool` round trip. The description tells the model to call tools whose
  exact name it already knows (listed, earlier hits, earlier calls) without searching, and never to
  call a tool in the same script that found it: ranking is lexical and hits carry no access
  metadata, so an unseen top hit could be a write (hosts may run writes without approval).
- Store writes are reported only for successful scripts and only in `structuredContent.codemode`.
  `codeModeStoreFromToolResults` takes `{ toolName, result }` entries and applies only results of
  the configured code mode tool name; it keeps pi's bounds (256 Ki characters of JSON per value, 1
  Mi in total with keys) by dropping offending writes, keeping the previous value.
- Results keep at most `maxImages` (8) images and `maxImageBytes` (4 MiB of base64); later images
  are dropped with a note. pi's prelude (both executors) fails a script past 16 Mi characters or
  100,000 `text()`/`image()`/`console.*` items of output (`RangeError`, a `script` error).
- pi's prelude freezes the built-ins and makes the built-in globals read-only before the script runs
  (both executors). The Dynamic Worker tests evaluate the module in a
  `createContext(constants.DONT_CONTEXTIFY)` context: a contextified global stores `undefined` for
  the prelude's value-less `defineProperty`. Executors return output items as `CodeModeOutputItem`
  (pi's `console: true` and the prelude's `console` output kind become plain text).
- The Node executor strips TypeScript with `node:module` `stripTypeScriptTypes` inside an async
  function wrapper (positions preserved) and maps failures to `script` errors; one sandbox (worker +
  VM) per execution, closed in `finally`; the per-executor concurrency cap counts queue time against
  the timeout and holds a slot until the worker has exited (`onWorkerStarted`): pi settles a result
  and `close()` once it has asked the worker to stop.
- Streamed arguments (ADR 0022): the tools guard takes a tool's `streamedArgument` of at least
  `codeModeStreamedArgumentMinChars` out of its checked copy and calls the guard's `send` (only the
  Dynamic Worker module passes one, `__yolkSendStreamed`), which counts its UTF-8 bytes and sends
  `ToolHost.callStreamed` a byte stream of 16 Ki-character slices (a surrogate pair never split).
  `runCodeModeScript` puts the placeholder in the nested call's params and provides the stream to
  that call (`provideToolStreamedArgument`). The VM tests lend the host's `ReadableStream` and
  `TextEncoder` as lexical bindings, out of the lockdown's reach.
- The Dynamic Worker executor (`cloudflare.ts`) loads one Worker per execution (`load()`, one billed
  Dynamic Worker) with `globalOutbound: null` and `limits.cpuMs` (`cpuMs`, default 500): the CPU
  limit is the real ceiling, since the host timeout and abort only answer early and cannot stop a
  synchronous loop. An isolate failure that names the CPU limit maps to `timeout`
  (`Execution exceeded its CPU limit of <cpuMs> ms`). One `AbortController` is the execution's
  lifetime, aborted in `finally` whatever ends it: `ToolHost` answers calls still pending at once
  with the fixed "ended" rejection (encoded for tools, plain for globals) and later calls the same
  way without running them, so an unawaited call never keeps the Dynamic Worker in flight (4 per
  request, 10 per Durable Object); then the entrypoint and Worker stubs are disposed when they have
  `Symbol.dispose` (never throwing). `ToolHost` never rejects across RPC; it answers with a reply.
  No concurrency cap (owner decision: no hard caps). Each `ToolHost.call` carries the output printed
  since the previous call (`unsent()` in the module; no extra RPCs), kept raw (bounded by size, not
  after the execution ended) and decoded only when read, capped by the prelude's
  `MAX_OUTPUT_CHARS`/`MAX_OUTPUT_ITEMS` and cut at the first bad batch or item (a prefix; the script
  can reach the stub). A batch whose call fails to reach the host is lost. An execution that ends
  without the isolate's reply (CPU limit, isolate failure, timeout, abort) returns that output, a
  replied one its reply's. A spinning isolate shares the caller's thread and sends nothing, so
  output after the last call is lost. A CPU-limit failure settles after one timer turn: a Worker's
  clock moves only at I/O and timers, and without it the runner's wall time stops where the script
  started spinning.
- An execution with a `reuseKey` runs in a Worker the loader keeps (`get()`), its id the key and a
  SHA-256 of all it is loaded from, so other code, tool labels or CPU limits never meet an old
  isolate. Its modules are `cloudflare-reusable.ts`: the script is a module of its own, which cannot
  name a binding of the main one; each run's globals are on its own scope, the script's `globalThis`
  and `self`; and `freezeShared` freezes what pi's lockdown does not reach by walking it, never from
  a list. What the runtime's modules export cannot be walked so, so a script that imports one is not
  kept (`importsModule`). An isolate whose first start failed half way runs nothing. Anything new
  the main module keeps between runs must stay out of the script's reach. The prelude is edited by
  pattern, which a test pins. To check isolation, walk all a script reaches on a real workerd, mark
  it and look for the marks in the next run (#579 found over a hundred places so): the VM tests have
  no Web globals. A failed isolate's id is replaced for the host isolate's life, once per failed
  isolate: the runtime may keep the failed one under it.
- Error text: both executors pass through what the script controls (its thrown error's name, message
  and stack, TypeScript parse errors, tool rejections, global rejections as pi gives them). Their
  own failures use fixed messages and never forward loader, isolate, pi, or RPC error text (Dynamic
  Workers: `Could not load the script sandbox.`, `The script sandbox failed.`,
  `The call could not reach the host.`; pi: `Could not create the sandbox.`,
  `The script sandbox failed.` for every pi `sandbox` result). The original error goes only to the
  host's `onInternalError` (`CodeModeInternalError` in `executor.ts`, one shared closed `stage`
  union: `load`, `isolate`, `cpu-limit`, `host-call`), through `reportInternalError`, which ignores
  what the observer throws or rejects with. Report exactly the failures that settle the execution
  (an isolate failing after the timeout or abort already answered is not reported), never script
  errors, timeouts, or aborts. A new fixed message gets a stage. `host-call` failures happen in the
  isolate, which reports them over RPC (`ToolHost.reportCallFailure`); the script shares the isolate
  and can fake them, so they are capped (`maxDynamicWorkerHostCallFailureReports`).
- Tool arguments make a JSON round trip. The pi executor runs the script in an inner
  `(async (tools, console) => {...})` whose `tools` is a guard proxy (`toolsGuardSource` in
  `node.ts`): the prefix shares line 1 (only line-1 columns shift) and the guard follows the script,
  whose frames are dropped from error stacks. Before a call leaves the VM the guard walks the first
  argument once as `JSON.stringify` reads it (`Object.keys` keys and array indexes read once, so
  getters run once; a callable `toJSON` is called once with the key, `''` at the root, and its
  result walked at the same path but not `toJSON`'d again) and builds a fresh copy (null-prototype
  objects and null-prototype arrays; `length` read once with unary `+`, which is `ToNumber`) that is
  what it sends: the checked value is the serialized value. It uses built-ins captured before the
  script runs (`Reflect.apply` for `toJSON`, the intrinsic `Date.prototype.getTime` for invalid
  dates, indexed loops instead of iterators), so scripts that change built-ins cannot alter what is
  checked or sent; only rejection message text (paths, type names) still reads script-mutable
  built-ins. It rejects with a `TypeError` `<label>: argument at <path> is ...` (non-finite numbers,
  invalid `Date`s, `undefined`/function/symbol array items and holes, function/symbol/bigint values,
  cycles, non-plain objects without `toJSON`) and, past its limits,
  `<label>: argument has more than 100000 values; ...` or `... is nested more than 64 levels deep`:
  a walk that cannot finish rejects, never forwards unchecked. `undefined` keys are left out
  (absent); DAG aliases are copied, not cycles. A getter or `toJSON` that throws rejects the call
  with its own error (as `JSON.stringify` would). Rejected calls are never sent to the host or
  recorded. Every key of pi's `tools` is wrapped; unknown members fall through to pi's proxy
  (suggestions). It is not a security boundary (`globalThis.tools` is unguarded); the registry still
  decodes. Other executors must apply the same rules (`CodeModeExecutorTool` docs): the guard
  source, `guardPrefix`, `guardSuffix`, and `encodedRejection` live in `guard.ts`, shared by both
  executors; never copy them.
- Call labels come from `codeModeCallLabels` (`catalog.ts`), shared by the guard (injected as
  `[name, label]` pairs in tool order, never derived from `Object.keys` order) and the host prefix
  (`CodeModeCatalogTool.callLabel`): pi binds `tools[identifier]` for the first tool with that
  identifier, then `tools[name]` if free, so the label is `tools.<identifier>` or, for a shadowed
  identifier, `tools["<name>"]` (a tool whose name is taken too is unreachable). The host passes it
  as `CodeModeExecutorTool.callLabel`; the pi guard recomputes only when it is absent. Cancelled and
  failed-unexpectedly rejections use the same label.
- Nested calls rejected for an error result, a `beforeNestedCall` failure, or `maxNestedCalls`
  reject with `<label>: <text>` (fallback text `Tool <name> failed.`); nested-call records keep the
  raw text (text parts only). A tool with an output schema but no `structuredContent` rejects
  (`returned an invalid result`).
- The description intro declares `FileRef` and `FileUnavailable` once and says "`string` results are
  text to read; parse JSON only when the tool says it returns JSON." Declarations, signatures and
  direct tool lines render file fields as `FileRef | FileUnavailable` when the output schema's
  `$defs` equal `toolFileJsonSchemaDefinitions` (`renderableOutput` in `catalog.ts`: sentinel
  constants the pi renderer quotes, replaced by the names after rendering; `withFileSentinels` never
  descends into the data keywords `const`, `enum`, `default` and `examples`); untyped tools render
  `string`. Result types keep the 60-character short-type budget.
- pi forwards only a rejection's message into QuickJS: the pi executor's tool bridge (`piTool` in
  `node.ts`) rejects every tool call with `rejectionPrefix` plus the JSON of `{ message, code? }`,
  and the tools guard (built-ins captured before the script runs) rebuilds the `Error` with its
  `code`. Globals are not encoded. Calls through the unguarded `globalThis.tools` see the encoded
  message.
- Code mode access is `write`; nested calls keep their own access metadata.
- Staged tool plans (ADR 0005): when `nested.staging` exists and `staging !== false`, the script
  gets a `stage(name, args)` global (spread args, fibers of a scoped `FiberSet`, not recorded as
  nested calls) over one `ToolPlanBuilder` per script; every nested call goes through
  `builder.admit` after `beforeNestedCall` (a rejection is recorded `error` and never runs). Only a
  successful script saves its plan (`finish`); a failed one discards it. The plan notice
  (`stagedToolPlanNotice` from `@yolk-sdk/agent/tools`, never a copy of its text) is appended after
  bounding (never cut) and `structuredContent.codemode.plan` carries
  `{ id, digest, count, reviewToolName }`; a failed save makes the result `isError` with
  `{ ok: false }`. An abandoned script's result names a plan it saved the same way (see the tool
  ledger rule above). The description lists `stage` and the stageable tool names only when staging
  is offered. Plan semantics live in `@yolk-sdk/agent/tools`; never re-implement them here.
- Input-required nested calls (ADR 0014): a nested result carrying the `input_required` marker
  (`toolInputRequired`) rejects like any error result (`error.code === 'input_required'`) and is
  also collected, so `structuredContent.codemode.inputRequired` (merged per review tool) and a
  notice appended after bounding name the review call even when the script caught the rejection. An
  abandoned script's listing does the same for its ledgered nested calls that paused (listed
  `failed`, "paused for input"). Ledger contract: the notices stay the last text, in this order,
  each after a blank line: the plan notice, then the input-required notice; and
  `codemode.{ok,plan,inputRequired}` keep their shapes. The agent ledger's `toolLedgerResult`
  matches them (each ref only with its notice where code mode writes it) to keep a stored result's
  plan and pauses over the bound (ADR 0005, ADR 0014).
- Stageable tools (ADR 0007; approval-gated, so scripts only stage them whatever their `callableBy`;
  stage-only ones are `callableBy: 'codemode'`): while the script may stage,
  `codeModeStageOnlyCatalog` adds every one to the discovery catalog only (`exposure: 'stage'`, no
  `tools` binding, not in `ALL_TOOLS`; the executor gets them as `unbound` keys so a direct call
  rejects with a hint to `stage()` them). `searchTools`/`describeNamespace` return their raw name
  with `stageOnly: true`; `describeTool` renders the `stage()` call and its argument type; `stage()`
  accepts the raw name or the catalog identifier. The description never names `search` or deferred
  stageable tools, so they leave it byte-identical once any stageable tool exists.
- `makeClassifierTool` is `access: 'read'` with `invokesModel: true`; it takes the classifier
  `classify` function or service; provider options stay host-owned. Each call takes the per-script
  permit, then a process permit (in that order, so a script's queue never holds process permits).
  Per-script semaphores are keyed by the parent tool call id of `<parentToolCallId>/<seq>` (else the
  call id) and removed when idle. The process limiter (`processLimiter`) is shared across scripts
  and registrations: the module-level `defaultClassifierProcessLimiter` (200) unless the host passes
  one from `makeClassifierConcurrencyLimiter(max)` or `false`. Both use `Semaphore.withPermits`, so
  interruption while waiting never leaks a permit. `costUsd` has no `AgentUsage` field: nested-call
  records carry token usage only, and cost stays in the result's `structuredContent.usage`. A
  classifier that answered (a result, or `ClassificationResponseInvalid`) without usage marks the
  result `usageIncomplete` (its usage is uncounted; a classifier that never reports usage marks
  every answered call); request and provider errors never do. Code mode copies each nested result's
  `usageIncomplete` onto its record, and the recorder ORs it onto the script's result.
- Catalog placement (ADR 0007): `makeCodeModeTool({ catalog })`. `description` (default) keeps the
  catalog in the tool description. `instructions` makes the description invariant
  (`renderCodeModeInstructedDescription`: intro, globals, `stage()` whenever staging is offered,
  even with no stageable tool yet, a pointer to the catalog) and contributes `instruct`:
  `codeModeCatalogInstruction`, key `yolk.codemode.catalog`, state `CodeModeCatalogSummary` (every
  namespace with count, description, listed count and listing; listed stageable names), always
  rendered in full (compaction keeps only the latest message, so a delta would lose the rest).
  `pinned` tools are always listed, outside the budget. Deferred `all` tools count as `search`
  (their declaration is not in model context). `searchCodeModeTools` ranks with the shared
  `rankToolSearchDocuments`.

## Tests

- `test/pi-executor.test.ts`: real pi executor end-to-end through `resolveTools`: store and image
  limits, cancellation, the executor concurrency cap, argument JSON rules and the guard (a
  table-driven case per rejection and allowed shape, snapshot semantics for getters and `toJSON`,
  value and depth limits; never executed or recorded), the unknown-key hint, call labels from the
  guard and the host (`"123"`, identifier collisions), line numbers, `return`, `exit()`, and
  `onInternalError` (`load`, `isolate`, fixed messages, a throwing observer, never for script
  errors, timeouts, or aborts).
- `test/cloudflare-executor.test.ts`: the Dynamic Worker executor with fake Worker Loaders: the
  built module evaluated in a fresh `node:vm` context (tools, globals, output, store writes, the
  guard, unbound tools, script and parse errors, timeout aborting tool calls), a loader whose `run`
  the test controls (abort, malformed replies, output decoding), `limits.cpuMs`, pending calls
  answered on return, timeout and abort, late calls never run, disposal, fixed failure messages
  (loader, isolate, CPU limit, failed host RPC), `onInternalError` (every stage with its original
  error, the `host-call` cap, a throwing observer, never for script errors, rejections, timeouts,
  aborts, or late isolate failures), `reuseKey` (runs apart in sequence and at the same time,
  identity, failed isolates, abort while named), and code mode end to end.
- `test/pi-prelude.test.ts`: the vendored prelude equals the installed pi's.
- `test/catalog.test.ts`: listing, fairness, stability, description hook, search, call labels.
- `test/script.test.ts`: `runCodeModeScript` over `nestedExecutor` (structured result, store,
  deadline clamp, failures, coded and plain refusals, `afterNestedCall`, interruption aborting the
  script and cancelling nested calls, no staging), `readOnlyNestedCallGate` (reads, `isReadCall`,
  writes, `invokesModel`, `admit`, `admitModelCall` (asked only for model tools, writes stay
  `not_read`, a throwing one refuses), fail-closed codes), the gate through `makeCodeModeTool`, and
  the pi executor end to end.
- `test/tool.test.ts`: limits and plumbing with a fake executor (defects, `beforeNestedCall`,
  backstops), bounding, store rebuild and bounds, the rejection prefix, and unprefixed nested-call
  records.
- `test/ledger.test.ts`: the tool ledger through code mode (crash then re-execution returns the
  interrupted listing and `interruptedCalls` and runs nothing, a failing `list`, arguments the
  ledger already cut, `interruptedCalls` bounds, long-script conflicts, completed replay, concurrent
  duplicates wait, replays over the bound keeping pauses and the staged plan, an abandoned script
  naming the plan it saved, read under the host plan id, and not when the read fails or times out,
  the plan is claimed, or a lookup guard rejects it), records past 256 calls with `maxNestedCalls`
  768, and `afterNestedCall` outcomes.
- `test/plan.test.ts`: staging through code mode (saved plan, nothing applied, description,
  fail-closed direct calls, failed scripts discard, ordering guardrails, invalid/duplicate/limit
  stages, ledgered replay, save conflicts, and the pi executor end to end).
- `test/classifier-tool.test.ts`: classifier tool through scripts, per-script and process caps
  (shared across scripts and registrations, `false`), permits released on interruption, errors.
