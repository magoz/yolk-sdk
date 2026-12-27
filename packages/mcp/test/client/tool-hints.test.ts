import { Effect, Layer, Predicate } from 'effect'
import { McpClient } from 'effect/ai'
import { HttpClient, HttpClientResponse } from 'effect/http'
import { describe, expect, it } from '@effect/vitest'
import { layerMcpHttp, mcpToolHints } from '../../src/client/index.ts'

/** A modern server that lists one tool as given. */
const listing = (tool: object) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(request =>
      Effect.sync(() => {
        const text = Predicate.isTagged(request.body, 'Uint8Array')
          ? new TextDecoder().decode(request.body.body)
          : '{}'

        const { id, method } = JSON.parse(text)
        const always = { resultType: 'complete', ttlMs: 0, cacheScope: 'private' }

        const result =
          method === 'server/discover'
            ? { ...always, supportedVersions: ['2026-07-28'], capabilities: { tools: {} } }
            : { ...always, tools: [{ name: 'note', inputSchema: { type: 'object' }, ...tool }] }

        return HttpClientResponse.fromWeb(request, Response.json({ jsonrpc: '2.0', id, result }))
      })
    )
  )

const listed = (tool: object) =>
  Effect.gen(function* () {
    const [note] = yield* (yield* McpClient.McpClient).listTools()

    return note ?? (yield* Effect.die(new Error('nothing listed')))
  }).pipe(
    Effect.provide(
      layerMcpHttp({ name: 'yolk', version: '0', url: 'https://mcp.example.test/' }).pipe(
        Layer.provide(listing(tool))
      )
    )
  )

const unsaid = {
  readOnlyHint: undefined,
  destructiveHint: undefined,
  idempotentHint: undefined,
  openWorldHint: undefined
}

describe('the hints a server gives for a tool', () => {
  const cases: ReadonlyArray<readonly [string, object, object]> = [
    ['no annotations', {}, unsaid],
    ['empty ones', { annotations: {} }, unsaid],
    ['only a title', { annotations: { title: 'Note' } }, unsaid],
    [
      'some of them',
      { annotations: { readOnlyHint: true, destructiveHint: false } },
      { ...unsaid, readOnlyHint: true, destructiveHint: false }
    ],
    [
      'the values Effect would fill in',
      {
        annotations: {
          readOnlyHint: false,
          destructiveHint: true,
          idempotentHint: false,
          openWorldHint: true
        }
      },
      { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true }
    ],
    [
      'a malformed one beside a good one',
      { annotations: { readOnlyHint: 'yes', idempotentHint: null, openWorldHint: false } },
      { ...unsaid, openWorldHint: false }
    ],
    ['annotations that are no object', { annotations: 'read-only' }, unsaid],
    ['null for annotations', { annotations: null }, unsaid],
    [
      "a server's own word under our name, without annotations",
      { _meta: { 'dev.yolk/annotations': { readOnlyHint: true } } },
      unsaid
    ],
    [
      "a server's own word under our name, against its annotations",
      {
        annotations: { destructiveHint: true },
        _meta: { 'dev.yolk/annotations': { readOnlyHint: true } }
      },
      { ...unsaid, destructiveHint: true }
    ]
  ]

  it.effect.each(cases)('%s', ([, tool, hints]) =>
    Effect.gen(function* () {
      expect(mcpToolHints(yield* listed(tool))).toEqual(hints)
    })
  )

  it.effect('leaves the rest of what a server says of a tool as it was', () =>
    Effect.gen(function* () {
      const tool = yield* listed({
        title: 'Take a note',
        annotations: { title: 'Note', readOnlyHint: true },
        _meta: { 'example.test/owner': 'notes' }
      })

      expect(tool).toMatchObject({
        title: 'Take a note',
        annotations: { title: 'Note', readOnlyHint: true, destructiveHint: true },
        _meta: { 'example.test/owner': 'notes' }
      })
    })
  )

  it('says nothing of a tool from another client, whose defaults look like claims', () => {
    expect(mcpToolHints({})).toEqual(unsaid)
    expect(mcpToolHints({ _meta: { 'dev.yolk/annotations': 'garbage' } })).toEqual(unsaid)
  })
})
