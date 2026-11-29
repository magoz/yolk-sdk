# State charts of the models go in the PR description, drawn from the code on both sides

Status: accepted. Builds on [ADR 0015](./0015-formal-verification.md) (TLA+ models) and
[ADR 0016](./0016-model-based-tests.md) (model-based tests), and amends both (the dated notes there,
and "Where the checker runs" below). Ported from o-o's ADRs 0051 and 0052.

A model says which steps the code allows, but a reviewer reads it as code. A change to what can
happen shows in a diff only as changed lines: a step a fix adds, and above all one it removes, is
easy to miss. Drawn before and after, a step that now loops on a broken state is a question a
reviewer asks on sight. A chart shows that a broken state is reachable; a shortest path into it
shows how.

## Decision

- A model that has a chart has a `*.chart.ts` file beside it, exporting `chart`:
  - a TypeScript model's chart comes from `stateChart` (`@yolk-sdk/model-testing/chart`), which
    walks every reachable state and step;
  - a TLA+ model's comes from `tlaStateChart` (`@yolk-sdk/model-testing/tla`). It runs the pinned
    `everystate`'s native checker, chosen as `pnpm models:check` chooses it, with the
    configuration's invariants, properties and deadlock check dropped, and reads the reachable
    state graph it dumps (`-dump dot,actionlabels`). So the chart shows the states an invariant
    rules out instead of stopping at the first. No Java and no TLC.
- A view in the same file groups and names the states in the owner's words and marks the states
  that break the promise. It separates every state the promise tells apart. A TLA+ view separates
  the endings by every invariant of the promise, and its test draws it under each configuration of
  the model's manifest and requires a red ending of the invariant each failing one `violates`
  (a `*.checker.test.ts`, below).
- Every chart records a shortest path into each red state it reaches.
- Charts live only in PR descriptions, like screenshots. `pnpm models:chart`
  (`scripts/models-chart.ts`) draws every chart on the branch and at its merge base with
  `origin/main` (`--base <ref>` for another: a stacked PR passes `--base origin/<its base branch>`,
  so the chart compares against the branch it merges into). The base is drawn by its own code, in a
  temporary worktree with its own offline install, under the gitignored `.models-chart/` (on the
  checkout's filesystem, so pnpm links from its store), and skipped when the base has no chart.
  The command prints a before and after Mermaid block for each chart whose picture changed, with
  the paths into red states, and names the red states a change makes unreachable. Nothing it draws
  is committed.
- Every PR runs it on a clean checkout of its head and puts what it prints in the description
  under "State charts". No list of files decides, because a model can change through the code it
  imports. A push reruns it. When it prints "No state chart changed.", the section is left out.
- A chart changed only when its picture did: the states it reached as named and marked, or its
  steps. A new title, or a red state the model never reaches being added or dropped, prints one
  line instead of two identical pictures.
- The Mermaid is GitHub's own and reads in light and dark themes: boxes without fill, thick
  arrows for what changed, one red (`#cf222e`) for broken states.

### Where the checker runs

This amends ADR 0015 (everystate ran only in `pnpm models:check` and its own `test:tooling` tests)
and ADR 0016 (the utils are imported from tests only):

- `@yolk-sdk/model-testing` holds the checker selection (`src/everystate.ts`), which
  `scripts/check-formal-models.ts` imports, and the charts, which `scripts/models-chart.ts` imports.
  Repository scripts are tooling that never ships, so they may import the package as tests do;
  packages, apps and examples still import it from tests only.
- A package test that runs the native checker (`tlaStateChart`, `dumpStateGraph`, a TLA+ chart's
  test) is named `*.checker.test.ts`. `pnpm test:checker` runs those files in every package. The
  publish workflow runs it in its read-only `models` job (`checks` since #464, which runs the DB
  suites there too) beside `pnpm models:check`, and sets `EVERYSTATE_TESTS=skip` in the job that
  holds the npm OIDC token. So the pinned binary never runs beside the token (the owner's decision
  on #451). Locally `pnpm test:run` still runs them.
- Under `EVERYSTATE_TESTS=skip` the checker tests are left out when files are collected (the
  package's `vitest.config.ts` excludes them with `checkerTestExclude`), not skipped case by case:
  a skipped file is still imported, and a TLA+ chart draws itself on import. Behind that,
  `dumpStateGraph` fails closed: it throws under the flag instead of running the checker, so a
  chart imported anywhere else in that job fails the run loudly.
- `scripts/test/checker-tests.test.ts` (`pnpm test:tooling`) checks that at least one
  `*.checker.test.ts` exists and that each sits in a `packages/*` workspace whose Vitest collects
  it for `pnpm test:checker` and leaves it out under the flag, since `--passWithNoTests` would pass
  a checker test that never runs. The scripts' own tests run everystate too
  (`scripts/test/check-formal-models.test.ts`), under `pnpm test:tooling`, which the publish
  workflow does not run, so the naming rule does not apply to them.

## Consequences

- No chart can go stale in the repository, and no model change needs a second file updated. The
  cost is that nothing fails when a chart is not drawn: the rule in `AGENTS.md` asks for it, and
  reviewers check the section against the command's output.
- The first PR that adds a chart shows it as new. A base from before `pnpm models:chart` has no
  charts.
- The base's offline install takes about half a minute; a base whose lockfile needs packages the
  store lacks downloads them.
- A change to a view alone redraws states and steps under new names. Before and after then differ
  in words, not behavior, and the PR says so.
- The branch decodes the base's charts with its own `StateChart`, so the format only grows in ways
  older JSON still decodes.
- A TLA+ chart file runs everystate when imported, so drawing it takes as long as one model check
  of its configuration. On a platform without a native checker, it fails to draw with that reason.
- A chart shows the model, not the code. The model-based test, or a counterexample replay, is what
  ties the two together. A stateful change with no model gets no generated chart.
