# Review findings

Accepted review findings, one row each, so a mistake that recurs becomes structure instead of
another review comment. After a PR review (agent or owner), record every accepted blocker or
should-fix, and any lesser finding whose category is already listed, in the same PR. Pick the
narrowest category that names the cause; add one when none fits. `pnpm findings:check` (part of
`pnpm check`) validates this file (`scripts/check-review-findings.ts`).

A category found in two or more PRs needs a decision, and the decision names the PR it was made
in:

- `promoted (#PR): <evidence>`: a check now catches it. The evidence, in backticks, must exist: a
  `pnpm` script, a lint rule `.oxlintrc.json` sets to error, or a file that can hold a check (a
  test or spec anywhere, or code under `eslint-local-rules/`, `scripts/`, `tools/` or `.github/`).
- `judgment-only (#PR): <reason>`: it cannot be encoded; say why and what reviewers do instead.
- `pending (#PR): <next step>`: promotion is planned. `pnpm findings:check` lists it on every run.
  A next step that plans a new check names the checks the toolchain already ships that it searched
  (`eslint-local-rules/AGENTS.md`).
- `—`: no decision yet, allowed while the category is found in one PR only.

A finding from a later PR than the decision fails `pnpm findings:check`: a promoted check missed
it, or the reason or plan did not hold. Improve the check or reconsider, then update the decision's
PR; changing only the number is not reconsidering.

The ledger was ported from o-o, where it turns recurring review findings into lint rules, tests and
scripts. Findings from reviews before it are not back-filled, except the `race` fixes ADR 0015's
note cites as its commit trigger.

## Categories

| Category     | Meaning                                                               | Decision                                                                                                                                                                                                                                                                                                                                |
| ------------ | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| race         | Concurrent work can interleave into a wrong state                     | pending (#451): commit models and model-based suites for the harness, the Cloudflare hooks and the pool cooldowns; searched in #451: `pnpm models:check` (no committed models) and the hand-rolled property suites, none of which drives these protocols' interleavings                                                                 |
| missing-test | A behavior change has no test that fails without it                   | judgment-only (#454): whether a test fails without its change shows only beside the change; reviewers ask for each new test or gate to be shown failing on the pre-fix code (a revert or a mutation), and MBT suites keep `assertCoverage` with regressions that never count toward it (`packages/model-testing/test/coverage.test.ts`) |
| stale-doc    | A doc names a path or identifier that no longer exists                | —                                                                                                                                                                                                                                                                                                                                       |
| doc-accuracy | A doc or comment says something untrue about current code or behavior | —                                                                                                                                                                                                                                                                                                                                       |

## Findings

| PR   | Category     | Finding                                                                                                                                                                                                                  |
| ---- | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| #313 | race         | A steer admitted just before a Ready continuation started, then a crash: the successor that skipped released the claim and stranded the answer (formal reviewer)                                                         |
| #314 | race         | An owner already past its stopping check still ran `beginDrain` and consumed the intent of a steer admitted after the interrupt; a drain token stayed live when the interrupt landed between `beginDrain` and `endDrain` |
| #316 | race         | A reading taken between two failures cleared a kept cooldown that carried the older `startedAtMs`, so the next request went back to the account that had just failed (#301)                                              |
| #341 | race         | A newer run's `createHook` overwrote the `hook:<token>` index and took the token from a run whose hook was still live (the claim protocol, modelled in review)                                                           |
| #451 | missing-test | `checkModel` and `checkSimulation` replayed regressions with `coverage`, so committed fixtures alone met a coverage gate and a generator that stopped reaching a case still passed (#454's review)                       |
| #454 | missing-test | The chat fold's coverage gate required none of the cases its claims rest on (two-call turns, superseded and streamed executions, resume streams, replays holding a terminal, deletes with later turns, unseen edits)     |
| #454 | missing-test | `withoutNotices` dropped every empty message and every error notice, so an empty assistant bubble or a stale notice in an earlier turn passed                                                                            |
| #454 | missing-test | A generator guard skipped steer-then-terminal runs without saying so, hiding #455; now a pinned known failure                                                                                                            |
| #454 | missing-test | The chat fold's I5 checked only replays without a terminal (`Replayed`), so `ReplayedTerminal`, nearly every replay after a session's first terminal, passed unchecked                                                   |
| #454 | doc-accuracy | The chat fold suite cited `patterns/AGENT_HITL.md` for the edit rules and the resume order, which the agent README's "Editing a chat" and `run` in `loop/run.ts` hold                                                    |
