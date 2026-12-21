import { Effect, Layer, Match, Predicate, Redacted, Schema, Stream } from 'effect'
import { describe, expect, it } from '@effect/vitest'
import { HttpClient, HttpClientResponse, type HttpClientRequest } from 'effect/http'
import {
  accumulateAssistantMessage,
  ContextTransformer,
  LLMProvider,
  LoopConfig,
  run as runLoop,
  ToolExecutor,
  type LLMEvent,
  type LLMRequest
} from '@yolk-sdk/agent/loop'
import {
  AgentReasoningEffort,
  AssistantAgentMessage,
  AssistantReasoningPart,
  AssistantTextPart,
  HostToolCallPart,
  ToolCall,
  ToolDef,
  ToolResultMessage,
  UserMessage
} from '@yolk-sdk/agent/protocol'
import { makeOpenAiProviderLayer } from '@yolk-sdk/agent/providers/openai/provider'
import {
  makeOpenCodeGoProviderLayer,
  openCodeGoBaseUrl,
  openCodeGoProviderId,
  type OpenCodeGoProtocol,
  type OpenCodeGoProviderConfig
} from '@yolk-sdk/agent/providers/opencode/go-provider'
import { withoutHeartbeats } from '../heartbeat.ts'

const protocols: ReadonlyArray<OpenCodeGoProtocol> = ['chat-completions', 'messages', 'responses']

const input: LLMRequest = {
  model: 'opaque-model-id',
  systemPrompt: 'Be helpful.',
  messages: [UserMessage.make({ content: 'Hello' })],
  tools: []
}

const sse = (events: ReadonlyArray<unknown>, done = false) =>
  new Response(
    [
      ...events.map(event => `data: ${JSON.stringify(event)}\n\n`),
      ...(done ? ['data: [DONE]\n\n'] : [])
    ].join(''),
    { headers: { 'content-type': 'text/event-stream' } }
  )

const success = (protocol: OpenCodeGoProtocol) => {
  switch (protocol) {
    case 'chat-completions':
      return sse([{ choices: [{ delta: { content: 'Hello' }, finish_reason: 'stop' }] }], true)
    case 'messages':
      return sse([
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hello' } },
        { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
        { type: 'message_stop' }
      ])
    case 'responses':
      return sse([
        { type: 'response.output_text.delta', delta: 'Hello' },
        { type: 'response.completed', response: { output: [] } }
      ])
  }
}

const run = (
  protocol: OpenCodeGoProtocol,
  response: Response,
  requests: Array<HttpClientRequest.HttpClientRequest>,
  request: LLMRequest = input,
  overrides: Partial<OpenCodeGoProviderConfig> = {},
  observedTags: Array<string> = []
) =>
  Effect.gen(function* () {
    const provider = yield* LLMProvider

    return yield* provider.stream(request).pipe(
      Stream.tap(event => Effect.sync(() => observedTags.push(event._tag))),
      withoutHeartbeats,
      Stream.runCollect
    )
  }).pipe(
    Effect.provide(
      makeOpenCodeGoProviderLayer({
        apiKey: Redacted.make('go-key'),
        protocol,
        maxOutputTokens: 2048,
        ...overrides
      }).pipe(
        Layer.provide(
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make(request =>
              Effect.sync(() => {
                requests.push(request)

                return HttpClientResponse.fromWeb(request, response)
              })
            )
          )
        )
      )
    )
  )

const bodyOf = (requests: ReadonlyArray<HttpClientRequest.HttpClientRequest>) =>
  bodyOfRequest(requests[0])

const bodyOfRequest = (request: HttpClientRequest.HttpClientRequest | undefined) => {
  const body = request?.body

  if (body?._tag !== 'Uint8Array') expect.fail('Expected JSON request body')

  return JSON.parse(new TextDecoder().decode(body.body))
}

const runQueued = <A, E>(
  protocol: OpenCodeGoProtocol,
  responses: ReadonlyArray<Response>,
  requests: Array<HttpClientRequest.HttpClientRequest>,
  effect: Effect.Effect<A, E, LLMProvider>,
  overrides: Partial<OpenCodeGoProviderConfig> = {}
) =>
  effect.pipe(
    Effect.provide(
      makeOpenCodeGoProviderLayer({
        apiKey: Redacted.make('go-key'),
        protocol,
        maxOutputTokens: 2048,
        ...overrides
      }).pipe(
        Layer.provide(
          Layer.succeed(
            HttpClient.HttpClient,
            HttpClient.make(request =>
              Effect.sync(() => {
                requests.push(request)
                const response = responses[requests.length - 1]

                if (response === undefined) {
                  expect.fail(`Unexpected OpenCode Go ${protocol} request ${requests.length}`)
                }

                return HttpClientResponse.fromWeb(request, response)
              })
            )
          )
        )
      )
    )
  )

const streamOnce = (request: LLMRequest) =>
  Effect.gen(function* () {
    const provider = yield* LLMProvider

    return yield* provider.stream(request).pipe(withoutHeartbeats, Stream.runCollect)
  })

const tool = ToolDef.make({
  name: 'mcp_Search',
  description: 'Search',
  parameters: {
    type: 'object',
    properties: { query: { anyOf: [{ type: 'string' }, { type: 'null' }] } }
  }
})

const call = ToolCall.make({ id: 'call-1', name: tool.name, params: { query: 'yolk' } })

const replay: LLMRequest = {
  ...input,
  tools: [tool],
  messages: [
    ...input.messages,
    AssistantAgentMessage.make({
      parts: [
        AssistantReasoningPart.make({ text: 'Search first.' }),
        HostToolCallPart.make({ call })
      ]
    }),
    ToolResultMessage.make({ toolCallId: call.id, content: 'Found it', isError: false })
  ]
}

const unreadable = (status: number) =>
  new Response(
    new ReadableStream({
      start(controller) {
        controller.error(new Error('PRIVATE connection reset'))
      }
    }),
    { status, headers: { 'retry-after': '3' } }
  )

describe('OpenCode Go unreadable error bodies', () => {
  for (const protocol of ['chat-completions', 'messages', 'responses'] as const) {
    it.effect(`keeps the status and Retry-After (${protocol})`, () =>
      Effect.gen(function* () {
        for (const [status, cause] of [
          [429, 'rate_limit'],
          [503, 'provider_error']
        ] as const) {
          const error = yield* runQueued(
            protocol,
            [unreadable(status)],
            [],
            Effect.gen(function* () {
              const provider = yield* LLMProvider

              return yield* provider
                .stream({
                  model: 'model',
                  systemPrompt: '',
                  messages: [UserMessage.make({ content: 'Hello' })],
                  tools: []
                })
                .pipe(Stream.runDrain, Effect.flip)
            })
          )

          expect(error).toMatchObject({
            cause,
            retryable: true,
            provider: { status, retryAfterMs: 3_000 }
          })
          expect(JSON.stringify(error)).not.toContain('PRIVATE')
        }
      })
    )
  }
})

describe('OpenCode Go', () => {
  for (const protocol of protocols) {
    it.effect(`${protocol}: uses Go endpoint, opaque model, required headers and host limit`, () =>
      Effect.gen(function* () {
        const requests: Array<HttpClientRequest.HttpClientRequest> = []

        const events = yield* run(
          protocol,
          success(protocol),
          requests,
          { ...input, reasoningEffort: 'high' },
          {
            extraHeaders: {
              Authorization: 'wrong',
              'X-Api-Key': 'wrong',
              Accept: 'wrong',
              'Content-Type': 'wrong',
              'Anthropic-Version': 'wrong',
              'x-host': 'host'
            }
          }
        )

        const endpoint = protocol === 'chat-completions' ? 'chat/completions' : protocol
        expect(requests[0]?.url).toBe(`${openCodeGoBaseUrl}/${endpoint}`)
        expect(requests[0]?.headers).toMatchObject({
          'content-type': 'application/json',
          'x-host': 'host',
          ...(protocol === 'messages'
            ? {
                'x-api-key': 'go-key',
                'anthropic-version': '2023-06-01',
                accept: 'text/event-stream'
              }
            : {
                authorization: 'Bearer go-key',
                accept: 'text/event-stream'
              })
        })
        const body = bodyOf(requests)
        expect(body.model).toBe('opaque-model-id')
        expect(body).not.toHaveProperty('max_completion_tokens')
        expect(body).toMatchObject(
          Match.value(protocol).pipe(
            Match.when('responses', () => ({
              instructions: input.systemPrompt,
              max_output_tokens: 2048,
              stream: true,
              store: false,
              reasoning: { effort: 'high', summary: 'auto' }
            })),
            Match.when('messages', () => ({
              system: [{ type: 'text', text: input.systemPrompt }],
              max_tokens: 2048,
              stream: true,
              output_config: { effort: 'high' }
            })),
            Match.when('chat-completions', () => ({
              messages: [
                { role: 'system', content: input.systemPrompt },
                { role: 'user', content: 'Hello' }
              ],
              max_tokens: 2048,
              stream: true,
              stream_options: { include_usage: true },
              reasoning_effort: 'high'
            })),
            Match.exhaustive
          )
        )
        expect(events).toMatchObject([
          { _tag: 'TextDelta', text: 'Hello' },
          { _tag: 'Done', stopReason: 'stop' }
        ])
        expect(JSON.stringify(body)).not.toContain('Claude Code')
        expect(requests[0]?.headers).not.toHaveProperty('originator')
        expect(requests[0]?.headers).not.toHaveProperty('anthropic-beta')
      })
    )

    it.effect(`${protocol}: supports trusted proxy and omits unselected reasoning`, () =>
      Effect.gen(function* () {
        const requests: Array<HttpClientRequest.HttpClientRequest> = []
        yield* run(protocol, success(protocol), requests, input, {
          baseUrl: 'https://proxy.example/go///'
        })
        expect(requests[0]?.url).toBe(
          `https://proxy.example/go/${protocol === 'chat-completions' ? 'chat/completions' : protocol}`
        )
        const body = bodyOf(requests)
        expect(body).not.toHaveProperty('reasoning')
        expect(body).not.toHaveProperty('reasoning_effort')
        expect(body).not.toHaveProperty('output_config')
      })
    )

    for (const status of [401, 429, 503]) {
      it.effect(`${protocol}: classifies HTTP ${status} without leaking error bodies`, () =>
        Effect.gen(function* () {
          const error = yield* run(
            protocol,
            Response.json(
              { error: { message: 'private-upstream-text' } },
              {
                status,
                headers: { 'retry-after': '2' }
              }
            ),
            []
          ).pipe(Effect.flip)

          expect(error).toMatchObject({
            _tag: 'LLMError',
            retryable: status !== 401,
            provider: {
              provider: openCodeGoProviderId,
              status,
              kind: Match.value(status).pipe(
                Match.when(401, () => 'auth'),
                Match.when(429, () => 'rate_limit'),
                Match.orElse(() => 'server_error')
              ),
              retryAfterMs: 2000
            }
          })
          expect(error.message).not.toContain('private-upstream-text')
          expect(error.message).not.toContain('go-key')
        })
      )
    }

    it.effect(`${protocol}: validates credentials and limits before HTTP`, () =>
      Effect.gen(function* () {
        for (const maxOutputTokens of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
          const requests: Array<HttpClientRequest.HttpClientRequest> = []

          const error = yield* run(protocol, success(protocol), requests, input, {
            maxOutputTokens
          }).pipe(Effect.flip)

          expect(error.cause).toBe('validation_error')
          expect(requests).toHaveLength(0)
        }

        const requests: Array<HttpClientRequest.HttpClientRequest> = []

        const error = yield* run(protocol, success(protocol), requests, input, {
          apiKey: Redacted.make(' ')
        }).pipe(Effect.flip)

        expect(error.cause).toBe('validation_error')
        expect(requests).toHaveLength(0)
      })
    )

    it.effect(`${protocol}: preserves tool names and transcript replay`, () =>
      Effect.gen(function* () {
        const requests: Array<HttpClientRequest.HttpClientRequest> = []
        yield* run(protocol, success(protocol), requests, replay)
        const body = bodyOf(requests)
        expect(JSON.stringify(body)).toContain('mcp_Search')
        expect(JSON.stringify(body)).not.toContain('mcp_Mcp_Search')

        if (protocol === 'messages') {
          expect(body.tools).toEqual([
            {
              name: tool.name,
              description: tool.description,
              input_schema: tool.parameters,
              cache_control: { type: 'ephemeral' }
            }
          ])
          expect(body.messages[1]).toMatchObject({
            role: 'assistant',
            content: [{ type: 'tool_use', id: call.id, name: tool.name, input: call.params }]
          })
          expect(body.messages[2]).toMatchObject({
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: call.id, content: 'Found it' }]
          })
        } else if (protocol === 'chat-completions') {
          expect(body.messages[2]).toMatchObject({
            role: 'assistant',
            reasoning_content: 'Search first.',
            tool_calls: [
              { id: call.id, function: { name: tool.name, arguments: '{"query":"yolk"}' } }
            ]
          })
          expect(body.messages[3]).toMatchObject({
            role: 'tool',
            tool_call_id: call.id,
            content: 'Found it'
          })
        } else {
          expect(body.input[1]).toMatchObject({
            type: 'function_call',
            call_id: call.id,
            name: tool.name,
            arguments: '{"query":"yolk"}'
          })
          expect(body.input[2]).toMatchObject({
            type: 'function_call_output',
            call_id: call.id,
            output: 'Found it'
          })
        }
      })
    )

    it.effect(`${protocol}: rejects malformed response JSON`, () =>
      Effect.gen(function* () {
        const malformed = () =>
          protocol === 'chat-completions'
            ? new Response('data: {broken\n\n')
            : new Response('{broken')

        const requests: Array<HttpClientRequest.HttpClientRequest> = []

        const error = yield* runQueued(
          protocol,
          [malformed(), malformed()],
          requests,
          streamOnce(input)
        ).pipe(Effect.flip)

        expect(error).toMatchObject({ cause: 'invalid_response', retryable: false })
        // Only chat codes this rejection (`unexpected_content_type`), so only chat re-routes.
        expect(requests).toHaveLength(protocol === 'chat-completions' ? 2 : 1)
      })
    )
  }

  it.effect('chat: validates reasoning only when the compatible extension is enabled', () =>
    Effect.gen(function* () {
      const json = { choices: [{ message: { content: 'Hello', reasoning_content: 123 } }] }

      const invalidReasoning = () =>
        sse([{ choices: [{ delta: { content: 'Hello', reasoning_content: 123 } }] }])

      const requests: Array<HttpClientRequest.HttpClientRequest> = []

      const error = yield* runQueued(
        'chat-completions',
        [invalidReasoning(), invalidReasoning()],
        requests,
        streamOnce(input)
      ).pipe(Effect.flip)

      expect(error).toMatchObject({
        cause: 'invalid_response',
        retryable: false,
        provider: { providerCode: 'invalid_reasoning' }
      })
      expect(requests).toHaveLength(2)

      const events = yield* Effect.gen(function* () {
        const provider = yield* LLMProvider

        return yield* provider.stream(input).pipe(Stream.runCollect)
      }).pipe(
        Effect.provide(
          makeOpenAiProviderLayer({
            apiKey: Redacted.make('key'),
            maxCompletionTokens: 2048
          }).pipe(
            Layer.provide(
              Layer.succeed(
                HttpClient.HttpClient,
                HttpClient.make(request =>
                  Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(json)))
                )
              )
            )
          )
        )
      )

      expect(events).toMatchObject([{ _tag: 'TextDelta', text: 'Hello' }, { _tag: 'Done' }])
    })
  )

  it.effect('chat: preserves provider reasoning, tool calls and usage', () =>
    Effect.gen(function* () {
      const events = yield* run(
        'chat-completions',
        sse(
          [
            { choices: [{ delta: { reasoning_content: 'Search first.' } }] },
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        id: call.id,
                        function: { name: tool.name, arguments: '{"query":"yolk"}' }
                      }
                    ]
                  }
                }
              ]
            },
            {
              choices: [{ delta: {}, finish_reason: 'tool_calls' }],
              usage: {
                prompt_tokens: 10,
                completion_tokens: 5,
                prompt_tokens_details: { cached_tokens: 2 },
                completion_tokens_details: { reasoning_tokens: 3 }
              }
            }
          ],
          true
        ),
        []
      )

      expect(events).toMatchObject([
        { _tag: 'ReasoningDelta', text: 'Search first.' },
        { _tag: 'ToolInputStart', id: 'call-1', name: 'mcp_Search' },
        { _tag: 'ToolInputDelta', id: 'call-1', delta: '{"query":"yolk"}' },
        { _tag: 'ToolCall', call },
        { _tag: 'Done', stopReason: 'tool_use' },
        {
          _tag: 'Usage',
          usage: {
            input: { total: 10, uncached: 8, cacheRead: 2 },
            output: { total: 5, reasoning: 3, text: 2 }
          }
        }
      ])
    })
  )

  it.effect('messages: parses native JSON tool names, reasoning and usage', () =>
    Effect.gen(function* () {
      const events = yield* run(
        'messages',
        Response.json({
          content: [
            { type: 'thinking', thinking: 'Search first.' },
            { type: 'tool_use', id: call.id, name: tool.name, input: call.params }
          ],
          stop_reason: 'tool_use',
          usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 2 }
        }),
        []
      )

      expect(events).toMatchObject([
        { _tag: 'ReasoningDelta', text: 'Search first.' },
        { _tag: 'ToolCall', call },
        { _tag: 'Done', stopReason: 'tool_use' },
        {
          _tag: 'Usage',
          usage: { input: { total: 12, uncached: 10, cacheRead: 2 }, output: { total: 5 } }
        }
      ])
    })
  )

  it.effect(
    'messages: streams split tool arguments and additive usage, ignoring terminal replays',
    () =>
      Effect.gen(function* () {
        const events = yield* run(
          'messages',
          sse([
            { type: 'message_start', message: { usage: { input_tokens: 10, output_tokens: 1 } } },
            {
              type: 'content_block_start',
              index: 0,
              content_block: { type: 'tool_use', id: call.id, name: tool.name }
            },
            {
              type: 'content_block_delta',
              index: 0,
              delta: { type: 'input_json_delta', partial_json: '{"query":' }
            },
            {
              type: 'content_block_delta',
              index: 0,
              delta: { type: 'input_json_delta', partial_json: '"yolk"}' }
            },
            { type: 'content_block_stop', index: 0 },
            {
              type: 'message_delta',
              delta: { stop_reason: 'tool_use' },
              usage: { output_tokens: 5 }
            },
            { type: 'message_stop' },
            { type: 'message_stop' }
          ]),
          []
        )

        expect(events.filter(Predicate.isTagged('ToolCall'))).toMatchObject([{ call }])
        expect(events.filter(Predicate.isTagged('Done'))).toHaveLength(1)
        expect(events.filter(Predicate.isTagged('Usage'))).toMatchObject([
          { usage: { input: { total: 10 }, output: { total: 1 } } },
          { usage: { input: { total: 0 }, output: { total: 4 } } }
        ])
      })
  )

  it.effect('responses: streams reasoning, tools, and usage without Codex auth', () =>
    Effect.gen(function* () {
      const events = yield* run(
        'responses',
        sse([
          { type: 'response.reasoning_summary_text.delta', delta: 'Search first.' },
          {
            type: 'response.output_item.done',
            item: {
              type: 'function_call',
              call_id: call.id,
              name: tool.name,
              arguments: '{"query":"yolk"}'
            }
          },
          {
            type: 'response.completed',
            response: {
              output: [],
              usage: {
                input_tokens: 10,
                output_tokens: 5,
                input_tokens_details: { cached_tokens: 2 },
                output_tokens_details: { reasoning_tokens: 3 }
              }
            }
          }
        ]),
        []
      )

      expect(events).toMatchObject([
        { _tag: 'ReasoningDelta', text: 'Search first.' },
        { _tag: 'ToolCall', call },
        { _tag: 'Done', stopReason: 'tool_use' },
        {
          _tag: 'Usage',
          usage: { input: { total: 10, cacheRead: 2 }, output: { total: 5, reasoning: 3 } }
        }
      ])
    })
  )

  for (const status of [
    'incomplete',
    'failed',
    'cancelled',
    'in_progress',
    'queued',
    null,
    undefined
  ]) {
    it.effect(`responses: rejects JSON without completed status (${status})`, () =>
      Effect.gen(function* () {
        const observedTags: Array<string> = []

        const error = yield* run(
          'responses',
          Response.json({
            status,
            incomplete_details: { reason: 'max_output_tokens' },
            output_text: 'partial',
            output: []
          }),
          [],
          input,
          {},
          observedTags
        ).pipe(Effect.flip)

        expect(error).toMatchObject({ cause: 'invalid_response', retryable: false })
        expect(observedTags).not.toContain('Done')
      })
    )
  }

  for (const stopReason of [null, '', '   ', undefined]) {
    it.effect(`messages: rejects JSON without a stop reason (${stopReason})`, () =>
      Effect.gen(function* () {
        const observedTags: Array<string> = []

        const error = yield* run(
          'messages',
          Response.json({
            content: [{ type: 'text', text: 'partial' }],
            stop_reason: stopReason
          }),
          [],
          input,
          {},
          observedTags
        ).pipe(Effect.flip)

        expect(error).toMatchObject({
          cause: 'invalid_response',
          responseIssue: 'missing_stop_reason',
          retryable: false
        })
        expect(observedTags).not.toContain('Done')
      })
    )
  }

  for (const protocol of ['messages', 'responses'] as const) {
    it.effect(`${protocol}: accepts completed JSON text responses`, () =>
      Effect.gen(function* () {
        const events = yield* run(
          protocol,
          Response.json(
            protocol === 'messages'
              ? { content: [{ type: 'text', text: 'Complete' }], stop_reason: 'end_turn' }
              : { status: 'completed', output_text: 'Complete', output: [] }
          ),
          []
        )

        expect(events).toMatchObject([
          { _tag: 'TextDelta', text: 'Complete' },
          { _tag: 'Done', stopReason: 'stop' }
        ])
      })
    )
  }

  it.effect('messages: rejects filtered output in JSON and SSE', () =>
    Effect.gen(function* () {
      for (const response of [
        Response.json({
          content: [{ type: 'text', text: 'filtered' }],
          stop_reason: 'content_filter'
        }),
        sse([
          { type: 'message_delta', delta: { stop_reason: 'content_filter' } },
          { type: 'message_stop' }
        ])
      ]) {
        const error = yield* run('messages', response, []).pipe(Effect.flip)
        expect(error).toMatchObject({ cause: 'invalid_response', retryable: false })
      }
    })
  )

  it.effect('chat: preserves stream diagnostics through Go error sanitization', () =>
    Effect.gen(function* () {
      const secret = 'sentinel-secret-token'

      const echoing = () =>
        Response.json(
          { choices: [{ message: { content: `echoes ${secret}` } }] },
          { status: 200, headers: { 'content-type': 'application/json' } }
        )

      const requests: Array<HttpClientRequest.HttpClientRequest> = []

      const error = yield* runQueued(
        'chat-completions',
        [echoing(), echoing()],
        requests,
        streamOnce(input)
      ).pipe(Effect.flip)

      expect(requests).toHaveLength(2)

      expect(error).toMatchObject({
        _tag: 'LLMError',
        cause: 'invalid_response',
        retryable: false,
        message: 'OpenCode Go invalid_response',
        provider: {
          provider: openCodeGoProviderId,
          kind: 'invalid_response',
          status: 200,
          providerCode: 'unexpected_content_type',
          stream: {
            protocol: 'chat-completions',
            responseFormat: 'json',
            receivedBytes: 0,
            bufferedChars: 0,
            outputStarted: false,
            terminalSeen: false
          }
        }
      })
      expect(error.message).not.toContain(secret)
      expect(JSON.stringify(error)).not.toContain(secret)
    })
  )

  it.effect('chat: preserves incomplete-stream diagnostics through Go sanitization', () =>
    Effect.gen(function* () {
      const frame = `data: ${JSON.stringify({ choices: [{ delta: { content: 'partial' } }] })}\n\n`
      const expectedBytes = new TextEncoder().encode(frame).byteLength

      const error = yield* run(
        'chat-completions',
        sse([{ choices: [{ delta: { content: 'partial' } }] }]),
        []
      ).pipe(Effect.flip)

      expect(error).toMatchObject({
        _tag: 'LLMError',
        cause: 'invalid_response',
        retryable: false,
        provider: {
          provider: openCodeGoProviderId,
          kind: 'invalid_response',
          providerCode: 'incomplete_stream',
          stream: {
            protocol: 'chat-completions',
            responseFormat: 'sse',
            receivedBytes: expectedBytes,
            bufferedChars: 0,
            outputStarted: true,
            terminalSeen: false
          }
        }
      })
    })
  )

  // Go requires `x-opencode-session`: Chat Completions refuse a request without one (400
  // `MissingSessionID`). A request with no session of its own gets a fresh one.
  // A stall before the first output times out under the first-event deadline (here the loop's,
  // `firstEventTimeoutMs`, which applies `withFirstEventDeadline`): the same request is sent once
  // more, under the same session (Go asks for a stable one per conversation).
  describe('first-event deadline', () => {
    const sessionOf = (request: HttpClientRequest.HttpClientRequest | undefined) =>
      request?.headers['x-opencode-session']

    const frame = (event: unknown, name?: string) =>
      `${name === undefined ? '' : `event: ${name}\n`}data: ${JSON.stringify(event)}\n\n`

    /**
     * What each protocol sends before any output: Chat Completions an empty role delta, Messages
     * `message_start` (with usage: Yolk emits a `Usage` event for it), a text block and a ping,
     * Responses `response.created`, `in_progress` and a reasoning item. None of it is output, so
     * none of it counts as the first event.
     */
    const envelopes: Readonly<Record<OpenCodeGoProtocol, ReadonlyArray<string>>> = {
      'chat-completions': [
        frame({ choices: [{ index: 0, delta: { role: 'assistant', content: '' } }] })
      ],
      messages: [
        frame(
          {
            type: 'message_start',
            message: {
              id: 'msg-1',
              type: 'message',
              role: 'assistant',
              content: [],
              model: 'opaque-model-id',
              usage: { input_tokens: 10, output_tokens: 1 }
            }
          },
          'message_start'
        ),
        frame(
          { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
          'content_block_start'
        ),
        frame({ type: 'ping' }, 'ping')
      ],
      responses: [
        frame(
          { type: 'response.created', response: { id: 'r', status: 'in_progress', output: [] } },
          'response.created'
        ),
        frame(
          {
            type: 'response.in_progress',
            response: { id: 'r', status: 'in_progress', output: [] }
          },
          'response.in_progress'
        ),
        frame(
          {
            type: 'response.output_item.added',
            output_index: 0,
            item: { id: 'rs-1', type: 'reasoning', summary: [] }
          },
          'response.output_item.added'
        )
      ]
    }

    /**
     * Headers and the envelope, then nothing: an upstream server that never answers. `cancelled`
     * records each body the client cancelled, which proves the stalled request was aborted.
     */
    const stalled = (protocol: OpenCodeGoProtocol, cancelled: Array<OpenCodeGoProtocol>) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start: controller => {
            for (const chunk of envelopes[protocol]) {
              controller.enqueue(new TextEncoder().encode(chunk))
            }
          },
          cancel: () => {
            cancelled.push(protocol)
          }
        }),
        { headers: { 'content-type': 'text/event-stream' } }
      )

    for (const protocol of protocols) {
      it.live(`${protocol}: a stream stalled after its envelope is aborted and sent again`, () =>
        Effect.gen(function* () {
          const requests: Array<HttpClientRequest.HttpClientRequest> = []
          const cancelled: Array<OpenCodeGoProtocol> = []

          const events = yield* runQueued(
            protocol,
            [stalled(protocol, cancelled), success(protocol)],
            requests,
            runLoop({
              messages: [UserMessage.make({ content: 'Hello' })],
              systemPrompt: 'Be brief.',
              tools: [],
              model: 'opaque-model-id',
              cacheKey: 'session-1'
            }).pipe(
              Stream.runCollect,
              Effect.provide(
                Layer.mergeAll(
                  ContextTransformer.identity,
                  LoopConfig.layer({
                    maxTurns: 5,
                    maxRetries: 2,
                    retryBaseDelayMs: 0,
                    toolConcurrency: 1,
                    firstEventTimeoutMs: 50
                  }),
                  Layer.succeed(ToolExecutor, ToolExecutor.of({ execute: () => Effect.never }))
                )
              )
            )
          )

          // The same request, under the same session; the stalled one's body was cancelled.
          expect(requests.map(sessionOf)).toEqual(['session-1', 'session-1'])
          expect(cancelled).toEqual([protocol])
          expect(Array.from(events).map(event => event._tag)).toContain('AgentEnd')
        })
      )
    }
  })

  // The wrapper's message is Yolk's own words: the provider, the cause and a failed response's
  // HTTP status. Never a provider's text (it can echo the prompt): `provider.kind` and
  // `provider.providerCode` carry the rest.
  describe('error message', () => {
    it.effect('names the cause and the HTTP status', () =>
      Effect.gen(function* () {
        const error = yield* run(
          'chat-completions',
          Response.json({ error: { message: 'private-upstream-text' } }, { status: 504 }),
          []
        ).pipe(Effect.flip)

        expect(error).toMatchObject({
          message: 'OpenCode Go provider_error: returned 504',
          provider: { provider: openCodeGoProviderId, kind: 'server_error', status: 504 }
        })
      })
    )

    it.effect("keeps none of a streamed error's text, only its code", () =>
      Effect.gen(function* () {
        const error = yield* run(
          'responses',
          sse([
            {
              type: 'response.failed',
              response: {
                error: {
                  code: 'server_error',
                  message: 'Rejected go-key, header Bearer abc.def, prompt private-upstream-text'
                }
              }
            }
          ]),
          []
        ).pipe(Effect.flip)

        expect(error).toMatchObject({
          message: 'OpenCode Go provider_error',
          provider: { provider: openCodeGoProviderId, providerCode: 'server_error' }
        })
      })
    )
  })

  describe('session header', () => {
    const sessionOf = (request: HttpClientRequest.HttpClientRequest | undefined) =>
      request?.headers['x-opencode-session']

    for (const protocol of protocols) {
      it.effect(`${protocol}: a request without a cache key gets its own session`, () =>
        Effect.gen(function* () {
          const requests: Array<HttpClientRequest.HttpClientRequest> = []

          yield* runQueued(
            protocol,
            [success(protocol), success(protocol)],
            requests,
            Effect.zip(streamOnce(input), streamOnce(input))
          )

          const [first, second] = requests.map(sessionOf)

          expect(first).toMatch(/\S/u)
          expect(second).toMatch(/\S/u)
          // Per request: no prompt cache across requests that name no session.
          expect(second).not.toBe(first)
        })
      )

      it.effect(`${protocol}: the cache key, then a host header, name the session`, () =>
        Effect.gen(function* () {
          const keyed: Array<HttpClientRequest.HttpClientRequest> = []
          const hosted: Array<HttpClientRequest.HttpClientRequest> = []

          yield* run(protocol, success(protocol), keyed, { ...input, cacheKey: 'session-1' })
          yield* run(protocol, success(protocol), hosted, input, {
            extraHeaders: { 'X-OpenCode-Session': 'host-session' }
          })

          expect(sessionOf(keyed[0])).toBe('session-1')
          expect(sessionOf(hosted[0])).toBe('host-session')
        })
      )
    }
  })

  describe('malformed response reroute', () => {
    const malformed = () =>
      new Response('data: upstream private detail\n\n', {
        headers: { 'content-type': 'text/event-stream' }
      })

    it.effect('chat: retries once under a fresh session before any output', () =>
      Effect.gen(function* () {
        const requests: Array<HttpClientRequest.HttpClientRequest> = []

        const events = yield* runQueued(
          'chat-completions',
          [malformed(), success('chat-completions')],
          requests,
          streamOnce({ ...input, cacheKey: 'session-1' })
        )

        expect(events).toMatchObject([{ _tag: 'TextDelta', text: 'Hello' }, { _tag: 'Done' }])
        expect(requests.map(request => request.headers['x-opencode-session'])).toEqual([
          'session-1',
          'session-1.reroute'
        ])
        expect(bodyOfRequest(requests[1])).toEqual(bodyOfRequest(requests[0]))
      })
    )

    it.effect('chat: reroutes the host session header when the request has no cache key', () =>
      Effect.gen(function* () {
        const requests: Array<HttpClientRequest.HttpClientRequest> = []

        yield* runQueued(
          'chat-completions',
          [malformed(), success('chat-completions')],
          requests,
          streamOnce(input),
          { extraHeaders: { 'X-OpenCode-Session': 'host-session' } }
        )

        expect(requests.map(request => request.headers['x-opencode-session'])).toEqual([
          'host-session',
          'host-session.reroute'
        ])
      })
    )

    it.effect('chat: reroutes the generated session of a request without one', () =>
      Effect.gen(function* () {
        const requests: Array<HttpClientRequest.HttpClientRequest> = []

        yield* runQueued(
          'chat-completions',
          [malformed(), success('chat-completions')],
          requests,
          streamOnce(input)
        )

        const [first, second] = requests.map(request => request.headers['x-opencode-session'])

        expect(first).toMatch(/\S/u)
        expect(second).toBe(`${first}.reroute`)
      })
    )

    it.effect('chat: propagates the second failure with its diagnostics', () =>
      Effect.gen(function* () {
        const requests: Array<HttpClientRequest.HttpClientRequest> = []

        const error = yield* runQueued(
          'chat-completions',
          [malformed(), malformed()],
          requests,
          streamOnce({ ...input, cacheKey: 'session-1' })
        ).pipe(Effect.flip)

        expect(error).toMatchObject({
          _tag: 'LLMError',
          cause: 'invalid_response',
          retryable: false,
          message: 'OpenCode Go invalid_response',
          provider: {
            provider: openCodeGoProviderId,
            kind: 'invalid_response',
            providerCode: 'invalid_stream_json',
            stream: { protocol: 'chat-completions', outputStarted: false }
          }
        })
        expect(JSON.stringify(error)).not.toContain('private detail')
        expect(requests).toHaveLength(2)
      })
    )

    it.effect('chat: never retries after output was emitted', () =>
      Effect.gen(function* () {
        const requests: Array<HttpClientRequest.HttpClientRequest> = []
        const observed: Array<string> = []

        const error = yield* runQueued(
          'chat-completions',
          [
            new Response(
              new ReadableStream({
                start(controller) {
                  const encoder = new TextEncoder()

                  controller.enqueue(
                    encoder.encode(
                      `data: ${JSON.stringify({ choices: [{ delta: { content: 'partial' } }] })}\n\n`
                    )
                  )
                  controller.enqueue(encoder.encode('data: upstream private detail\n\n'))
                  controller.close()
                }
              }),
              { headers: { 'content-type': 'text/event-stream' } }
            )
          ],
          requests,
          Effect.gen(function* () {
            const provider = yield* LLMProvider

            return yield* provider.stream({ ...input, cacheKey: 'session-1' }).pipe(
              Stream.tap(event => Effect.sync(() => observed.push(event._tag))),
              Stream.runCollect
            )
          })
        ).pipe(Effect.flip)

        expect(error).toMatchObject({ provider: { providerCode: 'invalid_stream_json' } })
        expect(observed).toEqual(['TextDelta'])
        expect(requests).toHaveLength(1)
      })
    )

    for (const finishReason of ['length', 'content_filter']) {
      it.effect(`chat: never retries the model decision ${finishReason}`, () =>
        Effect.gen(function* () {
          const requests: Array<HttpClientRequest.HttpClientRequest> = []

          const error = yield* runQueued(
            'chat-completions',
            [sse([{ choices: [{ delta: {}, finish_reason: finishReason }] }], true)],
            requests,
            streamOnce({ ...input, cacheKey: 'session-1' })
          ).pipe(Effect.flip)

          expect(error).toMatchObject({ provider: { providerCode: finishReason } })
          expect(requests).toHaveLength(1)
        })
      )
    }

    it.effect('chat: reroutes the session the transport sent when case variants repeat', () =>
      Effect.gen(function* () {
        const requests: Array<HttpClientRequest.HttpClientRequest> = []

        yield* runQueued(
          'chat-completions',
          [malformed(), success('chat-completions')],
          requests,
          streamOnce(input),
          { extraHeaders: { 'X-OpenCode-Session': 'first', 'x-opencode-session': 'last' } }
        )

        expect(requests.map(request => request.headers['x-opencode-session'])).toEqual([
          'last',
          'last.reroute'
        ])
      })
    )

    it.effect('messages: never retries uncoded stream rejections', () =>
      Effect.gen(function* () {
        const requests: Array<HttpClientRequest.HttpClientRequest> = []

        const error = yield* runQueued(
          'messages',
          [malformed()],
          requests,
          streamOnce({ ...input, cacheKey: 'session-1' })
        ).pipe(Effect.flip)

        expect(error).toMatchObject({ cause: 'invalid_response' })
        expect(requests).toHaveLength(1)
      })
    )

    it.effect('responses: retries once after a stream without its terminal event', () =>
      Effect.gen(function* () {
        const requests: Array<HttpClientRequest.HttpClientRequest> = []

        const events = yield* runQueued(
          'responses',
          [sse([{ type: 'response.created', response: {} }]), success('responses')],
          requests,
          streamOnce({ ...input, cacheKey: 'session-1' })
        )

        expect(events).toMatchObject([{ _tag: 'TextDelta', text: 'Hello' }, { _tag: 'Done' }])
        expect(requests.map(request => request.headers['x-opencode-session'])).toEqual([
          'session-1',
          'session-1.reroute'
        ])
      })
    )
  })

  it.effect('responses: sanitizes streamed errors that echo credentials', () =>
    Effect.gen(function* () {
      const error = yield* run(
        'responses',
        sse([
          {
            type: 'response.failed',
            response: {
              error: { code: 'invalid_api_key', message: 'Rejected go-key private-upstream-text' }
            }
          }
        ]),
        []
      ).pipe(Effect.flip)

      expect(error).toMatchObject({ provider: { provider: openCodeGoProviderId } })
      expect(error.message).not.toContain('go-key')
      expect(error.message).not.toContain('private-upstream-text')
    })
  )

  it.effect('messages: ignores malformed trailing frames in the same or separate chunks', () =>
    Effect.gen(function* () {
      const terminal = 'data: {"type":"message_stop"}\n\n'
      const malformed = 'data: {broken\n\n'

      for (const chunks of [[terminal + malformed], [terminal, malformed]]) {
        const response = new Response(
          new ReadableStream({
            start(controller) {
              for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk))
              controller.close()
            }
          })
        )

        const events = yield* run('messages', response, [])
        expect(events).toMatchObject([{ _tag: 'Done', stopReason: 'stop' }])
      }
    })
  )

  it.effect('never reports truncated output as completion', () =>
    Effect.gen(function* () {
      for (const protocol of protocols) {
        const response = Match.value(protocol).pipe(
          Match.when('chat-completions', () =>
            sse([{ choices: [{ delta: { content: 'partial' }, finish_reason: 'length' }] }])
          ),
          Match.when('messages', () =>
            sse([
              { type: 'message_delta', delta: { stop_reason: 'max_tokens' } },
              { type: 'message_stop' }
            ])
          ),
          Match.when('responses', () =>
            sse([
              {
                type: 'response.incomplete',
                response: { incomplete_details: { reason: 'max_output_tokens' } }
              }
            ])
          ),
          Match.exhaustive
        )

        const error = yield* run(protocol, response, []).pipe(Effect.flip)
        expect(error).toMatchObject({ cause: 'invalid_response', retryable: false })
      }
    })
  )

  it.effect('messages: rejects EOF without a terminal frame and classifies streamed errors', () =>
    Effect.gen(function* () {
      const eofError = yield* run(
        'messages',
        sse([
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'partial' } }
        ]),
        []
      ).pipe(Effect.flip)

      expect(eofError).toMatchObject({ cause: 'invalid_response', retryable: false })

      const error = yield* run(
        'messages',
        sse([
          { type: 'error', error: { type: 'overloaded_error', message: 'private-upstream-text' } }
        ]),
        []
      ).pipe(Effect.flip)

      expect(error).toMatchObject({
        retryable: true,
        provider: { provider: openCodeGoProviderId, kind: 'overloaded' }
      })
      expect(error.message).not.toContain('private-upstream-text')
    })
  )

  const lookup = ToolDef.make({
    name: 'lookup',
    description: 'Lookup',
    parameters: { type: 'object', properties: {} }
  })

  const lookupCall = ToolCall.make({ id: 'call-2', name: lookup.name, params: {} })

  const responsesOutputText = (text: string) => ({ type: 'output_text' as const, text })

  const responsesMessageItem = (text: string, phase?: 'commentary') => {
    const item = {
      type: 'message' as const,
      role: 'assistant' as const,
      content: [responsesOutputText(text)]
    }

    if (phase === undefined) {
      return item
    }

    return { ...item, phase }
  }

  const responsesFunctionCallItem = (current: ToolCall, args: string) => ({
    type: 'function_call' as const,
    call_id: current.id,
    name: current.name,
    arguments: args
  })

  const responsesReasoningItem = (text: string) => ({
    type: 'reasoning' as const,
    summary: [{ type: 'summary_text' as const, text }]
  })

  type ResponsesReplaySegment =
    | {
        readonly kind: 'text'
        readonly text: string
        readonly phase?: 'commentary'
      }
    | { readonly kind: 'call'; readonly call: ToolCall; readonly arguments: string }
    | { readonly kind: 'reasoning'; readonly text: string }

  const mixedOrderResponse = (
    segments: ReadonlyArray<ResponsesReplaySegment>,
    format: 'stream' | 'json' | 'completion-only' = 'stream'
  ) => {
    const events: Array<unknown> = []
    const output: Array<unknown> = []

    for (const segment of segments) {
      if (segment.kind === 'text') {
        const item = responsesMessageItem(segment.text, segment.phase)
        events.push({ type: 'response.output_text.delta', delta: segment.text })
        events.push({ type: 'response.output_item.done', item })
        output.push(item)
        continue
      }

      if (segment.kind === 'reasoning') {
        const item = responsesReasoningItem(segment.text)
        events.push({
          type: 'response.reasoning_summary_text.delta',
          delta: segment.text
        })
        events.push({ type: 'response.output_item.done', item })
        output.push(item)
        continue
      }

      const item = responsesFunctionCallItem(segment.call, segment.arguments)
      events.push({ type: 'response.output_item.done', item })
      output.push(item)
    }

    const response = {
      status: 'completed',
      output,
      output_text: segments
        .flatMap(segment => (segment.kind === 'text' ? [segment.text] : []))
        .join('')
    }

    const completed = { type: 'response.completed', response }

    if (format === 'json') {
      return Response.json(response)
    }

    return sse(format === 'completion-only' ? [completed] : [...events, completed])
  }

  const commentarySse = (
    text: string,
    calls: ReadonlyArray<{ readonly call: ToolCall; readonly arguments: string }>
  ) =>
    mixedOrderResponse([
      { kind: 'text', text, phase: 'commentary' },
      ...calls.map(current => ({
        kind: 'call' as const,
        call: current.call,
        arguments: current.arguments
      }))
    ])

  const replayAfterToolTurn = (
    assistantEvents: ReadonlyArray<LLMEvent>,
    results: ReadonlyArray<{ readonly call: ToolCall; readonly content: string }>,
    tools: ReadonlyArray<ToolDef>
  ): LLMRequest => ({
    ...input,
    tools,
    messages: [
      ...input.messages,
      accumulateAssistantMessage(assistantEvents),
      ...results.map(({ call: current, content }) =>
        ToolResultMessage.make({ toolCallId: current.id, content, isError: false })
      )
    ]
  })

  const streamThenReplay = (
    first: Response,
    firstRequest: LLMRequest,
    replayRequest: (events: ReadonlyArray<LLMEvent>) => LLMRequest
  ) => {
    const requests: Array<HttpClientRequest.HttpClientRequest> = []

    return runQueued(
      'responses',
      [first, success('responses')],
      requests,
      Effect.gen(function* () {
        const provider = yield* LLMProvider
        const firstEvents = yield* provider.stream(firstRequest).pipe(Stream.runCollect)

        yield* provider.stream(replayRequest(Array.from(firstEvents))).pipe(Stream.runCollect)

        return bodyOfRequest(requests[1])
      })
    )
  }

  const streamAccumulateReplay = (
    first: Response,
    firstRequest: LLMRequest,
    replayRequest: (events: ReadonlyArray<LLMEvent>) => LLMRequest
  ) => {
    const requests: Array<HttpClientRequest.HttpClientRequest> = []

    return runQueued(
      'responses',
      [first, success('responses')],
      requests,
      Effect.gen(function* () {
        const provider = yield* LLMProvider
        const firstEvents = yield* provider.stream(firstRequest).pipe(Stream.runCollect)
        const events = Array.from(firstEvents)

        yield* provider.stream(replayRequest(events)).pipe(Stream.runCollect)

        return {
          events,
          assistant: accumulateAssistantMessage(events),
          body: bodyOfRequest(requests[1])
        }
      })
    )
  }

  it.effect('responses: tags streamed commentary before a host tool call on the next request', () =>
    Effect.gen(function* () {
      const body = yield* streamThenReplay(
        commentarySse('I will search now.', [{ call, arguments: '{"query":"yolk"}' }]),
        { ...input, tools: [tool] },
        events => replayAfterToolTurn(events, [{ call, content: 'Found it' }], [tool])
      )

      expect(body.input).toEqual([
        { role: 'user', content: 'Hello' },
        {
          role: 'assistant',
          content: 'I will search now.',
          phase: 'commentary'
        },
        {
          type: 'function_call',
          call_id: call.id,
          name: tool.name,
          arguments: '{"query":"yolk"}'
        },
        {
          type: 'function_call_output',
          call_id: call.id,
          output: 'Found it'
        }
      ])
    })
  )

  it.effect(
    'responses: tags commentary once before parallel host tool calls and preserves pairing',
    () =>
      Effect.gen(function* () {
        const body = yield* streamThenReplay(
          commentarySse('I will search both.', [
            { call, arguments: '{"query":"yolk"}' },
            { call: lookupCall, arguments: '{}' }
          ]),
          { ...input, tools: [tool, lookup] },
          events =>
            replayAfterToolTurn(
              events,
              [
                { call, content: 'Found it' },
                { call: lookupCall, content: 'Looked up' }
              ],
              [tool, lookup]
            )
        )

        expect(body.input).toEqual([
          { role: 'user', content: 'Hello' },
          {
            role: 'assistant',
            content: 'I will search both.',
            phase: 'commentary'
          },
          {
            type: 'function_call',
            call_id: call.id,
            name: tool.name,
            arguments: '{"query":"yolk"}'
          },
          {
            type: 'function_call',
            call_id: lookupCall.id,
            name: lookup.name,
            arguments: '{}'
          },
          {
            type: 'function_call_output',
            call_id: call.id,
            output: 'Found it'
          },
          {
            type: 'function_call_output',
            call_id: lookupCall.id,
            output: 'Looked up'
          }
        ])
      })
  )

  for (const format of ['stream', 'json', 'completion-only'] as const) {
    it.effect(
      `responses ${format}: preserves text-call-text order and only tags pre-call text as commentary`,
      () =>
        Effect.gen(function* () {
          const result = yield* streamAccumulateReplay(
            mixedOrderResponse(
              [
                { kind: 'text', text: 'I will search now.', phase: 'commentary' },
                { kind: 'call', call, arguments: '{"query":"yolk"}' },
                { kind: 'text', text: 'Here is what I found.' }
              ],
              format
            ),
            { ...input, tools: [tool] },
            events => replayAfterToolTurn(events, [{ call, content: 'Found it' }], [tool])
          )

          expect(result.assistant.parts).toMatchObject([
            { _tag: 'Text', content: 'I will search now.' },
            { _tag: 'HostToolCall', call },
            { _tag: 'Text', content: 'Here is what I found.' }
          ])
          expect(result.body.input).toEqual([
            { role: 'user', content: 'Hello' },
            {
              role: 'assistant',
              content: 'I will search now.',
              phase: 'commentary'
            },
            {
              type: 'function_call',
              call_id: call.id,
              name: tool.name,
              arguments: '{"query":"yolk"}'
            },
            { role: 'assistant', content: 'Here is what I found.' },
            {
              type: 'function_call_output',
              call_id: call.id,
              output: 'Found it'
            }
          ])
          expect(JSON.stringify(result.body.input)).not.toContain('final_answer')
        })
    )

    it.effect(
      `responses ${format}: preserves interleaved calls and tags only text that precedes a later call`,
      () =>
        Effect.gen(function* () {
          const result = yield* streamAccumulateReplay(
            mixedOrderResponse(
              [
                { kind: 'text', text: 'I will search now.', phase: 'commentary' },
                { kind: 'reasoning', text: 'Plan the lookups.' },
                { kind: 'call', call, arguments: '{"query":"yolk"}' },
                { kind: 'text', text: 'Next I will look it up.', phase: 'commentary' },
                { kind: 'call', call: lookupCall, arguments: '{}' },
                { kind: 'text', text: 'Here is the answer.' }
              ],
              format
            ),
            { ...input, tools: [tool, lookup] },
            events =>
              replayAfterToolTurn(
                events,
                [
                  { call, content: 'Found it' },
                  { call: lookupCall, content: 'Looked up' }
                ],
                [tool, lookup]
              )
          )

          expect(result.assistant.parts).toMatchObject([
            { _tag: 'Text', content: 'I will search now.' },
            { _tag: 'Reasoning', text: 'Plan the lookups.' },
            { _tag: 'HostToolCall', call },
            { _tag: 'Text', content: 'Next I will look it up.' },
            { _tag: 'HostToolCall', call: lookupCall },
            { _tag: 'Text', content: 'Here is the answer.' }
          ])
          expect(result.body.input).toEqual([
            { role: 'user', content: 'Hello' },
            {
              role: 'assistant',
              content: 'I will search now.',
              phase: 'commentary'
            },
            {
              type: 'function_call',
              call_id: call.id,
              name: tool.name,
              arguments: '{"query":"yolk"}'
            },
            {
              role: 'assistant',
              content: 'Next I will look it up.',
              phase: 'commentary'
            },
            {
              type: 'function_call',
              call_id: lookupCall.id,
              name: lookup.name,
              arguments: '{}'
            },
            { role: 'assistant', content: 'Here is the answer.' },
            {
              type: 'function_call_output',
              call_id: call.id,
              output: 'Found it'
            },
            {
              type: 'function_call_output',
              call_id: lookupCall.id,
              output: 'Looked up'
            }
          ])
          expect(JSON.stringify(result.body.input)).not.toContain('Plan the lookups.')
          expect(JSON.stringify(result.body.input)).not.toContain('final_answer')
        })
    )
  }

  it.effect('responses: replays tool-only assistant turns without fabricated text', () =>
    Effect.gen(function* () {
      const body = yield* streamThenReplay(
        sse([
          {
            type: 'response.output_item.done',
            item: {
              type: 'function_call',
              call_id: call.id,
              name: tool.name,
              arguments: '{"query":"yolk"}'
            }
          },
          { type: 'response.completed', response: { output: [] } }
        ]),
        { ...input, tools: [tool] },
        events => replayAfterToolTurn(events, [{ call, content: 'Found it' }], [tool])
      )

      expect(body.input).toEqual([
        { role: 'user', content: 'Hello' },
        {
          type: 'function_call',
          call_id: call.id,
          name: tool.name,
          arguments: '{"query":"yolk"}'
        },
        {
          type: 'function_call_output',
          call_id: call.id,
          output: 'Found it'
        }
      ])
    })
  )

  it.effect('responses: omits phase when replaying a plain final answer', () =>
    Effect.gen(function* () {
      const body = yield* streamThenReplay(success('responses'), input, events => ({
        ...input,
        messages: [...input.messages, accumulateAssistantMessage(events)]
      }))

      expect(body.input).toEqual([
        { role: 'user', content: 'Hello' },
        { role: 'assistant', content: 'Hello' }
      ])
    })
  )

  for (const protocol of ['chat-completions', 'messages'] as const) {
    it.effect(`${protocol}: does not tag commentary phase on tool-preamble replay`, () =>
      Effect.gen(function* () {
        const requests: Array<HttpClientRequest.HttpClientRequest> = []
        yield* run(protocol, success(protocol), requests, {
          ...input,
          tools: [tool],
          messages: [
            ...input.messages,
            AssistantAgentMessage.make({
              parts: [
                AssistantTextPart.make({ content: 'I will search now.' }),
                HostToolCallPart.make({ call })
              ]
            }),
            ToolResultMessage.make({
              toolCallId: call.id,
              content: 'Found it',
              isError: false
            })
          ]
        })

        expect(JSON.stringify(bodyOf(requests))).not.toContain('"phase"')
      })
    )
  }
})

describe('OpenCode Go reasoning effort levels', () => {
  // Decoded as a host decodes a stored or submitted effort.
  const effort = (value: string) => Schema.decodeUnknownEffect(AgentReasoningEffort)(value)

  it.effect('chat-completions and responses pass none and max through', () =>
    Effect.gen(function* () {
      for (const value of ['none', 'max']) {
        const reasoningEffort = yield* effort(value)
        const chat: Array<HttpClientRequest.HttpClientRequest> = []
        const responses: Array<HttpClientRequest.HttpClientRequest> = []

        yield* run('chat-completions', success('chat-completions'), chat, {
          ...input,
          reasoningEffort
        })
        yield* run('responses', success('responses'), responses, { ...input, reasoningEffort })

        expect(bodyOf(chat)).toMatchObject({ reasoning_effort: value })
        expect(bodyOf(responses)).toMatchObject({ reasoning: { effort: value, summary: 'auto' } })
      }
    })
  )

  it.effect('messages sends max and rejects none before any request', () =>
    Effect.gen(function* () {
      const sent: Array<HttpClientRequest.HttpClientRequest> = []
      const rejected: Array<HttpClientRequest.HttpClientRequest> = []

      yield* run('messages', success('messages'), sent, {
        ...input,
        reasoningEffort: yield* effort('max')
      })

      const error = yield* run('messages', success('messages'), rejected, {
        ...input,
        reasoningEffort: yield* effort('none')
      }).pipe(Effect.flip)

      expect(bodyOf(sent)).toMatchObject({ output_config: { effort: 'max' } })
      expect(error).toMatchObject({
        _tag: 'LLMError',
        cause: 'validation_error',
        retryable: false,
        message: 'OpenCode Go does not support reasoning effort none'
      })
      expect(rejected).toHaveLength(0)
    })
  )
})

// A call's streamed input on each protocol (OpenCode Go runs all three): its deltas, joined, are
// the call's raw arguments, and a provider sends one `ToolInputDelta` per call per network read, so
// a large input is a few events per read, never one per fragment the model streamed.
describe('OpenCode Go streamed tool input', () => {
  /** An SSE body cut into network reads of `readBytes` (the last one shorter). */
  const readsOf = (events: ReadonlyArray<unknown>, readBytes: number, done = false) => {
    const text = [
      ...events.map(event => `data: ${JSON.stringify(event)}\n\n`),
      ...(done ? ['data: [DONE]\n\n'] : [])
    ].join('')

    const bytes = new TextEncoder().encode(text)
    const reads: Array<Uint8Array> = []

    for (let start = 0; start < bytes.length; start += readBytes) {
      reads.push(bytes.slice(start, start + readBytes))
    }

    const response = new Response(
      new ReadableStream({
        start(controller) {
          for (const read of reads) controller.enqueue(read)

          controller.close()
        }
      }),
      { headers: { 'content-type': 'text/event-stream' } }
    )

    return { response, reads: reads.length }
  }

  /** `text` as the model streams it: fragments of `size` characters. */
  const fragmentsOf = (text: string, size: number) =>
    Array.from({ length: Math.ceil(text.length / size) }, (_, index) =>
      text.slice(index * size, (index + 1) * size)
    )

  /** One call (`call-1`) whose arguments stream as `fragments`, then end, per protocol. */
  const streamedCall = (protocol: OpenCodeGoProtocol, fragments: ReadonlyArray<string>) => {
    const args = fragments.join('')

    switch (protocol) {
      case 'chat-completions':
        return {
          events: [
            {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      { index: 0, id: 'call-1', function: { name: tool.name, arguments: '' } }
                    ]
                  }
                }
              ]
            },
            ...fragments.map(fragment => ({
              choices: [
                { delta: { tool_calls: [{ index: 0, function: { arguments: fragment } }] } }
              ]
            })),
            { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }
          ],
          done: true
        }
      case 'messages':
        return {
          events: [
            {
              type: 'content_block_start',
              index: 0,
              content_block: { type: 'tool_use', id: 'call-1', name: tool.name }
            },
            ...fragments.map(fragment => ({
              type: 'content_block_delta',
              index: 0,
              delta: { type: 'input_json_delta', partial_json: fragment }
            })),
            { type: 'content_block_stop', index: 0 },
            { type: 'message_delta', delta: { stop_reason: 'tool_use' } },
            { type: 'message_stop' }
          ],
          done: false
        }
      case 'responses': {
        const item = {
          type: 'function_call',
          id: 'fc_1',
          call_id: 'call-1',
          name: tool.name,
          arguments: args
        }

        return {
          events: [
            {
              type: 'response.output_item.added',
              output_index: 0,
              item: { ...item, arguments: '' }
            },
            ...fragments.map(fragment => ({
              type: 'response.function_call_arguments.delta',
              output_index: 0,
              item_id: 'fc_1',
              delta: fragment
            })),
            { type: 'response.output_item.done', output_index: 0, item },
            { type: 'response.completed', response: { output: [item] } }
          ],
          done: false
        }
      }
    }
  }

  const joinedInput = (events: ReadonlyArray<LLMEvent>, id: string) =>
    events
      .flatMap(event =>
        Predicate.isTagged(event, 'ToolInputDelta') && event.id === id ? [event.delta] : []
      )
      .join('')

  const rawArguments = (events: ReadonlyArray<LLMEvent>, id: string) =>
    events.flatMap(event =>
      Predicate.isTagged(event, 'ToolCall') && event.call.id === id
        ? [JSON.stringify(event.call.params)]
        : []
    )

  for (const protocol of protocols) {
    it.effect(
      `${protocol}: a 100 KB input is a few deltas per read, joined its raw arguments`,
      () =>
        Effect.gen(function* () {
          const args = JSON.stringify({ query: 'x'.repeat(100 * 1024) })
          const fixture = streamedCall(protocol, fragmentsOf(args, 8))
          const { response, reads } = readsOf(fixture.events, 4096, fixture.done)

          const events = Array.from(yield* run(protocol, response, [], { ...input, tools: [tool] }))

          const deltas = events.filter(event => Predicate.isTagged(event, 'ToolInputDelta')).length

          // One delta per call per read at most (12,802 fragments here, one each before).
          expect(deltas).toBeLessThanOrEqual(reads)

          expect(joinedInput(events, 'call-1')).toBe(args)
          expect(rawArguments(events, 'call-1')).toEqual([args])
        })
    )
  }
})
