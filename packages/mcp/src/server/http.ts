/**
 * An Effect `McpServer` built for one HTTP request, for hosts where nothing may outlive it (a
 * Cloudflare Worker) and whose tools differ per caller. It answers `2026-07-28` and 2025-era
 * clients, and keeps no session for either.
 *
 * It stands in for what Effect does not do yet: `McpServer.layerHttpRequestScoped` serves
 * `2026-07-28` only, because Effect serves earlier versions inside a session it holds in memory.
 * Once Effect answers those without one, hosts use its layer and this module goes.
 */
import { ByteSize, Deferred, Effect, Option, Predicate, Result, Stream, type Layer } from 'effect'
import * as Schema from 'effect/Schema'
import { McpProtocol, McpSchema, McpServer } from 'effect/ai'
import {
  HttpBody,
  HttpEffect,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse
} from 'effect/http'

const path = '/mcp'

const modern = McpProtocol.v2026_07_28

/** Newest first: the version assumed for a legacy request that names none. */
const legacy = [
  McpProtocol.v2025_11_25,
  McpProtocol.v2025_06_18,
  McpProtocol.v2025_03_26,
  McpProtocol.v2024_11_05
] as const

const versionHeader = 'mcp-protocol-version'

const sessionHeader = 'mcp-session-id'

const defaultMaxRequestBodySize = 4 * 1024 * 1024

type ServerOptions = Parameters<typeof McpServer.layerHttp>[0]

export type McpHttpOptions<R> = Pick<
  ServerOptions,
  | 'name'
  | 'version'
  | 'instructions'
  | 'description'
  | 'websiteUrl'
  | 'icons'
  | 'extensions'
  | 'cacheHints'
> & {
  /** What the server offers: `mcpServerTools`, and Effect's own (`McpServer.skill`, …). */
  readonly registrations: Layer.Layer<never, never, R>
  /** Hostnames a browser's `Origin` may have. Default: the request's own. */
  readonly allowedOriginHostnames?: ReadonlyArray<string>
  /** Most bytes of a request body; a larger one is answered `413`. Default 4 MiB. */
  readonly maxRequestBodySize?: number
}

const jsonRpcError = (status: number, code: number, message: string) =>
  Response.json({ jsonrpc: '2.0', id: null, error: { code, message } }, { status })

/** An SSE answer read to its end while the request's scope is open, so its tool ends inside it. */
const completed = (response: HttpServerResponse.HttpServerResponse) => {
  const { body } = response

  if (!Predicate.isTagged(body, 'Stream')) return Effect.succeed(response)

  return body.stream.pipe(
    Stream.decodeText(),
    Stream.mkString,
    Effect.map(text => HttpServerResponse.setBody(response, HttpBody.text(text, body.contentType))),
    Effect.interruptible
  )
}

/** Runs the server's HTTP app on one web request. */
const answer = <E, R>(
  app: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  request: Request
) =>
  Effect.gen(function* () {
    const answered = yield* Deferred.make<Response>()

    // `toHandled` runs what the MCP server set to happen before its response (status, headers).
    yield* HttpEffect.toHandled(app, (_, response) =>
      completed(response).pipe(
        Effect.flatMap(read => Deferred.succeed(answered, HttpServerResponse.toWeb(read)))
      )
    ).pipe(
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        HttpServerRequest.fromWeb(request).modify({ url: path })
      )
    )

    return yield* Deferred.await(answered)
  })

const post = (request: Request, headers: Readonly<Record<string, string>>, body: string) => {
  const merged = new Headers(request.headers)

  // There are no sessions here, but a client may still name one it had of an earlier server.
  merged.delete(sessionHeader)

  for (const [name, value] of Object.entries(headers)) merged.set(name, value)

  return new Request(request.url, { method: 'POST', headers: merged, body })
}

/** Effect refuses a request that does not accept both, also when its answer would be the one. */
const exchangeHeaders = {
  accept: 'application/json, text/event-stream'
}

const legacyHeaders = { ...exchangeHeaders, 'content-type': 'application/json' }

const decodeInitialize = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ method: Schema.Literal('initialize') }))
)

const isInitialize = (body: string) => Option.isSome(decodeInitialize(body))

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Json))

/**
 * A 2025-era exchange. Effect serves those versions only inside a session, so each request opens
 * one in its own server, uses it, and drops it with the server; the client never learns its id.
 */
const answerLegacy = <E, R>(
  app: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  request: Request,
  body: string
) =>
  Effect.gen(function* () {
    if (isInitialize(body)) {
      const initialized = yield* answer(app, post(request, legacyHeaders, body))
      const text = yield* Effect.promise(() => initialized.text())

      // Nothing is ever sent after an answer. Inside a JSON string the quotes would be escaped.
      return withoutSession(
        initialized,
        text.replaceAll('"listChanged":true', '"listChanged":false')
      )
    }

    const protocolVersion = request.headers.get(versionHeader) ?? legacy[0].protocolVersion

    const opening = yield* encodeJson({
      jsonrpc: '2.0',
      id: 0,
      method: 'initialize',
      params: {
        protocolVersion,
        capabilities: {},
        clientInfo: { name: 'stateless', version: '0' }
      }
    }).pipe(Effect.orDie)

    const opened = yield* answer(app, post(request, legacyHeaders, opening))
    const session = opened.headers.get(sessionHeader)

    // Refused before any session, for example by its `Origin`.
    if (session === null) return opened

    const answered = yield* answer(
      app,
      post(
        request,
        { ...legacyHeaders, [sessionHeader]: session, [versionHeader]: protocolVersion },
        body
      )
    )

    return withoutSession(answered, answered.body)
  })

const withoutSession = (response: Response, body: BodyInit | null) => {
  const headers = new Headers(response.headers)

  headers.delete(sessionHeader)

  return new Response(body, { status: response.status, headers })
}

/** Read here, once: Effect answers a body over its bound `200` with a parse error. */
const readBody = (request: Request, maxBytes: number) =>
  HttpServerRequest.fromWeb(request).text.pipe(
    Effect.provideService(HttpServerRequest.MaxBodySize, ByteSize.bytes(maxBytes)),
    Effect.mapError(({ reason }) =>
      Predicate.isTagged(reason, 'RequestParseError') && reason.reason === 'BodyTooLarge'
        ? jsonRpcError(413, -32_600, `Request body over ${maxBytes} bytes`)
        : jsonRpcError(400, -32_600, 'Could not read request body')
    ),
    Effect.result
  )

const allowedOrigins = (request: Request, hostnames: ReadonlyArray<string> | undefined) => {
  const origin = request.headers.get('origin')
  const allowed = hostnames ?? [new URL(request.url).hostname]

  return origin !== null && URL.canParse(origin) && allowed.includes(new URL(origin).hostname)
    ? [origin]
    : []
}

/** Resolves once the client aborts its request, which on HTTP is how it cancels a call. */
const aborted = (signal: AbortSignal) =>
  Effect.callback<Response>(resume => {
    const abort = () => resume(Effect.sync(() => new Response(null, { status: 499 })))

    if (signal.aborted) return abort()

    signal.addEventListener('abort', abort, { once: true })

    return Effect.sync(() => signal.removeEventListener('abort', abort))
  })

/**
 * Answers one MCP request with a server built for it. No tool outlives the Effect: an SSE answer is
 * read to its end first, and a call the client or the host cancels is interrupted and its
 * finalizers awaited, so tools may use services from a scoped request layer.
 */
export const handleMcpHttpRequest = <R>(options: McpHttpOptions<R>, request: Request) => {
  const { allowedOriginHostnames, maxRequestBodySize, registrations, ...server } = options
  const maxBytes = maxRequestBodySize ?? defaultMaxRequestBodySize

  const layer = McpServer.layerHttp({
    ...server,
    registrations,
    path,
    protocols: [modern, ...legacy],
    allowSubscriptions: false,
    allowedOrigins: allowedOrigins(request, allowedOriginHostnames)
  })

  const exchange = Effect.gen(function* () {
    if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0)
      return jsonRpcError(
        500,
        McpSchema.INTERNAL_ERROR_CODE,
        `maxRequestBodySize must be a positive whole number of bytes, got ${maxBytes}`
      )

    // Its one typed failure is an unusable option, such as a negative `ttl` in `cacheHints`.
    const app = yield* Effect.orDie(HttpRouter.toHttpEffect(layer))

    // Refused all alike, but for the origin. Effect has no route for a method such as `PROPFIND`.
    if (request.method !== 'POST')
      return yield* answer(app, new Request(request.url, { headers: request.headers }))

    const body = yield* readBody(request, maxBytes)

    if (Result.isFailure(body)) return body.failure

    return request.headers.get(versionHeader) === modern.protocolVersion &&
      !isInitialize(body.success)
      ? yield* answer(app, post(request, exchangeHeaders, body.success))
      : yield* answerLegacy(app, request, body.success)
  }).pipe(Effect.scoped)

  return Effect.raceFirst(exchange, aborted(request.signal))
}
