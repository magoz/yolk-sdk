import {
  Cause,
  Channel,
  Data,
  Effect,
  Exit,
  Match,
  Predicate,
  Pull,
  Queue,
  Ref,
  Result,
  Scope,
  Stream,
  type Layer
} from 'effect'
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  type HttpClientError,
  type HttpClientResponse
} from 'effect/http'
import * as Schema from 'effect/Schema'
import type * as SchemaIssue from 'effect/SchemaIssue'
import {
  AgentEvent,
  AgentMessage,
  AgentReasoningEffort,
  AgentWebSocketClientMessage,
  AgentWebSocketServerMessage,
  HitlResponse,
  InputResponseInput,
  InteractionResponseInput,
  QuestionResponseInput,
  ToolApprovalResponseInput,
  UserInput,
  isTerminalAgentEvent
} from '@yolk-sdk/agent/protocol'
import type {
  AgentEvent as AgentEventType,
  AgentWebSocketServerMessage as AgentWebSocketServerMessageType,
  InputResponse,
  InteractionResponse,
  NoteMessage,
  QuestionResponse,
  ToolApprovalResponse,
  UserMessage
} from '@yolk-sdk/agent/protocol'
import type { AgentTranscript } from './state.ts'

export class AgentTransportError extends Schema.TaggedError<AgentTransportError>()(
  'AgentTransportError',
  {
    message: Schema.String,
    cause: Schema.Unknown
  }
) {}

export type StreamAgentEventsRequest = {
  readonly endpoint?: string
  readonly sessionId: string
  readonly messages: AgentTranscript
  readonly hitlResponses?: ReadonlyArray<HitlResponse>
  readonly model?: string
  readonly reasoningEffort?: AgentReasoningEffort
  readonly signal?: AbortSignal
  readonly httpClientLayer?: Layer.Layer<HttpClient.HttpClient>
  readonly onResponse?: (response: AgentHttpResponseInfo) => void
}

export type StreamAgentRunEventsRequest = {
  readonly endpoint: string
  readonly startIndex?: number
  readonly signal?: AbortSignal
  readonly httpClientLayer?: Layer.Layer<HttpClient.HttpClient>
  readonly onResponse?: (response: AgentHttpResponseInfo) => void
}

export type StreamAgentRunHitlResponseEventsRequest = {
  readonly endpoint: string
  readonly hitlResponses: ReadonlyArray<HitlResponse>
  /**
   * The pause the answer is for: the `eventId` of the `AgentAwaitingInput` that asked
   * (`hitlPauseFor`). Sent as the `pause` query parameter of the POST only; continuation reads
   * use `endpoint` (plus `startIndex`). With it, the POST URL is rewritten like those reads:
   * write `endpoint` absolute, `//host/path` or `/path` (a path-relative one resolves against the
   * root), and expect its query re-serialized (`%20` becomes `+`).
   */
  readonly pause?: string
  readonly signal?: AbortSignal
  readonly httpClientLayer?: Layer.Layer<HttpClient.HttpClient>
  readonly onResponse?: (response: AgentHttpResponseInfo) => void
}

export type StreamAgentEventHandler = (event: AgentEventType, count: number) => void

export type AgentRunIdleReconnectOptions = {
  readonly idleTimeoutMs: number
  readonly maxAttempts?: number
}

export type AgentRunContinuationOptions = {
  readonly continuationLimit?: number
  readonly idleReconnect?: AgentRunIdleReconnectOptions
  readonly onEvent?: StreamAgentEventHandler
}

export type StreamAgentEventsUntilTerminalRequest = StreamAgentEventsRequest &
  AgentRunContinuationOptions & {
    readonly runEndpoint?: (runId: string) => string
    readonly onRunId?: (runId: string) => void
  }

export type StreamAgentRunEventsUntilTerminalRequest = StreamAgentRunEventsRequest &
  AgentRunContinuationOptions

export type StreamAgentRunHitlResponseEventsUntilTerminalRequest =
  StreamAgentRunHitlResponseEventsRequest & AgentRunContinuationOptions

export type CancelAgentRunRequest = {
  readonly endpoint: string
  readonly httpClientLayer?: Layer.Layer<HttpClient.HttpClient>
}

export type SubmitToolApprovalResponseRequest = StreamAgentEventsRequest & {
  readonly response: ToolApprovalResponse
}

export type SubmitQuestionResponseRequest = StreamAgentEventsRequest & {
  readonly response: QuestionResponse
}

export type SubmitInputResponseRequest = StreamAgentEventsRequest & {
  readonly response: InputResponse
}

export type SubmitInteractionResponseRequest = StreamAgentEventsRequest & {
  readonly response: InteractionResponse
}

export type AgentHttpResponseInfo = {
  readonly status: number
  readonly headers: Readonly<Record<string, string | undefined>>
}

export type StreamCloudflareAgentEventsRequest = {
  readonly webSocketUrl: string
  readonly messages: AgentTranscript
  readonly hitlResponses?: ReadonlyArray<HitlResponse>
  readonly model?: string
  readonly reasoningEffort?: AgentReasoningEffort
  readonly signal?: AbortSignal
}

const defaultEndpoint = '/api/agent'

const defaultRunContinuationLimit = 120

const defaultIdleReconnectMaxAttempts = 12

const relativeEndpointBase = 'http://yolk.local'

const headerValue = (headers: Readonly<Record<string, string | undefined>>, name: string) => {
  const direct = headers[name]

  if (direct !== undefined) {
    return direct
  }

  const normalizedName = name.toLowerCase()

  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === normalizedName) {
      return value
    }
  }

  return undefined
}

const nonEmptyHeaderValue = (
  headers: Readonly<Record<string, string | undefined>>,
  name: string
) => {
  const value = headerValue(headers, name)?.trim()

  return value === undefined || value.length === 0 ? undefined : value
}

const safeIntegerPattern = /^-?(0|[1-9]\d*)$/

const parseSafeInteger = (raw: string) => {
  const value = raw.trim()

  if (!safeIntegerPattern.test(value)) {
    return undefined
  }

  const parsed = Number.parseInt(value, 10)

  return Number.isSafeInteger(parsed) ? parsed : undefined
}

export const agentRunIdFromHeaders = (headers: Readonly<Record<string, string | undefined>>) =>
  nonEmptyHeaderValue(headers, 'x-workflow-run-id')

export const agentRunStreamTailIndexFromHeaders = (
  headers: Readonly<Record<string, string | undefined>>
) => {
  const raw = nonEmptyHeaderValue(headers, 'x-workflow-stream-tail-index')

  if (raw === undefined) return undefined

  const parsed = parseSafeInteger(raw)

  return parsed !== undefined && parsed >= -1 ? parsed : undefined
}

export const agentRunStreamStartIndexFromHeaders = (
  headers: Readonly<Record<string, string | undefined>>
) => {
  const tailIndex = agentRunStreamTailIndexFromHeaders(headers)

  return tailIndex === undefined ? undefined : tailIndex + 1
}

export const agentRunEndpointWithStartIndex = (endpoint: string, startIndex?: number) => {
  if (startIndex === undefined) return endpoint

  validateAgentRunStartIndex(startIndex)

  const parsed = parseEndpointOrThrow(endpoint)
  parsed.url.searchParams.set('startIndex', String(startIndex))

  return serializeEndpoint(parsed)
}

/**
 * How an endpoint was written, kept when the client adds a query parameter (`startIndex`,
 * `pause`) or a run id: absolute (`https://host/path`), network-path (`//host/path`, the page's
 * scheme), path-absolute (`/path`), or path-relative (`path`, resolved against the root: `../x`
 * becomes `x`).
 */
type EndpointForm = 'absolute' | 'network-path' | 'path-absolute' | 'path-relative'

type ParsedEndpoint = {
  readonly url: URL
  readonly form: EndpointForm
}

const absoluteUrlPattern = /^[A-Za-z][A-Za-z\d+.-]*:/

const invalidAgentRunEndpointError = (endpoint: string) =>
  new AgentTransportError({
    message: 'Invalid agent run endpoint',
    cause: endpoint
  })

const endpointForm = (endpoint: string): EndpointForm =>
  absoluteUrlPattern.test(endpoint)
    ? 'absolute'
    : endpoint.startsWith('//')
      ? 'network-path'
      : endpoint.startsWith('/')
        ? 'path-absolute'
        : 'path-relative'

const parseEndpoint = (endpoint: string): ParsedEndpoint | undefined =>
  Result.try(() => ({
    url: new URL(endpoint, relativeEndpointBase),
    form: endpointForm(endpoint)
  })).pipe(
    Result.match({
      onFailure: () => undefined,
      onSuccess: parsed => parsed
    })
  )

const parseEndpointOrThrow = (endpoint: string) => {
  const parsed = parseEndpoint(endpoint)

  if (parsed !== undefined) {
    return parsed
  }

  throw invalidAgentRunEndpointError(endpoint)
}

const parseEndpointEffect = (endpoint: string) => {
  const parsed = parseEndpoint(endpoint)

  return parsed === undefined
    ? Effect.fail(invalidAgentRunEndpointError(endpoint))
    : Effect.succeed(parsed)
}

const serializeEndpoint = (endpoint: ParsedEndpoint) => {
  const path = `${endpoint.url.pathname}${endpoint.url.search}${endpoint.url.hash}`

  return Match.value(endpoint.form).pipe(
    Match.when('absolute', () => endpoint.url.toString()),
    Match.when('network-path', () => `//${endpoint.url.host}${path}`),
    Match.when('path-absolute', () => path),
    Match.when('path-relative', () => path.slice(1)),
    Match.exhaustive
  )
}

const appendEncodedPathSegment = (endpoint: string, segment: string) => {
  const parsed = parseEndpointOrThrow(endpoint)

  const basePath = parsed.url.pathname.endsWith('/')
    ? parsed.url.pathname.slice(0, -1)
    : parsed.url.pathname

  parsed.url.pathname = `${basePath}/${encodeURIComponent(segment)}`

  return serializeEndpoint(parsed)
}

const defaultAgentRunEndpoint = (endpoint: string | undefined, runId: string) =>
  appendEncodedPathSegment(endpoint ?? defaultEndpoint, runId)

const invalidAgentRunContinuationLimitError = (limit: number | undefined) =>
  new AgentTransportError({
    message: 'Invalid agent run continuation limit',
    cause: limit
  })

const agentRunContinuationLimitEffect = (limit: number | undefined) => {
  if (limit === undefined) return Effect.succeed(defaultRunContinuationLimit)

  return Number.isSafeInteger(limit) && limit >= 0
    ? Effect.succeed(limit)
    : Effect.fail(invalidAgentRunContinuationLimitError(limit))
}

const invalidIdleReconnectMaxAttemptsError = (limit: number | undefined) =>
  new AgentTransportError({
    message: 'Invalid agent run idle reconnect max attempts',
    cause: limit
  })

const idleReconnectMaxAttemptsEffect = (limit: number | undefined) => {
  if (limit === undefined) return Effect.succeed(defaultIdleReconnectMaxAttempts)

  return Number.isSafeInteger(limit) && limit >= 0
    ? Effect.succeed(limit)
    : Effect.fail(invalidIdleReconnectMaxAttemptsError(limit))
}

const validateAgentRunIdleReconnectEffect = (options: AgentRunIdleReconnectOptions | undefined) => {
  if (options === undefined) return Effect.void

  if (!Number.isSafeInteger(options.idleTimeoutMs) || options.idleTimeoutMs <= 0) {
    return Effect.fail(
      new AgentTransportError({
        message: 'Invalid agent run idle reconnect timeout',
        cause: options.idleTimeoutMs
      })
    )
  }

  return idleReconnectMaxAttemptsEffect(options.maxAttempts).pipe(Effect.asVoid)
}

const validateAgentRunStartIndex = (startIndex: number | undefined) => {
  if (startIndex === undefined || (Number.isSafeInteger(startIndex) && startIndex >= 0)) {
    return
  }

  throw invalidAgentRunStartIndexError(startIndex)
}

const invalidAgentRunStartIndexError = (startIndex: number | undefined) =>
  new AgentTransportError({
    message: 'Invalid agent run stream start index',
    cause: startIndex
  })

const validateAgentRunStartIndexEffect = (startIndex: number | undefined) =>
  startIndex === undefined || (Number.isSafeInteger(startIndex) && startIndex >= 0)
    ? Effect.void
    : Effect.fail(invalidAgentRunStartIndexError(startIndex))

const agentRunEndpointWithStartIndexEffect = (endpoint: string, startIndex: number | undefined) =>
  Effect.gen(function* () {
    if (startIndex === undefined) return endpoint

    yield* validateAgentRunStartIndexEffect(startIndex)

    const parsed = yield* parseEndpointEffect(endpoint)
    parsed.url.searchParams.set('startIndex', String(startIndex))

    return serializeEndpoint(parsed)
  })

const nextAgentRunStartIndex = (startIndex: number | undefined, count: number) =>
  (startIndex ?? 0) + count

const unknownToMessage = (error: Schema.SchemaError) =>
  error instanceof Error ? error.message : String(error)

const toTransportError = (message: string, cause: unknown) =>
  new AgentTransportError({
    message,
    cause
  })

const toHttpClientTransportError = (message: string) => (error: HttpClientError.HttpClientError) =>
  toTransportError(`${message}: ${error.message}`, error)

const AgentHttpEventsRequest = Schema.Struct({
  sessionId: Schema.String,
  messages: Schema.Array(AgentMessage),
  hitlResponses: Schema.optional(Schema.Array(HitlResponse)),
  model: Schema.optional(Schema.String),
  reasoningEffort: Schema.optional(AgentReasoningEffort)
})

const AgentHttpHitlResponseRequest = Schema.Struct({ hitlResponses: Schema.Array(HitlResponse) })

const toRequestError = (message: string) => (error: Schema.SchemaError) =>
  toTransportError(`${message}: ${error.message}`, error)

/**
 * Builds a request value: `makeEffect` turns plain messages, such as a structured clone, into the
 * protocol's own and fails on invalid ones, where `make` would throw.
 */
const makeRequest = <Request, Input>(
  schema: {
    readonly makeEffect: (input: Input) => Effect.Effect<Request, SchemaIssue.Issue>
  },
  input: Input,
  message: string
) =>
  schema.makeEffect(input).pipe(
    Effect.mapError(issue => new Schema.SchemaError(issue)),
    Effect.mapError(toRequestError(message))
  )

/** A request as JSON, encoded through its Schema: saved names can differ from code (ADR 0026). */
const encodeRequest = <Request>(
  schema: Schema.Codec<Request, unknown>,
  request: Request,
  message: string
) =>
  Schema.encodeEffect(Schema.fromJsonString(schema))(request).pipe(
    Effect.mapError(toRequestError(message))
  )

const eventsRequestFailure = 'Could not serialize agent request'

const encodeEventsRequest = (request: Schema.Schema.Type<typeof AgentHttpEventsRequest>) =>
  makeRequest(AgentHttpEventsRequest, request, eventsRequestFailure).pipe(
    Effect.flatMap(made => encodeRequest(AgentHttpEventsRequest, made, eventsRequestFailure))
  )

const runHitlResponseFailure = 'Could not serialize agent run HITL response'

const encodeRunHitlResponseRequest = (
  request: Schema.Schema.Type<typeof AgentHttpHitlResponseRequest>
) =>
  makeRequest(AgentHttpHitlResponseRequest, request, runHitlResponseFailure).pipe(
    Effect.flatMap(made =>
      encodeRequest(AgentHttpHitlResponseRequest, made, runHitlResponseFailure)
    )
  )

const decodeJsonString = (raw: string, message: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))(raw).pipe(
    Effect.mapError(
      error =>
        new AgentTransportError({
          message: `${message}: ${unknownToMessage(error)}`,
          cause: error
        })
    )
  )

const parseAgentEventLine = (line: string) =>
  Effect.gen(function* () {
    const parsed = yield* decodeJsonString(line, 'Invalid NDJSON line')

    return yield* Schema.decodeUnknownEffect(AgentEvent)(parsed).pipe(
      Effect.mapError(
        error =>
          new AgentTransportError({
            message: `Invalid agent event: ${unknownToMessage(error)}`,
            cause: error
          })
      )
    )
  })

const parseWebSocketServerMessage = (
  raw: string
): Effect.Effect<AgentWebSocketServerMessageType, AgentTransportError> =>
  Effect.gen(function* () {
    const parsed = yield* decodeJsonString(raw, 'Invalid WebSocket message')

    return yield* Schema.decodeUnknownEffect(AgentWebSocketServerMessage)(parsed).pipe(
      Effect.mapError(
        error =>
          new AgentTransportError({
            message: `Invalid agent WebSocket message: ${unknownToMessage(error)}`,
            cause: error
          })
      )
    )
  })

const isUserInputOrNote = (message: AgentMessage): message is UserMessage | NoteMessage =>
  (Predicate.isTagged(message, 'User') && message.instruction === undefined) ||
  Predicate.isTagged(message, 'Note')

/**
 * The user input to send: the transcript's latest user input (never a host instruction). This
 * transport only appends user input, so a transcript whose latest user input or note is a note
 * (regenerating an answer to a note) has nothing to send: sending the older user message would
 * repeat it as new owner input.
 */
const lastUserMessage = (
  messages: AgentTranscript
): Effect.Effect<UserMessage, AgentTransportError> => {
  const latest = messages.slice().reverse().find(isUserInputOrNote)

  if (latest === undefined) {
    return Effect.fail(
      new AgentTransportError({
        message: 'Cloudflare WebSocket transport requires a user message',
        cause: messages
      })
    )
  }

  if (Predicate.isTagged(latest, 'Note')) {
    return Effect.fail(
      new AgentTransportError({
        message:
          'Cloudflare WebSocket transport cannot send a transcript whose latest user input or note is a note',
        cause: messages
      })
    )
  }

  return Effect.succeed(latest)
}

const makeClientInputJson = (
  request: StreamCloudflareAgentEventsRequest,
  expectedRevision: number
): Effect.Effect<string, AgentTransportError> =>
  Effect.gen(function* () {
    const hitlResponse = request.hitlResponses?.[0]

    if (request.hitlResponses !== undefined && request.hitlResponses.length > 1) {
      return yield* Effect.fail(
        new AgentTransportError({
          message: 'Cloudflare WebSocket transport supports one HITL response at a time',
          cause: request.hitlResponses
        })
      )
    }

    const options = {
      expectedRevision,
      model: request.model,
      reasoningEffort: request.reasoningEffort
    }

    if (hitlResponse === undefined) {
      const failure = 'Could not serialize WebSocket user input'
      const message = yield* lastUserMessage(request.messages)
      const input = yield* makeRequest(UserInput, { message, ...options }, failure)

      return yield* encodeRequest(UserInput, input, failure)
    }

    const failure = 'Could not serialize WebSocket HITL response'

    const checked = yield* makeRequest(HitlResponse, hitlResponse, failure)

    const input: AgentWebSocketClientMessage = yield* Match.value(checked).pipe(
      Match.tag('ToolApprovalResponse', response =>
        makeRequest(ToolApprovalResponseInput, { response, ...options }, failure)
      ),
      Match.tag('QuestionResponse', response =>
        makeRequest(QuestionResponseInput, { response, ...options }, failure)
      ),
      Match.tag('InputResponse', response =>
        makeRequest(InputResponseInput, { response, ...options }, failure)
      ),
      Match.tag('InteractionResponse', response =>
        makeRequest(InteractionResponseInput, { response, ...options }, failure)
      ),
      Match.exhaustive
    )

    return yield* encodeRequest(AgentWebSocketClientMessage, input, failure)
  })

const responseErrorMessage = (response: HttpClientResponse.HttpClientResponse) =>
  response.text.pipe(
    Effect.mapError(toHttpClientTransportError('Could not read agent error body')),
    Effect.map(text => (text.length > 0 ? text : `Request failed with ${response.status}`))
  )

const makeHttpRequest = (request: StreamAgentEventsRequest) =>
  encodeEventsRequest({
    sessionId: request.sessionId,
    messages: request.messages,
    hitlResponses: request.hitlResponses,
    model: request.model,
    reasoningEffort: request.reasoningEffort
  }).pipe(
    Effect.map(body =>
      HttpClientRequest.post(request.endpoint ?? defaultEndpoint).pipe(
        HttpClientRequest.setHeaders({
          accept: 'application/x-ndjson',
          'content-type': 'application/json'
        }),
        HttpClientRequest.bodyText(body, 'application/json')
      )
    )
  )

const invalidAgentRunHitlPauseError = (pause: string) =>
  new AgentTransportError({
    message: 'Invalid agent run HITL pause',
    cause: pause
  })

/** The HITL POST URL: `endpoint`, naming the answer's pause (`?pause=`) when one is given. */
const agentRunHitlResponseEndpointEffect = (endpoint: string, pause: string | undefined) =>
  Effect.gen(function* () {
    if (pause === undefined) return endpoint

    if (pause.trim().length === 0) return yield* Effect.fail(invalidAgentRunHitlPauseError(pause))

    const parsed = yield* parseEndpointEffect(endpoint)
    parsed.url.searchParams.set('pause', pause)

    return serializeEndpoint(parsed)
  })

const makeHttpRunHitlResponseRequest = (request: StreamAgentRunHitlResponseEventsRequest) =>
  Effect.all([
    agentRunHitlResponseEndpointEffect(request.endpoint, request.pause),
    encodeRunHitlResponseRequest({ hitlResponses: request.hitlResponses })
  ]).pipe(
    Effect.map(([endpoint, body]) =>
      HttpClientRequest.post(endpoint).pipe(
        HttpClientRequest.setHeaders({
          accept: 'application/x-ndjson',
          'content-type': 'application/json'
        }),
        HttpClientRequest.bodyText(body, 'application/json')
      )
    )
  )

const requestAgentResponse = (request: StreamAgentEventsRequest) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const httpRequest = yield* makeHttpRequest(request)

    const response = yield* client
      .execute(httpRequest)
      .pipe(Effect.mapError(toHttpClientTransportError('Agent request failed')))

    if (response.status >= 200 && response.status < 300) {
      yield* Effect.sync(() =>
        request.onResponse?.({ status: response.status, headers: response.headers })
      )

      return response
    }

    const message = yield* responseErrorMessage(response)

    return yield* Effect.fail(
      new AgentTransportError({
        message: `Agent request failed (${response.status}): ${message}`,
        cause: response.status
      })
    )
  })

const requestAgentRunResponse = (request: StreamAgentRunEventsRequest) =>
  Effect.gen(function* () {
    const endpoint = yield* agentRunEndpointWithStartIndexEffect(
      request.endpoint,
      request.startIndex
    )

    const client = yield* HttpClient.HttpClient

    const response = yield* client
      .execute(
        HttpClientRequest.get(endpoint).pipe(
          HttpClientRequest.setHeaders({ accept: 'application/x-ndjson' })
        )
      )
      .pipe(Effect.mapError(toHttpClientTransportError('Agent run request failed')))

    if (response.status >= 200 && response.status < 300) {
      yield* Effect.sync(() =>
        request.onResponse?.({ status: response.status, headers: response.headers })
      )

      return response
    }

    const message = yield* responseErrorMessage(response)

    return yield* Effect.fail(
      new AgentTransportError({
        message: `Agent run request failed (${response.status}): ${message}`,
        cause: response.status
      })
    )
  })

const requestAgentRunHitlResponse = (request: StreamAgentRunHitlResponseEventsRequest) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const httpRequest = yield* makeHttpRunHitlResponseRequest(request)

    const response = yield* client
      .execute(httpRequest)
      .pipe(Effect.mapError(toHttpClientTransportError('Agent run HITL request failed')))

    if (response.status >= 200 && response.status < 300) {
      yield* Effect.sync(() =>
        request.onResponse?.({ status: response.status, headers: response.headers })
      )

      return response
    }

    const message = yield* responseErrorMessage(response)

    return yield* Effect.fail(
      new AgentTransportError({
        message: `Agent run HITL request failed (${response.status}): ${message}`,
        cause: response.status
      })
    )
  })

export const cancelAgentRun = (request: CancelAgentRunRequest) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient

    const response = yield* client
      .execute(HttpClientRequest.delete(request.endpoint))
      .pipe(Effect.mapError(toHttpClientTransportError('Agent run cancel failed')))

    if (response.status >= 200 && response.status < 300) {
      return
    }

    const message = yield* responseErrorMessage(response)

    return yield* Effect.fail(
      new AgentTransportError({
        message: `Agent run cancel failed (${response.status}): ${message}`,
        cause: response.status
      })
    )
  }).pipe(Effect.provide(request.httpClientLayer ?? FetchHttpClient.layer))

const responseToLineStream = (response: HttpClientResponse.HttpClientResponse) =>
  response.stream.pipe(
    Stream.mapError(toHttpClientTransportError('Could not read agent response body')),
    Stream.decodeText,
    Stream.splitLines,
    Stream.map(line => line.trim())
  )

/**
 * What an NDJSON agent response body carries. Besides events a server may send blank lines at any
 * time: a leading one commits the response headers before the first event (Next.js sends a streamed
 * response's headers only with its first body chunk), and periodic ones keep a quiet run's
 * connection alive. A blank line is no event, but it proves the connection is alive, so the idle
 * reconnect waits for silence rather than for the next event.
 */
type AgentStreamSignal =
  | { readonly _tag: 'Event'; readonly event: AgentEventType }
  | { readonly _tag: 'Heartbeat' }

const AgentStreamSignal = Data.taggedEnum<AgentStreamSignal>()

const closeScope = (scope: Scope.Closeable) => Scope.close(scope, Exit.succeed(undefined))

// Protocol-terminal events finish the consumer stream, but HTTP bodies must still
// drain to EOF so server runtimes do not observe client-side response aborts.
const responseToSignalStream = (response: HttpClientResponse.HttpClientResponse) =>
  Stream.callback<AgentStreamSignal, AgentTransportError>(queue =>
    Effect.gen(function* () {
      const callbackScope = yield* Scope.Scope
      // Own the response stream in a scope that can outlive the consumer after a
      // terminal event; before terminal, consumer cancellation closes it.
      const responseScope = yield* Scope.make()
      const responseScopeClosed = yield* Ref.make(false)
      const terminalReached = yield* Ref.make(false)

      const pull = yield* Channel.toPullScoped(
        Stream.toChannel(responseToLineStream(response)),
        responseScope
      )

      const closeResponseScope = Effect.gen(function* () {
        const closed = yield* Ref.get(responseScopeClosed)

        if (!closed) {
          yield* Ref.set(responseScopeClosed, true)
          yield* closeScope(responseScope)
        }
      })

      const endQueue = Queue.end(queue).pipe(Effect.asVoid)

      const failQueue = (cause: Cause.Cause<AgentTransportError>) =>
        Queue.failCause(queue, cause).pipe(Effect.andThen(closeResponseScope), Effect.asVoid)

      const drainResponse = (): Effect.Effect<void, AgentTransportError> =>
        Pull.matchEffect(pull, {
          onSuccess: () => drainResponse(),
          onFailure: cause => Effect.failCause(cause),
          onDone: () => Effect.void
        })

      const startTerminalDrain = Effect.gen(function* () {
        yield* Ref.set(terminalReached, true)
        yield* endQueue
        yield* drainResponse().pipe(
          Effect.catch(() => Effect.void),
          Effect.ensuring(closeResponseScope),
          Effect.forkDetach({ startImmediately: true }),
          Effect.asVoid
        )
      })

      const emitLines = (lines: ReadonlyArray<string>): Effect.Effect<void, AgentTransportError> =>
        Effect.gen(function* () {
          for (const line of lines) {
            if (line.length === 0) {
              yield* Queue.offer(queue, AgentStreamSignal.Heartbeat())

              continue
            }

            const event = yield* parseAgentEventLine(line)

            yield* Queue.offer(queue, AgentStreamSignal.Event({ event }))

            if (isTerminalAgentEvent(event)) {
              yield* startTerminalDrain

              return
            }
          }

          yield* run()
        })

      const run = (): Effect.Effect<void, AgentTransportError> =>
        Pull.matchEffect(pull, {
          onSuccess: emitLines,
          onFailure: failQueue,
          onDone: () => endQueue.pipe(Effect.andThen(closeResponseScope))
        })

      yield* Scope.addFinalizer(
        callbackScope,
        Effect.gen(function* () {
          const terminal = yield* Ref.get(terminalReached)

          if (!terminal) {
            yield* closeResponseScope
          }
        })
      )

      yield* run()
    }).pipe(
      // Callback producers must settle their queue on defects too, without turning
      // programmer failures into recoverable AgentTransportErrors.
      Effect.onExit(exit =>
        Exit.isFailure(exit) ? Queue.failCause(queue, exit.cause).pipe(Effect.asVoid) : Effect.void
      )
    )
  )

const abortSignalError = (signal: AbortSignal) =>
  new AgentTransportError({
    message: 'Agent request aborted',
    cause: signal.reason
  })

const abortSignalEffect = (signal: AbortSignal) =>
  Effect.callback<never, AgentTransportError>(resume => {
    if (signal.aborted) {
      resume(Effect.fail(abortSignalError(signal)))

      return Effect.void
    }

    const listener = () => resume(Effect.fail(abortSignalError(signal)))
    signal.addEventListener('abort', listener, { once: true })

    return Effect.sync(() => signal.removeEventListener('abort', listener))
  })

const applyAbortSignal = <A, E, R>(
  stream: Stream.Stream<A, E, R>,
  signal: AbortSignal | undefined
) => (signal === undefined ? stream : stream.pipe(Stream.interruptWhen(abortSignalEffect(signal))))

const agentEvents = <E, R>(signals: Stream.Stream<AgentStreamSignal, E, R>) =>
  signals.pipe(
    Stream.filterMap(signal =>
      AgentStreamSignal.$is('Event')(signal) ? Result.succeed(signal.event) : Result.fail(signal)
    )
  )

const streamAgentSignals = <E>(
  request: {
    readonly signal?: AbortSignal
    readonly httpClientLayer?: Layer.Layer<HttpClient.HttpClient>
  },
  response: Effect.Effect<HttpClientResponse.HttpClientResponse, E, HttpClient.HttpClient>
) =>
  applyAbortSignal(
    Stream.fromEffect(response).pipe(Stream.flatMap(responseToSignalStream)),
    request.signal
  ).pipe(Stream.provide(request.httpClientLayer ?? FetchHttpClient.layer))

const streamAgentEventSignals = (request: StreamAgentEventsRequest) =>
  streamAgentSignals(request, requestAgentResponse(request))

const streamAgentRunEventSignals = (request: StreamAgentRunEventsRequest) =>
  streamAgentSignals(request, requestAgentRunResponse(request))

const streamAgentRunHitlResponseEventSignals = (request: StreamAgentRunHitlResponseEventsRequest) =>
  streamAgentSignals(request, requestAgentRunHitlResponse(request))

export const streamAgentEventStream = (request: StreamAgentEventsRequest) =>
  agentEvents(streamAgentEventSignals(request))

export const streamAgentRunEventStream = (request: StreamAgentRunEventsRequest) =>
  agentEvents(streamAgentRunEventSignals(request))

export const streamAgentRunHitlResponseEventStream = (
  request: StreamAgentRunHitlResponseEventsRequest
) => agentEvents(streamAgentRunHitlResponseEventSignals(request))

export const streamToolApprovalResponseEventStream = (request: SubmitToolApprovalResponseRequest) =>
  streamAgentEventStream({ ...request, hitlResponses: [request.response] })

export const streamQuestionResponseEventStream = (request: SubmitQuestionResponseRequest) =>
  streamAgentEventStream({ ...request, hitlResponses: [request.response] })

export const streamInputResponseEventStream = (request: SubmitInputResponseRequest) =>
  streamAgentEventStream({ ...request, hitlResponses: [request.response] })

export const streamInteractionResponseEventStream = (request: SubmitInteractionResponseRequest) =>
  streamAgentEventStream({ ...request, hitlResponses: [request.response] })

type AgentEventChunkResult = {
  readonly count: number
  readonly terminal: boolean
  readonly idle: boolean
}

type AgentEventPullResult =
  | { readonly _tag: 'Signals'; readonly signals: Iterable<AgentStreamSignal> }
  | { readonly _tag: 'Done' }
  | { readonly _tag: 'Idle' }

const AgentEventPullResult = Data.taggedEnum<AgentEventPullResult>()

type AgentRunContinuationInput = AgentRunContinuationOptions & {
  readonly endpoint: string | undefined
  readonly startIndex: number | undefined
  readonly countOffset: number
  readonly terminal: boolean
  readonly signal?: AbortSignal
  readonly httpClientLayer?: Layer.Layer<HttpClient.HttpClient>
  readonly onResponse?: (response: AgentHttpResponseInfo) => void
}

const missingAgentRunContinuationEndpointError = () =>
  new AgentTransportError({
    message: 'Agent run continuation failed: missing x-workflow-run-id',
    cause: 'missing_run_id'
  })

const exhaustedAgentRunContinuationLimitError = (limit: number) =>
  new AgentTransportError({
    message: 'Agent run continuation limit reached before a terminal event',
    cause: { limit }
  })

const noProgressAgentRunContinuationError = (endpoint: string, startIndex: number | undefined) =>
  new AgentTransportError({
    message: 'Agent run continuation made no progress before a terminal event',
    cause: { endpoint, startIndex }
  })

const noProgressAgentRunContinuationDelayMs = 250

const idleReconnectLimitReachedError = (limit: number) =>
  new AgentTransportError({
    message: 'Agent run idle reconnect limit reached before a terminal event',
    cause: { limit }
  })

const missingIdleReconnectRunEndpointError = () =>
  new AgentTransportError({
    message: 'Agent run idle reconnect failed: missing x-workflow-run-id',
    cause: 'missing_run_id'
  })

const waitForAgentRunContinuationProgress = (signal: AbortSignal | undefined) => {
  const sleep = Effect.sleep(`${noProgressAgentRunContinuationDelayMs} millis`)

  return signal === undefined ? sleep : sleep.pipe(Effect.raceFirst(abortSignalEffect(signal)))
}

const missingAgentRunTailIndexError = () =>
  new AgentTransportError({
    message: 'Agent run HITL response missing x-workflow-stream-tail-index',
    cause: 'missing_tail_index'
  })

const pullAgentEventChunk = <A extends Iterable<AgentStreamSignal>>(
  pull: Pull.Pull<A, AgentTransportError, void, never>,
  idleReconnect: AgentRunIdleReconnectOptions | undefined
) => {
  const pullEvents: Effect.Effect<AgentEventPullResult, AgentTransportError, never> =
    Pull.matchEffect(pull, {
      onSuccess: signals => Effect.succeed(AgentEventPullResult.Signals({ signals })),
      onFailure: cause => Effect.failCause(cause),
      onDone: () => Effect.succeed(AgentEventPullResult.Done())
    })

  if (idleReconnect === undefined) return pullEvents

  return pullEvents.pipe(
    Effect.raceFirst(
      Effect.sleep(`${idleReconnect.idleTimeoutMs} millis`).pipe(
        Effect.map((): AgentEventPullResult => AgentEventPullResult.Idle())
      )
    )
  )
}

const drainAgentEventStream = (input: {
  readonly queue: Queue.Enqueue<AgentEventType>
  readonly stream: Stream.Stream<AgentStreamSignal, AgentTransportError, never>
  readonly countOffset: number
  readonly idleReconnect?: AgentRunIdleReconnectOptions
  readonly onEvent?: StreamAgentEventHandler
}): Effect.Effect<AgentEventChunkResult, AgentTransportError, Scope.Scope> =>
  Effect.gen(function* () {
    const scope = yield* Scope.make()
    const pull = yield* Channel.toPullScoped(Stream.toChannel(input.stream), scope)

    const run = (state: {
      readonly count: number
      readonly terminal: boolean
    }): Effect.Effect<AgentEventChunkResult, AgentTransportError, never> =>
      Effect.gen(function* () {
        const pulled = yield* pullAgentEventChunk(pull, input.idleReconnect)

        return yield* Match.value(pulled).pipe(
          Match.tag('Idle', () =>
            Effect.succeed({ count: state.count, terminal: state.terminal, idle: true })
          ),
          Match.tag('Done', () =>
            Effect.succeed({ count: state.count, terminal: state.terminal, idle: false })
          ),
          Match.tag('Signals', current =>
            Effect.gen(function* () {
              let count = state.count
              let terminal = state.terminal

              // A heartbeat only restarts the idle wait: the next pull races a fresh timeout.
              for (const signal of current.signals) {
                if (AgentStreamSignal.$is('Heartbeat')(signal)) continue

                const event = signal.event
                count += 1
                terminal = terminal || isTerminalAgentEvent(event)
                yield* Effect.sync(() => input.onEvent?.(event, input.countOffset + count))
                yield* Queue.offer(input.queue, event)

                if (terminal) {
                  return { count, terminal, idle: false }
                }
              }

              return yield* run({ count, terminal })
            })
          ),
          Match.exhaustive
        )
      })

    return yield* run({ count: 0, terminal: false }).pipe(Effect.ensuring(closeScope(scope)))
  })

const streamAgentRunContinuationChunk = (input: {
  readonly queue: Queue.Enqueue<AgentEventType>
  readonly endpoint: string
  readonly startIndex: number | undefined
  readonly countOffset: number
  readonly signal: AbortSignal | undefined
  readonly httpClientLayer?: Layer.Layer<HttpClient.HttpClient>
  readonly onResponse?: (response: AgentHttpResponseInfo) => void
  readonly onEvent?: StreamAgentEventHandler
  readonly idleReconnect?: AgentRunIdleReconnectOptions
}): Effect.Effect<AgentEventChunkResult, AgentTransportError, Scope.Scope> =>
  drainAgentEventStream({
    queue: input.queue,
    stream: streamAgentRunEventSignals({
      endpoint: input.endpoint,
      startIndex: input.startIndex,
      signal: input.signal,
      httpClientLayer: input.httpClientLayer,
      onResponse: input.onResponse
    }),
    countOffset: input.countOffset,
    idleReconnect: input.idleReconnect,
    onEvent: input.onEvent
  })

const streamAgentRunContinuations = (
  input: AgentRunContinuationInput,
  queue: Queue.Enqueue<AgentEventType>
): Effect.Effect<void, AgentTransportError, Scope.Scope> =>
  Effect.gen(function* () {
    let totalCount = input.countOffset
    let terminal = input.terminal
    let startIndex = input.startIndex
    const limit = yield* agentRunContinuationLimitEffect(input.continuationLimit)

    const idleReconnectLimit =
      input.idleReconnect === undefined
        ? undefined
        : yield* idleReconnectMaxAttemptsEffect(input.idleReconnect.maxAttempts)

    let idleReconnects = 0

    if (terminal) {
      return
    }

    if (input.endpoint === undefined) {
      return yield* Effect.fail(missingAgentRunContinuationEndpointError())
    }

    let continuation = 0

    while (continuation < limit) {
      const endpoint = input.endpoint
      const chunkStartIndex = startIndex

      const chunk = yield* streamAgentRunContinuationChunk({
        queue,
        endpoint,
        startIndex: chunkStartIndex,
        countOffset: totalCount,
        signal: input.signal,
        httpClientLayer: input.httpClientLayer,
        onResponse: input.onResponse,
        idleReconnect: input.idleReconnect,
        onEvent: input.onEvent
      })

      if (chunk.idle) {
        if (idleReconnectLimit !== undefined && idleReconnects >= idleReconnectLimit) {
          return yield* Effect.fail(idleReconnectLimitReachedError(idleReconnectLimit))
        }

        startIndex = nextAgentRunStartIndex(chunkStartIndex, chunk.count)
        totalCount += chunk.count
        idleReconnects += 1
        continue
      }

      continuation += 1

      if (chunk.count === 0 && !chunk.terminal) {
        if (continuation >= limit) {
          return yield* Effect.fail(noProgressAgentRunContinuationError(endpoint, startIndex))
        }

        yield* waitForAgentRunContinuationProgress(input.signal)
        continue
      }

      terminal = chunk.terminal
      startIndex = nextAgentRunStartIndex(chunkStartIndex, chunk.count)
      totalCount += chunk.count

      if (terminal) {
        return
      }
    }

    return yield* Effect.fail(exhaustedAgentRunContinuationLimitError(limit))
  })

export const streamAgentEventStreamUntilTerminal = (
  request: StreamAgentEventsUntilTerminalRequest
) => {
  return Stream.callback<AgentEventType, AgentTransportError>(queue =>
    Effect.gen(function* () {
      yield* agentRunContinuationLimitEffect(request.continuationLimit).pipe(Effect.asVoid)
      yield* validateAgentRunIdleReconnectEffect(request.idleReconnect)
      let runEndpoint: string | undefined
      let startIndex: number | undefined

      const firstChunk = yield* drainAgentEventStream({
        queue,
        stream: streamAgentEventSignals({
          ...request,
          onResponse: response => {
            startIndex = agentRunStreamStartIndexFromHeaders(response.headers)
            const runId = agentRunIdFromHeaders(response.headers)

            if (runId !== undefined) {
              runEndpoint =
                request.runEndpoint?.(runId) ?? defaultAgentRunEndpoint(request.endpoint, runId)
              request.onRunId?.(runId)
            }

            request.onResponse?.(response)
          }
        }),
        countOffset: 0,
        idleReconnect: request.idleReconnect,
        onEvent: request.onEvent
      })

      if (firstChunk.idle && runEndpoint === undefined) {
        return yield* Effect.fail(missingIdleReconnectRunEndpointError())
      }

      yield* streamAgentRunContinuations(
        {
          endpoint: runEndpoint,
          startIndex: nextAgentRunStartIndex(startIndex, firstChunk.count),
          countOffset: firstChunk.count,
          terminal: firstChunk.terminal,
          continuationLimit: request.continuationLimit,
          idleReconnect: request.idleReconnect,
          signal: request.signal,
          httpClientLayer: request.httpClientLayer,
          onResponse: request.onResponse,
          onEvent: request.onEvent
        },
        queue
      )
      yield* Queue.end(queue).pipe(Effect.asVoid)
    }).pipe(
      Effect.onExit(exit =>
        Exit.isFailure(exit) ? Queue.failCause(queue, exit.cause).pipe(Effect.asVoid) : Effect.void
      )
    )
  )
}

export const streamAgentRunEventStreamUntilTerminal = (
  request: StreamAgentRunEventsUntilTerminalRequest
) => {
  return Stream.callback<AgentEventType, AgentTransportError>(queue =>
    Effect.gen(function* () {
      yield* agentRunContinuationLimitEffect(request.continuationLimit).pipe(Effect.asVoid)
      yield* validateAgentRunIdleReconnectEffect(request.idleReconnect)
      yield* validateAgentRunStartIndexEffect(request.startIndex)

      const firstChunk = yield* streamAgentRunContinuationChunk({
        queue,
        endpoint: request.endpoint,
        startIndex: request.startIndex,
        countOffset: 0,
        signal: request.signal,
        httpClientLayer: request.httpClientLayer,
        onResponse: request.onResponse,
        idleReconnect: request.idleReconnect,
        onEvent: request.onEvent
      })

      yield* streamAgentRunContinuations(
        {
          endpoint: request.endpoint,
          startIndex: nextAgentRunStartIndex(request.startIndex, firstChunk.count),
          countOffset: firstChunk.count,
          terminal: firstChunk.terminal,
          continuationLimit: request.continuationLimit,
          idleReconnect: request.idleReconnect,
          signal: request.signal,
          httpClientLayer: request.httpClientLayer,
          onResponse: request.onResponse,
          onEvent: request.onEvent
        },
        queue
      )
      yield* Queue.end(queue).pipe(Effect.asVoid)
    }).pipe(
      Effect.onExit(exit =>
        Exit.isFailure(exit) ? Queue.failCause(queue, exit.cause).pipe(Effect.asVoid) : Effect.void
      )
    )
  )
}

const streamAgentRunHitlResponseInitialChunk = (
  request: StreamAgentRunHitlResponseEventsUntilTerminalRequest,
  queue: Queue.Enqueue<AgentEventType>,
  setStartIndex: (startIndex: number | undefined) => void
): Effect.Effect<AgentEventChunkResult, AgentTransportError, Scope.Scope> =>
  drainAgentEventStream({
    queue,
    stream: streamAgentRunHitlResponseEventSignals({
      ...request,
      onResponse: response => {
        setStartIndex(agentRunStreamStartIndexFromHeaders(response.headers))
        request.onResponse?.(response)
      }
    }),
    countOffset: 0,
    idleReconnect: request.idleReconnect,
    onEvent: request.onEvent
  })

export const streamAgentRunHitlResponseEventStreamUntilTerminal = (
  request: StreamAgentRunHitlResponseEventsUntilTerminalRequest
) => {
  return Stream.callback<AgentEventType, AgentTransportError>(queue =>
    Effect.gen(function* () {
      yield* agentRunContinuationLimitEffect(request.continuationLimit).pipe(Effect.asVoid)
      yield* validateAgentRunIdleReconnectEffect(request.idleReconnect)
      let startIndex: number | undefined

      const firstChunk = yield* streamAgentRunHitlResponseInitialChunk(
        request,
        queue,
        nextStartIndex => {
          startIndex = nextStartIndex
        }
      )

      if (!firstChunk.terminal && startIndex === undefined) {
        return yield* Effect.fail(missingAgentRunTailIndexError())
      }

      yield* streamAgentRunContinuations(
        {
          endpoint: request.endpoint,
          startIndex: nextAgentRunStartIndex(startIndex, firstChunk.count),
          countOffset: firstChunk.count,
          terminal: firstChunk.terminal,
          continuationLimit: request.continuationLimit,
          idleReconnect: request.idleReconnect,
          signal: request.signal,
          httpClientLayer: request.httpClientLayer,
          onResponse: request.onResponse,
          onEvent: request.onEvent
        },
        queue
      )
      yield* Queue.end(queue).pipe(Effect.asVoid)
    }).pipe(
      Effect.onExit(exit =>
        Exit.isFailure(exit) ? Queue.failCause(queue, exit.cause).pipe(Effect.asVoid) : Effect.void
      )
    )
  )
}

const isAgentEvent = (message: AgentWebSocketServerMessageType): message is AgentEventType =>
  !Predicate.isTagged(message, 'SessionSnapshot')

export const streamCloudflareAgentEventStream = (request: StreamCloudflareAgentEventsRequest) =>
  applyAbortSignal(
    Stream.callback<AgentEventType, AgentTransportError>(queue =>
      Effect.gen(function* () {
        const socket = new WebSocket(request.webSocketUrl)
        let sentInput = false
        let settled = false

        const closeSocket = Effect.sync(() => {
          if (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING) {
            socket.close(1000, 'done')
          }
        })

        const failQueue = (error: AgentTransportError) =>
          Effect.runFork(Queue.failCause(queue, Cause.fail(error)).pipe(Effect.asVoid))

        const handleMessage = (event: MessageEvent) => {
          if (!Predicate.isString(event.data)) {
            failQueue(toTransportError('Agent WebSocket returned binary data', event.data))

            return
          }

          Effect.runFork(
            parseWebSocketServerMessage(event.data).pipe(
              Effect.flatMap(message => {
                if (Predicate.isTagged(message, 'SessionSnapshot')) {
                  return sentInput
                    ? Effect.void
                    : makeClientInputJson(request, message.revision).pipe(
                        Effect.flatMap(body => Effect.sync(() => socket.send(body))),
                        Effect.tap(() =>
                          Effect.sync(() => {
                            sentInput = true
                          })
                        )
                      )
                }

                if (!isAgentEvent(message)) {
                  return Effect.void
                }

                return Effect.gen(function* () {
                  yield* Queue.offer(queue, message)

                  if (isTerminalAgentEvent(message)) {
                    yield* Effect.sync(() => {
                      settled = true
                      socket.close(1000, 'done')
                    })
                    yield* Queue.end(queue).pipe(Effect.asVoid)
                  }
                })
              }),
              Effect.catch(error => Effect.sync(() => failQueue(error)))
            )
          )
        }

        const handleError = () => {
          failQueue(toTransportError('Agent WebSocket failed', request.webSocketUrl))
        }

        const handleClose = () => {
          if (!settled) {
            failQueue(toTransportError('Agent WebSocket closed', request.webSocketUrl))
          }
        }

        yield* Effect.acquireRelease(
          Effect.sync(() => {
            socket.addEventListener('message', handleMessage)
            socket.addEventListener('error', handleError)
            socket.addEventListener('close', handleClose)
          }),
          () =>
            Effect.sync(() => {
              socket.removeEventListener('message', handleMessage)
              socket.removeEventListener('error', handleError)
              socket.removeEventListener('close', handleClose)
            }).pipe(Effect.andThen(closeSocket))
        )
      })
    ),
    request.signal
  )

export const collectAgentEvents = (request: StreamAgentEventsRequest) =>
  streamAgentEventStream(request).pipe(Stream.runCollect)
