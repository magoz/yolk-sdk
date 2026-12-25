# Code mode

Status: accepted.

An agent should be able to write one short script that calls several tools, filters or aggregates
their results, and returns only what matters, instead of spending one model step per tool call and
echoing every intermediate result into the conversation. Add a code mode tool to Yolk: the model
writes JavaScript, a confined sandbox runs it, and the script reaches the outside world only through
the host's resolved tools.

## Terms

- **Code mode tool**: the model-facing tool (default name `codemode`) whose only input is
  `{ code }`.
- **Script**: the JavaScript the model passes as `code`. It runs as an async function body, so
  top-level `await` and `return` work.
- **Nested call**: a `tools.<name>(args)` call made by a script. It executes a real Yolk tool; only
  the script's output and return value reach the model.

## Motivation

- Hosts with many connectors advertise every tool schema on every model step. A fully connected 10x
  session exposes 100+ tools (Notion, Outlook, email, Todoist, Dropbox, OneDrive, Fortnox, and
  more), and speldosa adds about 50 generated connector tools to roughly 28 curated ones.
- Paginated, bulk, and aggregate work costs one model step per call. In Vercel Workflow each step is
  a model step plus a tool step: two function invocations, queue hops, durable events, and the
  growing context resent. Large results are truncated rather than filtered, so the model reads
  bounded slices of data it only needed to summarize.
- Non-chat models such as classifiers (see [Classifier models](0003-classifier-models.md)) are most
  useful applied per item, which requires a loop the model cannot express in tool calls.

## Decision summary

| Area             | Decision                                                                                                                                                                            |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Engine           | Depend on `@earendil-works/pi-codemode`, pinned exactly, behind a Yolk executor interface.                                                                                          |
| Package          | New public package `@yolk-sdk/codemode`; the pi executor lives behind a Node subpath.                                                                                               |
| Placement        | Scripts run inside the host's tool-batch step, never inside a `'use workflow'` function.                                                                                            |
| Nested calls     | Execute through the resolved tool set's normal execute path with the same host context.                                                                                             |
| Exposure         | New `callableBy` (`all` / `model` / `codemode`) and, for `codemode`, `discovery` (`listed` / `search`) on tools. ADR 0007 adds `pinned` discovery, `loading`, and stage-only tools. |
| Fail-closed rule | Approval, input, interaction, and background tools never run from code mode, whatever their `callableBy` says.                                                                      |
| Approvals        | Never inside scripts. Gated writes are staged and reviewed once ([ADR 0005](0005-staged-tool-plans.md)).                                                                            |
| Re-execution     | A host-supplied durable tool ledger runs each ledgered call (top-level and nested) at most once per key.                                                                            |
| Host-run scripts | `runCodeModeScript` runs a script outside a model step over `ResolvedToolSet.nestedExecutor`; the code mode tool runs every script through it.                                      |

## Engine

`@earendil-works/pi-codemode` (MIT, chosen at v1.0.0, now pinned at 1.6.0, single dependency
`quickjs-wasi` maintained by vercel-labs) runs each script in a fresh QuickJS VM compiled to
WebAssembly, inside a worker thread. The VM has its own linear memory and an optional heap cap; the
host owns the deadline and abort signal, sets a shared interrupt flag the VM polls, and terminates
the worker. The only capability inside the VM is calling injected functions. There are no timers,
`fetch`, `process`, `require`, modules, or `WebAssembly`.

Evidence from a deployed spike (Next 16.1.3, `workflow` 5.0.0-beta.42, iad1, Node 24.21, both
engines in one workflow, one step per engine, three runs):

| Scenario                                          | `@opencode/codemode` 2.0.22                         | `pi-codemode` 1.0.0              |
| ------------------------------------------------- | --------------------------------------------------- | -------------------------------- |
| Trivial script                                    | 1–19 ms                                             | 78–187 ms (new worker + VM)      |
| 200 parallel nested calls (50 ms each) and filter | 122–185 ms                                          | 142–208 ms                       |
| Aggregate 10k rows                                | 405–819 ms                                          | 116–165 ms                       |
| 1M-iteration loop                                 | 12.5–13.0 s                                         | 173–178 ms                       |
| Catastrophic regex, 1 s limit                     | ran 4.3–5.0 s, blocked the event loop ~4.95 s, `ok` | stopped at 1.0 s, loop lag ≤5 ms |
| Memory bomb                                       | stopped by timeout; no memory cap exists            | stopped by 32 MB cap             |
| Getter, class private field                       | fail                                                | pass                             |
| TypeScript annotation                             | fail                                                | fail                             |

Both engines needed `serverExternalPackages` to load inside a Next workflow step. Next's file
tracing then included pi's worker file and `quickjs.wasm` automatically.

Accept these pi limitations:

- About 80–190 ms per script on Vercel, because every execution starts a worker and VM. This is
  small next to one Workflow model step.
- The worker is created with `workerData` only, so it inherits a copy of `process.env`. Scripts
  cannot reach it (no `process` exists in the VM). Ask upstream for a worker-options hook.
- The VM's clock and `Math.random` come from QuickJS's WASI shim. Phase 2 replay captures
  nondeterministic values through a host `step()` global instead.
- Schemas only shape declarations; pi does not validate values. Yolk validates through the resolved
  tool set.
- pi buffers script output (text and images) on the host thread while the script runs. Since pi
  1.0.1 its prelude fails a script past 16 Mi characters or 100,000 output items, and Yolk bounds
  the result afterwards (characters, image count, and image bytes).

The Yolk executor interface hides the engine. Vendoring the MIT runtime is the fallback if Yolk
needs warm worker pools, worker options, or replay hooks that `globals` cannot express. A Workers or
edge executor (for example `@opencode/codemode` in a killable context, or Cloudflare's executor) can
be added for `cloudflare/agent` without changing the tool contract.

## Packaging

`@yolk-sdk/codemode` is a separate package because it brings a third-party engine, a wasm asset, and
a worker thread, and its executor is Node-only. This matches `@yolk-sdk/sandbox` standing beside
`@yolk-sdk/agent`.

- `@yolk-sdk/codemode` (runtime-neutral): `makeCodeModeTool`, `runCodeModeScript`,
  `readOnlyNestedCallGate`, the executor interface, catalog rendering, discovery helpers, result
  bounding, and `makeClassifierTool`.
- `@yolk-sdk/codemode/node`: the pi executor, with wasm and worker resolution owned by Yolk.
- Dependency direction: `@yolk-sdk/codemode` depends on `@yolk-sdk/agent` subpaths (`tools`,
  `protocol`, `classification`). `@yolk-sdk/agent` never imports code mode.

Host setup is one Next config line:

```ts
serverExternalPackages: ['@yolk-sdk/codemode', '@earendil-works/pi-codemode', 'quickjs-wasi']
```

## Placement in Vercel Workflow

The code mode call is one ordinary tool call inside the host's tool-batch step (`'use step'`, full
Node). Running the interpreter inside the `'use workflow'` function with nested calls as steps was
rejected: it requires a pure-JS engine in the replay sandbox, costs about three durable events per
nested call (a 200-item script approaches the 2,000-event replay slowdown), replays the script after
every step, and cannot enforce a timeout on a busy loop.

- **Duration**: clamp the script timeout to the step's remaining function budget minus a margin;
  default 120 s.
- **Re-execution**: Vercel's queue is at-least-once. Even with one configured attempt
  (`noWorkflowStepRetry`), a step can be redelivered while its first execution is still running
  (observed on canary.98: a 285-call script ran twice concurrently and applied a note append twice)
  or after it crashed. Hosts must supply a durable tool ledger (see
  [Durable tool-call ledger](#durable-tool-call-ledger)); step retry policy alone does not prevent
  duplicate writes.
- **Step output**: return the bounded script output and a bounded nested-call record, never raw
  nested results.
- **Concurrency**: cap concurrent executions per instance (Fluid compute shares instances) and the
  VM heap (default 64 MB).
- **Progress**: phase 1 reports nested calls in the final result. Streaming them live through the
  run's durable stream is a follow-up that needs a tool progress seam.

## Tool contract changes in `@yolk-sdk/agent`

These changes are useful without code mode and land first.

### Output schemas

Superseded by [Typed tool results](0013-typed-tool-results.md): a tool's `output` schema encodes its
result (`Schema.toCodecJson`), and that encoding is what nested calls resolve to; a typed result
without a value rejects, untyped tools resolve to their text parts, and file fields are
`FileRef | FileUnavailable`.

### Exposure

```ts
type ToolCallableBy =
  | { readonly callableBy: 'all' } // default
  | { readonly callableBy: 'model' }
  | { readonly callableBy: 'codemode'; readonly discovery?: 'listed' | 'search' } // default 'listed'
```

| Setting                                         | Meaning                                                                              |
| ----------------------------------------------- | ------------------------------------------------------------------------------------ |
| `callableBy: 'all'`                             | The model calls it as a normal tool call, and scripts can call it.                   |
| `callableBy: 'model'`                           | Only the model calls it. Scripts never can.                                          |
| `callableBy: 'codemode'`, `discovery: 'listed'` | Only scripts call it. Listed with its signature in the code mode tool's description. |
| `callableBy: 'codemode'`, `discovery: 'search'` | Only scripts call it. Not listed; scripts find it with `searchTools()`.              |

Tools with `callableBy: 'codemode'` are not sent to providers. Without a code mode tool in the same
tool set, models cannot reach them (host-run scripts still can, through
`ResolvedToolSet.nestedExecutor`), and resolution warns.

[ADR 0007](./0007-tool-exposure-and-catalog.md) adds `discovery: 'pinned'` (always listed, outside
the budget), the `loading` axis (deferred `all` tools count as `search` in the catalog), stage-only
approval tools, and `catalog: 'instructions'`, which moves the catalog below out of the description
into an instruction message.

Fail-closed rule: a tool with `ToolDef.approval`, `ToolDef.input`, `ToolDef.interaction`, or
`ToolDef.execution === 'background-v1'`, and the package-owned `question` and `subagent` tools, are
never callable from code mode. Marking them `all` behaves as `model`; marking them `codemode` is a
resolution error, except a stageable approval tool ([ADR 0005](0005-staged-tool-plans.md)), which
may be stage-only: scripts find it and only `stage()` it
([ADR 0007](0007-tool-exposure-and-catalog.md)).

### Nested tool access

A registration opts in with `nestedToolAccess: true`. `resolveTools` then passes its `execute` a
`nested` executor scoped to the same resolution:

```ts
interface NestedToolExecutor {
  /** Tools scripts may call: `callableBy` all or codemode, minus the fail-closed set and minus
   * every registration with nestedToolAccess (no recursion). */
  readonly tools: ReadonlyArray<{ readonly def: ToolDef; readonly moduleId: string }>
  /** Runs through ResolvedToolSet.execute with the same host context. */
  readonly execute: (call: ToolCall) => Effect<ToolResult>
  /** A call's effective access (`read` for a read-only call of a `write` tool, `isReadCall`);
   * `undefined` for tools `execute` would refuse. Recorded on `NestedToolCallRecord.access`. */
  readonly access: (call: ToolCall) => Effect<ToolAccess | undefined>
}
```

Nested call IDs are `<parentToolCallId>/<seq>`; they are the nested calls' ledger keys, and tool
executors receive a ready-made `idempotencyKey` (see
[Durable tool-call ledger](#durable-tool-call-ledger)). `ToolModule.id` is the namespace used for
grouping and search. Host wrappers apply to nested calls only when they wrap registrations or the
resolved tool set; executor decorators outside `ResolvedToolSet.execute` do not see nested calls.
`makeCodeModeTool` therefore takes an optional `beforeNestedCall({ call, context })` hook for
per-call run-authority checks: a failure rejects that nested call in the script and records it as an
error without executing it.

### Nested-call record

Add an optional bounded `nestedCalls` record and summed usage to `ToolResult`. Live nested
`ToolExecution*` events carrying `parentToolCallId` need a tool progress seam that does not exist
yet; they are a follow-up, and phase 1 exposes nested calls through the final result. The record
keeps up to the script's `maxNestedCalls` calls (default 256; it was a fixed 256 copied from pi,
which silently dropped later calls when a host allowed more), 8 KiB of arguments per call, and 32
KiB in total; it is marked incomplete when truncated, and per-status `counts` cover every call,
dropped ones included, so totals stay correct. Each entry holds the tool name, compact arguments,
status (`ok` / `error` / `cancelled`), duration, a truncated error, and token usage when reported
(`AgentUsage` has no cost field, so a tool's cost stays in its own result, for example the
classifier result's `structuredContent`). Nested results are not stored.

## Code mode tool contract

`makeCodeModeTool({ executor, name, inlineBudget, limits, deadline, loadStore, beforeNestedCall, afterNestedCall })`
returns a tool registration; the nested tools come from the `resolveTools` resolution it is part of.
There is no `mode` option in v1: the only behavior is the former `mode: 'on'`.

- **Input**: `{ code: string }`. A leading `// @options:` line is not supported in v1; limits are
  host-owned.
- **Callable tools**: every tool in the same resolved tool set with `callableBy` `all` or
  `codemode`, except the fail-closed set. Nested calls run through `ResolvedToolSet.execute` with
  the run's host context, so input decoding, access metadata, and registration-level host wrappers
  (for example external action claims) apply as for direct calls. Run-authority checks that live in
  executor decorators must move to `beforeNestedCall` or registration wrappers.
- **Description**: the script globals in one line each, then tool declarations grouped by namespace.
  `codemode`/`listed` tools are listed within an inline token budget (default 3,000 estimated
  tokens) filled fairly across namespaces, one tool per namespace per round. `codemode`/`search`
  tools contribute nothing (no headings, hints, or counts), so the description stays byte-identical
  as connectors change and the prompt cache survives; one fixed line points scripts to
  `searchTools()`, `describeTool()`, and `describeNamespace()`. `all` tools keep their normal
  declarations in their own description; the code mode description gives each one line, outside the
  budget, saying how scripts call it and what it resolves to. An optional `ToolModule.description`
  shows under the namespace heading.
- **Globals**: `tools.<name>(args)`, `searchTools(query, { limit?, namespace? })` (BM25 over names,
  descriptions, and namespace descriptions; hits carry a one-line call `signature`),
  `describeTool(name)`, `describeNamespace(name)`, `text()`, `image()`, `console.*`, `return`,
  `exit()`, `store()`/`load()`.
- **Preprocessing**: strip TypeScript annotations before execution; both evaluated engines reject
  them and models shown TypeScript declarations write them.
- **Result**: a `Script completed` or `Script failed` header, wall time, text and image output in
  order, and the JSON return value, bounded with a head-and-tail cut. A failed script keeps its
  partial output, the error, and the calls already made with a statement that they were not undone.
  Unknown tool names produce close-match suggestions.
- **Store**: `store()` writes from a successful script are persisted in the code mode result's
  `structuredContent` and rebuilt from the transcript for later scripts, which works for stateless
  Next, Workflow, and the Cloudflare Durable Object alike. The rebuild applies only results of the
  code mode tool (by tool name). Small values only: 256 KiB per value, 1 MiB in total; the rebuild
  drops writes beyond them.
- **Limits**: timeout (clamped as above, with an Effect backstop 5 s after it), VM heap, maximum
  nested calls per script, output size, and image count and bytes. All are host-configurable with
  safe defaults.
- **Surfaces**: hosts decide where to advertise the tool. Voice sessions do not get it in v1.

- **Hooks**: `beforeNestedCall({ call, tool, access, context })` admits or refuses each nested call,
  seeing the called `NestedTool` and the call's effective access (`nested.access`); it fails with a
  message or a `CodeModeNestedCallRefused({ code, message })`, whose `code` the script sees as
  `error.code`. `afterNestedCall({ call, outcome, durationMs, context, result? })` observes each
  admitted call with outcome `success`, `failure`, or `interrupted` (as opencode's `tool.after`).
- **Return value**: it stays in the model-visible text (`Return value:` and its JSON).
  `structuredContent.codemode` keeps `{ ok, storeWrites?, plan?, inputRequired? }`: it is persisted
  with the transcript and matched by the ledger's bounding, and an unbounded value there would grow
  both. Hosts that need the value run the script with `runCodeModeScript`.

### Host-run scripts

A host may run a script itself, outside any model step and without a tool call, for example a
background check on a schedule whose result decides whether to wake a session.
`runCodeModeScript({ executor, code, nested, parentCallId, limits?, deadline?, store?, beforeNestedCall?, afterNestedCall?, staging? })`
is the one script runner: `makeCodeModeTool` calls it for every script (with its registration's
`nested` and the call id), so dispatch, limits, the deadline clamp, the executor backstop,
interruption, the store, and both hooks are shared. It returns data instead of text and never fails:
`ok`, the JSON `value` and `storeWrites` of a successful script or its `error`, the unbounded
`output`, every nested call (`calls`, with the `refusal` of each call `beforeNestedCall` refused),
the bounded `nestedCalls` record and usage, `inputRequired`, the staged plan outcome (`staged`),
`timeoutMs`, and `wallTimeMs`.

- **Nested access without a call**: `ResolvedToolSet.nestedExecutor({ parentCallId })` returns the
  executor a nested-access registration gets, bound to a host id: the same tools, dispatch path
  (`executeRegistration`), host context and ledger, with nested ids `<parentCallId>/<seq>` under
  parent key `parentCallId`. It never offers staging: a plan needs a model step to review it.
- **Read-only gate**: `readOnlyNestedCallGate({ admit?, admitModelCall? })` is a ready-made
  `beforeNestedCall` that admits a call only when its effective access is `read` (so `isReadCall`
  counts) and its tool is neither approval-gated nor `invokesModel`; it fails closed for tools
  without effective access. Refusal codes: `unavailable`, `approval_required`, `invokes_model`,
  `not_read`. `admit` relaxes only the access check, for writes the host knows only read.
  `admitModelCall` relaxes only the model check, for model calls whose cost the host accepts (a
  bounded `classify`, not an open-ended child run); the call must still read, so the two checks stay
  independent: access says what a call changes, the trait what it costs. A predicate that throws
  refuses the call.
- **Tools that call a model**: `ToolRegistration.invokesModel` (and the `makeTool` option) marks a
  tool whose calls spend model usage whatever their access. `resolveTools` copies it to
  `ToolMetadata` and `NestedTool`; it is never sent to providers. `classify` and `subagent` set it.
  It is a trait for host policy, not an access level: access says what a call changes, the trait
  what it costs.

### Known gap: polling

Scripts have no timers, so tools that poll (`kie.get_task`, polling loops) would spin. Until a tool
offers a `wait` parameter or Yolk adds a deadline-bounded host `sleep()` global, such tools should
be `callableBy: 'model'`.

## Durable tool-call ledger

Hosts re-execute steps: Vercel's queue is at-least-once, so a tool-batch step runs again after a
crash and, in practice, concurrently with a still-running first execution. Without protection both
executions run every write. pi and opencode code mode have no durability (opencode's hooks leave
durable side effects to the host), so Yolk adds a ledger in `@yolk-sdk/agent/tools`.

- **Contract**: `ToolLedgerStore` is host-implemented storage scoped by the host (for example the
  Workflow run id, `scope`), with `claim`, `heartbeat`, `complete`, and `list(parentKey)`. `claim`
  atomically inserts a claimed entry (`Fresh`) or classifies the existing one as `Completed`,
  `InFlight` (live lease), or `Abandoned` (lease expired, no outcome). Claims are never taken over,
  so heartbeats and completion need no fencing. `ToolLedgerEntry` is the persisted Schema: key,
  parent key, tool name, an 8 KiB compact-argument preview with `argsTruncated`, the `argsDigest`
  (SHA-256 of the full arguments' canonical JSON), claim and lease times, and the outcome
  (`Succeeded` with a bounded, wire-safe `ToolResult`, or `Failed` with the `ToolError` fields;
  never causes or provider bodies). `makeInMemoryToolLedgerStore` is the reference implementation.
  Store operations must be interruptible (for example `Effect.tryPromise` with the `AbortSignal`):
  the ledger's timeouts interrupt an operation and wait for it to stop, so they cannot cut
  uninterruptible store work.
- **Argument digest**: `argsDigest` is a stable, host-persisted format (text, `char(64)`):
  lower-case hex SHA-256 of the UTF-8 bytes of the canonical JSON of the raw `call.params` (compact,
  object keys sorted by UTF-16 code units, `JSON.stringify` number and string rules). It is a
  conflict fingerprint, not a security boundary, so changing the canonical form would turn replays
  that span a deploy into conflicts. The hash is a synchronous, runtime-neutral implementation
  (`packages/agent/src/tools/sha256.ts`, checked against FIPS vectors and `node:crypto`) so
  `toolLedgerArgs` stays a pure synchronous helper with no failure path before `claim`, and ledgered
  calls never wait on asynchronous work that `TestClock` cannot see. Limits: call ids must be unique
  within a scope (equal arguments under a reused id replay the earlier result), unserializable
  arguments share one digest, and integers beyond 2^53 lose precision before hashing.
- **Clocks**: `claim` and `heartbeat` receive the lease length `leaseMs` and the caller's `Clock`
  times (`nowMs`, `leaseExpiresAtMs`). A store uses one clock for every lease: its own (for example
  Postgres `now() + leaseMs`, classified against `now()`, so instances with skewed clocks agree) or
  the caller's (clock-agnostic stores such as the in-memory one).
- **Seam**: `resolveTools(modules, context, { ledger })`, an explicit option like `interactionHost`:
  the ledger belongs to one resolution (one step and run scope), keeps `ResolvedToolSet.execute`
  free of service requirements, and absent means exactly the previous behavior. It applies inside
  the registry where top-level calls and nested calls share one registration path, so neither can
  bypass it. Interaction and input tools keep their own HITL receipts. Keys are `call.id` and, for
  nested calls, `<parentCallId>/<seq>` with the parent as `parentKey`. Default policy: every
  non-`read` tool plus the built-in `subagent` tool (`read`, but its child run would repeat its
  writes and its child calls get fresh ids), except calls a registration's `isReadCall` marks as
  read-only (a crashed read stays retryable; policy input `readCall`); hosts override it with
  `isLedgered` and must add their own delegation tools there.
- **Semantics**: `Fresh` runs the call, heartbeats the lease, and completes with the outcome.
  `Completed` returns the stored result (or fails with the stored `ToolError`) without executing.
  `InFlight` waits (Effect `Clock`) until completed or abandoned, or until `maxWaitMs`/`deadline`,
  then returns a model-visible timeout result; it never executes, and each poll is bounded by the
  remaining wait. `Abandoned` never re-executes: it returns a model-visible result saying the call
  may already have been applied and must be verified. A different tool name or `argsDigest` under
  the same key is a model-visible conflict (never decided by the bounded preview). Claim failures,
  polls included, fail closed (nothing runs); heartbeat and completion failures (each of up to three
  `complete` attempts bounded to 5 s, each heartbeat to 5 s or a sixth of `leaseMs` when shorter)
  are logged and leave the entry claimed (later read as abandoned), never masking the live result.
  The heartbeat interval (default a third of the lease) is clamped to half the lease minus the
  heartbeat bound, so after one heartbeat fails at its bound the next one still lands within the
  lease; a stalled process can still let it lapse. `deadline` bounds only the wait for a duplicate:
  completion can add about 15 s after the call returns, which hosts reserve in the step budget.
  Every returned result or `ToolError` is recorded before an interruption takes effect (a
  `ToolError` also when its cause carries interruptions); defects, and interruption without a
  `ToolError`, never record an outcome.
- **Observability**: `onLedgerDecision({ key, parentKey?, toolName, decision, waitedMs? })` is
  called once per ledgered call with `fresh`, `completed`, `in_flight_wait`, `in_flight_timeout`,
  `abandoned`, or `conflict`, so hosts can log and count replays. It never affects execution: throws
  and rejected promises are logged and ignored.
- **Idempotency key**: executors receive `idempotencyKey` (`<scope>:<ledger key>`), stable across
  re-executions, for external APIs that deduplicate: defence in depth for a crash between the tool's
  commit and `complete`.
- **Code mode**: the `codemode` call is itself ledgered (access `write`), so a re-executed call
  never runs its script again. `Completed` returns the stored result; `InFlight` waits; `Abandoned`
  returns an interrupted result listing that script's ledgered nested calls as applied, failed, or
  unknown (claimed, no result), stating that they were not undone; hosts get the same entries in
  `structuredContent.codemode.interruptedCalls`
  (`{ calls: [{ key, toolName, args, status }], complete, counts }`, bounded like `nestedCalls`).
  When `list` fails the result stays interrupted and says the nested calls may have been applied
  (`interruptedCallsUnavailable`), never an empty listing. Nested write calls are ledgered under
  `<toolCallId>/<seq>`. Deterministic script replay is not part of this; it stays with phase 2.

## Phase 2: approvals inside scripts

Superseded for gated writes by [Staged tool plans](0005-staged-tool-plans.md): scripts stage
approval-gated calls with `stage(name, args)` and a person reviews the plan once. The
abort-and-replay design below stays deferred until a script needs a gated call's result mid-run.

Not part of phase 1. When a script reaches a call that needs approval:

1. Abort the pass. Record the nested calls already applied, with their results, in sequence.
2. Return a paused code mode outcome. In Workflow, the step output persists the record; the existing
   `awaitingInput` → `createHook` path waits for the decision.
3. On approval, re-run the same script with the same execution identity. Applied calls return their
   recorded results; the approved call executes; the script continues to completion or the next
   approval.

Constraints: approval identity binds the outer call ID, sequence number, tool name, and canonical
arguments, following the `background-v1` binding. A sequence mismatch on replay is a divergence
error. Approval-gated calls must run sequentially because `Promise.all` arrival order can change
between passes. Nondeterministic values go through a host `step(name, fn)` global. Recorded values
are bounded and never truncated, because truncation changes replay.

## Rejected alternatives

- **`@opencode/codemode` as the default engine**: a subset interpreter that runs on the host thread.
  Host regex cannot be interrupted (it blocked the function for about 5 s in the spike), it has no
  memory cap, real computation is about 73× slower, common syntax fails, and it pins
  `effect@4.0.0-rc.112` as a regular dependency. It remains an option for non-Node runtimes.
- **opencode's binary exposure** (`codemode: true | false`): no "callable by both" level, so a
  host's everyday tools must choose between direct calls and scripting.
- **Writing our own engine on `quickjs-wasi`**: rebuilds about 1,000 subtle lines (interrupts,
  termination, memory caps, stack guard, bridge, cancellation, deadlock detection) for no new
  capability.
- **Interpreter inside the workflow function**: see Placement.
- **Calling tool executors directly from scripts**: skips input decoding and host wrappers.

## App guidance

Exposure is host policy. Example for speldosa:

- `all`: `web_fetch`, `web_search`, `knowledge_*`, `cms_lookup`, `cms_manage`, `sales_lookup`,
  `sales_manage`, `sales_playbook_lookup`, `sales_playbook_manage`, `just_bash`, `upload_tmp_file`,
  `gmail`, `resend`, `github_create_issue`, `resource_cards_grid`.
- `model`: `question`, `subagent`, `skill`, `update_task_goal`, `manage_tasks`, `sales_mark_won`,
  `sales_playbook_remove`, `telegram_send_message`, `sandbox`, `kie`, approval-gated connector
  deletes, destructive Afloat tools, and voice-only tools.
- `codemode` + `listed`: `classify`.
- `codemode` + `search`: remaining connector and MCP tools, `github_repository_activity`,
  `cms_upload`, `manage_skills`.

Speldosa's `ai-chat/AGENTS.md` rule against wrapper or meta-tools for parallelization must be
revised before it adopts code mode. Native same-turn batches remain the way to run a few independent
calls.

## Implementation and acceptance plan

1. **Tool contract** (`@yolk-sdk/agent`): `output` schemas, connector output pass-through,
   `callableBy`/`discovery`, the fail-closed rule, nested tool access, `nestedCalls` and usage on
   `ToolResult`, provider tool lists that omit `codemode`-only tools, and the durable tool ledger
   (`@yolk-sdk/agent/tools`). Live nested progress events follow later.
2. **`@yolk-sdk/codemode`**: executor interface, pi executor under `/node`, `makeCodeModeTool`,
   catalog and discovery, type stripping, bounding, store persistence, the ledgered `codemode` call
   and its interrupted results, limits, and `makeClassifierTool` once
   [Classifier models](0003-classifier-models.md) lands.
3. **Reference integration**: `examples/next` dogfood behind a flag, Workflow placement, the Next
   config line, docs pages, package exports, smoke imports, and a changeset.
4. **Measurement in 10x** before stable release: inbox triage, Fortnox follow-up, and Dropbox or
   OneDrive pagination compared with direct calls on DeepSeek V4.1 Flash: steps, tokens, latency,
   first-try script success, and Workflow events.
5. **Phase 2 approvals**: gated writes shipped as staged tool plans (ADR 0005); abort-and-replay
   remains deferred.

Tests must demonstrate:

- Nested calls go through `ResolvedToolSet.execute`: invalid input never executes, host wrappers
  run, and run-authority restrictions hold.
- Fail-closed tools cannot run from scripts under any `callableBy` value.
- `codemode`-only tools never reach provider tool lists; `search` tools never appear in the
  description; the description is stable when such tools change.
- Timeouts, memory caps, runaway regexes, and aborts end the script without blocking the host event
  loop, and running nested calls are cancelled through their signal.
- Output, nested-call records, and store values respect their bounds; failed scripts keep partial
  output and report calls made.
- Store writes persist only for successful scripts and replay correctly from transcripts.
- With a ledger, a re-executed ledgered call (direct or nested; by default writes and `subagent`)
  never runs twice under the same key: completed calls return their stored result, concurrent
  duplicates wait, abandoned calls and scripts never re-run, and other read tools bypass the ledger.
- The pi executor loads inside a deployed Next workflow step with the documented config.
