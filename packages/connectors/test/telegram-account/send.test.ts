import { Long, networkMiddlewares, type TelegramClient, tl } from '@mtcute/web'
import { assert, describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { TelegramFailure } from '../../src/telegram-account/mtcute/connection.ts'
import { sendOnce } from '../../src/telegram-account/mtcute/send.ts'

type Middleware = ReturnType<typeof networkMiddlewares.floodWaiter>

type Ask = () => ReturnType<Middleware>

type Sent = tl.RpcMethod & { readonly _: 'messages.sendMessage' | 'messages.sendMedia' }

type Answer =
  | Parameters<typeof tl.RpcError.fromTl>[0]
  | tl.RawUpdateShortSentMessage
  | tl.RawUpdates

const short: tl.RawUpdateShortSentMessage = {
  _: 'updateShortSentMessage',
  id: 9,
  date: 1_767_225_600,
  pts: 1,
  ptsCount: 1
}

/** A client whose answers come through `mtcute`'s own middlewares, as `client.ts` has them. */
const clientOf = (answers: ReadonlyArray<() => Answer>) => {
  const seen: Array<Sent> = []
  const given: Array<Answer> = []
  const layers = networkMiddlewares.basic({ floodWaiter: { maxWait: 3_000 } })

  const manager = Object.create({
    teardownSignal: new AbortController().signal,
    _log: { warn: () => undefined }
  })

  const call: TelegramClient['call'] = async (request, params = {}) => {
    const asking = layers.reduceRight<Ask>(
      (next, layer) => () => layer({ request, manager, params }, next),
      async () => {
        if (request._ === 'messages.sendMessage' || request._ === 'messages.sendMedia')
          seen.push(Object.create(request))

        const answer = answers[given.length]?.()

        assert(answer !== undefined, 'asked too often')

        given.push(answer)

        return Promise.resolve<object>(answer)
      }
    )

    const result = await asking()
    const answer = given.find(one => one === result)

    assert(answer !== undefined)

    if ('errorCode' in answer) throw tl.RpcError.fromTl(answer)

    return Object.create(answer)
  }

  return { client: { call }, seen }
}

const asked = {
  key: 'session:submission',
  peer: { _: 'inputPeerUser', userId: 7, accessHash: Long.ONE },
  replyToId: undefined,
  text: 'Yes!',
  media: undefined
} as const

const answersWith = (code: number, text: string) => (): Answer => ({
  _: 'mt_rpc_error',
  errorCode: code,
  errorMessage: text
})

const failureOf = (answer: () => Answer) => {
  const { client, seen } = clientOf([answer, () => short])

  return Effect.flip(sendOnce(client, asked)).pipe(Effect.map(error => ({ error, seen })))
}

describe('one send', () => {
  it.effect('sends the text as it is, and the reply, under an id its key makes', () =>
    Effect.gen(function* () {
      const { client, seen } = clientOf([() => short, () => short, () => short])
      const made = { messageId: 9, sentAt: '2026-01-01T00:00:00Z' }

      expect(yield* sendOnce(client, asked)).toEqual(made)
      yield* sendOnce(client, { ...asked, replyToId: 5 })
      yield* sendOnce(client, { ...asked, key: 'session:another' })

      const [first, reply, another] = seen
      assert(first !== undefined && reply !== undefined && another !== undefined)
      expect(first.message).toBe('Yes!')
      expect(first.replyTo).toBeUndefined()
      expect(reply.replyTo).toEqual({ _: 'inputReplyToMessage', replyToMsgId: 5 })
      expect(reply.randomId.eq(first.randomId)).toBe(true)
      // Worked out apart: another for the same key would send a retried message twice.
      expect(first.randomId.toString()).toBe('-4593991307560933349')
      expect(another.randomId.eq(first.randomId)).toBe(false)
    })
  )

  it.effect('sends a file under the text, by the same rules', () =>
    Effect.gen(function* () {
      const { client, seen } = clientOf([() => short, () => short])
      const media = { _: 'inputMediaEmpty' } as const

      yield* sendOnce(client, asked)
      yield* sendOnce(client, { ...asked, media, replyToId: 5 })

      const [text, file] = seen
      assert(text !== undefined && file?._ === 'messages.sendMedia')
      expect(file).toMatchObject({ media, message: 'Yes!', replyTo: { replyToMsgId: 5 } })
      expect(file.randomId.eq(text.randomId)).toBe(true)

      for (const [code, tag] of [
        ['PHOTO_INVALID_DIMENSIONS', 'NotAPhoto'],
        ['IMAGE_PROCESS_FAILED', 'NotAPhoto'],
        ['MEDIA_CAPTION_TOO_LONG', 'TooLong']
      ] as const) {
        const refused = clientOf([answersWith(400, code)])
        const error = yield* Effect.flip(sendOnce(refused.client, { ...asked, media }))
        expect(error._tag, code).toBe(tag)
      }
    })
  )

  it.effect('takes trouble at Telegram for no answer, and never asks again by itself', () =>
    Effect.gen(function* () {
      for (const [code, text] of [
        [500, 'INTERNAL'],
        [-503, 'Timeout'],
        [500, 'RANDOM_ID_DUPLICATE'],
        [400, 'RANDOM_ID_DUPLICATE']
      ] as const) {
        const { error, seen } = yield* failureOf(answersWith(code, text))
        expect(error, text).toMatchObject({ reason: 'unreachable' })
        expect(seen, text).toHaveLength(1)
      }

      const cut = yield* failureOf(() => {
        throw new Error('closed')
      })

      expect(cut.error).toMatchObject({ reason: 'unreachable' })

      // Telegram answered, but named no message.
      const empty: Answer = { _: 'updates', updates: [], users: [], chats: [], date: 1, seq: 0 }
      expect((yield* failureOf(() => empty)).error).toMatchObject({ reason: 'unreachable' })
    })
  )

  it.effect('tells a refusal as one, with the seconds of any pause', () =>
    Effect.gen(function* () {
      for (const text of ['FLOOD_WAIT_2', 'FLOOD_WAIT_90', 'SLOWMODE_WAIT_30']) {
        const { error, seen } = yield* failureOf(answersWith(420, text))

        expect(error, text).toMatchObject({
          reason: 'rate_limited',
          seconds: Number(text.slice(text.lastIndexOf('_') + 1))
        })
        expect(seen, text).toHaveLength(1)
      }

      const long = yield* failureOf(answersWith(400, 'MESSAGE_TOO_LONG'))
      expect(long.error._tag).toBe('TooLong')
      const gone = yield* failureOf(answersWith(400, 'CHANNEL_PRIVATE'))
      expect(gone.error._tag).toBe('UnknownChat')
      const forbidden = yield* failureOf(answersWith(403, 'CHAT_WRITE_FORBIDDEN'))
      assert(forbidden.error instanceof TelegramFailure)
      expect(forbidden.error.reason).toBe('failed')
    })
  )

  it.effect('finds its own message in a group’s answer', () =>
    Effect.gen(function* () {
      const { client, seen } = clientOf([
        (): Answer => ({
          _: 'updates',
          updates: [
            { _: 'updateMessageID', id: 3, randomId: Long.ONE },
            { _: 'updateMessageID', id: 12, randomId: seen[0]?.randomId ?? Long.ZERO }
          ],
          users: [],
          chats: [],
          date: 1_767_225_600,
          seq: 0
        })
      ])

      expect(yield* sendOnce(client, asked)).toMatchObject({ messageId: 12 })
    })
  )
})
