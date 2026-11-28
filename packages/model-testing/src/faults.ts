import { isDeepStrictEqual } from 'node:util'
import { Effect, Schema } from 'effect'

/**
 * How a faulty external call fails: `fail` before any effect (a refused request), `ambiguous`
 * after its effect (a timeout once the provider applied it). The fake (`faultyCall`) and the
 * model (`modelCall`) give the same meaning to both.
 */
export const Fault = Schema.Literals(['fail', 'ambiguous'])

export type Fault = typeof Fault.Type

/** The faults a fake's next external calls take, one per call, in order. */
export const makeFaults = () => {
  let queue: ReadonlyArray<Fault> = []

  return {
    arm: (...faults: ReadonlyArray<Fault>) => {
      queue = [...queue, ...faults]
    },
    clear: () => {
      queue = []
    },
    take: (): Fault | undefined => {
      const [next, ...rest] = queue
      queue = rest

      return next
    },
    pending: (): ReadonlyArray<Fault> => queue
  }
}

export type Faults = ReturnType<typeof makeFaults>

/**
 * A fake's external call under the next armed fault: `fail` fails with `failure()` without
 * running it; `ambiguous` runs it, then fails with `failure()` (its own failure stands if it
 * failed); no fault runs it.
 */
export const faultyCall = <A, E, R>(
  faults: Faults,
  call: Effect.Effect<A, E, R>,
  failure: () => E
): Effect.Effect<A, E, R> =>
  Effect.suspend(() => {
    const fault = faults.take()

    if (fault === 'fail') return Effect.fail(failure())

    if (fault === 'ambiguous') return call.pipe(Effect.andThen(Effect.fail(failure())))

    return call
  })

/** What one external call leaves, and how it answers. */
export type CallResult<State, Outcome> = { readonly state: State; readonly outcome: Outcome }

/**
 * The model's side of `faultyCall`: what one call leaves and answers under `fault`, given the
 * state before it and what it does without a fault.
 */
export const modelCall = <State, Outcome>(
  fault: Fault | undefined,
  before: State,
  real: CallResult<State, Outcome>,
  outcomes: { readonly ok: Outcome; readonly failed: Outcome }
): CallResult<State, Outcome> => {
  if (fault === 'fail') return { state: before, outcome: outcomes.failed }

  if (fault === 'ambiguous')
    return {
      state: real.state,
      outcome: isDeepStrictEqual(real.outcome, outcomes.ok) ? outcomes.failed : real.outcome
    }

  return real
}
