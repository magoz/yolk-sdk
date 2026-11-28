import { Effect, Layer } from 'effect'
import { describe, expect, it } from '@effect/vitest'
import {
  KnowledgeFileSource,
  KnowledgeTextSource,
  KnowledgeUrlSource
} from '@yolk-sdk/knowledge/documents'
import { KnowledgeExtractor } from '@yolk-sdk/knowledge/extraction'
import { NoopKnowledgeSummarizerLive } from '@yolk-sdk/knowledge/summarization'
import { toKnowledgeChunk, toKnowledgeDocument } from './indexed-rows'
import { TextKnowledgeExtractorLayer } from './live-layer'
import { knowledgeSourceFromStorageRow } from './storage-source'

describe('TextKnowledgeExtractorLayer', () => {
  it.effect('extracts trimmed text and source title', () =>
    Effect.gen(function* () {
      const extractor = yield* KnowledgeExtractor

      const extracted = yield* extractor.extract({
        source: KnowledgeTextSource.make({ label: 'Original title' }),
        content: '  Alpha beta.  ',
        metadata: { title: 'Original title' }
      })

      expect(extracted).toEqual({
        content: 'Alpha beta.',
        title: 'Original title',
        metadata: { title: 'Original title' }
      })
    }).pipe(
      Effect.provide(Layer.mergeAll(TextKnowledgeExtractorLayer, NoopKnowledgeSummarizerLive))
    )
  )
})

describe('knowledgeSourceFromStorageRow', () => {
  it.effect('reconstructs file sources from storage object id when r2Key is absent', () =>
    Effect.gen(function* () {
      const source = yield* knowledgeSourceFromStorageRow({
        id: 'file_obj_1',
        sourceType: 'file',
        r2Key: null,
        url: null,
        filename: 'notes.bin',
        mediaType: 'application/pdf'
      })

      expect(source).toEqual(
        KnowledgeFileSource.make({
          ref: 'file_obj_1',
          name: 'notes.bin',
          mediaType: 'application/pdf'
        })
      )
    })
  )

  it.effect('keeps file identity on object id even when a legacy r2Key column is present', () =>
    Effect.gen(function* () {
      const source = yield* knowledgeSourceFromStorageRow({
        id: 'file_obj_1',
        sourceType: 'file',
        r2Key: 'uploads/user/notes.bin',
        url: 'https://example.test/not-used',
        filename: 'notes.bin',
        mediaType: 'application/pdf'
      })

      expect(source).toEqual(
        KnowledgeFileSource.make({
          ref: 'file_obj_1',
          name: 'notes.bin',
          mediaType: 'application/pdf'
        })
      )
    })
  )

  it.effect('fails file rows whose id has surrounding whitespace', () =>
    Effect.gen(function* () {
      const error = yield* knowledgeSourceFromStorageRow({
        id: ' file_obj_1 ',
        sourceType: 'file',
        r2Key: null,
        url: null,
        filename: 'notes.bin',
        mediaType: 'application/pdf'
      }).pipe(Effect.flip)

      expect(error._tag).toBe('SearchIndexStoreError')
      expect(error.message).toBe('Storage file source id has surrounding whitespace')
    })
  )

  it.effect('reconstructs url sources from the stored url column', () =>
    Effect.gen(function* () {
      const source = yield* knowledgeSourceFromStorageRow({
        id: 'url_obj_1',
        sourceType: 'url',
        r2Key: null,
        url: 'https://example.test/doc',
        filename: null,
        mediaType: null
      })

      expect(source).toEqual(KnowledgeUrlSource.make({ url: 'https://example.test/doc' }))
    })
  )

  it.effect('rejects surrounding whitespace without changing URL identity', () =>
    Effect.gen(function* () {
      const error = yield* knowledgeSourceFromStorageRow({
        id: 'url_obj_1',
        sourceType: 'url',
        r2Key: null,
        url: ' https://example.test/doc ',
        filename: null,
        mediaType: null
      }).pipe(Effect.flip)

      expect(error.message).toBe('Storage url source url has surrounding whitespace')
    })
  )

  it.effect('fails url rows with missing url instead of using storage identity', () =>
    Effect.gen(function* () {
      const error = yield* knowledgeSourceFromStorageRow({
        id: 'url_obj_1',
        sourceType: 'url',
        r2Key: null,
        url: null,
        filename: null,
        mediaType: null
      }).pipe(Effect.flip)

      expect(error._tag).toBe('SearchIndexStoreError')
      expect(error.message).toBe('Storage url source url is missing')
    })
  )

  it.effect('reconstructs text sources and omits empty optional labels', () =>
    Effect.gen(function* () {
      const labeled = yield* knowledgeSourceFromStorageRow({
        id: 'text_obj_1',
        sourceType: 'text',
        r2Key: null,
        url: null,
        filename: '  Test note  ',
        mediaType: 'text/plain'
      })

      const unlabeled = yield* knowledgeSourceFromStorageRow({
        id: 'text_obj_2',
        sourceType: 'text',
        r2Key: null,
        url: null,
        filename: '   ',
        mediaType: null
      })

      expect(labeled).toEqual(KnowledgeTextSource.make({ label: 'Test note' }))
      expect(unlabeled).toEqual(KnowledgeTextSource.make({}))
    })
  )
})

describe('toKnowledgeDocument metadata', () => {
  const storage = {
    id: 'file_obj_1',
    sourceType: 'text' as const,
    r2Key: null,
    url: null,
    filename: 'notes.txt',
    mediaType: 'text/plain'
  }

  const document = {
    id: 'doc_1',
    collectionId: 'col_1',
    status: 'ready' as const,
    title: 'Notes',
    summary: null,
    errorMessage: null,
    contentHash: null,
    tokenCount: 2,
    chunkCount: 1,
    metadata: { storageObjectId: 'file_obj_1', title: 'Notes' }
  }

  it.effect('reconstructs valid open-key metadata including storageObjectId and title', () =>
    Effect.gen(function* () {
      const reconstructed = yield* toKnowledgeDocument({ document, storage })

      expect(reconstructed.metadata).toEqual({
        storageObjectId: 'file_obj_1',
        title: 'Notes'
      })
      expect(reconstructed.id).toBe('doc_1')
    })
  )

  it.effect('rejects malformed persisted scope and document ids', () =>
    Effect.gen(function* () {
      for (const invalid of [
        { ...document, id: '' },
        { ...document, id: ' doc_1 ' },
        { ...document, collectionId: '' },
        { ...document, collectionId: ' col_1 ' }
      ]) {
        const error = yield* toKnowledgeDocument({ document: invalid, storage }).pipe(Effect.flip)

        expect(error._tag).toBe('SearchIndexStoreError')
        expect(error.message).toBe('Invalid knowledge search id')
      }
    })
  )

  it.effect('fails invalid document metadata as SearchIndexStoreError instead of {}', () =>
    Effect.gen(function* () {
      const error = yield* toKnowledgeDocument({
        document: { ...document, metadata: [] },
        storage
      }).pipe(Effect.flip)

      expect(error._tag).toBe('SearchIndexStoreError')
      expect(error.message).toContain('Invalid knowledge metadata')
      expect(error.message).not.toContain('[]')
    })
  )
})

describe('toKnowledgeChunk metadata', () => {
  const chunk = {
    id: 'chunk_1',
    collectionId: 'col_1',
    documentId: 'doc_1',
    content: 'alpha',
    position: 0,
    tokenCount: 1,
    metadata: { heading: 'A' }
  }

  it.effect('reconstructs valid chunk metadata', () =>
    Effect.gen(function* () {
      const reconstructed = yield* toKnowledgeChunk(chunk)

      expect(reconstructed.metadata).toEqual({ heading: 'A' })
    })
  )

  it.effect('rejects malformed persisted chunk scope and document references', () =>
    Effect.gen(function* () {
      for (const invalid of [
        { ...chunk, documentId: '' },
        { ...chunk, documentId: ' doc_1 ' },
        { ...chunk, collectionId: '' },
        { ...chunk, collectionId: ' col_1 ' }
      ]) {
        const error = yield* toKnowledgeChunk(invalid).pipe(Effect.flip)

        expect(error._tag).toBe('SearchIndexStoreError')
        expect(error.message).toBe('Invalid knowledge search id')
      }
    })
  )

  it.effect('fails invalid chunk metadata as SearchIndexStoreError without dropping the row', () =>
    Effect.gen(function* () {
      let reads = 0

      const accessor = {
        get secret() {
          reads += 1

          return 's3cret'
        }
      }

      const error = yield* toKnowledgeChunk({ ...chunk, metadata: accessor }).pipe(Effect.flip)

      expect(error._tag).toBe('SearchIndexStoreError')
      expect(error.message).toContain('Invalid knowledge metadata')
      expect(error.message).not.toContain('s3cret')
      expect(reads).toBe(0)
    })
  )
})
