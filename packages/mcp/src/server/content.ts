/** A Yolk tool definition and result as Effect's MCP `Tool` and `CallToolResult`. */
import { Array as Arr, Match, Option, Result } from 'effect'
import * as Schema from 'effect/Schema'
import { McpSchema } from 'effect/ai'
import { Base64 } from 'effect/encoding'
import {
  attachmentSourceBase64,
  attachmentSourcePreview,
  contentParts,
  filePartText,
  type ContentPart,
  type ToolDef,
  type ToolResult
} from '@yolk-sdk/agent/protocol'
import type { McpServerToolAnnotations } from './tools.ts'

type Source = Parameters<typeof attachmentSourceBase64>[0]

type Block = McpSchema.ContentBlock

const textBlock = (text: string): Block => ({ type: 'text', text })

/** Effect's blocks hold bytes and encode them again: data that is no base64 leaves as its label. */
const sourceBytes = (source: Source) =>
  Option.flatMap(attachmentSourceBase64(source), data => Result.getSuccess(Base64.decode(data)))

const fileBlock = (filename: string, mimeType: string, blob: Uint8Array): Block => ({
  type: 'resource',
  resource: { uri: `file:///${encodeURIComponent(filename)}`, mimeType, blob }
})

const contentBlock = (part: ContentPart): Block =>
  Match.value(part).pipe(
    Match.withReturnType<Block>(),
    Match.tag('Text', current => textBlock(current.text)),
    Match.tag('Image', ({ mimeType, source }) =>
      Option.match(sourceBytes(source), {
        onNone: () => textBlock(`Image attachment: ${attachmentSourcePreview(source)}`),
        onSome: data => ({ type: 'image', data, mimeType })
      })
    ),
    Match.tag('Audio', ({ mimeType, source }) =>
      Option.match(sourceBytes(source), {
        onNone: () => textBlock(`Audio attachment: ${attachmentSourcePreview(source)}`),
        onSome: data => ({ type: 'audio', data, mimeType })
      })
    ),
    Match.tag('Document', ({ filename, mimeType, source }) =>
      Option.match(sourceBytes(source), {
        onNone: () => textBlock(`Document attachment: ${attachmentSourcePreview(source)}`),
        onSome: blob => fileBlock(filename, mimeType, blob)
      })
    ),
    // Inline file bytes leave as an embedded resource; a captured file only as its label.
    Match.tag('File', current =>
      Option.match(sourceBytes(current.source), {
        onNone: () => textBlock(filePartText(current)),
        onSome: blob => fileBlock(current.filename ?? 'file', current.mimeType, blob)
      })
    ),
    Match.exhaustive
  )

export const callToolResult = (result: ToolResult) =>
  new McpSchema.CallToolResult({
    content: Arr.map(contentParts(result.content), contentBlock),
    isError: result.isError,
    structuredContent: result.structuredContent
  })

export const errorCallToolResult = (message: string) =>
  new McpSchema.CallToolResult({ content: [textBlock(message)], isError: true })

const decodeInputSchema = Schema.decodeUnknownOption(McpSchema.ToolJson)

/** The input schema a tool is listed with and its arguments are checked against. */
export const toolInputSchema = (def: ToolDef): McpSchema.ToolJson =>
  Option.getOrElse(decodeInputSchema(def.parameters), () => ({
    type: 'object',
    additionalProperties: true
  }))

/**
 * `ToolDef.outputSchema` stays unlisted. An official client refuses a result without a matching
 * `structuredContent`, also when the tool has run, and Yolk tools may answer in text alone.
 */
export const listedTool = (def: ToolDef, annotations: McpServerToolAnnotations | undefined) =>
  new McpSchema.Tool({
    name: def.name,
    description: def.description,
    inputSchema: toolInputSchema(def),
    annotations: annotations === undefined ? undefined : McpSchema.ToolAnnotations.make(annotations)
  })
