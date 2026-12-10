import { Predicate } from 'effect'
import type * as Schema from 'effect/Schema'

/**
 * Gemini takes standard JSON Schema for function parameters but rejects a few shapes Effect
 * Schema emits: rewrites only those (required names that are not properties, draft-04 boolean
 * exclusive bounds, draft-07 tuples, self-references outside an optional position) and keeps
 * everything else, literal data included, as it is. Ported from OpenCode's Gemini sanitizer.
 */

const schemaMaps = new Set([
  'properties',
  'patternProperties',
  '$defs',
  'definitions',
  'dependentSchemas',
  'dependencies'
])

const literalValues = new Set(['const', 'default', 'enum', 'examples', 'dependentRequired'])

const isRecord = (value: Schema.Json | undefined): value is Schema.JsonObject =>
  value !== undefined && Predicate.isObject(value) && !Array.isArray(value)

const isArray = (value: Schema.Json | undefined): value is ReadonlyArray<Schema.Json> =>
  Array.isArray(value)

const mapValues = (
  record: Schema.JsonObject,
  map: (value: Schema.Json, key: string) => Schema.Json
): Schema.JsonObject =>
  Object.fromEntries(Object.entries(record).map(([key, value]) => [key, map(value, key)]))

const normalizeNode = (schema: Schema.Json): Schema.Json => {
  if (isArray(schema)) return schema.map(normalizeNode)

  if (!isRecord(schema)) return schema

  const properties = isRecord(schema['properties']) ? schema['properties'] : undefined

  return Object.fromEntries(
    Object.entries(schema).flatMap(
      ([key, value]): ReadonlyArray<readonly [string, Schema.Json]> => {
        if (literalValues.has(key)) return [[key, value]]

        if (schemaMaps.has(key) && isRecord(value)) return [[key, mapValues(value, normalizeNode)]]

        // `required` may only name declared properties.
        if (key === 'required' && properties !== undefined && isArray(value)) {
          return [
            [key, value.filter(name => Predicate.isString(name) && Object.hasOwn(properties, name))]
          ]
        }

        // Draft-04 boolean exclusive bounds become the numeric form.
        if (key === 'exclusiveMinimum' && Predicate.isBoolean(value)) {
          const minimum = schema['minimum']

          return value && Predicate.isNumber(minimum) ? [[key, minimum]] : []
        }

        if (key === 'exclusiveMaximum' && Predicate.isBoolean(value)) {
          const maximum = schema['maximum']

          return value && Predicate.isNumber(maximum) ? [[key, maximum]] : []
        }

        if (key === 'minimum' && schema['exclusiveMinimum'] === true) return []

        if (key === 'maximum' && schema['exclusiveMaximum'] === true) return []

        // Draft-07 tuples (`items` array plus `additionalItems`) are 2020-12 `prefixItems` and
        // `items`.
        if (key === 'items' && isArray(value)) return [['prefixItems', value.map(normalizeNode)]]

        if (key === 'additionalItems' && isArray(schema['items'])) {
          return [['items', normalizeNode(value)]]
        }

        return [[key, normalizeNode(value)]]
      }
    )
  )
}

/**
 * Gemini accepts a recursive `$ref` only when the loop passes through an optional property or
 * possibly empty array `items`; other self-references become an unconstrained schema.
 */
const cutLoops = (schema: Schema.Json, target: string, safe: boolean): Schema.Json => {
  if (isArray(schema)) return schema.map(item => cutLoops(item, target, safe))

  if (!isRecord(schema)) return schema

  if (schema['$ref'] === target && !safe) return {}

  const required = isArray(schema['required']) ? schema['required'] : []

  return mapValues(schema, (value, key) => {
    if (literalValues.has(key)) return value

    if (key === 'items') {
      return cutLoops(value, target, safe || !(Number(schema['minItems']) > 0))
    }

    if (key === 'properties' && isRecord(value)) {
      return mapValues(value, (child, name) =>
        cutLoops(child, target, safe || !required.includes(name))
      )
    }

    if (schemaMaps.has(key) && isRecord(value)) {
      return mapValues(value, child => cutLoops(child, target, safe))
    }

    return cutLoops(value, target, safe)
  })
}

/**
 * Function arguments are a JSON object: a root without `type` gets `type: object`, and Effect's
 * empty-struct marker (`not: { type: null }`) is dropped from an object root.
 */
const objectRoot = (schema: Schema.JsonObject): Schema.JsonObject => {
  const not = schema['not']

  if (
    (schema['type'] === undefined || schema['type'] === 'object') &&
    isRecord(not) &&
    not['type'] === 'null' &&
    Object.keys(not).length === 1
  ) {
    return {
      type: 'object',
      ...Object.fromEntries(Object.entries(schema).filter(([key]) => key !== 'not'))
    }
  }

  return schema['type'] === undefined ? { type: 'object', ...schema } : schema
}

export const geminiToolParameters = (schema: Schema.Json): Schema.JsonObject => {
  const normalized = normalizeNode(isRecord(schema) ? objectRoot(schema) : { type: 'object' })

  if (!isRecord(normalized)) return { type: 'object' }

  const withDefinitions = mapValues(normalized, (value, key) =>
    (key === '$defs' || key === 'definitions') && isRecord(value)
      ? mapValues(value, (definition, name) => cutLoops(definition, `#/${key}/${name}`, false))
      : value
  )

  const result = cutLoops(withDefinitions, '#', false)

  return isRecord(result) ? result : { type: 'object' }
}
