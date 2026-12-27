/** `Mcp-Param-*` against the arguments: every row is put to the official server too. */
import { Effect, Option } from 'effect'
import * as Schema from 'effect/Schema'
import { createMcpHandler, fromJsonSchema, McpServer } from '@modelcontextprotocol/server'
import { describe, expect, it } from '@effect/vitest'
import { ToolDef, ToolResult } from '@yolk-sdk/agent/protocol'
import { jsonObject, key, legacyRequest, modernRequest, toolServer } from './mcp-requests'

const parameters = {
  type: 'object' as const,
  properties: {
    region: { type: 'string', 'x-mcp-header': 'Region' },
    count: { type: 'integer', 'x-mcp-header': 'Count' },
    dry: { type: 'boolean', 'x-mcp-header': 'Dry' },
    where: { type: 'object', properties: { city: { type: 'string', 'x-mcp-header': 'City' } } },
    note: { type: 'string' }
  }
}

const request = (args: object, headers: Readonly<Record<string, string>>) => {
  const sent = modernRequest({
    method: 'tools/call',
    toolName: 'route',
    params: jsonObject({ name: 'route', arguments: args })
  })

  for (const [name, value] of Object.entries(headers)) sent.headers.set(name, value)

  return sent
}

const ours = (
  runs: Array<string>,
  { asks = false, schema = parameters }: { asks?: boolean; schema?: ToolDef['parameters'] } = {}
) => {
  const def = ToolDef.make({ name: 'route', description: 'Route', parameters: schema })

  const execute = () =>
    Effect.sync(() => {
      runs.push('ours')

      return ToolResult.make({ toolCallId: 'c', content: 'ran' })
    })

  return toolServer({
    name: 'routing',
    version: '0',
    approvals: { key, principal: 'token' },
    tools: [
      asks
        ? {
            def,
            approval: {
              message: () =>
                Effect.sync(() => {
                  runs.push('asked')

                  return 'Route?'
                })
            },
            execute
          }
        : { def, execute }
    ]
  })
}

const theirs = (runs: Array<string>, schema: Parameters<typeof fromJsonSchema>[0] = parameters) =>
  createMcpHandler(() => {
    const server = new McpServer({ name: 'routing', version: '0' })

    server.registerTool('route', { inputSchema: fromJsonSchema(schema) }, () => {
      runs.push('theirs')

      return { content: [{ type: 'text', text: 'ran' }] }
    })

    return server
  })

const decodeCode = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ error: Schema.Struct({ code: Schema.Int }) }))
)

const verdict = async (response: Response) => ({
  status: response.status,
  code: Option.getOrUndefined(
    Option.map(decodeCode(await response.text()), ({ error }) => error.code)
  )
})

const base64 = (text: string) => `=?base64?${Buffer.from(text).toString('base64')}?=`

const rows: ReadonlyArray<
  readonly [string, object, Readonly<Record<string, string>>, 'runs' | 'refused']
> = [
  ['the same', { region: 'eu' }, { 'mcp-param-region': 'eu' }, 'runs'],
  ['another', { region: 'eu' }, { 'mcp-param-region': 'us' }, 'refused'],
  ['none', { region: 'eu' }, {}, 'refused'],
  ['encoded', { region: 'Malmö' }, { 'mcp-param-region': base64('Malmö') }, 'runs'],
  ['another, encoded', { region: 'Malmö' }, { 'mcp-param-region': base64('Lund') }, 'refused'],
  ['encoded badly', { region: 'eu' }, { 'mcp-param-region': '=?base64?%%?=' }, 'refused'],
  ['no argument, no header', {}, {}, 'runs'],
  ['a header without its argument', {}, { 'mcp-param-region': 'eu' }, 'runs'],
  ['a whole number', { count: 42 }, { 'mcp-param-count': '42' }, 'runs'],
  ['a whole number, written otherwise', { count: 42 }, { 'mcp-param-count': '42.0' }, 'runs'],
  ['a number that is none', { count: 0 }, { 'mcp-param-count': '' }, 'refused'],
  ['a boolean', { dry: true }, { 'mcp-param-dry': 'true' }, 'runs'],
  ['a boolean in capitals', { dry: true }, { 'mcp-param-dry': 'TRUE' }, 'refused'],
  ['nested', { where: { city: 'Lund' } }, { 'mcp-param-city': 'Lund' }, 'runs'],
  ['nested, none', { where: { city: 'Lund' } }, {}, 'refused'],
  ['an argument nobody routes by', { note: 'a' }, {}, 'runs']
]

describe('the parameter headers of a call', () => {
  it.effect.each(rows)('%s', ([, args, headers, expected]) =>
    Effect.gen(function* () {
      const runs: Array<string> = []
      const answered = yield* ours(runs)(request(args, headers))
      const official = yield* Effect.promise(() => theirs(runs).fetch(request(args, headers)))

      const [mine, their] = yield* Effect.promise(() =>
        Promise.all([verdict(answered), verdict(official)])
      )

      expect(mine).toEqual(their)
      expect(mine.status).toBe(expected === 'runs' ? 200 : 400)
      expect(mine.code).toBe(expected === 'runs' ? undefined : -32_020)
      expect(runs).toEqual(expected === 'runs' ? ['ours', 'theirs'] : [])
    })
  )

  const declarations: ReadonlyArray<readonly [string, object, unknown, 200 | 400]> = [
    ['no name', { type: 'string', 'x-mcp-header': '' }, 'eu', 200],
    ['a name no header has', { type: 'string', 'x-mcp-header': 'Two Words' }, 'eu', 200],
    ['no type', { 'x-mcp-header': 'Region' }, 'eu', 200],
    ['two types', { type: ['string', 'null'], 'x-mcp-header': 'Region' }, 'eu', 200],
    ['a type no header holds', { type: 'object', 'x-mcp-header': 'Region' }, {}, 200],
    ['a number, not allowed but checked', { type: 'number', 'x-mcp-header': 'Region' }, 1.5, 400]
  ]

  it.effect.each(declarations)('declared with %s', ([, region, argument, status]) =>
    Effect.gen(function* () {
      const schema = { type: 'object' as const, properties: { region: { ...region } } }
      const sent = () => request({ region: argument }, {})
      const answered = yield* ours([], { schema })(sent())
      const official = yield* Effect.promise(() => theirs([], schema).fetch(sent()))

      expect(answered.status).toBe(status)
      expect(official.status).toBe(status)
    })
  )

  it.effect('are compared before anyone is asked, and answered with the id of the call', () =>
    Effect.gen(function* () {
      const runs: Array<string> = []
      const response = yield* ours(runs, { asks: true })(request({ region: 'eu' }, {}))

      expect(yield* Effect.promise(() => response.json())).toMatchObject({
        id: 1,
        error: { code: -32_020 }
      })
      expect(runs).toEqual([])
    })
  )

  it.effect('are not asked of a 2025-era client, which has none', () =>
    Effect.gen(function* () {
      const runs: Array<string> = []

      const response = yield* ours(runs)(
        legacyRequest({
          method: 'tools/call',
          version: '2025-11-25',
          params: jsonObject({ name: 'route', arguments: { region: 'eu' } })
        })
      )

      expect(response.status).toBe(200)
      expect(runs).toEqual(['ours'])
    })
  )
})
