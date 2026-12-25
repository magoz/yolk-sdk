import { Context, Data, Effect, Layer, Match, Option, Predicate, Ref } from 'effect'
import * as Schema from 'effect/Schema'
import { AgentError, AgentMessage, HitlRequest, HitlResponse } from '@yolk-sdk/agent/protocol'
import { savedTag } from '../protocol/saved-names.ts'
import { SessionConflictError, SessionNotFoundError } from './error.ts'
import type { SessionLoadError, SessionSaveError } from './error.ts'

export type SessionRevision = number

export class InputAppended extends Schema.TaggedClass<InputAppended>()('InputAppended', {
  message: AgentMessage
}) {}

export class HitlResponseAppended extends Schema.TaggedClass<HitlResponseAppended>()(
  'HitlResponseAppended',
  {
    response: HitlResponse
  }
) {}

export class TurnStarted extends Schema.Opaque<TurnStarted>()(
  Schema.Struct({
    _tag: savedTag('TurnStarted', 'RunStarted'),
    turnId: Schema.String
  }).pipe(Schema.encodeKeys({ turnId: 'runId' }))
) {}

export class TurnCompleted extends Schema.Opaque<TurnCompleted>()(
  Schema.Struct({
    _tag: savedTag('TurnCompleted', 'RunCompleted'),
    turnId: Schema.String,
    messages: Schema.Array(AgentMessage)
  }).pipe(Schema.encodeKeys({ turnId: 'runId' }))
) {}

export class TurnAwaitingInput extends Schema.Opaque<TurnAwaitingInput>()(
  Schema.Struct({
    _tag: savedTag('TurnAwaitingInput', 'RunAwaitingInput'),
    turnId: Schema.String,
    requests: Schema.NonEmptyArray(HitlRequest),
    messages: Schema.Array(AgentMessage)
  }).pipe(Schema.encodeKeys({ turnId: 'runId' }))
) {}

export class TurnFailed extends Schema.Opaque<TurnFailed>()(
  Schema.Struct({
    _tag: savedTag('TurnFailed', 'RunFailed'),
    turnId: Schema.String,
    error: AgentError
  }).pipe(Schema.encodeKeys({ turnId: 'runId' }))
) {}

export class TurnInterrupted extends Schema.Opaque<TurnInterrupted>()(
  Schema.Struct({
    _tag: savedTag('TurnInterrupted', 'RunInterrupted'),
    turnId: Schema.String
  }).pipe(Schema.encodeKeys({ turnId: 'runId' }))
) {}

export const RuntimeSessionEvent = Schema.Union([
  InputAppended,
  HitlResponseAppended,
  TurnStarted,
  TurnCompleted,
  TurnAwaitingInput,
  TurnFailed,
  TurnInterrupted
])

export type RuntimeSessionEvent = typeof RuntimeSessionEvent.Type

export type StoredRuntimeSessionEvent = {
  readonly id: string
  readonly sessionId: string
  readonly revision: SessionRevision
  readonly event: RuntimeSessionEvent
}

export type RuntimeSessionEventLog = {
  readonly sessionId: string
  readonly revision: SessionRevision
  readonly events: ReadonlyArray<StoredRuntimeSessionEvent>
}

export type IncompleteRuntimeTurn = {
  readonly turnId: string
  readonly startedRevision: SessionRevision
}

export type AppendRuntimeSessionEventsInput = {
  readonly sessionId: string
  readonly expectedRevision?: SessionRevision
  readonly events: ReadonlyArray<RuntimeSessionEvent>
}

export type SessionEventStoreApi = {
  readonly load: (
    sessionId: string
  ) => Effect.Effect<RuntimeSessionEventLog, SessionNotFoundError | SessionLoadError>
  readonly append: (
    input: AppendRuntimeSessionEventsInput
  ) => Effect.Effect<RuntimeSessionEventLog, SessionSaveError | SessionConflictError>
}

export class SessionEventStore extends Context.Service<SessionEventStore, SessionEventStoreApi>()(
  '@yolk-sdk/agent/runtime/SessionEventStore'
) {}

export const replayRuntimeSessionEvents = (
  events: ReadonlyArray<StoredRuntimeSessionEvent>
): ReadonlyArray<AgentMessage> =>
  events.flatMap(stored =>
    Match.value(stored.event).pipe(
      Match.tag('InputAppended', appended => [appended.message]),
      Match.tag('TurnCompleted', 'TurnAwaitingInput', terminal => terminal.messages),
      Match.tag('HitlResponseAppended', 'TurnFailed', 'TurnInterrupted', 'TurnStarted', () => []),
      Match.exhaustive
    )
  )

export const replayRuntimeHitlResponses = (
  events: ReadonlyArray<StoredRuntimeSessionEvent>
): ReadonlyArray<HitlResponse> =>
  events.flatMap(stored =>
    Predicate.isTagged(stored.event, 'HitlResponseAppended') ? [stored.event.response] : []
  )

type IncompleteTurnSearch = Data.TaggedEnum<{
  readonly Found: {
    readonly turn: IncompleteRuntimeTurn
  }
  readonly Searching: {
    readonly terminalTurnIds: ReadonlySet<string>
  }
}>

const IncompleteTurnSearch = Data.taggedEnum<IncompleteTurnSearch>()

const terminalTurnId = (event: RuntimeSessionEvent): Option.Option<string> =>
  Match.value(event).pipe(
    Match.tag('TurnCompleted', 'TurnAwaitingInput', 'TurnFailed', 'TurnInterrupted', terminal =>
      Option.some(terminal.turnId)
    ),
    Match.tag('HitlResponseAppended', 'InputAppended', 'TurnStarted', (): Option.Option<string> =>
      Option.none()
    ),
    Match.exhaustive
  )

export const latestIncompleteRuntimeTurn = (
  events: ReadonlyArray<StoredRuntimeSessionEvent>
): Option.Option<IncompleteRuntimeTurn> => {
  const search = events.reduceRight<IncompleteTurnSearch>(
    (state, stored) => {
      if (Predicate.isTagged(state, 'Found')) {
        return state
      }

      const terminal = terminalTurnId(stored.event)

      if (Option.isSome(terminal)) {
        return IncompleteTurnSearch.Searching({
          terminalTurnIds: new Set([...state.terminalTurnIds, terminal.value])
        })
      }

      if (
        Predicate.isTagged(stored.event, 'TurnStarted') &&
        !state.terminalTurnIds.has(stored.event.turnId)
      ) {
        return IncompleteTurnSearch.Found({
          turn: {
            turnId: stored.event.turnId,
            startedRevision: stored.revision
          }
        })
      }

      return state
    },
    IncompleteTurnSearch.Searching({ terminalTurnIds: new Set() })
  )

  return Predicate.isTagged(search, 'Found') ? Option.some(search.turn) : Option.none()
}

const emptyLog = (sessionId: string): RuntimeSessionEventLog => ({
  sessionId,
  revision: 0,
  events: []
})

const makeStoredRuntimeSessionEvents = (
  sessionId: string,
  currentRevision: SessionRevision,
  events: ReadonlyArray<RuntimeSessionEvent>
): ReadonlyArray<StoredRuntimeSessionEvent> =>
  events.map((event, index) => {
    const revision = currentRevision + index + 1

    return {
      id: `${sessionId}:${revision}`,
      sessionId,
      revision,
      event
    }
  })

export const appendRuntimeSessionEventsToLog = (
  current: RuntimeSessionEventLog,
  input: AppendRuntimeSessionEventsInput
): RuntimeSessionEventLog => {
  const stored = makeStoredRuntimeSessionEvents(input.sessionId, current.revision, input.events)
  const last = stored.at(-1)

  return {
    sessionId: input.sessionId,
    revision: last?.revision ?? current.revision,
    events: [...current.events, ...stored]
  }
}

export const makeInMemorySessionEventStoreLayer = (
  initial: ReadonlyArray<RuntimeSessionEventLog> = []
) =>
  Layer.effect(
    SessionEventStore,
    Effect.gen(function* () {
      const logs = yield* Ref.make(new Map(initial.map(log => [log.sessionId, log])))

      return SessionEventStore.of({
        load: sessionId =>
          Effect.gen(function* () {
            const current = yield* Ref.get(logs)

            return yield* Effect.fromNullishOr(current.get(sessionId)).pipe(
              Effect.mapError(() => new SessionNotFoundError({ sessionId }))
            )
          }),
        append: input =>
          Effect.gen(function* () {
            const current = yield* Ref.get(logs)
            const currentLog = current.get(input.sessionId) ?? emptyLog(input.sessionId)

            if (
              input.expectedRevision !== undefined &&
              input.expectedRevision !== currentLog.revision
            ) {
              return yield* Effect.fail(
                new SessionConflictError({
                  sessionId: input.sessionId,
                  message: `Session revision conflict: expected ${input.expectedRevision}, got ${currentLog.revision}`
                })
              )
            }

            const nextLog = appendRuntimeSessionEventsToLog(currentLog, input)
            yield* Ref.set(logs, new Map([...current, [input.sessionId, nextLog]]))

            return nextLog
          })
      })
    })
  )
