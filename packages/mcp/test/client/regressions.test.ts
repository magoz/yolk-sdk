import { describe, expect, it } from '@effect/vitest'
import { AudioPart, ImagePart, TextPart, inlineBase64Source } from '@yolk-sdk/agent/protocol'
import { toolCallResultToToolResult } from '../../src/client'

describe('MCP anti-slop preview regressions', () => {
  it('keeps Vitest toEqual/toMatchObject contracts for owned content constructors', () => {
    const result = toolCallResultToToolResult({
      toolCallId: 'call_1',
      result: {
        isError: true,
        structuredContent: { answer: 42 },
        content: [
          { type: 'text', text: 'hello' },
          { type: 'image', data: 'abc', mimeType: 'image/png' },
          { type: 'audio', data: 'def', mimeType: 'audio/mpeg' }
        ]
      }
    })

    const constructed = [
      TextPart.make({ text: 'hello' }),
      ImagePart.make({ source: inlineBase64Source('abc'), mimeType: 'image/png' }),
      AudioPart.make({ source: inlineBase64Source('def'), mimeType: 'audio/mpeg' })
    ]

    expect(result.content).toEqual(constructed)
    expect(result).toMatchObject({
      toolCallId: 'call_1',
      isError: true,
      structuredContent: { answer: 42 },
      content: constructed
    })
  })

  it('decodes content-block string fields through Schema.String', () => {
    const result = toolCallResultToToolResult({
      toolCallId: 'call_2',
      result: {
        content: [
          { type: 'text', text: 'ok' },
          { type: 'text', text: 1 },
          { type: 'image', data: 2, mimeType: 'image/png' }
        ]
      }
    })

    expect(result.content).toEqual([
      TextPart.make({ text: 'ok' }),
      TextPart.make({ text: '' }),
      TextPart.make({ text: 'MCP image: image' })
    ])
  })
})
