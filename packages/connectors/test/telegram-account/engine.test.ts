import type { ITelegramStorageProvider } from '@mtcute/web'
import { assert, describe, expect } from '@effect/vitest'
import { it } from '@effect/vitest'
import { Deferred, Effect, Exit, Fiber, Option, Scope } from 'effect'
import { TestClock } from 'effect/testing'
import { TelegramAccountAction, TelegramAccountState } from '../../src/telegram-account/index.ts'
import {
  TelegramDownloadReply,
  TelegramHistoryStart,
  TelegramRead,
  TelegramReadReply,
  TelegramAddressReply,
  type TelegramChange,
  TelegramChangeReply,
  TelegramChangeReview,
  TelegramChangeTo,
  type TelegramSend,
  TelegramSendReply
} from '../../src/telegram-account/index.ts'
import { engineOver } from '../../src/telegram-account/mtcute/engine.ts'
import {
  NoFile,
  NotAPhoto,
  type TelegramConnection,
  TelegramFailure,
  TooLong,
  TooOld,
  UnknownChat
} from '../../src/telegram-account/mtcute/connection.ts'
import { emptyStore, memoryStorage, type MemoryStore } from './memory-storage.ts'

const app = { apiId: 4242, apiHash: '0123456789abcdef'.repeat(2) }

const actions = TelegramAccountAction.cases

const states = TelegramAccountState.cases

const url = (code: string) => `tg://login?token=${code}`

const fail = (reason: TelegramFailure['reason']) =>
  Effect.fail(new TelegramFailure({ reason, cause: 'test' }))

type FakeTelegram = {
  opened: number
  closed: number
  loggedOut: number
  alarm: number | undefined
  signIn: TelegramConnection['signIn']
  self: TelegramConnection['self']
  close: Effect.Effect<void>
  logOut: TelegramConnection['logOut']
  chats: TelegramConnection['chats']
  chatsNow: TelegramConnection['chatsNow']
  history: TelegramConnection['history']
  download: TelegramConnection['download']
  chat: TelegramConnection['chat']
  message: TelegramConnection['message']
  upload: TelegramConnection['upload']
  send: TelegramConnection['send']
  change: TelegramConnection['change']
  /** What the newest connection stores through. */
  provider: ITelegramStorageProvider | undefined
}

/** A Telegram whose sign-in the test drives, over a host's storage. */
const makeFixture = Effect.fnUntraced(function* (
  options: { readonly store?: MemoryStore; readonly unreadable?: boolean } = {}
) {
  const store = options.store ?? emptyStore()
  const storage = memoryStorage(store, options.unreadable)

  const telegram: FakeTelegram = {
    opened: 0,
    closed: 0,
    loggedOut: 0,
    alarm: undefined,
    signIn: () => Effect.never,
    self: Effect.succeed({ id: 9, name: 'Eva' }),
    close: Effect.void,
    logOut: Effect.void,
    chats: Effect.succeed([]),
    chatsNow: Effect.succeed([]),
    history: () => Effect.succeed({ messages: [], more: false }),
    download: () => Effect.fail(new NoFile({ reason: 'no_file' })),
    chat: () => Effect.fail(new UnknownChat({ cause: 'test' })),
    message: () => Effect.fail(new NoFile({ reason: 'unknown_message' })),
    upload: () => fail('failed'),
    send: () => fail('failed'),
    change: () => fail('failed'),
    provider: undefined
  }

  const engine = yield* engineOver({
    storage,
    setAlarm: at =>
      Effect.sync(() => {
        telegram.alarm = at
      }),
    deleteAlarm: Effect.sync(() => {
      telegram.alarm = undefined
    }),
    open: (_app, session) =>
      Effect.sync(() => {
        telegram.opened += 1
        telegram.provider = session

        return {
          signIn: steps =>
            // The library writes its keys before anybody scanned.
            Effect.sync(() => session.authKeys.set(2, new Uint8Array([1, 2, 3]))).pipe(
              Effect.andThen(Effect.suspend(() => telegram.signIn(steps)))
            ),
          self: Effect.suspend(() => telegram.self),
          chats: Effect.suspend(() => telegram.chats),
          chatsNow: Effect.suspend(() => telegram.chatsNow),
          search: () => Effect.succeed({ messages: [], more: false }),
          history: asked => Effect.suspend(() => telegram.history(asked)),
          download: asked => Effect.suspend(() => telegram.download(asked)),
          chat: chatId => Effect.suspend(() => telegram.chat(chatId)),
          message: asked => Effect.suspend(() => telegram.message(asked)),
          upload: file => Effect.suspend(() => telegram.upload(file)),
          send: asked => Effect.suspend(() => telegram.send(asked)),
          change: asked => Effect.suspend(() => telegram.change(asked)),
          logOut: Effect.suspend(() => telegram.logOut).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                telegram.loggedOut += 1
              })
            )
          ),
          close: Effect.suspend(() => telegram.close).pipe(
            Effect.andThen(
              Effect.sync(() => {
                telegram.closed += 1
              })
            )
          )
        }
      })
  })

  const connect = Effect.gen(function* () {
    telegram.signIn = steps => steps.scan(url('a')).pipe(Effect.as({ id: 9, name: 'Eva' }))
    expect(yield* engine.manage(actions.Start.make({ app }))).toBe('done')
    yield* settle
    expect(yield* engine.state).toEqual(states.Connected.make({ name: 'Eva' }))
  })

  return { connect, store, engine, storage, telegram }
})

/** Lets a detached sign-in run to where it next waits. */
const settle = Effect.gen(function* () {
  for (let turn = 0; turn < 20; turn += 1) yield* Effect.yieldNow
})

const keysOf = (store: MemoryStore) => store.keys.size

describe('telegram account sign-in', () => {
  it.effect('shows each code, asks for a password again when refused, then connects', () =>
    Effect.gen(function* () {
      const { engine, telegram } = yield* makeFixture()
      const scan = yield* Deferred.make<void>()
      const passwords: Array<string> = []

      telegram.signIn = steps =>
        Effect.gen(function* () {
          yield* steps.scan(url('a'))
          yield* steps.scan(url('b'))
          yield* Deferred.await(scan)
          yield* steps.scanned
          passwords.push(yield* steps.password(false))
          passwords.push(yield* steps.password(true))

          return { name: 'Eva' }
        })

      expect(yield* engine.state).toEqual(states.Disconnected.make({ failed: false }))
      expect(yield* engine.manage(actions.Start.make({ app }))).toBe('done')
      yield* settle

      const waiting = yield* engine.state
      assert(TelegramAccountState.guards.Scan(waiting))
      expect(waiting.url).toBe(url('b'))
      const { id } = waiting

      yield* Deferred.succeed(scan, undefined)
      yield* settle
      expect(yield* engine.state).toEqual(states.Password.make({ id, refused: false }))

      expect(yield* engine.manage(actions.SendPassword.make({ id: 'other', password: 'x' }))).toBe(
        'stale'
      )
      expect(yield* engine.manage(actions.SendPassword.make({ id, password: 'wrong' }))).toBe(
        'done'
      )
      yield* settle
      expect(yield* engine.state).toEqual(states.Password.make({ id, refused: true }))

      yield* engine.manage(actions.SendPassword.make({ id, password: 'right' }))
      yield* settle

      expect(yield* engine.state).toEqual(states.Connected.make({ name: 'Eva' }))
      expect(passwords).toEqual(['wrong', 'right'])
      expect(telegram).toMatchObject({ opened: 1, closed: 1, alarm: undefined })
    })
  )

  it.effect('says why no code came, and leaves nothing behind', () =>
    Effect.gen(function* () {
      const { store, engine, telegram } = yield* makeFixture()
      telegram.signIn = () => fail('invalid_app')

      expect(yield* engine.manage(actions.Start.make({ app }))).toBe('invalid_app')
      yield* settle

      expect(yield* engine.state).toEqual(states.Disconnected.make({ failed: false }))
      expect(keysOf(store)).toBe(0)
      expect(telegram).toMatchObject({ opened: 1, closed: 1, alarm: undefined })
    })
  )

  it.effect('gives up when Telegram never answers', () =>
    Effect.gen(function* () {
      const { engine, telegram } = yield* makeFixture()
      const starting = yield* Effect.forkChild(engine.manage(actions.Start.make({ app })))

      yield* settle
      yield* TestClock.adjust('20 seconds')

      expect(yield* Fiber.join(starting)).toBe('timed_out')
      expect(telegram.closed).toBe(1)
      expect(yield* engine.state).toEqual(states.Disconnected.make({ failed: false }))
    })
  )

  it.effect('tells a sign-in that broke after its code from one never started', () =>
    Effect.gen(function* () {
      const { engine, telegram } = yield* makeFixture()
      const broken = yield* Deferred.make<void>()

      telegram.signIn = steps =>
        steps
          .scan(url('a'))
          .pipe(Effect.andThen(Deferred.await(broken)), Effect.andThen(fail('unreachable')))

      yield* engine.manage(actions.Start.make({ app }))
      yield* Deferred.succeed(broken, undefined)
      yield* settle

      expect(yield* engine.state).toEqual(states.Disconnected.make({ failed: true }))
    })
  )

  it.effect('cancels, closing the connection and dropping its keys', () =>
    Effect.gen(function* () {
      const { store, engine, telegram } = yield* makeFixture()
      telegram.signIn = steps => steps.scan(url('a')).pipe(Effect.andThen(Effect.never))
      yield* engine.manage(actions.Start.make({ app }))

      expect(yield* engine.manage(actions.Start.make({ app }))).toBe('stale')

      const waiting = yield* engine.state
      assert(TelegramAccountState.guards.Scan(waiting))
      expect(yield* engine.manage(actions.Cancel.make({ id: waiting.id }))).toBe('done')

      expect(telegram).toMatchObject({ opened: 1, closed: 1, alarm: undefined })
      expect(keysOf(store)).toBe(0)
      expect(yield* engine.state).toEqual(states.Disconnected.make({ failed: false }))
    })
  )

  it.effect('ends by itself after 10 minutes, alarm or not, and takes no late password', () =>
    Effect.gen(function* () {
      const { store, engine, telegram } = yield* makeFixture()

      telegram.signIn = steps =>
        steps
          .scan(url('a'))
          .pipe(Effect.andThen(steps.password(false)), Effect.as({ id: 9, name: 'Eva' }))

      yield* engine.manage(actions.Start.make({ app }))
      yield* settle
      const waiting = yield* engine.state
      assert(TelegramAccountState.guards.Password(waiting))

      // The alarm may come early or late: a living sign-in is not its to end.
      yield* engine.alarm
      expect((yield* engine.state)._tag).toBe('Password')
      expect(telegram.alarm).toBeDefined()

      yield* TestClock.adjust('10 minutes')
      yield* settle

      const { id } = waiting
      expect(yield* engine.manage(actions.SendPassword.make({ id, password: 'late' }))).toBe(
        'stale'
      )
      expect(yield* engine.state).toEqual(states.Disconnected.make({ failed: true }))
      expect(keysOf(store)).toBe(0)
      expect(telegram).toMatchObject({ opened: 1, closed: 1, alarm: undefined })
    })
  )

  it.effect('refuses a new sign-in until the last one has cleaned up', () =>
    Effect.gen(function* () {
      const { store, engine, telegram } = yield* makeFixture()
      const closing = yield* Deferred.make<void>()
      telegram.close = Deferred.await(closing)
      telegram.signIn = steps => steps.scan(url('a')).pipe(Effect.andThen(Effect.never))
      yield* engine.manage(actions.Start.make({ app }))

      yield* TestClock.adjust('10 minutes')
      yield* settle
      expect(yield* engine.manage(actions.Start.make({ app }))).toBe('stale')

      yield* Deferred.succeed(closing, undefined)
      yield* settle
      telegram.close = Effect.void
      telegram.signIn = steps => steps.scan(url('b')).pipe(Effect.as({ id: 9, name: 'Eva' }))
      expect(yield* engine.manage(actions.Start.make({ app }))).toBe('done')
      yield* settle

      expect(yield* engine.state).toEqual(states.Connected.make({ name: 'Eva' }))
      expect(keysOf(store)).toBe(1)
    })
  )

  it.effect('ends at Telegram a login it may have let in as the owner cancelled', () =>
    Effect.gen(function* () {
      const { store, engine, telegram } = yield* makeFixture()

      telegram.signIn = steps =>
        steps.scan(url('a')).pipe(Effect.andThen(steps.scanned), Effect.andThen(Effect.never))

      yield* engine.manage(actions.Start.make({ app }))
      yield* settle
      const confirming = yield* engine.state
      assert(TelegramAccountState.guards.Confirming(confirming))

      const cancel = actions.Cancel.make({ id: confirming.id })
      expect(yield* engine.manage(cancel)).toBe('done')
      expect(telegram.loggedOut).toBe(1)

      // Telegram may not answer: the owner's Cancel still ends.
      telegram.logOut = Effect.never
      yield* engine.manage(actions.Start.make({ app }))
      yield* settle
      const again = yield* engine.state
      assert(TelegramAccountState.guards.Confirming(again))

      const cancelling = yield* Effect.forkChild(
        engine.manage(actions.Cancel.make({ id: again.id }))
      )

      yield* settle
      yield* TestClock.adjust('5 seconds')
      expect(yield* Fiber.join(cancelling)).toBe('done')
      expect(telegram.closed).toBe(2)
      expect(keysOf(store)).toBe(0)
    })
  )

  it.effect('keeps a sign-in that finished, though it is ended while its connection closes', () =>
    Effect.gen(function* () {
      for (const end of ['cancel', 'time'] as const) {
        const { store, engine, telegram } = yield* makeFixture()
        const closing = yield* Deferred.make<void>()
        telegram.close = Deferred.await(closing)

        telegram.signIn = steps =>
          steps
            .scan(url('a'))
            .pipe(Effect.andThen(steps.scanned), Effect.as({ id: 9, name: 'Eva' }))

        yield* engine.manage(actions.Start.make({ app }))
        yield* settle
        const waiting = yield* engine.state
        assert(TelegramAccountState.guards.Confirming(waiting))

        const cancel =
          end === 'cancel'
            ? yield* Effect.forkChild(engine.manage(actions.Cancel.make({ id: waiting.id })))
            : undefined

        if (end === 'time') yield* TestClock.adjust('10 minutes')

        yield* settle
        yield* Deferred.succeed(closing, undefined)

        if (cancel !== undefined) expect(yield* Fiber.join(cancel)).toBe('stale')

        yield* settle
        expect(yield* engine.state).toEqual(states.Connected.make({ name: 'Eva' }))
        expect(keysOf(store)).toBe(1)
        expect(telegram).toMatchObject({ loggedOut: 0, alarm: undefined })
      }
    })
  )

  it.effect('clears what a sign-in left in an evicted object', () =>
    Effect.gen(function* () {
      const { store, engine, telegram } = yield* makeFixture()
      telegram.signIn = steps => steps.scan(url('a')).pipe(Effect.andThen(Effect.never))
      yield* engine.manage(actions.Start.make({ app }))
      expect(keysOf(store)).toBe(1)

      yield* (yield* makeFixture({ store })).engine.alarm

      expect(keysOf(store)).toBe(0)
    })
  )
})

describe('a connected telegram account', () => {
  it.effect('ends its sign-in with its scope, so none writes beside the next engine', () =>
    Effect.gen(function* () {
      const lifetime = yield* Scope.make()
      const store = emptyStore()
      const old = yield* makeFixture({ store }).pipe(Scope.provide(lifetime))
      const scanned = yield* Deferred.make<void>()

      old.telegram.signIn = steps =>
        steps
          .scan(url('a'))
          .pipe(Effect.andThen(Deferred.await(scanned)), Effect.as({ name: 'Eva' }))

      expect(yield* old.engine.manage(actions.Start.make({ app }))).toBe('done')
      yield* Scope.close(lifetime, Exit.void)
      expect(old.telegram).toMatchObject({ closed: 1, alarm: undefined })
      expect(keysOf(store)).toBe(0)

      const next = yield* makeFixture({ store })
      next.telegram.signIn = steps => steps.scan(url('b')).pipe(Effect.andThen(Effect.never))
      expect(yield* next.engine.manage(actions.Start.make({ app }))).toBe('done')

      yield* Deferred.succeed(scanned, undefined)
      yield* settle
      expect(yield* next.engine.state).toMatchObject({ url: url('b') })
      expect(keysOf(store)).toBe(1)
      expect(Option.isNone(store.account)).toBe(true)
    })
  )

  it.effect('keeps its session through a restart and an alarm', () =>
    Effect.gen(function* () {
      const { connect, store } = yield* makeFixture()
      yield* connect

      const restarted = yield* makeFixture({ store })
      yield* restarted.engine.alarm

      expect(yield* restarted.engine.state).toEqual(states.Connected.make({ name: 'Eva' }))
      expect(restarted.storage.openSession().provider.authKeys.get(2)).toEqual(
        new Uint8Array([1, 2, 3])
      )
      expect(restarted.telegram.opened).toBe(0)
    })
  )

  it.effect('expires when Telegram ended the session, and signs in again with the saved app', () =>
    Effect.gen(function* () {
      const { connect, store, engine, telegram } = yield* makeFixture()
      yield* connect
      telegram.self = fail('session_ended')

      expect(yield* engine.manage(actions.Check.make({}))).toBe('session_ended')
      expect(yield* engine.state).toEqual(states.Expired.make({ name: 'Eva' }))
      expect(keysOf(store)).toBe(0)

      expect(yield* engine.manage(actions.Start.make({ app: null }))).toBe('done')
      yield* settle
      expect((yield* engine.state)._tag).toBe('Connected')
    })
  )

  it.effect('stays connected when Telegram cannot be reached', () =>
    Effect.gen(function* () {
      const { connect, engine, telegram } = yield* makeFixture()
      yield* connect
      telegram.self = fail('unreachable')

      expect(yield* engine.manage(actions.Check.make({}))).toBe('unreachable')
      expect((yield* engine.state)._tag).toBe('Connected')
    })
  )

  it.effect('logs out at Telegram, then forgets everything', () =>
    Effect.gen(function* () {
      const { connect, store, engine, storage, telegram } = yield* makeFixture()
      yield* connect

      expect(yield* engine.manage(actions.Disconnect.make({}))).toBe('done')

      expect(telegram.loggedOut).toBe(1)
      expect(keysOf(store)).toBe(0)
      expect(Option.isNone(storage.account())).toBe(true)
    })
  )

  it.effect('forgets everything here even when Telegram did not confirm', () =>
    Effect.gen(function* () {
      const { connect, store, engine, telegram } = yield* makeFixture()
      yield* connect
      telegram.logOut = fail('unreachable')

      expect(yield* engine.manage(actions.Disconnect.make({}))).toBe('done_here_only')
      expect(keysOf(store)).toBe(0)
      expect((yield* engine.state)._tag).toBe('Disconnected')
    })
  )

  it.effect('is unreadable under another key, and can still be cleared', () =>
    Effect.gen(function* () {
      const { connect, store } = yield* makeFixture()
      yield* connect

      const { engine } = yield* makeFixture({ store, unreadable: true })

      expect(yield* engine.state).toEqual(states.Unreadable.make({}))
      expect(yield* engine.manage(actions.Start.make({ app }))).toBe('failed')
      expect(yield* engine.manage(actions.Disconnect.make({}))).toBe('done_here_only')
      expect((yield* engine.state)._tag).toBe('Disconnected')
    })
  )
})

const chat = { id: 7, name: 'Ana', kind: 'person', unread: 0 } as const

const listChats = TelegramRead.cases.Chats.make({})

const newest = TelegramRead.cases.History.make({
  chatId: 7,
  start: TelegramHistoryStart.cases.Newest.make({}),
  limit: 5
})

const refused = (reason: (typeof TelegramReadReply.cases.Refused.Type)['reason']) =>
  TelegramReadReply.cases.Refused.make({ reason })

describe('reading a telegram account', () => {
  it.effect('shares one connection between reads and closes it once idle', () =>
    Effect.gen(function* () {
      const { connect, engine, telegram } = yield* makeFixture()
      yield* connect
      telegram.chats = Effect.sleep('1 second').pipe(Effect.as([chat]))
      const before = telegram.opened

      const reads = yield* Effect.forkChild(
        Effect.all([engine.read(listChats), engine.read(listChats)], { concurrency: 'unbounded' })
      )

      yield* settle
      yield* TestClock.adjust('1 second')
      const page = TelegramReadReply.cases.Chats.make({ chats: [chat] })
      expect(yield* Fiber.join(reads)).toEqual([page, page])

      yield* TestClock.adjust('29 seconds')
      telegram.chats = Effect.succeed([chat])
      expect(yield* engine.read(listChats)).toEqual(page)
      yield* TestClock.adjust('29 seconds')
      expect(telegram).toMatchObject({ opened: before + 1, closed: before })

      yield* TestClock.adjust('1 second')
      yield* settle
      expect(telegram).toMatchObject({ opened: before + 1, closed: before + 1 })
    })
  )

  it.effect('refuses without opening a connection when no account is signed in', () =>
    Effect.gen(function* () {
      const { engine, telegram } = yield* makeFixture()

      expect(yield* engine.read(listChats)).toEqual(refused('signed_out'))
      expect(telegram.opened).toBe(0)
    })
  )

  it.effect('expires the account when a read finds its session ended', () =>
    Effect.gen(function* () {
      const { connect, store, engine, telegram } = yield* makeFixture()
      yield* connect
      telegram.chats = fail('session_ended')

      expect(yield* engine.read(listChats)).toEqual(refused('signed_out'))
      expect(yield* engine.state).toEqual(states.Expired.make({ name: 'Eva' }))
      expect(keysOf(store)).toBe(0)
      expect(telegram.closed).toBe(telegram.opened)
      expect(yield* engine.read(listChats)).toEqual(refused('signed_out'))
    })
  )

  it.effect('says which chat is unknown and how long Telegram asks to wait', () =>
    Effect.gen(function* () {
      const { connect, engine, telegram } = yield* makeFixture()
      yield* connect

      telegram.history = () => Effect.fail(new UnknownChat({ cause: 'test' }))
      expect(yield* engine.read(newest)).toEqual(refused('unknown_chat'))

      telegram.history = () =>
        Effect.fail(new TelegramFailure({ reason: 'rate_limited', seconds: 42, cause: 'test' }))
      expect(yield* engine.read(newest)).toEqual({ ...refused('rate_limited'), seconds: 42 })
      expect((yield* engine.state)._tag).toBe('Connected')
    })
  )

  it.effect('drops a connection that does not answer, and reads over a new one', () =>
    Effect.gen(function* () {
      const { connect, engine, telegram } = yield* makeFixture()
      yield* connect
      const before = telegram.opened
      telegram.chats = Effect.never

      const read = yield* Effect.forkChild(engine.read(listChats))
      yield* settle
      yield* TestClock.adjust('20 seconds')
      expect(yield* Fiber.join(read)).toEqual(refused('timed_out'))
      expect(telegram.closed).toBe(telegram.opened)

      telegram.chats = Effect.succeed([chat])
      expect((yield* engine.read(listChats))._tag).toBe('Chats')
      expect(telegram.opened).toBe(before + 2)
    })
  )

  it.effect('opens nothing again while the account signs out', () =>
    Effect.gen(function* () {
      const { connect, store, engine, telegram } = yield* makeFixture()
      yield* connect
      const leaving = yield* Deferred.make<void>()
      telegram.logOut = Deferred.await(leaving)

      const disconnect = yield* Effect.forkChild(engine.manage(actions.Disconnect.make({})))
      yield* settle
      const { opened } = telegram
      expect(yield* engine.read(listChats)).toEqual(refused('signed_out'))

      yield* Deferred.succeed(leaving, undefined)
      expect(yield* Fiber.join(disconnect)).toBe('done')
      expect(telegram.opened).toBe(opened)
      expect(keysOf(store)).toBe(0)
      expect(yield* engine.read(listChats)).toEqual(refused('signed_out'))
    })
  )
})

describe('answers that come after their session ended', () => {
  const seen = {
    id: 77,
    accessHash: 'hash',
    isMin: false,
    usernames: [],
    updated: 5,
    complete: new Uint8Array([1])
  }

  it.effect('store nobody after a sign-out, over whichever connection they come', () =>
    Effect.gen(function* () {
      const { connect, store, engine, telegram } = yield* makeFixture()
      yield* connect
      const answer = yield* Deferred.make<void>()
      telegram.chats = Effect.never

      telegram.history = () => {
        const { provider } = telegram

        return Deferred.await(answer).pipe(
          Effect.andThen(Effect.promise(async () => provider?.peers.store(seen))),
          Effect.as({ messages: [], more: false })
        )
      }

      // The first read gives up on the connection the second still waits on.
      const slow = yield* Effect.forkChild(engine.read(listChats))
      yield* settle
      yield* TestClock.adjust('15 seconds')
      const late = yield* Effect.forkChild(engine.read(newest))
      yield* settle
      yield* TestClock.adjust('5 seconds')
      expect(yield* Fiber.join(slow)).toEqual(refused('timed_out'))
      expect(telegram.closed).toBe(telegram.opened)

      telegram.logOut = fail('unreachable')
      expect(yield* engine.manage(actions.Disconnect.make({}))).toBe('done_here_only')

      yield* Deferred.succeed(answer, undefined)
      expect(yield* Fiber.join(late)).toEqual(refused('signed_out'))
      expect(store.peers.size).toBe(0)
      expect(store.values.size).toBe(0)
      expect(keysOf(store)).toBe(0)
      expect(telegram.closed).toBe(telegram.opened)
    })
  )

  it.effect('expire neither a newer sign-in nor one under way', () =>
    Effect.gen(function* () {
      const { connect, store, engine, telegram } = yield* makeFixture()
      yield* connect

      for (const finished of [true, false]) {
        const ended = yield* Deferred.make<void>()
        const scanned = yield* Deferred.make<void>()
        telegram.history = () => Deferred.await(ended).pipe(Effect.andThen(fail('session_ended')))
        telegram.chats = fail('session_ended')

        const late = yield* Effect.forkChild(engine.read(newest))
        yield* settle
        expect(yield* engine.read(listChats)).toEqual(refused('signed_out'))
        expect((yield* engine.state)._tag).toBe('Expired')

        telegram.signIn = steps =>
          steps
            .scan(url('b'))
            .pipe(Effect.andThen(Deferred.await(scanned)), Effect.as({ id: 9, name: 'Eva' }))

        if (finished) yield* Deferred.succeed(scanned, undefined)

        expect(yield* engine.manage(actions.Start.make({ app: null }))).toBe('done')
        yield* settle
        yield* Deferred.succeed(ended, undefined)
        yield* Fiber.join(late)
        yield* Deferred.succeed(scanned, undefined)
        yield* settle

        expect(yield* engine.state).toEqual(states.Connected.make({ name: 'Eva' }))
        expect(keysOf(store)).toBe(1)
      }
    })
  )

  it.effect('do not bring an expired account back by a check', () =>
    Effect.gen(function* () {
      const { connect, engine, telegram } = yield* makeFixture()
      yield* connect
      const answer = yield* Deferred.make<void>()
      telegram.self = Deferred.await(answer).pipe(Effect.as({ id: 9, name: 'Eva' }))
      telegram.chats = fail('session_ended')

      const check = yield* Effect.forkChild(engine.manage(actions.Check.make({})))
      yield* settle
      yield* engine.read(listChats)
      yield* Deferred.succeed(answer, undefined)

      expect(yield* Fiber.join(check)).toBe('session_ended')
      expect((yield* engine.state)._tag).toBe('Expired')
    })
  )

  it.effect('close a newer connection of the same session, once that ended', () =>
    Effect.gen(function* () {
      const { connect, engine, telegram } = yield* makeFixture()
      yield* connect
      const ended = yield* Deferred.make<void>()
      telegram.history = () => Deferred.await(ended).pipe(Effect.andThen(fail('session_ended')))
      telegram.chats = fail('unreachable')

      const late = yield* Effect.forkChild(engine.read(newest))
      yield* settle
      yield* engine.read(listChats)
      telegram.chats = Effect.succeed([chat])
      expect((yield* engine.read(listChats))._tag).toBe('Chats')

      yield* Deferred.succeed(ended, undefined)
      yield* Fiber.join(late)
      expect((yield* engine.state)._tag).toBe('Expired')
      expect(telegram.closed).toBe(telegram.opened)
      const { opened } = telegram
      expect(yield* engine.read(listChats)).toEqual(refused('signed_out'))
      expect(telegram.opened).toBe(opened)
    })
  )

  it.effect('hand a new sign-in no connection of the old session, however slow its end', () =>
    Effect.gen(function* () {
      const { connect, engine, telegram } = yield* makeFixture()
      yield* connect
      const ended = yield* Deferred.make<void>()
      const closing = yield* Deferred.make<void>()
      telegram.history = () => Deferred.await(ended).pipe(Effect.andThen(fail('session_ended')))
      telegram.chats = fail('unreachable')
      telegram.close = Deferred.await(closing)

      // One read gives the first connection up, which closes slowly; the next opens another.
      const late = yield* Effect.forkChild(engine.read(newest))
      yield* settle
      const broken = yield* Effect.forkChild(engine.read(listChats))
      yield* settle
      telegram.close = Effect.void
      telegram.chats = Effect.succeed([chat])
      yield* engine.read(listChats)

      yield* Deferred.succeed(ended, undefined)
      yield* settle
      expect(yield* engine.manage(actions.Start.make({ app: null }))).toBe('done')
      yield* settle
      expect((yield* engine.read(listChats))._tag).toBe('Chats')

      yield* Deferred.succeed(closing, undefined)
      yield* Fiber.join(broken)
      yield* Fiber.join(late)
      expect((yield* engine.state)._tag).toBe('Connected')
    })
  )

  it.effect('close no newer connection', () =>
    Effect.gen(function* () {
      const { connect, engine, telegram } = yield* makeFixture()
      yield* connect
      const broken = yield* Deferred.make<void>()
      telegram.history = () => Deferred.await(broken).pipe(Effect.andThen(fail('unreachable')))
      telegram.chats = fail('unreachable')

      const late = yield* Effect.forkChild(engine.read(newest))
      yield* settle
      yield* engine.read(listChats)
      telegram.chats = Effect.succeed([chat])
      yield* engine.read(listChats)
      const { closed, opened } = telegram

      yield* Deferred.succeed(broken, undefined)
      yield* Fiber.join(late)
      yield* engine.read(listChats)
      expect(telegram).toMatchObject({ opened, closed })
    })
  )
})

describe('a file of the owner’s telegram chats', () => {
  const photo = { chatId: 7, messageId: 5, maxBytes: 4 }
  const file = { name: 'photo-5.jpg', mimeType: 'image/jpeg', bytes: 4 }

  /** A signed-in account whose file comes in the given parts, then `then`. */
  const downloading = Effect.fnUntraced(function* (
    then: Effect.Effect<undefined, TelegramFailure> = Effect.undefined
  ) {
    const fixture = yield* makeFixture()
    const { engine, telegram } = fixture
    yield* fixture.connect
    const seen = { ended: 0 }

    telegram.download = () =>
      Effect.gen(function* () {
        const parts = [new Uint8Array([1, 2]), new Uint8Array([3, 4])]

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            seen.ended += 1
          })
        )

        return {
          file,
          next: Effect.suspend(() => {
            const part = parts.shift()

            return part === undefined ? then : Effect.succeed(part)
          })
        }
      })

    const reply = yield* engine.download(photo)
    assert(TelegramDownloadReply.guards.File(reply))

    return { ...fixture, file: reply.file, reader: reply.body.getReader(), seen }
  })

  it.effect('ends with its engine, once, when nobody reads it', () =>
    Effect.gen(function* () {
      const lifetime = yield* Scope.make()
      const { seen, telegram } = yield* downloading().pipe(Scope.provide(lifetime))
      const { closed } = telegram

      yield* Scope.close(lifetime, Exit.void)
      expect(seen.ended).toBe(1)
      expect(telegram.closed).toBe(closed + 1)

      yield* TestClock.adjust('3 minutes')
      expect(seen.ended).toBe(1)
    })
  )

  it.effect('comes part by part, over a connection that stays open for it', () =>
    Effect.gen(function* () {
      const { file: named, reader, seen, telegram } = yield* downloading()
      expect(named).toEqual(file)

      yield* TestClock.adjust('1 minute')
      expect(yield* Effect.promise(() => reader.read())).toMatchObject({
        value: new Uint8Array([1, 2])
      })
      expect(telegram.closed).toBe(1)
      expect(seen.ended).toBe(0)

      expect(yield* Effect.promise(() => reader.read())).toMatchObject({
        value: new Uint8Array([3, 4])
      })
      expect(yield* Effect.promise(() => reader.read())).toMatchObject({ done: true })
      expect(seen.ended).toBe(1)

      // The sign-in's connection, then this one once idle.
      yield* TestClock.adjust('30 seconds')
      expect(telegram.closed).toBe(2)
    })
  )

  it.effect('ends with the reader who cancels it, or who went away', () =>
    Effect.gen(function* () {
      const cancelled = yield* downloading()
      yield* Effect.promise(() => cancelled.reader.cancel())
      expect(cancelled.seen.ended).toBe(1)

      const abandoned = yield* downloading()
      yield* TestClock.adjust('3 minutes')
      expect(abandoned.seen.ended).toBe(1)
      yield* TestClock.adjust('30 seconds')
      expect(abandoned.telegram.closed).toBe(2)
    })
  )

  it.effect('fails when a part does not come, and leaves the connection to other reads', () =>
    Effect.gen(function* () {
      const { engine, reader, seen, telegram } = yield* downloading(Effect.never)
      yield* Effect.promise(() => reader.read())
      yield* Effect.promise(() => reader.read())

      const last = yield* Effect.forkChild(Effect.exit(Effect.promise(() => reader.read())))
      yield* settle
      yield* TestClock.adjust('20 seconds')

      expect(Exit.isFailure(yield* Fiber.join(last))).toBe(true)
      expect(seen.ended).toBe(1)

      yield* engine.read(TelegramRead.cases.Chats.make({}))
      expect(telegram).toMatchObject({ opened: 2, closed: 1 })
    })
  )

  it.effect('gives nothing more once the owner signed out', () =>
    Effect.gen(function* () {
      const { engine, reader, seen } = yield* downloading()
      yield* Effect.promise(() => reader.read())
      yield* engine.manage(actions.Disconnect.make({}))

      const next = yield* Effect.exit(Effect.promise(() => reader.read()))
      expect(Exit.isFailure(next)).toBe(true)
      expect(seen.ended).toBe(1)
    })
  )

  it.effect('gives nothing more while the owner signs out', () =>
    Effect.gen(function* () {
      const { engine, reader, telegram } = yield* downloading()
      const closing = yield* Deferred.make<void>()
      // Telegram let go of the session; the object did not clear it yet.
      telegram.close = Deferred.await(closing)
      const leaving = yield* Effect.forkChild(engine.manage(actions.Disconnect.make({})))
      yield* settle

      const next = yield* Effect.exit(Effect.promise(() => reader.read()))
      expect(Exit.isFailure(next)).toBe(true)

      yield* Deferred.succeed(closing, undefined)
      expect(yield* Fiber.join(leaving)).toBe('done')
    })
  )

  it.effect('tells nothing of a file found as the owner signs out', () =>
    Effect.gen(function* () {
      const { connect, engine, telegram } = yield* makeFixture()
      yield* connect
      const found = yield* Deferred.make<void>()
      const closing = yield* Deferred.make<void>()

      telegram.download = () =>
        Deferred.await(found).pipe(Effect.as({ file, next: Effect.undefined }))

      telegram.close = Deferred.await(closing)

      const asking = yield* Effect.forkChild(engine.download({ ...photo, maxBytes: 3 }))
      yield* settle
      const leaving = yield* Effect.forkChild(engine.manage(actions.Disconnect.make({})))
      yield* settle
      yield* Deferred.succeed(found, undefined)
      yield* settle
      yield* Deferred.succeed(closing, undefined)

      expect(yield* Fiber.join(asking)).toEqual(
        TelegramDownloadReply.cases.Refused.make({ reason: 'signed_out' })
      )
      yield* Fiber.join(leaving)
    })
  )

  it.effect('says why there is none, and holds nothing', () =>
    Effect.gen(function* () {
      const { connect, engine, telegram } = yield* makeFixture()
      const refused = TelegramDownloadReply.cases.Refused

      expect(yield* engine.download(photo)).toEqual(refused.make({ reason: 'signed_out' }))
      yield* connect
      expect(yield* engine.download(photo)).toEqual(refused.make({ reason: 'no_file' }))

      const pause = new TelegramFailure({ reason: 'rate_limited', seconds: 30, cause: 'test' })
      telegram.download = () => Effect.succeed({ file, next: Effect.fail(pause) })
      expect(yield* engine.download(photo)).toEqual(
        refused.make({ reason: 'rate_limited', seconds: 30 })
      )

      let asked = false

      const part = Effect.sync(() => {
        asked = true

        return undefined
      })

      telegram.download = () => Effect.succeed({ file, next: part })
      expect(yield* engine.download({ ...photo, maxBytes: 3 })).toEqual(
        TelegramDownloadReply.cases.TooLarge.make({ bytes: 4 })
      )
      expect(asked).toBe(false)

      telegram.download = () => Effect.never
      const waiting = yield* Effect.forkChild(engine.download(photo))
      yield* settle
      yield* TestClock.adjust('20 seconds')
      expect(yield* Fiber.join(waiting)).toEqual(refused.make({ reason: 'timed_out' }))
      expect(telegram.closed).toBe(telegram.opened)
    })
  )
})

describe('sending as the owner', () => {
  const sent = TelegramSendReply.cases
  const made = { messageId: 9, sentAt: '2026-01-01T00:00:00Z' }

  const asks = {
    id: 5,
    chatId: 7,
    chat: 'Ana',
    senderId: 7,
    sender: 'Ana',
    outgoing: false,
    sentAt: made.sentAt,
    text: 'Dinner on Friday?'
  }

  const ana = { chatId: 7, chat: 'Ana', kind: 'person', username: 'ana', contact: true } as const

  const listed = (id: number, name: string) => ({ id, name, kind: 'person', unread: 0 }) as const

  /** A signed-in account in a chat with Ana, and what Telegram was asked to send. */
  const chatting = Effect.fnUntraced(function* (answer: TelegramConnection['send']) {
    const fixture = yield* makeFixture()
    const { engine, telegram } = fixture
    yield* fixture.connect
    const keys: Array<string> = []

    telegram.chat = chatId =>
      chatId === 7 ? Effect.succeed(ana) : Effect.fail(new UnknownChat({ cause: 'test' }))

    telegram.chats = Effect.succeed([listed(7, 'Ana')])
    telegram.chatsNow = Effect.suspend(() => telegram.chats)
    telegram.message = () => Effect.succeed(asks)

    telegram.send = asked =>
      Effect.suspend(() => {
        keys.push(asked.key)

        return answer(asked)
      })

    const found = yield* engine.address({ chatId: 7, replyToId: 5 })
    assert(TelegramAddressReply.guards.Found(found))
    const request: TelegramSend = { key: 'one', to: found.recipient, text: 'Yes!' }

    return { ...fixture, keys, request }
  })

  /** Answers each try in turn. */
  const inTurn = (...answers: ReadonlyArray<ReturnType<TelegramConnection['send']>>) => {
    const left = [...answers]

    return () => left.shift() ?? fail('failed')
  }

  it.effect('says who it goes to and what it answers, then sends it', () =>
    Effect.gen(function* () {
      const { engine, keys, request, telegram } = yield* chatting(() => Effect.succeed(made))

      expect(request.to).toMatchObject({
        accountId: 9,
        ...ana,
        replyTo: { messageId: 5, sender: 'Ana', text: 'Dinner on Friday?' }
      })
      expect(yield* engine.send(request)).toEqual(sent.Sent.make(made))
      expect(keys).toEqual(['one'])

      const refused = TelegramAddressReply.cases.Refused
      expect(yield* engine.address({ chatId: 8 })).toEqual(refused.make({ reason: 'unknown_chat' }))
      telegram.message = () => Effect.fail(new NoFile({ reason: 'unknown_message' }))
      expect(yield* engine.address({ chatId: 7, replyToId: 6 })).toEqual(
        refused.make({ reason: 'unknown_message' })
      )
    })
  )

  it.effect('sends nothing once the chat or the message is not what the owner saw', () =>
    Effect.gen(function* () {
      const { engine, keys, request, telegram } = yield* chatting(() => Effect.succeed(made))

      telegram.message = () => Effect.succeed({ ...asks, text: 'Dinner on Saturday?' })
      expect(yield* engine.send(request)).toEqual(sent.Changed.make({}))

      telegram.message = () => Effect.fail(new NoFile({ reason: 'unknown_message' }))
      expect(yield* engine.send(request)).toEqual(sent.Refused.make({ reason: 'unknown_message' }))

      telegram.message = () => Effect.succeed(asks)
      telegram.chat = () => Effect.succeed({ ...ana, chat: 'Bo' })
      expect(yield* engine.send(request)).toEqual(sent.Changed.make({}))

      // Another account, which knows the same Ana, signed in since.
      telegram.chat = () => Effect.succeed(ana)
      telegram.self = Effect.succeed({ id: 10, name: 'Eva at work' })
      expect(yield* engine.send(request)).toEqual(sent.Changed.make({}))
      expect(keys).toEqual([])
    })
  )

  it.effect('writes only to a chat the account has, a new one included', () =>
    Effect.gen(function* () {
      const { engine, telegram } = yield* chatting(() => Effect.succeed(made))
      const refused = TelegramAddressReply.cases.Refused.make({ reason: 'unknown_chat' })
      const bo = { chatId: 8, chat: 'Bo', kind: 'person', contact: false } as const

      // Telegram knows him: he wrote in a group.
      telegram.chatsNow = telegram.chats
      telegram.chat = () => Effect.succeed(bo)
      expect(yield* engine.address({ chatId: 8 })).toEqual(refused)

      // He wrote to the owner since the list was made.
      telegram.chatsNow = Effect.succeed([listed(7, 'Ana'), listed(8, 'Bo')])
      expect(yield* engine.address({ chatId: 8 })).toMatchObject({ recipient: bo })

      const saved = { chatId: 9, chat: 'Saved Messages', kind: 'saved' } as const
      telegram.chat = () => Effect.succeed(saved)
      expect(yield* engine.address({ chatId: 9 })).toMatchObject({ recipient: saved })
    })
  )

  it.effect('says when another chat reads the same, and what tells this one from it', () =>
    Effect.gen(function* () {
      const { engine, keys, request, telegram } = yield* chatting(() => Effect.succeed(made))
      telegram.chat = () => Effect.succeed({ ...ana, mark: 'Phone ending 1234' })

      // Alone, no part of her number leaves the object.
      const alone = yield* engine.address({ chatId: 7 })
      assert(TelegramAddressReply.guards.Found(alone))
      expect(alone.recipient).toEqual({ accountId: 9, ...ana })

      telegram.chats = Effect.succeed([listed(7, 'Ana'), listed(8, 'ana\u200b ')])
      expect(yield* engine.address({ chatId: 7 })).toMatchObject({
        recipient: { namesake: true, mark: 'Phone ending 1234' }
      })

      // The owner was not told so when they reviewed it.
      expect(yield* engine.send(request)).toEqual(sent.Changed.make({}))
      expect(keys).toEqual([])
    })
  )

  it.effect('looks at the chats as they are at the send, not at the kept list', () =>
    Effect.gen(function* () {
      const { engine, keys, request, telegram } = yield* chatting(() => Effect.succeed(made))

      telegram.chatsNow = Effect.succeed([listed(8, 'Bo')])
      expect(yield* engine.send(request)).toEqual(sent.Refused.make({ reason: 'unknown_chat' }))

      telegram.chatsNow = Effect.succeed([listed(7, 'Ana'), listed(8, 'Ana')])
      expect(yield* engine.send(request)).toEqual(sent.Changed.make({}))
      expect(keys).toEqual([])
    })
  )

  it.effect('quotes and fingerprints what it answers as it always did', () =>
    Effect.gen(function* () {
      const { engine, telegram } = yield* chatting(() => Effect.succeed(made))
      const photo = { kind: 'photo', bytes: 900 }
      const text = `${'x'.repeat(299)} ${'y'.repeat(50)}`

      telegram.message = () => Effect.succeed({ ...asks, text, attachment: photo, fileId: 'one' })

      const found = yield* engine.address({ chatId: 7, replyToId: 5 })
      assert(TelegramAddressReply.guards.Found(found))

      // A proposed reply keeps both until the owner answers it.
      expect(found.recipient.replyTo).toEqual({
        messageId: 5,
        sender: 'Ana',
        text:
          `[photo] ${'x'.repeat(292)}… (cut: the first 300 of 358 characters)` +
          ' Telegram has the rest.',
        fingerprint: '8496dcf4697e82ab1210525cf1080cf1cb535e66c3792401ac7cd4a871d5de40'
      })
    })
  )

  it.effect('tells a photo from another with the same words, or none', () =>
    Effect.gen(function* () {
      const { engine, telegram } = yield* chatting(() => Effect.succeed(made))
      const photo = { kind: 'photo', bytes: 900 }

      telegram.message = () =>
        Effect.succeed({ ...asks, text: '', attachment: photo, fileId: 'one' })

      const found = yield* engine.address({ chatId: 7, replyToId: 5 })
      assert(TelegramAddressReply.guards.Found(found))
      expect(found.recipient.replyTo?.text).toBe('[photo]')

      const reply: TelegramSend = { key: 'two', to: found.recipient, text: 'Nice' }
      telegram.message = () =>
        Effect.succeed({ ...asks, text: '', attachment: photo, fileId: 'another' })

      expect(yield* engine.send(reply)).toEqual(sent.Changed.make({}))
    })
  )

  it.effect('asks again with the same key when no answer came', () =>
    Effect.gen(function* () {
      const cut = yield* chatting(inTurn(fail('unreachable'), Effect.succeed(made)))
      expect(yield* cut.engine.send(cut.request)).toEqual(sent.Sent.make(made))
      expect(cut.keys).toEqual(['one', 'one'])

      const silent = yield* chatting(inTurn(Effect.never, Effect.succeed(made)))
      const waiting = yield* Effect.forkChild(silent.engine.send(silent.request))

      // The digest of what it answers takes real time, before Telegram is asked.
      while (silent.keys.length === 0) yield* Effect.yieldNow

      yield* TestClock.adjust('20 seconds')
      expect(yield* Fiber.join(waiting)).toEqual(sent.Sent.make(made))
    })
  )

  it.effect('never takes a later refusal for proof that nothing was sent', () =>
    Effect.gen(function* () {
      const twice = yield* chatting(inTurn(fail('unreachable'), fail('unreachable')))
      expect(yield* twice.engine.send(twice.request)).toEqual(sent.Unknown.make({}))
      expect(twice.keys).toHaveLength(2)

      const refused = yield* chatting(inTurn(fail('unreachable'), fail('failed')))
      expect(yield* refused.engine.send(refused.request)).toEqual(sent.Unknown.make({}))

      // What it answers went away between the tries.
      const changed = yield* chatting(() =>
        Effect.suspend(() => {
          changed.telegram.message = () => Effect.succeed({ ...asks, text: 'Never mind' })

          return fail('unreachable')
        })
      )

      expect(yield* changed.engine.send(changed.request)).toEqual(sent.Unknown.make({}))
      expect(changed.keys).toHaveLength(1)
    })
  )

  it.effect('looks for the message in the chat before it says that Telegram took none', () =>
    Effect.gen(function* () {
      // As Telegram gives the owner's own notes: theirs, but not as outgoing.
      const mine = { ...asks, id: 9, senderId: 9, outgoing: false, text: 'Yes!' }
      const there = () => Effect.succeed({ messages: [mine], more: false })
      const pause = new TelegramFailure({ reason: 'rate_limited', seconds: 30, cause: 'test' })

      // The first answer was lost under `mtcute`, and its repeat refused.
      const taken = yield* chatting(inTurn(fail('failed'), Effect.succeed(made)))
      taken.telegram.history = there
      expect(yield* taken.engine.send(taken.request)).toEqual(sent.Sent.make(made))
      expect(taken.keys).toEqual(['one', 'one'])

      // Never asked again within a pause.
      const paused = yield* chatting(() => Effect.fail(pause))
      paused.telegram.history = there
      expect(yield* paused.engine.send(paused.request)).toEqual(sent.Unknown.make({ seconds: 30 }))
      expect(paused.keys).toHaveLength(1)

      // Nor when the look takes the rest of the try's time.
      const slow = yield* chatting(() => Effect.fail(pause))
      slow.telegram.history = () => Effect.never
      const waiting = yield* Effect.forkChild(slow.engine.send(slow.request))

      while (slow.keys.length === 0) yield* Effect.yieldNow

      yield* TestClock.adjust('20 seconds')
      expect(yield* Fiber.join(waiting)).toEqual(sent.Unknown.make({ seconds: 30 }))
      expect(slow.keys).toHaveLength(1)

      // The chat cannot be looked at any more.
      const shut = yield* chatting(() => Effect.fail(new UnknownChat({ cause: 'test' })))
      shut.telegram.history = () => Effect.fail(new UnknownChat({ cause: 'test' }))
      expect(yield* shut.engine.send(shut.request)).toEqual(sent.Unknown.make({}))

      // Ana wrote the same words.
      const hers = yield* chatting(() => fail('failed'))
      hers.telegram.history = () =>
        Effect.succeed({ messages: [{ ...asks, text: 'Yes!' }], more: false })

      expect(yield* hers.engine.send(hers.request)).toEqual(
        sent.Refused.make({ reason: 'failed', looked: true })
      )
      expect(hers.keys).toHaveLength(1)
    })
  )

  it.effect('brings a file to Telegram once, before anything is sent, then names it', () =>
    Effect.gen(function* () {
      const file = {
        name: 'plan.pdf',
        mimeType: 'application/pdf',
        size: 2,
        photo: false,
        caption: '',
        body: new ReadableStream<Uint8Array>()
      }

      const named = { _: 'inputMediaEmpty' } as const
      const steps: Array<unknown> = []

      const cut = yield* chatting(inTurn(fail('unreachable'), Effect.succeed(made)))
      const { send } = cut.telegram

      cut.telegram.upload = asked =>
        Effect.sync(() => {
          steps.push(asked.name)

          return named
        })

      cut.telegram.send = asked =>
        Effect.suspend(() => {
          steps.push(asked.media)

          return send(asked)
        })

      expect(yield* cut.engine.send({ ...cut.request, file })).toEqual(sent.Sent.make(made))
      expect(steps).toEqual(['plan.pdf', named, named])

      // One that did not get there was not sent: the chat is not even looked at.
      const { closed } = cut.telegram
      cut.telegram.history = () => Effect.die('looked')
      cut.telegram.upload = () => fail('unreachable')
      expect(yield* cut.engine.send({ ...cut.request, file })).toEqual(
        sent.Refused.make({ reason: 'unreachable' })
      )

      cut.telegram.upload = () => Effect.never
      const slow = yield* Effect.forkChild(cut.engine.send({ ...cut.request, file }))
      yield* settle
      yield* TestClock.adjust('45 seconds')
      expect(yield* Fiber.join(slow)).toEqual(sent.Refused.make({ reason: 'upload_timed_out' }))

      // Another account is signed in by now: it gets nothing of the file.
      const body = new ReadableStream<Uint8Array>()
      cut.telegram.upload = () => Effect.die('uploaded')
      const elsewhere = { ...cut.request.to, accountId: 1 }

      expect(
        yield* cut.engine.send({ ...cut.request, to: elsewhere, file: { ...file, body } })
      ).toEqual(sent.Changed.make({}))
      expect((yield* Effect.promise(() => body.getReader().read())).done).toBe(true)
      expect(steps).toHaveLength(3)
      // Others still read over the connection.
      expect(cut.telegram.closed).toBe(closed)

      const broken = yield* chatting(() => Effect.fail(new NotAPhoto()))
      broken.telegram.upload = () => Effect.succeed(named)
      expect(yield* broken.engine.send({ ...broken.request, file })).toEqual(
        sent.Refused.make({ reason: 'not_a_photo' })
      )

      // Neither a text nor a file.
      expect(yield* broken.engine.send({ ...broken.request, text: '' })).toEqual(
        sent.Refused.make({ reason: 'failed' })
      )
    })
  )

  it.effect('takes neither an older message nor one without the file for the one it sent', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse('2026-01-01T12:00:00Z'))

      const mine = { ...asks, id: 9, senderId: 9, outgoing: true, text: 'Yes!' }
      const now = { ...mine, sentAt: '2026-01-01T12:00:00Z' }

      const file = {
        name: 'a.pdf',
        mimeType: '',
        size: 1,
        photo: false,
        caption: 'Yes!',
        body: new ReadableStream<Uint8Array>()
      }

      const refusedBeside = Effect.fnUntraced(function* (
        message: typeof mine & { readonly attachment?: { readonly kind: string } },
        withFile: boolean
      ) {
        const { engine, request, telegram } = yield* chatting(() => fail('failed'))
        telegram.history = () => Effect.succeed({ messages: [message], more: false })
        telegram.upload = () => Effect.succeed({ _: 'inputMediaEmpty' })

        return yield* engine.send(withFile ? { ...request, file } : request)
      })

      const failed = sent.Refused.make({ reason: 'failed', looked: true })

      expect(yield* refusedBeside(mine, false)).toEqual(failed)
      expect(yield* refusedBeside(now, false)).toEqual(sent.Unknown.make({}))
      expect(yield* refusedBeside(now, true)).toEqual(failed)
      expect(yield* refusedBeside({ ...now, attachment: { kind: 'file' } }, true)).toEqual(
        sent.Unknown.make({})
      )
    })
  )

  it.effect('says why Telegram took none, and asks only once', () =>
    Effect.gen(function* () {
      const long = yield* chatting(() => Effect.fail(new TooLong()))
      expect(yield* long.engine.send(long.request)).toEqual(
        sent.Refused.make({ reason: 'too_long' })
      )

      const paused = yield* chatting(() =>
        Effect.fail(new TelegramFailure({ reason: 'rate_limited', seconds: 9, cause: 'test' }))
      )

      expect(yield* paused.engine.send(paused.request)).toEqual(
        sent.Refused.make({ reason: 'rate_limited', seconds: 9, looked: true })
      )
      expect([...long.keys, ...paused.keys]).toHaveLength(2)

      yield* paused.engine.manage(actions.Disconnect.make({}))
      expect(yield* paused.engine.send(paused.request)).toEqual(
        sent.Refused.make({ reason: 'signed_out' })
      )
    })
  )
})

describe('changing the owner’s own messages', () => {
  const changes = TelegramChangeReply.cases
  const ana = { chatId: 7, chat: 'Ana', kind: 'person', contact: true } as const
  const at = '2026-01-01T00:00:00Z'

  const mine = {
    id: 5,
    chatId: 7,
    chat: 'Ana',
    senderId: 9,
    sender: 'Eva',
    outgoing: true,
    sentAt: at,
    text: 'See you Friday',
    version: 'one'
  }

  const named = { chatId: 7, messageId: 5, version: 'one', currentText: 'See you Friday' }

  const edit: TelegramChange = {
    ...named,
    to: TelegramChangeTo.cases.Edited.make({ text: 'See you Saturday' })
  }

  const deletion: TelegramChange = { ...named, to: TelegramChangeTo.cases.Deleted.make({}) }

  const gone = Effect.fail(new NoFile({ reason: 'unknown_message' }))

  /** A signed-in account whose message Telegram changes, then answers with `answer`. */
  const changing = Effect.fnUntraced(function* (
    answer: ReturnType<TelegramConnection['change']> = Effect.void,
    taken = true
  ) {
    const fixture = yield* makeFixture()
    const { telegram } = fixture
    yield* fixture.connect
    const asked: Array<TelegramChangeTo> = []

    telegram.chat = () => Effect.succeed(ana)
    telegram.chats = Effect.succeed([{ id: 7, name: 'Ana', kind: 'person', unread: 0 }])
    telegram.message = () => Effect.succeed(mine)

    telegram.change = ({ to }) =>
      Effect.suspend(() => {
        asked.push(to)

        if (taken) {
          telegram.message = () =>
            TelegramChangeTo.guards.Edited(to)
              ? Effect.succeed({ ...mine, text: to.text, version: 'two' })
              : gone
        }

        return answer
      })

    return { ...fixture, asked }
  })

  it.effect('shows the message as it is, then edits or deletes it', () =>
    Effect.gen(function* () {
      const { asked, engine, telegram } = yield* changing()

      const held = { ...edit, attachment: { kind: 'photo' } }

      telegram.message = () =>
        Effect.succeed({ ...mine, attachment: { kind: 'photo', bytes: 9 }, style: 'formatted' })

      expect(yield* engine.reviewChange(held)).toEqual(
        TelegramChangeReview.cases.Found.make({
          recipient: { accountId: 9, ...ana },
          sentAt: at,
          text: 'See you Friday',
          came: '[photo]',
          formatted: true
        })
      )
      expect(yield* engine.changeMessage(held)).toEqual(changes.Done.make({}))
      telegram.message = () => Effect.succeed(mine)
      expect(yield* engine.changeMessage(deletion)).toEqual(changes.Done.make({}))
      expect(asked).toEqual([edit.to, deletion.to])
    })
  )

  it.effect('touches no message but the one that was approved', () =>
    Effect.gen(function* () {
      const { asked, engine, telegram } = yield* changing()

      const { version: _, ...notMine } = mine

      const cases = [
        [{ ...mine, version: 'two' }, 'changed'],
        [{ ...mine, chatId: 8 }, 'changed'],
        // The owner may see the call's own words alone.
        [{ ...mine, text: 'See youFriday' }, 'misquoted'],
        [{ ...mine, attachment: { kind: 'photo' } }, 'misquoted'],
        [{ ...notMine, outgoing: false, senderId: 7 }, 'not_changeable']
      ] as const

      for (const [message, issue] of cases) {
        telegram.message = () => Effect.succeed(message)
        expect(yield* engine.changeMessage(deletion), issue).toEqual(
          changes.Stopped.make({ issue })
        )
        expect(yield* engine.reviewChange(deletion), issue).toMatchObject({ issue })
      }

      telegram.message = () => gone
      const refused = changes.Refused.make({ reason: 'unknown_message' })
      expect(yield* engine.changeMessage(deletion)).toEqual(refused)
      expect(yield* engine.reviewChange(deletion)).toEqual(refused)
      expect(asked).toEqual([])
    })
  )

  it.effect('edits only what has a text of its own', () =>
    Effect.gen(function* () {
      const { asked, engine, telegram } = yield* changing()

      const fixed = [
        { ...mine, forwardedFrom: 'Bo' },
        { ...mine, attachment: { kind: 'sticker' } }
      ]

      for (const message of fixed) {
        telegram.message = () => Effect.succeed(message)
        const { attachment } = { attachment: undefined, ...message }
        const about = attachment === undefined ? {} : { attachment }

        expect(yield* engine.changeMessage({ ...edit, ...about })).toEqual(
          changes.Stopped.make({ issue: 'not_editable' })
        )
        // Each can still be deleted.
        expect(yield* engine.reviewChange({ ...deletion, ...about })).not.toHaveProperty('issue')
      }

      telegram.message = () => Effect.succeed(mine)
      const same = { ...edit, to: TelegramChangeTo.cases.Edited.make({ text: 'See you Friday ' }) }
      expect(yield* engine.changeMessage(same)).toEqual(changes.Stopped.make({ issue: 'same' }))
      expect(asked).toEqual([])
    })
  )

  it.effect('looks at the message after any trouble', () =>
    Effect.gen(function* () {
      const pause = new TelegramFailure({ reason: 'rate_limited', seconds: 30, cause: 'test' })

      // Telegram took it, whatever it said after.
      for (const trouble of [fail('unreachable'), fail('failed'), Effect.fail(pause)]) {
        for (const request of [edit, deletion]) {
          const { asked, engine } = yield* changing(trouble)
          expect(yield* engine.changeMessage(request)).toEqual(changes.Done.make({}))
          expect(asked).toHaveLength(1)
        }
      }

      const refusals = [
        [fail('failed'), { reason: 'failed' }],
        [Effect.fail(pause), { reason: 'rate_limited', seconds: 30 }],
        [Effect.fail(new TooLong()), { reason: 'too_long' }],
        [Effect.fail(new TooOld()), { reason: 'too_old' }]
      ] as const

      for (const [trouble, refusal] of refusals) {
        const { asked, engine } = yield* changing(trouble, false)
        expect(yield* engine.changeMessage(edit)).toEqual(changes.Refused.make(refusal))
        expect(asked).toHaveLength(1)
      }
    })
  )

  it.effect('is sure of nothing once the message is a third one, or another account looks', () =>
    Effect.gen(function* () {
      const unknown = changes.Unknown.make({})
      const other = { ...mine, text: 'Call me', version: 'three' }
      const { version: _, ...withoutVersion } = other

      for (const [request, now] of [
        [edit, Effect.succeed(other)],
        [edit, gone],
        [deletion, Effect.succeed(other)],
        // Telegram kept other spaces than were asked for.
        [edit, Effect.succeed({ ...other, text: 'See youSaturday' })],
        // The asked text, but over another photo, with formatting left, or beside what is not read.
        [edit, Effect.succeed({ ...withoutVersion, text: 'See you Saturday' })],
        [edit, Effect.succeed({ ...other, text: 'See you Saturday', fileId: '2' })],
        [edit, Effect.succeed({ ...other, text: 'See you Saturday', style: 'formatted' as const })]
      ] as const) {
        const third = yield* changing(
          Effect.suspend(() => {
            third.telegram.message = () => now

            return fail('failed')
          }),
          false
        )

        expect(yield* third.engine.changeMessage(request)).toEqual(unknown)
      }

      // The new account has no such message, which says nothing of the old one's.
      const replaced = yield* changing(
        Effect.suspend(() => {
          replaced.telegram.self = Effect.succeed({ id: 10, name: 'Eva at work' })

          return fail('unreachable')
        })
      )

      expect(yield* replaced.engine.changeMessage(deletion)).toEqual(unknown)
    })
  )

  it.effect('makes one change at a time, so a second finds what the first left', () =>
    Effect.gen(function* () {
      const { asked, engine } = yield* changing(Effect.sleep('1 second'))

      const both = yield* Effect.forkChild(
        Effect.all([engine.changeMessage(edit), engine.changeMessage(deletion)], {
          concurrency: 'unbounded'
        })
      )

      while (asked.length === 0) yield* Effect.yieldNow

      yield* TestClock.adjust('2 seconds')
      expect(yield* Fiber.join(both)).toEqual([
        changes.Done.make({}),
        changes.Stopped.make({ issue: 'changed' })
      ])
      expect(asked).toEqual([edit.to])
    })
  )

  it.effect('does not make a change whose asker gave up while it waited', () =>
    Effect.gen(function* () {
      const { asked, engine, telegram } = yield* changing(Effect.never, false)

      const both = yield* Effect.forkChild(
        Effect.all([engine.changeMessage(edit), engine.changeMessage(deletion)], {
          concurrency: 'unbounded'
        })
      )

      while (asked.length === 0) yield* Effect.yieldNow

      // The first gets no answer, and none when it looks.
      telegram.message = () => Effect.never
      yield* TestClock.adjust('20 seconds')
      yield* TestClock.adjust('20 seconds')
      expect(yield* Fiber.join(both)).toEqual([
        changes.Unknown.make({}),
        changes.Refused.make({ reason: 'timed_out' })
      ])
      expect(asked).toEqual([edit.to])

      // The next one has its turn.
      telegram.message = () => Effect.succeed(mine)
      telegram.change = () => Effect.void
      expect(yield* engine.changeMessage(deletion)).toEqual(changes.Done.make({}))
    })
  )

  it.effect('does not know of a change without an answer, nor of one it cannot look at', () =>
    Effect.gen(function* () {
      // Telegram may yet get to it.
      const lost = yield* changing(fail('unreachable'), false)
      expect(yield* lost.engine.changeMessage(edit)).toEqual(changes.Unknown.make({}))

      const silent = yield* changing(Effect.never, false)
      const waiting = yield* Effect.forkChild(silent.engine.changeMessage(deletion))

      while (silent.asked.length === 0) yield* Effect.yieldNow

      yield* TestClock.adjust('20 seconds')
      expect(yield* Fiber.join(waiting)).toEqual(changes.Unknown.make({}))

      const paused = yield* changing(
        Effect.suspend(() => {
          // Telegram asks for it only when the message is looked at.
          paused.telegram.message = () =>
            Effect.fail(new TelegramFailure({ reason: 'rate_limited', seconds: 30, cause: 'test' }))

          return fail('failed')
        }),
        false
      )

      expect(yield* paused.engine.changeMessage(edit)).toEqual(
        changes.Unknown.make({ seconds: 30 })
      )
    })
  )
})
