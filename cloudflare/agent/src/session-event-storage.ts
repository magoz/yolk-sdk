import { Effect, Layer, Option, Schema } from 'effect'
import {
  appendRuntimeSessionEventsToLog,
  latestIncompleteRuntimeTurn,
  TurnInterrupted,
  RuntimeSessionEvent,
  SessionConflictError,
  SessionEventStore,
  SessionLoadError,
  SessionNotFoundError,
  SessionSaveError,
  type RuntimeSessionEventLog
} from '@yolk-sdk/agent/runtime'

export const runtimeEventsStorageKey = 'runtime-events'

export type RuntimeEventLogStorage = {
  readonly get: () => Effect.Effect<RuntimeSessionEventLog | undefined, SessionLoadError>
  readonly put: (log: RuntimeSessionEventLog) => Effect.Effect<void, SessionSaveError>
}

const SavedRuntimeEventLog = Schema.Struct({
  sessionId: Schema.String,
  revision: Schema.Number,
  events: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      sessionId: Schema.String,
      revision: Schema.Number,
      event: RuntimeSessionEvent
    })
  )
})

/**
 * The log as Durable Object storage holds it: its encoded form, plain objects under the saved names
 * (ADR 0026).
 */
export const makeRuntimeEventLogStorage = (
  sessionId: string,
  storage: {
    readonly get: () => Effect.Effect<unknown>
    readonly put: (saved: typeof SavedRuntimeEventLog.Encoded) => Effect.Effect<void>
  }
): RuntimeEventLogStorage => ({
  get: () =>
    storage
      .get()
      .pipe(
        Effect.flatMap(saved =>
          saved === undefined
            ? Effect.undefined
            : Schema.decodeUnknownEffect(SavedRuntimeEventLog)(saved).pipe(
                Effect.mapError(
                  error => new SessionLoadError({ sessionId, message: error.message })
                )
              )
        )
      ),
  put: log =>
    Schema.encodeEffect(SavedRuntimeEventLog)(log).pipe(
      Effect.mapError(error => new SessionSaveError({ sessionId, message: error.message })),
      Effect.flatMap(storage.put)
    )
})

export const emptyRuntimeEventLog = (sessionId: string): RuntimeSessionEventLog => ({
  sessionId,
  revision: 0,
  events: []
})

export const loadRuntimeEventLogOrEmpty = (sessionId: string, storage: RuntimeEventLogStorage) =>
  storage
    .get()
    .pipe(
      Effect.map(log =>
        Option.getOrElse(Option.fromNullishOr(log), () => emptyRuntimeEventLog(sessionId))
      )
    )

export const makeDurableObjectSessionEventStoreLayer = (
  sessionId: string,
  storage: RuntimeEventLogStorage
) =>
  Layer.succeed(
    SessionEventStore,
    SessionEventStore.of({
      load: () =>
        storage.get().pipe(
          Effect.flatMap(log =>
            Option.match(Option.fromNullishOr(log), {
              onNone: () => Effect.fail(new SessionNotFoundError({ sessionId })),
              onSome: Effect.succeed
            })
          )
        ),
      append: input =>
        Effect.gen(function* () {
          const current = yield* loadRuntimeEventLogOrEmpty(sessionId, storage).pipe(
            Effect.mapError(({ message }) => new SessionSaveError({ sessionId, message }))
          )

          if (input.expectedRevision !== undefined && input.expectedRevision !== current.revision) {
            return yield* Effect.fail(
              new SessionConflictError({
                sessionId,
                message: `Session revision conflict: expected ${input.expectedRevision}, got ${current.revision}`
              })
            )
          }

          const next = appendRuntimeSessionEventsToLog(current, input)
          yield* storage.put(next)

          return next
        })
    })
  )

export const interruptLatestIncompleteTurn = (sessionId: string, storage: RuntimeEventLogStorage) =>
  storage.get().pipe(
    Effect.flatMap(log =>
      Option.match(Option.fromNullishOr(log), {
        onNone: () => Effect.void,
        onSome: current =>
          Option.match(latestIncompleteRuntimeTurn(current.events), {
            onNone: () => Effect.void,
            onSome: activeTurn =>
              storage.put(
                appendRuntimeSessionEventsToLog(current, {
                  sessionId,
                  expectedRevision: current.revision,
                  events: [TurnInterrupted.make({ turnId: activeTurn.turnId })]
                })
              )
          })
      })
    )
  )
