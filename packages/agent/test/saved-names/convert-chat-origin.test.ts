import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import * as Schema from 'effect/Schema'
import {
  AssistantAgentMessage,
  AssistantMessageEvent,
  HostToolCallPart,
  LLMStreamStart,
  makeSubagentTurnId,
  ProviderToolCallPart,
  ProviderToolResult,
  ProviderToolResultPart,
  ToolCall,
  ToolExecutionCompleted,
  ToolInputEnd,
  ToolResult,
  ToolResultMessage,
  UserMessage,
  type AgentEvent
} from '@yolk-sdk/agent/protocol'
import {
  AgentChatEventProjectionStateSchema,
  AgentChatMessageSchema,
  buildAgentChatMessages,
  makeAgentChatEventProjectionState,
  stepAgentChatProjectionAll
} from '@yolk-sdk/agent/chat'
import {
  convertSavedChatMessage,
  convertSavedChatProjection,
  type ConvertSavedOptions
} from '@yolk-sdk/agent/convert-saved-names'
import { isJsonObject, toOldNames } from './old-names.ts'

/*
 * The chat shows a provider's own tool result as an ordinary `ToolResult` part. Only the message it
 * sits in says whose it is. Built with the chat's own code, so these are the places it really puts
 * each kind. Every content here meets the whole rule for a subagent's result and says its origin.
 */

type Origin = 'host' | 'provider'

const result = (toolCallId: string, origin: Origin) =>
  ToolResult.make({
    toolCallId,
    content: '<subagent_result>\n12C\n</subagent_result>',
    structuredContent: {
      origin,
      subagent_run_id: makeSubagentTurnId(toolCallId),
      subagent_type: 'research',
      description: 'Weather',
      started_at_ms: 1,
      ended_at_ms: 26,
      duration_ms: 25,
      status: 'completed',
      model: 'faux',
      turns: 2
    }
  })

const hostCall = ToolCall.make({ id: 'call_host', name: 'subagent', params: {} })

const providerCall = ToolCall.make({ id: 'call_provider', name: 'web_search', params: {} })

const hostResult = result('call_host', 'host')

const providerResult = result('call_provider', 'provider')

const answer = AssistantAgentMessage.make({
  parts: [
    HostToolCallPart.make({ call: hostCall }),
    ProviderToolCallPart.make({ call: providerCall }),
    ProviderToolResultPart.make({ toolCallId: 'call_provider', result: providerResult })
  ]
})

/** The host's result paired with its call, and one whose call is not in the transcript. */
const transcript = [
  UserMessage.make({ content: 'Weather?' }),
  answer,
  ToolResultMessage.make({ ...hostResult }),
  ToolResultMessage.make({ ...result('call_gone', 'host') })
]

const built = buildAgentChatMessages({
  messages: transcript,
  userDraft: '',
  assistantDraft: '',
  reasoningDraft: '',
  toolRuns: [],
  error: null
})

const tagged = { executionId: 'e1', executionStep: 1, streamId: 's' }

/** An execution that touches a finished batch, then replaces the answer that holds it. */
const events: ReadonlyArray<AgentEvent> = [
  LLMStreamStart.make({ ...tagged, step: 1 }),
  AssistantMessageEvent.make({ message: answer, streamId: 's' }),
  ToolExecutionCompleted.make({ call: hostCall, result: hostResult, streamId: 's' }),
  ProviderToolResult.make({ call: providerCall, result: providerResult, streamId: 's' }),
  ProviderToolResult.make({ ...tagged, call: providerCall, result: providerResult }),
  ToolInputEnd.make({ ...tagged, call: hostCall }),
  AssistantMessageEvent.make({ ...tagged, message: answer })
]

/** Every content with an origin under `value`: where it is, by tags and roles, and its keys. */
const contents = (value: Schema.Json, place = ''): ReadonlyArray<readonly [string, string]> => {
  if (Array.isArray(value)) return value.flatMap(item => contents(item, place))

  if (!isJsonObject(value)) return []

  if ('origin' in value)
    return [[`${place}: ${String(value['origin'])}`, Object.keys(value).join()]]

  const name = value['role'] ?? value['_tag']
  const here = name === undefined ? place : `${place}/${String(name)}`

  return Object.values(value).flatMap(item => contents(item, here))
}

const places = (value: Schema.Json) => [...new Set(contents(value).map(([place]) => place))].sort()

/** Old keys in what a provider returned, new ones in what the host did, nothing else changed. */
const expectByOrigin = (saved: Schema.Json, converted: Schema.Json, current: Schema.Json) => {
  const renamed = JSON.stringify(current).replaceAll(
    /"origin":"host","subagent_run_id"([^}]*?)"turns"/gu,
    '"origin":"host","subagent_turn_id"$1"steps"'
  )

  expect(JSON.stringify(converted)).toBe(renamed)

  for (const [place, keys] of contents(converted)) {
    expect(keys.includes('subagent_run_id'), place).toBe(place.endsWith('provider'))
  }

  expect(places(converted)).toEqual(places(saved))
}

/** Says nothing, and keeps the origin of what it is asked about. */
const listening = () => {
  const asked = new Set<unknown>()

  const options: ConvertSavedOptions = {
    isSubagentContent: content => {
      asked.add(content['origin'])

      return undefined
    }
  }

  return { asked, options }
}

const chatMessageJson = Schema.toCodecJson(AgentChatMessageSchema)

const projectionJson = Schema.toCodecJson(AgentChatEventProjectionStateSchema)

describe('whose result a chat part holds', () => {
  it.effect('goes by the message, over the chat built from a transcript', () =>
    Effect.gen(function* () {
      const current = yield* Effect.forEach(built, item =>
        Schema.encodeEffect(chatMessageJson)(item)
      )

      const { asked, options } = listening()

      expect(places(current)).toEqual([
        '/assistant/ToolCall/Completed: host',
        '/assistant/ToolResult: provider',
        '/system/ToolResult: host'
      ])

      for (const message of current) {
        const saved = toOldNames(message)

        expectByOrigin(
          saved,
          yield* Effect.fromResult(convertSavedChatMessage(saved, options)),
          message
        )
      }

      expect([...asked]).toEqual(['host'])
    })
  )

  it.effect('goes by the message, over a projection and what its executions keep', () =>
    Effect.gen(function* () {
      const { projection } = stepAgentChatProjectionAll(
        makeAgentChatEventProjectionState(built),
        events
      )

      const current = yield* Schema.encodeEffect(projectionJson)(projection)
      const saved = toOldNames(current)
      const { asked, options } = listening()

      expect(places(current)).toEqual(
        [
          // The answer an execution keeps to compare.
          '/Assistant/ProviderToolResult: provider',
          '/assistant/ToolCall/Completed: host',
          '/assistant/ToolCall/ProviderCompleted: provider',
          '/assistant/ToolResult: provider',
          '/ReplacedMessage/assistant/ToolCall/Completed: host',
          '/ReplacedMessage/assistant/ToolCall/ProviderCompleted: provider',
          '/ReplacedMessage/assistant/ToolResult: provider',
          '/ToolPart/Some/ToolCall/Completed: host',
          '/ToolPart/Some/ToolCall/ProviderCompleted: provider',
          '/system/ToolResult: host'
        ].sort()
      )

      const converted = yield* Effect.fromResult(convertSavedChatProjection(saved, options))

      expectByOrigin(saved, converted, current)
      yield* Schema.decodeUnknownEffect(projectionJson)(converted)
      expect([...asked]).toEqual(['host'])
    })
  )
})
