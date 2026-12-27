/**
 * Checks a value against a JSON Schema another party wrote: a tool's input or output schema.
 * Effect's own JSON Schema import refuses schemas that tools do list (`if`, `not`, `contains`,
 * `#/properties/…` references), so this is `@cfworker/json-schema`, as the official MCP SDK has
 * it: an interpreter, because workerd allows no `new Function`.
 */
import { Validator, type Schema as JsonSchema } from '@cfworker/json-schema'
import { Effect } from 'effect'
import type { McpSchema } from 'effect/ai'
import * as Schema from 'effect/Schema'

/** The schema itself cannot be read, such as one whose `pattern` is no regular expression. */
export class UnreadableJsonSchema extends Schema.TaggedError<UnreadableJsonSchema>()(
  'UnreadableJsonSchema',
  { message: Schema.String }
) {}

/** What is wrong with `value`, or undefined when it fits. */
export const jsonSchemaProblem = (
  schema: McpSchema.ToolOutputJson,
  value: unknown
): Effect.Effect<string | undefined, UnreadableJsonSchema> =>
  Effect.try({
    try: () => {
      // The validator writes on the schema it reads, and this one is another's.
      const own: JsonSchema = structuredClone(schema)
      const { errors, valid } = new Validator(own, '2020-12', true).validate(value)

      return valid
        ? undefined
        : errors.map(({ error, instanceLocation }) => `${instanceLocation}: ${error}`).join('; ')
    },
    catch: error =>
      new UnreadableJsonSchema({ message: error instanceof Error ? error.message : String(error) })
  })
