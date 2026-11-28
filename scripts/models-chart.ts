/**
 * State charts for PR descriptions (`pnpm models:chart [--base <ref>]`;
 * `docs/adr/0017-state-charts-in-pr-descriptions.md`).
 *
 * Imports every `*.chart.ts` in the checkout (each exports `chart`, a `StateChart` from
 * `@yolk-sdk/model-testing/chart` or `/tla`) and prints Markdown for the PR description: a before
 * and after Mermaid chart per changed chart, with a shortest path into each red state, or "No state
 * chart changed.".
 *
 * The before side is the merge base of `<ref>` (default `origin/main`) and `HEAD`, checked out in a
 * temporary worktree under `.models-chart/` in the checkout (gitignored and hidden, on the store's
 * filesystem so the offline install links from it). A base with no `*.chart.ts` (or from before
 * this script) has no charts: nothing is installed or run there. Otherwise the base gets its own
 * `pnpm install --frozen-lockfile --prefer-offline --ignore-scripts` and runs its own `--json`
 * mode. The worktree is removed whatever happens, its creation included, and `.models-chart/` with
 * it once empty (another run's worktree keeps it). Each worktree is locked with its run's pid, so
 * one a killed run left (Ctrl-C) is removed by the next run. Nothing else is written in the
 * working tree, which is drawn as it is: run it on a clean checkout of the head the PR shows.
 * Ported from o-o's `cli/models-chart/`.
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { glob, mkdir, mkdtemp, realpath, rm, rmdir } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { Console, Context, Data, Effect, Layer, Option, Result, Schema } from 'effect'
import {
  brokenPathsMarkdown,
  chartChangeMermaid,
  chartMermaid,
  StateChart,
  watchedChange
} from '@yolk-sdk/model-testing/chart'

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------

export type ModelsChartCommand =
  | { readonly _tag: 'Help' }
  /** The charts that changed since `base`, as Markdown for a PR description. */
  | { readonly _tag: 'Change'; readonly base: string }
  /** This checkout's charts as JSON: how a run reads the charts of its base commit. */
  | { readonly _tag: 'Json' }

export const ModelsChartCommand = Data.taggedEnum<ModelsChartCommand>()

export class ModelsChartUsageError extends Data.TaggedError('ModelsChartUsageError')<{
  readonly message: string
}> {}

export class ModelsChartReadError extends Data.TaggedError('ModelsChartReadError')<{
  readonly message: string
}> {}

export class ModelsChartBaseError extends Data.TaggedError('ModelsChartBaseError')<{
  readonly message: string
}> {}

export const defaultChartBase = 'origin/main'

export const modelsChartUsage = [
  'Usage: pnpm models:chart [--base <ref>]',
  '',
  'Draws every state chart (`**/*.chart.ts`) on this branch and where it left <ref> (default',
  `${defaultChartBase}; fetch it first), and prints, as Markdown for the PR description, a before`,
  'and after Mermaid chart for each one that changed. Prints "No state chart changed." otherwise.',
  'Draws this working tree as it is: run it on a clean checkout of the head the PR shows.',
  'See packages/model-testing/README.md, "State charts".'
].join('\n')

const ParsedValues = Schema.Struct({
  help: Schema.optional(Schema.Boolean),
  base: Schema.optional(Schema.String),
  json: Schema.optional(Schema.Boolean)
})

// The part of a `node:util` `parseArgs` error that is safe to read: its Node error code.
const decodeParseArgsFailure = Schema.decodeUnknownOption(Schema.Struct({ code: Schema.String }))

// Node's own messages quote the argument; never echo it.
const parseArgsErrorMessage = (error: unknown) => {
  switch (Option.getOrUndefined(decodeParseArgsFailure(error))?.code) {
    case 'ERR_PARSE_ARGS_UNKNOWN_OPTION':
      return 'Unknown option'
    case 'ERR_PARSE_ARGS_UNEXPECTED_POSITIONAL':
      return 'Unexpected argument (options take --name value)'
    case 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE':
      return 'An option is missing its value or does not take one'
    default:
      return 'Invalid arguments'
  }
}

/** Parses CLI arguments (after `node <script>`): `--help`, `--base <ref>` or `--json`. */
export const parseModelsChartArgs = (argv: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    // pnpm forwards a literal `--` when invoked as `pnpm models:chart -- ...`.
    const args = argv[0] === '--' ? argv.slice(1) : [...argv]

    const parsed = yield* Effect.try({
      try: () =>
        parseArgs({
          args,
          strict: true,
          allowPositionals: false,
          options: {
            help: { type: 'boolean', short: 'h' },
            base: { type: 'string' },
            json: { type: 'boolean' }
          }
        }).values,
      catch: error =>
        new ModelsChartUsageError({
          message: `${parseArgsErrorMessage(error)}\n\n${modelsChartUsage}`
        })
    })

    const values = yield* Schema.decodeUnknownEffect(ParsedValues)(parsed).pipe(
      Effect.mapError(() => new ModelsChartUsageError({ message: modelsChartUsage }))
    )

    if (values.help === true) return ModelsChartCommand.Help() satisfies ModelsChartCommand

    if (values.json === true && values.base !== undefined)
      return yield* new ModelsChartUsageError({
        message: `--json draws this checkout only; it takes no --base\n\n${modelsChartUsage}`
      })

    if (values.json === true) return ModelsChartCommand.Json() satisfies ModelsChartCommand

    const base = values.base ?? defaultChartBase

    if (base.trim() === '' || base.startsWith('-'))
      return yield* new ModelsChartUsageError({
        message: `--base takes a Git ref\n\n${modelsChartUsage}`
      })

    return ModelsChartCommand.Change({ base }) satisfies ModelsChartCommand
  })

// ---------------------------------------------------------------------------------------------
// The report (pure)
// ---------------------------------------------------------------------------------------------

/** A chart and the repository-relative path of the `*.chart.ts` file that draws it. */
export const NamedChart = Schema.Struct({ path: Schema.String, chart: StateChart })

export type NamedChart = typeof NamedChart.Type

export const NamedCharts = Schema.Array(NamedChart)

/** The charts at the commit a branch left its base from. */
export type BaseCharts = { readonly commit: string; readonly charts: ReadonlyArray<NamedChart> }

// For a report that draws a chart; one with only notes (no picture changed) needs none.
const legend = [
  'Generated by `pnpm models:chart`. Thick arrows: the steps this change removed (Before) and',
  "added (After). Red: a state that breaks the model's promise."
].join(' ')

/**
 * A shortest way into each red state the chart reaches; for a changed chart, also the red states
 * the change makes unreachable (read from what each side reached, which every base records).
 */
const brokenPaths = (after: StateChart, before?: StateChart) => {
  const reachable = brokenPathsMarkdown(after)

  const gone = (before?.states ?? [])
    .filter(
      state =>
        state.broken && before?.reached.includes(state.key) && !after.reached.includes(state.key)
    )
    .map(state => state.name)

  return [
    ...(reachable.length === 0
      ? []
      : [`Shortest way into each red state:\n\n${reachable.join('\n')}`]),
    ...(gone.length === 0 ? [] : [`No longer reached: ${gone.join(', ')}.`])
  ]
}

/**
 * What changed that the picture does not show: the chart's title (its heading), and the red states
 * it now watches for, or no longer does, that its side never reaches (`watchedChange`). Names hold
 * commas, so they are joined by semicolons.
 */
const notes = (before: StateChart, after: StateChart) => {
  const { added, removed } = watchedChange(before, after)

  return [
    ...(before.title === after.title ? [] : [`Renamed from "${before.title}".`]),
    ...(added.length === 0 ? [] : [`Now also watches for, never reached: ${added.join('; ')}.`]),
    ...(removed.length === 0 ? [] : [`No longer watches for: ${removed.join('; ')}.`])
  ]
}

/**
 * One chart's section, and whether it draws a picture; undefined when its picture and its notes
 * (`notes`) are the same. A chart whose picture is the same is not drawn: its notes stand alone.
 */
const chartSection = (
  path: string,
  before: NamedChart | undefined,
  after: NamedChart | undefined,
  base: string
) => {
  if (after === undefined)
    return before === undefined
      ? undefined
      : { text: `### ${before.chart.title}\n\nRemoved: \`${path}\`.`, drawn: false }

  const heading = `### ${after.chart.title}`

  if (before === undefined)
    return {
      text: [
        heading,
        `New chart: \`${path}\`.`,
        chartMermaid(after.chart),
        ...brokenPaths(after.chart)
      ].join('\n\n'),
      drawn: true
    }

  const change = chartChangeMermaid(before.chart, after.chart)
  const source = `From \`${path}\`, at \`${base.slice(0, 8)}\` and on this branch.`
  const noteLines = notes(before.chart, after.chart)

  if (change === undefined)
    return noteLines.length === 0
      ? undefined
      : {
          text: [heading, `${source} The picture is the same.`, ...noteLines].join('\n\n'),
          drawn: false
        }

  const text = change.focused
    ? [
        heading,
        `${source} Only the states the change touches are drawn.`,
        change.mermaid,
        ...brokenPaths(after.chart, before.chart),
        ...noteLines,
        `<details><summary>The whole chart, after</summary>\n\n${chartMermaid(after.chart)}\n\n</details>`
      ].join('\n\n')
    : [
        heading,
        source,
        change.mermaid,
        ...brokenPaths(after.chart, before.chart),
        ...noteLines
      ].join('\n\n')

  return { text, drawn: true }
}

/** The PR description's "State charts" section, or a line saying no chart changed. */
export const chartsReport = (base: BaseCharts, head: ReadonlyArray<NamedChart>) => {
  const before = new Map(base.charts.map(named => [named.path, named]))
  const after = new Map(head.map(named => [named.path, named]))
  const paths = [...new Set([...before.keys(), ...after.keys()])].sort()

  const sections = paths.flatMap(path => {
    const section = chartSection(path, before.get(path), after.get(path), base.commit)

    return section === undefined ? [] : [section]
  })

  return sections.length === 0
    ? 'No state chart changed.'
    : [
        '## State charts',
        ...(sections.some(section => section.drawn) ? [legend] : []),
        ...sections.map(section => section.text)
      ].join('\n\n')
}

// ---------------------------------------------------------------------------------------------
// Checkouts
// ---------------------------------------------------------------------------------------------

/** Where charts are drawn: this checkout, and the commit the branch left its base at. */
export class ChartCheckouts extends Context.Service<
  ChartCheckouts,
  {
    /** Every chart in this checkout (`**` `/*.chart.ts`, each exporting `chart`). */
    readonly here: Effect.Effect<ReadonlyArray<NamedChart>, ModelsChartReadError>
    /**
     * The charts at the merge base of `base` and `HEAD`, drawn by that commit's own code; none
     * when that commit has no `pnpm models:chart`.
     */
    readonly atBase: (base: string) => Effect.Effect<BaseCharts, ModelsChartBaseError>
  }
>()('@yolk-scripts/ChartCheckouts') {}

export const runModelsChart = (base: string) =>
  Effect.gen(function* () {
    const checkouts = yield* ChartCheckouts
    const head = yield* checkouts.here
    const baseCharts = yield* checkouts.atBase(base)

    return chartsReport(baseCharts, head)
  })

export const chartsJson = Effect.gen(function* () {
  const checkouts = yield* ChartCheckouts

  return JSON.stringify(yield* checkouts.here)
})

// Directories never searched for charts, as for `pnpm models:check`: hidden ones, installed
// packages, and build or test output.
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

const toRepositoryPath = (path: string) => path.split(/[\\/]/).join('/')

const ChartModule = Schema.Struct({ chart: StateChart })

/** Every `*.chart.ts` under `root`, repository-relative and sorted. */
const chartPathsAt = (root: string) =>
  Effect.tryPromise({
    try: () => Array.fromAsync(glob('**/*.chart.ts', { cwd: root, exclude: isSkippedDirectory })),
    catch: () => new ModelsChartReadError({ message: 'could not search for *.chart.ts files' })
  }).pipe(Effect.map(paths => paths.map(toRepositoryPath).sort()))

/** Imports every `*.chart.ts` under `root`: each draws its chart when imported. */
const chartsAt = (root: string) =>
  Effect.gen(function* () {
    const paths = yield* chartPathsAt(root)

    return yield* Effect.forEach(paths, path =>
      Effect.tryPromise({
        try: (): Promise<unknown> => import(pathToFileURL(join(root, path)).href),
        catch: error =>
          new ModelsChartReadError({
            message: `could not draw ${path}: ${error instanceof Error ? error.message : 'it threw'}`
          })
      }).pipe(
        Effect.flatMap(module =>
          Schema.decodeUnknownEffect(ChartModule)(module).pipe(
            Effect.mapError(
              () => new ModelsChartReadError({ message: `${path} exports no chart (a StateChart)` })
            )
          )
        ),
        Effect.map(({ chart }) => ({ path, chart }))
      )
    )
  })

/** How long a child (git, pnpm, or `--json` at the base) may run, and how much it may print. */
type ChildLimits = { readonly timeoutMs: number; readonly maxOutputBytes: number }

// Past five minutes a child is stuck; 64 MiB is far more than any chart prints.
const childLimits: ChildLimits = { timeoutMs: 5 * 60_000, maxOutputBytes: 64 * 1024 * 1024 }

/** Runs `file`; a failure is reported as `name` failed, with the last line it printed. */
const run = (
  limits: ChildLimits,
  name: string,
  file: string,
  args: ReadonlyArray<string>,
  cwd: string
) =>
  Effect.callback<string, ModelsChartBaseError>(resume => {
    const child = execFile(
      file,
      [...args],
      { cwd, timeout: limits.timeoutMs, maxBuffer: limits.maxOutputBytes },
      (error, stdout, stderr) => {
        const printed = stderr
          .split('\n')
          .map(line => line.trim())
          .findLast(line => line !== '')

        // Node kills the child past `maxBuffer` too, so that case is told apart from a timeout.
        const killedFor =
          error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
            ? `it printed more than ${limits.maxOutputBytes} bytes`
            : error?.killed === true
              ? `no result within ${limits.timeoutMs / 1000} s`
              : undefined

        const reason = killedFor ?? printed ?? error?.message

        resume(
          error === null
            ? Effect.succeed(stdout)
            : Effect.fail(new ModelsChartBaseError({ message: `${name} failed: ${reason}` }))
        )
      }
    )

    return Effect.sync(() => {
      child.kill()
    })
  })

const git = (root: string, args: ReadonlyArray<string>) =>
  run(childLimits, `git ${args[0] ?? ''}`, 'git', args, root).pipe(
    Effect.map(output => output.trim())
  )

/** Cleanup that must not fail: what it cannot remove stays, and the run goes on. */
const bestEffort = <A, E>(effect: Effect.Effect<A, E>) => effect.pipe(Effect.ignore)

/** The commands the base's worktree runs: an install from the store, then its own `--json`. */
export type BaseCommands = {
  readonly install: { readonly file: string; readonly args: ReadonlyArray<string> }
  readonly json: { readonly file: string; readonly args: ReadonlyArray<string> }
}

/**
 * The base's dependencies come from pnpm's store (`--prefer-offline`, no lifecycle scripts), so its
 * workspace packages resolve to the base's own code; its charts then run through the base's own
 * `scripts/models-chart.ts --json`.
 */
const defaultBaseCommands = (root: string): BaseCommands => ({
  install: {
    file: 'pnpm',
    args: ['install', '--frozen-lockfile', '--prefer-offline', '--ignore-scripts', '--silent']
  },
  json: {
    file: process.execPath,
    args: [
      join(root, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
      'scripts/models-chart.ts',
      '--json'
    ]
  }
})

/**
 * The lock reason of a base worktree: the process that made it, so a later run can tell one left
 * by a run that was killed (Ctrl-C, a closed terminal) from one a run still uses.
 */
export const worktreeLockReason = (pid: number) => `models:chart pid ${pid}`

const lockReasonPattern = /^models:chart pid (\d+)$/u

/** Whether process `pid` exists: signal 0 checks without sending; `EPERM` means it does. */
// A pid from another pid namespace (a devcontainer sharing the checkout) reads as gone, so a run
// there could lose its worktree to a run here; charts are drawn from one host.
export const processRunning = (pid: number) => {
  const probe = Result.try(() => process.kill(pid, 0))

  return (
    Result.isSuccess(probe) ||
    !(probe.failure instanceof Error && 'code' in probe.failure && probe.failure.code === 'ESRCH')
  )
}

/**
 * The base worktrees under `temporaryRoot` in `git worktree list --porcelain` whose run is gone:
 * locked with `worktreeLockReason` by a pid `running` says no longer exists. Worktrees of a run
 * still going, and any other worktree, are left alone.
 */
export const staleBaseWorktrees = (
  porcelain: string,
  temporaryRoot: string,
  running: (pid: number) => boolean
) =>
  porcelain.split(/\n\s*\n/u).flatMap(block => {
    const lines = block.split('\n')
    const path = lines.find(line => line.startsWith('worktree '))?.slice('worktree '.length)
    const reason = lines.find(line => line.startsWith('locked '))?.slice('locked '.length)
    const pid = reason === undefined ? undefined : lockReasonPattern.exec(reason)?.[1]

    return path !== undefined &&
      pid !== undefined &&
      resolve(dirname(path)) === resolve(temporaryRoot) &&
      !running(Number(pid))
      ? [path]
      : []
  })

/**
 * Removes a base worktree and its folder. `git worktree remove` deletes the folder and its record
 * (twice `--force`: the worktree is locked); the `rm` after it is for a folder Git never made a
 * worktree of.
 */
const removeBaseWorktree = (root: string, folder: string) =>
  bestEffort(git(root, ['worktree', 'remove', '--force', '--force', folder])).pipe(
    Effect.andThen(
      bestEffort(
        Effect.tryPromise({
          try: () => rm(folder, { recursive: true, force: true }),
          catch: () => new ModelsChartBaseError({ message: `could not remove ${folder}` })
        })
      )
    )
  )

/**
 * Removes the base worktrees killed runs left under `temporaryRoot` (`staleBaseWorktrees`): a run
 * interrupted before its cleanup ran leaves its worktree, which the next run clears.
 */
const removeStaleBaseWorktrees = (root: string, temporaryRoot: string) =>
  bestEffort(
    Effect.gen(function* () {
      // Git records a worktree's real path; no folder yet means nothing to remove.
      const folder = yield* Effect.tryPromise(() => realpath(temporaryRoot))
      const porcelain = yield* git(root, ['worktree', 'list', '--porcelain'])

      yield* Effect.forEach(
        staleBaseWorktrees(porcelain, folder, processRunning),
        stale => removeBaseWorktree(root, stale),
        { discard: true }
      )
    })
  )

/**
 * Checks the merge base out in a temporary worktree, installs its dependencies, runs its own
 * `scripts/models-chart.ts --json` there, and removes the worktree and its folder whatever
 * happened, the worktree's creation included. The worktree is locked with this process's pid
 * (`worktreeLockReason`); a run killed before it removed its worktree leaves it, and the next run
 * removes it first.
 */
const chartsAtBase = (
  root: string,
  temporaryRoot: string,
  limits: ChildLimits,
  commands: BaseCommands,
  base: string
) =>
  Effect.gen(function* () {
    const commit = yield* git(root, ['merge-base', base, 'HEAD'])

    yield* removeStaleBaseWorktrees(root, temporaryRoot)

    const charts = yield* Effect.acquireUseRelease(
      Effect.tryPromise({
        try: async () => {
          await mkdir(temporaryRoot, { recursive: true })

          return await mkdtemp(join(temporaryRoot, 'models-chart-'))
        },
        catch: () => new ModelsChartBaseError({ message: 'could not make a temporary folder' })
      }),
      folder =>
        Effect.gen(function* () {
          yield* git(root, [
            'worktree',
            'add',
            '--detach',
            '--lock',
            '--reason',
            worktreeLockReason(process.pid),
            folder,
            commit
          ])

          // A base from before `pnpm models:chart`, or with no chart yet, has no charts: no
          // install.
          if (!existsSync(join(folder, 'scripts', 'models-chart.ts')))
            return [] satisfies ReadonlyArray<NamedChart>

          const basePaths = yield* chartPathsAt(folder).pipe(
            Effect.mapError(error => new ModelsChartBaseError({ message: error.message }))
          )

          if (basePaths.length === 0) return [] satisfies ReadonlyArray<NamedChart>

          yield* run(
            limits,
            'pnpm install at the base',
            commands.install.file,
            commands.install.args,
            folder
          )

          const output = yield* run(
            limits,
            `models:chart --json at ${commit.slice(0, 8)}`,
            commands.json.file,
            commands.json.args,
            folder
          )

          return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(NamedCharts))(
            output.trim()
          ).pipe(
            Effect.mapError(
              () => new ModelsChartBaseError({ message: `the base's charts did not decode` })
            )
          )
        }),
      folder => removeBaseWorktree(root, folder)
    )

    return { commit, charts }
  })

/**
 * Where the base's worktree goes by default: a hidden, gitignored folder in the checkout. Chart
 * discovery and `pnpm models:check` skip hidden folders, and it sits on the checkout's filesystem,
 * where pnpm's store usually is, so the offline install links from the store instead of
 * downloading (a system temporary folder is often a tmpfs, with a store of its own).
 */
export const defaultTemporaryRoot = (root: string) => join(root, '.models-chart')

/**
 * Charts drawn in the checkout at `root` and, for the base, in a worktree in a folder made under
 * `temporaryRoot` (`defaultTemporaryRoot` by default). `timeoutMs` (five minutes) and
 * `maxOutputBytes` (64 MiB) bound each child; `commands` replaces the base's install and `--json`
 * run (tests).
 */
export const ModelsChartAt = (
  root: string,
  options: {
    readonly temporaryRoot?: string
    readonly timeoutMs?: number
    readonly maxOutputBytes?: number
    readonly commands?: BaseCommands
  } = {}
) =>
  Layer.succeed(
    ChartCheckouts,
    ChartCheckouts.of({
      here: chartsAt(root),
      atBase: base =>
        chartsAtBase(
          root,
          options.temporaryRoot ?? defaultTemporaryRoot(root),
          {
            timeoutMs: options.timeoutMs ?? childLimits.timeoutMs,
            maxOutputBytes: options.maxOutputBytes ?? childLimits.maxOutputBytes
          },
          options.commands ?? defaultBaseCommands(root),
          base
        ).pipe(
          // The default folder goes once empty; another run's worktree in it keeps it.
          Effect.ensuring(
            options.temporaryRoot === undefined
              ? bestEffort(Effect.tryPromise(() => rmdir(defaultTemporaryRoot(root))))
              : Effect.void
          )
        )
    })
  )

// This file is `scripts/models-chart.ts`: the repository root is one level up.
const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), '..')

export const ModelsChartLive = ModelsChartAt(repositoryRoot)

// ---------------------------------------------------------------------------------------------
// CLI boundary
// ---------------------------------------------------------------------------------------------

const exitWithError = (message: string) =>
  Console.error(message).pipe(
    Effect.andThen(
      Effect.sync(() => {
        process.exitCode = 1
      })
    )
  )

/** The whole CLI for `argv` (after `node <script>`), every typed failure reported and handled. */
export const modelsChartCli = (argv: ReadonlyArray<string>): Effect.Effect<void> =>
  parseModelsChartArgs(argv).pipe(
    Effect.flatMap(command =>
      ModelsChartCommand.$match(command, {
        Help: () => Console.log(modelsChartUsage),
        Json: () => chartsJson.pipe(Effect.flatMap(Console.log)),
        Change: ({ base }) => runModelsChart(base).pipe(Effect.flatMap(Console.log))
      })
    ),
    Effect.provide(ModelsChartLive),
    Effect.catchTags({
      ModelsChartUsageError: error => exitWithError(error.message),
      ModelsChartReadError: error => exitWithError(`models:chart: ${error.message}`),
      ModelsChartBaseError: error => exitWithError(`models:chart: ${error.message}`)
    })
  )

const invokedAsCli = (): boolean => {
  const invoked = process.argv[1]

  return invoked !== undefined && resolve(invoked) === fileURLToPath(import.meta.url)
}

if (invokedAsCli()) {
  // Every typed failure is handled above; this catches only a defect (a bug in this script).
  Effect.runPromise(modelsChartCli(process.argv.slice(2))).catch(error => {
    console.error('models:chart failed unexpectedly:', error)
    process.exitCode = 1
  })
}
