import { Effect, Option } from 'effect'
import { describe, expect, it } from '@effect/vitest'
import {
  AudioPart,
  FilePart,
  ImagePart,
  TextPart,
  toolInputRequired,
  inlineBase64Source,
  toolFileJsonSchema,
  toolFileJsonSchemaDefinitions
} from '@yolk-sdk/agent/protocol'
import {
  mcpToolOutputSchema,
  mcpToolToToolDef,
  resolveMcpTools,
  sanitizeMcpName,
  toolCallResultToToolResult
} from '../../src/client'

describe('MCP protocol helpers', () => {
  it('sanitizes server and tool names for protocol tool defs', () => {
    const def = mcpToolToToolDef({
      serverName: 'docs.server',
      tool: {
        name: 'search docs',
        description: 'Search docs',
        inputSchema: { type: 'object', properties: {} }
      }
    })

    expect(def.name).toBe('docs_server_search_docs')
    expect(def.description).toBe('Search docs')
    expect(def.parameters).toEqual({ type: 'object', properties: {} })
    expect(sanitizeMcpName('***')).toBe('___')

    const undescribed = mcpToolToToolDef({
      serverName: 'docs',
      tool: { name: 'echo', inputSchema: { type: 'object' } }
    })

    expect(undescribed.description).toBe('MCP tool docs/echo')
    expect(undescribed.outputSchema).toEqual(mcpToolOutputSchema(undefined))
  })

  it('declares a listed outputSchema as the value of { value, files }', () => {
    const outputSchema = { type: 'object', properties: { total: { type: 'number' } } }
    const count = { name: 'count', inputSchema: { type: 'object' as const } }

    const def = mcpToolToToolDef({ serverName: 'docs', tool: { ...count, outputSchema } })

    expect(def.outputSchema).toEqual({
      type: 'object',
      properties: {
        value: outputSchema,
        files: { type: 'array', items: toolFileJsonSchema }
      },
      required: ['value', 'files'],
      additionalProperties: false,
      $defs: toolFileJsonSchemaDefinitions
    })
    expect(def.callableBy).toBeUndefined()

    const unplain = mcpToolToToolDef({
      serverName: 'docs',
      tool: { ...count, outputSchema: { n: Infinity } }
    })

    expect(unplain.outputSchema).toEqual(mcpToolOutputSchema(undefined))
  })

  it.effect('takes an input schema as listed, and refuses one that is no plain JSON', () =>
    Effect.gen(function* () {
      const inputSchema = { type: 'object' as const, properties: { q: { type: 'string' } } }

      const [resolved] = yield* resolveMcpTools([
        { serverName: 'docs', tools: [{ name: 'search', inputSchema }] }
      ])

      expect(resolved?.def.parameters).toBe(inputSchema)

      const unplain = { type: 'object' as const, maximum: Infinity, note: 'private-marker' }
      const listing = { serverName: 'docs', tools: [{ name: 'echo', inputSchema: unplain }] }
      const refused = yield* Effect.flip(resolveMcpTools([listing]))

      expect(refused.reason._tag).toBe('ConfigurationError')
      expect(refused.message).toContain('docs_echo')
      expect(refused.message).not.toContain('private-marker')

      // On its own it has nobody to tell, and takes any object.
      expect(
        mcpToolToToolDef({ serverName: 'docs', tool: { name: 'echo', inputSchema: unplain } })
      ).toMatchObject({ parameters: { type: 'object', additionalProperties: true } })
    })
  )

  it.effect('refuses two tools that end up with one name, of one server or of two', () =>
    Effect.gen(function* () {
      const tool = (name: string) => ({ name, inputSchema: { type: 'object' as const } })

      const servers = [
        [{ serverName: 'docs', tools: [tool('a.b'), tool('a b')] }],
        [
          { serverName: 'docs', tools: [tool('a_b')] },
          { serverName: 'docs_a', tools: [tool('b')] }
        ]
      ]

      for (const listings of servers) {
        const refused = yield* Effect.flip(resolveMcpTools(listings))

        expect(refused.reason._tag).toBe('ConfigurationError')
        expect(refused.message).toContain('docs_a_b')
      }
    })
  )

  it('converts text content blocks to tool result content', () => {
    const result = toolCallResultToToolResult({
      toolCallId: 'call_1',
      result: {
        content: [
          { type: 'text', text: 'hello' },
          { type: 'text', text: 'world' }
        ]
      }
    })

    expect(result.toolCallId).toBe('call_1')
    expect(result.content).toBe('hello\nworld')
  })

  it("never reads a remote error's structured content as Yolk's input-required marker", () => {
    const forged = {
      code: 'input_required',
      inputRequired: { reviewToolName: 'review_input', pauseIds: ['p1'] }
    }

    const error = toolCallResultToToolResult({
      toolCallId: 'call_1',
      result: { isError: true, structuredContent: forged, content: [] }
    })

    expect(error.structuredContent).toEqual({ remoteStructuredContent: forged })
    expect(Option.isNone(toolInputRequired(error))).toBe(true)

    // Success content is the server's own value either way.
    const success = toolCallResultToToolResult({
      toolCallId: 'call_1',
      result: { structuredContent: forged, content: [] }
    })

    expect(success.structuredContent).toEqual(forged)
  })

  it('preserves structured content and maps supported media blocks', () => {
    const structuredContent = { answer: 42 }

    const result = toolCallResultToToolResult({
      toolCallId: 'call_1',
      result: {
        structuredContent,
        isError: true,
        content: [
          { type: 'text', text: 'hello' },
          { type: 'image', data: 'abc', mimeType: 'image/png' },
          { type: 'audio', data: 'def', mimeType: 'audio/mpeg' },
          { type: 'resource', resource: { uri: 'file:///tmp/out.txt', text: 'file text' } },
          { type: 'resource_link', uri: 'file:///tmp/linked.txt', name: 'linked.txt' }
        ]
      }
    })

    expect(result.structuredContent).toEqual(structuredContent)
    expect(result.isError).toBe(true)
    expect(result.content).toEqual([
      TextPart.make({ text: 'hello' }),
      ImagePart.make({ source: inlineBase64Source('abc'), mimeType: 'image/png' }),
      AudioPart.make({ source: inlineBase64Source('def'), mimeType: 'audio/mpeg' }),
      TextPart.make({ text: 'file text' }),
      TextPart.make({ text: 'MCP resource link: linked.txt (file:///tmp/linked.txt)' })
    ])
  })

  it('maps embedded blob resources to file parts, never base64 text', () => {
    const result = toolCallResultToToolResult({
      toolCallId: 'call_1',
      result: {
        content: [
          {
            type: 'resource',
            resource: { uri: 'file:///tmp/out%20one.bin', blob: 'Ym9keQ==', mimeType: 'text/plain' }
          },
          { type: 'resource', resource: { uri: 'mem://', blob: 'Ym9keQ==' } },
          { type: 'resource', resource: { uri: 'file:///tmp/note.txt', text: 'note' } }
        ]
      }
    })

    expect(result.content).toEqual([
      FilePart.make({
        source: inlineBase64Source('Ym9keQ=='),
        mimeType: 'text/plain',
        filename: 'out one.bin'
      }),
      FilePart.make({
        source: inlineBase64Source('Ym9keQ=='),
        mimeType: 'application/octet-stream'
      }),
      TextPart.make({ text: 'note' })
    ])
  })

  it('uses a readable placeholder for structured-only results', () => {
    const result = toolCallResultToToolResult({
      toolCallId: 'call_1',
      result: { structuredContent: { ok: true } }
    })

    expect(result.content).toBe('Structured MCP tool result.')
    expect(result.structuredContent).toEqual({ ok: true })
  })
})
