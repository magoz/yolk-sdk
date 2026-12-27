import { Match, Predicate, Struct } from 'effect'
import * as Schema from 'effect/Schema'
import type { McpSchema } from 'effect/ai'
import { type JsonObject, keepSentHints } from './tool-hints.ts'

const isCacheScope = Schema.is(Schema.Literals(['public', 'private']))

const isMillis = Schema.is(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)))

/**
 * A discovery whose hints on how long it may be kept are missing or malformed is one that is not
 * kept, and it can be nothing but complete.
 */
const discovery = (result: JsonObject) => ({
  ...result,
  resultType: 'complete',
  ttlMs: isMillis(result['ttlMs']) ? result['ttlMs'] : 0,
  cacheScope: isCacheScope(result['cacheScope']) ? result['cacheScope'] : 'private'
})

/** `null` for a schema's `properties` or `required` says that it has none. */
const schemaWithoutNulls = (schema: unknown) =>
  Predicate.isReadonlyObject(schema)
    ? Struct.omit(
        schema,
        ['properties', 'required'].filter(name => schema[name] === null)
      )
    : schema

const listedTool = (tool: unknown) => {
  if (!Predicate.isReadonlyObject(tool)) return tool

  const inputSchema = schemaWithoutNulls(tool['inputSchema'])

  return keepSentHints(
    'outputSchema' in tool
      ? { ...tool, inputSchema, outputSchema: schemaWithoutNulls(tool['outputSchema']) }
      : { ...tool, inputSchema }
  )
}

const listing = (result: JsonObject) =>
  Array.isArray(result['tools']) ? { ...result, tools: result['tools'].map(listedTool) } : result

/** Base64 as `atob` takes it, with line breaks or without padding, as strict decoders want it. */
const paddedBase64 = (value: unknown) => {
  if (!Predicate.isString(value)) return value

  const text = value.replaceAll(/\s/g, '')

  return text.padEnd(Math.ceil(text.length / 4) * 4, '=')
}

const contentBlock = (block: unknown) => {
  if (!Predicate.isReadonlyObject(block)) return block

  const { data, resource } = block

  if (data !== undefined) return { ...block, data: paddedBase64(data) }

  return Predicate.isReadonlyObject(resource) && resource['blob'] !== undefined
    ? { ...block, resource: { ...resource, blob: paddedBase64(resource['blob']) } }
    : block
}

/** A server that has nothing but `structuredContent` to say may leave the content out. */
const callResult = (result: JsonObject) => {
  if (result['resultType'] === 'input_required') return result

  const content = result['content'] ?? []

  return { ...result, content: Array.isArray(content) ? content.map(contentBlock) : content }
}

/**
 * A server's answer as Effect's client can read it. That client refuses what the official one
 * takes, and what is refused is lost: a server of the modern era is taken for an older one, one
 * tool hides all the others, and a tool that has run is asked to run again.
 */
export const readable = (method: string) => {
  const read = Match.value(method).pipe(
    Match.when('server/discover', () => discovery),
    Match.when('tools/list', () => listing),
    Match.when('tools/call', () => callResult),
    Match.orElse(() => undefined)
  )

  return (response: McpSchema.JsonRpcResponse): McpSchema.JsonRpcResponse =>
    read !== undefined &&
    response.error === undefined &&
    Predicate.isReadonlyObject(response.result)
      ? { ...response, result: read(response.result) }
      : response
}
