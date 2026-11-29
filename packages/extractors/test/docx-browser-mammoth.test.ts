import { createRequire } from 'node:module'
import { describe, expect, it } from '@effect/vitest'
import { Effect, Exit, Layer } from 'effect'
import { makeFileExtractorLayer } from '../src/node/index.ts'
import type { MammothModule } from '../src/node/index.ts'
import { docxMediaType, extractWith, makeDocx } from './fixtures.ts'

// Hosts whose bundler resolves packages' browser files (Cloudflare Workers under Vite) get
// mammoth's browser unzip, which reads only `arrayBuffer`; its standalone browser build is that.
// The extractor runs end to end on it through `loadMammoth`.
const browserMammoth: MammothModule = createRequire(import.meta.url)('mammoth/mammoth.browser.js')

describe('DOCX with mammoth browser build', () => {
  it.effect('extracts docx text', () =>
    Effect.gen(function* () {
      const extracted = yield* extractWith(
        { filename: 'brief.docx', mediaType: docxMediaType, bytes: makeDocx('Hello DOCX') },
        { isolation: 'none', loadMammoth: () => Promise.resolve(browserMammoth) }
      )

      expect(extracted.content).toBe('Hello DOCX')
    })
  )

  it.effect('refuses loadMammoth outside isolation: none, when the layer is built', () =>
    Effect.gen(function* () {
      const exit = yield* Effect.exit(
        Layer.build(
          makeFileExtractorLayer({
            isolation: 'worker',
            loadMammoth: () => Promise.resolve(browserMammoth)
          })
        ).pipe(Effect.scoped)
      )

      expect(Exit.isFailure(exit)).toBe(true)
    })
  )
})
