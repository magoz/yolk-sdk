import { Long, type TelegramClient } from '@mtcute/web'
import { describe, expect, it } from '@effect/vitest'
import { Effect, Exit } from 'effect'
import { uploadFile } from '../../src/telegram-account/mtcute/upload.ts'

type Uploaded = Parameters<TelegramClient['uploadFile']>[0]

/** An `uploadFile` that reads a file to its end and sends it nowhere. */
const readingClient: Pick<TelegramClient, 'uploadFile'> = {
  uploadFile: async ({ file, fileName = '', fileMime = '' }) => {
    let size = 0

    if (file instanceof ReadableStream) {
      const reader = file.getReader()

      for (let read = await reader.read(); !read.done; read = await reader.read()) {
        size += read.value.byteLength
      }
    }

    return {
      inputFile: { _: 'inputFile', id: Long.ONE, parts: 1, name: fileName, md5Checksum: '' },
      size,
      mime: fileMime
    }
  }
}

const inputFile = {
  _: 'inputFile',
  id: Long.ONE,
  parts: 1,
  name: 'a.png',
  md5Checksum: ''
} as const

const file = {
  name: 'a.png',
  mimeType: 'image/png',
  size: 2,
  photo: true,
  caption: ''
}

const body = () =>
  new ReadableStream<Uint8Array>({
    start: controller => {
      controller.enqueue(new Uint8Array([1, 2]))
      controller.close()
    }
  })

describe('a file on its way to Telegram', () => {
  it.effect('becomes a photo, or a file as it is', () =>
    Effect.gen(function* () {
      const uploadsTo: TelegramClient['uploadFile'] = async () => ({
        inputFile,
        size: 2,
        mime: 'image/png'
      })

      const client = { uploadFile: uploadsTo }

      expect(yield* uploadFile(client, { ...file, body: body() })).toEqual({
        _: 'inputMediaUploadedPhoto',
        file: inputFile
      })
      expect(yield* uploadFile(client, { ...file, photo: false, body: body() })).toEqual({
        _: 'inputMediaUploadedDocument',
        forceFile: true,
        file: inputFile,
        mimeType: 'image/png',
        attributes: [{ _: 'documentAttributeFilename', fileName: 'a.png' }]
      })

      const cut = { uploadFile: async () => Promise.reject(new Error('closed')) }
      expect(yield* Effect.flip(uploadFile(cut, { ...file, body: body() }))).toMatchObject({
        reason: 'unreachable'
      })
    })
  )

  it.effect('leaves no part and no read under way once one part failed', () =>
    Effect.gen(function* () {
      let signal: AbortSignal | undefined
      let cancelled = false

      const stalled = new ReadableStream<Uint8Array>({
        pull: () => new Promise(() => undefined),
        cancel: () => {
          cancelled = true
        }
      })

      const client = {
        uploadFile: async (asked: Uploaded) => {
          signal = asked.abortSignal

          if (asked.file instanceof ReadableStream) {
            // Another part waits for its bytes.
            asked.file
              .getReader()
              .read()
              .catch(() => undefined)
          }

          return Promise.reject(new Error('a part failed, another waits'))
        }
      }

      yield* Effect.flip(uploadFile(client, { ...file, body: stalled }))
      expect([signal?.aborted, cancelled]).toEqual([true, true])
    })
  )

  it.effect('hands over every byte of a whole file, however it comes', () =>
    Effect.gen(function* () {
      const chunks = [[1, 2, 3], [], [4], [5, 6]]
      const got: Array<number> = []

      const client: Pick<TelegramClient, 'uploadFile'> = {
        uploadFile: async asked => {
          if (asked.file instanceof ReadableStream) {
            const reader = asked.file.getReader()

            for (let read = await reader.read(); !read.done; read = await reader.read()) {
              got.push(...read.value)
            }
          }

          return { inputFile, size: got.length, mime: 'image/png' }
        }
      }

      const whole = new ReadableStream<Uint8Array>({
        pull: controller => {
          const chunk = chunks.shift()

          if (chunk === undefined) controller.close()
          else controller.enqueue(new Uint8Array(chunk))
        }
      })

      yield* uploadFile(client, { ...file, size: 6, body: whole })
      expect(got).toEqual([1, 2, 3, 4, 5, 6])
    })
  )

  it.effect('takes neither a short file nor one that broke off for a whole one', () =>
    Effect.gen(function* () {
      const short = new ReadableStream<Uint8Array>({
        start: controller => {
          controller.enqueue(new Uint8Array([1]))
          controller.close()
        }
      })

      const broken = new ReadableStream<Uint8Array>({
        start: controller => {
          controller.enqueue(new Uint8Array([1, 2]))
        },
        pull: controller => controller.error(new Error('broke off'))
      })

      for (const given of [short, broken]) {
        const error = yield* Effect.flip(uploadFile(readingClient, { ...file, body: given }))
        expect(error).toMatchObject({ reason: 'unreachable' })
      }
    })
  )

  // As `mtcute` reads: with a buffer of its own, and never past the size it was told.
  it.effect('sends no file that goes on, or breaks, past its size', () =>
    Effect.gen(function* () {
      const stopping: Pick<TelegramClient, 'uploadFile'> = {
        uploadFile: async asked => {
          if (asked.file instanceof ReadableStream) {
            const reader = asked.file.getReader({ mode: 'byob' })
            let read = 0

            while (read < (asked.fileSize ?? 0)) {
              const { value } = await reader.read(new Uint8Array(4))
              read += value?.byteLength ?? 0
            }
          }

          return { inputFile, size: 4, mime: 'image/png' }
        }
      }

      const given = (after: (controller: ReadableStreamDefaultController<Uint8Array>) => void) => {
        let asked = 0

        return new ReadableStream<Uint8Array>({
          pull: controller => {
            asked += 1

            if (asked === 1) controller.enqueue(new Uint8Array([1, 2, 3, 4]))
            else after(controller)
          }
        })
      }

      const sent = (body: ReadableStream<Uint8Array>) =>
        Effect.exit(uploadFile(stopping, { ...file, size: 4, body }))

      expect(Exit.isSuccess(yield* sent(given(controller => controller.close())))).toBe(true)

      const longer = given(controller => controller.enqueue(new Uint8Array([5])))
      const broken = given(controller => controller.error(new Error('broke off')))

      expect(Exit.isFailure(yield* sent(longer))).toBe(true)
      expect(Exit.isFailure(yield* sent(broken))).toBe(true)
    })
  )

  it.effect('tells a reader with its own buffer that a file ended', () =>
    Effect.gen(function* () {
      const ends: Pick<TelegramClient, 'uploadFile'> = {
        uploadFile: async asked => {
          if (asked.file instanceof ReadableStream) {
            const reader = asked.file.getReader({ mode: 'byob' })

            while (!(await reader.read(new Uint8Array(4))).done);
          }

          return { inputFile, size: 2, mime: 'image/png' }
        }
      }

      const body = new ReadableStream<Uint8Array>({
        start: controller => {
          controller.enqueue(new Uint8Array([1, 2]))
          controller.close()
        }
      })

      yield* uploadFile(ends, { ...file, body })
    })
  )
})
