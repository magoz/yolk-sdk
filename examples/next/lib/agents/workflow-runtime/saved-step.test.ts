import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { decodeSavedStep } from './saved-step'

describe('decodeSavedStep', () => {
  it.effect('reads the step of a saved loop state', () =>
    Effect.gen(function* () {
      expect(yield* decodeSavedStep(0)).toBe(0)
      expect(yield* decodeSavedStep(3)).toBe(3)
    })
  )

  it.effect('refuses the state canary.196 saved, which has no `step`', () =>
    Effect.gen(function* () {
      const saved = JSON.parse(
        '{"request":"request","createdMessages":[],"turn":1,"eventSequence":0}'
      )

      const error = yield* decodeSavedStep(saved.step).pipe(Effect.flip)

      expect(error._tag).toBe('AgentWorkflowStepError')
      expect(error.message).toContain('Start the run again')
    })
  )

  it.effect.each([null, Number.NaN, '1', -1, 1.5])('refuses %s', step =>
    Effect.gen(function* () {
      expect((yield* decodeSavedStep(step).pipe(Effect.flip))._tag).toBe('AgentWorkflowStepError')
    })
  )
})
