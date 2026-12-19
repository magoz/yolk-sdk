# `@yolk-sdk/model-testing`

Private workspace package (`"private": true`, never published): utils that test stateful code by
sending it generated command sequences and checking every step. Any Yolk package, app or script
imports it as a dev dependency (`"@yolk-sdk/model-testing": "workspace:*"`), from tests only. When
to use it and where it sits beside the other checks: `patterns/MODEL_BASED_TESTING.md`. Why it is
built this way: [ADR 0016](../../docs/adr/0016-model-based-tests.md) (a test that needs something
these utils lack adds it here, with a test). This file is how.

## Provenance

A copy of o-o's `src/lib/testing/model-based-testing/` (`magoz/o-o`, commit
`b9b649021eefc78f12b228cc45e1067ad931938c`). o-o and Yolk each hold a copy and change it on their
own. It is extracted into a published package only if a third repository needs it or patches start
flowing both ways (ADR 0016); until then, port a fix by hand and name the source commit in the PR.

What the copy changed, so a port in either direction knows what differs:

- Its one app import (`@/lib/canonical-json`) is copied to `src/canonical-json.ts`, where
  `isJsonObject` is no longer exported (nothing outside the file uses it).
- `tla.ts` runs everystate through `src/everystate.ts`: Yolk's checker selection, moved here from
  `scripts/check-formal-models.ts` (it refuses a bare `EVERYSTATE_BINARY`), in place of o-o's
  `src/lib/testing/everystate.ts`.
- `.toSorted` became `.sort` in `canonical-json.ts` and `coverage.ts`: the package compiled against
  ES2022's lib when copied (its lib is ES2023 since the charts), and both sort a fresh array
  (`Object.entries`, a spread), so nothing else sees the order change.
- Sources sit under `src/`, their tests and the two fixtures under `test/` (o-o keeps them in one
  folder), and relative imports name their `.ts` file (`from './model.ts'`), as Yolk's packages do.
- Doc comments name this package and its README instead of o-o's paths.
- Later changes here (each in this README's history): `simulate` and `checkSimulation` take a
  `coverage`, and regressions are replayed without it.
- `checkExhaustive` and its shared breadth-first walk come from o-o #948–949, at
  `fc004d4304c864a611e7638bcfd4dc72b189e758`. Yolk adapts #951's seed offset to add a second sweep.

## The idea

David Khourshid (XState, Stately), whose `@xstate/test` this follows:

- **A model is a small, pure description of what the code must do**, from the outside: what a user,
  a provider or another service can see. It is not the code's own state machine and need not look
  like it.
- **Generate, don't hand-write.** The runner derives command sequences from the model, sends each
  one to the model and to the real code, and compares them after every step. Change the model and
  the tests change with it.
- **Formal verification proves the design matches the spec; a model-based test checks the code
  follows it.** A TLA+ model (`patterns/FORMAL_VERIFICATION.md`) explores every order of the design
  under assumptions about the world; a model-based test runs the real code under the failures the
  TLA+ model assumes away, made into commands.
- **Property-based testing is random with a seed; model-based testing is deliberate coverage.** Use
  both: random sequences find what nobody listed, a walk of every state and command makes sure each
  one ran at least once.
- **A failure means the model or the code is wrong.** Deciding which is the work. A model written by
  reading only the code copies its bugs: derive it from the promise (an ADR, a spec, a TLA+ model)
  and check the promise on the model alone first.
- **Coverage is not correctness.** It shows which commands, responses and states ran, never a rule
  the model is missing.

## Files

| File                       | Holds                                                                                                 |
| -------------------------- | ----------------------------------------------------------------------------------------------------- |
| `model.ts`                 | `Model`, `Driver`, `DriverFactory`, `Transition`, `oneOf`, `pickFrom`                                 |
| `run.ts`                   | `runModel`, `checkModel`, `simulate`, `checkSimulation`, `modelTrace`, `edgePaths`, `fixtureCommands` |
| `concurrent.ts`            | `runConcurrent`, `checkConcurrent`, `interleavings`                                                   |
| `properties.ts`            | `always`, `never`, `leadsTo`                                                                          |
| `coverage.ts`              | `makeCoverage`, `assertCoverage`                                                                      |
| `faults.ts`                | `Fault`, `makeFaults`, `faultyCall` (fakes), `modelCall` (models)                                     |
| `scheduler.ts`             | `seededScheduler`: Effect fibers interleaved in an order a seed decides                               |
| `errors.ts`                | `ModelDivergence`, `ModelCheckFailure`, `ModelCoverageError`                                          |
| `chart.ts`                 | `stateChart`, `ChartView`, `StateChart`, the Mermaid and the paths into red states (State charts)     |
| `tla.ts`                   | `tlaStateChart`: a TLA+ model's chart, from everystate's state graph dump                             |
| `everystate.ts`            | The checker selection `pnpm models:check` and `tla.ts` share; `checkerTestExclude`                    |
| `test/register-fixture.ts` | A toy register and a driver with plantable bugs: the runner's own tests and examples                  |
| `test/queue-fixture.ts`    | A toy outbox whose code delivers or queues each message: the tests of outcomes the code chooses       |

Sources are under `src/`, their tests and the fixtures under `test/`. Import each name from its
subpath (`@yolk-sdk/model-testing/run`, `@yolk-sdk/model-testing/model`, ...): there is no barrel.

## Quick start

A register you can write, read and increment. The model:

```ts
const Write = Schema.TaggedStruct('Write', { value: Schema.Literals([0, 1, 2]) })
const Read = Schema.TaggedStruct('Read', {})
const Inc = Schema.TaggedStruct('Inc', {})
const RegisterCommand = Schema.Union([Write, Read, Inc])

const register: Model<number, RegisterCommand, RegisterResponse, number> = {
  initial: 0,
  step: (state, command) =>
    Match.valueTags(command, {
      Write: ({ value }) => ({ state: value, response: ok }),
      Read: () => ({ state, response: Value.make({ value: state }) }),
      Inc: () => ({ state: state + 1, response: ok })
    }),
  observe: state => state
}
```

The driver runs the real code, fresh for every run:

```ts
const registerDriver: DriverFactory<RegisterCommand, RegisterResponse, number, never, never> =
  Effect.sync(() => {
    const store = makeRegisterStore() // the code under test
    return {
      send: command => Match.valueTags(command, {/* call the store, return its response */}),
      read: Effect.sync(() => store.value())
    }
  })
```

The test:

```ts
it.effect('the register follows its model', () =>
  checkModel(
    register,
    registerDriver,
    Arbitrary.array(Arbitrary.schema(RegisterCommand), { maxLength: 10 }),
    { runs: propertyRuns }
  )
)
```

`test/register-fixture.ts` is this example in full, with planted bugs.

## Writing the model

- **Commands are domain events**, as Schema tagged structs so `Arbitrary.schema` generates them:
  pause, edit a turn, steer, a provider call that times out. Not UI clicks, not internal function
  calls.
- **Every command is valid in every state.** Shrinking deletes commands from the middle of a failing
  sequence, so a command must still mean something without the ones before it. A write on a deleted
  record answers `NotFound`; an approval with nothing pending changes nothing. This also checks that
  the code ignores what it should ignore (what `@xstate/test` calls checkUnhandled).
- **Intents, not ids.** A command that refers to something in the state carries an index and picks
  with `pickFrom(candidates, index)`: "approve the n-th pending request". No candidates: the command
  does nothing, in the model and in the code.
- **Responses cover every outcome**, failures included. The driver maps an error the model has no
  response for to an `Unexpected` response, so it diverges and shrinks.
- **The environment is commands too**: a provider call that will fail (`ArmFault`), a step the
  platform delivers again (`Redeliver`), time passing (`Advance`). Failures are where the bugs are.
- **Keep the state small.** A few literal values, not every possible string; bounded collections. A
  model whose states cannot be enumerated is too detailed for `edgePaths` (or needs `stopWhen`).
- **Name invariants** (`'transcript.starts-with-user'`): failures print the name.
- **Model the outside, not the call order.** A model that mirrors the order of the code's external
  calls fails on a refactor that keeps behavior; keep it at what the world sees, and accept the
  coupling only where the order is the behavior.
- A model is a test double: it lives beside the test that uses it, under its package's `test/`
  (`packages/agent/test/property/` holds the chat projection's).

## Writing the driver

- `send(command)` runs the real Effect and returns the response in the model's terms; `read` returns
  the observation in the model's terms.
- Fake only external ports, with typed layers (`patterns/EFFECT_TESTING.md`), never `vi.mock`. A
  host store runs as its memory implementation or the package's store contract.
- Give each run its own records (a fresh id), so runs can go side by side and need no cleanup order.
- `settle` (optional) waits for work the code started in the background before each `read`.
- Map failures with one function over the error's tag; return `Unexpected` for the rest.
- `Effect.orDie` in a driver turns a failure into a defect, which does not shrink: keep typed
  failures typed where the run should shrink them.

## Which runner

| You want to                                              | Use                                                 |
| -------------------------------------------------------- | --------------------------------------------------- |
| Check a promise on the model alone, before any code      | `checkSimulation` with an invariant or `properties` |
| Look at one run of the model                             | `modelTrace`                                        |
| Test code that is its own model (a pure transform)       | `checkSimulation`, its `step` calling the code      |
| Compare the code with the model on random sequences      | `checkModel`                                        |
| Check every edge of a finite, deterministic reducer      | `checkExhaustive`                                   |
| Plan every command from every reachable state            | `edgePaths`, each path through `runModel`           |
| Run one fixed sequence (a regression, a printed fixture) | `runModel`                                          |
| Check concurrent callers on real locks                   | `checkConcurrent`, `runConcurrent`                  |
| Shuffle the interleaving of Effect fibers                | `checkConcurrent` with `schedule: true`             |

## Recipes

### Random sequences

```ts
checkModel(model, driver, Arbitrary.array(Arbitrary.schema(Command), { maxLength: 12 }), {
  runs: propertyRuns,
  seed: 1,
  coverage,
  properties: [neverOrphan],
  regressions: [knownBad]
})
```

`seed` makes the run repeatable. Use `Arbitrary.filter` to leave commands out (only time can run
`Wait`), and keep `maxLength` small: short sequences shrink faster and still reach deep states.

### A bounded reducer

`checkExhaustive` from `@yolk-sdk/model-testing/run` takes `initial`, `choices(state)`,
`step(state, command)` and `invariant(state, edge)`. Use immutable JSON with finite numbers and a
pure step. Include every fact that can affect the future in the state. Object key order is ignored;
array order matters. Return the broken rule's name or `undefined`. The initial check has no edge;
each later one gets `{ before, command }`, even on self-loops and returns to a known state.

Assert the returned `states` and `transitions` counts. Empty searches fail, as does exceeding
`limit` (default 10,000 transitions). The first failing edge in breadth-first order prints a
shortest `Fixture:`. Paste its command array into `regressions` to replay it before the search,
outside the counts. See `packages/agent/test/property/status.property.test.ts`.

### Every state and command

```ts
it.effect('every command from every reachable state', () =>
  Effect.gen(function* () {
    const paths = edgePaths(model, {
      choices: () => [Pause.make({}), Resume.make({}), Edit.make({ spec: 's1' })],
      stopWhen: state => state.items.length >= 3
    })

    yield* Effect.forEach(paths, path => runModel(model, driver, path), {
      concurrency: 16,
      discard: true
    })
  })
)
```

One path per (reachable state, command): the shortest path to the state, then the command. States
are keyed by their JSON with sorted keys (pass `key` to merge states that behave the same).
`stopWhen` bounds a model whose states grow without end; `limit` (10 000 by default) throws if the
planning runs away.

Every outcome of a `oneOf` step counts as reachable in the plan, but a path is only commands: when
it runs, the code picks the outcome, and a state reached only through an outcome the code did not
take never runs. Give such states a `label` and check them with `assertCoverage`.

### Model-only checks

```ts
checkSimulation(
  { ...writersModel, invariant: state => (agree(state) ? undefined : 'writers.agree') },
  commands,
  { runs: 1000, seed: 1 }
)
```

`simulate` and `checkSimulation` take a `coverage` too, counted as `runModel` counts it (the
regressions `checkSimulation` replays are not counted; see "A coverage gate"). Run these as unit
tests before the code exists or changes: a broken promise here is a bug in the design or the spec
(in o-o, the schedule writers' model-only test found one in an ADR). `modelTrace(model, commands)`
returns the steps and transitions of one run for hand-written assertions.

### State charts

A chart draws the model for a reviewer: its reachable states grouped and named in the owner's words,
and the steps between them. `pnpm models:chart` draws every chart on the branch and at its merge
base with `origin/main` (a stacked PR passes `--base origin/<its base branch>`), and prints a before
and after Mermaid block for each one that changed, for the PR description
([ADR 0017](../../docs/adr/0017-state-charts-in-pr-descriptions.md)). Nothing is committed but the
chart's definition, a `*.chart.ts` file beside the model that exports `chart`:

```ts
const view: ChartView<WritersState, WriterCommand> = {
  title: "The owner's writes of one schedule",
  states: [
    { key: 'active', name: 'Active' },
    { key: 'active/disabled', name: 'Active, Vercel has it paused', broken: true }
    // ...
  ],
  // The key of the chart state a model state is in.
  stateOf: ({ row, vercel }) => {
    if (row === null) return vercel === null ? 'deleted' : 'deleted/orphan'
    // ...
    return row.status
  },
  // The step in the owner's words, or undefined to leave it out.
  step: (state, command) =>
    Match.valueTags(command, {
      Pause: () => 'pause',
      // ...
      Rename: () => undefined
    })
}

export const chart = stateChart(writersModel, { choices: () => writerChoices, view })
```

- `stateChart` walks every state the model reaches with `choices` and every outcome of each step, as
  `edgePaths` does, and throws when `stateOf` names a state the view does not list. List a state the
  promise rules out with `broken: true` even if it is never reached: if a change makes it reachable,
  it shows up in red.
- Split the states as finely as the promise tells them apart. In o-o, grouped as "Vercel disagrees",
  a fix drew the same chart before and after; split into "Vercel lost it" and "Vercel has it
  paused", it showed as the one edit that now heals the second.
- Leave out steps that change nothing the owner sees (`step` returns undefined). Steps that stay in
  their state are drawn only when the change adds or removes them. Past `focusPast` arrows a side
  (`src/chart.ts`), only the states the change touches are drawn.
- Every red state the walk reaches gets a shortest path into it (`chart.paths`), printed under the
  chart as "Shortest way into each red state", and a red state a change makes unreachable is named.
  Paths use `step`'s words, or `trace`'s when an arrow's label is too general to follow (a TLA+ path
  names the writer and its request).
- Name each state apart: a picture tells its boxes apart by name, so a view that names two states
  alike throws.
- A chart counts as changed only when its picture does. A red state the model never reaches is not
  drawn, so a change that only adds or drops one prints one line instead of the same picture twice
  ("Now also watches for, never reached"; `watchedChange`).
- Assert what the chart promises in the model's unit test (`chart.steps`, `chart.paths`): the chart
  is then checked, not just drawn.
- The before side is the base's own `--json` output, decoded with this branch's `StateChart`: a
  field added to `StateChart` must decode the JSON an older base prints (optional with a default, or
  derived from the fields it had).
- A chart file imports from `@yolk-sdk/model-testing/chart` (and `/tla`); its package lists the
  package as a dev dependency.

A TLA+ model's chart is a `*.chart.ts` beside its spec in `formal/`, exporting `chart` from
`tlaStateChart({ directory, spec, config, schema, view })`. It runs everystate with the
configuration's comments, invariants, properties and deadlock check dropped, so the dump holds the
states that break them too, decodes each state's variables with `schema`, and walks the graph with
`view`, whose steps are the spec's action names. A concurrency model spends most states mid-flight:
group them into one box and chart the endings the invariants judge, or the chart has dozens of
arrows. Its test draws it under every configuration of the model's manifest: one that holds reaches
no red state, and one that breaks an invariant (`violates`) reaches a red ending of that invariant,
so the view cannot miss an invariant a failing configuration names. `test/tla.checker.test.ts` does
this for the toy `test/tla-fixture/Counter.tla`.

A package test that runs everystate (`tlaStateChart`, `dumpStateGraph`, a TLA+ chart's own test) is
named `*.checker.test.ts`, and its package's `vitest.config.ts` adds
`checkerTestExclude(process.env)` (`@yolk-sdk/model-testing/everystate`) to `exclude`, as this
package's does. `pnpm test:checker` runs every such file; the publish workflow runs it in its
read-only `checks` job, and in the job that holds the npm OIDC token (`EVERYSTATE_TESTS=skip`) the
files are left out when Vitest collects them, so the charts they import never draw there.
`dumpStateGraph` throws under the flag rather than run the checker, so a chart imported by any other
file there fails the run. `scripts/test/checker-tests.test.ts` (`pnpm test:tooling`) checks that one
exists and that each is collected for `pnpm test:checker` and left out under the flag (ADR 0017,
"Where the checker runs").

### Properties over a run

```ts
const healsOnWrite = always(
  'writers.heal-on-write',
  transition => !(apart(transition.before) && landed(transition)) || agree(transition.after)
)
const deliveredSoon = leadsTo(
  'outbox.delivered',
  state => state.pending > 0,
  state => state.pending === 0,
  3
)

checkModel(model, driver, commands, { properties: [healsOnWrite, deliveredSoon] })
```

- `always(name, transition => boolean)`: every step satisfies it. `transition` has `before`,
  `command`, `response` and `after`, so it can say what a step may change, given what.
- `never(name, transition => boolean)`: no step satisfies it.
- `leadsTo(name, from, to, within)`: once a state satisfies `from`, one within the next `within`
  steps (a whole number; 0 means that same state) satisfies `to`. A run that ends sooner does not
  break it; a run with no step checks nothing.

Properties run on the model's transitions; in a model-based run the code matched the model at every
step, so they hold for the code too. For "this happens in some run", assert a state label with
`assertCoverage`.

### A coverage gate

Every model-based or simulation suite in Yolk has one (ADR 0016): a run that never reaches the
interesting commands and states passes without checking them.

```ts
it.effect('the runs reach every write and failure', () =>
  Effect.gen(function* () {
    const coverage = makeCoverage()

    yield* checkModel(model, driver, commands, { coverage })
    yield* assertCoverage(coverage, {
      commands: ['Pause', 'Resume', 'Edit', 'Delete'],
      responses: ['Pause->ProviderFailed', 'Delete->Ok'],
      states: ['active/apart']
    })
  })
)
```

`assertCoverage` fails with `ModelCoverageError`, naming what never ran and the full report. State
labels come from the model's `label`.

Regressions (`regressions` in `checkModel` and `checkSimulation`) run but never count: a gate that a
committed counterexample alone satisfied would stay green after the generator stopped reaching what
it checks. Only the generated runs count, so the generator itself must reach every case a gate
names; give a case only a regression reaches its own generated path, or leave it out of the gate.

### External calls that fail

The fake and the model share one meaning of a fault: `fail` fails before any effect (a refused
request), `ambiguous` takes effect and then fails (a timeout after the provider applied it). This is
the failure `patterns/FORMAL_VERIFICATION.md` assumes of every provider, MCP and connector call.

```ts
// The fake
const faults = makeFaults()
const update = (schedule: Definition) =>
  faultyCall(faults, applyUpdate(schedule), () => new ApiError({ code: 'internal' }))
// a command arms the next call's fault
ArmFault: ({ fault }) => Effect.sync(() => faults.arm(fault))

// The model
const result = modelCall(state.fault ?? undefined, state.remote, realCall(state.remote), {
  ok: 'ok',
  failed: 'failed'
})
```

`makeFaults` is a queue (`arm`, `clear`, `take`, `pending`): each call takes the next fault. A model
that arms one fault at a time replaces a pending one (`clear`, then `arm`) and keeps the same rule.

### Outcomes the code chooses

When the code may legally do one of several things (a queue that delivers now or later, a race the
platform settles), return them all and the runner follows the one the code took:

```ts
step: (state, command) =>
  oneOf<State, Response>(
    { state: { ...state, delivered: true }, response: Delivered.make({}) },
    { state: { ...state, queued: true }, response: Queued.make({}) }
  )
```

Give `oneOf` its type arguments: it infers them from the first outcome only. The run fails when the
code's response and observation match no outcome, listing the allowed ones.

Outcomes must look different to the code: two that give the same response and observation but leave
different states fail the run as `ambiguity`, because nothing tells the runner which one the code
took. Put what differs into the response or the observation. Model-only runs (`modelTrace`,
`simulate`) follow the first outcome; `edgePaths` plans every outcome (see "Every state and command"
for what runs) and `runConcurrent` searches them all.

### Time

Make time a command and move the `TestClock` in the driver; the model keeps its own clock.

```ts
const Advance = Schema.TaggedStruct('Advance', { millis: Schema.Literals([40, 100]) })
// model
Advance: ({ millis }) => ({ state: { ...state, now: state.now + millis }, response: ok })
// driver
Advance: ({ millis }) => TestClock.adjust(millis).pipe(Effect.as(ok))
```

Run it under `it.effect`, whose `TestClock` the code reads through `Clock`. A few distinct durations
(just under and over a deadline) beat a free number. The lease test in `run.test.ts` is the full
example.

### Code that finishes in the background

When `send` returns before the code is done (it forks a fiber, enqueues a job), give the driver a
`settle` that waits for that work; the runner calls it before every `read`.

### Concurrency

```ts
checkConcurrent(
  model,
  driver,
  Arbitrary.all({
    prefix: Arbitrary.array(writes, { maxLength: 2 }),
    branches: Arbitrary.all([
      Arbitrary.array(writes, { minLength: 1, maxLength: 2 }),
      Arbitrary.array(writes, { minLength: 1, maxLength: 2 })
    ])
  }),
  { runs: propertyRuns, schedule: true }
)
```

The prefix runs in order with every check; the branches run at once on the same driver. The run
passes when some order of the branch commands explains every response and the final observation,
keeps the invariant, and keeps real time (a command that ended before another started comes first):
the history is linearizable.

- Against a store with real locks, a fake whose calls take a few milliseconds makes branches overlap
  on them.
- `schedule: true` also generates a scheduler seed: `seededScheduler(seed)` yields Effect fibers at
  random points and runs their queued work in a random order, so races inside Effect code show up
  without sleeps. The failure prints the seed. The same seed replays the same order of Effect work
  while the branches do nothing outside Effect; a database reply or a timer arrives on its own time
  and shifts the order after it.
- Run `schedule: true` under `it.live`, without `TestClock` commands in the branches: the seeded
  scheduler replaces the one `TestClock` tracks sleeps with.
- Keep branches short (two or three commands each): the number of orders grows combinatorially (two
  branches of three commands have 20).
- Properties are checked by the sequential runners only.

### Regressions and fixtures

A failure prints its shrunk commands as JSON. Keep it as a regression:

```ts
it.effect('an edit after a pause that timed out', () =>
  Effect.gen(function* () {
    const knownBad = yield* fixtureCommands(
      WriterCommand,
      '[{"_tag":"ArmFault","fault":"ambiguous"},{"_tag":"Pause"},{"_tag":"Edit","spec":"s1"}]'
    )

    // One test for the fix, or replay it before every generated run with `regressions`.
    yield* runModel(model, driver, knownBad)
    yield* checkModel(model, driver, commands, { regressions: [knownBad] })
  })
)
```

The printed replay token reruns the same generated case through `options.replay`, while the
generators are unchanged. Suites over the agent's own state (the chat fold, the loop) run with a
fixed `seed` and replay every regression they have found first (ADR 0016).

### Run counts

Take `runs` from the package's `property-options.ts`: the larger of the suite's default (50 unless
the suite sets more) and `PROPERTY_RUNS`, which is a floor, never a ceiling. The publish workflow's
Validate step sets `PROPERTY_RUNS=500`; stress one suite locally with a larger value. A suite whose
coverage gate needs more runs sets its default as `Math.max(1_000, propertyRuns)`, never as a
multiple of `propertyRuns`, which a release would multiply by 500.

`propertySeeds(base)` returns just the fixed seed by default or at offset zero. A positive decimal
`PROPERTY_SEED_OFFSET` adds a second seed, `base + offset`. Both batches use the same run floor and
share generated coverage. See
[nightly exploration](../../patterns/MODEL_BASED_TESTING.md#nightly-exploration).

## Reading a failure

```text
Model and code diverge (response)
start {"row":{"status":"active","spec":"s0"},"vercel":{"enabled":true,"spec":"s0"}}
1. {"_tag":"ArmFault","fault":"fail"} -> {"_tag":"Ok"}
2. {"_tag":"Delete"} -> {"_tag":"ProviderFailed"}
   model:    {"_tag":"ProviderFailed"}
   observed: {"_tag":"Ok"}

Shrunk 1 time(s) after 31 run(s)
Fixture: [{"_tag":"ArmFault","fault":"fail"},{"_tag":"Delete"}]
Replay token: [0,"-4805138972541225",3,1,[],"PropertyError"]
```

- The first line says what differed: `response`, `observation`, `invariant` (a model state broke a
  promise), `property`, or `linearizability` (no order explains a concurrent history). A failure of
  kind `ambiguity` starts with "Two outcomes give the code's response and observation but leave
  different states" instead: the model must show the code's choice in its response or observation
  (see "Outcomes the code chooses").
- Each numbered line is a command and the model's response; the last pair is model against code.
- Decide whether the model or the code is wrong, from the promise, not from either.

## Limits

- Shrinking can stop at a longer sequence than the shortest that fails.
- `seededScheduler` runs work of equal priority in random order, where Effect's own scheduler keeps
  it first in, first out; no Effect behavior these tests rely on is known to depend on that order.
- A defect (an `orDie`, a thrown error) ends the check unshrunk.
- `effect/Arbitrary` is unstable (`allowedUnstableApis` in `tsconfig.json`); keep its use inside the
  runner and the generators.
- `seededScheduler` orders Effect work only: it finds races between fibers, not between host store
  transactions or Workflow step deliveries, which real overlap and TLA+ cover.

## From `@xstate/test`

| `@xstate/test`              | Here                                                      |
| --------------------------- | --------------------------------------------------------- |
| createTestModel             | `Model`                                                   |
| sut create, send, read      | `DriverFactory`, `Driver`                                 |
| propertyTest                | `checkModel`; `checkSimulation` for the model alone       |
| testPaths (shortest)        | `edgePaths` with `runModel`                               |
| replayTest, failure store   | `runModel`, `regressions`, `fixtureCommands`              |
| temporal properties         | `always`, `never`, `leadsTo`; `assertCoverage` for states |
| assertTestCoverage          | `assertCoverage`                                          |
| receive (SUT outcomes)      | `oneOf`                                                   |
| checkUnhandled              | every command valid in every state                        |
| pick                        | `pickFrom`                                                |
| mode executed, outcomes     | fault and time commands, `faultyCall`, `TestClock`        |
| runParallelPropertyCommands | `runConcurrent`, `checkConcurrent`                        |
| scheduler                   | `checkConcurrent` with `schedule: true`                   |
