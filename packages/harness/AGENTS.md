# Harness Package

`@yolk-sdk/harness` owns **run lifecycle**, not the agent loop and not product policy. Composition
of model/tools remains `@yolk-sdk/agent/loop` Layers. Interception is service decoration, not hooks.
There is no `World`.

## Subpaths

| Subpath                                   | Source                         | Role                                                                                                                                  |
| ----------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| `@yolk-sdk/harness`                       | `src/index.ts`                 | Tiny root                                                                                                                             |
| `@yolk-sdk/harness/coordinator`           | `src/coordinator.ts`           | Process-local doorbell coordinator                                                                                                    |
| `@yolk-sdk/harness/store`                 | `src/store.ts`                 | `RunStore` claim/release contract + in-memory                                                                                         |
| `@yolk-sdk/harness/inbox`                 | `src/inbox.ts`                 | Admission / steer / queue items plus in-memory HITL park/generation state (not durable)                                               |
| `@yolk-sdk/harness/driver`                | `src/driver.ts`                | `Driver` + `makeHarness`                                                                                                              |
| `@yolk-sdk/harness/driver/memory`         | `src/driver/memory.ts`         | In-memory driver + harness layer for tests                                                                                            |
| `@yolk-sdk/harness/driver/durable-object` | `src/driver/durable-object.ts` | Snapshot `RunStore` + driver for Durable Object storage                                                                               |
| `@yolk-sdk/harness/outcome`               | `src/outcome.ts`               | `attemptModelTurn` / `attemptToolBatch` step outcomes (`Completed`, `AwaitingInput`, `Retry`, `Continue`, `RecoverFull`, `Compacted`) |

## Boundaries

- Core (coordinator/store/inbox/driver) is Effect only. No Next, React, Node builtins, DB, or auth.
- Only `src/outcome.ts` may import `@yolk-sdk/agent/{loop,protocol,compaction}`.
- Do not model users, teams, orgs, billing, or product permissions. Run ids are opaque strings.
- Hosts own tool catalogs, prompts, auth, concrete Store/Inbox adapters, and `'use workflow'` files.
- `@yolk-sdk/vercel-workflows` stays protocol-free; a Vercel driver (later) wraps it, it does not
  import harness protocol types.
- Durable compaction is a host/harness _step_, not `ContextTransformer`. Do not persist transformer
  checkpoints. Overflow before published output may return `Compacted` when the host supplies
  `compact` and `overflowCompactionAttempt` is still under budget (`0` by default, compact once).
  `Compacted` returns the incremented count for the host to persist with the compacted messages and
  pass on the next attempt; omitting or resetting the count has no cross-invocation guarantee.
  Overflow after output, or after the budget is spent, is terminal. In-process silent retry still
  uses `makeContextOverflowRetryProvider` on the provider Layer. Do not install both on one path.

## Design rules

- `Driver` is the durability strategy (`InProcess` claims, later Workflow / Durable Object). Not
  `Runtime`, `World`, or `Executor`.
- Coordinator: one busy period per run id; `"input"` subsumes `"steer"`; interrupt claims the
  doorbell. Private settlement receipts succeed a Deferred with `Exit` as a value and flatten at
  public waiters so interruption can reach every observer on Effect 4.0.0-beta.80; this does not
  globally fix native `Deferred.done`. The drain boundary skips `options.drain` when already
  stopping so a delayed interrupt cannot enter host work after `started`; end-of-drain coalescing
  and both settlement hooks stay unchanged. An interrupt (and an admit) can still land after that
  check, so the drain also receives a `stopping` read of its execution, which Driver forwards to
  `Inbox.beginDrain` to re-check under the gate. Driver issues the drain token and runs `endDrain`
  as one `Effect.acquireUseRelease`, so no interrupt lands between them; the owner's `beginDrain`,
  gate wait included, is therefore uninterruptible, and an interrupt arriving there is delivered
  once it returns. `started` is invoked lazily inside the existing uninterruptible mask so a
  synchronous throw cannot leave a ghost execution. Interrupt transitions capture the exact old
  owner, write stopping/doorbell/reason, and synchronously fork one FiberSet-owned request effect
  (`Effect.yieldNow` then public Fiber `interruptUnsafe`) in that same lazy state transition.
  Callers join that request fiber only (`Fiber.join`) to acknowledge delivery, not owner settlement.
  The initial yield prevents owner → resumed-caller → owner cyclic reentrancy under the Inbox gate.
  `terminalStop` while already live-stopping joins the same outstanding request and does not fork a
  second interruption. Generic already-stopping still returns false without replacing the first
  reason. That request may run interruptible finalizers inline until they suspend; Inbox waits
  inside host drains remain interruptible and admitted mutation stays protected.
- Claims: `started` claims; user-stop releases; **shutdown interrupt keeps the claim**. An
  uninterrupted settlement (success or drain defect) releases unless `RunCoordinator.layer`'s
  `keepClaimOnSettle` says keep; `Driver.coordinatedLayer` keeps it while the run still has a Ready
  park (answers no drain acknowledged: the continuation died, or a successor woken behind that
  defect skipped with no pending intent and succeeded), so a later `resumeSuspended` in the same
  process re-delivers them under its budget instead of an unbounded retry loop. Nothing calls
  `resumeSuspended` at runtime: hosts wanting in-process recovery run it after boot too; after a
  restart the park is gone and the host rebuilds it from its checkpoint. On exhaustion the claim is
  released but the park stays Ready and the resume count resets, so the next admit/wake replays that
  continuation with a fresh budget. A host `clearPark` on that kept claim with nothing queued leaves
  the run idle, claimed and unparked; the next `resumeSuspended` spends one attempt on an empty
  drain and releases it.
- Recovery is at-least-once. Do not claim exactly-once tool/provider effects.
- Ownership is per shared Driver instance. Hosts/platforms supply cross-process exclusivity and
  quiesce producers before close. Raw administrative Store mutations must be quiesced with Driver.
- `resumeSuspended` is an explicit finite sweep (at boot, or at runtime for in-process recovery)
  over a current claimed-id snapshot, not a Layer boot loop. Concurrent sweeps serialize. Candidate
  IDs are hints, not durable incarnation IDs: under the Inbox admission gate, check `isActive`
  first, then current `isClaimed`, skip blocked parks, and charge or exhaust before granting pending
  input and waking. Stop with no newer intent skips; a later idle claimed run with the same id may
  recover the current host checkpoint only. Do not await drain settlement while holding that gate.
- `makeHarness` only merges driver + store + inbox Layers. It is not a compiler.
- Service ownership: `RunStore.inMemoryLayer()/snapshotLayer()`, `Inbox.layer()`,
  `RunCoordinator.layer()` (claims via the contextual `RunStore`), and `Driver.layer()` (requires
  `RunStore` + `Inbox` + `RunCoordinator`) hold the real construction logic. The public `make*`
  factories keep their signatures and delegate to these owners; composition roots (`driver/memory`,
  `driver/durable-object`) wire owners consciously and share one store instance per composed
  harness. Every factory call builds fresh layers.
- Compatibility factories defer option reads until acquisition. `Driver.coordinatedLayer` captures
  drain/max settings in order; pass original snapshot options through so `load` stays deferred and
  `save` retains its receiver.
- Test factory isolation with one shared `Layer` memo map, not only separate `Effect.provide` calls
  (which rebuild even a shared layer). See `test/laziness.test.ts`.
- `admit` records an inbox item then wakes the driver. Drain/step execution stays host-provided.
- HITL pause/resume/clear/stop live on Driver (`pause` / `resumeHitl` / `clearPark` / `stop`) with
  payload-free Inbox metadata. Every transition that unblocks a park (Ready accept, `clearPark`)
  records pending intent for input admitted while it blocked and wakes under the admission gate;
  Inbox takes the wake effect as an argument. Hosts persist typed HITL payloads by item id.
  `outcome.matchHitlResponse` / `resumeHitlIfMatched` validate protocol identity before resume.
  Memory Inbox park state is process-lifetime only, including when claims use the Durable Object
  snapshot store. Factory layers share one Inbox instance.
- A human pause ends the busy drain successfully and releases the claim. `pause` / `park` take a
  non-empty request id list (`Array.NonEmptyReadonlyArray`, as are `ParkedState.requestIds` and
  `AwaitingInput.requests`): an empty park would be Ready at once, so `keepClaimOnSettle` would keep
  the claim with nothing to wake the run. The type enforces it; an empty list from an untyped caller
  dies (a defect) before the park changes any state. User `stop` invalidates the current park
  generation, drops that run's queued items, and captures `terminalStop` under that same Inbox
  admission gate, joining the outstanding interruption-request fiber before the gate opens and
  without awaiting owner settlement. Generic `interrupt` keeps the first accepted reason;
  `terminalStop` may escalate a live owner and must acknowledge the same outstanding request.
  Idle/Settling leftover claims release under the Inbox admission gate so a successor cannot start
  until that store action finishes; live owners release at their settled callback. Shutdown
  interrupt still keeps the claim. Ready HITL item ids stay parked if that continuation drain is
  interrupted or fails; they are not exactly-once.
- `DrainToken` and `ParkGeneration` on `./inbox` are distinct nominal string brands, not format or
  freshness proofs. Preserve permissive string decoding (including empty/foreign tokens); existing
  runtime ownership/staleness decisions remain authoritative. Forward live tokens/generations from
  Inbox rather than rebuilding them at each call.
- Inbox admission is scope-aware and token-gated. `beginDrain(runId, scope, stopping?)` consumes
  only that drain's permission (`input` subsumes `steer`; a steer drain leaves pending input); when
  `stopping` reads true under the gate it returns `Skip` and leaves the intent to the successor. An
  Inbox implementation must read `stopping` under the same lock that consumes intent and, when it is
  true, return `Skip` without touching pending intent; a wrapper must forward it. Driver now runs
  `beginDrain` uninterruptibly, so keep it short and non-blocking.
  `wakeIfUnblocked(runId, scope, wake)` records that scope as pending intent.
  `takePromotable(runId, scope, drainToken)` requires the live `beginDrain` token and checks
  ownership atomically with dequeue; missing, empty, inactive, stale, or wrong-run tokens return
  `undefined` and do not take an item. Host drains pass `context.drainToken`. Canary APIs; this
  token/scope tightening is intentional.
- `resumeSuspended` checks the durable per-run counter before charging. `maxResumeAttempts` is a
  finite nonnegative safe integer (default 10; `0` means no recovery). Omitted args, whole options
  `undefined`, or explicit `undefined` `maxResumeAttempts` keeps Layer `E = never`; a numeric or
  `number | undefined` config types `InvalidMaxResumeAttempts`. Invalid values fail Layer init as
  `InvalidMaxResumeAttempts`. Exhausted candidates release under the same gate without another
  increment. Persistence failures propagate and leave the claim recoverable; they are not reported
  as resumed/exhausted. `wake` / `resumeSuspended` schedule work; `awaitIdle` is quiescence, not a
  success receipt. `run` observes start/settlement failures. A failed `started` claim must not
  automatically release a prior or never-acquired claim. Explicit user-terminal authority
  (`Driver.stop` or generic `interrupt` with reason `user`) still releases a leftover claim after
  that owner has actually settled, matching Idle/Settling stop. Shutdown interrupt keeps the claim.
  If that leftover release also fails, Driver combines the incoming failed Exit Cause with the
  release Cause using public `Cause.combine`; a successful release leaves the incoming Exit
  unchanged.
- Hosts restore waiting HITL by re-entering a classification-only `Driver.run` / `pause` drain
  against host-owned checkpoints. Memory Inbox tokens are instance-local; do not import old parks or
  blindly replay old generation strings. Persisted partial responses may be re-admitted only after
  protocol/host validation against the fresh park. Parked waits are not shutdown claims and are
  absent from the claim sweep.
- `attemptModelTurn` classifies one `runModelTurn` invocation after that stream's
  `LoopConfig.maxRetries` / provider retries. It does not add another retry loop. Hosts that own
  physical-attempt scheduling should use `maxRetries: 0` and no retry decorator. Incomplete streams
  (`LLMError.responseIssue === 'missing_done'`) recover as `RecoverFull` / `Continue` without
  fabricating `retryable: true`. Content-filter and other nonretryable terminals stay failed.
  `onEvent` sink errors, compact errors (including Abort), and admission Abort are never classified
  as provider `Retry`/`Continue`. `Continue` keeps partial text/reasoning (with its replay
  state)/completed calls without new message IDs and does not execute tools; replay state alone is
  not output, so a turn that published only signed thinking recovers as `RecoverFull`. `Completed`
  and `Continue` carry `ModelTurnResult.usageUnavailable` (`modelTurnResult` copies the result's
  fields explicitly; a new `ModelTurnResult` field goes there too).
- `attemptToolBatch` `Completed` continues when tools executed. Pending HITL fences the whole batch;
  `AwaitingInput` does not invent mixed executed siblings.
