/** The Yolk tools an MCP server offers (`mcpServerTools`, `layer.ts`). */
import type { Effect } from 'effect'
import type { ToolCall, ToolDef, ToolResult } from '@yolk-sdk/agent/protocol'
import type { McpToolCallOutcome } from '../client/elicitation.ts'
import {
  elicitedPrompt,
  type McpServerElicitation,
  type McpServerPrompt,
  type McpServerToolAnswered,
  type McpServerToolApprovalPolicy,
  type McpServerToolApproved
} from './approval.ts'
import type { McpServerError } from './errors.ts'
import type { McpForwardRound } from './forward.ts'

/** The MCP tool annotation hints a server lists with a tool (`ToolAnnotations`). */
export type McpServerToolAnnotations = {
  readonly title?: string
  readonly readOnlyHint?: boolean
  readonly destructiveHint?: boolean
  readonly idempotentHint?: boolean
  readonly openWorldHint?: boolean
}

/** A tool that runs on every call. */
export type McpServerDirectTool<R = never> = {
  readonly def: ToolDef
  readonly annotations?: McpServerToolAnnotations
  readonly approval?: undefined
  readonly prompt?: undefined
  readonly forward?: undefined
  readonly execute: (call: ToolCall) => Effect.Effect<ToolResult, McpServerError, R>
}

/**
 * A tool proxying a remote MCP tool whose own form elicitation is forwarded to this server's client
 * (`forward.ts`). `execute` runs one round: `Initial` calls the remote tool, `Resume` resumes its
 * pause with the client's answers (key once-only resumption on `roundId`); it answers the remote
 * outcome (`callRemoteMcpServerToolResumable` / `resumeRemoteMcpServerToolCall`), and a pause is
 * forwarded on `2026-07-28` requests that declare form elicitation, with `approvals` configured.
 * With `approval` the call first asks this server's approval (offered like an approval tool), and
 * every round names its `approvalId`. Without it the tool is listed everywhere; requests that
 * cannot carry an elicitation run it without forwarding (`clientElicitation: false`).
 */
export type McpServerForwardingTool<R = never> = {
  readonly def: ToolDef
  readonly annotations?: McpServerToolAnnotations
  readonly approval?: McpServerToolApprovalPolicy<R> | undefined
  readonly prompt?: undefined
  readonly forward: true
  readonly execute: (
    call: ToolCall,
    round: McpForwardRound
  ) => Effect.Effect<McpToolCallOutcome, McpServerError, R>
}

/**
 * A tool that runs only after the user approves the call through MCP form elicitation
 * (`approval.ts`): listed on `2026-07-28` requests only, when the server has `approvals`.
 * `execute` receives the approval; key once-only execution on its `approvalId`.
 */
export type McpServerApprovalTool<R = never> = {
  readonly def: ToolDef
  readonly annotations?: McpServerToolAnnotations
  readonly approval: McpServerToolApprovalPolicy<R>
  readonly prompt?: undefined
  readonly forward?: undefined
  readonly execute: (
    call: ToolCall,
    approved: McpServerToolApproved
  ) => Effect.Effect<ToolResult, McpServerError, R>
}

/** Set only by `makeMcpServerElicitedTool`, so every elicited tool decodes its answer. */
export const mcpElicitedToolBrand: unique symbol = Symbol('@yolk-sdk/mcp/McpServerElicitedTool')

/**
 * A tool that asks the user a form before it runs (MCP form elicitation, `approval.ts`; offered
 * like an approval tool). Its answer type is erased behind `prompt`: build one only with
 * `makeMcpServerElicitedTool`, which decodes the user's answer with the form before `execute`.
 */
export type McpServerElicitedTool<R = never> = {
  readonly def: ToolDef
  readonly annotations?: McpServerToolAnnotations
  readonly approval?: undefined
  readonly forward?: undefined
  readonly [mcpElicitedToolBrand]: true
  readonly prompt: (call: ToolCall) => Effect.Effect<McpServerPrompt<R>, McpServerError, R>
}

/**
 * An elicited tool: `elicit` builds the message and form for a call (again on the answering round,
 * so an answer to a prompt that has since changed never runs); `execute` gets the decoded answer
 * and the prompt's `elicitationId` (key once-only execution on it).
 */
export const makeMcpServerElicitedTool = <A, R = never>(input: {
  readonly def: ToolDef
  readonly annotations?: McpServerToolAnnotations
  readonly elicit: (call: ToolCall) => Effect.Effect<McpServerElicitation<A>, McpServerError, R>
  readonly execute: (
    call: ToolCall,
    answered: McpServerToolAnswered<A>
  ) => Effect.Effect<ToolResult, McpServerError, R>
}): McpServerElicitedTool<R> => {
  const prompt = (call: ToolCall) =>
    elicitedPrompt({ elicit: input.elicit, execute: input.execute, call })

  return input.annotations === undefined
    ? { def: input.def, [mcpElicitedToolBrand]: true, prompt }
    : { def: input.def, annotations: input.annotations, [mcpElicitedToolBrand]: true, prompt }
}

export type McpServerTool<R = never> =
  | McpServerDirectTool<R>
  | McpServerApprovalTool<R>
  | McpServerElicitedTool<R>
  | McpServerForwardingTool<R>
