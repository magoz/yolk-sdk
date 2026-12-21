import { Effect, Predicate, Ref, Stream } from 'effect'
import { describe, expect, it } from '@effect/vitest'
import {
  AssistantAgentMessage,
  AgentUsage,
  AssistantReasoningPart,
  SignedReasoningReplay,
  AssistantTextPart,
  DocumentPart,
  InlineBase64AttachmentSource,
  NoteMessage,
  NoteFromAgent,
  HostToolCallPart,
  ProviderToolCallPart,
  ProviderToolResultPart,
  ProviderErrorInfo,
  TextPart,
  ToolCall,
  ToolResult,
  ToolResultMessage,
  UserMessage,
  type AgentMessage
} from '@yolk-sdk/agent/protocol'
import {
  ContextTransformer,
  LLMError,
  LLMReasoningReplay,
  LLMTextDelta,
  LLMToolInputStart,
  LLMUsage,
  type LLMEvent,
  type LLMProviderError,
  type LLMRequest
} from '@yolk-sdk/agent/loop'
import {
  compactWindowMessages,
  compactionTargets,
  compactionSummarySourceMessages,
  contextBudgetStatus,
  contextBudgetUsageRatio,
  estimateAgentMessagesTokens,
  estimateAgentMessageTokens,
  formatAgentMessageForCompaction,
  formatAgentMessagesForCompaction,
  isCompactionCheckpointText,
  makeCompactionCheckpointMessage,
  makeCompactionCheckpointText,
  makeCompactionTranscript,
  makeContextOverflowRetryProvider,
  makeContextBudget,
  makePreviewSummaryMessage,
  makeWindowCompactionTransformer,
  planWindowCompaction,
  windowTailStartIndex
} from '../../src/compaction'
import { ContextOverflowRetryCompactionResult } from '../../src/compaction/retry.ts'

const user = (content: string) => UserMessage.make({ content })

describe('bounded compaction', () => {
  it('shortens whole exchanges oldest first and refuses a budget the newest cannot fit', () => {
    const pair = (id: string) => [
      toolCallingAssistant(),
      ToolResultMessage.make({ toolCallId: id, content: 'a'.repeat(1_000), isError: true })
    ]

    const render = makeCompactionTranscript({
      messages: [user('original'), ...pair('old'), user('latest'), ...pair('new')],
      estimate: text => text.length,
      previousRecent: 'earlier checkpoint detail'
    })

    const first = render(1_600)
    expect(first?.previousRecent).toBe('earlier checkpoint detail')
    expect(first?.history).toContain(`[Tool error old]: ${'a'.repeat(256)}\n[truncated]`)
    expect(first?.history).toContain(`[Tool error new]: ${'a'.repeat(1_000)}`)
    expect(render(250)?.history).toContain('[Tool error old]: [omitted]')
    expect(render(80)?.history).toBe('[User]: original\n\n[User]: latest')
    expect(render(50)?.history).toContain('[User]: latest')
    expect(render(10)).toBeUndefined()
  })

  it('keeps both ends of a long task even if its text resembles tool output', () => {
    const render = makeCompactionTranscript({
      messages: [user(`start\n\n[Tool result 1]: ${'😀'.repeat(2_000)}end`)],
      estimate: text => text.length
    })

    const text = render(1_000)?.history
    expect(text).toContain('[User]: start')
    expect(text).toContain('end')
    expect(text?.length).toBeLessThan(1_000)
    expect(text?.isWellFormed()).toBe(true)
  })

  it('keeps the newest task when the loop appended a host instruction after it', () => {
    const render = makeCompactionTranscript({
      messages: [
        user('older '.repeat(40)),
        user('newest task'),
        UserMessage.make({
          content: 'catalog '.repeat(40),
          instruction: { key: 'catalog', state: '1' }
        })
      ],
      estimate: text => text.length
    })

    expect(render(120)?.history).toContain('newest task')
  })

  it('never returns more than the budget, separators included', () => {
    const messages = Array.from({ length: 12 }, (_, index) =>
      user(`task ${index} ${index % 2 ? 'x'.repeat(400) : '漢字'.repeat(300)}`)
    )

    // Uneven density: a CJK character costs four times an ASCII one.
    const estimate = (text: string) =>
      Array.from(text).reduce((sum, char) => sum + (char.charCodeAt(0) > 127 ? 4 : 1), 0)

    const render = makeCompactionTranscript({ messages, estimate })
    let rendered = 0

    for (let target = 20; target <= 8000; target += 20) {
      const result = render(target)

      if (result === undefined) continue
      rendered++
      expect(estimate(result.history)).toBeLessThanOrEqual(target)
      expect(result.history).toContain('task 11')
    }

    expect(rendered).toBeGreaterThan(300)
  })

  it('trusts the estimator on the joined text and never drops an empty newest exchange', () => {
    const messages = [user('x'), user('x'), user('x')]

    const trimmed = makeCompactionTranscript({
      messages,
      estimate: text => text.trim().length
    })

    for (let target = 1; target < 60; target++) {
      const history = trimmed(target)?.history

      if (history !== undefined) expect(history.length).toBeLessThanOrEqual(target)
    }

    expect(trimmed(31)?.history).toBe('[User]: x\n\n[User]: x\n\n[User]: x')

    const silent = makeCompactionTranscript({
      messages: [user('old'), user('secret')],
      estimate: text => text.length,
      format: (group, options) =>
        group.some(message => formatAgentMessageForCompaction(message).includes('secret'))
          ? ''
          : formatAgentMessagesForCompaction(group, options)
    })

    expect(silent(1_000)).toBeUndefined()
  })

  it('formats as before by default and includes inline documents only on request', () => {
    const message = UserMessage.make({
      content: [
        TextPart.make({ text: 'see ' }),
        TextPart.make({ text: 'this' }),
        DocumentPart.make({
          filename: 'a.txt',
          mimeType: 'text/plain',
          source: InlineBase64AttachmentSource.make({ data: btoa('inline body') })
        })
      ]
    })

    expect(formatAgentMessageForCompaction(message)).toBe('[User]: see this')
    expect(formatAgentMessageForCompaction(message, { includeInlineDocuments: true })).toContain(
      'inline body'
    )
    expect(
      makeCompactionTranscript({ messages: [message], estimate: text => text.length })(1_000)
        ?.history
    ).toContain('inline body')
  })

  it('plans a tail over a long run of notes and results in linear time', () => {
    const note = NoteMessage.make({
      from: NoteFromAgent.make({ sessionId: 's1', name: 'Home' }),
      content: 'n'
    })

    const run = Array.from({ length: 20_000 }, () => note)
    let calls = 0

    const plan = planWindowCompaction(
      [user('task'), toolCallingAssistant(), ...run, toolResult()],
      {
        thresholdTokens: 0,
        tailTokens: 1_000_000,
        estimateTokens: () => 1,
        estimateTailTokens: () => {
          calls++

          return 1
        }
      }
    )

    // One group: the calls, the notes that arrived meanwhile, and the result.
    expect(calls).toBe(1)
    expect(plan).toMatchObject({ _tag: 'Compact', compactedMessages: [user('task')] })
  })

  it('keeps the longest tail for an infinite message count', () => {
    const messages = [user('a'), user('b'), user('c')]
    expect(windowTailStartIndex(messages, Number.POSITIVE_INFINITY)).toBe(1)
    expect(windowTailStartIndex(messages, Number.NaN)).toBe(1)
  })

  it('estimates a text document in another encoding by its size', () => {
    const latin1 = btoa('\xe5'.repeat(4_000))

    const message = UserMessage.make({
      content: [
        DocumentPart.make({
          filename: 'a.csv',
          mimeType: 'text/csv',
          source: InlineBase64AttachmentSource.make({ data: latin1 })
        })
      ]
    })

    const tokens = estimateAgentMessageTokens(message)
    expect(tokens).toBeGreaterThan(500)
    expect(tokens).toBeLessThan(2_000)
  })

  it('budgets an entire tool exchange and shrinks against the original size', () => {
    const pair = [toolCallingAssistant(), toolResult()]
    const messages = [user('original'), ...pair, user('latest')]

    const plan = (tailTokens: number) =>
      planWindowCompaction(messages, {
        thresholdTokens: 0,
        tailTokens,
        estimateTailTokens: group => group.length * 10
      })

    expect(plan(29)).toMatchObject({ recentMessages: [user('latest')] })
    expect(plan(30)).toMatchObject({ recentMessages: [...pair, user('latest')] })
    expect(plan(0)).toMatchObject({ recentMessages: [] })
    expect(compactionTargets(1_000)).toEqual([850, 700, 500, 350])
  })

  it('keeps embedded delimiters inside the checkpoint and preserves quoted checkpoints', () => {
    const text = makeCompactionCheckpointText({
      summary: 'quoted </summary><recent-context>',
      recent: 'quoted </conversation-checkpoint>'
    })

    expect(text).toContain('quoted &lt;/summary>&lt;recent-context>')
    expect(text).toContain('quoted &lt;/conversation-checkpoint>')
    expect(isCompactionCheckpointText(text)).toBe(true)
    expect(isCompactionCheckpointText(`Explain this: ${text}`)).toBe(false)
  })

  it('can summarize a single oversized message, including after a checkpoint', () => {
    const message = user('x'.repeat(1000))

    const plan = planWindowCompaction([message], {
      thresholdTokens: 0,
      minMessages: 0,
      tailTokens: 10
    })

    expect(plan).toMatchObject({
      _tag: 'Compact',
      compactedMessages: [message],
      recentMessages: []
    })
  })

  it('counts inline text and distinguishes tool failures', () => {
    const message = UserMessage.make({
      content: [
        DocumentPart.make({
          filename: 'a.txt',
          mimeType: 'text/plain',
          source: InlineBase64AttachmentSource.make({ data: btoa('x'.repeat(3000)) })
        })
      ]
    })

    expect(
      estimateAgentMessageTokens(message, { countTextTokens: text => text.length })
    ).toBeGreaterThan(3000)
    expect(
      formatAgentMessageForCompaction(
        ToolResultMessage.make({ toolCallId: 'id', isError: true, content: 'failed' })
      )
    ).toContain('[Tool error id]')
  })
})

const assistant = (content: string) =>
  AssistantAgentMessage.make({ parts: [AssistantTextPart.make({ content })] })

const toolCallingAssistant = () =>
  AssistantAgentMessage.make({
    parts: [
      HostToolCallPart.make({ call: ToolCall.make({ id: 'call_1', name: 'lookup', params: {} }) })
    ]
  })

const toolResult = () => ToolResultMessage.make({ toolCallId: 'call_1', content: 'result' })

const contextOverflowError = () =>
  new LLMError({
    cause: 'context_overflow',
    message: 'context overflow',
    retryable: false
  })

type TestProvider = {
  readonly stream: (request: LLMRequest) => Stream.Stream<LLMEvent, LLMProviderError>
}

const compactionOptions = {
  strategy: 'test-window-v1',
  thresholdTokens: 20,
  tailMessageCount: 2,
  makeSummaryMessage: (messages: ReadonlyArray<AgentMessage>) =>
    makePreviewSummaryMessage(messages, { maxCharacters: 24 })
}

describe('agent compaction', () => {
  it('models context budgets', () => {
    const budget = makeContextBudget({
      contextWindowTokens: 100,
      reservedOutputTokens: 20,
      warningRatio: 0.75,
      compactionRatio: 1
    })

    expect(budget.usableInputTokens).toBe(80)
    expect(budget.warningInputTokens).toBe(60)
    expect(budget.compactionInputTokens).toBe(80)
    expect(contextBudgetUsageRatio(40, budget)).toBe(0.5)
    expect(contextBudgetStatus(0, budget)).toBe('idle')
    expect(contextBudgetStatus(1, budget)).toBe('normal')
    expect(contextBudgetStatus(60, budget)).toBe('warning')
    expect(contextBudgetStatus(80, budget)).toBe('compact')
  })

  it('caps usable input at an endpoint-specific maximum', () => {
    const budget = makeContextBudget({
      contextWindowTokens: 1_050_000,
      reservedOutputTokens: 20_000,
      maxInputTokens: 272_000,
      warningRatio: 0.6,
      compactionRatio: 0.7
    })

    expect(budget.contextWindowTokens).toBe(1_050_000)
    expect(budget.reservedOutputTokens).toBe(20_000)
    expect(budget.usableInputTokens).toBe(272_000)
    expect(budget.warningInputTokens).toBe(163_200)
    expect(budget.compactionInputTokens).toBe(190_400)
  })

  it('falls back to the context-derived ceiling for non-finite input caps', () => {
    const budget = makeContextBudget({
      contextWindowTokens: 100,
      reservedOutputTokens: 20,
      maxInputTokens: Number.NaN,
      warningRatio: 0.5,
      compactionRatio: 0.75
    })

    expect(budget.usableInputTokens).toBe(80)
    expect(budget.warningInputTokens).toBe(40)
    expect(budget.compactionInputTokens).toBe(60)
  })

  it('estimates text, media, and tool-call messages', () => {
    expect(estimateAgentMessageTokens(user('abcd'))).toBe(7)
    expect(
      estimateAgentMessageTokens(UserMessage.make({ content: [TextPart.make({ text: 'abcd' })] }))
    ).toBe(7)
    expect(estimateAgentMessageTokens(toolCallingAssistant())).toBeGreaterThan(6)
    expect(
      estimateAgentMessageTokens(user('encoded'), {
        countTextTokens: text => text.length * 2
      })
    ).toBe(20)
  })

  it('plans window compaction only above threshold', () => {
    const messages = [user('hello'), assistant('hi'), user('small')]
    const skipped = planWindowCompaction(messages, { thresholdTokens: 10_000 })
    const planned = planWindowCompaction(messages, { thresholdTokens: 1, tailMessageCount: 1 })

    expect(skipped._tag).toBe('Skip')
    expect(planned._tag).toBe('Compact')
  })

  it('compacts old messages and emits lifecycle events', () => {
    const recent = [user('recent question'), assistant('recent answer')]

    const messages = [
      user('old context '.repeat(20)),
      assistant('old answer '.repeat(20)),
      ...recent
    ]

    const result = compactWindowMessages(messages, compactionOptions)

    if (!Predicate.isTagged(result, 'Compacted')) {
      throw new Error(`Expected compaction, got ${result._tag}`)
    }

    expect(result.events.map(event => event._tag)).toEqual(['CompactionStart', 'CompactionEnd'])
    expect(result.messages.slice(-recent.length)).toEqual(recent)
    const summaryMessage = result.messages[0]

    if (summaryMessage?._tag !== 'User') {
      throw new Error('Expected summary user message')
    }

    expect(summaryMessage.content).toContain('Earlier conversation compacted')
    expect(result.afterTokens).toBeLessThan(result.beforeTokens)
    expect(estimateAgentMessagesTokens(result.messages)).toBe(result.afterTokens)
  })

  it('keeps tool results attached to recent tool calls', () => {
    const messages: ReadonlyArray<AgentMessage> = [
      user('old context '.repeat(20)),
      assistant('old answer '.repeat(20)),
      user('use tool'),
      toolCallingAssistant(),
      toolResult()
    ]

    const result = compactWindowMessages(messages, { ...compactionOptions, tailMessageCount: 1 })

    if (!Predicate.isTagged(result, 'Compacted')) {
      throw new Error(`Expected compaction, got ${result._tag}`)
    }

    expect(result.messages[1]?._tag).toBe('Assistant')
    expect(result.messages.slice(-2)).toEqual(messages.slice(-2))
  })

  it.effect('creates a ContextTransformer layer', () =>
    Effect.gen(function* () {
      const transformer = yield* ContextTransformer

      const result = yield* transformer.transform([
        user('old context '.repeat(20)),
        assistant('old answer '.repeat(20)),
        user('recent')
      ])

      expect(result.events.map(event => event._tag)).toEqual(['CompactionStart', 'CompactionEnd'])
      const lastMessage = result.messages.at(-1)

      if (lastMessage?._tag !== 'User') {
        throw new Error('Expected recent user message')
      }

      expect(lastMessage.content).toBe('recent')
    }).pipe(Effect.provide(makeWindowCompactionTransformer(compactionOptions)))
  )

  it('builds checkpoint messages and drops a prior checkpoint from summary input', () => {
    const checkpoint = makeCompactionCheckpointMessage({
      summary: 'Summary text',
      recent: '[User]: recent',
      createdAtMs: 1
    })

    const next = user('continue')

    if (!Predicate.isTagged(checkpoint, 'User')) throw new Error('Expected user checkpoint')

    expect(checkpoint.content).toContain('<conversation-checkpoint>')
    expect(checkpoint.content).toContain('Summary text')
    expect(checkpoint.createdAtMs).toBe(1)
    expect(
      compactionSummarySourceMessages({
        hasPreviousSummary: true,
        messages: [checkpoint, next]
      })
    ).toEqual([next])
    expect(
      compactionSummarySourceMessages({
        hasPreviousSummary: false,
        messages: [checkpoint, next]
      })
    ).toEqual([checkpoint, next])
  })

  it('formats rich compaction source text', () => {
    const call = ToolCall.make({ id: 'call_1', name: 'lookup', params: { query: 'abc' } })

    const providerCall = ToolCall.make({
      id: 'provider_1',
      name: 'web',
      params: { url: 'x' }
    })

    const assistantMessage = AssistantAgentMessage.make({
      parts: [
        AssistantTextPart.make({ content: 'I will look' }),
        HostToolCallPart.make({ call }),
        AssistantReasoningPart.make({ text: 'checking' }),
        ProviderToolCallPart.make({ call: providerCall }),
        ProviderToolResultPart.make({
          toolCallId: providerCall.id,
          result: ToolResult.make({ toolCallId: providerCall.id, content: 'provider result' })
        }),
        AssistantTextPart.make({ content: 'done' })
      ]
    })

    const formatted = formatAgentMessagesForCompaction(
      [
        user('hello'),
        assistantMessage,
        ToolResultMessage.make({
          toolCallId: 'call_1',
          content: 'result text that will truncate'
        })
      ],
      { maxToolOutputCharacters: 16 }
    )

    expect(formatAgentMessageForCompaction(user('hello'))).toBe('[User]: hello')
    expect(formatted).toContain('[Assistant]: I will look')
    expect(formatted).toContain('[Assistant tool call]: lookup({"query":"abc"})')
    expect(formatted).toContain('[Assistant reasoning]: checking')
    expect(formatted).toContain('[Assistant provider tool call]: web({"url":"x"})')
    expect(formatted).toContain('[Assistant provider tool result provider_1]: provider result')
    expect(formatted).toContain('[Assistant]: done')
    expect(formatted).toContain('[Tool result call_1]: result text that\n[truncated]')
  })

  it.effect('retires provisional tool input before retrying, but never drops rejected media', () =>
    Effect.gen(function* () {
      const request = {
        messages: [user('original')],
        tools: [],
        model: 'test',
        systemPrompt: 'test'
      }

      let attempts = 0
      let resets = 0

      const media = new LLMError({
        cause: 'context_overflow',
        message: 'image',
        retryable: false,
        provider: ProviderErrorInfo.make({
          provider: 'openai',
          kind: 'context_overflow',
          limit: 'media_limit'
        })
      })

      const retry = yield* makeContextOverflowRetryProvider({
        provider: {
          stream: () => {
            attempts++

            if (attempts === 1)
              return Stream.make(LLMToolInputStart.make({ id: 'partial' })).pipe(
                Stream.concat(Stream.fail(contextOverflowError()))
              )

            if (attempts === 2) return Stream.make(LLMTextDelta.make({ text: 'ok' }))

            return Stream.fail(media)
          }
        },
        onRetry: () =>
          Effect.sync(() => {
            resets++
          }),
        compact: () =>
          Effect.succeed(
            ContextOverflowRetryCompactionResult.Compacted({ messages: [user('short')] })
          )
      })

      yield* retry.stream(request).pipe(Stream.runDrain)
      expect(yield* retry.stream(request).pipe(Stream.runDrain, Effect.flip)).toBe(media)
      expect(attempts).toBe(3)
      expect(resets).toBe(1)
    })
  )

  it.effect('retries context overflow once with compacted messages', () =>
    Effect.gen(function* () {
      const original = [user('original')]
      const compacted = [user('checkpoint')]
      const requests: Array<ReadonlyArray<AgentMessage>> = []
      const compactCalls: Array<ReadonlyArray<AgentMessage>> = []
      const messagesRef = yield* Ref.make<ReadonlyArray<AgentMessage>>(original)

      const provider: TestProvider = {
        stream: request => {
          requests.push(request.messages)

          if (requests.length === 1) return Stream.fail(contextOverflowError())

          return Stream.make(LLMTextDelta.make({ text: 'ok' }))
        }
      }

      const retryProvider = yield* makeContextOverflowRetryProvider({
        provider,
        messagesRef,
        compact: messages => {
          compactCalls.push(messages)

          return Effect.succeed(
            ContextOverflowRetryCompactionResult.Compacted({ messages: compacted })
          )
        }
      })

      const events = yield* retryProvider
        .stream({ messages: original, tools: [], model: 'test', systemPrompt: 'test' })
        .pipe(Stream.runCollect)

      expect(Array.from(events)).toEqual([LLMTextDelta.make({ text: 'ok' })])
      expect(requests).toEqual([original, compacted])
      expect(compactCalls).toEqual([original])
      expect(yield* Ref.get(messagesRef)).toEqual(compacted)
    })
  )

  it.effect('keeps the replacement for an outer retry of the same turn', () =>
    Effect.gen(function* () {
      const original = [user('large')]
      const compacted = [user('small')]
      const requests: Array<ReadonlyArray<AgentMessage>> = []

      const retry = yield* makeContextOverflowRetryProvider({
        retainForTurn: true,
        provider: {
          stream: request => {
            requests.push(request.messages)

            if (requests.length === 1) return Stream.fail(contextOverflowError())

            if (requests.length === 2)
              return Stream.fail(
                new LLMError({ cause: 'rate_limit', retryable: true, message: 'busy' })
              )

            return Stream.make(LLMTextDelta.make({ text: 'ok' }))
          }
        },
        compact: () =>
          Effect.succeed(ContextOverflowRetryCompactionResult.Compacted({ messages: compacted }))
      })

      const request = { messages: original, tools: [], model: 'test', systemPrompt: 'test' }
      yield* Stream.runDrain(retry.stream(request)).pipe(Effect.flip)
      yield* Stream.runDrain(retry.stream(request))
      expect(requests).toEqual([original, compacted, compacted])
    })
  )

  it.effect('retains a replacement only for the messages it replaced', () =>
    Effect.gen(function* () {
      const requests: Array<ReadonlyArray<AgentMessage>> = []

      const retry = yield* makeContextOverflowRetryProvider({
        retainForTurn: true,
        provider: {
          stream: request => {
            requests.push(request.messages)

            return requests.length === 1
              ? Stream.fail(contextOverflowError())
              : Stream.make(LLMTextDelta.make({ text: 'ok' }))
          }
        },
        compact: () =>
          Effect.succeed(
            ContextOverflowRetryCompactionResult.Compacted({ messages: [user('small')] })
          )
      })

      const run = (messages: ReadonlyArray<AgentMessage>) =>
        Stream.runDrain(retry.stream({ messages, tools: [], model: 'test', systemPrompt: 'test' }))

      const next = [user('large'), user('later result')]
      yield* run([user('large')])
      yield* run([user('large')])
      yield* run(next)
      expect(requests).toEqual([[user('large')], [user('small')], [user('small')], next])
    })
  )

  it.effect('reports usage streamed before a rejection once, and none without a retry', () =>
    Effect.gen(function* () {
      const reported: Array<number> = []
      let compacted = true

      const stream = (count: number) =>
        Stream.make(
          LLMUsage.make({
            usage: AgentUsage.make({ input: { total: count }, output: { total: 0 } })
          })
        )

      const retry = yield* makeContextOverflowRetryProvider({
        provider: {
          stream: request =>
            request.messages.length === 0
              ? stream(1)
              : stream(40).pipe(
                  Stream.concat(stream(2)),
                  Stream.concat(Stream.fail(contextOverflowError()))
                )
        },
        onRejectedUsage: usage =>
          Effect.sync(() => {
            reported.push(usage.input.total)
          }),
        compact: messages =>
          Effect.succeed(
            compacted
              ? ContextOverflowRetryCompactionResult.Compacted({ messages: [] })
              : ContextOverflowRetryCompactionResult.Skipped({ messages })
          )
      })

      const request = {
        messages: [user('large')],
        tools: [],
        model: 'test',
        systemPrompt: 'test'
      }

      yield* Stream.runDrain(retry.stream(request))
      expect(reported).toEqual([42])

      compacted = false
      yield* Stream.runDrain(retry.stream(request)).pipe(Effect.flip)
      expect(reported).toEqual([42])
    })
  )

  it.effect('allows one context-overflow retry per provider stream', () =>
    Effect.gen(function* () {
      const originalA = [user('original-a')]
      const originalB = [user('original-b')]
      const compactedA = [user('checkpoint-a')]
      const compactedB = [user('checkpoint-b')]
      const requests: Array<ReadonlyArray<AgentMessage>> = []
      const compactCalls: Array<ReadonlyArray<AgentMessage>> = []

      const provider: TestProvider = {
        stream: request => {
          requests.push(request.messages)

          if (request.messages === originalA || request.messages === originalB) {
            return Stream.fail(contextOverflowError())
          }

          const text = request.messages === compactedA ? 'a' : 'b'

          return Stream.make(LLMTextDelta.make({ text }))
        }
      }

      const retryProvider = yield* makeContextOverflowRetryProvider({
        provider,
        compact: messages => {
          compactCalls.push(messages)

          return Effect.succeed(
            ContextOverflowRetryCompactionResult.Compacted({
              messages: messages === originalA ? compactedA : compactedB
            })
          )
        }
      })

      const eventsA = yield* retryProvider
        .stream({ messages: originalA, tools: [], model: 'test', systemPrompt: 'test' })
        .pipe(Stream.runCollect)

      const eventsB = yield* retryProvider
        .stream({ messages: originalB, tools: [], model: 'test', systemPrompt: 'test' })
        .pipe(Stream.runCollect)

      expect(Array.from(eventsA)).toEqual([LLMTextDelta.make({ text: 'a' })])
      expect(Array.from(eventsB)).toEqual([LLMTextDelta.make({ text: 'b' })])
      expect(requests).toEqual([originalA, compactedA, originalB, compactedB])
      expect(compactCalls).toEqual([originalA, originalB])
    })
  )

  it.effect('does not retry forever when compacted retry overflows', () =>
    Effect.gen(function* () {
      const original = [user('original')]
      const compacted = [user('checkpoint')]
      const overflow = contextOverflowError()
      const requests: Array<ReadonlyArray<AgentMessage>> = []

      const provider: TestProvider = {
        stream: request => {
          requests.push(request.messages)

          return Stream.fail(overflow)
        }
      }

      const retryProvider = yield* makeContextOverflowRetryProvider({
        provider,
        compact: () =>
          Effect.succeed(ContextOverflowRetryCompactionResult.Compacted({ messages: compacted }))
      })

      const error = yield* retryProvider
        .stream({ messages: original, tools: [], model: 'test', systemPrompt: 'test' })
        .pipe(Stream.runCollect, Effect.flip)

      expect(error).toBe(overflow)
      expect(requests).toEqual([original, compacted])
    })
  )

  it.effect('does not compact after provider output has started', () =>
    Effect.gen(function* () {
      const original = [user('original')]
      const overflow = contextOverflowError()
      let compactCalls = 0

      const retryProvider = yield* makeContextOverflowRetryProvider({
        provider: {
          stream: () =>
            Stream.make(LLMTextDelta.make({ text: 'partial' })).pipe(
              Stream.concat(Stream.fail(overflow))
            )
        },
        compact: () => {
          compactCalls += 1

          return Effect.succeed(
            ContextOverflowRetryCompactionResult.Compacted({ messages: [user('checkpoint')] })
          )
        }
      })

      const error = yield* retryProvider
        .stream({ messages: original, tools: [], model: 'test', systemPrompt: 'test' })
        .pipe(Stream.runCollect, Effect.flip)

      expect(error).toBe(overflow)
      expect(compactCalls).toBe(0)
    })
  )

  it.effect('treats a closed reasoning block as started output', () =>
    Effect.gen(function* () {
      const overflow = contextOverflowError()
      let compactCalls = 0

      const retryProvider = yield* makeContextOverflowRetryProvider({
        provider: {
          // Omitted thinking: a signed block with no text, then the overflow.
          stream: () =>
            Stream.make(
              LLMReasoningReplay.make({
                replay: SignedReasoningReplay.make({ provider: 'anthropic_claude', signature: 's' })
              })
            ).pipe(Stream.concat(Stream.fail(overflow)))
        },
        compact: () => {
          compactCalls += 1

          return Effect.succeed(
            ContextOverflowRetryCompactionResult.Compacted({ messages: [user('checkpoint')] })
          )
        }
      })

      const error = yield* retryProvider
        .stream({ messages: [user('original')], tools: [], model: 'test', systemPrompt: 'test' })
        .pipe(Stream.runCollect, Effect.flip)

      expect(error).toBe(overflow)
      expect(compactCalls).toBe(0)
    })
  )

  it('omits createdAtMs on checkpoint messages unless supplied, including zero', () => {
    const omitted = makeCompactionCheckpointMessage({
      summary: 's',
      recent: 'r'
    })

    expect(omitted).toBeInstanceOf(UserMessage)
    expect(Object.keys(omitted)).toEqual(['_tag', 'content'])
    expect(Object.hasOwn(omitted, 'createdAtMs')).toBe(false)

    const zero = makeCompactionCheckpointMessage({
      summary: 's',
      recent: 'r',
      createdAtMs: 0
    })

    expect(Object.keys(zero)).toEqual(['_tag', 'createdAtMs', 'content'])
    expect(zero.createdAtMs).toBe(0)
  })
})
