import type { Transition } from './model.ts'

/**
 * Temporal properties of a run, checked after every step on the model's transitions (in a
 * model-based run they are also the code's, which matched the model at every step).
 */
export type Property<State, Command, Response> = {
  readonly name: string
  /** Whether the transitions so far, newest last, break the property. */
  readonly broken: (transitions: ReadonlyArray<Transition<State, Command, Response>>) => boolean
}

/** Every transition satisfies `holds` (a rule about a step: what it may change, given what). */
export const always = <State, Command, Response>(
  name: string,
  holds: (transition: Transition<State, Command, Response>) => boolean
): Property<State, Command, Response> => ({
  name,
  broken: transitions => {
    const last = transitions.at(-1)

    return last !== undefined && !holds(last)
  }
})

/** No transition satisfies `bad`. */
export const never = <State, Command, Response>(
  name: string,
  bad: (transition: Transition<State, Command, Response>) => boolean
): Property<State, Command, Response> => always(name, transition => !bad(transition))

/**
 * Once a state satisfies `from`, some state within the next `within` steps (that state included)
 * satisfies `to`; `within` is a whole number of steps, 0 meaning the same state. A run that ends
 * before `within` steps have passed does not break it, and a run with no step checks nothing.
 */
export const leadsTo = <State, Command, Response>(
  name: string,
  from: (state: State) => boolean,
  to: (state: State) => boolean,
  within: number
): Property<State, Command, Response> => {
  if (!Number.isInteger(within) || within < 0)
    throw new Error(`leadsTo ${name}: within must be a whole number of steps, not ${within}`)

  return {
    name,
    broken: transitions => {
      const [first] = transitions

      if (first === undefined) return false

      const states = [first.before, ...transitions.map(transition => transition.after)]
      const last = states.length - 1
      // Checked after every step, so a state can newly break it only once `within` steps have
      // passed since it; the first check also covers the initial state.
      const origins = transitions.length === 1 ? [0, 1] : [last]

      return origins
        .map(index => index - within)
        .some(start => {
          const origin = states[start]

          return (
            start >= 0 &&
            origin !== undefined &&
            from(origin) &&
            !states.slice(start, start + within + 1).some(to)
          )
        })
    }
  }
}

/** The first property the transitions break, by name. */
export const brokenProperty = <State, Command, Response>(
  properties: ReadonlyArray<Property<State, Command, Response>>,
  transitions: ReadonlyArray<Transition<State, Command, Response>>
) => properties.find(property => property.broken(transitions))?.name
