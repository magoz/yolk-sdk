# Model-based tests share one private utils package

Status: accepted. Complements [ADR 0015](./0015-formal-verification.md). Amended by
[ADR 0017](./0017-state-charts-in-pr-descriptions.md) (the note below).

> **Note (2026-11-28): repository scripts import the package too.** `scripts/check-formal-models.ts`
> imports `@yolk-sdk/model-testing/everystate` (the checker selection) and `scripts/models-chart.ts`
> imports `/chart`. Scripts are tooling that never ships, so the "from tests" rule below now reads
> "from tests and repository scripts"; packages, apps and examples still import it from tests only.
> See ADR 0017, "Where the checker runs".

A TLA+ model shows that a protocol's design keeps its promise in every order of its steps, under
assumptions about the outside world. It never runs the code. Yolk's property tests run the code on
generated inputs, but each area hand-rolls its own command loop, shrinking and replay, and checks
only invariants: a bug that keeps every invariant passes them. The chat projection's repeated
message ids (#447) went unseen from canary.15 to canary.168 because no generated run reached a
terminal that appends its run messages to a non-empty chat.

A model-based test runs the same generated commands against a small pure model and the real code,
and fails at the first step whose response or observation differs; a simulation test runs code that
is its own model and checks its invariants and properties after every step. o-o built one runner
for both on `effect/Arbitrary` (its ADRs 0048 and 0049), and it found bugs there that its
hand-written suites missed.

## Decision

- Simulation and model-based tests use one set of utils, o-o's
  `src/lib/testing/model-based-testing/` copied into the private workspace package
  `@yolk-sdk/model-testing` (`packages/model-testing/`): models and drivers, random sequences with
  shrinking, one path per state and command (`edgePaths`), model-only runs, properties (`always`,
  `never`, `leadsTo`), a coverage gate (`assertCoverage`), outcomes the code chooses (`oneOf`),
  intents (`pickFrom`), faults shared by fake and model (`faultyCall`, `modelCall`), a seeded fiber
  scheduler, linearizable concurrency, and regressions replayed first. How:
  `patterns/MODEL_BASED_TESTING.md` and the package README.
- The package is `"private": true`: never published, packed, versioned or given a changeset, and
  outside the changesets `fixed` group. Packages, apps and scripts import it from tests as a dev
  dependency. It depends only on Effect, so any package can import it without a cycle.
- o-o and Yolk each hold a copy. It is extracted into one published package only if a third
  repository needs it or patches start flowing both ways; until then a fix is ported by hand,
  naming the other repository's commit.
- A test that needs something the utils lack adds it to the package, with a test that fails
  without it, in the same change.
- Every model-based or simulation suite has an `assertCoverage` gate over the commands, responses
  and states its promise depends on.
- Suites over the agent's own state (the chat projection, the loop) use a fixed seed and replay
  every counterexample they have found as a regression.
- Run counts come from each suite's default (50 in the shared helpers; some suites set more, such
  as the MCP call gate's 3000) and `PROPERTY_RUNS`, which is a floor, never a ceiling: a suite runs
  the larger of the two. The publish workflow's Validate step runs `pnpm test:unit` with
  `PROPERTY_RUNS=500`, so every release runs each property and model-based suite at least 500
  times, and none fewer than its default.
- Models are derived from the promise (`patterns/AGENT_HITL.md`, an ADR, the CHANGELOG, a TLA+
  model), not only from the code.

## Alternatives

- **A published `@yolk-sdk/*` package that o-o imports instead of its copy.** One copy beats two,
  but a public testing API would join the lockstep releases (a canary per change, a changeset,
  publint, smoke, a docs page) for two consumers, and o-o's copy changes faster than Yolk's release
  cycle. Kept as the extraction path above.
- **Yolk's root `test/`.** Packages cannot import it: it is not a workspace package, so no package
  can declare it as a dependency.
- **A copy per package that needs it.** Rejected for the drift between copies that this package
  avoids.
- **`@xstate/test` 2.0 or fast-check's command runner.** As in o-o: a beta that brings `xstate`,
  and a second generator and shrinker beside Effect's. `effect/Arbitrary` is already what
  `@effect/vitest` uses.

## Consequences

- `patterns/SIMULATION_PROPERTY_TESTING.md`'s "avoid `packages/testing` until three domains need
  the same helpers" is superseded for these utils: the chat projection, the agent loop, the ledger,
  the pool, MCP sessions and connectors all need the same runner.
- A package whose tests import it gains a `devDependencies` entry; its published `files` never
  include tests, so nothing unpublished reaches a tarball.
- `effect/Arbitrary` can change between Effect releases; its use stays inside the runners and the
  generators.
- A model that follows the order of the code's external calls fails on a refactor that reorders
  them without changing behavior; models stay at the level of what the outside world sees.
