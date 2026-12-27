import type { ITelegramStorageProvider } from '@mtcute/web'
import { type Option, Schema } from 'effect'
import { TelegramApp } from '../index.ts'

// What the engine asks of where an account is kept. Its host decides how, and seals it: the session
// reaches the whole account, and the peers hold names and phone numbers.

export const StoredTelegramAccount = Schema.Struct({
  app: TelegramApp,
  name: Schema.String,
  /** Telegram ended the session; the app is kept to sign in again. */
  expired: Schema.Boolean
})

export type StoredTelegramAccount = typeof StoredTelegramAccount.Type

/**
 * The session as one connection sees it. All of them share one store: a sign-in writes its keys
 * through one, and the first read opens another that needs them.
 */
export type StoredTelegramSession = {
  /** Whether no `clearSession` came since it was opened. Never throws. */
  readonly current: () => boolean
  /**
   * What `mtcute` keeps of it. Once cleared it reads nothing and writes nothing, so nothing comes
   * back after a sign-out or lands in a newer session.
   */
  readonly provider: ITelegramStorageProvider
}

/**
 * Synchronous, as `mtcute` needs its keys written at once. One value for one engine, and one engine
 * for one store: `current` knows only of what was cleared through the same value.
 */
export type TelegramAccountStorage = {
  /** Never throws. */
  readonly openSession: () => StoredTelegramSession
  /** Forgets the session and everything seen through it; the account stays. */
  readonly clearSession: () => void
  /** Throws when it cannot be read, sealed under another key say: it is then `Unreadable`. */
  readonly account: () => Option.Option<StoredTelegramAccount>
  readonly saveAccount: (account: StoredTelegramAccount) => void
  /** Forgets the account too, also one `account` cannot read: the owner's way out of that. */
  readonly clear: () => void
}
