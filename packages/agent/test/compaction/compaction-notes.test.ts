import { describe, expect, it } from '@effect/vitest'
import {
  AssistantAgentMessage,
  AssistantTextPart,
  HostToolCallPart,
  NoteFromAgent,
  NoteFromSubagent,
  NoteMessage,
  ToolCall,
  ToolResultMessage,
  UserMessage,
  noteContent
} from '@yolk-sdk/agent/protocol'
import {
  estimateAgentMessageTokens,
  formatAgentMessagesForCompaction,
  isCompactionCheckpointMessage,
  makeCompactionCheckpointText,
  planWindowCompaction,
  previewAgentMessage,
  windowTailStartIndex
} from '../../src/compaction'

// ADR 0023: summaries attribute a note to its sender, never to the user.

const note = NoteMessage.make({
  from: NoteFromSubagent.make({
    toolCallId: 'toolu_1',
    parentTurnId: 'run_1',
    title: 'Write like me',
    status: 'completed'
  }),
  content: 'Found three drafts.'
})

describe('compaction with notes', () => {
  it('formats a note as its sender reporting, never as the user', () => {
    const text = formatAgentMessagesForCompaction([
      UserMessage.make({ content: 'Draft it.' }),
      note
    ])

    expect(text).toBe(
      '[User]: Draft it.\n\n[Subagent "Write like me" reported (completed)]: Found three drafts.'
    )
  })

  it('previews a note by its sender', () => {
    expect(
      previewAgentMessage(
        NoteMessage.make({
          from: NoteFromAgent.make({ sessionId: 's1', name: 'Home' }),
          content: 'Lunch?'
        })
      )
    ).toBe('Agent "Home" wrote: Lunch?')
  })

  it('never takes a note for a compaction checkpoint', () => {
    const checkpoint = makeCompactionCheckpointText({ summary: 's', recent: 'r' })

    expect(isCompactionCheckpointMessage(UserMessage.make({ content: checkpoint }))).toBe(true)
    expect(
      isCompactionCheckpointMessage(NoteMessage.make({ from: note.from, content: checkpoint }))
    ).toBe(false)
  })

  it('estimates a note as the tag the provider reads', () => {
    const options = { charactersPerToken: 1, messageOverheadTokens: 0 }

    expect(estimateAgentMessageTokens(note, options)).toBe(
      estimateAgentMessageTokens(UserMessage.make({ content: noteContent(note) }), options)
    )
  })

  it('never starts the kept tail inside a tool-result window holding a note', () => {
    const call = ToolCall.make({ id: 'call_1', name: 'search', params: {} })

    const messages = [
      UserMessage.make({ content: 'one' }),
      AssistantAgentMessage.make({ parts: [AssistantTextPart.make({ content: 'two' })] }),
      UserMessage.make({ content: 'three' }),
      AssistantAgentMessage.make({ parts: [HostToolCallPart.make({ call })] }),
      note,
      ToolResultMessage.make({ toolCallId: call.id, content: 'ok' })
    ]

    expect(windowTailStartIndex(messages, 2)).toBe(3)

    // Outside a window a note may start the tail.
    expect(windowTailStartIndex([...messages, note], 1)).toBe(6)
  })

  it('backs up to the first message rather than orphan a window that starts there', () => {
    const call = ToolCall.make({ id: 'call_1', name: 'search', params: {} })

    const messages = [
      AssistantAgentMessage.make({ parts: [HostToolCallPart.make({ call })] }),
      note,
      ToolResultMessage.make({ toolCallId: call.id, content: 'ok' })
    ]

    expect(windowTailStartIndex(messages, 1)).toBe(0)
    expect(
      planWindowCompaction(messages, { thresholdTokens: 0, tailMessageCount: 1, minMessages: 1 })
    ).toMatchObject({ _tag: 'Skip', reason: 'empty_window' })
  })
})
