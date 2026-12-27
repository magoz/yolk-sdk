import { MtPeerNotFoundError, tl } from '@mtcute/web'
import { TelegramFailure, UnknownChat } from './connection.ts'

// What an error of `mtcute` means for the account.

const endedSession = new Set([
  'AUTH_KEY_UNREGISTERED',
  'AUTH_KEY_DUPLICATED',
  'AUTH_KEY_INVALID',
  'SESSION_EXPIRED',
  'SESSION_REVOKED',
  'USER_DEACTIVATED',
  'USER_DEACTIVATED_BAN'
])

const invalidApp = new Set([
  'API_ID_INVALID',
  'API_ID_PUBLISHED_FLOOD',
  'CONNECTION_API_ID_INVALID'
])

export const failure = (cause: unknown) => {
  if (!tl.RpcError.is(cause)) return new TelegramFailure({ reason: 'unreachable', cause })

  if (invalidApp.has(cause.text)) return new TelegramFailure({ reason: 'invalid_app', cause })

  if (endedSession.has(cause.text)) return new TelegramFailure({ reason: 'session_ended', cause })

  if (
    tl.RpcError.is(cause, 'FLOOD_WAIT_%d') ||
    // A file part's, for an account without Premium.
    tl.RpcError.is(cause, 'FLOOD_PREMIUM_WAIT_%d') ||
    // A group's own pause between one person's messages.
    tl.RpcError.is(cause, 'SLOWMODE_WAIT_%d')
  ) {
    return new TelegramFailure({ reason: 'rate_limited', seconds: cause.seconds, cause })
  }

  return new TelegramFailure({ reason: cause.code === 420 ? 'rate_limited' : 'failed', cause })
}

/**
 * A part that did not come ends its download only: not the connection others read over, nor the
 * session, which another data center may refuse while the account's own takes it.
 */
export const partFailure = (cause: unknown) => {
  const told = failure(cause)

  return told.reason === 'rate_limited' ? told : new TelegramFailure({ reason: 'failed', cause })
}

const goneChat = new Set([
  'CHANNEL_INVALID',
  'CHANNEL_PRIVATE',
  'CHAT_ID_INVALID',
  'PEER_ID_INVALID',
  'USER_ID_INVALID'
])

export const chatFailure = (cause: unknown) =>
  cause instanceof MtPeerNotFoundError || (tl.RpcError.is(cause) && goneChat.has(cause.text))
    ? new UnknownChat({ cause })
    : failure(cause)
