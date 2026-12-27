/**
 * Checks a value against a JSON Schema another party wrote: a tool's input or output schema.
 * Effect's own JSON Schema import refuses schemas that tools do list (`if`, `not`, `contains`,
 * `#/properties/…` references), so this is `@cfworker/json-schema`, as the official MCP SDK has
 * it: an interpreter, because workerd allows no `new Function`.
 */
import { Validator, type Schema as JsonSchema } from '@cfworker/json-schema'
import { Effect, Predicate } from 'effect'
import type { McpSchema } from 'effect/ai'
import * as Schema from 'effect/Schema'

/** The schema itself cannot be read, such as one whose `pattern` is no regular expression. */
export class UnreadableJsonSchema extends Schema.TaggedError<UnreadableJsonSchema>()(
  'UnreadableJsonSchema',
  { message: Schema.String }
) {}

/**
 * A copy the validator can read. It looks names up with `in`, so of an ordinary object it takes
 * `constructor` or `toString` for a property that is there. It also writes on the schema it reads,
 * and both are another's.
 */
const withoutPrototypes = <A>(theirs: A): A => {
  const own = structuredClone(theirs)

  const strip = (value: unknown): void => {
    if (!Predicate.isObjectOrArray(value)) return

    if (!Array.isArray(value)) Object.setPrototypeOf(value, null)

    Object.values(value).forEach(strip)
  }

  strip(own)

  return own
}

/** What is wrong with `value`, or undefined when it fits. */
export const jsonSchemaProblem = (
  schema: McpSchema.ToolOutputJson,
  value: unknown
): Effect.Effect<string | undefined, UnreadableJsonSchema> =>
  Effect.try({
    try: () => {
      const own: JsonSchema = withoutPrototypes(schema)

      const { errors, valid } = new Validator(own, '2020-12', true).validate(
        withoutPrototypes(value)
      )

      return valid
        ? undefined
        : errors.map(({ error, instanceLocation }) => `${instanceLocation}: ${error}`).join('; ')
    },
    catch: error =>
      new UnreadableJsonSchema({ message: error instanceof Error ? error.message : String(error) })
  })
