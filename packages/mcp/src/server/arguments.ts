/**
 * Checks a call's arguments against the JSON Schema its tool is listed with, before anyone is
 * asked and before anything runs. A tool source has no such check in Effect, and Effect's own
 * JSON Schema import refuses schemas that remote tools do list (`if`, `not`, `contains`,
 * `#/properties/…` references), so this is `@cfworker/json-schema`, as the official SDK bundles
 * it: an interpreter, because workerd allows no `new Function`.
 */
import { Effect } from 'effect'
import type { McpSchema } from 'effect/ai'
import { CfWorkerJsonSchemaValidator } from '@modelcontextprotocol/server/validators/cf-worker'
import type { ToolCall } from '@yolk-sdk/agent/protocol'
import { McpServerError } from './errors.ts'

export const checkArguments = (
  call: ToolCall,
  schema: McpSchema.ToolJson
): Effect.Effect<void, McpServerError> => {
  // The validator writes on the schema it reads, and this one is the host's.
  const own: McpSchema.ToolOutputJson = structuredClone(schema)

  return Effect.try({
    try: () => new CfWorkerJsonSchemaValidator().getValidator(own)(call.params),
    // A schema it cannot read, such as one whose `pattern` is no regular expression.
    catch: error =>
      new McpServerError({
        message: `The input schema of ${call.name} cannot be checked (${error instanceof Error ? error.message : String(error)}). Nothing ran.`,
        cause: 'validation'
      })
  }).pipe(
    Effect.flatMap(checked =>
      checked.valid
        ? Effect.void
        : Effect.fail(
            new McpServerError({
              message: `Invalid arguments for ${call.name}: ${checked.errorMessage} Nothing ran.`,
              cause: 'validation'
            })
          )
    )
  )
}
