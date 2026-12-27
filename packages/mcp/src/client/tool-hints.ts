import { Predicate, Struct } from 'effect'
import * as Schema from 'effect/Schema'
import type { McpSchema } from 'effect/ai'

/** Where a listed tool keeps its annotations as the server sent them. */
const sentAnnotationsKey = 'dev.yolk/annotations'

const hintNames = ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'] as const

const WireObject = Schema.Record(Schema.String, Schema.Unknown)

const isObject = Schema.is(WireObject)

/**
 * What a server says of a tool, as it said it: `undefined` is "not said", or said in no valid way.
 * They are the server's own claims, so a host trusts them as far as it trusts the server.
 */
export type McpToolHints = {
  readonly readOnlyHint: boolean | undefined
  readonly destructiveHint: boolean | undefined
  readonly idempotentHint: boolean | undefined
  readonly openWorldHint: boolean | undefined
}

/** Effect refuses a whole listing for one malformed hint, so such a hint counts as left out. */
const wellFormed = (annotations: typeof WireObject.Type) =>
  Object.fromEntries(
    Object.entries(annotations).filter(([name, value]) =>
      name === 'title'
        ? Predicate.isString(value)
        : !hintNames.some(hint => hint === name) || Predicate.isBoolean(value)
    )
  )

const keepSentHints = (tool: unknown) => {
  if (!isObject(tool) || !('annotations' in tool)) return tool

  const { annotations } = tool

  if (!isObject(annotations)) return Struct.omit(tool, ['annotations'])

  const meta = isObject(tool['_meta']) ? tool['_meta'] : {}

  return {
    ...tool,
    annotations: wellFormed(annotations),
    _meta: { ...meta, [sentAnnotationsKey]: annotations }
  }
}

/**
 * Effect's client fills in the hints a server left out, so "destructive" and "not said" read the
 * same. Hosts tell them apart, so what was sent goes along in the tool's `_meta`.
 */
export const keepSentAnnotations = (
  response: McpSchema.JsonRpcResponse
): McpSchema.JsonRpcResponse =>
  response.error === undefined &&
  isObject(response.result) &&
  Array.isArray(response.result['tools'])
    ? {
        ...response,
        result: { ...response.result, tools: response.result['tools'].map(keepSentHints) }
      }
    : response

/**
 * The hints of a tool that `connectMcp` or `layerMcpHttp` listed. A tool from another client says
 * nothing here, as what its server sent can no longer be told from Effect's defaults.
 */
export const mcpToolHints = ({ _meta }: Pick<McpSchema.Tool, '_meta'>): McpToolHints => {
  const sent = isObject(_meta) ? _meta[sentAnnotationsKey] : undefined

  const hint = (name: (typeof hintNames)[number]) => {
    const value = isObject(sent) ? sent[name] : undefined

    return Predicate.isBoolean(value) ? value : undefined
  }

  return {
    readOnlyHint: hint('readOnlyHint'),
    destructiveHint: hint('destructiveHint'),
    idempotentHint: hint('idempotentHint'),
    openWorldHint: hint('openWorldHint')
  }
}
