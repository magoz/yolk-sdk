// Internal: a JSON object body whose one string field is a file in base64, decoded as it streams.
// Not re-exported from any barrel.
import { Effect, Option, Stream } from 'effect'
import * as Schema from 'effect/Schema'

/** How a field's base64 is written: the standard alphabet (`+`, `/`) or the URL one (`-`, `_`). */
export type Base64Alphabet = 'standard' | 'url'

/** Why a streamed body failed: too many bytes, or JSON or base64 that is not what was declared. */
export type JsonBase64Failure = 'response_too_large' | 'invalid_metadata'

export interface JsonBase64FieldOptions<E> {
  /** The top-level field whose string value is the file's base64. */
  readonly field: string
  readonly alphabet: Base64Alphabet
  /** The most decoded bytes the field may have; one more fails `response_too_large`. */
  readonly maxBytes: number
  /** The most bytes every other field's raw JSON may take together (keys included). */
  readonly maxMetadataBytes: number
  readonly fail: (code: JsonBase64Failure) => E
  /**
   * Checks the other top-level fields once the body ended (each parsed from its raw JSON) against
   * the decoded length; runs before the stream ends, so a failure here fails the body.
   */
  readonly onEnd: (
    fields: ReadonlyMap<string, unknown>,
    decodedBytes: number
  ) => Effect.Effect<void, E>
}

const sextets = (alphabet: Base64Alphabet) => {
  const table = new Int8Array(128).fill(-1)

  const letters = `ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789${
    alphabet === 'url' ? '-_' : '+/'
  }`

  for (let index = 0; index < letters.length; index++) table[letters.charCodeAt(index)] = index

  return table
}

const isWhitespace = (byte: number) =>
  byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d

const quote = 0x22

const decodeKey = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String))

const decodeValue = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))

const backslash = 0x5c

type Scan =
  | { readonly at: 'start' }
  | { readonly at: 'key'; readonly first: boolean }
  | { readonly at: 'keyText'; escaped: boolean }
  | { readonly at: 'colon' }
  | { readonly at: 'value' }
  | { readonly at: 'data'; escaped: boolean }
  | { readonly at: 'skip'; depth: number; inString: boolean; escaped: boolean }
  | { readonly at: 'next' }
  | { readonly at: 'end' }

/**
 * Decodes the base64 string of `options.field` in a JSON object body as the body streams: each
 * chunk in, its decoded bytes out, so neither the JSON nor the base64 nor the file is ever whole
 * in memory (the other fields' raw JSON is kept, within `maxMetadataBytes`). The body must be one
 * JSON object holding the field once, as a string of the alphabet's characters (padding only at
 * its end; `\/` is the one escape taken, as JSON writers may escape `/`), else the stream fails
 * with `invalid_metadata`; past `maxBytes` decoded, with `response_too_large`. Each run of the
 * stream scans afresh.
 */
export const decodeJsonBase64Field = <E, B>(
  body: Stream.Stream<Uint8Array, B>,
  options: JsonBase64FieldOptions<E>
): Stream.Stream<Uint8Array, E | B> =>
  Stream.suspend(() => {
    const table = sextets(options.alphabet)
    const fields = new Map<string, unknown>()
    let scan: Scan = { at: 'start' }
    let key: Array<number> = []
    let raw: Array<number> = []
    let metadataBytes = 0
    let seenField = false
    // The base64 decoder: up to three sextets carried between chunks, then `=` padding.
    let carried = 0
    let carriedCount = 0
    let padding = 0
    let characters = 0
    let decoded = 0

    const fail = (code: JsonBase64Failure) => Effect.fail(options.fail(code))

    const keep = (target: Array<number>, byte: number) => {
      metadataBytes++

      if (metadataBytes > options.maxMetadataBytes) return false

      target.push(byte)

      return true
    }

    const text = (bytes: ReadonlyArray<number>) => new TextDecoder().decode(Uint8Array.from(bytes))

    const keyName = () => decodeKey(text(key))

    const endValue = () => {
      const name = keyName()
      const value = decodeValue(text(raw))

      if (Option.isNone(name) || Option.isNone(value) || fields.has(name.value)) return false

      fields.set(name.value, value.value)
      raw = []
      key = []

      return true
    }

    const chunk = (bytes: Uint8Array) =>
      Effect.suspend(() => {
        const out = new Uint8Array(Math.ceil((bytes.byteLength * 3) / 4) + 3)
        let written = 0

        for (let index = 0; index < bytes.byteLength; index++) {
          const byte = bytes[index] ?? 0

          switch (scan.at) {
            case 'start':
              if (isWhitespace(byte)) continue

              if (byte !== 0x7b) return fail('invalid_metadata')

              scan = { at: 'key', first: true }
              continue
            case 'key':
              if (isWhitespace(byte)) continue

              if (byte === 0x7d && scan.first) {
                scan = { at: 'end' }
                continue
              }

              if (byte !== quote || !keep(key, byte)) return fail('invalid_metadata')

              scan = { at: 'keyText', escaped: false }
              continue
            case 'keyText':
              if (!keep(key, byte)) return fail('invalid_metadata')

              if (scan.escaped) scan.escaped = false
              else if (byte === backslash) scan.escaped = true
              else if (byte === quote) scan = { at: 'colon' }

              continue
            case 'colon':
              if (isWhitespace(byte)) continue

              if (byte !== 0x3a) return fail('invalid_metadata')

              scan = { at: 'value' }
              continue
            case 'value': {
              if (isWhitespace(byte)) continue

              const name = keyName()

              if (Option.isNone(name)) return fail('invalid_metadata')

              if (name.value === options.field) {
                if (seenField || byte !== quote) return fail('invalid_metadata')

                seenField = true
                key = []
                scan = { at: 'data', escaped: false }
                continue
              }

              if (!keep(raw, byte)) return fail('invalid_metadata')

              scan =
                byte === quote
                  ? { at: 'skip', depth: 0, inString: true, escaped: false }
                  : byte === 0x7b || byte === 0x5b
                    ? { at: 'skip', depth: 1, inString: false, escaped: false }
                    : { at: 'skip', depth: 0, inString: false, escaped: false }

              continue
            }

            case 'skip': {
              if (scan.inString) {
                if (!keep(raw, byte)) return fail('invalid_metadata')

                if (scan.escaped) scan.escaped = false
                else if (byte === backslash) scan.escaped = true
                else if (byte === quote) {
                  scan.inString = false

                  if (scan.depth === 0) {
                    if (!endValue()) return fail('invalid_metadata')

                    scan = { at: 'next' }
                  }
                }

                continue
              }

              // A scalar ends where its object goes on: the byte is the object's, not the value's.
              if (scan.depth === 0 && (byte === 0x2c || byte === 0x7d || isWhitespace(byte))) {
                if (!endValue()) return fail('invalid_metadata')

                scan = { at: 'next' }
                index--
                continue
              }

              if (!keep(raw, byte)) return fail('invalid_metadata')

              if (byte === quote) scan.inString = true
              else if (byte === 0x7b || byte === 0x5b) scan.depth++
              else if (byte === 0x7d || byte === 0x5d) {
                scan.depth--

                if (scan.depth === 0) {
                  if (!endValue()) return fail('invalid_metadata')

                  scan = { at: 'next' }
                }
              }

              continue
            }

            case 'data': {
              if (scan.escaped) {
                // `\/` is `/`; base64 needs no other escape.
                if (byte !== 0x2f) return fail('invalid_metadata')

                scan.escaped = false
              } else if (byte === backslash) {
                scan.escaped = true
                continue
              } else if (byte === quote) {
                scan = { at: 'next' }
                continue
              }

              characters++

              if (byte === 0x3d) {
                padding++

                if (padding > 2) return fail('invalid_metadata')

                continue
              }

              const value = byte < 128 ? (table[byte] ?? -1) : -1

              if (value < 0 || padding > 0) return fail('invalid_metadata')

              carried = (carried << 6) | value
              carriedCount++

              if (carriedCount === 4) {
                decoded += 3

                if (decoded > options.maxBytes) return fail('response_too_large')

                out[written++] = (carried >> 16) & 0xff
                out[written++] = (carried >> 8) & 0xff
                out[written++] = carried & 0xff
                carried = 0
                carriedCount = 0
              }

              continue
            }

            case 'next':
              if (isWhitespace(byte)) continue

              if (byte === 0x2c) scan = { at: 'key', first: false }
              else if (byte === 0x7d) scan = { at: 'end' }
              else return fail('invalid_metadata')

              continue
            case 'end':
              if (!isWhitespace(byte)) return fail('invalid_metadata')

              continue
          }
        }

        return Effect.succeed(out.subarray(0, written))
      })

    // The last group: two or three sextets are one or two bytes; one is never whole. Padding, when
    // present, must complete the group.
    const finish = Effect.suspend(() => {
      if (scan.at !== 'end' || !seenField) return fail('invalid_metadata')

      if (
        carriedCount === 1 ||
        (padding > 0 && (characters % 4 !== 0 || padding !== 4 - carriedCount))
      )
        return fail('invalid_metadata')

      const tail = new Uint8Array(carriedCount === 0 ? 0 : carriedCount - 1)

      if (carriedCount === 2) tail[0] = (carried >> 4) & 0xff

      if (carriedCount === 3) {
        tail[0] = (carried >> 10) & 0xff
        tail[1] = (carried >> 2) & 0xff
      }

      decoded += tail.byteLength

      if (decoded > options.maxBytes) return fail('response_too_large')

      return options.onEnd(fields, decoded).pipe(Effect.as(tail))
    })

    return body.pipe(
      Stream.mapEffect(chunk),
      Stream.concat(Stream.fromEffect(finish)),
      Stream.filter(bytes => bytes.byteLength > 0)
    )
  })
