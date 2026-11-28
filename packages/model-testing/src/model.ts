import { Option, Predicate, Schema } from 'effect'
import type { Effect, Scope } from 'effect'
import { canonicalJson } from './canonical-json.ts'

/**
 * The shapes every runner in `@yolk-sdk/model-testing` shares: the model, the driver
 * of the code under test, and the steps between them. How to use them:
 * `packages/model-testing/README.md`.
 */

export type Tagged = { readonly _tag: string }

export type ModelStep<State, Response> = {
  readonly state: State
  readonly response: Response
}

/** Several outcomes the code may legally choose between; the runner follows the one it took. */
export type Outcomes<State, Response> = {
  readonly outcomes: readonly [ModelStep<State, Response>, ...Array<ModelStep<State, Response>>]
}

/**
 * A step whose outcome the code decides (a queue that may deliver now or later, a race the
 * platform settles). The runner keeps the outcome whose response and observation match the code.
 */
export const oneOf = <State, Response>(
  first: ModelStep<State, Response>,
  ...rest: ReadonlyArray<ModelStep<State, Response>>
): Outcomes<State, Response> => ({ outcomes: [first, ...rest] })

export type Step<State, Response> = ModelStep<State, Response> | Outcomes<State, Response>

/** Every outcome of a step, the first being the one a model-only run follows. */
export const outcomesOf = <State, Response>(
  step: Step<State, Response>
): ReadonlyArray<ModelStep<State, Response>> =>
  Predicate.hasProperty(step, 'outcomes') ? step.outcomes : [step]

export type Model<State, Command extends Tagged, Response extends Tagged, Observation> = {
  readonly initial: State
  /** Pure: the next state and the response the code must give, or `oneOf` several. */
  readonly step: (state: State, command: Command) => Step<State, Response>
  /** What the code must show in this state; compared with the driver's `read`. */
  readonly observe: (state: State) => Observation
  /**
   * Names the promise a state breaks. In a model-based test that is a bug in the model, found
   * without the code; in a simulation test, whose `step` runs the code, a bug in the code.
   */
  readonly invariant?: (state: State) => string | undefined
  /** A coarse name of the state, counted by the coverage report. */
  readonly label?: (state: State) => string
}

export type Driver<Command, Response, Observation, E, R> = {
  readonly send: (command: Command) => Effect.Effect<Response, E, R>
  readonly read: Effect.Effect<Observation, E, R>
  /** Waits for work the code started in the background before `read` (a forked fiber, a queue). */
  readonly settle?: Effect.Effect<void, E, R>
}

/** Builds a fresh system under test for one run; its scope closes when the run ends. */
export type DriverFactory<Command, Response, Observation, E, R> = Effect.Effect<
  Driver<Command, Response, Observation, E, R>,
  E,
  R | Scope.Scope
>

/** One step of a run, as properties see it. */
export type Transition<State, Command, Response> = {
  readonly before: State
  readonly command: Command
  readonly response: Response
  readonly after: State
}

export type TraceStep<Command, Response, Observation> = {
  readonly command: Command
  readonly response: Response
  readonly observation: Observation
}

/**
 * The candidate an intent picks: `index` (any integer, as a generator makes it) wraps around the
 * candidates the model state offers. `undefined` when there is none, so the command does nothing.
 */
export const pickFrom = <A>(candidates: ReadonlyArray<A>, index: number): A | undefined =>
  candidates.length === 0 ? undefined : candidates[Math.abs(index) % candidates.length]

export const show = <A>(value: A) => JSON.stringify(value)

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))

/** The state's JSON with sorted keys: equal states built in a different key order share a key. */
export const stableKey = <A>(value: A) => {
  const json = JSON.stringify(value)

  return Option.match(decodeJson(json), { onNone: () => json, onSome: canonicalJson })
}

export const formatSteps = (steps: ReadonlyArray<string>) =>
  steps.map((line, index) => `${index + 1}. ${line}`).join('\n')
