import { Effect, Match, Schema } from 'effect'
import { oneOf, type DriverFactory, type Model } from '../src/model.ts'

/**
 * A toy outbox whose code decides each message's fate: `Send` delivers it now or queues it, and
 * `Flush` delivers what was queued. The two outcomes of `Send` leave different states, so tests of
 * `oneOf` can tell which one the runner followed.
 */

export const Send = Schema.TaggedStruct('Send', {})

export const Flush = Schema.TaggedStruct('Flush', {})

export const QueueCommand = Schema.Union([Send, Flush])

export type QueueCommand = typeof QueueCommand.Type

export const Delivered = Schema.TaggedStruct('Delivered', {})

export const Queued = Schema.TaggedStruct('Queued', {})

export const Flushed = Schema.TaggedStruct('Flushed', { count: Schema.Number })

export type QueueResponse = typeof Delivered.Type | typeof Queued.Type | typeof Flushed.Type

export type Outbox = { readonly delivered: number; readonly queued: number }

export const outbox: Model<Outbox, QueueCommand, QueueResponse, Outbox> = {
  initial: { delivered: 0, queued: 0 },
  step: (state, command) =>
    Match.valueTags(command, {
      Send: () =>
        oneOf<Outbox, QueueResponse>(
          { state: { ...state, delivered: state.delivered + 1 }, response: Delivered.make({}) },
          { state: { ...state, queued: state.queued + 1 }, response: Queued.make({}) }
        ),
      Flush: () => ({
        state: { delivered: state.delivered + state.queued, queued: 0 },
        response: Flushed.make({ count: state.queued })
      })
    }),
  observe: state => state
}

/**
 * Fates the code gives messages, in turn. Bugs: `wrongCount` makes a flush report one too many;
 * `lostDelivery` answers `Delivered` without counting the message; `flushOnSend` answers a send
 * as if it were a flush, a response neither outcome of `Send` allows.
 */
export const outboxDriver = (
  fates: ReadonlyArray<'deliver' | 'queue'>,
  bugs: {
    readonly wrongCount?: boolean
    readonly lostDelivery?: boolean
    readonly flushOnSend?: boolean
  } = {}
): DriverFactory<QueueCommand, QueueResponse, Outbox, never, never> =>
  Effect.sync(() => {
    let sent = 0
    let state: Outbox = { delivered: 0, queued: 0 }

    return {
      read: Effect.sync(() => state),
      send: command =>
        Match.valueTags(command, {
          Send: () =>
            Effect.sync((): QueueResponse => {
              const fate = fates[sent % fates.length] ?? 'deliver'
              sent += 1

              if (bugs.flushOnSend === true) return Flushed.make({ count: 0 })

              if (fate === 'deliver') {
                if (bugs.lostDelivery !== true) state = { ...state, delivered: state.delivered + 1 }

                return Delivered.make({})
              }

              state = { ...state, queued: state.queued + 1 }

              return Queued.make({})
            }),
          Flush: () =>
            Effect.sync((): QueueResponse => {
              const count = state.queued
              state = { delivered: state.delivered + count, queued: 0 }

              return Flushed.make({ count: bugs.wrongCount === true ? count + 1 : count })
            })
        })
    }
  })
