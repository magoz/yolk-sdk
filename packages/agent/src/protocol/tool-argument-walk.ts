import { Predicate, Result, Schema } from 'effect'
import type { ToolJsonSchema } from './tool.ts'

// Shared bounded walk over the advertised schema, before provider admission or tool dispatch.
type JsonObject = Schema.JsonObject

const maxSchemaDepth = 32

const localDefinitionPrefix = '#/$defs/'

const isJson = Schema.is(Schema.Json)

const isJsonObject = (value: Schema.Json | undefined): value is JsonObject =>
  Predicate.isObject(value)

const isJsonArray = (value: Schema.Json | undefined): value is Schema.JsonArray =>
  Array.isArray(value)

const jsonObject = (value: Schema.Json | undefined): JsonObject | undefined =>
  isJsonObject(value) ? value : undefined

const ownValue = (record: JsonObject, key: string): Schema.Json | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined

const schemaArray = (record: JsonObject, key: string): ReadonlyArray<Schema.Json> | undefined => {
  const value = ownValue(record, key)

  return Array.isArray(value) ? value : undefined
}

const schemaRecord = (record: JsonObject, key: string): JsonObject | undefined =>
  jsonObject(ownValue(record, key))

const requiredKeys = (schema: JsonObject): ReadonlySet<string> =>
  new Set((schemaArray(schema, 'required') ?? []).filter(Predicate.isString))

// `#/$defs/<token>` with a single JSON Pointer token (RFC 6901: `~1` is `/`, `~0` is `~`).
// Multi-segment, percent-encoded, or invalid escapes are not resolved, so the reference stays
// unknown instead of picking the wrong definition.
const definitionName = (ref: string): string | undefined => {
  if (!ref.startsWith(localDefinitionPrefix)) return undefined

  const token = ref.slice(localDefinitionPrefix.length)

  if (token.includes('/') || token.includes('%') || /~(?![01])/.test(token)) return undefined

  return token.replaceAll('~1', '/').replaceAll('~0', '~')
}

type RefWalk = {
  // Every object visited along the `$ref` chain, starting with the schema itself.
  readonly hops: ReadonlyArray<JsonObject>
  readonly resolved: Schema.Json | undefined
}

const walkRefs = (schema: Schema.Json | undefined, definitions: JsonObject): RefWalk => {
  const hops: Array<JsonObject> = []
  let current = schema

  for (let hop = 0; hop < maxSchemaDepth; hop++) {
    const record = jsonObject(current)

    if (record === undefined) return { hops, resolved: current }

    hops.push(record)

    const ref = ownValue(record, '$ref')
    const name = Predicate.isString(ref) ? definitionName(ref) : undefined

    if (name === undefined || !Object.hasOwn(definitions, name)) {
      return { hops, resolved: current }
    }

    current = definitions[name]
  }

  return { hops, resolved: current }
}

// A schema whose `$ref` did not resolve (non-local, `#/definitions/...`, escaped beyond a single
// token, missing, or too deep) is unknown: its siblings may be ignored by the dialect (draft-07),
// so it never justifies a drop.
const isUnresolvedRef = (record: JsonObject) => Object.hasOwn(record, '$ref')

const resolveSchema = (
  schema: Schema.Json | undefined,
  definitions: JsonObject
): Schema.Json | undefined => walkRefs(schema, definitions).resolved

const jsonTypeOf = (value: Schema.Json) => {
  if (value === null) return 'null'

  if (Array.isArray(value)) return 'array'

  if (Predicate.isString(value)) return 'string'

  if (Predicate.isNumber(value)) return 'number'

  if (Predicate.isBoolean(value)) return 'boolean'

  return 'object'
}

const typeAccepts = (type: Schema.Json | undefined, value: Schema.Json) => {
  const valueType = jsonTypeOf(value)

  const accepts = (candidate: Schema.Json) =>
    candidate === valueType ||
    (candidate === 'integer' && Predicate.isNumber(value) && Number.isInteger(value))

  if (Predicate.isString(type)) return accepts(type)

  if (Array.isArray(type)) return type.some(accepts)

  return true
}

// Schema records already visited for one value level of normalization. Each record is applied at
// most once per value, so `$ref` cycles terminate; across property paths the walk budget bounds
// total work. A skipped revisit only means fewer drops, so it stays fail-closed.
type Visited = Set<JsonObject>

// Memoized `admitsNull` results for one call: each schema record is evaluated once, so shared
// `$ref`s stay linear and exact. A record still being evaluated (a `$ref` cycle) counts as
// admitting `null`, which only means fewer drops.
type NullMemo = Map<JsonObject, boolean>

/** Whether a JSON Schema admits `null`. Unconstrained or unknown schemas conservatively do. */
const admitsNull = (
  schema: Schema.Json | undefined,
  definitions: JsonObject,
  depth: number,
  memo: NullMemo
): boolean => {
  if (depth > maxSchemaDepth) return true

  // Keywords beside a `$ref` still apply; `nullable` on any hop must not be lost by resolving.
  if (walkRefs(schema, definitions).hops.some(hop => ownValue(hop, 'nullable') === true)) {
    return true
  }

  const resolved = resolveSchema(schema, definitions)

  if (Predicate.isBoolean(resolved)) return resolved

  const record = jsonObject(resolved)

  if (record === undefined || isUnresolvedRef(record)) return true

  const known = memo.get(record)

  if (known !== undefined) return known

  memo.set(record, true)

  const result = recordAdmitsNull(record, definitions, depth, memo)

  memo.set(record, result)

  return result
}

const recordAdmitsNull = (
  record: JsonObject,
  definitions: JsonObject,
  depth: number,
  memo: NullMemo
): boolean => {
  // OpenAPI-style `nullable: true` (common in MCP servers) admits `null` alongside `type`.
  if (ownValue(record, 'nullable') === true) return true

  if (Object.hasOwn(record, 'type') && !typeAccepts(record['type'], null)) return false

  if (Object.hasOwn(record, 'const') && record['const'] !== null) return false

  const enumValues = schemaArray(record, 'enum')

  if (enumValues !== undefined && !enumValues.includes(null)) return false

  for (const key of ['anyOf', 'oneOf']) {
    const members = schemaArray(record, key)

    if (
      members !== undefined &&
      !members.some(item => admitsNull(item, definitions, depth + 1, memo))
    ) {
      return false
    }
  }

  const allOf = schemaArray(record, 'allOf')

  return allOf === undefined || allOf.every(item => admitsNull(item, definitions, depth + 1, memo))
}

// Literal comparison is exact only for primitives; object/array literals never eliminate.
const matchesLiteral = (schema: JsonObject, value: Schema.Json) => {
  if (Object.hasOwn(schema, 'const')) {
    const literal = schema['const']

    return (
      literal === value || Predicate.isObjectOrArray(literal) || Predicate.isObjectOrArray(value)
    )
  }

  const enumValues = schemaArray(schema, 'enum')

  return (
    enumValues === undefined ||
    enumValues.includes(value) ||
    Predicate.isObjectOrArray(value) ||
    enumValues.some(Predicate.isObjectOrArray)
  )
}

/** Whether a union member can still describe the value. A member is eliminated only on certain
 * grounds: a boolean `false` schema, a JSON `type` mismatch, a primitive literal mismatch (member
 * or declared property discriminator), or a missing required key. Closed property sets never
 * eliminate a member (`patternProperties`, nested composition and `$ref` make them uncertain), so
 * an uncertain union stays ambiguous and its value is left untouched. Optional `null` values count
 * as absent so a strict-mode `null` does not disqualify the intended member.
 */
const unionMemberMatches = (
  member: Schema.Json,
  value: Schema.Json,
  definitions: JsonObject
): boolean => {
  const resolved = resolveSchema(member, definitions)

  if (Predicate.isBoolean(resolved)) return resolved

  const record = jsonObject(resolved)

  if (record === undefined || isUnresolvedRef(record)) return true

  if (Object.hasOwn(record, 'type') && !typeAccepts(record['type'], value)) return false

  if (!matchesLiteral(record, value)) return false

  const valueRecord = jsonObject(value)

  if (valueRecord === undefined) return true

  const properties = schemaRecord(record, 'properties') ?? {}
  const required = requiredKeys(record)

  for (const key of required) {
    if (!Object.hasOwn(valueRecord, key)) return false
  }

  for (const [key, propertyValue] of Object.entries(valueRecord)) {
    const propertySchema = resolveSchema(ownValue(properties, key), definitions)

    if (propertySchema === undefined) continue

    if (propertyValue === null && !required.has(key)) continue

    const propertyRecord = jsonObject(propertySchema)

    if (
      propertyRecord !== undefined &&
      !isUnresolvedRef(propertyRecord) &&
      !matchesLiteral(propertyRecord, propertyValue)
    ) {
      return false
    }
  }

  return true
}

// Per-call walk state. `budget` bounds total schema visits so hostile schemas (shared refs reached
// through many property paths) cannot stall dispatch; once spent, the rest of the value is left
// unchanged, which only means fewer drops. Each drop made before that is independently justified.
type Walk = {
  readonly mode: 'omitNull' | 'decodeContainers' | 'detectContainers'
  foundContainer?: boolean
  readonly definitions: JsonObject
  readonly prefixItems: boolean
  readonly budget: { remaining: number }
}

const maxSchemaVisits = 10_000

// Every alternative must explicitly require a container or null. Unknown schema shapes,
// unresolved references and unions admitting text must preserve even JSON-looking strings.
const containerTypes = (schema: Schema.Json, walk: Walk, depth: number): ReadonlyArray<string> => {
  if (depth > maxSchemaDepth || walk.budget.remaining <= 0) return []
  walk.budget.remaining -= 1
  const record = jsonObject(resolveSchema(schema, walk.definitions))

  if (record === undefined || isUnresolvedRef(record)) return []
  const type = ownValue(record, 'type')

  if (Predicate.isString(type)) return [type]

  if (isJsonArray(type) && type.every(Predicate.isString)) return type
  const members = schemaArray(record, 'anyOf') ?? schemaArray(record, 'oneOf')

  if (members === undefined) {
    // Every conjunct must hold. An untyped constraint cannot widen a known type.
    let allowed: ReadonlyArray<string> | undefined

    for (const member of schemaArray(record, 'allOf') ?? []) {
      if (walk.budget.remaining <= 0) return []
      const branch = containerTypes(member, walk, depth + 1)

      if (branch.length === 0) continue
      allowed = allowed === undefined ? branch : allowed.filter(kind => branch.includes(kind))
    }

    return allowed ?? []
  }

  const types = new Set<string>()

  for (const member of members) {
    const branch = containerTypes(member, walk, depth + 1)

    if (branch.length === 0) return []

    for (const kind of branch) types.add(kind)
  }

  return Array.from(types)
}

const decodeContainer = (schema: Schema.Json, text: string, walk: Walk, depth: number) => {
  const types = containerTypes(schema, walk, depth)

  if (
    !types.some(type => type === 'object' || type === 'array') ||
    types.some(type => type !== 'object' && type !== 'array' && type !== 'null')
  )
    return text
  walk.foundContainer = true

  if (walk.mode === 'detectContainers') return text
  const first = text.trimStart()[0]

  if (first !== '{' && first !== '[') return text

  // One layer only. Guard the recursive JSON check too: a deeply nested string must not
  // turn a recoverable argument error into a provider defect.
  return Result.getOrElse(
    Result.try(() => {
      const parsed: unknown = JSON.parse(text)

      return isJson(parsed) && types.includes(jsonTypeOf(parsed)) ? parsed : text
    }),
    () => text
  )
}

const normalizeObject = (
  schema: JsonObject,
  value: JsonObject,
  walk: Walk,
  depth: number
): JsonObject => {
  const properties = schemaRecord(schema, 'properties')

  // With `patternProperties`, an undeclared key may be governed by a pattern rather than by
  // `additionalProperties`; never normalize undeclared keys through it then.
  const additionalProperties = Object.hasOwn(schema, 'patternProperties')
    ? undefined
    : ownValue(schema, 'additionalProperties')

  if (properties === undefined && jsonObject(additionalProperties) === undefined) return value

  const required = requiredKeys(schema)
  // Entries, not property assignment: an own `__proto__` key must stay an own key (and fail
  // decoding as unknown) instead of replacing the rebuilt object's prototype.
  const entries: Array<readonly [string, Schema.Json]> = []
  let changed = false

  for (const [key, propertyValue] of Object.entries(value)) {
    // Once the walk budget is spent, keep every remaining entry unchanged.
    if (walk.budget.remaining <= 0) {
      entries.push([key, propertyValue])

      continue
    }

    const declaredSchema = properties === undefined ? undefined : ownValue(properties, key)
    const propertySchema = declaredSchema ?? additionalProperties

    // `null` means "not sent" only where this property's own declaration rejects `null`. Every
    // applicable schema must accept a value, so one rejecting declaration means the `null` could
    // never have been accepted and no meaning is lost. Undeclared keys are never touched:
    // decoding rejects them with a hint naming the allowed keys.
    if (
      walk.mode === 'omitNull' &&
      propertyValue === null &&
      declaredSchema !== undefined &&
      !required.has(key) &&
      !admitsNull(declaredSchema, walk.definitions, 0, new Map())
    ) {
      changed = true

      continue
    }

    const normalizedValue =
      walk.mode !== 'omitNull' && declaredSchema !== undefined && Predicate.isString(propertyValue)
        ? decodeContainer(declaredSchema, propertyValue, walk, depth + 1)
        : jsonObject(propertySchema) === undefined
          ? propertyValue
          : normalizeValue(propertySchema, propertyValue, walk, depth + 1, new Set())

    changed ||= normalizedValue !== propertyValue
    entries.push([key, normalizedValue])
  }

  return changed ? Object.fromEntries(entries) : value
}

const normalizeArray = (
  schema: JsonObject,
  value: ReadonlyArray<Schema.Json>,
  walk: Walk,
  depth: number
): ReadonlyArray<Schema.Json> => {
  const prefixItems = schemaArray(schema, 'prefixItems') ?? []

  // `prefixItems` is a 2020-12 keyword: other dialects ignore it and may apply `items` to every
  // element. Leave such arrays unchanged rather than guess.
  if (!walk.prefixItems && prefixItems.length > 0) return value

  const items = ownValue(schema, 'items')
  let changed = false

  const normalized = value.map((item, index) => {
    const itemSchema = index < prefixItems.length ? prefixItems[index] : items

    if (jsonObject(itemSchema) === undefined) return item

    const normalizedItem = normalizeValue(itemSchema, item, walk, depth + 1, new Set())

    changed ||= normalizedItem !== item

    return normalizedItem
  })

  return changed ? normalized : value
}

const normalizeUnion = (
  members: ReadonlyArray<Schema.Json>,
  value: Schema.Json,
  walk: Walk,
  depth: number,
  visited: Visited
): Schema.Json => {
  const candidates = members.filter(member => unionMemberMatches(member, value, walk.definitions))
  const [candidate] = candidates

  // Ambiguous or unmatched unions stay untouched; the decoder reports the real error.
  return candidates.length === 1
    ? normalizeValue(candidate, value, walk, depth + 1, visited)
    : value
}

const normalizeValue = (
  schema: Schema.Json | undefined,
  value: Schema.Json,
  walk: Walk,
  depth: number,
  visited: Visited
): Schema.Json => {
  if (depth > maxSchemaDepth || !(isJsonObject(value) || isJsonArray(value))) return value

  const resolved = jsonObject(resolveSchema(schema, walk.definitions))

  if (
    resolved === undefined ||
    isUnresolvedRef(resolved) ||
    visited.has(resolved) ||
    walk.budget.remaining <= 0
  ) {
    return value
  }

  walk.budget.remaining -= 1
  visited.add(resolved)

  let normalized: Schema.Json = value

  for (const member of schemaArray(resolved, 'allOf') ?? []) {
    normalized = normalizeValue(member, normalized, walk, depth + 1, visited)
  }

  for (const key of ['anyOf', 'oneOf']) {
    const members = schemaArray(resolved, key)

    if (members !== undefined) {
      normalized = normalizeUnion(members, normalized, walk, depth, visited)
    }
  }

  if (isJsonArray(normalized)) return normalizeArray(resolved, normalized, walk, depth)

  const record = jsonObject(normalized)

  return record === undefined ? normalized : normalizeObject(resolved, record, walk, depth)
}

// `prefixItems` semantics are 2020-12 (also the OpenAPI 3.1 base dialect); absent `$schema`
// follows the 2020-12 documents Yolk advertises.
const hasPrefixItemsDialect = (root: JsonObject | undefined) => {
  const dialect = root === undefined ? undefined : ownValue(root, '$schema')

  return !Predicate.isString(dialect) || /2020-12|oas\/3\.1/.test(dialect)
}

// A `$id` below the root rebases `$ref` resolution (and may hide definitions behind its own
// `$defs`); root-`$defs` resolution would then pick the wrong schema. Such documents are left
// unchanged. Bounded scan; data positions (`const`, `default`, ...) can only cause a skip.
const maxScannedNodes = 10_000

const hasNestedResourceId = (root: Schema.Json): boolean => {
  const pending: Array<Schema.Json> = [root]
  let scanned = 0

  while (pending.length > 0) {
    const node = pending.pop()

    scanned += 1

    if (scanned > maxScannedNodes) return true

    if (isJsonObject(node) && node !== root && Object.hasOwn(node, '$id')) return true

    const children = isJsonArray(node) ? node : isJsonObject(node) ? Object.values(node) : []

    // Enqueue one by one (no argument spread) and stop at the bound: huge `enum`/`default` data
    // must not throw or stall before the limit applies.
    for (const child of children) {
      if (pending.length + scanned > maxScannedNodes) return true

      pending.push(child)
    }
  }

  return false
}

// Keep provider repairs separate from optional-null handling: the latter belongs to dispatch.
const walkContainers = (
  parameters: ToolJsonSchema,
  params: unknown,
  mode: 'decodeContainers' | 'detectContainers'
) => {
  if (Predicate.isBoolean(parameters) || !isJson(params) || hasNestedResourceId(parameters))
    return { params, found: false }

  const walk: Walk = {
    mode,
    definitions: schemaRecord(parameters, '$defs') ?? {},
    prefixItems: hasPrefixItemsDialect(parameters),
    budget: { remaining: maxSchemaVisits }
  }

  const normalized = normalizeValue(parameters, params, walk, 0, new Set())

  return { params: normalized, found: walk.foundContainer === true }
}

export const decodeQuotedContainers = (parameters: ToolJsonSchema, params: unknown) =>
  walkContainers(parameters, params, 'decodeContainers').params

export const containerArgumentHint = (parameters: ToolJsonSchema, params: unknown) =>
  walkContainers(parameters, params, 'detectContainers').found
    ? '\nReceived a string for an object or array argument. Send native JSON without surrounding quotes.'
    : ''

export const normalizeOptionalNulls = (parameters: ToolJsonSchema, input: unknown): unknown => {
  if (!isJson(input) || hasNestedResourceId(parameters)) return input

  const root = Predicate.isBoolean(parameters) ? undefined : parameters

  const walk: Walk = {
    mode: 'omitNull',
    definitions: root === undefined ? {} : (schemaRecord(root, '$defs') ?? {}),
    prefixItems: hasPrefixItemsDialect(root),
    budget: { remaining: maxSchemaVisits }
  }

  return normalizeValue(parameters, input, walk, 0, new Set())
}
