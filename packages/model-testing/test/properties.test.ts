import { describe, expect, it } from '@effect/vitest'
import type { Transition } from '../src/model.ts'
import { always, brokenProperty, leadsTo, never } from '../src/properties.ts'

/** Transitions through `states`, the command and response left out. */
const run = (states: ReadonlyArray<number>): ReadonlyArray<Transition<number, null, null>> =>
  states.slice(1).map((after, index) => ({
    before: states[index] ?? 0,
    command: null,
    response: null,
    after
  }))

/** Checks the property after every step, as the runners do; the first step that breaks it. */
const firstBreak = (
  property: Parameters<typeof brokenProperty<number, null, null>>[0][number],
  states: ReadonlyArray<number>
) => {
  const transitions = run(states)

  return transitions.findIndex((_, index) => property.broken(transitions.slice(0, index + 1)))
}

describe('model-based testing: properties', () => {
  it('always checks every step, never its negation', () => {
    const rises = always<number, null, null>(
      'rises',
      transition => transition.after > transition.before
    )

    const drops = never<number, null, null>(
      'drops',
      transition => transition.after < transition.before
    )

    expect(firstBreak(rises, [0, 1, 2, 2])).toBe(2)
    expect(firstBreak(drops, [0, 1, 2, 2])).toBe(-1)
    expect(firstBreak(drops, [0, 2, 1])).toBe(1)
  })

  it('leadsTo needs the target within the bound, and waits for the bound to pass', () => {
    const recovers = leadsTo<number, null, null>(
      'recovers',
      state => state < 0,
      state => state >= 0,
      2
    )

    // Below zero at step 1, back at step 3: within two steps.
    expect(firstBreak(recovers, [0, -1, -1, 0])).toBe(-1)
    // Below zero at step 1 and still at step 3: broken once two steps have passed.
    expect(firstBreak(recovers, [0, -1, -1, -1])).toBe(2)
    // A run that ends before the bound passes does not break it.
    expect(firstBreak(recovers, [0, -1, -1])).toBe(-1)
  })

  it('leadsTo within zero steps checks the initial state too, and rejects other bounds', () => {
    const neverNegative = leadsTo<number, null, null>(
      'never-negative',
      state => state < 0,
      state => state >= 0,
      0
    )

    expect(firstBreak(neverNegative, [-1, 0])).toBe(0)
    expect(firstBreak(neverNegative, [0, 1, -1])).toBe(1)
    expect(firstBreak(neverNegative, [0, 1, 2])).toBe(-1)

    for (const within of [-1, 1.5])
      expect(() =>
        leadsTo(
          'bad',
          () => true,
          () => true,
          within
        )
      ).toThrow('whole number of steps')
  })

  it('names the first property a run breaks', () => {
    const properties = [
      always<number, null, null>('small', transition => transition.after < 10),
      never<number, null, null>('zero', transition => transition.after === 0)
    ]

    expect(brokenProperty(properties, run([1, 0]))).toBe('zero')
    expect(brokenProperty(properties, run([1, 2]))).toBeUndefined()
  })
})
