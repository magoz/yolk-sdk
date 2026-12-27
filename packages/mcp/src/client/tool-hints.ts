import { Predicate, Struct } from 'effect'
import * as Schema from 'effect/Schema'
import type { McpSchema } from 'effect/ai'

/** Where a listed tool keeps its annotations as the server sent them. */
const sentAnnotationsKey = 'dev.yolk/annotations'

const hintNames = ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'] as const

const JsonObject = Schema.Record(Schema.String, Schema.Unknown)

export type JsonObject = typeof JsonObject.Type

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
const wellFormed = (annotations: JsonObject) =>
  Object.fromEntries(
    Object.entries(annotations).filter(([name, value]) =>
      name === 'title'
        ? Predicate.isString(value)
        : !hintNames.some(hint => hint === name) || Predicate.isBoolean(value)
    )
  )

/**
 * Effect's client fills in the hints a server left out, so "destructive" and "not said" read the
 * same. Hosts tell them apart, so what was sent goes along in the tool's `_meta`. What a server
 * itself put there under that name is never taken for ours.
 */
export const keepSentHints = (tool: JsonObject) => {
  const { _meta: meta, annotations, ...rest } = tool

  const theirs = Predicate.isReadonlyObject(meta)
    ? Struct.omit(meta, [sentAnnotationsKey])
    : undefined

  if (Predicate.isReadonlyObject(annotations)) {
    return {
      ...rest,
      annotations: wellFormed(annotations),
      _meta: { ...theirs, [sentAnnotationsKey]: annotations }
    }
  }

  return theirs === undefined ? rest : { ...rest, _meta: theirs }
}

/**
 * The hints of a tool that `connectMcp` or `layerMcpHttp` listed. A tool from another client says
 * nothing here, as what its server sent can no longer be told from Effect's defaults.
 */
export const mcpToolHints = ({ _meta }: Pick<McpSchema.Tool, '_meta'>): McpToolHints => {
  const sent = Predicate.isReadonlyObject(_meta) ? _meta[sentAnnotationsKey] : undefined

  const hint = (name: (typeof hintNames)[number]) => {
    const value = Predicate.isReadonlyObject(sent) ? sent[name] : undefined

    return Predicate.isBoolean(value) ? value : undefined
  }

  return {
    readOnlyHint: hint('readOnlyHint'),
    destructiveHint: hint('destructiveHint'),
    idempotentHint: hint('idempotentHint'),
    openWorldHint: hint('openWorldHint')
  }
}
