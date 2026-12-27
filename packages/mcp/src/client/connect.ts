import { Effect, Layer, Match, Option, Predicate, Ref } from 'effect'
import * as Schema from 'effect/Schema'
import { McpClient, McpClientError, McpProtocol, type McpSchema } from 'effect/ai'
import { HttpClient, HttpClientRequest } from 'effect/http'
import { withBody } from './response-body.ts'
import type { McpResultFiles } from './result-files.ts'
import { resumeEventStreams } from './resumed-stream.ts'

/** What `McpClient.layerHttp` takes, without the protocol: that is what this module finds out. */
export type McpConnectOptions = Omit<Parameters<typeof McpClient.layerHttp>[0], 'protocol'> & {
  /** Streams a call's large files out of its response (`makeMcpResultFiles`). */
  readonly files?: Pick<McpResultFiles, 'rewrite'> | undefined
  /** Lets `http:` through for a server on this computer. Every other address needs `https:`. */
  readonly allowHttpLocalhost?: boolean | undefined
}

const modern = McpProtocol.v2026_07_28

/** The newest version offered to a server of the `initialize` era; it may answer an older one. */
const newestLegacy = McpProtocol.v2025_11_25

const olderProtocols = [McpProtocol.v2025_06_18, McpProtocol.v2025_03_26]

const versionHeader = 'mcp-protocol-version'

const unsupportedProtocolVersion = -32_022

/** Where a listed tool keeps its annotations as the server sent them (`mcpToolHints`). */
export const sentAnnotationsKey = 'dev.yolk/annotations'

const isObject = Schema.is(Schema.Record(Schema.String, Schema.Unknown))

const withSentAnnotations = (tool: unknown) =>
  isObject(tool) && isObject(tool['annotations'])
    ? {
        ...tool,
        _meta: {
          ...(isObject(tool['_meta']) ? tool['_meta'] : {}),
          [sentAnnotationsKey]: tool['annotations']
        }
      }
    : tool

/**
 * Effect's client fills in the hints a server left out, so "destructive" and "not said" read the
 * same. Hosts tell them apart, so what was sent goes along in the tool's `_meta`.
 */
const keepSentAnnotations = (response: McpSchema.JsonRpcResponse): McpSchema.JsonRpcResponse =>
  response.error === undefined &&
  isObject(response.result) &&
  Array.isArray(response.result['tools'])
    ? {
        ...response,
        result: { ...response.result, tools: response.result['tools'].map(withSentAnnotations) }
      }
    : response

const makeWith = (options: McpConnectOptions, transport: McpClient.Transport) =>
  McpClient.make(options).pipe(
    Effect.provideService(McpClient.Transport, {
      ...transport,
      request: (message, tool) =>
        message.method === 'tools/list'
          ? Effect.map(transport.request(message, tool), keepSentAnnotations)
          : transport.request(message, tool)
    })
  )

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
const connectLegacy = (options: McpConnectOptions) =>
  Effect.gen(function* () {
    const answer = yield* Ref.make(Option.none<McpSchema.JsonRpcResponse>())
    const version = Effect.map(Ref.get(answer), Option.flatMap(answeredVersion))

    // The transport names the version it was made with; the session goes on in the one answered.
    const named = HttpClient.mapRequestEffect(yield* HttpClient.HttpClient, request =>
      Effect.map(
        version,
        Option.match({
          onNone: () => request,
          onSome: answered => HttpClientRequest.setHeader(request, versionHeader, answered)
        })
      )
    )

    const transport = yield* McpClient.http({ ...options, protocol: newestLegacy }).pipe(
      Effect.provideService(HttpClient.HttpClient, resumeEventStreams(named))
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
      makeWith(options, {
        ...transport,
        protocol,
        request: (message, tool) =>
          message.method === 'initialize' ? initialize(message) : transport.request(message, tool)
      })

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
    const { files } = options
    const http = yield* HttpClient.HttpClient

    return yield* McpClient.http({ ...options, protocol: modern }).pipe(
      Effect.flatMap(transport => makeWith(options, transport)),
      Effect.catchIf(isLegacyEraEvidence, () => {
        const { capabilities: _modernOnly, ...legacy } = options

        return connectLegacy(legacy)
      }),
      Effect.provideService(
        HttpClient.HttpClient,
        files === undefined
          ? http
          : HttpClient.transform(http, (sent, request) =>
              Effect.map(sent, response =>
                withBody(
                  request,
                  response,
                  files.rewrite(response.headers['content-type'], response.stream)
                )
              )
            )
      )
    )
  })

export const layerMcpHttp = (options: McpConnectOptions) =>
  Layer.effect(McpClient.McpClient, connectMcp(options))
