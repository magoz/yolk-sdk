/**
 * MCP conformance cases for `@yolk-sdk/conformance/runner`.
 *
 * Each case checks one wire claim `@yolk-sdk/mcp/client` relies on, by running the REAL client
 * (`operations.ts`: `layerMcpHttp` and `callMcpTool` over Effect's `McpClient`) against the
 * `McpConformanceTarget`, with the host's `HttpClient` wrapped by the observing client
 * (`makeMcpObservingHttpClient`). The cases send no request of their own. The same cases run
 * against replayed fixtures, an emulator, yolk's own `handleMcpHttpRequest` in-process, or a live
 * server.
 *
 * Every case is a `read`. Safety of the four calling cases (`mcp.modern.stateless`,
 * `mcp.errors.unknown-tool`, `mcp.tools.call-read`, `mcp.tools.call-tool-error`) comes from the
 * observer's fail-closed call gate (`call-gate.ts`): the operation's `tools/call` is forwarded ONLY
 * when every exchange of that operation is fully understood, its own listing is complete, and that
 * listing proves the call safe (the absent tool is not listed; the read tool is marked
 * `readOnlyHint: true`). Anything else, uncertainty included, refuses; a refusal before any
 * forwarded call fails the case's precondition with zero forwarded calls, and a refused client
 * retry after a forwarded call is reported as a retry. Earlier preflight listings stay as friendly
 * early failures.
 *
 * Answers are read with `JSON.parse` semantics (`json.ts`), as the client reads them, so an
 * out-of-range number such as `1e400` is a value, not "not JSON".
 *
 * Mismatch messages and their `expected`/`actual` details carry only structural facts (methods,
 * statuses, counts, positions, codes, enums, host-supplied seeds), never response body text or the
 * target URL. A client failure a case re-raises is reported as the client words it (an
 * `McpClientError` can quote the message of a JSON-RPC error), and the runner sanitizes it
 * (`sanitizeConformanceMessage`).
 *
 * None is observed live yet (`observed` absent = unverified); sub-claims no live run has settled
 * are marked "(unverified: ...)" in their `wire`. `mcp.modern.*` and `mcp.legacy.*` cases apply to
 * one era only: pass them through `selectMcpConformanceCases`.
 *
 * Pinned real-code facts the cases follow (`effect/ai/McpClient` 4.2.2 behind `connectMcp`):
 *
 * - Era negotiation (`connectMcp`, the official client's rules): 401, 403 and 5xx abort; a discover
 *   result with `supportedVersions` and `capabilities` that lists `2026-07-28` selects modern,
 *   whatever it says of `resultType`, `ttlMs` or `cacheScope`; any other discover result, a
 *   JSON-RPC error and any other 4xx fall back to legacy, except `-32022`
 *   (UnsupportedProtocolVersion) whose `data.supported` lists `2026-07-28` (one more probe, if
 *   `data.requested` repeats it) or lists only other modern versions (fatal).
 * - SSE (`readEventStreams`, then Effect's transport): only whole events with data and no `event:`
 *   field or `event: message` are read; priming events and other event types are skipped. The
 *   client stops at the response to its request, so nothing after it is read.
 * - One answer holds one JSON-RPC message: a batch, or a response with another id, fails the
 *   request. A 202 to a request is no answer, and nothing is waited for on another stream.
 * - The client opens no standing `GET`. In the legacy era it asks for the rest of a stream that
 *   ended before its response, after an event with an id, by a `GET` with `last-event-id`
 *   (SEP-1699). The cases do NOT accept that delivery (the call gate treats any GET-delivered
 *   message as uncertainty); their wire texts mark it "(unverified: ...)".
 * - `listTools` follows `nextCursor` and fails on a repeated one, lists nothing without
 *   `capabilities.tools`, and drops tools with an invalid `x-mcp-header` on modern connections and
 *   tools that require task execution on all. It fills in the hints a server left out;
 *   `mcpToolHints` answers what was sent.
 * - `mcp-name` is the tool name through `encodeMcpParamValue` (`=?base64?...?=` for non-ASCII,
 *   padded or sentinel-shaped names).
 * - `callTool` sends a call once, for any name, and enforces no annotation. The operation lists
 *   again on its own connection right before calling, so only that listing can prove a call safe.
 * - A server's `ping` is answered before the client reads on, and a refused answer fails the
 *   request it came with.
 *
 * Opt-in cases (not in `mcpConformanceCases`): `mcp.elicitation.declaration` (a host opt-in) and
 * `mcp.legacy.server-ping` (a server's ping answered by the client: `2025-11-25` lets a server ping
 * but never requires it, and `2026-07-28` removed `ping`).
 *
 * Closing a legacy client that holds a session sends `DELETE` with it (best effort, at most 2 s;
 * basic/transports "Session Management" item 5): `mcp.legacy.session` covers it, and every legacy
 * fixture with a session ends with it.
 *
 * Not covered, because the operations never send them (spec sources in `AGENTS.md`): the client's
 * own `ping`, `resources/*`, `prompts/*`, `completion/*`, `logging/setLevel` (removed in
 * `2026-07-28`), `tasks/*` (no task capability is declared; an extension in `2026-07-28`), and
 * JSON-RPC batches (removed in `2025-06-18`); servers' `notifications/message` are only ignored
 * (the legacy fixtures carry one). URL policy and timeouts are unit tests.
 *
 * @experimental
 */
import { Cause, Effect, Equal, Exit, Match, Option, Predicate } from 'effect'
import * as Schema from 'effect/Schema'
import { McpSchema } from 'effect/ai'
import { HttpClient } from 'effect/http'
import {
  ConformanceMismatch,
  defineConformanceCase,
  expectConformance,
  expectEqual,
  type ConformanceCase
} from '@yolk-sdk/conformance/case'
import { legacyProtocolVersions } from '../client/connect.ts'
import { latestMcpProtocolVersion } from '../client/protocol.ts'
import { mcpToolHints } from '../client/tool-hints.ts'
import type { McpToolHints } from '../client/tool-hints.ts'
import { mcpAuthRejectedLegacyFixture, mcpAuthRejectedModernFixture } from './auth-rejected.ts'
import { mcpCallReadLegacyFixture, mcpCallReadModernFixture } from './call-read.ts'
import { mcpCallToolErrorLegacyFixture, mcpCallToolErrorModernFixture } from './call-tool-error.ts'
import {
  mcpElicitationDeclarationLegacyFixture,
  mcpElicitationDeclarationModernFixture
} from './elicitation-declaration.ts'
import { mcpLegacySessionFixture } from './legacy-session.ts'
import { mcpModernStatelessFixture } from './modern-stateless.ts'
import { mcpServerPingLegacyFixture } from './server-ping.ts'
import {
  mcpNegotiationEraLegacyFixture,
  mcpNegotiationEraModernFixture
} from './negotiation-era.ts'
import {
  makeMcpObservingHttpClient,
  rawListedToolNames,
  type McpObservedExchange,
  type McpObservingOptions
} from './observe.ts'
import {
  mcpResponseEncodingLegacyFixture,
  mcpResponseEncodingModernFixture
} from './response-encoding.ts'
import { callTool, listTools, type ListedTool, type OperationError } from './operations.ts'
import { encodeMcpParamValue } from './param-value.ts'
import { parseWireJson, type Json, type JsonObject } from './json.ts'
import { sseMessagePayloads } from './sse.ts'
import {
  McpConformanceConfig,
  McpConformanceTarget,
  mcpConformanceDefaultAbsentToolName,
  mcpConformanceDefaultInvalidCredentialHeaders,
  type McpConformanceSeedKey,
  type McpConformanceTargetSettings
} from './target.ts'
import { mcpToolsListLegacyFixture, mcpToolsListModernFixture } from './tools-list.ts'
import { mcpUnknownToolLegacyFixture, mcpUnknownToolModernFixture } from './unknown-tool.ts'

export type McpConformanceError = OperationError

/** What every MCP conformance case requires from the host. */
export type McpConformanceRequirements =
  | HttpClient.HttpClient
  | McpConformanceTarget
  | McpConformanceConfig

export type McpConformanceCase = ConformanceCase<McpConformanceError, McpConformanceRequirements>

const protocolVersionKey = 'io.modelcontextprotocol/protocolVersion'

const clientCapabilitiesKey = 'io.modelcontextprotocol/clientCapabilities'

const envelopeKeys = [
  protocolVersionKey,
  'io.modelcontextprotocol/clientInfo',
  'io.modelcontextprotocol/clientCapabilities'
]

/** The JSON-RPC code of UnsupportedProtocolVersion, which the probe classifier treats specially. */
const unsupportedProtocolVersionCode = -32_022

/** The hints the client keeps as sent (`mcpToolHints`). */
const hintNames: ReadonlyArray<keyof McpToolHints> = [
  'readOnlyHint',
  'destructiveHint',
  'idempotentHint',
  'openWorldHint'
]

const mismatch = (message: string) => new ConformanceMismatch({ message })

const requireSeed = <K extends McpConformanceSeedKey>(key: K) =>
  Effect.gen(function* () {
    const seeds = yield* McpConformanceConfig
    const value = seeds[key]

    if (value === undefined) {
      return yield* mismatch(`precondition: McpConformanceConfig.${key} is not configured`)
    }

    return value
  })

const requireEra = (
  target: McpConformanceTargetSettings,
  era: McpConformanceTargetSettings['era']
) =>
  target.era === era
    ? Effect.void
    : Effect.fail(
        mismatch(`precondition: this case needs a ${era} target (see selectMcpConformanceCases)`)
      )

const invalidCredentialHeaders = (target: McpConformanceTargetSettings) =>
  target.invalidCredentialHeaders ?? mcpConformanceDefaultInvalidCredentialHeaders

/** Origin and path of a URL, the form the observer records. */
const urlKey = (url: string): string => {
  if (!URL.canParse(url)) {
    return url
  }

  const parsed = new URL(url)

  return `${parsed.origin}${parsed.pathname}`
}

/**
 * Run a client operation with the host's `HttpClient` wrapped by the observer, keeping its exit so
 * a case can explain a failure from the wire.
 */
const observe = <A, R>(
  effect: Effect.Effect<A, OperationError, R>,
  options: McpObservingOptions = {}
) =>
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient
    const observer = yield* makeMcpObservingHttpClient(http, options)

    const exit = yield* Effect.exit(
      effect.pipe(Effect.provideService(HttpClient.HttpClient, observer.client))
    )

    return { exit, exchanges: yield* observer.exchanges }
  })

/** What a failed operation says of the server's answer: its HTTP status and JSON-RPC code. */
const refusalOf = <A>(exit: Exit.Exit<A, OperationError>) => {
  const none = { status: undefined, code: undefined }

  const error = Exit.isFailure(exit)
    ? Option.getOrUndefined(Cause.findErrorOption(exit.cause))
    : undefined

  return Predicate.isTagged(error, 'McpClientError')
    ? Match.value(error.reason).pipe(
        Match.tag('HttpError', ({ code, status }) => ({ status, code })),
        Match.tag('ProtocolError', ({ code }) => ({ status: undefined, code })),
        Match.orElse(() => none)
      )
    : none
}

// JSON-RPC views of observed exchanges.

const isRecord = (value: Json | undefined): value is JsonObject => Predicate.isObject(value)

const field = (value: Json | undefined, key: string): Json | undefined =>
  isRecord(value) ? value[key] : undefined

const rpcMethod = (exchange: McpObservedExchange): string | undefined => {
  const method = field(exchange.requestBody, 'method')

  return Predicate.isString(method) ? method : undefined
}

const rpcId = (exchange: McpObservedExchange): string | number | undefined => {
  const id = field(exchange.requestBody, 'id')

  return Predicate.isString(id) || Predicate.isNumber(id) ? id : undefined
}

const rpcParams = (exchange: McpObservedExchange): JsonObject | undefined => {
  const params = field(exchange.requestBody, 'params')

  return isRecord(params) ? params : undefined
}

/**
 * Whether an observed request is a client-sent JSON-RPC response: an id, no `method`, and a
 * `result` or `error` member (the client's answer to a server request such as `ping`).
 */
const isClientResponse = (exchange: McpObservedExchange): boolean =>
  rpcMethod(exchange) === undefined &&
  rpcId(exchange) !== undefined &&
  isRecord(exchange.requestBody) &&
  ('result' in exchange.requestBody || 'error' in exchange.requestBody)

const parseJson = parseWireJson

/** The JSON-RPC messages an answer holds (a JSON body, or the JSON message events of SSE). */
const answerMessages = (exchange: McpObservedExchange): ReadonlyArray<Json> => {
  const body = exchange.responseBody

  if (body === undefined || body.length === 0) {
    return []
  }

  if (exchange.mediaType === 'text/event-stream') {
    return sseMessagePayloads(body).flatMap(payload => Option.toArray(parseJson(payload)))
  }

  return Option.match(parseJson(body), {
    onNone: () => [],
    onSome: (value): ReadonlyArray<Json> => (Array.isArray(value) ? value : [value])
  })
}

const isResponseTo = (message: Json | undefined, id: string | number | undefined): boolean =>
  isRecord(message) &&
  id !== undefined &&
  message['id'] === id &&
  ('result' in message || 'error' in message)

/** The JSON-RPC response to the exchange's request, when its answer holds one. */
const answerTo = (exchange: McpObservedExchange | undefined): JsonObject | undefined => {
  if (exchange === undefined) {
    return undefined
  }

  const id = rpcId(exchange)
  const found = answerMessages(exchange).find(message => isResponseTo(message, id))

  return isRecord(found) ? found : undefined
}

/**
 * The `result` member of the response: `none` when the response has no `result` member,
 * `invalid` when it has one that is not an object (for example `null`), else the object.
 */
type ResultMember =
  | { readonly kind: 'none' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'object'; readonly value: JsonObject }

const resultMemberOf = (exchange: McpObservedExchange | undefined): ResultMember => {
  const answer = answerTo(exchange)

  if (answer === undefined || !('result' in answer)) {
    return { kind: 'none' }
  }

  const result = answer['result']

  return isRecord(result) ? { kind: 'object', value: result } : { kind: 'invalid' }
}

const resultOf = (exchange: McpObservedExchange | undefined): JsonObject | undefined => {
  const member = resultMemberOf(exchange)

  return member.kind === 'object' ? member.value : undefined
}

const errorOf = (exchange: McpObservedExchange | undefined): JsonObject | undefined => {
  const error = field(answerTo(exchange), 'error')

  return isRecord(error) ? error : undefined
}

const errorCodeOf = (exchange: McpObservedExchange | undefined): number | undefined => {
  const code = errorOf(exchange)?.['code']

  return Predicate.isNumber(code) ? code : undefined
}

const byMethod = (exchanges: ReadonlyArray<McpObservedExchange>, method: string) =>
  exchanges.filter(exchange => rpcMethod(exchange) === method)

/** `METHOD rpc-method` of an exchange, for messages (never a header or body value). */
const labelOf = (exchange: McpObservedExchange): string =>
  `${exchange.method} ${rpcMethod(exchange) ?? '(no JSON-RPC method)'}`

/** Fail when the response to `exchange` has a `result` member that is not an object. */
const expectValidResult = (exchange: McpObservedExchange) =>
  expectConformance(
    resultMemberOf(exchange).kind !== 'invalid',
    `expected the result of ${labelOf(exchange)} to be an object`
  )

const toolName = (tool: Json): string | undefined => {
  const name = field(tool, 'name')

  return Predicate.isString(name) ? name : undefined
}

/**
 * The precondition of the call cases, checked through the real listing before any tools/call:
 * the listing marks the tool `readOnlyHint: true`. Returns the listed tool.
 */
const requireReadOnlyTool = (target: McpConformanceTargetSettings, name: string) =>
  Effect.gen(function* () {
    const listed = (yield* listTools(target)).find(({ tool }) => tool.name === name)

    if (listed === undefined) {
      return yield* mismatch('precondition: the listing does not contain readTool')
    }

    if (mcpToolHints(listed.tool).readOnlyHint !== true) {
      return yield* mismatch('precondition: the listing does not mark readTool readOnlyHint: true')
    }

    return listed.tool
  })

const absentToolPrecondition = 'precondition: the listing contains absentToolName'

/**
 * Fail the precondition, before any tools/call, when a raw wire listing (before the client
 * filters anything) names `name`.
 */
const requireAbsent = (exchanges: ReadonlyArray<McpObservedExchange>, name: string) =>
  rawListedToolNames(exchanges).includes(name)
    ? Effect.fail(mismatch(absentToolPrecondition))
    : Effect.void

/**
 * Fail when the call gate refused to forward a tools/call of the operation (see `call-gate.ts`).
 * When no tools/call was forwarded before the refusal, the operation's own listing did not prove
 * the call safe, or something on the wire was not fully understood: a precondition failure with
 * zero forwarded calls. When a forwarded tools/call precedes the refusal, the client retried the
 * call and the gate refused the
 * retry: one call WAS forwarded, so that is reported distinctly, not as a precondition.
 */
const expectNotRefused = (exchanges: ReadonlyArray<McpObservedExchange>) => {
  const index = exchanges.findIndex(exchange => exchange.refused !== undefined)
  const refused = exchanges[index]?.refused

  if (refused === undefined) {
    return Effect.void
  }

  const forwardedBefore = exchanges
    .slice(0, index)
    .some(exchange => rpcMethod(exchange) === 'tools/call')

  return Effect.fail(
    mismatch(
      forwardedBefore
        ? `expected one tools/call per operation: the client retried tools/call after a forwarded call, and the observer refused the retry (${refused})`
        : `precondition: the call operation's own wire evidence does not prove the call safe (${refused}); the observer did not forward tools/call`
    )
  )
}

// The era probe, classified as the client's negotiation classifies it.

type ProbeVerdict =
  | 'unanswered'
  | 'refused'
  | 'server-error'
  | 'modern'
  | 'legacy'
  | 'corrective'
  | 'unsupported'

/** The JSON-RPC error in a probe answer, whatever its id: the client reads an error body whole. */
const probeError = (probe: McpObservedExchange): JsonObject | undefined => {
  const found = answerMessages(probe).find(
    message => isRecord(message) && isRecord(message['error'])
  )

  const error = field(found, 'error')

  return isRecord(error) && Predicate.isNumber(error['code']) ? error : undefined
}

const stringList = (value: Json | undefined): ReadonlyArray<string> | undefined =>
  Array.isArray(value) && value.every(Predicate.isString)
    ? value.filter(Predicate.isString)
    : undefined

/** Only -32022 with a usable `data.supported` is special. */
const classifyProbeError = (error: JsonObject): ProbeVerdict => {
  if (error['code'] !== unsupportedProtocolVersionCode) {
    return 'legacy'
  }

  const supported = stringList(field(error['data'], 'supported'))

  if (supported === undefined || supported.length === 0) {
    return 'legacy'
  }

  if (supported.includes(latestMcpProtocolVersion)) {
    return 'corrective'
  }

  return supported.some(version => version >= latestMcpProtocolVersion) ? 'unsupported' : 'legacy'
}

const Discovery = Schema.Struct({
  supportedVersions: Schema.Array(Schema.String),
  capabilities: McpSchema.ServerCapabilities,
  instructions: Schema.optional(Schema.String)
})

/**
 * Whether the client takes a discover result for one (`connectMcp`): it needs the versions and the
 * capabilities, and does without a proper `resultType`, `ttlMs` or `cacheScope`.
 */
const isValidDiscoverResult = Schema.is(Schema.toEncoded(Discovery))

/** What one observed probe tells the client (of the modern era it speaks only `2026-07-28`). */
const classifyProbe = (probe: McpObservedExchange): ProbeVerdict => {
  const status = probe.status

  if (status === undefined) {
    return 'unanswered'
  }

  if (status === 401 || status === 403) {
    return 'refused'
  }

  if (status >= 500) {
    return 'server-error'
  }

  const error = probeError(probe)

  if (error !== undefined) {
    return classifyProbeError(error)
  }

  const result = resultOf(probe)
  const supported = stringList(field(result, 'supportedVersions'))

  // A 2xx discover result the client cannot read or that lacks its modern version, and any other
  // 4xx answer, fall back to legacy.
  return status < 300 &&
    isValidDiscoverResult(result) &&
    supported?.includes(latestMcpProtocolVersion) === true
    ? 'modern'
    : 'legacy'
}

/** Why a final probe verdict cannot select an era, or `undefined` when it selects one. */
const verdictFailure = (verdict: ProbeVerdict): string | undefined => {
  switch (verdict) {
    case 'refused':
      return 'expected the era probe to be accepted (401/403: check the target credential)'
    case 'server-error':
      return 'expected the era probe never to be answered 5xx'
    case 'unsupported':
      return 'expected the era probe not to answer UnsupportedProtocolVersion (-32022) listing only modern versions this client does not speak'
    case 'corrective':
      return 'expected the corrective probe retry to settle the era'
    case 'unanswered':
      return 'expected the era probe to be answered'
    case 'modern':
    case 'legacy':
      return undefined
  }
}

export const mcpNegotiationEraCase: McpConformanceCase = defineConformanceCase({
  id: 'mcp.negotiation.era',
  title: 'the era probe selects the target era and is never answered 5xx',
  safety: 'read',
  docs: 'The client (`connectMcp`) opens every operation with POST `server/discover` carrying the `_meta` envelope (`io.modelcontextprotocol/protocolVersion`, `clientInfo`, `clientCapabilities`) and the `mcp-protocol-version: 2026-07-28` and `mcp-method` headers. It reads the answer by the rules of the official client: 401, 403 and 5xx abort; a discover result with versions and capabilities that lists `2026-07-28` selects modern; any other discover result (one without `capabilities`, or one with no mutually supported modern version) falls back to legacy; a JSON-RPC error, or a 4xx without one, falls back to legacy, except -32022 UnsupportedProtocolVersion, whose `data.supported` either lists `2026-07-28` (one corrective retry of the probe, if `data.requested` repeats that version) or lists only other modern versions (fatal).',
  wire: 'The first request to the target URL is POST `server/discover` with the three `_meta` envelope keys, `mcp-protocol-version: 2026-07-28` and `mcp-method: server/discover`. Classified as the client classifies it, the final probe answer selects `target.era`: modern (a 2xx discover result with versions and capabilities whose `supportedVersions` lists `2026-07-28`, which must equal `target.protocolVersion`) or legacy (an invalid discover result or one without that version, a JSON-RPC error other than a modern -32022, or a 4xx other than 401/403). It is never a 5xx, 401 or 403, never a -32022 listing only other modern versions, and at most one corrective -32022 precedes it. The client then proceeds in that era (the next request is an enveloped tools/list, or `initialize`).',
  fixtures: [mcpNegotiationEraModernFixture.id, mcpNegotiationEraLegacyFixture.id],
  run: Effect.gen(function* () {
    const target = yield* McpConformanceTarget

    const { exit, exchanges } = yield* observe(listTools(target))

    const probeCount = exchanges.findIndex(exchange => rpcMethod(exchange) !== 'server/discover')
    const probes = exchanges.slice(0, probeCount === -1 ? exchanges.length : probeCount)
    const [probe] = probes
    const last = probes.at(-1)
    const next = exchanges[probes.length]

    if (probe === undefined || last === undefined) {
      return Exit.isFailure(exit)
        ? yield* Effect.failCause(exit.cause)
        : yield* mismatch('expected the client to send the era probe')
    }

    // An unanswered probe (a timeout or a dropped connection) is the client's failure: report it.
    if (last.status === undefined && Exit.isFailure(exit)) {
      return yield* Effect.failCause(exit.cause)
    }

    yield* expectConformance(
      probe.method === 'POST' && probe.url === urlKey(target.url),
      'expected the first request to be POST server/discover to the target URL'
    )

    for (const sent of probes) {
      const meta = field(rpcParams(sent), '_meta')

      yield* expectConformance(
        envelopeKeys.every(key => field(meta, key) !== undefined) &&
          field(meta, protocolVersionKey) === latestMcpProtocolVersion,
        'expected the era probe to carry the _meta envelope for 2026-07-28'
      )
      yield* expectEqual(
        [
          sent.requestHeaders['mcp-protocol-version'] ?? null,
          sent.requestHeaders['mcp-method'] ?? null
        ],
        [latestMcpProtocolVersion, 'server/discover'],
        'expected the era probe headers mcp-protocol-version: 2026-07-28 and mcp-method: server/discover'
      )
    }

    const verdicts = probes.map(classifyProbe)
    const final = verdicts.at(-1) ?? 'unanswered'

    yield* expectConformance(
      verdicts.slice(0, -1).every(verdict => verdict === 'corrective') && verdicts.length <= 2,
      'expected at most one corrective probe retry before the era is settled'
    )

    const message = verdictFailure(final)

    if (message !== undefined) {
      return yield* mismatch(message)
    }

    yield* expectEqual(
      final,
      target.era,
      `expected the era probe answer to select the ${target.era} era`
    )

    if (final === 'modern') {
      yield* expectEqual(
        latestMcpProtocolVersion,
        target.protocolVersion,
        'expected the modern version the probe selects to equal target.protocolVersion'
      )
    }

    const nextEra =
      next === undefined
        ? 'none'
        : rpcMethod(next) === 'initialize'
          ? 'legacy'
          : field(field(rpcParams(next), '_meta'), protocolVersionKey) === target.protocolVersion
            ? 'modern'
            : 'neither'

    yield* expectEqual(
      nextEra,
      target.era,
      `expected the client to continue in the ${target.era} era after the probe`
    )

    if (Exit.isFailure(exit)) {
      return yield* Effect.failCause(exit.cause)
    }
  })
})

export const mcpModernStatelessCase: McpConformanceCase = defineConformanceCase({
  id: 'mcp.modern.stateless',
  title: 'modern requests carry the routing headers, answers carry no session, results complete',
  safety: 'read',
  docs: 'In the modern era the client is stateless: it makes one connection per operation, sends the `_meta` envelope and mirrors it into `mcp-protocol-version` and `mcp-method` headers on every request (and `mcp-name`, the tool name through `encodeMcpParamValue`, on tools/call), and never reads or echoes a session id. `2026-07-28` requires `resultType: "complete"` on results; the client takes one without it for complete.',
  wire: 'Over a listing and, once that raw wire listing confirms `absentToolName` is absent (a precondition), a tools/call of it, forwarded only when the call gate holds positive evidence from the call operation\'s own complete listing (precondition otherwise, with zero forwarded calls) (its answer is checked by `mcp.errors.unknown-tool`): no answer carries `mcp-session-id`. Every request is a POST whose body carries the `_meta` envelope for `target.protocolVersion`, with `mcp-protocol-version: 2026-07-28` and `mcp-method` equal to the body method; tools/call also carries `mcp-name` equal to `encodeMcpParamValue(name)`. Every JSON-RPC `result` is an object carrying `resultType: "complete"`. The call either succeeds or fails only with the server\'s JSON-RPC error (`McpClientError` carrying its code).',
  fixtures: [mcpModernStatelessFixture.id],
  run: Effect.gen(function* () {
    const target = yield* McpConformanceTarget
    const seeds = yield* McpConformanceConfig
    const absentToolName = seeds.absentToolName ?? mcpConformanceDefaultAbsentToolName

    yield* requireEra(target, 'modern')

    const listing = yield* observe(listTools(target))

    if (Exit.isFailure(listing.exit)) {
      return yield* Effect.failCause(listing.exit.cause)
    }

    yield* requireAbsent(listing.exchanges, absentToolName)

    const call = yield* observe(callTool(target, { name: absentToolName, arguments: {} }), {
      callGate: { kind: 'absent', name: absentToolName }
    })

    yield* expectNotRefused(call.exchanges)

    const exchanges = [...listing.exchanges, ...call.exchanges]
    const calls = byMethod(exchanges, 'tools/call')

    yield* expectConformance(calls.length === 1, 'expected the client to send one tools/call')

    for (const exchange of exchanges) {
      const label = labelOf(exchange)
      const method = rpcMethod(exchange)
      const headers = exchange.requestHeaders

      yield* expectConformance(
        exchange.responseSession === undefined,
        `expected no mcp-session-id on the answer to ${label}`
      )
      yield* expectConformance(
        exchange.method === 'POST' && method !== undefined,
        `expected every modern request to be a JSON-RPC POST (${label})`
      )
      yield* expectConformance(
        field(field(rpcParams(exchange), '_meta'), protocolVersionKey) === target.protocolVersion,
        `expected the _meta envelope for ${target.protocolVersion} on ${label}`
      )
      yield* expectConformance(
        headers['mcp-protocol-version'] === target.protocolVersion,
        `expected mcp-protocol-version: ${target.protocolVersion} on ${label}`
      )
      yield* expectConformance(
        headers['mcp-method'] === method,
        `expected mcp-method to equal the body method on ${label}`
      )

      if (method === 'tools/call') {
        const name = field(rpcParams(exchange), 'name')

        yield* expectConformance(
          Predicate.isString(name) && headers['mcp-name'] === encodeMcpParamValue(name),
          'expected mcp-name to equal the encoded tool name on tools/call'
        )
      }

      yield* expectValidResult(exchange)

      const result = resultOf(exchange)

      if (result !== undefined) {
        yield* expectConformance(
          result['resultType'] === 'complete',
          `expected resultType: "complete" on the result of ${label}`
        )
      }
    }

    const { code } = refusalOf(call.exit)

    if (Exit.isFailure(call.exit) && !(code !== undefined && code === errorCodeOf(calls[0]))) {
      return yield* Effect.failCause(call.exit.cause)
    }
  })
})

export const mcpLegacySessionCase: McpConformanceCase = defineConformanceCase({
  id: 'mcp.legacy.session',
  title:
    'the legacy handshake issues a usable session, acknowledges initialized with 202, and the client ends the session',
  safety: 'read',
  docs: 'In the legacy era the client sends `initialize` with protocolVersion `2025-11-25`, reads the `mcp-session-id` answer header, sends `notifications/initialized`, and echoes the session id and `mcp-protocol-version` on every later request. Each operation is its own connection, so the client no longer needs the session when it closes: it sends `DELETE` with the session id (MCP `2025-11-25` basic/transports, "Session Management" item 5: a client SHOULD; the server MAY answer 405, and a 404 means the session is already gone), awaited but best effort with a short timeout (at most 2 s), never changing the operation\'s result. Without a session id, or when the operation was interrupted, it sends none.',
  wire: "`initialize` answers a `protocolVersion` the client supports (and equal to `target.protocolVersion`) with `capabilities.tools`. Any issued `mcp-session-id` is visible ASCII, is echoed on every later request, and is accepted (the listing succeeds). `notifications/initialized` gets 202 with an empty body. The client opens no standing `GET`; one that asks for the rest of a cut stream gets 405 or an event stream. With a session issued, the client sends exactly one `DELETE` to the target URL, after its last POST, carrying the session id; the server answers it 2xx (the session ended), 404 (the session is already gone: a server MUST answer 404 to a session it ended, and some servers that do not route `DELETE` answer it too) or 405 (it does not let clients end sessions) within the client's termination timeout (no answer is no evidence, and fails). Without one, the client sends no `DELETE`.",
  fixtures: [mcpLegacySessionFixture.id],
  run: Effect.gen(function* () {
    const target = yield* McpConformanceTarget

    yield* requireEra(target, 'legacy')

    const { exit, exchanges } = yield* observe(listTools(target))

    const initializeIndex = exchanges.findIndex(exchange => rpcMethod(exchange) === 'initialize')
    const initialize = exchanges[initializeIndex]

    if (initialize === undefined) {
      return Exit.isFailure(exit)
        ? yield* Effect.failCause(exit.cause)
        : yield* mismatch('expected the client to send initialize')
    }

    // No answer to read (a dropped connection, a timeout): report the client's failure.
    if (answerTo(initialize) === undefined && Exit.isFailure(exit)) {
      return yield* Effect.failCause(exit.cause)
    }

    const result = resultOf(initialize)
    const protocolVersion = field(result, 'protocolVersion')

    yield* expectConformance(
      Predicate.isString(protocolVersion) && legacyProtocolVersions.includes(protocolVersion),
      'expected initialize to answer a protocolVersion the client supports',
      { expected: [...legacyProtocolVersions] }
    )
    yield* expectConformance(
      protocolVersion === target.protocolVersion,
      'expected initialize to answer target.protocolVersion'
    )
    yield* expectConformance(
      isRecord(field(field(result, 'capabilities'), 'tools')),
      'expected initialize to answer capabilities.tools'
    )

    const session = initialize.responseSession

    yield* expectConformance(
      session === undefined || session.visibleAscii,
      'expected the issued mcp-session-id to be visible ASCII'
    )

    for (const later of exchanges.slice(initializeIndex + 1)) {
      yield* expectConformance(
        later.requestSession?.id === session?.id,
        session === undefined
          ? `expected no mcp-session-id on ${labelOf(later)} (none was issued)`
          : `expected the issued session id echoed on ${labelOf(later)}`
      )
    }

    const [initialized] = byMethod(exchanges, 'notifications/initialized')

    yield* expectConformance(
      initialized !== undefined,
      'expected the client to send notifications/initialized'
    )
    yield* expectEqual(
      [initialized?.status ?? null, initialized?.responseBody?.length ?? null],
      [202, 0],
      'expected notifications/initialized to get 202 with an empty body ([status, body length])'
    )

    for (const get of exchanges.filter(exchange => exchange.method === 'GET')) {
      yield* expectConformance(
        get.status === undefined ||
          get.status === 405 ||
          (get.status === 200 && get.mediaType === 'text/event-stream'),
        'expected a GET to get 405 or an event stream',
        { actual: get.status ?? null }
      )
    }

    if (Exit.isFailure(exit)) {
      return yield* Effect.failCause(exit.cause)
    }

    // The session end (basic/transports, "Session Management" item 5); its session echo is
    // checked above with every later request.
    const deletes = exchanges.filter(exchange => exchange.method === 'DELETE')

    if (session === undefined) {
      return yield* expectEqual(
        deletes.length,
        0,
        'expected no DELETE when initialize issued no session id'
      )
    }

    yield* expectEqual(
      deletes.length,
      1,
      'expected the client to end the issued session with one DELETE'
    )

    const [end] = deletes

    if (end === undefined) {
      return
    }

    yield* expectConformance(
      end.url === urlKey(target.url) &&
        exchanges.indexOf(end) > exchanges.map(exchange => exchange.method).lastIndexOf('POST'),
      'expected the DELETE to go to the target URL after the last POST'
    )

    // No status is no evidence: the observer records the request before the transport answers,
    // and the client gives up on the DELETE after its short timeout without failing.
    yield* expectConformance(
      end.status !== undefined,
      "expected the server to answer the DELETE (no answer was observed: a transport failure, or the client's termination timeout)"
    )
    yield* expectConformance(
      end.status === undefined ||
        (end.status >= 200 && end.status < 300) ||
        end.status === 404 ||
        end.status === 405,
      'expected the DELETE to be answered 2xx (the session ended), 404 (it was already gone) or 405 (the server does not let clients end sessions)',
      { actual: end.status ?? null }
    )
  })
})

export const mcpResponseEncodingCase: McpConformanceCase = defineConformanceCase({
  id: 'mcp.transport.response-encoding',
  title: 'answers are JSON or an SSE stream holding the response once; 202 has no body',
  safety: 'read',
  docs: 'The client dispatches on `content-type`: `application/json` holds the response; `text/event-stream` is read event by event as it arrives (`readEventStreams`, then the transport of Effect), only completed events, skipping events with empty data (priming events) and events whose `event:` is neither absent nor `message`, and ignoring notifications before the response. It stops at the response, so a stream that ends late, or never, costs it nothing; a stream that never brings the response fails at the request timeout. A 202 body is discarded.',
  wire: 'Over a listing, every 2xx answer to a JSON-RPC request is `application/json` or `text/event-stream`. A JSON answer holds the response with the request id. An SSE answer, as far as it arrived by the time the client had its response, holds among the events the client reads (completed, non-empty data, no `event:` or `event: message`; an unterminated final block is not an event) the response with the request id exactly once, every one of them JSON; priming events, other event types, and notifications are allowed (unverified: that live servers send any). A 202 answering a POST has an empty body (a client-sent response, such as the answer to a server ping, is no request: only a 202 answering it is checked, so this case does not flag one answered 200 with a body; the opt-in `mcp.legacy.server-ping` requires its empty 202). Each response arrives on its own POST answer (unverified: SEP-1699 resumption, where the server primes, closes the POST stream and delivers the response on a `last-event-id` GET, is not accepted, although the client accepts it).',
  fixtures: [mcpResponseEncodingModernFixture.id, mcpResponseEncodingLegacyFixture.id],
  run: Effect.gen(function* () {
    const target = yield* McpConformanceTarget

    const { exit, exchanges } = yield* observe(listTools(target))

    for (const exchange of exchanges) {
      const label = labelOf(exchange)
      const status = exchange.status

      // basic/transports items 3 and 4: a POSTed notification or response accepted with 202 has
      // no body. Nothing constrains the 202 of another method (the session-ending DELETE).
      if (status === 202 && exchange.method === 'POST') {
        yield* expectConformance(
          exchange.responseBody === '',
          `expected 202 with no body (${label})`,
          { actual: exchange.responseBody?.length ?? null }
        )
      }

      const id = rpcId(exchange)

      // Only requests have answers to check: a notification has no id, and a client-sent response
      // (to a server ping) is no request (only a 202 answering it is checked, above; the opt-in
      // `mcp.legacy.server-ping` requires that 202).
      if (
        id === undefined ||
        isClientResponse(exchange) ||
        status === undefined ||
        status < 200 ||
        status >= 300
      ) {
        continue
      }

      yield* expectConformance(
        exchange.mediaType === 'application/json' || exchange.mediaType === 'text/event-stream',
        `expected the answer to ${label} to be application/json or text/event-stream`
      )

      const messages =
        exchange.mediaType === 'text/event-stream'
          ? sseMessagePayloads(exchange.responseBody ?? '').map(payload =>
              Option.getOrUndefined(parseJson(payload))
            )
          : []

      yield* expectConformance(
        messages.every(message => message !== undefined),
        `expected every message event of the answer to ${label} to be JSON`
      )

      if (
        exchange.responseBody === undefined ||
        (exchange.responseOpen === true && answerTo(exchange) === undefined)
      ) {
        // The response never came (the client then fails at its timeout): report that failure.
        return Exit.isFailure(exit)
          ? yield* Effect.failCause(exit.cause)
          : yield* mismatch(`expected the answer to ${label} to bring its response`)
      }

      if (exchange.mediaType === 'text/event-stream') {
        yield* expectEqual(
          messages.filter(message => isResponseTo(message, id)).length,
          1,
          `expected the event stream answering ${label} to hold its response once`
        )
      } else {
        yield* expectConformance(
          answerTo(exchange) !== undefined,
          `expected the JSON answer to ${label} to hold the response with the request id`
        )
      }
    }

    if (Exit.isFailure(exit)) {
      return yield* Effect.failCause(exit.cause)
    }
  })
})

type WireTool = {
  readonly name: string
  /** Where the tool was listed (`page 2 tool 1`), the only way messages name it. */
  readonly position: string
  readonly value: JsonObject
}

/** What a wire listing says of a tool, and what the client made of it: the parts it must keep. */
const keptOf = (tool: ListedTool['tool'], hints: McpToolHints) => ({
  title: tool.title,
  outputSchema: tool.outputSchema,
  annotationTitle: tool.annotations?.title,
  hints
})

const sentOf = ({ value }: WireTool) => {
  const annotations = value['annotations']

  const hint = (name: keyof McpToolHints) => {
    const said = field(annotations, name)

    return Predicate.isBoolean(said) ? said : undefined
  }

  return {
    title: value['title'],
    outputSchema: value['outputSchema'],
    annotationTitle: field(annotations, 'title'),
    hints: Object.fromEntries(hintNames.map(name => [name, hint(name)]))
  }
}

export const mcpToolsListCase: McpConformanceCase = defineConformanceCase({
  id: 'mcp.tools.list',
  title:
    'the listing advertises tools, pages cleanly, and every tool reaches the adapter one to one',
  safety: 'read',
  docs: '`listTools` returns an empty listing WITHOUT a request when the server does not advertise `capabilities.tools`, follows `nextCursor` across pages (a repeated cursor fails it, as do more than 100 pages or 10,000 tools), and silently drops tools whose `x-mcp-header` declarations are invalid (modern connections) or that require task execution. It keeps `outputSchema` as received and fills in the hints a server left out; `mcpToolHints` answers the four hints as sent. `mcpToolToToolDef` then adapts each tool (`<server>_<sanitizeMcpName(tool)>`), and `resolveMcpTools` refuses two tools with one adapted name.',
  wire: 'The server advertises `capabilities.tools` (in the discover result, or the `initialize` result). Every tools/list page holds tools with a non-empty `name` and an object `inputSchema` with `type: "object"` (legacy: an `outputSchema`, when present, also has `type: "object"`). Any `nextCursor` is followed: each page after the first sends the previous cursor, no cursor repeats, and the last page has none (paging allowed). Listed tools and the tools the client answers correspond one to one (none silently dropped), with `title`, `outputSchema`, the annotation title and the four hints as sent (other annotation keys are not compared). Adapted names stay unique after `sanitizeMcpName`. `expectedTools` are listed, and no `notReadOnly` tool has `readOnlyHint: true`. Every page arrives on its own POST answer (unverified: SEP-1699 resumption on a `last-event-id` GET, which the client accepts, is not accepted).',
  fixtures: [mcpToolsListModernFixture.id, mcpToolsListLegacyFixture.id],
  run: Effect.gen(function* () {
    const target = yield* McpConformanceTarget
    const seeds = yield* McpConformanceConfig

    const { exit, exchanges } = yield* observe(listTools(target))

    const handshakeMethod = target.era === 'modern' ? 'server/discover' : 'initialize'
    const handshake = byMethod(exchanges, handshakeMethod).at(-1)

    // No handshake result (refused, 5xx, unanswered): report the client's failure first.
    if (Exit.isFailure(exit) && resultOf(handshake) === undefined) {
      return yield* Effect.failCause(exit.cause)
    }

    yield* expectConformance(
      isRecord(field(field(resultOf(handshake), 'capabilities'), 'tools')),
      `expected the ${target.era === 'modern' ? 'discover' : 'initialize'} result to advertise capabilities.tools (without it the client lists nothing)`
    )

    const pages = byMethod(exchanges, 'tools/list')

    if (pages.length === 0) {
      return Exit.isFailure(exit)
        ? yield* Effect.failCause(exit.cause)
        : yield* mismatch('expected the client to send tools/list')
    }

    const cursors: Array<string> = []
    const tools: Array<WireTool> = []

    for (const [index, page] of pages.entries()) {
      const result = resultOf(page)
      const listed = field(result, 'tools')

      if (!Array.isArray(listed)) {
        // An unanswered page is the client's failure (for example a timeout): report that.
        return Exit.isFailure(exit)
          ? yield* Effect.failCause(exit.cause)
          : yield* mismatch(`expected tools/list page ${index + 1} to answer a tools array`)
      }

      const sentCursor = field(rpcParams(page), 'cursor')

      yield* expectConformance(
        sentCursor === (index === 0 ? undefined : cursors[index - 1]),
        `expected tools/list page ${index + 1} to send the previous page's cursor`
      )

      const nextCursor = field(result, 'nextCursor')

      if (Predicate.isString(nextCursor)) {
        yield* expectConformance(
          !cursors.includes(nextCursor),
          `expected no repeated cursor (page ${index + 1} repeats an earlier nextCursor)`
        )
        cursors.push(nextCursor)
      }

      for (const [toolIndex, tool] of listed.entries()) {
        const name = toolName(tool)
        const position = `page ${index + 1} tool ${toolIndex + 1}`

        if (name === undefined || name.length === 0 || !isRecord(tool)) {
          return yield* mismatch(`expected every tool to have a name (${position})`)
        }

        yield* expectConformance(
          field(tool['inputSchema'], 'type') === 'object',
          `expected an object inputSchema with type: "object" (${position})`
        )

        if (target.era === 'legacy' && tool['outputSchema'] !== undefined) {
          yield* expectConformance(
            field(tool['outputSchema'], 'type') === 'object',
            `expected an outputSchema with type: "object", which the legacy era requires (${position})`
          )
        }

        tools.push({ name, position, value: tool })
      }
    }

    yield* expectConformance(
      field(resultOf(pages.at(-1)), 'nextCursor') === undefined,
      'expected the last tools/list page to have no nextCursor'
    )

    if (Exit.isFailure(exit)) {
      return yield* Effect.failCause(exit.cause)
    }

    const resolved: ReadonlyArray<ListedTool> = exit.value
    const unmatched = [...resolved]
    const dropped: Array<string> = []

    for (const tool of tools) {
      const index = unmatched.findIndex(candidate => candidate.tool.name === tool.name)
      const adapted = unmatched[index]

      if (adapted === undefined) {
        dropped.push(tool.position)
        continue
      }

      unmatched.splice(index, 1)

      yield* expectConformance(
        Equal.equals(keptOf(adapted.tool, mcpToolHints(adapted.tool)), sentOf(tool)),
        `expected title, outputSchema and the annotations to reach the listed tool unchanged (${tool.position})`
      )
    }

    yield* expectConformance(
      dropped.length === 0 && unmatched.length === 0,
      `expected the tools on the wire and the tools the client lists to correspond one to one (sent ${tools.length}, listed ${resolved.length}; silently dropped: ${dropped.join(', ') || 'none'})`
    )

    const adaptedNames = resolved.map(tool => tool.def.name)

    yield* expectConformance(
      new Set(adaptedNames).size === adaptedNames.length,
      'expected adapted tool names to stay unique after sanitizeMcpName'
    )

    const names = tools.map(tool => tool.name)
    const missing = (seeds.expectedTools ?? []).filter(name => !names.includes(name))

    yield* expectEqual(missing, [], 'expected every expectedTools name in the listing')

    const markedReadOnly = (seeds.notReadOnly ?? []).filter(name =>
      tools.some(
        tool => tool.name === name && field(tool.value['annotations'], 'readOnlyHint') === true
      )
    )

    yield* expectEqual(
      markedReadOnly,
      [],
      'expected no notReadOnly tool to be marked readOnlyHint: true'
    )
  })
})

export const mcpCallReadCase: McpConformanceCase = defineConformanceCase({
  id: 'mcp.tools.call-read',
  title: 'the read tool answers a tool result that decodes and passes output validation',
  safety: 'read',
  docs: 'The operation lists tools and calls on one connection; `callMcpTool` validates `structuredContent` against the listed `outputSchema` (and requires it when the tool has one), then maps the answer to a `ToolResult` whose `structuredContent` is `{ value, files }`.',
  wire: "Precondition, checked through the real listing before any tools/call, and again by the call gate on the call operation's own complete, fully understood listing (zero forwarded calls otherwise): the listing marks `readTool` `readOnlyHint: true`. Calling `readTool` with its seeded arguments answers a JSON-RPC `result` object (not an error, not a non-object result) that decodes as a `CallToolResult` with `isError` absent or false and maps to a `ToolResult`. When the tool has an `outputSchema`, `structuredContent` is present and passes validation.",
  fixtures: [mcpCallReadModernFixture.id, mcpCallReadLegacyFixture.id],
  run: Effect.gen(function* () {
    const target = yield* McpConformanceTarget
    const readTool = yield* requireSeed('readTool')
    const listed = yield* requireReadOnlyTool(target, readTool.name)

    const { exit, exchanges } = yield* observe(
      callTool(target, { name: readTool.name, arguments: readTool.arguments }),
      { callGate: { kind: 'read-only', name: readTool.name } }
    )

    yield* expectNotRefused(exchanges)

    const [call] = byMethod(exchanges, 'tools/call')

    yield* expectConformance(
      errorOf(call) === undefined,
      'expected the read call to answer a result, not a JSON-RPC error'
    )

    if (call !== undefined) {
      yield* expectValidResult(call)
    }

    if (Exit.isFailure(exit)) {
      return yield* Effect.failCause(exit.cause)
    }

    yield* expectConformance(
      field(resultOf(call), 'isError') !== true && exit.value.isError !== true,
      'expected the read call result to have isError absent or false'
    )

    if (listed.outputSchema !== undefined) {
      yield* expectConformance(
        exit.value.structuredContent !== undefined,
        'expected structuredContent from a tool with an outputSchema'
      )
    }
  })
})

/** True when a tool result has at least one non-empty text content block. */
const hasTextContent = (result: JsonObject | undefined): boolean => {
  const content = field(result, 'content')

  return (
    Array.isArray(content) &&
    content.some(block => {
      const text = field(block, 'text')

      return field(block, 'type') === 'text' && Predicate.isString(text) && text.length > 0
    })
  )
}

export const mcpCallToolErrorCase: McpConformanceCase = defineConformanceCase({
  id: 'mcp.tools.call-tool-error',
  title: 'invalid arguments answer a tool result with isError, not a JSON-RPC error',
  safety: 'read',
  docs: 'A tool result with `isError: true` reaches the model as `ToolResult.isError` with its text, so the model can correct its arguments; a JSON-RPC error instead fails the whole call as `McpClientError`.',
  wire: "Precondition, checked through the real listing before any tools/call, and again by the call gate on the call operation's own complete, fully understood listing (zero forwarded calls otherwise): the listing marks `readTool` `readOnlyHint: true`. Calling `readTool` with `invalidArguments` answers a JSON-RPC `result` object (not an error; unverified: some servers answer -32602) with `isError: true` and at least one non-empty text content block, which maps to a `ToolResult` with `isError: true`.",
  fixtures: [mcpCallToolErrorModernFixture.id, mcpCallToolErrorLegacyFixture.id],
  run: Effect.gen(function* () {
    const target = yield* McpConformanceTarget
    const readTool = yield* requireSeed('readTool')
    const invalidArguments = yield* requireSeed('invalidArguments')

    yield* requireReadOnlyTool(target, readTool.name)

    const { exit, exchanges } = yield* observe(
      callTool(target, { name: readTool.name, arguments: invalidArguments }),
      { callGate: { kind: 'read-only', name: readTool.name } }
    )

    yield* expectNotRefused(exchanges)

    const [call] = byMethod(exchanges, 'tools/call')
    const error = errorOf(call)

    yield* expectConformance(
      error === undefined,
      'expected invalid arguments to answer a tool result with isError: true, not a JSON-RPC error',
      { actual: Predicate.isNumber(error?.['code']) ? error['code'] : null }
    )

    if (call !== undefined) {
      yield* expectValidResult(call)
    }

    if (Exit.isFailure(exit)) {
      return yield* Effect.failCause(exit.cause)
    }

    const result = resultOf(call)

    yield* expectConformance(
      result?.['isError'] === true && exit.value.isError === true,
      'expected the tool result for invalid arguments to have isError: true'
    )
    yield* expectConformance(
      hasTextContent(result),
      'expected the tool error result to carry text content'
    )
  })
})

export const mcpUnknownToolCase: McpConformanceCase = defineConformanceCase({
  id: 'mcp.errors.unknown-tool',
  title: 'calling an absent tool answers a JSON-RPC error with the request id, never 5xx',
  safety: 'read',
  docs: 'A JSON-RPC error answer to tools/call fails the call as `McpClientError`: with reason `ProtocolError` when it came with HTTP 200, and `HttpError` when it is the body of another status; both carry its code. An HTTP failure without a JSON-RPC body has no code. The reason alone does not tell whether the error answered this request, so the case checks the status and the request id itself.',
  wire: "Precondition, checked on the raw wire listing (before the client filters anything) before any tools/call: no listing names `absentToolName`. The call is forwarded only when the call gate holds positive evidence from the call operation's own complete, fully understood listing that the name is absent; otherwise the precondition fails with zero forwarded calls. `tools/call` of it gets a JSON-RPC error carrying the request id: HTTP 200, or for modern targets HTTP 400 with the JSON-RPC body. Never a 5xx and never a `result` member. The call surfaces as `McpClientError` with the code of that error.",
  fixtures: [mcpUnknownToolModernFixture.id, mcpUnknownToolLegacyFixture.id],
  run: Effect.gen(function* () {
    const target = yield* McpConformanceTarget
    const seeds = yield* McpConformanceConfig
    const absentToolName = seeds.absentToolName ?? mcpConformanceDefaultAbsentToolName

    const listing = yield* observe(listTools(target))

    if (Exit.isFailure(listing.exit)) {
      return yield* Effect.failCause(listing.exit.cause)
    }

    yield* requireAbsent(listing.exchanges, absentToolName)

    const { exit, exchanges } = yield* observe(
      callTool(target, { name: absentToolName, arguments: {} }),
      { callGate: { kind: 'absent', name: absentToolName } }
    )

    yield* expectNotRefused(exchanges)

    const [call] = byMethod(exchanges, 'tools/call')

    if (call === undefined) {
      return Exit.isFailure(exit)
        ? yield* Effect.failCause(exit.cause)
        : yield* mismatch('expected the client to send tools/call')
    }

    const allowed = target.era === 'modern' ? [200, 400] : [200]

    yield* expectConformance(
      call.status !== undefined && allowed.includes(call.status),
      `expected tools/call of an absent tool to be answered HTTP ${allowed.join(' or ')}, never 5xx`,
      { actual: call.status ?? null }
    )
    yield* expectConformance(
      resultMemberOf(call).kind === 'none',
      'expected tools/call of an absent tool not to answer a result'
    )
    yield* expectConformance(
      errorOf(call) !== undefined,
      'expected tools/call of an absent tool to answer a JSON-RPC error with the request id'
    )

    yield* expectEqual(
      refusalOf(exit).code ?? (Exit.isSuccess(exit) ? 'succeeded' : 'other failure'),
      errorCodeOf(call) ?? null,
      'expected the call to fail as McpClientError with the code of the JSON-RPC error'
    )
  })
})

/**
 * Header names that carry credentials (the shared conformance list's names and segments). The
 * auth case drops them from `target.headers` before merging the invalid credential headers.
 */
const isCredentialHeaderName = (name: string): boolean => {
  const lower = name.toLowerCase()

  return (
    ['authorization', 'proxy-authorization', 'cookie', 'x-api-key', 'api-key'].includes(lower) ||
    /(api[-_]?key|secret|password|cookie|authorization)/.test(lower) ||
    /(^|[-_])(token|key|auth)([-_]|$)/.test(lower)
  )
}

/** `target.headers` without credential headers, with the invalid credential headers merged over. */
const rejectedHeaders = (target: McpConformanceTargetSettings) => {
  const invalid = invalidCredentialHeaders(target)
  const replaced = Object.keys(invalid).map(name => name.toLowerCase())

  return {
    ...Object.fromEntries(
      Object.entries(target.headers).filter(
        ([name]) => !isCredentialHeaderName(name) && !replaced.includes(name.toLowerCase())
      )
    ),
    ...invalid
  }
}

/** A `Bearer` challenge anywhere in a `WWW-Authenticate` value (RFC 9110 allows several). */
const hasBearerChallenge = (value: string | undefined) =>
  value !== undefined && /(?:^|,)\s*bearer(?:\s|,|$)/i.test(value)

export const mcpAuthRejectedCase: McpConformanceCase = defineConformanceCase({
  id: 'mcp.auth.rejected',
  title: 'an invalid credential is answered 401 with a Bearer challenge on the first request',
  safety: 'read',
  docs: 'The client has no `authProvider`: it sends the static configured headers and never runs OAuth. A 401 or 403 to the era probe says nothing of the era, so the operation fails before any listing as `McpClientError` with reason `HttpError` and the status.',
  wire: 'The first request, sent with the non-credential `target.headers` and `target.invalidCredentialHeaders` merged over them (default `Authorization: Bearer yolk-conformance-invalid-credential-0000`), gets HTTP 401 (not 200, 403 or 5xx) with a `Bearer` challenge in `WWW-Authenticate` (in any position, any letter case; unverified: whether it carries `resource_metadata`). No tools/list is sent and the listing fails as `McpClientError` with reason `HttpError` and status 401.',
  fixtures: [mcpAuthRejectedModernFixture.id, mcpAuthRejectedLegacyFixture.id],
  run: Effect.gen(function* () {
    const target = yield* McpConformanceTarget

    const { exit, exchanges } = yield* observe(
      listTools(target, { headers: rejectedHeaders(target) })
    )

    const [first] = exchanges

    yield* expectEqual(
      first?.status ?? null,
      401,
      'expected the first request with the invalid credential to get 401'
    )
    yield* expectConformance(
      hasBearerChallenge(first?.responseHeaders?.['www-authenticate']),
      'expected the 401 to carry a WWW-Authenticate: Bearer challenge'
    )
    yield* expectEqual(
      byMethod(exchanges, 'tools/list').length,
      0,
      'expected no tools/list after the 401'
    )

    yield* expectEqual(
      refusalOf(exit).status ?? (Exit.isSuccess(exit) ? 'succeeded' : 'other failure'),
      401,
      'expected the listing to fail as McpClientError with the HTTP status 401'
    )
  })
})

/**
 * Opt-in (not in `mcpConformanceCases`): run it for a host that declares form elicitation
 * (`capabilities` of `connectMcp`). It sends no tools/call, so it never triggers a confirmation.
 */
export const mcpElicitationDeclarationCase: McpConformanceCase = defineConformanceCase({
  id: 'mcp.elicitation.declaration',
  title: 'an opted-in host declares form elicitation per modern request, never in legacy',
  safety: 'read',
  docs: 'With `capabilities: { elicitation: { form: {} } }` the client puts them in the `_meta` of every modern request, the era probe included. In the legacy era nothing declares elicitation: legacy elicitation is a server-initiated request answered synchronously, which a durable host cannot do.',
  wire: 'The listing, made with the host opted in, succeeds. Modern: every tools/list carries an object `elicitation.form` in its `_meta` `io.modelcontextprotocol/clientCapabilities`, and every page is answered with an object result (the server accepts the declaration). Legacy: the `initialize` capabilities hold no `elicitation`, and no request after the era probe carries `_meta` client capabilities.',
  fixtures: [mcpElicitationDeclarationModernFixture.id, mcpElicitationDeclarationLegacyFixture.id],
  run: Effect.gen(function* () {
    const target = yield* McpConformanceTarget

    const { exit, exchanges } = yield* observe(listTools(target, { declaresForms: true }))

    if (Exit.isFailure(exit)) {
      return yield* Effect.failCause(exit.cause)
    }

    const pages = byMethod(exchanges, 'tools/list')

    yield* expectConformance(pages.length > 0, 'expected the client to send tools/list')

    if (target.era === 'modern') {
      for (const page of pages) {
        const capabilities = field(field(rpcParams(page), '_meta'), clientCapabilitiesKey)

        yield* expectConformance(
          isRecord(field(field(capabilities, 'elicitation'), 'form')),
          `expected elicitation.form in the _meta client capabilities of ${labelOf(page)}`
        )
        yield* expectConformance(
          resultMemberOf(page).kind === 'object',
          `expected an object result for ${labelOf(page)} (the server accepts the declaration)`
        )
      }

      return
    }

    const initialize = byMethod(exchanges, 'initialize').at(-1)

    yield* expectConformance(
      initialize !== undefined &&
        field(field(rpcParams(initialize), 'capabilities'), 'elicitation') === undefined,
      'expected initialize to declare no elicitation capability'
    )

    // The era probe goes out before the era is known, so it declares what a modern server is told.
    for (const exchange of exchanges.filter(sent => rpcMethod(sent) !== 'server/discover')) {
      yield* expectConformance(
        field(field(rpcParams(exchange), '_meta'), clientCapabilitiesKey) === undefined,
        `expected no _meta client capabilities on legacy ${labelOf(exchange)}`
      )
    }
  })
})

/** Whether a JSON-RPC message is a request with an id and `method` (`name` when given). */
const isRequestMessage = (message: Json, name?: string): message is JsonObject =>
  isRecord(message) &&
  Predicate.isString(message['method']) &&
  (name === undefined || message['method'] === name) &&
  (Predicate.isString(message['id']) || Predicate.isNumber(message['id']))

const acceptsBoth = (value: string | undefined): boolean => {
  const types = (value ?? '').split(',').map(part => part.split(';')[0]?.trim().toLowerCase())

  return types.includes('application/json') && types.includes('text/event-stream')
}

/**
 * Opt-in (not in `mcpConformanceCases`): run it for a legacy target that pings its clients. A
 * server MAY ping (MCP `2025-11-25`, basic/utilities/ping), so a server that never does fails its
 * precondition; `2026-07-28` removed `ping` and every server-to-client request (changelog, major
 * changes 5 and 7), so it applies to legacy targets only. Missing acceptance evidence (no status on
 * the client's answer) fails. The call gate lets calls through against a pinging server once each
 * plain ping's empty-result answer was accepted with 202 and no body (#382, `call-gate.ts`).
 */
export const mcpServerPingCase: McpConformanceCase = defineConformanceCase({
  id: 'mcp.legacy.server-ping',
  title: 'a server ping is answered with an empty result on a POST the server accepts with 202',
  safety: 'read',
  docs: 'MCP `2025-11-25` lets either side ping (basic/utilities/ping: "The receiver MUST respond promptly with an empty response"); a server MAY send requests on a POST\'s SSE stream before its response (basic/transports, "Sending Messages to the Server", item 6), and pings are the requests it may send before `notifications/initialized` (basic/lifecycle). The client answers each ping with `{"jsonrpc":"2.0","id":<ping id>,"result":{}}` on a new POST (with the session id it holds; before the initialize result is read, without `mcp-protocol-version`) as soon as it reads the ping, and reads on once the server took the answer. A server MUST answer an accepted client response 202 with no body (items 3 and 4). A server that refuses the answer fails the request the ping came with. A server that waits for the answer before finishing the stream gets it. The client opens no standing GET, so it gets no ping there. Yolk sends no ping of its own. Its call gate understands a plain ping (no params) only once the client\'s empty-result answer was accepted with 202 and no body, so the calling cases run against a pinging server; any other server request, or a ping whose answer is missing, rejected or bodied, still makes them refuse (#382).',
  wire: 'Precondition: the target speaks the legacy era, and at least one answer of the listing holds a JSON-RPC `ping` request (an id and `method: "ping"`) among the messages the client reads; otherwise the case fails its precondition (this case needs a server that pings). The listing succeeds. For each server ping, the client sends exactly one JSON-RPC response with that id: a POST to the target URL whose body has `jsonrpc: "2.0"` and `result: {}` (no `error`), an `accept` listing both `application/json` and `text/event-stream`, and the session id `initialize` issued (when one was). Each such POST gets 202 with an empty body; an answer without that evidence (a transport failure, or no answer before the timeout of the client) fails. The ping arrives on a POST\'s SSE stream.',
  fixtures: [mcpServerPingLegacyFixture.id],
  run: Effect.gen(function* () {
    const target = yield* McpConformanceTarget

    yield* requireEra(target, 'legacy')

    const { exit, exchanges } = yield* observe(listTools(target))

    const pingIds = exchanges.flatMap(exchange =>
      answerMessages(exchange).flatMap(message => {
        if (!isRequestMessage(message, 'ping')) return []

        const id = message['id']

        return Predicate.isString(id) || Predicate.isNumber(id) ? [id] : []
      })
    )

    if (pingIds.length === 0) {
      if (Exit.isFailure(exit)) return yield* Effect.failCause(exit.cause)

      return yield* mismatch(
        'precondition: no answer of the listing holds a ping request (this opt-in case needs a target that pings)'
      )
    }

    const session = byMethod(exchanges, 'initialize').at(-1)?.responseSession
    const responses = exchanges.filter(isClientResponse)

    for (const [index, id] of pingIds.entries()) {
      const label = `ping ${index + 1}`
      const answers = responses.filter(exchange => rpcId(exchange) === id)

      yield* expectEqual(
        answers.length,
        1,
        `expected the client to answer server ${label} exactly once`
      )

      const [answer] = answers

      if (answer === undefined) {
        continue
      }

      const body = answer.requestBody
      const result = field(body, 'result')

      yield* expectConformance(
        answer.method === 'POST' && answer.url === urlKey(target.url),
        `expected the answer to server ${label} to be a POST to the target URL`
      )
      yield* expectConformance(
        field(body, 'jsonrpc') === '2.0' &&
          field(body, 'error') === undefined &&
          isRecord(result) &&
          Object.keys(result).length === 0,
        `expected the answer to server ${label} to be an empty JSON-RPC result`
      )
      yield* expectConformance(
        acceptsBoth(answer.requestHeaders['accept']),
        `expected the answer to server ${label} to accept application/json and text/event-stream`
      )
      yield* expectConformance(
        answer.requestSession?.id === session?.id,
        session === undefined
          ? `expected no mcp-session-id on the answer to server ${label} (none was issued)`
          : `expected the issued session id on the answer to server ${label}`
      )

      // No status is no evidence of acceptance: the observer records the request before the
      // transport answers, so a failed or abandoned POST has none.
      yield* expectConformance(
        answer.status !== undefined,
        `expected the server to accept the answer to ${label} with 202 and an empty body (no answer was observed: a transport failure, or the client's timeout)`
      )
      yield* expectEqual(
        [answer.status ?? null, answer.responseBody?.length ?? null],
        [202, 0],
        `expected the server to accept the answer to ${label} with 202 and an empty body ([status, body length])`
      )
    }

    // A refused answer to a ping fails the listing too; what the wire shows says more.
    if (Exit.isFailure(exit)) {
      return yield* Effect.failCause(exit.cause)
    }
  })
})

/** Every MCP conformance case, in fixture order. */
export const mcpConformanceCases: ReadonlyArray<McpConformanceCase> = [
  mcpNegotiationEraCase,
  mcpModernStatelessCase,
  mcpLegacySessionCase,
  mcpResponseEncodingCase,
  mcpToolsListCase,
  mcpCallReadCase,
  mcpCallToolErrorCase,
  mcpUnknownToolCase,
  mcpAuthRejectedCase
]
