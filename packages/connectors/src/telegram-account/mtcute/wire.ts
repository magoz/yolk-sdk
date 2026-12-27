import {
  type Dialog,
  FileLocation,
  type Message,
  type MessageMedia,
  type Peer,
  RawDocument,
  type tl
} from '@mtcute/web'
import type {
  TelegramChatKind,
  TelegramAttachment,
  TelegramChat,
  TelegramFile,
  TelegramMessage
} from '../index.ts'
import type { AnsweredMessage, MarkedParty } from './connection.ts'

// `mtcute`'s objects as the plain values that leave the engine.

export const isoTime = (date: Date) => date.toISOString().replace('.000Z', 'Z')

const kindOf = (peer: Peer): TelegramChatKind => {
  if (peer.type === 'chat') return peer.chatType === 'channel' ? 'channel' : 'group'

  if (peer.isSelf) return 'saved'

  return peer.isBot ? 'bot' : 'person'
}

/** Without what turns the words beside it around: anyone can put that in their name. */
const shownName = (name: string) =>
  name.replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, '')

const nameOf = (peer: Peer) =>
  peer.type === 'user' && peer.isSelf ? 'Saved Messages' : shownName(peer.displayName)

export const wireChat = ({ lastMessage, peer, unreadCount }: Dialog): TelegramChat => {
  let chat: TelegramChat = {
    id: peer.id,
    name: nameOf(peer),
    kind: kindOf(peer),
    unread: unreadCount
  }

  if (peer.username !== null) chat = { ...chat, username: peer.username }

  if (lastMessage !== null) chat = { ...chat, lastMessageAt: isoTime(lastMessage.date) }

  return chat
}

/**
 * The end of a phone number, or when the owner joined a group (a basic group was made): they may
 * know one from another by it, and it stays, where a group's size changes before the send.
 */
const markOf = (peer: Peer) => {
  if (peer.type === 'chat') {
    return peer.joinDate === null ? undefined : `Since ${isoTime(peer.joinDate).slice(0, 10)}`
  }

  return peer.phoneNumber === null ? undefined : `Phone ending ${peer.phoneNumber.slice(-4)}`
}

/** Who a message would go to, with what tells them from another of the same name. */
export const wireParty = (peer: Peer): MarkedParty => {
  const kind = kindOf(peer)
  const mark = markOf(peer)
  let party: MarkedParty = { chatId: peer.id, chat: nameOf(peer), kind }

  if (peer.username !== null) party = { ...party, username: peer.username }

  if (mark !== undefined) party = { ...party, mark }

  return peer.type === 'user' && kind === 'person' ? { ...party, contact: peer.isContact } : party
}

/** The words of a rich message's block, which `mtcute` leaves as Telegram's own tree. */
const plainText = (node: tl.TypePageBlock | tl.TypeRichText): string =>
  node._ === 'textPlain'
    ? node.text
    : Object.values(node)
        .flat()
        .flatMap(child => (child?._ === undefined ? [] : [plainText(child)]))
        .join('')

const named = (
  attachment: TelegramAttachment,
  name: string | null | undefined
): TelegramAttachment =>
  name === null || name === undefined || name === '' ? attachment : { ...attachment, name }

const sized = (attachment: TelegramAttachment, bytes: number | undefined): TelegramAttachment =>
  bytes === undefined ? attachment : { ...attachment, bytes }

/** What came with a message; a link's preview is not one, since the text holds the link. */
const attachmentOf = (media: MessageMedia): TelegramAttachment | undefined => {
  if (media === null || media.type === 'webpage') return undefined

  switch (media.type) {
    case 'photo':
      return sized({ kind: 'photo' }, media.fileSize)
    case 'video': {
      const kind = media.isRound ? 'video_note' : media.isAnimation ? 'gif' : 'video'

      return named(
        sized({ kind, mimeType: media.mimeType, seconds: media.duration }, media.fileSize),
        media.fileName
      )
    }

    case 'voice':
      return sized({ kind: 'voice', seconds: media.duration }, media.fileSize)
    case 'audio':
      return named(
        sized({ kind: 'audio', mimeType: media.mimeType, seconds: media.duration }, media.fileSize),
        [media.performer, media.title].filter(Boolean).join(' – ') || media.fileName
      )
    case 'document':
      return named(
        sized({ kind: 'file', mimeType: media.mimeType }, media.fileSize),
        media.fileName
      )
    case 'sticker':
      return named({ kind: 'sticker' }, media.emoji)
    case 'poll':
      return named({ kind: 'poll' }, media.question)
    case 'contact':
      return named({ kind: 'contact' }, `${media.firstName} ${media.lastName}`.trim())
    case 'venue':
      return named({ kind: 'location' }, [media.title, media.address].filter(Boolean).join(', '))
    case 'location':
    case 'live_location':
      return { kind: 'location' }
    case 'dice':
    case 'game':
    case 'invoice':
    case 'paid':
    case 'story':
    case 'todo':
    case 'widget':
      return { kind: media.type }
  }
}

const extensions: ReadonlyMap<string, string> = new Map([
  ['image/jpeg', 'jpg'],
  ['image/webp', 'webp'],
  ['video/mp4', 'mp4'],
  ['video/webm', 'webm'],
  ['audio/ogg', 'ogg'],
  ['audio/mpeg', 'mp3']
])

/** A message's file and where it is; undefined for one without, like a poll or a place. */
export const wireFile = ({
  id,
  media
}: Message): { readonly location: FileLocation; readonly file: TelegramFile } | undefined => {
  // Telegram gives every file's size.
  if (!(media instanceof FileLocation) || media.fileSize === undefined) return undefined

  // Telegram keeps every photo as a JPEG, without a name.
  const mimeType = media.type === 'photo' ? 'image/jpeg' : media.mimeType
  const name = media.type === 'photo' ? null : media.fileName
  const extension = extensions.get(mimeType)
  const unnamed = `${media.type}-${id}${extension === undefined ? '' : `.${extension}`}`

  return {
    location: media,
    file: { name: name === null || name === '' ? unnamed : name, mimeType, bytes: media.fileSize }
  }
}

export const wireMessage = (message: Message): TelegramMessage => {
  const { chat, richMessage, sender } = message

  let wire: TelegramMessage = {
    id: message.id,
    chatId: chat.id,
    chat: nameOf(chat),
    senderId: sender.id,
    sender: shownName(sender.displayName),
    outgoing: message.isOutgoing,
    sentAt: isoTime(message.date),
    text: richMessage === null ? message.text : richMessage.blocks.map(plainText).join('\n')
  }

  const reply = message.replyToMessage

  if (reply !== null && reply.origin === 'same_chat' && reply.id !== null) {
    wire = { ...wire, replyToId: reply.id }
  }

  if (message.forward !== null) {
    wire = { ...wire, forwardedFrom: message.forward.sender.displayName }
  }

  if (message.isService) wire = { ...wire, event: message.action?.type ?? 'other' }

  const attachment = attachmentOf(message.media)

  return attachment === undefined ? wire : { ...wire, attachment }
}

/** What Telegram finds in a text by itself, in an edited one too. */
const foundInText: ReadonlySet<string> = new Set([
  'mention',
  'hashtag',
  'cashtag',
  'bot_command',
  'url',
  'email',
  'phone_number',
  'bank_card',
  'ton_address'
])

const styleOf = ({ entities, richMessage }: Message) => {
  if (richMessage !== null) return 'rich'

  return entities.some(({ kind }) => !foundInText.has(kind)) ? 'formatted' : undefined
}

/** A link as people write it, too. */
const bareLink = (url: string) => url.replace(/^https?:\/\/(?:www\.)?/u, '').replace(/\/$/u, '')

/** Whether one of the text's words, without the marks around it, is the page's whole link. */
const holdsLink = (text: string, page: tl.TypeWebPage) => {
  const link = page._ === 'webPageNotModified' ? '' : bareLink(page.url ?? '')

  return (
    link !== '' &&
    text
      .split(/\s+/u)
      .some(word => bareLink(word.replace(/^[("'<[]+|[)"'>\].,!?;:]+$/gu, '')) === link)
  )
}

/**
 * The files a message holds, by id; undefined when it holds anything they do not tell, or that may
 * be more than it shows: a live photo's video, a file that destroys itself or did, a poll, a place,
 * a checklist, or what `mtcute` does not know. Telegram's own preview of a link is none: the text
 * holds the link.
 */
const wholeFiles = ({ media, message: text }: tl.RawMessage): ReadonlyArray<string> | undefined => {
  if (media === undefined || media._ === 'messageMediaEmpty') return []

  // One the owner chose can be of a link the text does not hold.
  if (media._ === 'messageMediaWebPage') {
    return media.manual === true && !holdsLink(text, media.webpage) ? undefined : []
  }

  if (media._ === 'messageMediaPhoto') {
    const { livePhoto, photo, ttlSeconds, video } = media
    const isMore = livePhoto === true || video !== undefined || ttlSeconds !== undefined

    return isMore || photo?._ !== 'photo' ? undefined : [photo.id.toString()]
  }

  if (media._ !== 'messageMediaDocument') return undefined

  const { document, ttlSeconds, videoCover } = media

  if (ttlSeconds !== undefined || document?._ !== 'document') return undefined

  const file = document.id.toString()

  return videoCover === undefined ? [file] : [file, videoCover.id.toString()]
}

/**
 * All of an own message that a change of it is approved by (`TelegramMessage.version`). Undefined
 * for another's, and for one the wire does not hold whole.
 */
export const ownContent = (message: Message) => {
  const { raw, sender } = message
  // Their own notes are not outgoing.
  const isOwn = message.isOutgoing || (sender.type === 'user' && sender.isSelf)

  if (!isOwn || raw._ !== 'message' || raw.richMessage !== undefined) return undefined

  const files = wholeFiles(raw)

  if (files === undefined) return undefined

  const { attachment, chatId, id, senderId, sentAt, text } = wireMessage(message)

  return JSON.stringify([chatId, id, senderId, sentAt, text, raw.entities, attachment, files])
}

export const wireAnswered = (message: Message): AnsweredMessage => {
  const { media } = message
  const style = styleOf(message)
  let wire: AnsweredMessage = wireMessage(message)

  if (style !== undefined) wire = { ...wire, style }

  if (media?.type !== 'photo' && !(media instanceof RawDocument)) return wire

  // Not `uniqueFileId`: a photo's fails for some of the sizes an old one can have.
  const files = message.raw._ === 'message' ? wholeFiles(message.raw) : undefined

  return { ...wire, fileId: files?.join(' ') ?? media.raw.id.toString() }
}
