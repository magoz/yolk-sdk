import {
  type Cause,
  Clock,
  Data,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Option,
  Predicate,
  RcRef,
  Schema,
  Scope,
  Semaphore
} from 'effect'
import {
  TelegramAccountAction,
  type TelegramAccountReply,
  telegramAnswerSeconds,
  telegramUploadSeconds,
  TelegramAccountState,
  type TelegramApp,
  sameTelegramRecipient,
  type TelegramRecipient,
  TelegramAddress,
  TelegramAddressReply,
  TelegramChange,
  type TelegramChangeIssue,
  TelegramChangeReply,
  TelegramChangeReview,
  TelegramChangeTo,
  TelegramDownload,
  TelegramDownloadReply,
  TelegramHistoryStart,
  telegramPageMax,
  type TelegramMessage,
  TelegramRead,
  TelegramReadReply,
  TelegramSend,
  type TelegramSendFile,
  TelegramSendReply
} from '../index.ts'
import { partsBody, cancelBody } from './stream-internal.ts'
import {
  type AnsweredMessage,
  type NoFile,
  type OpenTelegram,
  type TelegramConnection,
  TelegramFailure,
  UnknownChat
} from './connection.ts'
import { fingerprintOf } from './digest.ts'
import type {
  TelegramAccountStorage,
  StoredTelegramAccount,
  StoredTelegramSession
} from './account-storage.ts'

/** How long the owner has to scan the code and send a password. */
const signInMs = 600_000

/** When the alarm looks again, while a sign-in still cleans up after itself. */
const alarmRetryMs = 60_000

const clockSlackMs = 60_000

const answerTime = `${telegramAnswerSeconds} seconds` as const

const uploadTime = `${telegramUploadSeconds} seconds` as const

/** How long the connection stays open for a next read: an agent asks several times in a row. */
const idleTime = '30 seconds'

/**
 * How long a download may hold its connection, for a reader that went away without a word.
 */
const fileTime = '3 minutes'

/**
 * How much of the message it answers a reply is reviewed with. Chosen: enough to know it by, and
 * little of a phone's screen and of the call that holds it.
 */
const shownReplyCharacters = 300

/** How long a login nobody will use may take to end at Telegram. */
const leaveTime = '5 seconds'

/** What the engine asks of where it runs, and how it connects. */
export type EngineHost = {
  readonly storage: TelegramAccountStorage
  /**
   * One alarm, which calls the engine's `alarm` at `at`, after a restart too: it clears what an
   * unfinished sign-in left behind. A later one replaces it.
   */
  readonly setAlarm: (at: number) => Effect.Effect<void>
  readonly deleteAlarm: Effect.Effect<void>
  readonly open: OpenTelegram
}

/** The host's storage refused, or what it holds was sealed under another key. */
class StorageFailed extends Data.TaggedError('StorageFailed')<{ readonly cause: unknown }> {}

/** No account to read: none signed in, or its session ended. */
class SignedOut extends Data.TaggedError('SignedOut')<Record<never, never>> {}

const stored = <A>(run: () => A) =>
  Effect.try({ try: run, catch: cause => new StorageFailed({ cause }) })

type SignInState = Extract<
  TelegramAccountState,
  { readonly _tag: 'Scan' | 'Confirming' | 'Password' }
>

/** The one sign-in under way, in memory only: a restarted host starts over. */
type SignIn = {
  readonly id: string
  /** Undefined until Telegram gave its first code. */
  state: SignInState | undefined
  /** Where Telegram waits for the owner's password. */
  password: Deferred.Deferred<string> | undefined
  /** The account is stored: from here on only the connection is left to close. */
  saved: boolean
  fiber: Fiber.Fiber<void> | undefined
}

/** A file that did not get to Telegram, and so was not sent: what its sender is told. */
class NotBrought extends Data.TaggedError('NotBrought')<{ readonly reply: TelegramSendReply }> {}

/** What a sent message looks like in its chat. */
type Wanted = { readonly since: number; readonly text: string; readonly withFile: boolean }

/** The same to a reader, but for letters that only look alike. */
const sameName = (left: string, right: string) => folded(left) === folded(right)

const folded = (name: string) =>
  name
    .normalize('NFKC')
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .trim()
    .toLowerCase()

const isPause = <E extends { readonly _tag: string }>(error: E): error is E & TelegramFailure =>
  error instanceof TelegramFailure && error.reason === 'rate_limited'

/** What was sent cannot be a message, however often it is tried. */
const isUnfit = <E extends { readonly _tag: string }>(error: E) =>
  Predicate.isTagged(error, 'TooLong') || Predicate.isTagged(error, 'NotAPhoto')

/** A text without its spaces and line ends, which Telegram may change: it trims the ends. */
const letters = (text: string) => text.replace(/\s/gu, '')

/** A text with one space for each run of them, line ends too. */
const spaced = (text: string) => text.replace(/\s+/gu, ' ').trim()

/** The start of what a reply answers, and where the rest is. Open reviews keep these very words. */
const quoted = (text: string) => {
  if (text.length <= shownReplyCharacters) return text

  // Never inside a surrogate pair.
  const splits =
    /[\ud800-\udbff]/u.test(text.charAt(shownReplyCharacters - 1)) &&
    /[\udc00-\udfff]/u.test(text.charAt(shownReplyCharacters))

  const end = splits ? shownReplyCharacters - 1 : shownReplyCharacters

  return (
    `${text.slice(0, end)}… (cut: the first ${end} of ${text.length} characters)` +
    ' Telegram has the rest.'
  )
}

/** What came with a message, in words. */
const cameWith = ({ attachment }: TelegramMessage) => {
  if (attachment === undefined) return undefined

  const kind = attachment.kind.replaceAll('_', ' ')

  return attachment.name === undefined ? `[${kind}]` : `[${kind}: ${attachment.name}]`
}

/** A message as a reply is reviewed with it: what came with it, then its text. */
const shownText = (message: TelegramMessage) =>
  [cameWith(message), message.text].filter(part => part !== undefined && part !== '').join(' ')

/** What a text can stand under. */
const captioned: ReadonlySet<string> = new Set(['photo', 'video', 'gif', 'audio', 'voice', 'file'])

const isEditable = ({ attachment, forwardedFrom }: AnsweredMessage) =>
  forwardedFrom === undefined && (attachment === undefined || captioned.has(attachment.kind))

/** Why `change` cannot be made of `message`; undefined when it can. */
const issueOf = (
  message: AnsweredMessage,
  { attachment, chatId, currentText, to, version }: TelegramChange
): TelegramChangeIssue | undefined => {
  if (message.version === undefined) return 'not_changeable'

  // Outside channels Telegram knows a message by its id alone, whatever chat was named.
  if (message.version !== version || message.chatId !== chatId) return 'changed'

  // What the owner reads when the message cannot be shown. An agent may copy other spaces.
  if (
    spaced(message.text) !== spaced(currentText) ||
    message.attachment?.kind !== attachment?.kind ||
    message.attachment?.name !== attachment?.name
  ) {
    return 'misquoted'
  }

  if (TelegramChangeTo.guards.Deleted(to)) return undefined

  if (!isEditable(message)) return 'not_editable'

  return message.text.trim() === to.text.trim() ? 'same' : undefined
}

const answeredFingerprint = ({ attachment, fileId, text }: AnsweredMessage) =>
  fingerprintOf(JSON.stringify([text, attachment ?? null, fileId ?? null]))

const states = TelegramAccountState.cases

const replies = TelegramReadReply.cases

type Refused = typeof replies.Refused.Type

/** A message a change was approved of, as last seen before it was made. */
type Approved = { readonly accountId: number; readonly message: AnsweredMessage }

/** The signed-in account's connection, and the session it was opened for. */
type Shared = { readonly telegram: TelegramConnection; readonly session: StoredTelegramSession }

/** Telegram may let the scanner in before it says so, but never without a password it asked for. */
const maybeLetIn = (state: SignInState | undefined) =>
  state !== undefined && !TelegramAccountState.guards.Password(state)

/**
 * One person's Telegram account: its sign-in, whether it still holds, its reads, its sends and
 * changes, and its end. Telegram may end a session used from two places, so a host runs one engine
 * for an account. It connects on demand and closes soon after, since an open connection can keep a
 * host awake. The connection lives in the scope the engine is made in.
 *
 * Reads run beside changes, and an answer may come after the session it was asked with ended. So
 * each connection carries its session, which stores nothing more once cleared
 * (`StoredTelegramSession`), and what an answer changes is checked against that session first.
 */
export const engineOver = Effect.fnUntraced(function* (host: EngineHost) {
  /** A sign-in ends with it too: it must not write beside the engine that comes after. */
  const lifetime = yield* Effect.scope

  let signIn: SignIn | undefined
  let failed = false
  /** The account is being forgotten: nothing may open its session again. */
  let leaving = false
  /** The connection `shared` holds, or held until its last user lets go. */
  let latest: Shared | undefined

  // One change at a time. An overlapping one is refused, not queued: the state it was made for has
  // gone by then.
  const exclusive = Semaphore.makeUnsafe(1).withPermitsIfAvailable(1)

  const account = stored(() => host.storage.account())

  /** A sign-in's own connection: nobody's until it ends. */
  const signInConnection = <A, E>(
    app: TelegramApp,
    use: (telegram: TelegramConnection) => Effect.Effect<A, E>
  ) =>
    Effect.acquireUseRelease(
      Effect.suspend(() => host.open(app, host.storage.openSession().provider)),
      use,
      telegram => telegram.close
    )

  const signedIn = account.pipe(
    Effect.flatMap(saved =>
      Option.isSome(saved) && !saved.value.expired && !leaving
        ? Effect.succeed(saved.value)
        : Effect.fail(new SignedOut())
    )
  )

  /** The signed-in account's one connection, shared by whatever asks at once. */
  const shared = yield* RcRef.make({
    idleTimeToLive: idleTime,
    acquire: Effect.gen(function* () {
      const { app } = yield* signedIn
      const session = host.storage.openSession()
      const telegram = yield* host.open(app, session.provider)
      // Closed by whoever finds it broken, then by its last user: once.
      const close = yield* Effect.cached(telegram.close)

      /** Nothing is written as an account the owner signed out of meanwhile. */
      const whileSignedIn = <A, E>(write: Effect.Effect<A, E>) =>
        Effect.suspend((): Effect.Effect<A, E | TelegramFailure> =>
          session.current()
            ? write
            : Effect.fail(new TelegramFailure({ reason: 'session_ended', cause: 'signed out' }))
        )

      const opened: Shared = {
        telegram: {
          ...telegram,
          upload: file => whileSignedIn(telegram.upload(file)),
          send: asked => whileSignedIn(telegram.send(asked)),
          change: asked => whileSignedIn(telegram.change(asked)),
          close
        },
        session
      }

      yield* Effect.addFinalizer(() =>
        Effect.suspend(() => {
          // With it go the chats it kept.
          if (latest === opened) latest = undefined

          return close
        })
      )

      latest = opened

      return opened
    })
  })

  /** Closes a connection under everyone who still uses it. A newer one stays. */
  const drop = (opened: Shared) =>
    Effect.suspend(() => (latest === opened ? RcRef.invalidate(shared) : Effect.void)).pipe(
      Effect.andThen(opened.telegram.close)
    )

  /** The shared connection for a scope, unless its session ended while nobody used it. */
  const connection = RcRef.get(shared).pipe(
    Effect.filterOrElse(
      opened => opened.session.current(),
      opened => drop(opened).pipe(Effect.andThen(Effect.fail(new SignedOut())))
    )
  )

  const connected = <A, E>(use: (opened: Shared) => Effect.Effect<A, E>) =>
    Effect.scoped(Effect.flatMap(connection, use))

  /**
   * Closes the connection in use too, when the session it shares with an older one is over. Before
   * anything waits: a new sign-in's read must not be handed it.
   */
  const dropEnded = Effect.suspend(() =>
    latest === undefined || latest.session.current() ? Effect.void : drop(latest)
  )

  /** Telegram ended this session: its app stays, to sign in again. Not for a newer session. */
  const expire = (opened: Shared) =>
    stored(() => {
      const saved = opened.session.current() ? host.storage.account() : Option.none()

      if (Option.isNone(saved)) return

      host.storage.saveAccount({ ...saved.value, expired: true })
      host.storage.clearSession()
    }).pipe(Effect.ensuring(dropEnded.pipe(Effect.andThen(drop(opened)))))

  /** Acts on what a failure says of the connection it came over. */
  const heed =
    (opened: Shared) =>
    <E extends { readonly _tag: string }>(error: E) => {
      if (!Schema.is(TelegramFailure)(error)) return Effect.void

      if (error.reason === 'session_ended') return expire(opened)

      return error.reason === 'unreachable' ? drop(opened) : Effect.void
    }

  /** Waits for an answer, in time; a connection that gave none is of no more use. */
  const inTime =
    (opened: Shared) =>
    <A, E extends { readonly _tag: string }, R>(answer: Effect.Effect<A, E, R>) =>
      answer.pipe(
        Effect.timeout(answerTime),
        Effect.tapError(error =>
          Predicate.isTagged(error, 'TimeoutError') ? drop(opened) : heed(opened)(error)
        )
      )

  /** Asks over the shared connection. */
  const asked = <A, E extends { readonly _tag: string }>(
    use: (telegram: TelegramConnection) => Effect.Effect<A, E | TelegramFailure>
  ) =>
    connected(opened =>
      use(opened.telegram).pipe(
        inTime(opened),
        Effect.map(answer => ({ answer, session: opened.session }))
      )
    )

  const state: Effect.Effect<TelegramAccountState> = Effect.suspend(() => {
    if (signIn?.state !== undefined) return Effect.succeed(signIn.state)

    return account.pipe(
      Effect.map(
        Option.match({
          onNone: (): TelegramAccountState => states.Disconnected.make({ failed }),
          onSome: ({ expired, name }) =>
            expired ? states.Expired.make({ name }) : states.Connected.make({ name })
        })
      ),
      Effect.catchTag('StorageFailed', () =>
        Effect.logError('telegram: unreadable account').pipe(Effect.as(states.Unreadable.make({})))
      )
    )
  })

  /** Runs a sign-in to its end; `first` hears of its first code, or why there was none. */
  const signingIn = (
    current: SignIn,
    app: TelegramApp,
    first: Deferred.Deferred<TelegramAccountReply>
  ) => {
    const { id } = current

    const show = (next: SignInState) =>
      Effect.sync(() => {
        current.state = next
      })

    const ended = (reason: TelegramFailure['reason'] | 'timed_out') =>
      Effect.logWarning('telegram: sign-in ended', { reason }).pipe(
        Effect.andThen(Deferred.succeed(first, reason)),
        Effect.asVoid
      )

    return signInConnection(app, telegram =>
      telegram
        .signIn({
          scan: url =>
            show(states.Scan.make({ id, url })).pipe(
              Effect.andThen(Deferred.succeed(first, 'done')),
              Effect.asVoid
            ),
          scanned: show(states.Confirming.make({ id })),
          password: refused =>
            Effect.gen(function* () {
              const password = yield* Deferred.make<string>()
              current.password = password
              yield* show(states.Password.make({ id, refused }))

              return yield* Deferred.await(password)
            })
        })
        .pipe(
          Effect.flatMap(({ name }) =>
            stored(() => {
              host.storage.saveAccount({ app, name, expired: false })
              current.saved = true
            })
          ),
          // Telegram may have let it in just as it ended here: then no device stays behind there.
          Effect.onExit(exit =>
            Exit.isFailure(exit) && !current.saved && maybeLetIn(current.state)
              ? Effect.interruptible(telegram.logOut).pipe(Effect.timeout(leaveTime), Effect.ignore)
              : Effect.void
          )
        )
    ).pipe(
      Effect.timeout(signInMs),
      Effect.onExit(exit =>
        Effect.gen(function* () {
          // Ended while it closed, it had already succeeded.
          const unfinished = Exit.isFailure(exit) && !current.saved

          // A half-made session is of no use; the account, if one expired, stays.
          if (unfinished) yield* Effect.ignore(stored(() => host.storage.clearSession()))
          yield* host.deleteAlarm
          // Ended by Telegram or by time, not by the owner's Cancel.
          failed = unfinished && !Exit.hasInterrupts(exit) && current.state !== undefined
          // Last: until here a new sign-in is refused, so none meets this one's cleanup.
          signIn = undefined
        })
      ),
      Effect.catchTags({
        TelegramFailure: ({ reason }) => ended(reason),
        StorageFailed: () => ended('failed'),
        TimeoutError: () => (current.saved ? Effect.void : ended('timed_out'))
      })
    )
  }

  /** Waits for its cleanup too. */
  const stop = (current: SignIn) =>
    current.fiber === undefined ? Effect.void : Fiber.interrupt(current.fiber)

  const start = (entered: TelegramApp | null) =>
    Effect.gen(function* () {
      const saved = yield* account

      if (signIn !== undefined || (Option.isSome(saved) && !saved.value.expired)) return 'stale'

      const app =
        entered ??
        Option.getOrUndefined(Option.map(saved, (value: StoredTelegramAccount) => value.app))

      if (app === undefined) return 'stale'

      yield* stored(() => host.storage.clearSession())

      const first = yield* Deferred.make<TelegramAccountReply>()

      const current: SignIn = {
        id: crypto.randomUUID(),
        state: undefined,
        password: undefined,
        saved: false,
        fiber: undefined
      }

      // For what a restarted host leaves behind: a sign-in ends itself in time.
      yield* host.setAlarm(Date.now() + signInMs)
      signIn = current
      failed = false
      current.fiber = yield* Effect.forkIn(signingIn(current, app, first), lifetime)

      return yield* Deferred.await(first).pipe(
        Effect.timeoutOrElse({
          duration: answerTime,
          orElse: () => stop(current).pipe(Effect.as('timed_out' as const))
        })
      )
    })

  const sendPassword = (id: string, password: string) =>
    Effect.suspend(() => {
      const waiting = signIn?.id === id ? signIn.password : undefined

      if (signIn === undefined || waiting === undefined) return Effect.succeed('stale' as const)

      signIn.password = undefined
      signIn.state = states.Confirming.make({ id })

      return Deferred.succeed(waiting, password).pipe(Effect.as('done' as const))
    })

  const check = asked(telegram => telegram.self).pipe(
    Effect.flatMap(({ answer: { name }, session }) =>
      stored((): TelegramAccountReply => {
        const saved = session.current() ? host.storage.account() : Option.none()

        // A read found the session ended while this one was answered.
        if (Option.isNone(saved)) return 'session_ended'

        host.storage.saveAccount({ ...saved.value, name })

        return 'done'
      })
    ),
    Effect.catchTags({
      SignedOut: () => Effect.succeed('stale' as const),
      TimeoutError: () => Effect.succeed('timed_out' as const),
      TelegramFailure: ({ reason }) => Effect.succeed(reason)
    })
  )

  const leave = connected(opened => {
    leaving = true

    // Closed here, not when the last read lets go of it.
    return opened.telegram.logOut.pipe(Effect.timeout(answerTime), Effect.ensuring(drop(opened)))
  }).pipe(
    Effect.as(true),
    Effect.catchTags({
      SignedOut: () => Effect.succeed(false),
      TelegramFailure: ({ reason }) => Effect.succeed(reason === 'session_ended'),
      TimeoutError: () => Effect.succeed(false)
    })
  )

  const disconnect = Effect.gen(function* () {
    if (signIn !== undefined) return 'stale'

    // Unreadable or not, the owner may always clear it.
    const saved = yield* Effect.orElseSucceed(account, () => Option.none<StoredTelegramAccount>())
    const ended = Option.isSome(saved) && (saved.value.expired || (yield* leave))

    yield* stored(() => host.storage.clear())
    failed = false

    return ended ? 'done' : 'done_here_only'
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        leaving = false
      })
    )
  )

  const change = (action: TelegramAccountAction) =>
    TelegramAccountAction.match(action, {
      Start: ({ app }): Effect.Effect<TelegramAccountReply, StorageFailed> => start(app),
      SendPassword: ({ id, password }) => sendPassword(id, password),
      Cancel: ({ id }) => {
        const current = signIn

        return current?.id === id
          ? stop(current).pipe(
              // Too late: it is signed in.
              Effect.map(() => (current.saved ? 'stale' : 'done'))
            )
          : Effect.succeed('stale' as const)
      },
      Check: () => check,
      Disconnect: () => disconnect
    }).pipe(
      Effect.catchTag('StorageFailed', () =>
        Effect.logError('telegram: storage failed', { action: action._tag }).pipe(
          Effect.as('failed' as const)
        )
      )
    )

  const manage = (action: TelegramAccountAction): Effect.Effect<TelegramAccountReply> =>
    Schema.is(TelegramAccountAction)(action)
      ? exclusive(Effect.suspend(() => change(action))).pipe(
          Effect.map(Option.getOrElse(() => 'stale' as const))
        )
      : Effect.succeed('failed')

  const answered = (request: TelegramRead) =>
    asked(telegram =>
      TelegramRead.match(request, {
        Chats: () => telegram.chats.pipe(Effect.map(chats => replies.Chats.make({ chats }))),
        Search: wanted =>
          telegram.search(wanted).pipe(Effect.map(page => replies.Messages.make(page))),
        History: wanted =>
          telegram.history(wanted).pipe(Effect.map(page => replies.Messages.make(page)))
      })
    ).pipe(
      Effect.flatMap(({ answer, session }) =>
        // The owner signed out while Telegram answered.
        session.current() ? Effect.succeed(answer) : Effect.fail(new SignedOut())
      )
    )

  const refused = (reason: Refused['reason'], seconds?: number) =>
    Effect.logWarning('telegram: refused', { reason }).pipe(
      Effect.as(replies.Refused.make(seconds === undefined ? { reason } : { reason, seconds }))
    )

  /** The answer, or why there is none. */
  const orRefused = <A>(
    answer: Effect.Effect<
      A,
      SignedOut | UnknownChat | NoFile | StorageFailed | Cause.TimeoutError | TelegramFailure
    >
  ): Effect.Effect<A | Refused> =>
    Effect.suspend(() => (leaving ? Effect.fail(new SignedOut()) : answer)).pipe(
      Effect.catchTags({
        SignedOut: () => refused('signed_out'),
        UnknownChat: () => refused('unknown_chat'),
        NoFile: ({ reason }) => refused(reason),
        StorageFailed: () => refused('failed'),
        TimeoutError: () => refused('timed_out'),
        TelegramFailure: ({ reason, seconds }) => {
          switch (reason) {
            case 'session_ended':
              return refused('signed_out')
            case 'rate_limited':
              return refused(reason, seconds)
            case 'unreachable':
              // Closed under it: the owner signed out meanwhile.
              return refused(leaving ? 'signed_out' : reason)
            case 'invalid_app':
            case 'failed':
              return refused('failed')
          }
        }
      })
    )

  /** Several run at once, over the one connection. */
  const read = (request: TelegramRead): Effect.Effect<TelegramReadReply> =>
    Schema.is(TelegramRead)(request) ? orRefused(answered(request)) : refused('failed')

  /** Opens a file; its body holds the connection until it ends, fails or is cancelled. */
  const opening = Effect.fnUntraced(function* (request: TelegramDownload) {
    const context = yield* Effect.context()
    // The engine's end ends a file nobody reads any more.
    const scope = yield* Scope.fork(lifetime)
    const close = Scope.close(scope, Exit.void)

    return yield* Effect.gen(function* () {
      const opened = yield* connection
      const { file, next } = yield* opened.telegram.download(request).pipe(inTime(opened))

      const signedOut = () => leaving || !opened.session.current()

      if (signedOut()) return yield* Effect.fail(new SignedOut())

      if (file.bytes > request.maxBytes) {
        yield* close

        return TelegramDownloadReply.cases.TooLarge.make({ bytes: file.bytes })
      }

      const asked = next.pipe(Effect.timeout(answerTime), Effect.tapError(heed(opened)))

      // Before the answer, which can still say why there is none: a pause, say.
      let first = Option.some(yield* asked)

      const part = Effect.suspend(() => {
        const taken = first
        first = Option.none()

        return Option.isSome(taken) ? Effect.succeed(taken.value) : asked
      }).pipe(
        // The owner may sign out at any part.
        Effect.filterOrFail(
          () => !signedOut(),
          () => new SignedOut()
        ),
        Effect.tapError(error =>
          Effect.logWarning('telegram: download ended early', {
            reason: Schema.is(TelegramFailure)(error) ? error.reason : error._tag
          })
        )
      )

      if (signedOut()) return yield* Effect.fail(new SignedOut())

      const late = yield* Effect.sleep(fileTime).pipe(
        Effect.andThen(Effect.uninterruptible(close)),
        Effect.forkIn(lifetime)
      )

      // Not waited for: it may be the one closing.
      yield* Effect.addFinalizer(() => Effect.sync(() => late.interruptUnsafe()))

      return TelegramDownloadReply.cases.File.make({ file, body: partsBody(part, close, context) })
    }).pipe(
      Scope.provide(scope),
      Effect.onError(() => close)
    )
  })

  const download = (request: TelegramDownload): Effect.Effect<TelegramDownloadReply> =>
    Schema.is(TelegramDownload)(request) ? orRefused(opening(request)) : refused('failed')

  /** The kept list, unless the chat began since. */
  const chatsWith = (telegram: TelegramConnection, chatId: number) =>
    telegram.chats.pipe(
      Effect.filterOrElse(
        chats => chats.some(({ id }) => id === chatId),
        () => telegram.chatsNow
      )
    )

  /** Who `chatId` is now, and whether it is among `listed`. */
  const partyOf = Effect.fnUntraced(function* (
    telegram: TelegramConnection,
    chatId: number,
    listed: TelegramConnection['chats']
  ) {
    const [self, { mark, ...party }, chats] = yield* Effect.all(
      [telegram.self, telegram.chat(chatId), listed],
      { concurrency: 'unbounded' }
    )

    let to: TelegramRecipient = { accountId: self.id, ...party }

    if (chats.some(({ id, name }) => id !== chatId && sameName(name, party.chat))) {
      to = mark === undefined ? { ...to, namesake: true } : { ...to, namesake: true, mark }
    }

    return { to, isListed: chats.some(({ id }) => id === chatId) }
  })

  /** Whom a message to `chatId` goes to, and what `replyToId` says now, looked at last. */
  const recipientOf = Effect.fnUntraced(function* (
    telegram: TelegramConnection,
    { chatId, replyToId }: TelegramAddress,
    listed: TelegramConnection['chats']
  ) {
    const { isListed, to } = yield* partyOf(telegram, chatId, listed)

    // Telegram would begin a chat with anyone an agent saw write in a group. The owner's own
    // notes are there before anything is in them.
    if (to.kind !== 'saved' && !isListed) {
      return yield* Effect.fail(new UnknownChat({ cause: 'not a chat of the account' }))
    }

    if (replyToId === undefined) return to

    const message = yield* telegram.message({ chatId, messageId: replyToId })

    return {
      ...to,
      replyTo: {
        messageId: replyToId,
        sender: message.sender,
        text: quoted(shownText(message)),
        fingerprint: yield* answeredFingerprint(message)
      }
    }
  })

  const address = (request: TelegramAddress): Effect.Effect<TelegramAddressReply> =>
    Schema.is(TelegramAddress)(request)
      ? orRefused(
          asked(telegram =>
            recipientOf(telegram, request, chatsWith(telegram, request.chatId))
          ).pipe(
            Effect.filterOrFail(
              ({ session }) => session.current(),
              () => new SignedOut()
            ),
            Effect.map(({ answer }) => TelegramAddressReply.cases.Found.make({ recipient: answer }))
          )
        )
      : refused('failed')

  const sent = TelegramSendReply.cases

  /**
   * Whether Telegram may have taken a message its answer says it did not. `mtcute`'s connection
   * repeats a request whose answer was lost, and tells only what the repeat was refused: so the
   * chat is looked at, from `since` on. Another file with the same text is taken for it too: that
   * only says less than is known.
   */
  const mayBeThere = (
    telegram: TelegramConnection,
    { accountId, chatId }: TelegramRecipient,
    { since, text, withFile }: Wanted,
    error: Effect.Error<ReturnType<TelegramConnection['send']>>
  ) => {
    // The text was as long, the photo as broken, for the first one.
    if (isUnfit(error)) return Effect.succeed(false)

    if (Predicate.isTagged(error, 'TelegramFailure') && error.reason === 'unreachable') {
      return Effect.succeed(true)
    }

    const newest = TelegramRead.cases.History.make({
      chatId,
      start: TelegramHistoryStart.cases.Newest.make({}),
      limit: telegramPageMax
    })

    return telegram.history(newest).pipe(
      Effect.map(({ messages }) =>
        messages.some(
          message =>
            (message.outgoing || message.senderId === accountId) &&
            Date.parse(message.sentAt) >= since &&
            (message.attachment !== undefined) === withFile &&
            letters(message.text) === letters(text)
        )
      ),
      Effect.orElseSucceed(() => true)
    )
  }

  /**
   * Brings a file to Telegram, as the account the owner reviewed or not at all. What goes wrong
   * ends the upload alone: others read over the connection.
   */
  const brought = (file: TelegramSendFile, { accountId }: TelegramRecipient) =>
    connected(opened =>
      opened.telegram.self.pipe(
        inTime(opened),
        Effect.filterOrFail(
          ({ id }) => id === accountId,
          () => new NotBrought({ reply: sent.Changed.make({}) })
        ),
        Effect.filterOrFail(
          () => !leaving,
          () => new SignedOut()
        ),
        Effect.andThen(opened.telegram.upload(file)),
        Effect.tapError(error =>
          error instanceof TelegramFailure && error.reason === 'session_ended'
            ? expire(opened)
            : Effect.void
        )
      )
    ).pipe(
      Effect.timeoutOrElse({
        duration: uploadTime,
        orElse: () =>
          Effect.fail(new NotBrought({ reply: sent.Refused.make({ reason: 'upload_timed_out' }) }))
      })
    )

  /**
   * Sends, in at most two tries. `unanswered` says that Telegram was asked and did not say what
   * became of it: then it is asked again, since with the same key it only tells. What a second try
   * is refused proves nothing of the first.
   */
  const sending = Effect.fnUntraced(function* (request: TelegramSend) {
    const { key, to } = request
    const file = 'file' in request ? request.file : undefined
    const text = 'file' in request ? request.file.caption : request.text
    // Telegram's clock and this one's may differ by a little.
    const since = (yield* Clock.currentTimeMillis) - clockSlackMs

    // Before anything is sent, and once: both tries may name it.
    const media = file === undefined ? undefined : yield* brought(file, to)
    const wanted = { since, text, withFile: file !== undefined }

    let unanswered = false
    let lost = false
    let looked = false
    let pause: TelegramFailure | undefined
    const replyToId = to.replyTo?.messageId

    const attempt = Effect.suspend(() => {
      unanswered = false

      return asked(
        Effect.fnUntraced(function* (telegram) {
          // Right before the send: a reply to a message that is gone would arrive as a plain one.
          const now = yield* recipientOf(
            telegram,
            replyToId === undefined ? { chatId: to.chatId } : { chatId: to.chatId, replyToId },
            telegram.chatsNow
          )

          if (!sameTelegramRecipient(now, to)) return sent.Changed.make({})

          if (leaving) return yield* Effect.fail(new SignedOut())

          unanswered = true

          const made = yield* telegram
            .send({ key, chatId: to.chatId, replyToId, text, media })
            .pipe(
              Effect.tapError(
                Effect.fnUntraced(function* (error) {
                  // Kept before the look, which can take the rest of this try's time.
                  if (isPause(error)) pause = error

                  const maybe = yield* mayBeThere(telegram, to, wanted, error)
                  unanswered = maybe
                  looked = !maybe && !isUnfit(error)
                })
              )
            )

          return sent.Sent.make(made)
        })
      )
    }).pipe(
      Effect.tapError(() =>
        Effect.sync(() => {
          lost ||= unanswered
        })
      )
    )

    const reply = yield* attempt.pipe(
      Effect.retry({
        times: 1,
        // Not into a pause Telegram asks for.
        while: () => unanswered && pause === undefined
      }),
      Effect.map(({ answer }): TelegramSendReply => answer),
      Effect.catchTags({
        TooLong: () => Effect.succeed(sent.Refused.make({ reason: 'too_long' })),
        NotAPhoto: () => Effect.succeed(sent.Refused.make({ reason: 'not_a_photo' }))
      }),
      orRefused
    )

    if (TelegramSendReply.guards.Sent(reply)) return reply

    const refusal = TelegramSendReply.guards.Refused(reply) ? reply : undefined

    if (!lost) return refusal !== undefined && looked ? { ...refusal, looked } : reply

    yield* Effect.logWarning('telegram: a send had no answer')

    const seconds = pause?.seconds ?? refusal?.seconds

    return sent.Unknown.make(seconds === undefined ? {} : { seconds })
  })

  const send = (request: TelegramSend): Effect.Effect<TelegramSendReply> =>
    Schema.is(TelegramSend)(request)
      ? sending(request).pipe(
          Effect.catchTag('NotBrought', ({ reply }) => Effect.succeed(reply)),
          orRefused,
          Effect.ensuring('file' in request ? cancelBody(request.file.body) : Effect.void)
        )
      : refused('failed')

  const reviewing = (request: TelegramChange) =>
    asked(
      Effect.fnUntraced(function* (telegram) {
        const { chatId, messageId } = request

        // Any chat with an own message in it: a change makes no new one.
        const [{ to }, message] = yield* Effect.all(
          [partyOf(telegram, chatId, telegram.chats), telegram.message({ chatId, messageId })],
          { concurrency: 'unbounded' }
        )

        const came = cameWith(message)
        const issue = issueOf(message, request)

        return TelegramChangeReview.cases.Found.make({
          recipient: to,
          sentAt: message.sentAt,
          text: message.text,
          formatted: message.style !== undefined,
          ...(came !== undefined && { came }),
          ...(issue !== undefined && { issue })
        })
      })
    ).pipe(
      Effect.filterOrFail(
        ({ session }) => session.current(),
        () => new SignedOut()
      ),
      Effect.map(({ answer }) => answer)
    )

  const reviewChange = (request: TelegramChange): Effect.Effect<TelegramChangeReview> =>
    Schema.is(TelegramChange)(request) ? orRefused(reviewing(request)) : refused('failed')

  const changes = TelegramChangeReply.cases

  const became = (what: 'made' | 'unmade' | 'unsure') => what

  /**
   * What became of a change: `made`, the message is as it was (`unmade`), or neither is certain,
   * since it is another by now or another account looks.
   */
  const looked = (request: TelegramChange, before: Approved) =>
    asked(
      Effect.fnUntraced(function* (telegram) {
        const { chatId, messageId, to, version } = request
        const self = yield* telegram.self

        if (self.id !== before.accountId) return became('unsure')

        const message = yield* telegram
          .message({ chatId, messageId })
          .pipe(Effect.catchTag('NoFile', () => Effect.undefined))

        if (message === undefined) {
          return became(TelegramChangeTo.guards.Deleted(to) ? 'made' : 'unsure')
        }

        if (message.version === version) return became('unmade')

        const isEdited =
          TelegramChangeTo.guards.Edited(to) &&
          message.version !== undefined &&
          message.text.trim() === to.text.trim() &&
          message.fileId === before.message.fileId &&
          message.style === undefined

        return became(isEdited ? 'made' : 'unsure')
      })
    ).pipe(Effect.map(({ answer }) => answer))

  /**
   * Changes a message, asked once. Unlike a send it shows in the chat what became of it, so any
   * trouble ends in a look at the message. One still as it was proves nothing after no answer:
   * Telegram may yet get to it.
   */
  const changing = Effect.fnUntraced(function* (request: TelegramChange) {
    const { chatId, messageId, to } = request
    let before: Approved | undefined
    let answered = false
    let pause: TelegramFailure | undefined

    const keepPause = <E extends { readonly _tag: string }>(error: E) =>
      Effect.sync(() => {
        if (isPause(error)) pause = error
      })

    const reply = yield* asked(
      Effect.fnUntraced(function* (telegram) {
        const [self, message] = yield* Effect.all(
          [telegram.self, telegram.message({ chatId, messageId })],
          { concurrency: 'unbounded' }
        )

        const issue = issueOf(message, request)

        if (issue !== undefined) return changes.Stopped.make({ issue })

        if (leaving) return yield* Effect.fail(new SignedOut())

        before = { accountId: self.id, message }

        yield* telegram.change({ chatId, messageId, to }).pipe(
          Effect.tapError(keepPause),
          Effect.tapError(error =>
            Effect.sync(() => {
              answered = !(error instanceof TelegramFailure && error.reason === 'unreachable')
            })
          )
        )

        return changes.Done.make({})
      })
    ).pipe(
      Effect.map(({ answer }): TelegramChangeReply => answer),
      Effect.catchTags({
        TooLong: () => Effect.succeed(changes.Refused.make({ reason: 'too_long' })),
        TooOld: () => Effect.succeed(changes.Refused.make({ reason: 'too_old' }))
      }),
      orRefused
    )

    if (before === undefined || TelegramChangeReply.guards.Done(reply)) return reply

    const now = yield* looked(request, before).pipe(
      Effect.tapError(keepPause),
      Effect.orElseSucceed(() => became('unsure'))
    )

    if (now === 'made') return changes.Done.make({})

    if (now === 'unmade' && answered) return reply

    yield* Effect.logWarning('telegram: a change had no answer')

    return changes.Unknown.make(pause?.seconds === undefined ? {} : { seconds: pause.seconds })
  })

  const changeInTurn = Semaphore.makeUnsafe(1)

  /**
   * One at a time: two of one message would both find it as it was, and one undo the other. One
   * that waited too long is not made: its asker has gone by then.
   */
  const inTurn = (request: TelegramChange): Effect.Effect<TelegramChangeReply> =>
    Effect.acquireUseRelease(
      changeInTurn.take(1).pipe(Effect.timeoutOption(answerTime)),
      Option.match({
        onNone: () => refused('timed_out'),
        onSome: () => changing(request)
      }),
      Option.match({ onNone: () => Effect.void, onSome: () => changeInTurn.release(1) })
    )

  const changeMessage = (request: TelegramChange): Effect.Effect<TelegramChangeReply> =>
    Schema.is(TelegramChange)(request) ? inTurn(request) : refused('failed')

  /** Clears what a sign-in left behind when its host restarted; a living one ends itself. */
  const alarm = Effect.suspend(() =>
    signIn !== undefined
      ? host.setAlarm(Date.now() + alarmRetryMs)
      : account.pipe(
          Effect.flatMap(saved =>
            Option.isNone(saved) || saved.value.expired
              ? stored(() => host.storage.clearSession())
              : Effect.void
          ),
          Effect.ignore
        )
  )

  return { state, manage, read, download, address, send, reviewChange, changeMessage, alarm }
})
