import { Effect, Layer, Predicate, Stream } from 'effect'
import * as Schema from 'effect/Schema'
import { HttpClient, HttpClientResponse, type HttpClientRequest } from 'effect/http'
import { describe, expect, it } from '@effect/vitest'
import { ToolDef, UserMessage } from '@yolk-sdk/agent/protocol'
import { OAuthAccessToken } from '@yolk-sdk/agent/oauth'
import { LLMProvider, type LLMEvent } from '@yolk-sdk/agent/loop'
import {
  makeAnthropicClaudeProviderLayer,
  toAnthropicClaudeRequestBody,
  type AnthropicClaudeProviderConfig
} from '../../../src/providers/anthropic/claude-provider.ts'
import { toAnthropicRequestBody } from '../../../src/providers/anthropic-provider-internal.ts'
import { makeAnthropicMessagesProviderLayer } from '../../../src/providers/anthropic-messages-provider-internal.ts'

const maxTokens = 123

const token = () =>
  new OAuthAccessToken({
    provider: 'anthropic-claude',
    accessToken: 'token',
    expiresAt: Date.now() + 60_000
  })

const sse = (events: ReadonlyArray<object>) =>
  events.map(event => `event: x\ndata: ${JSON.stringify(event)}\n\n`).join('')

type Captured = Array<HttpClientRequest.HttpClientRequest>

/** One network chunk per SSE event, so every fragment is its own read. */
const chunkedHttpClientLayer = (events: ReadonlyArray<object>, captured: Captured) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(request =>
      Effect.sync(() => {
        captured.push(request)
        const encoder = new TextEncoder()

        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            for (const event of events) controller.enqueue(encoder.encode(sse([event])))

            controller.close()
          }
        })

        return HttpClientResponse.fromWeb(request, new Response(body, { status: 200 }))
      })
    )
  )

const writeFileTool = ToolDef.make({
  name: 'write_file',
  description: 'Write a file.',
  parameters: {
    type: 'object',
    properties: { path: { type: 'string' }, content: { type: 'string' } },
    required: ['path', 'content']
  }
})

const searchTool = ToolDef.make({
  name: 'search',
  description: 'Search.',
  parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] }
})

const streamClaude = (
  events: ReadonlyArray<object>,
  captured: Captured,
  config: Partial<Pick<AnthropicClaudeProviderConfig, 'eagerInputStreaming'>> = {},
  model = 'claude-opus-5-5',
  onEvent: (event: LLMEvent) => void = () => undefined
) =>
  Effect.gen(function* () {
    const provider = yield* LLMProvider

    return Array.from(
      yield* provider
        .stream({
          model,
          systemPrompt: '',
          messages: [UserMessage.make({ content: 'Write the page.' })],
          tools: [writeFileTool, searchTool]
        })
        .pipe(
          Stream.tap(event => Effect.sync(() => onEvent(event))),
          Stream.runCollect
        )
    )
  }).pipe(
    Effect.provide(
      makeAnthropicClaudeProviderLayer({ token: token(), maxTokens, ...config }).pipe(
        Layer.provide(chunkedHttpClientLayer(events, captured))
      )
    )
  )

const CapturedBody = Schema.fromJsonString(
  Schema.Struct({
    tools: Schema.Array(Schema.Struct({ eager_input_streaming: Schema.optional(Schema.Boolean) }))
  })
)

const capturedTools = (captured: Captured) => {
  const body = captured[0]?.body

  if (body?._tag !== 'Uint8Array') return expect.fail('Expected a request body')

  return Schema.decodeUnknownEffect(CapturedBody)(new TextDecoder().decode(body.body)).pipe(
    Effect.map(decoded => decoded.tools)
  )
}

type LoweredTools =
  | ReadonlyArray<{ readonly eager_input_streaming?: boolean | undefined }>
  | undefined

const eagerFlags = (tools: LoweredTools) => (tools ?? []).map(tool => tool.eager_input_streaming)

const request = (model: string) => ({
  model,
  systemPrompt: '',
  messages: [UserMessage.make({ content: 'hello' })],
  tools: [writeFileTool, searchTool]
})

/** One `write_file` call whose input arrives as the given `input_json_delta` fragments. */
const toolUseEvents = (
  fragments: ReadonlyArray<string>,
  stopReason: string
): ReadonlyArray<object> => [
  { type: 'message_start', message: { usage: { input_tokens: 5, output_tokens: 1 } } },
  {
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'tool_use', id: 'toolu_1', name: 'mcp_Write_file', input: {} }
  },
  ...fragments.map(partial_json => ({
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'input_json_delta', partial_json }
  })),
  { type: 'content_block_stop', index: 0 },
  { type: 'message_delta', delta: { stop_reason: stopReason }, usage: { output_tokens: 9 } },
  { type: 'message_stop' }
]

const toolCalls = (events: ReadonlyArray<LLMEvent>) =>
  events.flatMap(event => (Predicate.isTagged(event, 'ToolCall') ? [event.call] : []))

const inputDeltas = (events: ReadonlyArray<LLMEvent>) =>
  events.flatMap(event => (Predicate.isTagged(event, 'ToolInputDelta') ? [event.delta] : []))

const page = {
  path: 'site/index.html',
  content: '<h1 class="title">Café “ünïcode”</h1>\n\t<p>Line \\ two</p>'
}

const pageJson = JSON.stringify(page)

/** Small fragments that split the JSON anywhere, escapes and multi-byte characters included. */
const eagerFragments = Array.from({ length: Math.ceil(pageJson.length / 3) }, (_, index) =>
  pageJson.slice(index * 3, index * 3 + 3)
)

describe('Anthropic Claude eager input streaming', () => {
  it.effect('marks every tool eager, except on Sonnet 4.5, which rejects the field', () =>
    Effect.gen(function* () {
      for (const model of [
        'claude-opus-5-5',
        'claude-opus-4-7',
        'claude-sonnet-4-6',
        'claude-haiku-4-5',
        'claude-haiku-4-5-20251001',
        'claude-haiku-5-5',
        // Near misses of the Sonnet 4.5 gate.
        'claude-sonnet-4-50',
        'claude-opus-4-5',
        'claude-opus-4-5-20251101'
      ]) {
        const body = yield* toAnthropicClaudeRequestBody(request(model), { maxTokens })

        expect(eagerFlags(body.tools), model).toEqual([true, true])
      }

      for (const model of [
        'claude-sonnet-4-5',
        'claude-sonnet-4-5-20250929',
        'Claude-Sonnet-4-5',
        'claude-sonnet-4.5',
        'claude-sonnet-4-5@20250929',
        'anthropic.claude-sonnet-4-5-20250929-v1:0'
      ]) {
        const body = yield* toAnthropicClaudeRequestBody(request(model), { maxTokens })

        expect(body.tools?.length, model).toBe(2)
        expect(eagerFlags(body.tools), model).toEqual([undefined, undefined])
      }
    })
  )

  it.effect('sends no field when the host turns it off, or to native Messages', () =>
    Effect.gen(function* () {
      const on = yield* toAnthropicClaudeRequestBody(request('claude-opus-5-5'), { maxTokens })

      const off = yield* toAnthropicClaudeRequestBody(request('claude-opus-5-5'), {
        maxTokens,
        eagerInputStreaming: false
      })

      const native = yield* toAnthropicRequestBody(request('claude-haiku-5-5'), {
        maxTokens,
        claudeCompatibility: false
      })

      expect(eagerFlags(on.tools)).toEqual([true, true])
      expect(off.tools?.length).toBe(2)
      expect(eagerFlags(off.tools)).toEqual([undefined, undefined])
      expect(native.tools?.length).toBe(2)
      expect(eagerFlags(native.tools)).toEqual([undefined, undefined])
    })
  )

  it.effect('sends the flag from the provider and the configured option', () =>
    Effect.gen(function* () {
      const on: Captured = []
      const off: Captured = []
      const sonnet45: Captured = []
      const events = toolUseEvents([pageJson], 'tool_use')

      yield* streamClaude(events, on)
      yield* streamClaude(events, off, { eagerInputStreaming: false })
      yield* streamClaude(events, sonnet45, {}, 'claude-sonnet-4-5-20250929')

      expect(eagerFlags(yield* capturedTools(on))).toEqual([true, true])
      expect(eagerFlags(yield* capturedTools(off))).toEqual([undefined, undefined])
      expect(eagerFlags(yield* capturedTools(sonnet45))).toEqual([undefined, undefined])
    })
  )

  it.effect('yields the same call from many small eager fragments as from one whole input', () =>
    Effect.gen(function* () {
      const captured: Captured = []
      const eager = yield* streamClaude(toolUseEvents(eagerFragments, 'tool_use'), captured)

      const whole = yield* streamClaude(toolUseEvents([pageJson], 'tool_use'), [], {
        eagerInputStreaming: false
      })

      expect(eagerFlags(yield* capturedTools(captured))).toEqual([true, true])
      expect(eagerFragments.length).toBeGreaterThan(20)
      expect(inputDeltas(eager).join('')).toBe(pageJson)
      expect(toolCalls(eager)).toEqual([{ id: 'toolu_1', name: 'write_file', params: page }])
      expect(toolCalls(eager)).toEqual(toolCalls(whole))
      expect(eager.at(-1)).toMatchObject({ _tag: 'Done', stopReason: 'tool_use' })
    })
  )

  it.effect('reports max_tokens or content_filter rather than the input it cut off', () =>
    Effect.gen(function* () {
      const cut = eagerFragments.slice(0, 8)

      const maxTokensError = yield* streamClaude(toolUseEvents(cut, 'max_tokens'), []).pipe(
        Effect.flip
      )

      const filteredError = yield* streamClaude(toolUseEvents(cut, 'content_filter'), []).pipe(
        Effect.flip
      )

      expect(maxTokensError).toMatchObject({
        responseIssue: 'max_tokens',
        _tag: 'LLMError',
        cause: 'invalid_response',
        retryable: false,
        message: 'Anthropic Claude stopped after reaching max_tokens'
      })
      expect(filteredError).toMatchObject({
        responseIssue: 'content_filter',
        _tag: 'LLMError',
        message: 'Anthropic Claude response stopped with content_filter'
      })
    })
  )

  it.effect('still fails input that is not JSON, once the message ends normally', () =>
    Effect.gen(function* () {
      const cut = eagerFragments.slice(0, 8)

      for (const events of [
        toolUseEvents(cut, 'tool_use'),
        // No `message_stop`: the invalid input, not the missing terminal, is the failure.
        toolUseEvents(cut, 'tool_use').slice(0, -1)
      ]) {
        const seen: Array<LLMEvent> = []

        const error = yield* streamClaude(events, [], {}, 'claude-opus-5-5', event =>
          seen.push(event)
        ).pipe(Effect.flip)

        expect(error).toMatchObject({
          _tag: 'LLMError',
          cause: 'invalid_response',
          responseIssue: 'invalid_tool_arguments'
        })
        expect(error.message).toBe('Invalid Anthropic Claude tool arguments JSON')
        // Deferred to the message end: the `message_delta` usage (8 more output tokens) came first.
        expect(seen.at(-1)).toMatchObject({ _tag: 'Usage', usage: { output: { total: 8 } } })
        expect(toolCalls(seen)).toEqual([])
      }
    })
  )

  it.effect('fails the turn on invalid input even when a later sibling call is valid', () =>
    Effect.gen(function* () {
      const seen: Array<LLMEvent> = []

      const error = yield* streamClaude(
        [
          { type: 'message_start', message: { usage: { input_tokens: 5, output_tokens: 1 } } },
          {
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'tool_use', id: 'toolu_1', name: 'mcp_Write_file', input: {} }
          },
          {
            type: 'content_block_delta',
            index: 0,
            delta: { type: 'input_json_delta', partial_json: '{"path":"a' }
          },
          { type: 'content_block_stop', index: 0 },
          {
            type: 'content_block_start',
            index: 1,
            content_block: { type: 'tool_use', id: 'toolu_2', name: 'mcp_Search', input: {} }
          },
          {
            type: 'content_block_delta',
            index: 1,
            delta: { type: 'input_json_delta', partial_json: '{"query":"yolk"}' }
          },
          { type: 'content_block_stop', index: 1 },
          {
            type: 'message_delta',
            delta: { stop_reason: 'tool_use' },
            usage: { output_tokens: 9 }
          },
          { type: 'message_stop' }
        ],
        [],
        {},
        'claude-opus-5-5',
        event => seen.push(event)
      ).pipe(Effect.flip)

      expect(error).toMatchObject({ _tag: 'LLMError', cause: 'invalid_response' })
      expect(error.message).toMatch(/^Invalid Anthropic Claude tool arguments JSON/)
      // The valid sibling still streams as a call; the failed turn never runs it.
      expect(toolCalls(seen)).toEqual([
        { id: 'toolu_2', name: 'search', params: { query: 'yolk' } }
      ])
    })
  )

  it.effect('defers invalid input on native Messages too, so max_tokens wins there', () =>
    Effect.gen(function* () {
      const error = yield* Effect.gen(function* () {
        const provider = yield* LLMProvider

        return yield* provider
          .stream({
            model: 'claude-haiku-5-5',
            systemPrompt: '',
            messages: [UserMessage.make({ content: 'Write the page.' })],
            tools: [writeFileTool]
          })
          .pipe(Stream.runCollect)
      }).pipe(
        Effect.provide(
          makeAnthropicMessagesProviderLayer({
            providerId: 'opencode_go',
            providerName: 'OpenCode Go',
            messagesUrl: 'https://example.test/v1/messages',
            maxTokens,
            headers: { 'x-api-key': 'key' }
          }).pipe(
            Layer.provide(
              chunkedHttpClientLayer(toolUseEvents(eagerFragments.slice(0, 8), 'max_tokens'), [])
            )
          )
        ),
        Effect.flip
      )

      expect(error).toMatchObject({
        _tag: 'LLMError',
        cause: 'invalid_response',
        retryable: false,
        responseIssue: 'max_tokens',
        message: 'OpenCode Go stopped after reaching max_tokens'
      })
    })
  )
})
