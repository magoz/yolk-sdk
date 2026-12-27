import { Clock, Effect, Semaphore } from 'effect'

/**
 * `effect`, whose last success serves for `millis` (`kept`) or is made anew for all who ask later
 * (`now`), one at a time. Unlike `Effect.cachedWithTTL` it keeps no failure: the next one to ask
 * tries again.
 */
export const keeping = <A, E>(effect: Effect.Effect<A, E>, millis: number) => {
  const oneAtATime = Semaphore.makeUnsafe(1).withPermits(1)
  let last: { readonly value: A; readonly at: number } | undefined

  const make = Effect.gen(function* () {
    const at = yield* Clock.currentTimeMillis
    const value = yield* effect
    last = { value, at }

    return value
  })

  return {
    now: oneAtATime(make),
    kept: oneAtATime(
      Effect.gen(function* () {
        const at = yield* Clock.currentTimeMillis

        return last !== undefined && at - last.at < millis ? last.value : yield* make
      })
    )
  }
}
