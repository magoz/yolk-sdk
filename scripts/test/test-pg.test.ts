import { describe, expect, it } from '@effect/vitest'
import { Effect, Exit, Layer } from 'effect'
import {
  decideInspect,
  decidePort,
  dockerHint,
  dockerRunArgs,
  exitCodeOfSignal,
  parseTestPgArgs,
  TestPgCommand,
  TestPgContainer,
  testPgCli,
  testPgContainerName,
  testPgDatabase,
  testPgDown,
  testPgEnv,
  testPgImage,
  testPgLabel,
  TestPgProcesses,
  testPgUp,
  testPgUrl,
  type DockerRun
} from '../test-pg.ts'

const root = '/home/owner/yolk-sdk'

describe('parseTestPgArgs', () => {
  it.effect('starts the container by default and takes up, down and run', () =>
    Effect.gen(function* () {
      expect(yield* parseTestPgArgs([])).toEqual(TestPgCommand.Up())
      expect(yield* parseTestPgArgs(['up'])).toEqual(TestPgCommand.Up())
      expect(yield* parseTestPgArgs(['down'])).toEqual(TestPgCommand.Down())
      expect(yield* parseTestPgArgs(['--help'])).toEqual(TestPgCommand.Help())
      expect(yield* parseTestPgArgs(['run', '--', 'vitest', 'run', '--project', 'db'])).toEqual(
        TestPgCommand.Run({ command: 'vitest', args: ['run', '--project', 'db'] })
      )
    })
  )

  it.effect('keeps the run command’s own flags, and refuses a run without a command', () =>
    Effect.gen(function* () {
      expect(yield* parseTestPgArgs(['run', '--', 'playwright', 'test', '--ui'])).toEqual(
        TestPgCommand.Run({ command: 'playwright', args: ['test', '--ui'] })
      )

      const missing = yield* Effect.exit(parseTestPgArgs(['run']))
      const unknown = yield* Effect.flip(parseTestPgArgs(['--password=s3cret']))
      const extra = yield* Effect.exit(parseTestPgArgs(['up', 'ls']))

      expect(Exit.isFailure(missing)).toBe(true)
      expect(Exit.isFailure(extra)).toBe(true)
      expect(unknown.message).not.toContain('s3cret')
    })
  )
})

describe('test-pg container', () => {
  it('is named and labelled by its checkout, so worktrees never share or remove another’s', () => {
    const name = testPgContainerName(root)

    expect(name).toMatch(/^yolk-test-pg-[0-9a-f]{10}$/u)
    expect(testPgContainerName('/home/owner/yolk-sdk-other')).not.toBe(name)
    expect(testPgDatabase(root)).toMatch(/^yolk_test_[0-9a-f]{10}$/u)

    const args = dockerRunArgs(root)

    expect(args).toContain(`${testPgLabel}=${root}`)
    expect(args).toContain(testPgImage)
  })

  it('runs on tmpfs with durability off, published on loopback only', () => {
    const args = dockerRunArgs(root).join(' ')

    expect(args).toContain('--tmpfs /var/lib/postgresql/data:rw')
    expect(args).toContain('--publish 127.0.0.1::5432')
    expect(args).toContain('-c fsync=off')
    expect(args).toContain('-c synchronous_commit=off')
    expect(args).toContain('-c full_page_writes=off')
  })

  it('tells its own container from a missing, stopped or foreign one', () => {
    const run = (exitCode: number, stdout: string): DockerRun => ({ exitCode, stdout, stderr: '' })

    expect(decideInspect(root, run(1, ''))).toEqual(TestPgContainer.Missing())
    expect(decideInspect(root, run(0, `true|${root}\n`))).toEqual(TestPgContainer.Running())
    expect(decideInspect(root, run(0, `false|${root}\n`))).toEqual(TestPgContainer.Stopped())
    expect(decideInspect(root, run(0, 'true|/somewhere/else\n'))).toEqual(TestPgContainer.Foreign())
    expect(decideInspect(root, run(0, 'true|\n'))).toEqual(TestPgContainer.Foreign())
  })

  it('reads only a loopback port, and names the container’s database on it', () => {
    expect(decidePort('127.0.0.1:49153\n')).toBe(49153)
    expect(decidePort('0.0.0.0:49153\n')).toBeUndefined()
    expect(decidePort('')).toBeUndefined()
    expect(new URL(testPgUrl(root, 49153)).host).toBe('127.0.0.1:49153')
    expect(new URL(testPgUrl(root, 49153)).pathname).toBe(`/${testPgDatabase(root)}`)
  })

  it('hands the command the container’s URL and no other database', () => {
    const url = testPgUrl(root, 49153)

    expect(testPgEnv(url)).toEqual({
      YOLK_TEST_PG_URL: url,
      DATABASE_URL: url,
      DATABASE_URL_UNPOOLED: undefined
    })
  })

  it('runs the pinned image and reports a signal as 128 plus its number', () => {
    expect(testPgImage).toMatch(/^pgvector\/pgvector:pg17@sha256:[0-9a-f]{64}$/u)
    expect(exitCodeOfSignal('SIGINT')).toBe(130)
    expect(exitCodeOfSignal('SIGTERM')).toBe(143)
    expect(exitCodeOfSignal(null)).toBe(1)
  })

  it('says what to do when the Docker socket refuses this user', () => {
    expect(dockerHint('permission denied while trying to connect to the docker API')).toContain(
      'newgrp docker'
    )
    expect(
      dockerHint('Cannot connect to the Docker daemon at unix:///var/run/docker.sock')
    ).toContain('Start Docker')
    expect(dockerHint('Error: No such object: yolk-test-pg-0')).toBe('')
  })
})

type DockerAnswers = Readonly<Record<string, DockerRun>>

const ok = (stdout = ''): DockerRun => ({ exitCode: 0, stdout, stderr: '' })

/** Fake processes: `docker` answered by subcommand, every call and the run's command recorded. */
const fakeProcesses = (answers: DockerAnswers, exitCode = 0) => {
  const calls: Array<string> = []
  const commands: Array<{ readonly command: string; readonly env: unknown }> = []

  const layer = Layer.succeed(
    TestPgProcesses,
    TestPgProcesses.of({
      docker: args =>
        Effect.sync(() => {
          const subcommand = args[0] ?? ''
          const key = subcommand === 'exec' ? `exec ${args[2] ?? ''}` : subcommand

          calls.push(key)

          return answers[key] ?? ok()
        }),
      inherit: input =>
        Effect.sync(() => {
          commands.push({ command: input.command, env: input.env })

          return exitCode
        })
    })
  )

  return { calls, commands, layer }
}

const missing: DockerRun = { exitCode: 1, stdout: '', stderr: 'Error: No such object: x' }

describe('testPgUp and testPgDown', () => {
  it.effect('creates a missing container, waits for it and resolves to its URL', () => {
    const fake = fakeProcesses({ inspect: missing, port: ok('127.0.0.1:49153\n') })

    return Effect.gen(function* () {
      const up = yield* testPgUp(root)

      expect(up).toEqual({ name: testPgContainerName(root), url: testPgUrl(root, 49153) })
      expect(fake.calls).toEqual(['inspect', 'run', 'exec pg_isready', 'port'])
    }).pipe(Effect.provide(fake.layer))
  })

  it.effect('reuses its running container and starts its stopped one', () => {
    const running = fakeProcesses({ inspect: ok(`true|${root}`), port: ok('127.0.0.1:5000') })
    const stopped = fakeProcesses({ inspect: ok(`false|${root}`), port: ok('127.0.0.1:5000') })

    return Effect.gen(function* () {
      yield* testPgUp(root).pipe(Effect.provide(running.layer))
      yield* testPgUp(root).pipe(Effect.provide(stopped.layer))

      expect(running.calls).toEqual(['inspect', 'exec pg_isready', 'port'])
      expect(stopped.calls).toEqual(['inspect', 'start', 'exec pg_isready', 'port'])
    })
  })

  it.effect('never touches a container of its name that is not this checkout’s', () => {
    const fake = fakeProcesses({ inspect: ok('true|/somewhere/else') })

    return Effect.gen(function* () {
      const up = yield* Effect.flip(testPgUp(root))
      const down = yield* Effect.flip(testPgDown(root))

      expect(up.message).toContain('not this checkout')
      expect(down.message).toContain('left alone')
      expect(fake.calls).toEqual(['inspect', 'inspect'])
    }).pipe(Effect.provide(fake.layer))
  })

  it.effect('fails with the Docker hint when the daemon refuses, instead of creating', () => {
    const fake = fakeProcesses({
      inspect: { exitCode: 1, stdout: '', stderr: 'permission denied while trying to connect' }
    })

    return Effect.gen(function* () {
      const error = yield* Effect.flip(testPgUp(root))

      expect(error.message).toContain('newgrp docker')
      expect(fake.calls).toEqual(['inspect'])
    }).pipe(Effect.provide(fake.layer))
  })

  it.effect('removes its own container and reports a missing one', () => {
    const own = fakeProcesses({ inspect: ok(`true|${root}`) })
    const none = fakeProcesses({ inspect: missing })

    return Effect.gen(function* () {
      expect(yield* testPgDown(root).pipe(Effect.provide(own.layer))).toBe(true)
      expect(yield* testPgDown(root).pipe(Effect.provide(none.layer))).toBe(false)
      expect(own.calls).toEqual(['inspect', 'rm'])
      expect(none.calls).toEqual(['inspect'])
    })
  })
})

describe('testPgCli run', () => {
  it.effect('runs the command with the container’s URL and exits with its code', () => {
    const fake = fakeProcesses({ inspect: ok(`true|${root}`), port: ok('127.0.0.1:49153') }, 3)

    return Effect.gen(function* () {
      const exitCode = process.exitCode

      yield* testPgCli(root, ['run', '--', 'vitest', 'run'])

      expect(process.exitCode).toBe(3)

      process.exitCode = exitCode

      expect(fake.commands).toEqual([{ command: 'vitest', env: testPgEnv(testPgUrl(root, 49153)) }])
    }).pipe(Effect.provide(fake.layer))
  })
})
