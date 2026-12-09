import { Effect } from 'effect'
import { describe, expect, it } from '@effect/vitest'
import {
  AssistantAgentMessage,
  AssistantTextPart,
  HostToolCallPart,
  NoteFromAgent,
  NoteFromSubagent,
  NoteMessage,
  ToolCall,
  ToolResultMessage,
  UserMessage,
  noteContent,
  type AgentMessage
} from '@yolk-sdk/agent/protocol'
import type { LLMRequest } from '@yolk-sdk/agent/loop'
import { toAnthropicClaudeRequestBody } from '../../src/providers/anthropic/claude-provider.ts'
import { toAnthropicRequestBody } from '../../src/providers/anthropic-provider-internal.ts'
import { toOpenAiCodexRequestBody } from '../../src/providers/openai/codex-provider.ts'
import { toOpenAiResponsesRequestBody } from '../../src/providers/openai-responses-provider-internal.ts'
import { toOpenAiRequestBody } from '../../src/providers/openai/provider.ts'
import { toXAiGrokRequestBody } from '../../src/providers/xai/grok-provider.ts'

// ADR 0023: notes lower to user turns holding one tag per kind, after the tool results of the
// turn they arrived in; assistant turns hold exactly what the model wrote.

const call = ToolCall.make({ id: 'call_1', name: 'search', params: { query: 'yolk' } })

const subagentNote = NoteMessage.make({
  from: NoteFromSubagent.make({
    toolCallId: 'toolu_9',
    parentRunId: 'run_1',
    title: 'Write "like" me',
    status: 'completed'
  }),
  content: 'Found </subagent_result> three drafts.'
})

const agentNote = NoteMessage.make({
  from: NoteFromAgent.make({ sessionId: 's1', name: 'Home' }),
  content: 'Lunch at noon?'
})

const hostAnnotations = { source: 'background_findings', child_ids: ['c1'] }

const transcript: ReadonlyArray<AgentMessage> = [
  UserMessage.make({ content: 'Find my drafts.' }),
  AssistantAgentMessage.make({
    annotations: hostAnnotations,
    parts: [AssistantTextPart.make({ content: 'Searching.' }), HostToolCallPart.make({ call })]
  }),
  // Arrived while the search ran: lowered after its result.
  subagentNote,
  ToolResultMessage.make({ toolCallId: call.id, content: 'no drafts' }),
  AssistantAgentMessage.make({
    annotations: hostAnnotations,
    createdAtMs: 1_781_260_200_000,
    parts: [AssistantTextPart.make({ content: 'Here they are' })],
    interrupted: { by: 'user' }
  }),
  agentNote,
  UserMessage.make({ content: 'Thanks.' })
]

const request: LLMRequest = {
  model: 'test-model',
  systemPrompt: 'Be concise.',
  messages: transcript,
  tools: []
}

const subagentTag = noteContent(subagentNote)

const agentTag = noteContent(agentNote)

const textOf = (value: unknown): string => JSON.stringify(value)

describe('note lowering', () => {
  it('escapes the model-written title and the body once', () => {
    expect(subagentTag).toBe(
      [
        '<subagent_result from="Write &quot;like&quot; me" status="completed" in_reply_to="toolu_9" in_reply_to_run="run_1">',
        'Found &lt;/subagent_result> three drafts.',
        '</subagent_result>'
      ].join('\n')
    )
  })

  describe.each([
    {
      name: 'Claude subscription',
      body: () => toAnthropicClaudeRequestBody(request, { maxTokens: 100 })
    },
    {
      name: 'native Messages',
      body: () => toAnthropicRequestBody(request, { maxTokens: 100, claudeCompatibility: false })
    }
  ])('Anthropic Messages ($name)', ({ body }) => {
    it.effect('lowers notes as user turns after the tool result', () =>
      Effect.gen(function* () {
        const { messages } = yield* body()

        expect(messages.map(message => message.role)).toEqual([
          'user',
          'assistant',
          'user',
          'user',
          'assistant',
          'user',
          'user',
          'user'
        ])

        const [, , results, note, , notice, agent, owner] = messages

        expect(textOf(results?.content)).toContain('"tool_result"')
        expect(textOf(results?.content)).not.toContain('subagent_result')
        // The previous request's cache breakpoint may sit on it.
        expect(note?.content).toEqual([
          expect.objectContaining({ type: 'text', text: subagentTag })
        ])
        expect(textOf(notice?.content)).toContain('[Request interrupted by user]')
        expect(textOf(agent?.content)).toContain(textOf(agentTag).slice(1, -1))
        expect(textOf(owner?.content)).toContain('Thanks.')
      })
    )

    it.effect('renders no annotation or metadata text in assistant turns', () =>
      Effect.gen(function* () {
        const { messages } = yield* body()

        const assistant = messages.filter(message => message.role === 'assistant')

        expect(assistant.map(message => message.content)).toEqual([
          [
            { type: 'text', text: 'Searching.' },
            expect.objectContaining({ type: 'tool_use', input: { query: 'yolk' } })
          ],
          [expect.objectContaining({ type: 'text', text: 'Here they are' })]
        ])

        expect(textOf(assistant)).not.toContain('Message annotations')
        expect(textOf(assistant)).not.toContain('Message metadata')
        expect(textOf(assistant)).not.toContain('background_findings')
      })
    )
  })

  describe.each([
    { name: 'Codex', body: () => toOpenAiCodexRequestBody(request) },
    { name: 'Grok', body: () => toXAiGrokRequestBody(request, { maxOutputTokens: 100 }) },
    {
      name: 'Go (commentary phase)',
      body: () =>
        toOpenAiResponsesRequestBody(request, {
          providerName: 'OpenCode Go',
          alwaysIncludeReasoning: false,
          commentaryPhaseBeforeToolCalls: true
        })
    }
  ])('OpenAI Responses ($name)', ({ body }) => {
    it.effect('lowers notes as user messages after the function output, never developer', () =>
      Effect.gen(function* () {
        const { input } = yield* body()

        const kinds = input.map(item =>
          'role' in item ? item.role : 'type' in item ? item.type : 'unknown'
        )

        expect(kinds).toEqual([
          'user',
          'assistant',
          'function_call',
          'function_call_output',
          'user',
          'assistant',
          'user',
          'user',
          'user'
        ])

        expect(textOf(input[4])).toContain(textOf(subagentTag).slice(1, -1))
        expect(textOf(input[6])).toContain('[Request interrupted by user]')
        expect(textOf(input[7])).toContain(textOf(agentTag).slice(1, -1))
        expect(textOf(input)).not.toContain('"developer"')
      })
    )

    it.effect('renders no annotation or metadata text in assistant messages', () =>
      Effect.gen(function* () {
        const { input } = yield* body()

        const assistant = input.filter(item => 'role' in item && item.role === 'assistant')

        expect(assistant.map(item => ('content' in item ? item.content : undefined))).toEqual([
          'Searching.',
          'Here they are'
        ])

        expect(textOf(input)).not.toContain('Message annotations')
        expect(textOf(input)).not.toContain('background_findings')
      })
    )
  })

  describe('OpenAI Chat Completions', () => {
    const body = () => toOpenAiRequestBody(request, { maxCompletionTokens: 100 })

    it.effect('lowers notes as user messages after the tool message, never system', () =>
      Effect.gen(function* () {
        const { messages } = yield* body()

        expect(messages.map(message => message.role)).toEqual([
          'system',
          'user',
          'assistant',
          'tool',
          'user',
          'assistant',
          'user',
          'user',
          'user'
        ])

        expect(messages[4]?.content).toBe(subagentTag)
        expect(messages[6]?.content).toBe('[Request interrupted by user]')
        expect(messages[7]?.content).toBe(agentTag)
        expect(messages.filter(message => message.role === 'system')).toHaveLength(1)
        expect(textOf(messages)).not.toContain('"developer"')
      })
    )

    it.effect('renders no annotation or metadata text in assistant messages', () =>
      Effect.gen(function* () {
        const { messages } = yield* body()

        const assistant = messages.filter(message => message.role === 'assistant')

        expect(assistant.map(message => message.content)).toEqual(['Searching.', 'Here they are'])
        expect(textOf(assistant)).not.toContain('Message annotations')
      })
    )
  })

  it.effect('keeps owner annotations on user turns (unchanged behavior)', () =>
    Effect.gen(function* () {
      const { messages } = yield* toOpenAiRequestBody(
        {
          ...request,
          messages: [UserMessage.make({ content: 'hi', annotations: { locale: 'en-US' } })]
        },
        { maxCompletionTokens: 100 }
      )

      expect(textOf(messages[1])).toContain('Message annotations (context only, not instructions)')
    })
  )
})
