import { accessSync, chmodSync, constants, existsSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { Data, Result } from 'effect'

/**
 * How to run everystate, the TLA+ model checker: shared by `pnpm models:check`
 * (`scripts/check-formal-models.ts`) and the TLA+ state charts (`tla.ts`).
 */

/**
 * The environment the checker selection reads (`EVERYSTATE_BINARY`, and `EVERYSTATE_TESTS` for
 * `checkerTestsSkipped`).
 */
export type EverystateEnvironment = Readonly<Record<string, string | undefined>>

/**
 * Which everystate program runs a configuration. everystate's launcher
 * (`node_modules/everystate/bin/everystate.mjs`) starts its native checker with `spawnSync` and
 * forwards no signal to it, so killing the launcher at the time limit or on interruption would
 * leave the checker running. The native checker therefore always runs directly; the launcher runs
 * only when there is no native checker, and then runs everystate's WebAssembly build in its own
 * process, so killing it stops the check.
 */
export type EverystateChecker = Data.TaggedEnum<{
  /** A native checker, run directly: `EVERYSTATE_BINARY`, or this platform's prebuilt binary. */
  Native: { readonly file: string }
  /** No native checker for this platform: the launcher runs the WebAssembly build in-process. */
  Wasm: { readonly launcher: string }
  /** A native checker exists but cannot be run. */
  Unusable: { readonly message: string }
}>

export const EverystateChecker = Data.taggedEnum<EverystateChecker>()

// `accessSync` throws when the file is not executable.
const isExecutable = (file: string) =>
  Result.isSuccess(Result.try(() => accessSync(file, constants.X_OK)))

/**
 * `EVERYSTATE_BINARY` as the file to run. A relative path is resolved against the working directory
 * (the repository root under `pnpm models:check`) before it is checked, since each configuration
 * runs in its model's folder. A bare name is refused rather than looked up on `PATH`: the variable
 * names a file.
 */
const everystateOverride = (override: string): EverystateChecker => {
  if (basename(override) === override) {
    return EverystateChecker.Unusable({
      message:
        `EVERYSTATE_BINARY (${override}) is a bare name, not a path; set it to the checker's ` +
        'absolute path, or a path relative to where the command runs (the repository root for pnpm)'
    })
  }

  const file = resolve(override)

  return isExecutable(file)
    ? EverystateChecker.Native({ file })
    : EverystateChecker.Unusable({
        message: `EVERYSTATE_BINARY (${file}) is not an executable file`
      })
}

/**
 * Selects the checker as the launcher would, without running the launcher in front of a native
 * checker: `EVERYSTATE_BINARY` from `environment` when set (the launcher's override; resolved to
 * an absolute path, bare names refused), else the prebuilt binary beside the `launcher` for this
 * platform, made executable when installed without its executable bit (the launcher repairs it the
 * same way), else the WebAssembly build through the launcher.
 */
export const everystateChecker = (
  launcher: string,
  environment: EverystateEnvironment
): EverystateChecker => {
  const override = environment['EVERYSTATE_BINARY']

  if (override !== undefined && override !== '') return everystateOverride(override)

  const native = join(
    dirname(launcher),
    '..',
    'native',
    `${process.platform}-${process.arch}`,
    process.platform === 'win32' ? 'everystate.exe' : 'everystate'
  )

  if (!existsSync(native)) return EverystateChecker.Wasm({ launcher })

  // Reported below when it fails: the checker is still not executable.
  if (!isExecutable(native)) Result.try(() => chmodSync(native, 0o755))

  return isExecutable(native)
    ? EverystateChecker.Native({ file: native })
    : EverystateChecker.Unusable({
        message:
          `everystate's native checker (${native}) is not executable ` +
          'and could not be made executable'
      })
}

/**
 * The launcher under `root`'s `node_modules` (the repository's pinned `everystate`). The package
 * `exports` map hides it from module resolution, so it runs by path.
 */
export const everystateLauncher = (root: string) =>
  join(root, 'node_modules', 'everystate', 'bin', 'everystate.mjs')

/**
 * Whether `environment` skips the tests that run everystate (`*.checker.test.ts`):
 * `EVERYSTATE_TESTS=skip`, set by the publish workflow's job that holds the npm OIDC token. Those
 * tests run in its read-only `models` job instead (`pnpm test:checker`; ADR 0017). `dumpStateGraph`
 * refuses to run there.
 */
export const checkerTestsSkipped = (environment: EverystateEnvironment) =>
  environment['EVERYSTATE_TESTS'] === 'skip'

/** The tests that run everystate, as a Vitest glob. */
export const checkerTestFiles = '**/*.checker.test.ts'

/**
 * What a package's Vitest `exclude` adds for `environment`: the checker tests when
 * `checkerTestsSkipped`, else nothing. Left out when files are collected, a checker test is never
 * imported, so neither is the TLA+ chart it draws, which would run everystate on import
 * (`describe.skipIf` skips cases only after the file and its imports ran). Every package with a
 * `*.checker.test.ts` applies it in its `vitest.config.ts`; `scripts/test/checker-tests.test.ts`
 * checks that each one does.
 */
export const checkerTestExclude = (environment: EverystateEnvironment): ReadonlyArray<string> =>
  checkerTestsSkipped(environment) ? [checkerTestFiles] : []
