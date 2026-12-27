import { Long, type TelegramClient, tl } from '@mtcute/web'
import { Effect } from 'effect'
import { NotAPhoto, TelegramFailure, TooLong } from './connection.ts'
import { sha256 } from './digest.ts'
import { chatFailure } from './failure.ts'
import { isoTime } from './wire.ts'

/**
 * The random id of a send, from its key: Telegram sends one id once, and answers it again with the
 * message it made (10 of 10, seven of them cut off on the way, 2026-12-26), a photo or file too,
 * even one brought to it twice (2026-12-27).
 */
const randomIdOf = (key: string) =>
  sha256(key).pipe(
    Effect.map(digest => {
      const view = new DataView(digest)

      return new Long(view.getInt32(0), view.getInt32(4))
    })
  )

/**
 * Asked once: `mtcute` would ask again by itself after Telegram's own trouble or a short pause, and
 * tell only what the last try was refused. Its connection still repeats a request whose answer was
 * lost on the way: the id keeps that from sending twice, but a repeat that is refused (slow mode,
 * say) hides that the first was taken (`mayBeThere`, `account.ts`).
 */
export const once = { floodSleepThreshold: 0, maxRetryCount: 0, throw503: true }

export const unanswered = (cause: unknown) => new TelegramFailure({ reason: 'unreachable', cause })

/** A refusal says that nothing was done; anything else leaves it open (`unreachable`). */
export const writeFailure = (cause: unknown) => {
  if (
    tl.RpcError.is(cause, 'MESSAGE_TOO_LONG') ||
    tl.RpcError.is(cause, 'MEDIA_CAPTION_TOO_LONG')
  ) {
    return new TooLong()
  }

  return !tl.RpcError.is(cause) ||
    cause.code >= 500 ||
    cause.code < 0 ||
    cause.text === 'RANDOM_ID_DUPLICATE'
    ? unanswered(cause)
    : chatFailure(cause)
}

/** The message an answer says was made. */
const madeBy = (answer: tl.TypeUpdates, randomId: Long) => {
  if (answer._ === 'updateShortSentMessage') return { id: answer.id, date: answer.date }

  if (answer._ !== 'updates' && answer._ !== 'updatesCombined') return undefined

  const made = answer.updates.find(
    update => update._ === 'updateMessageID' && update.randomId.eq(randomId)
  )

  return made?._ === 'updateMessageID' ? { id: made.id, date: answer.date } : undefined
}

const brokenPhoto = new Set([
  'IMAGE_PROCESS_FAILED',
  'PHOTO_EXT_INVALID',
  'PHOTO_INVALID',
  'PHOTO_INVALID_DIMENSIONS',
  'PHOTO_SAVE_FILE_INVALID'
])

const sendFailure = (cause: unknown) =>
  tl.RpcError.is(cause) && brokenPhoto.has(cause.text) ? new NotAPhoto() : writeFailure(cause)

/**
 * Sends plain text, or a file with it, without `mtcute`'s `sendText` and `sendMedia`: those look
 * people up after Telegram took the message, and fail like a refusal when they cannot.
 */
export const sendOnce = Effect.fnUntraced(function* (
  client: Pick<TelegramClient, 'call'>,
  asked: {
    readonly key: string
    readonly peer: tl.TypeInputPeer
    readonly replyToId: number | undefined
    readonly text: string
    readonly media: tl.TypeInputMedia | undefined
  }
) {
  const { media, peer, replyToId, text } = asked
  const randomId = yield* randomIdOf(asked.key)

  const replyTo: { readonly replyTo?: tl.TypeInputReplyTo } =
    replyToId === undefined
      ? {}
      : { replyTo: { _: 'inputReplyToMessage', replyToMsgId: replyToId } }

  const message = { peer, message: text, randomId, ...replyTo }

  const answer = yield* Effect.tryPromise({
    try: abortSignal => {
      const options = { ...once, abortSignal }

      return media === undefined
        ? client.call({ _: 'messages.sendMessage', ...message }, options)
        : client.call({ _: 'messages.sendMedia', media, ...message }, options)
    },
    catch: sendFailure
  })

  const made = madeBy(answer, randomId)

  return made === undefined
    ? yield* Effect.fail(unanswered('an answer without the message'))
    : { messageId: made.id, sentAt: isoTime(new Date(made.date * 1000)) }
})
