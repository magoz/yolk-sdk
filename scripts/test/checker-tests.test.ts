import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { glob } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from '@effect/vitest'

/*
 * The repository's `*.checker.test.ts` files, the tests that run everystate (ADR 0017, "Where the
 * checker runs"), checked where they are:
 *
 * - `pnpm test:checker` runs `vitest run --passWithNoTests .checker.test.ts` in every
 *   `packages/*` workspace, so a checker test anywhere else, or one its package's Vitest does not
 *   collect, would pass by never running. Each one sits in a package, and that package's Vitest
 *   collects it.
 * - Under `EVERYSTATE_TESTS=skip` (the publish job that holds the npm OIDC token) the package's
 *   Vitest leaves it out when files are collected (`checkerTestExclude` in its `vitest.config.ts`),
 *   so the TLA+ charts it imports never draw there; the other tests still run.
 * - The root config's projects (`pnpm test:unit` and `pnpm test:run` from the root) collect each
 *   one and, under `EVERYSTATE_TESTS=skip`, leave out exactly them: a project defined at the root
 *   instead of by its package's config would otherwise bring them back.
 * - At least one exists: a rename that leaves none would make `pnpm test:checker` pass on nothing.
 *
 * Vitest itself lists the files (`vitest list --filesOnly`, which imports no test file), so the
 * check is what the runs collect, not what a config is read to say.
 */

const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

// As for `pnpm models:check` and `pnpm models:chart`: hidden folders (`.repos` and
// `.models-chart` among them), installed packages, build and test output.
const skippedDirectoryNames = new Set([
  'node_modules',
  'dist',
  'coverage',
  'playwright-report',
  'test-results',
  'blob-report'
])

const isSkippedDirectory = (path: string) => {
  const name = basename(path)

  return name.startsWith('.') || skippedDirectoryNames.has(name)
}

const checkerTests = async () =>
  (
    await Array.fromAsync(
      glob('**/*.checker.test.ts', { cwd: repositoryRoot, exclude: isSkippedDirectory })
    )
  )
    .map(path => path.split(/[\\/]/u).join('/'))
    .sort()

const vitest = join(repositoryRoot, 'node_modules', 'vitest', 'vitest.mjs')

/** The test files `packageDirectory`'s Vitest collects under `environment`, package-relative. */
const collected = (
  packageDirectory: string,
  environment: typeof process.env,
  filters: ReadonlyArray<string> = []
) =>
  execFileSync(process.execPath, [vitest, 'list', '--filesOnly', ...filters], {
    cwd: join(repositoryRoot, packageDirectory),
    encoding: 'utf8',
    env: environment,
    stdio: ['ignore', 'pipe', 'pipe']
  })
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.endsWith('.ts'))
    .sort()

/**
 * The test files the root config's projects collect (`vitest list --filesOnly` from the root, what
 * `pnpm test:unit` and `pnpm test:run` run), as `[project] repository/path`.
 */
const collectedFromRoot = (environment: typeof process.env) =>
  execFileSync(process.execPath, [vitest, 'list', '--filesOnly'], {
    cwd: repositoryRoot,
    encoding: 'utf8',
    env: { ...environment, NODE_ENV: 'test' },
    stdio: ['ignore', 'pipe', 'pipe']
  })
    .split('\n')
    .map(line => line.trim())
    .filter(line => /^\[[^\]]+\] \S+\.tsx?$/u.test(line))
    .sort()

// The environment of a run that is not the publish job (Node leaves an undefined variable out).
const unflagged = { ...process.env, EVERYSTATE_TESTS: undefined }

describe('*.checker.test.ts', () => {
  it('at least one exists, and each sits in a package under packages/', async () => {
    const files = await checkerTests()

    expect(files, 'no *.checker.test.ts: pnpm test:checker would pass on nothing').not.toEqual([])

    for (const file of files)
      expect(
        /^packages\/[^/]+\//u.test(file) &&
          existsSync(join(repositoryRoot, file.split('/').slice(0, 2).join('/'), 'package.json')),
        `${file} is not in a packages/* workspace, where pnpm test:checker runs`
      ).toBe(true)
  })

  it("each is collected by its package's Vitest, and left out under EVERYSTATE_TESTS=skip", async () => {
    const byPackage = Map.groupBy(await checkerTests(), file =>
      file.split('/').slice(0, 2).join('/')
    )

    for (const [packageDirectory, files] of byPackage) {
      const own = files.map(file => file.slice(packageDirectory.length + 1))

      // What `pnpm test:checker` runs in this package.
      expect(
        collected(packageDirectory, unflagged, ['.checker.test.ts']),
        packageDirectory
      ).toEqual(own)

      const flagged = collected(packageDirectory, { ...unflagged, EVERYSTATE_TESTS: 'skip' })

      expect(
        flagged.filter(file => file.endsWith('.checker.test.ts')),
        `${packageDirectory} collects its checker tests under EVERYSTATE_TESTS=skip: add checkerTestExclude(process.env) to its vitest.config.ts exclude`
      ).toEqual([])
      // Only the checker tests are left out.
      expect(flagged, packageDirectory).toEqual(
        collected(packageDirectory, unflagged).filter(file => !own.includes(file))
      )
    }
  }, 60_000)

  it('the root config collects them, and leaves out exactly them under EVERYSTATE_TESTS=skip', async () => {
    const files = await checkerTests()
    const unflaggedRoot = collectedFromRoot(unflagged)
    const flaggedRoot = collectedFromRoot({ ...unflagged, EVERYSTATE_TESTS: 'skip' })

    const isChecker = (line: string) => line.endsWith('.checker.test.ts')

    // Each checker test, under its package's project, by its repository path.
    expect(unflaggedRoot.filter(isChecker).map(line => line.replace(/^\[[^\]]+\] /u, ''))).toEqual(
      files
    )
    expect(
      flaggedRoot.filter(isChecker),
      'the root config collects checker tests under EVERYSTATE_TESTS=skip, beside the npm token'
    ).toEqual([])
    // Only the checker tests are left out.
    expect(flaggedRoot).toEqual(unflaggedRoot.filter(line => !isChecker(line)))
  }, 180_000)
})
