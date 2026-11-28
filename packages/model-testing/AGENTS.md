# Model Testing Package

`@yolk-sdk/model-testing` is a private workspace package (`"private": true`): the simulation and
model-based testing utils ([ADR 0016](../../docs/adr/0016-model-based-tests.md)). It is never
published, packed, versioned or given a changeset, and it is not in the changesets `fixed` group.
How to use it: `README.md`. When: `patterns/MODEL_BASED_TESTING.md`.

## Boundaries

- Test-only. Packages, apps and scripts import it from tests (`test/**`, `*.test.ts`) as a
  `devDependencies` entry `"@yolk-sdk/model-testing": "workspace:*"`; never from `src/` of a
  published package, whose build would then need an unpublished package.
- Depends only on Effect (and Node builtins). It imports no other `@yolk-sdk/*` package, so any
  package can use it without a cycle.
- Explicit subpaths, one per module; no barrel. `./tla` and `./everystate` use Node builtins and run
  the repository's pinned `everystate` (root `node_modules`); `scripts/check-formal-models.ts` and
  `scripts/models-chart.ts` import the package too (root `devDependencies`).

## Rules

- A case a test needs that these utils lack is added here, with a test in `test/` that fails
  without it, in the same change; never hand-rolled inside the test that needs it (ADR 0016).
- It is a copy of o-o's `src/lib/testing/model-based-testing/` (source commit in `README.md`). A fix
  ported from o-o, or one o-o should take, names the other repository's commit or PR.
- `effect/Arbitrary` is unstable (`allowedUnstableApis`); keep its use inside the runners and the
  generators.

## Commands

- `pnpm --filter @yolk-sdk/model-testing check`: type check of `src/`.
- `pnpm --filter @yolk-sdk/model-testing test:run`: its own tests (root `pnpm test:run` runs them).
- `pnpm test:checker`: every package's `*.checker.test.ts`, the tests that run everystate (the
  publish workflow's `models` job). Its `publish` job sets `EVERYSTATE_TESTS=skip`, under which
  `vitest.config.ts` leaves them out (`checkerTestExclude`) and `dumpStateGraph` throws.
