import { Cause, Effect, Exit, Layer, Option, Predicate, Result, Stream } from 'effect'
import * as Schema from 'effect/Schema'
import { Headers, HttpClient, HttpClientResponse, type HttpClientRequest } from 'effect/http'
import { describe, expect, it } from '@effect/vitest'
import {
  ImagePart,
  TextPart,
  ToolDef,
  UserMessage,
  inlineBase64Source
} from '@yolk-sdk/agent/protocol'
import { LLMProvider, type LLMEvent } from '@yolk-sdk/agent/loop'
import { OAuthAccessToken } from '@yolk-sdk/agent/oauth'
import {
  openAiCodexProviderId,
  openAiCodexResponsesUrl
} from '@yolk-sdk/agent/providers/openai/codex'
import { makeOpenAiCodexProviderLayer } from '@yolk-sdk/agent/providers/openai/codex-provider'

/** A keepalive (`Heartbeat`) says nothing about the mapping: these tests read model events. */
const isModelEvent = (event: LLMEvent) => !Predicate.isTagged(event, 'Heartbeat')

type CapturedRequest = {
  readonly request: HttpClientRequest.HttpClientRequest
}

const token = new OAuthAccessToken({
  provider: openAiCodexProviderId,
  accessToken: 'access-token',
  expiresAt: Date.now() + 60_000,
  accountId: 'acct_test'
})

const makeProviderLayer = (httpClientLayer: Layer.Layer<HttpClient.HttpClient>) =>
  makeOpenAiCodexProviderLayer({ token, maxOutputTokens: 123 }).pipe(Layer.provide(httpClientLayer))

const isJson = Schema.is(Schema.Json)

const makeHttpClientLayer = (
  responseBody: Schema.Json,
  requests: Array<CapturedRequest>,
  status = 200
) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(request =>
      Effect.sync(() => {
        requests.push({ request })

        if (!isJson(responseBody)) {
          throw new TypeError('JSON fixture requires a finite JSON value')
        }

        return HttpClientResponse.fromWeb(
          request,
          new Response(JSON.stringify(responseBody), {
            status,
            headers: { 'content-type': 'application/json' }
          })
        )
      })
    )
  )

const makeRawHttpClientLayer = (responseBody: string, requests: Array<CapturedRequest>) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(request =>
      Effect.sync(() => {
        requests.push({ request })

        return HttpClientResponse.fromWeb(
          request,
          new Response(responseBody, {
            status: 200,
            headers: { 'content-type': 'text/plain' }
          })
        )
      })
    )
  )

const makeOpenSseHttpClientLayer = (responseChunk: string, requests: Array<CapturedRequest>) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(request =>
      Effect.sync(() => {
        requests.push({ request })

        return HttpClientResponse.fromWeb(
          request,
          new Response(
            new ReadableStream<Uint8Array>({
              start: controller => {
                controller.enqueue(new TextEncoder().encode(responseChunk))
              }
            }),
            {
              status: 200,
              headers: { 'content-type': 'text/plain' }
            }
          )
        )
      })
    )
  )

const makeCancelableOpenSseHttpClientLayer = (input: {
  readonly responseChunk: string
  readonly requests: Array<CapturedRequest>
  readonly onCancel: () => void
}) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(request =>
      Effect.sync(() => {
        input.requests.push({ request })

        return HttpClientResponse.fromWeb(
          request,
          new Response(
            new ReadableStream<Uint8Array>({
              start: controller => {
                controller.enqueue(new TextEncoder().encode(input.responseChunk))
              },
              cancel: () => {
                input.onCancel()
              }
            }),
            {
              status: 200,
              headers: { 'content-type': 'text/plain' }
            }
          )
        )
      })
    )
  )

const readCapturedBody = (requests: ReadonlyArray<CapturedRequest>) => {
  const body = requests[0]?.request.body
  expect(body?._tag).toBe('Uint8Array')

  if (body?._tag !== 'Uint8Array') {
    expect.fail('Expected OpenAI Codex request body to be text')
  }

  return JSON.parse(new TextDecoder().decode(body.body))
}

const readCapturedHeaders = (requests: ReadonlyArray<CapturedRequest>) => {
  const headers = requests[0]?.request.headers
  expect(headers).toBeDefined()

  if (headers === undefined) {
    expect.fail('Expected OpenAI Codex request headers')
  }

  return headers
}

describe('OpenAiCodexProviderLayer', () => {
  it.effect('rejects non-finite JSON fixtures when the fake request executes', () =>
    Effect.gen(function* () {
      for (const body of [Infinity, { n: Infinity }]) {
        const requests: Array<CapturedRequest> = []
        const layer = makeHttpClientLayer(body, requests)
        expect(requests).toHaveLength(0)

        const exit = yield* Effect.gen(function* () {
          const client = yield* HttpClient.HttpClient

          return yield* client.get('https://fixture.invalid')
        }).pipe(Effect.provide(layer), Effect.exit)

        if (Exit.isSuccess(exit)) {
          expect.fail('Expected finite JSON fixture rejection')
        }

        expect(Cause.hasFails(exit.cause)).toBe(false)
        expect(Cause.hasInterrupts(exit.cause)).toBe(false)
        expect(exit.cause.reasons).toHaveLength(1)
        expect(Cause.findDefect(exit.cause)).toEqual(
          Result.succeed(new TypeError('JSON fixture requires a finite JSON value'))
        )
        expect(requests).toHaveLength(1)
      }
    })
  )

  it.effect('serializes fixture values at request time with raw own keys intact', () =>
    Effect.gen(function* () {
      const requests: Array<CapturedRequest> = []
      const body = { ['__proto__']: { owned: true }, constructor: null, enabled: false, count: 0 }
      const layer = makeHttpClientLayer(body, requests, 418)
      body.count = 2
      expect(requests).toHaveLength(0)

      const response = yield* Effect.gen(function* () {
        const client = yield* HttpClient.HttpClient

        return yield* client.get('https://fixture.invalid')
      }).pipe(Effect.provide(layer))

      const text = yield* response.text
      expect(text).toBe('{"__proto__":{"owned":true},"constructor":null,"enabled":false,"count":2}')
      expect(response.status).toBe(418)
      expect(requests).toHaveLength(1)
      expect(requests[0]?.request).toBe(response.request)
    })
  )

  it.effect('maps a text request to OpenAI Codex responses', () =>
    Effect.gen(function* () {
      const requests: Array<CapturedRequest> = []

      const layer = makeProviderLayer(
        makeHttpClientLayer({ output_text: 'ok', output: [] }, requests)
      )

      const eventsChunk = yield* Effect.gen(function* () {
        const provider = yield* LLMProvider

        return yield* provider
          .stream({
            messages: [UserMessage.make({ content: 'hello' })],
            tools: [],
            model: 'gpt-5.4',
            systemPrompt: 'Be brief.'
          })
          .pipe(Stream.filter(isModelEvent), Stream.runCollect)
      }).pipe(Effect.provide(layer))

      const requestBody = readCapturedBody(requests)
      const headers = readCapturedHeaders(requests)

      expect(requests[0]?.request.url).toBe(openAiCodexResponsesUrl)
      expect(Option.getOrUndefined(Headers.get(headers, 'authorization'))).toBe(
        'Bearer access-token'
      )
      expect(Option.getOrUndefined(Headers.get(headers, 'ChatGPT-Account-Id'))).toBe('acct_test')
      expect(requestBody).not.toHaveProperty('max_output_tokens')
      expect(requestBody).toMatchObject({
        model: 'gpt-5.4',
        instructions: 'Be brief.',
        input: [{ role: 'user', content: 'hello' }],
        store: false,
        stream: true,
        reasoning: { effort: 'low', summary: 'auto' }
      })
      expect(Array.from(eventsChunk).map(event => event._tag)).toEqual(['TextDelta', 'Done'])
    })
  )

  it.effect('maps OpenAI Codex function calls to tool call events', () =>
    Effect.gen(function* () {
      const requests: Array<CapturedRequest> = []

      const layer = makeProviderLayer(
        makeHttpClientLayer(
          {
            output: [
              {
                type: 'function_call',
                call_id: 'call_1',
                name: 'weather',
                arguments: '{"city":"Paris"}'
              }
            ]
          },
          requests
        )
      )

      const eventsChunk = yield* Effect.gen(function* () {
        const provider = yield* LLMProvider

        return yield* provider
          .stream({
            messages: [UserMessage.make({ content: 'weather?' })],
            tools: [ToolDef.make({ name: 'weather', description: 'Get weather.', parameters: {} })],
            model: 'gpt-5.4',
            systemPrompt: 'Use tools.'
          })
          .pipe(Stream.filter(isModelEvent), Stream.runCollect)
      }).pipe(Effect.provide(layer))

      const requestBody = readCapturedBody(requests)
      const events = Array.from(eventsChunk)

      expect(requestBody).toMatchObject({
        parallel_tool_calls: true,
        tools: [
          {
            type: 'function',
            name: 'weather',
            description: 'Get weather.',
            parameters: {}
          }
        ]
      })
      expect(events.map(event => event._tag)).toEqual(['ToolCall', 'Done'])
      expect(events[0]).toMatchObject({
        call: { id: 'call_1', name: 'weather', params: { city: 'Paris' } }
      })
    })
  )

  it.effect('maps image user content to OpenAI Codex responses input', () =>
    Effect.gen(function* () {
      const requests: Array<CapturedRequest> = []

      const layer = makeProviderLayer(
        makeHttpClientLayer({ output_text: 'ok', output: [] }, requests)
      )

      yield* Effect.gen(function* () {
        const provider = yield* LLMProvider

        return yield* provider
          .stream({
            messages: [
              UserMessage.make({
                content: [
                  TextPart.make({ text: 'Describe this image' }),
                  ImagePart.make({ source: inlineBase64Source('abc'), mimeType: 'image/png' })
                ]
              })
            ],
            tools: [],
            model: 'gpt-5.5',
            systemPrompt: 'Be brief.'
          })
          .pipe(Stream.filter(isModelEvent), Stream.runCollect)
      }).pipe(Effect.provide(layer))

      expect(readCapturedBody(requests)).toMatchObject({
        input: [
          {
            role: 'user',
            content: [
              { type: 'input_text', text: 'Describe this image' },
              { type: 'input_image', image_url: 'data:image/png;base64,abc' }
            ]
          }
        ]
      })
    })
  )

  it.effect('parses streamed OpenAI Codex function calls before completion', () =>
    Effect.gen(function* () {
      const requests: Array<CapturedRequest> = []

      const layer = makeProviderLayer(
        makeRawHttpClientLayer(
          [
            'event: response.output_item.done',
            'data: {"type":"response.output_item.done","output_index":0,"item":{"type":"function_call","id":"fc_1","call_id":"call_1","name":"web_search","arguments":"{\\"query\\":\\"magoz.com\\"}","status":"completed"}}',
            '',
            'event: response.completed',
            'data: {"type":"response.completed","response":{"output":[]}}',
            ''
          ].join('\n'),
          requests
        )
      )

      const eventsChunk = yield* Effect.gen(function* () {
        const provider = yield* LLMProvider

        return yield* provider
          .stream({
            messages: [UserMessage.make({ content: 'what is magoz.com about?' })],
            tools: [
              ToolDef.make({ name: 'web_search', description: 'Search web.', parameters: {} })
            ],
            model: 'gpt-5.4',
            systemPrompt: 'Use tools.'
          })
          .pipe(Stream.filter(isModelEvent), Stream.runCollect)
      }).pipe(Effect.provide(layer))

      const events = Array.from(eventsChunk)
      expect(events.map(event => event._tag)).toEqual(['ToolCall', 'Done'])
      expect(events[0]).toMatchObject({
        call: { id: 'call_1', name: 'web_search', params: { query: 'magoz.com' } }
      })
      expect(events[1]).toMatchObject({ stopReason: 'tool_use' })
    })
  )

  it.effect('ends streamed OpenAI Codex function calls as tool use without completion event', () =>
    Effect.gen(function* () {
      const requests: Array<CapturedRequest> = []

      const layer = makeProviderLayer(
        makeRawHttpClientLayer(
          [
            'event: response.output_item.done',
            'data: {"type":"response.output_item.done","output_index":0,"item":{"type":"function_call","id":"fc_1","call_id":"call_1","name":"web_search","arguments":"{\\"query\\":\\"magoz.com\\"}","status":"completed"}}',
            ''
          ].join('\n'),
          requests
        )
      )

      const eventsChunk = yield* Effect.gen(function* () {
        const provider = yield* LLMProvider

        return yield* provider
          .stream({
            messages: [UserMessage.make({ content: 'what is magoz.com about?' })],
            tools: [
              ToolDef.make({ name: 'web_search', description: 'Search web.', parameters: {} })
            ],
            model: 'gpt-5.4',
            systemPrompt: 'Use tools.'
          })
          .pipe(Stream.filter(isModelEvent), Stream.runCollect)
      }).pipe(Effect.provide(layer))

      const events = Array.from(eventsChunk)
      expect(events.map(event => event._tag)).toEqual(['ToolCall', 'Done'])
      expect(events[1]).toMatchObject({ stopReason: 'tool_use' })
    })
  )

  it.effect('passes custom reasoning effort to OpenAI Codex', () =>
    Effect.gen(function* () {
      const requests: Array<CapturedRequest> = []

      const layer = makeProviderLayer(
        makeHttpClientLayer({ output_text: 'ok', output: [] }, requests)
      )

      yield* Effect.gen(function* () {
        const provider = yield* LLMProvider

        return yield* provider
          .stream({
            messages: [UserMessage.make({ content: 'hello' })],
            tools: [],
            model: 'gpt-5.4',
            reasoningEffort: 'high',
            systemPrompt: 'Be brief.'
          })
          .pipe(Stream.filter(isModelEvent), Stream.runCollect)
      }).pipe(Effect.provide(layer))

      expect(readCapturedBody(requests)).toMatchObject({
        reasoning: { effort: 'high', summary: 'auto' }
      })
    })
  )

  it.effect('rejects empty OpenAI Codex responses', () =>
    Effect.gen(function* () {
      const requests: Array<CapturedRequest> = []

      const layer = makeProviderLayer(
        makeHttpClientLayer({ output_text: '', output: [] }, requests)
      )

      const result = yield* Effect.gen(function* () {
        const provider = yield* LLMProvider

        return yield* provider
          .stream({
            messages: [UserMessage.make({ content: 'hello' })],
            tools: [],
            model: 'gpt-5.4',
            systemPrompt: 'Be brief.'
          })
          .pipe(Stream.filter(isModelEvent), Stream.runCollect)
      }).pipe(Effect.provide(layer), Effect.result)

      expect(Result.isFailure(result)).toBe(true)

      if (Result.isFailure(result)) {
        expect(Predicate.isTagged(result.failure, 'LLMError')).toBe(true)
        expect(result.failure).toMatchObject({
          cause: 'invalid_response',
          message: 'OpenAI Codex response did not include text or tool calls'
        })
      }
    })
  )

  it.effect('parses OpenAI Codex SSE even when content type is not event-stream', () =>
    Effect.gen(function* () {
      const requests: Array<CapturedRequest> = []

      const layer = makeProviderLayer(
        makeRawHttpClientLayer(
          [
            'event: response.output_text.delta',
            'data: {"type":"response.output_text.delta","delta":"oauth ","item_id":"msg_1"}',
            '',
            'event: response.output_text.delta',
            'data: {"type":"response.output_text.delta","delta":"smoke ok","item_id":"msg_1"}',
            '',
            'event: response.completed',
            'data: {"type":"response.completed","response":{"output":[{"type":"message","content":[{"type":"output_text","text":"oauth smoke ok"}]}]}}',
            ''
          ].join('\n'),
          requests
        )
      )

      const eventsChunk = yield* Effect.gen(function* () {
        const provider = yield* LLMProvider

        return yield* provider
          .stream({
            messages: [UserMessage.make({ content: 'hello' })],
            tools: [],
            model: 'gpt-5.4',
            systemPrompt: 'Be brief.'
          })
          .pipe(Stream.filter(isModelEvent), Stream.runCollect)
      }).pipe(Effect.provide(layer))

      const events = Array.from(eventsChunk)
      expect(events.map(event => event._tag)).toEqual(['TextDelta', 'TextDelta', 'Done'])
      expect(
        events.map(event => (Predicate.isTagged(event, 'TextDelta') ? event.text : event._tag))
      ).toEqual(['oauth ', 'smoke ok', 'Done'])
    })
  )

  it.effect('parses OpenAI Codex reasoning summary deltas', () =>
    Effect.gen(function* () {
      const requests: Array<CapturedRequest> = []

      const layer = makeProviderLayer(
        makeRawHttpClientLayer(
          [
            'event: response.reasoning_summary_text.delta',
            'data: {"type":"response.reasoning_summary_text.delta","delta":"think","item_id":"rs_1","summary_index":0}',
            '',
            'event: response.output_text.delta',
            'data: {"type":"response.output_text.delta","delta":"ok","item_id":"msg_1"}',
            '',
            'event: response.completed',
            'data: {"type":"response.completed","response":{"output":[{"type":"reasoning","summary":[{"type":"summary_text","text":"think"}]},{"type":"message","content":[{"type":"output_text","text":"ok"}]}]}}',
            ''
          ].join('\n'),
          requests
        )
      )

      const eventsChunk = yield* Effect.gen(function* () {
        const provider = yield* LLMProvider

        return yield* provider
          .stream({
            messages: [UserMessage.make({ content: 'hello' })],
            tools: [],
            model: 'gpt-5.4',
            systemPrompt: 'Be brief.'
          })
          .pipe(Stream.filter(isModelEvent), Stream.runCollect)
      }).pipe(Effect.provide(layer))

      const events = Array.from(eventsChunk)
      expect(events.map(event => event._tag)).toEqual(['ReasoningDelta', 'TextDelta', 'Done'])
      expect(
        events.map(event => (Predicate.isTagged(event, 'ReasoningDelta') ? event.text : event._tag))
      ).toEqual(['think', 'TextDelta', 'Done'])
    })
  )

  it.effect('parses OpenAI Codex message output items before completion', () =>
    Effect.gen(function* () {
      const requests: Array<CapturedRequest> = []

      const layer = makeProviderLayer(
        makeRawHttpClientLayer(
          [
            'event: response.reasoning_summary_text.delta',
            'data: {"type":"response.reasoning_summary_text.delta","delta":"think","item_id":"rs_1","summary_index":0}',
            '',
            'event: response.output_item.done',
            'data: {"type":"response.output_item.done","output_index":1,"item":{"type":"message","content":[{"type":"output_text","text":"ok"}]}}',
            '',
            'event: response.completed',
            'data: {"type":"response.completed","response":{"output":[{"type":"reasoning","summary":[{"type":"summary_text","text":"think"}]},{"type":"message","content":[{"type":"output_text","text":"ok"}]}]}}',
            ''
          ].join('\n'),
          requests
        )
      )

      const eventsChunk = yield* Effect.gen(function* () {
        const provider = yield* LLMProvider

        return yield* provider
          .stream({
            messages: [UserMessage.make({ content: 'hello' })],
            tools: [],
            model: 'gpt-5.4',
            systemPrompt: 'Be brief.'
          })
          .pipe(Stream.filter(isModelEvent), Stream.runCollect)
      }).pipe(Effect.provide(layer))

      const events = Array.from(eventsChunk)
      expect(events.map(event => event._tag)).toEqual(['ReasoningDelta', 'TextDelta', 'Done'])
      expect(
        events.map(event => (Predicate.isTagged(event, 'TextDelta') ? event.text : event._tag))
      ).toEqual(['ReasoningDelta', 'ok', 'Done'])
    })
  )

  it.effect('rejects malformed OpenAI Codex SSE JSON events', () =>
    Effect.gen(function* () {
      const requests: Array<CapturedRequest> = []

      const layer = makeProviderLayer(
        makeRawHttpClientLayer(
          [
            'event: response.output_text.delta',
            'data: {"type":"response.output_text.delta"',
            ''
          ].join('\n'),
          requests
        )
      )

      const error = yield* Effect.gen(function* () {
        const provider = yield* LLMProvider

        return yield* provider
          .stream({
            messages: [UserMessage.make({ content: 'hello' })],
            tools: [],
            model: 'gpt-5.4',
            systemPrompt: 'Be brief.'
          })
          .pipe(Stream.filter(isModelEvent), Stream.runCollect)
      }).pipe(Effect.provide(layer), Effect.flip)

      expect(Predicate.isTagged(error, 'LLMError')).toBe(true)
      expect(error).toMatchObject({
        cause: 'invalid_response',
        retryable: false
      })
      expect(error.message).toContain('Could not parse OpenAI Codex stream event JSON')
    })
  )

  it.effect('rejects OpenAI Codex tool calls with invalid JSON arguments', () =>
    Effect.gen(function* () {
      const requests: Array<CapturedRequest> = []

      const layer = makeProviderLayer(
        makeHttpClientLayer(
          {
            output: [
              {
                type: 'function_call',
                call_id: 'call_1',
                name: 'weather',
                arguments: '{"city":"Paris"'
              }
            ]
          },
          requests
        )
      )

      const error = yield* Effect.gen(function* () {
        const provider = yield* LLMProvider

        return yield* provider
          .stream({
            messages: [UserMessage.make({ content: 'weather?' })],
            tools: [ToolDef.make({ name: 'weather', description: 'Get weather.', parameters: {} })],
            model: 'gpt-5.4',
            systemPrompt: 'Use tools.'
          })
          .pipe(Stream.filter(isModelEvent), Stream.runCollect)
      }).pipe(Effect.provide(layer), Effect.flip)

      expect(Predicate.isTagged(error, 'LLMError')).toBe(true)
      expect(error).toMatchObject({
        cause: 'invalid_response',
        retryable: false
      })
      expect(error.message).toContain('Invalid OpenAI Codex tool arguments JSON')
    })
  )

  it.effect('maps OpenAI Codex SSE overload errors to retryable provider errors', () =>
    Effect.gen(function* () {
      const requests: Array<CapturedRequest> = []

      const layer = makeProviderLayer(
        makeRawHttpClientLayer(
          ['event: error', 'data: {"type":"error","message":"backend overloaded"}', ''].join('\n'),
          requests
        )
      )

      const error = yield* Effect.gen(function* () {
        const provider = yield* LLMProvider

        return yield* provider
          .stream({
            messages: [UserMessage.make({ content: 'hello' })],
            tools: [],
            model: 'gpt-5.4',
            systemPrompt: 'Be brief.'
          })
          .pipe(Stream.filter(isModelEvent), Stream.runCollect)
      }).pipe(Effect.provide(layer), Effect.flip)

      expect(Predicate.isTagged(error, 'LLMError')).toBe(true)
      expect(error).toMatchObject({
        cause: 'overloaded',
        retryable: true,
        provider: { provider: 'openai_codex', kind: 'overloaded' }
      })
      expect(error.message).toContain('OpenAI Codex stream error: backend overloaded')
    })
  )

  it.effect('emits OpenAI Codex SSE deltas before completion', () =>
    Effect.gen(function* () {
      const requests: Array<CapturedRequest> = []

      const layer = makeProviderLayer(
        makeOpenSseHttpClientLayer(
          [
            'event: response.output_text.delta',
            'data: {"type":"response.output_text.delta","delta":"oauth ","item_id":"msg_1"}',
            '',
            ''
          ].join('\n'),
          requests
        )
      )

      const eventsOption = yield* Effect.gen(function* () {
        const provider = yield* LLMProvider

        return yield* provider
          .stream({
            messages: [UserMessage.make({ content: 'hello' })],
            tools: [],
            model: 'gpt-5.4',
            systemPrompt: 'Be brief.'
          })
          .pipe(Stream.filter(isModelEvent), Stream.take(1), Stream.runCollect)
      }).pipe(Effect.provide(layer), Effect.timeoutOption('1 second'))

      if (Option.isNone(eventsOption)) {
        expect.fail('Expected OpenAI Codex delta before completion')
      }

      const events = Array.from(eventsOption.value)
      expect(events).toHaveLength(1)
      expect(Predicate.isTagged(events[0], 'TextDelta')).toBe(true)
      expect(events[0]).toMatchObject({ text: 'oauth ' })
    })
  )

  it.effect('cancels OpenAI Codex response body when stream stops early', () =>
    Effect.gen(function* () {
      const requests: Array<CapturedRequest> = []
      let cancelled = false

      const layer = makeProviderLayer(
        makeCancelableOpenSseHttpClientLayer({
          responseChunk: [
            'event: response.output_text.delta',
            'data: {"type":"response.output_text.delta","delta":"oauth ","item_id":"msg_1"}',
            '',
            ''
          ].join('\n'),
          requests,
          onCancel: () => {
            cancelled = true
          }
        })
      )

      const eventsChunk = yield* Effect.gen(function* () {
        const provider = yield* LLMProvider

        return yield* provider
          .stream({
            messages: [UserMessage.make({ content: 'hello' })],
            tools: [],
            model: 'gpt-5.4',
            systemPrompt: 'Be brief.'
          })
          .pipe(Stream.filter(isModelEvent), Stream.take(1), Stream.runCollect)
      }).pipe(Effect.provide(layer))

      const events = Array.from(eventsChunk)
      expect(events).toHaveLength(1)
      expect(cancelled).toBe(true)
    })
  )
})
