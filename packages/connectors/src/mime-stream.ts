import { Data, Effect, Stream } from 'effect'
import { bytesToBase64 } from './base64-internal.ts'
import type { ConnectorUploadBody } from './file-transfer.ts'

/**
 * Streamed MIME pieces for outgoing messages whose attachments a host streams (its stored files):
 * base64 transfer encoding a chunk at a time, in the 76-character CRLF lines RFC 2045 asks for,
 * with the exact length known from the byte count alone, so a message of streamed parts declares
 * its size before its first byte and never holds a part whole.
 */

/** Characters per base64 line (RFC 2045), the lines joined by CRLF (none after the last). */
export const mimeBase64LineLength = 76

/** The length of `size` bytes as base64 in 76-character lines joined by CRLF. */
export const base64MimeLinesLength = (size: number) => {
  const encoded = 4 * Math.ceil(size / 3)

  return encoded === 0 ? 0 : encoded + 2 * (Math.ceil(encoded / mimeBase64LineLength) - 1)
}

const encoder = new TextEncoder()

/**
 * `body` as base64 in 76-character lines joined by CRLF (no CRLF after the last line), exactly
 * what `base64MimeLinesLength` counts. At most two input bytes and a line's position are carried
 * between chunks; each chunk is encoded where it is.
 */
export const streamBase64MimeLines = <E>(
  body: Stream.Stream<Uint8Array, E>
): Stream.Stream<Uint8Array, E> =>
  Stream.unwrap(
    Effect.sync(() => {
      let carry = new Uint8Array(0)
      let column = 0

      // Lays `encoded` out from the current column, a CRLF before every line but the first.
      const lines = (encoded: string) => {
        let out = ''
        let offset = 0

        while (offset < encoded.length) {
          if (column === mimeBase64LineLength) {
            out += '\r\n'
            column = 0
          }

          const take = Math.min(mimeBase64LineLength - column, encoded.length - offset)

          out += encoded.slice(offset, offset + take)
          offset += take
          column += take
        }

        return out
      }

      const encodeChunk = (chunk: Uint8Array) => {
        const joined = new Uint8Array(carry.byteLength + chunk.byteLength)

        joined.set(carry, 0)
        joined.set(chunk, carry.byteLength)

        const whole = joined.byteLength - (joined.byteLength % 3)

        carry = joined.slice(whole)

        return encoder.encode(lines(bytesToBase64(joined.subarray(0, whole))))
      }

      return body.pipe(
        Stream.map(encodeChunk),
        Stream.concat(
          Stream.suspend(() => {
            const last = carry.byteLength === 0 ? '' : lines(bytesToBase64(carry))

            carry = new Uint8Array(0)

            return last === '' ? Stream.empty : Stream.succeed(encoder.encode(last))
          })
        ),
        Stream.filter(chunk => chunk.byteLength > 0)
      )
    })
  )

/** A piece of a message: text as it is, or a streamed part base64-encoded in lines. */
export type StreamedMimePiece<E> = Data.TaggedEnum<{
  Text: { readonly text: string }
  Base64: { readonly body: ConnectorUploadBody<E> }
}>

interface StreamedMimePieceDefinition extends Data.TaggedEnum.WithGenerics<1> {
  readonly taggedEnum: StreamedMimePiece<this['A']>
}

/** Constructors (`StreamedMimePiece.Text({ text })`, `.Base64({ body })`) and `$match`. */
export const StreamedMimePiece = Data.taggedEnum<StreamedMimePieceDefinition>()

/**
 * The pieces as one streamed body of known size: text pieces as UTF-8, streamed parts as base64
 * lines (`streamBase64MimeLines`). Each part is held to its size by its caller; the size here is
 * what the pieces add up to.
 */
export const streamedMime = <E>(
  pieces: ReadonlyArray<StreamedMimePiece<E>>
): ConnectorUploadBody<E> => {
  const size = pieces.reduce(
    (total, piece) =>
      total +
      StreamedMimePiece.$match(piece, {
        Text: ({ text }) => encoder.encode(text).byteLength,
        Base64: ({ body }) => base64MimeLinesLength(body.size)
      }),
    0
  )

  return {
    size,
    stream: Stream.fromIterable(pieces).pipe(
      Stream.flatMap((piece): Stream.Stream<Uint8Array, E> =>
        StreamedMimePiece.$match(piece, {
          Text: ({ text }) => Stream.succeed(encoder.encode(text)),
          Base64: ({ body }) => streamBase64MimeLines(body.stream)
        })
      )
    )
  }
}
