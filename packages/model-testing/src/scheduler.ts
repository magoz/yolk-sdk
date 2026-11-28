import type { Scheduler } from 'effect'

/** A small seeded random number source (mulberry32): the same seed gives the same sequence. */
const seededRandom = (seed: number) => {
  let state = seed >>> 0

  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed

    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296
  }
}

type Task = { readonly run: () => void; readonly priority: number }

/**
 * An Effect scheduler that interleaves fibers in an order chosen by `seed`: a fiber yields at
 * random points, and every fiber's queued work runs from one shared queue in a random order
 * (lowest priority first, as the runtime requires; equal priorities in random order, where the
 * default scheduler keeps them first in, first out). Like the default scheduler, each turn of the
 * event loop runs only the work queued before it, so timers and I/O still run between turns.
 * Provide it as `Effect.provideService(Scheduler.Scheduler, seededScheduler(seed))`.
 */
export const seededScheduler = (seed: number): Scheduler.Scheduler => {
  const random = seededRandom(seed)
  let tasks: Array<Task> = []
  let pending = false

  /** Runs the tasks queued so far, in a random order within each priority. */
  const runBatch = () => {
    pending = false

    const batch = tasks
    tasks = []

    while (batch.length > 0) {
      const lowest = Math.min(...batch.map(task => task.priority))
      const ready = batch.flatMap((task, index) => (task.priority === lowest ? [index] : []))
      const index = ready[Math.floor(random() * ready.length)] ?? 0

      batch.splice(index, 1)[0]?.run()
    }
  }

  const dispatcher: Scheduler.SchedulerDispatcher = {
    scheduleTask: (run, priority) => {
      tasks.push({ run, priority })

      if (pending) return
      pending = true
      setImmediate(runBatch)
    },
    // An explicit flush drains everything, the work it starts included.
    flush: () => {
      while (tasks.length > 0) runBatch()
    }
  }

  return {
    executionMode: 'async',
    shouldYield: () => random() < 0.5,
    // One dispatcher for every fiber, so work from different fibers shares one queue.
    makeDispatcher: () => dispatcher
  }
}
