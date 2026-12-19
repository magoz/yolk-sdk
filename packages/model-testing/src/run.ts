import { isDeepStrictEqual } from 'node:util'
import { Arbitrary, Effect, Match, Predicate, Schema } from 'effect'
import { canonicalJson } from './canonical-json.ts'
import type { Coverage } from './coverage.ts'
import { ModelCheckFailure, ModelCoverageError, ModelDivergence } from './errors.ts'
import {
  formatSteps,
  outcomesOf,
  show,
  stableKey,
  type Driver,
  type DriverFactory,
  type Model,
  type ModelStep,
  type Tagged,
  type TraceStep,
  type Transition
} from './model.ts'
import { brokenProperty, type Property } from './properties.ts'

/**
 * Sequential runners of simulation and model-based tests on `effect/Arbitrary`. A model-based
 * test sends the same commands to a small pure model and to the real code (the driver) and fails
 * at the first step whose response or observation differs; a simulation test runs the code as its
 * own model and checks its invariant and properties. Guide:
 * `packages/model-testing/README.md`.
 */

/** Preserve generated coverage at the fixed seed. Exploration adds a second, shifted sweep. */
export const propertySeeds = (base: number, offset = process.env.PROPERTY_SEED_OFFSET ?? '0') => {
  const seed = base + Number(offset)

  if (!/^\d+$/u.test(offset) || !Number.isSafeInteger(seed) || seed < 0)
    throw new Error('PROPERTY_SEED_OFFSET must give a non-negative safe integer seed')

  return seed === base ? [base] : [base, seed]
}

export type RunOptions<State, Command, Response> = {
  /** Counts commands, responses and state labels across runs (`makeCoverage`). */
  readonly coverage?: Coverage
  /** Checked after every step (`always`, `never`, `leadsTo`). */
  readonly properties?: ReadonlyArray<Property<State, Command, Response>>
}

export type CheckModelOptions<State, Command, Response> = Arbitrary.CheckOptions &
  RunOptions<State, Command, Response> & {
    /** Fixed sequences (earlier failures) replayed before any generated one. */
    readonly regressions?: ReadonlyArray<ReadonlyArray<Command>>
  }

/**
 * The model's own run of `commands`, following each step's first outcome: every step's response
 * and observation, and its transitions, unchecked.
 */
export const modelTrace = <State, Command extends Tagged, Response extends Tagged, Observation>(
  model: Model<State, Command, Response, Observation>,
  commands: ReadonlyArray<Command>
) => {
  const steps: Array<TraceStep<Command, Response, Observation>> = []
  const transitions: Array<Transition<State, Command, Response>> = []
  let state = model.initial

  for (const command of commands) {
    const [next] = outcomesOf(model.step(state, command))

    if (next === undefined) break
    transitions.push({ before: state, command, response: next.response, after: next.state })
    state = next.state
    steps.push({ command, response: next.response, observation: model.observe(state) })
  }

  return { state, steps, transitions }
}

const checkInvariant = <State, Command extends Tagged, Response extends Tagged, Observation>(
  model: Model<State, Command, Response, Observation>,
  states: ReadonlyArray<State>,
  lines: ReadonlyArray<string>
) => {
  const broken = states.map(state => model.invariant?.(state)).find(name => name !== undefined)

  return broken === undefined
    ? Effect.void
    : Effect.fail(
        new ModelDivergence({
          kind: 'invariant',
          message: `Model breaks ${broken}\n${formatSteps(lines)}`
        })
      )
}

const checkProperties = <State, Command, Response>(
  properties: ReadonlyArray<Property<State, Command, Response>>,
  transitions: ReadonlyArray<Transition<State, Command, Response>>,
  lines: ReadonlyArray<string>
) => {
  const broken = brokenProperty(properties, transitions)

  return broken === undefined
    ? Effect.void
    : Effect.fail(
        new ModelDivergence({
          kind: 'property',
          message: `Run breaks ${broken}\n${formatSteps(lines)}`
        })
      )
}

/**
 * Sends `commands` in order to an open driver and the model from its initial state. Fails with
 * `ModelDivergence` at the first step whose response or observation no outcome of the model
 * matches, whose possible model states break the invariant (the initial state included), after
 * which a property breaks, or where two outcomes match the code but leave different states
 * (`ambiguity`). Returns the model's last state. The runners' shared step; tests call `runModel`.
 */
export const followModel = <
  State,
  Command extends Tagged,
  Response extends Tagged,
  Observation,
  E,
  R
>(
  model: Model<State, Command, Response, Observation>,
  sut: Driver<Command, Response, Observation, E, R>,
  commands: ReadonlyArray<Command>,
  options: RunOptions<State, Command, Response> = {}
) =>
  Effect.gen(function* () {
    const lines: Array<string> = []
    const transitions: Array<Transition<State, Command, Response>> = []
    let state = model.initial

    const read = sut.settle === undefined ? sut.read : Effect.andThen(sut.settle, sut.read)

    const diverge = (kind: 'response' | 'observation', expected: string, actual: string) =>
      new ModelDivergence({
        kind,
        message: [
          `Model and code diverge (${kind})`,
          `start ${show(model.observe(model.initial))}`,
          formatSteps(lines),
          `   model:    ${expected}`,
          `   observed: ${actual}`
        ].join('\n')
      })

    yield* checkInvariant(model, [state], lines)

    const initial = yield* read

    if (!isDeepStrictEqual(model.observe(state), initial))
      return yield* diverge('observation', show(model.observe(state)), show(initial))

    options.coverage?.recordState(model.label?.(state))

    for (const command of commands) {
      const possible = outcomesOf(model.step(state, command))
      const [only] = possible
      const single = possible.length === 1 ? only : undefined

      lines.push(
        `${show(command)} -> ${
          single === undefined
            ? `one of ${show(possible.map(outcome => outcome.response))}`
            : show(single.response)
        }`
      )
      yield* checkInvariant(
        model,
        possible.map(outcome => outcome.state),
        lines
      )

      const response = yield* sut.send(command)

      if (single !== undefined && !isDeepStrictEqual(single.response, response))
        return yield* diverge('response', show(single.response), show(response))

      const observation = yield* read

      const sameResponse = possible.filter((outcome: ModelStep<State, Response>) =>
        isDeepStrictEqual(outcome.response, response)
      )

      const matching = sameResponse.filter(outcome =>
        isDeepStrictEqual(model.observe(outcome.state), observation)
      )

      const [chosen] = matching

      // The code cannot tell the model which of two such outcomes it took: the model must show it.
      const ambiguous = matching.find(
        outcome => chosen !== undefined && !isDeepStrictEqual(outcome.state, chosen.state)
      )

      if (chosen !== undefined && ambiguous !== undefined)
        return yield* new ModelDivergence({
          kind: 'ambiguity',
          message: [
            "Two outcomes give the code's response and observation but leave different states;",
            'make the response or the observation tell them apart',
            formatSteps(lines),
            `   states: ${show(chosen.state)} and ${show(ambiguous.state)}`
          ].join('\n')
        })

      if (chosen === undefined)
        return yield* single === undefined
          ? diverge(
              sameResponse.length === 0 ? 'response' : 'observation',
              `one of ${show(
                possible.map(outcome => ({
                  response: outcome.response,
                  observation: model.observe(outcome.state)
                }))
              )}`,
              show({ response, observation })
            )
          : diverge('observation', show(model.observe(single.state)), show(observation))

      transitions.push({ before: state, command, response, after: chosen.state })
      state = chosen.state
      yield* checkProperties(options.properties ?? [], transitions, lines)
      options.coverage?.record(command, response, model.label?.(state))
    }

    return state
  })

/**
 * Runs `commands` against the model and a fresh driver; fails with `ModelDivergence` at the first
 * step whose response or observation differs, whose state breaks the invariant or a property, or
 * whose outcome the code's answer cannot single out (`ambiguity`). A fixed sequence: a regression
 * test, or a fixture a failure printed.
 */
export const runModel = <State, Command extends Tagged, Response extends Tagged, Observation, E, R>(
  model: Model<State, Command, Response, Observation>,
  driver: DriverFactory<Command, Response, Observation, E, R>,
  commands: ReadonlyArray<Command>,
  options: RunOptions<State, Command, Response> = {}
) =>
  Effect.scoped(
    driver.pipe(
      Effect.flatMap(sut => followModel(model, sut, commands, options)),
      Effect.asVoid
    )
  )

const divergenceMessage = <E>(failure: Arbitrary.PropertyFailure<E>) =>
  Predicate.isTagged(failure, 'PropertyError') && failure.error instanceof ModelDivergence
    ? failure.error.message
    : undefined

/** A check's result: success, or `ModelCheckFailure` with the shrunk fixture and replay token. */
export const checkResult = <A, E>(
  result: Arbitrary.CheckResult<A, E>,
  describe: (input: A) => string = show
) =>
  Match.value(result).pipe(
    Match.tagsExhaustive({
      Passed: passed => Effect.succeed(passed),
      Falsified: falsified =>
        Effect.fail(
          new ModelCheckFailure({
            message: [
              divergenceMessage(falsified.failure) ?? Arbitrary.formatCheckFailure(falsified),
              '',
              `Shrunk ${falsified.shrinks} time(s) after ${falsified.runs} run(s)`,
              `Fixture: ${describe(falsified.shrunkInput)}`,
              `Replay token: ${falsified.replay}`
            ].join('\n')
          })
        ),
      Exhausted: other =>
        Effect.fail(new ModelCheckFailure({ message: Arbitrary.formatCheckFailure(other) ?? '' })),
      ReplayMismatch: other =>
        Effect.fail(new ModelCheckFailure({ message: Arbitrary.formatCheckFailure(other) ?? '' }))
    })
  )

/**
 * `options` for replaying a regression: without `coverage`. A gate passed only by a committed
 * regression would stay green after the generator stopped reaching what it checks, so regressions
 * never count toward it; the generated runs alone must reach every command, response and state.
 */
const withoutCoverage = <Options extends { readonly coverage?: Coverage }>({
  coverage: _coverage,
  ...rest
}: Options): Omit<Options, 'coverage'> => rest

/** Replays each fixed sequence, failing with the first one that still fails. */
const replayRegressions = <Command, E, R>(
  regressions: ReadonlyArray<ReadonlyArray<Command>>,
  replay: (commands: ReadonlyArray<Command>) => Effect.Effect<unknown, E, R>
) =>
  Effect.forEach(
    regressions,
    (commands, index) =>
      replay(commands).pipe(
        // A class guard: on a generic error channel a tag guard leaves `message` unknown.
        Effect.catchIf(
          error => error instanceof ModelDivergence,
          divergence =>
            Effect.fail(
              new ModelCheckFailure({
                message: [
                  `Regression ${index + 1} fails`,
                  divergence.message,
                  '',
                  `Fixture: ${show(commands)}`
                ].join('\n')
              })
            )
        )
      ),
    { discard: true }
  )

/**
 * Replays `options.regressions` (not counted by `options.coverage`), then generates command
 * sequences, runs each with `runModel`, and shrinks a failing one to a shorter sequence that still
 * fails. The failure names the commands as a JSON fixture (decode it with `fixtureCommands`) and a
 * replay token for `options.replay`.
 */
export const checkModel = <
  State,
  Command extends Tagged,
  Response extends Tagged,
  Observation,
  E,
  R
>(
  model: Model<State, Command, Response, Observation>,
  driver: DriverFactory<Command, Response, Observation, E, R>,
  commands: Arbitrary.Arbitrary<ReadonlyArray<Command>>,
  options: CheckModelOptions<State, Command, Response> = {}
) =>
  replayRegressions(options.regressions ?? [], sequence =>
    runModel(model, driver, sequence, withoutCoverage(options))
  ).pipe(
    Effect.andThen(
      Arbitrary.checkEffect(
        commands,
        sequence => runModel(model, driver, sequence, options).pipe(Effect.as(true)),
        options
      )
    ),
    Effect.flatMap(result => checkResult(result))
  )

/**
 * Runs `commands` on the model alone, following each step's first outcome; fails at the first
 * state that breaks the invariant (any outcome's) or after which a property breaks. `coverage`
 * counts each step, as `runModel` does.
 */
export const simulate = <State, Command extends Tagged, Response extends Tagged, Observation>(
  model: Model<State, Command, Response, Observation>,
  commands: ReadonlyArray<Command>,
  options: Pick<RunOptions<State, Command, Response>, 'properties' | 'coverage'> = {}
) =>
  Effect.gen(function* () {
    const lines: Array<string> = []
    const transitions: Array<Transition<State, Command, Response>> = []
    let state = model.initial

    yield* checkInvariant(model, [state], lines)
    options.coverage?.recordState(model.label?.(state))

    for (const command of commands) {
      const possible = outcomesOf(model.step(state, command))
      const [next] = possible

      if (next === undefined) break
      lines.push(`${show(command)} -> ${show(next.response)}`)
      yield* checkInvariant(
        model,
        possible.map(outcome => outcome.state),
        lines
      )
      transitions.push({ before: state, command, response: next.response, after: next.state })
      state = next.state
      yield* checkProperties(options.properties ?? [], transitions, lines)
      options.coverage?.record(command, next.response, model.label?.(state))
    }

    return state
  })

/**
 * A simulation test: replays `options.regressions` (not counted by `options.coverage`), then runs
 * generated sequences on the model alone, its invariant and properties checked after every step, a
 * failing sequence shrunk. For code that is its own model (a pure transform whose `step` calls the
 * real functions), and for checking a model's promises before running it against the code.
 */
export const checkSimulation = <
  State,
  Command extends Tagged,
  Response extends Tagged,
  Observation
>(
  model: Model<State, Command, Response, Observation>,
  commands: Arbitrary.Arbitrary<ReadonlyArray<Command>>,
  options: Arbitrary.CheckOptions &
    Pick<
      CheckModelOptions<State, Command, Response>,
      'properties' | 'regressions' | 'coverage'
    > = {}
) =>
  replayRegressions(options.regressions ?? [], sequence =>
    simulate(model, sequence, withoutCoverage(options))
  ).pipe(
    Effect.andThen(
      Arbitrary.checkEffect(
        commands,
        sequence => simulate(model, sequence, options).pipe(Effect.as(true)),
        options
      )
    ),
    Effect.flatMap(result => checkResult(result))
  )

/** Decodes a printed `Fixture:` (a JSON array of commands) into typed commands. */
export const fixtureCommands = <A, I>(command: Schema.Codec<A, I>, json: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Array(command)))(json)

// Store a predecessor per discovered state. Only the planner and a failing check need arrays.
type Path<Command> = { readonly previous: Path<Command>; readonly command: Command } | undefined

const commandsOf = <Command>(path: Path<Command>) => {
  const commands: Array<Command> = []

  for (let p = path; p !== undefined; p = p.previous) commands.push(p.command)

  return commands.reverse()
}

/** Breadth first: each state's first incoming path is a shortest one. Visit even self-loops. */
const walk = <State, Command>(
  initial: State,
  key: (state: State) => string,
  choices: (state: State, path: Path<Command>) => ReadonlyArray<Command>,
  visit: (state: State, command: Command, path: Path<Command>) => ReadonlyArray<{ state: State }>
) => {
  const seen = new Set([key(initial)])
  const queue: Array<{ state: State; path: Path<Command> }> = [{ state: initial, path: undefined }]
  let transitions = 0

  for (const { state, path } of queue) {
    for (const command of choices(state, path)) {
      const extended = { previous: path, command }
      transitions++

      for (const next of visit(state, command, extended)) {
        const id = key(next.state)

        if (seen.has(id)) continue
        seen.add(id)
        queue.push({ state: next.state, path: extended })
      }
    }
  }

  return { states: seen.size, transitions }
}

// Non-finite numbers type-check as JSON, but would silently merge with null in keys and fixtures.
const isJson = Schema.is(Schema.Json)

type Edge<State, Command> = { readonly before: State; readonly command: Command }

/**
 * Check a pure, deterministic step over immutable JSON. The invariant names a broken rule, or
 * returns undefined. Check the initial state and every edge, including returns to known states.
 * Regressions run first, outside the search counts. Paste a failing `Fixture:` into regressions.
 */
export const checkExhaustive = <State extends Schema.Json, Command extends Schema.Json>(options: {
  readonly initial: State
  readonly choices: (state: State) => ReadonlyArray<Command>
  readonly step: (state: State, command: Command) => State
  readonly invariant: (state: State, edge: Edge<State, Command> | undefined) => string | undefined
  readonly regressions?: ReadonlyArray<ReadonlyArray<Command>>
  readonly limit?: number
}) =>
  Effect.suspend(() => {
    const limit = options.limit ?? 10_000

    if (!Number.isSafeInteger(limit) || limit < 1)
      return Effect.fail(new ModelCoverageError({ message: `Invalid transition limit: ${limit}` }))

    let current: Path<Command>
    let remaining = limit

    const check = (state: State, edge?: Edge<State, Command>) => {
      if (!isJson(state)) throw new Error('State must be JSON')

      const broken = options.invariant(state, edge)

      if (broken !== undefined) {
        throw new Error(`Invariant failed: ${broken}\nState: ${show(state)}`)
      }

      return state
    }

    const advance = (before: State, command: Command, path: Path<Command>) => {
      if (!isJson(command)) throw new ModelCoverageError({ message: 'Command must be JSON' })

      current = path

      return check(options.step(before, command), { before, command })
    }

    return Effect.try({
      try: () => {
        check(options.initial)

        for (const commands of options.regressions ?? []) {
          let state = options.initial
          current = undefined

          for (const command of commands)
            state = advance(state, command, { previous: current, command })
        }

        const report = walk<State, Command>(
          options.initial,
          canonicalJson,
          (state, path) => {
            current = path

            return options.choices(state)
          },
          (state, command, path) => {
            if (remaining-- === 0)
              throw new ModelCoverageError({ message: `More than ${limit} transitions` })

            return [{ state: advance(state, command, path) }]
          }
        )

        if (report.transitions === 0)
          throw new ModelCoverageError({ message: 'No transitions explored' })

        return report
      },
      catch: error =>
        error instanceof ModelCoverageError
          ? error
          : new ModelCheckFailure({
              message: `${String(error)}\nFixture: ${show(commandsOf(current))}`
            })
    })
  })

/**
 * Plans one run per (reachable state, choice): the shortest path to the state, then the choice.
 * Every outcome of a step counts as reachable. `choices` lists the exact commands to try in a
 * state; `key` identifies states (states with the same key must behave the same; the default is
 * the state's JSON with sorted keys); `stopWhen` stops expanding a state (bounds an unbounded
 * model). Throws past `limit` planned paths.
 */
export const edgePaths = <State, Command extends Tagged, Response extends Tagged, Observation>(
  model: Model<State, Command, Response, Observation>,
  options: {
    readonly choices: (state: State) => ReadonlyArray<Command>
    readonly key?: (state: State) => string
    readonly stopWhen?: (state: State) => boolean
    readonly limit?: number
  }
): ReadonlyArray<ReadonlyArray<Command>> => {
  const limit = options.limit ?? 10_000
  const paths: Array<ReadonlyArray<Command>> = []
  walk(
    model.initial,
    options.key ?? stableKey,
    state => (options.stopWhen?.(state) === true ? [] : options.choices(state)),
    (state, command, path) => {
      if (paths.length >= limit) throw new Error(`More than ${limit} planned paths`)
      paths.push(commandsOf(path))

      return outcomesOf(model.step(state, command))
    }
  )

  return paths
}
