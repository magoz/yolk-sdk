import { describe, expect, it } from '@effect/vitest'
import { Effect, Option, Predicate, Result, Schema } from 'effect'
import {
  AssistantAgentMessage,
  AssistantTextPart,
  HostToolCallPart,
  AgentEnd,
  AgentRetry,
  LLMStreamStart,
  zeroAgentUsage,
  LLMTextDelta,
  ToolInputStart,
  UserMessageEvent,
  latestInstructionState,
  NoteFromAgent,
  NoteFromSchedule,
  NoteFromSubagent,
  NoteMessage,
  NoteMessageEvent,
  TextPart,
  ToolCall,
  ToolResultMessage,
  UserMessage,
  type AgentMessage
} from '@yolk-sdk/agent/protocol'
import { reduceAgentEvents } from '../../src/client/state.ts'
import { AgentChatItem, buildAgentChatItems } from '../../src/chat/chat-items.ts'
import {
  appendProtocolMessage,
  applyAgentEventToChatMessages,
  buildAgentChatMessages,
  editChatUserMessage,
  regenerateChatMessagesFrom,
  toAgentMessages
} from '../../src/chat/chat-messages.ts'
import {
  makeAgentChatEventProjectionState,
  stepAgentChatProjectionAll
} from '../../src/chat/chat-core.ts'
import { AgentChatMessageSchema } from '../../src/chat/chat-schemas.ts'

// ADR 0023: a note is its own chat message kind (`role: 'note'`), never a user message.

/** Encodes to JSON text and decodes it back, as a host storing it would. */
const roundTrip = <S extends Schema.Codec<unknown, unknown>>(schema: S, value: S['Type']) =>
  Effect.gen(function* () {
    const codec = Schema.toCodecJson(schema)
    const json: unknown = JSON.parse(JSON.stringify(yield* Schema.encodeEffect(codec)(value)))

    return yield* Schema.decodeUnknownEffect(codec)(json)
  })

const noteAtMs = 1_781_260_200_000

const subagentNote = NoteMessage.make({
  from: NoteFromSubagent.make({
    toolCallId: 'toolu_1',
    parentTurnId: 'run_1',
    title: 'Write like me',
    status: 'completed'
  }),
  inReplyTo: { toolCallId: 'toolu_1', parentTurnId: 'run_1' },
  hop: 0,
  createdAtMs: noteAtMs,
  annotations: { delivery: 'd1' },
  content: 'Found three drafts.'
})

const call = ToolCall.make({ id: 'call_1', name: 'search', params: {} })

const transcript: ReadonlyArray<AgentMessage> = [
  UserMessage.make({ content: 'Draft it.' }),
  AssistantAgentMessage.make({ parts: [HostToolCallPart.make({ call })] }),
  subagentNote,
  ToolResultMessage.make({ toolCallId: call.id, content: 'ok' }),
  AssistantAgentMessage.make({
    parts: [AssistantTextPart.make({ content: 'Half' })],
    interrupted: { by: 'user' }
  }),
  NoteMessage.make({
    from: NoteFromSchedule.make({ id: 'sch_1', label: 'Check invoices' }),
    content: 'Woke.'
  })
]

const build = (messages: ReadonlyArray<AgentMessage>) =>
  buildAgentChatMessages({
    messages,
    userDraft: '',
    assistantDraft: '',
    reasoningDraft: '',
    toolRuns: [],
    error: null
  })

describe('notes in the chat projection', () => {
  it('builds note messages in the current round, never as user messages', () => {
    const messages = build(transcript)

    expect(messages.map(message => message.role)).toEqual([
      'user',
      'assistant',
      'note',
      'assistant',
      'note'
    ])

    const note = messages[2]

    expect(note).toMatchObject({
      role: 'note',
      roundId: messages[0]?.roundId,
      createdAtMs: subagentNote.createdAtMs,
      annotations: { delivery: 'd1' },
      note: {
        from: subagentNote.from,
        inReplyTo: subagentNote.inReplyTo,
        hop: 0
      }
    })

    expect(note).not.toHaveProperty('author')
    expect(messages[4]?.roundId).toBe(messages[0]?.roundId)
    expect(messages[3]).toMatchObject({ role: 'assistant', interrupted: { by: 'user' } })
  })

  it('round-trips notes and interruptions through toAgentMessages', () => {
    const rebuilt = toAgentMessages(build(transcript))

    // The tool result shows on its call's part, so it is emitted after the assistant message.
    expect(rebuilt.map(message => message._tag)).toEqual([
      'User',
      'Assistant',
      'ToolResult',
      'Note',
      'Assistant',
      'Note'
    ])

    expect(rebuilt[3]).toEqual(subagentNote)
    expect(rebuilt[5]).toEqual(transcript[5])
    expect(rebuilt[4]).toEqual(transcript[4])
  })

  it('renders a NoteMessage item, never a UserMessage item', () => {
    const items = buildAgentChatItems({
      messages: build(transcript),
      isRunning: false,
      activeToolLabel: Option.none()
    })

    const notes = items.filter(item => Predicate.isTagged(item, 'NoteMessage'))

    expect(items.filter(item => Predicate.isTagged(item, 'UserMessage'))).toHaveLength(1)
    expect(notes).toHaveLength(2)

    expect(notes[0]).toEqual(
      AgentChatItem.NoteMessage({
        id: 'message-2-note-text',
        messageId: 'message-2-note',
        content: 'Found three drafts.',
        note: { from: subagentNote.from, inReplyTo: subagentNote.inReplyTo, hop: 0 },
        createdAtMs: noteAtMs,
        annotations: { delivery: 'd1' }
      })
    )

    expect(
      items.find(item => Predicate.isTagged(item, 'AssistantMessage') && item.content === 'Half')
    ).toMatchObject({ interrupted: { by: 'user' } })
  })

  it('appends a NoteMessage event as a note and keeps a streaming draft', () => {
    const owner = appendProtocolMessage([], UserMessage.make({ content: 'hi' }))

    const streaming = applyAgentEventToChatMessages(
      owner,
      LLMTextDelta.make({ text: 'Thinking about' })
    )

    const note = NoteMessage.make({
      from: NoteFromAgent.make({ sessionId: 's1', name: 'Home' }),
      content: 'Lunch?'
    })

    const next = applyAgentEventToChatMessages(
      streaming,
      NoteMessageEvent.make({ eventId: 'n1', message: note })
    )

    // Before the live draft, which the tail rules must keep finding last.
    expect(next.map(message => message.role)).toEqual(['user', 'note', 'assistant'])
    expect(next[1]?.roundId).toBe(owner[0]?.roundId)

    const continued = applyAgentEventToChatMessages(next, LLMTextDelta.make({ text: ' it' }))

    expect(continued[2]?.parts).toEqual([
      expect.objectContaining({ _tag: 'Text', content: 'Thinking about it', state: 'streaming' })
    ])

    expect(toAgentMessages(next.slice(1, 2))).toEqual([note])
  })

  it('a retry still discards the input a note arrived behind', () => {
    const note = NoteMessage.make({ from: subagentNote.from, content: 'Done.' })

    const { projection: state } = stepAgentChatProjectionAll(makeAgentChatEventProjectionState(), [
      UserMessageEvent.make({ eventId: 'u1', message: UserMessage.make({ content: 'go' }) }),
      LLMStreamStart.make({ eventId: 's1', step: 1 }),
      ToolInputStart.make({ eventId: 'i1', id: 'call_9', name: 'search' }),
      NoteMessageEvent.make({ eventId: 'n1', message: note }),
      AgentRetry.make({
        eventId: 'r1',
        attempt: 1,
        reason: 'provider_error',
        delayMs: 0,
        message: 'x'
      })
    ])

    expect(state.chatMessages.map(message => message.role)).toEqual(['user', 'note'])
    expect(
      state.chatMessages.some(message =>
        message.parts.some(part => Predicate.isTagged(part, 'ToolCall'))
      )
    ).toBe(false)
  })

  it('a terminal holding a note the chat already shows does not show it twice', () => {
    const note = NoteMessage.make({ from: subagentNote.from, content: 'Done.' })

    const { projection } = stepAgentChatProjectionAll(makeAgentChatEventProjectionState(), [
      UserMessageEvent.make({ eventId: 'u1', message: UserMessage.make({ content: 'go' }) }),
      NoteMessageEvent.make({ eventId: 'n1', message: note }),
      AgentEnd.make({
        eventId: 'e1',
        messages: [
          note,
          AssistantAgentMessage.make({ parts: [AssistantTextPart.make({ content: 'ok' })] })
        ],
        steps: 1,
        usage: zeroAgentUsage
      })
    ])

    expect(projection.chatMessages.map(message => message.role)).toEqual([
      'user',
      'note',
      'assistant'
    ])

    expect(toAgentMessages(projection.chatMessages)).toEqual(
      toAgentMessages(
        build([
          UserMessage.make({ content: 'go' }),
          note,
          AssistantAgentMessage.make({ parts: [AssistantTextPart.make({ content: 'ok' })] })
        ])
      )
    )
  })

  it('matches a shown note sent with one text part, and keeps the terminal order', () => {
    const delivered = NoteMessage.make({
      from: subagentNote.from,
      content: [TextPart.make({ text: 'Done.' })]
    })

    const missed = NoteMessage.make({ from: subagentNote.from, content: 'Earlier.' })

    const answer = AssistantAgentMessage.make({
      parts: [AssistantTextPart.make({ content: 'ok' })]
    })

    const { projection } = stepAgentChatProjectionAll(makeAgentChatEventProjectionState(), [
      UserMessageEvent.make({ eventId: 'u1', message: UserMessage.make({ content: 'go' }) }),
      NoteMessageEvent.make({ eventId: 'n1', message: delivered }),
      AgentEnd.make({
        eventId: 'e1',
        messages: [missed, delivered, answer],
        steps: 1,
        usage: zeroAgentUsage
      })
    ])

    const shownCard = applyAgentEventToChatMessages(
      appendProtocolMessage([], UserMessage.make({ content: 'go' })),
      NoteMessageEvent.make({ message: delivered })
    )[1]

    expect(projection.chatMessages.map(message => message.role)).toEqual([
      'user',
      'note',
      'note',
      'assistant'
    ])

    // The delivered note keeps its card, now in the terminal's order.
    expect(projection.chatMessages[2]?.id).toBe(shownCard?.id)
    expect(toAgentMessages(projection.chatMessages)).toEqual([
      UserMessage.make({ content: 'go' }),
      missed,
      delivered,
      answer
    ])
  })

  it('keeps a shown note the terminal lacks after the shown note it followed', () => {
    const first = NoteMessage.make({ from: subagentNote.from, content: 'A' })
    const second = NoteMessage.make({ from: subagentNote.from, content: 'B' })

    const answer = AssistantAgentMessage.make({
      parts: [AssistantTextPart.make({ content: 'ok' })]
    })

    const { projection } = stepAgentChatProjectionAll(makeAgentChatEventProjectionState(), [
      UserMessageEvent.make({ eventId: 'u1', message: UserMessage.make({ content: 'go' }) }),
      NoteMessageEvent.make({ eventId: 'n1', message: first }),
      NoteMessageEvent.make({ eventId: 'n2', message: second }),
      AgentEnd.make({ eventId: 'e1', messages: [first, answer], steps: 1, usage: zeroAgentUsage })
    ])

    expect(toAgentMessages(projection.chatMessages)).toEqual([
      UserMessage.make({ content: 'go' }),
      first,
      second,
      answer
    ])
  })

  it('keeps the instructions a terminal places after a shown note', () => {
    const note = NoteMessage.make({ from: subagentNote.from, content: 'Done.' })

    const instruction = UserMessage.make({
      content: 'Catalog.',
      instruction: { key: 'k', state: 1 }
    })

    const answer = AssistantAgentMessage.make({
      parts: [AssistantTextPart.make({ content: 'ok' })]
    })

    const terminal = [note, instruction, answer]

    const { projection } = stepAgentChatProjectionAll(makeAgentChatEventProjectionState(), [
      UserMessageEvent.make({ eventId: 'u1', message: UserMessage.make({ content: 'go' }) }),
      NoteMessageEvent.make({ eventId: 'n1', message: note }),
      AgentEnd.make({ eventId: 'e1', messages: terminal, steps: 1, usage: zeroAgentUsage })
    ])

    expect(toAgentMessages(projection.chatMessages)).toEqual([
      UserMessage.make({ content: 'go' }),
      ...terminal
    ])

    expect(projection.chatMessages.map(message => message.roundId)).toEqual(
      build([UserMessage.make({ content: 'go' }), ...terminal]).map(message => message.roundId)
    )
  })

  it('keeps the instructions a shown note already carried, each once', () => {
    const note = NoteMessage.make({ from: subagentNote.from, content: 'Done.' })

    const instruction = UserMessage.make({
      content: 'Catalog.',
      instruction: { key: 'k', state: 1 }
    })

    const answer = AssistantAgentMessage.make({
      parts: [AssistantTextPart.make({ content: 'ok' })]
    })

    const owner = UserMessage.make({ content: 'go' })
    const hydrated = build([owner, note, instruction])

    for (const terminal of [
      [note, answer],
      [note, instruction, answer]
    ]) {
      const { projection } = stepAgentChatProjectionAll(
        makeAgentChatEventProjectionState(hydrated),
        [AgentEnd.make({ eventId: 'e1', messages: terminal, steps: 1, usage: zeroAgentUsage })]
      )

      expect(toAgentMessages(projection.chatMessages)).toEqual([owner, note, instruction, answer])
    }
  })

  it('lets the terminal decide the instructions it holds: their place and the latest state', () => {
    const note = NoteMessage.make({ from: subagentNote.from, content: 'Done.' })
    const set = UserMessage.make({ content: 'On.', instruction: { key: 'k', state: 1 } })
    const remove = UserMessage.make({ content: 'Off.', instruction: { key: 'k' } })

    const answer = AssistantAgentMessage.make({
      parts: [AssistantTextPart.make({ content: 'ok' })]
    })

    const owner = UserMessage.make({ content: 'go' })

    const fold = (shown: ReadonlyArray<AgentMessage>, terminal: ReadonlyArray<AgentMessage>) =>
      toAgentMessages(
        stepAgentChatProjectionAll(makeAgentChatEventProjectionState(build(shown)), [
          AgentEnd.make({ eventId: 'e1', messages: terminal, steps: 1, usage: zeroAgentUsage })
        ]).projection.chatMessages
      )

    // The card showed the removal; the terminal sets then removes: `k` stays removed.
    const removed = fold([owner, note, remove], [note, set, remove, answer])

    expect(removed).toEqual([owner, note, set, remove, answer])
    expect(latestInstructionState(removed, 'k')).toBeUndefined()

    // The terminal moved the instruction after the answer: it shows there only.
    expect(fold([owner, note, set], [note, answer, set])).toEqual([owner, note, answer, set])
  })

  it('shows a shown note the terminal lacks in the round of the note it followed', () => {
    const first = NoteMessage.make({ from: subagentNote.from, content: 'A' })
    const second = NoteMessage.make({ from: subagentNote.from, content: 'B' })
    const missed = UserMessage.make({ content: 'missed' })

    const answer = AssistantAgentMessage.make({
      parts: [AssistantTextPart.make({ content: 'ok' })]
    })

    const { projection } = stepAgentChatProjectionAll(
      makeAgentChatEventProjectionState(
        build([UserMessage.make({ content: 'go' }), first, second])
      ),
      [
        AgentEnd.make({
          eventId: 'e1',
          messages: [missed, first, answer],
          steps: 1,
          usage: zeroAgentUsage
        })
      ]
    )

    const shownFirst = projection.chatMessages.find(
      message =>
        message.role === 'note' &&
        message.parts.some(part => Predicate.isTagged(part, 'Text') && part.content === 'A')
    )

    const shownSecond = projection.chatMessages.find(
      message =>
        message.role === 'note' &&
        message.parts.some(part => Predicate.isTagged(part, 'Text') && part.content === 'B')
    )

    expect(shownSecond?.roundId).toBe(shownFirst?.roundId)
    expect(toAgentMessages(projection.chatMessages).slice(-4)).toEqual([
      missed,
      first,
      second,
      answer
    ])
  })

  it('regenerating from a note keeps it, as from a user message', () => {
    const result = regenerateChatMessagesFrom(build(transcript), 'message-5-note')

    expect(result).toMatchObject({ _tag: 'Regenerated' })
    expect(
      Predicate.isTagged(result, 'Regenerated') ? result.messages.at(-1)?.role : undefined
    ).toBe('note')
  })

  it.effect('refuses a note chat message without its sender', () =>
    Effect.gen(function* () {
      const codec = Schema.toCodecJson(AgentChatMessageSchema)

      const saved = { id: 'm', roundId: 'r', sequence: 0, role: 'note', parts: [] }

      const decode = (message: unknown) =>
        Schema.decodeUnknownEffect(codec)(message).pipe(Effect.result)

      const withSender = yield* decode({ ...saved, note: { from: { _tag: 'Parent' } } })
      const withoutSender = yield* decode(saved)

      expect(Result.isSuccess(withSender)).toBe(true)
      expect(Result.isFailure(withoutSender)).toBe(true)
    })
  )

  it('refuses to edit a note as a user message', () => {
    const messages = build(transcript)

    expect(editChatUserMessage(messages, 'message-2-note', 'x')._tag).toBe('NotUserMessage')
  })

  it.effect('keeps note and interruption fields through the chat message JSON codec', () =>
    Effect.gen(function* () {
      for (const message of build(transcript)) {
        expect(yield* roundTrip(AgentChatMessageSchema, message)).toEqual(message)
      }
    })
  )
})

describe('notes in the client state', () => {
  it('appends a NoteMessage event to live messages without clearing the draft', () => {
    const note = NoteMessage.make({
      from: NoteFromAgent.make({ sessionId: 's1', name: 'Home' }),
      content: 'Lunch?'
    })

    const state = reduceAgentEvents([
      LLMTextDelta.make({ text: 'Draft' }),
      NoteMessageEvent.make({ eventId: 'n1', message: note })
    ])

    expect(state.liveMessages).toEqual([note])
    expect(state.text).toBe('Draft')
  })
})
