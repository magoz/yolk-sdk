import { Effect, Exit, Layer, Match, Option, Predicate, Stream } from 'effect'
import {
  Headers,
  HttpClient,
  HttpClientResponse,
  type HttpClientError,
  type HttpClientRequest
} from 'effect/http'
import * as Schema from 'effect/Schema'
import { describe, expect, it } from '@effect/vitest'
import {
  AgentAwaitingInput,
  AgentEnd,
  AgentError,
  AgentEvent,
  AgentStart,
  AgentWebSocketServerMessage,
  LLMStreamEnd,
  LLMTextDelta,
  InteractionResponse,
  InteractionResponseInput,
  SessionSnapshot,
  ToolApprovalRequest,
  ToolApprovalResponse,
  ToolCall,
  AssistantAgentMessage,
  AssistantTextPart,
  NoteFromAgent,
  NoteMessage,
  UserMessage,
  zeroAgentUsage,
  type AgentMessage
} from '@yolk-sdk/agent/protocol'
import {
  agentTurnEndpointWithStartIndex,
  agentTurnIdFromHeaders,
  agentTurnStreamStartIndexFromHeaders,
  agentTurnStreamTailIndexFromHeaders,
  appendAgentMessage,
  cancelAgentTurn,
  type AgentTranscript,
  collectAgentEvents,
  streamAgentEventStreamUntilTerminal,
  streamAgentTurnHitlResponseEventStreamUntilTerminal,
  streamAgentTurnEventStreamUntilTerminal,
  streamAgentTurnHitlResponseEventStream,
  streamAgentTurnEventStream,
  streamAgentEventStream,
  streamInteractionResponseEventStream,
  streamCloudflareAgentEventStream
} from '../../src/client'

type CapturedRequest = {
  readonly request: HttpClientRequest.HttpClientRequest
}

const encodeEvent = (event: unknown) =>
  Effect.runSync(Schema.encodeUnknownEffect(Schema.fromJsonString(AgentEvent))(event))

/** A message whose `createdAtMs` is a string, as untyped storage could return it. */
const invalidMessage = () =>
  Object.defineProperty(structuredClone(UserMessage.make({ content: 'hello' })), 'createdAtMs', {
    value: 'yesterday',
    enumerable: true
  })

const encodeServerMessage = (message: AgentWebSocketServerMessage) =>
  Effect.runSync(Schema.encodeEffect(Schema.fromJsonString(AgentWebSocketServerMessage))(message))

const encodeEvents = (events: ReadonlyArray<unknown>) =>
  events.map(event => encodeEvent(event)).join('\n')

const hangingEventResponse = (events: ReadonlyArray<unknown>, init?: ResponseInit) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start: controller => {
        controller.enqueue(new TextEncoder().encode(`${encodeEvents(events)}\n`))
      }
    }),
    init
  )

const makeHttpClientLayerFromResponses = (
  responses: ReadonlyArray<Response>,
  requests: Array<CapturedRequest>
) => {
  let index = 0

  return Layer.succeed(
    HttpClient.HttpClient,
    // Capture service-boundary requests without requiring a browser origin in Node.
    HttpClient.makeWith(
      (
        request: Effect.Effect<HttpClientRequest.HttpClientRequest, HttpClientError.HttpClientError>
      ) =>
        Effect.map(request, request => {
          requests.push({ request })
          const response = responses[index]
          index += 1

          if (response === undefined) {
            throw new Error(`No response configured for request ${index}`)
          }

          return HttpClientResponse.fromWeb(request, response)
        }),
      Effect.succeed
    )
  )
}

const makeHttpClientLayer = (response: Response, requests: Array<CapturedRequest>) =>
  makeHttpClientLayerFromResponses([response], requests)

const settleTransport = async <A>(promise: Promise<A>): Promise<A> => {
  let timer: ReturnType<typeof setTimeout> | undefined

  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Transport did not settle')), 1_000)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

const readCapturedBody = (requests: ReadonlyArray<CapturedRequest>, index = 0) => {
  const body = requests[index]?.request.body
  expect(body?._tag).toBe('Uint8Array')

  if (body?._tag !== 'Uint8Array') {
    expect.fail('Expected agent request body to be text')
  }

  return new TextDecoder().decode(body.body)
}

const readCapturedHeaders = (requests: ReadonlyArray<CapturedRequest>) => {
  const headers = requests[0]?.request.headers
  expect(headers).toBeDefined()

  if (headers === undefined) {
    expect.fail('Expected agent request headers')
  }

  return headers
}

describe('collectAgentEvents', () => {
  it('posts a transcript and decodes ndjson events', async () => {
    const responseEvents = [AgentStart.make({}), LLMTextDelta.make({ text: 'ok' })]
    const messages = appendAgentMessage([], UserMessage.make({ content: 'hello' }))
    const requests: Array<CapturedRequest> = []

    const events = await Effect.runPromise(
      collectAgentEvents({
        endpoint: '/api/agent',
        sessionId: 'session_1',
        messages,
        reasoningEffort: 'high',
        httpClientLayer: makeHttpClientLayer(new Response(encodeEvents(responseEvents)), requests)
      })
    )

    const headers = readCapturedHeaders(requests)
    expect(requests[0]?.request.url).toBe('/api/agent')
    expect(requests[0]?.request.method).toBe('POST')
    expect(Headers.get(headers, 'content-type')).toMatchObject(Option.some('application/json'))
    expect(readCapturedBody(requests)).toBe(
      JSON.stringify({ sessionId: 'session_1', messages, reasoningEffort: 'high' })
    )
    expect(Array.from(events)).toEqual(responseEvents)
  })

  // A clone keeps the type but not the class, as a message read from storage undecoded would.
  it('sends a plain message as its Schema class would be, and refuses an invalid one', async () => {
    const requests: Array<CapturedRequest> = []
    const message = UserMessage.make({ content: 'hello', author: { displayName: 'Anna' } })

    const send = (messages: AgentTranscript) =>
      collectAgentEvents({
        endpoint: '/api/agent',
        sessionId: 'session_1',
        messages,
        httpClientLayer: makeHttpClientLayer(
          new Response(
            encodeEvents([AgentEnd.make({ messages: [], steps: 1, usage: zeroAgentUsage })])
          ),
          requests
        )
      })

    await Effect.runPromise(send([structuredClone(message)]))

    expect(readCapturedBody(requests)).toBe(
      '{"sessionId":"session_1","messages":[{"_tag":"User","author":{"displayName":"Anna"},"content":"hello"}]}'
    )

    const error = await Effect.runPromise(send([invalidMessage()]).pipe(Effect.flip))

    expect(error._tag).toBe('AgentTransportError')
    expect(error.message).toContain('Could not serialize agent request')
    expect(error.message).toContain('createdAtMs')
    expect(requests).toHaveLength(1)
  })

  // The NDJSON lines `writeDurableAgentEvent` (@yolk-sdk/vercel-workflows) writes for a marked
  // stream end and for one recorded before the mark existed.
  it('decodes the stream end usage mark from durable NDJSON, and lines without it', async () => {
    const body = [
      '{"_tag":"LLMStreamEnd","step":1,"usageUnavailable":true,"eventId":"workflow:run-1:1:4","streamId":"workflow:run-1"}',
      '{"_tag":"LLMStreamEnd","step":2,"eventId":"workflow:run-1:2:9","streamId":"workflow:run-1"}'
    ].join('\n')

    const events = await Effect.runPromise(
      collectAgentEvents({
        endpoint: '/api/agent',
        sessionId: 'session_1',
        messages: appendAgentMessage([], UserMessage.make({ content: 'hello' })),
        httpClientLayer: makeHttpClientLayer(new Response(`${body}\n`), [])
      })
    )

    expect(Array.from(events)).toEqual([
      LLMStreamEnd.make({
        step: 1,
        usageUnavailable: true,
        eventId: 'workflow:run-1:1:4',
        streamId: 'workflow:run-1'
      }),
      LLMStreamEnd.make({ step: 2, eventId: 'workflow:run-1:2:9', streamId: 'workflow:run-1' })
    ])
  })

  it('fails on malformed agent event lines', async () => {
    const requests: Array<CapturedRequest> = []

    await expect(
      Effect.runPromise(
        collectAgentEvents({
          sessionId: 'session_1',
          messages: appendAgentMessage([], UserMessage.make({ content: 'hello' })),
          httpClientLayer: makeHttpClientLayer(new Response('{"_tag":"Nope"}\n'), requests)
        })
      )
    ).rejects.toMatchObject({
      _tag: 'AgentTransportError',
      message: expect.stringContaining('Invalid agent event:')
    })
    expect(requests.map(item => item.request.url)).toEqual(['/api/agent'])
  })

  it.each([
    ['single turn', streamAgentTurnEventStream],
    ['run until terminal', streamAgentTurnEventStreamUntilTerminal],
    [
      'start until terminal',
      (request: Parameters<typeof streamAgentTurnEventStream>[0]) =>
        streamAgentEventStreamUntilTerminal({
          ...request,
          sessionId: 'session_1',
          messages: [UserMessage.make({ content: 'hello' })]
        })
    ],
    [
      'HITL until terminal',
      (request: Parameters<typeof streamAgentTurnEventStream>[0]) =>
        streamAgentTurnHitlResponseEventStreamUntilTerminal({ ...request, hitlResponses: [] })
    ]
  ] as const)(
    'reports a rejected response body for %s instead of hanging',
    async (_, streamTurn) => {
      const requests: Array<CapturedRequest> = []
      let bodyController: ReadableStreamDefaultController<Uint8Array> | undefined

      const response = new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            bodyController = controller
            controller.enqueue(new TextEncoder().encode(`${encodeEvents([AgentStart.make({})])}\n`))
          }
        })
      )

      const events = Stream.toAsyncIterable(
        streamTurn({
          endpoint: '/api/agent/run_1',
          httpClientLayer: makeHttpClientLayer(response, requests)
        })
      )[Symbol.asyncIterator]()

      expect((await events.next()).value?._tag).toBe('AgentStart')
      bodyController?.error(new TypeError('Response body terminated'))

      await expect(settleTransport(events.next())).rejects.toSatisfy(error =>
        Predicate.isTagged(error, 'AgentTransportError')
      )
    }
  )

  it.each(['start', 'run', 'hitl'] as const)(
    'propagates a host callback defect from %s without hanging or wrapping it',
    async mode => {
      const defect = new Error('Host callback defect')

      const request = {
        endpoint: '/api/agent/run_1',
        httpClientLayer: makeHttpClientLayer(new Response(encodeEvents([AgentStart.make({})])), []),
        onEvent: () => {
          throw defect
        }
      }

      const stream = Match.value(mode).pipe(
        Match.when('start', () =>
          streamAgentEventStreamUntilTerminal({
            ...request,
            sessionId: 'session_1',
            messages: [UserMessage.make({ content: 'hello' })]
          })
        ),
        Match.when('hitl', () =>
          streamAgentTurnHitlResponseEventStreamUntilTerminal({ ...request, hitlResponses: [] })
        ),
        Match.when('run', () => streamAgentTurnEventStreamUntilTerminal(request)),
        Match.exhaustive
      )

      const exit = await settleTransport(Effect.runPromiseExit(Stream.runDrain(stream)))
      expect(Exit.isFailure(exit)).toBe(true)

      if (Exit.isFailure(exit)) {
        expect(exit.cause.reasons).toHaveLength(1)
        const reason = exit.cause.reasons[0]
        expect(reason?._tag).toBe('Die')

        if (reason?._tag === 'Die') expect(reason.defect).toBe(defect)
      }
    }
  )

  it('decodes in-band agent errors', async () => {
    const responseEvents = [
      AgentError.make({ code: 'provider_error', message: 'Provider failed', retryable: true })
    ]

    const requests: Array<CapturedRequest> = []

    const events = await Effect.runPromise(
      collectAgentEvents({
        sessionId: 'session_1',
        messages: appendAgentMessage([], UserMessage.make({ content: 'hello' })),
        httpClientLayer: makeHttpClientLayer(new Response(encodeEvents(responseEvents)), requests)
      })
    )

    expect(Array.from(events)).toEqual(responseEvents)
  })

  it('reports response headers and streams existing turns', async () => {
    const responseEvents = [AgentStart.make({})]
    const requests: Array<CapturedRequest> = []
    const responses: Array<Readonly<Record<string, string | undefined>>> = []

    const events = await collectEventStream(
      streamAgentTurnEventStream({
        endpoint: '/api/agent/workflow/run_1',
        onResponse: response => responses.push(response.headers),
        httpClientLayer: makeHttpClientLayer(
          new Response(encodeEvents(responseEvents), {
            headers: { 'x-workflow-run-id': 'run_1' }
          }),
          requests
        )
      })
    )

    expect(requests[0]?.request.url).toBe('/api/agent/workflow/run_1')
    expect(requests[0]?.request.method).toBe('GET')
    expect(responses[0]?.['x-workflow-run-id']).toBe('run_1')
    expect(events).toEqual(responseEvents)
  })

  it('parses durable run headers and start-index endpoints', () => {
    const headers = {
      'X-Workflow-Run-Id': ' run_1 ',
      'X-Workflow-Stream-Tail-Index': ' 41 '
    }

    expect(agentTurnIdFromHeaders(headers)).toBe('run_1')
    expect(agentTurnStreamTailIndexFromHeaders(headers)).toBe(41)
    expect(agentTurnStreamStartIndexFromHeaders(headers)).toBe(42)
    expect(agentTurnStreamTailIndexFromHeaders({ 'x-workflow-stream-tail-index': '-1' })).toBe(-1)
    expect(agentTurnStreamStartIndexFromHeaders({ 'x-workflow-stream-tail-index': '-1' })).toBe(0)
    expect(
      agentTurnStreamTailIndexFromHeaders({ 'x-workflow-stream-tail-index': '41x' })
    ).toBeUndefined()
    expect(
      agentTurnStreamTailIndexFromHeaders({ 'x-workflow-stream-tail-index': '1.5' })
    ).toBeUndefined()
    expect(agentTurnIdFromHeaders({ 'x-workflow-run-id': '   ' })).toBeUndefined()
    expect(agentTurnEndpointWithStartIndex('/api/agent/run_1', 42)).toBe(
      '/api/agent/run_1?startIndex=42'
    )
    expect(agentTurnEndpointWithStartIndex('/api/agent/run_1?debug=1', 42)).toBe(
      '/api/agent/run_1?debug=1&startIndex=42'
    )
    expect(agentTurnEndpointWithStartIndex('/api/agent/run_1?startIndex=4', 42)).toBe(
      '/api/agent/run_1?startIndex=42'
    )
    expect(agentTurnEndpointWithStartIndex('/api/agent/run_1#events', 42)).toBe(
      '/api/agent/run_1?startIndex=42#events'
    )
    expect(() => agentTurnEndpointWithStartIndex('/api/agent/run_1', -1)).toThrow(
      'Invalid agent turn stream start index'
    )
  })

  it('continues newly started durable turns until a terminal event', async () => {
    const messages = appendAgentMessage([], UserMessage.make({ content: 'hello' }))
    const requests: Array<CapturedRequest> = []
    const turnIds: Array<string> = []
    const seen: Array<string> = []

    const events = await collectEventStream(
      streamAgentEventStreamUntilTerminal({
        endpoint: '/api/agent',
        sessionId: 'session_1',
        messages,
        onTurnId: turnId => turnIds.push(turnId),
        onEvent: event => seen.push(event._tag),
        httpClientLayer: makeHttpClientLayerFromResponses(
          [
            new Response(encodeEvents([AgentStart.make({})]), {
              headers: { 'x-workflow-run-id': 'run_1' }
            }),
            new Response(
              encodeEvents([AgentEnd.make({ messages: [], steps: 1, usage: zeroAgentUsage })])
            )
          ],
          requests
        )
      })
    )

    expect(requests.map(item => item.request.url)).toEqual([
      '/api/agent',
      '/api/agent/run_1?startIndex=1'
    ])
    expect(requests.map(item => item.request.method)).toEqual(['POST', 'GET'])
    expect(turnIds).toEqual(['run_1'])
    expect(seen).toEqual(['AgentStart', 'AgentEnd'])
    expect(events.map(event => event._tag)).toEqual(['AgentStart', 'AgentEnd'])
  })

  it('continues existing durable turns from the requested start index', async () => {
    const requests: Array<CapturedRequest> = []

    const events = await collectEventStream(
      streamAgentTurnEventStreamUntilTerminal({
        endpoint: '/api/agent/run_1',
        startIndex: 4,
        httpClientLayer: makeHttpClientLayerFromResponses(
          [
            new Response(encodeEvents([AgentStart.make({})])),
            new Response(
              encodeEvents([AgentEnd.make({ messages: [], steps: 1, usage: zeroAgentUsage })])
            )
          ],
          requests
        )
      })
    )

    expect(requests.map(item => item.request.url)).toEqual([
      '/api/agent/run_1?startIndex=4',
      '/api/agent/run_1?startIndex=5'
    ])
    expect(requests.map(item => item.request.method)).toEqual(['GET', 'GET'])
    expect(events.map(event => event._tag)).toEqual(['AgentStart', 'AgentEnd'])
  })

  it('reconnects idle existing durable turns from the emitted event count', async () => {
    const requests: Array<CapturedRequest> = []

    const events = await collectEventStream(
      streamAgentTurnEventStreamUntilTerminal({
        endpoint: '/api/agent/run_1',
        idleReconnect: { idleTimeoutMs: 250, maxAttempts: 1 },
        httpClientLayer: makeHttpClientLayerFromResponses(
          [
            hangingEventResponse([AgentStart.make({})]),
            new Response(
              encodeEvents([AgentEnd.make({ messages: [], steps: 1, usage: zeroAgentUsage })])
            )
          ],
          requests
        )
      })
    )

    expect(requests.map(item => item.request.url)).toEqual([
      '/api/agent/run_1',
      '/api/agent/run_1?startIndex=1'
    ])
    expect(events.map(event => event._tag)).toEqual(['AgentStart', 'AgentEnd'])
  })

  it('keeps a quiet durable turn connected while the server sends blank lines', async () => {
    const requests: Array<CapturedRequest> = []
    const encoder = new TextEncoder()
    let heartbeats: ReturnType<typeof setInterval> | undefined
    let turnEnd: ReturnType<typeof setTimeout> | undefined

    // Quiet for three idle timeouts, with a blank line well inside each one. A reconnect would
    // find no second response configured.
    const quietTurn = new Response(
      new ReadableStream<Uint8Array>({
        start: controller => {
          controller.enqueue(encoder.encode(`\n${encodeEvents([AgentStart.make({})])}\n`))
          heartbeats = setInterval(() => controller.enqueue(encoder.encode('\n')), 50)
          turnEnd = setTimeout(() => {
            clearInterval(heartbeats)
            controller.enqueue(
              encoder.encode(
                `${encodeEvents([AgentEnd.make({ messages: [], steps: 1, usage: zeroAgentUsage })])}\n`
              )
            )
            controller.close()
          }, 750)
        },
        cancel: () => {
          clearInterval(heartbeats)
          clearTimeout(turnEnd)
        }
      })
    )

    const events = await collectEventStream(
      streamAgentTurnEventStreamUntilTerminal({
        endpoint: '/api/agent/run_1',
        idleReconnect: { idleTimeoutMs: 250, maxAttempts: 1 },
        httpClientLayer: makeHttpClientLayerFromResponses([quietTurn], requests)
      })
    )

    expect(requests.map(item => item.request.url)).toEqual(['/api/agent/run_1'])
    expect(events.map(event => event._tag)).toEqual(['AgentStart', 'AgentEnd'])
  })

  it('never counts blank lines toward the resumed stream index', async () => {
    const requests: Array<CapturedRequest> = []
    const counts: Array<number> = []

    const events = await collectEventStream(
      streamAgentTurnEventStreamUntilTerminal({
        endpoint: '/api/agent/run_1',
        idleReconnect: { idleTimeoutMs: 250, maxAttempts: 1 },
        onEvent: (_event, count) => counts.push(count),
        httpClientLayer: makeHttpClientLayerFromResponses(
          [
            new Response(
              new ReadableStream<Uint8Array>({
                start: controller => {
                  controller.enqueue(
                    new TextEncoder().encode(`\n${encodeEvents([AgentStart.make({})])}\n\n\n`)
                  )
                }
              })
            ),
            new Response(
              encodeEvents([AgentEnd.make({ messages: [], steps: 1, usage: zeroAgentUsage })])
            )
          ],
          requests
        )
      })
    )

    expect(requests.map(item => item.request.url)).toEqual([
      '/api/agent/run_1',
      '/api/agent/run_1?startIndex=1'
    ])
    expect(counts).toEqual([1, 2])
    expect(events.map(event => event._tag)).toEqual(['AgentStart', 'AgentEnd'])
  })

  it('reads blank lines as nothing but heartbeats', async () => {
    const body = `\n${encodeEvents([AgentStart.make({})])}\n\n\n${encodeEvents([
      AgentEnd.make({ messages: [], steps: 1, usage: zeroAgentUsage })
    ])}\n\n`

    const events = await collectEventStream(
      streamAgentTurnEventStream({
        endpoint: '/api/agent/run_1',
        httpClientLayer: makeHttpClientLayer(new Response(body), [])
      })
    )

    expect(events.map(event => event._tag)).toEqual(['AgentStart', 'AgentEnd'])
  })

  it('reconnects idle newly started durable turns by turn id', async () => {
    const messages = appendAgentMessage([], UserMessage.make({ content: 'hello' }))
    const requests: Array<CapturedRequest> = []

    const events = await collectEventStream(
      streamAgentEventStreamUntilTerminal({
        endpoint: '/api/agent',
        sessionId: 'session_1',
        messages,
        idleReconnect: { idleTimeoutMs: 250, maxAttempts: 1 },
        httpClientLayer: makeHttpClientLayerFromResponses(
          [
            hangingEventResponse([AgentStart.make({})], {
              headers: { 'x-workflow-run-id': 'run_1' }
            }),
            new Response(
              encodeEvents([AgentEnd.make({ messages: [], steps: 1, usage: zeroAgentUsage })])
            )
          ],
          requests
        )
      })
    )

    expect(requests.map(item => item.request.url)).toEqual([
      '/api/agent',
      '/api/agent/run_1?startIndex=1'
    ])
    expect(events.map(event => event._tag)).toEqual(['AgentStart', 'AgentEnd'])
  })

  it('rejects negative durable turn stream start indexes before request', async () => {
    const requests: Array<CapturedRequest> = []

    await expect(
      collectEventStream(
        streamAgentTurnEventStream({
          endpoint: '/api/agent/run_1',
          startIndex: -2,
          httpClientLayer: makeHttpClientLayer(
            new Response(encodeEvents([AgentStart.make({})])),
            requests
          )
        })
      )
    ).rejects.toMatchObject({
      _tag: 'AgentTransportError',
      message: 'Invalid agent turn stream start index'
    })

    expect(requests).toEqual([])
  })

  it('rejects negative durable turn start indexes', async () => {
    const requests: Array<CapturedRequest> = []

    await expect(
      collectEventStream(
        streamAgentTurnEventStreamUntilTerminal({
          endpoint: '/api/agent/run_1',
          startIndex: -2,
          httpClientLayer: makeHttpClientLayer(
            new Response(encodeEvents([AgentStart.make({})])),
            requests
          )
        })
      )
    ).rejects.toMatchObject({
      _tag: 'AgentTransportError',
      message: 'Invalid agent turn stream start index'
    })

    expect(requests).toEqual([])
  })

  it('posts HITL responses to existing durable turns', async () => {
    const response = ToolApprovalResponse.make({
      requestId: 'approval:call_1',
      toolCallId: 'call_1',
      decision: 'approved',
      source: 'user'
    })

    const requests: Array<CapturedRequest> = []

    const events = await collectEventStream(
      streamAgentTurnHitlResponseEventStream({
        endpoint: '/api/agent/run_1',
        hitlResponses: [response],
        httpClientLayer: makeHttpClientLayer(
          new Response(encodeEvents([AgentStart.make({})])),
          requests
        )
      })
    )

    expect(requests[0]?.request.url).toBe('/api/agent/run_1')
    expect(requests[0]?.request.method).toBe('POST')
    expect(readCapturedBody(requests)).toBe(JSON.stringify({ hitlResponses: [response] }))
    expect(events.map(event => event._tag)).toEqual(['AgentStart'])
  })

  it('continues durable HITL resumes from the response tail index', async () => {
    const response = ToolApprovalResponse.make({
      requestId: 'approval:call_1',
      toolCallId: 'call_1',
      decision: 'approved',
      source: 'user'
    })

    const requests: Array<CapturedRequest> = []

    const events = await collectEventStream(
      streamAgentTurnHitlResponseEventStreamUntilTerminal({
        endpoint: '/api/agent/run_1',
        hitlResponses: [response],
        httpClientLayer: makeHttpClientLayerFromResponses(
          [
            new Response(encodeEvents([LLMTextDelta.make({ text: 'working' })]), {
              headers: { 'x-workflow-stream-tail-index': '3' }
            }),
            new Response(
              encodeEvents([AgentEnd.make({ messages: [], steps: 1, usage: zeroAgentUsage })])
            )
          ],
          requests
        )
      })
    )

    expect(requests.map(item => item.request.url)).toEqual([
      '/api/agent/run_1',
      '/api/agent/run_1?startIndex=5'
    ])
    expect(requests.map(item => item.request.method)).toEqual(['POST', 'GET'])
    expect(readCapturedBody(requests)).toBe(JSON.stringify({ hitlResponses: [response] }))
    expect(events.map(event => event._tag)).toEqual(['LLMTextDelta', 'AgentEnd'])
  })

  it('names the pause on the HITL POST only, never on the tail reads', async () => {
    const response = ToolApprovalResponse.make({
      requestId: 'approval:call_1',
      toolCallId: 'call_1',
      decision: 'approved',
      source: 'user'
    })

    const requests: Array<CapturedRequest> = []

    const events = await collectEventStream(
      streamAgentTurnHitlResponseEventStreamUntilTerminal({
        endpoint: '/api/agent/run_1?tenant=a',
        hitlResponses: [response],
        pause: 'workflow:run_1:2&4',
        httpClientLayer: makeHttpClientLayerFromResponses(
          [
            new Response(encodeEvents([LLMTextDelta.make({ text: 'working' })]), {
              headers: { 'x-workflow-stream-tail-index': '3' }
            }),
            new Response(encodeEvents([LLMTextDelta.make({ text: 'still working' })])),
            new Response(
              encodeEvents([AgentEnd.make({ messages: [], steps: 1, usage: zeroAgentUsage })])
            )
          ],
          requests
        )
      })
    )

    expect(requests.map(item => [item.request.method, item.request.url])).toEqual([
      ['POST', '/api/agent/run_1?tenant=a&pause=workflow%3Arun_1%3A2%264'],
      ['GET', '/api/agent/run_1?tenant=a&startIndex=5'],
      ['GET', '/api/agent/run_1?tenant=a&startIndex=6']
    ])
    expect(readCapturedBody(requests)).toBe(JSON.stringify({ hitlResponses: [response] }))
    expect(events.map(event => event._tag)).toEqual(['LLMTextDelta', 'LLMTextDelta', 'AgentEnd'])
  })

  it('keeps the host of a network-path endpoint when naming the pause and reading the tail', async () => {
    const response = ToolApprovalResponse.make({
      requestId: 'approval:call_1',
      toolCallId: 'call_1',
      decision: 'approved',
      source: 'user'
    })

    const requests: Array<CapturedRequest> = []

    await collectEventStream(
      streamAgentTurnHitlResponseEventStreamUntilTerminal({
        endpoint: '//agent.example.com:8443/api/agent/run_1',
        hitlResponses: [response],
        pause: 'p1',
        httpClientLayer: makeHttpClientLayerFromResponses(
          [
            new Response(encodeEvents([LLMTextDelta.make({ text: 'working' })]), {
              headers: { 'x-workflow-stream-tail-index': '3' }
            }),
            new Response(
              encodeEvents([AgentEnd.make({ messages: [], steps: 1, usage: zeroAgentUsage })])
            )
          ],
          requests
        )
      })
    )

    expect(requests.map(item => item.request.url)).toEqual([
      '//agent.example.com:8443/api/agent/run_1?pause=p1',
      '//agent.example.com:8443/api/agent/run_1?startIndex=5'
    ])
    expect(agentTurnEndpointWithStartIndex('//agent.example.com/run', 2)).toBe(
      '//agent.example.com/run?startIndex=2'
    )
  })

  it('refuses a blank pause before sending the answer', async () => {
    const requests: Array<CapturedRequest> = []

    await expect(
      collectEventStream(
        streamAgentTurnHitlResponseEventStream({
          endpoint: '/api/agent/run_1',
          hitlResponses: [
            ToolApprovalResponse.make({
              requestId: 'approval:call_1',
              toolCallId: 'call_1',
              decision: 'approved',
              source: 'user'
            })
          ],
          pause: ' ',
          httpClientLayer: makeHttpClientLayer(new Response(''), requests)
        })
      )
    ).rejects.toMatchObject({
      _tag: 'AgentTransportError',
      message: 'Invalid agent turn HITL pause'
    })

    expect(requests).toEqual([])
  })

  it('keeps polling durable HITL resumes after empty continuation chunks', async () => {
    const response = ToolApprovalResponse.make({
      requestId: 'approval:call_1',
      toolCallId: 'call_1',
      decision: 'approved',
      source: 'user'
    })

    const requests: Array<CapturedRequest> = []

    const events = await collectEventStream(
      streamAgentTurnHitlResponseEventStreamUntilTerminal({
        endpoint: '/api/agent/run_1',
        hitlResponses: [response],
        continuationLimit: 2,
        httpClientLayer: makeHttpClientLayerFromResponses(
          [
            new Response('', {
              headers: { 'x-workflow-stream-tail-index': '3' }
            }),
            // Heartbeats alone are no progress: the next poll keeps the same index.
            new Response('\n\n'),
            new Response(
              encodeEvents([AgentEnd.make({ messages: [], steps: 1, usage: zeroAgentUsage })])
            )
          ],
          requests
        )
      })
    )

    expect(requests.map(item => item.request.url)).toEqual([
      '/api/agent/run_1',
      '/api/agent/run_1?startIndex=4',
      '/api/agent/run_1?startIndex=4'
    ])
    expect(requests.map(item => item.request.method)).toEqual(['POST', 'GET', 'GET'])
    expect(readCapturedBody(requests)).toBe(JSON.stringify({ hitlResponses: [response] }))
    expect(events.map(event => event._tag)).toEqual(['AgentEnd'])
  })

  it('aborts empty continuation waits before polling again', async () => {
    const controller = new AbortController()
    const requests: Array<CapturedRequest> = []

    const eventsPromise = Effect.runPromiseExit(
      Stream.runDrain(
        streamAgentTurnEventStreamUntilTerminal({
          endpoint: '/api/agent/run_1',
          continuationLimit: 2,
          signal: controller.signal,
          httpClientLayer: makeHttpClientLayerFromResponses(
            [new Response(encodeEvents([AgentStart.make({})])), new Response('')],
            requests
          )
        })
      )
    )

    try {
      await waitForRequestCount(requests, 2)
      controller.abort('stop')

      expect(await settleTransport(eventsPromise)).toMatchObject({
        _tag: 'Failure',
        cause: {
          reasons: [
            {
              _tag: 'Fail',
              error: { _tag: 'AgentTransportError', message: 'Agent request aborted' }
            }
          ]
        }
      })
      expect(requests.map(item => item.request.url)).toEqual([
        '/api/agent/run_1',
        '/api/agent/run_1?startIndex=1'
      ])
    } finally {
      controller.abort('cleanup')
      await settleTransport(eventsPromise)
    }
  })

  it('rejects non-terminal start responses without a durable turn id', async () => {
    const messages = appendAgentMessage([], UserMessage.make({ content: 'hello' }))
    const requests: Array<CapturedRequest> = []

    await expect(
      collectEventStream(
        streamAgentEventStreamUntilTerminal({
          endpoint: '/api/agent',
          sessionId: 'session_1',
          messages,
          httpClientLayer: makeHttpClientLayer(
            new Response(encodeEvents([AgentStart.make({})])),
            requests
          )
        })
      )
    ).rejects.toMatchObject({
      _tag: 'AgentTransportError',
      message: 'Agent turn continuation failed: missing x-workflow-run-id'
    })
    expect(requests.map(item => item.request.url)).toEqual(['/api/agent'])
  })

  it('rejects when continuation limit is exhausted before terminal', async () => {
    const requests: Array<CapturedRequest> = []

    await expect(
      collectEventStream(
        streamAgentTurnEventStreamUntilTerminal({
          endpoint: '/api/agent/run_1',
          continuationLimit: 1,
          httpClientLayer: makeHttpClientLayerFromResponses(
            [
              new Response(encodeEvents([AgentStart.make({})])),
              new Response(encodeEvents([LLMTextDelta.make({ text: 'still working' })]))
            ],
            requests
          )
        })
      )
    ).rejects.toSatisfy(error => Predicate.isTagged(error, 'AgentTransportError'))

    expect(requests.map(item => item.request.url)).toEqual([
      '/api/agent/run_1',
      '/api/agent/run_1?startIndex=1'
    ])
  })

  it('rejects empty non-terminal continuation chunks', async () => {
    const requests: Array<CapturedRequest> = []

    await expect(
      collectEventStream(
        streamAgentTurnEventStreamUntilTerminal({
          endpoint: '/api/agent/run_1',
          continuationLimit: 1,
          httpClientLayer: makeHttpClientLayerFromResponses(
            [new Response(encodeEvents([AgentStart.make({})])), new Response('')],
            requests
          )
        })
      )
    ).rejects.toSatisfy(error => Predicate.isTagged(error, 'AgentTransportError'))

    expect(requests.map(item => item.request.url)).toEqual([
      '/api/agent/run_1',
      '/api/agent/run_1?startIndex=1'
    ])
  })

  it('rejects durable HITL continuations without tail index headers', async () => {
    const response = ToolApprovalResponse.make({
      requestId: 'approval:call_1',
      toolCallId: 'call_1',
      decision: 'approved',
      source: 'user'
    })

    const requests: Array<CapturedRequest> = []

    await expect(
      collectEventStream(
        streamAgentTurnHitlResponseEventStreamUntilTerminal({
          endpoint: '/api/agent/run_1',
          hitlResponses: [response],
          httpClientLayer: makeHttpClientLayer(
            new Response(encodeEvents([LLMTextDelta.make({ text: 'working' })])),
            requests
          )
        })
      )
    ).rejects.toMatchObject({
      _tag: 'AgentTransportError',
      message: 'Agent turn HITL response missing x-workflow-stream-tail-index'
    })
    expect(requests.map(item => item.request.url)).toEqual(['/api/agent/run_1'])
  })

  it('rejects invalid durable continuation options', async () => {
    const requests: Array<CapturedRequest> = []

    await expect(
      collectEventStream(
        streamAgentTurnEventStreamUntilTerminal({
          endpoint: '/api/agent/run_1',
          continuationLimit: 1.5,
          httpClientLayer: makeHttpClientLayer(
            new Response(encodeEvents([AgentStart.make({})])),
            requests
          )
        })
      )
    ).rejects.toMatchObject({
      _tag: 'AgentTransportError',
      message: 'Invalid agent turn continuation limit'
    })

    expect(requests).toEqual([])
  })

  it('cancels existing turns with DELETE', async () => {
    const requests: Array<CapturedRequest> = []

    await Effect.runPromise(
      cancelAgentTurn({
        endpoint: '/api/agent/workflow/run_1',
        httpClientLayer: makeHttpClientLayer(new Response(''), requests)
      })
    )

    expect(requests[0]?.request.url).toBe('/api/agent/workflow/run_1')
    expect(requests[0]?.request.method).toBe('DELETE')
  })

  it('cancels the response body when event consumption stops', async () => {
    let cancelled = false
    const requests: Array<CapturedRequest> = []

    const response = new Response(
      new ReadableStream<Uint8Array>({
        start: controller => {
          controller.enqueue(new TextEncoder().encode(`${encodeEvent(AgentStart.make({}))}\n`))
        },
        cancel: () => {
          cancelled = true
        }
      })
    )

    const events = Stream.toAsyncIterable(
      streamAgentEventStream({
        sessionId: 'session_1',
        messages: appendAgentMessage([], UserMessage.make({ content: 'hello' })),
        httpClientLayer: makeHttpClientLayer(response, requests)
      })
    )[Symbol.asyncIterator]()

    const firstEvent = await events.next()

    expect(firstEvent.done).toBe(false)
    expect(Predicate.isTagged(firstEvent.value, 'AgentStart')).toBe(true)

    const returnEvents = events.return

    if (returnEvents === undefined) {
      throw new Error('Expected async iterator return')
    }

    await returnEvents.call(events)

    expect(cancelled).toBe(true)
  })

  it('drains the response body after a protocol terminal event', async () => {
    let cancelled = false
    let closed = false
    let controller: ReadableStreamDefaultController<Uint8Array> | undefined
    const requests: Array<CapturedRequest> = []

    const awaitingInput = AgentAwaitingInput.make({
      requests: [
        ToolApprovalRequest.make({
          requestId: 'approval:call_1',
          toolCallId: 'call_1',
          call: ToolCall.make({ id: 'call_1', name: 'write_file', params: {} })
        })
      ],
      messages: [],
      steps: 1,
      usage: zeroAgentUsage
    })

    const response = new Response(
      new ReadableStream<Uint8Array>({
        start: streamController => {
          controller = streamController
          streamController.enqueue(
            new TextEncoder().encode(`${encodeEvent(AgentStart.make({}))}\n`)
          )
          streamController.enqueue(new TextEncoder().encode(`${encodeEvent(awaitingInput)}\n`))
        },
        cancel: () => {
          cancelled = true
        }
      })
    )

    const closeResponseBody = () => {
      if (controller === undefined || closed) return

      closed = true
      controller.close()
    }

    const eventsPromise = Effect.runPromise(
      collectAgentEvents({
        sessionId: 'session_1',
        messages: appendAgentMessage([], UserMessage.make({ content: 'hello' })),
        httpClientLayer: makeHttpClientLayer(response, requests)
      })
    )

    try {
      const events = await Promise.race([
        eventsPromise,
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('Timed out waiting for terminal event')), 100)
        )
      ])

      expect(Array.from(events).map(event => event._tag)).toEqual([
        'AgentStart',
        'AgentAwaitingInput'
      ])
      expect(cancelled).toBe(false)
      expect(closed).toBe(false)
    } finally {
      closeResponseBody()
      await eventsPromise.catch(() => undefined)
    }

    expect(cancelled).toBe(false)
  })

  it('preserves submitted and cancelled interaction responses over HTTP and WebSocket', async () => {
    const responses = [
      InteractionResponse.make({
        requestId: 'interaction:document:call_1',
        toolCallId: 'call_1',
        outcome: 'submitted',
        source: 'user',
        actionId: 'publish',
        data: { title: 'Edited', flag: false }
      }),
      InteractionResponse.make({
        requestId: 'interaction:document:call_1',
        toolCallId: 'call_1',
        outcome: 'cancelled',
        source: 'user'
      })
    ]

    const terminal = AgentEnd.make({ messages: [], steps: 1, usage: zeroAgentUsage })
    const messages = appendAgentMessage([], UserMessage.make({ content: 'Review document' }))
    const originalWebSocket = globalThis.WebSocket

    Object.defineProperty(globalThis, 'WebSocket', { value: FakeWebSocket, configurable: true })

    try {
      for (const response of responses) {
        const requests: Array<CapturedRequest> = []

        const events = await collectEventStream(
          streamInteractionResponseEventStream({
            sessionId: 'session_1',
            messages,
            response,
            httpClientLayer: makeHttpClientLayer(new Response(encodeEvents([terminal])), requests)
          })
        )

        expect(events).toEqual([terminal])
        expect(readCapturedBody(requests)).toBe(
          JSON.stringify({
            sessionId: 'session_1',
            messages,
            hitlResponses: [response]
          })
        )

        FakeWebSocket.instances = []

        const websocketEvents = collectEventStream(
          streamCloudflareAgentEventStream({
            webSocketUrl: 'wss://worker.example/connect/session_1',
            messages,
            hitlResponses: [response]
          })
        )

        const socket = await waitForSocket()
        socket.emitMessage(SessionSnapshot.make({ revision: 7, messages: [] }))
        await waitForSent(socket)
        socket.emitMessage(terminal)

        expect(await websocketEvents).toEqual([terminal])
        expect(socket.sent).toEqual([
          JSON.stringify(
            InteractionResponseInput.make({
              response,
              expectedRevision: 7
            })
          )
        ])
      }
    } finally {
      Object.defineProperty(globalThis, 'WebSocket', {
        value: originalWebSocket,
        configurable: true
      })
    }
  })

  it('streams Cloudflare WebSocket events after sending user input with snapshot revision', async () => {
    const originalWebSocket = globalThis.WebSocket
    FakeWebSocket.instances = []
    Object.defineProperty(globalThis, 'WebSocket', { value: FakeWebSocket, configurable: true })

    try {
      const messages = appendAgentMessage([], UserMessage.make({ content: 'hello' }))

      const eventsPromise = collectEventStream(
        streamCloudflareAgentEventStream({
          webSocketUrl: 'wss://worker.example/connect/session_1',
          messages
        })
      )

      await waitForSocket()

      const socket = firstSocket()
      socket.emitMessage(SessionSnapshot.make({ revision: 7, messages: [] }))

      await waitForSent(socket)

      socket.emitMessage(AgentStart.make({}))
      socket.emitMessage(
        AgentEnd.make({
          messages: [],
          steps: 1,
          usage: zeroAgentUsage
        })
      )

      const events = await eventsPromise

      expect(socket.sent).toEqual([
        '{"_tag":"UserInput","message":{"_tag":"User","content":"hello"},"expectedRevision":7}'
      ])
      expect(events.map(event => event._tag)).toEqual(['AgentStart', 'AgentEnd'])
      expect(socket.closeCalls).toEqual([{ code: 1000, reason: 'done' }])
    } finally {
      Object.defineProperty(globalThis, 'WebSocket', {
        value: originalWebSocket,
        configurable: true
      })
    }
  })

  it('fails, and sends nothing, for an invalid WebSocket message or response', async () => {
    const originalWebSocket = globalThis.WebSocket
    Object.defineProperty(globalThis, 'WebSocket', { value: FakeWebSocket, configurable: true })

    const response = ToolApprovalResponse.make({
      requestId: 'approval:call_1',
      toolCallId: 'call_1',
      decision: 'approved',
      source: 'user'
    })

    const invalidResponse = Object.defineProperty(structuredClone(response), 'reason', {
      value: 1,
      enumerable: true
    })

    const unknownResponse = Object.defineProperty(structuredClone(response), '_tag', {
      value: 'UnknownResponse',
      enumerable: true
    })

    try {
      for (const input of [
        { messages: transcriptOf(invalidMessage()), field: 'createdAtMs' },
        {
          messages: transcriptOf(UserMessage.make({ content: 'hello' })),
          hitlResponses: [invalidResponse],
          field: 'reason'
        },
        {
          messages: transcriptOf(UserMessage.make({ content: 'hello' })),
          hitlResponses: [unknownResponse],
          field: 'ToolApprovalResponse'
        }
      ]) {
        FakeWebSocket.instances = []

        const failure = Effect.runPromise(
          Stream.runCollect(
            streamCloudflareAgentEventStream({
              webSocketUrl: 'wss://worker.example/connect/session_1',
              messages: input.messages,
              hitlResponses: input.hitlResponses
            })
          ).pipe(Effect.flip)
        )

        await waitForSocket()

        const socket = firstSocket()
        socket.emitMessage(SessionSnapshot.make({ revision: 7, messages: [] }))

        const error = await failure

        expect(error._tag).toBe('AgentTransportError')
        expect(error.message).toContain('Could not serialize WebSocket')
        expect(error.message).toContain(input.field)
        expect(socket.sent).toEqual([])
      }
    } finally {
      Object.defineProperty(globalThis, 'WebSocket', {
        value: originalWebSocket,
        configurable: true
      })
    }
  })

  it('sends the latest user input, never a later host instruction', async () => {
    const originalWebSocket = globalThis.WebSocket
    FakeWebSocket.instances = []
    Object.defineProperty(globalThis, 'WebSocket', { value: FakeWebSocket, configurable: true })

    try {
      const messages = transcriptOf(
        NoteMessage.make({
          from: NoteFromAgent.make({ sessionId: 's1', name: 'Home' }),
          content: 'Hi'
        }),
        UserMessage.make({ content: 'hello' }),
        UserMessage.make({ content: 'Catalog.', instruction: { key: 'catalog', state: 1 } })
      )

      const eventsPromise = collectEventStream(
        streamCloudflareAgentEventStream({
          webSocketUrl: 'wss://worker.example/connect/session_1',
          messages
        })
      )

      await waitForSocket()

      const socket = firstSocket()
      socket.emitMessage(SessionSnapshot.make({ revision: 7, messages: [] }))

      await waitForSent(socket)

      socket.emitMessage(AgentEnd.make({ messages: [], steps: 1, usage: zeroAgentUsage }))
      await eventsPromise

      expect(socket.sent).toEqual([
        '{"_tag":"UserInput","message":{"_tag":"User","content":"hello"},"expectedRevision":7}'
      ])
    } finally {
      Object.defineProperty(globalThis, 'WebSocket', {
        value: originalWebSocket,
        configurable: true
      })
    }
  })

  it('never resends an older user message when the latest user input or note is a note', async () => {
    const originalWebSocket = globalThis.WebSocket
    FakeWebSocket.instances = []
    Object.defineProperty(globalThis, 'WebSocket', { value: FakeWebSocket, configurable: true })

    try {
      // A note answered, then regenerated from it: the answer follows the note.
      const messages = transcriptOf(
        UserMessage.make({ content: 'hello' }),
        NoteMessage.make({
          from: NoteFromAgent.make({ sessionId: 's1', name: 'Home' }),
          content: 'Lunch?'
        }),
        AssistantAgentMessage.make({ parts: [AssistantTextPart.make({ content: 'Sure.' })] })
      )

      const result = Effect.runPromise(
        streamCloudflareAgentEventStream({
          webSocketUrl: 'wss://worker.example/connect/session_1',
          messages
        }).pipe(Stream.runCollect, Effect.flip)
      )

      await waitForSocket()

      const socket = firstSocket()
      socket.emitMessage(SessionSnapshot.make({ revision: 7, messages: [] }))

      expect((await result).message).toBe(
        'Cloudflare WebSocket transport cannot send a transcript whose latest user input or note is a note'
      )
      expect(socket.sent).toEqual([])
    } finally {
      Object.defineProperty(globalThis, 'WebSocket', {
        value: originalWebSocket,
        configurable: true
      })
    }
  })
})

class FakeWebSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1

  static instances: Array<FakeWebSocket> = []

  readonly sent: Array<string> = []
  readonly closeCalls: Array<{
    readonly code: number | undefined
    readonly reason: string | undefined
  }> = []
  readyState = FakeWebSocket.OPEN
  private readonly listeners = new Map<string, Array<EventListenerOrEventListenerObject>>()

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this)
  }

  addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
  }

  removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
    this.listeners.set(
      type,
      (this.listeners.get(type) ?? []).filter(current => current !== listener)
    )
  }

  send(data: string) {
    this.sent.push(data)
  }

  close(code?: number, reason?: string) {
    this.readyState = 3
    this.closeCalls.push({ code, reason })
  }

  emitMessage(value: AgentWebSocketServerMessage) {
    this.dispatch(new MessageEvent('message', { data: encodeServerMessage(value) }))
  }

  private dispatch(event: Event) {
    for (const listener of this.listeners.get(event.type) ?? []) {
      if (Predicate.isFunction(listener)) {
        listener(event)
      } else {
        listener.handleEvent(event)
      }
    }
  }
}

const transcriptOf = (first: AgentMessage, ...rest: ReadonlyArray<AgentMessage>): AgentTranscript =>
  rest.reduce<AgentTranscript>(
    (transcript, message) => appendAgentMessage(transcript, message),
    appendAgentMessage([], first)
  )

const collectEventStream = async <A, E>(stream: Stream.Stream<A, E, never>) =>
  Array.from(await Effect.runPromise(stream.pipe(Stream.runCollect)))

const wait = () => new Promise(resolve => setTimeout(resolve, 0))

const waitForRequestCount = async (requests: ReadonlyArray<CapturedRequest>, count: number) => {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    if (requests.length >= count) {
      return
    }

    await wait()
  }

  throw new Error('Expected HTTP request count')
}

const waitForSocket = async () => {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const socket = FakeWebSocket.instances[0]

    if (socket !== undefined) {
      return socket
    }

    await wait()
  }

  throw new Error('Expected WebSocket instance')
}

const firstSocket = () => {
  const socket = FakeWebSocket.instances[0]

  if (socket === undefined) {
    throw new Error('Expected WebSocket instance')
  }

  return socket
}

const waitForSent = async (socket: FakeWebSocket) => {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    if (socket.sent.length > 0) {
      return
    }

    await wait()
  }

  throw new Error('Expected WebSocket send')
}
