import { Effect, Layer, Match, Option, Predicate, Ref } from 'effect'
import * as Schema from 'effect/Schema'
import { McpClient, type McpClientError, McpProtocol, type McpSchema } from 'effect/ai'
import { HttpClient, HttpClientRequest } from 'effect/http'

/** What `McpClient.layerHttp` takes, without the protocol: that is what this module finds out. */
export type McpNegotiateOptions = Omit<Parameters<typeof McpClient.layerHttp>[0], 'protocol'>

const modern = McpProtocol.v2026_07_28

/** The newest version offered to a server of the `initialize` era; it may answer an older one. */
const newestLegacy = McpProtocol.v2025_11_25

const olderProtocols = [McpProtocol.v2025_06_18, McpProtocol.v2025_03_26]

const versionHeader = 'mcp-protocol-version'

const unsupportedProtocolVersion = -32_022

const decodeInitialized = Schema.decodeUnknownOption(
  Schema.Struct({ result: Schema.Struct({ protocolVersion: Schema.String }) })
)

const answeredVersion = (response: McpSchema.JsonRpcResponse) =>
  Option.map(decodeInitialized(response), ({ result }) => result.protocolVersion)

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

/**
 * Connects with `initialize` in the version the server answers. Effect's client takes one version
 * and refuses any other answer, so the first try learns the version, and the second goes on in it
 * with the same answer and session: nothing is sent twice.
 */
const connectLegacy = (options: McpNegotiateOptions) =>
  Effect.gen(function* () {
    const answer = yield* Ref.make(Option.none<McpSchema.JsonRpcResponse>())
    const version = Effect.map(Ref.get(answer), Option.flatMap(answeredVersion))

    // The transport names the version it was made with; the session goes on in the one answered.
    const http = HttpClient.mapRequestEffect(yield* HttpClient.HttpClient, request =>
      Effect.map(
        version,
        Option.match({
          onNone: () => request,
          onSome: answered => HttpClientRequest.setHeader(request, versionHeader, answered)
        })
      )
    )

    const transport = yield* McpClient.http({ ...options, protocol: newestLegacy }).pipe(
      Effect.provideService(HttpClient.HttpClient, http)
    )

    const initialize = (message: McpSchema.JsonRpcRequest) =>
      Effect.flatMap(
        Ref.get(answer),
        Option.match({
          onNone: () =>
            Effect.tap(transport.request(message), response =>
              Ref.set(answer, Option.some(response))
            ),
          onSome: Effect.succeed
        })
      )

    const connectAs = (protocol: McpProtocol.ProtocolAdapter<McpClient.ProtocolVersion>) =>
      McpClient.make(options).pipe(
        Effect.provideService(McpClient.Transport, {
          ...transport,
          protocol,
          request: (message, tool) =>
            message.method === 'initialize' ? initialize(message) : transport.request(message, tool)
        })
      )

    return yield* connectAs(newestLegacy).pipe(
      Effect.catch(error =>
        Effect.flatMap(version, answered => {
          const older = olderProtocols.find(({ protocolVersion }) =>
            Option.contains(answered, protocolVersion)
          )

          return older === undefined ? Effect.fail(error) : connectAs(older)
        })
      )
    )
  })

/**
 * Effect's MCP client over Streamable HTTP, in the version the server speaks: `2026-07-28` when it
 * answers `server/discover`, else what it answers to `initialize`. `capabilities` (elicitation and
 * the like) are declared to a modern server alone, as earlier versions have no such continuation.
 *
 * Effect's own `layerHttp` takes the version from its caller. This stands in until it does not.
 */
export const connectMcp = (options: McpNegotiateOptions) =>
  McpClient.http({ ...options, protocol: modern }).pipe(
    Effect.flatMap(transport =>
      McpClient.make(options).pipe(Effect.provideService(McpClient.Transport, transport))
    ),
    Effect.catchIf(isLegacyEraEvidence, () => {
      const { capabilities: _modernOnly, ...legacy } = options

      return connectLegacy(legacy)
    })
  )

export const layerMcpHttp = (options: McpNegotiateOptions) =>
  Layer.effect(McpClient.McpClient, connectMcp(options))
