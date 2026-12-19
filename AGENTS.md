# PROJECT KNOWLEDGE BASE

SDK-first pnpm/Turbo monorepo. Public packages live in `packages/*`; private product/docs apps live
in `apps/*`; private runnable examples live in `examples/*` and `cloudflare/*`.

## CRITICAL RULES

- Use `pnpm` for repo/package scripts; use `npm` only for registry publish/view/trust flows
  documented in `patterns/PACKAGE_DISTRIBUTION.md`.
- Run `pnpm tsc` before finishing.
- Run `pnpm lint` before finishing.
- Run `pnpm test:unit:since` while iterating and `pnpm test:run` (unit, then DB suites on
  `pnpm test:pg`) before committing broad changes.
- Run `pnpm packages:check` when touching `packages/*`.
- Run `pnpm docs:check` when touching `apps/docs`.
- Run `pnpm docs:refs` when touching Markdown docs: they may name only paths, links and identifiers
  that exist (`scripts/check-docs.ts`), and Oxfmt wraps their prose at 100 columns (`proseWrap`,
  `.oxfmtrc.json`).
- Run `pnpm cloudflare:check` when touching `cloudflare/*`.
- Run `pnpm models:check` (part of `pnpm check`) when touching a file a `formal/*.model.json`
  covers: CI (`.github/workflows/verify.yml`) runs it on ready pull requests into `main`, and the
  publish workflow's read-only `checks` job (with `pnpm test:checker` and the DB suites) before a
  release; `publish` needs that job.
- Run `pnpm verify` (`pnpm check`, then `pnpm test:run`) before marking a pull request ready.
  `.github/workflows/verify.yml` also runs Workflow integration
  (`pnpm --filter @yolk-sdk/vercel-workflows test:workflow`) and e2e (`pnpm test:e2e`); run the
  affected suites locally.
- Follow local `AGENTS.md` before editing scoped app/package areas; root owns repo-wide boundaries
  only.
- Never commit ignored generated/dev artifacts (`.next`, `.turbo`, `.source`, package `dist`,
  `.alchemy`, `.workflow-*`, `playwright-report`, `test-results`, coverage, `*.tsbuildinfo`,
  `next-env.d.ts`) or env files; tracked generated fallbacks need owning docs.

## MONOREPO STRATEGY

| Area                         | Role                                                                  |
| ---------------------------- | --------------------------------------------------------------------- |
| `packages/*`                 | Public `@yolk-sdk/*` SDK packages; domain-free, reusable, publishable |
| `apps/docs`                  | Private Fumadocs/Next SDK documentation site                          |
| `examples/next`              | Private Next.js dogfood/reference app; consumes packages like users   |
| `cloudflare/agent`           | Private Cloudflare Worker/Durable Object agent runtime                |
| `examples/next/lib/*`        | App-owned adapters/services/domain functions for the Next example     |
| `examples/next/components/*` | App-owned UI components                                               |
| `scripts/*`                  | Repo tooling; Node CLI boundary                                       |
| `.repos/*`                   | Gitignored reference clones only; never workspace members             |

`pnpm-workspace.yaml` owns workspace membership, catalogs, lockfile, and `workspace:^` links.
`turbo.json` owns task orchestration/cache/order. Turbo does not replace pnpm workspaces.

## PATTERNS

- Repo-wide SDK/package patterns: `patterns/README.md`.
- Agent HITL semantics: `patterns/AGENT_HITL.md`.
- Interaction terminology: `CONTEXT.md`; accepted architecture decisions: `docs/adr/`.
- Provider-facing tool schema compatibility: `patterns/AI_TOOL_SCHEMAS.md`.
- Formal models of concurrency protocols (optional; `pnpm models:check`, part of `pnpm check`):
  `patterns/FORMAL_VERIFICATION.md`.
- Simulation and model-based tests (generated command sequences; each generated suite has an
  `assertCoverage` gate, which committed regressions never satisfy; suites over the agent's own
  state, the chat projection and the loop, use a fixed `seed` and replay every counterexample they
  found as a regression): `patterns/MODEL_BASED_TESTING.md`, utils in the private
  `@yolk-sdk/model-testing` (`packages/model-testing/README.md`). Bounded checks pin counts; the
  separate nightly `explore` workflow adds a seed offset and browser campaigns
  (`docs/adr/0025-nightly-exploration.md`).
- State charts: every PR description carries what `pnpm models:chart` prints under "State charts",
  unless it prints "No state chart changed.", rerun on the head the PR shows after every push; a
  stacked PR passes `--base origin/<its base branch>`
  (`docs/adr/0017-state-charts-in-pr-descriptions.md`). Package tests that run everystate are
  `*.checker.test.ts` (the scripts' own run under `pnpm test:tooling`, never in the publish
  workflow): `pnpm test:checker` runs them, and under `EVERYSTATE_TESTS=skip`, set in the publish
  job holding the OIDC token, their package's `vitest.config.ts` leaves them out
  (`checkerTestExclude`) and `dumpStateGraph` throws; `scripts/test/checker-tests.test.ts` checks
  where they sit and that they are collected and left out, both by each package's Vitest and from
  the root config's projects (what `pnpm test:run` runs), and
  `packages/model-testing/test/tla.test.ts` checks the refusal.
- Review findings: after a PR review, add each accepted blocker or should-fix (and any repeat of a
  listed category) to `docs/review-findings.md` in the same PR; a category found in two PRs is
  promoted to a lint rule, type, test or script, or its decision says why it needs judgment
  (`pnpm findings:check`, part of `pnpm check`).
- Next-only patterns: `examples/next/patterns/README.md`.
- Patterns describe intent; code describes reality. Check code before assuming.

## EFFECT / TYPESCRIPT RULES

- Shared Effect rules: `patterns/EFFECT_BEST_PRACTICES.md`.
- TypeScript/import/file rules: `patterns/TYPESCRIPT_CONVENTIONS.md`.
- Enforced local lint rules and their scope: `eslint-local-rules/AGENTS.md`.

## ENV BOUNDARIES

- Effect app/service code uses `Config.*` inside `Effect.gen`; map config errors around the whole
  block.
- Direct `process.env` is limited to owner-documented synchronous config, script, test, and SDK
  callback boundaries.
- Never add ad hoc `dotenv.config()` calls; use the loader documented by the owning app.
- Worktree provisioning targets `examples/next` through root `package.json#provision.appDir`, not
  the docs or Cloudflare apps. Keep its env files and Vercel link app-local; see
  [the provisioning runbook](examples/next/README.md).

## WHERE TO LOOK

| Task                   | Location                                        | Notes                                                           |
| ---------------------- | ----------------------------------------------- | --------------------------------------------------------------- |
| Package code           | `packages/*`                                    | See `packages/AGENTS.md`                                        |
| Package release        | `patterns/PACKAGE_DISTRIBUTION.md`              | Changesets + canary flow                                        |
| Model-based tests      | `packages/model-testing`                        | Private utils; `patterns/MODEL_BASED_TESTING.md`                |
| Review findings        | `docs/review-findings.md`                       | Recurring findings and their promotion decisions                |
| State charts (PR body) | `packages/model-testing/src/chart.ts`, `tla.ts` | `*.chart.ts` beside a TS or TLA+ model; `pnpm models:chart`     |
| Docs app/content       | `apps/docs`                                     | Fumadocs site; public package docs                              |
| Next app/page/API      | `examples/next/app`                             | See `examples/next/AGENTS.md` + nested docs                     |
| Next patterns          | `examples/next/patterns`                        | Pages, API routes, actions, nuqs, UX                            |
| Server actions/domain  | `examples/next/lib/core/*`                      | App-owned; see local docs                                       |
| Services/adapters      | `examples/next/lib/services/*`                  | App-owned; see local docs                                       |
| App agent wiring       | `examples/next/lib/agents/*`                    | Provider selection, tools, MCP, runtime layers                  |
| UI components          | `examples/next/components/ui`                   | App-owned UI; see local docs                                    |
| E2E                    | `examples/next/e2e`                             | Playwright; see local docs                                      |
| Cloudflare app         | `cloudflare/agent`                              | Worker/DO runtime; see local docs                               |
| Scripts                | `scripts`                                       | Node/process/console/raw JSON exceptions documented locally     |
| Local lint rules       | `eslint-local-rules`                            | Oxlint JS-plugin local rules                                    |
| Lint / format runtime  | `tools/oxlint`                                  | Oxlint 1.78.0 is the lint engine; Oxfmt 0.63.0 is the formatter |

## PACKAGE BOUNDARIES

- `packages/*` must not import from `apps/*`, `examples/*`, or `cloudflare/*`.
- Packages use `@yolk-sdk/*` names, explicit subpath exports, and lockstep public releases.
- Detailed package shape/dependency/release rules live in `packages/AGENTS.md`,
  `patterns/PACKAGE_ARCHITECTURE.md`, and `patterns/PACKAGE_DISTRIBUTION.md`.

## APP BOUNDARIES

- App-owned code stays outside packages unless it becomes domain-free SDK surface.
- Docs app content in `apps/docs` documents public package APIs; do not present app-owned example
  details as SDK APIs.
- Next page/API/server-action/tool/auth/UI rules live under `examples/next/*` docs and patterns, not
  root.

## REFERENCE REPOS

| Repo                           | Location                     | Use                                                 |
| ------------------------------ | ---------------------------- | --------------------------------------------------- |
| `effect-smol`                  | `.repos/effect`              | Effect v4 source/docs                               |
| `ai-sdk`                       | `.repos/ai`                  | SDK/package/examples monorepo reference             |
| `opencode`                     | `.repos/opencode`            | Codex/OpenAI agent protocol/provider reference      |
| `opencode-simulation`          | `.repos/opencode-simulation` | opencode simulation/property testing reference      |
| `fast-check`                   | `.repos/fast-check`          | property-based testing internals/examples           |
| `executor`                     | `.repos/executor`            | Connector/source/tool/plugin architecture reference |
| `t3code`                       | `.repos/t3code`              | Agent chat/product UI reference                     |
| `mcp-sdk`                      | `.repos/mcp-sdk`             | MCP protocol reference                              |
| `cpa-expiring-first`           | `.repos/cpa-expiring-first`  | `@yolk-sdk/pool` behavior spec (Go plugin + tests)  |
| `pi`, `kody`, `flue`, `clanka` | `.repos/*`                   | Architecture/tooling inspiration                    |

Reference repos are shallow, gitignored, read-only inspiration. Run `pnpm clone-repos` to fetch.
Keep `.repos/**` out of workspace, lint, typecheck, test, and build.

## NOTES

- CI: `pnpm install` opts this worktree into `hooks/pre-push` unless a hook path or a different
  pre-push hook is already configured. `pnpm pre-push` runs types, source checks, models and
  incremental units. `.github/workflows/verify.yml` runs fast checks on drafts into `main`, full
  checks on ready PRs into `main` and `main` pushes. Keep all public workflows on GitHub-hosted
  runners. Private verification, test history and required checks: `docs/adr/0024-ci-gates.md`.
  Vercel auto-deploys the app. Package publish policy lives in `patterns/PACKAGE_DISTRIBUTION.md`.
- `pnpm tsc` is TypeScript 7 (Effect-patched tsrs) with Effect diagnostics; editors should run the
  Effect language server (`patterns/TYPESCRIPT_CONVENTIONS.md`), and `pnpm tsc` is the truth.
- Root `vitest.config.ts` runs every package as its own project (its own `vitest.config.ts`, so a
  package's excludes, such as `checkerTestExclude` under `EVERYSTATE_TESTS=skip`, hold from the root
  too) beside the app projects (`apps`, `apps-dom`, `db`); `scripts/test/checker-tests.test.ts`
  checks that seam from the root; `docs/adr/0018-local-test-database.md`.
- This is canonical root knowledge.
