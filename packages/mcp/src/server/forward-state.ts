import * as Schema from 'effect/Schema'
import { McpInputRequired } from '../client/elicitation.ts'

/** What a forwarded prompt's signed `requestState` holds (`forward.ts`). */
export const ForwardState = Schema.Struct({
  tool: Schema.String,
  argumentsDigest: Schema.String,
  roundId: Schema.String,
  /** When the remote pause stops being answerable here (epoch ms), kept when asked again. */
  expiresAtMs: Schema.Finite,
  approvalId: Schema.optionalKey(Schema.String),
  pause: McpInputRequired
})

export type ForwardState = typeof ForwardState.Type
