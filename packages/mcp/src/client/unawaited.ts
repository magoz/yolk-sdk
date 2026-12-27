import { Duration, Effect, Exit, Fiber, Match, Option, Predicate, Ref } from 'effect'
import * as Schema from 'effect/Schema'
import { HttpClient, type HttpClientRequest, HttpClientResponse } from 'effect/http'

/** The time for one such message, and for the last ones of a connection together. */
const patience = Duration.seconds(2)

/**
 * The part of it a closing connection gives a cancellation to be on its way: the host's HTTP client
 * may close next, and with it every request that has only begun.
 */
const grace = Duration.millis(250)

const decodeMessage = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ method: Schema.optionalKey(Schema.String) }))
)

const sentMessage = ({ body, method }: HttpClientRequest.HttpClientRequest) =>
  method === 'POST' && Predicate.isTagged(body, 'Uint8Array')
    ? decodeMessage(new TextDecoder().decode(body.body))
    : Option.none()

/**
 * Messages whose answer changes nothing. Effect's transport waits for each, and fails for one of
 * them:
 *
 * - An answer to a request of the server (a `ping`, in the middle of a call). A server that
 *   refuses it still answers the call, but Effect fails the call with that refusal. A host reads
 *   the 401 as the call's own, renews its token and runs the tool a second time. So whatever
 *   becomes of such an answer, it counts as taken.
 * - The cancellation of a call, sent while the caller waits for the call to end. It is let go of.
 *   Only a connection that closes waits for it, and shortly.
 * - The `DELETE` that ends a session. It follows the cancellation and shares its time. An
 *   interrupted connection sends none: the server lets the session expire.
 */
export const unawaited = (http: HttpClient.HttpClient) =>
  Effect.gen(function* () {
    const interrupted = yield* Ref.make(false)
    const cancellation = yield* Ref.make(Option.none<Fiber.Fiber<void>>())

    const cancelled = Effect.flatMap(
      Ref.get(cancellation),
      Option.match({ onNone: () => Effect.void, onSome: Fiber.await })
    )

    const client = HttpClient.transform(http, (sent, request) => {
      const taken = Effect.sync(() =>
        HttpClientResponse.fromWeb(request, new Response(null, { status: 202 }))
      )

      const briefly = <A, E>(sending: Effect.Effect<A, E>, time = patience) =>
        sending.pipe(Effect.timeoutOption(time), Effect.ignore, Effect.andThen(taken))

      if (request.method === 'DELETE') {
        return Effect.flatMap(Ref.get(interrupted), isInterrupted =>
          isInterrupted
            ? taken
            : briefly(Effect.andThen(cancelled, sent), Duration.subtract(patience, grace))
        )
      }

      return Option.match(sentMessage(request), {
        onNone: () => sent,
        onSome: ({ method }) =>
          Match.value(method).pipe(
            Match.when(undefined, () => briefly(sent)),
            Match.when('notifications/cancelled', () =>
              // In a scope of its own: the call's, which would abort it, closes next.
              HttpClient.withScope(http)
                .execute(request)
                .pipe(
                  Effect.scoped,
                  Effect.timeoutOption(patience),
                  Effect.ignore,
                  Effect.forkDetach({ startImmediately: true }),
                  Effect.flatMap(fiber => Ref.set(cancellation, Option.some(fiber))),
                  Effect.andThen(taken)
                )
            ),
            Match.orElse(() => sent)
          )
      })
    })

    // Finalizers run in reverse, so this one has to be added after the transport's own.
    const onClose = Effect.addFinalizer(exit =>
      Ref.set(interrupted, Exit.hasInterrupts(exit)).pipe(
        Effect.andThen(Effect.timeoutOption(cancelled, grace))
      )
    )

    return { client, onClose }
  })
