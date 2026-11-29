import { Context, Effect, Option, Predicate, Stream } from 'effect'
import * as Schema from 'effect/Schema'
import type { ToolCall } from '@yolk-sdk/agent/protocol'

// A streamed tool argument: one string parameter of a call that reaches the tool as bytes beside
// the call (a code mode script's large `content`), never as a JSON string the host holds. The
// call's params carry a placeholder in its place, so the registry, the tool ledger and every
// record of the call see a few characters, and the tool reads the bytes once, as a stream.

/** Starts every placeholder; a NUL leads it, so no text a person or a model writes matches it. */
export const streamedToolArgumentPrefix = '\u0000yolk-streamed-argument:'

/** What a call's params hold in place of a streamed argument of `size` UTF-8 bytes. */
export const streamedToolArgumentPlaceholder = (size: number) =>
  `${streamedToolArgumentPrefix}${size}`

/** Whether a parameter value is a streamed argument's placeholder. */
export const isStreamedToolArgumentPlaceholder = (value: unknown): value is string =>
  Predicate.isString(value) && value.startsWith(streamedToolArgumentPrefix)

/**
 * A streamed argument that cannot be read: its placeholder has no stream beside the call (a
 * replayed call, a placeholder a caller wrote itself), or its stream failed or did not yield the
 * bytes it declared (the script that sent it was cut off).
 */
export class ToolStreamedArgumentError extends Schema.TaggedError<ToolStreamedArgumentError>()(
  'ToolStreamedArgumentError',
  { message: Schema.String }
) {}

/** A streamed argument's UTF-8 bytes: exactly `size` of them, or a failure, never ended short. */
export type ToolStreamedArgumentBody = {
  readonly size: number
  readonly stream: Stream.Stream<Uint8Array, ToolStreamedArgumentError>
}

/** The stream a caller sends beside one call (`call.id`), for its parameter `field`. */
export type ToolStreamedArgumentSource = {
  readonly callId: string
  readonly field: string
  readonly size: number
  readonly stream: Stream.Stream<Uint8Array, ToolStreamedArgumentError>
}

/**
 * The streamed argument of the call running now, provided around that one call by its caller
 * (`provideToolStreamedArgument`). `take` answers it once, for its call and field only.
 */
export class ToolStreamedArguments extends Context.Service<
  ToolStreamedArguments,
  {
    readonly take: (input: {
      readonly callId: string
      readonly field: string
      readonly size: number
    }) => Option.Option<ToolStreamedArgumentBody>
  }
>()('@yolk-sdk/agent/tools/ToolStreamedArguments') {}

/**
 * `stream` held to `size` bytes: past them, or ended before them, it fails, so a consumer never
 * takes a cut or padded body for the declared one.
 */
const exactly = (
  size: number,
  stream: Stream.Stream<Uint8Array, ToolStreamedArgumentError>
): Stream.Stream<Uint8Array, ToolStreamedArgumentError> =>
  Stream.suspend(() => {
    let received = 0

    const mismatch = (what: string) =>
      new ToolStreamedArgumentError({
        message: `The streamed argument ${what} the ${size} bytes it declared.`
      })

    return stream.pipe(
      Stream.mapEffect(chunk => {
        received += chunk.byteLength

        return received > size ? Effect.fail(mismatch('ran past')) : Effect.succeed(chunk)
      }),
      Stream.concat(
        Stream.suspend(() =>
          received === size ? Stream.empty : Stream.fail(mismatch('ended before'))
        )
      )
    )
  })

/**
 * Runs `effect` (one tool call) with `source` as its streamed argument: the caller that took the
 * argument out of the call's params (code mode's Dynamic Worker executor) provides it, and the
 * tool reads it with `toolStreamedArgument`. The body is held to `source.size`.
 */
export const provideToolStreamedArgument =
  (source: ToolStreamedArgumentSource) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.suspend(() => {
      let taken = false

      return Effect.provideService(
        effect,
        ToolStreamedArguments,
        ToolStreamedArguments.of({
          take: input => {
            if (
              taken ||
              input.callId !== source.callId ||
              input.field !== source.field ||
              input.size !== source.size
            ) {
              return Option.none()
            }

            taken = true

            return Option.some({ size: source.size, stream: exactly(source.size, source.stream) })
          }
        })
      )
    })

const missing = (field: string) =>
  new ToolStreamedArgumentError({
    message: `The streamed ${field} did not reach this call; send it again.`
  })

const placeholderSize = (value: string) => {
  const digits = value.slice(streamedToolArgumentPrefix.length)
  const size = /^(0|[1-9]\d*)$/.test(digits) ? Number(digits) : Number.NaN

  return Number.isSafeInteger(size) ? Option.some(size) : Option.none()
}

/**
 * A streamed tool's view of its parameter `field` (`ToolRegistration.streamedArgument`), whose
 * decoded value is `value`: `None` when it is the value itself (a JSON string, as for any call),
 * the body when it is the placeholder of a stream sent beside this call. A placeholder without its
 * stream (taken already, sent for another call, or never sent) fails: its bytes are not here.
 */
export const toolStreamedArgument = (input: {
  readonly call: ToolCall
  readonly field: string
  readonly value: string
}): Effect.Effect<Option.Option<ToolStreamedArgumentBody>, ToolStreamedArgumentError> => {
  if (!isStreamedToolArgumentPlaceholder(input.value)) return Effect.succeedNone

  const size = placeholderSize(input.value)

  if (Option.isNone(size)) return Effect.fail(missing(input.field))

  return Effect.serviceOption(ToolStreamedArguments).pipe(
    Effect.flatMap(service =>
      Option.match(
        Option.flatMap(service, streamed =>
          streamed.take({ callId: input.call.id, field: input.field, size: size.value })
        ),
        {
          onNone: () => Effect.fail(missing(input.field)),
          onSome: body => Effect.succeed(Option.some(body))
        }
      )
    )
  )
}
