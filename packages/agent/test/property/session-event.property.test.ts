import { Arbitrary, Effect, Match, Option, Predicate, Result, Schema } from 'effect'
import { describe, expect, it } from '@effect/vitest'
import {
  AgentError,
  type AgentMessage,
  AssistantAgentMessage,
  AssistantTextPart,
  HostToolCallPart,
  ToolApprovalRequest,
  ToolApprovalResponse,
  ToolCall,
  ToolResultMessage,
  ToolApprovalPolicy,
  UserMessage
} from '@yolk-sdk/agent/protocol'
import {
  appendRuntimeSessionEventsToLog,
  HitlResponseAppended,
  InputAppended,
  latestIncompleteRuntimeTurn,
  makeInMemorySessionEventStoreLayer,
  replayRuntimeHitlResponses,
  replayRuntimeSessionEvents,
  TurnAwaitingInput,
  TurnCompleted,
  TurnFailed,
  TurnInterrupted,
  TurnStarted,
  SessionEventStore,
  type RuntimeSessionEvent,
  type RuntimeSessionEventLog
} from '../../src/runtime'
import { buildAgentChatMessages } from '../../src/chat/chat-messages.ts'
import { chatInvariants } from '../chat-invariants.ts'
import { propertyOptions } from './property-options'

const turnId = Schema.Literals(['run_1', 'run_2', 'run_3'])

const sessionCommand = Schema.Struct({
  kind: Schema.Literals(['input', 'hitl', 'start', 'complete', 'await', 'fail', 'interrupt']),
  turnId
})

const sessionCommandsArbitrary = Arbitrary.schema(Schema.Array(sessionCommand))

const revisionCase = Schema.Struct({
  initialEvents: Schema.Array(sessionCommand),
  staleRevision: Schema.Number
})

const revisionCaseArbitrary = Arbitrary.schema(revisionCase)

const appendCommand = Schema.Struct({
  expectation: Schema.Literals(['current', 'stale', 'none']),
  event: sessionCommand
})

const appendCommandsArbitrary = Arbitrary.schema(Schema.Array(appendCommand))

const emptyLog = (): RuntimeSessionEventLog => ({
  sessionId: 'session_1',
  revision: 0,
  events: []
})

const userMessage = (index: number) => UserMessage.make({ content: `user_${index}` })

/**
 * What a finished or paused turn stores: an answer with a tool call and the call's result, as the
 * loop's terminal messages carry them. Call ids alternate, so later turns reuse earlier turns' ids.
 */
const turnMessages = (index: number): ReadonlyArray<AgentMessage> => {
  const call = ToolCall.make({ id: `call_${index % 2}`, name: 'search', params: { index } })

  return [
    AssistantAgentMessage.make({
      parts: [
        AssistantTextPart.make({ content: `assistant_${index}` }),
        HostToolCallPart.make({ call })
      ]
    }),
    ToolResultMessage.make({ toolCallId: call.id, content: `result_${index}` })
  ]
}

const toolCall = ToolCall.make({ id: 'call_1', name: 'weather', params: { city: 'Paris' } })

const approvalRequest = ToolApprovalRequest.make({
  requestId: 'approval:call_1',
  toolCallId: 'call_1',
  call: toolCall,
  policy: ToolApprovalPolicy.make({ mode: 'manual' })
})

const approvalResponse = ToolApprovalResponse.make({
  requestId: approvalRequest.requestId,
  toolCallId: approvalRequest.toolCallId,
  decision: 'approved',
  source: 'user'
})

const eventForCommand = (
  command: typeof sessionCommand.Type,
  index: number
): RuntimeSessionEvent => {
  switch (command.kind) {
    case 'input':
      return InputAppended.make({ message: userMessage(index) })
    case 'hitl':
      return HitlResponseAppended.make({ response: approvalResponse })
    case 'start':
      return TurnStarted.make({ turnId: command.turnId })
    case 'complete':
      return TurnCompleted.make({ turnId: command.turnId, messages: turnMessages(index) })
    case 'await':
      return TurnAwaitingInput.make({
        turnId: command.turnId,
        requests: [approvalRequest],
        messages: turnMessages(index)
      })
    case 'fail':
      return TurnFailed.make({
        turnId: command.turnId,
        error: AgentError.make({ code: 'provider_error', message: 'failed', retryable: true })
      })
    case 'interrupt':
      return TurnInterrupted.make({ turnId: command.turnId })
  }
}

const eventsForCommands = (commands: ReadonlyArray<typeof sessionCommand.Type>) =>
  commands.map((command, index) => eventForCommand(command, index))

const expectedReplayMessages = (
  commands: ReadonlyArray<typeof sessionCommand.Type>
): ReadonlyArray<AgentMessage> =>
  commands.reduce<Array<AgentMessage>>((messages, command, index) => {
    switch (command.kind) {
      case 'input':
        return [...messages, userMessage(index)]
      case 'complete':
      case 'await':
        return [...messages, ...turnMessages(index)]
      case 'hitl':
      case 'start':
      case 'fail':
      case 'interrupt':
        return messages
    }
  }, [])

const expectedHitlResponses = (commands: ReadonlyArray<typeof sessionCommand.Type>) =>
  commands.flatMap(command => (command.kind === 'hitl' ? [approvalResponse] : []))

const terminalKinds = new Set(['complete', 'await', 'fail', 'interrupt'])

const expectedLatestIncompleteTurn = (commands: ReadonlyArray<typeof sessionCommand.Type>) => {
  const active = new Map<string, number>()

  for (const [index, command] of commands.entries()) {
    const revision = index + 1

    if (command.kind === 'start') {
      active.set(command.turnId, revision)
    } else if (terminalKinds.has(command.kind)) {
      active.delete(command.turnId)
    }
  }

  const latest = Array.from(active.entries()).sort((left, right) => right[1] - left[1])[0]

  return latest === undefined
    ? Option.none()
    : Option.some({ turnId: latest[0], startedRevision: latest[1] })
}

describe('session event property tests', () => {
  it.prop(
    'appended session logs keep revision, replay, and HITL response invariants',
    [sessionCommandsArbitrary],
    ([commands]) => {
      const log = appendRuntimeSessionEventsToLog(emptyLog(), {
        sessionId: 'session_1',
        events: eventsForCommands(commands)
      })

      expect(log.revision).toBe(commands.length)
      expect(log.events.map(event => event.revision)).toEqual(commands.map((_, index) => index + 1))
      expect(log.events.map(event => event.id)).toEqual(
        commands.map((_, index) => `session_1:${index + 1}`)
      )
      expect(log.events.every(event => event.sessionId === 'session_1')).toBe(true)
      expect(replayRuntimeSessionEvents(log.events)).toEqual(expectedReplayMessages(commands))
      expect(replayRuntimeHitlResponses(log.events)).toEqual(expectedHitlResponses(commands))
      expect(latestIncompleteRuntimeTurn(log.events)).toEqual(
        expectedLatestIncompleteTurn(commands)
      )

      // A host hydrating its chat from the log after any event: every stored call shows its own
      // result (ids reused across turns), no result is left on its own, and nothing streams.
      for (const end of log.events.keys()) {
        const messages = replayRuntimeSessionEvents(log.events.slice(0, end + 1))

        const chatMessages = buildAgentChatMessages({
          messages,
          userDraft: '',
          assistantDraft: '',
          reasoningDraft: '',
          toolRuns: [],
          error: null
        })

        chatInvariants({ chatMessages }, { settled: true })

        // Every stored call has its result stored after it, so each shows completed.
        const calls = chatMessages.flatMap(message =>
          message.parts.flatMap(part => (Predicate.isTagged(part, 'ToolCall') ? [part] : []))
        )

        expect(calls.every(part => Predicate.isTagged(part.state, 'Completed'))).toBe(true)
        expect(calls.length).toBe(messages.filter(m => Predicate.isTagged(m, 'ToolResult')).length)
      }
    },
    propertyOptions
  )

  it.effect.prop(
    'in-memory store rejects stale revisions without mutation',
    [revisionCaseArbitrary],
    ([input]) =>
      Effect.gen(function* () {
        const store = yield* SessionEventStore

        const initialLog = yield* store.append({
          sessionId: 'session_1',
          expectedRevision: 0,
          events: eventsForCommands(input.initialEvents)
        })

        const staleRevision = initialLog.revision + Math.abs(input.staleRevision) + 1

        const result = yield* store
          .append({
            sessionId: 'session_1',
            expectedRevision: staleRevision,
            events: [InputAppended.make({ message: UserMessage.make({ content: 'rejected' }) })]
          })
          .pipe(Effect.result)

        const after = yield* store.load('session_1')

        expect(Result.isFailure(result)).toBe(true)

        if (Result.isFailure(result)) {
          expect(Predicate.isTagged(result.failure, 'SessionConflictError')).toBe(true)

          if (Predicate.isTagged(result.failure, 'SessionConflictError')) {
            expect(result.failure.sessionId).toBe('session_1')
          }
        }

        expect(after).toEqual(initialLog)
      }).pipe(Effect.provide(makeInMemorySessionEventStoreLayer())),
    propertyOptions
  )

  it.effect.prop(
    'generated append sequences preserve revision and conflict invariants',
    [appendCommandsArbitrary],
    ([commands]) =>
      Effect.gen(function* () {
        const store = yield* SessionEventStore
        let expectedLog = emptyLog()

        for (const [index, command] of commands.entries()) {
          const expectedRevision = Match.value(command.expectation).pipe(
            Match.when('none', () => undefined),
            Match.when('current', () => expectedLog.revision),
            Match.when('stale', () => expectedLog.revision + 1),
            Match.exhaustive
          )

          const events = [eventForCommand(command.event, index)]

          const appendInput = {
            sessionId: 'session_1',
            events
          }

          const result = yield* store
            .append(
              expectedRevision === undefined ? appendInput : { ...appendInput, expectedRevision }
            )
            .pipe(Effect.result)

          if (command.expectation === 'stale') {
            expect(Result.isFailure(result)).toBe(true)

            if (Result.isFailure(result)) {
              expect(Predicate.isTagged(result.failure, 'SessionConflictError')).toBe(true)

              if (Predicate.isTagged(result.failure, 'SessionConflictError')) {
                expect(result.failure.sessionId).toBe('session_1')
              }
            }
          } else {
            expectedLog = appendRuntimeSessionEventsToLog(expectedLog, {
              sessionId: 'session_1',
              events
            })
            expect(result._tag).toBe('Success')
          }

          const actual = yield* store.load('session_1')
          expect(actual).toEqual(expectedLog)
          expect(actual.revision).toBe(actual.events.length)
        }
      }).pipe(Effect.provide(makeInMemorySessionEventStoreLayer([emptyLog()]))),
    propertyOptions
  )
})
