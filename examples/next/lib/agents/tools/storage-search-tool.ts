import { Effect, Match } from 'effect'
import * as Schema from 'effect/Schema'
import { ToolError } from '@yolk-sdk/agent/loop'
import { ToolResult } from '@yolk-sdk/agent/protocol'
import {
  EmptyToolParams,
  makeTool,
  modelVisibleToolError,
  withToolArgumentsErrorHint,
  type ModelVisibleToolError,
  type ToolModule
} from '@yolk-sdk/agent/tools'
import type { KnowledgeSearchResult } from '@yolk-sdk/knowledge/search'
import type { AgentToolContext } from './tool-context.ts'

type StorageToolError = ToolError | ModelVisibleToolError

const storageSearchToolName = 'search_storage'

const storageListSourcesToolName = 'list_storage_sources'

const storageGetSourceToolName = 'get_storage_source'

const defaultLimit = 8

const maxLimit = 20

const defaultContextChunks = 1

const maxContextChunks = 5

const maxQueries = 5

const defaultSourceMaxChars = 12_000

const maxSourceMaxChars = 40_000

const StorageSearchParams = Schema.Struct({
  queries: Schema.Array(Schema.String).pipe(
    Schema.annotate({
      description:
        'One to five targeted storage search queries. Use one item for simple searches; use multiple query rewrites for broad or high-recall searches.'
    })
  ),
  limit: Schema.optional(Schema.Number).pipe(
    Schema.annotate({ description: 'Maximum chunks per query. Defaults to 8; capped at 20.' })
  ),
  minScore: Schema.optional(Schema.Number).pipe(
    Schema.annotate({
      description:
        'Optional vector similarity threshold from 0 to 1. Hybrid keyword matches may still contribute.'
    })
  ),
  contextChunks: Schema.optional(Schema.Number).pipe(
    Schema.annotate({
      description: 'Adjacent chunks to include around each match. Defaults to 1; capped at 5.'
    })
  )
})

const StorageListSourcesParams = EmptyToolParams

const StorageGetSourceParams = Schema.Struct({
  id: Schema.String.pipe(
    Schema.annotate({
      description: 'Storage source ID from search citations or list_storage_sources.'
    })
  ),
  maxChars: Schema.optional(Schema.Number).pipe(
    Schema.annotate({
      description:
        'Maximum extracted text characters to return. Defaults to 12000; capped at 40000.'
    })
  )
})

const StorageSourceSummaryFields = {
  id: Schema.String,
  name: Schema.String,
  sourceType: Schema.String,
  status: Schema.optional(Schema.String),
  summary: Schema.optional(Schema.String),
  chunkCount: Schema.optional(Schema.Number),
  tokenCount: Schema.optional(Schema.Number),
  createdAt: Schema.String
}

// Declared outputs: `structuredContent` is the JSON encoding of these (absent keys stay absent,
// `undefined`-valued `Schema.optional` keys encode as null).
const StorageSearchOutput = Schema.Struct({
  queries: Schema.Array(
    Schema.Struct({
      query: Schema.String,
      results: Schema.Array(
        Schema.Struct({
          score: Schema.Number,
          scores: Schema.optional(
            Schema.Struct({
              vector: Schema.optional(Schema.Number),
              text: Schema.optional(Schema.Number),
              fused: Schema.optional(Schema.Number)
            })
          ),
          citation: Schema.Number,
          documentId: Schema.String,
          source: Schema.String,
          chunkId: Schema.String,
          text: Schema.String
        })
      )
    })
  )
})

const StorageListSourcesOutput = Schema.Struct({
  sources: Schema.Array(Schema.Struct(StorageSourceSummaryFields))
})

const StorageGetSourceOutput = Schema.Struct({
  source: Schema.Struct({
    ...StorageSourceSummaryFields,
    mediaType: Schema.optional(Schema.String),
    byteSize: Schema.optional(Schema.Number),
    contentHash: Schema.optional(Schema.String),
    text: Schema.String,
    textTruncated: Schema.Boolean,
    textCharacters: Schema.Number
  })
})

const encodeSearchOutput = Schema.encodeEffect(Schema.toCodecJson(StorageSearchOutput))

const encodeListSourcesOutput = Schema.encodeEffect(Schema.toCodecJson(StorageListSourcesOutput))

const encodeGetSourceOutput = Schema.encodeEffect(Schema.toCodecJson(StorageGetSourceOutput))

const outputError = (tool: string) => () =>
  new ToolError({
    tool,
    message: `${tool} produced a result that does not match its output schema.`,
    cause: 'execution'
  })

type StorageSearchParams = typeof StorageSearchParams.Type

type StorageGetSourceParams = typeof StorageGetSourceParams.Type

export type StorageSourceSummary = {
  readonly id: string
  readonly name: string
  readonly sourceType: string
  readonly status?: string | undefined
  readonly summary?: string | undefined
  readonly chunkCount?: number | undefined
  readonly tokenCount?: number | undefined
  readonly createdAt: string
}

export type StorageSourceDetail = StorageSourceSummary & {
  readonly mediaType?: string | undefined
  readonly byteSize?: number | undefined
  readonly contentHash?: string | undefined
  readonly text: string
  readonly textTruncated: boolean
  readonly textCharacters: number
}

export type StorageSearchHandler = (input: {
  readonly userId: string
  readonly query: string
  readonly limit: number
  readonly minScore?: number | undefined
  readonly contextChunks: number
}) => Effect.Effect<ReadonlyArray<KnowledgeSearchResult>, StorageToolError>

export type StorageListSourcesHandler = (input: {
  readonly userId: string
}) => Effect.Effect<ReadonlyArray<StorageSourceSummary>, StorageToolError>

export type StorageGetSourceHandler = (input: {
  readonly userId: string
  readonly id: string
  readonly maxChars: number
}) => Effect.Effect<StorageSourceDetail, StorageToolError>

export type StorageKnowledgeSearchToolHandlers = {
  readonly search: StorageSearchHandler
  readonly listSources?: StorageListSourcesHandler
  readonly getSource?: StorageGetSourceHandler
}

const storageSearchToolDescription = [
  'Search the authenticated user storage knowledge base with one or more queries.',
  'Uses hybrid vector + keyword search for semantic matches and exact terms.',
  'Use one query for focused searches and multiple query rewrites for broad, ambiguous, or high-recall questions.'
].join(' ')

const storageListSourcesToolDescription = [
  'List the authenticated user storage sources and indexing status.',
  'Use before searching when source names, uploaded files, or available knowledge are unclear.'
].join(' ')

const storageGetSourceToolDescription = [
  'Read one authenticated user storage source by ID.',
  'Use after search_storage or list_storage_sources when you need fuller source context before answering.',
  'Returns metadata plus extracted text capped by maxChars.'
].join(' ')

const isStorageToolEnabled = (context: AgentToolContext) =>
  Effect.succeed(context.surface === 'text' || context.surface === 'voice')

const invalidArgumentsMessage = (label: string) => (error: Schema.SchemaError) =>
  withToolArgumentsErrorHint(`Invalid ${label} arguments: ${error.message}`, error)

const makeModelVisibleError = (message: string, tool = storageSearchToolName) =>
  modelVisibleToolError({
    tool,
    message,
    reason: 'validation'
  })

const normalizeInteger = (input: {
  readonly value: number | undefined
  readonly defaultValue: number
  readonly maxValue: number
  readonly minimum: number
  readonly name: string
}) => {
  const value = input.value ?? input.defaultValue

  if (!Number.isInteger(value) || value < input.minimum) {
    return Effect.fail(
      makeModelVisibleError(`${input.name} must be an integer >= ${input.minimum}`)
    )
  }

  return Effect.succeed(Math.min(value, input.maxValue))
}

const normalizeMinScore = (value: number | undefined) => {
  if (value === undefined) {
    return Effect.succeed(undefined)
  }

  if (!Number.isFinite(value) || value < 0 || value > 1) {
    return Effect.fail(makeModelVisibleError('minScore must be a finite number from 0 to 1'))
  }

  return Effect.succeed(value)
}

const normalizeStorageSearchParams = (params: StorageSearchParams) =>
  Effect.gen(function* () {
    const queries = params.queries.map(query => query.trim()).filter(query => query.length > 0)

    if (queries.length === 0) {
      return yield* Effect.fail(makeModelVisibleError('queries must not be empty'))
    }

    if (queries.length > maxQueries) {
      return yield* Effect.fail(
        makeModelVisibleError(`queries must include at most ${maxQueries} items`)
      )
    }

    const limit = yield* normalizeInteger({
      value: params.limit,
      defaultValue: defaultLimit,
      maxValue: maxLimit,
      minimum: 1,
      name: 'limit'
    })

    const contextChunks = yield* normalizeInteger({
      value: params.contextChunks,
      defaultValue: defaultContextChunks,
      maxValue: maxContextChunks,
      minimum: 0,
      name: 'contextChunks'
    })

    const minScore = yield* normalizeMinScore(params.minScore)

    return { queries, limit, minScore, contextChunks }
  })

const normalizeStorageGetSourceParams = (params: StorageGetSourceParams) =>
  Effect.gen(function* () {
    const id = params.id.trim()

    if (id.length === 0) {
      return yield* Effect.fail(
        makeModelVisibleError('id must not be empty', storageGetSourceToolName)
      )
    }

    const maxChars = yield* normalizeInteger({
      value: params.maxChars,
      defaultValue: defaultSourceMaxChars,
      maxValue: maxSourceMaxChars,
      minimum: 1,
      name: 'maxChars'
    })

    return { id, maxChars }
  })

const sourceLabel = (result: KnowledgeSearchResult) => {
  const title = result.document.title

  if (title !== undefined && title.length > 0) {
    return title
  }

  return Match.value(result.document.source).pipe(
    Match.tagsExhaustive({
      File: source => source.name ?? source.ref,
      Url: source => source.url,
      Text: source => source.label ?? result.document.id
    })
  )
}

const resultText = (result: KnowledgeSearchResult) =>
  result.context?.map(chunk => chunk.content).join('\n\n') ?? result.chunk.content

const formatResults = (query: string, results: ReadonlyArray<KnowledgeSearchResult>) => {
  if (results.length === 0) {
    return `No storage results found for: ${query}`
  }

  return [
    `Storage search results for: ${query}`,
    '',
    ...results.map((result, index) =>
      [
        `Citation [${index + 1}]`,
        `Source: ${sourceLabel(result)}`,
        `Document: ${result.document.id}`,
        `Chunk: ${result.chunk.id}`,
        `Score: ${result.score.toFixed(3)}`,
        result.scores?.vector === undefined
          ? undefined
          : `Vector score: ${result.scores.vector.toFixed(3)}`,
        result.scores?.text === undefined
          ? undefined
          : `Text score: ${result.scores.text.toFixed(3)}`,
        resultText(result)
      ]
        .filter(line => line !== undefined)
        .join('\n')
    )
  ].join('\n\n')
}

const structuredResult = (query: string, results: ReadonlyArray<KnowledgeSearchResult>) => ({
  query,
  results: results.map((result, index) => ({
    score: result.score,
    scores: result.scores,
    citation: index + 1,
    documentId: result.document.id,
    source: sourceLabel(result),
    chunkId: result.chunk.id,
    text: resultText(result)
  }))
})

const formatSearchResults = (
  items: ReadonlyArray<{
    readonly query: string
    readonly results: ReadonlyArray<KnowledgeSearchResult>
  }>
) =>
  [
    'Storage search results',
    '',
    ...items.map(item => formatResults(item.query, item.results))
  ].join('\n\n')

const structuredSearchResult = (
  items: ReadonlyArray<{
    readonly query: string
    readonly results: ReadonlyArray<KnowledgeSearchResult>
  }>
) => ({
  queries: items.map(item => structuredResult(item.query, item.results))
})

const formatSources = (sources: ReadonlyArray<StorageSourceSummary>) => {
  if (sources.length === 0) {
    return 'No storage sources found.'
  }

  return [
    'Storage sources',
    '',
    ...sources.map((source, index) =>
      [
        `Source [${index + 1}]`,
        `Name: ${source.name}`,
        `ID: ${source.id}`,
        `Type: ${source.sourceType}`,
        source.status === undefined ? undefined : `Status: ${source.status}`,
        source.chunkCount === undefined ? undefined : `Chunks: ${source.chunkCount}`,
        source.tokenCount === undefined ? undefined : `Tokens: ${source.tokenCount}`,
        `Created: ${source.createdAt}`,
        source.summary === undefined ? undefined : `Summary: ${source.summary}`
      ]
        .filter(line => line !== undefined)
        .join('\n')
    )
  ].join('\n\n')
}

const formatSourceDetail = (source: StorageSourceDetail) =>
  [
    `Storage source: ${source.name}`,
    '',
    `ID: ${source.id}`,
    `Type: ${source.sourceType}`,
    source.mediaType === undefined ? undefined : `Media type: ${source.mediaType}`,
    source.byteSize === undefined ? undefined : `Bytes: ${source.byteSize}`,
    source.status === undefined ? undefined : `Status: ${source.status}`,
    source.chunkCount === undefined ? undefined : `Chunks: ${source.chunkCount}`,
    source.tokenCount === undefined ? undefined : `Tokens: ${source.tokenCount}`,
    source.contentHash === undefined ? undefined : `Content hash: ${source.contentHash}`,
    `Created: ${source.createdAt}`,
    source.summary === undefined ? undefined : `Summary: ${source.summary}`,
    source.textTruncated
      ? `Extracted text (${source.text.length}/${source.textCharacters} chars, truncated)`
      : `Extracted text (${source.textCharacters} chars)`,
    source.text
  ]
    .filter(line => line !== undefined)
    .join('\n')

const searchTool = (search: StorageSearchHandler): ToolModule<AgentToolContext>['tools'][number] =>
  makeTool({
    name: storageSearchToolName,
    description: storageSearchToolDescription,
    parameters: StorageSearchParams,
    output: StorageSearchOutput,
    access: 'read',
    isEnabled: isStorageToolEnabled,
    invalidParamsMessage: invalidArgumentsMessage('storage search'),
    execute: ({ call, context, params }) =>
      Effect.gen(function* () {
        const normalizedParams = yield* normalizeStorageSearchParams(params)

        const items = yield* Effect.forEach(
          normalizedParams.queries,
          query =>
            search({
              userId: context.userId,
              query,
              limit: normalizedParams.limit,
              minScore: normalizedParams.minScore,
              contextChunks: normalizedParams.contextChunks
            }).pipe(Effect.map(results => ({ query, results }))),
          { concurrency: 'unbounded' }
        )

        const structuredContent = yield* encodeSearchOutput(structuredSearchResult(items)).pipe(
          Effect.mapError(outputError(storageSearchToolName))
        )

        return ToolResult.make({
          toolCallId: call.id,
          content: formatSearchResults(items),
          structuredContent
        })
      })
  })

const listSourcesTool = (
  listSources: StorageListSourcesHandler
): ToolModule<AgentToolContext>['tools'][number] =>
  makeTool({
    name: storageListSourcesToolName,
    description: storageListSourcesToolDescription,
    parameters: StorageListSourcesParams,
    output: StorageListSourcesOutput,
    access: 'read',
    isEnabled: isStorageToolEnabled,
    execute: ({ call, context }) =>
      Effect.gen(function* () {
        const sources = yield* listSources({ userId: context.userId })

        const structuredContent = yield* encodeListSourcesOutput({ sources }).pipe(
          Effect.mapError(outputError(storageListSourcesToolName))
        )

        return ToolResult.make({
          toolCallId: call.id,
          content: formatSources(sources),
          structuredContent
        })
      })
  })

const getSourceTool = (
  getSource: StorageGetSourceHandler
): ToolModule<AgentToolContext>['tools'][number] =>
  makeTool({
    name: storageGetSourceToolName,
    description: storageGetSourceToolDescription,
    parameters: StorageGetSourceParams,
    output: StorageGetSourceOutput,
    access: 'read',
    isEnabled: isStorageToolEnabled,
    invalidParamsMessage: invalidArgumentsMessage('storage source read'),
    execute: ({ call, context, params }) =>
      Effect.gen(function* () {
        const normalizedParams = yield* normalizeStorageGetSourceParams(params)

        const source = yield* getSource({
          userId: context.userId,
          id: normalizedParams.id,
          maxChars: normalizedParams.maxChars
        })

        const structuredContent = yield* encodeGetSourceOutput({ source }).pipe(
          Effect.mapError(outputError(storageGetSourceToolName))
        )

        return ToolResult.make({
          toolCallId: call.id,
          content: formatSourceDetail(source),
          structuredContent
        })
      })
  })

const storageTools = (
  handlers: StorageKnowledgeSearchToolHandlers
): ToolModule<AgentToolContext>['tools'] => {
  const requiredTools = [searchTool(handlers.search)]

  const sourceTools = [
    ...(handlers.listSources === undefined ? [] : [listSourcesTool(handlers.listSources)]),
    ...(handlers.getSource === undefined ? [] : [getSourceTool(handlers.getSource)])
  ]

  return [...requiredTools, ...sourceTools]
}

export const makeStorageSearchToolModule = (
  handlers: StorageKnowledgeSearchToolHandlers
): ToolModule<AgentToolContext> => ({
  id: 'storage-search',
  description:
    "The user's storage sources (uploaded files and pages): search, list, and read them.",
  tools: storageTools(handlers)
})
