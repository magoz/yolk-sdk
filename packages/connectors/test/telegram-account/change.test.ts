import { Long, type TelegramClient, tl } from '@mtcute/web'
import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { TelegramChangeTo } from '../../src/telegram-account/index.ts'
import { changeOnce } from '../../src/telegram-account/mtcute/change.ts'
import { TooLong, TooOld } from '../../src/telegram-account/mtcute/connection.ts'

const clientOf = (error?: tl.RpcError, ptsCount = 1) => {
  const seen: Array<object> = []

  const call: TelegramClient['call'] = async (request, params) => {
    seen.push({ ...request }, { retries: params?.maxRetryCount })

    if (error !== undefined) throw error

    return Object.create({ ptsCount })
  }

  return { client: { call }, seen }
}

const person: tl.TypeInputPeer = { _: 'inputPeerUser', userId: 7, accessHash: Long.ONE }

const channel: tl.TypeInputPeer = { _: 'inputPeerChannel', channelId: 3, accessHash: Long.ONE }

const deleted = TelegramChangeTo.cases.Deleted.make({})

const edited = TelegramChangeTo.cases.Edited.make({ text: 'New' })

describe('one change', () => {
  it.effect('edits, and deletes for everyone: a channel’s within the channel', () =>
    Effect.gen(function* () {
      const { client, seen } = clientOf()

      yield* changeOnce(client, { peer: person, messageId: 5, to: edited })
      yield* changeOnce(client, { peer: person, messageId: 5, to: deleted })
      yield* changeOnce(client, { peer: channel, messageId: 5, to: deleted })

      const once = { retries: 0 }

      expect(seen).toEqual([
        { _: 'messages.editMessage', peer: person, id: 5, message: 'New' },
        once,
        { _: 'messages.deleteMessages', revoke: true, id: [5] },
        once,
        {
          _: 'channels.deleteMessages',
          channel: { _: 'inputChannel', channelId: 3, accessHash: Long.ONE },
          id: [5]
        },
        once
      ])
    })
  )

  it.effect('takes a delete of nothing for no answer', () =>
    Effect.gen(function* () {
      const { client } = clientOf(undefined, 0)

      const error = yield* Effect.flip(
        changeOnce(client, { peer: person, messageId: 5, to: deleted })
      )

      expect(error).toMatchObject({ reason: 'unreachable' })
    })
  )

  it.effect('tells a refusal from no answer', () =>
    Effect.gen(function* () {
      for (const [code, text, expected] of [
        [400, 'MESSAGE_EDIT_TIME_EXPIRED', new TooOld()],
        [400, 'MESSAGE_TOO_LONG', new TooLong()],
        [403, 'MESSAGE_DELETE_FORBIDDEN', { reason: 'failed' }],
        [420, 'FLOOD_WAIT_9', { reason: 'rate_limited', seconds: 9 }],
        [500, 'INTERNAL', { reason: 'unreachable' }]
      ] as const) {
        const { client } = clientOf(
          tl.RpcError.fromTl({ _: 'mt_rpc_error', errorCode: code, errorMessage: text })
        )

        const error = yield* Effect.flip(
          changeOnce(client, { peer: person, messageId: 5, to: edited })
        )

        expect(error, text).toMatchObject(expected)
      }
    })
  )
})
