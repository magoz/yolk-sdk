/**
 * The two operations the cases run, each on a connection of its own as a host without a lasting
 * process makes them, over the public client (`layerMcpHttp`, `callMcpTool`; internal).
 *
 * @experimental
 */
import { Duration, Effect, Predicate } from 'effect'
import { McpClient, type McpSchema } from 'effect/ai'
import { ConformanceMismatch } from '@yolk-sdk/conformance/case'
import type { ToolDef } from '@yolk-sdk/agent/protocol'
import { callMcpTool, type McpCallError } from '../client/call.ts'
import { layerMcpHttp } from '../client/connect.ts'
import { mcpToolToToolDef } from '../client/protocol.ts'
import type { McpConformanceTargetSettings } from './target.ts'

/** The client the cases connect as: the `clientInfo` every fixture records. */
export const mcpConformanceClientInfo = { name: 'yolk', version: '0.1.0' }

/** What the wire says of a failed operation, or the case's own complaint. */
export type OperationError = McpCallError | ConformanceMismatch

export type OperationOptions = {
  /** Sent instead of the target's headers. */
  readonly headers?: Readonly<Record<string, string>>
  /** Declares form elicitation, as a host does that can show forms. */
  readonly declaresForms?: boolean
}

export type ListedTool = { readonly tool: McpSchema.Tool; readonly def: ToolDef }

const connection = (
  target: McpConformanceTargetSettings,
  { declaresForms = false, headers = target.headers }: OperationOptions
) =>
  layerMcpHttp({
    ...mcpConformanceClientInfo,
    url: target.url,
    headers,
    timeout: Duration.millis(target.timeoutMs),
    capabilities: declaresForms ? { elicitation: { form: {} } } : {}
  })

/** Lists the target's tools, adapted one by one (so two with one name are both there). */
export const listTools = (target: McpConformanceTargetSettings, options: OperationOptions = {}) =>
  Effect.gen(function* () {
    const client = yield* McpClient.McpClient
    const tools = yield* client.listTools()

    return tools.map((tool): ListedTool => ({
      tool,
      def: mcpToolToToolDef({ serverName: target.name, tool })
    }))
  }).pipe(Effect.provide(connection(target, options)))

/**
 * Lists, then calls on the same connection. A tool the listing does not hold is called all the
 * same: that the server refuses it is what a case is after.
 */
export const callTool = (
  target: McpConformanceTargetSettings,
  call: { readonly name: string; readonly arguments: unknown }
) =>
  Effect.gen(function* () {
    const client = yield* McpClient.McpClient
    const tools = yield* client.listTools()

    const tool: McpSchema.Tool = tools.find(({ name }) => name === call.name) ?? {
      name: call.name,
      inputSchema: { type: 'object' }
    }

    const outcome = yield* callMcpTool(client, {
      server: target.name,
      tool,
      toolCallId: 'yolk-conformance-call',
      arguments: call.arguments,
      timeout: Duration.millis(target.timeoutMs)
    })

    return Predicate.isTagged(outcome, 'Complete')
      ? outcome.result
      : yield* new ConformanceMismatch({ message: 'expected the call to finish, not to pause' })
  }).pipe(Effect.provide(connection(target, {})))
