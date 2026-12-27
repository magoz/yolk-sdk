import { describe, expect } from '@effect/vitest'
import { it } from '@effect/vitest'
import { Effect, Fiber } from 'effect'
import { TestClock } from 'effect/testing'
import { keeping } from '../../src/telegram-account/mtcute/kept.ts'

describe('a kept answer', () => {
  it.effect('serves all who ask within its time, and keeps no failure', () =>
    Effect.gen(function* () {
      let asked = 0

      const { kept: answer, now } = keeping(
        Effect.suspend(() => {
          asked += 1

          return asked === 1 ? Effect.fail('busy') : Effect.sleep('1 second').pipe(Effect.as(asked))
        }),
        60_000
      )

      expect(yield* Effect.flip(answer)).toBe('busy')

      const together = yield* Effect.forkChild(
        Effect.all([answer, answer, answer], { concurrency: 'unbounded' })
      )

      yield* TestClock.adjust('1 second')
      expect(yield* Fiber.join(together)).toEqual([2, 2, 2])

      yield* TestClock.adjust('58 seconds')
      expect(yield* answer).toBe(2)

      yield* TestClock.adjust('1 second')
      const again = yield* Effect.forkChild(answer)
      yield* TestClock.adjust('1 second')
      expect(yield* Fiber.join(again)).toBe(3)

      const anew = yield* Effect.forkChild(now)
      yield* TestClock.adjust('1 second')
      expect(yield* Fiber.join(anew)).toBe(4)
      expect(yield* answer).toBe(4)
    })
  )
})
