/**
 * A signed, expiring `requestState` (HMAC-SHA-256): the server keeps nothing between two rounds of
 * a call, so what it must remember travels through the client. Signed, not encrypted: the client
 * can read the payload. The binding is part of what is signed and is not in the state.
 */
import { Clock, Effect, Layer, Option, Predicate, Result } from 'effect'
import * as Schema from 'effect/Schema'
import { Mac, SecureRandom } from 'effect/crypto'
import { Base64Url } from 'effect/encoding'

const MacLive = Mac.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto))

const encoder = new TextEncoder()

const minKeyBytes = 32

const stateVersion = 'mcp1'

export type StateCodec<A> = {
  readonly mint: (payload: A) => Effect.Effect<string, Schema.SchemaError>
  /** None for anything but an unexpired state minted under this key and binding. */
  readonly verify: (raw: string | undefined) => Effect.Effect<Option.Option<A>>
}

/** Why `key` cannot sign, or none. */
export const stateKeyProblem = (key: Uint8Array | string) =>
  keyBytes(key).length < minKeyBytes
    ? Option.some(`approvals.key must be at least ${minKeyBytes} bytes`)
    : Option.none<string>()

const keyBytes = (key: Uint8Array | string) => (Predicate.isString(key) ? encoder.encode(key) : key)

export const makeStateCodec = <A, I>(options: {
  readonly schema: Schema.Codec<A, I>
  readonly key: Uint8Array | string
  readonly binding: string
  readonly ttlSeconds: number
}): StateCodec<A> => {
  const Envelope = Schema.fromJsonString(
    Schema.Struct({ p: Schema.toCodecJson(options.schema), exp: Schema.Finite })
  )

  const decodeEnvelope = Schema.decodeUnknownOption(Envelope)

  const signed = (body: string) => encoder.encode(`${options.binding}\0${body}`)

  // The key was checked when the approvals were made (`stateKeyProblem`): failing here is a defect.
  const key = Effect.orDie(Mac.key(Mac.hmacSha256, keyBytes(options.key)))

  const mint = (payload: A) =>
    Effect.gen(function* () {
      const mac = yield* Mac.Mac
      const now = yield* Clock.currentTimeMillis

      const json = yield* Schema.encodeEffect(Envelope)({
        p: payload,
        exp: now + options.ttlSeconds * 1000
      })

      const body = Base64Url.encode(json)
      const tag = yield* Effect.orDie(mac.sign(yield* key, signed(body)))

      return `${stateVersion}.${body}.${Base64Url.encode(tag)}`
    }).pipe(Effect.provide(MacLive))

  const verify = (raw: string | undefined) =>
    Effect.gen(function* () {
      const [version, body, tag, ...rest] = (raw ?? '').split('.')

      if (version !== stateVersion || body === undefined || tag === undefined || rest.length > 0)
        return Option.none<A>()

      const tagBytes = Base64Url.decode(tag)

      if (Result.isFailure(tagBytes)) return Option.none<A>()

      const mac = yield* Mac.Mac

      if (!(yield* Effect.orDie(mac.verify(yield* key, tagBytes.success, signed(body)))))
        return Option.none<A>()

      const now = yield* Clock.currentTimeMillis

      return Result.getSuccess(Base64Url.decodeString(body)).pipe(
        Option.flatMap(decodeEnvelope),
        Option.filter(envelope => now < envelope.exp),
        Option.map(envelope => envelope.p)
      )
    }).pipe(Effect.provide(MacLive))

  return { mint, verify }
}
