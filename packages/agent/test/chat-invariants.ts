import { HashSet, Predicate } from 'effect'
import { expect } from '@effect/vitest'
import type { AgentEvent } from '@yolk-sdk/agent/protocol'
import type { AgentChatMessage, AgentChatPart } from '../src/chat/chat-schemas.ts'

/**
 * Whether folding `event` into `before` settles the chat, so no part may still be streaming after
 * it: a run's terminal event (`AgentEnd`, `AgentAwaitingInput`, `AgentError`) the projection
 * applies, never a replay it skips by `eventId` (its state is the one before, which may stream).
 *
 * - `AgentError` counts as settling; the projection does not finalize the draft there yet
 *   (`markChatError`), a gap tracked in #449.
 * - A terminal with an `executionId` of an execution that is no longer live is ignored by the
 *   projection, so it would not settle anything. It cannot occur under the event contract (host
 *   events carry no `executionId`) and the property generators never produce one, so it is not
 *   checked here.
 */
export const settlesChat = (
  before: { readonly seenEventIds: HashSet.HashSet<string> },
  event: AgentEvent
): boolean =>
  (Predicate.isTagged(event, 'AgentEnd') ||
    Predicate.isTagged(event, 'AgentAwaitingInput') ||
    Predicate.isTagged(event, 'AgentError')) &&
  (event.eventId === undefined || !HashSet.has(before.seenEventIds, event.eventId))

const isStreamingPart = (part: AgentChatPart) =>
  ((Predicate.isTagged(part, 'Text') || Predicate.isTagged(part, 'Reasoning')) &&
    part.state === 'streaming') ||
  (Predicate.isTagged(part, 'ToolCall') && Predicate.isTagged(part.state, 'InputStreaming'))

/**
 * Asserts the invariants every chat the projection builds holds, whatever it folded. Call it after
 * every step of a fold (`stepAgentChatProjection`, `reduceAgentChatState`, a hydration with
 * `buildAgentChatMessages`), not only at the end: a violation a later step hides still reaches a
 * host's render of that step. It takes any state with `chatMessages`, so it fits
 * `AgentChatState`, `AgentChatEventProjectionState` and a bare `{ chatMessages }`.
 *
 * 1. **Unique ids:** no two messages share an id. Hosts key lists by them, and delete, regenerate
 *    and edit find their target by id (#447).
 * 2. **Own results:** a tool call holding a result (`Completed`, `Accepted`) holds its own call's
 *    result, never another call's.
 * 3. **No orphan results:** a tool result shown as its own system message has no call of the same
 *    turn before it still waiting (`Called`) for that result.
 * 4. **Settled:** with `settled: true` (pass `settlesChat(before, event)` for the event just
 *    folded, or `true` for a chat built from stored messages), no text, reasoning or tool input
 *    is still streaming.
 *
 * Failures are Vitest assertion errors naming the broken invariant.
 */
export const chatInvariants = (
  state: { readonly chatMessages: ReadonlyArray<AgentChatMessage> },
  options: { readonly settled?: boolean } = {}
): void => {
  const messages = state.chatMessages
  const ids = messages.map(message => message.id)

  expect(new Set(ids).size, 'unique message ids').toBe(ids.length)

  for (const message of messages) {
    for (const part of message.parts) {
      if (
        Predicate.isTagged(part, 'ToolCall') &&
        (Predicate.isTagged(part.state, 'Completed') || Predicate.isTagged(part.state, 'Accepted'))
      ) {
        expect(part.state.result.toolCallId, 'a call holds its own result').toBe(part.call.id)
      }
    }
  }

  for (const [index, message] of messages.entries()) {
    if (message.role !== 'system') continue

    for (const part of message.parts) {
      if (!Predicate.isTagged(part, 'ToolResult')) continue

      const waiting = messages
        .slice(0, index)
        .some(
          prior =>
            prior.turnId === message.turnId &&
            prior.parts.some(
              candidate =>
                Predicate.isTagged(candidate, 'ToolCall') &&
                candidate.call.id === part.toolCallId &&
                Predicate.isTagged(candidate.state, 'Called')
            )
        )

      expect(waiting, `no orphan result for a waiting call (${part.toolCallId})`).toBe(false)
    }
  }

  if (options.settled === true) {
    const streaming = messages.flatMap(message =>
      message.parts.filter(isStreamingPart).map(part => `${message.id}/${part.id}`)
    )

    expect(streaming, 'nothing streaming after a terminal event').toEqual([])
  }
}
