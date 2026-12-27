import * as Schema from 'effect/Schema'

export class McpServerError extends Schema.TaggedError<McpServerError>()('McpServerError', {
  message: Schema.String,
  cause: Schema.Literals(['validation', 'tool_error', 'encoding'])
}) {}
