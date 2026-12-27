import type { TelegramClient, tl } from '@mtcute/web'
import { Data, Effect } from 'effect'
import { partsBody, cancelWith } from './stream-internal.ts'
import type { TelegramSendFile } from '../index.ts'
import { failure } from './failure.ts'

/** The file ended short of its size, or broke off. */
class FileBroke extends Data.TaggedError('FileBroke')<Record<never, never>> {}

/**
 * `body` for `mtcute`, which locks what it reads and never lets go of it: here its reader is let go
 * with the scope. It also takes a short last part for the end, and never asks past the size it was
 * told. So a short or a longer file breaks off instead, and `whole` reads on to the end.
 */
const readable = Effect.fnUntraced(function* (body: ReadableStream<Uint8Array>, size: number) {
  const reader = yield* Effect.acquireRelease(
    Effect.sync(() => body.getReader()),
    reader => cancelWith(() => reader.cancel())
  )

  let received = 0

  const next = Effect.gen(function* () {
    for (;;) {
      const read = yield* Effect.tryPromise({
        try: () => reader.read(),
        catch: () => new FileBroke()
      })

      if (read.done) return received === size ? undefined : yield* Effect.fail(new FileBroke())

      received += read.value.byteLength

      if (received > size) return yield* Effect.fail(new FileBroke())

      // A byte stream takes no empty part.
      if (read.value.byteLength > 0) return new Uint8Array(read.value)
    }
  })

  return { file: partsBody(next, Effect.void, yield* Effect.context<never>()), whole: next }
})

/**
 * Brings a file to Telegram in parts, and names it as the photo or the file it will be sent as.
 * However it ends, no part goes on: `mtcute` sends several at once, each for as long as it takes.
 */
export const uploadFile = (
  client: Pick<TelegramClient, 'uploadFile'>,
  { body, mimeType, name, photo, size }: TelegramSendFile
) =>
  Effect.gen(function* () {
    const { file, whole } = yield* readable(body, size)

    const { signal } = yield* Effect.acquireRelease(
      Effect.sync(() => new AbortController()),
      controller => Effect.sync(() => controller.abort())
    )

    const uploaded = yield* Effect.tryPromise({
      try: () =>
        client.uploadFile({
          file,
          fileSize: size,
          fileName: name,
          fileMime: mimeType,
          abortSignal: signal
        }),
      catch: failure
    })

    // Before a send may name it.
    yield* whole.pipe(Effect.mapError(failure))

    return uploaded
  }).pipe(
    Effect.scoped,
    Effect.map(({ inputFile: file }): tl.TypeInputMedia =>
      photo
        ? { _: 'inputMediaUploadedPhoto', file }
        : {
            _: 'inputMediaUploadedDocument',
            // As it is, whatever it holds: Telegram would make a video of a GIF.
            forceFile: true,
            file,
            mimeType,
            attributes: [{ _: 'documentAttributeFilename', fileName: name }]
          }
    )
  )
