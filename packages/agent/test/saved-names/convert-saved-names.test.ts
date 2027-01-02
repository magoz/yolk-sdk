import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from '@effect/vitest'
import { Effect, Result } from 'effect'
import * as Schema from 'effect/Schema'
import { AgentEvent, ToolApprovalResponse, ToolResult } from '@yolk-sdk/agent/protocol'
import {
  AgentChatEventProjectionStateSchema,
  AgentChatSessionEvent,
  AgentChatStateSchema,
  reduceAgentChatState
} from '@yolk-sdk/agent/chat'
import { RuntimeSessionEvent } from '@yolk-sdk/agent/runtime'
import {
  convertSavedAgentEvent,
  convertSavedAgentMessage,
  convertSavedAgentStatus,
  convertSavedChatMessage,
  convertSavedChatProjection,
  convertSavedChatSessionEvent,
  convertSavedChatState,
  convertSavedRuntimeSessionEvent,
  convertSavedSubagentStatusEntry,
  convertSavedToolResult,
  type SavedNamesConversionError
} from '@yolk-sdk/agent/convert-saved-names'
import { AgentChatAction } from '../../src/chat/chat-actions.ts'
import { isJsonObject } from './old-names.ts'

// `recorded/canary-196/` is what canary.196 saved, and canary.197 the same: never edit it. Each
// file is converted, read by the Schemas of today, and compared with a recorded file: `current/`
// where new code writes the same, `converted/` where it differs, because ids already saved
// (`turn-0`) and text a model read (`parent_run_id=…` in a subagent's acknowledgement) stay.

const read = (file: string) => readFileSync(new URL(`recorded/${file}`, import.meta.url), 'utf8')

const parseJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Json))

type Conversion = (saved: unknown) => Result.Result<Schema.Json, SavedNamesConversionError>

type Recording = {
  readonly from: string
  readonly to: string
  readonly convert: Conversion
  readonly schema: Schema.Codec<unknown, unknown>
}

const recordings: ReadonlyArray<Recording> = [
  {
    from: 'agent-events.ndjson',
    to: 'current/agent-events.ndjson',
    convert: convertSavedAgentEvent,
    schema: AgentEvent
  },
  {
    from: 'run-paused.ndjson',
    to: 'current/turn-paused.ndjson',
    convert: convertSavedAgentEvent,
    schema: AgentEvent
  },
  {
    from: 'run-resumed.ndjson',
    to: 'current/turn-resumed.ndjson',
    convert: convertSavedAgentEvent,
    schema: AgentEvent
  },
  {
    from: 'runtime-session-events.ndjson',
    to: 'current/runtime-session-events.ndjson',
    convert: convertSavedRuntimeSessionEvent,
    schema: RuntimeSessionEvent
  },
  {
    from: 'chat-session-events.ndjson',
    to: 'current/chat-session-events.ndjson',
    convert: convertSavedChatSessionEvent,
    schema: AgentChatSessionEvent
  },
  {
    from: 'subagent-results.ndjson',
    to: 'converted/subagent-results.ndjson',
    convert: convertSavedToolResult,
    schema: ToolResult
  },
  {
    from: 'chat-paused.json',
    to: 'converted/chat-paused.json',
    convert: convertSavedChatState,
    schema: AgentChatStateSchema
  },
  {
    from: 'chat-paused-before-executions.json',
    to: 'converted/chat-paused-before-executions.json',
    convert: convertSavedChatState,
    schema: AgentChatStateSchema
  },
  {
    from: 'chat-resumed.json',
    to: 'converted/chat-resumed.json',
    convert: convertSavedChatState,
    schema: AgentChatStateSchema
  },
  {
    from: 'chat-edited.json',
    to: 'current/chat-edited.json',
    convert: convertSavedChatState,
    schema: AgentChatStateSchema
  },
  {
    from: 'chat-projection-paused.json',
    to: 'converted/chat-projection-paused.json',
    convert: convertSavedChatProjection,
    schema: AgentChatEventProjectionStateSchema
  }
]

/** The saved values of a recorded file: one a line, or the whole file. */
const values = (file: string) =>
  Effect.forEach(file.endsWith('.ndjson') ? read(file).trimEnd().split('\n') : [read(file)], text =>
    parseJson(text)
  )

const reasonOf = (result: Result.Result<Schema.Json, SavedNamesConversionError>) =>
  Result.isFailure(result) ? `${result.failure.reason} ${result.failure.path}` : 'converted'

const ChatState = Schema.toCodecJson(AgentChatStateSchema)

describe('convert saved names', () => {
  it('has a conversion for every file canary.196 recorded, but the list of names', () => {
    const files = readdirSync(new URL('recorded/canary-196/', import.meta.url))

    expect(files.filter(file => !recordings.some(({ from }) => from === file))).toEqual([
      'names.json'
    ])
  })

  it.effect.each(recordings)('converts $from to $to', ({ from, to, convert, schema }) =>
    Effect.gen(function* () {
      const codec = Schema.toCodecJson(schema)
      const saved = yield* values(`canary-196/${from}`)
      const expected = yield* values(to)
      const before = JSON.stringify(saved)

      const converted = yield* Effect.forEach(saved, value => Effect.fromResult(convert(value)))

      // The same keys in the same places, not only equal.
      expect(converted.map(value => JSON.stringify(value))).toEqual(
        expected.map(value => JSON.stringify(value))
      )
      expect(JSON.stringify(saved)).toBe(before)

      for (const value of converted) {
        const decoded = yield* Schema.decodeUnknownEffect(codec)(value)
        const encoded = yield* Schema.encodeEffect(codec)(decoded)

        // `seenEventIds` is a set: its order says nothing.
        expect(yield* Schema.decodeUnknownEffect(codec)(encoded)).toEqual(decoded)
        expect(sortedIds(yield* parseJson(JSON.stringify(encoded)))).toEqual(sortedIds(value))
      }
    })
  )

  it.effect.each(recordings)('refuses $from a second time, or changes nothing', recording =>
    Effect.gen(function* () {
      const saved = yield* values(`canary-196/${recording.from}`)

      for (const value of saved) {
        const converted = yield* Effect.fromResult(recording.convert(value))
        const again = recording.convert(converted)

        if (Result.isSuccess(again)) {
          expect(converted).toEqual(value)
          expect(again.success).toEqual(value)
        } else {
          expect(again.failure.reason).toBe('AlreadyNew')
        }
      }
    })
  )

  // A converter that a value of another kind can enter by its keys would leave some of it old.
  it.effect.each(recordings)('refuses $from in every other converter, or converts all of it', own =>
    Effect.gen(function* () {
      for (const value of yield* values(`canary-196/${own.from}`)) {
        const expected = yield* Effect.fromResult(own.convert(value))

        for (const other of recordings) {
          const result = other.convert(value)

          if (Result.isSuccess(result)) expect(result.success).toEqual(expected)
        }
      }
    })
  )

  it.effect.each(['chat-paused.json', 'chat-paused-before-executions.json'])(
    'continues the converted chat state %s',
    file =>
      Effect.gen(function* () {
        const state = yield* Schema.decodeUnknownEffect(ChatState)(
          (yield* values(`converted/${file}`))[0]
        )

        const events = yield* Effect.forEach(yield* values('current/turn-resumed.ndjson'), event =>
          Schema.decodeUnknownEffect(AgentEvent)(event)
        )

        const response = ToolApprovalResponse.make({
          requestId: 'approval:call_1',
          toolCallId: 'call_1',
          decision: 'approved',
          source: 'user'
        })

        const resumed = events.reduce(
          (current, event) => reduceAgentChatState(current, AgentChatAction.Event({ event })),
          reduceAgentChatState(state, AgentChatAction.SubmitHitlResponse({ response }))
        )

        const encoded = yield* parseJson(
          JSON.stringify(yield* Schema.encodeEffect(ChatState)(resumed))
        )

        const [expected] = yield* values('converted/chat-resumed.json')

        // The round keeps its saved id.
        expect(sortedIds(encoded)).toEqual(sortedIds(expected ?? null))
      })
  )
})

describe('what the conversion refuses', () => {
  const stepStart = (start: Schema.JsonObject) => ({
    chatMessages: [],
    seenEventIds: [],
    turnStart: { streamId: '', after: { _tag: 'None' }, ...start }
  })

  it('turns `turn` by its place: a step’s number becomes `step`, a turn’s mark `turn`', () => {
    expect(
      convertSavedChatProjection(stepStart({ turn: 0, run: true, hasRunOutput: true }))
    ).toEqual(
      Result.succeed({
        chatMessages: [],
        seenEventIds: [],
        stepStart: {
          streamId: '',
          after: { _tag: 'None' },
          step: 0,
          turn: true,
          hasTurnOutput: true
        }
      })
    )
    expect(reasonOf(convertSavedChatProjection(stepStart({ step: 0, turn: true })))).toBe(
      'AlreadyNew $.turnStart.step'
    )
    // Only the mark, no number: neither format.
    expect(reasonOf(convertSavedChatProjection(stepStart({ turn: true })))).toBe(
      'NotRecognized $.stepStart.step'
    )
  })

  it.each<[string, Conversion, unknown, string]>([
    ['a new tag', convertSavedAgentEvent, { _tag: 'StepStart', step: 1 }, 'AlreadyNew $._tag'],
    [
      'a new key under a tag that stayed',
      convertSavedAgentEvent,
      { _tag: 'LLMStreamStart', step: 1 },
      'AlreadyNew $.step'
    ],
    [
      'old and new keys together',
      convertSavedAgentEvent,
      { _tag: 'LLMStreamStart', turn: 1, step: 1 },
      'AlreadyNew $.step'
    ],
    [
      'an old event around a new message',
      convertSavedRuntimeSessionEvent,
      {
        _tag: 'RunCompleted',
        runId: 'run:1',
        messages: [
          { _tag: 'User', content: 'Hi' },
          {
            _tag: 'Note',
            from: { _tag: 'Subagent', toolCallId: 'c', parentTurnId: 't', title: 'x' },
            content: ''
          }
        ]
      },
      'AlreadyNew $.messages[1].from.parentTurnId'
    ],
    [
      'a sender no old release had',
      convertSavedAgentMessage,
      { _tag: 'Note', from: { _tag: 'App', id: 'app_1', name: 'Store' }, content: '' },
      'NotRecognized $.from._tag'
    ],
    [
      'a new abort reason',
      convertSavedAgentEvent,
      {
        _tag: 'AgentError',
        code: 'aborted',
        message: '',
        retryable: false,
        abortReason: 'max_steps'
      },
      'AlreadyNew $.abortReason'
    ],
    [
      'a new session event',
      convertSavedRuntimeSessionEvent,
      { _tag: 'TurnStarted', turnId: 't' },
      'AlreadyNew $._tag'
    ],
    [
      'a new subagent result',
      convertSavedToolResult,
      {
        toolCallId: 'call_1',
        content: '',
        structuredContent: {
          type: 'subagent_accepted',
          status: 'accepted',
          subagent_turn_id: 'subagent:call_1'
        }
      },
      'AlreadyNew $.structuredContent.subagent_turn_id'
    ],
    [
      'a new chat message',
      convertSavedChatMessage,
      { id: 'm', roundId: 'round-0', sequence: 0, role: 'user', parts: [] },
      'AlreadyNew $.roundId'
    ],
    [
      'a new subagent status',
      convertSavedSubagentStatusEntry,
      { subagentTurnId: 's' },
      'AlreadyNew $.subagentTurnId'
    ],
    [
      'an event of another kind',
      convertSavedAgentEvent,
      { _tag: 'HostEvent' },
      'NotRecognized $._tag'
    ],
    [
      'an inherited name as a tag',
      convertSavedAgentEvent,
      { _tag: 'toString' },
      'NotRecognized $._tag'
    ],
    [
      'an old event without its number',
      convertSavedAgentEvent,
      { _tag: 'TurnStart' },
      'NotRecognized $.step'
    ],
    [
      'an old event with a wrong number',
      convertSavedAgentEvent,
      { _tag: 'TurnStart', turn: 'one' },
      'NotRecognized $.step'
    ],
    [
      'a message given as an event',
      convertSavedAgentEvent,
      { _tag: 'User', content: 'Hi' },
      'NotRecognized $._tag'
    ],
    [
      'an event given as a message',
      convertSavedAgentMessage,
      { _tag: 'TurnStart', turn: 1 },
      'NotRecognized $._tag'
    ],
    ['a list', convertSavedAgentEvent, [{ _tag: 'AgentStart' }], 'NotRecognized $'],
    ['text', convertSavedAgentEvent, '{"_tag":"AgentStart"}', 'NotRecognized $'],
    ['nothing', convertSavedAgentStatus, null, 'NotRecognized $'],
    [
      'a value that is not JSON',
      convertSavedAgentEvent,
      { _tag: 'AgentStart', eventId: undefined },
      'NotRecognized $'
    ]
  ])('refuses %s', (_, convert, saved, expected) => {
    expect(reasonOf(convert(saved))).toBe(expected)
  })

  it('names the kind and the place, never the value', () => {
    const result = convertSavedAgentMessage({
      _tag: 'Assistant',
      parts: [{ _tag: 'Text', content: 5, secret: 'hunter2' }]
    })

    const error = Result.isFailure(result) ? result.failure : undefined

    expect(error?._tag).toBe('SavedNamesConversionError')
    expect(error?.message).toBe(
      'Not what canary.196 or canary.197 saved as AgentMessage, at $.parts[0].content'
    )
    expect(JSON.stringify(error)).not.toContain('hunter2')
  })
})

describe('what the conversion leaves alone', () => {
  it('keeps a tool’s own output, whatever its keys are called', () => {
    const outputs: ReadonlyArray<Schema.Json> = [
      { turn: 1, turns: 2, run: true, executionTurn: 1, _tag: 'TurnStart', runId: 'r' },
      { subagent_run_id: 'a-column-of-theirs', turns: 2 },
      { subagent_run_id: 'subagent:another_call', turns: 2 },
      { subagent_run_id: 'a-column-of-theirs', subagent_type: 'theirs', turns: 2 },
      { parent_run_id: 'a-column-of-theirs' },
      [{ turn: 1 }],
      'turn',
      null
    ]

    for (const structuredContent of outputs) {
      const saved = { toolCallId: 'call_1', content: '', structuredContent }

      expect(convertSavedToolResult(saved)).toEqual(Result.succeed(saved))
    }
  })

  it('keeps the params of a call, annotations, provider metadata and unknown keys', () => {
    const theirs = { turn: 1, runId: 'r', _tag: 'TurnStart', parentRunId: 'p' }

    const saved = {
      _tag: 'Assistant',
      annotations: theirs,
      parts: [
        {
          _tag: 'ProviderToolCall',
          call: { id: 'c', name: 'n', params: theirs },
          providerMetadata: theirs
        }
      ],
      host: theirs
    }

    expect(convertSavedAgentMessage(saved)).toEqual(Result.succeed(saved))
  })

  it('keeps a key named `__proto__` a key', () => {
    const saved = JSON.parse('{"_tag":"TurnStart","turn":1,"__proto__":{"turn":2}}')

    expect(JSON.stringify(Result.getOrThrow(convertSavedAgentEvent(saved)))).toBe(
      '{"_tag":"StepStart","step":1,"__proto__":{"turn":2}}'
    )
  })

  it('keeps null where the JSON codec wrote an absent field', () => {
    expect(convertSavedAgentEvent({ _tag: 'TurnStart', turn: 1, executionTurn: null })).toEqual(
      Result.succeed({ _tag: 'StepStart', step: 1, executionStep: null })
    )
  })
})

/** A chat state's JSON with its set of event ids in one order. */
const sortedIds = (value: Schema.Json): Schema.Json => {
  if (!isJsonObject(value) || !Array.isArray(value['seenEventIds'])) return value

  return {
    ...value,
    seenEventIds: value['seenEventIds'].toSorted((a, b) => (String(a) < String(b) ? -1 : 1))
  }
}
