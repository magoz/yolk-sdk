/**
 * The receiving side of MCP Events' webhooks (SEP-3415): a secret for a subscription, and the check
 * of a request that says it is a delivery. It needs no connection to the server, as the receiver is
 * usually another process than the one that subscribed. Proposed to Effect as `McpWebhook`
 * (Effect-TS/effect#12784); ours goes when Effect has it.
 */
import { Clock, Data, Effect, Layer, Match, Option, Redacted, Result } from 'effect'
import * as Schema from 'effect/Schema'
import { Mac, SecureRandom } from 'effect/crypto'
import { Base64 } from 'effect/encoding'
import { Headers } from 'effect/http'

/** One thing that happened. `eventId` is the same however often a subscription delivers it. */
export const McpEventOccurrence = Schema.Struct({
  eventId: Schema.String,
  name: Schema.String,
  timestamp: Schema.String,
  data: Schema.Record(Schema.String, Schema.Unknown),
  cursor: Schema.optional(Schema.NullOr(Schema.String)),
  _meta: Schema.optional(Schema.Record(Schema.String, Schema.Unknown))
})

export type McpEventOccurrence = typeof McpEventOccurrence.Type

type DeliveryIds = { readonly messageId: string; readonly subscriptionId: string }

/**
 * A delivery that was signed with the secret. `messageId` is the same when it is sent again.
 * `subscriptionId` is the `id` of the subscription, and the one part the signature does not cover.
 *
 * - `Event`: something happened. Its `data` is as trustworthy as a tool's result.
 * - `Gap`: events were lost. Go on from `cursor`, and look for yourself.
 * - `Terminated`: the server ended the subscription.
 * - `Verification`: the server asks whether this address wants deliveries. Answer `200` with the
 *   JSON `{ challenge }`. It comes while `subscribeEvent` is still waiting for its answer.
 */
export type McpWebhookDelivery = Data.TaggedEnum<{
  Event: DeliveryIds & { readonly event: McpEventOccurrence }
  Gap: DeliveryIds & { readonly cursor: string | null }
  Terminated: DeliveryIds & {
    readonly error: { readonly code: number; readonly message: string; readonly data?: unknown }
  }
  Verification: DeliveryIds & { readonly challenge: string }
}>

export const McpWebhookDelivery = Data.taggedEnum<McpWebhookDelivery>()

/**
 * Why a request is refused:
 *
 * - `invalid_headers`: a header every delivery has is missing or malformed.
 * - `stale`: signed more than five minutes ago, or that far ahead.
 * - `invalid_signature`: none of the secrets made any of its signatures.
 * - `invalid_body`: signed, but no delivery this version knows.
 */
export const McpWebhookErrorReason = Schema.Literals([
  'invalid_headers',
  'stale',
  'invalid_signature',
  'invalid_body'
])

export type McpWebhookErrorReason = typeof McpWebhookErrorReason.Type

/** A request that is no delivery. It carries nothing of the request. */
export class McpWebhookError extends Schema.TaggedError<McpWebhookError>()('McpWebhookError', {
  reason: McpWebhookErrorReason
}) {}

const secretPrefix = 'whsec_'

const signaturePrefix = 'v1,'

const toleranceMillis = 5 * 60_000

/** What the protocol allows, which keeps the id apart from the dots of the signed text. */
const messageIdPattern = /^[A-Za-z0-9_-]+$/

const timestampPattern = /^\d{1,12}$/

const encoder = new TextEncoder()

/** Broken text is refused: mended, it would say something else than what was signed. */
const decodeText = Option.liftThrowable((bytes: Uint8Array) =>
  new TextDecoder('utf-8', { fatal: true }).decode(bytes)
)

const MacLive = Mac.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto))

/** A new secret for one subscription (`whsec_` and 32 random bytes). */
export const makeMcpWebhookSecret: Effect.Effect<Redacted.Redacted<string>> = Effect.gen(
  function* () {
    const random = yield* SecureRandom.SecureRandom

    return Redacted.make(`${secretPrefix}${Base64.encode(yield* random.randomBytes(32))}`)
  }
).pipe(Effect.provide(SecureRandom.layerWebCrypto))

/** A body with a `type` is about the subscription. Any other is an event. */
const Body = Schema.Union([
  Schema.Struct({
    type: Schema.Literal('gap'),
    cursor: Schema.optional(Schema.NullOr(Schema.String))
  }),
  Schema.Struct({
    type: Schema.Literal('terminated'),
    error: Schema.Struct({
      code: Schema.Int,
      message: Schema.String,
      data: Schema.optional(Schema.Unknown)
    })
  }),
  Schema.Struct({ type: Schema.Literal('verification'), challenge: Schema.String }),
  Schema.Struct({ ...McpEventOccurrence.fields, type: Schema.optional(Schema.Never) })
])

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))

const decodeBody = Schema.decodeUnknownEffect(Body)

const DeliveryHeaders = Schema.Struct({
  'webhook-id': Schema.String.check(Schema.isPattern(messageIdPattern)),
  'webhook-timestamp': Schema.String.check(Schema.isPattern(timestampPattern)),
  'webhook-signature': Schema.String,
  'x-mcp-subscription-id': Schema.NonEmptyString
})

const decodeHeaders = Schema.decodeUnknownEffect(DeliveryHeaders)

const refuse = (reason: McpWebhookErrorReason) => () => new McpWebhookError({ reason })

/** A secret of another form is the host's bug, and no sender's. */
const keyOf = (secret: Redacted.Redacted<string>) => {
  const text = Redacted.value(secret)

  return Option.liftPredicate(text, value => value.startsWith(secretPrefix)).pipe(
    Option.flatMap(value => Result.getSuccess(Base64.decode(value.slice(secretPrefix.length)))),
    Option.filter(({ length }) => length >= 24 && length <= 64),
    Option.match({
      onNone: () =>
        Effect.die('An MCP webhook secret is `whsec_` and the base64 of 24 to 64 bytes'),
      onSome: bytes => Effect.orDie(Mac.key(Mac.hmacSha256, bytes))
    })
  )
}

const signedText = (id: string, timestamp: string, body: Uint8Array) => {
  const prefix = encoder.encode(`${id}.${timestamp}.`)
  const signed = new Uint8Array(prefix.length + body.length)

  signed.set(prefix)
  signed.set(body, prefix.length)

  return signed
}

/**
 * Whether a request is a delivery signed with one of `secrets`, and what it delivers. Nothing of
 * the body is read before the signature is checked.
 *
 * `body` is the raw one, never JSON parsed and written again. `secrets` are those of the
 * subscription the address is for: both, while one replaces the other. One that is not `whsec_` and
 * the base64 of 24 to 64 bytes is a defect, whatever the others are.
 *
 * The same delivery can come again, so drop a `messageId` you have, and store a delivery before you
 * answer with a 2xx: after that the server forgets it.
 *
 * The signature says which secret was used, not which subscription, so pass the secrets of one only
 * and compare `subscriptionId` with the one you stored. A refused delivery is sent again unless it
 * is answered with 410 or 413; 410 is right for `invalid_body`.
 */
export const verifyMcpWebhook = (request: {
  readonly headers: Headers.Input
  readonly body: Uint8Array | string
  readonly secrets: ReadonlyArray<Redacted.Redacted<string>>
}): Effect.Effect<McpWebhookDelivery, McpWebhookError> =>
  Effect.gen(function* () {
    const {
      'webhook-id': messageId,
      'webhook-signature': signatures,
      'webhook-timestamp': timestamp,
      'x-mcp-subscription-id': subscriptionId
    } = yield* decodeHeaders({ ...Headers.fromInput(request.headers) }).pipe(
      Effect.mapError(refuse('invalid_headers'))
    )

    const now = yield* Clock.currentTimeMillis

    if (Math.abs(now - Number(timestamp) * 1000) > toleranceMillis) return yield* refuse('stale')()

    const body = Schema.is(Schema.String)(request.body)
      ? encoder.encode(request.body)
      : request.body

    const mac = yield* Mac.Mac
    const signed = signedText(messageId, timestamp, body)

    const tags = yield* Effect.forEach(request.secrets, secret =>
      Effect.flatMap(keyOf(secret), key => Effect.orDie(mac.sign(key, signed)))
    )

    const isSigned = signatures
      .split(' ')
      .filter(signature => signature.startsWith(signaturePrefix))
      .flatMap(signature =>
        Option.toArray(Result.getSuccess(Base64.decode(signature.slice(signaturePrefix.length))))
      )
      .some(sent => tags.some(tag => Mac.timingSafeEqual(tag, sent)))

    if (!isSigned) return yield* refuse('invalid_signature')()

    // The bytes that were checked: the caller may have reused its own meanwhile.
    const checked = signed.subarray(signed.length - body.length)

    const delivered = yield* Effect.fromOption(decodeText(checked)).pipe(
      Effect.flatMap(decodeJson),
      Effect.flatMap(decodeBody),
      Effect.mapError(refuse('invalid_body'))
    )

    const ids = { messageId, subscriptionId }

    return Match.value(delivered).pipe(
      Match.when({ type: 'gap' }, ({ cursor = null }) =>
        McpWebhookDelivery.Gap({ ...ids, cursor })
      ),
      Match.when({ type: 'terminated' }, ({ error }) =>
        McpWebhookDelivery.Terminated({ ...ids, error })
      ),
      Match.when({ type: 'verification' }, ({ challenge }) =>
        McpWebhookDelivery.Verification({ ...ids, challenge })
      ),
      Match.orElse(({ type: _, ...event }) => McpWebhookDelivery.Event({ ...ids, event }))
    )
  }).pipe(Effect.provide(MacLive))
