import * as Schema from 'effect/Schema'

// A person's own Telegram account over MTProto, apart from the Bot API connector (`../telegram`):
// what its engine (`./mtcute`) is asked and answers. Plain values, so a host can keep the engine in
// a process of its own. No `mtcute` here.

/** The app the owner registered at my.telegram.org, which Telegram asks of every client. */
export const TelegramApp = Schema.Struct({
  apiId: Schema.Int.check(Schema.isGreaterThan(0)),
  apiHash: Schema.String.check(Schema.isPattern(/^[\da-f]{32}$/iu))
})

export type TelegramApp = typeof TelegramApp.Type

const signIn = { id: Schema.NonEmptyString }

export const TelegramAccountState = Schema.TaggedUnion({
  /** The host keeps no accounts. An engine never answers it. */
  Disabled: {},
  /** `failed`: the last sign-in ended by itself, unfinished. */
  Disconnected: { failed: Schema.Boolean },
  /** Telegram's app scans `url` as a QR code. It changes about every 30 seconds. */
  Scan: { ...signIn, url: Schema.String.check(Schema.isStartingWith('tg://login?token=')) },
  /** Scanned, or a password sent: Telegram is answering. */
  Confirming: signIn,
  /** Two-step verification; `refused`: the last password was wrong. */
  Password: { ...signIn, refused: Schema.Boolean },
  Connected: { name: Schema.String },
  /** Telegram ended the session. */
  Expired: { name: Schema.String },
  /** Saved under another encryption key. */
  Unreadable: {}
})

export type TelegramAccountState = typeof TelegramAccountState.Type

export const TelegramAccountAction = Schema.TaggedUnion({
  /** `app` is null to sign an expired account in again with its saved app. */
  Start: { app: Schema.NullOr(TelegramApp) },
  SendPassword: { ...signIn, password: Schema.NonEmptyString },
  Cancel: signIn,
  /** Asks Telegram whether the session still holds. */
  Check: {},
  Disconnect: {}
})

export type TelegramAccountAction = typeof TelegramAccountAction.Type

/** How long Telegram has to answer one step. */
export const telegramAnswerSeconds = 20

/**
 * How long a file may take to Telegram, before the message is sent. Chosen: 20 MB took 3 seconds
 * (2026-12-27), and a send's own two tries come after it.
 */
export const telegramUploadSeconds = 45

/** What an action came to. */
export const TelegramAccountReply = Schema.Literals([
  'done',
  /** Disconnected here; Telegram did not confirm, so its device may still be listed. */
  'done_here_only',
  /** The state moved on, or another change is running. */
  'stale',
  'invalid_app',
  'session_ended',
  'rate_limited',
  /** Telegram took longer than `telegramAnswerSeconds`. */
  'timed_out',
  'unreachable',
  'failed'
])

export type TelegramAccountReply = typeof TelegramAccountReply.Type

/** Whether a sign-in waits on the owner or Telegram, so the page keeps reading it. */
export const isSigningIn = TelegramAccountState.isAnyOf(['Scan', 'Confirming', 'Password'])

export const TelegramChatKind = Schema.Literals(['person', 'bot', 'group', 'channel', 'saved'])

export type TelegramChatKind = typeof TelegramChatKind.Type

/**
 * A message's id, as a request names it. Telegram's wire has 32 bits for it: a larger one would be
 * another message's. One less, since a page after an id asks for the next.
 */
export const TelegramMessageId = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 2 ** 31 - 2 })
)

/** A message as the owner saw it before they answered: what it said must not have changed. */
export const TelegramReplyTarget = Schema.Struct({
  messageId: TelegramMessageId,
  sender: Schema.String,
  text: Schema.String,
  /** SHA-256 (hex) of all it holds, which `text` may show only the start of. */
  fingerprint: Schema.String
})

const party = {
  chatId: Schema.Int,
  chat: Schema.String,
  kind: TelegramChatKind,
  username: Schema.optionalKey(Schema.String),
  /** A person's alone: whether they are in the owner's contacts. Anyone can take any name. */
  contact: Schema.optionalKey(Schema.Boolean)
}

/** Whom a chat is with. */
export const TelegramParty = Schema.Struct(party)

export type TelegramParty = typeof TelegramParty.Type

/** Where a message goes, as the owner reviews it. */
export const TelegramRecipient = Schema.Struct({
  /** The account it is sent from: another may be signed in by the time the owner answers. */
  accountId: Schema.Int,
  ...party,
  /** Another of the owner's chats reads the same. */
  namesake: Schema.optionalKey(Schema.Boolean),
  /** Then, what may tell this one from it: the end of a phone number, or a group's date. */
  mark: Schema.optionalKey(Schema.String),
  replyTo: Schema.optionalKey(TelegramReplyTarget)
})

export type TelegramRecipient = typeof TelegramRecipient.Type

export const sameTelegramRecipient = Schema.toEquivalence(TelegramRecipient)

/** The most messages Telegram answers in one request (https://core.telegram.org/api/offsets). */
export const telegramPageMax = 100

export const TelegramChat = Schema.Struct({
  id: Schema.Int,
  name: Schema.String,
  /** `saved`: the owner's Saved Messages. */
  kind: TelegramChatKind,
  username: Schema.optionalKey(Schema.String),
  lastMessageAt: Schema.optionalKey(Schema.String),
  unread: Schema.Int
})

export type TelegramChat = typeof TelegramChat.Type

/** What Telegram can search for besides text. */
export const TelegramSearchKind = Schema.Literals([
  'photo',
  'video',
  'file',
  'voice',
  'audio',
  'link',
  'location',
  'contact',
  'poll'
])

export type TelegramSearchKind = typeof TelegramSearchKind.Type

export const TelegramAttachment = Schema.Struct({
  kind: Schema.String,
  /** A file's name, a song, a poll's question, a person, a place or a sticker's emoji. */
  name: Schema.optionalKey(Schema.String),
  mimeType: Schema.optionalKey(Schema.String),
  bytes: Schema.optionalKey(Schema.Finite),
  seconds: Schema.optionalKey(Schema.Finite)
})

export type TelegramAttachment = typeof TelegramAttachment.Type

export const TelegramMessage = Schema.Struct({
  id: Schema.Int,
  chatId: Schema.Int,
  chat: Schema.String,
  senderId: Schema.Int,
  sender: Schema.String,
  /** The owner sent it. */
  outgoing: Schema.Boolean,
  sentAt: Schema.String,
  text: Schema.String,
  /** A message of the same chat. */
  replyToId: Schema.optionalKey(Schema.Int),
  forwardedFrom: Schema.optionalKey(Schema.String),
  /** What happened, for a line Telegram wrote itself: `call`, `users_added`. */
  event: Schema.optionalKey(Schema.String),
  attachment: Schema.optionalKey(TelegramAttachment),
  /**
   * Only of the owner's own, of text or one file: names this one as it is, by who sent it, when,
   * its text and formatting and what came with it. Another once any of that changes, which
   * Telegram's last-edited time does not tell: a reaction moves it too.
   */
  version: Schema.optionalKey(Schema.String)
})

export type TelegramMessage = typeof TelegramMessage.Type

/** Where a page of a chat starts. Seconds are Unix time. */
export const TelegramHistoryStart = Schema.TaggedUnion({
  /** The newest, or the newest sent before a time. */
  Newest: { before: Schema.optionalKey(Schema.Int) },
  Before: { id: TelegramMessageId },
  After: { id: TelegramMessageId },
  /** The first ones sent at a time or later. */
  Since: { at: Schema.Int },
  Around: { id: TelegramMessageId }
})

export type TelegramHistoryStart = typeof TelegramHistoryStart.Type

const limit = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: telegramPageMax }))

/** A read of the account. None marks a message as read. */
export const TelegramRead = Schema.TaggedUnion({
  Chats: {},
  /** Newest first. In one chat, or in all. */
  Search: {
    query: Schema.String,
    chatId: Schema.optionalKey(Schema.Int),
    /** Telegram takes a sender only within one chat. */
    fromId: Schema.optionalKey(Schema.Int),
    kind: Schema.optionalKey(TelegramSearchKind),
    /** At this second or later. */
    after: Schema.optionalKey(Schema.Int),
    /** Before this second. */
    before: Schema.optionalKey(Schema.Int),
    limit
  },
  /** Oldest first, whichever way the page was read. */
  History: { chatId: Schema.Int, start: TelegramHistoryStart, limit }
})

export type TelegramRead = typeof TelegramRead.Type

const Refused = {
  reason: Schema.Literals([
    'signed_out',
    'unknown_chat',
    'unknown_message',
    /** The message came without a file. */
    'no_file',
    'rate_limited',
    'timed_out',
    'unreachable',
    'failed'
  ]),
  /** How long Telegram asked to wait. */
  seconds: Schema.optionalKey(Schema.Finite)
}

export const TelegramReadReply = Schema.TaggedUnion({
  Chats: { chats: Schema.Array(TelegramChat) },
  /** `more`: Telegram has others past this page. */
  Messages: { messages: Schema.Array(TelegramMessage), more: Schema.Boolean },
  Refused
})

export type TelegramReadReply = typeof TelegramReadReply.Type

/** The message whose photo or file is wanted. */
export const TelegramDownload = Schema.Struct({
  chatId: Schema.Int,
  messageId: TelegramMessageId,
  /** The most the asker can take: nothing of a larger file is asked for. */
  maxBytes: Schema.Int
})

export type TelegramDownload = typeof TelegramDownload.Type

export const TelegramFile = Schema.Struct({
  name: Schema.String,
  mimeType: Schema.String,
  bytes: Schema.Int
})

export type TelegramFile = typeof TelegramFile.Type

export const TelegramDownloadReply = Schema.TaggedUnion({
  /** The body arrives as it is read; cancel one that is not read to its end. */
  File: { file: TelegramFile, body: Schema.instanceOf(ReadableStream<Uint8Array>) },
  TooLarge: { bytes: Schema.Int },
  Refused
})

export type TelegramDownloadReply = typeof TelegramDownloadReply.Type

export const TelegramAddress = Schema.Struct({
  chatId: Schema.Int,
  replyToId: Schema.optionalKey(TelegramMessageId)
})

export type TelegramAddress = typeof TelegramAddress.Type

export const TelegramAddressReply = Schema.TaggedUnion({
  Found: { recipient: TelegramRecipient },
  Refused
})

export type TelegramAddressReply = typeof TelegramAddressReply.Type

const send = {
  /** Names this one send for good: Telegram answers a second try with the first's message. */
  key: Schema.NonEmptyString,
  to: TelegramRecipient
}

/** One photo or file, and the text under it. */
export const TelegramSendFile = Schema.Struct({
  name: Schema.String,
  mimeType: Schema.String,
  size: Schema.Int,
  photo: Schema.Boolean,
  caption: Schema.String,
  /** Ends only if it is what the owner accepted; short of its last bytes, it breaks off. */
  body: Schema.instanceOf(ReadableStream<Uint8Array>)
})

export type TelegramSendFile = typeof TelegramSendFile.Type

/**
 * A file's text is its `caption`, never `text`: an engine of before files, met during a deploy,
 * passes over keys it does not know and would send the text alone. Without one it sends nothing.
 */
export const TelegramSend = Schema.Union([
  Schema.Struct({ ...send, file: TelegramSendFile }),
  Schema.Struct({ ...send, text: Schema.NonEmptyString })
])

export type TelegramSend = typeof TelegramSend.Type

export const TelegramSendReply = Schema.TaggedUnion({
  Sent: { messageId: Schema.Int, sentAt: Schema.String },
  /** The chat or the message it answers is not what the owner saw any more. Nothing was sent. */
  Changed: {},
  /** Nothing was sent, or, if `looked`, Telegram refused it and it was not found in the chat. */
  Refused: {
    ...Refused,
    reason: Schema.Literals([
      ...Refused.reason.literals,
      'too_long',
      'not_a_photo',
      /** The file took longer than `telegramUploadSeconds`. */
      'upload_timed_out'
    ]),
    looked: Schema.optionalKey(Schema.Boolean)
  },
  /** It may have been sent. `seconds`: how long Telegram asks to wait. */
  Unknown: { seconds: Refused.seconds }
})

export type TelegramSendReply = typeof TelegramSendReply.Type

export const TelegramChangeTo = Schema.TaggedUnion({
  Edited: { text: Schema.NonEmptyString },
  /** For everyone. */
  Deleted: {}
})

export type TelegramChangeTo = typeof TelegramChangeTo.Type

/** A change of one of the owner's own messages, as it was read. */
export const TelegramChange = Schema.Struct({
  chatId: Schema.Int,
  messageId: TelegramMessageId,
  version: Schema.String,
  /** Its text as the call says it, which is all the owner sees when Telegram cannot be reached. */
  currentText: Schema.String,
  /** What it holds, as the call says it. */
  attachment: Schema.optionalKey(
    TelegramAttachment.mapFields(({ kind, name }) => ({ kind, name }))
  ),
  to: TelegramChangeTo
})

export type TelegramChange = typeof TelegramChange.Type

/** Why a change cannot be made of the message as it is. */
export const TelegramChangeIssue = Schema.Literals([
  'changed',
  /** The call says another text or attachment than this version has. */
  'misquoted',
  /** Another person's, or none this can see whole: a poll, a place, a checklist, a rich one. */
  'not_changeable',
  /** A forward or a sticker: neither has a text to edit. */
  'not_editable',
  /** It has this text already. */
  'same'
])

export type TelegramChangeIssue = typeof TelegramChangeIssue.Type

export const TelegramChangeReview = Schema.TaggedUnion({
  /** The message as it is, for the owner to approve the change. */
  Found: {
    recipient: TelegramRecipient,
    sentAt: Schema.String,
    text: Schema.String,
    /** What came with it, in words: `[photo]`. */
    came: Schema.optionalKey(Schema.String),
    /** An edit loses its bold, its links behind words. */
    formatted: Schema.Boolean,
    issue: Schema.optionalKey(TelegramChangeIssue)
  },
  Refused
})

export type TelegramChangeReview = typeof TelegramChangeReview.Type

export const TelegramChangeReply = Schema.TaggedUnion({
  Done: {},
  /** Telegram was not asked. */
  Stopped: { issue: TelegramChangeIssue },
  /** Not changed: Telegram was not asked, or refused and the message is the same version. */
  Refused: {
    ...Refused,
    reason: Schema.Literals([...Refused.reason.literals, 'too_long', 'too_old'])
  },
  /** It may have been changed. `seconds`: how long Telegram asks to wait. */
  Unknown: { seconds: Refused.seconds }
})

export type TelegramChangeReply = typeof TelegramChangeReply.Type
