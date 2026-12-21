import { Match, Predicate, Result } from 'effect'
import {
  UserMessage,
  assistantContent,
  contentPreview,
  contentParts,
  contentPartPreview,
  filePartText,
  isInstructionMessage,
  isTextDocumentMimeType,
  base64ToBytes,
  contentText,
  noteSourceLabel,
  type AgentMessage,
  type AssistantPart,
  type Content,
  type HostToolCallPart,
  type ProviderToolCallPart
} from '@yolk-sdk/agent/protocol'

export type PreviewSummaryMessageOptions = {
  readonly header?: string
  readonly maxCharacters?: number
}

export type CompactionMessageFormatOptions = {
  readonly maxToolOutputCharacters?: number
  /** Omit result bodies but retain the call id and success/error label. */
  readonly omitToolResults?: boolean
  /** Name every attachment beside the text, one part per line, and include inline text documents
   * in full. By default attachments show only when a message has no text. */
  readonly includeInlineDocuments?: boolean
  readonly includeAssistantReasoning?: boolean
  readonly includeAssistantToolCalls?: boolean
}

export const defaultPreviewSummaryHeader =
  'Earlier conversation compacted. Preserve these facts and continue from the recent messages.'

export const defaultSummaryPreviewMaxCharacters = 180

export const defaultCompactionToolOutputMaxCharacters = 2_000

const compactionToolOutputMaxCharacters = (options: CompactionMessageFormatOptions) =>
  Math.max(0, options.maxToolOutputCharacters ?? defaultCompactionToolOutputMaxCharacters)

export const truncateCompactionToolOutput = (
  value: string,
  options: CompactionMessageFormatOptions = {}
) => {
  const maxCharacters = compactionToolOutputMaxCharacters(options)

  return value.length <= maxCharacters ? value : `${value.slice(0, maxCharacters)}\n[truncated]`
}

const inlineContentText = (content: Content) =>
  contentParts(content)
    .map(part => {
      if (Predicate.isTagged(part, 'File')) return filePartText(part)
      const label = contentPartPreview(part)

      if (
        !Predicate.isTagged(part, 'Document') ||
        !Predicate.isTagged(part.source, 'InlineBase64') ||
        !isTextDocumentMimeType(part.mimeType)
      )
        return label
      const { data } = part.source

      return Result.getOrElse(
        Result.try(() => {
          const text = new TextDecoder('utf-8', { fatal: true }).decode(base64ToBytes(data))

          return `${label}\n${text}`
        }),
        () => `${label} [unreadable]`
      )
    })
    .join('\n')
    .trim()

export const compactionContentText = (
  content: Content,
  options: CompactionMessageFormatOptions = {}
) => {
  if (options.includeInlineDocuments) return inlineContentText(content)
  const text = contentText(content).trim()

  return text.length === 0 ? contentPreview(content) : text
}

const jsonPreview = (value: unknown, options: CompactionMessageFormatOptions) =>
  truncateCompactionToolOutput(
    Result.getOrElse(
      Result.try(() => JSON.stringify(value) ?? 'undefined'),
      () => String(value)
    ),
    options
  )

const isNonEmptyString = (value: string) => value.length > 0

const formatToolCallForCompaction = (
  label: string,
  part: HostToolCallPart | ProviderToolCallPart,
  options: CompactionMessageFormatOptions
) => `${label}: ${part.call.name}(${jsonPreview(part.call.params, options)})`

const formatToolResultForCompaction = (
  label: string,
  toolCallId: string,
  content: Content,
  options: CompactionMessageFormatOptions
) => {
  const body = options.omitToolResults
    ? '[omitted]'
    : truncateCompactionToolOutput(compactionContentText(content, options), options)

  return `${label} ${toolCallId}]: ${body}`
}

const formatAssistantPartForCompaction = (
  part: AssistantPart,
  options: CompactionMessageFormatOptions
) => {
  const includeReasoning = options.includeAssistantReasoning ?? true
  const includeToolCalls = options.includeAssistantToolCalls ?? true

  return Match.value(part).pipe(
    Match.tag('Text', current => {
      const text = compactionContentText(current.content, options)

      return text.length === 0 ? '' : `[Assistant]: ${text}`
    }),
    Match.tag('Reasoning', current => {
      const reasoning = current.text.trim()

      return includeReasoning && reasoning.length > 0 ? `[Assistant reasoning]: ${reasoning}` : ''
    }),
    Match.tag('HostToolCall', current =>
      includeToolCalls ? formatToolCallForCompaction('[Assistant tool call]', current, options) : ''
    ),
    Match.tag('ProviderToolCall', current =>
      includeToolCalls
        ? formatToolCallForCompaction('[Assistant provider tool call]', current, options)
        : ''
    ),
    Match.tag('ProviderToolResult', current =>
      includeToolCalls
        ? formatToolResultForCompaction(
            current.result.isError
              ? '[Assistant provider tool error'
              : '[Assistant provider tool result',
            current.toolCallId,
            current.result.content,
            options
          )
        : ''
    ),
    Match.exhaustive
  )
}

export const formatAgentMessageForCompaction = (
  message: AgentMessage,
  options: CompactionMessageFormatOptions = {}
) => {
  return Match.value(message).pipe(
    Match.tag('User', current => `[User]: ${compactionContentText(current.content, options)}`),
    // Attributed to its sender, never to the user (ADR 0023).
    Match.tag(
      'Note',
      current => `[${noteSourceLabel(current)}]: ${compactionContentText(current.content, options)}`
    ),
    Match.tag('Assistant', current =>
      current.parts
        .map(part => formatAssistantPartForCompaction(part, options))
        .filter(isNonEmptyString)
        .join('\n')
    ),
    Match.tag('ToolResult', current =>
      formatToolResultForCompaction(
        current.isError ? '[Tool error' : '[Tool result',
        current.toolCallId,
        current.content,
        options
      )
    ),
    Match.exhaustive
  )
}

export const formatAgentMessagesForCompaction = (
  messages: ReadonlyArray<AgentMessage>,
  options: CompactionMessageFormatOptions = {}
) =>
  messages
    .flatMap(message => {
      const formatted = formatAgentMessageForCompaction(message, options)

      return isNonEmptyString(formatted) ? [formatted] : []
    })
    .join('\n\n')

/** Preserve both ends of a long task, without cutting a UTF-16 surrogate pair. */
const clippedTask = (text: string, limit: number) => {
  if (text.length <= limit) return text

  const half = Math.floor(limit / 2)
  const head = text.slice(0, half).replace(/[\uD800-\uDBFF]$/, '')
  const tail = text.slice(-half).replace(/^[\uDC00-\uDFFF]/, '')

  return `${head}\n[… omitted …]\n${tail}`
}

/**
 * Prepare a reusable, progressively shorter transcript for standalone summary retries. Boundaries
 * come from roles, never from labels inside untrusted text. The host supplies its safe formatter
 * and measures the final wrapped prompt separately. Keep the prior summary outside this budget.
 * Every format call asks for `includeInlineDocuments`; a host formatter can ignore it.
 */
export const makeCompactionTranscript = (input: {
  readonly messages: ReadonlyArray<AgentMessage>
  readonly previousRecent?: string
  readonly estimate: (text: string) => number
  readonly format?: typeof formatAgentMessagesForCompaction
}): ((
  target: number
) => { readonly previousRecent: string | undefined; readonly history: string } | undefined) => {
  const formatter = input.format ?? formatAgentMessagesForCompaction

  const format = (
    messages: ReadonlyArray<AgentMessage>,
    options: CompactionMessageFormatOptions = {}
  ) => formatter(messages, { includeInlineDocuments: true, ...options })

  const groups: AgentMessage[][] = []

  for (const message of input.messages) {
    const last = groups.at(-1)

    // The loop appends host instructions after the task, so one must not become the newest
    // exchange.
    const startsTask = Predicate.isTagged(message, 'User') && !isInstructionMessage(message)

    if (!last || startsTask) groups.push([message])
    else last.push(message)
  }

  // A formatter that drops the newest exchange would leave an older one as the whole summary.
  const newest = groups.at(-1)

  if (newest && !format(newest)) return () => undefined

  // Count the separator each exchange is joined with.
  const size = (text: string) => (text ? input.estimate(`${text}\n\n`) : 0)

  const exchanges = groups.flatMap(group => {
    const first = group[0]
    const task = first && Predicate.isTagged(first, 'User') ? format([first]) : ''
    const full = format(group)

    if (!full) return []

    return [
      [
        full,
        format(group, { maxToolOutputCharacters: 256 }),
        format(group, { maxToolOutputCharacters: 128, omitToolResults: true }),
        task || clippedTask(full, 512)
      ]
    ]
  })

  // The checkpoint's recent text has no trustworthy internal boundaries. Keep it as one unit.
  if (input.previousRecent) exchanges.unshift(Array<string>(4).fill(input.previousRecent))

  const sizes = exchanges.map(levels =>
    levels.map((text, index) => {
      const first = levels.indexOf(text)

      return first === index ? size(text) : undefined
    })
  )

  return (target: number) => {
    const kept = exchanges.map(levels => levels[0] ?? '')
    const costs = sizes.map(levels => levels[0] ?? 0)
    let total = costs.reduce((sum, cost) => sum + cost, 0)
    let omitted = 0
    const note = () => (omitted ? `[${omitted} older exchanges omitted]` : '')

    // Clip tools, remove their bodies, keep task text, then drop whole exchanges. Exhaust each
    // level oldest first. Never omit the newest exchange, even when it alone exceeds the budget.
    for (const level of [1, 2, 3, 4]) {
      for (let index = 0; index < exchanges.length && total > target; index++) {
        const cost = costs[index] ?? 0
        let next = exchanges[index]?.[level] ?? ''
        let nextCost = sizes[index]?.[level] ?? cost

        if (!next) nextCost = 0

        if (level === 3 && !(index === 0 && input.previousRecent)) {
          const budget = Math.max(0, target - total + cost)

          // Token density varies within a task, so one proportional clip can miss.
          for (let pass = 0; pass < 8 && nextCost > budget && next.length > 256; pass++) {
            const ratio = Math.min(0.9, (budget / nextCost) * 0.96)
            next = clippedTask(next, Math.max(256, Math.floor(next.length * ratio)))
            nextCost = size(next)
          }
        }

        if (nextCost >= cost || (!next && index === exchanges.length - 1)) continue

        if (!next) {
          total -= size(note())
          omitted++
          total += size(note())
        }

        kept[index] = next
        costs[index] = nextCost
        total += nextCost - cost
      }
    }

    if (total > target || kept.length === 0) return undefined

    const previousRecent = input.previousRecent ? kept.shift() : undefined
    const history = [note(), ...kept].filter(Boolean).join('\n\n')
    const whole = [previousRecent, history].filter(Boolean).join('\n\n')

    // An estimator need not be additive. Trust it on the joined text, not on the sum of its parts.
    return input.estimate(whole) > target ? undefined : { previousRecent, history }
  }
}

export const truncateSummaryPreview = (value: string, maxCharacters: number) => {
  const normalized = value.replaceAll(/\s+/g, ' ').trim()

  if (maxCharacters <= 0) {
    return ''
  }

  if (normalized.length <= maxCharacters) {
    return normalized
  }

  return `${normalized.slice(0, Math.max(0, maxCharacters - 1))}…`
}

export const previewAgentMessage = (
  message: AgentMessage,
  options: PreviewSummaryMessageOptions = {}
) => {
  const maxCharacters = options.maxCharacters ?? defaultSummaryPreviewMaxCharacters

  return Match.value(message).pipe(
    Match.tag(
      'User',
      current =>
        `User: ${truncateSummaryPreview(
          contentText(current.content) || contentPreview(current.content),
          maxCharacters
        )}`
    ),
    Match.tag(
      'Assistant',
      current =>
        `Assistant: ${truncateSummaryPreview(
          contentText(assistantContent(current)) || contentPreview(assistantContent(current)),
          maxCharacters
        )}`
    ),
    Match.tag(
      'Note',
      current =>
        `${noteSourceLabel(current)}: ${truncateSummaryPreview(
          contentText(current.content) || contentPreview(current.content),
          maxCharacters
        )}`
    ),
    Match.tag(
      'ToolResult',
      current =>
        `Tool ${current.toolCallId}: ${truncateSummaryPreview(
          contentText(current.content) || contentPreview(current.content),
          maxCharacters
        )}`
    ),
    Match.exhaustive
  )
}

export const makePreviewSummaryContent = (
  messages: ReadonlyArray<AgentMessage>,
  options: PreviewSummaryMessageOptions = {}
) =>
  [
    options.header ?? defaultPreviewSummaryHeader,
    ...messages.map(message => previewAgentMessage(message, options))
  ].join('\n')

export const makePreviewSummaryMessage = (
  messages: ReadonlyArray<AgentMessage>,
  options: PreviewSummaryMessageOptions = {}
) => UserMessage.make({ content: makePreviewSummaryContent(messages, options) })
