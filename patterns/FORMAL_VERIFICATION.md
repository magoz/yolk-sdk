# Formal verification

Yolk's guarantees about concurrent work (ledger claims and leases, plan claims, pin
compare-and-sets, run claims, at-least-once Workflow steps, cleanups that run beside writers) rest
on fiber interleavings, the stores hosts implement, and platform delivery rules, where tests reach
only the orders someone thought to write. A TLA+ model of such a protocol, checked by `everystate`,
checks every order of its steps at small bounds. Why and how this was chosen:
[ADR 0015](../docs/adr/0015-formal-verification.md). The method is the global `formal-verification`
agent skill (installed for the coding agent, not the skill of the same name bundled in the
`everystate` package); this guide is the repository's part of it.

## When to model

Modelling is optional. It pays off when a change adds or changes:

- a claim, lease, lock or fence (an insert-if-absent, a compare-and-set, a conditional update, a
  `Semaphore`, a heartbeat that extends a lease);
- a single slot (one execution of a ledgered call, one owner of a plan, one claim on a run);
- a step that runs at least once (Workflow steps, drains after a restart) and must not repeat an
  effect;
- anything "at most once" or "exactly once";
- a cleanup or sweep that runs beside writers (`resumeSuspended`, stale-cooldown clearing, expiry);
- one logical write across a host store and an external call (a tool's effect and the ledger entry
  that records it).

The usual place is review: a reviewer running the global `formal-verification` skill beside the code
reviewers models what the diff adds or changes in scratch, in minutes, and reports findings like any
reviewer. Commit a model (below) only for a subtle protocol whose code is fairly stable, where the
drift check is worth its upkeep; a protocol that keeps drawing race findings in review (the `race`
category of `docs/review-findings.md`) is the signal. It has fired for the harness, the Cloudflare
Workflow hooks and the pool cooldowns (the note in ADR 0015). Pure functions stay with property
tests ([SIMULATION_PROPERTY_TESTING.md](./SIMULATION_PROPERTY_TESTING.md)); in-process timing stays
with `TestClock` tests ([EFFECT_TESTING.md](./EFFECT_TESTING.md)).

Whoever models reports the promise, the bounds, each property with the guard whose removal breaks
it, and every counterexample found with its replay against the code; when a model is committed, the
change states the same.

## Where models live

A model lives in a `formal/` folder beside the code it covers, for example
`packages/agent/src/tools/formal/` for the staged tool plans (every committed model is listed under
"Models"). A package publishes only its `.ts` sources and `dist` (`files` in its `package.json`), so
a model under `src/` never ships.

| File                     | Holds                                                                                          |
| ------------------------ | ---------------------------------------------------------------------------------------------- |
| `StagedPlan.tla`         | The spec. TLA+ module names match the file name and cannot hold `-`                            |
| `StagedPlan.cfg`         | A configuration that must pass                                                                 |
| `StagedPlanNoFence.cfg`  | A guard removed: breaks the invariant it carries, or passes when another guard also carries it |
| `staged-plan.model.json` | The manifest `pnpm models:check` reads                                                         |

The manifest, cut to one covered file and two checks:

```json
{
  "spec": "StagedPlan.tla",
  "promise": "An approved staged plan is applied at most once.",
  "covers": [
    {
      "path": "packages/agent/src/tools/plan-runtime.ts",
      "sha256": "<SHA-256 of the file when the model was last confirmed against it>"
    }
  ],
  "checks": [
    { "config": "StagedPlan.cfg" },
    { "config": "StagedPlanNoFence.cfg", "violates": "ListingsAreTrue" }
  ]
}
```

- `spec`: the `.tla` file beside it.
- `promise`: the promise in one plain sentence.
- `covers`: each file whose code the model stands for (repository-relative), with the SHA-256 of its
  content when the model was last confirmed against it. Write each entry `path` first, then
  `sha256`, so `--sync` can update it in place.
- `checks`: each configuration beside the manifest, with `violates` naming the invariant (or the
  temporal property, `PROPERTY`, which everystate reports as `liveness`) it must break. At least one
  configuration must pass and at least one must break: a check never seen failing proves nothing.
  The pinned everystate 0.4.13 names the broken property in local probes with multiple properties
  and with a quantified leads-to. Confirm the reported name on each failing configuration.

Give every invariant the model states a configuration that breaks it, with the guard it rests on
removed. When removing one guard breaks nothing, keep that as a passing configuration: it records
that another guard also carries the promise.

Each action carries a comment naming the function it stands for. Keep bounds small: every
configuration a manifest lists runs in `pnpm check`, so each should finish in seconds. Larger
explorations run locally with `pnpm exec everystate` and are reported in the change, not listed.

## Keeping models true to the code

A model never reads the code, so after the code changes it can keep passing while it describes code
that no longer exists. `pnpm models:check` fails when a covered file's content differs from the hash
in its manifest, naming the file. Then:

1. Re-check the model against the change: compare each action with the function its comment names
   and decide whether the change has no effect on it, changed the steps (update the model from the
   code, then rerun), changed the promise on purpose (cite the evidence), or broke the promise (a
   bug, reported with its counterexample). The global `formal-verification` skill's `maintain` mode
   walks through this.
2. Run `pnpm models:check --sync <manifest>`. It records the covered files as confirmed only while
   every configuration still answers as declared.

A change to comments or formatting trips it too; confirming that takes a minute. Cover only the
files whose logic the model stands for, not every file it mentions. A moved or deleted covered file
needs `covers` edited by hand; `--sync` refuses it.

## Checking the code against a model

A TLA+ model checks the design; it never runs the code, and it assumes the outside world behaves.
Two checks tie it to the code:

- **Replay every counterexample.** A trace everystate prints is a claim about the model until it is
  replayed against the real code: drive the code (its memory store, a fake platform, `TestClock`)
  through the trace's steps and show the same broken state, or name the model step that does not
  match the code. Only a replayed trace is reported as a bug. A committed model keeps one test per
  failing configuration that replays its counterexample against the code with the guard in place and
  shows the promise holding there, beside the model.
- **A model-based test** runs the real code against a small model of the same protocol and drops the
  TLA+ model's assumptions (calls that fail after their effect, steps delivered twice):
  [MODEL_BASED_TESTING.md](./MODEL_BASED_TESTING.md). Reuse the TLA+ model's states and actions; its
  invariants become invariants checked on the model.

## Charts

A committed model can have a chart: a `*.chart.ts` beside it that groups its reachable states into
what the owner sees and marks the ones its invariants rule out (`tlaStateChart`; how:
`packages/model-testing/README.md`, "State charts"). `pnpm models:chart` then puts a before and
after chart in the description of every PR that changes it, with a shortest path into each red
state, which for a broken invariant is its counterexample
([ADR 0017](../docs/adr/0017-state-charts-in-pr-descriptions.md)).

## Platform assumptions

Yolk is an SDK: hosts supply the stores and run it on their platform. A model assumes only what the
code below and its documented contracts guarantee, and states any other assumption in the change. A
model of code that runs on a concrete platform adds the guarantees of the database or platform that
code uses, cited from that code: `examples/next` and `cloudflare/agent`, and a package's own
platform adapter (for example the harness's Durable Object driver,
`packages/harness/src/driver/durable-object.ts`).

- **Effect fibers** interleave at every `yield*`: a fiber suspends at each asynchronous step, and
  the scheduler also switches fibers after an operation budget (`MaxOpsBeforeYield` in
  `effect/Scheduler`). Concurrent fibers are ordinary in the SDK: the agent loop runs one step's
  sibling tool calls concurrently up to `toolConcurrency` (`packages/agent/AGENTS.md`). Only
  synchronous code between two yields or one `Ref` update is one step; a `Ref.get` and a later
  `Ref.set` are two. A `Semaphore` excludes only the fibers that take the same permit: fibers and
  readers that do not take it still interleave with the section (`RunStore.snapshotLayer` in
  `packages/harness/src/store.ts` serializes `claim`, `release` and `incrementResumeCount` with one,
  while `isClaimed`, `claimed` and `resumeCount` read without it). Model a locked section as one
  step only after establishing that every actor touching its state takes the same lock; otherwise
  model the acquisition and each step inside it separately. `Effect.uninterruptible` stops
  interruption, not interleaving.
- **Host stores** give only the guarantees their interfaces document; model every other operation as
  a plain read or write that can interleave with any other:
  - `ToolLedgerStore` (`packages/agent/src/tools/ledger.ts`): `claim` is one atomic insert-if-absent
    that otherwise classifies the stored entry without changing it; `heartbeat` extends the lease of
    an entry without an outcome, never shortening it, and never changes a completed entry;
    `complete` records the outcome once and ignores a later one; a claim is never handed to another
    execution. `list` is a plain read. Leases use one clock per store, the caller's (`nowMs`) or the
    store's own (`leaseMs`), so a model says which clock each step reads and fires lease expiry as a
    step of its own.
  - `ToolPlanStore` (`packages/agent/src/tools/plan.ts`): `put` inserts or compares atomically and
    never overwrites; `claim` is one conditional update that is never released; submission ids are
    unique within the store's scope.
  - `PoolStoreApi` (`packages/pool/src/store.ts`): each operation is atomic per key only; `movePin`
    is a compare-and-set, `clearCooldown` removes only the cooldown observed, `putCooldown` keeps
    the cooldown that ends later, and `putReading` the reading fetched later. Nothing makes a `load`
    across keys one snapshot. Store failures never fail a request (`packages/pool/AGENTS.md`).
  - `RunStore` (`packages/harness/src/store.ts`): `claim` returns nothing, so it is a set insert,
    not a compare-and-set. Claims are owned per shared `Driver` instance; the host or platform
    supplies cross-process exclusivity (`packages/harness/README.md`, "Restart contract"). Recovery
    is at-least-once, and the memory `Inbox` lasts only as long as its process.
- **Vercel Workflows steps** run at least once: queue redelivery runs a step again after a crash,
  and can run it beside a first execution that is still running, even with `noWorkflowStepRetry`
  (`packages/vercel-workflows/README.md`, "Tool steps are at-least-once"). Cancellation is
  host-observable state; the platform does not preempt a running step
  (`packages/vercel-workflows/AGENTS.md`).
- **Providers, MCP servers and connector APIs** are external calls, each a step of its own: one can
  take effect and its answer be lost (a transport failure or timeout after the write), or the next
  store write (the ledger's `complete`) fail after it succeeded. The ledger reads an unrecorded
  outcome as abandoned and never runs the call again; the model is told it may already have been
  applied (`packages/agent/src/tools/README.md`, "Durable tool ledger"). The SDK claims no
  exactly-once tool or provider effect (`packages/harness/AGENTS.md`).

## Commands

| Command                               | Does                                                           |
| ------------------------------------- | -------------------------------------------------------------- |
| `pnpm models:check`                   | Runs every manifest's configurations; checks coverage hashes   |
| `pnpm --silent models:catalog`        | Runs the same checks and emits the validated manifests as JSON |
| `pnpm models:check --sync <manifest>` | Records the covered files as confirmed, if the model holds     |
| `pnpm models:chart`                   | Before and after charts of the models a branch changed         |
| `pnpm exec everystate -json Spec.tla` | Runs one spec ad hoc (`-config X.cfg`)                         |

`pnpm models:check` (`scripts/check-formal-models.ts`) runs in `pnpm check` and in the publish
workflow's read-only `checks` job, which the `publish` job needs (it never runs beside the npm OIDC
token). It skips hidden directories (`.git`, `.repos`, `.next`, ...), `node_modules`, `dist` and
test output. With no manifest it passes and says so.

`--catalog` runs alone. It emits an array in manifest path order, with `manifest` added to each
definition (`spec`, `promise`, `covers`, `checks`). Missing models, drift, malformed manifests and
unexpected verdicts fail with diagnostics on stderr and no catalogue. Compare every configuration's
verdict and state count before and after a checker upgrade, including the guard removals.

## Models

List each committed model here with its promise.

- **Cloudflare Workflow hook claims** (`packages/vercel-workflows/src/cloudflare/formal/`, o-o's
  classic runtime runs on it in production):
  - `hook-claims.model.json` (`HookClaims.tla`): a hook token has at most one live holder, a payload
    reaches only a hook its index granted, a journaled refusal replays the same, and a token freed
    by its holder's end can be claimed again. Two runs (a returner and an arriver), one failed index
    call or one restart. Each guard (the index's claim chain, `hookHeld`, `hookHeld` counting an
    undecided claim, the row only after the grant, the journal read first, an ended run freeing its
    token) has a configuration that breaks the promise without it.
  - `run-object.model.json` (`RunObject.tla`): `startNew` creates a run once and answers every
    caller; `armAlarm` arms the alarm no later than each wake-up asked, also two asked in one turn
    (`RunObjectTwoWakes.cfg`). Without its chain of calls it keeps the later
    (`RunObjectAlarmUnchained.cfg`; the bug fixed in
    [#469](https://github.com/magoz/yolk-sdk/issues/469)).
  - Each counterexample is replayed on the code in
    `packages/vercel-workflows/test/cloudflare-hook-claims-model.test.ts`, and each replay fails
    with its guard removed from the code.
- **Staged tool plans** (`packages/agent/src/tools/formal/`,
  [ADR 0005](../docs/adr/0005-staged-tool-plans.md)): `staged-plan.model.json` (`StagedPlan.tla`):
  an approved plan is applied at most once, only as reviewed and selected, and no answer says a call
  was not run, leaves a selected call out, or offers the plan to a new review, when that is not so.
  Two reviews of one plan, one redelivered, with one store operation, read or external call that
  fails (before or after its effect) and one crash or interruption, on hosts with and without a
  ledger.
  - The plan's claim alone separates two reviews (`StagedPlanClaimUnconditional.cfg`), so nothing
    may lose it: a `put` that writes the same plan again and resets it breaks at most once
    (`StagedPlanPutResetsClaim.cfg`). A redelivery of one review is stopped by the receipt's claim,
    and, where a host breaks that, by the fence, by the plan's claim answering `same`, or by the
    calls' own ledger entries, each enough by itself (`StagedPlanOnlyFence.cfg`,
    `StagedPlanOnlySame.cfg`, `StagedPlanOnlyCallLedger.cfg`). At most once counts attempts, not
    effects: a call that failed is not tried again (`StagedPlanFailedRetried.cfg`).
  - The fence is what makes a redelivery's `not_run` true (`StagedPlanNoFence.cfg`), as long as an
    ended lease is never taken over (`StagedPlanFenceTakenOver.cfg`) and every delivery uses one
    ledger scope, the host's part (`StagedPlanScopeSplit.cfg`).
  - Three configurations are bugs the review of this model found, fixed in #567: a refusal that
    offered a plan another review owned (`StagedPlanOutageSaysOpen.cfg`), a seal that asked the
    ledger policy another question than the dispatch (`StagedPlanSealAsksOtherwise.cfg`), and a
    listing emptied by a failed read (`StagedPlanUnreadUnlisted.cfg`).
  - Each counterexample is replayed on the code in `packages/agent/test/tools/plan-model.test.ts`,
    and `packages/agent/test/property/plan-apply.property.test.ts` checks the code against the same
    steps in generated orders.
