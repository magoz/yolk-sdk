import { describe, expect, it } from '@effect/vitest'
import { geminiToolParameters } from '../../../src/providers/google/tool-schema-internal.ts'

describe('Gemini tool parameters', () => {
  it('gives the root an object type and drops the empty-struct marker', () => {
    expect(geminiToolParameters({})).toEqual({ type: 'object' })
    expect(geminiToolParameters({ properties: { a: { type: 'string' } } })).toEqual({
      type: 'object',
      properties: { a: { type: 'string' } }
    })
    expect(geminiToolParameters({ type: 'object', not: { type: 'null' } })).toEqual({
      type: 'object'
    })
    expect(geminiToolParameters(null)).toEqual({ type: 'object' })
  })

  it('keeps only required names that are properties', () => {
    expect(
      geminiToolParameters({
        type: 'object',
        properties: { city: { type: 'string' } },
        required: ['city', 'country']
      })
    ).toEqual({ type: 'object', properties: { city: { type: 'string' } }, required: ['city'] })
  })

  it('turns draft-04 boolean exclusive bounds into numbers', () => {
    expect(
      geminiToolParameters({
        type: 'object',
        properties: {
          above: { type: 'number', minimum: 1, exclusiveMinimum: true },
          below: { type: 'number', maximum: 9, exclusiveMaximum: false }
        }
      })
    ).toEqual({
      type: 'object',
      properties: {
        above: { type: 'number', exclusiveMinimum: 1 },
        below: { type: 'number', maximum: 9 }
      }
    })
  })

  it('turns draft-07 tuples into prefixItems', () => {
    expect(
      geminiToolParameters({
        type: 'object',
        properties: {
          pair: {
            type: 'array',
            items: [{ type: 'string' }, { type: 'number' }],
            additionalItems: { type: 'boolean' }
          }
        }
      })
    ).toEqual({
      type: 'object',
      properties: {
        pair: {
          type: 'array',
          prefixItems: [{ type: 'string' }, { type: 'number' }],
          items: { type: 'boolean' }
        }
      }
    })
  })

  it('cuts a required self-reference but keeps an optional one', () => {
    const node = {
      type: 'object',
      properties: {
        next: { $ref: '#/$defs/node' },
        children: { type: 'array', items: { $ref: '#/$defs/node' } }
      },
      required: ['next', 'children']
    }

    expect(geminiToolParameters({ type: 'object', $defs: { node } })).toEqual({
      type: 'object',
      $defs: {
        node: {
          type: 'object',
          properties: { next: {}, children: { type: 'array', items: { $ref: '#/$defs/node' } } },
          required: ['next', 'children']
        }
      }
    })
  })

  it('leaves literal data as it is', () => {
    const schema = {
      type: 'object',
      properties: { mode: { type: 'string', enum: ['a', 'b'], default: 'a' } },
      examples: [{ required: 'not a keyword here' }]
    }

    expect(geminiToolParameters(schema)).toEqual(schema)
  })
})
