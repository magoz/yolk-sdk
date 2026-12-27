/** The per-request host against real clients of both eras, and beside Effect's own features. */
import { Context, Effect, Layer } from 'effect'
import { McpClient, McpSchema, McpServer } from 'effect/ai'
import { describe, expect, it } from 'vitest'
import {
  ImagePart,
  TextPart,
  type ToolCall,
  ToolDef,
  ToolResult,
  inlineBase64Source
} from '@yolk-sdk/agent/protocol'
import { handleMcpHttpRequest, mcpServerTools, type McpServerTool } from '../../src/server'
import {
  effectClient,
  effectProtocols,
  endpoint,
  recorded,
  sdkClient,
  type Handler
} from './clients'
import { key } from './mcp-requests'

const parameters = {
  type: 'object',
  properties: { text: { type: 'string', minLength: 1 } },
  required: ['text'],
  additionalProperties: false,
  $defs: { unused: { type: 'string' } }
}

const echo: McpServerTool = {
  def: ToolDef.make({ name: 'echo', description: 'Echo', parameters }),
  annotations: { title: 'Echo it', readOnlyHint: true },
  execute: call =>
    Effect.succeed(
      ToolResult.make({
        toolCallId: call.id,
        content: [
          TextPart.make({ text: JSON.stringify(call.params) }),
          ImagePart.make({ source: inlineBase64Source('aW1n'), mimeType: 'image/png' })
        ],
        structuredContent: { ok: true }
      })
    )
}

const send: McpServerTool = {
  def: ToolDef.make({ name: 'send', description: 'Send', parameters: { type: 'object' } }),
  approval: { message: () => Effect.succeed('Send?') },
  execute: (call: ToolCall) =>
    Effect.succeed(ToolResult.make({ toolCallId: call.id, content: 'sent' }))
}

const outputSchema = {
  type: 'object',
  properties: { value: { type: 'string' } },
  required: ['value']
}

/** Tools that say what they answer, and answer in text alone: an error, or a host's short cut. */
const promising = (runs: Array<string>): ReadonlyArray<McpServerTool> => {
  const execute = (call: ToolCall) =>
    Effect.sync(() => {
      runs.push(call.name)

      return ToolResult.make({ toolCallId: call.id, content: 'only text' })
    })

  const def = (name: string) =>
    ToolDef.make({ name, description: name, parameters: { type: 'object' }, outputSchema })

  return [
    { def: def('direct'), execute },
    { def: def('approved'), approval: { message: () => Effect.succeed('Run?') }, execute }
  ]
}

const skill = McpServer.skill({
  uri: 'skill://billing/refunds/SKILL.md',
  files: {
    'SKILL.md': '---\nname: refunds\ndescription: Process refunds\n---\n\nRead policy.md.\n',
    'policy.md': 'Over 500: ask.\n'
  }
}).pipe(Layer.orDie)

const info = { name: 'interop', version: '1.0.0' }

const registrations = Layer.mergeAll(
  mcpServerTools({
    tools: [echo, send],
    approvals: { serverName: info.name, key, principal: 'token' }
  }),
  skill
)

const serve: Handler = request =>
  Effect.runPromise(handleMcpHttpRequest({ ...info, registrations }, request))

describe('the official SDK client', () => {
  for (const era of ['modern', 'legacy'] as const) {
    it(`${era}: lists, calls, and is given no session`, async () => {
      const { exchanges, handler } = recorded(serve)
      const forms: Array<unknown> = []
      const client = await sdkClient(handler, era, { onForm: params => forms.push(params) })
      const { tools } = await client.listTools()

      expect(tools.map(tool => tool.name)).toEqual(era === 'modern' ? ['echo', 'send'] : ['echo'])
      expect(tools[0]).toMatchObject({ title: 'Echo it', inputSchema: parameters })
      expect(await client.callTool({ name: 'echo', arguments: { text: 'hé' } })).toMatchObject({
        content: [
          { type: 'text', text: '{"text":"hé"}' },
          { type: 'image', data: 'aW1n', mimeType: 'image/png' }
        ],
        structuredContent: { ok: true }
      })
      await expect(client.callTool({ name: 'nope', arguments: {} })).rejects.toThrow('not found')

      const sent = await client.callTool({ name: 'send', arguments: {} })

      expect(sent.isError === true).toBe(era === 'legacy')
      expect(forms).toHaveLength(era === 'modern' ? 1 : 0)
      await client.close()
      expect(exchanges.every(({ session }) => session === null)).toBe(true)
    })

    it(`${era}: takes a text-only answer of a tool with an output schema`, async () => {
      const runs: Array<string> = []

      const offered = mcpServerTools({
        tools: promising(runs),
        approvals: { serverName: info.name, key, principal: 'token' }
      })

      const client = await sdkClient(
        request =>
          Effect.runPromise(handleMcpHttpRequest({ ...info, registrations: offered }, request)),
        era,
        { onForm: () => undefined }
      )

      const { tools } = await client.listTools()
      const names = tools.map(({ name }) => name)

      expect(names).toEqual(era === 'modern' ? ['direct', 'approved'] : ['direct'])

      for (const name of names) {
        expect(await client.callTool({ name, arguments: {} })).toMatchObject({
          content: [{ type: 'text', text: 'only text' }]
        })
      }

      expect(runs).toEqual(names)
      await client.close()
    })

    it(`${era}: does not keep reconnecting when it wants list changes`, async () => {
      const { exchanges, handler } = recorded(serve)
      const changes: Array<true> = []
      const client = await sdkClient(handler, era, { onToolsChanged: () => changes.push(true) })

      await client.listTools()

      const settled = exchanges.length

      // The SDK's reconnection waits a second at first.
      await new Promise(resolve => setTimeout(resolve, 1500))

      expect(exchanges).toHaveLength(settled)
      expect(changes).toEqual([])
      await client.close()
    })
  }
})

describe("Effect's client", () => {
  for (const protocol of effectProtocols) {
    it(`${protocol.protocolVersion}: finds the tools and the skill`, async () => {
      const found = await Effect.runPromise(
        Effect.gen(function* () {
          const client = yield* McpClient.McpClient
          const [tool] = yield* client.listTools()
          const [listed] = yield* client.listSkills()

          if (tool === undefined || listed === undefined) return yield* Effect.die('nothing listed')

          return {
            called: yield* client.callTool({ tool, arguments: { text: 'a' } }),
            read: yield* client.readSkillResource({
              skill: listed,
              uri: 'skill://billing/refunds/policy.md'
            })
          }
        }).pipe(Effect.provide(effectClient(serve, protocol)))
      )

      expect(found.called.content[0]).toMatchObject({ type: 'text', text: '{"text":"a"}' })
      expect(found.read.contents).toMatchObject([{ text: 'Over 500: ask.\n' }])
    })
  }
})

describe('the per-request host', () => {
  it('lets a browser in from its own hostname, whatever the scheme, or from a listed one', async () => {
    const statusFor = async (origin: string, allowedOriginHostnames?: ReadonlyArray<string>) => {
      const request = new Request(endpoint, { method: 'DELETE', headers: { origin } })

      const options =
        allowedOriginHostnames === undefined
          ? { ...info, registrations }
          : { ...info, registrations, allowedOriginHostnames }

      return (await Effect.runPromise(handleMcpHttpRequest(options, request))).status
    }

    // 405 is what an admitted DELETE gets: there is no session to end.
    expect(await statusFor('http://mcp.example.test:8080')).toBe(405)
    expect(await statusFor('https://evil.test')).toBe(403)
    expect(await statusFor('null')).toBe(403)
    expect(await statusFor('https://app.test', ['app.test'])).toBe(405)
    expect(await statusFor('https://mcp.example.test', ['app.test'])).toBe(403)
  })

  for (const era of ['modern', 'legacy'] as const) {
    it(`${era}: reads a streamed answer to its end inside the host's scope`, async () => {
      class Resource extends Context.Service<Resource, { readonly isOpen: () => boolean }>()(
        'test/InteropResource'
      ) {}

      const ResourceLive = Layer.effect(
        Resource,
        Effect.gen(function* () {
          const state = { open: true }

          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              state.open = false
            })
          )

          return Resource.of({ isOpen: () => state.open })
        })
      )

      // A tool of Effect's own that reports progress, which turns its answer into a stream.
      const reporting = Layer.effectDiscard(
        Effect.gen(function* () {
          const server = yield* McpServer.McpServer
          const { isOpen } = yield* Resource

          yield* server.addTool({
            tool: new McpSchema.Tool({ name: 'report', inputSchema: { type: 'object' } }),
            annotations: Context.empty(),
            handle: () =>
              Effect.gen(function* () {
                yield* server.notifications['notifications/progress']({
                  progressToken: 'p',
                  progress: 1
                })
                yield* Effect.sleep('20 millis')

                return new McpSchema.CallToolResult({
                  content: [{ type: 'text', text: isOpen() ? 'open' : 'released' }]
                })
              })
          })
        })
      )

      const handler: Handler = request =>
        Effect.runPromise(
          handleMcpHttpRequest({ ...info, registrations: reporting }, request).pipe(
            Effect.provide(ResourceLive),
            Effect.scoped
          )
        )

      const progress: Array<number> = []
      const client = await sdkClient(handler, era)

      const result = await client.callTool(
        { name: 'report', arguments: {}, _meta: { progressToken: 'p' } },
        { onprogress: update => progress.push(update.progress) }
      )

      expect(result.content).toEqual([{ type: 'text', text: 'open' }])
      await client.close()
    })
  }
})
