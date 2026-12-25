import { Effect } from 'effect'
import { describe, expect, it } from '@effect/vitest'
import { ToolCall } from '@yolk-sdk/agent/protocol'
import { modelVisibleToolError } from '@yolk-sdk/agent/tools'
import { resolveAgentToolSet } from './resolve-toolset'
import { makeKnowledgeToolModule } from './knowledge-tool'
import type { KnowledgeContextWindow } from '@/lib/core/knowledge/get-knowledge-context'
import type { KnowledgeDocumentSummary } from '@/lib/core/knowledge/list-user-knowledge-documents'
import type { KnowledgeSearchResult } from '@/lib/core/knowledge/search-user-knowledge'

const date = new Date('2026-05-18T00:00:00.000Z')

const searchResult: KnowledgeSearchResult = {
  document: {
    id: 'object_1',
    userId: 'user_1',
    slug: 'project-memory-object_1',
    title: 'Project memory',
    purpose: 'User knowledge note',
    origin: 'manual_text',
    content: 'Full text',
    status: 'ready',
    availability: 'searchable',
    summary: 'Useful memory',
    errorMessage: null,
    reviewedAt: null,
    metadata: {},
    createdAt: date,
    updatedAt: date
  },
  chunk: {
    id: 'chunk_1',
    scopeId: 'user_1',
    documentId: 'object_1',
    content: 'matched durable fact',
    embedding: Array.from({ length: 1536 }, () => 0),
    position: 0,
    tokenCount: 3,
    metadata: {},
    createdAt: date
  },
  score: 0.91,
  vectorScore: 0.9,
  textScore: 0.5,
  context: [
    {
      id: 'chunk_1',
      scopeId: 'user_1',
      documentId: 'object_1',
      content: 'matched durable fact',
      embedding: Array.from({ length: 1536 }, () => 0),
      position: 0,
      tokenCount: 3,
      metadata: {},
      createdAt: date
    }
  ]
}

const contextWindow: KnowledgeContextWindow = {
  document: searchResult.document,
  anchor: searchResult.chunk,
  chunks: searchResult.context,
  startPosition: 0,
  endPosition: 1,
  hasBefore: false,
  hasAfter: true,
  text: 'matched durable fact',
  textTruncated: false,
  textCharacters: 20
}

const documentSummary: KnowledgeDocumentSummary = {
  id: 'object_1',
  slug: 'project-memory-object_1',
  title: 'Project memory',
  purpose: 'User knowledge note',
  origin: 'manual_text',
  status: 'ready',
  availability: 'searchable',
  summary: 'Useful memory',
  fileCount: 0,
  chunkCount: 1,
  files: [],
  createdAt: date,
  updatedAt: date
}

describe('knowledge tool', () => {
  it.effect('lists authenticated user knowledge documents', () => {
    const calls: Array<{
      readonly userId: string
      readonly query?: string | undefined
      readonly availability?: 'archived' | 'pinned' | 'searchable' | undefined
      readonly limit: number
    }> = []

    const toolModule = makeKnowledgeToolModule({
      list: input =>
        Effect.sync(() => {
          calls.push(input)

          return [documentSummary]
        }),
      search: () => Effect.succeed([])
    })

    return Effect.gen(function* () {
      const toolSet = yield* resolveAgentToolSet({
        modules: [toolModule],
        context: { surface: 'text', route: '/agent/next', userId: 'user_1' }
      })

      const result = yield* toolSet.execute(
        ToolCall.make({
          id: 'call_1',
          name: 'list_knowledge_documents',
          params: { query: ' memory ', availability: 'searchable', limit: 100 }
        })
      )

      expect(calls).toEqual([
        { userId: 'user_1', query: 'memory', availability: 'searchable', limit: 50 }
      ])
      expect(result.content).toContain('Knowledge documents')
      expect(result.content).toContain('Project memory')
      expect(result.content).toContain('Chunks: 1')
    })
  })

  it.effect('searches authenticated user knowledge', () => {
    const calls: Array<{
      readonly userId: string
      readonly query: string
      readonly limit: number
      readonly minScore?: number | undefined
      readonly contextChunks: number
    }> = []

    const toolModule = makeKnowledgeToolModule({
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
          name: 'search_knowledge',
          params: { queries: [' memory '], limit: 50, minScore: 0.4, contextChunks: 9 }
        })
      )

      expect(calls).toEqual([
        { userId: 'user_1', query: 'memory', limit: 20, minScore: 0.4, contextChunks: 5 }
      ])
      expect(result.content).toContain('Knowledge search results for: memory')
      expect(result.content).toContain('Citation [1]')
      expect(result.content).toContain('Document: Project memory')
      expect(result.content).toContain('matched durable fact')
    })
  })

  it.effect('returns model-visible errors for blank queries', () => {
    const toolModule = makeKnowledgeToolModule({ search: () => Effect.succeed([]) })

    return Effect.gen(function* () {
      const toolSet = yield* resolveAgentToolSet({
        modules: [toolModule],
        context: { surface: 'text', route: '/agent/next', userId: 'user_1' }
      })

      const result = yield* toolSet.execute(
        ToolCall.make({ id: 'call_1', name: 'search_knowledge', params: { queries: ['   '] } })
      )

      expect(result).toMatchObject({
        toolCallId: 'call_1',
        content: 'queries must not be empty',
        isError: true
      })
    })
  })

  it.effect('runs multiple knowledge queries', () => {
    const calls: Array<string> = []

    const toolModule = makeKnowledgeToolModule({
      search: input =>
        Effect.sync(() => {
          calls.push(input.query)

          return []
        })
    })

    return Effect.gen(function* () {
      const toolSet = yield* resolveAgentToolSet({
        modules: [toolModule],
        context: { surface: 'voice', route: '/agent', userId: 'user_1' }
      })

      const result = yield* toolSet.execute(
        ToolCall.make({
          id: 'call_1',
          name: 'search_knowledge',
          params: { queries: ['alpha', ' beta '] }
        })
      )

      expect(calls).toEqual(['alpha', 'beta'])
      expect(result.content).toContain('No knowledge results found for: alpha')
      expect(result.content).toContain('No knowledge results found for: beta')
    })
  })

  it.effect('reads surrounding knowledge context', () => {
    const calls: Array<{
      readonly userId: string
      readonly documentId: string
      readonly chunkId?: string | undefined
      readonly before: number
      readonly after: number
      readonly maxChars: number
    }> = []

    const toolModule = makeKnowledgeToolModule({
      search: () => Effect.succeed([]),
      getContext: input =>
        Effect.sync(() => {
          calls.push(input)

          return contextWindow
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
          name: 'get_knowledge_context',
          params: {
            documentId: ' object_1 ',
            chunkId: ' chunk_1 ',
            before: 50,
            after: 4,
            maxChars: 90_000
          }
        })
      )

      expect(calls).toEqual([
        {
          userId: 'user_1',
          documentId: 'object_1',
          chunkId: 'chunk_1',
          before: 20,
          after: 4,
          maxChars: 60_000
        }
      ])
      expect(result.content).toContain('Knowledge context: Project memory')
      expect(result.content).toContain('Has after: yes')
      expect(result.content).toContain('matched durable fact')
    })
  })

  it.effect('accepts null optional knowledge context params', () => {
    const calls: Array<{
      readonly documentId: string
      readonly position?: number | undefined
      readonly before: number
      readonly after: number
      readonly maxChars: number
    }> = []

    const toolModule = makeKnowledgeToolModule({
      search: () => Effect.succeed([]),
      getContext: input =>
        Effect.sync(() => {
          calls.push(input)

          return contextWindow
        })
    })

    return Effect.gen(function* () {
      const toolSet = yield* resolveAgentToolSet({
        modules: [toolModule],
        context: { surface: 'text', route: '/agent/next', userId: 'user_1' }
      })

      yield* toolSet.execute(
        ToolCall.make({
          id: 'call_1',
          name: 'get_knowledge_context',
          params: {
            documentId: 'object_1',
            chunkId: null,
            position: null,
            before: null,
            after: null,
            maxChars: null
          }
        })
      )

      expect(calls).toEqual([
        {
          userId: 'user_1',
          documentId: 'object_1',
          chunkId: undefined,
          position: undefined,
          before: 3,
          after: 6,
          maxChars: 20_000
        }
      ])
    })
  })

  it.effect('returns model-visible errors for missing knowledge context', () => {
    const toolModule = makeKnowledgeToolModule({
      search: () => Effect.succeed([]),
      getContext: () =>
        Effect.fail(
          modelVisibleToolError({
            tool: 'get_knowledge_context',
            message: 'Knowledge document not found',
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
          name: 'get_knowledge_context',
          params: { documentId: 'missing_document' }
        })
      )

      expect(result).toMatchObject({
        toolCallId: 'call_1',
        content: 'Knowledge document not found',
        isError: true
      })
    })
  })
})

describe('knowledge tool code mode readiness', () => {
  const context = { surface: 'text' as const, route: '/agent/next', userId: 'user_1' }

  const toolModule = makeKnowledgeToolModule({
    list: () => Effect.succeed([{ ...documentSummary, summary: undefined }]),
    search: () => Effect.succeed([searchResult]),
    getContext: () => Effect.succeed(contextWindow)
  })

  it.effect('declares outputs and returns their JSON encoding as structuredContent', () =>
    Effect.gen(function* () {
      const toolSet = yield* resolveAgentToolSet({ modules: [toolModule], context })

      expect(toolModule.description).toEqual(expect.stringContaining('knowledge'))
      expect(toolSet.tools.map(tool => [tool.name, tool.outputSchema !== undefined])).toEqual([
        ['list_knowledge_documents', true],
        ['search_knowledge', true],
        ['get_knowledge_context', true]
      ])

      const list = yield* toolSet.execute(
        ToolCall.make({ id: 'call_1', name: 'list_knowledge_documents', params: {} })
      )

      expect(list.structuredContent).toStrictEqual({
        documents: [
          {
            id: 'object_1',
            slug: 'project-memory-object_1',
            title: 'Project memory',
            purpose: 'User knowledge note',
            origin: 'manual_text',
            status: 'ready',
            availability: 'searchable',
            summary: null,
            fileCount: 0,
            chunkCount: 1,
            files: [],
            createdAt: '2026-05-18T00:00:00.000Z',
            updatedAt: '2026-05-18T00:00:00.000Z'
          }
        ]
      })

      const search = yield* toolSet.execute(
        ToolCall.make({ id: 'call_2', name: 'search_knowledge', params: { queries: ['memory'] } })
      )

      expect(search.structuredContent).toStrictEqual({
        queries: [
          {
            query: 'memory',
            results: [
              {
                citation: 1,
                score: 0.91,
                vectorScore: 0.9,
                textScore: 0.5,
                documentId: 'object_1',
                title: 'Project memory',
                purpose: 'User knowledge note',
                origin: 'manual_text',
                availability: 'searchable',
                chunkId: 'chunk_1',
                text: 'matched durable fact'
              }
            ]
          }
        ]
      })

      const window = yield* toolSet.execute(
        ToolCall.make({
          id: 'call_3',
          name: 'get_knowledge_context',
          params: { documentId: 'object_1' }
        })
      )

      expect(window.structuredContent).toMatchObject({
        context: { documentId: 'object_1', anchorChunkId: 'chunk_1', hasAfter: true }
      })
      expect(JSON.parse(JSON.stringify(window.structuredContent))).toStrictEqual(
        window.structuredContent
      )
    })
  )

  it.effect('names unknown arguments and the allowed keys', () =>
    Effect.gen(function* () {
      const toolSet = yield* resolveAgentToolSet({ modules: [toolModule], context })

      const result = yield* toolSet.execute(
        ToolCall.make({
          id: 'call_1',
          name: 'search_knowledge',
          params: { queries: ['memory'], limt: 3 }
        })
      )

      expect(result.isError).toBe(true)
      expect(result.content).toEqual(
        expect.stringContaining(
          'Unknown argument "limt". Allowed arguments: queries, limit, minScore, contextChunks.'
        )
      )
    })
  )
})
