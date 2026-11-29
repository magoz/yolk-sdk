/**
 * Review findings ledger check (`pnpm findings:check`, part of `pnpm check`).
 *
 * Validates `docs/review-findings.md` (the rules are in that file): both tables well formed, every
 * category found in two or more PRs decided, a decision reopened by a finding from a later PR, and
 * every `promoted` decision citing a `pnpm` script, a lint rule `.oxlintrc.json` sets to error, or
 * a file that can hold a check. Pending promotions are listed on every run. The decisions are pure
 * (`review-findings-ledger.ts`); this file reads the repository and prints.
 */
import { existsSync } from 'node:fs'
import { glob, readFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { Console, Data, Effect, Schema } from 'effect'
import {
  checkFindingsLedger,
  findingsLedgerPath,
  type LedgerOutcome
} from './review-findings-ledger.ts'

class FindingsCheckReadError extends Data.TaggedError('FindingsCheckReadError')<{
  readonly message: string
}> {}

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const readText = (path: string) =>
  Effect.tryPromise({
    try: () => readFile(path, 'utf8'),
    catch: () => new FindingsCheckReadError({ message: `could not read ${path}` })
  })

const PackageManifest = Schema.Struct({
  scripts: Schema.optional(Schema.Record(Schema.String, Schema.String))
})

const RuleSeverity = Schema.Union([Schema.String, Schema.Number])

/** A rule's setting: a severity, or `[severity, ...options]`. */
const RuleSetting = Schema.Union([
  RuleSeverity,
  Schema.TupleWithRest(Schema.Tuple([RuleSeverity]), [Schema.Unknown])
])

const RuleTable = Schema.Record(Schema.String, RuleSetting)

const OxlintConfig = Schema.Struct({
  rules: Schema.optional(RuleTable),
  overrides: Schema.optional(Schema.Array(Schema.Struct({ rules: Schema.optional(RuleTable) })))
})

// Only error-level rules count as promotion evidence: `pnpm lint` fails on errors only.
const isError = (setting: typeof RuleSetting.Type) => {
  const severity = Schema.is(RuleSeverity)(setting) ? setting : setting[0]

  return severity === 'error' || severity === 'deny' || severity === 2
}

const decoded = <S extends Schema.Codec<unknown, unknown>>(schema: S, path: string) =>
  readText(join(repositoryRoot, path)).pipe(
    // `.oxlintrc.json` is JSONC: Oxlint reads whole-line `//` comments, which give reasons.
    Effect.map(text => text.replaceAll(/^\s*\/\/.*$/gm, '')),
    Effect.flatMap(text => Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(text)),
    Effect.mapError(() => new FindingsCheckReadError({ message: `could not decode ${path}` }))
  )

/** Rule ids `.oxlintrc.json` sets to error somewhere: at the top level or in an override. */
const errorLintRules = decoded(OxlintConfig, '.oxlintrc.json').pipe(
  Effect.map(config => {
    const tables = [config.rules ?? {}, ...(config.overrides ?? []).map(o => o.rules ?? {})]

    return new Set(
      tables.flatMap(table =>
        Object.entries(table).flatMap(([rule, setting]) => (isError(setting) ? [rule] : []))
      )
    )
  })
)

// Folders whose files never count as evidence: installed packages, build output, and hidden
// folders (reference clones, caches), except `.github`, whose workflows can hold a check.
const skippedFolders = new Set(['node_modules', 'dist'])

const isSkippedFolder = (name: string) =>
  skippedFolders.has(name) || (name.startsWith('.') && name !== '.github')

/**
 * Every file in the repository a cited path can name, repository-relative with `/`: a walk, so a
 * path outside the repository, into an installed package or into build output never matches.
 */
const repositoryFiles = Effect.tryPromise({
  try: async () => {
    const files = new Set<string>()

    // `**` skips dot folders, so `.github` is walked by its own pattern.
    const entries = glob(['**/*', '.github/**/*'], {
      cwd: repositoryRoot,
      withFileTypes: true,
      exclude: entry => entry.isDirectory() && isSkippedFolder(entry.name)
    })

    for await (const entry of entries)
      if (entry.isFile())
        files.add(relative(repositoryRoot, join(entry.parentPath, entry.name)).split(sep).join('/'))

    return files
  },
  catch: () => new FindingsCheckReadError({ message: 'could not list the repository files' })
})

export const runFindingsCheck: Effect.Effect<LedgerOutcome, FindingsCheckReadError> = Effect.gen(
  function* () {
    const ledgerFile = join(repositoryRoot, findingsLedgerPath)
    const ledger = existsSync(ledgerFile) ? yield* readText(ledgerFile) : undefined
    const manifest = yield* decoded(PackageManifest, 'package.json')

    const files = yield* repositoryFiles

    return checkFindingsLedger(ledger, {
      scripts: new Set(Object.keys(manifest.scripts ?? {})),
      fileExists: path => files.has(path),
      errorLintRules: yield* errorLintRules
    })
  }
)

const render = (outcome: LedgerOutcome) =>
  [
    ...(outcome.pending.length === 0
      ? []
      : [
          `Pending promotions (${findingsLedgerPath}):`,
          ...outcome.pending.map(line => `  ${line}`)
        ]),
    ...(outcome.problems.length === 0
      ? [`findings:check: ${findingsLedgerPath} is valid.`]
      : [
          `findings:check: ${findingsLedgerPath} has problems:`,
          ...outcome.problems.map(problem => `  ${problem}`)
        ])
  ].join('\n')

const exitFailed = Effect.sync(() => {
  process.exitCode = 1
})

export const findingsCheckCli: Effect.Effect<void> = runFindingsCheck.pipe(
  Effect.flatMap(outcome =>
    outcome.problems.length === 0
      ? Console.log(render(outcome))
      : Console.error(render(outcome)).pipe(Effect.andThen(exitFailed))
  ),
  Effect.catchTag('FindingsCheckReadError', error =>
    Console.error(`findings:check: ${error.message}`).pipe(Effect.andThen(exitFailed))
  )
)

const invokedAsCli = (): boolean => {
  const invoked = process.argv[1]

  return invoked !== undefined && resolve(invoked) === fileURLToPath(import.meta.url)
}

if (invokedAsCli()) {
  // Every typed failure is handled above; this catches only a defect (a bug in this script).
  Effect.runPromise(findingsCheckCli).catch(error => {
    console.error('findings:check failed unexpectedly:', error)
    process.exitCode = 1
  })
}
