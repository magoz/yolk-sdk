// Internal: a JSON object body whose one string field is a file in base64url, decoded as it
// streams. Not re-exported from any barrel.
import { Effect, Option, Result, Stream } from 'effect'
import * as Schema from 'effect/Schema'

/** Why a streamed body failed: too many bytes, or JSON or base64 that is not what was declared. */
export type JsonBase64Failure = 'response_too_large' | 'invalid_metadata'

export interface JsonBase64FieldOptions<E> {
  /** The top-level field whose string value is the file's base64url. */
  readonly field: string
  /** The most decoded bytes the field may have; one more fails `response_too_large`. */
  readonly maxBytes: number
  /**
   * The most bytes the body may have outside the field's base64 (every other field, keys,
   * punctuation, whitespace and the field's quotes); one more fails `response_too_large`.
   */
  readonly maxMetadataBytes: number
  readonly fail: (code: JsonBase64Failure) => E
  /**
   * Runs once, as the field's string starts, with the top-level fields before it (each parsed
   * from its raw JSON): a failure fails the body before any of its bytes; `Some(length)` is the
   * exact decoded length the field must have, so decoding past it fails `invalid_metadata` before
   * those bytes are emitted.
   */
  readonly onField: (
    fields: ReadonlyMap<string, unknown>
  ) => Result.Result<Option.Option<number>, JsonBase64Failure>
  /**
   * Checks every other top-level field once the body ended against the decoded length; runs
   * before the stream ends, so a failure here fails the body.
   */
  readonly onEnd: (
    fields: ReadonlyMap<string, unknown>,
    decodedBytes: number
  ) => Effect.Effect<void, E>
}

/**
 * The most bytes a body within `options`' limits has: the base64 of `maxBytes` (padded) plus
 * `maxMetadataBytes`, capped at the largest safe integer.
 */
export const jsonBase64MaxBodyBytes = (options: {
  readonly maxBytes: number
  readonly maxMetadataBytes: number
}) =>
  Math.min(4 * Math.ceil(options.maxBytes / 3) + options.maxMetadataBytes, Number.MAX_SAFE_INTEGER)

const sextets = (() => {
  const table = new Int8Array(128).fill(-1)
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

  for (let index = 0; index < letters.length; index++) table[letters.charCodeAt(index)] = index

  return table
})()

const isWhitespace = (byte: number) =>
  byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d

const quote = 0x22

const backslash = 0x5c

const comma = 0x2c

const openObject = 0x7b

const closeObject = 0x7d

const isOpen = (byte: number) => byte === openObject || byte === 0x5b

const isClose = (byte: number) => byte === closeObject || byte === 0x5d

const decodeKey = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String))

const decodeValue = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))

// Fatal: JSON text must be UTF-8; a lone invalid byte would otherwise decode to U+FFFD.
const text = (bytes: ReadonlyArray<number>) =>
  Result.getSuccess(
    Result.try(() => new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes)))
  )

type Scan =
  | { readonly at: 'start' }
  | { readonly at: 'key'; readonly first: boolean }
  | { readonly at: 'keyText'; escaped: boolean }
  | { readonly at: 'colon' }
  | { readonly at: 'value' }
  | { readonly at: 'data' }
  | { readonly at: 'skip'; depth: number; inString: boolean; escaped: boolean }
  | { readonly at: 'next' }
  | { readonly at: 'end' }

/**
 * Decodes the base64url string of `options.field` in a JSON object body as the body streams: each
 * chunk in, its decoded bytes out, so neither the JSON nor the base64 nor the file is ever whole
 * in memory (the other fields' raw JSON is kept, within `maxMetadataBytes`). The body must be one
 * UTF-8 JSON object holding the field once, as an unescaped string of base64url characters
 * (padding only at its end), else the stream fails with `invalid_metadata`; past `maxBytes`
 * decoded or `maxMetadataBytes` outside the field, with `response_too_large`. Each run of the
 * stream scans afresh.
 */
export const decodeJsonBase64Field = <E, B>(
  body: Stream.Stream<Uint8Array, B>,
  options: JsonBase64FieldOptions<E>
): Stream.Stream<Uint8Array, E | B> =>
  Stream.suspend(() => {
    const fields = new Map<string, unknown>()
    let scan: Scan = { at: 'start' }
    let key: Array<number> = []
    let raw: Array<number> = []
    let metadataBytes = 0
    let seenField = false
    // The exact decoded length the field must have, when `onField` named one.
    let expected: number | undefined
    // The base64 decoder: up to three sextets carried between chunks, then `=` padding.
    let carried = 0
    let carriedCount = 0
    let padding = 0
    let characters = 0
    let decoded = 0

    const fail = (code: JsonBase64Failure) => Effect.fail(options.fail(code))

    // Too many decoded bytes first (as one decode checks them), then more than the field declared.
    const overrun = () =>
      decoded > options.maxBytes
        ? Option.some<JsonBase64Failure>('response_too_large')
        : expected !== undefined && decoded > expected
          ? Option.some<JsonBase64Failure>('invalid_metadata')
          : Option.none()

    const keyName = () => Option.flatMap(text(key), decodeKey)

    const endValue = () => {
      const name = keyName()
      const value = Option.flatMap(text(raw), decodeValue)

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

          // Every byte but the field's base64 counts, its closing quote included.
          if (scan.at !== 'data' || byte === quote) {
            metadataBytes++

            if (metadataBytes > options.maxMetadataBytes) return fail('response_too_large')
          }

          switch (scan.at) {
            case 'start':
              if (isWhitespace(byte)) continue

              if (byte !== openObject) return fail('invalid_metadata')

              scan = { at: 'key', first: true }
              continue
            case 'key':
              if (isWhitespace(byte)) continue

              if (byte === closeObject && scan.first) {
                scan = { at: 'end' }
                continue
              }

              if (byte !== quote) return fail('invalid_metadata')

              key.push(byte)
              scan = { at: 'keyText', escaped: false }
              continue
            case 'keyText':
              key.push(byte)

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

                const length = options.onField(fields)

                if (Result.isFailure(length)) return fail(length.failure)

                expected = Option.getOrUndefined(length.success)
                seenField = true
                key = []
                scan = { at: 'data' }
                continue
              }

              raw.push(byte)

              scan =
                byte === quote
                  ? { at: 'skip', depth: 0, inString: true, escaped: false }
                  : isOpen(byte)
                    ? { at: 'skip', depth: 1, inString: false, escaped: false }
                    : { at: 'skip', depth: 0, inString: false, escaped: false }

              continue
            }

            case 'skip': {
              if (scan.inString) {
                raw.push(byte)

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
              if (
                scan.depth === 0 &&
                (byte === comma || byte === closeObject || isWhitespace(byte))
              ) {
                if (!endValue()) return fail('invalid_metadata')

                scan =
                  byte === comma
                    ? { at: 'key', first: false }
                    : byte === closeObject
                      ? { at: 'end' }
                      : { at: 'next' }

                continue
              }

              raw.push(byte)

              if (byte === quote) scan.inString = true
              else if (isOpen(byte)) scan.depth++
              else if (isClose(byte)) {
                scan.depth--

                if (scan.depth === 0) {
                  if (!endValue()) return fail('invalid_metadata')

                  scan = { at: 'next' }
                }
              }

              continue
            }

            case 'data': {
              if (byte === quote) {
                scan = { at: 'next' }
                continue
              }

              characters++

              if (byte === 0x3d) {
                padding++

                if (padding > 2) return fail('invalid_metadata')

                continue
              }

              // An escape (`\`) is no base64url character either.
              const value = byte < 128 ? (sextets[byte] ?? -1) : -1

              if (value < 0 || padding > 0) return fail('invalid_metadata')

              carried = (carried << 6) | value
              carriedCount++

              if (carriedCount === 4) {
                decoded += 3

                const failure = overrun()

                if (Option.isSome(failure)) return fail(failure.value)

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

              if (byte === comma) scan = { at: 'key', first: false }
              else if (byte === closeObject) scan = { at: 'end' }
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

      const failure = overrun()

      if (Option.isSome(failure)) return fail(failure.value)

      if (expected !== undefined && decoded !== expected) return fail('invalid_metadata')

      return options.onEnd(fields, decoded).pipe(Effect.as(tail))
    })

    return body.pipe(
      Stream.mapEffect(chunk),
      Stream.concat(Stream.fromEffect(finish)),
      Stream.filter(bytes => bytes.byteLength > 0)
    )
  })
