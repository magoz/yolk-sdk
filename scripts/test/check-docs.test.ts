import { describe, expect, it } from '@effect/vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Effect, Layer } from 'effect'
import {
  decideDocsCheck,
  DocReference,
  docsCheckSucceeded,
  extractDocReferences,
  isDoc,
  missingReferences,
  pathSuffixesOf,
  renderDocsCheckOutcome,
  RepositoryDocs,
  RepositoryDocsAt,
  runDocsCheck,
  wideMarkdownLines,
  withoutComments,
  type PathAnchor,
  type RepositoryIndex,
  type RepositorySnapshot
} from '../check-docs.ts'

const topLevel = new Set(['packages', 'patterns', 'docs', 'scripts', 'tools', '.agents'])

const extract = (text: string) => extractDocReferences(text, topLevel)

describe('extractDocReferences', () => {
  it('reads paths, anchored at the root when they start with a top-level directory', () => {
    expect(
      extract('See `packages/agent/src/chat/chat-core.ts`, `docs/adr/` and `x/y.md`.')
    ).toEqual([
      DocReference.Path({
        token: 'packages/agent/src/chat/chat-core.ts',
        path: 'packages/agent/src/chat/chat-core.ts',
        anchor: 'root',
        line: 1
      }),
      DocReference.Path({ token: 'docs/adr/', path: 'docs/adr', anchor: 'root', line: 1 }),
      DocReference.Path({ token: 'x/y.md', path: 'x/y.md', anchor: 'loose', line: 1 })
    ])
  })

  it('anchors `./` files to the doc and leaves extensionless subpath exports alone', () => {
    expect(extract('`./src/index.ts` `./react` `./cloudflare/client`')).toEqual([
      DocReference.Path({ token: './src/index.ts', path: 'src/index.ts', anchor: 'doc', line: 1 })
    ])
  })

  it('strips line numbers, anchors and trailing punctuation from paths', () => {
    expect(extract('`scripts/a.ts:42` `docs/adr/README.md#rules`')).toEqual([
      DocReference.Path({
        token: 'scripts/a.ts:42',
        path: 'scripts/a.ts',
        anchor: 'root',
        line: 1
      }),
      DocReference.Path({
        token: 'docs/adr/README.md#rules',
        path: 'docs/adr/README.md',
        anchor: 'root',
        line: 1
      })
    ])
  })

  it('ignores routes, packages, globs, templates and JSON-RPC methods', () => {
    expect(
      extract(
        '`/settings/ai` `@effect/sql-pg` `../o-o/docs/` `packages/*/src` `files/<id>/x.ts` `tools/call` `notifications/initialized`'
      )
    ).toEqual([])
  })

  it('reads camelCase and PascalCase identifiers, including calls and members', () => {
    expect(extract('`runConformance()` `AgentChat.reduceState(x)`')).toEqual([
      DocReference.Identifier({ token: 'runConformance()', name: 'runConformance', line: 1 }),
      DocReference.Identifier({ token: 'AgentChat.reduceState(x)', name: 'AgentChat', line: 1 }),
      DocReference.Identifier({ token: 'AgentChat.reduceState(x)', name: 'reduceState', line: 1 })
    ])
  })

  it('skips generic words, short names, fenced blocks and non-identifier code', () => {
    expect(extract('`connection()` `Effect` `isUp` `pnpm test:db` `true`')).toEqual([])
    expect(extract('```ts\nconst missingThing = `packages/nope.ts`\n```')).toEqual([])
  })

  it('reads local markdown links, not web links or in-page anchors', () => {
    expect(
      extract('[ADR](0012-typescript.md#decision) [web](https://x.dev) [top](#rules)')
    ).toEqual([
      DocReference.Link({
        token: '0012-typescript.md#decision',
        target: '0012-typescript.md',
        line: 1
      })
    ])
  })
})

const index = (overrides: Partial<RepositoryIndex> = {}): RepositoryIndex => {
  const paths = new Set([
    'packages',
    'packages/agent',
    'packages/agent/AGENTS.md',
    'packages/agent/src',
    'packages/agent/src/tools',
    'packages/agent/src/tools/plan.ts',
    'packages/mcp',
    'packages/mcp/src',
    'packages/mcp/src/index.ts',
    'scripts',
    'scripts/check-docs.ts',
    'tools',
    'tools/vendor',
    'tools/vendor/scripts',
    'tools/vendor/scripts/only-vendored.ts',
    'examples',
    'examples/next',
    'examples/next/lib',
    'examples/next/lib/dotenv.ts',
    'docs',
    'docs/adr',
    'docs/adr/0012-typescript.md'
  ])

  return {
    paths,
    pathSuffixes: pathSuffixesOf(paths),
    codeWords: new Set(['runConformance']),
    dependencyWords: new Set(['decodeUnknownEffect']),
    existsOnDisk: path => path === 'node_modules/next/dist/docs',
    isIgnored: path => path === 'packages/agent/dist/index.mjs',
    workspaceRoots: ['', 'packages/agent', 'packages/mcp', 'examples/next'],
    ...overrides
  }
}

const path = (value: string, anchor: PathAnchor) =>
  DocReference.Path({ token: value, path: value, anchor, line: 1 })

const missing = (doc: string, references: ReadonlyArray<DocReference>) =>
  missingReferences(doc, references, index()).map(reference => reference.token)

describe('missingReferences', () => {
  it('resolves ignored files, code and dependency words, and links', () => {
    const references = extract(
      '`packages/agent/dist/index.mjs` `runConformance` `decodeUnknownEffect` [adr](../../docs/adr/0012-typescript.md)'
    )

    expect(missingReferences('packages/agent/AGENTS.md', references, index())).toEqual([])
  })

  it('reports what names nothing', () => {
    const references = extract('`tools/gone.ts` `renamedHelper` [adr](0099-missing.md)')

    expect(
      missingReferences('docs/adr/README.md', references, index()).map(missing => missing.token)
    ).toEqual(['tools/gone.ts', 'renamedHelper', '0099-missing.md'])
  })

  // Ported from o-o's `cli/docs-check/resolve.test.ts`.
  it('resolves loose paths from the root, beside the doc, as a tail, or as a module', () => {
    expect(
      missing('packages/agent/AGENTS.md', [
        path('scripts/check-docs.ts', 'root'),
        path('tools/plan.ts', 'loose'),
        path('src/tools/plan.ts', 'loose'),
        path('plan.ts', 'loose'),
        path('node_modules/next/dist/docs', 'root')
      ])
    ).toEqual([])
  })

  it('never resolves a root-anchored path as the tail of a nested one', () => {
    expect(missing('AGENTS.md', [path('scripts/only-vendored.ts', 'root')])).toEqual([
      'scripts/only-vendored.ts'
    ])
  })

  it("resolves a root-anchored path beside the doc or in its own workspace (and its src/), not another's", () => {
    expect(missing('packages/agent/AGENTS.md', [path('tools/plan.ts', 'root')])).toEqual([])
    expect(missing('packages/mcp/AGENTS.md', [path('tools/plan.ts', 'root')])).toEqual([
      'tools/plan.ts'
    ])
  })

  it('resolves a `./` path beside the doc or from the root, never as a tail', () => {
    expect(
      missing('examples/next/AGENTS.md', [
        path('lib/dotenv', 'doc'),
        path('scripts/check-docs.ts', 'doc'),
        path('dotenv.ts', 'doc'),
        path('index.ts', 'doc'),
        path('only-vendored.ts', 'doc')
      ])
    ).toEqual(['dotenv.ts', 'index.ts', 'only-vendored.ts'])
  })
})

describe('wideMarkdownLines', () => {
  it('reports prose past 100 columns that could wrap, not tables, links, spans or fences', () => {
    const prose = 'word '.repeat(25).trim()
    const link = `[a long link text with spaces](https://example.com/${'a'.repeat(100)})`

    const text = [
      prose,
      `| ${prose} |`,
      `# ${prose}`,
      link,
      `\`${'a b '.repeat(30)}\``,
      '```',
      prose,
      '```'
    ].join('\n')

    expect(wideMarkdownLines('README.md', text)).toEqual([
      { doc: 'README.md', line: 1, width: prose.length }
    ])
  })
})

describe('isDoc', () => {
  it('reads agent docs, READMEs, patterns, ADRs and skills, not changelogs or vendored docs', () => {
    expect(isDoc('AGENTS.md')).toBe(true)
    expect(isDoc('packages/agent/README.md')).toBe(true)
    expect(isDoc('examples/next/patterns/E2E_TESTING.md')).toBe(true)
    expect(isDoc('docs/adr/0012-typescript.md')).toBe(true)
    expect(isDoc('.agents/skills/tidy/SKILL.md')).toBe(true)
    expect(isDoc('packages/agent/CHANGELOG.md')).toBe(false)
    expect(isDoc('tools/oxlint/anti-slop/README.md')).toBe(false)
    expect(isDoc('.changeset/brave-cats.md')).toBe(false)
  })

  it('takes identifiers from code only, never from comments', () => {
    expect(withoutComments('// staleName\n/* oldName */\nconst liveName = 1')).not.toContain(
      'staleName'
    )
  })
})

const snapshot = (text: string): RepositorySnapshot => ({
  docs: [{ path: 'docs/adr/README.md', text }],
  topLevelEntries: topLevel,
  index: index()
})

describe('decideDocsCheck', () => {
  it('passes allowed references and fails allowances that no longer match', () => {
    const allowance = { doc: 'docs/adr/README.md', token: 'renamedHelper', reason: 'history' }

    expect(docsCheckSucceeded(decideDocsCheck(snapshot('`renamedHelper`'), [allowance]))).toBe(true)

    const stale = decideDocsCheck(snapshot('`runConformance`'), [allowance])

    expect(stale.staleAllowances).toEqual([allowance])
    expect(renderDocsCheckOutcome(stale)).toContain('no longer missing')
  })

  it('skips the review findings ledger, whose rows are history', () => {
    const outcome = decideDocsCheck(
      {
        ...snapshot('`renamedHelper`'),
        docs: [{ path: 'docs/review-findings.md', text: '`renamedHelper`' }]
      },
      []
    )

    expect(outcome.missing).toEqual([])
  })

  it('skips superseded ADRs', () => {
    const outcome = decideDocsCheck(snapshot('Status: superseded by 0013.\n\n`renamedHelper`'), [])

    expect(outcome.missing).toEqual([])
  })

  it("checks a SKILL.md body's width, which Oxfmt leaves unwrapped, but not its front matter", () => {
    const wide = `${'word '.repeat(24)}overflowing`

    const outcome = decideDocsCheck(
      {
        ...snapshot(''),
        docs: [
          {
            path: '.agents/skills/tidy/SKILL.md',
            text: `---\ndescription: ${wide}\n---\n\n${wide}\n`
          }
        ]
      },
      []
    )

    expect(outcome.wideLines.map(line => [line.doc, line.line])).toEqual([
      ['.agents/skills/tidy/SKILL.md', 5]
    ])
  })

  it.effect('reads its snapshot from the RepositoryDocs service', () =>
    runDocsCheck.pipe(
      Effect.provide(
        Layer.succeed(
          RepositoryDocs,
          RepositoryDocs.of({ snapshot: Effect.succeed(snapshot('`staleThing`')) })
        )
      ),
      Effect.map(outcome =>
        expect(outcome.missing.map(missing => missing.token)).toEqual(['staleThing'])
      )
    )
  )
})

describe('RepositoryDocsAt', () => {
  it.effect('fails a tree with no docs instead of passing on nothing', () =>
    Effect.gen(function* () {
      const directory = mkdtempSync(join(tmpdir(), 'yolk-docs-refs-empty-'))

      writeFileSync(join(directory, 'package.json'), '{}')
      execFileSync('git', ['init', '--quiet'], { cwd: directory })

      const error = yield* Effect.flip(
        runDocsCheck.pipe(Effect.provide(RepositoryDocsAt(directory)))
      ).pipe(
        Effect.ensuring(Effect.sync(() => rmSync(directory, { recursive: true, force: true })))
      )

      expect(error.message).toContain('no docs under')
    })
  )
})
