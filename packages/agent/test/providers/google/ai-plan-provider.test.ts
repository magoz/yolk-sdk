import { Effect, Layer, Predicate, Stream } from 'effect'
import type * as Schema from 'effect/Schema'
import { HttpClient, HttpClientResponse, type HttpClientRequest } from 'effect/http'
import { describe, expect, it } from '@effect/vitest'
import {
  AssistantAgentMessage,
  AssistantReasoningPart,
  AssistantTextPart,
  HostToolCallPart,
  ImagePart,
  SignedReasoningReplay,
  TextPart,
  ToolCall,
  ToolDef,
  ToolResultMessage,
  UrlAttachmentSource,
  DocumentPart,
  UserMessage,
  inlineBase64Source
} from '@yolk-sdk/agent/protocol'
import {
  LLMProvider,
  accumulateAssistantMessage,
  type LLMProviderError,
  type LLMRequest
} from '@yolk-sdk/agent/loop'
import { OAuthAccessToken } from '@yolk-sdk/agent/oauth'
import {
  classifyGoogleAiPlanFailure,
  makeGoogleAiPlanProviderLayer
} from '../../../src/providers/google/ai-plan-provider.ts'
import {
  googleAiPlanInteractionsUrl,
  googleAiPlanProviderId
} from '../../../src/providers/google/ai-plan.ts'
import { withoutHeartbeats } from '../heartbeat.ts'

const token = new OAuthAccessToken({
  provider: googleAiPlanProviderId,
  accessToken: 'plan-token',
  expiresAt: Date.now() + 60_000
})

const sse = (events: ReadonlyArray<Schema.JsonObject>) =>
  [
    ...events.map(
      event => `event: ${String(event['event_type'])}\ndata: ${JSON.stringify(event)}\n\n`
    ),
    'event: done\ndata: [DONE]\n\n'
  ].join('')

const created = { event_type: 'interaction.created', interaction: { object: 'interaction' } }

const usage = {
  total_tokens: 170,
  total_input_tokens: 109,
  total_cached_tokens: 9,
  total_output_tokens: 19,
  total_thought_tokens: 42
}

// Recorded from Gemini 4 Neon (signatures shortened): a signed thought, then a signed call.
const toolTurn = sse([
  created,
  { event_type: 'interaction.status_update', status: 'in_progress' },
  { event_type: 'step.start', index: 0, step: { type: 'thought' } },
  {
    event_type: 'step.delta',
    index: 0,
    delta: { type: 'thought_summary', content: { type: 'text', text: 'Checking.' } }
  },
  { event_type: 'step.delta', index: 0, delta: { type: 'thought_signature', signature: 'T1' } },
  { event_type: 'step.stop', index: 0 },
  {
    event_type: 'step.start',
    index: 1,
    step: {
      type: 'function_call',
      id: 'call_1',
      name: 'get_weather',
      arguments: {},
      signature: 'C1'
    }
  },
  {
    event_type: 'step.delta',
    index: 1,
    delta: { type: 'arguments_delta', arguments: '{"city":' }
  },
  { event_type: 'step.delta', index: 1, delta: { type: 'arguments_delta', arguments: '"Paris"}' } },
  { event_type: 'step.stop', index: 1 },
  { event_type: 'interaction.completed', interaction: { status: 'requires_action', usage } }
])

const textTurn = sse([
  created,
  { event_type: 'step.start', index: 0, step: { type: 'thought' } },
  { event_type: 'step.delta', index: 0, delta: { type: 'thought_signature', signature: 'T2' } },
  { event_type: 'step.stop', index: 0 },
  { event_type: 'step.start', index: 1, step: { type: 'model_output' } },
  { event_type: 'step.delta', index: 1, delta: { type: 'text', text: 'Sunny,' } },
  { event_type: 'step.delta', index: 1, delta: { type: 'text', text: ' 22 °C.' } },
  { event_type: 'step.stop', index: 1 },
  {
    event_type: 'interaction.completed',
    interaction: {
      status: 'completed',
      usage: { total_input_tokens: 291, total_output_tokens: 18 }
    }
  }
])

type Captured = Array<HttpClientRequest.HttpClientRequest>

const httpLayer = (responses: ReadonlyArray<Response>, captured: Captured) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(request =>
      Effect.sync(() => {
        const response = responses[captured.length] ?? new Response('', { status: 500 })
        captured.push(request)

        return HttpClientResponse.fromWeb(request, response)
      })
    )
  )

const ok = (body: string) =>
  new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })

const bodyOf = (request: HttpClientRequest.HttpClientRequest | undefined) => {
  const body = request?.body

  if (body?._tag !== 'Uint8Array') return expect.fail('Expected a request body')

  return JSON.parse(new TextDecoder().decode(body.body))
}

const run = (request: LLMRequest, responses: ReadonlyArray<Response>, captured: Captured) =>
  Effect.gen(function* () {
    const provider = yield* LLMProvider

    return yield* provider.stream(request).pipe(withoutHeartbeats, Stream.runCollect)
  }).pipe(
    Effect.provide(
      makeGoogleAiPlanProviderLayer({
        token,
        maxOutputTokens: 4096,
        userAgent: 'opencode/2.5.1'
      }).pipe(Layer.provide(httpLayer(responses, captured)))
    )
  )

const llmError = (error: LLMProviderError) => {
  if (!Predicate.isTagged(error, 'LLMError')) return expect.fail(`Expected LLMError: ${error._tag}`)

  return error
}

/** A body that sends each frame in a read of its own, so events stream before a later failure. */
const framePerRead = (events: ReadonlyArray<Schema.JsonObject>) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const event of events) controller.enqueue(new TextEncoder().encode(sse([event])))

        controller.close()
      }
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } }
  )

/** The events a failing turn emitted before its failure, and the failure. */
const runUntilFailure = (events: ReadonlyArray<Schema.JsonObject>) =>
  Effect.gen(function* () {
    const tags: Array<string> = []
    const provider = yield* LLMProvider

    const error = yield* provider.stream(question).pipe(
      withoutHeartbeats,
      Stream.tap(event => Effect.sync(() => tags.push(event._tag))),
      Stream.runDrain,
      Effect.flip
    )

    return { tags, error: llmError(error) }
  }).pipe(
    Effect.provide(
      makeGoogleAiPlanProviderLayer({
        token,
        maxOutputTokens: 4096,
        userAgent: 'opencode/2.5.1'
      }).pipe(Layer.provide(httpLayer([framePerRead(events)], [])))
    )
  )

const weatherTool = ToolDef.make({
  name: 'get_weather',
  description: 'Get current weather for a city.',
  parameters: {
    type: 'object',
    properties: { city: { type: 'string' } },
    required: ['city', 'country'],
    additionalProperties: false
  }
})

const question: LLMRequest = {
  model: 'gemini-4-neon',
  systemPrompt: 'Use the weather tool.',
  messages: [UserMessage.make({ content: 'What is the weather in Paris?' })],
  tools: [weatherTool],
  reasoningEffort: 'low'
}

describe('Google AI plan provider', () => {
  it.effect('sends the per-user quota request with a bearer and the harness user agent', () =>
    Effect.gen(function* () {
      const captured: Captured = []
      yield* run(question, [ok(textTurn)], captured)

      const request = captured[0]
      expect(request?.url).toBe(googleAiPlanInteractionsUrl)
      expect(request?.headers['authorization']).toBe('Bearer plan-token')
      expect(request?.headers['user-agent']).toBe('opencode/2.5.1')
      expect(request?.headers['x-goog-api-key']).toBeUndefined()
      expect(bodyOf(request)).toEqual({
        model: 'gemini-4-neon',
        input: [
          {
            type: 'user_input',
            content: [{ type: 'text', text: 'What is the weather in Paris?' }]
          }
        ],
        stream: true,
        store: false,
        system_instruction: 'Use the weather tool.',
        tools: [
          {
            type: 'function',
            name: 'get_weather',
            description: 'Get current weather for a city.',
            // `required` names only declared properties.
            parameters: {
              type: 'object',
              properties: { city: { type: 'string' } },
              required: ['city'],
              additionalProperties: false
            }
          }
        ],
        generation_config: {
          max_output_tokens: 4096,
          thinking_summaries: 'auto',
          thinking_level: 'low'
        }
      })
    })
  )

  it.effect('streams thoughts, a signed call and usage', () =>
    Effect.gen(function* () {
      const events = yield* run(question, [ok(toolTurn)], [])

      expect(events.map(event => event._tag)).toEqual([
        'ReasoningDelta',
        'ReasoningReplay',
        'ToolInputStart',
        'ToolInputDelta',
        'ReasoningReplay',
        'ToolCall',
        'Usage',
        'Done'
      ])

      const call = events.find(event => Predicate.isTagged(event, 'ToolCall'))
      expect(call?._tag === 'ToolCall' ? call.call.params : undefined).toEqual({ city: 'Paris' })

      const usageEvent = events.find(event => Predicate.isTagged(event, 'Usage'))
      expect(usageEvent?._tag === 'Usage' ? usageEvent.usage : undefined).toMatchObject({
        input: { total: 109, uncached: 100, cacheRead: 9 },
        output: { total: 61, text: 19, reasoning: 42 }
      })

      const done = events.at(-1)
      expect(done).toMatchObject({
        _tag: 'Done',
        stopReason: 'tool_use',
        providerStopReason: 'requires_action'
      })
    })
  )

  it.effect('replays its thoughts and call signatures on the next request', () =>
    Effect.gen(function* () {
      const first = yield* run(question, [ok(toolTurn)], [])
      const assistant = accumulateAssistantMessage(first)
      const captured: Captured = []

      yield* run(
        {
          ...question,
          messages: [
            ...question.messages,
            assistant,
            ToolResultMessage.make({ toolCallId: 'call_1', content: '{"temperature":22}' })
          ]
        },
        [ok(textTurn)],
        captured
      )

      expect(bodyOf(captured[0]).input).toEqual([
        {
          type: 'user_input',
          content: [{ type: 'text', text: 'What is the weather in Paris?' }]
        },
        { type: 'thought', signature: 'T1', summary: [{ type: 'text', text: 'Checking.' }] },
        {
          type: 'function_call',
          id: 'call_1',
          name: 'get_weather',
          arguments: { city: 'Paris' },
          signature: 'C1'
        },
        {
          type: 'function_result',
          call_id: 'call_1',
          name: 'get_weather',
          result: '{"temperature":22}'
        }
      ])
    })
  )

  it.effect('fetches a URL attachment and sends it inline, without the plan token', () =>
    Effect.gen(function* () {
      const captured: Captured = []

      const imageTurn: LLMRequest = {
        ...question,
        messages: [
          UserMessage.make({
            content: [
              TextPart.make({ text: 'Look' }),
              ImagePart.make({
                source: UrlAttachmentSource.make({ url: 'https://files.example/cat.png?sig=1' }),
                mimeType: 'image/png'
              })
            ]
          })
        ]
      }

      yield* run(imageTurn, [new Response(new Uint8Array([104, 105])), ok(textTurn)], captured)

      expect(captured[0]?.url).toBe('https://files.example/cat.png?sig=1')
      expect(captured[0]?.headers['authorization']).toBeUndefined()
      expect(bodyOf(captured[1]).input[0].content[1]).toEqual({
        type: 'image',
        data: 'aGk=',
        mime_type: 'image/png'
      })

      const tooLarge = llmError(
        yield* run(imageTurn, [new Response(new Uint8Array(21 * 1024 * 1024))], []).pipe(
          Effect.flip
        )
      )

      expect(tooLarge.cause).toBe('validation_error')
      expect(tooLarge.retryable).toBe(false)

      // A document Gemini cannot take is refused before anything is fetched.
      const notFetched: Captured = []

      const unsupported = llmError(
        yield* run(
          {
            ...question,
            messages: [
              UserMessage.make({
                content: [
                  DocumentPart.make({
                    source: UrlAttachmentSource.make({ url: 'https://files.example/a.zip' }),
                    mimeType: 'application/zip',
                    filename: 'a.zip'
                  })
                ]
              })
            ]
          },
          [],
          notFetched
        ).pipe(Effect.flip)
      )

      expect(unsupported.retryable).toBe(false)
      expect(notFetched).toEqual([])
    })
  )

  it.effect('skips the signature validator for calls it holds no signature for', () =>
    Effect.gen(function* () {
      const captured: Captured = []

      yield* run(
        {
          ...question,
          messages: [
            UserMessage.make({
              content: [
                TextPart.make({ text: 'Look' }),
                ImagePart.make({ source: inlineBase64Source('aGk='), mimeType: 'image/png' })
              ]
            }),
            AssistantAgentMessage.make({
              parts: [
                // Another provider's reasoning is never replayed.
                AssistantReasoningPart.make({
                  text: 'Hmm.',
                  replay: SignedReasoningReplay.make({
                    provider: 'anthropic_claude',
                    signature: 'X'
                  })
                }),
                AssistantTextPart.make({ content: 'Checking.' }),
                HostToolCallPart.make({
                  call: ToolCall.make({ id: 'c1', name: 'get_weather', params: { city: 'Oslo' } })
                })
              ]
            }),
            ToolResultMessage.make({ toolCallId: 'c1', content: 'snow', isError: true })
          ]
        },
        [ok(textTurn)],
        captured
      )

      expect(bodyOf(captured[0]).input).toEqual([
        {
          type: 'user_input',
          content: [
            { type: 'text', text: 'Look' },
            { type: 'image', data: 'aGk=', mime_type: 'image/png' }
          ]
        },
        { type: 'model_output', content: [{ type: 'text', text: 'Checking.' }] },
        {
          type: 'function_call',
          id: 'c1',
          name: 'get_weather',
          arguments: { city: 'Oslo' },
          signature: 'skip_thought_signature_validator'
        },
        {
          type: 'function_result',
          call_id: 'c1',
          name: 'get_weather',
          result: 'snow',
          is_error: true
        }
      ])
    })
  )

  it.effect('resumes a requires_continuation interaction with its token', () =>
    Effect.gen(function* () {
      const captured: Captured = []

      const firstHop = sse([
        { event_type: 'step.start', index: 0, step: { type: 'model_output' } },
        { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'Part one. ' } },
        { event_type: 'step.stop', index: 0 },
        {
          event_type: 'interaction.completed',
          interaction: {
            status: 'requires_continuation',
            continuation_token: 'next-1',
            usage: { total_input_tokens: 100, total_output_tokens: 5 }
          }
        }
      ])

      const secondHop = sse([
        { event_type: 'step.start', index: 0, step: { type: 'model_output' } },
        { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'Part two.' } },
        { event_type: 'step.stop', index: 0 },
        {
          event_type: 'interaction.completed',
          interaction: {
            status: 'completed',
            usage: { total_input_tokens: 105, total_output_tokens: 4 }
          }
        }
      ])

      const events = yield* run(question, [ok(firstHop), ok(secondHop)], captured)

      expect(captured).toHaveLength(2)
      expect(bodyOf(captured[1]).continuation_token).toBe('next-1')

      expect(
        events.flatMap(event => (Predicate.isTagged(event, 'TextDelta') ? [event.text] : []))
      ).toEqual(['Part one. ', 'Part two.'])

      const usageEvent = events.find(event => Predicate.isTagged(event, 'Usage'))
      expect(usageEvent?._tag === 'Usage' ? usageEvent.usage.input.total : undefined).toBe(100)
      expect(usageEvent?._tag === 'Usage' ? usageEvent.usage.output.total : undefined).toBe(9)
    })
  )

  it.effect('fails a stream that ends without its terminal event', () =>
    Effect.gen(function* () {
      const cut = sse([
        { event_type: 'step.start', index: 0, step: { type: 'model_output' } },
        { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'Half' } }
      ])

      const llm = llmError(yield* run(question, [ok(cut)], []).pipe(Effect.flip))

      expect(llm.responseIssue).toBe('missing_done')
      expect(llm.provider?.providerCode).toBe('incomplete_stream')
    })
  )

  it.effect('reports a truncated answer as invalid, never as completion', () =>
    Effect.gen(function* () {
      const truncated = sse([
        { event_type: 'step.start', index: 0, step: { type: 'model_output' } },
        { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'Half' } },
        { event_type: 'interaction.completed', interaction: { status: 'incomplete' } }
      ])

      const error = llmError(yield* run(question, [ok(truncated)], []).pipe(Effect.flip))

      expect(error.cause).toBe('invalid_response')
      expect(error.retryable).toBe(false)
      expect(error.provider?.providerCode).toBe('max_output_tokens')
    })
  )

  const failingTurn = (events: ReadonlyArray<Schema.JsonObject>) =>
    run(question, [ok(sse(events))], []).pipe(Effect.flip, Effect.map(llmError))

  it.effect('never retries the monthly allowance', () =>
    Effect.gen(function* () {
      const error = llmError(
        yield* run(
          question,
          [
            Response.json(
              { error: { message: "You've reached your monthly allowance." } },
              { status: 429 }
            )
          ],
          []
        ).pipe(Effect.flip)
      )

      expect(error.cause).toBe('rate_limit')
      expect(error.retryable).toBe(false)
      expect(error.provider?.providerCode).toBe('plan_allowance_exhausted')
    })
  )

  it.effect('refuses a continuation that would resume without progress or repeat output', () =>
    Effect.gen(function* () {
      const continueWith = (token: string | undefined): Schema.JsonObject => ({
        event_type: 'interaction.completed',
        interaction:
          token === undefined
            ? { status: 'requires_continuation' }
            : { status: 'requires_continuation', continuation_token: token }
      })

      const text = (value: string): ReadonlyArray<Schema.JsonObject> => [
        { event_type: 'step.start', index: 0, step: { type: 'model_output' } },
        { event_type: 'step.delta', index: 0, delta: { type: 'text', text: value } },
        { event_type: 'step.stop', index: 0 }
      ]

      const captured: Captured = []

      const sameToken = llmError(
        yield* run(
          question,
          [ok(sse([...text('a'), continueWith('t1')])), ok(sse([continueWith('t1')]))],
          captured
        ).pipe(Effect.flip)
      )

      expect(captured).toHaveLength(2)
      expect(sameToken.provider?.providerCode).toBe('continuation_without_progress')

      const outputAfterCheckpoint = yield* failingTurn([
        {
          event_type: 'interaction.status_update',
          status: 'in_progress',
          continuation_token: 't1'
        },
        ...text('b'),
        continueWith(undefined)
      ])

      expect(outputAfterCheckpoint.provider?.providerCode).toBe('unsafe_continuation')

      const noToken = yield* failingTurn([continueWith(undefined)])

      expect(noToken.provider?.providerCode).toBe('continuation_without_token')

      // The final frame repeating the checkpoint output followed is no new checkpoint.
      const repeatedCheckpoint: Captured = []

      const repeated = llmError(
        yield* run(
          question,
          [
            ok(
              sse([
                {
                  event_type: 'interaction.status_update',
                  status: 'in_progress',
                  continuation_token: 't1'
                },
                ...text('c'),
                continueWith('t1')
              ])
            )
          ],
          repeatedCheckpoint
        ).pipe(Effect.flip)
      )

      expect(repeated.provider?.providerCode).toBe('unsafe_continuation')
      expect(repeatedCheckpoint).toHaveLength(1)
    })
  )

  it.effect('resumes when only the stop of a finished text step follows the checkpoint', () =>
    Effect.gen(function* () {
      const captured: Captured = []

      const events = yield* run(
        question,
        [
          ok(
            sse([
              { event_type: 'step.start', index: 0, step: { type: 'model_output' } },
              { event_type: 'step.delta', index: 0, delta: { type: 'text', text: 'Part one.' } },
              {
                event_type: 'interaction.status_update',
                status: 'in_progress',
                continuation_token: 't1'
              },
              { event_type: 'step.stop', index: 0 },
              {
                event_type: 'interaction.completed',
                interaction: { status: 'requires_continuation' }
              }
            ])
          ),
          ok(textTurn)
        ],
        captured
      )

      expect(captured).toHaveLength(2)
      expect(bodyOf(captured[1]).continuation_token).toBe('t1')
      expect(events.at(-1)?._tag).toBe('Done')
    })
  )

  it.effect('emits no tool input or call for arguments that are not an object', () =>
    Effect.gen(function* () {
      const atStart = yield* runUntilFailure([
        {
          event_type: 'step.start',
          index: 0,
          step: { type: 'function_call', id: 'c1', name: 'get_weather', arguments: [1] }
        },
        { event_type: 'step.stop', index: 0 },
        { event_type: 'interaction.completed', interaction: { status: 'requires_action' } }
      ])

      expect(atStart.error.provider?.providerCode).toBe('invalid_tool_arguments')
      expect(atStart.tags).not.toContain('ToolInputStart')
      expect(atStart.tags).not.toContain('ToolCall')

      const streamed = yield* runUntilFailure([
        {
          event_type: 'step.start',
          index: 0,
          step: { type: 'function_call', id: 'c1', name: 'get_weather' }
        },
        {
          event_type: 'step.delta',
          index: 0,
          delta: { type: 'arguments_delta', arguments: '"x"' }
        },
        { event_type: 'step.stop', index: 0 }
      ])

      expect(streamed.error.provider?.providerCode).toBe('invalid_tool_arguments')
      expect(streamed.tags).not.toContain('ToolCall')
    })
  )

  it.effect('classifies failures Google reports inside the stream', () =>
    Effect.gen(function* () {
      const failed = (code: string, message = 'failed') =>
        failingTurn([
          {
            event_type: 'interaction.completed',
            interaction: { status: 'failed', errors: [{ code, message }] }
          }
        ])

      expect(yield* failed('UNAVAILABLE')).toMatchObject({
        retryable: true,
        provider: { kind: 'overloaded' }
      })
      expect(yield* failed('IMAGE_PROHIBITED_CONTENT')).toMatchObject({
        cause: 'invalid_response',
        provider: { providerCode: 'content_filter' }
      })
      expect(yield* failed('MISSING_THOUGHT_SIGNATURE')).toMatchObject({
        cause: 'invalid_response',
        retryable: false,
        provider: { kind: 'invalid_response', providerCode: 'missing_thought_signature' }
      })

      const cancelled = yield* failingTurn([
        {
          event_type: 'interaction.completed',
          interaction: { status: 'cancelled', errors: [{ code: 'IMAGE_RECITATION', message: 'x' }] }
        }
      ])

      expect(cancelled.provider?.providerCode).toBe('content_filter')

      const errorEvent = (error: Schema.JsonObject) => failingTurn([{ event_type: 'error', error }])

      // A null code leaves the error type; the code wins over the type, the type over the status.
      expect(yield* errorEvent({ code: null, error_type: 'UNAVAILABLE' })).toMatchObject({
        retryable: true,
        provider: { kind: 'overloaded' }
      })
      expect(
        yield* errorEvent({ error_type: 'RESOURCE_EXHAUSTED', status: 'INTERNAL' })
      ).toMatchObject({ provider: { kind: 'rate_limit' } })
      expect(yield* errorEvent({ code: 'UNAVAILABLE', error_type: 'INTERNAL' })).toMatchObject({
        provider: { kind: 'overloaded' }
      })

      expect(yield* failed('MALFORMED_FUNCTION_CALL')).toMatchObject({
        retryable: true,
        provider: { kind: 'stream', providerCode: 'malformed_function_call' }
      })

      const plain = yield* failingTurn([
        { event_type: 'error', error: 'Rate limit exceeded, slow down.' }
      ])

      expect(plain).toMatchObject({ cause: 'rate_limit', retryable: true })

      const numeric = yield* failingTurn([
        { event_type: 'error', error: { code: 503, message: 'try later' } }
      ])

      expect(numeric).toMatchObject({ retryable: true, provider: { status: 503 } })

      // The requested model is echoed back: its name never decides the kind.
      const echoed = yield* run(
        { ...question, model: 'gemini-overloaded-preview' },
        [
          ok(
            sse([
              {
                event_type: 'error',
                error: { message: 'Model gemini-overloaded-preview was not found.' }
              }
            ])
          )
        ],
        []
      ).pipe(Effect.flip, Effect.map(llmError))

      expect(echoed.retryable).toBe(false)
    })
  )

  it.effect('stops reading at the terminal frame of a body left open', () =>
    Effect.gen(function* () {
      const open = new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(textTurn))
          }
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } }
      )

      const events = yield* run(question, [open], [])

      expect(events.at(-1)?._tag).toBe('Done')
    })
  )

  it.effect('marks usage unavailable when a continuation hop reported none', () =>
    Effect.gen(function* () {
      const events = yield* run(
        question,
        [
          ok(
            sse([
              {
                event_type: 'interaction.completed',
                interaction: {
                  status: 'requires_continuation',
                  continuation_token: 't1',
                  usage: { total_input_tokens: 10, total_output_tokens: 2 }
                }
              }
            ])
          ),
          ok(sse([{ event_type: 'interaction.completed', interaction: { status: 'completed' } }]))
        ],
        []
      )

      const done = events.at(-1)

      expect(done?._tag === 'Done' ? done.usageUnavailable : undefined).toBe(true)
      expect(events.some(event => Predicate.isTagged(event, 'Usage'))).toBe(true)
    })
  )

  it.effect('rejects reasoning efforts Gemini has no level for', () =>
    Effect.gen(function* () {
      const error = llmError(
        yield* run({ ...question, reasoningEffort: 'none' }, [], []).pipe(Effect.flip)
      )

      expect(error.cause).toBe('validation_error')
    })
  )
})

describe('classifyGoogleAiPlanFailure', () => {
  const nowMs = 1_000_000

  const failure = (status: number, error: unknown, headers: Record<string, string> = {}) =>
    classifyGoogleAiPlanFailure({
      status,
      headers,
      body: JSON.stringify({ error }),
      model: 'gemini-4-neon',
      nowMs
    })

  it('retries a per-minute burst after Google’s delay, 15 seconds by default', () => {
    expect(failure(429, { message: 'Resource exhausted' })).toMatchObject({
      kind: 'rate_limit',
      retryAfterMs: 15_000
    })
    expect(failure(429, { message: 'Too many' }, { 'retry-after': '7' })).toMatchObject({
      kind: 'rate_limit',
      retryAfterMs: 7000
    })
  })

  it('reads the monthly allowance, with no pool reset derived from its delay', () => {
    const info = failure(429, {
      message: "You've reached your monthly allowance. Please retry in 5h18m24s.",
      details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '19104s' }]
    })

    // Google's structured delay becomes the pool's cooldown; the reset is never derived.
    expect(info).toMatchObject({
      kind: 'rate_limit',
      providerCode: 'plan_allowance_exhausted',
      retryAfterMs: 19_104_000
    })
    expect(info.quotaResetsAtMs).toBeUndefined()

    const fromMessageOnly = failure(429, {
      message: "You've reached your monthly allowance. Please retry in 5h18m24s."
    })

    expect(fromMessageOnly.retryAfterMs).toBeUndefined()

    // A short default Retry-After beside a long RetryInfo never hides the long one.
    const both = failure(
      429,
      {
        message: "You've reached your monthly allowance.",
        details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '19104s' }]
      },
      { 'retry-after': '15' }
    )

    expect(both).toMatchObject({
      providerCode: 'plan_allowance_exhausted',
      retryAfterMs: 19_104_000
    })
    expect(both.quotaResetsAtMs).toBeUndefined()

    // A bare 429 with a long Retry-After is the allowance too, and still names no reset.
    const bare = failure(429, { message: 'Resource exhausted' }, { 'retry-after': '600' })

    expect(bare.providerCode).toBe('plan_allowance_exhausted')
    expect(bare.quotaResetsAtMs).toBeUndefined()
  })

  it('reads a plain-string error envelope', () => {
    expect(failure(400, 'Model gemini-x is not supported for per-user quota.')).toMatchObject({
      kind: 'unknown',
      providerCode: 'model_unavailable'
    })
    expect(failure(429, "You've reached your monthly allowance.").providerCode).toBe(
      'plan_allowance_exhausted'
    )
  })

  it('names an unavailable model or region without the account-wide auth kind', () => {
    expect(
      failure(400, { message: 'User location is not supported for the API use.' })
    ).toMatchObject({ kind: 'unknown', providerCode: 'region_unavailable' })
  })

  it('tells a model the plan does not include from a limit', () => {
    expect(
      failure(429, {
        message: 'Quota exceeded',
        details: [
          {
            '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
            violations: [{ quotaId: 'PerUserPerMinute', quotaValue: '0' }]
          }
        ]
      })
    ).toMatchObject({ kind: 'unknown', providerCode: 'model_unavailable' })
  })

  it('reads 403 as no eligible plan unless the problem is configuration', () => {
    expect(failure(403, { message: 'The caller does not have permission' })).toMatchObject({
      kind: 'auth',
      providerCode: 'plan_not_eligible'
    })
    expect(
      failure(403, { message: 'Request had insufficient authentication scopes.' }).providerCode
    ).toBeUndefined()

    const proxyPage = classifyGoogleAiPlanFailure({
      status: 403,
      headers: {},
      body: '<html>Forbidden</html>',
      model: 'gemini-4-neon',
      nowMs
    })

    expect(proxyPage.providerCode).toBeUndefined()
  })
})
