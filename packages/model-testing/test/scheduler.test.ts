import { describe, expect, it } from '@effect/vitest'
import { Effect, Scheduler } from 'effect'
import { seededScheduler } from '../src/scheduler.ts'

/** The order a seed runs ten tasks queued by different fibers, priority 0. */
const runOrder = (seed: number) => {
  const scheduler = seededScheduler(seed)
  const order: Array<number> = []

  for (let task = 0; task < 10; task++)
    scheduler.makeDispatcher().scheduleTask(() => order.push(task), 0)

  scheduler.makeDispatcher().flush()

  return order
}

describe('seededScheduler', () => {
  it('shares one queue between fibers and runs it in an order the seed decides', () => {
    const scheduler = seededScheduler(1)

    expect(scheduler.makeDispatcher()).toBe(scheduler.makeDispatcher())
    expect(runOrder(1)).toEqual(runOrder(1))
    expect(runOrder(1)).not.toEqual(runOrder(2))
    expect([...runOrder(1)].sort((left, right) => left - right)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9
    ])
  })

  // A fiber that keeps yielding while it waits for something outside Effect must not starve the
  // event loop: each turn runs only the work queued before it, so the timer gets its turn.
  it.live('lets timers run while a fiber keeps yielding', () =>
    Effect.gen(function* () {
      let ready = false
      setTimeout(() => {
        ready = true
      }, 5)

      const poll = Effect.gen(function* () {
        let yields = 0

        while (!ready && yields < 100_000) {
          yields += 1
          yield* Effect.yieldNow
        }
      })

      yield* poll.pipe(Effect.provideService(Scheduler.Scheduler, seededScheduler(1)))

      expect(ready).toBe(true)
    })
  )

  it('runs lower priorities first', () => {
    const dispatcher = seededScheduler(3).makeDispatcher()
    const order: Array<string> = []

    dispatcher.scheduleTask(() => order.push('late'), 1)
    dispatcher.scheduleTask(() => order.push('early'), 0)
    dispatcher.flush()

    expect(order).toEqual(['early', 'late'])
  })
})
