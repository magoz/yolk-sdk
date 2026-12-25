import { Effect, Layer } from 'effect'
import type { ConfigError } from 'effect/Config'
import type { SqlError } from 'effect/sql/SqlError'
import type { EffectDrizzleQueryError } from 'drizzle-orm/effect-core/errors'
import { ToolError } from '@yolk-sdk/agent/loop'
import { ModelVisibleToolError, modelVisibleToolError } from '@yolk-sdk/agent/tools'
import type { KnowledgeEmbeddingError } from '@yolk-sdk/knowledge/errors'
import type { NotFoundError, ValidationError } from '@/lib/core/errors'
import { getKnowledgeContext } from '@/lib/core/knowledge/get-knowledge-context'
import { listUserKnowledgeDocuments } from '@/lib/core/knowledge/list-user-knowledge-documents'
import { searchUserKnowledge } from '@/lib/core/knowledge/search-user-knowledge'
import { Db } from '@/lib/services/db/live-layer'
import type {
  AppKnowledgeEmbedderError,
  AppKnowledgeSummarizerError
} from '@/lib/services/knowledge-search/errors'
import { AppKnowledgeSearchLayer } from '@/lib/services/knowledge-search/live-layer'
import { makeKnowledgeToolModule } from './knowledge-tool.ts'
import type { KnowledgeAvailability } from '@/lib/core/knowledge/availability'

const KnowledgeToolLayer = Layer.mergeAll(
  Db.layer,
  AppKnowledgeSearchLayer.pipe(Layer.provide(Db.layer))
)

type KnowledgeToolExecutionFailure =
  | ModelVisibleToolError
  | EffectDrizzleQueryError
  | ConfigError
  | SqlError
  | KnowledgeEmbeddingError
  | AppKnowledgeEmbedderError
  | AppKnowledgeSummarizerError

const executionFailureMessage = (error: KnowledgeToolExecutionFailure) =>
  error instanceof Error ? error.message : String(error)

const validationToolError = (tool: string, error: ValidationError) =>
  modelVisibleToolError({ tool, message: error.message, reason: 'validation' })

const notFoundToolError = (tool: string, error: NotFoundError) =>
  modelVisibleToolError({ tool, message: error.message, reason: 'not_found' })

const fatalToolError = (tool: string, error: KnowledgeToolExecutionFailure) =>
  error instanceof ToolError || error instanceof ModelVisibleToolError
    ? error
    : new ToolError({ tool, message: executionFailureMessage(error), cause: 'execution' })

const listKnowledgeForAgent = (input: {
  readonly userId: string
  readonly query?: string | undefined
  readonly availability?: KnowledgeAvailability | undefined
  readonly limit: number
}) =>
  listUserKnowledgeDocuments(input).pipe(
    Effect.catchTag('ValidationError', error =>
      Effect.fail(validationToolError('list_knowledge_documents', error))
    ),
    Effect.provide(KnowledgeToolLayer),
    Effect.mapError(error => fatalToolError('list_knowledge_documents', error))
  )

const searchKnowledgeForAgent = (input: {
  readonly userId: string
  readonly query: string
  readonly limit: number
  readonly minScore?: number | undefined
  readonly contextChunks: number
}) =>
  searchUserKnowledge(input).pipe(
    Effect.catchTag('ValidationError', error =>
      Effect.fail(validationToolError('search_knowledge', error))
    ),
    Effect.provide(KnowledgeToolLayer),
    Effect.mapError(error => fatalToolError('search_knowledge', error))
  )

const getKnowledgeContextForAgent = (input: {
  readonly userId: string
  readonly documentId: string
  readonly chunkId?: string | undefined
  readonly position?: number | undefined
  readonly before: number
  readonly after: number
  readonly maxChars: number
}) =>
  getKnowledgeContext({
    userId: input.userId,
    documentId: input.documentId,
    chunkId: input.chunkId,
    position: input.position,
    before: input.before,
    after: input.after,
    maxChars: input.maxChars
  }).pipe(
    Effect.catchTag('ValidationError', error =>
      Effect.fail(validationToolError('get_knowledge_context', error))
    ),
    Effect.catchTag('NotFoundError', error =>
      Effect.fail(notFoundToolError('get_knowledge_context', error))
    ),
    Effect.provide(KnowledgeToolLayer),
    Effect.mapError(error => fatalToolError('get_knowledge_context', error))
  )

export const makeAppKnowledgeToolModule = () =>
  makeKnowledgeToolModule({
    list: listKnowledgeForAgent,
    search: searchKnowledgeForAgent,
    getContext: getKnowledgeContextForAgent
  })
