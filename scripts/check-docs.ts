/**
 * Docs check (`pnpm docs:refs`, part of `pnpm check`): ported from o-o's `pnpm docs:check`
 * (`cli/docs-check/` there); Yolk's own `pnpm docs:check` is the docs site's type check. Decision
 * and the port's differences: `docs/adr/0019-docs-references-and-prose-wrap.md`.
 *
 * Every `AGENTS.md`, `README.md` and `CONTEXT.md`, and every Markdown file under `patterns/`,
 * `docs/` and `.agents/skills/`, in any workspace, may name only paths, relative links and code
 * identifiers that exist, and its prose fits 100 columns where wrapping would fix it:
 *
 * - Paths: inline code with a file extension, or starting with a top-level directory or
 *   `node_modules/` (an extensionless `./name` is a package subpath export, not checked). A
 *   `./`-prefixed path resolves beside the doc or from the root. One starting with a top-level
 *   directory resolves from the root, beside the doc, or in the doc's workspace and its `src/` (a
 *   package doc writes `tools/plan.ts` for `packages/agent/src/tools/plan.ts`). Neither matches as
 *   a tail; only any other path (`chat/chat-core.ts`, a bare file name) also resolves as the tail
 *   of a real path. Module specifiers resolve without their extension.
 * - Identifiers: a camelCase or PascalCase word of six or more letters in inline code resolves when
 *   it appears in the repository's code outside comments, or in a workspace dependency's type
 *   declarations.
 * - Links: a relative Markdown link resolves beside the doc.
 * - Width: a prose line past 100 columns fails when some break after its list or quote markers
 *   falls within the width (inline code counts as one word); tables, headings, HTML and fenced
 *   blocks are exempt. Oxfmt wraps Markdown prose itself (`proseWrap` in `.oxfmtrc.json`); this
 *   holds the line where it cannot, and in files it leaves alone, such as `SKILL.md` bodies
 *   (wrapped by hand; the YAML front matter is not checked).
 *
 * Fenced code blocks are examples, not references. `CHANGELOG.md` files, superseded ADRs and the
 * review findings ledger's references are history and are not checked; nor are vendored docs
 * (`tools/oxlint/anti-slop/`). The files are the ones git sees (tracked, or untracked and not
 * ignored), so build output is never evidence. A reviewed exception goes in `docsAllowances` with
 * its reason; an entry that stops matching fails.
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, readdir, realpath } from 'node:fs/promises'
import { dirname, join, posix, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { Console, Context, Data, Effect, Layer, Schema } from 'effect'

// ---------------------------------------------------------------------------------------------
// References
// ---------------------------------------------------------------------------------------------

/**
 * Where a path reference may resolve. `doc`: written `./…`, beside the doc or from the root.
 * `root`: starts with a top-level directory (or `node_modules`): from the root, beside the doc, or
 * in the doc's workspace and its `src/`. Neither matches as a tail. `loose`: any of those, or as
 * the tail of any real path (docs abbreviate, e.g. `chat/chat-core.ts`).
 */
export type PathAnchor = 'doc' | 'root' | 'loose'

/** A reference a doc makes to the code: a path or identifier in inline code, or a relative link. */
export type DocReference = Data.TaggedEnum<{
  Path: {
    readonly token: string
    readonly path: string
    readonly anchor: PathAnchor
    readonly line: number
  }
  Identifier: { readonly token: string; readonly name: string; readonly line: number }
  Link: { readonly token: string; readonly target: string; readonly line: number }
}>

export const DocReference = Data.taggedEnum<DocReference>()

const fileExtension = /\.(?:ts|tsx|js|mjs|cjs|md|mdx|json|jsonc|sql|css|yml|yaml|sh|toml)$/

// Templates, globs and placeholders name families of paths, not one path.
const placeholder = /[*{}<>$]/

const externalPrefixes = ['http://', 'https://', '/', '@', '~', '../']

// JSON-RPC method names (MCP's `tools/call`, `notifications/initialized`), not paths.
const jsonRpcMethod =
  /^(?:tools|resources|prompts|notifications|completion|logging|roots|sampling|elicitation|server)\/[a-z_/]+$/i

// One camelCase or PascalCase word with an inner capital: `runConformance`, `AgentChatState`.
// Lowercase or single-capital words (`connection`, `Effect`) are too generic to check.
const camelWord = /^(?:[a-z][a-z0-9]*|[A-Z][a-z0-9]+)[A-Z][A-Za-z0-9]*$/

const minimumIdentifierLength = 6

/** A CommonMark code span: a run of backticks closed by the next run of the same length. */
export const codeSpan = /(`+)(?!`)(.+?)(?<!`)\1(?!`)/g

/**
 * Blanks fenced code block lines, keeping line numbers. As in CommonMark, a fence closes only on a
 * line holding the same character, at least as many times, and nothing else.
 */
export const withoutFencedBlocks = (text: string): ReadonlyArray<string> => {
  let fence: string | undefined

  return text.split('\n').map(line => {
    if (fence === undefined) {
      // A backtick fence's info string cannot contain a backtick (an inline span is not a fence).
      fence = /^\s*(`{3,}(?!.*`)|~{3,})/.exec(line)?.[1]

      return fence === undefined ? line : ''
    }

    const closing = /^\s*(`{3,}|~{3,})\s*$/.exec(line)?.[1]

    if (closing !== undefined && closing[0] === fence[0] && closing.length >= fence.length) {
      fence = undefined
    }

    return ''
  })
}

type PathCandidate = { readonly path: string; readonly anchor: PathAnchor }

/** The repository path a token names and its anchor, or undefined when it is not a path. */
const pathOf = (token: string, topLevelEntries: ReadonlySet<string>): PathCandidate | undefined => {
  if (/\s/.test(token)) return undefined

  if (externalPrefixes.some(prefix => token.startsWith(prefix))) return undefined

  const path = token
    .replace(/^\.\//, '')
    .replace(/[:#].*$/, '')
    .replace(/[,.;]+$/, '')
    .replace(/\/+$/, '')

  if (path.length === 0 || placeholder.test(path) || jsonRpcMethod.test(path)) return undefined

  // `./react`, `./cloudflare/client`: in this repo an extensionless `./` token is a package's
  // subpath export, not a file.
  if (token.startsWith('./')) return fileExtension.test(path) ? { path, anchor: 'doc' } : undefined

  // A bare file name (`chat-core.ts`) is a path by its extension alone; fragments such as
  // `.test.ts` name file families, not files.
  if (!path.includes('/')) {
    return /^[\w[]/.test(path) && fileExtension.test(path) ? { path, anchor: 'loose' } : undefined
  }

  const first = path.split('/')[0] ?? ''

  if (first === 'node_modules' || topLevelEntries.has(first)) return { path, anchor: 'root' }

  return fileExtension.test(path) ? { path, anchor: 'loose' } : undefined
}

/** Identifier words of a token: `name`, `name()`, `Owner.member` or `Owner.member(args)`. */
const identifiersOf = (token: string) => {
  const call = token.replace(/\(.*\)$/, '')

  if (!/^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/.test(call)) return []

  return call
    .split('.')
    .filter(part => part.length >= minimumIdentifierLength && camelWord.test(part))
}

/** Every checkable reference in a Markdown document. */
export const extractDocReferences = (
  text: string,
  topLevelEntries: ReadonlySet<string>
): ReadonlyArray<DocReference> =>
  withoutFencedBlocks(text).flatMap((line, index) => {
    const lineNumber = index + 1

    const inlineCode = [...line.matchAll(codeSpan)].flatMap(
      (match): ReadonlyArray<DocReference> => {
        const token = (match[2] ?? '').trim()
        const candidate = pathOf(token, topLevelEntries)

        if (candidate !== undefined) {
          return [DocReference.Path({ token, ...candidate, line: lineNumber })]
        }

        return identifiersOf(token).map(name =>
          DocReference.Identifier({ token, name, line: lineNumber })
        )
      }
    )

    // Links outside inline code: `[text](target)`, local targets only.
    const links = [...line.replace(codeSpan, '').matchAll(/\]\(([^)\s]+)\)/g)].flatMap(
      (match): ReadonlyArray<DocReference> => {
        const token = match[1] ?? ''

        if (/^(?:[a-z]+:|#)/.test(token)) return []

        const target = token.replace(/#.*$/, '')

        return target.length === 0 ? [] : [DocReference.Link({ token, target, line: lineNumber })]
      }
    )

    return [...inlineCode, ...links]
  })

// ---------------------------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------------------------

/**
 * What references resolve against: every repository file and directory path (`/`-separated,
 * relative to the root) and their tails, the identifier words of the repository's code, those of
 * the workspaces' dependencies' type declarations, and `existsOnDisk` for `node_modules/...`.
 */
export type RepositoryIndex = {
  readonly paths: ReadonlySet<string>
  readonly pathSuffixes: ReadonlySet<string>
  readonly codeWords: ReadonlySet<string>
  readonly dependencyWords: ReadonlySet<string>
  readonly existsOnDisk: (path: string) => boolean
  /** Whether git ignores `path`: a generated or local file (`.env.local`, `dist/…`) a doc names. */
  readonly isIgnored: (path: string) => boolean
  /** The workspaces' directories (`''` for the root), for paths a workspace's doc abbreviates. */
  readonly workspaceRoots: ReadonlyArray<string>
}

export type MissingReference = {
  readonly doc: string
  readonly line: number
  readonly token: string
  readonly kind: DocReference['_tag']
}

/** Every `/`-joined tail of each path: `a/b/c.ts` gives `c.ts`, `b/c.ts` and `a/b/c.ts`. */
export const pathSuffixesOf = (paths: Iterable<string>): ReadonlySet<string> => {
  const suffixes = new Set<string>()

  for (const path of paths) {
    const segments = path.split('/')

    for (let start = 0; start < segments.length; start += 1) {
      suffixes.add(segments.slice(start).join('/'))
    }
  }

  return suffixes
}

// Module specifiers name files without their extension (`./lib/dotenv`).
const moduleForms = (path: string) => [path, `${path}.ts`, `${path}.tsx`, `${path}/index.ts`]

/** The workspace a doc belongs to: the longest workspace root its path starts with. */
const workspaceOf = (doc: string, index: RepositoryIndex) =>
  index.workspaceRoots
    .filter(root => root === '' || doc.startsWith(`${root}/`))
    .reduce((longest, root) => (root.length > longest.length ? root : longest), '')

/**
 * Where a path may resolve, by its anchor. `doc`: beside the doc or from the root. `root`: from the
 * root, beside the doc, or from the doc's own workspace or its `src/` (a package doc writes
 * `tools/plan.ts` for `packages/agent/src/tools/plan.ts`). `loose`: any of those, or as the tail
 * of any real path. Only `loose` paths match as tails, so a stale `./index.ts` or `scripts/x.ts`
 * never passes because some other package has one.
 */
const pathResolves = (doc: string, path: string, anchor: PathAnchor, index: RepositoryIndex) => {
  if (path.startsWith('node_modules/') && index.existsOnDisk(path)) return true

  if (index.isIgnored(path)) return true

  const workspace = workspaceOf(doc, index)

  const beside = (form: string) =>
    index.paths.has(posix.normalize(posix.join(posix.dirname(doc), form)))

  const inWorkspace = (form: string) =>
    workspace !== '' &&
    (index.paths.has(posix.join(workspace, form)) ||
      index.paths.has(posix.join(workspace, 'src', form)))

  const formResolves = (form: string): boolean => {
    switch (anchor) {
      case 'doc':
        return beside(form) || index.paths.has(form)
      case 'root':
        return index.paths.has(form) || beside(form) || inWorkspace(form)
      case 'loose':
        return (
          beside(form) || index.paths.has(form) || inWorkspace(form) || index.pathSuffixes.has(form)
        )
    }
  }

  return moduleForms(path).some(formResolves)
}

const linkResolves = (doc: string, target: string, index: RepositoryIndex) =>
  index.paths.has(
    posix.normalize(posix.join(posix.dirname(doc), decodeURI(target))).replace(/\/+$/, '')
  )

const resolves = (doc: string, reference: DocReference, index: RepositoryIndex) =>
  DocReference.$match(reference, {
    Path: ({ path, anchor }) => pathResolves(doc, path, anchor, index),
    Identifier: ({ name }) => index.codeWords.has(name) || index.dependencyWords.has(name),
    Link: ({ target }) => linkResolves(doc, target, index)
  })

/** The references of one doc that name nothing in the repository or its dependencies. */
export const missingReferences = (
  doc: string,
  references: ReadonlyArray<DocReference>,
  index: RepositoryIndex
): ReadonlyArray<MissingReference> =>
  references.flatMap(reference =>
    resolves(doc, reference, index)
      ? []
      : [
          {
            doc,
            line: reference.line,
            token: DocReference.$match(reference, {
              Path: ({ token }) => token,
              Identifier: ({ name }) => name,
              Link: ({ token }) => token
            }),
            kind: reference._tag
          }
        ]
  )

// ---------------------------------------------------------------------------------------------
// Markdown width
// ---------------------------------------------------------------------------------------------

/** Markdown prose width: the same 100 columns as code (`.oxfmtrc.json` `printWidth`). */
export const maxMarkdownWidth = 100

export type WideLine = { readonly doc: string; readonly line: number; readonly width: number }

// A Markdown link, `[text](target)`.
const markdownLink = /\[[^\]]*\]\([^)]*\)/g

// List, ordered-list and blockquote markers before a line's prose.
const leadingMarkers = /^\s*(?:(?:[-*+]|\d+[.)])\s+|>\s*)*/

/** Lines Markdown cannot wrap: a table row, ATX heading or HTML line stays on one line. */
const unwrappable = (line: string) => /^\s*(?:\||#{1,6}(?:\s|$)|<[A-Za-z!/])/.test(line)

/**
 * Whether the line can be wrapped, by the rule `local/max-comment-width` applies to comments: some
 * break after the markers falls within the width. An inline code span and a link are one word each
 * (Oxfmt's `proseWrap` never breaks them), so a line whose only breaks are past the width or inside
 * one (a lone long URL, path or command) is left alone.
 */
const canWrap = (line: string) => {
  const start = leadingMarkers.exec(line)?.[0].length ?? 0

  const prose = line
    .replace(codeSpan, span => span.replaceAll(/\s/g, '_'))
    .replace(markdownLink, link => link.replaceAll(/\s/g, '_'))

  return /\s/.test(prose.slice(start + 1, maxMarkdownWidth + 1))
}

// A block a tool writes and rewrites (`<!-- BEGIN:nextjs-agent-rules -->`): wrapping it by hand
// would be undone on the next run.
const generatedStart = /^<!-- BEGIN:[\w-]+ -->$/

const generatedEnd = /^<!-- END:[\w-]+ -->$/

/** Blanks a leading YAML front matter block, keeping line numbers. */
const withoutFrontMatter = (lines: ReadonlyArray<string>) => {
  const end = lines[0] === '---' ? lines.indexOf('---', 1) : -1

  return lines.map((line, index) => (index <= end ? '' : line))
}

/** Prose lines past the width that can be wrapped. */
export const wideMarkdownLines = (doc: string, text: string): ReadonlyArray<WideLine> => {
  const lines = withoutFencedBlocks(
    withoutFrontMatter(text.replaceAll('\r\n', '\n').split('\n')).join('\n')
  )

  const wide: Array<WideLine> = []
  let inGenerated = false

  for (const [index, line] of lines.entries()) {
    if (generatedStart.test(line) || generatedEnd.test(line)) {
      inGenerated = generatedStart.test(line)

      continue
    }

    if (inGenerated || line.length <= maxMarkdownWidth || unwrappable(line) || !canWrap(line)) {
      continue
    }

    wide.push({ doc, line: index + 1, width: line.length })
  }

  return wide
}

// ---------------------------------------------------------------------------------------------
// Check
// ---------------------------------------------------------------------------------------------

/** A reviewed doc reference that intentionally names something absent, with its reason. */
export type DocsAllowance = {
  readonly doc: string
  readonly token: string
  readonly reason: string
}

/**
 * Reviewed exceptions. Each needs a reason; an entry that stops matching a missing reference
 * fails the check, so the list only shrinks.
 */
const allowed = {
  tidy: 'The skill lists the old Next pattern paths to grep for: stale on purpose.',
  otherRepo: 'Names a file in another repository (o-o, opencode) as the decision found it.',
  sheetjsBuild: "SheetJS's own build file inside the installed `xlsx` package.",
  convention: 'The file or name the pattern tells an app to add; a convention, not code here.',
  example: "The guide's example name for a new spec.",
  hostConfig: "A host's MCP config file the app reads when present; never committed.",
  history: 'Names what an earlier change removed, to say it is gone.',
  emulatedFile: "A file path inside an emulated provider's account, not this repository.",
  banned: 'Names the package the guide says not to create.',
  migration: "The old name in the README's migration table.",
  adrHistory: 'The ADR names the type as it was when decided.',
  concept: 'A design term (the in-process driver), not an identifier.',
  pnpmSetting: 'A pnpm 11 setting, not code.',
  fileFormat: 'A record or part name of the Office file formats.',
  rejected: 'A name the decision considered and rejected.',
  external: "Another SDK's or proposal's type, compared in the decision.",
  cpa: 'A name in the CLIProxyAPI plugin the pool follows (`.repos/cpa-expiring-first`).',
  playwright: "A Playwright API (`@playwright/test` re-exports the `playwright` package's types).",
  placeholder: "A placeholder for the host's own value in a usage example.",
  ecmascript: 'An ECMAScript abstract operation.',
  node: "Node's warning name.",
  providerApi: 'A provider API method the connector does not call.',
  workflow: 'A Workflow API or option the test world mirrors or leaves out.',
  effectDiagnostic: 'An Effect language-service diagnostic name.',
  removedApi: 'Names the `@effect/vitest` API v4 removed.',
  adrExample: 'An example of the rule the ADR describes, not a path in this repository.',
  exampleCommand: "A command name in the guide's example suite, not this repository's code."
}

export const docsAllowances: ReadonlyArray<DocsAllowance> = [
  {
    doc: 'docs/adr/0013-typed-tool-results.md',
    token: 'callRemoteMcpServerTool',
    reason: allowed.adrHistory
  },
  {
    doc: 'docs/adr/0013-typed-tool-results.md',
    token: 'callLocalMcpServerTool',
    reason: allowed.adrHistory
  },
  {
    doc: 'docs/adr/0013-typed-tool-results.md',
    token: 'compileOutputValidator',
    reason: allowed.adrHistory
  },
  {
    doc: 'docs/adr/0013-typed-tool-results.md',
    token: 'assertStructuredOutput',
    reason: allowed.adrHistory
  },
  {
    doc: 'docs/adr/0013-typed-tool-results.md',
    token: 'CallMcpServerToolInput',
    reason: allowed.adrHistory
  },
  {
    doc: 'docs/adr/0013-typed-tool-results.md',
    token: 'resumeRemoteMcpServerToolCall',
    reason: allowed.adrHistory
  },
  {
    doc: 'docs/adr/0013-typed-tool-results.md',
    token: 'callMcpServerTool',
    reason: allowed.adrHistory
  },
  {
    doc: 'docs/adr/0021-streamed-mcp-result-files.md',
    token: 'callRemoteMcpServerTool',
    reason: allowed.adrHistory
  },
  {
    doc: 'docs/adr/0021-streamed-mcp-result-files.md',
    token: 'callRemoteMcpServerToolResumable',
    reason: allowed.adrHistory
  },
  {
    doc: 'docs/adr/0021-streamed-mcp-result-files.md',
    token: 'resumeRemoteMcpServerToolCall',
    reason: allowed.adrHistory
  },
  {
    doc: 'docs/adr/0021-streamed-mcp-result-files.md',
    token: 'makeEffectFetch',
    reason: allowed.adrHistory
  },
  { doc: 'docs/adr/0029-effect-mcp.md', token: 'makeMcpToolServer', reason: allowed.adrHistory },
  { doc: 'docs/adr/0029-effect-mcp.md', token: 'configureClient', reason: allowed.adrHistory },
  { doc: 'packages/mcp/README.md', token: 'listRemoteMcpServerTools', reason: allowed.migration },
  { doc: 'packages/mcp/README.md', token: 'listMcpTools', reason: allowed.migration },
  { doc: 'packages/mcp/README.md', token: 'callRemoteMcpServerTool', reason: allowed.migration },
  {
    doc: 'packages/mcp/README.md',
    token: 'callRemoteMcpServerToolResumable',
    reason: allowed.migration
  },
  {
    doc: 'packages/mcp/README.md',
    token: 'resumeRemoteMcpServerToolCall',
    reason: allowed.migration
  },
  { doc: 'packages/mcp/README.md', token: 'configureClient', reason: allowed.migration },
  { doc: 'packages/mcp/README.md', token: 'listLocalMcpServerTools', reason: allowed.migration },
  { doc: 'packages/mcp/README.md', token: 'ToolsCallParams', reason: allowed.migration },
  { doc: 'packages/mcp/README.md', token: 'ToolsListResult', reason: allowed.migration },
  { doc: 'packages/mcp/README.md', token: 'encodeJsonRpcMessage', reason: allowed.migration },
  { doc: 'packages/mcp/README.md', token: 'makeMcpToolServer', reason: allowed.migration },
  { doc: 'packages/mcp/README.md', token: 'runStdioMcpServer', reason: allowed.migration },
  { doc: 'packages/mcp/README.md', token: 'handleLine', reason: allowed.migration },
  { doc: 'docs/adr/0027-step-turn-round.md', token: 'maxTurns', reason: allowed.history },
  {
    doc: 'docs/adr/0028-saved-names-follow-code.md',
    token: 'maxTurns',
    reason: allowed.history
  },
  {
    doc: 'docs/adr/0028-saved-names-follow-code.md',
    token: 'MaxTurnsExceeded',
    reason: allowed.history
  },
  {
    doc: 'docs/adr/0019-docs-references-and-prose-wrap.md',
    token: 'tools/plan.ts',
    reason: allowed.adrExample
  },
  {
    doc: 'docs/adr/0019-docs-references-and-prose-wrap.md',
    token: './index.ts',
    reason: allowed.adrExample
  },
  {
    doc: '.agents/skills/tidy/SKILL.md',
    token: 'patterns/DATA_ACCESS_PATTERNS',
    reason: allowed.tidy
  },
  {
    doc: '.agents/skills/tidy/SKILL.md',
    token: 'patterns/EFFECT_API_ROUTES',
    reason: allowed.tidy
  },
  { doc: '.agents/skills/tidy/SKILL.md', token: 'patterns/EFFECT_PAGES', reason: allowed.tidy },
  {
    doc: '.agents/skills/tidy/SKILL.md',
    token: 'patterns/EFFECT_SERVER_ACTIONS',
    reason: allowed.tidy
  },
  { doc: '.agents/skills/tidy/SKILL.md', token: 'patterns/NUQS_URL_STATE', reason: allowed.tidy },
  {
    doc: '.agents/skills/tidy/SKILL.md',
    token: 'patterns/USABILITY_BEST_PRACTICES',
    reason: allowed.tidy
  },
  { doc: 'cloudflare/agent/README.md', token: 'ApiLive', reason: allowed.history },
  { doc: 'docs/adr/0002-code-mode.md', token: 'ai-chat/AGENTS.md', reason: allowed.otherRepo },
  { doc: 'docs/adr/0004-extractors-package.md', token: 'BrtHLink', reason: allowed.fileFormat },
  {
    doc: 'docs/adr/0004-extractors-package.md',
    token: 'blockExoticSubdeps',
    reason: allowed.pnpmSetting
  },
  { doc: 'docs/adr/0004-extractors-package.md', token: 'customXml', reason: allowed.fileFormat },
  {
    doc: 'docs/adr/0004-extractors-package.md',
    token: 'minimumReleaseAge',
    reason: allowed.pnpmSetting
  },
  { doc: 'docs/adr/0004-extractors-package.md', token: 'xlsx.mjs', reason: allowed.sheetjsBuild },
  {
    doc: 'docs/adr/0007-tool-exposure-and-catalog.md',
    token: 'McpConnector',
    reason: allowed.external
  },
  { doc: 'docs/adr/0009-file-claim-check.md', token: 'FileContentBlock', reason: allowed.external },
  { doc: 'docs/adr/0009-file-claim-check.md', token: 'FileValue', reason: allowed.external },
  { doc: 'docs/adr/0009-file-claim-check.md', token: 'fileHandle', reason: allowed.rejected },
  { doc: 'docs/adr/0009-file-claim-check.md', token: 'fileRef', reason: allowed.rejected },
  { doc: 'docs/adr/0010-agent-status.md', token: 'AgentRunStatus', reason: allowed.adrHistory },
  {
    doc: 'docs/adr/0011-subscription-pools.md',
    token: 'ParseClaudeRateLimitReset',
    reason: allowed.cpa
  },
  { doc: 'docs/adr/0011-subscription-pools.md', token: 'PoolStore', reason: allowed.adrHistory },
  { doc: 'docs/adr/0011-subscription-pools.md', token: 'QuotaCooldownFloor', reason: allowed.cpa },
  {
    doc: 'docs/adr/0013-typed-tool-results.md',
    token: 'packages/core/src/codemode/tool.ts',
    reason: allowed.otherRepo
  },
  {
    doc: 'docs/adr/0013-typed-tool-results.md',
    token: 'packages/core/src/tool/runtime.ts',
    reason: allowed.otherRepo
  },
  { doc: 'docs/adr/0013-typed-tool-results.md', token: 'tool/mcp.ts', reason: allowed.otherRepo },
  { doc: 'examples/next/README.md', token: 'xlsx.mjs', reason: allowed.sheetjsBuild },
  { doc: 'examples/next/app/AGENTS.md', token: 'search-params.ts', reason: allowed.convention },
  {
    doc: 'examples/next/lib/agents/mcp/AGENTS.md',
    token: '.opencode/mcp.json',
    reason: allowed.hostConfig
  },
  {
    doc: 'examples/next/lib/agents/mcp/AGENTS.md',
    token: '.yolk/mcp.json',
    reason: allowed.hostConfig
  },
  {
    doc: 'examples/next/patterns/DATA_ACCESS_PATTERNS.md',
    token: 'search-params.ts',
    reason: allowed.convention
  },
  {
    doc: 'examples/next/patterns/E2E_TESTING.md',
    token: 'examples/next/e2e/ui/my-feature.spec.ts',
    reason: allowed.example
  },
  {
    doc: 'examples/next/patterns/E2E_TESTING.md',
    token: 'getByTestId',
    reason: allowed.playwright
  },
  {
    doc: 'examples/next/patterns/NUQS_URL_STATE.md',
    token: 'loadSearchParams',
    reason: allowed.convention
  },
  {
    doc: 'examples/next/patterns/NUQS_URL_STATE.md',
    token: 'search-params.ts',
    reason: allowed.convention
  },
  {
    doc: 'packages/agent/AGENTS.md',
    token: 'packages/console/app/src/routes/zen/go/v1/usage.ts',
    reason: allowed.otherRepo
  },
  { doc: 'packages/agent/README.md', token: 'hostBroker', reason: allowed.placeholder },
  { doc: 'packages/codemode/AGENTS.md', token: 'ToNumber', reason: allowed.ecmascript },
  { doc: 'packages/codemode/README.md', token: 'ExperimentalWarning', reason: allowed.node },
  { doc: 'packages/codemode/README.md', token: 'HostContext', reason: allowed.placeholder },
  { doc: 'packages/codemode/README.md', token: 'hostContext', reason: allowed.placeholder },
  { doc: 'packages/codemode/README.md', token: 'hostModules', reason: allowed.placeholder },
  { doc: 'packages/conformance/README.md', token: 'hostFixtures', reason: allowed.placeholder },
  { doc: 'packages/connectors/AGENTS.md', token: 'redeemSharingLink', reason: allowed.providerApi },
  {
    doc: 'packages/connectors/README.md',
    token: 'HostConnectorLayer',
    reason: allowed.placeholder
  },
  { doc: 'packages/connectors/README.md', token: 'getUpdates', reason: allowed.providerApi },
  {
    doc: 'packages/emulators/AGENTS.md',
    token: 'src/stateful-fixture.ts',
    reason: allowed.history
  },
  {
    doc: 'packages/emulators/README.md',
    token: 'docs/synthetic-notes.txt',
    reason: allowed.emulatedFile
  },
  { doc: 'packages/extractors/AGENTS.md', token: 'BrtHLink', reason: allowed.fileFormat },
  { doc: 'packages/extractors/AGENTS.md', token: 'customXml', reason: allowed.fileFormat },
  {
    doc: 'packages/extractors/README.md',
    token: 'blockExoticSubdeps',
    reason: allowed.pnpmSetting
  },
  { doc: 'packages/extractors/README.md', token: 'customXml', reason: allowed.fileFormat },
  { doc: 'packages/extractors/README.md', token: 'minimumReleaseAge', reason: allowed.pnpmSetting },
  { doc: 'packages/harness/AGENTS.md', token: 'InProcess', reason: allowed.concept },
  { doc: 'packages/harness/README.md', token: 'DriverShape', reason: allowed.migration },
  { doc: 'packages/harness/README.md', token: 'InboxShape', reason: allowed.migration },
  { doc: 'packages/harness/README.md', token: 'RunStoreShape', reason: allowed.migration },
  { doc: 'packages/pool/README.md', token: 'claudePersonal', reason: allowed.placeholder },
  { doc: 'packages/pool/README.md', token: 'claudeWork', reason: allowed.placeholder },
  { doc: 'packages/pool/README.md', token: 'workToken', reason: allowed.placeholder },
  {
    doc: 'packages/vercel-workflows/AGENTS.md',
    token: 'mayRunBeforeItsStart',
    reason: allowed.workflow
  },
  { doc: 'packages/vercel-workflows/README.md', token: 'defineHook', reason: allowed.workflow },
  { doc: 'packages/vercel-workflows/README.md', token: 'getConflict', reason: allowed.workflow },
  {
    doc: 'packages/vercel-workflows/README.md',
    token: 'makeTurnToolLedger',
    reason: allowed.placeholder
  },
  {
    doc: 'patterns/EFFECT_BEST_PRACTICES.md',
    token: 'multipleEffectProvide',
    reason: allowed.effectDiagnostic
  },
  { doc: 'patterns/EFFECT_TESTING.md', token: 'scopedLive', reason: allowed.removedApi },
  {
    doc: 'patterns/SIMULATION_PROPERTY_TESTING.md',
    token: 'packages/testing',
    reason: allowed.banned
  },
  { doc: 'docs/adr/0016-model-based-tests.md', token: 'packages/testing', reason: allowed.banned },
  {
    doc: 'packages/model-testing/README.md',
    token: 'src/lib/testing/everystate.ts',
    reason: allowed.otherRepo
  },
  { doc: 'packages/model-testing/README.md', token: 'ArmFault', reason: allowed.exampleCommand },
  { doc: 'scripts/AGENTS.md', token: 'cli/docs-check/findings.ts', reason: allowed.otherRepo }
]

export type RepositoryDoc = { readonly path: string; readonly text: string }

export type RepositorySnapshot = {
  readonly docs: ReadonlyArray<RepositoryDoc>
  readonly topLevelEntries: ReadonlySet<string>
  readonly index: RepositoryIndex
}

export type DocsCheckOutcome = {
  readonly docCount: number
  readonly referenceCount: number
  readonly missing: ReadonlyArray<MissingReference>
  /** Allowances that no longer match a missing reference: the list must shrink. */
  readonly staleAllowances: ReadonlyArray<DocsAllowance>
  readonly wideLines: ReadonlyArray<WideLine>
}

const allowanceMatches = (allowance: DocsAllowance, missing: MissingReference) =>
  allowance.doc === missing.doc && allowance.token === missing.token

/**
 * The review findings ledger's rows name the code each finding was about, as it was: history, which
 * `pnpm findings:check` validates instead (as o-o's `docs:check` skips its Findings rows).
 */
export const findingsLedgerPath = 'docs/review-findings.md'

/** A superseded ADR keeps its text as it was decided, so the names it gives are history. */
export const isSupersededRecord = (doc: RepositoryDoc) =>
  doc.path.startsWith('docs/adr/') && /^Status: superseded\b/mu.test(doc.text)

/** Pure decision over a snapshot: unresolved references minus reviewed allowances. */
export const decideDocsCheck = (
  snapshot: RepositorySnapshot,
  allowances: ReadonlyArray<DocsAllowance>
): DocsCheckOutcome => {
  const perDoc = snapshot.docs
    .filter(doc => !isSupersededRecord(doc) && doc.path !== findingsLedgerPath)
    .map(doc => {
      const references = extractDocReferences(doc.text, snapshot.topLevelEntries)

      return { references, missing: missingReferences(doc.path, references, snapshot.index) }
    })

  const unresolved = perDoc
    .flatMap(doc => doc.missing)
    .toSorted((left, right) =>
      left.doc === right.doc ? left.line - right.line : left.doc < right.doc ? -1 : 1
    )

  return {
    docCount: snapshot.docs.length,
    referenceCount: perDoc.reduce((total, doc) => total + doc.references.length, 0),
    // `SKILL.md` too: `.oxfmtrc.json` leaves skills unwrapped (Oxfmt's `proseWrap` would fold the
    // YAML front matter loaders read), so their bodies are wrapped by hand; `wideMarkdownLines`
    // skips the front matter.
    wideLines: snapshot.docs.flatMap(doc => wideMarkdownLines(doc.path, doc.text)),
    missing: unresolved.filter(
      missing => !allowances.some(allowance => allowanceMatches(allowance, missing))
    ),
    staleAllowances: allowances.filter(
      allowance => !unresolved.some(missing => allowanceMatches(allowance, missing))
    )
  }
}

export const docsCheckSucceeded = (outcome: DocsCheckOutcome) =>
  outcome.missing.length === 0 &&
  outcome.staleAllowances.length === 0 &&
  outcome.wideLines.length === 0

export const renderDocsCheckOutcome = (outcome: DocsCheckOutcome) => {
  if (docsCheckSucceeded(outcome)) {
    return (
      `docs:refs: ${outcome.referenceCount} references in ${outcome.docCount} docs resolve; ` +
      'prose fits the width.'
    )
  }

  const missing = outcome.missing.map(
    missing =>
      `  ${missing.doc}:${missing.line}  ${missing.kind.toLowerCase()} \`${missing.token}\``
  )

  const stale = outcome.staleAllowances.map(
    allowance => `  ${allowance.doc}  \`${allowance.token}\` (allowed, but no longer missing)`
  )

  return [
    'docs:refs: failed.',
    ...(missing.length === 0
      ? []
      : [
          '',
          'Docs name paths or identifiers that do not exist. Fix the doc, or add a reviewed entry',
          'with its reason to docsAllowances in scripts/check-docs.ts:',
          ...missing
        ]),
    ...(stale.length === 0 ? [] : ['', 'Stale allowances (remove them):', ...stale]),
    ...(outcome.wideLines.length === 0
      ? []
      : [
          '',
          `Prose lines past ${maxMarkdownWidth} characters: run \`pnpm format:fix\` (Oxfmt wraps`,
          "Markdown prose); lines it can't wrap (SKILL.md, ignored files) need wrapping by hand:",
          ...outcome.wideLines.map(wide => `  ${wide.doc}:${wide.line}  ${wide.width} characters`)
        ])
  ].join('\n')
}

// ---------------------------------------------------------------------------------------------
// Working tree
// ---------------------------------------------------------------------------------------------

export class DocsCheckReadError extends Data.TaggedError('DocsCheckReadError')<{
  readonly message: string
}> {}

/** The repository as the check sees it. */
export class RepositoryDocs extends Context.Service<
  RepositoryDocs,
  { readonly snapshot: Effect.Effect<RepositorySnapshot, DocsCheckReadError> }
>()('@yolk/scripts/RepositoryDocs') {}

const docFolders = ['patterns/', 'docs/', '.agents/skills/']

const isNamed = (path: string, name: string) => path === name || path.endsWith(`/${name}`)

// Vendored sources keep their upstream docs verbatim (`tools/oxlint/anti-slop/UPSTREAM.md`).
const isVendored = (path: string) => path.startsWith('tools/oxlint/anti-slop/')

/** Docs agents and people read for rules about this repository. */
export const isDoc = (path: string) =>
  path.endsWith('.md') &&
  !isVendored(path) &&
  !isNamed(path, 'CHANGELOG.md') &&
  (isNamed(path, 'AGENTS.md') ||
    isNamed(path, 'README.md') ||
    isNamed(path, 'CONTEXT.md') ||
    docFolders.some(folder => path.startsWith(folder) || path.includes(`/${folder}`)))

const codeExtension = /\.(?:ts|tsx|mts|cts|js|mjs|cjs|json|jsonc|sql|css|yaml|yml)$/

const scriptFile = /\.(?:ts|tsx|mts|cts|js|mjs|cjs)$/

const identifierWords = (text: string) => text.match(/[A-Za-z_$][\w$]*/g) ?? []

/**
 * Script source without its comments: a name that survives only in a comment is not evidence that
 * it exists. A heuristic, not a parser, that errs toward keeping words: block comments count only
 * when they open a line, and line comments only at a line start or after whitespace.
 */
export const withoutComments = (text: string) =>
  text.replace(/^\s*\/\*[\s\S]*?\*\//gm, ' ').replace(/(^|\s)\/\/.*$/gm, '$1')

// The lockfile and changelogs keep every dropped name; this script names the tokens it looks for.
const isEvidence = (path: string) =>
  codeExtension.test(path) &&
  path !== 'pnpm-lock.yaml' &&
  path !== 'scripts/check-docs.ts' &&
  path !== 'scripts/test/check-docs.test.ts'

const readText = (path: string) =>
  Effect.tryPromise({
    try: () => readFile(path, 'utf8'),
    catch: () => new DocsCheckReadError({ message: `could not read ${path}` })
  })

/** The `candidates` git would ignore (`git check-ignore --no-index`): generated and local files. */
const gitIgnored = (root: string, candidates: ReadonlyArray<string>) =>
  Effect.callback<ReadonlySet<string>, DocsCheckReadError>(resume => {
    const child = execFile(
      'git',
      ['check-ignore', '--no-index', '--stdin', '-z'],
      { cwd: root, encoding: 'utf8', maxBuffer: 16 << 20 },
      // Exit 1: none of them is ignored.
      (error, stdout) =>
        resume(
          error === null || error.code === 1
            ? Effect.succeed(new Set(stdout.split('\0').filter(path => path !== '')))
            : Effect.fail(new DocsCheckReadError({ message: 'could not run git check-ignore' }))
        )
    )

    child.stdin?.end(candidates.join('\0'))

    return Effect.sync(() => {
      child.kill()
    })
  })

const gitFiles = (root: string) =>
  Effect.callback<ReadonlyArray<string>, DocsCheckReadError>(resume => {
    const child = execFile(
      'git',
      ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
      { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20 },
      (error, stdout) =>
        resume(
          error === null
            ? Effect.succeed(stdout.split('\0').filter(path => path !== ''))
            : Effect.fail(new DocsCheckReadError({ message: 'could not list files with git' }))
        )
    )

    return Effect.sync(() => {
      child.kill()
    })
  })

const StringRecord = Schema.Record(Schema.String, Schema.String)

const decodeManifest = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      dependencies: Schema.optional(StringRecord),
      devDependencies: Schema.optional(StringRecord),
      peerDependencies: Schema.optional(StringRecord)
    })
  )
)

const declarationFile = /\.d\.(?:ts|mts|cts)$/

/** Every `.d.ts` under `directory`, outside nested `node_modules`. */
const declarationFiles = (
  directory: string
): Effect.Effect<ReadonlyArray<string>, DocsCheckReadError> =>
  Effect.tryPromise({
    try: () => readdir(directory, { recursive: true, withFileTypes: true }),
    catch: () => new DocsCheckReadError({ message: `could not list ${directory}` })
  }).pipe(
    Effect.map(entries =>
      entries
        .filter(entry => entry.isFile() && declarationFile.test(entry.name))
        .map(entry => join(entry.parentPath, entry.name))
        .filter(path => !path.slice(directory.length).includes('/node_modules/'))
    )
  )

/**
 * Identifier words of every workspace's direct dependencies' own type declarations (not their
 * dependencies), each package read once.
 */
const dependencyWords = (root: string, manifests: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const packageRoots = new Set<string>()

    for (const manifest of manifests) {
      const workspace = join(root, dirname(manifest))

      const decoded = yield* readText(join(root, manifest)).pipe(
        Effect.flatMap(decodeManifest),
        Effect.mapError(() => new DocsCheckReadError({ message: `could not read ${manifest}` }))
      )

      const names = Object.keys({
        ...decoded.dependencies,
        ...decoded.devDependencies,
        ...decoded.peerDependencies
      })

      for (const name of names) {
        const installed = join(workspace, 'node_modules', name)

        if (existsSync(installed)) {
          packageRoots.add(
            yield* Effect.tryPromise({
              try: () => realpath(installed),
              catch: () => new DocsCheckReadError({ message: `could not resolve ${installed}` })
            })
          )
        }
      }
    }

    const words = new Set<string>()

    for (const packageRoot of packageRoots) {
      for (const file of yield* declarationFiles(packageRoot)) {
        for (const word of identifierWords(withoutComments(yield* readText(file)))) {
          words.add(word)
        }
      }
    }

    return words
  })

const isWorkspaceManifest = (path: string) =>
  path === 'package.json' ||
  /^(?:packages|apps|examples|cloudflare)\/[^/]+\/package\.json$/.test(path)

/** Reads the working tree from `root` (the repository root). */
const workingTreeSnapshot = (root: string) =>
  Effect.gen(function* () {
    const files = (yield* gitFiles(root)).filter(path => existsSync(join(root, path)))

    const docs = yield* Effect.forEach(files.filter(isDoc), path =>
      readText(join(root, path)).pipe(Effect.map(text => ({ path, text })))
    )

    // No docs means the walk read the wrong tree (or git listed nothing): passing would be vacuous.
    if (docs.length === 0) {
      return yield* new DocsCheckReadError({
        message: `no docs under ${root}; is it the repository root?`
      })
    }

    const codeWords = new Set<string>()

    for (const file of files.filter(isEvidence)) {
      const text = yield* readText(join(root, file))

      for (const word of identifierWords(scriptFile.test(file) ? withoutComments(text) : text)) {
        codeWords.add(word)
      }
    }

    const directories = new Set(
      files.flatMap(file => {
        const segments = file.split('/')

        return segments.slice(1).map((_, index) => segments.slice(0, index + 1).join('/'))
      })
    )

    const paths = new Set([...files, ...directories])
    const topLevelEntries = new Set([...directories].filter(directory => !directory.includes('/')))

    // Each path a doc names, from the root and beside the doc, mapped back to the tokens' paths.
    const pathCandidates = new Map<string, Set<string>>()

    const addCandidate = (candidate: string, path: string) =>
      pathCandidates.set(candidate, (pathCandidates.get(candidate) ?? new Set()).add(path))

    for (const doc of docs) {
      for (const reference of extractDocReferences(doc.text, topLevelEntries)) {
        // git refuses a path beyond a symbolic link, and `node_modules` holds pnpm's links.
        if (DocReference.$is('Path')(reference) && !reference.path.includes('node_modules')) {
          addCandidate(reference.path, reference.path)
          addCandidate(posix.join(posix.dirname(doc.path), reference.path), reference.path)
        }
      }
    }

    const ignored = yield* gitIgnored(root, [...pathCandidates.keys()])

    const ignoredPaths = new Set(
      [...ignored].flatMap(candidate => [...(pathCandidates.get(candidate) ?? [])])
    )

    const workspaceRoots = [
      '',
      ...files.filter(isWorkspaceManifest).map(manifest => posix.dirname(manifest))
    ]

    return {
      docs,
      topLevelEntries,
      index: {
        paths,
        pathSuffixes: pathSuffixesOf(paths),
        codeWords,
        dependencyWords: yield* dependencyWords(root, files.filter(isWorkspaceManifest)),
        // `node_modules/…` of the root or any workspace.
        existsOnDisk: path =>
          workspaceRoots.some(workspace => existsSync(join(root, workspace, ...path.split('/')))),
        isIgnored: path => ignoredPaths.has(path),
        workspaceRoots
      }
    } satisfies RepositorySnapshot
  })

/** The working tree under `root`. */
export const RepositoryDocsAt = (root: string) =>
  Layer.succeed(RepositoryDocs, RepositoryDocs.of({ snapshot: workingTreeSnapshot(root) }))

export const runDocsCheck = Effect.gen(function* () {
  const repository = yield* RepositoryDocs

  return decideDocsCheck(yield* repository.snapshot, docsAllowances)
})

// ---------------------------------------------------------------------------------------------
// CLI boundary
// ---------------------------------------------------------------------------------------------

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** The whole CLI: the check over the working tree, every typed failure reported. */
export const docsCheckCli = (root: string): Effect.Effect<void> =>
  runDocsCheck.pipe(
    Effect.flatMap(outcome =>
      docsCheckSucceeded(outcome)
        ? Console.log(renderDocsCheckOutcome(outcome))
        : Console.error(renderDocsCheckOutcome(outcome)).pipe(
            Effect.andThen(
              Effect.sync(() => {
                process.exitCode = 1
              })
            )
          )
    ),
    Effect.provide(RepositoryDocsAt(root)),
    Effect.catchTag('DocsCheckReadError', error =>
      Console.error(`docs:refs: ${error.message}`).pipe(
        Effect.andThen(
          Effect.sync(() => {
            process.exitCode = 1
          })
        )
      )
    )
  )

const invokedAsCli = (): boolean => {
  const invoked = process.argv[1]

  return invoked !== undefined && resolve(invoked) === fileURLToPath(import.meta.url)
}

if (invokedAsCli()) {
  // Every typed failure is handled above; this catches only a defect (a bug in this script).
  Effect.runPromise(docsCheckCli(repositoryRoot)).catch(error => {
    console.error('docs:refs failed unexpectedly:', error)
    process.exitCode = 1
  })
}
