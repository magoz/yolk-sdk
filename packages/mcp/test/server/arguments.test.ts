import { Cause, Effect, ErrorReporter, Layer, Logger, Predicate } from 'effect'
import * as Schema from 'effect/Schema'
import { describe, expect, it, vi } from '@effect/vitest'
import { type ToolCall, ToolDef, ToolResult } from '@yolk-sdk/agent/protocol'
import { McpToolCallComplete } from '../../src/client'
import { jsonSchemaProblem } from '../../src/json-schema.ts'
import type { McpServerTool } from '../../src/server'
import {
  CallResult,
  InputRequired,
  jsonObject,
  key,
  legacyRequest,
  modernRequest,
  respond,
  toolServer
} from './mcp-requests'

const parameters = {
  type: 'object',
  properties: {
    to: { type: 'string' },
    count: { type: 'integer', minimum: 1 },
    // What `zod-to-json-schema` writes for a repeated type; Effect's own import refuses it.
    cc: { $ref: '#/properties/to' }
  },
  required: ['to'],
  additionalProperties: false,
  if: { properties: { to: { const: 'all' } } },
  then: { required: ['count'] }
}

const def = (name: string, schema: ToolDef['parameters'] = parameters) =>
  ToolDef.make({ name, description: name, parameters: schema })

/** The four kinds of tools, each noting when the host is asked anything or runs it. */
const makeServer = (seen: Array<string>) => {
  const result = (toolCallId: string) => ToolResult.make({ toolCallId, content: 'ran' })
  const note = (what: string) => Effect.sync(() => seen.push(what))

  const tools: ReadonlyArray<McpServerTool> = [
    { def: def('direct'), execute: call => Effect.as(note('direct'), result(call.id)) },
    {
      def: def('approval'),
      approval: { message: () => Effect.as(note('message'), 'Run?') },
      execute: (call: ToolCall) => Effect.as(note('approval'), result(call.id))
    },
    {
      def: def('forward'),
      forward: true,
      execute: call =>
        Effect.as(note('forward'), McpToolCallComplete.make({ result: result(call.id) }))
    },
    {
      def: def('unreadable', {
        type: 'object',
        properties: { a: { type: 'string', pattern: '(' } }
      }),
      execute: call => Effect.as(note('unreadable'), result(call.id))
    }
  ]

  return toolServer({
    name: 'arguments',
    version: '0',
    tools,
    approvals: { key, principal: 'token' }
  })
}

const callOf = (name: string, args: Schema.JsonObject) =>
  modernRequest({
    method: 'tools/call',
    toolName: name,
    params: jsonObject({ name, arguments: args })
  })

const invalid: ReadonlyArray<Schema.JsonObject> = [
  {},
  { to: 1 },
  { to: 'ada', count: 0 },
  { to: 'ada', cc: 1 },
  { to: 'ada', extra: true },
  { to: 'all' }
]

describe('arguments against the listed input schema', () => {
  it.effect('are refused before the host is asked anything, in both eras', () =>
    Effect.gen(function* () {
      const seen: Array<string> = []
      const server = makeServer(seen)

      for (const args of invalid) {
        const requests = [
          ...['direct', 'approval', 'forward'].map(name => callOf(name, args)),
          legacyRequest({ method: 'tools/call', params: { name: 'direct', arguments: args } })
        ]

        for (const request of requests) {
          const { result } = yield* respond(server, request).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(CallResult))
          )

          expect(result.isError).toBe(true)
          expect(result.content[0]?.text).toMatch(
            /^MCP tool failed: Invalid arguments for .+ Nothing ran\.$/u
          )
        }
      }

      expect(seen).toEqual([])
    })
  )

  it.effect('run or ask when they fit, leaving the host’s schema as it was', () =>
    Effect.gen(function* () {
      const seen: Array<string> = []
      const server = makeServer(seen)
      const before = structuredClone(parameters)

      for (const args of [{ to: 'ada' }, { to: 'all', count: 2, cc: 'eve' }]) {
        yield* respond(server, callOf('direct', args)).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(CallResult))
        )
        yield* respond(server, callOf('forward', args))
        yield* respond(server, callOf('approval', args)).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(InputRequired))
        )
      }

      expect(seen).toEqual(['direct', 'forward', 'message', 'direct', 'forward', 'message'])
      expect(parameters).toEqual(before)
      expect(Reflect.ownKeys(parameters)).toEqual(Reflect.ownKeys(before))
    })
  )

  // workerd refuses `new Function`, which faster validators are built on.
  it.effect('are checked without generating code', () =>
    Effect.gen(function* () {
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          vi.stubGlobal('Function', () => {
            throw new Error('Code generation from strings disallowed for this context')
          })
        ),
        () => Effect.sync(() => vi.unstubAllGlobals())
      )

      const { result } = yield* respond(makeServer([]), callOf('direct', { to: 'ada' })).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(CallResult))
      )

      expect(result).toEqual({ content: [{ type: 'text', text: 'ran' }] })
    })
  )

  it.effect('are refused when the schema itself cannot be read', () =>
    Effect.gen(function* () {
      const seen: Array<string> = []

      const { result } = yield* respond(makeServer(seen), callOf('unreadable', { a: 'x' })).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(CallResult))
      )

      expect(result.isError).toBe(true)
      expect(result.content[0]?.text).toContain('The input schema of unreadable cannot be checked')
      expect(seen).toEqual([])
    })
  )
})

describe('a property named as one every object has', () => {
  const names = ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__']

  it.effect.each(names)('%s is checked like any other', name =>
    Effect.gen(function* () {
      // Parsed, as an object literal would set the prototype.
      const schema = JSON.parse(
        `{"type":"object","properties":{"to":{"type":"string"},"${name}":{"type":"integer"}},"additionalProperties":false}`
      )

      const before = JSON.stringify(schema)

      for (const [value, fits] of [
        ['{"to":"ada"}', true],
        [`{"to":"ada","${name}":1}`, true],
        [`{"to":"ada","${name}":"one"}`, false]
      ] as const) {
        const given = JSON.parse(value)

        expect((yield* jsonSchemaProblem(schema, given)) === undefined, value).toBe(fits)
        expect(JSON.stringify(given)).toBe(value)
        expect(Object.getPrototypeOf(given)).toBe(Object.prototype)
      }

      expect(JSON.stringify(schema)).toBe(before)

      const required = { type: 'object' as const, required: [name] }

      expect(yield* jsonSchemaProblem(required, {})).toContain(name)
    })
  )

  it.effect.each(names)('%s does not keep a served tool from being called', name =>
    Effect.gen(function* () {
      const server = toolServer({
        name: 'names',
        version: '0',
        tools: [
          {
            def: def(
              'named',
              JSON.parse(`{"type":"object","properties":{"${name}":{"type":"integer"}}}`)
            ),
            execute: call =>
              Effect.succeed(ToolResult.make({ toolCallId: call.id, content: 'ran' }))
          }
        ]
      })

      const answer = (value: string) =>
        respond(server, callOf('named', JSON.parse(`{"${name}":${value}}`))).pipe(
          Effect.flatMap(Schema.decodeUnknownEffect(CallResult))
        )

      expect(yield* respond(server, callOf('named', {}))).toMatchObject({
        result: { content: [{ text: 'ran' }] }
      })
      expect((yield* answer('1')).result.content[0]?.text).toBe('ran')
      expect((yield* answer('"one"')).result.isError).toBe(true)
    })
  )
})

describe('a tool that dies', () => {
  it.effect('answers an error result that says nothing of the cause', () =>
    Effect.gen(function* () {
      const server = toolServer({
        name: 'defects',
        version: '0',
        tools: [
          {
            def: def('dies', { type: 'object' }),
            execute: () => Effect.die(new Error('secret detail'))
          }
        ]
      })

      const logged: Array<unknown> = []
      const reported: Array<string> = []

      const listening = Layer.mergeAll(
        Logger.layer([
          Logger.make(({ cause, message }) => {
            logged.push(message, Cause.pretty(cause))
          })
        ]),
        ErrorReporter.layer([
          ErrorReporter.make(({ cause }) => {
            reported.push(Cause.pretty(cause))
          })
        ])
      )

      const body = yield* respond(server, callOf('dies', {})).pipe(Effect.provide(listening))

      expect(body).toMatchObject({
        result: {
          isError: true,
          content: [{ text: 'MCP tool failed: dies hit an internal error.' }]
        }
      })
      expect(Predicate.isObjectOrArray(body) && JSON.stringify(body)).not.toContain('secret')
      // A log is read by more people than an error report.
      expect(JSON.stringify(logged)).toContain('dies')
      expect(JSON.stringify(logged)).not.toContain('secret')
      expect(reported.join()).toContain('secret detail')
    })
  )
})
