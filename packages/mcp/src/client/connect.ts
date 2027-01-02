import {
  ByteSize,
  Context,
  Effect,
  Layer,
  Match,
  Option,
  Predicate,
  Ref,
  type Scope,
  Struct
} from 'effect'
import * as Schema from 'effect/Schema'
import { McpClient, McpClientError, McpProtocol, type McpSchema } from 'effect/ai'
import { HttpClient, HttpClientRequest } from 'effect/http'
import { makeEventClient, McpEventClient, sendEventHeaders } from './events.ts'
import { withBody } from './response-body.ts'
import { CallResultFiles } from './result-files.ts'
import { nameLimit, readEventStreams } from './event-streams.ts'
import { readable } from './readable.ts'
import { unawaited } from './unawaited.ts'

/** What `McpClient.layerHttp` takes, without the protocol: that is what this module finds out. */
export type McpConnectOptions = Omit<Parameters<typeof McpClient.layerHttp>[0], 'protocol'> & {
  /** Lets `http:` through for a server on this computer. Every other address needs `https:`. */
  readonly allowHttpLocalhost?: boolean | undefined
}

const modern = McpProtocol.v2026_07_28

/**
 * Every server of the `initialize` era is served with this one: its schemas take what the earlier
 * versions hold, and content those did not have yet (`resource_link`) that servers send anyway.
 */
const legacy = McpProtocol.v2025_11_25

/**
 * The versions such a server may answer, and the client's name for each. Effect has none of 2024:
 * servers that still name one over Streamable HTTP are common, and what they speak is
 * `2025-03-26`, so they are served as that, as the official client does.
 */
const legacyVersions: ReadonlyMap<string, McpClient.ProtocolVersion> = new Map([
  ['2025-11-25', '2025-11-25'],
  ['2025-06-18', '2025-06-18'],
  ['2025-03-26', '2025-03-26'],
  ['2024-11-05', '2025-03-26'],
  ['2024-10-07', '2025-03-26']
])

/** Every version a server of the `initialize` era may answer. */
export const legacyProtocolVersions: ReadonlyArray<string> = [...legacyVersions.keys()]

const versionHeader = 'mcp-protocol-version'

const unsupportedProtocolVersion = -32_022

const makeWith = (options: McpConnectOptions, inner: McpClient.Transport) => {
  const transport: McpClient.Transport = {
    ...inner,
    request: (message, tool) =>
      inner
        .request(message, tool)
        .pipe(Effect.mapError(nameLimit), Effect.map(readable(message.method)))
  }

  return McpClient.make(options).pipe(
    Effect.provideService(McpClient.Transport, transport),
    Effect.flatMap(client =>
      Effect.map(makeEventClient(options, client, transport), events => ({ ...client, ...events }))
    )
  )
}

const decodeInitialized = Schema.decodeUnknownOption(
  Schema.Struct({ result: Schema.Struct({ protocolVersion: Schema.String }) })
)

const answeredVersion = (response: McpSchema.JsonRpcResponse) =>
  Option.map(decodeInitialized(response), ({ result }) => result.protocolVersion)

/** A server of the modern era. When it lists our version too, Effect has already asked twice. */
const listsModernVersions = (data: unknown) =>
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
        !(code === unsupportedProtocolVersion && listsModernVersions(data))
    ),
    Match.tag(
      'ProtocolError',
      ({ code, data }) =>
        code !== undefined && !(code === unsupportedProtocolVersion && listsModernVersions(data))
    ),
    // An answer that is no valid discovery, or one without a version we share.
    Match.tag('UnsupportedError', 'ValidationError', () => true),
    Match.orElse(() => false)
  )

/** The server's answer to `initialize`, in the version Effect's client is made for. */
const asLegacy = (response: McpSchema.JsonRpcResponse) =>
  response.error === undefined && Predicate.isReadonlyObject(response.result)
    ? { ...response, result: { ...response.result, protocolVersion: legacy.protocolVersion } }
    : response

/** Effect's own bound of a message, for when the caller names none. */
const defaultMaxMessageBytes = ByteSize.mebibytes(16)

const messageBytes = ({ maxMessageBytes = defaultMaxMessageBytes }: McpConnectOptions) =>
  ByteSize.fromInput(maxMessageBytes).pipe(
    Option.flatMap(ByteSize.toNumber),
    // Not a size: Effect's transport refuses it before anything is read.
    Option.getOrElse(() => 0)
  )

/**
 * Connects with `initialize`, in the version the server answers. Effect's client refuses every
 * answer but the version it asks for, so it is shown that one, and the server the one it named.
 */
const connectLegacy = (
  options: McpConnectOptions,
  closing: Effect.Effect<void, never, Scope.Scope>
) =>
  Effect.gen(function* () {
    const answered = yield* Ref.make(Option.none<string>())

    // The transport names the version it was made with. Until one is agreed there is none to
    // name, and a server may refuse one it does not know; from then on it is the one answered.
    const named = HttpClient.mapRequestEffect(yield* HttpClient.HttpClient, request =>
      Effect.map(
        Ref.get(answered),
        Option.match({
          onNone: () => HttpClientRequest.removeHeader(request, versionHeader),
          onSome: version => HttpClientRequest.setHeader(request, versionHeader, version)
        })
      )
    )

    const transport = yield* McpClient.http({ ...options, protocol: legacy }).pipe(
      Effect.provideService(
        HttpClient.HttpClient,
        readEventStreams(named, { maxEventSize: messageBytes(options), resumes: true })
      )
    )

    yield* closing

    const initialize = (message: McpSchema.JsonRpcRequest) =>
      Effect.gen(function* () {
        const response = yield* transport.request(message)
        const version = answeredVersion(response)

        yield* Ref.set(answered, version)

        return Option.exists(version, name => legacyVersions.has(name))
          ? asLegacy(response)
          : response
      })

    const client = yield* makeWith(options, {
      ...transport,
      request: (message, tool) =>
        message.method === 'initialize' ? initialize(message) : transport.request(message, tool)
    })

    const protocolVersion = Option.flatMap(yield* Ref.get(answered), version =>
      Option.fromUndefinedOr(legacyVersions.get(version))
    )

    return {
      ...client,
      protocolVersion: Option.getOrElse(protocolVersion, () => client.protocolVersion)
    }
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
 * The client also has the methods for a server's events (`McpEventClient`), which Effect's lacks.
 */
export const connectMcp = (options: McpConnectOptions) =>
  Effect.gen(function* () {
    yield* checkUrl(options)
    const { client, onClose } = yield* unawaited(yield* HttpClient.HttpClient)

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
      Effect.catchIf(isLegacyEraEvidence, () =>
        connectLegacy(Struct.omit(options, ['capabilities']), onClose)
      ),
      Effect.provideService(HttpClient.HttpClient, streamCallFiles(sendEventHeaders(client)))
    )
  })

/** `connectMcp` as a layer. Events are under a name of their own, as Effect's has none for them. */
export const layerMcpHttp = (options: McpConnectOptions) =>
  Layer.effectContext(
    Effect.map(connectMcp(options), client =>
      Context.make(McpClient.McpClient, client).pipe(Context.add(McpEventClient, client))
    )
  )
