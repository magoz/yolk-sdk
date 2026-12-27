import { type TelegramClient, tl } from '@mtcute/web'
import { Effect } from 'effect'
import { TelegramChangeTo } from '../index.ts'
import { TooOld } from './connection.ts'
import { once, unanswered, writeFailure } from './send.ts'

/** The channel of a supergroup's or a channel's peer: their messages are deleted within it. */
const channelOf = (peer: tl.TypeInputPeer): tl.TypeInputChannel | undefined => {
  if (peer._ === 'inputPeerChannel') {
    return { _: 'inputChannel', channelId: peer.channelId, accessHash: peer.accessHash }
  }

  return peer._ === 'inputPeerChannelFromMessage'
    ? { ...peer, _: 'inputChannelFromMessage' }
    : undefined
}

const changeFailure = (cause: unknown) =>
  tl.RpcError.is(cause, 'MESSAGE_EDIT_TIME_EXPIRED') ? new TooOld() : writeFailure(cause)

/**
 * Edits a message's text, or deletes it for everyone. Asked once, as a send (`send.ts`), but for
 * `mtcute`'s connection, which repeats a request whose answer was lost: a repeated edit undoes one
 * the owner made in between. Outside channels Telegram deletes by the message's id alone: the
 * caller has seen that it is of the chat.
 */
export const changeOnce = (
  client: Pick<TelegramClient, 'call'>,
  asked: {
    readonly peer: tl.TypeInputPeer
    readonly messageId: number
    readonly to: TelegramChangeTo
  }
) => {
  const { messageId, peer, to } = asked

  const ask = <A>(
    call: (options: typeof once & { readonly abortSignal: AbortSignal }) => Promise<A>
  ) =>
    Effect.tryPromise({
      try: abortSignal => call({ ...once, abortSignal }),
      catch: changeFailure
    })

  return TelegramChangeTo.match(to, {
    Edited: ({ text }) =>
      ask(options =>
        client.call({ _: 'messages.editMessage', peer, id: messageId, message: text }, options)
      ).pipe(Effect.asVoid),
    Deleted: () => {
      const channel = channelOf(peer)
      const id = [messageId]

      return ask(options =>
        channel === undefined
          ? client.call({ _: 'messages.deleteMessages', revoke: true, id }, options)
          : client.call({ _: 'channels.deleteMessages', channel, id }, options)
      ).pipe(
        Effect.filterOrFail(
          ({ ptsCount }) => ptsCount > 0,
          () => unanswered('no message deleted')
        ),
        Effect.asVoid
      )
    }
  })
}
