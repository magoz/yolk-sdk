# CI runs the local gates on ready pull requests into main

Status: accepted.

Yolk had no CI on pull requests: `publish.yml` validated only at release (its `models` job and
Validate step), so a change that broke `pnpm check` or a suite merged unseen, and the drift checks
(`pnpm models:check`, `pnpm findings:check`, `pnpm packages:evidence`, `pnpm docs:refs`) ran before
a release or when someone remembered them. o-o runs its gates in `.github/workflows/verify.yml` on
ready pull requests into `main` (its PRs #318–#320 tuned TLS and preflight checks there; its Actions
minutes are metered, so drafts skip it).

## Decision

- `.github/workflows/verify.yml` runs two jobs: `check` (`pnpm check`) and `test` (`pnpm test:run`,
  the DB suites on the runner's Docker through `pnpm test:pg`). They run on pull requests into
  `main` once ready (`ready_for_review` and every later push), on pushes to `main`, and on demand
  (`gh workflow run verify --ref <branch>`). Drafts and pull requests between work branches (stacked
  pull requests) skip it: they rely on `pnpm verify` run locally.
- `pnpm verify` is the same list locally: `pnpm check`, then `pnpm test:run`.
- e2e stays out of CI: it needs `.env.test`'s Neon database and the app's secrets, and its auth
  adapter cannot reach a local database yet (`examples/next/e2e/AGENTS.md`).
- No branch protection or required checks are set up here; that is the owner's call on GitHub.

## Consequences

- The repository is public, so the runs cost no metered minutes; skipping drafts keeps the signal
  for the commit that is up for review.
- `publish.yml` keeps its own validation: a release still runs it on the exact commit it publishes.
