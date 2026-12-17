# CI runs the local gates on ready pull requests into main

Status: amended by [ADR 0024](./0024-ci-gates.md) for job layout, drafts, Workflow integration,
artifact permissions and merge requirements. The original decision follows.

Yolk had no CI on pull requests: `publish.yml` validated only at release (its `checks` job and
Validate step), so a change that broke `pnpm check` or a suite merged unseen, and the drift checks
(`pnpm models:check`, `pnpm findings:check`, `pnpm packages:evidence`, `pnpm docs:refs`) ran before
a release or when someone remembered them. o-o runs its gates in `.github/workflows/verify.yml` on
ready pull requests into `main` (its PRs #318–#320 tuned TLS and preflight checks there; its Actions
minutes are metered, so drafts skip it).

## Decision

- `.github/workflows/verify.yml` runs `check` (`pnpm check`) and `test` (`pnpm test:run`: every
  suite, the `*.checker.test.ts` files that run everystate included, since no npm token is in this
  workflow, then the DB suites on the runner's Docker through `pnpm test:pg`).
- They run on pull requests into `main` once ready (`ready_for_review` and every later push), on
  `edited` when the base changed, so a stacked pull request runs once it is retargeted at `main`, on
  pushes to `main` (the post-merge run), and on demand (`gh workflow run verify --ref <branch>`).
  Drafts, `edited` events that changed no base, and pull requests between work branches skip it;
  those rely on `pnpm verify` run locally. Skipped `edited` runs get a concurrency group of their
  own, so they never cancel a real run.
- `test` runs on Node 22, the version `publish.yml` validates releases on: runtime limits (stack
  depth and others) differ between versions, so a pass on another version can fail the release.
  `check` runs on Node 24 because the vendored anti-slop harness in `pnpm check` pins it
  (`tools/oxlint/anti-slop/UPSTREAM.md`); release validation does not run that harness, and the rest
  of `pnpm check` also passes on Node 22.
- No dependency cache, as in `publish.yml`, and a cold install takes about a minute. GitHub scopes
  caches by ref, so a pull request's run cannot save one that `main` restores; a cache saved by a
  run on `main`, though, would be shared with releases, which run there. Checkouts keep no
  credentials (`persist-credentials: false`), and the workflow reads only `contents`.
- `pnpm verify` is the same list locally: `pnpm check`, then `pnpm test:run`.
- A third job, `e2e`, runs the Next example's Playwright suite (`pnpm test:e2e`) on the runner's
  Docker through `pnpm test:pg`, after a Playwright Chromium install on `ubuntu-latest`, under the
  same draft and `edited` rules. It needs no secrets: the app env is dummies, and the specs that
  need a real service (`OPENAI_API_KEY`, `CLOUDFLARE_AGENT_URL`) skip. It was left out at first
  because e2e needed `.env.test`'s Neon database: three users of the database reached it through
  Neon's HTTP driver. Once they took a TCP driver (`pg`) for local URLs
  (`examples/next/e2e/AGENTS.md`), e2e ran on the local container like the DB suites. Its resets
  require the container's exact URL or, for provisioned runs, the Neon URL selected from `.env.test`
  (`ensureResettableDatabase`).
- No branch protection or required checks are set up here; that is the owner's call on GitHub.

## Consequences

- The repository is public, so the runs cost no metered Actions minutes; skipping drafts keeps the
  signal for the commit that is up for review.
- `publish.yml` keeps its own validation: a release still runs it on the exact commit it publishes.
