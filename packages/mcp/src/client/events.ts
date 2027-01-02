/**
 * The webhook part of MCP Events (SEP-3415, `io.modelcontextprotocol/events`), which Effect's
 * client does not have. The names and the behaviour are those proposed to Effect
 * (Effect-TS/effect#12784), so that ours can go when Effect gains them.
 */
import { Context, Duration, Effect, Match, Option, Predicate, Redacted, Ref, Stream } from 'effect'
import * as Schema from 'effect/Schema'
import { McpClientError, McpSchema, type McpClient } from 'effect/ai'
import { Base64 } from 'effect/encoding'
import { HttpClient, HttpClientRequest } from 'effect/http'

const extensionId = 'io.modelcontextprotocol/events'

const JsonObject = Schema.Record(Schema.String, Schema.Unknown)

type JsonObject = typeof JsonObject.Type

/** A kind of event a server offers: what may be asked of it, what it says, and how it arrives. */
export const McpEventDescriptor = Schema.Struct({
  name: Schema.String,
  title: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  delivery: Schema.Array(Schema.Literals(['poll', 'push', 'webhook'])),
  inputSchema: JsonObject,
  payloadSchema: JsonObject,
  _meta: Schema.optional(JsonObject)
})

export type McpEventDescriptor = typeof McpEventDescriptor.Type

/**
 * A subscription as the server granted it. `id` is on every delivery. It ends at `refreshBefore`
 * unless it is subscribed again before then; `null` is no end. `cursor` is safe to store and to
 * subscribe again with, and a server that cannot replay leaves it out. `truncated`: events after
 * the cursor that was sent are lost.
 */
export const McpEventSubscription = Schema.Struct({
  id: Schema.String,
  refreshBefore: Schema.NullOr(Schema.String),
  cursor: Schema.optional(Schema.NullOr(Schema.String)),
  truncated: Schema.Boolean,
  deliveryStatus: Schema.optional(
    Schema.Struct({
      active: Schema.Boolean,
      lastDeliveryAt: Schema.optional(Schema.NullOr(Schema.String)),
      lastError: Schema.optional(Schema.NullOr(Schema.String)),
      failedSince: Schema.optional(Schema.NullOr(Schema.String)),
      throttled: Schema.optional(Schema.Boolean),
      retryAfterMs: Schema.optional(Schema.Int)
    })
  )
})

export type McpEventSubscription = typeof McpEventSubscription.Type

/** One subscription to a server: the same event, arguments and address are the same one. */
export type McpEventTarget = {
  readonly event: McpEventDescriptor
  readonly arguments?: JsonObject | undefined
  /** Where the server POSTs to: `https:`, and one address per subscription tells them apart. */
  readonly url: string | URL
}

export type McpEventSubscribeInput = McpEventTarget & {
  /** From `makeMcpWebhookSecret`, stored before this is sent: the server may use it at once. */
  readonly secret: Redacted.Redacted<string>
  /** The last one stored. Without it the server begins from now. */
  readonly cursor?: string | null | undefined
  /** How far back a cursor may reach. */
  readonly maxAge?: Duration.Input | undefined
  /** How long it should last; the server decides. An infinite one asks for no end. */
  readonly ttl?: Duration.Input | undefined
}

type Timed = { readonly timeout?: Duration.Input | undefined }

/** What a connection of `connectMcp` can do with a server's events. */
export type McpEventClient = {
  /** Every event the server offers, none when it has no events. */
  readonly listEvents: (
    options?: Timed
  ) => Effect.Effect<ReadonlyArray<McpEventDescriptor>, McpClientError.McpClientError>
  /**
   * Asks the server to POST what happens to `url`. Sent again with the same target it keeps the
   * subscription alive, and replaces its secret when that is another.
   */
  readonly subscribeEvent: (
    input: McpEventSubscribeInput,
    options?: Timed
  ) => Effect.Effect<McpEventSubscription, McpClientError.McpClientError>
  /** Ends a subscription. One the server does not know fails with the `code` `-32023`. */
  readonly unsubscribeEvent: (
    target: McpEventTarget,
    options?: Timed
  ) => Effect.Effect<void, McpClientError.McpClientError>
}

export const McpEventClient = Context.Service<McpEventClient>('@yolk-sdk/mcp/client/McpEventClient')

/** The routing headers of the event request being made: Effect sets them for its own methods. */
const EventHeaders = Context.Reference<Readonly<Record<string, string>>>(
  '@yolk-sdk/mcp/client/EventHeaders',
  { defaultValue: () => ({}) }
)

export const sendEventHeaders = (http: HttpClient.HttpClient) =>
  HttpClient.mapRequestEffect(http, request =>
    Effect.map(EventHeaders, headers =>
      // The fiber of an event request may also answer a question the server asks in between.
      request.headers['mcp-method']?.startsWith('events/') === true
        ? HttpClientRequest.setHeaders(request, headers)
        : request
    )
  )

const failed = (reason: McpClientError.McpClientErrorReason) =>
  new McpClientError.McpClientError({ reason })

/** Text a header cannot carry as it is goes as Base64 (`2026-07-28`, streamable-http). */
const headerValue = (text: string) =>
  /^[\x20-\x7e]*$/.test(text) &&
  text.trim() === text &&
  !(text.startsWith('=?base64?') && text.endsWith('?='))
    ? text
    : `=?base64?${Base64.encode(text)}?=`

/**
 * The arguments the server wants in headers too (`x-mcp-header`). Only of a schema that
 * `isCallable` accepted: there every such mark is on a chain of `properties`.
 */
const argumentHeaders = (
  schema: unknown,
  argument: unknown
): ReadonlyArray<readonly [name: string, value: string]> => {
  if (!Predicate.isReadonlyObject(schema)) return []

  const { properties, 'x-mcp-header': name } = schema

  const own =
    Predicate.isString(name) &&
    (Predicate.isString(argument) || Predicate.isNumber(argument) || Predicate.isBoolean(argument))
      ? [[`mcp-param-${name.toLowerCase()}`, headerValue(String(argument))] as const]
      : []

  return Predicate.isReadonlyObject(properties) && Predicate.isReadonlyObject(argument)
    ? [
        ...own,
        ...Object.entries(properties).flatMap(([key, child]) =>
          argumentHeaders(child, Object.hasOwn(argument, key) ? argument[key] : undefined)
        )
      ]
    : own
}

const decodeTool = Schema.decodeUnknownOption(McpSchema.Tool)

const decodeDescriptor = Schema.decodeUnknownEffect(McpEventDescriptor)

/** What a server said of a failed subscription, without the secret if it sent that back. */
const withoutSecret = (secret: Redacted.Redacted<string>) => {
  // Without its padding, which a server may leave out, and as an address would carry it.
  const key = Redacted.value(secret)
    .replace(/^whsec_/, '')
    .replace(/=+$/, '')

  const hidden = (text: string) =>
    key === ''
      ? text
      : text.replaceAll(key, '<redacted>').replaceAll(encodeURIComponent(key), '<redacted>')

  const hiddenIn = (data: unknown) =>
    Option.getOrUndefined(Option.flatMap(encodeJson(data), text => decodeJson(hidden(text))))

  const said = (description: string | undefined) =>
    description === undefined ? undefined : hidden(description)

  return ({ reason }: McpClientError.McpClientError) =>
    failed(
      Match.value(reason).pipe(
        Match.tag(
          'ProtocolError',
          ({ code, data, description }) =>
            new McpClientError.ProtocolError({
              code,
              data: hiddenIn(data),
              description: said(description)
            })
        ),
        Match.tag(
          'HttpError',
          ({ data, description, ...rest }) =>
            new McpClientError.HttpError({
              status: rest.status,
              code: rest.code,
              wwwAuthenticate: said(rest.wwwAuthenticate),
              retryAfter: said(rest.retryAfter),
              data: hiddenIn(data),
              description: said(description)
            })
        ),
        // Their causes hold the answer, or the request.
        Match.tag(
          'TransportError',
          ({ description }) => new McpClientError.TransportError({ description: said(description) })
        ),
        Match.tag(
          'ValidationError',
          ({ description }) => new McpClientError.ValidationError({ description })
        ),
        Match.orElse(other => other)
      )
    )
}

const AnyJson = Schema.fromJsonString(Schema.Unknown)

const encodeJson = Schema.encodeUnknownOption(AnyJson)

const decodeJson = Schema.decodeUnknownOption(AnyJson)

/** A result that is not complete says nothing yet. Older servers leave the word out. */
const decodeComplete = Schema.decodeUnknownEffect(
  Schema.Struct({ resultType: Schema.optional(Schema.Literal('complete')) })
)

const Page = Schema.Struct({
  events: Schema.Array(Schema.Unknown),
  nextCursor: Schema.optional(Schema.String)
})

const encodeClientInfo = Schema.encodeEffect(McpSchema.Implementation)

/** Milliseconds as JSON has them, which knows no infinity: none is an unlimited time. */
const wireMillis = (duration: Duration.Input) => {
  const millis = Duration.toMillis(duration)

  return millis < 0
    ? Effect.fail(
        failed(new McpClientError.ValidationError({ description: 'A duration is not negative' }))
      )
    : Effect.succeed(Option.liftPredicate(Math.round(millis), Number.isFinite))
}

const defaultTimeout = Duration.seconds(60)

const defaultLimits = { maxPages: 100, maxItems: 10_000 }

type ConnectionOptions = Parameters<typeof McpClient.make>[0]

/** The event methods of a connected client, over its own transport. */
export const makeEventClient = (
  options: ConnectionOptions,
  client: McpClient.McpClient,
  transport: McpClient.Transport
) => Effect.map(Ref.make(0), ids => eventClient(options, client, transport, ids))

const eventClient = (
  options: ConnectionOptions,
  client: McpClient.McpClient,
  transport: McpClient.Transport,
  ids: Ref.Ref<number>
): McpEventClient => {
  const serves =
    client.protocolVersion === '2026-07-28' &&
    Predicate.isReadonlyObject(client.capabilities.extensions?.[extensionId])

  const limits = {
    maxPages: options.discoveryLimits?.maxPages ?? defaultLimits.maxPages,
    maxItems: options.discoveryLimits?.maxItems ?? defaultLimits.maxItems
  }

  const request = <S extends Schema.ConstraintDecoder<unknown>>(
    method: string,
    params: JsonObject,
    answer: S,
    headers: Readonly<Record<string, string>> = {}
  ) =>
    Effect.gen(function* () {
      const response = yield* transport
        .request({
          jsonrpc: '2.0',
          // Effect counts its own from 1.
          id: `yolk-${yield* Ref.updateAndGet(ids, count => count + 1)}`,
          method,
          params: {
            ...params,
            _meta: {
              'io.modelcontextprotocol/protocolVersion': client.protocolVersion,
              'io.modelcontextprotocol/clientInfo': yield* encodeClientInfo({
                name: options.name,
                title: options.title,
                version: options.version,
                description: options.description,
                websiteUrl: options.websiteUrl,
                icons: options.icons
              }).pipe(Effect.orDie),
              'io.modelcontextprotocol/clientCapabilities': { extensions: { [extensionId]: {} } }
            }
          }
        })
        .pipe(Effect.provideService(EventHeaders, headers))

      if (response.error !== undefined) {
        const { code, data, message } = response.error

        return yield* failed(new McpClientError.ProtocolError({ code, data, description: message }))
      }

      return yield* decodeComplete(response.result).pipe(
        Effect.andThen(Schema.decodeUnknownEffect(answer)(response.result)),
        Effect.mapError(cause =>
          failed(new McpClientError.ValidationError({ description: 'Invalid MCP payload', cause }))
        )
      )
    })

  const bounded = <A>(
    effect: Effect.Effect<A, McpClientError.McpClientError>,
    operation: string,
    timed: Timed | undefined
  ) =>
    Effect.timeoutOrElse(effect, {
      duration: timed?.timeout ?? options.timeout ?? defaultTimeout,
      orElse: () => Effect.fail(failed(new McpClientError.TimeoutError({ operation })))
    })

  const overLimit = (what: string) =>
    failed(new McpClientError.LimitError({ description: `MCP events discovery ${what}` }))

  const entries = Stream.paginate(
    { cursor: Option.none<string>(), seen: new Set<string>() },
    ({ cursor, seen }) =>
      Effect.gen(function* () {
        if (seen.size >= limits.maxPages) return yield* overLimit('exceeded its page limit')

        const page = yield* request(
          'events/list',
          Option.match(cursor, { onNone: () => ({}), onSome: value => ({ cursor: value }) }),
          Page
        )

        const next = Option.fromUndefinedOr(page.nextCursor)

        if (Option.exists(next, value => seen.has(value)))
          return yield* overLimit('repeated a cursor')

        return [
          page.events,
          Option.map(next, value => ({ cursor: next, seen: new Set([...seen, value]) }))
        ] as const
      })
  )

  /** Whether its arguments can be sent: a schema whose header marks are wrong hides the event. */
  const isCallable = ({ inputSchema, name }: McpEventDescriptor) =>
    Option.exists(
      decodeTool({ name, inputSchema: { ...inputSchema, type: 'object' } }),
      transport.isCallable
    )

  /** An entry that is no event hides itself and not the others. */
  const readable = (entry: unknown) =>
    decodeDescriptor(entry).pipe(
      Effect.map(event => (isCallable(event) ? [event] : [])),
      Effect.orElseSucceed((): ReadonlyArray<McpEventDescriptor> => []),
      Effect.tap(events =>
        events.length === 0
          ? Effect.logWarning('An MCP event type that cannot be used was left out')
          : Effect.void
      )
    )

  const listEvents: McpEventClient['listEvents'] = timed =>
    serves
      ? Stream.runCollect(Stream.take(entries, limits.maxItems + 1)).pipe(
          Effect.filterOrFail(
            found => found.length <= limits.maxItems,
            () => overLimit('exceeded its item limit')
          ),
          Effect.flatMap(Effect.forEach(readable)),
          Effect.map(events => events.flat()),
          effect => bounded(effect, 'events discovery', timed)
        )
      : Effect.succeed([])

  const call = <S extends Schema.ConstraintDecoder<unknown>>(
    method: string,
    { arguments: args, event }: McpEventTarget,
    params: JsonObject,
    answer: S,
    timed: Timed | undefined
  ) => {
    if (!serves) {
      return Effect.fail(
        failed(
          new McpClientError.UnsupportedError({ description: 'The MCP server offers no events' })
        )
      )
    }

    if (!isCallable(event)) {
      return Effect.fail(
        failed(
          new McpClientError.UnsupportedError({
            description: 'The MCP event has invalid x-mcp-header annotations'
          })
        )
      )
    }

    return bounded(
      request(
        method,
        { name: event.name, ...(args !== undefined && { arguments: args }), ...params },
        answer,
        {
          'mcp-name': headerValue(event.name),
          ...Object.fromEntries(argumentHeaders(event.inputSchema, args))
        }
      ),
      method,
      timed
    )
  }

  return {
    listEvents,
    subscribeEvent: (input, timed) =>
      Effect.gen(function* () {
        const maxAgeMs = input.maxAge === undefined ? undefined : yield* wireMillis(input.maxAge)
        const ttlMs = input.ttl === undefined ? undefined : yield* wireMillis(input.ttl)

        return yield* call(
          'events/subscribe',
          input,
          {
            delivery: {
              mode: 'webhook',
              url: String(input.url),
              secret: Redacted.value(input.secret)
            },
            cursor: input.cursor ?? null,
            // A replay without a bound is one that names none. No end is asked for, as `null`.
            ...(maxAgeMs !== undefined && Option.isSome(maxAgeMs) && { maxAgeMs: maxAgeMs.value }),
            ...(ttlMs !== undefined && { ttlMs: Option.getOrNull(ttlMs) })
          },
          McpEventSubscription,
          timed
        )
      }).pipe(Effect.mapError(error => withoutSecret(input.secret)(error))),
    unsubscribeEvent: (target, timed) =>
      call(
        'events/unsubscribe',
        target,
        { delivery: { url: String(target.url) } },
        JsonObject,
        timed
      ).pipe(Effect.asVoid)
  }
}
