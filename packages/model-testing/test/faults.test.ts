import { describe, expect, it } from '@effect/vitest'
import { Data, Effect, Schema } from 'effect'
import { faultyCall, makeFaults, modelCall, type Fault } from '../src/faults.ts'

class CallFailed extends Data.TaggedError('CallFailed') {}

const Ok = Schema.TaggedStruct('Ok', {})

const Failed = Schema.TaggedStruct('Failed', {})

/** A fake external store of one number, whose calls can fail. */
const fakeStore = () => {
  const faults = makeFaults()
  let stored = 0

  return {
    faults,
    stored: () => stored,
    write: (value: number) =>
      faultyCall(
        faults,
        Effect.sync(() => {
          stored = value
        }),
        () => new CallFailed()
      )
  }
}

/** What the model says the same write leaves and answers. */
const modelWrite = (fault: Fault | undefined, before: number, value: number) =>
  modelCall(fault, before, { state: value, outcome: 'ok' }, { ok: 'ok', failed: 'failed' })

describe('model-based testing: faults', () => {
  it.effect('fails before the effect, after it, or not at all, as the model says', () =>
    Effect.gen(function* () {
      for (const fault of [undefined, 'fail', 'ambiguous'] as const) {
        const store = fakeStore()

        if (fault !== undefined) store.faults.arm(fault)

        const outcome = yield* store.write(1).pipe(
          Effect.as('ok' as const),
          Effect.catchTag('CallFailed', () => Effect.succeed('failed' as const))
        )

        expect({ state: store.stored(), outcome }).toEqual(modelWrite(fault, 0, 1))
      }
    })
  )

  // Outcomes built afresh by each step are equal, never the same object.
  it('treats equal outcome objects as the same outcome', () => {
    type Outcome = typeof Ok.Type | typeof Failed.Type

    const outcome = modelCall<number, Outcome>(
      'ambiguous',
      0,
      { state: 1, outcome: Ok.make({}) },
      { ok: Ok.make({}), failed: Failed.make({}) }
    ).outcome

    expect(outcome).toEqual(Failed.make({}))
  })

  it.effect('gives each armed fault to one call, in order', () =>
    Effect.gen(function* () {
      const store = fakeStore()
      store.faults.arm('fail', 'ambiguous')

      const outcomes = yield* Effect.forEach([1, 2, 3], value =>
        store.write(value).pipe(
          Effect.as('ok'),
          Effect.catchTag('CallFailed', () => Effect.succeed('failed'))
        )
      )

      expect(outcomes).toEqual(['failed', 'failed', 'ok'])
      expect(store.stored()).toBe(3)
      expect(store.faults.pending()).toEqual([])
    })
  )
})
