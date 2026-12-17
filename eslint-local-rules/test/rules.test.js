import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const repoRoot = process.cwd()

const oxlintPath = path.join(repoRoot, 'node_modules/oxlint/bin/oxlint')

const localConfig = path.join(repoRoot, 'eslint-local-rules/test.oxlintrc.json')

const pluginSource = readFileSync(
  path.join(repoRoot, 'eslint-local-rules/prefer-option-from-nullable.js'),
  'utf8'
)

const tempDirs = []

const makeTempDir = prefix => {
  const directory = mkdtempSync(path.join(tmpdir(), prefix))
  tempDirs.push(directory)

  return directory
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { force: true, recursive: true })
  }
})

const runOxlint = (args, files) => {
  const result = spawnSync(process.execPath, [oxlintPath, ...args, ...files], {
    cwd: repoRoot,
    encoding: 'utf8'
  })

  if (result.error !== undefined || result.signal !== null) {
    throw new Error(
      `Oxlint process failed to run: ${result.error?.message ?? `signal ${result.signal}`}`
    )
  }

  let output

  try {
    output = JSON.parse(result.stdout)
  } catch (error) {
    throw new Error(
      [
        `Oxlint returned non-JSON output (status ${String(result.status)}).`,
        `stdout: ${result.stdout}`,
        `stderr: ${result.stderr}`,
        `parse error: ${error instanceof Error ? error.message : String(error)}`
      ].join('\n'),
      { cause: error }
    )
  }

  if (!Array.isArray(output.diagnostics)) {
    throw new Error(
      [
        `Oxlint JSON missing diagnostics (status ${String(result.status)}).`,
        `stdout: ${result.stdout}`,
        `stderr: ${result.stderr}`
      ].join('\n')
    )
  }

  return { status: result.status, diagnostics: output.diagnostics, raw: output }
}

const lintLocal = files =>
  runOxlint(['--config', localConfig, '--no-ignore', '--format', 'json'], files)

const writeFile = (directory, relative, source) => {
  const filename = path.join(directory, relative)
  mkdirSync(path.dirname(filename), { recursive: true })
  writeFileSync(filename, `${source.trim()}\n`)

  return filename
}

const codes = diagnostics => diagnostics.map(diagnostic => diagnostic.code).toSorted()

const messages = diagnostics => diagnostics.map(diagnostic => diagnostic.message)

const byCode = (diagnostics, code) => diagnostics.filter(diagnostic => diagnostic.code === code)

it('distinguishes typed import failures and event waits from defects and fixed waits', () => {
  const dir = makeTempDir('yolk-async-')

  const { diagnostics } = lintLocal([
    writeFile(dir, 'load.ts', `Effect['promise'](() => Promise.all([import('a'), import('b')]))`),
    writeFile(dir, 'safe.ts', `Effect.tryPromise({ try: () => import('a'), catch: failure })`),
    writeFile(dir, 'load.test.ts', `Effect.promise(() => import('fake'))`),
    writeFile(dir, 'e2e/helper.ts', `await page['waitForTimeout'](200)`),
    writeFile(dir, 'agent.spec.ts', `await expect(page.getByRole('button')).toBeVisible()`)
  ])

  expect(codes(diagnostics)).toEqual([
    'local(no-effect-promise-import)',
    'local(no-fixed-wait-in-e2e)'
  ])
})

describe('local/prefer-option-from-nullable', () => {
  it('maps loose nullish guards to fromNullishOr and strict guards precisely', () => {
    const directory = makeTempDir('yolk-local-option-')

    const valid = [
      writeFile(
        directory,
        'valid-getter.js',
        `import { Option } from 'effect'
         const user = { name: 'a' }
         const result = user.name !== null ? Option.some(user.name) : Option.none()`
      ),
      writeFile(
        directory,
        'valid-transform.js',
        `import { Option } from 'effect'
         const label = (value) => value
         const x = 'a'
         const result = x !== null ? Option.some(label(x)) : Option.none()`
      ),
      writeFile(
        directory,
        'valid-shadow-option.js',
        `const Option = { some: (value) => value, none: () => null }
         const x = 'a'
         const result = x != null ? Option.some(x) : Option.none()`
      ),
      writeFile(
        directory,
        'valid-no-import.js',
        `const x = 'a'
         const result = x != null ? Option.some(x) : Option.none()`
      ),
      writeFile(
        directory,
        'valid-extra-args.js',
        `import { Option } from 'effect'
         const x = 'a'
         const first = x != null ? Option.some(x, 1) : Option.none()
         const second = x != null ? Option.some(x) : Option.none(x)`
      ),
      writeFile(
        directory,
        'valid-inverted.js',
        `import { Option } from 'effect'
         const x = 'a'
         const result = x === null ? Option.none() : Option.some(x)`
      ),
      writeFile(
        directory,
        'valid-let.js',
        `import { Option } from 'effect'
         let x = 'a'
         const result = x != null ? Option.some(x) : Option.none()`
      ),
      writeFile(
        directory,
        'valid-inner-binding.js',
        `import { Option } from 'effect'
         const x = 'a'
         const run = () => {
           const y = 'b'
           return x != null ? Option.some(y) : Option.none()
         }`
      )
    ]

    const invalidCases = [
      {
        file: writeFile(
          directory,
          'invalid-nullish.js',
          `import { Option } from 'effect'
           const x = 'a'
           const result = x != null ? Option.some(x) : Option.none()`
        ),
        helper: 'Option.fromNullishOr'
      },
      {
        file: writeFile(
          directory,
          'invalid-null.js',
          `import { Option } from 'effect'
           const x = 'a'
           const result = x !== null ? Option.some(x) : Option.none()`
        ),
        helper: 'Option.fromNullOr'
      },
      {
        file: writeFile(
          directory,
          'invalid-undefined.js',
          `import { Option } from 'effect'
           const x = 'a'
           const result = x !== undefined ? Option.some(x) : Option.none()`
        ),
        helper: 'Option.fromUndefinedOr'
      },
      {
        file: writeFile(
          directory,
          'invalid-loose-undefined.js',
          `import { Option } from 'effect'
           const x = 'a'
           const result = x != undefined ? Option.some(x) : Option.none()`
        ),
        helper: 'Option.fromNullishOr'
      },
      {
        file: writeFile(
          directory,
          'invalid-alias.js',
          `import { Option as O } from 'effect'
           const x = 'a'
           const result = null != x ? O.some(x) : O.none()`
        ),
        helper: 'Option.fromNullishOr'
      },
      {
        file: writeFile(
          directory,
          'invalid-param.js',
          `import { Option } from 'effect'
           const run = (x) => (x != null ? Option.some(x) : Option.none())`
        ),
        helper: 'Option.fromNullishOr'
      },
      {
        file: writeFile(
          directory,
          'invalid-option-namespace.js',
          `import * as O from 'effect/Option'
           const x = 'a'
           const result = x != null ? O.some(x) : O.none()`
        ),
        helper: 'Option.fromNullishOr'
      },
      {
        file: writeFile(
          directory,
          'invalid-direct.js',
          `import { some, none } from 'effect/Option'
           const x = 'a'
           const result = x !== null ? some(x) : none()`
        ),
        helper: 'Option.fromNullOr'
      },
      {
        file: writeFile(
          directory,
          'invalid-direct-alias.js',
          `import { some as s, none as n } from 'effect/Option'
           const x = 'a'
           const result = x != null ? s(x) : n()`
        ),
        helper: 'Option.fromNullishOr'
      },
      {
        file: writeFile(
          directory,
          'invalid-root-namespace.js',
          `import * as E from 'effect'
           const x = 'a'
           const result = x != null ? E.Option.some(x) : E.Option.none()`
        ),
        helper: 'Option.fromNullishOr'
      }
    ]

    const validResult = lintLocal(valid)
    expect(validResult.diagnostics).toEqual([])

    for (const invalid of invalidCases) {
      const result = lintLocal([invalid.file])
      const hits = byCode(result.diagnostics, 'local(prefer-option-from-nullable)')
      expect(hits).toHaveLength(1)
      expect(hits[0].severity).toBe('warning')
      expect(hits[0].message).toContain(invalid.helper)
      expect(hits[0].message).toContain('x')
      expect(hits[0]).not.toHaveProperty('fix')
      expect(hits[0]).not.toHaveProperty('fixed')
    }

    expect(pluginSource).not.toMatch(/fixable/)
    expect(pluginSource).toContain('sourceCode.getScope')
    expect(pluginSource).toContain("def.type !== 'ImportBinding'")
  })

  it('rejects root-effect some/none and shadows, stays silent off-effect', () => {
    const directory = makeTempDir('yolk-local-option-skip-')

    const files = [
      writeFile(
        directory,
        'skip-root-namespace.js',
        `import * as E from 'effect'
         const x = 'a'
         const result = x != null ? E.some(x) : E.none()`
      ),
      writeFile(
        directory,
        'skip-root-named.js',
        `import { some, none } from 'effect'
         const x = 'a'
         const result = x != null ? some(x) : none()`
      ),
      writeFile(
        directory,
        'skip-shadow-namespace.js',
        `const O = { some: (value) => value, none: () => null }
         const x = 'a'
         const result = x != null ? O.some(x) : O.none()`
      ),
      writeFile(
        directory,
        'skip-shadow-helpers.js',
        `const some = (value) => value
         const none = () => null
         const x = 'a'
         const result = x != null ? some(x) : none()`
      )
    ]

    expect(lintLocal(files).diagnostics).toEqual([])
  })

  it('flags TS generic none<T> in namespace and direct forms', () => {
    const directory = makeTempDir('yolk-local-option-ts-')

    const namespace = writeFile(
      directory,
      'generic-namespace.ts',
      `import { Option } from 'effect'
       const x = 'a'
       const result = x != null ? Option.some(x) : Option.none<number>()`
    )

    const direct = writeFile(
      directory,
      'generic-direct.ts',
      `import { some, none } from 'effect/Option'
       const x = 'a'
       const result = x !== null ? some(x) : none<number>()`
    )

    const namespaceHits = byCode(
      lintLocal([namespace]).diagnostics,
      'local(prefer-option-from-nullable)'
    )

    expect(namespaceHits).toHaveLength(1)
    expect(namespaceHits[0].severity).toBe('warning')
    expect(namespaceHits[0].message).toContain('Option.fromNullishOr')

    const directHits = byCode(lintLocal([direct]).diagnostics, 'local(prefer-option-from-nullable)')
    expect(directHits).toHaveLength(1)
    expect(directHits[0].severity).toBe('warning')
    expect(directHits[0].message).toContain('Option.fromNullOr')

    const before = readFileSync(namespace, 'utf8')

    const fixResult = spawnSync(
      process.execPath,
      [oxlintPath, '--config', localConfig, '--no-ignore', '--fix', namespace],
      { cwd: repoRoot, encoding: 'utf8' }
    )

    expect(fixResult.error).toBeUndefined()
    expect(readFileSync(namespace, 'utf8')).toBe(before)
  })
})

describe('local rule regression coverage', () => {
  it('no-disable-validation bans the flag, allows false', () => {
    const directory = makeTempDir('yolk-local-disable-')

    const valid = writeFile(
      directory,
      'valid.js',
      `Schema.decodeUnknownSync(schema, { disableValidation: false })`
    )

    const invalid = writeFile(
      directory,
      'invalid.js',
      `Schema.decodeUnknownSync(schema, { disableValidation: true })`
    )

    expect(byCode(lintLocal([valid]).diagnostics, 'local(no-disable-validation)')).toEqual([])
    const hits = byCode(lintLocal([invalid]).diagnostics, 'local(no-disable-validation)')
    expect(hits).toHaveLength(1)
    expect(hits[0].severity).toBe('error')
    expect(hits[0].message).toContain('Never use { disableValidation: true }')
  })

  it('no-catch-all-cause bans v4 and v3 names, allows Effect.catch', () => {
    const directory = makeTempDir('yolk-local-catch-')
    const valid = writeFile(directory, 'valid.js', `Effect.catch(effect, { onFailure: handle })`)

    const catchCause = writeFile(
      directory,
      'catch-cause.js',
      `Effect.catchCause(effect, { onFailure: handle })`
    )

    const catchAllCause = writeFile(
      directory,
      'catch-all-cause.js',
      `Effect.catchAllCause(effect, { onFailure: handle })`
    )

    const identifier = writeFile(directory, 'identifier.js', `const handler = Effect.catchCause`)

    expect(lintLocal([valid]).diagnostics).toEqual([])
    expect(byCode(lintLocal([catchCause]).diagnostics, 'local(no-catch-all-cause)')).toHaveLength(1)
    expect(
      byCode(lintLocal([catchAllCause]).diagnostics, 'local(no-catch-all-cause)')
    ).toHaveLength(1)
    expect(byCode(lintLocal([identifier]).diagnostics, 'local(no-catch-all-cause)')).toHaveLength(1)
    expect(messages(lintLocal([catchCause]).diagnostics)[0]).toContain('catchCause')
    expect(messages(lintLocal([catchAllCause]).diagnostics)[0]).toContain('catchAllCause')
  })

  it('no-stacked-jsdoc bans a doc block directly followed by another, allows separated ones', () => {
    const directory = makeTempDir('yolk-local-stacked-jsdoc-')

    const valid = writeFile(
      directory,
      'valid.js',
      `/** @fileoverview A file. */\n\n/** One. */\nconst one = 1\n\n/** Two. */\nconst two = 2\n/* plain */\n/** Three. */\nconst three = 3\n`
    )

    const stacked = writeFile(
      directory,
      'stacked.js',
      `/** Lost its declaration. */\n/** The one. */\nconst one = 1\n`
    )

    const sameLine = writeFile(
      directory,
      'same-line.js',
      `/** Lost. */ /** The one. */\nconst one = 1\n`
    )

    expect(lintLocal([valid]).diagnostics).toEqual([])
    const hits = byCode(lintLocal([stacked]).diagnostics, 'local(no-stacked-jsdoc)')
    expect(hits).toHaveLength(1)
    expect(hits[0].severity).toBe('error')
    expect(hits[0].message).toContain('Move it onto the declaration')
    expect(byCode(lintLocal([sameLine]).diagnostics, 'local(no-stacked-jsdoc)')).toHaveLength(1)
  })

  it('no-schema-from-self bans FromSelf variants, allows current names', () => {
    const directory = makeTempDir('yolk-local-from-self-')
    const valid = writeFile(directory, 'valid.js', `Schema.Option`)
    const invalid = writeFile(directory, 'invalid.js', `Schema.OptionFromSelf`)

    expect(lintLocal([valid]).diagnostics).toEqual([])
    const hits = byCode(lintLocal([invalid]).diagnostics, 'local(no-schema-from-self)')
    expect(hits).toHaveLength(1)
    expect(hits[0].severity).toBe('error')
    expect(hits[0].message).toContain('OptionFromSelf')
    expect(hits[0].message).toContain('Option')
  })

  it('no-schema-decode-sync bans sync variants, allows Effect variants', () => {
    const directory = makeTempDir('yolk-local-decode-')
    const valid = writeFile(directory, 'valid.js', `Schema.decodeUnknownEffect(schema)`)
    const invalid = writeFile(directory, 'invalid.js', `Schema.decodeSync(schema)`)

    expect(lintLocal([valid]).diagnostics).toEqual([])
    const hits = byCode(lintLocal([invalid]).diagnostics, 'local(no-schema-decode-sync)')
    expect(hits).toHaveLength(1)
    expect(hits[0].severity).toBe('error')
    expect(hits[0].message).toContain('decodeSync')
  })

  it('no-node-deps-in-agent-tools is scoped to tool files', () => {
    const directory = makeTempDir('yolk-local-agent-tools-')

    const serviceNode = writeFile(
      directory,
      'examples/next/lib/services/probe.ts',
      `import fs from 'node:fs'`
    )

    const toolLocal = writeFile(
      directory,
      'examples/next/lib/agents/tools/local.ts',
      `import { helper } from './local'`
    )

    const serviceFetch = writeFile(
      directory,
      'examples/next/lib/services/fetch.ts',
      `fetch('https://example.com')`
    )

    const toolNode = writeFile(
      directory,
      'examples/next/lib/agents/tools/probe.ts',
      `import fs from 'node:fs'`
    )

    const toolFetch = writeFile(
      directory,
      'examples/next/lib/agents/tools/fetch.ts',
      `fetch('https://example.com')`
    )

    expect(codes(lintLocal([serviceNode, toolLocal, serviceFetch]).diagnostics)).toEqual([])

    const nodeHits = byCode(lintLocal([toolNode]).diagnostics, 'local(no-node-deps-in-agent-tools)')
    expect(nodeHits).toHaveLength(1)
    expect(nodeHits[0].severity).toBe('error')
    expect(nodeHits[0].message).toContain('node:fs')

    const fetchHits = byCode(
      lintLocal([toolFetch]).diagnostics,
      'local(no-node-deps-in-agent-tools)'
    )

    expect(fetchHits).toHaveLength(1)
    expect(fetchHits[0].severity).toBe('error')
    expect(fetchHits[0].message).toContain('raw fetch()')
  })
})

describe('local/max-comment-width', () => {
  it('reports comment lines past 100 columns that wrapping or moving would fix', () => {
    const directory = makeTempDir('yolk-local-comment-width-')
    const words = 'word '.repeat(22).trim()
    const url = `https://example.com/${'a'.repeat(110)}`

    const filename = writeFile(
      directory,
      'probe.ts',
      `// ${words}
       /** ${words} */
       // ${url}
       const short = 1 // ${'trailing '.repeat(10).trim()}
       const text = '${'x'.repeat(120)}'
       // fits within the width
       export { short, text }`
    )

    const hits = byCode(lintLocal([filename]).diagnostics, 'local(max-comment-width)')

    expect(hits.map(hit => hit.labels[0].span.line)).toEqual([1, 2, 4])
    expect(hits.every(hit => hit.severity === 'error')).toBe(true)
    expect(hits[0].message).toContain('Oxfmt does not wrap comments')
  })
})

describe('local/effect-native-control-flow', () => {
  // The rule scopes by cwd-relative path, so Oxlint runs from the fixture directory.
  const lintFrom = (directory, files) => {
    const result = spawnSync(
      process.execPath,
      [oxlintPath, '--config', localConfig, '--no-ignore', '--format', 'json', ...files],
      { cwd: directory, encoding: 'utf8' }
    )

    return JSON.parse(result.stdout).diagnostics.filter(
      diagnostic => diagnostic.code === 'local(effect-native-control-flow)'
    )
  }

  const promiseCode = `export const a = async () => {
       try {
         await Promise.resolve(1)
       } catch {
         return new Promise(resolve => resolve(2))
       }
     }`

  it('reports try, async, await and new Promise in the scoped SDK packages', () => {
    const directory = makeTempDir('yolk-local-effect-native-')
    const inScope = writeFile(directory, 'packages/agent/src/probe.ts', promiseCode)

    const hits = lintFrom(directory, [inScope])

    expect(hits.map(hit => hit.message.split(' ')[0]).toSorted()).toEqual([
      'An',
      '`await`',
      '`new',
      '`try`'
    ])
    expect(hits.every(hit => hit.severity === 'error')).toBe(true)
  })

  it('leaves tests, testing fakes and boundary packages alone', () => {
    const directory = makeTempDir('yolk-local-effect-native-out-')

    const files = [
      writeFile(directory, 'packages/agent/src/probe.test.ts', promiseCode),
      writeFile(directory, 'packages/agent/src/testing/fake.ts', promiseCode),
      writeFile(directory, 'packages/vercel-workflows/src/step.ts', promiseCode),
      writeFile(directory, 'examples/next/lib/probe.ts', promiseCode)
    ]

    expect(lintFrom(directory, files)).toEqual([])
  })
})

// The committed corpus (`test/fixtures/`), ported from o-o's: each invalid file's every report, and
// none in the valid files. `effect-native-control-flow` reads `fixtures/{valid,invalid}/` as the
// repository root (`FIXTURE_ROOT` in the rule).
const fixture = relative => path.join(repoRoot, 'eslint-local-rules/test/fixtures', relative)

const reportsOf = (code, files) =>
  lintLocal(files)
    .diagnostics.filter(diagnostic => diagnostic.code === code)
    .map(diagnostic => ({
      file: path.relative(
        path.join(repoRoot, 'eslint-local-rules/test/fixtures'),
        diagnostic.filename
      ),
      line: diagnostic.labels[0].span.line,
      message: diagnostic.message,
      severity: diagnostic.severity
    }))
    .toSorted((left, right) =>
      left.file === right.file ? left.line - right.line : left.file < right.file ? -1 : 1
    )

describe('local/max-comment-width corpus', () => {
  it('reports every fixable wide comment line, and only those', () => {
    const reports = reportsOf('local(max-comment-width)', [
      fixture('invalid/max-comment-width.ts'),
      fixture('invalid/max-comment-width.tsx'),
      fixture('valid/max-comment-width.ts'),
      fixture('valid/max-comment-width.tsx')
    ])

    expect(
      reports.map(report => [
        report.file,
        report.line,
        Number(/is (\d+) characters/.exec(report.message)?.[1])
      ])
    ).toEqual([
      // A line comment, a one-line JSDoc, a JSDoc continuation (not its lone URL line), a trailing
      // comment behind short code, both lines of a block comment, a long word with a break inside
      // the width, a trailing comment behind a call, spaced words, a trailing comment whose code
      // fits exactly.
      ...[
        [1, 144],
        [2, 149],
        [4, 152],
        [5, 117],
        [7, 114],
        [8, 146],
        [9, 110],
        [10, 105],
        [11, 114],
        [12, 101],
        [13, 117]
      ].map(([line, width]) => ['invalid/max-comment-width.ts', line, width]),
      // A JSX comment: its `{` is not code to move the comment above.
      ['invalid/max-comment-width.tsx', 3, 140]
    ])
    expect(reports.every(report => report.severity === 'error')).toBe(true)
  })
})

describe('local/effect-native-control-flow corpus', () => {
  const kindOf = message =>
    message.startsWith('`try`')
      ? 'try'
      : message.startsWith('`await`')
        ? 'await'
        : message.startsWith('`new Promise`')
          ? 'promiseConstructor'
          : message.startsWith('An `async`')
            ? 'async'
            : message

  it('reports try, every async function form, await, for await and new Promise in scope only', () => {
    const reports = reportsOf('local(effect-native-control-flow)', [
      fixture('invalid/packages/agent/src/control-flow.ts'),
      fixture('valid/packages/agent/src/effect-native.ts'),
      fixture('valid/packages/agent/src/control-flow.test.ts'),
      fixture('valid/packages/agent/src/testing/fake.ts'),
      fixture('valid/packages/vercel-workflows/src/step.ts')
    ])

    expect(reports.map(report => [report.file, report.line, kindOf(report.message)])).toEqual(
      [
        // An async arrow and its awaits, a try around an await
        [1, 'async'],
        [2, 'await'],
        [4, 'try'],
        [5, 'await'],
        // An async function declaration awaiting a new Promise
        [11, 'async'],
        [12, 'await'],
        [12, 'promiseConstructor'],
        // An async generator and its for await
        [15, 'async'],
        [16, 'await'],
        // Async object and class methods
        [19, 'async'],
        [22, 'async']
      ].map(([line, kind]) => ['invalid/packages/agent/src/control-flow.ts', line, kind])
    )
  })
})
