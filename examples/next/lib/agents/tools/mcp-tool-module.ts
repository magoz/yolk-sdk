import { Array as Arr, Effect, Layer, Predicate } from 'effect'
import { McpClient } from 'effect/ai'
import { FetchHttpClient } from 'effect/http'
import type { HttpClient } from 'effect/http'
import { ToolError } from '@yolk-sdk/agent/loop'
import {
  callMcpTool,
  layerMcpHttp,
  mcpToolOutputDecoder,
  resolveMcpTools,
  sanitizeMcpName
} from '@yolk-sdk/mcp/client'
import type { McpResolvedTool } from '@yolk-sdk/mcp/client'
import type { ToolModule, ToolRegistration } from '@yolk-sdk/agent/tools'
import type { McpRemoteServerConfig } from '../mcp/schema.ts'
import type { AgentToolContext } from './tool-context.ts'

const requestTimeout = '30 seconds'

const toToolError = (tool: string, message: string) =>
  new ToolError({
    tool,
    message,
    cause: 'execution'
  })

type McpHttpClientLayer = Layer.Layer<HttpClient.HttpClient>

/** A connection of its own for each listing and each call: a turn may end in another process. */
const connect = (config: McpRemoteServerConfig, httpClientLayer: McpHttpClientLayer) =>
  layerMcpHttp({
    name: 'yolk',
    version: '0.1.0',
    url: config.url,
    headers: config.headers,
    timeout: requestTimeout
  }).pipe(Layer.provide(httpClientLayer))

type ServerTool = { readonly config: McpRemoteServerConfig; readonly resolved: McpResolvedTool }

const makeRegistration = (
  { config, resolved }: ServerTool,
  httpClientLayer: McpHttpClientLayer
): ToolRegistration<AgentToolContext> => ({
  def: resolved.def,
  access: 'read',
  decodeOutput: mcpToolOutputDecoder,
  isEnabled: context => Effect.succeed(context.surface === 'text'),
  execute: ({ call }) =>
    Effect.gen(function* () {
      const outcome = yield* callMcpTool(yield* McpClient.McpClient, {
        server: config.name,
        tool: resolved.tool,
        toolCallId: call.id,
        arguments: call.params,
        timeout: requestTimeout
      })

      return Predicate.isTagged(outcome, 'Complete')
        ? outcome.result
        : yield* toToolError(call.name, 'The MCP server asked to be called again later')
    }).pipe(
      Effect.provide(connect(config, httpClientLayer)),
      Effect.mapError(error =>
        Predicate.isTagged(error, 'ToolError') ? error : toToolError(call.name, error.message)
      )
    )
})

const listServer = (config: McpRemoteServerConfig, httpClientLayer: McpHttpClientLayer) =>
  Effect.gen(function* () {
    const tools = yield* (yield* McpClient.McpClient).listTools()
    const resolved = yield* resolveMcpTools([{ serverName: config.name, tools }])

    return resolved.map((tool): ServerTool => ({ config, resolved: tool }))
  }).pipe(
    Effect.provide(connect(config, httpClientLayer)),
    Effect.catch(error =>
      Effect.logWarning('MCP server unavailable', {
        server: config.name,
        error: error.message
      }).pipe(Effect.as(Arr.empty<ServerTool>()))
    )
  )

export const makeMcpToolModule = (
  allConfigs: ReadonlyArray<McpRemoteServerConfig>,
  httpClientLayer: McpHttpClientLayer = FetchHttpClient.layer
): Effect.Effect<ToolModule<AgentToolContext>, never, never> =>
  Effect.gen(function* () {
    const configs = allConfigs.filter(({ enabled }) => enabled !== false)
    const listed = yield* Effect.forEach(configs, config => listServer(config, httpClientLayer))
    const tools = Arr.flatten(listed).map(tool => makeRegistration(tool, httpClientLayer))

    return {
      id: `mcp-${sanitizeMcpName('configured')}`,
      description: 'Tools of the configured remote MCP servers.',
      tools
    }
  })
