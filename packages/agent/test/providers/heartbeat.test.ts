import { Effect, Layer, Redacted, Stream } from 'effect'
import type * as Schema from 'effect/Schema'
import { describe, expect, it } from '@effect/vitest'
import { HttpClient, HttpClientRequest, HttpClientResponse } from 'effect/http'
import {
  isLlmHeartbeat,
  LLMProvider,
  type LLMEvent,
  type LLMProviderError
} from '@yolk-sdk/agent/loop'
import { UserMessage } from '@yolk-sdk/agent/protocol'
import { streamAnthropicClaudeResponse } from '../../src/providers/anthropic/claude-provider.ts'
import { streamOpenAiCodexResponse } from '../../src/providers/openai/codex-provider.ts'
import { makeOpenAiProviderLayer } from '../../src/providers/openai/provider.ts'
import {
  makeOpenCodeGoProviderLayer,
  type OpenCodeGoProtocol
} from '../../src/providers/opencode/go-provider.ts'
import { makeGoogleAiPlanProviderLayer } from '../../src/providers/google/ai-plan-provider.ts'
import { googleAiPlanProviderId } from '../../src/providers/google/ai-plan.ts'
import { OAuthAccessToken } from '@yolk-sdk/agent/oauth'
import { isModelEvent } from './heartbeat.ts'

const encoder = new TextEncoder()

const encoded = (chunks: ReadonlyArray<string>) => chunks.map(chunk => encoder.encode(chunk))

/** A body delivered one read per chunk. */
const chunkedBody = (chunks: ReadonlyArray<Uint8Array>, contentType = 'text/event-stream') =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk)

        controller.close()
      }
    }),
    { status: 200, headers: { 'content-type': contentType } }
  )

const webResponse = (response: Response) =>
  HttpClientResponse.fromWeb(HttpClientRequest.get('https://example.com'), response)

const fakeHttpClient = (response: Response): Layer.Layer<HttpClient.HttpClient> =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(request => Effect.succeed(HttpClientResponse.fromWeb(request, response)))
  )

const tags = (events: ReadonlyArray<LLMEvent>) => events.map(event => event._tag)

type StreamBody = (response: Response) => Stream.Stream<LLMEvent, LLMProviderError>

/**
 * The chunked body's events, the same body read whole, and the claim that joins them: the model
 * events agree, and the chunked read carries `expectedTags`, heartbeats included.
 */
const expectHeartbeats = (
  streamBody: StreamBody,
  chunks: ReadonlyArray<string>,
  expectedTags: ReadonlyArray<string>
) =>
  Effect.gen(function* () {
    const chunked = Array.from(yield* Stream.runCollect(streamBody(chunkedBody(encoded(chunks)))))

    const whole = Array.from(
      yield* Stream.runCollect(streamBody(chunkedBody(encoded([chunks.join('')]))))
    )

    expect(tags(chunked)).toEqual(expectedTags)
    expect(tags(whole)).not.toContain('Heartbeat')
    expect(chunked.filter(isModelEvent)).toEqual(whole)
  })

const heartbeatCount = (streamBody: StreamBody, chunks: ReadonlyArray<Uint8Array>) =>
  Stream.runCollect(streamBody(chunkedBody(chunks))).pipe(
    Effect.map(events => Array.from(events).filter(isLlmHeartbeat).length)
  )

/**
 * A last read that ends inside a multi-byte character (`é` cut after its first byte) is one read:
 * one heartbeat, as many as the same read with the character whole. The decoder's flush of the
 * cut character at the end of the body is no read.
 */
const expectOneHeartbeatForACutCharacter = (
  streamBody: StreamBody,
  chunks: ReadonlyArray<string>
) =>
  Effect.gen(function* () {
    const whole = encoder.encode(': keepalive é')
    const cut = whole.slice(0, -1)

    const before = yield* heartbeatCount(streamBody, encoded(chunks))

    expect(yield* heartbeatCount(streamBody, [...encoded(chunks), whole])).toBe(before + 1)
    expect(yield* heartbeatCount(streamBody, [...encoded(chunks), cut])).toBe(before + 1)
  })

const providerRequest = {
  model: 'model-1',
  systemPrompt: '',
  messages: [UserMessage.make({ content: 'hello' })],
  tools: []
}

const throughProvider =
  <E>(layer: (response: Response) => Layer.Layer<LLMProvider, E>): StreamBody =>
  response =>
    Stream.unwrap(
      Effect.gen(function* () {
        const provider = yield* LLMProvider

        return provider.stream(providerRequest)
      }).pipe(Effect.provide(layer(response)), Effect.orDie)
    )

const goLayer = (protocol: OpenCodeGoProtocol) => (response: Response) =>
  makeOpenCodeGoProviderLayer({
    apiKey: Redacted.make('go-key'),
    protocol,
    maxOutputTokens: 64
  }).pipe(Layer.provide(fakeHttpClient(response)))

const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`

const messagesPing = sse('ping', { type: 'ping' })

const messagesChunks = [
  sse('message_start', { type: 'message_start', message: { usage: { input_tokens: 3 } } }),
  messagesPing,
  `${messagesPing}${messagesPing}`,
  ': keepalive comment\n\n',
  sse('future_event', { type: 'future_event' }),
  '\n\n',
  sse('content_block_start', {
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'text', text: '' }
  }),
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_d',
  `elta","text":"Hello"}}\n\n${messagesPing}`,
  `${messagesPing}${sse('content_block_delta', {
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'text_delta', text: ' there' }
  })}`,
  sse('content_block_stop', { type: 'content_block_stop', index: 0 }),
  sse('message_delta', {
    type: 'message_delta',
    delta: { stop_reason: 'end_turn' },
    usage: { output_tokens: 2 }
  }),
  sse('message_stop', { type: 'message_stop' })
]

const messagesTags = [
  'Usage',
  'Heartbeat', // ping
  'Heartbeat', // two pings, one read: one heartbeat
  'Heartbeat', // SSE comment
  'Heartbeat', // unknown event
  'Heartbeat', // empty frame
  'Heartbeat', // content_block_start: no event of its own
  'Heartbeat', // half a frame
  'TextDelta', // its other half, and a ping: the delta, no heartbeat
  'TextDelta',
  'Heartbeat', // content_block_stop
  'Usage',
  'Done'
]

// Every streaming provider emits one `Heartbeat` for a body read that produced no other event (a
// `ping`, an SSE comment, an unknown frame, part of a frame), at most one per read, and none for a
// read that produced an event; its model events are those of the same body read whole.
describe('provider heartbeats', () => {
  const claude: StreamBody = response => streamAnthropicClaudeResponse(webResponse(response))

  it.effect('Anthropic Claude: pings, comments, unknown and partial frames', () =>
    expectHeartbeats(claude, messagesChunks, messagesTags)
  )

  it.effect('Anthropic Messages (OpenCode Go messages): the same body', () =>
    expectHeartbeats(throughProvider(goLayer('messages')), messagesChunks, messagesTags)
  )

  const chatChunk = (delta: unknown, finishReason: string | null = null) =>
    `data: ${JSON.stringify({ choices: [{ delta, finish_reason: finishReason }] })}\n\n`

  const chatChunks = [
    chatChunk({ role: 'assistant' }),
    ': OPENROUTER PROCESSING\n\n',
    `: keepalive\n\n: keepalive\n\n`,
    '\n\n',
    'event: unknown\n\n',
    'data: {"choices":[{"delta":{"content":"Hel',
    `lo"},"finish_reason":null}]}\n\n: keepalive\n\n`,
    chatChunk({}, 'stop'),
    `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 3, completion_tokens: 2 } })}\n\n`,
    'data: [DONE]\n\n'
  ]

  const chatTags = [
    'Heartbeat', // the role delta: no event of its own
    'Heartbeat', // SSE comment
    'Heartbeat', // two comments, one read: one heartbeat
    'Heartbeat', // empty frame
    'Heartbeat', // a frame without data
    'Heartbeat', // half a frame
    'TextDelta', // its other half, and a comment: the delta, no heartbeat
    // The finish reason, the usage chunk and `[DONE]`: Chat Completions emits its Done and Usage
    // once the body ends.
    'Heartbeat',
    'Heartbeat',
    'Heartbeat',
    'Done',
    'Usage'
  ]

  const chat = throughProvider(response =>
    makeOpenAiProviderLayer({
      apiKey: Redacted.make('test-key'),
      maxCompletionTokens: 64,
      streaming: true
    }).pipe(Layer.provide(fakeHttpClient(response)))
  )

  it.effect('OpenAI Chat Completions: comments, empty, unknown and partial frames', () =>
    expectHeartbeats(chat, chatChunks, chatTags)
  )

  const responsesEvent = (data: Schema.JsonObject) =>
    `event: ${String(data['type'])}\ndata: ${JSON.stringify(data)}\n\n`

  const responsesChunks = [
    responsesEvent({ type: 'response.created', response: { id: 'resp_1' } }),
    ': keepalive\n\n',
    responsesEvent({ type: 'response.future_event' }),
    'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","del',
    `ta":"Hello"}\n\n: keepalive\n\n`,
    responsesEvent({
      type: 'response.completed',
      response: {
        id: 'resp_1',
        status: 'completed',
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'Hello' }] }],
        usage: { input_tokens: 3, output_tokens: 2, total_tokens: 5 }
      }
    })
  ]

  const responsesTags = [
    'Heartbeat', // response.created: no event of its own
    'Heartbeat', // SSE comment
    'Heartbeat', // unknown event
    'Heartbeat', // half a frame
    'TextDelta', // its other half, and a comment: the delta, no heartbeat
    'Done',
    'Usage'
  ]

  const codex: StreamBody = response => streamOpenAiCodexResponse(webResponse(response))

  it.effect('OpenAI Responses (Codex): comments, unknown and partial frames', () =>
    expectHeartbeats(codex, responsesChunks, responsesTags)
  )

  it.effect('OpenAI Responses (OpenCode Go responses): the same body', () =>
    expectHeartbeats(throughProvider(goLayer('responses')), responsesChunks, responsesTags)
  )

  const googleAiPlan = throughProvider(response =>
    makeGoogleAiPlanProviderLayer({
      token: new OAuthAccessToken({
        provider: googleAiPlanProviderId,
        accessToken: 'plan-token',
        expiresAt: Number.MAX_SAFE_INTEGER
      }),
      maxOutputTokens: 64,
      userAgent: 'harness/1.0.0'
    }).pipe(Layer.provide(fakeHttpClient(response)))
  )

  const interactionsDelta = (text: string) =>
    sse('step.delta', { event_type: 'step.delta', index: 0, delta: { type: 'text', text } })

  const interactionsChunks = [
    sse('interaction.created', { event_type: 'interaction.created', interaction: {} }),
    ': keepalive comment\n\n',
    sse('step.start', { event_type: 'step.start', index: 0, step: { type: 'model_output' } }),
    interactionsDelta('Hello').slice(0, 40),
    interactionsDelta('Hello').slice(40),
    interactionsDelta(' there'),
    sse('step.stop', { event_type: 'step.stop', index: 0 }),
    sse('interaction.completed', {
      event_type: 'interaction.completed',
      interaction: { status: 'completed', usage: { total_input_tokens: 3, total_output_tokens: 2 } }
    })
  ]

  // The terminal frame ends the read, so the cut-character case (reads after it) does not apply.
  it.effect('Google Interactions (Google AI plan): unknown events, comments, partial frames', () =>
    expectHeartbeats(googleAiPlan, interactionsChunks, [
      'Heartbeat', // interaction.created: nothing for the turn
      'Heartbeat', // SSE comment
      'Heartbeat', // step.start without content
      'Heartbeat', // half a frame
      'TextDelta', // its other half
      'TextDelta',
      'Heartbeat', // step.stop of text
      'Usage',
      'Done'
    ])
  )

  it.effect('a last read cut inside a character is one heartbeat, in every reader', () =>
    Effect.gen(function* () {
      yield* expectOneHeartbeatForACutCharacter(claude, messagesChunks)
      yield* expectOneHeartbeatForACutCharacter(chat, chatChunks)
      yield* expectOneHeartbeatForACutCharacter(codex, responsesChunks)
    })
  )
})
