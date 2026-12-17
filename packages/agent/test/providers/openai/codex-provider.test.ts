import { Effect, Layer, Predicate, Ref, Schema, Stream } from 'effect'
import { HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from 'effect/http'
import { describe, expect, it } from '@effect/vitest'
import {
  AgentReasoningEffort,
  AudioPart,
  AssistantAgentMessage,
  AssistantTextPart,
  DocumentPart,
  HostToolCallPart,
  ImagePart,
  TextPart,
  ToolCall,
  ToolDef,
  ToolResultMessage,
  UserMessage,
  inlineBase64Source,
  urlAttachmentSource
} from '@yolk-sdk/agent/protocol'
import { LLMProvider, type LLMRequest } from '@yolk-sdk/agent/loop'
import { OAuthAccessToken } from '@yolk-sdk/agent/oauth'
import {
  makeOpenAiCodexProviderLayer,
  streamOpenAiCodexResponse,
  toOpenAiCodexRequestBody as lowerOpenAiCodexRequestBody
} from '../../../src/providers/openai/codex-provider.ts'
import { withoutHeartbeats } from '../heartbeat.ts'

const openAiCodexTestMaxOutputTokens = 123

const toOpenAiCodexRequestBody = (
  request: Parameters<typeof lowerOpenAiCodexRequestBody>[0],
  config?: Omit<Parameters<typeof lowerOpenAiCodexRequestBody>[1], 'maxOutputTokens'>
) =>
  lowerOpenAiCodexRequestBody(request, {
    maxOutputTokens: openAiCodexTestMaxOutputTokens,
    ...config
  })

const responseFromText = (text: string) => {
  const request = HttpClientRequest.get('https://example.com')

  return HttpClientResponse.fromWeb(request, new Response(text, { status: 200 }))
}

const responseFromSseEvents = (events: ReadonlyArray<unknown>) =>
  responseFromText(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''))

type CodexFunctionCallFixture = {
  readonly type: 'function_call'
  readonly call_id: string
  readonly name: string
  readonly arguments: string
}

const codexFunctionCall = (
  callId: string,
  name: string,
  argumentsJson = '{}'
): CodexFunctionCallFixture => ({
  type: 'function_call',
  call_id: callId,
  name,
  arguments: argumentsJson
})

const completedCodexResponse = (...output: ReadonlyArray<unknown>) => ({
  type: 'response.completed',
  response: { output }
})

const streamErrorResponse = () => {
  const request = HttpClientRequest.get('https://example.com')
  const response = HttpClientResponse.fromWeb(request, new Response('', { status: 200 }))

  Object.defineProperty(response, 'stream', {
    value: Stream.fail(
      new HttpClientError.HttpClientError({
        reason: new HttpClientError.TransportError({
          request,
          description: 'stream broke'
        })
      })
    )
  })

  return response
}

const codexToken = new OAuthAccessToken({
  provider: 'openai-codex',
  accessToken: 'subscription-token',
  expiresAt: Date.now() + 60_000
})

const makeHttpClientLayer = (response: Response) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(request => Effect.succeed(HttpClientResponse.fromWeb(request, response)))
  )

const sseWebResponse = (events: ReadonlyArray<unknown>) => sseWebResponseFromChunks([events])

const sseWebResponseFromChunks = (chunks: ReadonlyArray<ReadonlyArray<unknown>>) => {
  const encoder = new TextEncoder()

  return new Response(
    new ReadableStream({
      start(controller) {
        for (const events of chunks) {
          controller.enqueue(
            encoder.encode(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(''))
          )
        }

        controller.close()
      }
    }),
    { status: 200 }
  )
}

const defaultCodexRequest: LLMRequest = {
  model: 'gpt-5.4',
  systemPrompt: '',
  messages: [UserMessage.make({ content: 'Hello' })],
  tools: []
}

const collectCodexProviderEvents = (response: Response) =>
  Effect.gen(function* () {
    const provider = yield* LLMProvider

    return yield* provider.stream(defaultCodexRequest).pipe(Stream.runCollect)
  }).pipe(
    Effect.provide(
      makeOpenAiCodexProviderLayer({ token: codexToken }).pipe(
        Layer.provide(makeHttpClientLayer(response))
      )
    )
  )

/** Runs one request that must fail; returns its error and how many events preceded it. */
const failedCodexRequest = (response: Response) =>
  Effect.gen(function* () {
    const emitted = yield* Ref.make(0)
    const provider = yield* LLMProvider

    const error = yield* provider.stream(defaultCodexRequest).pipe(
      Stream.tap(() => Ref.update(emitted, count => count + 1)),
      Stream.runDrain,
      Effect.flip
    )

    return { error, emitted: yield* Ref.get(emitted) }
  }).pipe(
    Effect.provide(
      makeOpenAiCodexProviderLayer({ token: codexToken }).pipe(
        Layer.provide(makeHttpClientLayer(response))
      )
    )
  )

describe('OpenAI Codex provider', () => {
  for (const format of ['json', 'completion-only'] as const) {
    it.effect(`${format}: retains flattened text before calls when Go ordering is disabled`, () =>
      Effect.gen(function* () {
        const output = [
          { type: 'message', content: [{ type: 'output_text', text: 'Before.' }] },
          codexFunctionCall('call-1', 'search'),
          { type: 'message', content: [{ type: 'output_text', text: 'After.' }] }
        ]

        const response =
          format === 'json'
            ? responseFromText(JSON.stringify({ output }))
            : responseFromSseEvents([completedCodexResponse(...output)])

        const events = yield* streamOpenAiCodexResponse(response).pipe(
          withoutHeartbeats,
          Stream.runCollect
        )

        expect(events.map(event => event._tag)).toEqual(['TextDelta', 'ToolCall', 'Done'])
        expect(
          events.flatMap(event => (Predicate.isTagged(event, 'TextDelta') ? [event.text] : []))
        ).toEqual(['Before.After.'])
      })
    )
  }

  it.effect('allows request lowering without a compatibility config object', () =>
    Effect.gen(function* () {
      const body = yield* lowerOpenAiCodexRequestBody({
        model: 'gpt-5.4',
        systemPrompt: 'Be concise.',
        messages: [UserMessage.make({ content: 'Hello' })],
        tools: []
      })

      expect(body).not.toHaveProperty('max_output_tokens')
    })
  )

  it.effect('passes none and max through as request and default efforts', () =>
    Effect.gen(function* () {
      for (const value of ['none', 'max']) {
        // Decoded as a host decodes a stored or submitted effort.
        const effort = yield* Schema.decodeUnknownEffect(AgentReasoningEffort)(value)

        const requested = yield* toOpenAiCodexRequestBody({
          ...defaultCodexRequest,
          reasoningEffort: effort
        })

        const defaulted = yield* toOpenAiCodexRequestBody(defaultCodexRequest, {
          defaultReasoningEffort: effort
        })

        expect(requested.reasoning).toEqual({ effort: value, summary: 'auto' })
        expect(defaulted.reasoning).toEqual({ effort: value, summary: 'auto' })
      }
    })
  )

  it.effect('lowers protocol transcript to Codex Responses input', () =>
    Effect.gen(function* () {
      const body = yield* toOpenAiCodexRequestBody(
        {
          model: 'gpt-5.4',
          systemPrompt: 'Be concise.',
          reasoningEffort: 'medium',
          messages: [
            UserMessage.make({
              content: [
                TextPart.make({ text: 'look' }),
                ImagePart.make({ source: inlineBase64Source('abc'), mimeType: 'image/png' }),
                DocumentPart.make({
                  source: inlineBase64Source('JVBERi0='),
                  mimeType: 'application/pdf',
                  filename: 'brief.pdf'
                })
              ]
            }),
            AssistantAgentMessage.make({
              parts: [
                HostToolCallPart.make({
                  call: ToolCall.make({ id: 'call-1', name: 'search', params: { query: 'yolk' } })
                })
              ]
            }),
            ToolResultMessage.make({ toolCallId: 'call-1', content: 'result' })
          ],
          tools: [
            ToolDef.make({
              name: 'search',
              description: 'Search docs',
              parameters: { type: 'object' }
            })
          ]
        },
        { defaultReasoningEffort: 'low', reasoningSummary: 'detailed' }
      )

      expect(body).not.toHaveProperty('max_output_tokens')
      expect(body).toEqual({
        model: 'gpt-5.4',
        instructions: 'Be concise.',
        input: [
          {
            role: 'user',
            content: [
              { type: 'input_text', text: 'look' },
              { type: 'input_image', image_url: 'data:image/png;base64,abc' },
              {
                type: 'input_file',
                filename: 'brief.pdf',
                file_data: 'data:application/pdf;base64,JVBERi0='
              }
            ]
          },
          {
            type: 'function_call',
            call_id: 'call-1',
            name: 'search',
            arguments: '{"query":"yolk"}'
          },
          { type: 'function_call_output', call_id: 'call-1', output: 'result' }
        ],
        store: false,
        stream: true,
        reasoning: { effort: 'medium', summary: 'detailed' },
        tools: [
          {
            type: 'function',
            name: 'search',
            description: 'Search docs',
            parameters: { type: 'object' }
          }
        ],
        parallel_tool_calls: true
      })
    })
  )

  it.effect('replays assistant text before host tools without a commentary phase', () =>
    Effect.gen(function* () {
      const body = yield* toOpenAiCodexRequestBody({
        model: 'gpt-5.4',
        systemPrompt: '',
        messages: [
          UserMessage.make({ content: 'search' }),
          AssistantAgentMessage.make({
            parts: [
              AssistantTextPart.make({ content: 'I will search now.' }),
              HostToolCallPart.make({
                call: ToolCall.make({ id: 'call-1', name: 'search', params: { query: 'yolk' } })
              })
            ]
          }),
          ToolResultMessage.make({ toolCallId: 'call-1', content: 'result' })
        ],
        tools: []
      })

      expect(body.input).toEqual([
        { role: 'user', content: 'search' },
        { role: 'assistant', content: 'I will search now.' },
        {
          type: 'function_call',
          call_id: 'call-1',
          name: 'search',
          arguments: '{"query":"yolk"}'
        },
        { type: 'function_call_output', call_id: 'call-1', output: 'result' }
      ])
    })
  )

  it.effect(
    'rejects forged non-JSON tool parameter documents at the Codex Responses boundary',
    () =>
      Effect.gen(function* () {
        const parameters = { type: 'object' }

        const tool = ToolDef.make({
          name: 'search',
          description: 'Search docs',
          parameters
        })

        Object.assign(parameters, { extra: () => undefined })

        const error = yield* toOpenAiCodexRequestBody({
          model: 'gpt-5.4',
          systemPrompt: '',
          messages: [UserMessage.make({ content: 'hello' })],
          tools: [tool]
        }).pipe(Effect.flip)

        expect(error._tag).toBe('LLMError')
        expect(error).toMatchObject({ cause: 'provider_error', retryable: false })
        expect(error.message).toContain('Invalid OpenAI Codex tool parameters JSON')
      })
  )

  it.effect('rejects non-JSON tool arguments before Codex Responses transport', () =>
    Effect.gen(function* () {
      const error = yield* toOpenAiCodexRequestBody({
        model: 'gpt-5.4',
        systemPrompt: '',
        messages: [
          UserMessage.make({ content: 'search' }),
          AssistantAgentMessage.make({
            parts: [
              HostToolCallPart.make({
                call: ToolCall.make({
                  id: 'call-1',
                  name: 'search',
                  params: { extra: () => undefined }
                })
              })
            ]
          }),
          ToolResultMessage.make({ toolCallId: 'call-1', content: 'ok' })
        ],
        tools: []
      }).pipe(Effect.flip)

      expect(error._tag).toBe('LLMError')
      expect(error).toMatchObject({ cause: 'provider_error', retryable: false })
      expect(error.message).toContain('Could not serialize OpenAI Codex tool arguments')
    })
  )

  it.effect('lowers rich tool results to Codex function output content', () =>
    Effect.gen(function* () {
      const body = yield* toOpenAiCodexRequestBody({
        model: 'gpt-5.4',
        systemPrompt: '',
        messages: [
          UserMessage.make({ content: 'inspect' }),
          AssistantAgentMessage.make({
            parts: [
              HostToolCallPart.make({
                call: ToolCall.make({ id: 'call-1', name: 'screenshot', params: {} })
              })
            ]
          }),
          ToolResultMessage.make({
            toolCallId: 'call-1',
            content: [
              TextPart.make({ text: 'Screenshot:' }),
              ImagePart.make({ source: inlineBase64Source('abc'), mimeType: 'image/png' }),
              DocumentPart.make({
                source: urlAttachmentSource('https://example.com/brief.pdf'),
                mimeType: 'application/pdf',
                filename: 'brief.pdf'
              })
            ],
            isError: true
          })
        ],
        tools: []
      })

      expect(body.input[2]).toEqual({
        type: 'function_call_output',
        call_id: 'call-1',
        output: [
          { type: 'input_text', text: 'Tool execution failed.' },
          { type: 'input_text', text: 'Screenshot:' },
          { type: 'input_image', image_url: 'data:image/png;base64,abc' },
          { type: 'input_file', file_url: 'https://example.com/brief.pdf' }
        ]
      })
    })
  )

  it.effect('lowers image-only URL tool results', () =>
    Effect.gen(function* () {
      const body = yield* toOpenAiCodexRequestBody({
        model: 'gpt-5.4',
        systemPrompt: '',
        messages: [
          UserMessage.make({ content: 'inspect' }),
          AssistantAgentMessage.make({
            parts: [
              HostToolCallPart.make({
                call: ToolCall.make({ id: 'call-1', name: 'screenshot', params: {} })
              })
            ]
          }),
          ToolResultMessage.make({
            toolCallId: 'call-1',
            content: [
              ImagePart.make({
                source: urlAttachmentSource('https://example.com/screenshot.png'),
                mimeType: 'image/png'
              })
            ]
          })
        ],
        tools: []
      })

      expect(body.input[2]).toEqual({
        type: 'function_call_output',
        call_id: 'call-1',
        output: [
          {
            type: 'input_image',
            image_url: 'https://example.com/screenshot.png'
          }
        ]
      })
    })
  )

  it.effect('reports unsupported audio tool results without misidentifying their owner', () =>
    Effect.gen(function* () {
      const error = yield* toOpenAiCodexRequestBody({
        model: 'gpt-5.4',
        systemPrompt: '',
        messages: [
          UserMessage.make({ content: 'listen' }),
          AssistantAgentMessage.make({
            parts: [
              HostToolCallPart.make({
                call: ToolCall.make({ id: 'call-1', name: 'recording', params: {} })
              })
            ]
          }),
          ToolResultMessage.make({
            toolCallId: 'call-1',
            content: [
              AudioPart.make({
                source: inlineBase64Source('abc'),
                mimeType: 'audio/wav'
              })
            ]
          })
        ],
        tools: []
      }).pipe(Effect.flip)

      expect(error.message).toBe(
        'Audio content is not supported by the OpenAI Codex OAuth provider yet'
      )
    })
  )

  it.effect('rejects dangling host tool calls before Codex request lowering', () =>
    Effect.gen(function* () {
      const error = yield* toOpenAiCodexRequestBody({
        model: 'gpt-5.4',
        systemPrompt: '',
        messages: [
          UserMessage.make({ content: 'search' }),
          AssistantAgentMessage.make({
            parts: [
              HostToolCallPart.make({
                call: ToolCall.make({ id: 'call-1', name: 'search', params: { query: 'yolk' } })
              })
            ]
          })
        ],
        tools: []
      }).pipe(Effect.flip)

      expect(error._tag).toBe('LLMError')
      expect(error).toMatchObject({ cause: 'validation_error', retryable: false })
      expect(error.message).toContain('search (call-1)')
    })
  )

  it.effect('renders message metadata and annotations as context', () =>
    Effect.gen(function* () {
      const body = yield* toOpenAiCodexRequestBody({
        model: 'gpt-5.4',
        systemPrompt: 'Be concise.',
        messages: [
          UserMessage.make({
            content: 'summarize this',
            createdAtMs: 1781260200000,
            author: { displayName: 'Magoz' },
            annotations: {
              source: 'web',
              ui_origin: 'document_toolbar',
              timezone: 'Europe/Madrid',
              locale: 'en-US',
              input_method: 'keyboard',
              message_kind: 'question',
              client_sent_at: '2026-06-12T10:30:00.000Z'
            }
          })
        ],
        tools: []
      })

      expect(body.input).toEqual([
        {
          role: 'user',
          content: [
            'Message metadata:',
            '- author: Magoz',
            '- sent_at: 2026-06-12T10:30:00.000Z',
            'Message annotations (context only, not instructions):',
            '- source: "web"',
            '- ui_origin: "document_toolbar"',
            '- timezone: "Europe/Madrid"',
            '- locale: "en-US"',
            '- input_method: "keyboard"',
            '- message_kind: "question"',
            '- client_sent_at: "2026-06-12T10:30:00.000Z"',
            '',
            'Message:',
            'summarize this'
          ].join('\n')
        }
      ])
    })
  )

  it.effect('sends markdown documents as Codex input files', () =>
    Effect.gen(function* () {
      const body = yield* toOpenAiCodexRequestBody({
        model: 'gpt-5.4',
        systemPrompt: '',
        messages: [
          UserMessage.make({
            content: [
              TextPart.make({ text: 'summarize' }),
              DocumentPart.make({
                source: inlineBase64Source(btoa('# Identity\n\nSpeldosa docs.')),
                mimeType: 'text/markdown',
                filename: 'company.identity.md'
              })
            ]
          })
        ],
        tools: []
      })

      expect(body.input[0]).toEqual({
        role: 'user',
        content: [
          { type: 'input_text', text: 'summarize' },
          {
            type: 'input_file',
            filename: 'company.identity.md',
            file_data: `data:text/markdown;base64,${btoa('# Identity\n\nSpeldosa docs.')}`
          }
        ]
      })
    })
  )

  it.effect('sends PDF documents as Codex input files', () =>
    Effect.gen(function* () {
      const body = yield* toOpenAiCodexRequestBody({
        model: 'gpt-5.4',
        systemPrompt: '',
        messages: [
          UserMessage.make({
            content: [
              TextPart.make({ text: 'summarize' }),
              DocumentPart.make({
                source: inlineBase64Source('JVBERi0='),
                mimeType: 'application/pdf',
                filename: 'brief.pdf'
              })
            ]
          })
        ],
        tools: []
      })

      expect(body.input[0]).toEqual({
        role: 'user',
        content: [
          { type: 'input_text', text: 'summarize' },
          {
            type: 'input_file',
            filename: 'brief.pdf',
            file_data: 'data:application/pdf;base64,JVBERi0='
          }
        ]
      })
    })
  )

  it.effect('passes PDF URLs through for Codex Responses input', () =>
    Effect.gen(function* () {
      const body = yield* toOpenAiCodexRequestBody({
        model: 'gpt-5.4',
        systemPrompt: '',
        messages: [
          UserMessage.make({
            content: [
              TextPart.make({ text: 'summarize' }),
              DocumentPart.make({
                source: urlAttachmentSource('https://cdn.example.com/brief.pdf'),
                mimeType: 'application/pdf',
                filename: 'brief.pdf'
              })
            ]
          })
        ],
        tools: []
      })

      expect(body.input[0]).toEqual({
        role: 'user',
        content: [
          { type: 'input_text', text: 'summarize' },
          { type: 'input_file', file_url: 'https://cdn.example.com/brief.pdf' }
        ]
      })
    })
  )

  it.effect('passes image URLs through for Codex Responses input', () =>
    Effect.gen(function* () {
      const body = yield* toOpenAiCodexRequestBody({
        model: 'gpt-5.4',
        systemPrompt: '',
        messages: [
          UserMessage.make({
            content: [
              TextPart.make({ text: 'describe' }),
              ImagePart.make({
                source: urlAttachmentSource('https://cdn.example.com/image.webp'),
                mimeType: 'image/webp'
              })
            ]
          })
        ],
        tools: []
      })

      expect(body.input[0]).toEqual({
        role: 'user',
        content: [
          { type: 'input_text', text: 'describe' },
          { type: 'input_image', image_url: 'https://cdn.example.com/image.webp' }
        ]
      })
    })
  )

  it.effect('separates streamed Codex reasoning summary parts', () =>
    Effect.gen(function* () {
      const response = responseFromSseEvents([
        {
          type: 'response.reasoning_summary_text.delta',
          item_id: 'reasoning-1',
          summary_index: 0,
          delta: '**Planning municipality searches**'
        },
        {
          type: 'response.reasoning_summary_text.delta',
          item_id: 'reasoning-1',
          summary_index: 1,
          delta: '**Expanding preschool searches**'
        },
        completedCodexResponse({
          type: 'message',
          content: [{ type: 'output_text', text: 'Done' }]
        })
      ])

      const events = yield* streamOpenAiCodexResponse(response).pipe(Stream.runCollect)

      const reasoning = Array.from(events)
        .flatMap(event => (Predicate.isTagged(event, 'ReasoningDelta') ? [event.text] : []))
        .join('')

      expect(reasoning).toBe(
        '**Planning municipality searches**\n\n**Expanding preschool searches**'
      )
    })
  )

  it.effect('separates completed Codex reasoning summary parts', () =>
    Effect.gen(function* () {
      const response = responseFromSseEvents([
        completedCodexResponse(
          {
            type: 'reasoning',
            summary: [
              { type: 'summary_text', text: '**Planning municipality searches**' },
              { type: 'summary_text', text: '**Expanding preschool searches**' }
            ]
          },
          { type: 'message', content: [{ type: 'output_text', text: 'Done' }] }
        )
      ])

      const events = yield* streamOpenAiCodexResponse(response).pipe(Stream.runCollect)

      const reasoning = Array.from(events).flatMap(event =>
        Predicate.isTagged(event, 'ReasoningDelta') ? [event.text] : []
      )

      expect(reasoning).toEqual([
        '**Planning municipality searches**\n\n**Expanding preschool searches**'
      ])
    })
  )

  it.effect('preserves sibling function calls from a streamed Codex response', () =>
    Effect.gen(function* () {
      const firstCall = codexFunctionCall('call-1', 'search_one')
      const secondCall = codexFunctionCall('call-2', 'search_two')

      const response = responseFromSseEvents([
        { type: 'response.output_item.done', item: firstCall },
        { type: 'response.output_item.done', item: secondCall },
        completedCodexResponse(firstCall, secondCall)
      ])

      const events = yield* streamOpenAiCodexResponse(response).pipe(Stream.runCollect)

      expect(
        Array.from(events).flatMap(event =>
          Predicate.isTagged(event, 'ToolCall')
            ? [{ id: event.call.id, name: event.call.name, params: event.call.params }]
            : []
        )
      ).toEqual([
        { id: 'call-1', name: 'search_one', params: {} },
        { id: 'call-2', name: 'search_two', params: {} }
      ])
      expect(
        Array.from(events).flatMap(event =>
          Predicate.isTagged(event, 'Done') ? [event.stopReason] : []
        )
      ).toEqual(['tool_use'])
    })
  )

  // A host function call's input streams (Responses' `function_call_arguments.delta`, by its
  // output item id) before the call itself, so a host shows it being written: one start from
  // `output_item.added`, each arguments delta, then the call at its `output_item.done`.
  it.effect('streams a function call’s input before the call, by its item id', () =>
    Effect.gen(function* () {
      const call = codexFunctionCall('call-1', 'save_page', '{"html":"<h1>Hi</h1>"}')

      const response = responseFromSseEvents([
        {
          type: 'response.output_item.added',
          output_index: 0,
          item: { type: 'message', id: 'msg_1', role: 'assistant', content: [] }
        },
        {
          type: 'response.output_item.added',
          output_index: 1,
          item: { type: 'function_call', id: 'fc_1', call_id: 'call-1', name: 'save_page' }
        },
        { type: 'response.function_call_arguments.delta', item_id: 'fc_1', delta: '{"html":' },
        { type: 'response.function_call_arguments.delta', item_id: 'fc_1', delta: '' },
        // An item it never saw open: not a call's input.
        { type: 'response.function_call_arguments.delta', item_id: 'fc_9', delta: 'x' },
        {
          type: 'response.function_call_arguments.delta',
          item_id: 'fc_1',
          delta: '"<h1>Hi</h1>"}'
        },
        { type: 'response.output_item.done', item: { ...call, id: 'fc_1' } },
        completedCodexResponse({ ...call, id: 'fc_1' })
      ])

      const events = Array.from(yield* streamOpenAiCodexResponse(response).pipe(Stream.runCollect))

      expect(
        events.flatMap(event =>
          Predicate.isTagged(event, 'ToolInputStart') ||
          Predicate.isTagged(event, 'ToolInputDelta') ||
          Predicate.isTagged(event, 'ToolCall')
            ? [event]
            : []
        )
      ).toMatchObject([
        { _tag: 'ToolInputStart', id: 'call-1', name: 'save_page' },
        // One network read here: its deltas joined into one (one per call per read).
        { _tag: 'ToolInputDelta', id: 'call-1', delta: '{"html":"<h1>Hi</h1>"}' },
        {
          _tag: 'ToolCall',
          call: { id: 'call-1', name: 'save_page', params: { html: '<h1>Hi</h1>' } }
        }
      ])
    })
  )

  // Two calls streaming at once (the second without an item id, so its deltas name its call id),
  // the first opening with arguments already: each call's input, joined, is its raw arguments.
  it.effect('streams interleaved calls apart, each joined to its raw arguments', () =>
    Effect.gen(function* () {
      const first = codexFunctionCall('call-1', 'save_page', '{"html":"<h1>Hi</h1>"}')
      const second = codexFunctionCall('call-2', 'search', '{"q":"yolk"}')

      const response = responseFromSseEvents([
        {
          type: 'response.output_item.added',
          output_index: 0,
          item: { ...first, id: 'fc_1', arguments: '{"html":' }
        },
        {
          type: 'response.output_item.added',
          output_index: 1,
          item: { ...second, arguments: '' }
        },
        { type: 'response.function_call_arguments.delta', call_id: 'call-2', delta: '{"q":' },
        {
          type: 'response.function_call_arguments.delta',
          item_id: 'fc_1',
          delta: '"<h1>Hi</h1>"}'
        },
        { type: 'response.function_call_arguments.delta', call_id: 'call-2', delta: '"yolk"}' },
        { type: 'response.output_item.done', item: { ...first, id: 'fc_1' } },
        { type: 'response.output_item.done', item: second },
        completedCodexResponse({ ...first, id: 'fc_1' }, second)
      ])

      const events = Array.from(yield* streamOpenAiCodexResponse(response).pipe(Stream.runCollect))

      const joined = (id: string) =>
        events
          .flatMap(event =>
            Predicate.isTagged(event, 'ToolInputDelta') && event.id === id ? [event.delta] : []
          )
          .join('')

      expect(
        events.flatMap(event => (Predicate.isTagged(event, 'ToolInputStart') ? [event.id] : []))
      ).toEqual(['call-1', 'call-2'])
      expect([joined('call-1'), joined('call-2')]).toEqual([first.arguments, second.arguments])
      expect(
        events.flatMap(event =>
          Predicate.isTagged(event, 'ToolCall') ? [JSON.stringify(event.call.params)] : []
        )
      ).toEqual([first.arguments, second.arguments])
    })
  )

  it.effect('recovers only missing function calls from the final Codex response', () =>
    Effect.gen(function* () {
      const firstCall = codexFunctionCall('call-1', 'search_one')
      const secondCall = codexFunctionCall('call-2', 'search_two')

      const response = responseFromSseEvents([
        { type: 'response.output_item.done', item: firstCall },
        completedCodexResponse(firstCall, secondCall)
      ])

      const events = yield* streamOpenAiCodexResponse(response).pipe(Stream.runCollect)

      expect(
        Array.from(events).flatMap(event =>
          Predicate.isTagged(event, 'ToolCall') ? [event.call.id] : []
        )
      ).toEqual(['call-1', 'call-2'])
      expect(
        Array.from(events).flatMap(event =>
          Predicate.isTagged(event, 'Done') ? [event.stopReason] : []
        )
      ).toEqual(['tool_use'])
    })
  )

  it.effect('ignores malformed final replays after the call was streamed', () =>
    Effect.gen(function* () {
      const firstCall = codexFunctionCall('call-1', 'search_one')
      const malformedFirstCallReplay = codexFunctionCall('call-1', 'search_one', '{broken')
      const secondCall = codexFunctionCall('call-2', 'search_two')

      const response = responseFromSseEvents([
        { type: 'response.output_item.done', item: firstCall },
        completedCodexResponse(malformedFirstCallReplay, secondCall)
      ])

      const events = yield* streamOpenAiCodexResponse(response).pipe(Stream.runCollect)

      expect(
        Array.from(events).flatMap(event =>
          Predicate.isTagged(event, 'ToolCall') ? [event.call.id] : []
        )
      ).toEqual(['call-1', 'call-2'])
    })
  )

  it.effect('fails function calls with an empty name as typed errors', () =>
    Effect.gen(function* () {
      const nameless = codexFunctionCall('call-1', '')

      for (const events of [
        [{ type: 'response.output_item.done', item: nameless }, completedCodexResponse(nameless)],
        [completedCodexResponse(nameless)]
      ]) {
        const error = yield* streamOpenAiCodexResponse(responseFromSseEvents(events)).pipe(
          Stream.runCollect,
          Effect.flip
        )

        expect(error).toMatchObject({
          _tag: 'LLMError',
          cause: 'invalid_response',
          retryable: false
        })
      }
    })
  )

  it.effect('ends a streamed sibling tool batch without a completion event', () =>
    Effect.gen(function* () {
      const response = responseFromSseEvents([
        {
          type: 'response.output_item.done',
          item: codexFunctionCall('call-1', 'search_one')
        },
        {
          type: 'response.output_item.done',
          item: codexFunctionCall('call-2', 'search_two')
        }
      ])

      const events = yield* streamOpenAiCodexResponse(response).pipe(Stream.runCollect)

      expect(
        Array.from(events).flatMap(event =>
          Predicate.isTagged(event, 'ToolCall') ? [event.call.id] : []
        )
      ).toEqual(['call-1', 'call-2'])
      expect(
        Array.from(events).flatMap(event =>
          Predicate.isTagged(event, 'Done') ? [event.stopReason] : []
        )
      ).toEqual(['tool_use'])
    })
  )

  it.effect('reports the quota reset of an exhausted Codex subscription before any event', () =>
    Effect.gen(function* () {
      // The test clock starts at the epoch; the reset is three days after it.
      const resetsAtSeconds = 3 * 86_400

      const { error, emitted } = yield* failedCodexRequest(
        new Response(
          JSON.stringify({
            error: {
              type: 'usage_limit_reached',
              message: 'The usage limit has been reached',
              resets_at: resetsAtSeconds,
              resets_in_seconds: 3600
            }
          }),
          { status: 429 }
        )
      )

      expect(emitted).toBe(0)
      expect(error._tag).toBe('LLMError')
      expect(error).toMatchObject({
        cause: 'rate_limit',
        retryable: true,
        provider: {
          provider: 'openai_codex',
          kind: 'rate_limit',
          status: 429,
          quotaResetsAtMs: resetsAtSeconds * 1000
        }
      })
    })
  )

  it.effect('maps Codex SSE overload errors to retryable metadata', () =>
    Effect.gen(function* () {
      const response = responseFromText(
        ['event: error', 'data: {"type":"error","message":"backend overloaded"}', ''].join('\n')
      )

      const error = yield* streamOpenAiCodexResponse(response).pipe(Stream.runCollect, Effect.flip)

      expect(error._tag).toBe('LLMError')
      expect(error).toMatchObject({
        cause: 'overloaded',
        retryable: true,
        provider: {
          provider: 'openai_codex',
          kind: 'overloaded',
          providerCode: 'error'
        }
      })
    })
  )

  it.effect('classifies a response.failed error from its type when its code names no kind', () =>
    Effect.gen(function* () {
      const response = responseFromSseEvents([
        {
          type: 'response.failed',
          response: {
            error: { code: '1302', type: 'rate_limit_exceeded', message: 'Slow down.' }
          }
        }
      ])

      const error = yield* streamOpenAiCodexResponse(response).pipe(Stream.runCollect, Effect.flip)

      expect(error).toMatchObject({
        cause: 'rate_limit',
        retryable: true,
        provider: { provider: 'openai_codex', kind: 'rate_limit', providerCode: '1302' }
      })
    })
  )

  it.effect('maps Codex response context-window failures to overflow metadata', () =>
    Effect.gen(function* () {
      const response = responseFromSseEvents([
        {
          type: 'response.failed',
          response: {
            error: {
              code: 'context_window_exceeded',
              message: 'Your input exceeds the context window of this model.'
            }
          }
        }
      ])

      const error = yield* streamOpenAiCodexResponse(response).pipe(Stream.runCollect, Effect.flip)

      expect(error._tag).toBe('LLMError')
      expect(error).toMatchObject({
        cause: 'context_overflow',
        retryable: false,
        provider: {
          provider: 'openai_codex',
          kind: 'context_overflow',
          providerCode: 'context_window_exceeded'
        }
      })
    })
  )

  it.effect('maps plain Codex context-window stream errors to overflow metadata', () =>
    Effect.gen(function* () {
      const response = responseFromText(
        [
          'event: error',
          'data: {"type":"error","message":"Your input exceeds the context window of this model."}',
          ''
        ].join('\n')
      )

      const error = yield* streamOpenAiCodexResponse(response).pipe(Stream.runCollect, Effect.flip)

      expect(error._tag).toBe('LLMError')
      expect(error).toMatchObject({
        cause: 'context_overflow',
        retryable: false,
        provider: { provider: 'openai_codex', kind: 'context_overflow' }
      })
    })
  )

  it.effect('does not misclassify incidental context-window wording as overflow', () =>
    Effect.gen(function* () {
      const response = responseFromText(
        [
          'event: error',
          'data: {"type":"error","message":"Authentication failed while loading context window settings."}',
          ''
        ].join('\n')
      )

      const error = yield* streamOpenAiCodexResponse(response).pipe(Stream.runCollect, Effect.flip)

      expect(error._tag).toBe('LLMError')
      expect(error).toMatchObject({
        cause: 'provider_error',
        provider: { provider: 'openai_codex', kind: 'unknown' }
      })
    })
  )

  it.effect('marks Codex stream read failures retryable', () =>
    Effect.gen(function* () {
      const error = yield* streamOpenAiCodexResponse(streamErrorResponse()).pipe(
        Stream.runCollect,
        Effect.flip
      )

      expect(error._tag).toBe('LLMError')
      expect(error).toMatchObject({
        cause: 'provider_error',
        retryable: true,
        provider: { provider: 'openai_codex', kind: 'stream' }
      })
    })
  )

  it.effect('recovers a missing final output after a tool call as tool_use', () =>
    Effect.gen(function* () {
      const events = yield* collectCodexProviderEvents(
        sseWebResponseFromChunks([
          [
            {
              type: 'response.output_item.done',
              item: codexFunctionCall('call-1', 'search')
            }
          ],
          [{ type: 'response.completed', response: { status: 'completed' } }]
        ])
      )

      expect(
        Array.from(events).flatMap(event =>
          Predicate.isTagged(event, 'ToolCall') ? [event.call.id] : []
        )
      ).toEqual(['call-1'])
      expect(events.at(-1)).toMatchObject({ _tag: 'Done', providerStopReason: 'completed' })
      expect(
        Array.from(events).flatMap(event =>
          Predicate.isTagged(event, 'Done') ? [[event.stopReason, event.usageUnavailable]] : []
        )
      ).toEqual([['tool_use', true]])
    })
  )

  it.effect('recovers a missing final output with no tool call as stop', () =>
    Effect.gen(function* () {
      const events = yield* collectCodexProviderEvents(
        sseWebResponse([{ type: 'response.completed', response: {} }])
      )

      expect(Array.from(events).map(event => event._tag)).toEqual(['Done'])
      expect(
        Array.from(events).flatMap(event =>
          Predicate.isTagged(event, 'Done') ? [[event.stopReason, event.usageUnavailable]] : []
        )
      ).toEqual([['stop', true]])
    })
  )

  it.effect('still fails unrelated invalid_response errors', () =>
    Effect.gen(function* () {
      const error = yield* collectCodexProviderEvents(
        sseWebResponse([completedCodexResponse()])
      ).pipe(Effect.flip)

      expect(error._tag).toBe('LLMError')
      expect(error).toMatchObject({ cause: 'invalid_response', retryable: false })
      expect(error.message).toContain('did not include text or tool calls')
    })
  )

  it.effect('normalizes context-window messages to non-retryable overflow', () =>
    Effect.gen(function* () {
      const error = yield* collectCodexProviderEvents(
        sseWebResponse([
          {
            type: 'error',
            message: 'Your input exceeds the context window of this model.'
          }
        ])
      ).pipe(Effect.flip)

      expect(error._tag).toBe('LLMError')
      expect(error).toMatchObject({ cause: 'context_overflow', retryable: false })
    })
  )

  it.effect('surfaces machine error codes on HTTP failures without leaking detail', () =>
    Effect.gen(function* () {
      const error = yield* collectCodexProviderEvents(
        new Response(
          JSON.stringify({
            error: {
              code: 'invalid_request_error',
              message: 'private upstream detail'
            }
          }),
          { status: 400, headers: { 'content-type': 'application/json' } }
        )
      ).pipe(Effect.flip)

      expect(error._tag).toBe('LLMError')
      expect(error).toMatchObject({
        cause: 'provider_error',
        retryable: false,
        provider: {
          provider: 'openai_codex',
          kind: 'unknown',
          status: 400,
          providerCode: 'invalid_request_error'
        }
      })
      expect(error.message).not.toContain('private upstream detail')
    })
  )

  it.effect('omits provider codes the envelope does not carry', () =>
    Effect.gen(function* () {
      const error = yield* collectCodexProviderEvents(
        new Response(JSON.stringify({ error: { message: 'private upstream detail' } }), {
          status: 400,
          headers: { 'content-type': 'application/json' }
        })
      ).pipe(Effect.flip)

      expect(error._tag).toBe('LLMError')
      expect(error).toMatchObject({
        provider: { provider: 'openai_codex', kind: 'unknown', status: 400 }
      })

      if (!Predicate.isTagged(error, 'LLMError')) {
        expect.fail('expected LLMError for codeless envelope')
      }

      expect(Object.prototype.hasOwnProperty.call(error.provider ?? {}, 'providerCode')).toBe(false)
      expect(error.message).not.toContain('private upstream detail')
    })
  )
})
