import { describe, expect, it } from '@effect/vitest'
import { Result, Schema } from 'effect'
import {
  TelegramAccountAction,
  TelegramAccountReply,
  TelegramAccountState,
  TelegramChatKind
} from '../../src/telegram-account/index.ts'
import { StoredTelegramAccount } from '../../src/telegram-account/mtcute/index.ts'
import {
  TelegramAddress,
  TelegramAddressReply,
  TelegramChange,
  TelegramChangeReply,
  TelegramChangeReview,
  TelegramDownload,
  TelegramDownloadReply,
  TelegramRead,
  TelegramReadReply,
  TelegramSearchKind,
  TelegramSend,
  TelegramSendReply
} from '../../src/telegram-account/index.ts'

// The values as they cross between Workers, written out: during a deploy one side is older, and
// what the owner was asked keeps some of them. A renamed field or tag fails here.

const app = { apiId: 1, apiHash: '0123456789abcdef0123456789abcdef' }

const recipient = {
  accountId: 1,
  chatId: 7,
  chat: 'Ana',
  kind: 'person',
  username: 'ana',
  contact: true,
  namesake: true,
  mark: 'Phone ending 1234',
  replyTo: { messageId: 5, sender: 'Ana', text: 'Hi', fingerprint: 'f' }
}

/** As little as each may hold: no field of these may become required. */
const bareRecipient = { accountId: 1, chatId: 7, chat: 'Ana', kind: 'person' }

const bareMessage = {
  id: 5,
  chatId: 7,
  chat: 'Ana',
  senderId: 7,
  sender: 'Ana',
  outgoing: false,
  sentAt: '2026-01-01T00:00:00Z',
  text: ''
}

const message = {
  id: 5,
  chatId: 7,
  chat: 'Ana',
  senderId: 7,
  sender: 'Ana',
  outgoing: false,
  sentAt: '2026-01-01T00:00:00Z',
  text: 'Hi',
  replyToId: 4,
  forwardedFrom: 'Bo',
  event: 'call',
  attachment: { kind: 'file', name: 'a.pdf', mimeType: 'application/pdf', bytes: 2, seconds: 1 },
  version: 'v'
}

const change = {
  chatId: 7,
  messageId: 5,
  version: 'v',
  currentText: 'Hi',
  attachment: { kind: 'file', name: 'a.pdf' }
}

const body = new ReadableStream<Uint8Array>()

const bareChat = { id: 7, name: 'Ana', kind: 'person', unread: 0 }

const chat = {
  id: 7,
  name: 'Ana',
  kind: 'saved',
  username: 'ana',
  lastMessageAt: '2026-01-01T00:00:00Z',
  unread: 1
}

/** A value of a tagged union, as it crosses. */
const tagged = <Fields>(_tag: string, fields?: Fields) => ({
  _tag,
  ...fields
})

const refused = (reason: string) => tagged('Refused', { reason, seconds: 9 })

const kinds = ['person', 'bot', 'group', 'channel', 'saved']

const searched = ['photo', 'video', 'file', 'voice', 'audio', 'link', 'location', 'contact', 'poll']

const reads = [
  'signed_out',
  'unknown_chat',
  'unknown_message',
  'no_file',
  'rate_limited',
  'timed_out',
  'unreachable',
  'failed'
].flatMap(reason => [refused(reason), tagged('Refused', { reason })])

const wire: ReadonlyArray<readonly [string, Schema.Decoder<unknown>, ReadonlyArray<unknown>]> = [
  [
    'state',
    TelegramAccountState,
    [
      tagged('Disconnected', { failed: false }),
      tagged('Scan', { id: 'a', url: 'tg://login?token=a' }),
      tagged('Confirming', { id: 'a' }),
      tagged('Password', { id: 'a', refused: true }),
      tagged('Connected', { name: 'Eva' }),
      tagged('Expired', { name: 'Eva' }),
      tagged('Unreadable')
    ]
  ],
  ['stored account', StoredTelegramAccount, [{ app, name: 'Eva', expired: false }]],
  [
    'action',
    TelegramAccountAction,
    [
      tagged('Start', { app }),
      tagged('Start', { app: null }),
      tagged('SendPassword', { id: 'a', password: 'p' }),
      tagged('Cancel', { id: 'a' }),
      tagged('Check'),
      tagged('Disconnect')
    ]
  ],
  [
    'account reply',
    TelegramAccountReply,
    [
      'done',
      'done_here_only',
      'stale',
      'invalid_app',
      'session_ended',
      'rate_limited',
      'timed_out',
      'unreachable',
      'failed'
    ]
  ],
  [
    'read',
    TelegramRead,
    [
      tagged('Chats'),
      tagged('Search', {
        query: 'hi',
        chatId: 7,
        fromId: 7,
        kind: 'photo',
        after: 1,
        before: 2,
        limit: 20
      }),
      tagged('Search', { query: '', limit: 1 }),
      ...searched.map(kind => tagged('Search', { query: '', kind, limit: 1 })),
      ...[
        tagged('Newest'),
        tagged('Newest', { before: 2 }),
        tagged('Before', { id: 5 }),
        tagged('After', { id: 5 }),
        tagged('Since', { at: 1 }),
        tagged('Around', { id: 5 })
      ].map(start => tagged('History', { chatId: 7, start, limit: 20 }))
    ]
  ],
  [
    'read reply',
    TelegramReadReply,
    [
      tagged('Chats', { chats: [chat, ...kinds.map(kind => ({ ...bareChat, kind }))] }),
      tagged('Messages', { messages: [message, bareMessage], more: true }),
      tagged('Messages', {
        messages: [{ ...bareMessage, attachment: { kind: 'photo' } }],
        more: false
      }),
      ...reads
    ]
  ],
  ['download', TelegramDownload, [{ chatId: 7, messageId: 5, maxBytes: 9 }]],
  [
    'download reply',
    TelegramDownloadReply,
    [
      tagged('File', { file: { name: 'a.pdf', mimeType: 'application/pdf', bytes: 2 }, body }),
      tagged('TooLarge', { bytes: 9 }),
      ...reads
    ]
  ],
  ['address', TelegramAddress, [{ chatId: 7 }, { chatId: 7, replyToId: 5 }]],
  [
    'address reply',
    TelegramAddressReply,
    [
      tagged('Found', { recipient }),
      ...kinds.map(kind => tagged('Found', { recipient: { ...bareRecipient, kind } })),
      ...reads
    ]
  ],
  [
    'send',
    TelegramSend,
    [
      { key: 'k', to: recipient, text: 'Hi' },
      { key: 'k', to: bareRecipient, text: 'Hi' },
      {
        key: 'k',
        to: recipient,
        file: { name: 'a.png', mimeType: 'image/png', size: 2, photo: true, caption: '', body }
      }
    ]
  ],
  [
    'send reply',
    TelegramSendReply,
    [
      tagged('Sent', { messageId: 9, sentAt: '2026-01-01T00:00:00Z' }),
      tagged('Changed'),
      ...reads,
      ...['too_long', 'not_a_photo', 'upload_timed_out'].map(refused),
      tagged('Refused', { reason: 'failed', looked: true }),
      tagged('Unknown', { seconds: 9 }),
      tagged('Unknown')
    ]
  ],
  [
    'change',
    TelegramChange,
    [
      { ...change, to: tagged('Edited', { text: 'Ho' }) },
      { ...change, to: tagged('Deleted') },
      { chatId: 7, messageId: 5, version: 'v', currentText: '', to: tagged('Deleted') }
    ]
  ],
  [
    'change review',
    TelegramChangeReview,
    [
      ...['changed', 'misquoted', 'not_changeable', 'not_editable', 'same'].map(issue =>
        tagged('Found', {
          recipient,
          sentAt: '2026-01-01T00:00:00Z',
          text: 'Hi',
          came: '[photo]',
          formatted: true,
          issue
        })
      ),
      tagged('Found', { recipient: bareRecipient, sentAt: '', text: '', formatted: false }),
      ...reads
    ]
  ],
  [
    'change reply',
    TelegramChangeReply,
    [
      tagged('Done'),
      tagged('Stopped', { issue: 'changed' }),
      ...reads,
      ...['too_long', 'too_old'].map(refused),
      tagged('Unknown', { seconds: 9 }),
      tagged('Unknown')
    ]
  ]
]

describe('the values between the Workers and the Telegram account', () => {
  it.each(wire)('%s keeps its form', (_name, schema, values) => {
    for (const value of values) {
      expect(Schema.decodeUnknownResult(schema, { onExcessProperty: 'error' })(value)).toEqual(
        Result.succeed(value)
      )
    }
  })

  it('names chats and searches as these do, and no others', () => {
    expect(TelegramChatKind.literals).toEqual(kinds)
    expect(TelegramSearchKind.literals).toEqual(searched)
  })
})
