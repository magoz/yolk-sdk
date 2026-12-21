import {
  assistantContent,
  assistantHostToolCalls,
  assistantReasoningText,
  filePartText,
  base64ToBytes,
  isTextDocumentMimeType,
  noteContent,
  type AgentMessage,
  type Content
} from '@yolk-sdk/agent/protocol'
import { Inspectable, Match, Predicate, Result } from 'effect'

export type TokenEstimateOptions = {
  readonly charactersPerToken?: number
  readonly countTextTokens?: (text: string) => number
  readonly mediaPartTokens?: number
  readonly messageOverheadTokens?: number
}

export type MessageTokenEstimator = (message: AgentMessage) => number

export type TranscriptTokenEstimator = (messages: ReadonlyArray<AgentMessage>) => number

export const defaultCharactersPerToken = 4

export const defaultMediaPartTokens = 512

export const defaultMessageOverheadTokens = 6

const charactersPerToken = (options: TokenEstimateOptions) =>
  Math.max(1, options.charactersPerToken ?? defaultCharactersPerToken)

const mediaPartTokens = (options: TokenEstimateOptions) =>
  Math.max(0, options.mediaPartTokens ?? defaultMediaPartTokens)

const messageOverheadTokens = (options: TokenEstimateOptions) =>
  Math.max(0, options.messageOverheadTokens ?? defaultMessageOverheadTokens)

export const estimateTextTokens = (text: string, options: TokenEstimateOptions = {}) =>
  Math.max(
    0,
    Math.ceil(options.countTextTokens?.(text) ?? text.length / charactersPerToken(options))
  )

export const estimateContentTokens = (content: Content, options: TokenEstimateOptions = {}) => {
  if (Predicate.isString(content)) {
    return estimateTextTokens(content, options)
  }

  return content.reduce(
    (total, part) =>
      total +
      Match.value(part).pipe(
        Match.tag('Text', current => estimateTextTokens(current.text, options)),
        Match.tag('Image', 'Audio', () => mediaPartTokens(options)),
        Match.tag('Document', document => {
          if (
            !Predicate.isTagged(document.source, 'InlineBase64') ||
            !isTextDocumentMimeType(document.mimeType)
          ) {
            return mediaPartTokens(options)
          }

          const { data } = document.source

          // Another encoding still costs about its text. Only broken base64 falls back to media.
          const decoded = Result.try(() => new TextDecoder().decode(base64ToBytes(data)))

          return Result.isSuccess(decoded)
            ? estimateTextTokens(
                `Document: ${document.title ?? document.filename}\n\n${decoded.success}`,
                options
              )
            : mediaPartTokens(options)
        }),
        Match.tag('File', current => estimateTextTokens(filePartText(current), options)),
        Match.exhaustive
      ),
    0
  )
}

export const estimateAgentMessageTokens = (
  message: AgentMessage,
  options: TokenEstimateOptions = {}
) => {
  return Match.value(message).pipe(
    Match.tag(
      'User',
      'ToolResult',
      current => estimateContentTokens(current.content, options) + messageOverheadTokens(options)
    ),
    // The lowered tag (`noteContent`) is what the provider reads.
    Match.tag(
      'Note',
      current =>
        estimateContentTokens(noteContent(current), options) + messageOverheadTokens(options)
    ),
    Match.tag(
      'Assistant',
      current =>
        estimateContentTokens(assistantContent(current), options) +
        estimateTextTokens(assistantReasoningText(current), options) +
        assistantHostToolCalls(current).reduce(
          (total, call) =>
            total +
            estimateTextTokens(call.id, options) +
            estimateTextTokens(call.name, options) +
            estimateTextTokens(Inspectable.toStringUnknown(call.params), options) +
            messageOverheadTokens(options),
          0
        ) +
        messageOverheadTokens(options)
    ),
    Match.exhaustive
  )
}

export const estimateAgentMessagesTokens = (
  messages: ReadonlyArray<AgentMessage>,
  options: TokenEstimateOptions = {}
) => messages.reduce((total, message) => total + estimateAgentMessageTokens(message, options), 0)
