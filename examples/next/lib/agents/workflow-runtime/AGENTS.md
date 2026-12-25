# App Workflow Runtime

App-owned Vercel Workflow wrappers over `@yolk-sdk/vercel-workflows`.

## Boundaries

- Package owns generic durable model/tool step loop contract.
- App imports `runVercelAgentWorkflow` from `@yolk-sdk/vercel-workflows`; route boundaries use
  `@yolk-sdk/vercel-workflows/effect` around public `workflow/api` calls.
- App owns concrete `'use workflow'` / `'use step'` functions because auth, providers, tools, prompt
  policy, and telemetry are app-specific.
- Keep Effect runtime work inside `'use step'` functions only; orchestration body must not call
  `Effect.runPromise`.
- Workflow args/state are plain wire data; decode with Schema inside steps.

## Stream/event rules

- Steps write protocol events to `getWritable<Uint8Array>()` as NDJSON.
- App steps use `writeDurableAgentEvent`; normal ids are `workflow:<runId>:<step>:<sequence>`. The
  model step's live events (everything `runModelStep` emits, `LLMStreamStart` included) also carry
  `executionId` `<stepId>:<attempt>:<uuid>` (`getStepMetadata()` plus a UUID made once per step
  body: the attempt alone repeats once a step allows retries, since Workflow 5.8 re-runs a discarded
  speculative body of a `maxRetries > 0` step under the same attempt; this step sets
  `maxRetries = 0` today), appended to the id
  (`workflow:<runId>:<step>:<sequence>:<stepId>:<attempt>:<uuid>`) and set on the event with the
  step's number as `executionStep` (it must be `runModelStep`'s `step`), so a retried or redelivered
  model step never reuses an earlier execution's ids. `AgentEnd` and tool-batch events stay plain.
  Tests that run steps inline (no platform step context) fake `getStepMetadata` in their `workflow`
  module mock (`workflow-host.test.ts`, the one example suite still allowed `vi.mock`, by a reasoned
  directive, the second of the two exceptions, until #474 gives the steps a host port).
- Error events use run-scoped stream ids: `workflow:<runId>:error:<step>:<sequence>`.
- Carry `eventSequence` through model/tool step results so retries/replay can de-dupe; reset it for
  fresh independent streams.
- Client/react reducers de-dupe by optional `eventId`; events without ids still replay.
- `AgentAwaitingInput` pauses protocol while the Workflow writer stays open until
  resume/close/error; clients must not abort the HTTP body at HITL pause.

## Step split

- Model step runs one model step, streams deltas, and folds assistant message/tool calls/usage with
  `collectModelStep`; admission fencing uses `decorateLLMProvider`.
- The finalized collector is deliberate: `collectModelStep` re-fails incomplete streams and never
  promotes partial output into a Workflow continuation. `@yolk-sdk/harness/outcome`
  (`attemptModelStep` / `attemptToolBatch`) is not a drop-in replacement;
  Continue/Retry/RecoverFull/Compacted need an explicit host recovery, checkpoint, and
  wire-projection policy that this Workflow state does not carry.
- Parent tool orchestration preflights the entire batch, dispatches bounded individual tool/child
  work, then merges ordered `ToolResultMessage`s. Foreground child results add usage once;
  background observations never charge that usage to the parent.
- Failed tools still append `ToolResultMessage.isError`; never resume the model with dangling host
  tool calls.
- HITL tool step records the pause (its id, the `eventId` its `AgentAwaitingInput` is about to get,
  which clients name when they answer; its own `agentWorkflowHitlHookToken`, from the step and the
  answers its batch already took; and its requests) in the run's registry row, writes
  `AgentAwaitingInput`, returns hook metadata, and the workflow waits on `createHook` before
  rerunning the tool step with the response. Approval, question, and typed input pauses all flow
  through the same hook; the tool step passes `runtime.config.inputs` into
  `prepareToolBatch`/`runToolBatch` so input validators survive durable resume.
- Before adding a hook response to batch history, `acceptWorkflowHitlResponseStep` checks its
  request id, call id, and semantic type against the current pending requests. Stale/duplicate
  responses are discarded and the durable hook reopens (the previous one is disposed first: one live
  hook per token); a taken response marks the pause delivered (a failed mark fails the step so the
  platform retries it; once those retries run out, the run ends `AwaitInputFailed`); schema-invalid
  current responses re-pend through loop validation. First valid input/cancellation wins when
  preflight replays a sibling batch.
- Runs paused before the one-token-per-pause change (token `agent-hitl:<runId>`, no stored pause)
  cannot be resumed after deploying it: the route finds no pause and answers 409. The example has no
  migration path; stop such runs and start again.
- Close/error steps own final stream closure; `workflow-error.ts` maps typed route/loop/runtime
  errors to in-band `AgentError` codes.

## Tests

- `run-agent-workflow.test.ts` guards no Effect runtime calls in `'use workflow'` body and dynamic
  step imports.
- `run-agent-workflow.ts` and `workflow-child-steps.ts` own the directive wrappers. Import
  `agent-workflow-steps.ts` / `child-control.ts` dynamically **inside** those steps; static runtime
  imports pull Node-only provider/MCP/tool dependencies into the Workflow bundle even when unit
  tests pass. `workflow-contract.ts` holds shared pure transport helpers. Runtime implementations
  have no directives; wrappers own retry policy.
- Route model tests live under `examples/next/app/api/agent/workflow*`.
- Package directive behavior is tested in `packages/vercel-workflows` with `@workflow/vitest`.

## Independent Workflow children

- `runAgentWorkflow` returns the structured SDK terminal outcome. `runChildAgentWorkflow` is a
  separate physical Workflow run, with its own model/tool steps and stream, bounded by
  `maxChildWorkflowSteps`. Effect/provider/tool work stays inside steps.
- Workflow `subagent` defaults to isolated foreground; `background: true` returns an accepted handle
  after durable reservation/attachment. Parent continues without waiting for child completion.
  Inline `/agent/next` execution remains unchanged.
- `subagent_status` and `subagent_wait` accept the original `tool_call_id` plus optional
  `parent_turn_id` from the accepted handle, allowing later turns to retrieve a prior child. All
  reads enforce the authenticated owner. Wait uses Workflow sleep plus short reads; lookup results
  nest the original result and do not emit a second launch ToolResult or usage delta. Background
  launches always return acceptance, even when the child finishes before the acknowledgement.
- The registry row keeps each finished child's encoded `ToolResult` (`children[].result`). Rows from
  canary.197 or before have the old names (ADR 0028), and the example ships no migration: with every
  run ended, delete the rows, or run `convertSavedToolResult` once over each `result` that is not
  null. Left alone, an old row still reads, and lookups hand on its result with the old names
  inside.
- Lookups refuse a parameter they do not have and name the ones they do (`decodeLookupParams`): they
  bypass `makeTool`, and dropping an old `parent_run_id` would look under the current parent.
- After parent termination, `GET /api/agent/workflow/:runId/children/:toolCallId` remains an owned
  durable status/result lookup. Each child has its own durable stream, but no owned child-stream
  endpoint is exposed: the parent run stream route does not accept physical child run ids. No forced
  completion notification or automatic parent restart is implemented.
- Foreground launches and `subagent_wait` explicitly cap each observation at 32 short reads with at
  most 31 Workflow sleeps: 1s, 5s, 15s, then 30s capped (14m21s total scheduled sleep, excluding
  step latency/retries). On budget exhaustion return a pending/running observation with the original
  parent/call handle in both model-visible text and structured content, not a child completion or
  usage charge. A later lookup/wait can recover the final result. If a foreground observation ends
  at the ceiling or with uncertainty, its child usage remains in the child's outcome and is not
  subsequently attributed to any parent `AgentEnd`; later lookups remain usage-free. This is
  preventive event-log/replay hardening, not a claim about any hosted platform quota.
- `services/agent-workflow` owns a bounded registry in `agentWorkflowRun`: one locked parent row
  with immutable unique call-id reservations. `maxWorkflowChildren` caps lifetime reservations and
  `workflowToolConcurrency` bounds parent dispatch (pure `policy.ts`). The first child admission CAS
  fixes one physical owner; start-response attachment repairs a pre-admission failure without
  stealing an existing owner. Duplicate physical runs exit before model work. No time-based lease
  stealing.
- Stop serializes with reserve/admit on that same parent row, records a permanent tombstone
  **before** sweeping children and parent independently, and returns 503 for incomplete sweeps so
  callers can retry. Even a completed/failed parent can be stopped. Active provider/tool work is
  best-effort cancellation only; admission is rechecked before every provider attempt (including
  after retry delay), subsequent model/tool step, queued tool dispatch, and each code mode nested
  call (`beforeNestedCall`). Admission fencing cancels without provider retry; unexpected
  admission-store failures also fail closed.
- Launch failures record uncertainty rather than a false terminal child outcome. Confirmed
  background reservation/attachment acknowledges without reading platform status. Typed
  `WorkflowRunNotFoundError` from a resilient start stays pending until `childAdmissionWaitMs` (60s
  from reservation), then ends that observation as unconfirmed; other platform errors remain errors.
  Shared read `done` ends polling; `uncertain: true` explicitly disclaims a terminal child outcome.
  Tool uncertainty observations use `done: false`, never emit `SubagentCompleted`, and charge no
  usage. Late self-admission and eventual owned result lookup remain possible until Stop; never
  steal ownership or claim the child failed solely because a start response was lost.
- Child requests are encoded before reservation; the post-reserve decode reads the immutable
  schema-encoded request (including on duplicate reservations). A lost reservation commit response
  is marked uncertain best-effort and returns a nonterminal control observation; if recovery storage
  also fails, report it safely and rely on the bounded grace/lookup. Do not release/reuse
  reservations after an ambiguous commit/start response. Unavailable cross-owner tool handles
  resolve inside the read step without durable retries; the shared owned read still throws
  `WorkflowRunForbidden` so HTTP retains 404 ownership enforcement.
- Parent completion/failure never invokes Stop. Child terminal persistence is independent of parent
  finalization. Platform failed/cancelled/completed status is a short-read fallback when no terminal
  result was persisted; platform completed without an application outcome is an error, not success.
- Child steps rebuild provider credentials, prompt and tools from the host user/request. No
  providers, tokens, tool closures or Effect objects cross Workflow args. Children omit delegation,
  question, generalized typed input tools, skill management and manually approved tools.
- Parallel parent calls use `workflow:<runId>:tool:<step>:<index>` event namespaces, avoiding shared
  mutable sequence counters. Parent launch events precede child execution, and completion skips
  duplicate start events. Child events never write to or close the parent stream. Rejected dispatch
  stops new work but settles in-flight siblings and preserves their partial results/usage.
- Schema addition requires the host's normal reviewed schema rollout before running this example.
  This implementation does not provision or push/migrate any database. Registry retention/pruning is
  host policy; do not delete tombstones while late runs can still execute. Pre-existing runs without
  registry ownership rows are intentionally inaccessible to owned run routes.

### Offline validation

Fake registry/control tests run without DB and share the pure production transition. Child control
Effects accept `ChildWorkflowIdentity`, `AgentTextRuntimeFactory`, and `AgentWorkflowStore` layers;
control-only tests supply a runtime factory that fails if called. Live runtime factories capture the
caller-provided service context and preserve the builder's typed failures; the enclosing step owns
that context's lifetime. Directive wrappers and workflow-host tests continue exercising the concrete
production entrypoints. `workflow-host.test.ts` executes actual host entrypoints, serializers and
the agent loop with fake provider/store/platform boundaries, including cross-run lookup, launch
failure, foreground event order, HITL and Stop. The test world opens a hook only once the workflow
yields after creating it, as the platform does, so a test that resumes a pause's hook directly
(`resumePauseHook`) retries `HookNotFoundError` while the pause is pending, as the resume route
does. Package `@workflow/vitest` tests cover real isolated run/step behavior. Do not use root
`test:run` here: it pushes the DB schema. Run `pnpm --filter @yolk-example/next build` to validate
the actual Workflow bundle graph (typecheck and fake-platform tests cannot catch Node-only
dependency leakage). The build may need the Google Inter font cache/network. A successful build is
not DB-locking, credential reconstruction or hosted cancellation validation.
