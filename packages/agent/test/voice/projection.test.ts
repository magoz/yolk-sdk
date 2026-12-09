import { describe, expect, it } from '@effect/vitest'
import { Predicate } from 'effect'
import {
  AssistantAgentMessage,
  AssistantTextPart,
  HostToolCallPart,
  NoteFromAgent,
  NoteMessage,
  TextPart,
  ToolCall,
  UserMessage,
  validateNoDanglingHostToolCalls,
  type AgentMessage
} from '@yolk-sdk/agent/protocol'
import {
  dedupeStoredVoiceEvents,
  emptyVoiceProjectionState,
  initialVoiceEventSequencerState,
  projectVoiceEvent,
  protocolToolCallFromVoice,
  sequenceVoiceEvent,
  VoiceAssistantTranscriptDelta,
  VoiceAssistantTranscriptFinal,
  VoiceInterrupted,
  VoiceSessionClosed,
  VoiceToolCall,
  VoiceToolCallCompleted,
  VoiceToolCallFailed,
  VoiceToolCallsRequested,
  VoiceUserTranscriptFinal,
  voiceSeedTextsFromMessages,
  type VoiceEvent,
  type VoiceProjectionState
} from '../../src/voice/index.ts'

const project = (events: ReadonlyArray<VoiceEvent>) => {
  let state: VoiceProjectionState = emptyVoiceProjectionState
  const messages: Array<AgentMessage> = []

  for (const event of events) {
    const result = projectVoiceEvent(state, event)
    state = result.state
    messages.push(...result.messages)
  }

  return { state, messages }
}

describe('projectVoiceEvent', () => {
  it('projects final user transcripts to user messages', () => {
    const { messages } = project([
      VoiceUserTranscriptFinal.make({ itemId: 'item_1', text: 'What is the weather?' })
    ])

    expect(messages).toEqual([UserMessage.make({ content: 'What is the weather?' })])
  })

  it('flushes assistant turns with final transcript over accumulated draft', () => {
    const { messages, state } = project([
      VoiceAssistantTranscriptDelta.make({ itemId: 'i', responseId: 'r', delta: 'Hel' }),
      VoiceAssistantTranscriptDelta.make({ itemId: 'i', responseId: 'r', delta: 'lo' }),
      VoiceAssistantTranscriptFinal.make({ itemId: 'i', responseId: 'r', text: 'Hello there.' })
    ])

    expect(messages).toEqual([
      AssistantAgentMessage.make({
        parts: [AssistantTextPart.make({ content: 'Hello there.' })]
      })
    ])
    expect(state).toEqual({ ...emptyVoiceProjectionState, finalizedKeys: ['i'] })
  })

  it('keeps later items streaming when a mid-response item final arrives', () => {
    // One response, two output items: item_1's final must not wipe or
    // suppress item_2, and item_2's final must still project.
    const { messages } = project([
      VoiceAssistantTranscriptDelta.make({
        itemId: 'item_1',
        responseId: 'r',
        delta: 'First sentence.'
      }),
      VoiceAssistantTranscriptDelta.make({ itemId: 'item_2', responseId: 'r', delta: 'Second ' }),
      VoiceAssistantTranscriptFinal.make({
        itemId: 'item_1',
        responseId: 'r',
        text: 'First sentence.'
      }),
      VoiceAssistantTranscriptDelta.make({ itemId: 'item_2', responseId: 'r', delta: 'sentence.' }),
      VoiceAssistantTranscriptFinal.make({
        itemId: 'item_2',
        responseId: 'r',
        text: 'Second sentence.'
      })
    ])

    expect(messages).toEqual([
      AssistantAgentMessage.make({
        parts: [AssistantTextPart.make({ content: 'First sentence.' })]
      }),
      AssistantAgentMessage.make({
        parts: [AssistantTextPart.make({ content: 'Second sentence.' })]
      })
    ])
  })

  it('projects nothing for duplicate final transcript event families', () => {
    const { messages } = project([
      VoiceAssistantTranscriptDelta.make({ itemId: 'i', responseId: 'r', delta: 'Hello' }),
      VoiceAssistantTranscriptFinal.make({ itemId: 'i', responseId: 'r', text: 'Hello there.' }),
      VoiceAssistantTranscriptFinal.make({ itemId: 'i', responseId: 'r', text: 'Hello there.' })
    ])

    expect(messages).toEqual([
      AssistantAgentMessage.make({
        parts: [AssistantTextPart.make({ content: 'Hello there.' })]
      })
    ])
  })

  it('flushes the previous response when deltas switch response ids', () => {
    const { messages } = project([
      VoiceAssistantTranscriptDelta.make({
        itemId: 'i1',
        responseId: 'r1',
        delta: 'First answer.'
      }),
      VoiceAssistantTranscriptDelta.make({ itemId: 'i2', responseId: 'r2', delta: 'Second ' }),
      VoiceAssistantTranscriptDelta.make({ itemId: 'i2', responseId: 'r2', delta: 'answer.' }),
      VoiceAssistantTranscriptFinal.make({
        itemId: 'i2',
        responseId: 'r2',
        text: 'Second answer.'
      }),
      // Late final for the already-flushed first response must project nothing.
      VoiceAssistantTranscriptFinal.make({ itemId: 'i1', responseId: 'r1', text: 'First answer.' })
    ])

    expect(messages).toEqual([
      AssistantAgentMessage.make({ parts: [AssistantTextPart.make({ content: 'First answer.' })] }),
      AssistantAgentMessage.make({ parts: [AssistantTextPart.make({ content: 'Second answer.' })] })
    ])
  })

  it('flushes settled tool pairs before the assistant text without dangling calls', () => {
    const calls = VoiceToolCallsRequested.make({
      calls: [
        VoiceToolCall.make({ callId: 'call_1', name: 'web_search', argumentsJson: '{"q":"x"}' }),
        VoiceToolCall.make({ callId: 'call_2', name: 'web_fetch', argumentsJson: '{broken' })
      ]
    })

    const { messages } = project([
      calls,
      VoiceToolCallCompleted.make({ callId: 'call_1', output: '{"result":1}' }),
      VoiceToolCallFailed.make({ callId: 'call_2', message: 'fetch failed' }),
      VoiceAssistantTranscriptFinal.make({ itemId: 'i', responseId: 'r', text: 'Done.' })
    ])

    expect(messages).toHaveLength(4)
    expect(messages[0]).toEqual(
      AssistantAgentMessage.make({
        parts: [
          AssistantTextPart.make({ content: '' }),
          HostToolCallPart.make({
            call: ToolCall.make({ id: 'call_1', name: 'web_search', params: { q: 'x' } })
          }),
          HostToolCallPart.make({
            call: ToolCall.make({ id: 'call_2', name: 'web_fetch', params: '{broken' })
          })
        ]
      })
    )
    expect(messages[1]).toMatchObject({ toolCallId: 'call_1', content: '{"result":1}' })
    expect(messages[2]).toMatchObject({ toolCallId: 'call_2', isError: true })
    expect(messages[3]).toMatchObject({ parts: [{ content: 'Done.' }] })
    expect(Predicate.isTagged(validateNoDanglingHostToolCalls(messages), 'Valid')).toBe(true)
  })

  it('admits actual JSON null/false/0 and keeps finite overflow as the raw argument string', () => {
    expect(
      protocolToolCallFromVoice(
        VoiceToolCall.make({ callId: 'call_null', name: 'web_search', argumentsJson: 'null' })
      )
    ).toEqual(ToolCall.make({ id: 'call_null', name: 'web_search', params: null }))
    expect(
      protocolToolCallFromVoice(
        VoiceToolCall.make({ callId: 'call_false', name: 'web_search', argumentsJson: 'false' })
      )
    ).toEqual(ToolCall.make({ id: 'call_false', name: 'web_search', params: false }))
    expect(
      protocolToolCallFromVoice(
        VoiceToolCall.make({ callId: 'call_zero', name: 'web_search', argumentsJson: '0' })
      )
    ).toEqual(ToolCall.make({ id: 'call_zero', name: 'web_search', params: 0 }))
    expect(
      protocolToolCallFromVoice(
        VoiceToolCall.make({
          callId: 'call_object',
          name: 'web_search',
          argumentsJson: '{"n":0,"ok":false,"x":null}'
        })
      )
    ).toEqual(
      ToolCall.make({
        id: 'call_object',
        name: 'web_search',
        params: { n: 0, ok: false, x: null }
      })
    )
    // Raw JSON 1e999 parses to Infinity. Schema.Json requires finite numbers, so
    // projection keeps the independent raw argument string. Do not stringify Infinity.
    expect(
      protocolToolCallFromVoice(
        VoiceToolCall.make({ callId: 'call_overflow', name: 'web_fetch', argumentsJson: '1e999' })
      )
    ).toEqual(ToolCall.make({ id: 'call_overflow', name: 'web_fetch', params: '1e999' }))
  })

  it('keeps a raw nested non-finite argument document instead of a partially parsed object', () => {
    const raw = '{"n":1e999,"ok":false}'

    const call = protocolToolCallFromVoice(
      VoiceToolCall.make({ callId: 'nested-overflow', name: 'web_fetch', argumentsJson: raw })
    )

    expect(call.params).toBe(raw)
  })

  it('drops unsettled tool calls so interrupted sessions never persist dangling calls', () => {
    const { messages } = project([
      VoiceToolCallsRequested.make({
        calls: [VoiceToolCall.make({ callId: 'call_1', name: 'sandbox', argumentsJson: '{}' })]
      }),
      VoiceAssistantTranscriptDelta.make({ itemId: 'i', responseId: 'r', delta: 'Working on ' }),
      VoiceSessionClosed.make({ reason: 'data_channel_closed' })
    ])

    expect(messages).toEqual([
      AssistantAgentMessage.make({
        parts: [AssistantTextPart.make({ content: 'Working on ' })]
      })
    ])
    expect(Predicate.isTagged(validateNoDanglingHostToolCalls(messages), 'Valid')).toBe(true)
  })

  it('flushes partial drafts on interruption', () => {
    const { messages } = project([
      VoiceAssistantTranscriptDelta.make({ itemId: 'i', responseId: 'r', delta: 'Let me ch' }),
      VoiceInterrupted.make({ responseId: 'r' })
    ])

    expect(messages).toEqual([
      AssistantAgentMessage.make({ parts: [AssistantTextPart.make({ content: 'Let me ch' })] })
    ])
  })

  it('emits nothing for empty turns', () => {
    const { messages } = project([
      VoiceAssistantTranscriptFinal.make({ itemId: 'i', responseId: 'r', text: '  ' }),
      VoiceInterrupted.make({ responseId: 'r' }),
      VoiceSessionClosed.make({ reason: null })
    ])

    expect(messages).toEqual([])
  })
})

describe('voiceSeedTextsFromMessages', () => {
  it('maps user/assistant text and skips tool results', () => {
    const { messages } = project([
      VoiceUserTranscriptFinal.make({ itemId: 'i', text: 'Hi' }),
      VoiceToolCallsRequested.make({
        calls: [VoiceToolCall.make({ callId: 'call_1', name: 'web_search', argumentsJson: '{}' })]
      }),
      VoiceToolCallCompleted.make({ callId: 'call_1', output: '{"ok":1}' }),
      VoiceAssistantTranscriptFinal.make({ itemId: 'i', responseId: 'r', text: 'Hello!' })
    ])

    expect(voiceSeedTextsFromMessages(messages)).toEqual([
      { role: 'user', text: 'Hi' },
      { role: 'assistant', text: 'Hello!' }
    ])
  })

  it('seeds a note as user-role text holding its tag, never the user', () => {
    const note = NoteMessage.make({
      from: NoteFromAgent.make({ sessionId: 's1', name: 'Home' }),
      content: [TextPart.make({ text: 'Lunch ' }), TextPart.make({ text: 'at noon?' })]
    })

    expect(voiceSeedTextsFromMessages([note])).toEqual([
      {
        role: 'user',
        text: '<agent_message from="Home" session="s1">\nLunch at noon?\n</agent_message>'
      }
    ])
  })
})

describe('voice durable event ids', () => {
  it('sequences deterministic ids and de-dupes replays', () => {
    const event = VoiceUserTranscriptFinal.make({ itemId: 'i', text: 'Hi' })
    const first = sequenceVoiceEvent('voice:session_1', initialVoiceEventSequencerState, event)
    const second = sequenceVoiceEvent('voice:session_1', first.state, event)

    expect(first.stored.eventId).toBe('voice:session_1:0')
    expect(second.stored.eventId).toBe('voice:session_1:1')

    const deduped = dedupeStoredVoiceEvents([first.stored, first.stored, second.stored])

    expect(deduped.map(stored => stored.eventId)).toEqual([
      'voice:session_1:0',
      'voice:session_1:1'
    ])
  })
})

describe('voiceSeedTextsFromMessages authors', () => {
  it('prefixes user seeds with author display names when enabled', () => {
    const messages: ReadonlyArray<AgentMessage> = [
      UserMessage.make({ content: 'Do X', author: { displayName: 'Mike' } }),
      AssistantAgentMessage.make({
        parts: [AssistantTextPart.make({ content: 'On it.' })],
        author: { displayName: 'Agent' }
      }),
      UserMessage.make({ content: 'Actually do Y', author: { displayName: 'Elina' } }),
      UserMessage.make({ content: 'No author here' })
    ]

    expect(voiceSeedTextsFromMessages(messages, { includeAuthors: true })).toEqual([
      { role: 'user', text: 'Mike: Do X' },
      { role: 'assistant', text: 'On it.' },
      { role: 'user', text: 'Elina: Actually do Y' },
      { role: 'user', text: 'No author here' }
    ])
  })

  it('keeps seeds unprefixed by default', () => {
    const messages: ReadonlyArray<AgentMessage> = [
      UserMessage.make({ content: 'Do X', author: { displayName: 'Mike' } })
    ]

    expect(voiceSeedTextsFromMessages(messages)).toEqual([{ role: 'user', text: 'Do X' }])
  })
})
