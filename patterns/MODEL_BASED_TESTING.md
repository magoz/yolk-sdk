# Simulation and model-based tests

Stateful code is tested by sending it generated command sequences and checking every step. One set
of utils, the private workspace package `@yolk-sdk/model-testing` (`packages/model-testing/`, on
`effect/Arbitrary`), does two strengths of check. Why this design:
[ADR 0016](../docs/adr/0016-model-based-tests.md). How to use it:
[its README](../packages/model-testing/README.md).

| Check            | After every step, the runner checks                    | Needs         |
| ---------------- | ------------------------------------------------------ | ------------- |
| Simulation test  | the invariant: nothing the code promises is broken     | the rules     |
| Model-based test | the invariant, and the response and state a model says | a small model |

A model-based test catches what no invariant states: a call whose effect landed before its answer
was lost keeps every invariant, so only "this call must answer `Abandoned`" fails it.

Where it sits beside the other checks:

| Check                                                                              | Shows                                      | Runs                   |
| ---------------------------------------------------------------------------------- | ------------------------------------------ | ---------------------- |
| TLA+ ([FORMAL_VERIFICATION.md](./FORMAL_VERIFICATION.md))                          | the design keeps its promise in all orders | the model              |
| Model-based test                                                                   | the code does what the model says          | the model and the code |
| Property test ([SIMULATION_PROPERTY_TESTING.md](./SIMULATION_PROPERTY_TESTING.md)) | a rule over one input always holds         | the code               |

## Which one

- Write a model when it is much simpler than the code: the code is complex because of stores,
  leases, external calls and retries, while the behavior is simple.
- Keep a simulation test when the model would copy the code: a pure fold (the chat projection) is
  its own model, and the invariants, plus a reference built another way, are the check.
- Neither, for a rule over one input (a parser, a codec, a ranking): use a property test.

Model-based tests are optional. They pay off when a change touches:

- a protocol with a committed TLA+ model: reuse its states and actions and drop its assumptions
  about the outside world (calls that fail after their effect, steps delivered twice);
- a call to something outside that can fail partway: a provider, an MCP server, a connector API, a
  write across a host store and an external call;
- behavior where the order of events matters: pause, resume, steer, stop, approve, edit, regenerate,
  delete.

## Rules

- Derive the model and the invariants from the promise (`patterns/AGENT_HITL.md`, an ADR, the
  CHANGELOG, a TLA+ model), not from the code: a model read off the code copies its bugs.
- Every suite has a coverage gate (`assertCoverage`) naming the commands, responses and states its
  promise depends on: a generator that stops reaching them must fail, not pass silently. Regressions
  never count toward it (`checkModel` and `checkSimulation` replay them without `coverage`), so the
  generated runs alone must reach everything it names.
- Take run counts from the package's `property-options.ts`: the larger of the suite's default (50
  unless the suite sets more) and `PROPERTY_RUNS`, a floor. The publish workflow's Validate step
  sets `PROPERTY_RUNS=500`, so a release runs every suite at least 500 times. A suite that needs
  more runs for its coverage gate writes `Math.max(<its default>, propertyRuns)`, never a multiple
  of `propertyRuns`: a multiple would run that many times 500 in every release.
- Suites over the agent's own state (the chat projection, the loop) use a fixed `seed` and replay
  every shrunk counterexample they have found as a regression (`regressions`, `fixtureCommands`), so
  a fixed bug stays fixed whatever the generator draws.
- Use the utils rather than a hand-rolled loop: if a case needs something they lack, add it to the
  package with a test, not to the test that needs it.
- Name files `*.property.test.ts` (generated), beside the package's other property tests.

## State charts in the PR

A model with a chart (`*.chart.ts` beside it) is drawn for the reviewer: every PR runs
`pnpm models:chart`, which prints a before and after chart for each chart whose picture changed, and
the description carries them under "State charts"
([ADR 0017](../docs/adr/0017-state-charts-in-pr-descriptions.md)). Give a model a chart when a
reviewer would ask what can happen next from a state: the steps a change adds or removes are what a
chart shows and a diff hides. How: the package README, "State charts".

## Examples

- `packages/model-testing/test/register-fixture.ts`: a toy register with plantable bugs.
- `packages/model-testing/test/queue-fixture.ts`: a toy outbox whose code chooses each outcome.
- `packages/agent/test/property/chat-fold.property.test.ts`: a simulation test of the chat
  projection's event fold against the transcript a host stores (ask, steer, turns with reused call
  ids, results, pause, resume, end, stop, a stop in the middle of a model turn, replay, delete,
  edit, regenerate), with a coverage gate and the counterexamples it found on the code before #448
  replayed first. Its known failures are pinned as tests, each under its issue's `TODO`, and kept
  out of the generator until fixed: a terminal right after a promoted steer no turn answered (#455),
  and a terminal-only run after a stopped one keeping the old notice (#457). A fix turns its pinned
  test into a regression and lets the generator reach the case, as #456 did for a stop in the middle
  of a model turn (#449).
- `packages/agent/test/property/ledger-lease.property.test.ts`: a model-based test of the tool
  ledger's lease on `TestClock`, against the timing the tools README states (fast, slow, hung and
  failing heartbeats; a duplicate claiming at any moment), with a property that a running call
  inside the README's bound never reads `Abandoned` (a duplicate claiming in the window after a
  fault required by its coverage gate), the margin a late heartbeat's retry leaves checked at the
  defaults (5 s; #473, which raised it from 1 ms), and the counterexample it found on the code
  before #311 replayed first.
- `packages/agent/test/property/ledger-bounds.property.test.ts`: a property of the ledger's result
  bounding (input-required markers, staged plans, pauses and their notices kept over
  `maxResultBytes`, and named by a replay), with a coverage gate over each kind and how it was cut,
  and the counterexamples it found on the code before #312 and #327 replayed first.
- `packages/agent/test/property/agent-loop-hitl.property.test.ts`: a model-based test of the agent
  loop's approvals and re-execution (`run`) against a model derived from `AGENT_HITL.md` and the
  CHANGELOG: turns from a pool of reused call ids, answers (exact, under another approval id, under
  the wrong call, stale), policy flips, resumes, redelivered steps on a ledger scoped per turn, and
  stops, with a coverage gate and the consent bypasses it found on the code before #200, `7188fdcd`
  and #472 replayed first.
