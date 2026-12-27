import {
  BaseTelegramClient,
  type ICorePlatform,
  type ITelegramStorageProvider,
  type Message,
  MtPeerNotFoundError,
  networkMiddlewares,
  SearchFilters,
  TelegramClient,
  type tl,
  WebCryptoProvider
} from '@mtcute/web'
import { Effect, Predicate, Stream } from 'effect'
import {
  TelegramHistoryStart,
  type TelegramMessage,
  type TelegramSearchKind,
  type TelegramApp
} from '../index.ts'
import {
  NoFile,
  type OpenTelegram,
  type TelegramConnection,
  TelegramFailure
} from './connection.ts'
import { versionOf } from './digest.ts'
import { fileParts, tellLongPauses } from './download.ts'
import { changeOnce } from './change.ts'
import { chatFailure, failure, partFailure } from './failure.ts'
import { keeping } from './kept.ts'
import { sendOnce } from './send.ts'
import { uploadFile } from './upload.ts'
import { ownContent, wireAnswered, wireChat, wireFile, wireMessage, wireParty } from './wire.ts'

/**
 * How long a list of chats serves the next reads of it. Listing takes a request per 100 chats, and
 * an agent going through a few hundred page by page was told to pause for 25 seconds (2026-12-26).
 */
const listedMs = 60_000

/**
 * The longest pause Telegram asks for that is waited out here. A longer one is told, so the reader
 * decides: several in a row would outlast the time an answer has.
 */
const longestWaitMs = 3_000

const asked = <A>(ask: (signal: AbortSignal) => Promise<A>) =>
  Effect.tryPromise({ try: ask, catch: failure })

export type TelegramClientOptions = {
  /** `@mtcute/wasm`'s module, compiled: workerd compiles none while it runs. */
  readonly wasm: WebAssembly.Module
  /** Named in the owner's list of devices at Telegram, after `mtcute`'s own "mtcute on". */
  readonly deviceModel: string
  /** What Telegram is told the host runs on, `Cloudflare Workers` say. */
  readonly systemVersion: string
}

/**
 * `mtcute`'s own web platform asks `navigator.onLine`, which workerd lacks, and then never
 * connects. Its log lines stop here: their arguments can hold names and messages.
 */
const platformOf = (deviceModel: string): ICorePlatform => ({
  beforeExit: () => () => undefined,
  log: () => undefined,
  getDefaultLogLevel: () => 0,
  getDeviceModel: () => deviceModel,
  isOnline: () => true
})

const searchFilters = {
  photo: SearchFilters.Photo,
  video: SearchFilters.Video,
  file: SearchFilters.Document,
  voice: SearchFilters.Voice,
  audio: SearchFilters.Audio,
  link: SearchFilters.Url,
  location: SearchFilters.Location,
  contact: SearchFilters.Contact,
  poll: SearchFilters.Polls
} satisfies { readonly [Kind in TelegramSearchKind]: tl.TypeMessagesFilter }

type HistoryPage = NonNullable<Parameters<TelegramClient['getHistory']>[1]>

const historyPage = (start: TelegramHistoryStart, limit: number): HistoryPage =>
  TelegramHistoryStart.match(start, {
    // From a date, the page ends with what was sent at that second, or begins right after it.
    Newest: ({ before }): HistoryPage =>
      before === undefined ? { limit } : { limit, offset: { id: 0, date: before - 1 } },
    Before: ({ id }) => ({ limit, offset: { id, date: 0 } }),
    // Reversed, the offset is the first one wanted.
    After: ({ id }) => ({ limit, offset: { id: id + 1, date: 0 }, reverse: true }),
    Since: ({ at }) => ({ limit, offset: { id: 0, date: at - 1 }, reverse: true }),
    Around: ({ id }) => ({
      limit,
      offset: { id: id + 1, date: 0 },
      addOffset: -Math.floor(limit / 2)
    })
  })

/** Reads `mtcute`'s objects, which throw where Telegram left out what one of them names. */
const wired = <A>(wire: () => A) =>
  Effect.try({ try: wire, catch: cause => new TelegramFailure({ reason: 'failed', cause }) })

/** A message on the wire, with its version when it is the owner's own. */
const versioned =
  <A extends TelegramMessage>(wire: (message: Message) => A) =>
  (message: Message): Effect.Effect<A, TelegramFailure> =>
    wired(() => ({ sent: wire(message), content: ownContent(message) })).pipe(
      Effect.flatMap(({ content, sent }) =>
        content === undefined
          ? Effect.succeed(sent)
          : versionOf(content).pipe(Effect.map(version => ({ ...sent, version })))
      )
    )

/** How `mtcute` is set up. Apart, for its test: a client keeps its options to itself. */
export const clientOptions = (
  { deviceModel, systemVersion, wasm }: TelegramClientOptions,
  { apiHash, apiId }: TelegramApp,
  storage: ITelegramStorageProvider
): ConstructorParameters<typeof BaseTelegramClient>[0] => ({
  apiId,
  apiHash,
  storage,
  crypto: new WebCryptoProvider({ wasmInput: wasm }),
  platform: platformOf(deviceModel),
  // Reads only what is asked: no stream of the account's news.
  updates: false,
  network: {
    middlewares: [
      tellLongPauses,
      ...networkMiddlewares.basic({ floodWaiter: { maxWait: longestWaitMs } })
    ]
  },
  initConnectionOptions: { appVersion: '1', systemVersion }
})

export const mtcuteTelegram =
  (options: TelegramClientOptions): OpenTelegram =>
  (app, storage) =>
    Effect.try({
      try: () =>
        new TelegramClient({
          client: new BaseTelegramClient(clientOptions(options, app, storage)),
          disableUpdates: true
        }),
      catch: failure
    }).pipe(
      Effect.map((client): TelegramConnection => {
        // The iterator is made anew each time: one is spent once read.
        const listed = Stream.suspend(() =>
          Stream.fromAsyncIterable(client.iterDialogs({ archived: 'keep' }), failure)
        ).pipe(
          Stream.runCollect,
          Effect.flatMap(dialogs => wired(() => dialogs.map(wireChat)))
        )

        const { kept: chats, now: chatsNow } = keeping(listed, listedMs)

        const messageOf = Effect.fnUntraced(function* (chatId: number, messageId: number) {
          const [message] = yield* inChat(() => client.getMessages(chatId, messageId))

          return message === undefined || message === null
            ? yield* Effect.fail(new NoFile({ reason: 'unknown_message' }))
            : message
        })

        /**
         * Asks about a chat by its id. Telegram wants a key with it, which the storage keeps of
         * every chat it saw; one it did not see yet comes with the list of chats.
         */
        const inChat = <A>(ask: () => Promise<A>) => {
          const answer = Effect.tryPromise({ try: ask, catch: chatFailure })

          return answer.pipe(
            Effect.catchTag('UnknownChat', error =>
              error.cause instanceof MtPeerNotFoundError
                ? chats.pipe(Effect.andThen(answer))
                : Effect.fail(error)
            )
          )
        }

        return {
          signIn: steps =>
            asked(abortSignal => {
              let refused = false

              return client.signInQr({
                abortSignal,
                onUrlUpdated: url => Effect.runSync(steps.scan(url)),
                onQrScanned: () => Effect.runSync(steps.scanned),
                password: () => Effect.runPromise(steps.password(refused), { signal: abortSignal }),
                invalidPasswordCallback: () => {
                  refused = true
                }
              })
            }).pipe(Effect.map(user => ({ name: user.displayName }))),
          self: asked(() => client.getMe()).pipe(
            Effect.map(user => ({ id: user.id, name: user.displayName }))
          ),
          chats,
          chatsNow,
          search: ({ after, before, chatId, fromId, kind, limit, query }) => {
            // Telegram takes the first second in and leaves the last one out, as asked here (24 of
            // 24 on a real account, 2026-12-26). Milliseconds, where a history's offset is in
            // seconds; 0 is no bound.
            const wanted = {
              query,
              limit,
              minDate: after === undefined ? 0 : after * 1000,
              maxDate: before === undefined ? 0 : before * 1000,
              filter: kind === undefined ? SearchFilters.Empty : searchFilters[kind]
            }

            const page = (found: ReadonlyArray<Message> & { readonly total: number }) =>
              Effect.forEach(found, versioned(wireMessage)).pipe(
                Effect.map(messages => ({ messages, more: found.total > found.length }))
              )

            if (chatId === undefined) {
              return asked(() => client.searchGlobal(wanted)).pipe(Effect.flatMap(page))
            }

            return inChat(() =>
              client.searchMessages(
                fromId === undefined
                  ? { ...wanted, chatId }
                  : { ...wanted, chatId, fromUser: fromId }
              )
            ).pipe(Effect.flatMap(page))
          },
          history: ({ chatId, limit, start }) =>
            inChat(() => client.getHistory(chatId, historyPage(start, limit))).pipe(
              Effect.flatMap(found =>
                Effect.forEach(found, versioned(wireMessage)).pipe(
                  Effect.map(messages => ({
                    messages: [...messages].sort((left, right) => left.id - right.id),
                    more: found.length >= limit
                  }))
                )
              )
            ),
          download: ({ chatId, messageId }) =>
            Effect.gen(function* () {
              const message = yield* messageOf(chatId, messageId)
              const found = yield* wired(() => wireFile(message))

              if (found === undefined) return yield* Effect.fail(new NoFile({ reason: 'no_file' }))

              return {
                file: found.file,
                next: yield* fileParts(client, found.location, partFailure)
              }
            }),
          message: ({ chatId, messageId }) =>
            messageOf(chatId, messageId).pipe(Effect.flatMap(versioned(wireAnswered))),
          chat: chatId =>
            inChat(() => client.getPeer(chatId)).pipe(
              Effect.flatMap(peer => wired(() => wireParty(peer)))
            ),
          upload: file => uploadFile(client, file),
          send: ({ chatId, ...message }) =>
            inChat(() => client.resolvePeer(chatId)).pipe(
              Effect.flatMap(peer => sendOnce(client, { ...message, peer }))
            ),
          change: ({ chatId, ...asked }) =>
            inChat(() => client.resolvePeer(chatId)).pipe(
              Effect.flatMap(peer => changeOnce(client, { ...asked, peer }))
            ),
          logOut: asked(() => client.logOut()).pipe(Effect.asVoid),
          close: Effect.ignore(asked(() => client.destroy()))
        }
      }),
      Effect.tapError(error =>
        Effect.logWarning('telegram: client did not open', {
          cause: Predicate.isError(error.cause) ? error.cause.name : 'unknown'
        })
      )
    )
