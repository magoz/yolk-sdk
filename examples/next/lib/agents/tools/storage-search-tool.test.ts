import { Effect } from 'effect'
import { describe, expect, it } from '@effect/vitest'
import { ToolCall } from '@yolk-sdk/agent/protocol'
import { modelVisibleToolError } from '@yolk-sdk/agent/tools'
import {
  KnowledgeDocumentId,
  KnowledgeFileSource,
  KnowledgeScopeId,
  KnowledgeTextSource,
  KnowledgeUrlSource
} from '@yolk-sdk/knowledge/documents'
import type { KnowledgeSearchResult } from '@yolk-sdk/knowledge/search'
import { resolveAgentToolSet } from './resolve-toolset'
import { makeStorageSearchToolModule } from './storage-search-tool'

const searchResult: KnowledgeSearchResult = {
  chunk: {
    id: 'chunk_1',
    scopeId: KnowledgeScopeId.make('set_1'),
    documentId: KnowledgeDocumentId.make('doc_1'),
    content: 'matched chunk',
    position: 0,
    tokenCount: 2
  },
  score: 0.87,
  document: {
    id: KnowledgeDocumentId.make('doc_1'),
    scopeId: KnowledgeScopeId.make('set_1'),
    source: KnowledgeTextSource.make({ label: 'Project note' }),
    status: 'ready',
    title: 'Project note'
  },
  context: [
    {
      id: 'chunk_1',
      scopeId: KnowledgeScopeId.make('set_1'),
      documentId: KnowledgeDocumentId.make('doc_1'),
      content: 'context chunk',
      position: 0,
      tokenCount: 2
    }
  ]
}

describe('storage knowledge search tool', () => {
  it.effect('searches authenticated user storage', () => {
    const calls: Array<{
      readonly userId: string
      readonly query: string
      readonly limit: number
      readonly minScore?: number | undefined
      readonly contextChunks: number
    }> = []

    const toolModule = makeStorageSearchToolModule({
      search: input =>
        Effect.sync(() => {
          calls.push(input)

          return [searchResult]
        })
    })

    return Effect.gen(function* () {
      const toolSet = yield* resolveAgentToolSet({
        modules: [toolModule],
        context: { surface: 'text', route: '/agent/next', userId: 'user_1' }
      })

      const result = yield* toolSet.execute(
        ToolCall.make({
          id: 'call_1',
          name: 'search_storage',
          params: { queries: [' docs '], limit: 50, minScore: 0.4, contextChunks: 9 }
        })
      )

      expect(calls).toEqual([
        { userId: 'user_1', query: 'docs', limit: 20, minScore: 0.4, contextChunks: 5 }
      ])
      expect(result.content).toContain('Storage search results for: docs')
      expect(result.content).toContain('Source: Project note')
      expect(result.content).toContain('context chunk')
    })
  })

  it.effect('labels file and url sources from reconstructed KnowledgeSource variants', () => {
    const fileResult: KnowledgeSearchResult = {
      ...searchResult,
      document: {
        ...searchResult.document,
        id: KnowledgeDocumentId.make('doc_file'),
        title: undefined,
        source: KnowledgeFileSource.make({
          ref: 'uploads/user/notes.bin',
          name: 'notes.bin'
        })
      }
    }

    const urlResult: KnowledgeSearchResult = {
      ...searchResult,
      document: {
        ...searchResult.document,
        id: KnowledgeDocumentId.make('doc_url'),
        title: undefined,
        source: KnowledgeUrlSource.make({ url: 'https://example.test/doc' })
      }
    }

    const unlabeledFile: KnowledgeSearchResult = {
      ...searchResult,
      document: {
        ...searchResult.document,
        id: KnowledgeDocumentId.make('doc_file_ref'),
        title: undefined,
        source: KnowledgeFileSource.make({ ref: 'uploads/user/opaque-key' })
      }
    }

    const toolModule = makeStorageSearchToolModule({
      search: () => Effect.succeed([fileResult, urlResult, unlabeledFile])
    })

    return Effect.gen(function* () {
      const toolSet = yield* resolveAgentToolSet({
        modules: [toolModule],
        context: { surface: 'text', route: '/agent/next', userId: 'user_1' }
      })

      const result = yield* toolSet.execute(
        ToolCall.make({
          id: 'call_1',
          name: 'search_storage',
          params: { queries: ['docs'] }
        })
      )

      expect(result.content).toContain('Source: notes.bin')
      expect(result.content).toContain('Source: https://example.test/doc')
      expect(result.content).toContain('Source: uploads/user/opaque-key')
    })
  })

  it.effect('returns model-visible errors for blank queries', () => {
    const toolModule = makeStorageSearchToolModule({ search: () => Effect.succeed([]) })

    return Effect.gen(function* () {
      const toolSet = yield* resolveAgentToolSet({
        modules: [toolModule],
        context: { surface: 'text', route: '/agent/next', userId: 'user_1' }
      })

      const result = yield* toolSet.execute(
        ToolCall.make({
          id: 'call_1',
          name: 'search_storage',
          params: { queries: ['   '] }
        })
      )

      expect(result).toMatchObject({
        toolCallId: 'call_1',
        content: 'queries must not be empty',
        isError: true
      })
    })
  })

  it.effect('runs multiple storage queries', () => {
    const calls: Array<string> = []

    const toolModule = makeStorageSearchToolModule({
      search: input =>
        Effect.sync(() => {
          calls.push(input.query)

          return [searchResult]
        })
    })

    return Effect.gen(function* () {
      const toolSet = yield* resolveAgentToolSet({
        modules: [toolModule],
        context: { surface: 'text', route: '/agent/next', userId: 'user_1' }
      })

      const result = yield* toolSet.execute(
        ToolCall.make({
          id: 'call_1',
          name: 'search_storage',
          params: { queries: ['alpha', ' beta '], limit: 2 }
        })
      )

      expect(calls).toEqual(['alpha', 'beta'])
      expect(result.content).toContain('Storage search results')
      expect(result.content).toContain('Storage search results for: alpha')
      expect(result.content).toContain('Storage search results for: beta')
    })
  })

  it.effect('lists storage sources when handler is provided', () => {
    const toolModule = makeStorageSearchToolModule({
      search: () => Effect.succeed([]),
      listSources: () =>
        Effect.succeed([
          {
            id: 'source_1',
            name: 'notes.pdf',
            sourceType: 'file',
            status: 'ready',
            summary: 'Project notes',
            chunkCount: 3,
            tokenCount: 42,
            createdAt: '2026-05-17T00:00:00.000Z'
          }
        ])
    })

    return Effect.gen(function* () {
      const toolSet = yield* resolveAgentToolSet({
        modules: [toolModule],
        context: { surface: 'text', route: '/agent/next', userId: 'user_1' }
      })

      const result = yield* toolSet.execute(
        ToolCall.make({ id: 'call_1', name: 'list_storage_sources', params: {} })
      )

      expect(result.content).toContain('Storage sources')
      expect(result.content).toContain('Name: notes.pdf')
      expect(result.content).toContain('Summary: Project notes')
    })
  })

  it.effect('reads storage source detail when handler is provided', () => {
    const toolModule = makeStorageSearchToolModule({
      search: () => Effect.succeed([]),
      getSource: input =>
        Effect.succeed({
          id: input.id,
          name: 'notes.pdf',
          sourceType: 'file',
          status: 'ready',
          summary: 'Project notes',
          chunkCount: 3,
          tokenCount: 42,
          createdAt: '2026-05-17T00:00:00.000Z',
          mediaType: 'application/pdf',
          byteSize: 123,
          text: 'full extracted text',
          textTruncated: false,
          textCharacters: 19
        })
    })

    return Effect.gen(function* () {
      const toolSet = yield* resolveAgentToolSet({
        modules: [toolModule],
        context: { surface: 'text', route: '/agent/next', userId: 'user_1' }
      })

      const result = yield* toolSet.execute(
        ToolCall.make({
          id: 'call_1',
          name: 'get_storage_source',
          params: { id: 'source_1', maxChars: 50_000 }
        })
      )

      expect(result.content).toContain('Storage source: notes.pdf')
      expect(result.content).toContain('Media type: application/pdf')
      expect(result.content).toContain('full extracted text')
    })
  })

  it.effect('is available to subagents', () => {
    const toolModule = makeStorageSearchToolModule({ search: () => Effect.succeed([]) })

    return Effect.gen(function* () {
      const toolSet = yield* resolveAgentToolSet({
        modules: [toolModule],
        context: { surface: 'text', route: '/agent/next', userId: 'user_1', subagent: true }
      })

      expect(toolSet.tools.map(tool => tool.name)).toEqual(['search_storage'])
    })
  })

  it.effect('is available to voice', () => {
    const toolModule = makeStorageSearchToolModule({
      search: () => Effect.succeed([]),
      listSources: () => Effect.succeed([]),
      getSource: () =>
        Effect.succeed({
          id: 'source_1',
          name: 'notes.pdf',
          sourceType: 'file',
          createdAt: '2026-05-17T00:00:00.000Z',
          text: '',
          textTruncated: false,
          textCharacters: 0
        })
    })

    return Effect.gen(function* () {
      const toolSet = yield* resolveAgentToolSet({
        modules: [toolModule],
        context: { surface: 'voice', route: '/agent', userId: 'user_1' }
      })

      expect(toolSet.tools.map(tool => tool.name)).toEqual([
        'search_storage',
        'list_storage_sources',
        'get_storage_source'
      ])
    })
  })

  it.effect('returns model-visible errors for missing storage source', () => {
    const toolModule = makeStorageSearchToolModule({
      search: () => Effect.succeed([]),
      getSource: () =>
        Effect.fail(
          modelVisibleToolError({
            tool: 'get_storage_source',
            message: 'Storage source not found',
            reason: 'not_found'
          })
        )
    })

    return Effect.gen(function* () {
      const toolSet = yield* resolveAgentToolSet({
        modules: [toolModule],
        context: { surface: 'text', route: '/agent/next', userId: 'user_1' }
      })

      const result = yield* toolSet.execute(
        ToolCall.make({
          id: 'call_1',
          name: 'get_storage_source',
          params: { id: 'missing_source' }
        })
      )

      expect(result).toMatchObject({
        toolCallId: 'call_1',
        content: 'Storage source not found',
        isError: true
      })
    })
  })
})

describe('storage tool code mode readiness', () => {
  const context = { surface: 'text' as const, route: '/agent/next', userId: 'user_1' }

  const source = {
    id: 'source_1',
    name: 'notes.pdf',
    sourceType: 'file',
    status: 'ready',
    createdAt: '2026-05-17T00:00:00.000Z'
  }

  const toolModule = makeStorageSearchToolModule({
    search: () => Effect.succeed([{ ...searchResult, scores: { vector: 0.8 } }]),
    listSources: () => Effect.succeed([source]),
    getSource: () =>
      Effect.succeed({ ...source, text: 'full text', textTruncated: false, textCharacters: 9 })
  })

  it.effect('declares outputs and returns their JSON encoding as structuredContent', () =>
    Effect.gen(function* () {
      const toolSet = yield* resolveAgentToolSet({ modules: [toolModule], context })

      expect(toolModule.description).toEqual(expect.stringContaining('storage'))
      expect(toolSet.tools.map(tool => [tool.name, tool.outputSchema !== undefined])).toEqual([
        ['search_storage', true],
        ['list_storage_sources', true],
        ['get_storage_source', true]
      ])

      const search = yield* toolSet.execute(
        ToolCall.make({ id: 'call_1', name: 'search_storage', params: { queries: ['notes'] } })
      )

      expect(search.structuredContent).toStrictEqual({
        queries: [
          {
            query: 'notes',
            results: [
              {
                score: 0.87,
                scores: { vector: 0.8 },
                citation: 1,
                documentId: 'doc_1',
                source: 'Project note',
                chunkId: 'chunk_1',
                text: 'context chunk'
              }
            ]
          }
        ]
      })

      const list = yield* toolSet.execute(
        ToolCall.make({ id: 'call_2', name: 'list_storage_sources', params: {} })
      )

      expect(list.structuredContent).toStrictEqual({ sources: [source] })

      const detail = yield* toolSet.execute(
        ToolCall.make({ id: 'call_3', name: 'get_storage_source', params: { id: 'source_1' } })
      )

      expect(detail.structuredContent).toStrictEqual({
        source: { ...source, text: 'full text', textTruncated: false, textCharacters: 9 }
      })
    })
  )

  it.effect('names unknown arguments and the allowed keys', () =>
    Effect.gen(function* () {
      const toolSet = yield* resolveAgentToolSet({ modules: [toolModule], context })

      const result = yield* toolSet.execute(
        ToolCall.make({ id: 'call_1', name: 'get_storage_source', params: { id: 'x', max: 5 } })
      )

      expect(result.isError).toBe(true)
      expect(result.content).toEqual(
        expect.stringContaining('Unknown argument "max". Allowed arguments: id, maxChars.')
      )
    })
  )
})
