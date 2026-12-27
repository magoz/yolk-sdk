/**
 * Checks a call's arguments against the JSON Schema its tool is listed with, before anyone is
 * asked and before anything runs. A tool source has no such check in Effect.
 */
import { Effect } from 'effect'
import type { McpSchema } from 'effect/ai'
import type { ToolCall } from '@yolk-sdk/agent/protocol'
import { jsonSchemaProblem } from '../json-schema.ts'
import { McpServerError } from './errors.ts'

const refused = (message: string) =>
  new McpServerError({ message: `${message} Nothing ran.`, cause: 'validation' })

export const checkArguments = (
  call: ToolCall,
  schema: McpSchema.ToolJson
): Effect.Effect<void, McpServerError> =>
  jsonSchemaProblem(schema, call.params).pipe(
    Effect.mapError(({ message }) =>
      refused(`The input schema of ${call.name} cannot be checked (${message}).`)
    ),
    Effect.flatMap(problem =>
      problem === undefined
        ? Effect.void
        : Effect.fail(refused(`Invalid arguments for ${call.name}: ${problem}`))
    )
  )
