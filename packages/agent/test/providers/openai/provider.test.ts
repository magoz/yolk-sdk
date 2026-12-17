import { Effect, Layer, Predicate, Redacted, Result, Stream } from 'effect'
import * as Schema from 'effect/Schema'
import { HttpClient, HttpClientResponse, type HttpClientRequest } from 'effect/http'
import { describe, expect, it } from '@effect/vitest'
import {
  AgentReasoningEffort,
  AssistantAgentMessage,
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
import {
  makeOpenAiProviderLayer,
  toOpenAiRequestBody as lowerOpenAiRequestBody
} from '../../../src/providers/openai/provider.ts'
import { withoutHeartbeats } from '../heartbeat.ts'

const openAiTestMaxOutputTokens = 123

const toOpenAiRequestBody = (request: Parameters<typeof lowerOpenAiRequestBody>[0]) =>
  lowerOpenAiRequestBody(request, { maxCompletionTokens: openAiTestMaxOutputTokens })

type CapturedRequest = {
  readonly request: HttpClientRequest.HttpClientRequest
}

const makeProviderLayer = (httpClientLayer: Layer.Layer<HttpClient.HttpClient>) =>
  makeOpenAiProviderLayer({
    apiKey: Redacted.make('test-key'),
    maxCompletionTokens: openAiTestMaxOutputTokens
  }).pipe(Layer.provide(httpClientLayer))

const makeHttpClientLayer = (
  response: Response,
  requests: Array<CapturedRequest>
): Layer.Layer<HttpClient.HttpClient> =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(request =>
      Effect.sync(() => {
        requests.push({ request })

        return HttpClientResponse.fromWeb(request, response)
      })
    )
  )

describe('OpenAI provider', () => {
  it.effect('inlines text documents for Chat Completions input', () =>
    Effect.gen(function* () {
      const body = yield* toOpenAiRequestBody({
        model: 'gpt-5.4',
        systemPrompt: '',
        messages: [
          UserMessage.make({
            content: [
              TextPart.make({ text: 'summarize' }),
              DocumentPart.make({
                source: inlineBase64Source(btoa('# Identity\n\nSpeldosa docs.')),
                mimeType: 'text/markdown; charset=utf-8',
                filename: 'company.identity.md'
              })
            ]
          })
        ],
        tools: []
      })

      expect(body.messages[1]).toEqual({
        role: 'user',
        content: [
          { type: 'text', text: 'summarize' },
          { type: 'text', text: 'Document: company.identity.md\n\n# Identity\n\nSpeldosa docs.' }
        ]
      })
    })
  )

  it.effect('resolves PDF URLs before lowering native file parts', () =>
    Effect.gen(function* () {
      const body = yield* lowerOpenAiRequestBody(
        {
          model: 'gateway-model',
          systemPrompt: '',
          messages: [
            UserMessage.make({
              content: [
                DocumentPart.make({
                  source: urlAttachmentSource('https://cdn.example.com/brief.pdf'),
                  mimeType: 'application/pdf',
                  filename: 'brief.pdf'
                })
              ]
            })
          ],
          tools: []
        },
        {
          maxCompletionTokens: openAiTestMaxOutputTokens,
          supportsPdfAttachments: true,
          resolvePdfUrl: () => Effect.succeed('data:application/pdf;base64,JVBERi0=')
        }
      )

      expect(body.messages[1]).toMatchObject({
        role: 'user',
        content: [
          {
            type: 'file',
            file: {
              filename: 'brief.pdf',
              file_data: 'data:application/pdf;base64,JVBERi0='
            }
          }
        ]
      })
    })
  )

  it.effect('passes image URLs through for Chat Completions input', () =>
    Effect.gen(function* () {
      const body = yield* toOpenAiRequestBody({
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

      expect(body.messages[1]).toEqual({
        role: 'user',
        content: [
          { type: 'text', text: 'describe' },
          { type: 'image_url', image_url: { url: 'https://cdn.example.com/image.webp' } }
        ]
      })
    })
  )

  it.effect('lowers only intentional tool content, not durable structured metadata', () =>
    Effect.gen(function* () {
      const call = ToolCall.make({ id: 'call-1', name: 'calendar', params: {} })

      const body = yield* toOpenAiRequestBody({
        model: 'gpt-5.4',
        systemPrompt: '',
        messages: [
          UserMessage.make({ content: 'list calendar events' }),
          AssistantAgentMessage.make({ parts: [HostToolCallPart.make({ call })] }),
          ToolResultMessage.make({
            toolCallId: call.id,
            content: 'Calendar page loaded.',
            structuredContent: {
              events: [{ id: 'event-1', subject: 'Planning' }],
              nextCursor: 'private-host-cursor'
            }
          })
        ],
        tools: []
      })

      expect(body.messages[3]).toEqual({
        role: 'tool',
        tool_call_id: call.id,
        content: 'Calendar page loaded.'
      })
      expect(JSON.stringify(body.messages[3])).not.toContain('private-host-cursor')
    })
  )

  it.effect('lowers opt-in reasoning after compatible endpoint extensions', () =>
    Effect.gen(function* () {
      const body = yield* lowerOpenAiRequestBody(
        {
          model: 'provider/reasoning-model',
          systemPrompt: '',
          reasoningEffort: 'high',
          messages: [UserMessage.make({ content: 'Think carefully' })],
          tools: []
        },
        {
          maxCompletionTokens: openAiTestMaxOutputTokens,
          reasoningEffortFormat: 'reasoning-object',
          extraBody: { reasoning: { effort: 'low' } }
        }
      )

      expect(body.reasoning).toEqual({ effort: 'high' })
    })
  )

  describe('reasoning effort', () => {
    const reasoningRequest: LLMRequest = {
      model: 'gpt-5.5',
      systemPrompt: '',
      reasoningEffort: 'high',
      messages: [UserMessage.make({ content: 'Think carefully' })],
      tools: []
    }

    const sendThrough = (config: Parameters<typeof makeOpenAiProviderLayer>[0]) =>
      Effect.gen(function* () {
        const requests: Array<CapturedRequest> = []

        const result = yield* Effect.gen(function* () {
          const provider = yield* LLMProvider

          return yield* provider.stream(reasoningRequest).pipe(Stream.runCollect)
        }).pipe(
          Effect.provide(
            makeOpenAiProviderLayer(config).pipe(
              Layer.provide(
                makeHttpClientLayer(
                  Response.json({
                    choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }]
                  }),
                  requests
                )
              )
            )
          ),
          Effect.result
        )

        return { result, requests }
      })

    const sentJson = (requests: ReadonlyArray<CapturedRequest>) => {
      const body = requests[0]?.request.body

      if (body?._tag !== 'Uint8Array') return expect.fail('Expected a JSON request body')

      return JSON.parse(new TextDecoder().decode(body.body))
    }

    it.effect('sends reasoning_effort to the native endpoint by default', () =>
      Effect.gen(function* () {
        const apiKey = Redacted.make('test-key')

        for (const config of [
          { apiKey, maxCompletionTokens: openAiTestMaxOutputTokens },
          {
            apiKey,
            maxCompletionTokens: openAiTestMaxOutputTokens,
            chatCompletionsUrl: 'https://api.openai.com/v1/chat/completions'
          }
        ]) {
          const { result, requests } = yield* sendThrough(config)

          expect(Result.isSuccess(result)).toBe(true)
          expect(requests[0]?.request.url).toBe('https://api.openai.com/v1/chat/completions')
          expect(sentJson(requests)).toMatchObject({ reasoning_effort: 'high' })
          expect(sentJson(requests)).not.toHaveProperty('reasoning')
        }
      })
    )

    it.effect('a trailing slash or a query still names the native endpoint', () =>
      Effect.gen(function* () {
        for (const chatCompletionsUrl of [
          'https://api.openai.com/v1/chat/completions/',
          'https://api.openai.com/v1/chat/completions?trace=1'
        ]) {
          const { result, requests } = yield* sendThrough({
            apiKey: Redacted.make('test-key'),
            maxCompletionTokens: openAiTestMaxOutputTokens,
            chatCompletionsUrl
          })

          expect(Result.isSuccess(result)).toBe(true)
          expect(sentJson(requests)).toMatchObject({ reasoning_effort: 'high' })
        }
      })
    )

    it.effect('another host, another path or an unparseable URL is not native', () =>
      Effect.gen(function* () {
        for (const chatCompletionsUrl of [
          'https://example.openai.azure.com/openai/v1/chat/completions',
          'https://api.openai.com.example.com/v1/chat/completions',
          'https://api.openai.com/v2/chat/completions',
          'https://api.openai.com/v1/chat/completions//',
          'api.openai.com/v1/chat/completions'
        ]) {
          const { result, requests } = yield* sendThrough({
            apiKey: Redacted.make('test-key'),
            maxCompletionTokens: openAiTestMaxOutputTokens,
            chatCompletionsUrl
          })

          expect(Result.isFailure(result) && result.failure).toMatchObject({
            _tag: 'LLMError',
            cause: 'validation_error'
          })
          expect(requests).toHaveLength(0)
        }
      })
    )

    it.effect('an explicit format still wins on the native endpoint', () =>
      Effect.gen(function* () {
        const { requests } = yield* sendThrough({
          apiKey: Redacted.make('test-key'),
          maxCompletionTokens: openAiTestMaxOutputTokens,
          reasoningEffortFormat: 'reasoning-object'
        })

        expect(sentJson(requests)).toMatchObject({ reasoning: { effort: 'high' } })
        expect(sentJson(requests)).not.toHaveProperty('reasoning_effort')
      })
    )

    it.effect('a compatible endpoint without a format fails instead of dropping the effort', () =>
      Effect.gen(function* () {
        const { result, requests } = yield* sendThrough({
          apiKey: Redacted.make('test-key'),
          maxCompletionTokens: openAiTestMaxOutputTokens,
          chatCompletionsUrl: 'https://llm.example.com/v1/chat/completions',
          providerIdentity: { id: 'compatible', name: 'Compatible' }
        })

        expect(Result.isFailure(result) && result.failure).toMatchObject({
          _tag: 'LLMError',
          cause: 'validation_error',
          retryable: false,
          message: 'Compatible needs a reasoningEffortFormat to send a reasoning effort'
        })
        expect(requests).toHaveLength(0)
      })
    )

    it.effect('a compatible endpoint opts in with a format', () =>
      Effect.gen(function* () {
        const { requests } = yield* sendThrough({
          apiKey: Redacted.make('test-key'),
          maxCompletionTokens: openAiTestMaxOutputTokens,
          chatCompletionsUrl: 'https://llm.example.com/v1/chat/completions',
          reasoningEffortFormat: 'reasoning-effort'
        })

        expect(sentJson(requests)).toMatchObject({ reasoning_effort: 'high' })
      })
    )

    it.effect('a compatible endpoint without an effort needs no format', () =>
      Effect.gen(function* () {
        const requests: Array<CapturedRequest> = []

        yield* Effect.gen(function* () {
          const provider = yield* LLMProvider
          const { reasoningEffort: _effort, ...withoutEffort } = reasoningRequest

          return yield* provider.stream(withoutEffort).pipe(Stream.runCollect)
        }).pipe(
          Effect.provide(
            makeOpenAiProviderLayer({
              apiKey: Redacted.make('test-key'),
              maxCompletionTokens: openAiTestMaxOutputTokens,
              chatCompletionsUrl: 'https://llm.example.com/v1/chat/completions'
            }).pipe(
              Layer.provide(
                makeHttpClientLayer(
                  Response.json({
                    choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }]
                  }),
                  requests
                )
              )
            )
          )
        )

        expect(sentJson(requests)).not.toHaveProperty('reasoning_effort')
        expect(sentJson(requests)).not.toHaveProperty('reasoning')
      })
    )

    it.effect('omit never sends the effort and never fails, on any endpoint', () =>
      Effect.gen(function* () {
        for (const chatCompletionsUrl of [
          'https://api.openai.com/v1/chat/completions',
          'https://llm.example.com/v1/chat/completions'
        ]) {
          const { result, requests } = yield* sendThrough({
            apiKey: Redacted.make('test-key'),
            maxCompletionTokens: openAiTestMaxOutputTokens,
            chatCompletionsUrl,
            reasoningEffortFormat: 'omit'
          })

          expect(Result.isSuccess(result)).toBe(true)
          expect(sentJson(requests)).not.toHaveProperty('reasoning_effort')
          expect(sentJson(requests)).not.toHaveProperty('reasoning')
        }
      })
    )

    it.effect('omit reserves no reasoning key in extraBody', () =>
      Effect.gen(function* () {
        const body = yield* lowerOpenAiRequestBody(reasoningRequest, {
          maxCompletionTokens: openAiTestMaxOutputTokens,
          reasoningEffortFormat: 'omit',
          extraBody: { reasoning_effort: 'low', reasoning: { effort: 'low' } }
        })

        expect(body).toMatchObject({ reasoning_effort: 'low', reasoning: { effort: 'low' } })
      })
    )

    it.effect('the body helper rejects an effort without a format', () =>
      Effect.gen(function* () {
        const error = yield* toOpenAiRequestBody(reasoningRequest).pipe(Effect.flip)

        expect(error).toMatchObject({ _tag: 'LLMError', cause: 'validation_error' })
      })
    )

    it.effect('passes none and max through in either format', () =>
      Effect.gen(function* () {
        for (const value of ['none', 'max']) {
          // Decoded as a host decodes a stored or submitted effort.
          const reasoningEffort = yield* Schema.decodeUnknownEffect(AgentReasoningEffort)(value)
          const request = { ...reasoningRequest, reasoningEffort }

          const literal = yield* lowerOpenAiRequestBody(request, {
            maxCompletionTokens: openAiTestMaxOutputTokens,
            reasoningEffortFormat: 'reasoning-effort'
          })

          const object = yield* lowerOpenAiRequestBody(request, {
            maxCompletionTokens: openAiTestMaxOutputTokens,
            reasoningEffortFormat: 'reasoning-object'
          })

          expect(literal.reasoning_effort).toBe(value)
          expect(object.reasoning).toEqual({ effort: value })
        }
      })
    )
  })

  it.effect('rejects non-portable extraBody at lowering before transport', () =>
    Effect.gen(function* () {
      const secret = 'extra-body-secret-token'
      let accessorReads = 0
      const cyclic = {}

      Object.assign(cyclic, { extra: cyclic })

      class ExtraBox {
        extra = 1
      }

      const invalidExtras: ReadonlyArray<unknown> = [
        { extra: () => secret },
        { extra: Infinity },
        { extra: Number.NaN },
        { extra: undefined },
        { extra: Object.defineProperty({}, 'hidden', { value: secret, enumerable: false }) },
        { extra: { [Symbol('nested')]: secret } },
        { extra: Object.assign([1], { extra: secret }) },
        cyclic,
        null,
        ['models'],
        1,
        new Date(),
        new Map(),
        new ExtraBox(),
        {
          extra: {
            get value() {
              accessorReads += 1

              return secret
            }
          }
        }
      ]

      yield* Effect.forEach(invalidExtras, extraBody =>
        Effect.gen(function* () {
          const requests: Array<CapturedRequest> = []

          const config = {
            apiKey: Redacted.make('test-key'),
            maxCompletionTokens: openAiTestMaxOutputTokens
          }

          Object.assign(config, { extraBody })

          const layer = makeOpenAiProviderLayer(config).pipe(
            Layer.provide(makeHttpClientLayer(new Response('{}', { status: 429 }), requests))
          )

          const error = yield* Effect.gen(function* () {
            const provider = yield* LLMProvider
            expect(requests).toHaveLength(0)

            return yield* provider
              .stream({
                model: 'gpt-5.4',
                systemPrompt: '',
                messages: [UserMessage.make({ content: 'hello' })],
                tools: []
              })
              .pipe(Stream.runCollect)
          }).pipe(Effect.provide(layer), Effect.flip)

          expect(error._tag).toBe('LLMError')
          expect(error).toMatchObject({ cause: 'provider_error', retryable: false })
          expect(error.message).toBe('Invalid OpenAI extraBody JSON: expected a JSON object')
          expect(error.message.includes(secret)).toBe(false)
          expect(accessorReads).toBe(0)
          expect(requests).toHaveLength(0)
        })
      )
    })
  )

  it.effect('rejects surviving extraBody accessors without executing them', () =>
    Effect.gen(function* () {
      let reads = 0
      let discardedReads = 0
      const secret = 'surviving-accessor-secret'

      const extraBody = {
        extra: {
          get count() {
            reads += 1

            return secret
          }
        },
        model: {
          get ignored() {
            discardedReads += 1

            return Infinity
          }
        }
      }

      const error = yield* lowerOpenAiRequestBody(
        {
          model: 'gpt-5.4',
          systemPrompt: '',
          messages: [UserMessage.make({ content: 'hello' })],
          tools: []
        },
        {
          maxCompletionTokens: openAiTestMaxOutputTokens,
          extraBody
        }
      ).pipe(Effect.flip)

      expect(error._tag).toBe('LLMError')
      expect(error).toMatchObject({ cause: 'provider_error', retryable: false })
      expect(error.message).toBe('Invalid OpenAI extraBody JSON: expected a JSON object')
      expect(error.message.includes(secret)).toBe(false)
      expect(reads).toBe(0)
      expect(discardedReads).toBe(0)
    })
  )

  it.effect('omits reserved extraBody keys without reading discarded getters', () =>
    Effect.gen(function* () {
      let discardedReads = 0

      const extraBody = {
        extra: 1,
        model: {
          get ignored() {
            discardedReads += 1

            return 'discarded-reserved-model'
          }
        }
      }

      const body = yield* lowerOpenAiRequestBody(
        {
          model: 'gpt-5.4',
          systemPrompt: '',
          messages: [UserMessage.make({ content: 'hello' })],
          tools: []
        },
        {
          maxCompletionTokens: openAiTestMaxOutputTokens,
          extraBody
        }
      )

      expect(discardedReads).toBe(0)
      expect(body.model).toBe('gpt-5.4')
      expect(body).toMatchObject({ extra: 1, stream: false })
    })
  )

  it.effect('snapshots portable extraBody once and preserves DAG aliases', () =>
    Effect.gen(function* () {
      const shared = { n: 1 }
      const extraBody = { a: shared, b: shared, extra: null, enabled: false, count: 0 }
      extraBody.count = 2

      const lowered = yield* lowerOpenAiRequestBody(
        {
          model: 'gpt-5.4',
          systemPrompt: '',
          messages: [UserMessage.make({ content: 'hello' })],
          tools: []
        },
        {
          maxCompletionTokens: openAiTestMaxOutputTokens,
          extraBody
        }
      )

      extraBody.count = 99
      shared.n = 99

      expect(lowered).toMatchObject({
        a: { n: 1 },
        b: { n: 1 },
        extra: null,
        enabled: false,
        count: 2,
        model: 'gpt-5.4',
        stream: false
      })
      const extraA = Object.getOwnPropertyDescriptor(lowered, 'a')?.value
      const extraB = Object.getOwnPropertyDescriptor(lowered, 'b')?.value
      expect(extraA).toEqual({ n: 1 })
      expect(extraA).toBe(extraB)
      expect(extraA).not.toBe(shared)
    })
  )

  it.effect('admits JSON extraBody extras including null/false/0 onto the request wire', () =>
    Effect.gen(function* () {
      const requests: Array<CapturedRequest> = []
      let ignoredReads = 0

      const extraBody = {
        models: ['fallback'],
        extra: null,
        enabled: false,
        count: 0,
        model: 'should-not-win'
      }

      Object.defineProperty(extraBody, 'hidden', {
        get: () => {
          ignoredReads += 1

          return 'hidden-root-secret'
        },
        enumerable: false
      })
      Object.defineProperty(extraBody, Symbol('root'), {
        get: () => {
          ignoredReads += 1

          return 'symbol-root-secret'
        },
        enumerable: true
      })
      Object.defineProperty(extraBody, '__proto__', {
        value: { owned: true },
        enumerable: true,
        writable: true,
        configurable: true
      })
      Object.defineProperty(extraBody, 'constructor', {
        value: null,
        enumerable: true,
        writable: true,
        configurable: true
      })

      const layer = makeOpenAiProviderLayer({
        apiKey: Redacted.make('test-key'),
        maxCompletionTokens: openAiTestMaxOutputTokens,
        extraBody
      }).pipe(
        Layer.provide(
          makeHttpClientLayer(
            new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), {
              status: 200
            }),
            requests
          )
        )
      )

      yield* Effect.gen(function* () {
        const provider = yield* LLMProvider

        return yield* provider
          .stream({
            model: 'gpt-5.4',
            systemPrompt: '',
            messages: [UserMessage.make({ content: 'hello' })],
            tools: []
          })
          .pipe(Stream.runCollect)
      }).pipe(Effect.provide(layer))

      expect(requests).toHaveLength(1)
      expect(ignoredReads).toBe(0)

      const body = requests[0]?.request.body

      expect(body?._tag).toBe('Uint8Array')

      if (body?._tag !== 'Uint8Array') return

      expect(new TextDecoder().decode(body.body)).toBe(
        '{"models":["fallback"],"extra":null,"enabled":false,"count":0,"__proto__":{"owned":true},"constructor":null,"model":"gpt-5.4","messages":[{"role":"system","content":""},{"role":"user","content":"hello"}],"max_completion_tokens":123,"stream":false}'
      )
    })
  )

  it.effect(
    'rejects forged non-JSON tool parameter documents at the Chat Completions boundary',
    () =>
      Effect.gen(function* () {
        const parameters = { type: 'object' }

        const tool = ToolDef.make({
          name: 'search',
          description: 'Search docs',
          parameters
        })

        Object.assign(parameters, { extra: () => undefined })

        const error = yield* toOpenAiRequestBody({
          model: 'gpt-5.4',
          systemPrompt: '',
          messages: [UserMessage.make({ content: 'hello' })],
          tools: [tool]
        }).pipe(Effect.flip)

        expect(error._tag).toBe('LLMError')
        expect(error).toMatchObject({ cause: 'provider_error', retryable: false })
        expect(error.message).toContain('Invalid OpenAI tool parameters JSON')
      })
  )

  it.effect('rejects non-JSON tool arguments before Chat Completions transport', () =>
    Effect.gen(function* () {
      const error = yield* toOpenAiRequestBody({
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
      expect(error.message).toContain('Could not serialize OpenAI tool arguments')
    })
  )

  it.effect('rejects non-text documents for Chat Completions input', () =>
    Effect.gen(function* () {
      const unsupportedDocuments = [
        { mimeType: 'application/pdf', filename: 'brief.pdf' },
        {
          mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          filename: 'brief.docx'
        }
      ]

      const errors = yield* Effect.forEach(unsupportedDocuments, document =>
        toOpenAiRequestBody({
          model: 'gpt-5.4',
          systemPrompt: '',
          messages: [
            UserMessage.make({
              content: [
                TextPart.make({ text: 'summarize' }),
                DocumentPart.make({
                  source: inlineBase64Source('JVBERi0='),
                  mimeType: document.mimeType,
                  filename: document.filename
                })
              ]
            })
          ],
          tools: []
        }).pipe(Effect.flip)
      )

      expect(errors).toHaveLength(2)

      for (const error of errors) {
        expect(error._tag).toBe('LLMError')
        expect(error).toMatchObject({ cause: 'provider_error', retryable: false })
        expect(error.message).toBe('Document content is not supported by the OpenAI provider yet')
      }
    })
  )

  it.effect('lowers PDF documents as native file parts when enabled', () =>
    Effect.gen(function* () {
      const body = yield* lowerOpenAiRequestBody(
        {
          model: 'gateway-model',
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
        },
        { maxCompletionTokens: openAiTestMaxOutputTokens, supportsPdfAttachments: true }
      )

      expect(body.messages[1]).toEqual({
        role: 'user',
        content: [
          { type: 'text', text: 'summarize' },
          {
            type: 'file',
            file: {
              filename: 'brief.pdf',
              file_data: 'data:application/pdf;base64,JVBERi0='
            }
          }
        ]
      })
    })
  )

  it.effect('rejects dangling host tool calls before Chat Completions request lowering', () =>
    Effect.gen(function* () {
      const error = yield* toOpenAiRequestBody({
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

  it.effect('classifies rate limits with retry-after metadata', () =>
    Effect.gen(function* () {
      const requests: Array<CapturedRequest> = []

      const layer = makeProviderLayer(
        makeHttpClientLayer(
          new Response(JSON.stringify({ error: { message: 'too many requests' } }), {
            status: 429,
            headers: { 'content-type': 'application/json', 'retry-after-ms': '2500' }
          }),
          requests
        )
      )

      const error = yield* Effect.gen(function* () {
        const provider = yield* LLMProvider

        return yield* provider
          .stream({
            messages: [UserMessage.make({ content: 'hello' })],
            tools: [],
            model: 'gpt-test',
            systemPrompt: 'Be brief.'
          })
          .pipe(Stream.runCollect)
      }).pipe(Effect.provide(layer), Effect.flip)

      expect(requests).toHaveLength(1)
      expect(error._tag).toBe('LLMError')
      expect(error).toMatchObject({
        cause: 'rate_limit',
        retryable: true,
        provider: {
          provider: 'openai',
          kind: 'rate_limit',
          status: 429,
          retryAfterMs: 2500
        }
      })
      expect(error.message).toBe('OpenAI returned 429')
    })
  )

  it.effect('surfaces machine error codes without leaking upstream detail', () =>
    Effect.gen(function* () {
      const runFailure = (response: Response) =>
        Effect.gen(function* () {
          const provider = yield* LLMProvider

          return yield* provider
            .stream({
              messages: [UserMessage.make({ content: 'hello' })],
              tools: [],
              model: 'gpt-test',
              systemPrompt: 'Be brief.'
            })
            .pipe(Stream.runCollect)
        }).pipe(Effect.provide(makeProviderLayer(makeHttpClientLayer(response, []))), Effect.flip)

      const coded = yield* runFailure(
        Response.json(
          {
            error: {
              code: 'invalid_request_error',
              type: 'invalid_request_error',
              message: 'private upstream detail'
            }
          },
          { status: 400 }
        )
      )

      expect(coded._tag).toBe('LLMError')
      expect(coded).toMatchObject({
        cause: 'provider_error',
        retryable: false,
        provider: {
          provider: 'openai',
          kind: 'unknown',
          status: 400,
          providerCode: 'invalid_request_error'
        }
      })
      expect(coded.message).toBe('OpenAI returned 400')
      expect(coded.message).not.toContain('private upstream detail')

      const typeOnly = yield* runFailure(
        Response.json(
          { error: { type: 'upstream_type', message: 'private upstream detail' } },
          { status: 400 }
        )
      )

      expect(typeOnly._tag).toBe('LLMError')
      expect(typeOnly).toMatchObject({
        provider: {
          provider: 'openai',
          kind: 'unknown',
          status: 400,
          providerCode: 'upstream_type'
        }
      })
      expect(typeOnly.message).not.toContain('private upstream detail')

      const unparsable = yield* runFailure(new Response('<html>nope</html>', { status: 400 }))

      expect(unparsable._tag).toBe('LLMError')
      expect(unparsable).toMatchObject({
        provider: { provider: 'openai', kind: 'unknown', status: 400 }
      })

      if (!Predicate.isTagged(unparsable, 'LLMError')) {
        expect.fail('expected LLMError for unparsable error body')
      }

      expect(Object.prototype.hasOwnProperty.call(unparsable.provider ?? {}, 'providerCode')).toBe(
        false
      )
    })
  )

  it.effect('codes malformed JSON responses without stream diagnostics', () =>
    Effect.gen(function* () {
      const runFailure = (response: Response) =>
        Effect.gen(function* () {
          const provider = yield* LLMProvider

          return yield* provider
            .stream({
              messages: [UserMessage.make({ content: 'hello' })],
              tools: [],
              model: 'gpt-test',
              systemPrompt: 'Be brief.'
            })
            .pipe(Stream.runCollect)
        }).pipe(Effect.provide(makeProviderLayer(makeHttpClientLayer(response, []))), Effect.flip)

      const cases = [
        [new Response('not json', { status: 200 }), 'invalid_response_json'],
        [Response.json({ choices: 'nope' }), 'invalid_response_body'],
        [Response.json({ choices: [] }), 'missing_choices'],
        [
          Response.json({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    { id: 'call_1', type: 'function', function: { name: 'f', arguments: '{' } }
                  ]
                },
                finish_reason: 'tool_calls'
              }
            ]
          }),
          'invalid_tool_arguments'
        ],
        [
          Response.json({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    { id: 'call_1', type: 'function', function: { name: '', arguments: '{}' } }
                  ]
                },
                finish_reason: 'tool_calls'
              }
            ]
          }),
          'invalid_tool_call'
        ]
      ] as const

      for (const [response, providerCode] of cases) {
        const error = yield* runFailure(response)

        expect(error).toMatchObject({
          _tag: 'LLMError',
          cause: 'invalid_response',
          retryable: false,
          provider: { provider: 'openai', kind: 'invalid_response', providerCode }
        })

        if (!Predicate.isTagged(error, 'LLMError')) {
          expect.fail('expected LLMError')
        }

        expect(error.provider?.stream).toBeUndefined()
      }
    })
  )
})

describe('OpenAI provider streaming', () => {
  const sseStreamResponse = (lines: ReadonlyArray<string>) =>
    new Response(
      new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder()

          for (const line of lines) controller.enqueue(encoder.encode(line))

          controller.close()
        }
      }),
      { status: 200, headers: { 'content-type': 'text/event-stream' } }
    )

  const chatSse = (payloads: ReadonlyArray<unknown>, done = true) =>
    sseStreamResponse([
      ...payloads.map(payload => `data: ${JSON.stringify(payload)}\n\n`),
      ...(done ? ['data: [DONE]\n\n'] : [])
    ])

  const rawSseStream = (chunks: ReadonlyArray<string>) =>
    new Response(
      new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder()

          for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))

          controller.close()
        }
      }),
      { status: 200, headers: { 'content-type': 'text/event-stream' } }
    )

  const rawSseStreamWithHeaders = (
    chunks: ReadonlyArray<string>,
    headers: Record<string, string>
  ) =>
    new Response(
      new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder()

          for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))

          controller.close()
        }
      }),
      { status: 200, headers }
    )

  const byteChunkResponse = (
    byteChunks: ReadonlyArray<Uint8Array>,
    headers: Record<string, string>
  ) =>
    new Response(
      new ReadableStream({
        start(controller) {
          for (const chunk of byteChunks) controller.enqueue(chunk)

          controller.close()
        }
      }),
      { status: 200, headers }
    )

  const headerlessSseStream = (chunks: ReadonlyArray<string>) =>
    new Response(
      new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder()

          for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))

          controller.close()
        }
      }),
      { status: 200 }
    )

  const chatChunk = (delta: unknown, finishReason: string | null = null) => ({
    choices: [{ delta, finish_reason: finishReason }]
  })

  const makeStreamingProviderLayer = (
    httpClientLayer: Layer.Layer<HttpClient.HttpClient>,
    reasoningContent = false
  ) =>
    makeOpenAiProviderLayer({
      apiKey: Redacted.make('test-key'),
      maxCompletionTokens: openAiTestMaxOutputTokens,
      reasoningContent,
      streaming: true
    }).pipe(Layer.provide(httpClientLayer))

  const collectStreamEvents = (response: Response, reasoningContent = false) =>
    Effect.gen(function* () {
      const provider = yield* LLMProvider

      return yield* provider
        .stream({
          messages: [UserMessage.make({ content: 'hello' })],
          tools: [],
          model: 'gpt-test',
          systemPrompt: 'Be brief.'
        })
        .pipe(withoutHeartbeats, Stream.runCollect)
    }).pipe(
      Effect.provide(
        makeStreamingProviderLayer(makeHttpClientLayer(response, []), reasoningContent)
      )
    )

  it.effect('repairs only unambiguous DeepSeek containers after assembling the call', () =>
    Effect.gen(function* () {
      const tool = ToolDef.make({
        name: 'lookup',
        description: 'Lookup',
        parameters: {
          $defs: { Page: { type: 'object' } },
          anyOf: [
            {
              type: 'object',
              properties: { operation: { const: 'get' }, page: { type: 'string' } }
            },
            {
              type: 'object',
              properties: {
                operation: { const: 'list' },
                page: { anyOf: [{ $ref: '#/$defs/Page' }, { type: 'null' }] },
                tags: { allOf: [{ type: 'array' }, { maxItems: 3 }] },
                notes: { type: 'string' },
                either: { anyOf: [{ type: 'string' }, { type: 'object' }] },
                malformed: { type: 'object' },
                wrong: { type: 'array' }
              }
            }
          ]
        }
      })

      const params = {
        operation: 'list',
        page: '{"limit":5}',
        tags: '["a"]',
        notes: '{}',
        either: '{}',
        malformed: '{',
        wrong: '{}',
        extra: '{}'
      }

      const raw = JSON.stringify(params)

      for (const model of ['deepseek-v4.1-flash', 'deepseek/deepseek-v4.1-flash', 'gpt-test']) {
        const response = chatSse([
          chatChunk({
            tool_calls: [
              {
                index: 0,
                id: 'call',
                type: 'function',
                function: { name: 'lookup', arguments: raw.slice(0, 30) }
              }
            ]
          }),
          chatChunk(
            { tool_calls: [{ index: 0, function: { arguments: raw.slice(30) } }] },
            'tool_calls'
          )
        ])

        const events = yield* LLMProvider.pipe(
          Effect.flatMap(provider =>
            provider
              .stream({
                model,
                tools: [tool],
                messages: [UserMessage.make({ content: 'test' })],
                systemPrompt: 'test'
              })
              .pipe(Stream.runCollect)
          ),
          Effect.provide(makeStreamingProviderLayer(makeHttpClientLayer(response, [])))
        )

        const event = Array.from(events).find(item => Predicate.isTagged(item, 'ToolCall'))
        expect(event?.call.params).toEqual(
          model === 'gpt-test' ? params : { ...params, page: { limit: 5 }, tags: ['a'] }
        )
      }
    })
  )

  it.effect('streams text deltas and usage to completion', () =>
    Effect.gen(function* () {
      const events = yield* collectStreamEvents(
        chatSse([
          chatChunk({ role: 'assistant' }),
          chatChunk({ content: 'Hello' }),
          chatChunk({ content: ' world' }),
          {
            choices: [{ delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 10, completion_tokens: 5 }
          }
        ])
      )

      expect(Array.from(events)).toMatchObject([
        { _tag: 'TextDelta', text: 'Hello' },
        { _tag: 'TextDelta', text: ' world' },
        { _tag: 'Done', stopReason: 'stop', providerStopReason: 'stop' },
        { _tag: 'Usage', usage: { input: { total: 10 }, output: { total: 5 } } }
      ])
    })
  )

  it.effect('streams reasoning deltas when reasoning content is enabled', () =>
    Effect.gen(function* () {
      const events = yield* collectStreamEvents(
        chatSse([
          chatChunk({ reasoning_content: 'Thinking' }),
          chatChunk({ content: 'ok' }, 'stop')
        ]),
        true
      )

      expect(Array.from(events)).toMatchObject([
        { _tag: 'ReasoningDelta', text: 'Thinking' },
        { _tag: 'TextDelta', text: 'ok' },
        { _tag: 'Done', stopReason: 'stop' }
      ])
    })
  )

  it.effect('streams normalized reasoning deltas from compatible hosts', () =>
    Effect.gen(function* () {
      const events = yield* collectStreamEvents(
        chatSse([chatChunk({ reasoning: 'Considering' }), chatChunk({ content: 'ok' }, 'stop')]),
        true
      )

      expect(Array.from(events)).toMatchObject([
        { _tag: 'ReasoningDelta', text: 'Considering' },
        { _tag: 'TextDelta', text: 'ok' },
        { _tag: 'Done', stopReason: 'stop' }
      ])
    })
  )

  it.effect('prefers reasoning_content over normalized reasoning in one delta', () =>
    Effect.gen(function* () {
      const events = yield* collectStreamEvents(
        chatSse([chatChunk({ reasoning_content: 'Canonical', reasoning: 'Normalized' }, 'stop')]),
        true
      )

      expect(
        Array.from(events).filter(event => Predicate.isTagged(event, 'ReasoningDelta'))
      ).toMatchObject([{ _tag: 'ReasoningDelta', text: 'Canonical' }])
    })
  )

  it.effect('drops normalized reasoning deltas when reasoning content is disabled', () =>
    Effect.gen(function* () {
      const events = yield* collectStreamEvents(
        chatSse([chatChunk({ reasoning: 'Silent' }), chatChunk({ content: 'ok' }, 'stop')])
      )

      expect(Array.from(events)).toMatchObject([
        { _tag: 'TextDelta', text: 'ok' },
        { _tag: 'Done', stopReason: 'stop' }
      ])
    })
  )

  const collectSingleShotEvents = (message: unknown, reasoningContent: boolean) =>
    Effect.gen(function* () {
      const provider = yield* LLMProvider

      return yield* provider
        .stream({
          messages: [UserMessage.make({ content: 'hello' })],
          tools: [],
          model: 'gpt-test',
          systemPrompt: 'Be brief.'
        })
        .pipe(Stream.runCollect)
    }).pipe(
      Effect.provide(
        makeOpenAiProviderLayer({
          apiKey: Redacted.make('test-key'),
          maxCompletionTokens: openAiTestMaxOutputTokens,
          reasoningContent
        }).pipe(
          Layer.provide(
            makeHttpClientLayer(new Response(JSON.stringify({ choices: [{ message }] })), [])
          )
        )
      )
    )

  it.effect('resolves normalized reasoning in single-shot completions', () =>
    Effect.gen(function* () {
      const events = yield* collectSingleShotEvents(
        { reasoning: 'Considered', content: 'ok' },
        true
      )

      expect(Array.from(events)).toMatchObject([
        { _tag: 'ReasoningDelta', text: 'Considered' },
        { _tag: 'TextDelta', text: 'ok' },
        { _tag: 'Done', stopReason: 'stop' }
      ])
    })
  )

  it.effect('reads null tool calls and usage in single-shot completions as absent', () =>
    Effect.gen(function* () {
      const provider = yield* LLMProvider

      const events = yield* provider
        .stream({
          messages: [UserMessage.make({ content: 'hello' })],
          tools: [],
          model: 'gpt-test',
          systemPrompt: 'Be brief.'
        })
        .pipe(Stream.runCollect)

      expect(Array.from(events)).toMatchObject([
        { _tag: 'TextDelta', text: 'ok' },
        { _tag: 'Done', stopReason: 'stop' }
      ])
    }).pipe(
      Effect.provide(
        makeProviderLayer(
          makeHttpClientLayer(
            new Response(
              JSON.stringify({
                choices: [{ message: { content: 'ok', tool_calls: null }, finish_reason: 'stop' }],
                usage: null
              })
            ),
            []
          )
        )
      )
    )
  )

  it.effect('prefers canonical reasoning in single-shot completions', () =>
    Effect.gen(function* () {
      const events = yield* collectSingleShotEvents(
        { reasoning_content: 'Canonical', reasoning: 'Normalized', content: 'ok' },
        true
      )

      expect(
        Array.from(events).filter(event => Predicate.isTagged(event, 'ReasoningDelta'))
      ).toMatchObject([{ _tag: 'ReasoningDelta', text: 'Canonical' }])
    })
  )

  it.effect('drops normalized reasoning in single-shot completions when disabled', () =>
    Effect.gen(function* () {
      const events = yield* collectSingleShotEvents({ reasoning: 'Silent', content: 'ok' }, false)

      expect(Array.from(events)).toMatchObject([
        { _tag: 'TextDelta', text: 'ok' },
        { _tag: 'Done', stopReason: 'stop' }
      ])
    })
  )

  it.effect('accumulates split tool calls across chunks', () =>
    Effect.gen(function* () {
      const events = yield* collectStreamEvents(
        chatSse([
          chatChunk({ tool_calls: [{ index: 0, id: 'call_1', function: { name: 'search' } }] }),
          chatChunk({ tool_calls: [{ index: 0, function: { arguments: '{"q' } }] }),
          chatChunk({ tool_calls: [{ index: 0, function: { arguments: 'uery":"x"}' } }] }),
          chatChunk({}, 'tool_calls')
        ])
      )

      // Its input streams as it arrives (each arguments fragment), then the call whole.
      expect(Array.from(events)).toMatchObject([
        { _tag: 'ToolInputStart', id: 'call_1', name: 'search' },
        { _tag: 'ToolInputDelta', id: 'call_1', delta: '{"q' },
        { _tag: 'ToolInputDelta', id: 'call_1', delta: 'uery":"x"}' },
        {
          _tag: 'ToolCall',
          call: { id: 'call_1', name: 'search', params: { query: 'x' } }
        },
        { _tag: 'Done', stopReason: 'tool_use' }
      ])
    })
  )

  // A call's input streams once its id and name are both known: arguments that came first go
  // as one delta then. Parallel calls stream apart, by index, each under its own id.
  it.effect('streams tool input once a call’s id and name are known, per call', () =>
    Effect.gen(function* () {
      const events = yield* collectStreamEvents(
        chatSse([
          chatChunk({ tool_calls: [{ index: 0, function: { arguments: '{"a"' } }] }),
          chatChunk({
            tool_calls: [{ index: 0, id: 'call_1', function: { name: 'first', arguments: ':1' } }]
          }),
          chatChunk({
            tool_calls: [{ index: 1, id: 'call_2', function: { name: 'second', arguments: '{' } }]
          }),
          chatChunk({ tool_calls: [{ index: 0, function: { arguments: '}' } }] }),
          chatChunk({ tool_calls: [{ index: 1, function: { arguments: '}' } }] }),
          chatChunk({}, 'tool_calls')
        ])
      )

      expect(
        Array.from(events).flatMap(event =>
          Predicate.isTagged(event, 'ToolInputStart') || Predicate.isTagged(event, 'ToolInputDelta')
            ? [event]
            : []
        )
      ).toMatchObject([
        { _tag: 'ToolInputStart', id: 'call_1', name: 'first' },
        { _tag: 'ToolInputDelta', id: 'call_1', delta: '{"a":1' },
        { _tag: 'ToolInputStart', id: 'call_2', name: 'second' },
        { _tag: 'ToolInputDelta', id: 'call_2', delta: '{' },
        { _tag: 'ToolInputDelta', id: 'call_1', delta: '}' },
        { _tag: 'ToolInputDelta', id: 'call_2', delta: '}' }
      ])
      expect(
        Array.from(events).flatMap(event =>
          Predicate.isTagged(event, 'ToolCall') ? [[event.call.id, event.call.params]] : []
        )
      ).toEqual([
        ['call_1', { a: 1 }],
        ['call_2', {}]
      ])
    })
  )

  // A provider that numbers every call 0: a new id at a held index is a new call, never more
  // arguments of the earlier one, and each call's joined input is its own raw arguments.
  it.effect('starts a new call when an index is reused with a new id', () =>
    Effect.gen(function* () {
      const events = Array.from(
        yield* collectStreamEvents(
          chatSse([
            chatChunk({
              tool_calls: [
                { index: 0, id: 'call_1', function: { name: 'first', arguments: '{"a"' } }
              ]
            }),
            chatChunk({ tool_calls: [{ index: 0, function: { arguments: ':1}' } }] }),
            chatChunk({
              tool_calls: [
                { index: 0, id: 'call_2', function: { name: 'second', arguments: '{"b"' } }
              ]
            }),
            chatChunk({ tool_calls: [{ index: 0, function: { arguments: ':2}' } }] }),
            chatChunk({}, 'tool_calls')
          ])
        )
      )

      const joined = (id: string) =>
        events
          .flatMap(event =>
            Predicate.isTagged(event, 'ToolInputDelta') && event.id === id ? [event.delta] : []
          )
          .join('')

      expect(
        events.flatMap(event => (Predicate.isTagged(event, 'ToolInputStart') ? [event.id] : []))
      ).toEqual(['call_1', 'call_2'])
      expect([joined('call_1'), joined('call_2')]).toEqual(['{"a":1}', '{"b":2}'])
      expect(
        events.flatMap(event =>
          Predicate.isTagged(event, 'ToolCall') ? [[event.call.id, event.call.params]] : []
        )
      ).toEqual([
        ['call_1', { a: 1 }],
        ['call_2', { b: 2 }]
      ])
    })
  )

  it.effect('fails length finishes without completion', () =>
    Effect.gen(function* () {
      const error = yield* collectStreamEvents(
        chatSse([chatChunk({ content: 'cut' }, 'length')])
      ).pipe(Effect.flip)

      expect(error._tag).toBe('LLMError')
      expect(error).toMatchObject({ cause: 'invalid_response', retryable: false })
      expect(error.message).toContain('length')
    })
  )

  it.effect('fails unterminated streams without emitting done', () =>
    Effect.gen(function* () {
      const error = yield* collectStreamEvents(
        chatSse([chatChunk({ content: 'dangling' })], false)
      ).pipe(Effect.flip)

      expect(error._tag).toBe('LLMError')
      expect(error).toMatchObject({
        cause: 'invalid_response',
        retryable: false,
        provider: {
          provider: 'openai',
          kind: 'invalid_response',
          providerCode: 'incomplete_stream'
        }
      })
    })
  )

  it.effect('maps mid-stream error envelopes to coded provider errors', () =>
    Effect.gen(function* () {
      const error = yield* collectStreamEvents(
        chatSse([
          chatChunk({ content: 'partial' }),
          { type: 'error', error: { code: 'upstream_error', message: 'private detail' } }
        ])
      ).pipe(Effect.flip)

      expect(error._tag).toBe('LLMError')
      expect(error).toMatchObject({
        cause: 'provider_error',
        retryable: false,
        provider: { provider: 'openai', providerCode: 'upstream_error' }
      })
      expect(error.message).not.toContain('private detail')
    })
  )

  it.effect('reassembles events split across transport chunks', () =>
    Effect.gen(function* () {
      const payload = JSON.stringify({ choices: [{ delta: { content: 'Hi' } }] })
      const split = Math.floor(payload.length / 2)

      const events = yield* collectStreamEvents(
        rawSseStream([
          `data: ${payload.slice(0, split)}`,
          `${payload.slice(split)}\n\n`,
          'data: {"choices": [{',
          '"delta": {"content": "!"}}]}\n\n',
          'data: {"choices": [{"delta": {}, "finish_reason": "stop"}]}\n\n',
          'data: [DONE]\n\n'
        ])
      )

      expect(Array.from(events)).toMatchObject([
        { _tag: 'TextDelta', text: 'Hi' },
        { _tag: 'TextDelta', text: '!' },
        { _tag: 'Done', stopReason: 'stop' }
      ])
    })
  )

  it.effect('reassembles split CRLF before multiline continuations', () =>
    Effect.gen(function* () {
      const events = yield* collectStreamEvents(
        rawSseStream([
          'data: {"choices":\r',
          '\ndata: [{"delta": {"content": "Hi"}, "finish_reason": "stop"}]}\r\n\r\n',
          'data: [DONE]\n\n'
        ])
      )

      expect(Array.from(events)).toMatchObject([
        { _tag: 'TextDelta', text: 'Hi' },
        { _tag: 'Done', stopReason: 'stop' }
      ])
    })
  )

  it.effect('recognizes mixed-newline event boundaries', () =>
    Effect.gen(function* () {
      const first = 'data: {"choices": [{"delta": {"content": "A"}, "finish_reason": "stop"}]}'

      const second = 'data: {"choices": [{"delta": {"content": "B"}, "finish_reason": "stop"}]}'

      const events = yield* collectStreamEvents(
        rawSseStream([`${first}\n\r${second}\n\n`, 'data: [DONE]\n\n'])
      )

      expect(Array.from(events)).toMatchObject([
        { _tag: 'TextDelta', text: 'A' },
        { _tag: 'TextDelta', text: 'B' },
        { _tag: 'Done', stopReason: 'stop' }
      ])
    })
  )

  it.effect('recognizes CRLF-plus-CR event boundaries', () =>
    Effect.gen(function* () {
      const first = 'data: {"choices": [{"delta": {"content": "A"}, "finish_reason": "stop"}]}'

      const second = 'data: {"choices": [{"delta": {"content": "B"}, "finish_reason": "stop"}]}'

      const events = yield* collectStreamEvents(
        rawSseStream([`${first}\r\n\r${second}\n\n`, 'data: [DONE]\n\n'])
      )

      expect(Array.from(events)).toMatchObject([
        { _tag: 'TextDelta', text: 'A' },
        { _tag: 'TextDelta', text: 'B' },
        { _tag: 'Done', stopReason: 'stop' }
      ])
    })
  )

  it.effect('recognizes CR-plus-CRLF event boundaries', () =>
    Effect.gen(function* () {
      const first = 'data: {"choices": [{"delta": {"content": "A"}, "finish_reason": "stop"}]}'

      const second = 'data: {"choices": [{"delta": {"content": "B"}, "finish_reason": "stop"}]}'

      const events = yield* collectStreamEvents(
        rawSseStream([`${first}\r\r\n${second}\n\n`, 'data: [DONE]\n\n'])
      )

      expect(Array.from(events)).toMatchObject([
        { _tag: 'TextDelta', text: 'A' },
        { _tag: 'TextDelta', text: 'B' },
        { _tag: 'Done', stopReason: 'stop' }
      ])
    })
  )

  it.effect('keeps usage arriving after the finish chunk', () =>
    Effect.gen(function* () {
      const events = yield* collectStreamEvents(
        chatSse([
          { choices: [{ delta: { content: 'Hi' }, finish_reason: 'stop' }] },
          {
            choices: [],
            usage: { prompt_tokens: 4, completion_tokens: 2 }
          }
        ])
      )

      expect(Array.from(events)).toMatchObject([
        { _tag: 'TextDelta', text: 'Hi' },
        { _tag: 'Done', stopReason: 'stop' },
        { _tag: 'Usage', usage: { input: { total: 4 }, output: { total: 2 } } }
      ])
    })
  )

  it.effect('tolerates split CRLF across transport chunks', () =>
    Effect.gen(function* () {
      const events = yield* collectStreamEvents(
        rawSseStream([
          'data: {"choices": [{"delta": {"content": "Hi"}}]}\r',
          '\n\n',
          'data: {"choices": [{"delta": {}, "finish_reason": "stop"}]}\n\n',
          'data: [DONE]\n\n'
        ])
      )

      expect(Array.from(events)).toMatchObject([
        { _tag: 'TextDelta', text: 'Hi' },
        { _tag: 'Done', stopReason: 'stop' }
      ])
    })
  )

  it.effect('joins multiline data lines into one event', () =>
    Effect.gen(function* () {
      const events = yield* collectStreamEvents(
        rawSseStream([
          'data: {"choices":\ndata: [{"delta": {"content": "Hi"}, "finish_reason": "stop"}]}\n\n',
          'data: [DONE]\n\n'
        ])
      )

      expect(Array.from(events)).toMatchObject([
        { _tag: 'TextDelta', text: 'Hi' },
        { _tag: 'Done', stopReason: 'stop' }
      ])
    })
  )

  it.effect('ignores frames after the terminal marker', () =>
    Effect.gen(function* () {
      const events = yield* collectStreamEvents(
        rawSseStream([
          'data: {"choices": [{"delta": {"content": "Hi"}, "finish_reason": "stop"}]}\n\n',
          'data: [DONE]\n\n',
          'data: {broken\n\n',
          'data: {"choices": [{"delta": {"content": "LATE"}}]}\n\n'
        ])
      )

      expect(Array.from(events)).toMatchObject([
        { _tag: 'TextDelta', text: 'Hi' },
        { _tag: 'Done', stopReason: 'stop' }
      ])
    })
  )

  it.effect('fails tool calls without identities', () =>
    Effect.gen(function* () {
      const error = yield* collectStreamEvents(
        chatSse([
          { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{}' } }] } }] },
          { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }
        ])
      ).pipe(Effect.flip)

      expect(error._tag).toBe('LLMError')
      expect(error).toMatchObject({
        cause: 'invalid_response',
        retryable: false,
        provider: {
          provider: 'openai',
          kind: 'invalid_response',
          providerCode: 'invalid_tool_call',
          stream: { protocol: 'chat-completions', responseFormat: 'sse', terminalSeen: true }
        }
      })
      expect(error.message).toBe('Invalid OpenAI streamed tool call')
    })
  )

  it.effect('codes stream payloads that are not JSON without leaking them', () =>
    Effect.gen(function* () {
      const error = yield* collectStreamEvents(
        rawSseStream(['data: upstream private detail\n\n', 'data: [DONE]\n\n'])
      ).pipe(Effect.flip)

      expect(error).toMatchObject({
        _tag: 'LLMError',
        cause: 'invalid_response',
        retryable: false,
        message: 'Invalid OpenAI stream event',
        provider: {
          provider: 'openai',
          kind: 'invalid_response',
          providerCode: 'invalid_stream_json',
          stream: { protocol: 'chat-completions', outputStarted: false, terminalSeen: false }
        }
      })
      expect(JSON.stringify(error)).not.toContain('private detail')
    })
  )

  it.effect('codes stream chunks of the wrong shape', () =>
    Effect.gen(function* () {
      const error = yield* collectStreamEvents(chatSse([{ choices: null }])).pipe(Effect.flip)

      expect(error).toMatchObject({
        cause: 'invalid_response',
        provider: {
          kind: 'invalid_response',
          providerCode: 'invalid_stream_chunk',
          stream: { invalidField: { path: '$.choices', received: 'null' } }
        }
      })
    })
  )

  it.effect('names the rejected chunk field without leaking its value', () =>
    Effect.gen(function* () {
      const error = yield* collectStreamEvents(
        chatSse([
          chatChunk({ content: 'Hi' }),
          chatChunk({ tool_calls: [{ index: 0, id: 'call_1', function: 'private detail' }] })
        ])
      ).pipe(Effect.flip)

      expect(error).toMatchObject({
        cause: 'invalid_response',
        provider: {
          providerCode: 'invalid_stream_chunk',
          stream: {
            outputStarted: true,
            invalidField: { path: '$.choices[].delta.tool_calls[].function', received: 'string' }
          }
        }
      })
      expect(JSON.stringify(error)).not.toContain('private detail')
    })
  )

  it.effect('names a rejected nullable field through its union', () =>
    Effect.gen(function* () {
      const error = yield* collectStreamEvents(
        chatSse([chatChunk({ tool_calls: [{ index: 0, id: 5 }] })])
      ).pipe(Effect.flip)

      expect(error).toMatchObject({
        provider: {
          providerCode: 'invalid_stream_chunk',
          stream: {
            invalidField: { path: '$.choices[].delta.tool_calls[].id', received: 'number' }
          }
        }
      })
    })
  )

  it.effect('reads null optional chunk fields as absent', () =>
    Effect.gen(function* () {
      const events = yield* collectStreamEvents(
        chatSse([
          { ...chatChunk({ role: 'assistant', content: null, tool_calls: null }), usage: null },
          chatChunk({
            tool_calls: [
              {
                index: 0,
                id: 'call_1',
                type: 'function',
                function: { name: 'lookup', arguments: null }
              }
            ]
          }),
          chatChunk({
            tool_calls: [{ index: null, id: null, function: { name: null, arguments: '{"q":1}' } }]
          }),
          chatChunk({ tool_calls: [{ index: 0, function: null }] }),
          { choices: [{ delta: null, finish_reason: 'tool_calls' }], usage: null },
          {
            choices: [],
            usage: {
              prompt_tokens: 7,
              completion_tokens: 3,
              prompt_tokens_details: null,
              completion_tokens_details: { reasoning_tokens: null }
            }
          },
          { choices: [], usage: null }
        ])
      )

      expect(Array.from(events)).toMatchObject([
        { _tag: 'ToolInputStart', id: 'call_1', name: 'lookup' },
        { _tag: 'ToolInputDelta', id: 'call_1', delta: '{"q":1}' },
        { _tag: 'ToolCall', call: { id: 'call_1', name: 'lookup', params: { q: 1 } } },
        { _tag: 'Done', stopReason: 'tool_use' },
        {
          _tag: 'Usage',
          usage: { input: { total: 7, uncached: 7 }, output: { total: 3, text: 3 } }
        }
      ])

      const usage = Array.from(events).find(event => Predicate.isTagged(event, 'Usage'))

      expect(usage?.usage.input.cacheRead).toBeUndefined()
      expect(usage?.usage.output.reasoning).toBeUndefined()
    })
  )

  it.effect('still fails streamed tool calls whose id only ever arrives as null', () =>
    Effect.gen(function* () {
      const error = yield* collectStreamEvents(
        chatSse([
          chatChunk({
            tool_calls: [{ index: 0, id: null, function: { name: 'lookup', arguments: '{}' } }]
          }),
          chatChunk({}, 'tool_calls')
        ])
      ).pipe(Effect.flip)

      expect(error).toMatchObject({
        cause: 'invalid_response',
        provider: { providerCode: 'invalid_tool_call' }
      })
    })
  )

  // A model returned a call with an empty name in production; building it threw a defect that
  // skipped the loop's retries and every host failure handler.
  it.effect('fails a streamed tool call with an empty name as a typed error', () =>
    Effect.gen(function* () {
      const error = yield* collectStreamEvents(
        chatSse([
          chatChunk({
            tool_calls: [{ index: 0, id: 'call_1', function: { name: '', arguments: '{}' } }]
          }),
          chatChunk({}, 'tool_calls')
        ])
      ).pipe(Effect.flip)

      expect(error).toMatchObject({
        _tag: 'LLMError',
        cause: 'invalid_response',
        retryable: false,
        message: 'Invalid OpenAI streamed tool call',
        provider: { providerCode: 'invalid_tool_call', stream: { terminalSeen: true } }
      })
    })
  )

  it.effect('keeps a tool call identity that a later chunk repeats as empty', () =>
    Effect.gen(function* () {
      const events = yield* collectStreamEvents(
        chatSse([
          chatChunk({
            tool_calls: [{ index: 0, id: 'call_1', function: { name: 'lookup', arguments: '' } }]
          }),
          chatChunk({
            tool_calls: [{ index: 0, id: '', function: { name: '', arguments: '{"q":1}' } }]
          }),
          chatChunk({}, 'tool_calls')
        ])
      )

      // The later chunk's empty id and name start nothing again: one start, then its arguments.
      expect(Array.from(events)).toMatchObject([
        { _tag: 'ToolInputStart', id: 'call_1', name: 'lookup' },
        { _tag: 'ToolInputDelta', id: 'call_1', delta: '{"q":1}' },
        { _tag: 'ToolCall', call: { id: 'call_1', name: 'lookup', params: { q: 1 } } },
        { _tag: 'Done', stopReason: 'tool_use' }
      ])
    })
  )

  it.effect('codes reasoning that is not text after earlier output', () =>
    Effect.gen(function* () {
      const error = yield* collectStreamEvents(
        sseStreamResponse([
          `data: ${JSON.stringify(chatChunk({ reasoning_content: 'Thinking' }))}\n\n`,
          `data: ${JSON.stringify(chatChunk({ reasoning: { text: 'nested' } }))}\n\n`
        ]),
        true
      ).pipe(Effect.flip)

      expect(error).toMatchObject({
        cause: 'invalid_response',
        provider: {
          providerCode: 'invalid_reasoning',
          stream: { outputStarted: true, terminalSeen: false }
        }
      })
    })
  )

  it.effect('codes streamed tool arguments that are not JSON', () =>
    Effect.gen(function* () {
      const error = yield* collectStreamEvents(
        chatSse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: 'call_1', function: { name: 'lookup', arguments: '{"q":' } }
                  ]
                }
              }
            ]
          },
          { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }
        ])
      ).pipe(Effect.flip)

      expect(error).toMatchObject({
        cause: 'invalid_response',
        provider: { providerCode: 'invalid_tool_arguments', stream: { terminalSeen: true } }
      })
    })
  )

  it.effect('codes usage without token counts', () =>
    Effect.gen(function* () {
      const error = yield* collectStreamEvents(
        chatSse([
          { choices: [{ delta: { content: 'Hi' }, finish_reason: 'stop' }] },
          { choices: [], usage: { input_tokens: 3 } }
        ])
      ).pipe(Effect.flip)

      expect(error).toMatchObject({
        cause: 'invalid_response',
        provider: { providerCode: 'invalid_usage', stream: { outputStarted: true } }
      })
    })
  )

  it.effect('fails filtered finishes without completion', () =>
    Effect.gen(function* () {
      const error = yield* collectStreamEvents(
        chatSse([{ choices: [{ delta: { content: 'cut' }, finish_reason: 'content_filter' }] }])
      ).pipe(Effect.flip)

      expect(error._tag).toBe('LLMError')
      expect(error).toMatchObject({
        cause: 'invalid_response',
        retryable: false,
        provider: { provider: 'openai', kind: 'invalid_response', providerCode: 'content_filter' }
      })
    })
  )

  it.effect('fails unknown finishes without leaking the reason', () =>
    Effect.gen(function* () {
      const error = yield* collectStreamEvents(
        chatSse([{ choices: [{ delta: {}, finish_reason: 'bogus_reason' }] }])
      ).pipe(Effect.flip)

      expect(error._tag).toBe('LLMError')
      expect(error).toMatchObject({
        cause: 'provider_error',
        retryable: false,
        provider: { provider: 'openai', providerCode: 'bogus_reason' }
      })
      expect(error.message).toBe('OpenAI stream stopped with unrecognized finish reason')
      expect(error.message).not.toContain('bogus_reason')
    })
  )

  it.effect('classifies mid-stream rate limits as retryable', () =>
    Effect.gen(function* () {
      const error = yield* collectStreamEvents(
        chatSse([
          chatChunk({ content: 'partial' }),
          { error: { code: 'rate_limit', message: 'slow down' } }
        ])
      ).pipe(Effect.flip)

      expect(error._tag).toBe('LLMError')
      expect(error).toMatchObject({
        cause: 'rate_limit',
        retryable: true,
        provider: { provider: 'openai', kind: 'rate_limit', providerCode: 'rate_limit' }
      })
      expect(error.message).not.toContain('slow down')
    })
  )

  it.effect('requests deltas with usage options', () =>
    Effect.gen(function* () {
      const requests: Array<CapturedRequest> = []

      const layer = makeStreamingProviderLayer(
        makeHttpClientLayer(chatSse([chatChunk({ content: 'ok' }, 'stop')]), requests)
      )

      yield* Effect.gen(function* () {
        const provider = yield* LLMProvider

        return yield* provider
          .stream({
            messages: [UserMessage.make({ content: 'hello' })],
            tools: [],
            model: 'gpt-test',
            systemPrompt: 'Be brief.'
          })
          .pipe(Stream.runCollect)
      }).pipe(Effect.provide(layer))

      const rawBody = requests[0]?.request.body

      expect(rawBody?._tag).toBe('Uint8Array')

      if (rawBody?._tag !== 'Uint8Array') {
        expect.fail('Expected uint8 request body')
      }

      const body = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))(
        new TextDecoder().decode(rawBody.body)
      )

      expect(body).toMatchObject({ stream: true, stream_options: { include_usage: true } })
    })
  )

  it.effect('fails explicit JSON 2xx responses before consuming the body', () =>
    Effect.gen(function* () {
      const secret = 'sentinel-secret-token'

      const response = Response.json(
        { choices: [{ message: { content: `body echoes ${secret}` } }] },
        {
          status: 200,
          headers: {
            'content-type': `application/json; boundary=${secret}`,
            'x-upstream-secret': secret
          }
        }
      )

      const error = yield* collectStreamEvents(response).pipe(Effect.flip)

      expect(error._tag).toBe('LLMError')
      expect(error).toMatchObject({
        cause: 'invalid_response',
        retryable: false,
        provider: {
          provider: 'openai',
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
      expect(response.bodyUsed).toBe(false)
    })
  )

  it.effect('fails explicit HTML 2xx responses as other content', () =>
    Effect.gen(function* () {
      const secret = 'sentinel-secret-token'

      const error = yield* collectStreamEvents(
        new Response(`<html>echoes ${secret}</html>`, {
          status: 200,
          headers: { 'content-type': 'text/html' }
        })
      ).pipe(Effect.flip)

      expect(error._tag).toBe('LLMError')
      expect(error).toMatchObject({
        cause: 'invalid_response',
        retryable: false,
        provider: {
          provider: 'openai',
          kind: 'invalid_response',
          status: 200,
          providerCode: 'unexpected_content_type',
          stream: {
            protocol: 'chat-completions',
            responseFormat: 'other',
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

  it.effect('accepts mixed-case SSE content type with parameters', () =>
    Effect.gen(function* () {
      const events = yield* collectStreamEvents(
        rawSseStreamWithHeaders(
          [
            'data: {"choices": [{"delta": {"content": "Hi"}, "finish_reason": "stop"}]}\n\n',
            'data: [DONE]\n\n'
          ],
          { 'content-type': 'TEXT/EVENT-STREAM; charset=utf-8' }
        )
      )

      expect(Array.from(events)).toMatchObject([
        { _tag: 'TextDelta', text: 'Hi' },
        { _tag: 'Done', stopReason: 'stop' }
      ])
    })
  )

  it.effect('keeps parsing valid SSE without a content type', () =>
    Effect.gen(function* () {
      const events = yield* collectStreamEvents(
        headerlessSseStream([
          'data: {"choices": [{"delta": {"content": "Hi"}, "finish_reason": "stop"}]}\n\n',
          'data: [DONE]\n\n'
        ])
      )

      expect(Array.from(events)).toMatchObject([
        { _tag: 'TextDelta', text: 'Hi' },
        { _tag: 'Done', stopReason: 'stop' }
      ])
    })
  )

  it.effect('reports empty SSE streams with zero counters', () =>
    Effect.gen(function* () {
      const error = yield* collectStreamEvents(sseStreamResponse([])).pipe(Effect.flip)

      expect(error._tag).toBe('LLMError')
      expect(error).toMatchObject({
        cause: 'invalid_response',
        retryable: false,
        provider: {
          provider: 'openai',
          kind: 'invalid_response',
          providerCode: 'incomplete_stream',
          stream: {
            protocol: 'chat-completions',
            responseFormat: 'sse',
            receivedBytes: 0,
            bufferedChars: 0,
            outputStarted: false,
            terminalSeen: false
          }
        }
      })
    })
  )

  it.effect('reports EOF without a terminal with byte and output counters', () =>
    Effect.gen(function* () {
      const chunks = [
        'data: {"choices": [{"delta": {"content": "partial"}}]}\n\n',
        'data: {"choices": [{"delta": {"content": " out"}}]}\n\n'
      ]

      const expectedBytes = chunks.reduce(
        (total, chunk) => total + new TextEncoder().encode(chunk).byteLength,
        0
      )

      const error = yield* collectStreamEvents(rawSseStream(chunks)).pipe(Effect.flip)

      expect(error._tag).toBe('LLMError')
      expect(error).toMatchObject({
        cause: 'invalid_response',
        retryable: false,
        provider: {
          provider: 'openai',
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

  it.effect('keeps unterminated terminal frames failing with buffered chars', () =>
    Effect.gen(function* () {
      const error = yield* collectStreamEvents(
        rawSseStream([
          'data: {"choices": [{"delta": {"content": "Hi"}}]}\n\n',
          'data: {"choices": [{"delta": {}, "finish_reason": "stop"}]}'
        ])
      ).pipe(Effect.flip)

      expect(error._tag).toBe('LLMError')

      if (!Predicate.isTagged(error, 'LLMError')) expect.fail('Expected LLMError')

      expect(error).toMatchObject({
        cause: 'invalid_response',
        retryable: false,
        provider: {
          providerCode: 'incomplete_stream',
          stream: {
            protocol: 'chat-completions',
            responseFormat: 'sse',
            outputStarted: true,
            terminalSeen: false
          }
        }
      })
      expect(error.provider?.stream?.bufferedChars ?? 0).toBeGreaterThan(0)
    })
  )

  it.effect('preserves byte counters across split CRLF and multi-byte UTF-8 chunks', () =>
    Effect.gen(function* () {
      const frames = [
        'data: {"choices": [{"delta": {"content": "h\u00e9llo w\u00f6rld"}}]}\r\n\r\n',
        'data: {"choices": [{"delta": {"content": " more"}}]}\r\n\r\n'
      ].join('')

      const bytes = new TextEncoder().encode(frames)

      const error = yield* collectStreamEvents(
        byteChunkResponse(
          Array.from(bytes, byte => Uint8Array.of(byte)),
          {
            'content-type': 'text/event-stream'
          }
        )
      ).pipe(Effect.flip)

      expect(error._tag).toBe('LLMError')
      // Split CRLF may leave a whitespace tail, so bufferedChars is intentionally omitted.
      expect(error).toMatchObject({
        cause: 'invalid_response',
        provider: {
          providerCode: 'incomplete_stream',
          stream: {
            protocol: 'chat-completions',
            responseFormat: 'sse',
            receivedBytes: bytes.byteLength,
            outputStarted: true,
            terminalSeen: false
          }
        }
      })
    })
  )

  it.effect('completes a finish reason and DONE across split byte boundaries', () =>
    Effect.gen(function* () {
      const frames = [
        'data: {"choices": [{"delta": {"content": "h\u00e9llo w\u00f6rld"}}]}\r\n\r\n',
        'data: {"choices": [{"delta": {}, "finish_reason": "stop"}]}\r\n\r\n',
        'data: [DONE]\r\n\r\n'
      ].join('')

      const bytes = new TextEncoder().encode(frames)

      const events = yield* collectStreamEvents(
        byteChunkResponse(
          Array.from(bytes, byte => Uint8Array.of(byte)),
          {
            'content-type': 'text/event-stream'
          }
        )
      )

      expect(Array.from(events)).toMatchObject([
        { _tag: 'TextDelta', text: 'héllo wörld' },
        { _tag: 'Done', stopReason: 'stop' }
      ])
    })
  )

  it.effect('completes on a processed finish reason without DONE', () =>
    Effect.gen(function* () {
      const events = yield* collectStreamEvents(
        chatSse([chatChunk({ content: 'Hi' }, 'stop')], false)
      )

      expect(Array.from(events)).toMatchObject([
        { _tag: 'TextDelta', text: 'Hi' },
        { _tag: 'Done', stopReason: 'stop' }
      ])
    })
  )

  it.effect('completes on DONE without a finish reason', () =>
    Effect.gen(function* () {
      const events = yield* collectStreamEvents(chatSse([chatChunk({ content: 'Hi' })], true))

      expect(Array.from(events)).toMatchObject([
        { _tag: 'TextDelta', text: 'Hi' },
        { _tag: 'Done', stopReason: 'stop' }
      ])
    })
  )

  it.effect('keeps HTTP error classification unchanged for streaming requests', () =>
    Effect.gen(function* () {
      const error = yield* collectStreamEvents(
        Response.json(
          { error: { code: 'server_error', message: 'private-upstream-text' } },
          {
            status: 503
          }
        )
      ).pipe(Effect.flip)

      expect(error._tag).toBe('LLMError')
      expect(error).toMatchObject({
        cause: 'provider_error',
        retryable: true,
        provider: {
          provider: 'openai',
          kind: 'server_error',
          status: 503,
          providerCode: 'server_error'
        }
      })
      expect(error.message).not.toContain('private-upstream-text')
    })
  )
})
