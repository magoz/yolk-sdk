import { createRequire } from 'node:module'
import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { docxRawText, type DocxTextReader } from '../src/node/docx-text.ts'
import { makeDocx } from './fixtures.ts'

// Hosts whose bundler resolves packages' browser files (Cloudflare Workers under Vite) get
// mammoth's browser unzip, which reads only `arrayBuffer`; its standalone browser build is that.
// The extractor reads DOCX text through `docxRawText`, so it runs here on the browser build.
const browserMammoth: DocxTextReader = createRequire(import.meta.url)('mammoth/mammoth.browser.js')

describe('DOCX with mammoth browser build', () => {
  it.effect('extracts docx text from the inputs the extractor passes', () =>
    Effect.gen(function* () {
      const extracted = yield* Effect.promise(() =>
        docxRawText(browserMammoth, makeDocx('Hello DOCX'))
      )

      expect(extracted.value.trim()).toBe('Hello DOCX')
    })
  )
})
