import type { ITelegramStorageProvider, tl } from '@mtcute/web'
import { type Effect, Schema, type Scope } from 'effect'
import type {
  TelegramApp,
  TelegramParty,
  TelegramRecipient,
  TelegramChangeTo,
  TelegramChat,
  TelegramDownload,
  TelegramFile,
  TelegramMessage,
  TelegramRead,
  TelegramSendFile
} from '../index.ts'

/** Why Telegram did not do what was asked. The cause is never logged: it may name a person. */
export class TelegramFailure extends Schema.TaggedError<TelegramFailure>()('TelegramFailure', {
  reason: Schema.Literals([
    'invalid_app',
    'session_ended',
    'rate_limited',
    'unreachable',
    'failed'
  ]),
  /** How long Telegram asked to wait, once `rate_limited`. */
  seconds: Schema.optionalKey(Schema.Finite),
  cause: Schema.Unknown
}) {}

/** No chat of the account has this id, or it was left or closed. */
export class UnknownChat extends Schema.TaggedError<UnknownChat>()('UnknownChat', {
  cause: Schema.Unknown
}) {}

/** The chat has no such message, or it came without a file. */
export class NoFile extends Schema.TaggedError<NoFile>()('NoFile', {
  reason: Schema.Literals(['unknown_message', 'no_file'])
}) {}

/** Telegram takes no text this long. */
export class TooLong extends Schema.TaggedError<TooLong>()('TooLong', {}) {}

/** Telegram cannot show this file as a photo: broken, or of too odd a shape. */
export class NotAPhoto extends Schema.TaggedError<NotAPhoto>()('NotAPhoto', {}) {}

/** Telegram takes no edit of a message this old. */
export class TooOld extends Schema.TaggedError<TooOld>()('TooOld', {}) {}

type Asked<Tag extends TelegramRead['_tag']> = Extract<TelegramRead, { readonly _tag: Tag }>

export type MessagePage = {
  readonly messages: ReadonlyArray<TelegramMessage>
  readonly more: boolean
}

/** A file on its way: its next part, undefined after the last. None is asked for before. */
export type OpenedFile = {
  readonly file: TelegramFile
  readonly next: Effect.Effect<Uint8Array<ArrayBuffer> | undefined, TelegramFailure>
}

/**
 * A message, which photo or file came with it (another may have the same name and size), and what
 * a plain text in its place would lose: bold or a link behind words, or a rich message's blocks.
 */
export type AnsweredMessage = TelegramMessage & {
  readonly fileId?: string
  readonly style?: 'formatted' | 'rich'
}

/** Whom a chat is with, and what tells them from another of the same name, where there is one. */
export type MarkedParty = TelegramParty & Pick<TelegramRecipient, 'mark'>

/** What a sign-in tells and asks as it goes. */
export type SignInSteps = {
  readonly scan: (url: string) => Effect.Effect<void>
  readonly scanned: Effect.Effect<void>
  /** Asked again, `refused`, until Telegram takes one. */
  readonly password: (refused: boolean) => Effect.Effect<string>
}

/** One connection to Telegram as the account, or as nobody before a sign-in. */
export type TelegramConnection = {
  readonly signIn: (steps: SignInSteps) => Effect.Effect<{ readonly name: string }, TelegramFailure>
  /** The account's name; fails `session_ended` once Telegram ended the session. */
  readonly self: Effect.Effect<{ readonly id: number; readonly name: string }, TelegramFailure>
  readonly chats: Effect.Effect<ReadonlyArray<TelegramChat>, TelegramFailure>
  /** As Telegram has them now; `chats` may be a minute old. */
  readonly chatsNow: Effect.Effect<ReadonlyArray<TelegramChat>, TelegramFailure>
  /** Who a chat is with now, one of the account's chats or not. */
  readonly chat: (chatId: number) => Effect.Effect<MarkedParty, TelegramFailure | UnknownChat>
  readonly search: (
    asked: Asked<'Search'>
  ) => Effect.Effect<MessagePage, TelegramFailure | UnknownChat>
  readonly history: (
    asked: Asked<'History'>
  ) => Effect.Effect<MessagePage, TelegramFailure | UnknownChat>
  /** The download ends with the scope. */
  readonly download: (
    asked: Pick<TelegramDownload, 'chatId' | 'messageId'>
  ) => Effect.Effect<OpenedFile, TelegramFailure | UnknownChat | NoFile, Scope.Scope>
  readonly message: (asked: {
    readonly chatId: number
    readonly messageId: number
  }) => Effect.Effect<AnsweredMessage, TelegramFailure | UnknownChat | NoFile>
  /** Brings a file to Telegram, for sends to name: nobody sees it before. */
  readonly upload: (file: TelegramSendFile) => Effect.Effect<tl.TypeInputMedia, TelegramFailure>
  /**
   * Plain text, as it is, under an uploaded file if any. With one key Telegram sends once, and
   * answers later tries with that. `unreachable` when no answer says whether it was sent.
   */
  readonly send: (asked: {
    readonly key: string
    readonly chatId: number
    readonly replyToId: number | undefined
    readonly text: string
    readonly media: tl.TypeInputMedia | undefined
  }) => Effect.Effect<
    { readonly messageId: number; readonly sentAt: string },
    TelegramFailure | UnknownChat | TooLong | NotAPhoto
  >
  /** Edits or deletes a message. `unreachable` when no answer says whether it was done. */
  readonly change: (asked: {
    readonly chatId: number
    readonly messageId: number
    readonly to: TelegramChangeTo
  }) => Effect.Effect<void, TelegramFailure | UnknownChat | TooLong | TooOld>
  /** Ends the session at Telegram, which drops the device from the owner's list. */
  readonly logOut: Effect.Effect<void, TelegramFailure>
  readonly close: Effect.Effect<void>
}

export type OpenTelegram = (
  app: TelegramApp,
  storage: ITelegramStorageProvider
) => Effect.Effect<TelegramConnection, TelegramFailure>
