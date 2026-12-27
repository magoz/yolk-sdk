/**
 * The fail-closed call gate: every calling case forwards a `tools/call` only on positive evidence
 * from the call operation's own listing, and refuses (with zero forwarded calls) on anything else.
 * Also the parsing edge cases of `JSON.parse` and of the client's event-stream parser.
 */
import { Cause, Effect, Exit, Layer, Predicate, Ref } from 'effect'
import * as Schema from 'effect/Schema'
import {
  HttpClient,
  HttpClientError,
  type HttpClientRequest,
  HttpClientResponse
} from 'effect/http'
import { describe, expect, it } from '@effect/vitest'
import type { WireExchange, WireFixture, WireResponse } from '@yolk-sdk/conformance/fixture'
import { makeReplayHttpClient, type ReplayLedgerApi } from '@yolk-sdk/conformance/replay'
import { Sse } from 'effect/encoding'
import {
  legacyServerPingListingExchanges,
  mcpCallReadCase,
  mcpCallReadLegacyFixture,
  mcpCallReadModernFixture,
  mcpCallToolErrorCase,
  mcpCallToolErrorLegacyFixture,
  mcpCallToolErrorModernFixture,
  mcpConformanceDiscoverRequestId,
  mcpConformanceLegacyInitializeResult,
  mcpConformanceModernDiscoverResult,
  mcpConformanceSyntheticLegacyUrl,
  mcpConformanceSyntheticReadCall,
  mcpConformanceSyntheticReadTool,
  mcpConformanceSyntheticTarget,
  mcpConformanceSyntheticTools,
  mcpConformanceSyntheticWriteTool,
  mcpNegotiationEraCase,
  mcpNegotiationEraModernFixture,
  mcpResponseEncodingCase,
  mcpResponseEncodingLegacyFixture,
  mcpResponseEncodingModernFixture,
  mcpUnknownToolCase,
  mcpUnknownToolLegacyFixture,
  mcpUnknownToolModernFixture,
  modernCallExchanges,
  modernListingExchanges,
  type McpConformanceCase
} from '../../src/conformance/index.ts'
import { gateVerdict, type McpCallGate } from '../../src/conformance/call-gate.ts'
import type { McpObservedExchange, McpObservedSession } from '../../src/conformance/observe.ts'
import { sseAllPayloads, sseMessagePayloads } from '../../src/conformance/sse.ts'
import {
  caseServices,
  drillFixture,
  eraOf,
  ids,
  lastIndexOf,
  ledgerMethods,
  replayLayer,
  withResponse,
  withStreams
} from './helpers.ts'

const absentTool = { name: 'yolk_conformance_absent', inputSchema: { type: 'object' } }

const refusedMessage = (reason: string) =>
  `precondition: the call operation's own wire evidence does not prove the call safe (${reason}); the observer did not forward tools/call`

const jsonAnswer = (body: string): WireResponse => ({
  status: 200,
  headers: { 'content-type': 'application/json' },
  body
})

const page = (tools: ReadonlyArray<object>, nextCursor?: string) => {
  const result = { tools, resultType: 'complete', ttlMs: 0, cacheScope: 'private' }

  return nextCursor === undefined ? result : { ...result, nextCursor }
}

const listAnswer = (id: number, tools: ReadonlyArray<object>, nextCursor?: string) =>
  jsonAnswer(JSON.stringify({ jsonrpc: '2.0', id, result: page(tools, nextCursor) }))

/** Run the case against replayed `fixture`; return its failure and the forwarded RPC methods. */
const refusedAgainst = (testCase: McpConformanceCase, fixture: WireFixture) =>
  Effect.gen(function* () {
    const ledger = yield* Ref.make<ReplayLedgerApi | undefined>(undefined)

    const error = yield* testCase.run.pipe(
      Effect.provide(replayLayer([fixture], eraOf(fixture), { ledger })),
      Effect.flip
    )

    return { error, methods: yield* ledgerMethods(ledger) }
  })

const passAgainst = (testCase: McpConformanceCase, fixture: WireFixture) =>
  testCase.run.pipe(Effect.provide(replayLayer([fixture], eraOf(fixture))))

const parseBody = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))

describe('the fail-closed call gate refuses, with zero forwarded tools/call', () => {
  it.effect('a listing answered 202, for which the client waits nowhere else (legacy)', () =>
    Effect.gen(function* () {
      const accepted = withResponse(
        mcpUnknownToolLegacyFixture,
        lastIndexOf(mcpUnknownToolLegacyFixture, 'tools/list'),
        { status: 202, headers: {}, body: '' }
      )

      const { error, methods } = yield* refusedAgainst(mcpUnknownToolCase, accepted)

      // The client fails before the gate is asked.
      expect(error).toMatchObject({ _tag: 'McpClientError', reason: { _tag: 'ProtocolError' } })
      expect(methods).not.toContain('tools/call')
      expect(methods).not.toContain('GET')
    })
  )

  it.live('a priming event, a closed stream, then the listing replayed on a GET (legacy)', () =>
    Effect.gen(function* () {
      const primed = withResponse(
        mcpUnknownToolLegacyFixture,
        lastIndexOf(mcpUnknownToolLegacyFixture, 'tools/list'),
        {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
          chunks: ['id: evt-1\nretry: 10\ndata: \n\n']
        }
      )

      const replayed: WireExchange = {
        request: { method: 'GET', url: mcpConformanceSyntheticLegacyUrl },
        response: {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
          chunks: [
            `id: evt-2\ndata: ${JSON.stringify({
              jsonrpc: '2.0',
              id: ids.list,
              result: page([...mcpConformanceSyntheticTools, absentTool])
            })}\n\n`
          ]
        }
      }

      const { error, methods } = yield* refusedAgainst(
        mcpUnknownToolCase,
        drillFixture('mcp.errors.unknown-tool', 'legacy', [...primed.exchanges, replayed])
      )

      expect(error.message).toBe(refusedMessage('uncertain-exchange'))
      expect(methods).not.toContain('tools/call')
      expect(methods).toContain('GET')
    })
  )

  it.effect('a call-operation listing holding 1e400 that names the absent tool', () =>
    Effect.gen(function* () {
      const body = JSON.stringify({
        jsonrpc: '2.0',
        id: ids.list,
        result: { ...page([...mcpConformanceSyntheticTools, absentTool]), x: 0 }
      }).replace('"x":0', '"x":1e400')

      const { error, methods } = yield* refusedAgainst(
        mcpUnknownToolCase,
        withResponse(
          mcpUnknownToolModernFixture,
          lastIndexOf(mcpUnknownToolModernFixture, 'tools/list'),
          jsonAnswer(body)
        )
      )

      expect(error.message).toBe(refusedMessage('tool-listed'))
      expect(methods).not.toContain('tools/call')
    })
  )

  it.effect('a listing whose second page repeats the cursor of the first', () =>
    Effect.gen(function* () {
      const [discover, firstList, callExchange] = modernCallExchanges(
        { name: 'yolk_conformance_absent', arguments: {} },
        { kind: 'error', status: 400, code: -32_602, message: 'Unknown tool' }
      )

      if (discover === undefined || firstList === undefined || callExchange === undefined) {
        return expect.fail('fixture too short')
      }

      const repeated = [mcpConformanceSyntheticReadTool]

      const fixture = drillFixture('mcp.errors.unknown-tool', 'modern', [
        ...modernListingExchanges(),
        discover,
        { ...firstList, response: listAnswer(ids.list, repeated, 'cursor-1') },
        { ...firstList, response: listAnswer(ids.secondPage, repeated, 'cursor-1') },
        callExchange
      ])

      const { error, methods } = yield* refusedAgainst(mcpUnknownToolCase, fixture)

      // The client fails before the gate is asked; the gate itself is asked below.
      expect(error).toMatchObject({ _tag: 'McpClientError', reason: { _tag: 'LimitError' } })
      expect(methods).not.toContain('tools/call')
    })
  )

  const readOnlyVariants: ReadonlyArray<{
    readonly label: string
    readonly annotations: { readonly readOnlyHint: boolean } | undefined
  }> = [
    { label: 'downgraded to readOnlyHint: false', annotations: { readOnlyHint: false } },
    { label: 'removed', annotations: undefined }
  ]

  const readCases: ReadonlyArray<{
    readonly testCase: McpConformanceCase
    readonly fixture: WireFixture
  }> = [
    { testCase: mcpCallReadCase, fixture: mcpCallReadModernFixture },
    { testCase: mcpCallToolErrorCase, fixture: mcpCallToolErrorModernFixture }
  ]

  for (const { label, annotations } of readOnlyVariants) {
    it.effect(`a read tool whose call-operation listing has readOnlyHint ${label}`, () =>
      Effect.gen(function* () {
        const { annotations: _annotations, ...withoutAnnotations } = mcpConformanceSyntheticReadTool

        const readTool =
          annotations === undefined
            ? withoutAnnotations
            : { ...mcpConformanceSyntheticReadTool, annotations }

        for (const { testCase, fixture } of readCases) {
          const { error, methods } = yield* refusedAgainst(
            testCase,
            withResponse(
              fixture,
              lastIndexOf(fixture, 'tools/list'),
              listAnswer(ids.list, [readTool, mcpConformanceSyntheticWriteTool])
            )
          )

          expect(error.message, testCase.id).toBe(refusedMessage('tool-not-read-only'))
          expect(methods, testCase.id).not.toContain('tools/call')
        }
      })
    )
  }
})

/** A byte order mark encoded twice: some parsers drop it, Effect's skips the line it is on. */
const firstChunkMarker = '\u00EF\u00BB\u00BF'

const sseAnswer = (chunks: ReadonlyArray<string>): WireResponse => ({
  status: 200,
  headers: { 'content-type': 'text/event-stream' },
  chunks: [...chunks]
})

const dataEvent = (message: object) => `data: ${JSON.stringify(message)}\n\n`

describe('the gate refuses a stream another parser could read differently (first-chunk marker)', () => {
  it.effect('absent: a marker-prefixed unsafe listing, then a safe one with the same id', () =>
    Effect.gen(function* () {
      const { error, methods } = yield* refusedAgainst(
        mcpUnknownToolCase,
        withResponse(
          mcpUnknownToolModernFixture,
          lastIndexOf(mcpUnknownToolModernFixture, 'tools/list'),
          sseAnswer([
            `${firstChunkMarker}${dataEvent({
              jsonrpc: '2.0',
              id: ids.list,
              result: page([...mcpConformanceSyntheticTools, absentTool])
            })}`,
            dataEvent({
              jsonrpc: '2.0',
              id: ids.list,
              result: page([...mcpConformanceSyntheticTools])
            })
          ])
        )
      )

      expect(error.message).toBe(refusedMessage('uncertain-exchange'))
      expect(methods).not.toContain('tools/call')
    })
  )

  it.effect('read-only: a marker-prefixed non-read-only listing, then a read-only one', () =>
    Effect.gen(function* () {
      const unsafe = { ...mcpConformanceSyntheticReadTool, annotations: { readOnlyHint: false } }

      for (const { testCase, fixture } of [
        { testCase: mcpCallReadCase, fixture: mcpCallReadModernFixture },
        { testCase: mcpCallToolErrorCase, fixture: mcpCallToolErrorModernFixture }
      ]) {
        const { error, methods } = yield* refusedAgainst(
          testCase,
          withResponse(
            fixture,
            lastIndexOf(fixture, 'tools/list'),
            sseAnswer([
              `${firstChunkMarker}${dataEvent({
                jsonrpc: '2.0',
                id: ids.list,
                result: page([unsafe, mcpConformanceSyntheticWriteTool])
              })}`,
              dataEvent({
                jsonrpc: '2.0',
                id: ids.list,
                result: page([mcpConformanceSyntheticReadTool, mcpConformanceSyntheticWriteTool])
              })
            ])
          )
        )

        expect(error.message, testCase.id).toBe(refusedMessage('uncertain-exchange'))
        expect(methods, testCase.id).not.toContain('tools/call')
      }
    })
  )

  it.effect('response-encoding reads a marker-prefixed single event as the client does', () =>
    passAgainst(
      mcpResponseEncodingCase,
      withStreams(mcpResponseEncodingLegacyFixture, chunks =>
        chunks.length === 0 ? chunks : [`${firstChunkMarker}${chunks.join('')}`]
      )
    )
  )
})

describe('the gate understands the era probe only when its answer is fully accounted for', () => {
  // What arrived with the probe's own response counts, though the client reads no further.
  it.effect('a probe stream that also carries a tools/list-shaped response', () =>
    Effect.gen(function* () {
      const probeIndex = 2

      const { error, methods } = yield* refusedAgainst(
        mcpUnknownToolCase,
        withResponse(
          mcpUnknownToolModernFixture,
          probeIndex,
          sseAnswer([
            dataEvent({
              jsonrpc: '2.0',
              id: mcpConformanceDiscoverRequestId,
              result: mcpConformanceModernDiscoverResult
            }) +
              dataEvent({
                jsonrpc: '2.0',
                id: ids.list,
                result: page([...mcpConformanceSyntheticTools, absentTool])
              })
          ])
        )
      )

      expect(methods.slice(0, 3)).toEqual(['server/discover', 'tools/list', 'server/discover'])
      expect(error.message).toBe(refusedMessage('uncertain-exchange'))
      expect(methods).not.toContain('tools/call')
    })
  )
})

describe('a call goes out once', () => {
  it.effect(
    'also when the server answers HeaderMismatch: the client neither lists nor calls again',
    () =>
      Effect.gen(function* () {
        const fixture = drillFixture('mcp.errors.unknown-tool', 'modern', [
          ...modernListingExchanges(),
          ...modernCallExchanges(
            { name: 'yolk_conformance_absent', arguments: {} },
            { kind: 'error', status: 400, code: -32_020, message: 'Header mismatch' }
          )
        ])

        const ledger = yield* Ref.make<ReplayLedgerApi | undefined>(undefined)

        yield* mcpUnknownToolCase.run.pipe(
          Effect.provide(replayLayer([fixture], 'modern', { ledger }))
        )

        expect(yield* ledgerMethods(ledger)).toEqual([
          'server/discover',
          'tools/list',
          'server/discover',
          'tools/list',
          'tools/call'
        ])
      })
  )
})

/** A legacy calling case and its committed fixture. */
const legacyCalling: ReadonlyArray<{
  readonly testCase: McpConformanceCase
  readonly fixture: WireFixture
}> = [
  { testCase: mcpCallReadCase, fixture: mcpCallReadLegacyFixture },
  { testCase: mcpCallToolErrorCase, fixture: mcpCallToolErrorLegacyFixture },
  { testCase: mcpUnknownToolCase, fixture: mcpUnknownToolLegacyFixture }
]

/** Whether a request body is a client-sent response (a JSON-RPC message without `method`). */
const isClientResponse = (body: unknown) =>
  Predicate.hasProperty(body, 'jsonrpc') && !Predicate.hasProperty(body, 'method')

/**
 * The listing of a server that pings during `initialize`, without the client's answer: the test
 * client answers it.
 */
const pingListing = legacyServerPingListingExchanges().filter(
  exchange => !isClientResponse(exchange.request.body)
)

/**
 * `fixture` (a legacy calling fixture) against a server that pings during every `initialize`. Each
 * operation ends its session with a `DELETE` (`pingListing` ends with it, and `rest` carries the
 * second); replay matches it on its own method, after the operation's POSTs.
 */
const pinging = (fixture: WireFixture, callInitialize?: WireResponse): WireFixture => {
  const call = fixture.exchanges
    .filter(exchange => {
      const body = exchange.request.body

      return Predicate.hasProperty(body, 'method') && body.method === 'tools/call'
    })
    .at(-1)

  const [discover, initialize, ...rest] = pingListing

  if (call === undefined || discover === undefined || initialize === undefined) {
    throw new Error('empty fixture')
  }

  return drillFixture(fixture.caseId, 'legacy', [
    ...pingListing,
    discover,
    callInitialize === undefined ? initialize : { ...initialize, response: callInitialize },
    ...rest,
    call
  ])
}

/** An `initialize` answer that sends `serverRequest` before its response. */
const initializeSending = (serverRequest: object): WireResponse => ({
  status: 200,
  headers: {
    'content-type': 'text/event-stream',
    'mcp-session-id': 'yolk-synthetic-session-0001'
  },
  chunks: [
    `event: message\nid: evt-1\ndata: ${JSON.stringify(serverRequest)}\n\n`,
    `event: message\nid: evt-2\ndata: ${JSON.stringify({
      jsonrpc: '2.0',
      id: ids.initialize,
      result: mcpConformanceLegacyInitializeResult
    })}\n\n`
  ]
})

type ServerAnswer = (
  request: HttpClientRequest.HttpClientRequest
) => Effect.Effect<HttpClientResponse.HttpClientResponse, HttpClientError.HttpClientError>

const answerWith =
  (
    status: number,
    body: string | null = null,
    headers: Record<string, string> = {}
  ): ServerAnswer =>
  request =>
    Effect.succeed(HttpClientResponse.fromWeb(request, new Response(body, { status, headers })))

const accepted = answerWith(202)

/**
 * Run `testCase` against `fixture` replayed: the client's answer in the precondition listing is
 * accepted (202, no body), and its answer in the call operation is answered by `callAnswer`;
 * count the client's answers and calls.
 */
const runPinged = (
  testCase: McpConformanceCase,
  fixture: WireFixture,
  callAnswer: ServerAnswer = accepted
) =>
  Effect.gen(function* () {
    const answers = yield* Ref.make(0)
    const calls = yield* Ref.make(0)
    const replay = yield* makeReplayHttpClient([fixture])

    const client = HttpClient.make(request =>
      Effect.gen(function* () {
        const text = Predicate.isTagged(request.body, 'Uint8Array')
          ? new TextDecoder().decode(request.body.body)
          : '{}'

        const body = yield* parseBody(text).pipe(Effect.orDie)

        if (isClientResponse(body)) {
          const answered = yield* Ref.updateAndGet(answers, count => count + 1)

          // The first answer is the precondition listing's; the second the call operation's.
          return yield* (answered === 1 ? accepted : callAnswer)(request)
        }

        if (Predicate.hasProperty(body, 'method') && body.method === 'tools/call') {
          yield* Ref.update(calls, count => count + 1)
        }

        return yield* replay.client.execute(request)
      })
    )

    const exit = yield* testCase.run.pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.succeed(HttpClient.HttpClient, client),
          caseServices(mcpConformanceSyntheticTarget('legacy'))
        )
      ),
      Effect.exit
    )

    return { exit, answers: yield* Ref.get(answers), calls: yield* Ref.get(calls) }
  })

describe('a server ping during initialize (#382)', () => {
  it.effect('the calling cases forward their call once the answer was accepted', () =>
    Effect.gen(function* () {
      for (const { testCase, fixture } of legacyCalling) {
        const { exit, answers, calls } = yield* runPinged(testCase, pinging(fixture))

        expect(Exit.isSuccess(exit), `${testCase.id}: ${String(exit)}`).toBe(true)
        // Both handshakes pinged, and the client answered each.
        expect(answers, testCase.id).toBe(2)
        expect(calls, testCase.id).toBe(1)
      }
    })
  )

  const transportFailure: ServerAnswer = request =>
    Effect.fail(
      new HttpClientError.HttpClientError({
        reason: new HttpClientError.TransportError({ request, description: 'synthetic drop' })
      })
    )

  const refusals: ReadonlyArray<{
    readonly label: string
    readonly callInitialize?: WireResponse
    readonly callAnswer?: ServerAnswer
    /** The client fails on its own, before the gate is asked. */
    readonly fails?: 'HttpError' | 'TransportError'
  }> = [
    {
      label: 'the server rejects the answer to its ping (400)',
      callAnswer: answerWith(400),
      fails: 'HttpError'
    },
    {
      label: 'the server answers the ping answer 202 with a body',
      callAnswer: answerWith(202, '{}', { 'content-type': 'application/json' })
    },
    {
      label: 'the answer never reaches the server (no status)',
      callAnswer: transportFailure,
      fails: 'TransportError'
    },
    {
      label: 'the ping carries params',
      callInitialize: initializeSending({
        jsonrpc: '2.0',
        id: 'server-ping-1',
        method: 'ping',
        params: { reason: 'synthetic' }
      })
    },
    {
      label: 'the server sends roots/list instead (answered with an error)',
      callInitialize: initializeSending({
        jsonrpc: '2.0',
        id: 'server-roots-1',
        method: 'roots/list'
      })
    }
  ]

  for (const { label, callInitialize, callAnswer, fails } of refusals) {
    it.effect(`refuses with zero forwarded calls when ${label}`, () =>
      Effect.gen(function* () {
        for (const { testCase, fixture } of legacyCalling) {
          const { exit, answers, calls } = yield* runPinged(
            testCase,
            pinging(fixture, callInitialize),
            callAnswer
          )

          expect(Exit.isFailure(exit), testCase.id).toBe(true)

          if (Exit.isFailure(exit)) {
            expect(Cause.squash(exit.cause), testCase.id).toMatchObject(
              fails === undefined
                ? { message: refusedMessage('uncertain-exchange') }
                : { _tag: 'McpClientError', reason: { _tag: fails } }
            )
          }

          // The client still answered the server request of the call operation.
          expect(answers, testCase.id).toBe(2)
          expect(calls, testCase.id).toBe(0)
        }
      })
    )
  }
})

const legacyUrl = mcpConformanceSyntheticLegacyUrl

const readGate: McpCallGate = { kind: 'read-only', name: mcpConformanceSyntheticReadCall.name }

const ssePayloads = (messages: ReadonlyArray<object>) =>
  messages.map(message => `event: message\ndata: ${JSON.stringify(message)}\n\n`).join('')

/** An observed POST: its JSON-RPC body and, when answered, the status and the whole body. */
const observedPost = (
  requestBody: Schema.Json,
  answer?: { readonly status: number; readonly body: string; readonly mediaType?: string }
): McpObservedExchange => {
  const sent: McpObservedExchange = {
    method: 'POST',
    url: legacyUrl,
    requestHeaders: {},
    requestBody
  }

  if (answer === undefined) {
    return sent
  }

  const answered = { ...sent, status: answer.status, responseBody: answer.body }

  return answer.mediaType === undefined ? answered : { ...answered, mediaType: answer.mediaType }
}

const sseAnswered = (messages: ReadonlyArray<object>) => ({
  status: 200,
  body: ssePayloads(messages),
  mediaType: 'text/event-stream'
})

const serverPing = (id: string | number = 'server-ping-1'): Schema.JsonObject => ({
  jsonrpc: '2.0',
  id,
  method: 'ping'
})

const probe = observedPost(
  { jsonrpc: '2.0', id: mcpConformanceDiscoverRequestId, method: 'server/discover' },
  {
    status: 400,
    body: '{"jsonrpc":"2.0","error":{"code":-32000,"message":"Bad Request"},"id":null}',
    mediaType: 'application/json'
  }
)

/** `initialize` answered over SSE: `before` (server requests), then its response. */
const initialize = (before: ReadonlyArray<object>) =>
  observedPost(
    { jsonrpc: '2.0', id: ids.initialize, method: 'initialize', params: {} },
    sseAnswered([
      ...before,
      { jsonrpc: '2.0', id: ids.initialize, result: mcpConformanceLegacyInitializeResult }
    ])
  )

/** The client's empty-result answer to server request `id`, accepted (202, no body) by default. */
const pingAnswer = (
  id: string | number,
  answer: { readonly status: number; readonly body: string } = { status: 202, body: '' }
) => observedPost({ jsonrpc: '2.0', id, result: {} }, answer)

/** The same answer while the server has not answered it yet (no status, no body). */
const pingAnswerInFlight = (id: string | number) => observedPost({ jsonrpc: '2.0', id, result: {} })

const initialized = observedPost(
  { jsonrpc: '2.0', method: 'notifications/initialized' },
  { status: 202, body: '' }
)

/** A GET for the rest of a stream: answered 405, or 200 with an event stream carrying `body`. */
const resumingGet = (body = ''): McpObservedExchange => {
  const sent = { method: 'GET', url: legacyUrl, requestHeaders: {} }

  return body === ''
    ? { ...sent, status: 405, responseBody: '' }
    : { ...sent, status: 200, responseBody: body, mediaType: 'text/event-stream' }
}

const listing = (before: ReadonlyArray<object> = []) =>
  observedPost(
    { jsonrpc: '2.0', id: ids.list, method: 'tools/list' },
    sseAnswered([
      ...before,
      { jsonrpc: '2.0', id: ids.list, result: { tools: [...mcpConformanceSyntheticTools] } }
    ])
  )

const call = observedPost({
  jsonrpc: '2.0',
  id: ids.call,
  method: 'tools/call',
  params: { ...mcpConformanceSyntheticReadCall }
})

/** The call operation of a server that pings once during `initialize`, answered and accepted. */
const pingedOperation: ReadonlyArray<McpObservedExchange> = [
  probe,
  initialize([serverPing()]),
  pingAnswer('server-ping-1'),
  initialized,
  resumingGet(),
  listing()
]

const session1 = { id: 'session#1', visibleAscii: true }

const session2 = { id: 'session#2', visibleAscii: true }

/**
 * `pingedOperation` as the observer records a session: `initialize` answered with `session#1`, the
 * later requests sending it, and the ping's answer sending `answerSession` (none when absent).
 */
const sessionedOperation = (answerSession?: McpObservedSession) =>
  pingedOperation.map((exchange, index) => {
    if (index === 1) {
      return { ...exchange, responseSession: session1 }
    }

    if (index === 2) {
      return answerSession === undefined ? exchange : { ...exchange, requestSession: answerSession }
    }

    return index > 2
      ? { ...exchange, requestSession: session1, responseSession: session1 }
      : exchange
  })

const verdictOf = (earlier: ReadonlyArray<McpObservedExchange>) =>
  gateVerdict(readGate, call, earlier)

describe('the gate understands only an accepted answer to a plain server ping (#382)', () => {
  const forwarded: ReadonlyArray<{
    readonly label: string
    readonly earlier: ReadonlyArray<McpObservedExchange>
  }> = [
    {
      label: 'no ping at all',
      earlier: [probe, initialize([]), initialized, resumingGet(), listing()]
    },
    { label: 'a ping answered and accepted', earlier: pingedOperation },
    {
      label: 'a ping with empty params and a numeric id',
      earlier: [
        probe,
        initialize([{ ...serverPing(7), params: {} }]),
        pingAnswer(7),
        initialized,
        resumingGet(),
        listing()
      ]
    },
    {
      label: 'two pings, each answered once',
      earlier: [
        probe,
        initialize([serverPing('a'), serverPing('b')]),
        pingAnswer('b'),
        pingAnswer('a'),
        initialized,
        resumingGet(),
        listing()
      ]
    },
    {
      label: 'a ping answered in the session initialize issued',
      earlier: sessionedOperation(session1)
    },
    {
      label: 'a ping in the listing answer, answered before the call',
      earlier: [
        probe,
        initialize([]),
        initialized,
        resumingGet(),
        listing([serverPing()]),
        pingAnswer('server-ping-1')
      ]
    }
  ]

  for (const { label, earlier } of forwarded) {
    it(`forwards: ${label}`, () => {
      expect(verdictOf(earlier)).toBeUndefined()
    })
  }

  /** `pingedOperation` with the exchange at `index` replaced (or removed with no exchanges). */
  const replaced = (index: number, ...exchanges: ReadonlyArray<McpObservedExchange>) => [
    ...pingedOperation.slice(0, index),
    ...exchanges,
    ...pingedOperation.slice(index + 1)
  ]

  const otherRequests: ReadonlyArray<Schema.JsonObject> = [
    { jsonrpc: '2.0', id: 'server-roots-1', method: 'roots/list' },
    { jsonrpc: '2.0', id: 'server-sampling-1', method: 'sampling/createMessage', params: {} },
    { jsonrpc: '2.0', id: 'server-elicit-1', method: 'elicitation/create', params: {} },
    { jsonrpc: '2.0', id: 'server-ping-1', method: 'Ping' }
  ]

  const refused: ReadonlyArray<{
    readonly label: string
    readonly earlier: ReadonlyArray<McpObservedExchange>
  }> = [
    { label: 'a ping the client never answered', earlier: replaced(2) },
    {
      label: 'an answer still in flight (no status)',
      earlier: replaced(2, pingAnswerInFlight('server-ping-1'))
    },
    {
      label: 'an answer the server rejected (400)',
      earlier: replaced(2, pingAnswer('server-ping-1', { status: 400, body: '' }))
    },
    {
      label: 'an answer accepted 200 instead of 202',
      earlier: replaced(2, pingAnswer('server-ping-1', { status: 200, body: '' }))
    },
    {
      label: 'an answer accepted 202 with a body',
      earlier: replaced(2, pingAnswer('server-ping-1', { status: 202, body: '{}' }))
    },
    {
      label: 'an answer with a non-empty result',
      earlier: replaced(
        2,
        observedPost(
          { result: { ok: true }, jsonrpc: '2.0', id: 'server-ping-1' },
          {
            status: 202,
            body: ''
          }
        )
      )
    },
    {
      label: 'an error answer',
      earlier: replaced(
        2,
        observedPost(
          { jsonrpc: '2.0', id: 'server-ping-1', error: { code: -32_601, message: 'x' } },
          { status: 202, body: '' }
        )
      )
    },
    {
      label: 'an answer with an extra member',
      earlier: replaced(
        2,
        observedPost(
          { result: {}, jsonrpc: '2.0', id: 'server-ping-1', extra: 1 },
          {
            status: 202,
            body: ''
          }
        )
      )
    },
    { label: 'an answer to another id', earlier: replaced(2, pingAnswer('server-ping-2')) },
    { label: 'an answer in another session', earlier: sessionedOperation(session2) },
    { label: 'an answer without the issued session', earlier: sessionedOperation() },
    {
      label: 'the ping answered twice',
      earlier: replaced(2, pingAnswer('server-ping-1'), pingAnswer('server-ping-1'))
    },
    {
      label: 'two pings with one id, answered once',
      earlier: replaced(1, initialize([serverPing(), serverPing()]))
    },
    {
      label: 'an answer sent before the ping',
      earlier: [
        probe,
        pingAnswer('server-ping-1'),
        initialize([serverPing()]),
        initialized,
        resumingGet(),
        listing()
      ]
    },
    {
      label: 'an answer with no ping at all',
      earlier: [probe, initialize([]), pingAnswer('x'), initialized, resumingGet(), listing()]
    },
    {
      label: 'a ping with params',
      earlier: replaced(1, initialize([{ ...serverPing(), params: { reason: 'synthetic' } }]))
    },
    {
      label: 'a ping with _meta params',
      earlier: replaced(1, initialize([{ ...serverPing(), params: { _meta: {} } }]))
    },
    {
      label: 'a ping with null params',
      earlier: replaced(1, initialize([{ ...serverPing(), params: null }]))
    },
    {
      label: 'a ping with an extra member',
      earlier: replaced(1, initialize([{ ...serverPing(), result: {} }]))
    },
    {
      label: 'a ping without jsonrpc',
      earlier: replaced(1, initialize([{ id: 'server-ping-1', method: 'ping' }]))
    },
    {
      label: 'a ping on a GET',
      earlier: replaced(4, resumingGet(ssePayloads([serverPing()])))
    },
    ...otherRequests.map(request => ({
      label: `a ${String(request['method'])} request answered with an accepted empty result`,
      earlier: replaced(1, initialize([request]))
    }))
  ]

  for (const { label, earlier } of refused) {
    it(`refuses (uncertain-exchange): ${label}`, () => {
      expect(verdictOf(earlier)).toBe('uncertain-exchange')
    })
  }
})

describe('the gate itself, asked of what this client never sends', () => {
  const plain = [probe, initialize([]), initialized]

  it('refuses a second call, and a listing that still has a cursor', () => {
    expect(verdictOf([...plain, listing(), call])).toBe('unexpected-call')

    const unfinished = observedPost(
      { jsonrpc: '2.0', id: ids.list, method: 'tools/list' },
      sseAnswered([
        {
          jsonrpc: '2.0',
          id: ids.list,
          result: { tools: [...mcpConformanceSyntheticTools], nextCursor: 'cursor-1' }
        }
      ])
    )

    expect(verdictOf([...plain, unfinished])).toBe('incomplete-listing')
  })

  it('takes a stream that is still open for what arrived of it', () => {
    const open = (exchange: McpObservedExchange): McpObservedExchange => ({
      ...exchange,
      responseOpen: true
    })

    expect(verdictOf([...plain, open(listing())])).toBeUndefined()

    const { responseBody: _nothingYet, ...waiting } = listing()

    expect(verdictOf([...plain, open(waiting)])).toBe('uncertain-exchange')
  })
})

const utf8 = (text: string) => new TextEncoder().encode(text)

const withBytes = (text: string, ...trailing: ReadonlyArray<number>) =>
  new Uint8Array([...utf8(text), ...trailing])

const safeListing = JSON.stringify({
  jsonrpc: '2.0',
  id: ids.list,
  result: page([...mcpConformanceSyntheticTools])
})

const byteAnswer = (bytes: Uint8Array): WireResponse => ({
  status: 200,
  headers: { 'content-type': 'text/event-stream' },
  chunks: [{ base64: Buffer.from(bytes).toString('base64') }]
})

/** The payloads a reader gets that is handed the bytes one by one, as a slow network does. */
const payloadsByteByByte = (bytes: Uint8Array) => {
  const payloads: Array<string> = []
  const decoder = new TextDecoder()

  const parser = Sse.makeParser(event => {
    if (Predicate.isTagged(event, 'Event') && event.data !== '') payloads.push(event.data)
  })

  for (const byte of bytes) parser.feed(decoder.decode(Uint8Array.of(byte), { stream: true }))

  return payloads
}

describe('SSE bytes are read as the client reads them, however they were cut', () => {
  const samples: ReadonlyArray<{
    readonly label: string
    readonly bytes: Uint8Array
    readonly messages: ReadonlyArray<string>
    readonly all?: ReadonlyArray<string>
  }> = [
    {
      label: 'a bare CR ends a line, before an incomplete sequence too',
      bytes: withBytes('data: X\n\ndata: Y\n\r', 0xc2),
      messages: ['X', 'Y']
    },
    {
      label: 'the first-chunk marker',
      bytes: withBytes(`${firstChunkMarker}data: X\n\n`),
      messages: []
    },
    { label: 'a real BOM', bytes: withBytes('\uFEFFdata: X\n\n'), messages: ['X'] },
    {
      label: 'a terminal bare CR',
      bytes: withBytes('data: X\n\ndata: Y\r\r'),
      messages: ['X', 'Y']
    },
    {
      label: 'an unterminated final event',
      bytes: withBytes('data: X\n\ndata: Y'),
      messages: ['X']
    },
    {
      label: 'priming and other event types',
      bytes: withBytes('id: 1\ndata: \n\nevent: ping\ndata: p\n\nevent: message\ndata: X\n\n'),
      messages: ['X'],
      all: ['p', 'X']
    }
  ]

  for (const { label, bytes, messages, all = messages } of samples) {
    it(label, () => {
      const text = new TextDecoder().decode(bytes)

      expect(sseMessagePayloads(text)).toEqual(messages)
      expect(sseAllPayloads(text)).toEqual(all)
      expect(payloadsByteByByte(bytes)).toEqual(all)
    })
  }

  /** The response twice in what arrives at once, the second ended by a bare CR. */
  const twice = byteAnswer(withBytes(`data: ${safeListing}\n\ndata: ${safeListing}\n\r`, 0xc2))

  it.effect('refuses the call when the listing arrives twice', () =>
    Effect.gen(function* () {
      const { error, methods } = yield* refusedAgainst(
        mcpUnknownToolCase,
        withResponse(
          mcpUnknownToolModernFixture,
          lastIndexOf(mcpUnknownToolModernFixture, 'tools/list'),
          twice
        )
      )

      expect(error.message).toBe(refusedMessage('uncertain-exchange'))
      expect(methods).not.toContain('tools/call')
    })
  )

  const heldResponseOnce =
    'expected the event stream answering POST tools/list to hold its response once'

  it.effect('response-encoding fails a response that arrives twice', () =>
    Effect.gen(function* () {
      const { error } = yield* refusedAgainst(
        mcpResponseEncodingCase,
        withResponse(
          mcpResponseEncodingModernFixture,
          lastIndexOf(mcpResponseEncodingModernFixture, 'tools/list'),
          twice
        )
      )

      expect(error.message).toBe(heldResponseOnce)
    })
  )

  it.effect('response-encoding sees no response where the stream ends inside its event', () =>
    Effect.gen(function* () {
      const { error } = yield* refusedAgainst(
        mcpResponseEncodingCase,
        withResponse(
          mcpResponseEncodingModernFixture,
          lastIndexOf(mcpResponseEncodingModernFixture, 'tools/list'),
          byteAnswer(withBytes(`data: ${safeListing}\n`, 0xe2))
        )
      )

      expect(error.message).toBe(heldResponseOnce)
    })
  )
})

describe('answers read as the client reads them', () => {
  it.effect(
    'a discover result with ttlMs: 1e400 stays modern (the client does without ttlMs)',
    () =>
      passAgainst(
        mcpNegotiationEraCase,
        withResponse(
          mcpNegotiationEraModernFixture,
          0,
          jsonAnswer(
            JSON.stringify({
              jsonrpc: '2.0',
              id: mcpConformanceDiscoverRequestId,
              result: mcpConformanceModernDiscoverResult
            }).replace('"ttlMs":0', '"ttlMs":1e400')
          )
        )
      )
  )

  it.effect('a discover result with resultType: 42 stays modern (the client ignores it)', () =>
    passAgainst(
      mcpNegotiationEraCase,
      withResponse(
        mcpNegotiationEraModernFixture,
        0,
        jsonAnswer(
          JSON.stringify({
            jsonrpc: '2.0',
            id: mcpConformanceDiscoverRequestId,
            result: { ...mcpConformanceModernDiscoverResult, resultType: 42 }
          })
        )
      )
    )
  )

  it.effect('what follows the response is not read, so it need not be JSON', () =>
    passAgainst(
      mcpResponseEncodingCase,
      withStreams(mcpResponseEncodingLegacyFixture, chunks => [...chunks, 'data: not json\r\r'])
    )
  )
})
