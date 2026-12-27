import { expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { fingerprintOf, versionOf } from '../../src/telegram-account/mtcute/digest.ts'

// Worked out apart from this code: messages waiting for the owner keep these, so another way to
// make them would refuse every one as changed.
it.effect('names a message as it always did', () =>
  Effect.gen(function* () {
    const own = '[7,5,9,"2026-01-01T00:00:00Z","hi",null,null,[]]'

    expect(yield* versionOf(own)).toBe('fb46d7c0863d')
    expect(yield* fingerprintOf('["Hi there",null,null]')).toBe(
      '8a6b0af4708a1d0b1ee726f8c249d2a86ed4634dde8d81a2cc54c7e4f442d1d8'
    )
  })
)
