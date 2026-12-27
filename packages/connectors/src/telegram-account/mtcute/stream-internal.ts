import { type Context, Data, Effect } from 'effect'

/** All a reader is told of a part that did not come: the cause may name a person. */
class BodyBroke extends Data.TaggedError('BodyBroke')<Record<never, never>> {}

/**
 * A byte stream, the only kind a Worker's RPC can carry. It asks for a part when its reader wants
 * one, and runs `close` once it ended, failed or was cancelled.
 */
export const partsBody = <E>(
  next: Effect.Effect<Uint8Array<ArrayBuffer> | undefined, E>,
  close: Effect.Effect<void>,
  context: Context.Context<never>
) => {
  const run = Effect.runPromiseWith(context)

  return new ReadableStream<Uint8Array>({
    type: 'bytes',
    pull: controller =>
      run(
        next.pipe(
          Effect.mapError(() => new BodyBroke()),
          Effect.flatMap(part =>
            part === undefined
              ? Effect.andThen(
                  close,
                  Effect.sync(() => {
                    const waiting = 'byobRequest' in controller ? controller.byobRequest : null
                    controller.close()
                    // A reader that brought its own buffer hears of the end only so.
                    waiting?.respond(0)
                  })
                )
              : Effect.sync(() => controller.enqueue(part))
          ),
          Effect.onError(() => close)
        )
      ),
    cancel: () => run(close)
  })
}

/** A web stream's cancel rejected; cleanup is best effort, so it is dropped. */
class CancelFailed extends Data.TaggedError('CancelFailed')<{ readonly cause: unknown }> {}

/** A best-effort cancel, bounded: a source whose cancel never answers must not hold the caller. */
export const cancelWith = (cancel: () => Promise<void>) =>
  Effect.tryPromise({ try: cancel, catch: cause => new CancelFailed({ cause }) }).pipe(
    Effect.timeout('5 seconds'),
    Effect.ignore
  )

/** Stops a body nobody will read. One that is being read is left to its reader. */
export const cancelBody = (body: ReadableStream<Uint8Array>) =>
  body.locked ? Effect.void : cancelWith(() => body.cancel())
