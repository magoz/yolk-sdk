import {
  Cause,
  Duration,
  Effect,
  Exit,
  Option,
  Predicate,
  Queue,
  Result,
  Stream,
  Struct
} from 'effect'
import * as Schema from 'effect/Schema'
import {
  CLIENT_CAPABILITIES_META_KEY,
  Client as SdkClient,
  fromJsonSchema,
  isInputRequiredResult,
  isJSONRPCRequest,
  isJSONRPCResponse,
  isJSONRPCResultResponse,
  isSpecType,
  mergeCapabilities,
  MissingRequiredClientCapabilityError,
  ProtocolError,
  ProtocolErrorCode,
  SdkError,
  SdkErrorCode,
  SdkHttpError,
  StreamableHTTPClientTransport,
  type CallToolRequestOptions,
  type CallToolRequestParams,
  type CallToolResult,
  type JSONRPCResponse,
  type ClientOptions as SdkClientOptions,
  type ProtocolEra,
  type Tool
} from '@modelcontextprotocol/client'
import { HttpClient } from 'effect/http'
import { ChildProcess } from 'effect/process'
import type { ChildProcessSpawner } from 'effect/process'
import type { ToolFileCapture, ToolResult } from '@yolk-sdk/agent/protocol'
import type {
  McpClientInfo,
  McpLocalServerConfig,
  McpRemoteServerConfig,
  McpSecurityPolicy,
  McpServerConfig
} from './config.ts'
import { defaultMcpClientInfo, defaultMcpSecurityPolicy } from './config.ts'
import {
  decodeMcpInputRequired,
  mcpArgumentsDigest,
  mcpMaxInputRequiredBytes,
  McpPausedTool,
  mcpPausedToolBytes,
  McpToolCallComplete,
  McpToolCallInputRequired,
  toMcpInputResponses,
  type McpElicitationResponses,
  type McpElicitationSupport,
  type McpInputRequired,
  type McpToolCallOutcome,
  type McpWireElicitResult
} from './elicitation.ts'
import { McpClientCapabilityRequiredError, McpError, McpInputRequiredError } from './errors.ts'
import {
  decodeJsonRpcResponse,
  decodeToolCallResult,
  decodeToolsListResult,
  encodeJsonRpcMessage,
  InitializeClientInfo,
  InitializeParams,
  InitializedNotification,
  jsonRpcErrorToMcpError,
  JsonRpcNotification,
  JsonRpcRequest,
  legacyMcpProtocolVersion,
  mcpToolToToolDef,
  mcpToolResult,
  mcpToolResultWithFiles,
  ToolsCallParams,
  type McpToolAnnotations,
  type McpToolExposureResolver,
  type JsonRpcResponse,
  type ToolsListResult
} from './protocol.ts'
import { makeEffectFetch } from './effect-fetch.ts'
import { makeMcpResultFiles, type McpResultFiles, type McpResultFileSink } from './result-files.ts'

const defaultRequestTimeoutMs = 30_000

export type McpClientOptions = {
  readonly clientInfo?: McpClientInfo
  readonly securityPolicy?: McpSecurityPolicy
  readonly timeoutMs?: number
  readonly sdk?: SdkClientOptions
  readonly configureClient?: (client: SdkClient) => void
  /** Code mode exposure of the listed tools' definitions (listing functions only). */
  readonly exposure?: McpToolExposureResolver
  /**
   * Opt-in MCP form elicitation (multi round-trip requests, protocol `2026-07-28`). When set, the
   * remote listing and the resumable call functions declare `elicitation.form` in the per-request
   * `_meta` client capabilities of a modern connection. It is never declared in a legacy
   * `initialize` (legacy elicitation is a server-initiated request the host would have to answer
   * synchronously), and `callRemoteMcpServerTool`, which cannot represent a paused call, never
   * declares it.
   */
  readonly elicitation?: McpElicitationSupport
}

export type McpResolvedTool = {
  readonly serverName: string
  readonly mcpToolName: string
  readonly title?: string | undefined
  readonly outputSchema?: unknown
  readonly annotations?: McpToolAnnotations | undefined
  readonly def: ReturnType<typeof mcpToolToToolDef>
}

const unknownToMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error)

const timeoutMs = (options?: McpClientOptions) => options?.timeoutMs ?? defaultRequestTimeoutMs

const clientInfo = (options?: McpClientOptions) => options?.clientInfo ?? defaultMcpClientInfo

const securityPolicy = (options?: McpClientOptions) =>
  options?.securityPolicy ?? defaultMcpSecurityPolicy

const fail = (server: string, message: string, cause: McpError['cause']) =>
  Effect.fail(new McpError({ server, message, cause }))

const validateRemoteUrl = (config: McpRemoteServerConfig, policy: McpSecurityPolicy) =>
  Effect.gen(function* () {
    const url = yield* Effect.try({
      try: () => new URL(config.url),
      catch: error =>
        new McpError({
          server: config.name,
          message: `Invalid MCP server URL: ${unknownToMessage(error)}`,
          cause: 'validation'
        })
    })

    if (url.protocol === 'https:') {
      return url.toString()
    }

    if (
      policy.allowDevHttpLocalhost &&
      url.protocol === 'http:' &&
      (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]')
    ) {
      return url.toString()
    }

    return yield* fail(config.name, 'Remote MCP requires https: URL', 'security')
  })

const validateLocal = (config: McpLocalServerConfig, policy: McpSecurityPolicy) =>
  Effect.gen(function* () {
    if (!policy.allowLocalServers) {
      return yield* fail(config.name, 'Local MCP servers are disabled by policy', 'security')
    }

    if (config.command.length === 0) {
      return yield* fail(config.name, 'Local MCP command must not be empty', 'validation')
    }
  })

const unwrapResponse = (server: string, response: JsonRpcResponse) =>
  'error' in response
    ? Effect.fail(jsonRpcErrorToMcpError(server, response.error))
    : Effect.succeed(response.result)

const mapUnknownToMcpError =
  (server: string, message: string, cause: McpError['cause']) => (error: unknown) =>
    error instanceof McpError
      ? error
      : new McpError({
          server,
          message: `${message}: ${unknownToMessage(error)}`,
          cause
        })

const findDuplicateToolName = (tools: ReadonlyArray<McpResolvedTool>) => {
  const names = tools.map(tool => tool.def.name)

  return Option.fromNullishOr(names.find((name, index) => names.indexOf(name) !== index))
}

const sdkFailureCause = (error: unknown): McpError['cause'] => {
  if (error instanceof ProtocolError) {
    return 'protocol'
  }

  if (error instanceof SdkError) {
    if (error.code === SdkErrorCode.RequestTimeout) {
      return 'timeout'
    }

    const message = error.message.toLowerCase()

    return message.includes('content type') || message.includes('json') || message.includes('parse')
      ? 'protocol'
      : 'transport'
  }

  return 'transport'
}

const mapSdkError = (server: string, operation: string) => (error: unknown) =>
  error instanceof McpError
    ? error
    : new McpError({
        server,
        message: `${operation}: ${unknownToMessage(error)}`,
        cause: sdkFailureCause(error)
      })

/** How long a closing legacy client waits for its `DELETE` (capped by `timeoutMs`). */
const sessionTerminationTimeoutMs = 2_000

const logSessionTermination = (server: string, outcome: string) =>
  Effect.logDebug('MCP session termination failed; the server will expire the session', {
    server,
    outcome
  })

/** Why ending a session did not settle cleanly (a 404 means it was already gone). */
type SessionEndFailure =
  | { readonly kind: 'gone' }
  | { readonly kind: 'failed'; readonly outcome: string }

const sessionEndFailure = (error: unknown): SessionEndFailure => {
  if (!(error instanceof SdkHttpError)) return { kind: 'failed', outcome: 'transport failure' }

  return error.status === 404
    ? { kind: 'gone' }
    : { kind: 'failed', outcome: `HTTP ${error.status}` }
}

/**
 * Ends the session of a closing legacy-era client. MCP `2025-11-25` basic/transports, "Session
 * Management" item 5: a client that no longer needs a session SHOULD send an HTTP `DELETE` with
 * its `MCP-Session-Id`, and the server MAY answer 405 (it does not let clients end sessions;
 * `terminateSession` accepts that answer). A 404 is accepted silently too: item 3 has a server
 * answer 404 to a session it already ended, and servers that do not route `DELETE` may answer it.
 * Every operation builds its own SDK client, so its session is never needed again. Best effort:
 * bounded by a short timeout (a `DELETE` still in flight is aborted when the client closes), any
 * other failure only logged at debug level with no server text, and the operation's own result
 * unchanged, even when reading the client's state throws (a defect here is logged, never
 * raised). Nothing is sent without a session id (a stateless legacy server issues none), on a
 * modern connection (`2026-07-28` has no sessions), or when the operation was interrupted before
 * closing (the session is left to expire).
 */
const endLegacySession = (
  server: string,
  client: SdkClient,
  transport: StreamableHTTPClientTransport,
  options: McpClientOptions | undefined
): Effect.Effect<void> =>
  Effect.suspend(() =>
    client.getProtocolEra() !== 'legacy' || transport.sessionId === undefined
      ? Effect.void
      : Effect.tryPromise({
          try: () => transport.terminateSession(),
          catch: sessionEndFailure
        }).pipe(
          Effect.timeoutOption(
            Duration.millis(Math.min(sessionTerminationTimeoutMs, timeoutMs(options)))
          ),
          Effect.flatMap(
            Option.match({
              onNone: () => logSessionTermination(server, 'timed out'),
              onSome: () => Effect.void
            })
          ),
          Effect.catch(failure =>
            failure.kind === 'gone' ? Effect.void : logSessionTermination(server, failure.outcome)
          )
        )
  ).pipe(Effect.catchDefect(() => logSessionTermination(server, 'defect')))

/**
 * A rewritten body's own failure (ADR 0021), over the SDK's report of it: an oversized response is
 * `too_large`, a diverted string that is no JSON text `parse`.
 */
const withScanFailure =
  (server: string, files: McpResultFiles | undefined) =>
  (error: McpError): McpError => {
    const failure = files?.failure()

    if (files === undefined || failure === undefined) return error

    return failure === 'too_large'
      ? new McpError({
          server,
          message: `MCP response is over ${files.sink.maxInlineBytes} bytes outside its streamed files`,
          cause: 'too_large'
        })
      : new McpError({ server, message: 'Malformed MCP JSON in a streamed file', cause: 'parse' })
  }

const withRemoteSdkClient = <A>(
  config: McpRemoteServerConfig,
  options: McpClientOptions | undefined,
  run: (client: SdkClient) => Promise<A>,
  files?: McpResultFiles
): Effect.Effect<A, McpError, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const url = yield* validateRemoteUrl(config, securityPolicy(options))
    const http = yield* HttpClient.HttpClient

    const sdkClient = yield* Effect.try({
      try: () => {
        const client = new SdkClient(clientInfo(options), {
          ...options?.sdk,
          versionNegotiation: options?.sdk?.versionNegotiation ?? { mode: 'auto' }
        })

        options?.configureClient?.(client)

        return client
      },
      catch: mapSdkError(config.name, 'Could not configure MCP client')
    })

    const transport = new StreamableHTTPClientTransport(new URL(url), {
      fetch: makeEffectFetch(http, files?.rewrite),
      requestInit: { headers: new Headers(config.headers) }
    })

    return yield* Effect.acquireUseRelease(
      Effect.tryPromise({
        try: () =>
          sdkClient
            .connect(transport, {
              timeout: timeoutMs(options),
              maxTotalTimeout: timeoutMs(options)
            })
            .then(() => sdkClient),
        catch: mapSdkError(config.name, 'Could not connect to MCP server')
      }),
      () =>
        Effect.tryPromise({
          try: () => run(sdkClient),
          catch: mapSdkError(config.name, 'MCP request failed')
        }),
      (_, exit) =>
        // An interrupted operation closes at once: ending its session must never delay that.
        (Exit.hasInterrupts(exit)
          ? Effect.void
          : endLegacySession(config.name, sdkClient, transport, options)
        ).pipe(
          // A failed close is only logged: it never replaces the operation's own result.
          Effect.andThen(
            Effect.tryPromise(() => sdkClient.close()).pipe(
              Effect.catch(() =>
                Effect.logDebug('MCP client close failed; the operation keeps its own result', {
                  server: config.name
                })
              )
            )
          )
        )
    )
  }).pipe(Effect.mapError(withScanFailure(config.name, files)))

const sdkRequestOptions = (options?: McpClientOptions) => ({
  timeout: timeoutMs(options),
  maxTotalTimeout: timeoutMs(options)
})

const ToolArguments = Schema.Record(Schema.String, Schema.Unknown)

type ToolArguments = typeof ToolArguments.Type

const decodeToolArguments = Schema.decodeUnknownEffect(ToolArguments)

const decodeCallArguments = (server: string, params: unknown) =>
  decodeToolArguments(params).pipe(
    Effect.mapError(
      error =>
        new McpError({
          server,
          message: `Invalid tools/call arguments: ${unknownToMessage(error)}`,
          cause: 'validation'
        })
    )
  )

const decodeCallResult = (server: string, result: unknown) =>
  decodeToolCallResult(result).pipe(
    Effect.mapError(
      error =>
        new McpError({
          server,
          message: `Invalid tools/call result: ${unknownToMessage(error)}`,
          cause: 'validation'
        })
    )
  )

/**
 * The per-request `_meta` that declares form elicitation: only on a modern connection, and only
 * when the host opted in. It replaces the SDK's own client-capabilities key, so it carries the
 * host's `sdk.capabilities` too (capabilities registered in `configureClient` are not merged).
 */
const elicitationMeta = (client: SdkClient, options: McpClientOptions | undefined) =>
  options?.elicitation === undefined || client.getProtocolEra() !== 'modern'
    ? undefined
    : {
        [CLIENT_CAPABILITIES_META_KEY]: mergeCapabilities(options.sdk?.capabilities ?? {}, {
          elicitation: { form: {} }
        })
      }

const initializeRequest = (options?: McpClientOptions) => {
  const info = clientInfo(options)

  return JsonRpcRequest.make({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: InitializeParams.make({
      protocolVersion: legacyMcpProtocolVersion,
      capabilities: {},
      clientInfo: InitializeClientInfo.make({ name: info.name, version: info.version })
    })
  })
}

const listToolsRequest = () =>
  JsonRpcRequest.make({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/list'
  })

const callToolRequest = (input: { readonly toolName: string; readonly params: unknown }) =>
  JsonRpcRequest.make({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: ToolsCallParams.make({
      name: input.toolName,
      arguments: input.params
    })
  })

/** One local stdio session that awaits answers between requests (stdin stays open until done). */
type LocalSession = {
  readonly send: (message: JsonRpcRequest | JsonRpcNotification) => Effect.Effect<void, McpError>
  readonly response: (id: JsonRpcResponse['id']) => Effect.Effect<JsonRpcResponse, McpError>
}

/**
 * One line a local server wrote on stdout. MCP `2025-11-25` basic/transports (stdio): every line
 * is one JSON-RPC request, notification, or response, and a server MUST NOT write anything else
 * to stdout. So a line that is none of them breaks the session (a protocol error), but a server's
 * own requests and notifications do not.
 */
type LocalServerMessage =
  | { readonly kind: 'response'; readonly response: JsonRpcResponse }
  | { readonly kind: 'request'; readonly request: JsonRpcRequest }
  | { readonly kind: 'notification' }

const decodeLocalJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))

/**
 * MCP params are an object (basic/index: `params?: { [key: string]: unknown }`), so an inbound
 * request or notification whose `params` is a scalar or an array is malformed; the shared
 * `JsonRpcRequest`/`JsonRpcNotification` schemas leave `params` unknown for outbound use.
 */
const InboundParams = Schema.optional(Schema.Record(Schema.String, Schema.Unknown))

const decodeLocalRequest = Schema.decodeUnknownEffect(
  Schema.Struct({ ...JsonRpcRequest.fields, params: InboundParams })
)

const decodeLocalNotification = Schema.decodeUnknownEffect(
  Schema.Struct({ ...JsonRpcNotification.fields, params: InboundParams })
)

/**
 * Classifies a stdout line by its members, as JSON-RPC 2.0 does: a `method` makes it a request
 * (with an `id`) or a notification (without one), anything else must be a response. A request
 * whose `id` is not a string or a number (MCP forbids `null`) is malformed, not a notification.
 */
const decodeLocalServerMessage = (
  server: string,
  line: string
): Effect.Effect<LocalServerMessage, McpError> => {
  const invalid = (kind: string) => (error: unknown) =>
    new McpError({
      server,
      message: `Invalid MCP JSON-RPC ${kind}: ${String(error)}`,
      cause: 'validation'
    })

  return Effect.gen(function* () {
    const value = yield* decodeLocalJson(line).pipe(
      Effect.mapError(
        error =>
          new McpError({ server, message: `Malformed MCP JSON: ${String(error)}`, cause: 'parse' })
      )
    )

    if (!Predicate.hasProperty(value, 'method')) {
      const response = yield* decodeJsonRpcResponse(value).pipe(
        Effect.mapError(invalid('response'))
      )

      return { kind: 'response', response }
    }

    if (Predicate.hasProperty(value, 'id')) {
      const request = yield* decodeLocalRequest(value).pipe(Effect.mapError(invalid('request')))

      return { kind: 'request', request }
    }

    yield* decodeLocalNotification(value).pipe(Effect.mapError(invalid('notification')))

    return { kind: 'notification' }
  })
}

/** JSON-RPC 2.0 "Method not found". */
const methodNotFoundCode = -32_601

/**
 * The client's answer to a server request. MCP `2025-11-25` basic/utilities/ping: either side may
 * send `ping` at any time (basic/lifecycle: even before `notifications/initialized`), and the
 * receiver MUST respond promptly with an empty result. Every other server-to-client request
 * (`roots/list`, `sampling/createMessage`, `elicitation/create`) needs a client capability, and
 * `initialize` declares none (`capabilities: {}`; basic/lifecycle, "Capability Negotiation"), so
 * it is answered "Method not found" and the session goes on.
 */
const localServerRequestAnswer = (request: JsonRpcRequest): JsonRpcResponse =>
  request.method === 'ping'
    ? { jsonrpc: '2.0', id: request.id, result: {} }
    : {
        jsonrpc: '2.0',
        id: request.id,
        error: { code: methodNotFoundCode, message: 'Method not found' }
      }

const withLocalSession = <A>(
  config: McpLocalServerConfig,
  options: McpClientOptions | undefined,
  run: (session: LocalSession) => Effect.Effect<A, McpError>
): Effect.Effect<A, McpError, ChildProcessSpawner.ChildProcessSpawner> => {
  const command = config.command[0]

  if (!securityPolicy(options).allowLocalServers) {
    return fail(config.name, 'Local MCP servers are disabled by policy', 'security')
  }

  if (command === undefined) {
    return fail(config.name, 'Local MCP command must not be empty', 'validation')
  }

  return Effect.gen(function* () {
    const stdin = yield* Queue.unbounded<string, Cause.Done>()

    const child = yield* ChildProcess.make(command, config.command.slice(1), {
      env: config.environment ?? {},
      extendEnv: false,
      stdin: { stream: Stream.fromQueue(stdin).pipe(Stream.encodeText), endOnDone: true },
      stderr: 'ignore'
    })

    const responses = yield* Queue.unbounded<JsonRpcResponse, McpError | Cause.Done>()

    const write = (message: JsonRpcRequest | JsonRpcNotification | JsonRpcResponse) =>
      encodeJsonRpcMessage(config.name, message).pipe(
        Effect.flatMap(line => Queue.offer(stdin, `${line}\n`)),
        Effect.asVoid
      )

    // Server requests are answered on stdin as they arrive (one after the session ended is
    // dropped: stdin is closed); notifications get no answer (basic/index: the receiver MUST NOT
    // respond) and are ignored; responses are handed to `response`.
    const handle = (message: LocalServerMessage): Effect.Effect<void, McpError> => {
      switch (message.kind) {
        case 'response':
          return Queue.offer(responses, message.response).pipe(Effect.asVoid)
        case 'request':
          return write(localServerRequestAnswer(message.request))
        case 'notification':
          return Effect.void
      }
    }

    yield* child.stdout.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.filter(line => line.length > 0),
      Stream.mapEffect(line => decodeLocalServerMessage(config.name, line)),
      Stream.runForEach(handle),
      Effect.flatMap(() => Queue.end(responses)),
      Effect.catch(error =>
        Queue.fail(
          responses,
          mapUnknownToMcpError(config.name, 'Local MCP request failed', 'transport')(error)
        )
      ),
      Effect.forkScoped
    )

    // Responses may arrive in any order: keep the ones not asked for yet.
    const received = new Map<JsonRpcResponse['id'], JsonRpcResponse>()

    const response = (id: JsonRpcResponse['id']): Effect.Effect<JsonRpcResponse, McpError> =>
      Effect.suspend(() => {
        const found = received.get(id)

        if (found !== undefined) return Effect.succeed(found)

        return Queue.take(responses).pipe(
          Effect.catchIf(Cause.isDone, () =>
            fail(config.name, 'Local MCP did not return expected response', 'protocol')
          ),
          Effect.flatMap(next => {
            received.set(next.id, next)

            return response(id)
          })
        )
      })

    const result = yield* run({ send: write, response })

    yield* Queue.end(stdin)

    return result
  }).pipe(
    Effect.scoped,
    Effect.timeoutOrElse({
      duration: Duration.millis(timeoutMs(options)),
      orElse: () => fail(config.name, 'Local MCP request timed out', 'timeout')
    }),
    Effect.mapError(mapUnknownToMcpError(config.name, 'Local MCP request failed', 'transport'))
  )
}

/**
 * Opens a local session: sends `initialize`, `notifications/initialized`, and `tools/list` at
 * once, fails when `initialize` is answered with an error, and returns the listing's response
 * unread (a call decides what a failed listing means).
 */
const openLocalSession = (
  server: string,
  session: LocalSession,
  options: McpClientOptions | undefined
) =>
  Effect.gen(function* () {
    const initialize = initializeRequest(options)
    const list = listToolsRequest()

    yield* session.send(initialize)
    yield* session.send(
      InitializedNotification.make({ jsonrpc: '2.0', method: 'notifications/initialized' })
    )
    yield* session.send(list)
    yield* session
      .response(initialize.id)
      .pipe(Effect.flatMap(response => unwrapResponse(server, response)))

    return yield* session.response(list.id)
  })

const resolvedMcpTools = (
  config: McpServerConfig,
  listed: ToolsListResult,
  options: McpClientOptions | undefined
) =>
  listed.tools.map(tool => ({
    serverName: config.name,
    mcpToolName: tool.name,
    title: tool.title,
    outputSchema: tool.outputSchema,
    annotations: tool.annotations,
    def:
      options?.exposure === undefined
        ? mcpToolToToolDef({ serverName: config.name, tool })
        : mcpToolToToolDef({ serverName: config.name, tool, exposure: options.exposure })
  }))

export const listRemoteMcpServerTools = (
  config: McpRemoteServerConfig,
  options?: McpClientOptions
): Effect.Effect<ReadonlyArray<McpResolvedTool>, McpError, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    if (config.enabled === false) {
      return []
    }

    const result = yield* withRemoteSdkClient(config, options, client => {
      const meta = elicitationMeta(client, options)

      return client.listTools(
        meta === undefined ? undefined : { _meta: meta },
        sdkRequestOptions(options)
      )
    })

    const listed = yield* decodeToolsListResult(result).pipe(
      Effect.mapError(
        error =>
          new McpError({
            server: config.name,
            message: `Invalid tools/list result: ${unknownToMessage(error)}`,
            cause: 'validation'
          })
      )
    )

    return resolvedMcpTools(config, listed, options)
  })

export const listLocalMcpServerTools = (
  config: McpLocalServerConfig,
  options?: McpClientOptions
): Effect.Effect<
  ReadonlyArray<McpResolvedTool>,
  McpError,
  ChildProcessSpawner.ChildProcessSpawner
> =>
  Effect.gen(function* () {
    if (config.enabled === false) {
      return []
    }

    yield* validateLocal(config, securityPolicy(options))

    const result = yield* withLocalSession(config, options, session =>
      openLocalSession(config.name, session, options).pipe(
        Effect.flatMap(listResponse => unwrapResponse(config.name, listResponse))
      )
    )

    const listed = yield* decodeToolsListResult(result).pipe(
      Effect.mapError(
        error =>
          new McpError({
            server: config.name,
            message: `Invalid tools/list result: ${unknownToMessage(error)}`,
            cause: 'validation'
          })
      )
    )

    return resolvedMcpTools(config, listed, options)
  })

export const listMcpServerTools = (config: McpServerConfig, options?: McpClientOptions) =>
  Effect.gen(function* () {
    if (config.enabled === false) {
      return []
    }

    if (config.type === 'local') {
      return yield* listLocalMcpServerTools(config, options)
    }

    return yield* listRemoteMcpServerTools(config, options)
  })

export type CallMcpServerToolInput = {
  readonly config: McpServerConfig
  readonly mcpToolName: string
  readonly toolCallId: string
  readonly params: unknown
  readonly options?: McpClientOptions
  /**
   * Stores the call's blobs, images and audio as file fields (ADR 0013), for example
   * `makeToolFileCapture({ store })` from `@yolk-sdk/agent/tools`. Defaults to the ambient
   * `ToolFileCapture`, which `resolveTools` provides around every registration; a call made
   * outside one (a HITL route resuming a call, a host calling directly) needs this option, or
   * every file is `FileUnavailable` (`no file store`).
   */
  readonly fileCapture?: ToolFileCapture['Service']
}

export type CallRemoteMcpServerToolInput = Omit<CallMcpServerToolInput, 'config'> & {
  readonly config: McpRemoteServerConfig
  /**
   * Streams the call's large file blocks into the host's storage as the response arrives (ADR
   * 0021): the response is never whole in memory, and each such block is a stored file
   * (`FileStored`). Without it the whole response is held, as before.
   */
  readonly files?: McpResultFileSink | undefined
}

/** The call's streamed files, in the current scope (the call's), when the host gave a sink. */
const callResultFiles = (sink: McpResultFileSink | undefined) =>
  sink === undefined
    ? Effect.succeed(undefined)
    : Effect.flatMap(Effect.scope, scope => makeMcpResultFiles(sink, scope))

export const callRemoteMcpServerTool = (
  input: CallRemoteMcpServerToolInput
): Effect.Effect<ToolResult, McpError, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const args = yield* decodeCallArguments(input.config.name, input.params)
    const files = yield* callResultFiles(input.files)

    const result = yield* withRemoteSdkClient(
      input.config,
      input.options,
      async client => {
        await client.listTools(undefined, sdkRequestOptions(input.options))

        return client.callTool(
          { name: input.mcpToolName, arguments: args },
          sdkRequestOptions(input.options)
        )
      },
      files
    )

    const toolCallResult = yield* decodeCallResult(input.config.name, result)

    return yield* mcpToolResultWithFiles(
      { toolCallId: input.toolCallId, result: toolCallResult, fileCapture: input.fileCapture },
      files
    )
  }).pipe(Effect.scoped)

export type ResumeRemoteMcpServerToolCallInput = CallRemoteMcpServerToolInput & {
  /** The paused call, exactly as the previous step answered it (persisted by the host). */
  readonly inputRequired: McpInputRequired
  /** One decision per elicitation, keyed by `McpFormElicitation.key`. */
  readonly responses: McpElicitationResponses
}

export type McpResumableToolCallError =
  | McpError
  | McpInputRequiredError
  | McpClientCapabilityRequiredError

type RetryParams = {
  inputResponses?: Record<string, McpWireElicitResult>
  requestState?: string
}

/** The first step lists, then calls; a resume calls with the paused tool's definition. */
type ResumableMode =
  | { readonly kind: 'initial' }
  | {
      readonly kind: 'resume'
      readonly retry: RetryParams
      readonly tool: McpPausedTool | undefined
    }

type ResumableStep =
  | {
      readonly kind: 'answered'
      readonly era: ProtocolEra | undefined
      readonly raw: unknown
      readonly tool: McpPausedTool | undefined
    }
  | {
      readonly kind: 'capability_required'
      readonly message: string
      readonly requiredCapabilities: unknown
    }
  | { readonly kind: 'missing_input_required_payload'; readonly message: string }
  | { readonly kind: 'legacy_resume' }
  | {
      readonly kind: 'refused'
      readonly reason: 'malformed' | 'too_large'
      readonly message: string
    }

/** The definition a step calls with, and the one its pause carries; or why there is none. */
type CarriedDefinition =
  | {
      readonly kind: 'ok'
      readonly paused: McpPausedTool | undefined
      readonly definition: Tool | undefined
    }
  | {
      readonly kind: 'refused'
      readonly reason: 'malformed' | 'too_large'
      readonly message: string
    }

const InputRequiredMissingBoth = Schema.Struct({
  violation: Schema.Literal('input-required-missing-both')
})

const isInputRequiredMissingBoth = (error: unknown) =>
  error instanceof SdkError &&
  error.code === SdkErrorCode.InvalidResult &&
  Schema.is(InputRequiredMissingBoth)(error.data)

const decodeRequiredCapabilities = Schema.decodeUnknownOption(
  Schema.Record(Schema.String, Schema.Unknown)
)

const decodePausedTool = Schema.decodeUnknownOption(McpPausedTool)

/** The SDK `Tool` of a persisted definition (`isSpecType` checks it; no cast). */
const sdkToolOf = (tool: McpPausedTool): Tool | undefined => {
  const candidate = {
    name: tool.name,
    inputSchema: tool.inputSchema,
    ...Option.match(Option.fromNullishOr(tool.outputSchema), {
      onNone: () => ({}),
      onSome: outputSchema => ({ outputSchema })
    })
  }

  return isSpecType.Tool(candidate) ? candidate : undefined
}

/**
 * Initial step: the listed tool must be carriable (it decodes, and its JSON fits the bound, which
 * applies to the definition on its own) or the call fails before anything is sent, so a pause is
 * never unrecoverable. Resume: a carried definition must still be a valid MCP tool; it never
 * silently degrades to the minimal definition.
 */
const carriedDefinition = (
  name: string,
  mode: ResumableMode,
  listed: Tool | undefined,
  maxBytes: number
): CarriedDefinition => {
  if (mode.kind === 'resume') {
    if (mode.tool === undefined) return { kind: 'ok', paused: undefined, definition: undefined }

    const definition = sdkToolOf(mode.tool)

    return definition === undefined
      ? {
          kind: 'refused',
          reason: 'malformed',
          message: `The pause's tool definition of ${name} is not a valid MCP tool`
        }
      : { kind: 'ok', paused: mode.tool, definition }
  }

  if (listed === undefined) return { kind: 'ok', paused: undefined, definition: undefined }

  const paused = decodePausedTool(listed)

  if (Option.isNone(paused)) {
    return {
      kind: 'refused',
      reason: 'malformed',
      message: `The listed definition of ${name} cannot be carried in a pause`
    }
  }

  const bytes = mcpPausedToolBytes(paused.value)

  if (Option.isNone(bytes)) {
    return {
      kind: 'refused',
      reason: 'malformed',
      message: `The listed definition of ${name} does not encode as JSON`
    }
  }

  return bytes.value > maxBytes
    ? {
        kind: 'refused',
        reason: 'too_large',
        message: `The listed definition of ${name} is ${bytes.value} bytes; the limit is ${maxBytes}`
      }
    : { kind: 'ok', paused: paused.value, definition: listed }
}

const InputRequiredResultType = Schema.Struct({ resultType: Schema.Literal('input_required') })

/** This invocation's call id and the first response the SDK would match to it (set once). */
type CallCaptureState = {
  callId: Option.Option<string | number>
  response: Option.Option<JSONRPCResponse>
}

/** What the capture saw for the call's `input_required` answer. */
type CapturedInputRequired =
  | { readonly kind: 'captured'; readonly raw: unknown }
  | { readonly kind: 'refused'; readonly message: string }

/** The raw response to the step's `tools/call`, observed on the transport. */
type CallResponseCapture = {
  readonly inputRequired: () => CapturedInputRequired
  /** Puts the transport's `send` and `onmessage` back. */
  readonly restore: () => void
}

/**
 * Captures the raw response to the `tools/call` before the SDK's codec normalises it (the pinned
 * SDK drops a non-string `requestState` and turns non-object `inputRequests` into `{}`, which
 * could make a corrupted pause look valid). Wraps the transport's `send` to learn this
 * invocation's call id (the first `tools/call` sent while installed) and its `onmessage` (which
 * the client set on connect) to keep the response the client resolves the call with: the first
 * one whose id matches under the client's own coercion (`Number(id)`, as `_onresponse` does).
 * Other ids, notifications and later duplicates are ignored; every message is still forwarded
 * unchanged. A matched response whose id is not identical to the sent one (`"1"` for `1`) is
 * refused: the client accepted it, but it is not this call's answer.
 */
const captureCallResponse = (client: SdkClient): CallResponseCapture => {
  const transport = client.transport

  if (transport === undefined) {
    return {
      inputRequired: () => ({ kind: 'refused', message: 'The client has no transport' }),
      restore: () => undefined
    }
  }

  const state: CallCaptureState = { callId: Option.none(), response: Option.none() }
  const forward = transport.onmessage
  const send = transport.send

  transport.send = (message, options) => {
    if (
      Option.isNone(state.callId) &&
      isJSONRPCRequest(message) &&
      message.method === 'tools/call'
    ) {
      state.callId = Option.some(message.id)
    }

    return send.call(transport, message, options)
  }

  transport.onmessage = (message, extra) => {
    if (
      Option.isSome(state.callId) &&
      Option.isNone(state.response) &&
      isJSONRPCResponse(message) &&
      Number(message.id) === Number(state.callId.value)
    ) {
      state.response = Option.some(message)
    }

    forward?.(message, extra)
  }

  return {
    inputRequired: () => {
      const response = Option.getOrUndefined(state.response)

      if (response === undefined || !isJSONRPCResultResponse(response)) {
        return { kind: 'refused', message: 'No input_required response to the call was observed' }
      }

      if (!Option.contains(state.callId, response.id)) {
        return {
          kind: 'refused',
          message: 'The response the client matched to the call does not carry its exact id'
        }
      }

      return Schema.is(InputRequiredResultType)(response.result)
        ? { kind: 'captured', raw: response.result }
        : { kind: 'refused', message: 'The response matched to the call is not input_required' }
    },
    restore: () => {
      transport.send = send
      transport.onmessage = forward
    }
  }
}

/** A definition that keeps the SDK off its response cache when nothing better is known. */
const minimalToolDefinition = (name: string): Tool => ({ name, inputSchema: { type: 'object' } })

type OutputValidator = ReturnType<typeof fromJsonSchema>['~standard']

type JsonSchemaInput = Parameters<typeof fromJsonSchema>[0]

const hasUsableDialect = (
  schema: JsonSchemaInput | Tool['outputSchema']
): schema is JsonSchemaInput =>
  schema !== undefined && !('$schema' in schema && schema.$schema === undefined)

/**
 * Compiles the tool's `outputSchema` before the call, as the SDK does: a schema that does not
 * compile fails the call before anything is sent.
 */
const compileOutputValidator = (
  tool: Tool,
  options: McpClientOptions | undefined
): OutputValidator | undefined => {
  if (tool.outputSchema === undefined) return undefined

  const { $schema: _undefined, ...withoutDialect } = tool.outputSchema

  // The SDK's type for a JSON Schema has no room for a `$schema` that is set to `undefined`. Any
  // other schema goes to the host's validator as it is.
  const schema = hasUsableDialect(tool.outputSchema) ? tool.outputSchema : withoutDialect

  try {
    return fromJsonSchema(schema, options?.sdk?.jsonSchemaValidator)['~standard']
  } catch (error) {
    throw new ProtocolError(
      ProtocolErrorCode.InvalidParams,
      `Tool '${tool.name}' has an invalid outputSchema: ${unknownToMessage(error).slice(0, 200)}`
    )
  }
}

/**
 * The official client validates structured output even when the answer is an `input_required`
 * result (manual mode), and then rejects it. The resumable call therefore always passes the
 * tool without its `outputSchema` as `toolDefinition` (the SDK never reads its response cache)
 * and checks complete results here, with the SDK's rules and the host's `sdk.jsonSchemaValidator`.
 */
const assertStructuredOutput = async (
  toolName: string,
  validator: OutputValidator,
  result: Pick<CallToolResult, 'isError' | 'structuredContent'>
) => {
  if (result.isError === true) return

  if (result.structuredContent === undefined) {
    throw new ProtocolError(
      ProtocolErrorCode.InvalidRequest,
      `Tool ${toolName} has an output schema but did not return structured content`
    )
  }

  const outcome = await Promise.resolve()
    .then(() => validator.validate(result.structuredContent))
    .catch((error: unknown) => {
      throw new ProtocolError(
        ProtocolErrorCode.InvalidParams,
        `Failed to validate structured content: ${unknownToMessage(error)}`
      )
    })

  if (outcome.issues !== undefined) {
    throw new ProtocolError(
      ProtocolErrorCode.InvalidParams,
      `Structured content does not match the tool's output schema: ${outcome.issues
        .map(issue => issue.message)
        .join('; ')}`
    )
  }
}

/**
 * One wire step of a resumable call on a fresh connection. The first step lists, then calls (as
 * `callRemoteMcpServerTool` does). A resume lists nothing: it calls with the definition carried
 * by the pause (or a minimal one) and is re-sent as a new request on a new connection.
 */
const resumableStep = (
  input: CallRemoteMcpServerToolInput,
  args: ToolArguments,
  mode: ResumableMode,
  maxBytes: number,
  files: McpResultFiles | undefined
) =>
  withRemoteSdkClient(
    input.config,
    input.options,
    async (client): Promise<ResumableStep> => {
      const era = client.getProtocolEra()

      if (mode.kind === 'resume' && era !== 'modern') {
        return { kind: 'legacy_resume' }
      }

      const meta = elicitationMeta(client, input.options)

      const listed =
        mode.kind === 'initial'
          ? (
              await client.listTools(
                meta === undefined ? undefined : { _meta: meta },
                sdkRequestOptions(input.options)
              )
            ).tools.find(tool => tool.name === input.mcpToolName)
          : undefined

      const carried = carriedDefinition(input.mcpToolName, mode, listed, maxBytes)

      if (carried.kind === 'refused') return carried

      const { paused, definition } = carried

      const validator =
        definition === undefined ? undefined : compileOutputValidator(definition, input.options)

      // The SDK's neutral `CallToolRequestParams` omits the MRTR retry fields; its 2026-07-28 codec
      // sends them as received (its own auto-fulfilment driver retries the same way).
      const params: CallToolRequestParams & RetryParams = {
        name: input.mcpToolName,
        arguments: { ...args }
      }

      if (meta !== undefined) params._meta = meta

      if (mode.kind === 'resume' && mode.retry.inputResponses !== undefined) {
        params.inputResponses = mode.retry.inputResponses
      }

      if (mode.kind === 'resume' && mode.retry.requestState !== undefined) {
        params.requestState = mode.retry.requestState
      }

      const callOptions: CallToolRequestOptions = {
        ...sdkRequestOptions(input.options),
        allowInputRequired: true,
        toolDefinition:
          definition === undefined
            ? minimalToolDefinition(input.mcpToolName)
            : Struct.omit(definition, ['outputSchema'])
      }

      const capture = captureCallResponse(client)

      try {
        const result = await client.callTool(params, callOptions)

        if (!isInputRequiredResult(result)) {
          if (validator !== undefined) {
            await assertStructuredOutput(input.mcpToolName, validator, result)
          }

          return { kind: 'answered', era, raw: result, tool: paused }
        }

        // Decode the pause as the server sent it, never the SDK's normalised copy.
        const captured = capture.inputRequired()

        return captured.kind === 'captured'
          ? { kind: 'answered', era, raw: captured.raw, tool: paused }
          : { kind: 'refused', reason: 'malformed', message: captured.message }
      } catch (error) {
        if (error instanceof MissingRequiredClientCapabilityError) {
          return {
            kind: 'capability_required',
            message: error.message,
            requiredCapabilities: error.requiredCapabilities
          }
        }

        if (isInputRequiredMissingBoth(error)) {
          return { kind: 'missing_input_required_payload', message: unknownToMessage(error) }
        }

        throw error
      } finally {
        capture.restore()
      }
    },
    files
  )

const resumableOutcome = (
  input: CallRemoteMcpServerToolInput,
  step: ResumableStep,
  argumentsDigest: string,
  files: McpResultFiles | undefined
): Effect.Effect<McpToolCallOutcome, McpResumableToolCallError> => {
  const server = input.config.name

  switch (step.kind) {
    case 'legacy_resume':
      return Effect.fail(
        new McpInputRequiredError({
          server,
          reason: 'unsupported_era',
          message: 'Cannot resume a tool call: the server negotiated a legacy MCP era'
        })
      )
    case 'capability_required':
      return Effect.fail(
        new McpClientCapabilityRequiredError({
          server,
          message: step.message,
          requiredCapabilities: decodeRequiredCapabilities(step.requiredCapabilities).pipe(
            Option.getOrElse(() => ({}))
          )
        })
      )
    case 'missing_input_required_payload':
      return Effect.fail(
        new McpInputRequiredError({ server, reason: 'malformed', message: step.message })
      )
    case 'refused':
      return Effect.fail(
        new McpInputRequiredError({ server, reason: step.reason, message: step.message })
      )
    case 'answered':
      if (isInputRequiredResult(step.raw)) {
        return step.era === 'modern'
          ? decodeMcpInputRequired({
              server,
              raw: step.raw,
              elicitation: input.options?.elicitation,
              binding: { mcpToolName: input.mcpToolName, argumentsDigest, tool: step.tool }
            }).pipe(Effect.map(inputRequired => McpToolCallInputRequired.make({ inputRequired })))
          : Effect.fail(
              new McpInputRequiredError({
                server,
                reason: 'unsupported_era',
                message: 'A legacy-era server answered with an input-required result'
              })
            )
      }

      return decodeCallResult(server, step.raw).pipe(
        Effect.flatMap(result =>
          mcpToolResultWithFiles(
            { toolCallId: input.toolCallId, result, fileCapture: input.fileCapture },
            files
          )
        ),
        Effect.map(result => McpToolCallComplete.make({ result }))
      )
  }
}

const digestCallArguments = (server: string, args: ToolArguments) =>
  mcpArgumentsDigest(args).pipe(
    Effect.mapError(
      error =>
        new McpError({
          server,
          message: `Invalid tools/call arguments: not JSON: ${unknownToMessage(error)}`,
          cause: 'validation'
        })
    )
  )

/**
 * Calls a remote MCP tool and answers a typed outcome instead of blocking on input:
 * `Complete` (the adapted result) or `InputRequired` (a serializable `McpInputRequired` the host
 * persists, decides on, and passes to `resumeRemoteMcpServerToolCall`). Like
 * `callRemoteMcpServerTool`, it lists tools on its own connection before calling; the pause
 * carries the listed definition. Set `options.elicitation` to declare form elicitation; without
 * it a server may refuse a tool that needs confirmation (`McpClientCapabilityRequiredError` for
 * MCP `-32021`, or a tool error result).
 */
export const callRemoteMcpServerToolResumable = (
  input: CallRemoteMcpServerToolInput
): Effect.Effect<McpToolCallOutcome, McpResumableToolCallError, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const maxBytes = yield* mcpMaxInputRequiredBytes({
      server: input.config.name,
      elicitation: input.options?.elicitation
    })

    const args = yield* decodeCallArguments(input.config.name, input.params)
    const argumentsDigest = yield* digestCallArguments(input.config.name, args)
    const files = yield* callResultFiles(input.files)
    const step = yield* resumableStep(input, args, { kind: 'initial' }, maxBytes, files)

    return yield* resumableOutcome(input, step, argumentsDigest, files)
  }).pipe(Effect.scoped)

/**
 * Resumes a paused remote MCP tool call: the same tool call (same `mcpToolName` and `params`,
 * checked against the pause's binding) is re-sent as a new request on a new connection, with the
 * exact `requestState`, the host's decisions as `inputResponses`, and the pause's tool definition
 * (no listing). The server may pause again (`InputRequired`). Fails with `McpInputRequiredError`
 * before sending when the call does not match the pause (`mismatched_resume`) or `responses` do
 * not match the elicitations (`invalid_responses`), and when the server now negotiates a legacy
 * era (`unsupported_era`).
 */
export const resumeRemoteMcpServerToolCall = (
  input: ResumeRemoteMcpServerToolCallInput
): Effect.Effect<McpToolCallOutcome, McpResumableToolCallError, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const server = input.config.name
    const pause = input.inputRequired

    const maxBytes = yield* mcpMaxInputRequiredBytes({
      server,
      elicitation: input.options?.elicitation
    })

    const args = yield* decodeCallArguments(server, input.params)
    const argumentsDigest = yield* digestCallArguments(server, args)

    if (input.mcpToolName !== pause.mcpToolName || argumentsDigest !== pause.argumentsDigest) {
      return yield* Effect.fail(
        new McpInputRequiredError({
          server,
          reason: 'mismatched_resume',
          message:
            input.mcpToolName === pause.mcpToolName
              ? 'The resume sends other arguments than the paused call'
              : `The resume calls ${input.mcpToolName}, but the pause is for ${pause.mcpToolName}`
        })
      )
    }

    const inputResponses = yield* toMcpInputResponses({
      server,
      inputRequired: pause,
      responses: input.responses
    })

    const retry: RetryParams = {}

    if (pause.elicitations.length > 0) retry.inputResponses = inputResponses

    if (pause.requestState !== undefined) retry.requestState = pause.requestState

    const files = yield* callResultFiles(input.files)

    const step = yield* resumableStep(
      input,
      args,
      { kind: 'resume', retry, tool: pause.tool },
      maxBytes,
      files
    )

    return yield* resumableOutcome(input, step, argumentsDigest, files)
  }).pipe(Effect.scoped)

const invalidListing = (server: string, error: unknown) =>
  error instanceof McpError
    ? error
    : new McpError({
        server,
        message: `Invalid tools/list result: ${unknownToMessage(error)}`,
        cause: 'validation'
      })

/**
 * The output validator of a local call, compiled before the call is sent (as the remote calls do):
 * `undefined` when the listed tool has no `outputSchema`; a failure, before anything is sent, when
 * its `outputSchema` is not a usable MCP output schema or does not compile (the remote message).
 * The tool's input schema plays no part (arguments are not validated client side).
 */
const localOutputValidator = (
  input: Omit<CallMcpServerToolInput, 'config'> & { readonly config: McpLocalServerConfig },
  outputSchema: unknown
): Effect.Effect<OutputValidator | undefined, McpError> => {
  const server = input.config.name

  if (outputSchema === undefined) return Effect.succeed(undefined)

  const candidate = { name: input.mcpToolName, inputSchema: { type: 'object' }, outputSchema }

  if (!isSpecType.Tool(candidate)) {
    return fail(server, `Tool '${input.mcpToolName}' has an invalid outputSchema`, 'validation')
  }

  return Effect.try({
    try: () => compileOutputValidator(candidate, input.options),
    catch: error =>
      new McpError({ server, message: unknownToMessage(error).slice(0, 500), cause: 'validation' })
  })
}

/**
 * Calls a local stdio MCP tool in one session, in order: `initialize`, then `tools/list`, awaited
 * and decoded, then the output validator compiled, and only then `tools/call`. So anything that
 * fails before the call (an `initialize` error, an `outputSchema` that is unusable or does not
 * compile) sends no `tools/call`, nor does a broken session (a stdout line that is no JSON-RPC
 * message, an early end before the listing's answer). The server's own requests are answered on
 * the way (`ping` with an empty result, anything else "Method not found") and its notifications
 * ignored. A listing answered with an error or an
 * undecodable result, or one that does not hold the tool (the first page only), does not fail
 * the call: it runs without output validation (a value-free warning is logged;
 * `mcpToolOutputDecoder` still checks the `{ value, files }` envelope). A successful result of a
 * tool with a usable `outputSchema` must carry `structuredContent` that passes it, as on the
 * remote calls (`assertStructuredOutput`).
 */
export const callLocalMcpServerTool = (
  input: Omit<CallMcpServerToolInput, 'config'> & { readonly config: McpLocalServerConfig }
): Effect.Effect<ToolResult, McpError, ChildProcessSpawner.ChildProcessSpawner> =>
  Effect.gen(function* () {
    const server = input.config.name

    const toolCallResult = yield* withLocalSession(input.config, input.options, session =>
      Effect.gen(function* () {
        // A broken session (a line that is no JSON-RPC message, an early end) fails the call
        // before `tools/call`: its answer could not be read either. Only the listing's own
        // failures (an error answer, an undecodable result) let the call run unvalidated.
        const listResponse = yield* openLocalSession(server, session, input.options)

        const listed = yield* unwrapResponse(server, listResponse).pipe(
          Effect.flatMap(decodeToolsListResult),
          Effect.mapError(error => invalidListing(server, error)),
          Effect.map(result => result.tools.find(tool => tool.name === input.mcpToolName)),
          Effect.result
        )

        const tool = Result.isSuccess(listed) ? listed.success : undefined

        if (tool === undefined) {
          yield* Effect.logWarning(
            Result.isFailure(listed)
              ? 'Local MCP tools/list failed; the call runs without output validation'
              : 'Local MCP tool is not in the first tools/list page; the call runs without output validation',
            { server }
          )
        }

        const validator = yield* localOutputValidator(input, tool?.outputSchema)
        const call = callToolRequest({ toolName: input.mcpToolName, params: input.params })

        yield* session.send(call)

        const result = yield* session
          .response(call.id)
          .pipe(Effect.flatMap(response => unwrapResponse(server, response)))

        const decoded = yield* decodeCallResult(server, result)

        if (validator !== undefined) {
          yield* Effect.tryPromise({
            try: () => assertStructuredOutput(input.mcpToolName, validator, decoded),
            catch: error =>
              new McpError({
                server,
                message: unknownToMessage(error).slice(0, 500),
                cause: 'validation'
              })
          })
        }

        return decoded
      })
    )

    return yield* mcpToolResult({
      toolCallId: input.toolCallId,
      result: toolCallResult,
      fileCapture: input.fileCapture
    })
  })

export const callMcpServerTool = (
  input: CallMcpServerToolInput
): Effect.Effect<
  ToolResult,
  McpError,
  ChildProcessSpawner.ChildProcessSpawner | HttpClient.HttpClient
> =>
  input.config.type === 'local'
    ? callLocalMcpServerTool({ ...input, config: input.config })
    : callRemoteMcpServerTool({ ...input, config: input.config })

export const listMcpTools = (configs: ReadonlyArray<McpServerConfig>, options?: McpClientOptions) =>
  Effect.flatMap(
    Effect.forEach(configs, config => listMcpServerTools(config, options)),
    tools => {
      const resolved = tools.flat()
      const duplicate = findDuplicateToolName(resolved)

      if (Option.isSome(duplicate)) {
        return fail('mcp', `Duplicate MCP tool name: ${duplicate.value}`, 'validation')
      }

      return Effect.succeed(resolved)
    }
  )
