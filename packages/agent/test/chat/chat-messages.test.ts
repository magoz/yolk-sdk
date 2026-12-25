import { describe, expect, it } from '@effect/vitest'
import {
  AgentAwaitingInput,
  AgentEnd,
  AgentRetry,
  AgentError,
  AgentStart,
  AssistantMessageEvent,
  AssistantAgentMessage,
  AssistantReasoningPart,
  AssistantTextPart,
  DocumentPart,
  HostToolCallPart,
  ImagePart,
  ProviderToolResult,
  QuestionAnswer,
  QuestionAnswered,
  QuestionOption,
  QuestionPrompt,
  QuestionRequest,
  QuestionRequested,
  QuestionResponse,
  TextPart,
  ToolCall,
  ToolExecutionCompleted,
  ToolExecutionStarted,
  ToolInputDelta,
  ToolInputStart,
  ToolInputEnd,
  BackgroundToolAccepted,
  ToolResult,
  ToolResultMessage,
  UserMessage,
  UserMessageEvent,
  inlineBase64Source,
  zeroAgentUsage,
  type AgentMessage
} from '@yolk-sdk/agent/protocol'
import { AgentToolRun } from '../../src/client/state.ts'
import {
  appendProtocolMessage,
  applyAgentEventToChatMessages,
  buildAgentChatMessages,
  deleteChatRound,
  DeleteChatRoundResult,
  editChatUserMessage,
  EditChatUserMessageResult,
  regenerateChatMessagesFrom,
  RegenerateChatMessagesResult,
  toAgentMessages,
  stepStartIndex
} from '../../src/chat/chat-messages.ts'
import { Option, Predicate } from 'effect'
import { type AgentChatMessage, AgentChatPart, ChatToolState } from '../../src/chat/chat-schemas.ts'

describe('agent chat messages', () => {
  it('preserves multipart user content for protocol replay', () => {
    const chatMessages: ReadonlyArray<AgentChatMessage> = [
      {
        id: 'message-0-user',
        roundId: 'turn-0',
        sequence: 0,
        role: 'user',
        parts: [
          AgentChatPart.Text({
            id: 'message-0-user-content',
            content: [
              TextPart.make({ text: 'describe this' }),
              ImagePart.make({ source: inlineBase64Source('abc'), mimeType: 'image/png' }),
              DocumentPart.make({
                source: inlineBase64Source('def='),
                mimeType: 'application/pdf',
                filename: 'brief.pdf'
              })
            ],
            state: 'done'
          })
        ]
      }
    ]

    expect(toAgentMessages(chatMessages)).toEqual([
      UserMessage.make({
        content: [
          TextPart.make({ text: 'describe this' }),
          ImagePart.make({ source: inlineBase64Source('abc'), mimeType: 'image/png' }),
          DocumentPart.make({
            source: inlineBase64Source('def='),
            mimeType: 'application/pdf',
            filename: 'brief.pdf'
          })
        ]
      })
    ])
  })

  it('orders reasoning, text, tool calls, drafts, and errors', () => {
    const call = ToolCall.make({
      id: 'call_1',
      name: 'web_fetch',
      params: { url: 'https://e.com' }
    })

    const messages = buildAgentChatMessages({
      messages: [
        UserMessage.make({ content: 'hi' }),
        AssistantAgentMessage.make({
          parts: [
            AssistantReasoningPart.make({ text: 'thinking' }),
            AssistantTextPart.make({ content: 'done' }),
            HostToolCallPart.make({ call })
          ]
        })
      ],
      userDraft: 'draft user',
      assistantDraft: 'draft assistant',
      reasoningDraft: 'draft reasoning',
      toolRuns: [],
      error: 'boom'
    })

    expect(messages.map(message => message.id)).toEqual([
      'message-0-user',
      'message-1-assistant',
      'draft-user',
      'draft-assistant',
      'error-message'
    ])
    expect(messages[1]?.parts.map(part => part._tag)).toEqual(['Reasoning', 'Text', 'ToolCall'])
    expect(messages[3]?.parts.map(part => part._tag)).toEqual(['Reasoning', 'Text'])
  })

  it('preserves tool state and hides matched tool result messages', () => {
    const call = ToolCall.make({
      id: 'call_1',
      name: 'web_fetch',
      params: { url: 'https://e.com' }
    })

    const result = ToolResult.make({
      toolCallId: call.id,
      content: 'Example Domain',
      isError: true,
      structuredContent: { title: 'Example Domain' }
    })

    const messages = buildAgentChatMessages({
      messages: [
        AssistantAgentMessage.make({
          parts: [AssistantTextPart.make({ content: '' }), HostToolCallPart.make({ call })]
        }),
        ToolResultMessage.make({
          toolCallId: call.id,
          content: result.content,
          isError: result.isError,
          structuredContent: result.structuredContent
        })
      ],
      userDraft: '',
      assistantDraft: '',
      reasoningDraft: '',
      toolRuns: [AgentToolRun.Completed({ call, result, startedAtMs: 10, endedAtMs: 25 })],
      error: null
    })

    expect(messages).toHaveLength(1)
    expect(messages[0]?.parts).toEqual([
      AgentChatPart.Text({ id: 'message-0-assistant-text-0', content: '', state: 'done' }),
      AgentChatPart.ToolCall({
        id: 'message-0-tool-call-call_1',
        call,
        state: ChatToolState.Completed({ result, startedAtMs: 10, endedAtMs: 25 })
      })
    ])
  })

  // A provider error that cuts a call's streamed input is retried (#514): the retried attempt's
  // input is superseded at `AgentRetry`, so a retry with a new call shows that call alone.
  it('drops a cut call’s streamed input at its retry, leaving only the new call', () => {
    const events = [
      ToolInputStart.make({ id: 'call_1', name: 'lookup' }),
      ToolInputDelta.make({ id: 'call_1', delta: '{"q":' }),
      AgentRetry.make({ attempt: 1, reason: 'overloaded', delayMs: 0, message: 'busy' }),
      ToolInputStart.make({ id: 'call_2', name: 'lookup' }),
      ToolInputDelta.make({ id: 'call_2', delta: '{"q":"x"}' })
    ]

    const messages = events.reduce<ReadonlyArray<AgentChatMessage>>(
      (current, event) => applyAgentEventToChatMessages(current, event),
      []
    )

    expect(
      messages.flatMap(message =>
        message.parts.flatMap(part =>
          Predicate.isTagged(part, 'ToolCall') ? [[part.call.id, part.state]] : []
        )
      )
    ).toEqual([['call_2', ChatToolState.InputStreaming({ input: '{"q":"x"}' })]])
  })

  it('renders streamed tool input and provider-completed tools', () => {
    const call = ToolCall.make({
      id: 'call_1',
      name: 'web_fetch',
      params: { url: 'https://e.com' }
    })

    const streamingCall = ToolCall.make({ id: call.id, name: call.name, params: {} })
    const result = ToolResult.make({ toolCallId: call.id, content: 'Example Domain' })

    const inputStarted = applyAgentEventToChatMessages(
      [],
      ToolInputStart.make({ id: call.id, name: call.name })
    )

    const inputUpdated = applyAgentEventToChatMessages(
      inputStarted,
      ToolInputDelta.make({ id: call.id, delta: '{"url":"https://e.com"}' })
    )

    expect(inputUpdated).toEqual([
      {
        id: 'message-0-assistant',
        roundId: 'turn-0',
        sequence: 0,
        role: 'assistant',
        parts: [
          AgentChatPart.ToolCall({
            id: `message-0-tool-call-${call.id}`,
            call: streamingCall,
            state: ChatToolState.InputStreaming({ input: '{"url":"https://e.com"}' })
          })
        ]
      }
    ])

    const providerCompleted = applyAgentEventToChatMessages(
      inputUpdated,
      ProviderToolResult.make({ call, result })
    )

    expect(providerCompleted[0]?.parts[0]).toEqual(
      AgentChatPart.ToolCall({
        id: `message-0-tool-call-${call.id}`,
        call,
        state: ChatToolState.ProviderCompleted({ result })
      })
    )
  })

  it('groups same-step sibling tool calls while a tool batch is open', () => {
    const firstCall = ToolCall.make({ id: 'call_1', name: 'sleep', params: { seconds: 1 } })
    const secondCall = ToolCall.make({ id: 'call_2', name: 'sleep', params: { seconds: 1 } })
    const firstReady = applyAgentEventToChatMessages([], ToolInputEnd.make({ call: firstCall }))

    const firstRunning = applyAgentEventToChatMessages(
      firstReady,
      ToolExecutionStarted.make({ call: firstCall }),
      { nowMs: 1000 }
    )

    const secondReady = applyAgentEventToChatMessages(
      firstRunning,
      ToolInputEnd.make({ call: secondCall })
    )

    expect(secondReady).toEqual([
      {
        id: 'message-0-assistant',
        roundId: 'turn-0',
        sequence: 0,
        role: 'assistant',
        parts: [
          AgentChatPart.ToolCall({
            id: 'message-0-tool-call-call_1',
            call: firstCall,
            state: ChatToolState.Running({ startedAtMs: 1000 })
          }),
          AgentChatPart.ToolCall({
            id: 'message-0-tool-call-call_2',
            call: secondCall,
            state: ChatToolState.Called()
          })
        ]
      }
    ])
  })

  it('keeps later tool calls separate after previous tool state is terminal', () => {
    const firstCall = ToolCall.make({ id: 'call_1', name: 'sleep', params: { seconds: 1 } })
    const secondCall = ToolCall.make({ id: 'call_2', name: 'sleep', params: { seconds: 1 } })
    const result = ToolResult.make({ toolCallId: firstCall.id, content: 'done' })
    const firstReady = applyAgentEventToChatMessages([], ToolInputEnd.make({ call: firstCall }))

    const firstRunning = applyAgentEventToChatMessages(
      firstReady,
      ToolExecutionStarted.make({ call: firstCall, createdAtMs: 1000 })
    )

    const firstCompleted = applyAgentEventToChatMessages(
      firstRunning,
      ToolExecutionCompleted.make({ call: firstCall, result, createdAtMs: 1500 })
    )

    const secondReady = applyAgentEventToChatMessages(
      firstCompleted,
      ToolInputEnd.make({ call: secondCall })
    )

    expect(secondReady.map(message => message.parts.map(part => part._tag))).toEqual([
      ['ToolCall'],
      ['ToolCall']
    ])
    expect(secondReady[0]?.parts[0]).toEqual(
      AgentChatPart.ToolCall({
        id: 'message-0-tool-call-call_1',
        call: firstCall,
        state: ChatToolState.Completed({ result, startedAtMs: 1000, endedAtMs: 1500 })
      })
    )
    expect(secondReady[1]?.parts[0]).toEqual(
      AgentChatPart.ToolCall({
        id: 'message-2-tool-call-call_2',
        call: secondCall,
        state: ChatToolState.Called()
      })
    )
  })

  it('renders pending and answered question tool states', () => {
    const call = ToolCall.make({ id: 'call_question', name: 'question', params: {} })

    const request = QuestionRequest.make({
      requestId: 'question:call_question',
      toolCallId: call.id,
      call,
      questions: [
        QuestionPrompt.make({
          id: 'choice',
          prompt: 'Pick one',
          options: [QuestionOption.make({ id: 'a', label: 'A' })]
        })
      ]
    })

    const response = QuestionResponse.make({
      requestId: request.requestId,
      toolCallId: call.id,
      outcome: 'answered',
      source: 'user',
      answers: [QuestionAnswer.make({ questionId: 'choice', optionIds: ['a'] })]
    })

    const requested = applyAgentEventToChatMessages([], QuestionRequested.make({ request }))
    const answered = applyAgentEventToChatMessages(requested, QuestionAnswered.make({ response }))

    expect(requested[0]?.parts[0]).toEqual(
      AgentChatPart.ToolCall({
        id: `message-0-tool-call-${call.id}`,
        call,
        state: ChatToolState.QuestionRequested({ request })
      })
    )
    expect(answered[0]?.parts[0]).toEqual(
      AgentChatPart.ToolCall({
        id: `message-0-tool-call-${call.id}`,
        call,
        state: ChatToolState.QuestionAnswered({ response, request })
      })
    )
    const resultMessage = toAgentMessages(answered).at(-1)

    if (resultMessage?._tag !== 'ToolResult') {
      throw new Error('Expected question tool result message')
    }

    expect(resultMessage).toMatchObject({
      toolCallId: call.id,
      content:
        "User has answered your question: Pick one: A. Continue with the user's answers in mind."
    })
    expect(resultMessage.structuredContent).toStrictEqual({
      type: 'question_response',
      outcome: 'answered',
      source: 'user',
      answers: [{ questionId: 'choice', optionIds: ['a'] }]
    })
  })

  it('preserves question request after repeated answer events', () => {
    const call = ToolCall.make({ id: 'call_question', name: 'question', params: {} })

    const request = QuestionRequest.make({
      requestId: 'question:call_question',
      toolCallId: call.id,
      call,
      questions: [QuestionPrompt.make({ id: 'choice', prompt: 'Pick one' })]
    })

    const response = QuestionResponse.make({
      requestId: request.requestId,
      toolCallId: call.id,
      outcome: 'answered',
      source: 'user'
    })

    const requested = applyAgentEventToChatMessages([], QuestionRequested.make({ request }))
    const answered = applyAgentEventToChatMessages(requested, QuestionAnswered.make({ response }))
    const repeated = applyAgentEventToChatMessages(answered, QuestionAnswered.make({ response }))

    expect(repeated[0]?.parts[0]).toEqual(
      AgentChatPart.ToolCall({
        id: `message-0-tool-call-${call.id}`,
        call,
        state: ChatToolState.QuestionAnswered({ response, request })
      })
    )
  })

  it('finalizes assistant messages when awaiting input', () => {
    const assistant = AssistantAgentMessage.make({
      parts: [AssistantTextPart.make({ content: 'ok' })]
    })

    const messages = applyAgentEventToChatMessages(
      [],
      AgentAwaitingInput.make({
        requests: [
          QuestionRequest.make({
            requestId: 'question:call_1',
            toolCallId: 'call_1',
            call: ToolCall.make({ id: 'call_1', name: 'question', params: {} }),
            questions: [QuestionPrompt.make({ id: 'choice', prompt: 'Pick one' })]
          })
        ],
        messages: [assistant],
        steps: 1,
        usage: zeroAgentUsage
      })
    )

    expect(messages[0]?.parts).toEqual([
      AgentChatPart.Text({ id: 'message-0-assistant-text-0', content: 'ok', state: 'done' })
    ])
  })

  it('deletes whole rounds from any message in the round', () => {
    const messages = buildAgentChatMessages({
      messages: [
        UserMessage.make({ content: 'one' }),
        AssistantAgentMessage.make({ parts: [AssistantTextPart.make({ content: 'first' })] }),
        UserMessage.make({ content: 'two' }),
        AssistantAgentMessage.make({ parts: [AssistantTextPart.make({ content: 'second' })] })
      ],
      userDraft: '',
      assistantDraft: '',
      reasoningDraft: '',
      toolRuns: [],
      error: null
    })

    const deleted = deleteChatRound(messages, 'message-1-assistant')

    expect(deleted).toEqual(
      DeleteChatRoundResult.Deleted({
        roundStartMessageId: 'message-0-user',
        deletedMessageIds: ['message-0-user', 'message-1-assistant'],
        messages: messages.slice(2)
      })
    )
  })

  it('truncates transcript for regeneration by target role', () => {
    const messages = buildAgentChatMessages({
      messages: [
        UserMessage.make({ content: 'one' }),
        AssistantAgentMessage.make({ parts: [AssistantTextPart.make({ content: 'first' })] }),
        UserMessage.make({ content: 'two' }),
        AssistantAgentMessage.make({ parts: [AssistantTextPart.make({ content: 'second' })] })
      ],
      userDraft: '',
      assistantDraft: '',
      reasoningDraft: '',
      toolRuns: [],
      error: null
    })

    expect(regenerateChatMessagesFrom(messages, 'message-2-user')).toEqual(
      RegenerateChatMessagesResult.Regenerated({
        messages: messages.slice(0, 3)
      })
    )
    expect(regenerateChatMessagesFrom(messages, 'message-3-assistant')).toEqual(
      RegenerateChatMessagesResult.Regenerated({
        messages: messages.slice(0, 3)
      })
    )
  })

  it('edits a user message and truncates following messages', () => {
    const messages = buildAgentChatMessages({
      messages: [
        UserMessage.make({ content: 'one' }),
        AssistantAgentMessage.make({ parts: [AssistantTextPart.make({ content: 'first' })] }),
        UserMessage.make({ content: 'two' }),
        AssistantAgentMessage.make({ parts: [AssistantTextPart.make({ content: 'second' })] })
      ],
      userDraft: '',
      assistantDraft: '',
      reasoningDraft: '',
      toolRuns: [],
      error: null
    })

    expect(editChatUserMessage(messages, 'message-2-user', 'updated')).toEqual(
      EditChatUserMessageResult.Edited({
        messageId: 'message-2-user',
        messages: [
          messages[0],
          messages[1],
          {
            id: 'message-2-user',
            roundId: 'turn-2',
            sequence: 2,
            role: 'user',
            parts: [
              AgentChatPart.Text({
                id: 'message-2-user-text',
                content: 'updated',
                state: 'done'
              })
            ]
          }
        ]
      })
    )
    expect(editChatUserMessage(messages, 'message-3-assistant', 'updated')).toEqual(
      EditChatUserMessageResult.NotUserMessage()
    )
  })

  it('appends with monotonic message ids after deletion', () => {
    const messages = buildAgentChatMessages({
      messages: [
        UserMessage.make({ content: 'one' }),
        AssistantAgentMessage.make({ parts: [AssistantTextPart.make({ content: 'first' })] }),
        UserMessage.make({ content: 'two' })
      ],
      userDraft: '',
      assistantDraft: '',
      reasoningDraft: '',
      toolRuns: [],
      error: null
    })

    const deleted = deleteChatRound(messages, 'message-0-user')

    if (!Predicate.isTagged(deleted, 'Deleted')) {
      throw new Error('Expected deleted round')
    }

    expect(appendProtocolMessage(deleted.messages, UserMessage.make({ content: 'three' }))).toEqual(
      [
        messages[2],
        {
          id: 'message-3-user',
          roundId: 'turn-3',
          sequence: 3,
          role: 'user',
          parts: [
            AgentChatPart.Text({ id: 'message-3-user-text', content: 'three', state: 'done' })
          ]
        }
      ]
    )
  })

  it('omits envelope and tool-result optionals while preserving JSON key order when present', () => {
    const omittedUser = appendProtocolMessage([], UserMessage.make({ content: 'hi' }))[0]

    if (omittedUser === undefined) {
      expect.fail('Expected omitted-envelope user chat message')
    }

    const presentUser = appendProtocolMessage(
      [],
      UserMessage.make({
        content: 'hi',
        createdAtMs: 9,
        author: { displayName: 'Ada' },
        annotations: { topic: 'invoice' }
      })
    )[0]

    if (presentUser === undefined) {
      expect.fail('Expected present-envelope user chat message')
    }

    expect(Object.keys(omittedUser)).toEqual(['id', 'roundId', 'sequence', 'role', 'parts'])
    expect(Object.hasOwn(omittedUser, 'createdAtMs')).toBe(false)
    expect(Object.keys(presentUser)).toEqual([
      'id',
      'roundId',
      'sequence',
      'role',
      'createdAtMs',
      'author',
      'annotations',
      'parts'
    ])
    expect(
      JSON.stringify({
        createdAtMs: presentUser.createdAtMs,
        author: presentUser.author,
        annotations: presentUser.annotations
      })
    ).toBe('{"createdAtMs":9,"author":{"displayName":"Ada"},"annotations":{"topic":"invoice"}}')

    const call = ToolCall.make({ id: 'call_omit', name: 'web_fetch', params: {} })

    const omittedResult = buildAgentChatMessages({
      messages: [
        AssistantAgentMessage.make({ parts: [HostToolCallPart.make({ call })] }),
        ToolResultMessage.make({ toolCallId: call.id, content: 'ok' })
      ],
      userDraft: '',
      assistantDraft: '',
      reasoningDraft: '',
      toolRuns: [],
      error: null
    })

    const presentResult = buildAgentChatMessages({
      messages: [
        AssistantAgentMessage.make({ parts: [HostToolCallPart.make({ call })] }),
        ToolResultMessage.make({
          toolCallId: call.id,
          content: 'ok',
          isError: true,
          structuredContent: { code: 'x' }
        })
      ],
      userDraft: '',
      assistantDraft: '',
      reasoningDraft: '',
      toolRuns: [],
      error: null
    })

    const acceptedResult = buildAgentChatMessages({
      messages: [
        AssistantAgentMessage.make({ parts: [HostToolCallPart.make({ call })] }),
        ToolResultMessage.make({
          toolCallId: call.id,
          content: 'ok',
          acceptance: BackgroundToolAccepted.make({ version: 1, executionId: 'owner:work' })
        })
      ],
      userDraft: '',
      assistantDraft: '',
      reasoningDraft: '',
      toolRuns: [],
      error: null
    })

    const omittedMessage = omittedResult[0]
    const presentMessage = presentResult[0]
    const acceptedMessage = acceptedResult[0]

    if (
      omittedMessage === undefined ||
      presentMessage === undefined ||
      acceptedMessage === undefined
    ) {
      expect.fail('Expected assistant chat messages for tool-result projection')
    }

    const omittedTool = omittedMessage.parts.find(part => Predicate.isTagged(part, 'ToolCall'))
    const presentTool = presentMessage.parts.find(part => Predicate.isTagged(part, 'ToolCall'))
    const acceptedTool = acceptedMessage.parts.find(part => Predicate.isTagged(part, 'ToolCall'))

    if (
      omittedTool === undefined ||
      presentTool === undefined ||
      acceptedTool === undefined ||
      !Predicate.isTagged(omittedTool, 'ToolCall') ||
      !Predicate.isTagged(presentTool, 'ToolCall') ||
      !Predicate.isTagged(acceptedTool, 'ToolCall')
    ) {
      expect.fail('Expected tool parts')
    }

    if (
      !Predicate.isTagged(omittedTool.state, 'Completed') ||
      !Predicate.isTagged(presentTool.state, 'Completed')
    ) {
      expect.fail('Expected completed tool state')
    }

    if (!Predicate.isTagged(acceptedTool.state, 'Accepted')) {
      expect.fail('Expected accepted tool state')
    }

    expect(Object.keys(omittedTool.state.result)).toEqual(['toolCallId', 'content'])
    expect(Object.hasOwn(omittedTool.state.result, 'isError')).toBe(false)
    expect(Object.hasOwn(omittedTool.state.result, 'acceptance')).toBe(false)
    expect(JSON.stringify(omittedTool.state.result)).toBe(
      '{"toolCallId":"call_omit","content":"ok"}'
    )
    expect(Object.keys(presentTool.state.result)).toEqual([
      'toolCallId',
      'content',
      'isError',
      'structuredContent'
    ])
    expect(Object.keys(acceptedTool.state.result)).toEqual(['toolCallId', 'content', 'acceptance'])
    expect(acceptedTool.state.result.acceptance).toEqual(
      BackgroundToolAccepted.make({ version: 1, executionId: 'owner:work' })
    )
  })

  it('starts a step after the latest message holding its anchor id', () => {
    // Ids are unique in a chat the projection builds; one rebuilt from elsewhere may repeat one.
    const message = (id: string, sequence: number): AgentChatMessage => ({
      id,
      roundId: 'turn-0',
      sequence,
      role: 'assistant',
      parts: []
    })

    const repeated = [message('a', 0), message('b', 1), message('a', 2), message('c', 3)]

    // An anchor is the chat's last message when recorded: the latest with the id wins.
    expect(stepStartIndex(repeated, Option.some('a'))).toBe(3)
    expect(stepStartIndex(repeated, Option.some('b'))).toBe(2)
  })

  describe("a terminal's appended turn messages (#447)", () => {
    const ask = (messages: ReadonlyArray<AgentChatMessage>, content: string) =>
      applyAgentEventToChatMessages(
        messages,
        UserMessageEvent.make({ message: UserMessage.make({ content }) })
      )

    const answered = (content: string, ...calls: ReadonlyArray<ToolCall>) =>
      AssistantAgentMessage.make({
        parts: [
          AssistantTextPart.make({ content }),
          ...calls.map(call => HostToolCallPart.make({ call }))
        ]
      })

    const call = (id: string) => ToolCall.make({ id, name: 'search', params: { id } })

    const result = (id: string) =>
      ToolResultMessage.make({ toolCallId: id, content: `found ${id}` })

    // A chat that already holds a step with an answer, then a question with none.
    const chat = () =>
      ask(
        applyAgentEventToChatMessages(
          ask([], 'earlier'),
          AssistantMessageEvent.make({ message: answered('old') })
        ),
        'second'
      )

    const toolStates = (messages: ReadonlyArray<AgentChatMessage>) =>
      messages.flatMap(message =>
        message.parts.flatMap(part =>
          Predicate.isTagged(part, 'ToolCall')
            ? [
                {
                  callId: part.call.id,
                  state: part.state._tag,
                  result: Predicate.isTagged(part.state, 'Completed')
                    ? part.state.result.content
                    : undefined
                }
              ]
            : []
        )
      )

    const request = QuestionRequest.make({
      requestId: 'question:q',
      toolCallId: 'q',
      call: call('q'),
      questions: [QuestionPrompt.make({ id: 'choice', prompt: 'Go on?' })]
    })

    for (const [name, last, terminal, states] of [
      [
        'AgentEnd',
        answered('done'),
        (messages: ReadonlyArray<AgentMessage>) =>
          AgentEnd.make({ messages, steps: 2, usage: zeroAgentUsage }),
        [{ callId: 'c', state: 'Completed', result: 'found c' }]
      ],
      [
        'AgentAwaitingInput',
        answered('asking', call('q')),
        (messages: ReadonlyArray<AgentMessage>) =>
          AgentAwaitingInput.make({
            requests: [request],
            messages,
            steps: 2,
            usage: zeroAgentUsage
          }),
        [
          { callId: 'c', state: 'Completed', result: 'found c' },
          { callId: 'q', state: 'QuestionRequested', result: undefined }
        ]
      ]
    ] as const) {
      it(`pairs a tool result with its call (${name})`, () => {
        const turnMessages = [answered('looking', call('c')), result('c'), last]
        const before = chat()
        const ended = applyAgentEventToChatMessages(before, terminal(turnMessages))
        const appended = ended.slice(before.length)

        expect(toolStates(appended)).toEqual(states)
        expect(appended.map(message => message.role)).toEqual(['assistant', 'assistant'])
        expect(toAgentMessages(appended)).toEqual(turnMessages)
      })
    }

    it("never pairs a call with another call's result at a start that aliases its slot", () => {
      // Two questions: the appended messages start at sequence 2, the second call's input index.
      const before = ask(ask([], 'first'), 'second')

      expect(before.map(message => message.sequence)).toEqual([0, 1])

      const messages = [
        answered('a', call('a')),
        result('a'),
        answered('b', call('b')),
        result('b')
      ]

      const ended = applyAgentEventToChatMessages(
        before,
        AgentEnd.make({ messages, steps: 2, usage: zeroAgentUsage })
      )

      const appended = ended.slice(before.length)

      expect(toolStates(appended)).toEqual([
        { callId: 'a', state: 'Completed', result: 'found a' },
        { callId: 'b', state: 'Completed', result: 'found b' }
      ])
      expect(appended.every(message => message.role === 'assistant')).toBe(true)
      expect(toAgentMessages(appended)).toEqual(messages)
    })

    it('joins the question’s round, never a trailing error message', () => {
      const failed = applyAgentEventToChatMessages(
        ask([], 'question'),
        AgentError.make({ code: 'provider_error', message: 'boom', retryable: true })
      )

      expect(failed.at(-1)?.roundId).toBe('error-turn')

      const ended = applyAgentEventToChatMessages(
        failed,
        AgentEnd.make({ messages: [answered('answer')], steps: 1, usage: zeroAgentUsage })
      )

      expect(ended.at(-1)?.roundId).toBe(failed[0]?.roundId)
    })

    it('keeps a leading instruction message with the chat’s last message', () => {
      const instruction = UserMessage.make({ content: 'be brief', instruction: { key: 'tone' } })
      const before = chat()

      const ended = applyAgentEventToChatMessages(
        before,
        AgentEnd.make({
          messages: [instruction, answered('answer')],
          steps: 1,
          usage: zeroAgentUsage
        })
      )

      expect(ended.length).toBe(before.length + 1)
      expect(ended[before.length - 1]?.instructionsAfter).toEqual([instruction])
      expect(toAgentMessages(ended).slice(-2)).toEqual([instruction, answered('answer')])
    })

    it('keeps leading instructions when the next terminal clears an earlier error', () => {
      const instruction = UserMessage.make({ content: 'be brief', instruction: { key: 'tone' } })

      const failed = applyAgentEventToChatMessages(
        ask([], 'question'),
        AgentError.make({ code: 'provider_error', message: 'boom', retryable: true })
      )

      const ended = applyAgentEventToChatMessages(
        failed,
        AgentEnd.make({
          messages: [instruction, instruction, answered('answer')],
          steps: 1,
          usage: zeroAgentUsage
        })
      )

      // Several leading instructions all go to the question, never the error message.
      expect(ended[0]?.instructionsAfter).toEqual([instruction, instruction])
      expect(ended.map(message => message.role)).toEqual(['user', 'assistant'])
      expect(ended[1]?.instructionsAfter).toBeUndefined()

      // The next turn's start also keeps the instructions.
      const restarted = applyAgentEventToChatMessages(ended, AgentStart.make({}))

      expect(toAgentMessages(restarted)).toEqual([
        UserMessage.make({ content: 'question' }),
        instruction,
        instruction,
        answered('answer')
      ])
    })

    it('reads a large chat once per terminal, not once per turn message', () => {
      const history = Array.from({ length: 2_000 }, (_, index): AgentChatMessage => ({
        id: `history-${index}`,
        roundId: `history-turn-${index}`,
        sequence: index,
        role: index % 2 === 0 ? 'user' : 'assistant',
        parts: [AgentChatPart.Text({ id: `history-text-${index}`, content: 'x', state: 'done' })]
      }))

      const before = ask(history, 'question')
      const turnMessages = Array.from({ length: 200 }, (_, index) => answered(`answer ${index}`))
      const iterate = Array.prototype[Symbol.iterator]
      let passes = 0

      // Counts iterator passes (spread, for-of) over arrays at least as long as the chat: each copy
      // or scan through the iterator. Indexed loops and `slice`/`map` copies are not counted.
      // Restored before any assertion.
      Array.prototype[Symbol.iterator] = function (this: Array<unknown>) {
        if (this.length >= before.length) passes += 1

        return iterate.call(this)
      }

      const ended = (() => {
        try {
          return applyAgentEventToChatMessages(
            before,
            AgentEnd.make({ messages: turnMessages, steps: 200, usage: zeroAgentUsage })
          )
        } finally {
          Array.prototype[Symbol.iterator] = iterate
        }
      })()

      expect(ended.length).toBe(before.length + 200)
      expect(new Set(ended.map(message => message.id)).size).toBe(ended.length)
      expect(ended.slice(before.length).every(m => m.roundId === before.at(-1)?.roundId)).toBe(true)
      // A few iterator passes over the chat, whatever the turn messages (it was one per message).
      expect(passes).toBeLessThan(10)
    })
  })

  it("appends a terminal's turn messages after the chat, in the current step (#447)", () => {
    const history = applyAgentEventToChatMessages(
      applyAgentEventToChatMessages(
        [],
        UserMessageEvent.make({ message: UserMessage.make({ content: 'earlier' }) })
      ),
      AssistantMessageEvent.make({
        message: AssistantAgentMessage.make({ parts: [AssistantTextPart.make({ content: 'old' })] })
      })
    )

    const asked = applyAgentEventToChatMessages(
      history,
      UserMessageEvent.make({ message: UserMessage.make({ content: 'second' }) })
    )

    // The terminal commits answers the chat never showed: the chat appends them.
    const ended = applyAgentEventToChatMessages(
      asked,
      AgentEnd.make({
        messages: [
          AssistantAgentMessage.make({ parts: [AssistantTextPart.make({ content: 'one' })] }),
          AssistantAgentMessage.make({ parts: [AssistantTextPart.make({ content: 'two' })] })
        ],
        steps: 2,
        usage: zeroAgentUsage
      })
    )

    const ids = ended.map(message => message.id)

    expect(new Set(ids).size).toBe(ids.length)
    expect(ended.map(message => message.sequence)).toEqual([0, 1, 2, 3, 4])

    const question = ended[2]

    expect(question?.role).toBe('user')
    expect(ended.slice(3).map(message => message.roundId)).toEqual([
      question?.roundId,
      question?.roundId
    ])

    // Deleting the question's round removes its answers; deleting the earlier round keeps them.
    const deleted = deleteChatRound(ended, question?.id ?? '')

    expect(Predicate.isTagged(deleted, 'Deleted') ? deleted.messages.map(m => m.id) : []).toEqual(
      ids.slice(0, 2)
    )

    const earlier = deleteChatRound(ended, ids[0] ?? '')

    expect(Predicate.isTagged(earlier, 'Deleted') ? earlier.messages.map(m => m.id) : []).toEqual(
      ids.slice(2)
    )
  })
})
