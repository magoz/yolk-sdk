import { describe, expect, it } from '@effect/vitest'
import { Result } from 'effect'
import type * as Schema from 'effect/Schema'
import {
  convertSavedAgentEvent,
  convertSavedAgentMessage,
  convertSavedChatMessage,
  convertSavedChatProjection,
  convertSavedChatState,
  convertSavedToolResult,
  type ConvertSavedOptions
} from '@yolk-sdk/agent/convert-saved-names'

/*
 * Whose is it: every place where a value can look like Yolk's and be a tool's or a host's, tried
 * both ways. The keys below are the ones canary.196 and canary.197 wrote.
 */

type Content = Schema.JsonObject

/** Every field `makeSubagentToolResult` always wrote. */
const finished: Content = {
  subagent_run_id: 'subagent:call_1',
  subagent_type: 'research',
  description: 'Weather',
  started_at_ms: 1,
  ended_at_ms: 26,
  duration_ms: 25,
  status: 'completed',
  model: 'faux'
}

const everyOptional: Content = {
  ...finished,
  status: 'error',
  reasoning_effort: 'high',
  usage: { input: { total: 1, cache_read: 1 }, output: { total: 1 } },
  turns: 2,
  hitl_requests: [{ _tag: 'QuestionRequest' }],
  error: { code: 'unknown', message: 'Failed', retryable: false }
}

const accepted: Content = {
  type: 'subagent_accepted',
  status: 'accepted',
  subagent_run_id: 'subagent:call_1',
  workflow_run_id: 'workflow-run-1',
  parent_run_id: 'run:1'
}

const observation: Content = {
  type: 'subagent_observation',
  subagent_run_id: 'subagent:call_1',
  parent_run_id: 'run:1',
  tool_call_id: 'call_0',
  done: false,
  workflow_run_id: null,
  result: null
}

const wrapped = '<subagent_result>\n12C\n</subagent_result>'

const result = (structuredContent: Schema.Json, content = '12C') => ({
  toolCallId: 'call_1',
  content,
  structuredContent
})

const without = (content: Content, key: string): Content =>
  Object.fromEntries(Object.entries(content).filter(([name]) => name !== key))

const renames = new Map([
  ['subagent_run_id', 'subagent_turn_id'],
  ['parent_run_id', 'parent_turn_id'],
  ['workflow_run_id', 'host_run_id'],
  ['turns', 'steps']
])

const renamed = (content: Content): Content =>
  Object.fromEntries(
    Object.entries(content).map(([key, value]) => [renames.get(key) ?? key, value])
  )

const converted = (saved: Schema.Json, options?: ConvertSavedOptions) =>
  JSON.stringify(Result.getOrThrow(convertSavedToolResult(saved, options)))

describe('a tool’s own output that looks like a subagent’s', () => {
  it.each<[string, Content, string?]>([
    [
      'an observation of another id',
      { type: 'subagent_observation', subagent_run_id: 'unrelated', parent_run_id: 'mine' }
    ],
    ['an observation of another call', { ...observation, subagent_run_id: 'subagent:call_2' }],
    ['an acceptance of another id', { ...accepted, subagent_run_id: 'unrelated' }],
    ['an acceptance with another status', { ...accepted, status: 'queued' }],
    [
      'the id and a type only',
      { subagent_run_id: 'subagent:call_1', subagent_type: 'host', turns: 2 }
    ],
    ['another type under the id', { ...finished, type: 'host_job', parent_run_id: 'mine' }],
    ['another id, every field', { ...finished, subagent_run_id: 'job-1', turns: 2 }],
    ['another status', { ...finished, status: 'running' }],
    ['a run id beside another id', { ...accepted, subagent_run_id: 'x', workflow_run_id: 'mine' }],
    ['a run id alone', { workflow_run_id: 'mine' }],
    ['a duration that does not add up', { ...finished, duration_ms: 24 }],
    ['`turns` that is no number', { ...finished, turns: ['x'] }],
    ['a usage of another form', { ...finished, usage: { tokens: 1 } }],
    ['an error of another form', { ...finished, error: 'failed' }],
    ['requests that are no list', { ...finished, hitl_requests: 1 }],
    ['an effort that is no text', { ...finished, reasoning_effort: 1 }],
    [
      'another id, text that only begins as Yolk’s',
      { ...finished, subagent_run_id: 'job-1' },
      '<subagent_result>\n12C'
    ],
    [
      'another id, text that only ends as Yolk’s',
      { ...finished, subagent_run_id: 'job-1' },
      '12C\n</subagent_result>'
    ],
    [
      'another id in Yolk’s text, not every field',
      without({ ...finished, subagent_run_id: 'job-1' }, 'model'),
      wrapped
    ],
    ...Object.keys(without(finished, 'subagent_run_id')).map((key): [string, Content] => [
      `no \`${key}\``,
      without({ ...finished, turns: 2 }, key)
    ])
  ])('stays byte for byte: %s', (_, content, text) => {
    const saved = result(content, text)

    // Whatever format it looks like: neither converted nor refused as converted before.
    expect(converted(saved)).toBe(JSON.stringify(saved))

    const inNewNames = result(renamed(content), text)

    expect(converted(inNewNames)).toBe(JSON.stringify(inNewNames))
  })
})

describe('a subagent’s result Yolk made', () => {
  it.each<[string, Content, string?]>([
    ['finished', finished],
    ['finished, with every optional field', everyOptional],
    ['finished, waiting for input', { ...finished, status: 'awaiting_input', turns: 1 }],
    ['finished, its clock turned back', { ...finished, started_at_ms: 30, duration_ms: 0 }],
    ['finished, with a key the host added', { ...everyOptional, host_key: { turns: 1 } }],
    [
      'finished, under an id the host chose',
      { ...everyOptional, subagent_run_id: 'job-1' },
      wrapped
    ],
    ['accepted', accepted],
    ['accepted, without a parent', without(accepted, 'parent_run_id')],
    ['observed', observation],
    [
      'observed, as little as the SDK asks',
      { type: 'subagent_observation', subagent_run_id: 'subagent:call_1' }
    ]
  ])('converts: %s', (_, content, text) => {
    const saved = result(content, text)

    expect(converted(saved)).toBe(JSON.stringify(result(renamed(content), text)))

    const again = convertSavedToolResult(result(renamed(content), text))

    expect(Result.isFailure(again) ? again.failure.reason : 'converted').toBe('AlreadyNew')
  })

  it('leaves a `workflow_run_id` in a finished result, where only a host writes one', () => {
    const own = { workflow_run_id: 'theirs' }

    expect(converted(result({ ...finished, ...own }))).toBe(
      JSON.stringify(result({ ...renamed(finished), ...own }))
    )
  })

  it.each<[string, Schema.Json, Schema.Json]>([
    [
      'the child’s tool result',
      {
        toolCallId: 'call_0',
        content: wrapped,
        structuredContent: { ...finished, subagent_run_id: 'subagent:call_0', turns: 2 }
      },
      {
        toolCallId: 'call_0',
        content: wrapped,
        structuredContent: renamed({ ...finished, subagent_run_id: 'subagent:call_0', turns: 2 })
      }
    ],
    [
      'its content alone, of the call observed',
      { ...finished, subagent_run_id: 'subagent:call_0', turns: 2 },
      renamed({ ...finished, subagent_run_id: 'subagent:call_0', turns: 2 })
    ],
    ['its content alone, of this call', everyOptional, renamed(everyOptional)],
    [
      'content of a call it does not name',
      { ...finished, subagent_run_id: 'subagent:call_9' },
      { ...finished, subagent_run_id: 'subagent:call_9' }
    ],
    [
      'content that is not complete',
      { subagent_run_id: 'subagent:call_0', turns: 2 },
      { subagent_run_id: 'subagent:call_0', turns: 2 }
    ],
    ['the host’s own value', { turns: 2 }, { turns: 2 }]
  ])('converts an observation that holds %s', (_, inside, expected) => {
    expect(converted(result({ ...observation, result: inside }))).toBe(
      JSON.stringify(result({ ...renamed(observation), result: expected }))
    )
  })
})

describe('what a host says about its tools', () => {
  const partial: Content = { subagent_run_id: 'job-1', parent_run_id: 'run:1', turns: 2 }

  it('converts content it names as Yolk’s, by its type', () => {
    const says: ConvertSavedOptions = { isSubagentContent: () => true }

    expect(converted(result(partial), says)).toBe(
      JSON.stringify(result({ subagent_turn_id: 'job-1', parent_run_id: 'run:1', steps: 2 }))
    )
    expect(
      converted(result({ ...observation, subagent_run_id: 'job-1' }), {
        isSubagentContent: content =>
          content['type'] === 'subagent_observation' ? true : undefined
      })
    ).toBe(JSON.stringify(result(renamed({ ...observation, subagent_run_id: 'job-1' }))))
  })

  it('converts an acceptance it names, under another id', () => {
    const own = { ...accepted, subagent_run_id: 'job-1' }

    expect(converted(result(own), { isSubagentContent: () => true })).toBe(
      JSON.stringify(result(renamed(own)))
    )
  })

  it('keeps content it names as a tool’s own', () => {
    expect(converted(result(everyOptional), { isSubagentContent: () => false })).toBe(
      JSON.stringify(result(everyOptional))
    )
  })

  it('leaves the rest to the rule, and is asked with the call and only about host tools', () => {
    const asked: Array<string> = []

    const options: ConvertSavedOptions = {
      isSubagentContent: (content, toolCallId) => {
        asked.push(`${toolCallId} ${Object.keys(content).join()}`)

        return undefined
      }
    }

    const saved = {
      _tag: 'AgentEnd',
      turns: 1,
      usage: { input: { total: 0 }, output: { total: 0 } },
      messages: [
        { _tag: 'ToolResult', toolCallId: 'call_1', content: '', structuredContent: { a: 1 } },
        {
          _tag: 'Assistant',
          parts: [
            {
              _tag: 'ProviderToolResult',
              toolCallId: 'call_2',
              result: { toolCallId: 'call_2', content: '', structuredContent: { b: 1 } }
            }
          ]
        }
      ]
    }

    expect(Result.isSuccess(convertSavedAgentEvent(saved, options))).toBe(true)
    expect(asked).toEqual(['call_1 a'])
  })

  it('refuses what it names when that has no id, or the new one', () => {
    const says: ConvertSavedOptions = { isSubagentContent: () => true }

    const refusal = (content: Content) => {
      const outcome = convertSavedToolResult(result(content), says)

      return Result.isFailure(outcome) ? `${outcome.failure.reason} ${outcome.failure.path}` : ''
    }

    expect(refusal({ turns: 2 })).toBe('NotRecognized $.structuredContent')
    expect(refusal(renamed(partial))).toBe('AlreadyNew $.structuredContent.subagent_turn_id')
  })
})

describe('values of another owner by their place', () => {
  it('never touches a provider’s own tool result', () => {
    const own = result(everyOptional, wrapped)

    const part = { _tag: 'ProviderToolResult', toolCallId: 'call_1', result: own }
    const message = { _tag: 'Assistant', parts: [part] }
    const call = { id: 'call_1', name: 'web_search', params: {} }
    const event = { _tag: 'ProviderToolResult', call, result: own }

    const chat = (roundKey: string) => ({
      id: 'm',
      [roundKey]: 'turn-0',
      sequence: 0,
      role: 'assistant',
      parts: [
        { _tag: 'ToolCall', id: 'p', call, state: { _tag: 'ProviderCompleted', result: own } }
      ]
    })

    expect(Result.getOrThrow(convertSavedAgentMessage(message))).toEqual(message)
    expect(Result.getOrThrow(convertSavedAgentEvent(event))).toEqual(event)
    expect(Result.getOrThrow(convertSavedChatMessage(chat('turnId')))).toEqual(chat('roundId'))
  })

  it('converts the note of a note message only', () => {
    const from = (key: string) => ({
      _tag: 'Subagent',
      toolCallId: 'c',
      [key]: 'run:1',
      title: 'x'
    })

    const message = (roundKey: string, role: string, parentKey: string) => ({
      id: 'm',
      [roundKey]: 'turn-0',
      sequence: 0,
      parts: [],
      role,
      note: { from: from(parentKey), inReplyTo: { toolCallId: 'c', [parentKey]: 'run:1' } }
    })

    const convert = (value: unknown) => Result.getOrThrow(convertSavedChatMessage(value))

    expect(convert(message('turnId', 'note', 'parentRunId'))).toEqual(
      message('roundId', 'note', 'parentTurnId')
    )

    for (const role of ['user', 'assistant', 'system']) {
      expect(convert(message('turnId', role, 'parentRunId'))).toEqual(
        message('roundId', role, 'parentRunId')
      )
      // Nor does the host's own key refuse the message.
      expect(
        convert({ ...message('turnId', role, ''), note: { from: { parentTurnId: 1 } } })
      ).toEqual({ ...message('roundId', role, ''), note: { from: { parentTurnId: 1 } } })
    }
  })

  it('refuses a whole chat state, or part of one, as a projection', () => {
    const projection = { chatMessages: [], seenEventIds: [] }

    const state = {
      ...projection,
      status: { _tag: 'Idle' },
      subagents: [],
      sessionEvents: [{ _tag: 'TurnDeleted', turnStartMessageId: 'm', deletedMessageIds: [] }]
    }

    const refusal = (value: unknown) => {
      const outcome = convertSavedChatProjection(value)

      return Result.isFailure(outcome) ? `${outcome.failure.reason} ${outcome.failure.path}` : ''
    }

    expect(refusal(state)).toBe('NotRecognized $.status')
    expect(refusal({ ...projection, subagents: [] })).toBe('NotRecognized $.subagents')
    expect(refusal({ ...projection, sessionEvents: [] })).toBe('NotRecognized $.sessionEvents')
    expect(refusal(projection)).toBe('')
    expect(Result.isSuccess(convertSavedChatState(state))).toBe(true)
    // And the other way: a projection is no chat state.
    expect(Result.isFailure(convertSavedChatState(projection))).toBe(true)
  })
})
