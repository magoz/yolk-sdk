import { Effect, Predicate } from 'effect'
import * as Schema from 'effect/Schema'
import * as SchemaAST from 'effect/SchemaAST'
import * as SchemaIssue from 'effect/SchemaIssue'
import { ToolCall, type ToolJsonSchema } from '@yolk-sdk/agent/protocol'
import { normalizeOptionalNulls } from '../protocol/tool-argument-walk.ts'
import { recordToolArgumentsInput } from '../protocol/tool-argument-hints.ts'

// Model tool-call arguments are JSON that the model produced from the advertised
// `ToolDef.parameters`. That advertisement is `Schema.toJsonSchemaDocument(schema)`, which
// describes the canonical JSON codec of the schema, not its type side: the JSON codec encodes
// `undefined` as `null`, so every `Schema.optional(X)` is advertised as `X | null`, and objects as
// closed (`additionalProperties: false`). Execution accepts exactly what the model was shown,
// without changing the advertisement. Policy: normalize what is unambiguous (`null` means "not
// sent"), and reject what would otherwise be silently lost (an unknown key the model believes it
// set), so the model gets a precise, recoverable validation error instead of a call that quietly
// did less.
//
// 1. `decodeToolArguments` decodes with `Schema.toCodecJson(schema)` and
//    `onExcessProperty: 'error'`. `null` on `Schema.optional(X)` becomes `undefined` (and
//    `withDecodingDefault` applies), while `Schema.optional(Schema.NullOr(X))` keeps `null` as a
//    meaningful value. Required non-nullable fields still reject `null`; unknown keys are rejected
//    at any depth, also through declarations whose JSON codec bypasses their own parser.
// 2. `omitNullOptionalToolArguments` covers properties advertised as optional WITHOUT `null`
//    (`Schema.optionalKey(X)`, raw/MCP JSON Schemas). Strict-mode models still fill those with
//    `null`; the registry drops such a `null` before any registration decodes or forwards the
//    arguments. It only drops a `null` the declaring property schema rejects (union members are
//    eliminated only on certain grounds), so it never loses meaning; a `null` on an undeclared
//    key is rejected like any unknown key.

type ToolArgumentsSchema = Schema.Schema<unknown> & { readonly DecodingServices: never }

type PropertyPath = ReadonlyArray<PropertyKey>

// Iterative (no recursion) so deep or cyclic decoded values cannot overflow the stack. Covers
// arrays, plain and class objects, and native `Map` keys/values and `Set` members, which the JSON
// codec builds from tuple arrays (e.g. `ReadonlyMap(String, Number)` from `[["k", "Infinity"]]`).
const nonFiniteNumberPath = (root: unknown): PropertyPath | undefined => {
  const pending: Array<readonly [unknown, PropertyPath]> = [[root, []]]
  const seen = new Set<object>()

  while (pending.length > 0) {
    const next = pending.pop()

    if (next === undefined) break

    const [value, path] = next

    if (Predicate.isNumber(value)) {
      if (!Number.isFinite(value)) return path

      continue
    }

    if (!Predicate.isObjectOrArray(value) || value instanceof Date || seen.has(value)) continue

    seen.add(value)

    if (value instanceof Map) {
      let index = 0

      for (const [key, item] of value) {
        pending.push([key, [...path, index, 0]], [item, [...path, index, 1]])
        index += 1
      }
    } else if (value instanceof Set) {
      let index = 0

      for (const item of value) {
        pending.push([item, [...path, index]])
        index += 1
      }
    } else {
      const entries: Iterable<readonly [PropertyKey, unknown]> = Array.isArray(value)
        ? value.entries()
        : Object.entries(value)

      for (const [key, item] of entries) pending.push([item, [...path, key]])
    }
  }

  return undefined
}

const nonFiniteNumberError = (path: PropertyPath) =>
  new Schema.SchemaError(
    new SchemaIssue.Pointer(
      path,
      new SchemaIssue.InvalidValue({ message: 'Expected a finite number' })
    )
  )

export const hasPlainPrototype = (value: object) => {
  const prototype = Object.getPrototypeOf(value)

  return prototype === Object.prototype || prototype === null
}

// Iterative check for any `undefined` value in arrays/plain objects (cycle-safe, no recursion).
// JSON arguments never contain one, so the common path never rebuilds anything.
const containsUndefined = (root: unknown): boolean => {
  const pending: Array<unknown> = [root]
  const seen = new Set<object>()

  while (pending.length > 0) {
    const value = pending.pop()

    if (!Predicate.isObjectOrArray(value) || seen.has(value)) continue

    seen.add(value)

    if (Array.isArray(value)) {
      for (const item of value) {
        if (item === undefined) return true

        pending.push(item)
      }
    } else if (hasPlainPrototype(value)) {
      for (const item of Object.values(value)) {
        if (item === undefined) return true

        pending.push(item)
      }
    }
  }

  return false
}

// In-process inputs that carry `undefined` are shallow in practice; beyond this depth the
// remaining structure is left as is and decoding decides.
const maxRebuildDepth = 64

// Memoized by object identity: shared (aliased) subgraphs are rebuilt once and stay aliased, so
// work is linear in distinct objects; a cycle sees the original placeholder and stops.
const rebuildWithoutUndefined = (
  value: unknown,
  depth: number,
  memo: Map<object, unknown>
): unknown => {
  if (!Predicate.isObjectOrArray(value) || depth > maxRebuildDepth) return value

  if (memo.has(value)) return memo.get(value)

  memo.set(value, value)

  const result = rebuildChildren(value, depth, memo)

  memo.set(value, result)

  return result
}

const rebuildChildren = (value: object, depth: number, memo: Map<object, unknown>): unknown => {
  if (Array.isArray(value)) {
    const items = value.map(item => rebuildWithoutUndefined(item, depth + 1, memo))

    return items.some((item, index) => item !== value[index]) ? items : value
  }

  if (!hasPlainPrototype(value)) return value

  let changed = false

  const entries = Object.entries(value).flatMap(([key, item]) => {
    if (item === undefined) {
      changed = true

      return []
    }

    const normalized = rebuildWithoutUndefined(item, depth + 1, memo)

    changed ||= normalized !== item

    return [[key, normalized]]
  })

  return changed ? Object.fromEntries(entries) : value
}

/** Drops `undefined`-valued keys from plain objects, as JSON serialization would. Model arguments
 * are JSON and never carry `undefined`; in-process callers building params from optional values
 * do. Cycle-safe and stack-safe; returns the same reference when nothing changes.
 */
export const omitUndefinedKeys = (value: unknown): unknown =>
  containsUndefined(value) ? rebuildWithoutUndefined(value, 0, new Map()) : value

/** `Schema.Struct({})`: Effect parses an empty struct as any non-nullish value, without an
 * excess-property check, while it is advertised as a closed empty object. */
export const isEmptyStructSchema = (schema: Schema.Top) => {
  const ast = Schema.toEncoded(schema).ast

  return (
    SchemaAST.isObjects(ast) &&
    ast.propertySignatures.length === 0 &&
    ast.indexSignatures.length === 0
  )
}

const NoArguments = Schema.Record(Schema.String, Schema.Never)

/** Decoder for model-produced tool/interaction call arguments.
 *
 * Decodes through `Schema.toCodecJson(schema)`, the codec that `ToolDef.parameters` advertises, so
 * `null` on `Schema.optional(X)` decodes as absent and unknown keys are rejected (policy, not
 * configurable). `undefined`-valued keys from in-process callers count as absent. The JSON codec
 * also accepts the strings `"NaN"`/`"Infinity"`/`"-Infinity"` for bare `Schema.Number`; JSON
 * arguments never carried non-finite numbers before, so any non-finite number in the decoded value
 * is a validation error.
 */
export const decodeToolArguments = <S extends ToolArgumentsSchema>(schema: S) => {
  // Report every issue (each unknown key, each invalid field) so the model can fix the call in one
  // retry, and reject unknown keys as the closed advertised schema says.
  const parseOptions: SchemaAST.ParseOptions = { errors: 'all', onExcessProperty: 'error' }

  const decode = Schema.decodeUnknownEffect(Schema.toCodecJson(schema), parseOptions)

  // A root empty struct would accept unknown keys; check it as "no arguments" first.
  const checkNoArguments = isEmptyStructSchema(schema)
    ? Schema.decodeUnknownEffect(NoArguments, parseOptions)
    : undefined

  const decodeChecked = (input: unknown) =>
    checkNoArguments === undefined
      ? decode(input)
      : checkNoArguments(input).pipe(Effect.flatMap(() => decode(input)))

  return (input: unknown): Effect.Effect<S['Type'], Schema.SchemaError> => {
    const args = omitUndefinedKeys(input)

    return decodeChecked(args).pipe(
      Effect.flatMap(decoded => {
        const path = nonFiniteNumberPath(decoded)

        return path === undefined
          ? Effect.succeed(decoded)
          : Effect.fail(nonFiniteNumberError(path))
      }),
      // Keeps the rejected arguments for the wrong-type hint (a number sent as "120").
      Effect.tapError(error => Effect.sync(() => recordToolArgumentsInput(error, args)))
    )
  }
}

/** Drops `null` from model-produced tool arguments only where the advertised JSON Schema declares
 * the property, marks it optional, and does not admit `null` there (for example
 * `Schema.optionalKey(X)` or a raw MCP schema). Such a `null` could never be accepted, so dropping
 * it loses no meaning. Undeclared keys and declared nullable values are never rewritten. Follows
 * local `$ref`/`$defs`, `allOf`, discriminated `anyOf`/`oneOf`, and arrays; ambiguous unions are
 * left untouched. Non-JSON arguments and unchanged arguments are returned as the same reference.
 */
export const omitNullOptionalToolArguments = (
  parameters: ToolJsonSchema,
  params: unknown
): unknown => {
  const input = omitUndefinedKeys(params)

  const normalized = normalizeOptionalNulls(parameters, input)

  // Only a dropped `null` counts as a change; stripped `undefined` keys alone keep the original.
  return normalized === input ? params : normalized
}

/** Applies {@link omitNullOptionalToolArguments} to a call, preserving identity when unchanged. */
export const omitNullOptionalToolCallArguments = (
  parameters: ToolJsonSchema,
  call: ToolCall
): ToolCall => {
  const params = omitNullOptionalToolArguments(parameters, call.params)

  return params === call.params ? call : ToolCall.make({ id: call.id, name: call.name, params })
}
