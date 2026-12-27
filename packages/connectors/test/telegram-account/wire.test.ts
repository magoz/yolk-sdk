import { Chat, Long, Message, PeersIndex, type tl, User } from '@mtcute/web'
import { assert, describe, expect, it } from '@effect/vitest'
import {
  ownContent,
  wireAnswered,
  wireFile,
  wireMessage,
  wireParty
} from '../../src/telegram-account/mtcute/wire.ts'

const user = (id: number, firstName: string, self = false): tl.RawUser => ({
  _: 'user',
  id,
  firstName,
  self
})

const peers = PeersIndex.from({ users: [user(7, 'Ana'), user(9, 'Eva', true)], chats: [] })

const raw = (fields: Partial<tl.RawMessage>): tl.RawMessage => ({
  _: 'message',
  id: 5,
  out: false,
  peerId: { _: 'peerUser', userId: 7 },
  date: 1_767_225_600,
  message: '',
  ...fields
})

const wire = (message: tl.TypeMessage) => wireMessage(new Message(message, peers))

describe('a telegram message as it leaves the object', () => {
  it('names the sender of both sides of a private chat', () => {
    expect(wire(raw({ message: 'hi' }))).toEqual({
      id: 5,
      chatId: 7,
      chat: 'Ana',
      senderId: 7,
      sender: 'Ana',
      outgoing: false,
      sentAt: '2026-01-01T00:00:00Z',
      text: 'hi'
    })

    expect(wire(raw({ out: true, fromId: { _: 'peerUser', userId: 9 } }))).toMatchObject({
      senderId: 9,
      sender: 'Eva',
      chat: 'Ana',
      outgoing: true
    })
  })

  it('keeps what it answers, where it was forwarded from, and its file’s name', () => {
    const file: tl.TypeDocument = {
      _: 'document',
      id: Long.ONE,
      accessHash: Long.ONE,
      fileReference: new Uint8Array(),
      date: 0,
      mimeType: 'application/pdf',
      size: 1200,
      dcId: 2,
      attributes: [{ _: 'documentAttributeFilename', fileName: 'offer.pdf' }]
    }

    expect(
      wire(
        raw({
          message: 'here',
          replyTo: { _: 'messageReplyHeader', replyToMsgId: 3 },
          fwdFrom: { _: 'messageFwdHeader', date: 0, fromName: 'Bo' },
          media: { _: 'messageMediaDocument', document: file }
        })
      )
    ).toMatchObject({
      text: 'here',
      replyToId: 3,
      forwardedFrom: 'Bo',
      attachment: { kind: 'file', name: 'offer.pdf', mimeType: 'application/pdf', bytes: 1200 }
    })
  })

  it('names every file, and finds none where there is none', () => {
    const sent = (media: tl.TypeMessageMedia) => wireFile(new Message(raw({ media }), peers))?.file

    const photo: tl.TypePhoto = {
      _: 'photo',
      id: Long.ONE,
      accessHash: Long.ONE,
      fileReference: new Uint8Array(),
      date: 0,
      dcId: 2,
      sizes: [
        { _: 'photoSize', type: 'm', w: 320, h: 240, size: 900 },
        { _: 'photoSizeProgressive', type: 'y', w: 1280, h: 960, sizes: [1000, 9000] }
      ]
    }

    const document = (attributes: Array<tl.TypeDocumentAttribute>): tl.TypeDocument => ({
      _: 'document',
      id: Long.ONE,
      accessHash: Long.ONE,
      fileReference: new Uint8Array(),
      date: 0,
      mimeType: 'application/pdf',
      size: 1200,
      dcId: 2,
      attributes
    })

    expect(sent({ _: 'messageMediaPhoto', photo })).toEqual({
      name: 'photo-5.jpg',
      mimeType: 'image/jpeg',
      bytes: 9000
    })

    expect(
      sent({
        _: 'messageMediaDocument',
        document: document([{ _: 'documentAttributeFilename', fileName: 'offer.pdf' }])
      })
    ).toEqual({ name: 'offer.pdf', mimeType: 'application/pdf', bytes: 1200 })

    expect(sent({ _: 'messageMediaDocument', document: document([]) })?.name).toBe('document-5')
    expect(sent({ _: 'messageMediaGeo', geo: { _: 'geoPointEmpty' } })).toBeUndefined()
    expect(wireFile(new Message(raw({}), peers))).toBeUndefined()
  })

  it('says what a line of Telegram’s own reports', () => {
    expect(
      wire({
        _: 'messageService',
        id: 6,
        peerId: { _: 'peerUser', userId: 7 },
        date: 1_767_225_600,
        action: { _: 'messageActionScreenshotTaken' }
      })
    ).toMatchObject({ text: '', event: 'screenshot_taken' })
  })

  it('reads the words of a rich message, a block a line', () => {
    const words = (text: string): tl.TypeRichText => ({ _: 'textPlain', text })

    const richMessage: tl.TypeRichMessage = {
      _: 'richMessage',
      photos: [],
      documents: [],
      blocks: [
        { _: 'pageBlockTitle', text: words('Harbour fees') },
        {
          _: 'pageBlockParagraph',
          text: {
            _: 'textConcat',
            texts: [words('Paid '), { _: 'textBold', text: words('twice') }]
          }
        }
      ]
    }

    expect(wire(raw({ richMessage })).text).toBe('Harbour fees\nPaid twice')
  })
})

describe('whom a message would go to', () => {
  const party = (fields: Partial<tl.RawUser>) =>
    wireParty(new User({ ...user(7, 'Ana'), ...fields }))

  it('tells a contact, a stranger, a bot and the owner apart', () => {
    expect(party({ contact: true, phone: '46700001234', username: 'ana' })).toEqual({
      chatId: 7,
      chat: 'Ana',
      kind: 'person',
      username: 'ana',
      mark: 'Phone ending 1234',
      contact: true
    })
    expect(party({ contact: false, firstName: 'Saved Messages' })).toEqual({
      chatId: 7,
      chat: 'Saved Messages',
      kind: 'person',
      contact: false
    })
    expect(party({ bot: true, botInfoVersion: 1 })).toEqual({
      chatId: 7,
      chat: 'Ana',
      kind: 'bot'
    })
    expect(party({ self: true })).toMatchObject({ chat: 'Saved Messages', kind: 'saved' })
  })

  it('marks a group by a date, which does not change as people come and go', () => {
    const group = (participantsCount: number) =>
      wireParty(
        new Chat({
          _: 'chat',
          id: 3,
          title: 'Family',
          photo: { _: 'chatPhotoEmpty' },
          participantsCount,
          date: 1_767_225_600,
          version: 1
        })
      )

    expect(group(12)).toMatchObject({ kind: 'group', mark: 'Since 2026-01-01' })
    expect(group(13)).toEqual(group(12))
  })

  it('takes out what turns the words beside a name around', () => {
    expect(party({ firstName: '\u202eAna\u2066' }).chat).toBe('Ana')
  })

  it('tells one photo from another of its size, however often it is read', () => {
    const photo = (id: number, read: number) =>
      wireAnswered(
        new Message(
          raw({
            media: {
              _: 'messageMediaPhoto',
              photo: {
                _: 'photo',
                id: Long.fromNumber(id),
                accessHash: Long.ONE,
                fileReference: new Uint8Array([read]),
                date: 0,
                dcId: 2,
                sizes: [{ _: 'photoSize', type: 'm', w: 320, h: 240, size: 900 }]
              }
            }
          }),
          peers
        )
      )

    expect(photo(1, 1)).toEqual(photo(1, 2))
    expect(photo(2, 1)).not.toEqual(photo(1, 1))
    expect(wireAnswered(new Message(raw({ message: 'hi' }), peers))).not.toHaveProperty('fileId')
  })

  it('names an own message by all a change of it is approved by', () => {
    const mine = { out: true, fromId: { _: 'peerUser', userId: 9 }, message: 'hi' } as const

    const content = (fields: Partial<tl.RawMessage> = {}) =>
      ownContent(new Message(raw({ ...mine, ...fields }), peers))

    const photo = (id: number, read: number): Partial<tl.RawMessage> => ({
      media: {
        _: 'messageMediaPhoto',
        photo: {
          _: 'photo',
          id: Long.fromNumber(id),
          accessHash: Long.ONE,
          fileReference: new Uint8Array([read]),
          date: 0,
          dcId: 2,
          sizes: [{ _: 'photoSize', type: 'm', w: 320, h: 240, size: 900 }]
        }
      }
    })

    const pdf: tl.TypeMessageMedia = {
      _: 'messageMediaDocument',
      document: {
        _: 'document',
        id: Long.fromNumber(3),
        accessHash: Long.ONE,
        fileReference: new Uint8Array(),
        date: 0,
        mimeType: 'application/pdf',
        size: 1200,
        dcId: 2,
        attributes: [{ _: 'documentAttributeFilename', fileName: 'offer.pdf' }]
      }
    }

    const versions = [
      content(),
      content({ message: 'h i' }),
      content({ date: 1_767_225_601 }),
      content({ id: 6 }),
      content({ entities: [{ _: 'messageEntityBold', offset: 0, length: 2 }] }),
      content(photo(1, 1)),
      content(photo(2, 1))
    ]

    expect(new Set(versions).size).toBe(versions.length)
    // Proposed changes keep a version made of exactly this.
    expect(content()).toBe('[7,5,9,"2026-01-01T00:00:00Z","hi",null,null,[]]')
    expect(content(photo(1, 1))).toBe(
      '[7,5,9,"2026-01-01T00:00:00Z","hi",null,{"kind":"photo","bytes":900},["1"]]'
    )

    expect(content({ entities: [{ _: 'messageEntityBold', offset: 0, length: 2 }] })).toBe(
      '[7,5,9,"2026-01-01T00:00:00Z","hi",[{"_":"messageEntityBold","offset":0,"length":2}],null,[]]'
    )
    expect(content({ media: pdf })).toBe(
      '[7,5,9,"2026-01-01T00:00:00Z","hi",null,{"kind":"file","mimeType":"application/pdf","bytes":1200,"name":"offer.pdf"},["3"]]'
    )

    // An old photo's sizes, one of which `mtcute` cannot name a file by.
    const old = photo(1, 1).media

    assert(old?._ === 'messageMediaPhoto' && old.photo?._ === 'photo')

    const cached: tl.TypePhotoSize = {
      _: 'photoCachedSize',
      type: 's',
      w: 90,
      h: 67,
      bytes: new Uint8Array([1])
    }

    const sizes = [cached, ...old.photo.sizes]
    expect(content({ media: { ...old, photo: { ...old.photo, sizes } } })).toBe(
      content(photo(1, 1))
    )
    // What a card would not tell of: a live photo's video, a photo that destroys itself or did,
    // what `mtcute` does not know, and a chosen preview of a link the text does not hold.

    const untold: ReadonlyArray<tl.TypeMessageMedia> = [
      { ...old, livePhoto: true, video: { _: 'documentEmpty', id: Long.ONE } },
      { ...old, ttlSeconds: 10 },
      { _: 'messageMediaPhoto' },
      { _: 'messageMediaDocument' },
      { _: 'messageMediaUnsupported' },
      { _: 'messageMediaWebPage', manual: true, webpage: { _: 'webPageEmpty', id: Long.ONE } }
    ]

    for (const media of untold) expect(content({ media }), media._).toBeUndefined()

    // A link's preview comes and goes by itself.
    expect(
      content({ media: { _: 'messageMediaWebPage', webpage: { _: 'webPageEmpty', id: Long.ONE } } })
    ).toBe(content())

    // The same choice, of a link that is there to read.
    const chosen: tl.TypeMessageMedia = {
      _: 'messageMediaWebPage',
      manual: true,
      webpage: { _: 'webPageEmpty', id: Long.ONE, url: 'https://www.ex-ample.org/' }
    }

    expect(content({ media: chosen })).toBeUndefined()

    for (const message of [
      'See ex-ample.org',
      '(https://ex-ample.org/).',
      'https://www.ex-ample.org'
    ])
      expect(content({ media: chosen, message }), message).toBeDefined()

    for (const message of [
      'ex-ample.org.au',
      'not-ex-ample.org',
      'https://ex-ample.org/other',
      'a@ex-ample.org'
    ])
      expect(content({ media: chosen, message }), message).toBeUndefined()

    const nowhere = { _: 'webPageEmpty', id: Long.ONE, url: 'https://' } as const
    expect(content({ media: { ...chosen, webpage: nowhere } })).toBeUndefined()

    // A video's own cover is named beside it.
    const video = (cover: number): tl.TypeMessageMedia => ({
      _: 'messageMediaDocument',
      video: true,
      document: {
        _: 'document',
        id: Long.ONE,
        accessHash: Long.ONE,
        fileReference: new Uint8Array(),
        date: 0,
        mimeType: 'video/mp4',
        size: 9,
        dcId: 2,
        attributes: [{ _: 'documentAttributeVideo', duration: 1, w: 1, h: 1 }]
      },
      videoCover: { _: 'photoEmpty', id: Long.fromNumber(cover) }
    })

    const fileId = (media: tl.TypeMessageMedia) =>
      wireAnswered(new Message(raw({ media }), peers)).fileId

    expect(content({ media: video(2) })).toBe(
      '[7,5,9,"2026-01-01T00:00:00Z","hi",null,{"kind":"video","mimeType":"video/mp4","seconds":1,"bytes":9},["1","2"]]'
    )
    expect(fileId(video(2))).toBe('1 2')
    expect(content({ media: video(1) })).not.toBe(content({ media: video(2) }))
    expect(fileId(video(1))).not.toBe(fileId(video(2)))

    // Neither another read nor a reaction makes it another.
    expect(content(photo(1, 2))).toBe(content(photo(1, 1)))
    expect(content({ editDate: 1_767_225_700, editHide: true })).toBe(content())

    expect(content({ out: false, fromId: { _: 'peerUser', userId: 7 } })).toBeUndefined()
    // Only a part of these is read, so more could change unseen.
    expect(
      content({ richMessage: { _: 'richMessage', blocks: [], photos: [], documents: [] } })
    ).toBeUndefined()
    expect(
      content({
        media: {
          _: 'messageMediaToDo',
          todo: {
            _: 'todoList',
            title: { _: 'textWithEntities', text: 'Buy', entities: [] },
            list: []
          }
        }
      })
    ).toBeUndefined()
    // The owner's own notes are not outgoing.
    expect(content({ out: false, peerId: { _: 'peerUser', userId: 9 } })).toBeDefined()
  })

  it('tells what a plain text would lose, not what Telegram finds in any text', () => {
    const styled = (entity: tl.TypeMessageEntity) =>
      wireAnswered(new Message(raw({ message: 'ex-ample.org', entities: [entity] }), peers)).style

    expect(styled({ _: 'messageEntityUrl', offset: 0, length: 7 })).toBeUndefined()
    expect(styled({ _: 'messageEntityBold', offset: 0, length: 3 })).toBe('formatted')
  })
})
