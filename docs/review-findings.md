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
scripts. It starts empty here: findings from reviews before it are not back-filled.

## Categories

| Category     | Meaning                                                               | Decision |
| ------------ | --------------------------------------------------------------------- | -------- |
| race         | Concurrent work can interleave into a wrong state                     | —        |
| missing-test | A behavior change has no test that fails without it                   | —        |
| stale-doc    | A doc names a path or identifier that no longer exists                | —        |
| doc-accuracy | A doc or comment says something untrue about current code or behavior | —        |

## Findings

| PR  | Category | Finding |
| --- | -------- | ------- |
