import { readFileSync } from 'node:fs'
import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import * as Schema from 'effect/Schema'
import {
  AgentEvent,
  ToolApprovalResponse,
  ToolResult,
  UserMessage,
  makeSubagentTurnId
} from '@yolk-sdk/agent/protocol'
import {
  AgentChatEventProjectionStateSchema,
  AgentChatSessionEvent,
  AgentChatStateSchema,
  initialAgentChatState,
  makeAgentChatEventProjectionState,
  reduceAgentChatState,
  stepAgentChatProjectionAll,
  type AgentChatState
} from '@yolk-sdk/agent/chat'
import { RuntimeSessionEvent } from '@yolk-sdk/agent/runtime'
import {
  makeSubagentAcceptedToolResult,
  makeSubagentToolResult,
  subagentResultFromEvents
} from '@yolk-sdk/agent/tools'
import { AgentChatAction } from '../../src/chat/chat-actions.ts'
import { isLoopName, readSavedNames, SavedNames } from './read-saved-names.ts'

// `recorded/current/` is what this code saves and sends (ADR 0028). A failure here means stored
// sessions, open tabs or running workflows would stop being readable: change a line only in a
// release that says so and converts what hosts stored. Append when a new event or saved name is
// added.
//
// - `agent-events.ndjson`: every event twice, with its required fields only (what older versions
//   wrote: events have only ever gained optional fields) and with every field.
// - `turn-paused.ndjson`, `turn-resumed.ndjson`: one faux turn paused by an approval, then resumed,
//   as `writeDurableAgentEvent` wrote it. `chat-*.json`: the chat state after each, then after a
//   regenerate, an edit and a delete.
// - `chat-projection-paused.json`: the projection a host keeps without the chat reducer.
// - `subagent-results.ndjson`: a finished and an accepted subagent's tool result, whose
//   `structuredContent` has no Schema.
// - `names.json`: every saved object and value using the loop's words (turn, run, step, round).
//
// `recorded/canary-196/` is what canary.196 and canary.197 saved, and `recorded/converted/` what
// the conversion makes of it where new code writes something else (convert-saved-names.test.ts).

const read = (file: string) =>
  readFileSync(new URL(`recorded/current/${file}`, import.meta.url), 'utf8')

const lines = (file: string) => read(file).trimEnd().split('\n')

const decodeJsonObject = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))
)

const readBack = (schema: Schema.Codec<unknown, string>) => (line: string) =>
  Schema.decodeEffect(schema)(line).pipe(Effect.flatMap(Schema.encodeEffect(schema)))

const AgentEventJson = Schema.fromJsonString(AgentEvent)

const ChatStateJson = Schema.fromJsonString(Schema.toCodecJson(AgentChatStateSchema))

const ProjectionJson = Schema.fromJsonString(
  Schema.toCodecJson(AgentChatEventProjectionStateSchema)
)

/** A saved chat state's JSON. `seenEventIds` is a set: its order says nothing. */
const chatJson = (json: string) =>
  decodeJsonObject(json).pipe(
    Effect.map(state => ({
      ...state,
      seenEventIds: Array.isArray(state['seenEventIds'])
        ? [...state['seenEventIds']].sort((a, b) => (String(a) < String(b) ? -1 : 1))
        : []
    }))
  )

const expectSavedAs = (state: AgentChatState, file: string) =>
  Effect.gen(function* () {
    const json = yield* Schema.encodeEffect(ChatStateJson)(state)

    expect(yield* chatJson(json)).toEqual(yield* chatJson(read(file)))
  })

const recordedEvents = (file: string) =>
  Effect.forEach(lines(file), line => Schema.decodeEffect(AgentEventJson)(line))

const applyRecorded = (state: AgentChatState, file: string) =>
  recordedEvents(file).pipe(
    Effect.map(events =>
      events.reduce<AgentChatState>(
        (current, event) => reduceAgentChatState(current, AgentChatAction.Event({ event })),
        state
      )
    )
  )

const user = UserMessage.make({
  content: 'Weather in Oslo?',
  createdAtMs: 1_781_260_200_000,
  author: { displayName: 'Anna' }
})

const approval = ToolApprovalResponse.make({
  requestId: 'approval:call_1',
  toolCallId: 'call_1',
  decision: 'approved',
  source: 'user'
})

const firstMessageId = (state: AgentChatState) => state.chatMessages[0]?.id ?? ''

const lastMessageId = (state: AgentChatState) => state.chatMessages.at(-1)?.id ?? ''

describe('saved names', () => {
  it.effect('reads and writes back every recorded event byte for byte', () =>
    Effect.gen(function* () {
      const recorded = lines('agent-events.ndjson')

      expect(yield* Effect.forEach(recorded, readBack(AgentEventJson))).toEqual(recorded)
    })
  )

  // The sequencer adds its ids after the event's own fields, so only the key order differs.
  it.effect.each(['turn-paused.ndjson', 'turn-resumed.ndjson'])(
    'reads and writes back the recorded turn %s',
    file =>
      Effect.gen(function* () {
        const written = yield* Effect.forEach(lines(file), readBack(AgentEventJson))

        expect(yield* Effect.forEach(written, line => decodeJsonObject(line))).toEqual(
          yield* Effect.forEach(lines(file), line => decodeJsonObject(line))
        )
      })
  )

  it.effect('has a recorded event of every kind', () =>
    Effect.gen(function* () {
      const kinds = (file: string) =>
        Effect.forEach(lines(file), line => decodeJsonObject(line)).pipe(
          Effect.map(events => new Set(events.map(event => event['_tag'])).size)
        )

      expect(yield* kinds('agent-events.ndjson')).toBe(AgentEvent.members.length)
      expect(yield* kinds('runtime-session-events.ndjson')).toBe(RuntimeSessionEvent.members.length)
      expect(yield* kinds('chat-session-events.ndjson')).toBe(AgentChatSessionEvent.members.length)
    })
  )

  it.effect('reads and writes back the recorded session events byte for byte', () =>
    Effect.gen(function* () {
      const runtime = lines('runtime-session-events.ndjson')
      const chat = lines('chat-session-events.ndjson')

      expect(
        yield* Effect.forEach(runtime, readBack(Schema.fromJsonString(RuntimeSessionEvent)))
      ).toEqual(runtime)
      expect(
        yield* Effect.forEach(chat, readBack(Schema.fromJsonString(AgentChatSessionEvent)))
      ).toEqual(chat)
    })
  )

  it.effect('folds the recorded turn into the recorded chat projection', () =>
    Effect.gen(function* () {
      const { chatMessages } = reduceAgentChatState(
        initialAgentChatState,
        AgentChatAction.Submit({ message: user })
      )

      const { projection } = stepAgentChatProjectionAll(
        makeAgentChatEventProjectionState(chatMessages),
        yield* recordedEvents('turn-paused.ndjson')
      )

      const json = yield* Schema.encodeEffect(ProjectionJson)(projection)
      const recorded = read('chat-projection-paused.json')

      expect(yield* chatJson(json)).toEqual(yield* chatJson(recorded))
      expect(yield* chatJson(yield* readBack(ProjectionJson)(recorded))).toEqual(
        yield* chatJson(recorded)
      )
    })
  )

  it.effect('folds the recorded turn into the recorded chat states', () =>
    Effect.gen(function* () {
      const paused = yield* applyRecorded(
        reduceAgentChatState(initialAgentChatState, AgentChatAction.Submit({ message: user })),
        'turn-paused.ndjson'
      )

      yield* expectSavedAs(paused, 'chat-paused.json')

      const resumed = yield* applyRecorded(
        reduceAgentChatState(paused, AgentChatAction.SubmitHitlResponse({ response: approval })),
        'turn-resumed.ndjson'
      )

      yield* expectSavedAs(resumed, 'chat-resumed.json')

      const regenerated = reduceAgentChatState(
        resumed,
        AgentChatAction.RegenerateFrom({ messageId: lastMessageId(resumed) })
      )

      const edited = reduceAgentChatState(
        regenerated,
        AgentChatAction.EditUserMessage({
          messageId: firstMessageId(regenerated),
          content: 'Weather in Bergen?'
        })
      )

      const deleted = reduceAgentChatState(
        edited,
        AgentChatAction.DeleteRound({ messageId: firstMessageId(edited) })
      )

      yield* expectSavedAs(deleted, 'chat-edited.json')
    })
  )

  it.effect.each(['chat-paused.json', 'chat-resumed.json', 'chat-edited.json'])(
    'reads and writes back the recorded chat state %s',
    file =>
      Effect.gen(function* () {
        yield* expectSavedAs(yield* Schema.decodeEffect(ChatStateJson)(read(file)), file)
      })
  )

  it.effect('continues the chat state saved mid-turn', () =>
    Effect.gen(function* () {
      const saved = yield* Schema.decodeEffect(ChatStateJson)(read('chat-paused.json'))

      const resumed = yield* applyRecorded(
        reduceAgentChatState(saved, AgentChatAction.SubmitHitlResponse({ response: approval })),
        'turn-resumed.ndjson'
      )

      yield* expectSavedAs(resumed, 'chat-resumed.json')
    })
  )

  it.effect('writes the recorded subagent results', () =>
    Effect.gen(function* () {
      const finished = subagentResultFromEvents(yield* recordedEvents('turn-resumed.ndjson'))

      const results = [
        makeSubagentToolResult({
          ...finished,
          callId: 'call_1',
          subagentTurnId: makeSubagentTurnId('call_1'),
          subagentType: 'research',
          description: 'Weather',
          output: finished.text,
          startedAtMs: 1,
          endedAtMs: 26,
          model: 'faux'
        }),
        makeSubagentAcceptedToolResult({
          callId: 'call_1',
          workflowRunId: 'workflow-run-1',
          parentTurnId: 'run:1'
        })
      ]

      expect(
        yield* Effect.forEach(results, result =>
          Schema.encodeEffect(Schema.fromJsonString(ToolResult))(result)
        )
      ).toEqual(lines('subagent-results.ndjson'))
    })
  )

  it.effect(
    'still saves every recorded name, and no other name of the loop',
    () =>
      Effect.gen(function* () {
        const recorded = yield* Schema.decodeEffect(Schema.fromJsonString(SavedNames))(
          read('names.json')
        )

        const current = yield* readSavedNames
        const values = new Set(current.values)

        const recordedNames = new Set(recorded.objects.flatMap(({ names }) => names))

        const missing = recorded.objects.filter(
          saved =>
            !current.objects.some(
              candidate =>
                candidate.tag === saved.tag &&
                saved.names.every(name => candidate.names.includes(name))
            )
        )

        expect(recorded.objects.length).toBeGreaterThan(0)
        expect(missing).toEqual([])
        expect(recorded.values.filter(value => !values.has(value))).toEqual([])

        // A new name needs a recorded line; a name renamed in code must not reach saved data.
        expect(
          current.objects
            .flatMap(({ names }) => names)
            .filter(name => isLoopName(name) && !recordedNames.has(name))
        ).toEqual([])
        expect(
          current.values.filter(value => isLoopName(value) && !recorded.values.includes(value))
        ).toEqual([])
      }),
    60_000
  )
})
