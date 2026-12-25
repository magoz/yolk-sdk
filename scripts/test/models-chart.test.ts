import { execFile, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from '@effect/vitest'
import { Effect, Layer } from 'effect'
import type { StateChart } from '@yolk-sdk/model-testing/chart'
import {
  ChartCheckouts,
  chartsReport,
  defaultTemporaryRoot,
  ModelsChartAt,
  ModelsChartBaseError,
  ModelsChartCommand,
  parseModelsChartArgs,
  runModelsChart,
  staleBaseWorktrees,
  worktreeLockReason,
  type BaseCommands,
  type NamedChart
} from '../models-chart.ts'

const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

const lamp = (steps: StateChart['steps']): StateChart => ({
  title: 'A lamp',
  initial: 'off',
  states: [
    { key: 'off', name: 'Off', broken: false },
    { key: 'on', name: 'On', broken: false },
    { key: 'burnt', name: 'Burnt out', broken: true }
  ],
  reached: ['off', 'on', ...steps.flatMap(step => (step.to === 'burnt' ? ['burnt'] : []))],
  steps
})

const working = lamp([
  { from: 'off', to: 'on', label: 'switch' },
  { from: 'on', to: 'off', label: 'switch' }
])

const burning = lamp([
  { from: 'off', to: 'on', label: 'switch' },
  { from: 'on', to: 'burnt', label: 'switch' }
])

const named = (path: string, chart: StateChart): NamedChart => ({ path, chart })

describe('parseModelsChartArgs', () => {
  it.effect('takes a base, origin/main by default, or --json alone', () =>
    Effect.gen(function* () {
      expect(yield* parseModelsChartArgs([])).toEqual(
        ModelsChartCommand.Change({ base: 'origin/main' })
      )
      expect(yield* parseModelsChartArgs(['--', '--base', 'main~2'])).toEqual(
        ModelsChartCommand.Change({ base: 'main~2' })
      )
      expect(yield* parseModelsChartArgs(['--json'])).toEqual(ModelsChartCommand.Json())
      expect(yield* parseModelsChartArgs(['-h'])).toEqual(ModelsChartCommand.Help())

      for (const args of [['--json', '--base', 'main'], ['--base', '--json'], ['--nope'], ['x']]) {
        const failure = yield* Effect.flip(parseModelsChartArgs(args))

        expect(failure.message, args.join(' ')).toContain('Usage: pnpm models:chart')
      }
    })
  )
})

describe('chartsReport', () => {
  it('says so when no chart changed', () => {
    const charts = [named('a.chart.ts', working)]

    expect(chartsReport({ commit: 'abcdef1234', charts }, charts)).toBe('No state chart changed.')
  })

  it('draws a changed chart before and after, under one State charts heading', () => {
    const report = chartsReport({ commit: 'abcdef1234', charts: [named('a.chart.ts', working)] }, [
      named('a.chart.ts', burning)
    ])

    expect(report.startsWith('## State charts\n\n')).toBe(true)
    expect(report).toContain('### A lamp')
    expect(report).toContain('From `a.chart.ts`, at `abcdef12` and on this branch.')
    expect(report).toContain('subgraph b_frame ["Before"]')
    expect(report).toContain('a1 -->|"switch"| a2')
  })

  // The picture is the same, so it is not drawn; the red state the chart now names is.
  it('names the red states a change watches for without drawing an identical picture', () => {
    const stuck = { key: 'stuck', name: 'Stuck, on', broken: true }
    const watching = { ...working, states: [...working.states, stuck] }

    const base = (chart: StateChart) => ({
      commit: 'abcdef1234',
      charts: [named('a.chart.ts', chart)]
    })

    const added = chartsReport(base(working), [named('a.chart.ts', watching)])

    expect(added).toContain('The picture is the same.')
    expect(added).toContain('Now also watches for, never reached: Stuck, on.')
    expect(added).not.toContain('```mermaid')
    // The legend explains a picture; a report of notes alone has none.
    expect(added).not.toContain('Thick arrows')

    // A new title is a heading, not a picture: it is named, not drawn.
    const retitled = chartsReport(base(working), [
      named('a.chart.ts', { ...working, title: 'A desk lamp' })
    ])

    expect(retitled).toContain('### A desk lamp')
    expect(retitled).toContain('Renamed from "A lamp".')
    expect(retitled).not.toContain('```mermaid')

    expect(chartsReport(base(watching), [named('a.chart.ts', working)])).toContain(
      'No longer watches for: Stuck, on.'
    )

    // A changed picture is drawn, with the same line.
    const both = chartsReport(base(working), [
      named('a.chart.ts', { ...burning, states: [...burning.states, stuck] })
    ])

    expect(both).toContain('```mermaid')
    expect(both).toContain('Thick arrows')
    expect(both).toContain('Now also watches for, never reached: Stuck, on.')
  })

  it('lists a shortest way into each red state after, and the red states no longer reached', () => {
    const into = (steps: ReadonlyArray<string>) => ({ paths: [{ to: 'burnt', steps }] })

    const added = chartsReport({ commit: 'abcdef1234', charts: [named('a.chart.ts', working)] }, [
      named('a.chart.ts', { ...burning, ...into(['switch', 'switch']) })
    ])

    expect(added).toContain('Shortest way into each red state:\n\n- **Burnt out**: switch → switch')

    const removed = chartsReport(
      {
        commit: 'abcdef1234',
        charts: [named('a.chart.ts', { ...burning, ...into(['switch', 'switch']) })]
      },
      [named('a.chart.ts', working)]
    )

    expect(removed).toContain('No longer reached: Burnt out.')
    expect(removed).not.toContain('Shortest way')

    // A base drawn before paths existed records what it reached all the same.
    const olderBase = chartsReport(
      { commit: 'abcdef1234', charts: [named('a.chart.ts', burning)] },
      [named('a.chart.ts', working)]
    )

    expect(olderBase).toContain('No longer reached: Burnt out.')
  })

  it('draws a new chart whole and names a removed one', () => {
    const report = chartsReport(
      { commit: 'abcdef1234', charts: [named('old.chart.ts', working)] },
      [named('new.chart.ts', burning)]
    )

    expect(report).toContain('New chart: `new.chart.ts`.')
    expect(report).toContain('s1 -->|"switch"| s2')
    expect(report).toContain('Removed: `old.chart.ts`.')
    expect(report.indexOf('new.chart.ts')).toBeLessThan(report.indexOf('old.chart.ts'))
  })
})

describe('runModelsChart', () => {
  it.effect('compares the charts here with the base the checkouts give', () =>
    Effect.gen(function* () {
      const asked: Array<string> = []

      const checkouts = Layer.succeed(
        ChartCheckouts,
        ChartCheckouts.of({
          here: Effect.succeed([named('a.chart.ts', burning)]),
          atBase: base =>
            Effect.sync(() => {
              asked.push(base)

              return { commit: 'abcdef1234', charts: [named('a.chart.ts', working)] }
            })
        })
      )

      const report = yield* runModelsChart('origin/main').pipe(Effect.provide(checkouts))

      expect(asked).toEqual(['origin/main'])
      expect(report).toContain('subgraph a_frame ["After"]')
    })
  )
})

const run = (cwd: string, file: string, args: ReadonlyArray<string>) =>
  Effect.promise(
    () =>
      new Promise<string>((resolve, reject) => {
        execFile(file, [...args], { cwd }, (error, stdout) => {
          if (error === null) resolve(stdout.trim())
          // Not an Error, on purpose.
          // eslint-disable-next-line typescript/prefer-promise-reject-errors
          else reject(error)
        })
      })
  )

const writeTree = (root: string, files: Readonly<Record<string, string>>) =>
  Effect.promise(async () => {
    for (const [path, text] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true })
      await writeFile(join(root, path), text)
    }
  })

/** Settings a developer's global Git config could change, fixed so the tests run the same. */
const isolated = (git: (...args: ReadonlyArray<string>) => Effect.Effect<string>) =>
  Effect.gen(function* () {
    yield* git('config', 'core.hooksPath', '.git/hooks')
    yield* git('config', 'commit.gpgsign', 'false')
  })

// A gitignored folder in the repository: Vitest imports `*.chart.ts` files from inside it.
const scratch = join(repositoryRoot, 'node_modules', '.cache', 'yolk-models-chart')

const withFolder = <A, E>(use: (root: string) => Effect.Effect<A, E>) =>
  Effect.acquireUseRelease(
    Effect.promise(async () => {
      const root = join(scratch, randomUUID())
      await mkdir(root, { recursive: true })

      return root
    }),
    use,
    root =>
      Effect.promise(async () => {
        await rm(root, { recursive: true, force: true })

        const temporaryRoot = temporaryRoots.get(root)

        if (temporaryRoot !== undefined) await rm(temporaryRoot, { recursive: true, force: true })
      })
  )

// The base's worktree goes outside `node_modules`, where Node strips no types, as in real runs.
const temporaryRoots = new Map<string, string>()

const temporaryRootOf = (root: string) =>
  Effect.promise(async () => {
    const known = temporaryRoots.get(root)

    if (known !== undefined) return known

    const made = await mkdtemp(join(tmpdir(), 'models-chart-test-'))
    temporaryRoots.set(root, made)

    return made
  })

// The base's own install and `scripts/models-chart.ts --json`, stood in for: the install does
// nothing unless `install.mjs` says otherwise, and `stand-in.mjs` prints what the test wrote.
const standIns: BaseCommands = {
  install: {
    file: process.execPath,
    args: ['-e', 'require("node:fs").existsSync("install.mjs") && require("./install.mjs")']
  },
  json: { file: process.execPath, args: ['stand-in.mjs'] }
}

/** The checkout's charts with the base's worktree in its default folder, `.models-chart/`. */
const defaultCharts = (root: string) =>
  ChartCheckouts.pipe(Effect.provide(ModelsChartAt(root, { commands: standIns })))

const charts = (
  root: string,
  limits: { readonly timeoutMs?: number; readonly maxOutputBytes?: number } = {}
) =>
  temporaryRootOf(root).pipe(
    Effect.flatMap(temporaryRoot =>
      ChartCheckouts.pipe(
        Effect.provide(ModelsChartAt(root, { temporaryRoot, commands: standIns, ...limits }))
      )
    )
  )

/** A repository with one commit on `main` that has charts, and a `feature` branch off it. */
const repository = (root: string, main: string) =>
  Effect.gen(function* () {
    const git = (...args: ReadonlyArray<string>) => run(root, 'git', args)

    yield* git('init', '-q', '-b', 'main')
    yield* git('config', 'user.email', 'test@example.com')
    yield* git('config', 'user.name', 'Test')
    yield* isolated(git)
    yield* writeTree(root, {
      '.gitignore': 'node_modules/\n',
      'node_modules/.keep': '',
      'scripts/models-chart.ts': 'export {}\n',
      'lamp.chart.ts': 'export {}\n',
      'stand-in.mjs': main
    })
    yield* git('add', '.')
    yield* git('commit', '-q', '-m', 'charts')
    yield* git('checkout', '-q', '-b', 'feature')

    return git
  })

/** What a run leaves behind: worktrees besides the checkout, and folders in the temporary root. */
const leftovers = (root: string, git: (...args: ReadonlyArray<string>) => Effect.Effect<string>) =>
  Effect.gen(function* () {
    const worktrees = (yield* git('worktree', 'list')).split('\n').length - 1

    const folders = yield* temporaryRootOf(root).pipe(
      Effect.flatMap(temporaryRoot => Effect.promise(() => readdir(temporaryRoot)))
    )

    return { worktrees, folders }
  })

describe('staleBaseWorktrees', () => {
  it('names only base worktrees locked by a run that is gone', () => {
    const porcelain = [
      'worktree /repo\nHEAD abc\nbranch refs/heads/feature',
      'worktree /repo/.models-chart/models-chart-a\nHEAD abc\ndetached\nlocked models:chart pid 11',
      'worktree /repo/.models-chart/models-chart-b\nHEAD abc\ndetached\nlocked models:chart pid 12',
      'worktree /repo/.models-chart/models-chart-c\nHEAD abc\ndetached\nlocked',
      'worktree /repo/.models-chart/models-chart-d\nHEAD abc\ndetached\nlocked on a USB disk',
      'worktree /repo/.models-chart/models-chart-e\nHEAD abc\ndetached',
      'worktree /elsewhere/models-chart-f\nHEAD abc\ndetached\nlocked models:chart pid 11',
      ''
    ].join('\n\n')

    expect(staleBaseWorktrees(porcelain, '/repo/.models-chart', pid => pid === 12)).toEqual([
      '/repo/.models-chart/models-chart-a'
    ])
  })
})

describe('ModelsChartAt', () => {
  it.live('draws every *.chart.ts in the checkout, and refuses one with no chart', () =>
    withFolder(root =>
      Effect.gen(function* () {
        yield* writeTree(root, {
          'b/lamp.chart.ts': `export const chart = ${JSON.stringify(working)}\n`,
          'node_modules/skipped.chart.ts': 'export const chart = 1\n'
        })

        expect(yield* (yield* charts(root)).here).toEqual([named('b/lamp.chart.ts', working)])

        yield* writeTree(root, { 'a/empty.chart.ts': 'export const other = 1\n' })

        const failure = yield* Effect.flip((yield* charts(root)).here)

        expect(failure.message).toBe('a/empty.chart.ts exports no chart (a StateChart)')
      })
    )
  )

  // The base runs its own `scripts/models-chart.ts --json`; here, a stand-in that prints charts.
  it.live(
    "reads the merge base's charts in a worktree it removes, and none from a base without them",
    () =>
      withFolder(root =>
        Effect.gen(function* () {
          const git = (...args: ReadonlyArray<string>) => run(root, 'git', args)

          yield* git('init', '-q', '-b', 'main')
          yield* git('config', 'user.email', 'test@example.com')
          yield* git('config', 'user.name', 'Test')
          yield* isolated(git)
          yield* writeTree(root, { 'README.md': 'no charts yet\n', 'node_modules/.keep': '' })
          yield* git('add', 'README.md')
          yield* git('commit', '-q', '-m', 'before charts')

          const before = yield* (yield* charts(root)).atBase('main')

          expect(before.charts).toEqual([])

          yield* writeTree(root, {
            'scripts/models-chart.ts': 'export {}\n',
            'lamp.chart.ts': 'export {}\n',
            'stand-in.mjs': `console.log(${JSON.stringify(JSON.stringify([named('lamp.chart.ts', working)]))})\n`
          })
          yield* git('add', 'scripts', 'lamp.chart.ts', 'stand-in.mjs')
          yield* git('commit', '-q', '-m', 'charts')

          const branchedAt = yield* git('rev-parse', 'HEAD')

          yield* git('checkout', '-q', '-b', 'feature')
          yield* writeTree(root, { 'other.txt': 'change\n' })
          yield* git('add', 'other.txt')
          yield* git('commit', '-q', '-m', 'feature work')

          // Main moves on after the branch left it: the before side is where the branch left it.
          yield* git('checkout', '-q', 'main')
          yield* writeTree(root, { 'stand-in.mjs': 'console.log("[]")\n' })
          yield* git('commit', '-q', '-am', 'main moves on')
          yield* git('checkout', '-q', 'feature')

          // Another worktree whose folder is gone: a successful run leaves its record alone.
          const elsewhere = join(root, 'elsewhere')
          yield* git('worktree', 'add', '-q', '--detach', elsewhere, 'main')
          yield* Effect.promise(() => rm(elsewhere, { recursive: true, force: true }))

          const base = yield* (yield* charts(root)).atBase('main')

          expect(base.commit).toBe(branchedAt)
          expect(base.charts).toEqual([named('lamp.chart.ts', working)])
          expect((yield* git('worktree', 'list')).split('\n')).toHaveLength(2)
          expect(yield* git('worktree', 'list')).toContain('elsewhere')
          expect(existsSync(join(root, 'node_modules', '.keep'))).toBe(true)
        })
      ),
    60_000
  )

  it.live(
    'cleans up when the base run fails, and names what failed',
    () =>
      withFolder(root =>
        Effect.gen(function* () {
          const git = yield* repository(
            root,
            'console.error("starting")\nconsole.error("boom")\nprocess.exit(1)\n'
          )

          const commit = yield* git('rev-parse', 'HEAD')

          const failure = yield* Effect.flip((yield* charts(root)).atBase('main'))

          expect(failure).toBeInstanceOf(ModelsChartBaseError)
          expect(failure.message).toBe(`models:chart --json at ${commit.slice(0, 8)} failed: boom`)
          expect(yield* leftovers(root, git)).toEqual({ worktrees: 0, folders: [] })
          expect(existsSync(join(root, 'node_modules', '.keep'))).toBe(true)
        })
      ),
    60_000
  )

  it.live(
    "cleans up when the base's install fails, and names it",
    () =>
      withFolder(root =>
        Effect.gen(function* () {
          const git = yield* repository(root, 'console.log("[]")\n')

          yield* writeTree(root, {
            'install.mjs': 'console.error("store miss")\nprocess.exit(1)\n'
          })
          yield* git('add', 'install.mjs')
          yield* git('commit', '-q', '-m', 'install fails')

          const failure = yield* Effect.flip((yield* charts(root)).atBase('feature'))

          expect(failure.message).toBe('pnpm install at the base failed: store miss')
          expect(yield* leftovers(root, git)).toEqual({ worktrees: 0, folders: [] })
        })
      ),
    60_000
  )

  it.live(
    'installs nothing at a base with no chart',
    () =>
      withFolder(root =>
        Effect.gen(function* () {
          const git = yield* repository(root, 'console.log("[]")\n')

          yield* git('checkout', '-q', 'main')
          yield* git('rm', '-q', 'lamp.chart.ts')
          yield* writeTree(root, {
            'install.mjs': 'console.error("installed")\nprocess.exit(1)\n',
            'node_modules/hidden.chart.ts': 'export {}\n'
          })
          yield* git('add', 'install.mjs')
          yield* git('commit', '-q', '-m', 'no chart yet')

          const base = yield* (yield* charts(root)).atBase('main')

          expect(base.charts).toEqual([])
          expect(yield* leftovers(root, git)).toEqual({ worktrees: 0, folders: [] })
        })
      ),
    60_000
  )

  it('puts the base worktree in a hidden folder of the checkout', () => {
    expect(defaultTemporaryRoot('/repo')).toBe('/repo/.models-chart')
  })

  // The stand-in base run writes where it ran; no `temporaryRoot`, so the default is used.
  it.live(
    'runs the base in .models-chart/ of the checkout, and removes the folder once empty',
    () =>
      withFolder(root =>
        Effect.gen(function* () {
          const ranIn = join(root, 'ran-in')

          const git = yield* repository(
            root,
            `import { writeFileSync } from "node:fs"\nwriteFileSync(${JSON.stringify(ranIn)}, process.cwd())\nconsole.log("[]")\n`
          )

          yield* (yield* defaultCharts(root)).atBase('main')

          const folder = yield* Effect.promise(() => readFile(ranIn, 'utf8'))

          expect(dirname(folder)).toBe(
            join(yield* Effect.promise(() => realpath(root)), '.models-chart')
          )
          expect(basename(folder)).toMatch(/^models-chart-/u)
          expect(existsSync(join(root, '.models-chart'))).toBe(false)
          expect((yield* git('worktree', 'list')).split('\n')).toHaveLength(1)
        })
      ),
    60_000
  )

  // One worktree locked by a process that has exited (a run killed before its cleanup), one by a
  // process still running (this one, as another run would be).
  it.live(
    "removes the worktrees killed runs left, and keeps a running one's and its folder",
    () =>
      withFolder(root =>
        Effect.gen(function* () {
          const git = yield* repository(root, 'console.log("[]")\n')
          const folder = join(root, '.models-chart')
          const exited = spawnSync(process.execPath, ['-e', '0']).pid

          const lockedBy = (pid: number, name: string) =>
            git(
              'worktree',
              'add',
              '-q',
              '--detach',
              '--lock',
              '--reason',
              worktreeLockReason(pid),
              join(folder, name),
              'main'
            )

          yield* lockedBy(exited, 'models-chart-killed')
          yield* lockedBy(process.pid, 'models-chart-running')

          yield* (yield* defaultCharts(root)).atBase('main')

          const worktrees = yield* git('worktree', 'list')

          expect(worktrees).not.toContain('models-chart-killed')
          expect(worktrees).toContain('models-chart-running')
          expect(yield* Effect.promise(() => readdir(folder))).toEqual(['models-chart-running'])

          yield* git(
            'worktree',
            'remove',
            '--force',
            '--force',
            join(folder, 'models-chart-running')
          )
        })
      ),
    60_000
  )

  // A failing post-checkout hook makes `git worktree add` fail after it registered the worktree.
  it.live(
    'cleans up a worktree whose creation failed halfway',
    () =>
      withFolder(root =>
        Effect.gen(function* () {
          const git = yield* repository(root, 'console.log("[]")\n')
          const hook = join(root, '.git', 'hooks', 'post-checkout')

          yield* writeTree(root, { '.git/hooks/post-checkout': '#!/bin/sh\nexit 1\n' })
          yield* Effect.promise(() => chmod(hook, 0o755))

          const failure = yield* Effect.flip((yield* charts(root)).atBase('main'))

          expect(failure.message).toMatch(/^git worktree failed: /u)
          expect(yield* leftovers(root, git)).toEqual({ worktrees: 0, folders: [] })
        })
      ),
    60_000
  )

  // A file where Git keeps its worktrees makes `git worktree add` fail before it makes anything.
  it.live(
    'removes its temporary folder when the worktree was never made',
    () =>
      withFolder(root =>
        Effect.gen(function* () {
          const git = yield* repository(root, 'console.log("[]")\n')

          yield* writeTree(root, { '.git/worktrees': 'not a folder\n' })

          const failure = yield* Effect.flip((yield* charts(root)).atBase('main'))

          expect(failure.message).toMatch(/^git worktree failed: /u)
          expect((yield* leftovers(root, git)).folders).toEqual([])
        })
      ),
    60_000
  )

  // A base run past its limits is killed, named for which limit, and cleaned up like any failure.
  it.live(
    'kills a base run that prints too much or takes too long, and cleans up',
    () =>
      withFolder(root =>
        Effect.gen(function* () {
          const git = yield* repository(
            root,
            'console.error("drawing")\nconsole.log("x".repeat(1000))\nsetTimeout(() => console.log("[]"), 10_000)\n'
          )

          const commit = (yield* git('rev-parse', 'HEAD')).slice(0, 8)

          const loud = yield* Effect.flip(
            (yield* charts(root, { maxOutputBytes: 100 })).atBase('main')
          )

          expect(loud.message).toBe(
            `models:chart --json at ${commit} failed: it printed more than 100 bytes`
          )

          const slow = yield* Effect.flip(
            (yield* charts(root, { timeoutMs: 500, maxOutputBytes: 1 << 20 })).atBase('main')
          )

          expect(slow.message).toBe(
            `models:chart --json at ${commit} failed: no result within 0.5 s`
          )
          expect(yield* leftovers(root, git)).toEqual({ worktrees: 0, folders: [] })
        })
      ),
    60_000
  )
})
