/**
 * `pnpm test:pg`: the checkout's own disposable PostgreSQL for the DB suites
 * (`docs/adr/0018-local-test-database.md`) and the Next example's e2e (`pnpm test:e2e`,
 * `examples/next/e2e/AGENTS.md`).
 *
 * One container per checkout, named and labelled by the checkout's path, so worktrees side by side
 * each get their own and `down` never removes another's. Its data directory is tmpfs and
 * durability is off: a crash loses nothing a test needs, and every run builds its databases from
 * the schema anyway.
 *
 * - `up` (the default) starts the container or reuses it and waits until it answers.
 * - `down` removes it with its data.
 * - `run -- <command> [args...]` starts it, then runs the command with `YOLK_TEST_PG_URL` and
 *   `DATABASE_URL` naming its database (and `DATABASE_URL_UNPOOLED` unset), and exits with the
 *   command's code. Only this CLI sets `YOLK_TEST_PG_URL`, only for the child it starts, after
 *   checking the container is this checkout's; it is never written to an env file.
 *
 * It prints the container's name, never its URL.
 */
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:os'
import { dirname, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import {
  Console,
  Context,
  Data,
  Duration,
  Effect,
  Layer,
  Option,
  Predicate,
  Schedule
} from 'effect'

// ---------------------------------------------------------------------------------------------
// Container identity
// ---------------------------------------------------------------------------------------------

/**
 * pgvector on the PostgreSQL major the example app's Neon database runs, pinned by its multi-arch
 * index digest so a re-pushed tag cannot change what runs (in CI, beside the publish job). Bump the
 * digest with `docker buildx imagetools inspect pgvector/pgvector:pg17`.
 */
export const testPgImage =
  'pgvector/pgvector:pg17@sha256:b513c48566e4777cd3370451400000c78eda6a08131d68f4c31d4a76f27bd8fd'

/** The label that marks a container as a checkout's test-pg; its value is the checkout's path. */
export const testPgLabel = 'yolk.test-pg'

/** The variable that carries the container's URL to the command `run` starts. */
export const testPgUrlVariable = 'YOLK_TEST_PG_URL'

const credentials = { user: 'postgres', password: 'postgres' }

const checkoutHash = (root: string) => createHash('sha256').update(root).digest('hex').slice(0, 10)

/** The container's name for the checkout at `root`. */
export const testPgContainerName = (root: string) => `yolk-test-pg-${checkoutHash(root)}`

/**
 * The test database's name for the checkout at `root`, by the same hash as its container: a URL
 * left from an earlier run names a database no other checkout's container holds, so it never
 * reaches one that took its port since.
 */
export const testPgDatabase = (root: string) => `yolk_test_${checkoutHash(root)}`

/**
 * Server settings for a throwaway test server: no fsync, synchronous commit or full-page writes
 * (what makes a write wait for the disk), and room for every worker's pool.
 */
export const testPgServerSettings = [
  'fsync=off',
  'synchronous_commit=off',
  'full_page_writes=off',
  'max_connections=500',
  'shared_buffers=256MB'
]

/** `docker run` for the checkout at `root`: published on a free loopback port only. */
export const dockerRunArgs = (root: string) => [
  'run',
  '--detach',
  '--name',
  testPgContainerName(root),
  '--label',
  `${testPgLabel}=${root}`,
  '--tmpfs',
  '/var/lib/postgresql/data:rw',
  '--shm-size',
  '1g',
  '--publish',
  '127.0.0.1::5432',
  '--env',
  `POSTGRES_USER=${credentials.user}`,
  '--env',
  `POSTGRES_PASSWORD=${credentials.password}`,
  '--env',
  `POSTGRES_DB=${testPgDatabase(root)}`,
  testPgImage,
  ...testPgServerSettings.flatMap(setting => ['-c', setting])
]

/** What `docker inspect` says about the checkout's container. */
export type TestPgContainer = Data.TaggedEnum<{
  Missing: Record<never, never>
  Stopped: Record<never, never>
  Running: Record<never, never>
  /** A container of that name that is not this checkout's test-pg: never touched. */
  Foreign: Record<never, never>
}>

export const TestPgContainer = Data.taggedEnum<TestPgContainer>()

export class TestPgError extends Data.TaggedError('TestPgError')<{
  readonly message: string
}> {}

export const inspectFormat = `{{.State.Running}}|{{index .Config.Labels "${testPgLabel}"}}`

/** Decides `docker inspect --format <inspectFormat>`'s answer for the checkout at `root`. */
export const decideInspect = (root: string, run: DockerRun): TestPgContainer => {
  if (run.exitCode !== 0) return TestPgContainer.Missing()

  const [running, label] = run.stdout.trim().split('|')

  if (label !== root) return TestPgContainer.Foreign()

  return running === 'true' ? TestPgContainer.Running() : TestPgContainer.Stopped()
}

/** The host port in `docker port <name> 5432/tcp`'s answer (`127.0.0.1:49153`). */
export const decidePort = (stdout: string) => {
  const match = /^127\.0\.0\.1:(\d+)$/m.exec(stdout.trim())
  const port = match?.[1] === undefined ? Number.NaN : Number.parseInt(match[1], 10)

  return Number.isInteger(port) && port > 0 && port < 65_536 ? port : undefined
}

/** The URL `YOLK_TEST_PG_URL` carries: the checkout's database in its container, on its port. */
export const testPgUrl = (root: string, port: number) =>
  `postgresql://${credentials.user}:${credentials.password}@127.0.0.1:${port}/${testPgDatabase(root)}`

// ---------------------------------------------------------------------------------------------
// Docker
// ---------------------------------------------------------------------------------------------

export type DockerRun = {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

/** The processes the CLI starts: `docker` with captured output, and the command `run` names. */
export class TestPgProcesses extends Context.Service<
  TestPgProcesses,
  {
    readonly docker: (args: ReadonlyArray<string>) => Effect.Effect<DockerRun, TestPgError>
    /** Runs `command` on this terminal with `env` added to this process's; its exit code. */
    readonly inherit: (input: {
      readonly command: string
      readonly args: ReadonlyArray<string>
      readonly env: Readonly<Record<string, string | undefined>>
    }) => Effect.Effect<number, TestPgError>
  }
>()('@yolk/scripts/TestPgProcesses') {}

const lastLine = (text: string) =>
  text
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '')
    .at(-1) ?? 'no output'

/** What to do about a `docker` failure, when its message says. */
export const dockerHint = (stderr: string) =>
  /permission denied/i.test(stderr)
    ? ' Your user cannot reach the Docker socket: join the `docker` group, or run the command ' +
      "under `newgrp docker` (`printf 'pnpm test:db\\n' | newgrp docker`)."
    : /cannot connect to the docker daemon|is the docker daemon running/i.test(stderr)
      ? ' Start Docker, or set DOCKER_HOST / DOCKER_CONTEXT for a daemon elsewhere.'
      : ''

const dockerOk = (args: ReadonlyArray<string>, what: string) =>
  Effect.gen(function* () {
    const processes = yield* TestPgProcesses
    const run = yield* processes.docker(args)

    if (run.exitCode === 0) return run.stdout

    return yield* new TestPgError({
      message: `test:pg: ${what} failed (${lastLine(run.stderr)}).${dockerHint(run.stderr)}`
    })
  })

const inspect = (root: string) =>
  Effect.gen(function* () {
    const processes = yield* TestPgProcesses

    const run = yield* processes.docker([
      'inspect',
      '--format',
      inspectFormat,
      testPgContainerName(root)
    ])

    // `docker inspect` fails for a missing container and for an unreachable daemon alike: only
    // the first is a container to create.
    if (run.exitCode !== 0 && !/no such (object|container)/i.test(run.stderr)) {
      return yield* new TestPgError({
        message: `test:pg: docker inspect failed (${lastLine(run.stderr)}).${dockerHint(run.stderr)}`
      })
    }

    return decideInspect(root, run)
  })

/**
 * How long a fresh container may take to answer: `initdb` and the image's first start. Through
 * TCP, so the image's own init server (socket only) does not count.
 */
export const readyTimeout = Duration.seconds(60)

const waitUntilReady = (root: string) =>
  dockerOk(
    [
      'exec',
      testPgContainerName(root),
      'pg_isready',
      '--host',
      '127.0.0.1',
      '--username',
      credentials.user,
      '--dbname',
      'postgres'
    ],
    'pg_isready'
  ).pipe(
    Effect.retry({ schedule: Schedule.spaced(Duration.millis(200)) }),
    Effect.timeoutOption(readyTimeout),
    Effect.flatMap(
      Option.match({
        onSome: () => Effect.void,
        onNone: () =>
          Effect.fail(
            new TestPgError({
              message: `test:pg: the container did not answer within ${Duration.format(readyTimeout)}`
            })
          )
      })
    )
  )

/** Starts the checkout's container (or reuses it) and resolves to its URL once it answers. */
export const testPgUp = (root: string) =>
  Effect.gen(function* () {
    const container = yield* inspect(root)
    const name = testPgContainerName(root)

    yield* TestPgContainer.$match(container, {
      Running: () => Effect.void,
      Stopped: () => dockerOk(['start', name], `docker start ${name}`).pipe(Effect.asVoid),
      Missing: () => dockerOk(dockerRunArgs(root), `docker run ${name}`).pipe(Effect.asVoid),
      Foreign: () =>
        Effect.fail(
          new TestPgError({
            message: `test:pg: a container named ${name} exists but is not this checkout's; remove it`
          })
        )
    })

    yield* waitUntilReady(root)

    const port = decidePort(yield* dockerOk(['port', name, '5432/tcp'], `docker port ${name}`))

    if (port === undefined) {
      return yield* new TestPgError({ message: `test:pg: ${name} publishes no loopback port` })
    }

    return { name, url: testPgUrl(root, port) }
  })

/** Removes the checkout's container, if there is one; never another checkout's. */
export const testPgDown = (root: string) =>
  Effect.gen(function* () {
    const container = yield* inspect(root)
    const name = testPgContainerName(root)

    if (TestPgContainer.$is('Missing')(container)) return false

    if (TestPgContainer.$is('Foreign')(container)) {
      return yield* new TestPgError({
        message: `test:pg: ${name} is not this checkout's test-pg; left alone`
      })
    }

    yield* dockerOk(['rm', '--force', '--volumes', name], `docker rm ${name}`)

    return true
  })

/**
 * The variables `run` adds for its command: the container's URL as `YOLK_TEST_PG_URL` and as
 * `DATABASE_URL`, and no `DATABASE_URL_UNPOOLED`, so no inherited or env-file database pairs with
 * this source (`examples/next/lib/dotenv.ts`).
 */
export const testPgEnv = (url: string) => ({
  [testPgUrlVariable]: url,
  DATABASE_URL: url,
  DATABASE_URL_UNPOOLED: undefined
})

// ---------------------------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------------------------

export type TestPgCommand = Data.TaggedEnum<{
  Help: Record<never, never>
  Up: Record<never, never>
  Down: Record<never, never>
  Run: { readonly command: string; readonly args: ReadonlyArray<string> }
}>

export const TestPgCommand = Data.taggedEnum<TestPgCommand>()

export class TestPgUsageError extends Data.TaggedError('TestPgUsageError')<{
  readonly message: string
}> {}

export const testPgUsage = [
  'Usage: pnpm test:pg [up | down | run -- <command> [args...]]',
  '',
  "The checkout's own disposable PostgreSQL for tests: a local Docker container",
  `(${testPgImage}) with its data on tmpfs and durability off, published on a free loopback`,
  'port. `up` (the default) starts it or reuses it; `down` removes it with its data. `run` starts',
  `it, then runs the command with ${testPgUrlVariable} and DATABASE_URL naming its database. See`,
  'docs/adr/0018-local-test-database.md.'
].join('\n')

/** Parses CLI arguments (after `node <script>`). */
export const parseTestPgArgs = (argv: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const [first, ...rest] = argv

    switch (first) {
      case undefined:
      case 'up':
        return rest.length === 0
          ? TestPgCommand.Up()
          : yield* new TestPgUsageError({ message: testPgUsage })
      case 'down':
        return rest.length === 0
          ? TestPgCommand.Down()
          : yield* new TestPgUsageError({ message: testPgUsage })
      case '-h':
      case '--help':
        return TestPgCommand.Help()
      case 'run': {
        const [command, ...args] = rest[0] === '--' ? rest.slice(1) : rest

        return command === undefined
          ? yield* new TestPgUsageError({ message: `run needs a command.\n\n${testPgUsage}` })
          : TestPgCommand.Run({ command, args })
      }

      default:
        // Never echo the argument: a mistyped command can carry a secret.
        return yield* new TestPgUsageError({ message: `Unknown command.\n\n${testPgUsage}` })
    }
  })

// ---------------------------------------------------------------------------------------------
// CLI boundary
// ---------------------------------------------------------------------------------------------

const exitFailed = (code: number) =>
  Effect.sync(() => {
    process.exitCode = code
  })

const exitWithError = (message: string) =>
  Console.error(message).pipe(Effect.andThen(exitFailed(1)))

/** The whole CLI for `argv` at the checkout `root`, every typed failure reported and handled. */
export const testPgCli = (root: string, argv: ReadonlyArray<string>) =>
  parseTestPgArgs(argv).pipe(
    Effect.flatMap(command =>
      TestPgCommand.$match(command, {
        Help: () => Console.log(testPgUsage),
        Up: () =>
          testPgUp(root).pipe(Effect.flatMap(({ name }) => Console.log(`test:pg: ${name} is up`))),
        Down: () =>
          testPgDown(root).pipe(
            Effect.flatMap(removed =>
              Console.log(removed ? 'test:pg: removed' : 'test:pg: no container to remove')
            )
          ),
        Run: ({ command: child, args }) =>
          testPgUp(root).pipe(
            Effect.flatMap(({ url }) =>
              Effect.gen(function* () {
                const processes = yield* TestPgProcesses

                return yield* processes.inherit({ command: child, args, env: testPgEnv(url) })
              })
            ),
            Effect.flatMap(exitCode => (exitCode === 0 ? Effect.void : exitFailed(exitCode)))
          )
      })
    ),
    Effect.catchTags({
      TestPgUsageError: error => exitWithError(error.message),
      TestPgError: error => exitWithError(error.message)
    })
  )

const dockerLive = (args: ReadonlyArray<string>) =>
  Effect.callback<DockerRun, TestPgError>(resume => {
    const child = execFile('docker', [...args], { encoding: 'utf8' }, (error, stdout, stderr) => {
      if (error !== null && Predicate.isString(error.code)) {
        resume(
          Effect.fail(
            new TestPgError({
              message:
                error.code === 'ENOENT'
                  ? 'test:pg: the docker CLI is not installed or not on PATH'
                  : `test:pg: could not run docker (${error.code})`
            })
          )
        )

        return
      }

      resume(
        Effect.succeed({
          exitCode: error === null ? 0 : Predicate.isNumber(error.code) ? error.code : 1,
          stdout,
          stderr
        })
      )
    })

    return Effect.sync(() => {
      child.kill()
    })
  })

/** 128 plus the signal's number (`SIGINT` → 130), or 1 for no signal. */
export const exitCodeOfSignal = (signal: NodeJS.Signals | null) =>
  signal === null ? 1 : 128 + (constants.signals[signal] ?? 0)

const inheritLive = (input: {
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly env: Readonly<Record<string, string | undefined>>
}) =>
  Effect.callback<number, TestPgError>(resume => {
    const env = { ...process.env, ...input.env }

    for (const [key, value] of Object.entries(input.env)) {
      if (value === undefined) delete env[key]
    }

    const child = spawn(input.command, [...input.args], { env, stdio: 'inherit' })

    child.on('error', () =>
      resume(
        Effect.fail(new TestPgError({ message: 'test:pg: could not start the command to run' }))
      )
    )
    // A command a signal ended exits as a shell reports it: 128 plus the signal's number.
    child.on('exit', (code, signal) => resume(Effect.succeed(code ?? exitCodeOfSignal(signal))))

    return Effect.sync(() => {
      child.kill()
    })
  })

export const TestPgProcessesLive = Layer.succeed(
  TestPgProcesses,
  TestPgProcesses.of({ docker: dockerLive, inherit: inheritLive })
)

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

const invokedAsCli = (): boolean => {
  const invoked = process.argv[1]

  return invoked !== undefined && resolve(invoked) === fileURLToPath(import.meta.url)
}

if (invokedAsCli()) {
  // Every typed failure is handled above; this catches only a defect (a bug in this script).
  Effect.runPromise(
    testPgCli(repositoryRoot, process.argv.slice(2)).pipe(Effect.provide(TestPgProcessesLive))
  ).catch(error => {
    console.error('test:pg failed unexpectedly:', error)
    process.exitCode = 1
  })
}
