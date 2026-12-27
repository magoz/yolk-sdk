import type { FileLocation, networkMiddlewares, TelegramClient } from '@mtcute/web'
import { Effect, Semaphore } from 'effect'
import type { TelegramFailure } from './connection.ts'

/**
 * How many parts of a file are asked for ahead of its reader. `mtcute` would otherwise read as fast
 * as Telegram answers and keep what nobody took yet. A part is 128 KiB for every file a tool takes,
 * so this holds 2 MiB.
 */
export const partsAhead = 16

/**
 * The longest pause a part waits out. Chosen to leave 5 of the 20 seconds a part has
 * (`telegramAnswerSeconds`) to ask again and get it. `mtcute` asks for a file's parts with leave to
 * sleep through any pause, so a long one would only look like a download that broke off.
 */
export const longestPartWaitMs = 15_000

/** Has a longer pause told, with its seconds. Goes before the middleware that sleeps. */
export const tellLongPauses: ReturnType<typeof networkMiddlewares.floodWaiter> = (context, next) =>
  (context.params?.floodSleepThreshold ?? 0) <= longestPartWaitMs
    ? next(context)
    : next({
        ...context,
        params: { ...context.params, floodSleepThreshold: longestPartWaitMs }
      })

/** A file's parts in order, then undefined. The download ends with the scope. */
export const fileParts = (
  client: Pick<TelegramClient, 'downloadAsIterable'>,
  file: FileLocation,
  failure: (cause: unknown) => TelegramFailure
) =>
  Effect.acquireRelease(
    Effect.sync(() => new AbortController()),
    controller => Effect.sync(() => controller.abort())
  ).pipe(
    Effect.map(({ signal }) => {
      const room = Semaphore.makeUnsafe(partsAhead)

      const parts = client.downloadAsIterable(file, {
        abortSignal: signal,
        throttle: () => Effect.runPromise(Effect.asVoid(room.take(1)), { signal })
      })

      return Effect.tryPromise({ try: () => parts.next(), catch: failure }).pipe(
        Effect.flatMap(part =>
          // An empty one ends a file of another size than Telegram said; a byte stream takes none.
          part.done === true || part.value.byteLength === 0
            ? Effect.undefined
            : Effect.as(room.release(1), new Uint8Array(part.value))
        )
      )
    })
  )
