import { Equal, HashSet, Predicate } from 'effect'
import { expect } from '@effect/vitest'
import type { AgentEvent, ToolCall } from '@yolk-sdk/agent/protocol'
import type { AgentChatMessage, AgentChatPart, ChatToolState } from '../src/chat/chat-schemas.ts'

/**
 * An edit can keep earlier model answers to the same user. A step whose batch moved into
 * another message has no row of its own: follow its card within that round instead.
 */
export const editedModelSteps = (
  before: ReadonlyArray<AgentChatMessage>,
  after: ReadonlyArray<AgentChatMessage>,
  modelSteps: ReadonlyMap<string, string>,
  userRounds: ReadonlyMap<string, string>,
  placed: ReadonlyMap<string, ReadonlyArray<ToolCall>>
) => {
  const kept = new Set(after.map(message => message.id))
  const removed = new Set<string>()

  for (const [step, userRound] of userRounds) {
    const own = before.filter(message => modelSteps.get(message.id) === step)

    if (own.length > 0) {
      if (own.some(message => !kept.has(message.id))) removed.add(step)
      continue
    }

    const holds = (message: AgentChatMessage) =>
      message.roundId === userRound &&
      message.parts.some(
        part =>
          Predicate.isTagged(part, 'ToolCall') &&
          placed.get(step)?.some(call => Equal.equals(call, part.call))
      )

    if (
      !after.some(message => message.roundId === userRound) ||
      (before.some(holds) && !after.some(holds))
    )
      removed.add(step)
  }

  return removed
}

/**
 * Whether folding `event` into `before` settles the chat, so no part may still be streaming after
 * it: a turn's terminal event (`AgentEnd`, `AgentAwaitingInput`, `AgentError`) the projection
 * applies, never a replay it skips by `eventId` (its state is the one before, which may stream).
 *
 * - `AgentError` settles as `AgentEnd` and `AgentAwaitingInput` do: all three end streaming text
 *   and drop tool input that never ended (`settleUnfinishedStream`, #449).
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

const isFinishedState = (state: ChatToolState) =>
  Predicate.isTagged(state, 'Completed') ||
  Predicate.isTagged(state, 'Accepted') ||
  Predicate.isTagged(state, 'Errored')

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
 * 1. **Unique ids:** messages have distinct ids and so do the parts within each message. Hosts key
 *    lists by them, and delete, regenerate and edit find their target by id (#447, #508).
 * 2. **Own results:** a tool call holding a result (`Completed`, `Accepted`) holds its own call's
 *    result, never another call's.
 * 3. **No orphan results:** a tool result shown as its own system message has no call of the same
 *    step before it still waiting (`Called`) for that result.
 * 4. **One card per call:** no two tool parts of one round (`roundId`) hold `Equal` calls (input
 *    still streaming has no call yet and is skipped). A call that arrived late (its tool batch
 *    first) shares its finished part, never gets a second one (#449).
 * 5. **Settled:** with `settled: true` (pass `settlesChat(before, event)` for the event just
 *    folded, or `true` for a chat built from stored messages), no text, reasoning or tool input
 *    is still streaming, and no call is left `Called` while a finished part holds an `Equal`
 *    call (a stuck card beside its result, #449).
 *
 * They are compared within a round (`roundId`), unless `modelSteps` names the model step of the
 * messages (message id to a key; a fold that knows which model step created each message, as the
 * property generators do): then 4 and the stuck-card check of 5 compare only messages of one model
 * step, and skip messages it does not name. A model polling a call with a reused id repeats it in
 * every model step, and each poll shows a card of its own, so a fold with polls passes
 * `modelSteps`.
 *
 * Pass `distinctCalls: false` to skip 4 and the stuck-card check of 5 for a step a known limit
 * reaches (`knownLimits` in `chat-execution-output.property.test.ts`): no event tells the
 * projection where its step starts.
 *
 * Failures are Vitest assertion errors naming the broken invariant.
 */
export const chatInvariants = (
  state: { readonly chatMessages: ReadonlyArray<AgentChatMessage> },
  options: {
    readonly settled?: boolean
    readonly distinctCalls?: boolean
    readonly modelSteps?: ReadonlyMap<string, string>
  } = {}
): void => {
  const messages = state.chatMessages
  const ids = messages.map(message => message.id)

  expect(new Set(ids).size, 'unique message ids').toBe(ids.length)

  for (const message of messages) {
    expect(
      new Set(message.parts.map(part => part.id)).size,
      `unique part ids in ${message.id}`
    ).toBe(message.parts.length)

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
            prior.roundId === message.roundId &&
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

  // The step each message's cards belong to: its model step when `modelSteps` names it, else none
  // (skipped); without `modelSteps`, its round.
  const stepOf = (message: AgentChatMessage) =>
    options.modelSteps === undefined ? message.roundId : options.modelSteps.get(message.id)

  const calls = messages.flatMap(message => {
    const step = stepOf(message)

    return step === undefined
      ? []
      : message.parts.flatMap(part =>
          Predicate.isTagged(part, 'ToolCall') && !Predicate.isTagged(part.state, 'InputStreaming')
            ? [{ step, where: `${message.id}/${part.id}`, part }]
            : []
        )
  })

  const twins = calls.flatMap((call, index) =>
    calls
      .slice(index + 1)
      .filter(other => other.step === call.step && Equal.equals(other.part.call, call.part.call))
      .map(other => `${call.where} = ${other.where}`)
  )

  if (options.distinctCalls !== false) {
    expect(twins, 'one card per call in a step').toEqual([])
  }

  if (options.settled === true) {
    const streaming = messages.flatMap(message =>
      message.parts.filter(isStreamingPart).map(part => `${message.id}/${part.id}`)
    )

    expect(streaming, 'nothing streaming after a terminal event').toEqual([])

    const stuck = calls.flatMap(call =>
      Predicate.isTagged(call.part.state, 'Called') &&
      calls.some(
        other =>
          other.step === call.step &&
          isFinishedState(other.part.state) &&
          Equal.equals(other.part.call, call.part.call)
      )
        ? [call.where]
        : []
    )

    if (options.distinctCalls !== false) {
      expect(stuck, 'no call left Called beside its finished twin').toEqual([])
    }
  }
}

/**
 * Each model step whose answer placed a call (`placed`) still shows a card holding it: as many
 * cards of each call as live steps placed it, so a poll's step taking over an earlier step's card
 * of the same call fails. A step an edit removed is not live. A card the model's input streams
 * again (its call id, `InputStreaming`) still holds its call. The fold keeps `placed` (model step
 * to the calls its answer placed), as `chat-execution-output.property.test.ts` and
 * `chat-fold.property.test.ts` do; it returns the calls short of cards, empty when none is.
 */
export const lostCards = (
  messages: ReadonlyArray<AgentChatMessage>,
  placed: ReadonlyMap<string, ReadonlyArray<ToolCall>>
): ReadonlyArray<string> => {
  const expected = [...placed.values()].flat()

  const parts = messages.flatMap(message =>
    message.parts.flatMap(part => (Predicate.isTagged(part, 'ToolCall') ? [part] : []))
  )

  // A card whose call the model streams again (a replayed input reopening it) still holds it.
  const holds = (part: (typeof parts)[number], call: ToolCall) =>
    Predicate.isTagged(part.state, 'InputStreaming')
      ? part.call.id === call.id
      : Equal.equals(part.call, call)

  return expected.flatMap((call, index) => {
    const wanted = expected.filter(other => Equal.equals(other, call)).length

    // Report each call once, at its first entry.
    if (expected.findIndex(other => Equal.equals(other, call)) !== index) return []

    const shown = parts.filter(part => holds(part, call)).length

    return shown < wanted
      ? [`${call.id} ${JSON.stringify(call.params)}: ${shown} of ${wanted}`]
      : []
  })
}
