# Bounded checks on changes and broader exploration overnight

Status: accepted. Complements [ADR 0016](./0016-model-based-tests.md) and
[ADR 0024](./0024-ci-gates.md). Adapted from o-o #948–951.

## Decision

Keep the fixed seeds and regressions on changes and releases. Add small deterministic walks to the
unit suites. Use a separate read-only GitHub-hosted workflow for rotating histories and Bombadil. It
supplies evidence for regressions and adds no required check or release permission.

- Agent status: 23 statuses × 21 event choices, including three sibling tool IDs. Execution routing:
  178 model states × nine choices (two turns, two attempts, starts, deltas and end). Pool cooldowns:
  247 model states × ten choices (two start times, two durations, auth or quota, read and clear).
  The latter two replay against the real reducer and memory store.
- On SQLite, lose one or two grant replies, evict both Workflow objects and fire the armed alarm. A
  competing claim must fail during recovery. Only the granted hook can take a payload. This
  exercises the SDK runtime on the fake platform; it cannot establish Cloudflare delivery timing.
- The nightly run adds the workflow run number × 1,000 to each base seed for the chat fold,
  approvals, execution routing, tool ledger bounds and leases, and pool cooldowns. It keeps both
  batches: replacing the base at offset 1,000 missed a deletion with later turns and a duplicate
  after lease expiry at 500 runs. Regressions contribute nothing to generated coverage.
- Three 12-second browser campaigns each use a fresh local profile and synthetic messages. The
  generator edits, submits and chooses a reply, Stop before any response, or HTTP failure. Check
  each outgoing user and assistant history and the final transcript. A response forced to finish
  during cleanup contributes no coverage. The agent endpoint is scripted and the analytics proxy
  blocked. This measures client behavior only; the Next playground has no o-o session mirror to
  verify. Keep screenshots off, discard profiles and retain only replay inputs, logs, the formal
  catalogue, browser traces and observations.

## Evidence and limits

Removing three guards in a local test transform broke all three bounded checks. The existing
execution and cooldown regressions also caught those mutations. The three existing status properties
passed without the duplicate-start guard; the new check failed on two starts for the same tool.
These are deliberately injected defects. The bounds say nothing about larger inputs.

The upgrade from everystate 0.3.1 to 0.4.13 preserved the verdicts and state counts of all 13
configurations (345,420 states). One local run of `pnpm models:check` took 4.98 s before and 2.42 s
after. This is a timing sample, not a performance guarantee.

See [replay procedures](../../patterns/MODEL_BASED_TESTING.md#nightly-exploration).
