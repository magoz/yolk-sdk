/**
 * One operation on a connection of its own, as a host without a lasting process makes them: what
 * the tests of calls, pauses and streamed files run through.
 */
import { Effect } from 'effect'
import type { McpClient, McpSchema } from 'effect/ai'
import type { ToolFileCapture } from '@yolk-sdk/agent/protocol'
import {
  callMcpTool,
  connectMcp,
  makeMcpResultFiles,
  resumeMcpTool,
  type McpElicitationResponses,
  type McpElicitationSupport,
  type McpInputRequired,
  type McpResultFileSink
} from '../../src/client/index.ts'

export type RemoteOptions = {
  readonly timeoutMs?: number
  readonly elicitation?: McpElicitationSupport
}

type RemoteCall = {
  readonly config: { readonly name: string; readonly url: string }
  readonly mcpToolName: string
  readonly toolCallId: string
  readonly params: unknown
  readonly options?: RemoteOptions
  readonly files?: McpResultFileSink
  readonly fileCapture?: ToolFileCapture['Service']
}

const connect = (
  config: RemoteCall['config'],
  options: RemoteOptions | undefined,
  files?: Effect.Success<ReturnType<typeof makeMcpResultFiles>>
) =>
  connectMcp({
    name: 'yolk',
    version: '0.0.0',
    url: config.url,
    timeout: options?.timeoutMs ?? 30_000,
    files,
    capabilities: options?.elicitation === undefined ? {} : { elicitation: { form: {} } }
  })

/** A tool the listing does not hold is called all the same: the server says that it is unknown. */
const toolOf = (client: McpClient.McpClient, name: string) =>
  Effect.map(
    client.listTools(),
    (tools): McpSchema.Tool =>
      tools.find(tool => tool.name === name) ?? { name, inputSchema: { type: 'object' } }
  )

const callOptions = (input: RemoteCall) => ({
  server: input.config.name,
  toolCallId: input.toolCallId,
  arguments: input.params,
  elicitation: input.options?.elicitation,
  fileCapture: input.fileCapture,
  timeout: input.options?.timeoutMs ?? 30_000
})

const withFiles = (input: RemoteCall) =>
  Effect.gen(function* () {
    if (input.files === undefined) return undefined

    return yield* makeMcpResultFiles(input.files, yield* Effect.scope)
  })

export const listOnce = (config: RemoteCall['config'], options?: RemoteOptions) =>
  Effect.gen(function* () {
    return yield* (yield* connect(config, options)).listTools()
  }).pipe(Effect.scoped)

export const callOnce = (input: RemoteCall) =>
  Effect.gen(function* () {
    const files = yield* withFiles(input)
    const client = yield* connect(input.config, input.options, files)
    const tool = yield* toolOf(client, input.mcpToolName)

    return yield* callMcpTool(client, { ...callOptions(input), files, tool })
  }).pipe(Effect.scoped)

export const resumeOnce = (
  input: RemoteCall & {
    readonly inputRequired: McpInputRequired
    readonly responses: McpElicitationResponses
  }
) =>
  Effect.gen(function* () {
    const files = yield* withFiles(input)
    const client = yield* connect(input.config, input.options, files)

    return yield* resumeMcpTool(client, {
      ...callOptions(input),
      files,
      toolName: input.mcpToolName,
      inputRequired: input.inputRequired,
      responses: input.responses
    })
  }).pipe(Effect.scoped)
