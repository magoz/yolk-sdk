import {
  CompactionEnd,
  CompactionStart,
  assistantHostToolCalls,
  isInstructionMessage,
  latestInstructionMessages,
  staysInToolResultWindow,
  type AgentEvent,
  type AgentMessage
} from '@yolk-sdk/agent/protocol'
import { estimateAgentMessagesTokens, type TranscriptTokenEstimator } from './estimator.ts'
import { Data, Predicate } from 'effect'

export const defaultCompactionTailMessageCount = 16

export const defaultMinimumCompactionMessages = 2

/** Successive ceilings relative to the original rejection, never the previous retry. */
export const compactionTargets = (tokens: number) =>
  [0.85, 0.7, 0.5, 0.35].map(share => Math.floor(tokens * share))

export type CompactionSkipReason =
  | 'too_few_messages'
  | 'below_threshold'
  | 'empty_window'
  | 'not_smaller'

export type WindowCompactionPlanOptions = {
  readonly thresholdTokens: number
  readonly tailMessageCount?: number
  /** Bound a contiguous suffix by tokens. An oversized newest group leaves an empty suffix. */
  readonly tailTokens?: number
  /** Excludes the fixed cost of the system prompt and tool definitions. */
  readonly estimateTailTokens?: TranscriptTokenEstimator
  readonly minMessages?: number
  readonly estimateTokens?: TranscriptTokenEstimator
}

export type WindowCompactionPlan = Data.TaggedEnum<{
  Skip: {
    readonly reason: CompactionSkipReason
    readonly messages: ReadonlyArray<AgentMessage>
    readonly beforeTokens: number
  }
  Compact: {
    readonly messages: ReadonlyArray<AgentMessage>
    readonly compactedMessages: ReadonlyArray<AgentMessage>
    readonly recentMessages: ReadonlyArray<AgentMessage>
    readonly tailStartIndex: number
    readonly beforeTokens: number
  }
}>

export type SkippedCompactionPlan = Extract<WindowCompactionPlan, { readonly _tag: 'Skip' }>

export type CompactCompactionPlan = Extract<WindowCompactionPlan, { readonly _tag: 'Compact' }>

const WindowCompactionPlan = Data.taggedEnum<WindowCompactionPlan>()

export type CompactionResult = Data.TaggedEnum<{
  Skipped: {
    readonly reason: CompactionSkipReason
    readonly messages: ReadonlyArray<AgentMessage>
    readonly events: ReadonlyArray<AgentEvent>
    readonly beforeTokens: number
  }
  Compacted: {
    readonly strategy: string
    readonly messages: ReadonlyArray<AgentMessage>
    readonly events: ReadonlyArray<AgentEvent>
    readonly beforeTokens: number
    readonly afterTokens: number
    readonly compactedMessages: ReadonlyArray<AgentMessage>
    readonly recentMessages: ReadonlyArray<AgentMessage>
    readonly summaryMessage: AgentMessage
  }
}>

export type SkippedCompactionResult = Extract<CompactionResult, { readonly _tag: 'Skipped' }>

export type CompletedCompactionResult = Extract<CompactionResult, { readonly _tag: 'Compacted' }>

export const CompactionResult = Data.taggedEnum<CompactionResult>()

export type ApplyCompactionPlanOptions = {
  readonly strategy: string
  readonly summaryMessage: AgentMessage
  readonly estimateTokens?: TranscriptTokenEstimator | undefined
}

const estimator = (estimateTokens?: TranscriptTokenEstimator) =>
  estimateTokens ?? estimateAgentMessagesTokens

const skippedCompactionResult = (
  reason: CompactionSkipReason,
  messages: ReadonlyArray<AgentMessage>,
  beforeTokens: number
): SkippedCompactionResult =>
  CompactionResult.Skipped({
    reason,
    messages,
    events: [],
    beforeTokens
  })

/**
 * For each message, whether it needs the messages before it: a tool result, or a note that arrived
 * while an assistant turn's calls still waited for their results (providers move it after them,
 * `providerTranscriptMessages`). One pass: a transcript can hold long runs of either.
 */
const toolResultWindows = (messages: ReadonlyArray<AgentMessage>): ReadonlyArray<boolean> => {
  let waiting = new Set<string>()

  return messages.map(message => {
    if (!staysInToolResultWindow(message)) {
      waiting = new Set(
        Predicate.isTagged(message, 'Assistant')
          ? assistantHostToolCalls(message).map(call => call.id)
          : []
      )

      return false
    }

    if (!Predicate.isTagged(message, 'ToolResult')) return waiting.size > 0
    waiting.delete(message.toolCallId)

    return true
  })
}

export const windowTailStartIndex = (
  messages: ReadonlyArray<AgentMessage>,
  tailMessageCount: number
) => {
  const windows = toolResultWindows(messages)

  const count = Number.isNaN(tailMessageCount)
    ? defaultCompactionTailMessageCount
    : Math.floor(tailMessageCount)

  const tailCount = Math.min(Math.max(0, count), Math.max(0, messages.length - 1))
  const initialIndex = Math.max(1, messages.length - tailCount)
  let index = initialIndex

  // Never start the tail inside an assistant turn's tool-result window: its results (and notes
  // among them) need the step's calls. Back to the first message if need be: an empty compacted
  // window is skipped (`empty_window`), never a summary that drops the calls.
  while (index > 0 && windows[index]) {
    index -= 1
  }

  return index
}

export const planWindowCompaction = (
  messages: ReadonlyArray<AgentMessage>,
  options: WindowCompactionPlanOptions
): WindowCompactionPlan => {
  const estimateTokens = estimator(options.estimateTokens)
  const beforeTokens = estimateTokens(messages)
  const minMessages = options.minMessages ?? defaultMinimumCompactionMessages

  if (messages.length <= minMessages) {
    return WindowCompactionPlan.Skip({
      reason: 'too_few_messages',
      messages,
      beforeTokens
    })
  }

  if (beforeTokens < options.thresholdTokens) {
    return WindowCompactionPlan.Skip({
      reason: 'below_threshold',
      messages,
      beforeTokens
    })
  }

  let tailStart = windowTailStartIndex(
    messages,
    options.tailMessageCount ??
      (options.tailTokens === undefined ? defaultCompactionTailMessageCount : messages.length)
  )

  if (options.tailTokens !== undefined) {
    // Measure complete groups, newest first. Never leave just a result or an intervening note.
    const windows = toolResultWindows(messages)
    const floor = Math.max(1, tailStart)
    tailStart = messages.length
    let remaining = options.tailTokens

    while (tailStart > floor && remaining > 0) {
      let start = tailStart - 1

      while (start > 0 && windows[start]) start--

      if (start < floor) break
      const cost = (options.estimateTailTokens ?? estimateTokens)(messages.slice(start, tailStart))

      if (cost > remaining) break
      remaining -= cost
      tailStart = start
    }
  }

  const compactedMessages = messages.slice(0, tailStart)
  const recentMessages = messages.slice(tailStart)

  if (
    compactedMessages.length === 0 ||
    (recentMessages.length === 0 && options.tailTokens === undefined)
  ) {
    return WindowCompactionPlan.Skip({
      reason: 'empty_window',
      messages,
      beforeTokens
    })
  }

  return WindowCompactionPlan.Compact({
    messages,
    compactedMessages,
    recentMessages,
    tailStartIndex: tailStart,
    beforeTokens
  })
}

export const applyCompactionPlan = (
  plan: WindowCompactionPlan,
  options: ApplyCompactionPlanOptions
): CompactionResult => {
  if (Predicate.isTagged(plan, 'Skip')) {
    return skippedCompactionResult(plan.reason, plan.messages, plan.beforeTokens)
  }

  const estimateTokens = estimator(options.estimateTokens)

  // Host instructions (ADR 0007) the summary would fold away stay verbatim after it: the loop
  // compares instruction state with the uncompacted transcript and would never re-append them.
  const recentKeys = new Set(
    plan.recentMessages.flatMap(message =>
      isInstructionMessage(message) ? [message.instruction.key] : []
    )
  )

  const keptInstructions = latestInstructionMessages(plan.compactedMessages).filter(
    message => !recentKeys.has(message.instruction.key)
  )

  const messages = [options.summaryMessage, ...keptInstructions, ...plan.recentMessages]
  const afterTokens = estimateTokens(messages)

  if (afterTokens >= plan.beforeTokens) {
    return skippedCompactionResult('not_smaller', plan.messages, plan.beforeTokens)
  }

  return CompactionResult.Compacted({
    strategy: options.strategy,
    messages,
    events: [
      CompactionStart.make({ strategy: options.strategy }),
      CompactionEnd.make({
        strategy: options.strategy,
        beforeTokens: plan.beforeTokens,
        afterTokens
      })
    ],
    beforeTokens: plan.beforeTokens,
    afterTokens,
    compactedMessages: plan.compactedMessages,
    recentMessages: plan.recentMessages,
    summaryMessage: options.summaryMessage
  })
}
