import { Long, type TelegramClient } from '@mtcute/web'
import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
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

const body = () => new ReadableStream<Uint8Array>()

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
})
