import { Effect } from 'effect'
import { Hex } from 'effect/encoding'

export const sha256 = (text: string) =>
  Effect.promise(() => crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))

const hexOf = (text: string) =>
  sha256(text).pipe(Effect.map(digest => Hex.encode(new Uint8Array(digest))))

/** An own message's version, from all it holds (`ownContent`). A proposed change keeps it. */
export const versionOf = (content: string) =>
  // 48 bits: an own message's versions are few, and nobody else makes them.
  hexOf(content).pipe(Effect.map(digest => digest.slice(0, 12)))

/** What a reply answers, as its proposal keeps it (`TelegramReplyTarget`). */
export const fingerprintOf = hexOf
