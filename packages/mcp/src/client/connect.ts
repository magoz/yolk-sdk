import {
  ByteSize,
  Duration,
  Effect,
  Exit,
  Layer,
  Match,
  Option,
  Predicate,
  Ref,
  Struct
} from 'effect'
import * as Schema from 'effect/Schema'
import { McpClient, McpClientError, McpProtocol, type McpSchema } from 'effect/ai'
import { HttpClient, HttpClientError, HttpClientRequest } from 'effect/http'
import { withBody } from './response-body.ts'
import { CallResultFiles } from './result-files.ts'
import { nameLimit, readEventStreams } from './event-streams.ts'
import { keepSentAnnotations } from './tool-hints.ts'

/** What `McpClient.layerHttp` takes, without the protocol: that is what this module finds out. */
export type McpConnectOptions = Omit<Parameters<typeof McpClient.layerHttp>[0], 'protocol'> & {
  /** Lets `http:` through for a server on this computer. Every other address needs `https:`. */
  readonly allowHttpLocalhost?: boolean | undefined
}

type Protocol = McpProtocol.ProtocolAdapter<McpClient.ProtocolVersion>

const modern = McpProtocol.v2026_07_28

/** The newest version offered to a server of the `initialize` era; it may answer an older one. */
const newestLegacy = McpProtocol.v2025_11_25

/**
 * The protocol to go on in, by the version a server answers. Effect's client has none of 2024.
 * Servers that still name one over Streamable HTTP are common, and what they speak is
 * `2025-03-26`, so they get that, as the official client serves them.
 */
const olderProtocols: ReadonlyMap<string, Protocol> = new Map<string, Protocol>([
  ['2025-06-18', McpProtocol.v2025_06_18],
  ['2025-03-26', McpProtocol.v2025_03_26],
  ['2024-11-05', McpProtocol.v2025_03_26],
  ['2024-10-07', McpProtocol.v2025_03_26]
])

/** Every version a server of the `initialize` era may answer. */
export const legacyProtocolVersions: ReadonlyArray<string> = [
  newestLegacy.protocolVersion,
  ...olderProtocols.keys()
]

const versionHeader = 'mcp-protocol-version'

const unsupportedProtocolVersion = -32_022

const isObject = Schema.is(Schema.Record(Schema.String, Schema.Unknown))

const isCacheScope = Schema.is(Schema.Literals(['public', 'private']))

const isMillis = Schema.is(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)))

/**
 * A discovery whose hints on how long it may be kept are missing or malformed is one that is not
 * kept, and it can be nothing but complete. Effect takes such an answer for no discovery at all,
 * and with it a server of the modern era for an older one. The official client does not.
 */
const asDiscovery = (response: McpSchema.JsonRpcResponse): McpSchema.JsonRpcResponse => {
  if (response.error !== undefined || !isObject(response.result)) return response

  const { cacheScope, ttlMs } = response.result

  return {
    ...response,
    result: {
      ...response.result,
      resultType: 'complete',
      ttlMs: isMillis(ttlMs) ? ttlMs : 0,
      cacheScope: isCacheScope(cacheScope) ? cacheScope : 'private'
    }
  }
}

const readable = (method: string) =>
  Match.value(method).pipe(
    Match.when('server/discover', () => asDiscovery),
    Match.when('tools/list', () => keepSentAnnotations),
    Match.orElse(() => (response: McpSchema.JsonRpcResponse) => response)
  )

const makeWith = (options: McpConnectOptions, transport: McpClient.Transport) =>
  McpClient.make(options).pipe(
    Effect.provideService(McpClient.Transport, {
      ...transport,
      request: (message, tool) =>
        transport
          .request(message, tool)
          .pipe(Effect.mapError(nameLimit), Effect.map(readable(message.method)))
    })
  )

const decodeInitialized = Schema.decodeUnknownOption(
  Schema.Struct({ result: Schema.Struct({ protocolVersion: Schema.String }) })
)

const answeredVersion = (response: McpSchema.JsonRpcResponse) =>
  Option.map(decodeInitialized(response), ({ result }) => result.protocolVersion)

/**
 * A server that refuses our version and lists it. The official client asks once more, as the next
 * try may reach another instance. Effect does so only when the refusal also repeats the version.
 */
const isWorthAnotherTry = ({ reason }: McpClientError.McpClientError) =>
  Match.value(reason).pipe(
    Match.tag(
      'HttpError',
      'ProtocolError',
      ({ code, data }) =>
        code === unsupportedProtocolVersion &&
        Predicate.hasProperty(data, 'supported') &&
        Array.isArray(data.supported) &&
        data.supported.includes(modern.protocolVersion) &&
        !Predicate.hasProperty(data, 'requested')
    ),
    Match.orElse(() => false)
  )

/** A server of the modern era that lists modern versions, none of them ours. */
const listsOnlyOtherModernVersions = (data: unknown) =>
  Predicate.hasProperty(data, 'supported') &&
  Array.isArray(data.supported) &&
  data.supported.some(version => Predicate.isString(version) && version >= '2026')

/**
 * Whether a refused `server/discover` says that the server is of the `initialize` era. A refused
 * credential, a failing server, a timeout and a lost connection say nothing about it, so they are
 * the answer. The rules are the official client's (`classifyProbeOutcome`, 2.4.0).
 */
const isLegacyEraEvidence = ({ reason }: McpClientError.McpClientError) =>
  Match.value(reason).pipe(
    Match.tag(
      'HttpError',
      ({ code, data, status }) =>
        status !== 401 &&
        status !== 403 &&
        status < 500 &&
        !(code === unsupportedProtocolVersion && listsOnlyOtherModernVersions(data))
    ),
    Match.tag(
      'ProtocolError',
      ({ code, data }) =>
        code !== undefined &&
        !(code === unsupportedProtocolVersion && listsOnlyOtherModernVersions(data))
    ),
    // An answer that is no valid discovery, or one without a version we share.
    Match.tag('UnsupportedError', 'ValidationError', () => true),
    Match.orElse(() => false)
  )

/** The server's answer to `initialize`, in the version its client is made for. */
const inVersion = (response: McpSchema.JsonRpcResponse, protocolVersion: string) =>
  response.error === undefined && isObject(response.result)
    ? { ...response, result: { ...response.result, protocolVersion } }
    : response

/** Effect's own bound of a message, for when the caller names none. */
const defaultMaxMessageBytes = ByteSize.mebibytes(16)

const messageBytes = ({ maxMessageBytes = defaultMaxMessageBytes }: McpConnectOptions) =>
  ByteSize.fromInput(maxMessageBytes).pipe(
    Option.flatMap(ByteSize.toNumber),
    // Not a size: Effect's transport refuses it before anything is read.
    Option.getOrElse(() => 0)
  )

/** How long a closing client waits for the server to end its session. */
const sessionEndTimeout = Duration.seconds(2)

/**
 * Sends the `DELETE` that ends a session for a short while only, and not at all once the
 * connection is interrupted: that must be over at once, and the server lets the session expire.
 * Effect waits five seconds for it either way.
 */
const endSessionsPromptly = (http: HttpClient.HttpClient) =>
  Effect.gen(function* () {
    const interrupted = yield* Ref.make(false)

    const promptly = HttpClient.transform(http, (sent, request) => {
      if (request.method !== 'DELETE') return sent

      const given = (description: string) =>
        Effect.fail(
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({ request, description })
          })
        )

      return Effect.flatMap(Ref.get(interrupted), isInterrupted =>
        isInterrupted
          ? given('The connection was interrupted')
          : Effect.timeoutOrElse(sent, {
              duration: sessionEndTimeout,
              orElse: () => given('The server did not end the session in time')
            })
      )
    })

    // Finalizers run in reverse, so this one has to be added after the transport's own.
    const onClose = Effect.addFinalizer(exit => Ref.set(interrupted, Exit.hasInterrupts(exit)))

    return { promptly, onClose }
  })

/**
 * Connects with `initialize` in the version the server answers. Effect's client takes one version
 * and refuses any other answer, so the first try learns the version, and the second goes on in it
 * with the same answer and session: nothing is sent twice.
 */
const connectLegacy = (options: McpConnectOptions) =>
  Effect.gen(function* () {
    const answer = yield* Ref.make(Option.none<McpSchema.JsonRpcResponse>())
    const version = Effect.map(Ref.get(answer), Option.flatMap(answeredVersion))
    const { onClose, promptly } = yield* endSessionsPromptly(yield* HttpClient.HttpClient)

    // The transport names the version it was made with. Until one is agreed there is none to
    // name, and a server may refuse one it does not know; from then on it is the one answered.
    const named = HttpClient.mapRequestEffect(promptly, request =>
      Effect.map(
        version,
        Option.match({
          onNone: () => HttpClientRequest.removeHeader(request, versionHeader),
          onSome: answered => HttpClientRequest.setHeader(request, versionHeader, answered)
        })
      )
    )

    const transport = yield* McpClient.http({ ...options, protocol: newestLegacy }).pipe(
      Effect.provideService(
        HttpClient.HttpClient,
        readEventStreams(named, { maxEventSize: messageBytes(options), resumes: true })
      )
    )

    yield* onClose

    const initialize = (message: McpSchema.JsonRpcRequest, { protocolVersion }: Protocol) =>
      Effect.flatMap(
        Ref.get(answer),
        Option.match({
          onNone: () =>
            Effect.tap(transport.request(message), response =>
              Ref.set(answer, Option.some(response))
            ),
          onSome: response => Effect.succeed(inVersion(response, protocolVersion))
        })
      )

    const connectAs = (protocol: Protocol) =>
      makeWith(options, {
        ...transport,
        protocol,
        request: (message, tool) =>
          message.method === 'initialize'
            ? initialize(message, protocol)
            : transport.request(message, tool)
      })

    return yield* connectAs(newestLegacy).pipe(
      Effect.catch(error =>
        Effect.flatMap(version, answered =>
          Option.match(
            Option.flatMap(answered, found => Option.fromUndefinedOr(olderProtocols.get(found))),
            { onNone: () => Effect.fail(error), onSome: connectAs }
          )
        )
      )
    )
  })

const localHosts: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]'])

const misconfigured = (description: string) =>
  Effect.fail(
    new McpClientError.McpClientError({
      reason: new McpClientError.ConfigurationError({ description })
    })
  )

const checkUrl = ({ allowHttpLocalhost = false, url }: McpConnectOptions) =>
  Option.match(Option.liftThrowable(() => new URL(url))(), {
    onNone: () => misconfigured('The address of the MCP server is no URL'),
    onSome: ({ hostname, protocol }) =>
      protocol === 'https:' ||
      (allowHttpLocalhost && protocol === 'http:' && localHosts.has(hostname))
        ? Effect.void
        : misconfigured('A remote MCP server needs an https: address')
  })

/** Streams the large files of the call being made out of its answer (`McpCallInput.files`). */
const streamCallFiles = (http: HttpClient.HttpClient) =>
  HttpClient.transform(http, (sent, request) =>
    Effect.flatMap(CallResultFiles, files =>
      files === undefined
        ? sent
        : Effect.flatMap(sent, response =>
            withBody(
              request,
              response,
              files.rewrite(response.headers['content-type'], response.stream)
            )
          )
    )
  )

/**
 * Effect's MCP client over Streamable HTTP, in the version the server speaks: `2026-07-28` when it
 * answers `server/discover`, else what it answers to `initialize`. `capabilities` (elicitation and
 * the like) are declared to a modern server alone, as earlier versions have no such continuation.
 *
 * Effect's own `layerHttp` takes the version from its caller. This stands in until it does not.
 */
export const connectMcp = (options: McpConnectOptions) =>
  Effect.gen(function* () {
    yield* checkUrl(options)
    const http = yield* HttpClient.HttpClient

    const connectModern = Effect.gen(function* () {
      const answers = yield* HttpClient.HttpClient

      const transport = yield* McpClient.http({ ...options, protocol: modern }).pipe(
        Effect.provideService(
          HttpClient.HttpClient,
          readEventStreams(answers, { maxEventSize: messageBytes(options), resumes: false })
        )
      )

      return yield* makeWith(options, transport)
    })

    return yield* connectModern.pipe(
      Effect.catchIf(isWorthAnotherTry, () => connectModern),
      Effect.catchIf(isLegacyEraEvidence, () =>
        connectLegacy(Struct.omit(options, ['capabilities']))
      ),
      Effect.provideService(HttpClient.HttpClient, streamCallFiles(http))
    )
  })

export const layerMcpHttp = (options: McpConnectOptions) =>
  Layer.effect(McpClient.McpClient, connectMcp(options))
