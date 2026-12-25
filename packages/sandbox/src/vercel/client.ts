import { Context, Data, Effect, Layer, Match, Predicate } from 'effect'
import {
  APIError,
  Sandbox as VercelSdkSandbox,
  type Command,
  type CommandFinished,
  type NetworkPolicy
} from '@vercel/sandbox'
import type { SandboxInitialSource, SandboxResources, SandboxSnapshotRetention } from '../model.ts'

export type VercelSandboxRuntime = 'node22' | 'node24' | 'node26' | 'python3.13'

/**
 * What a new sandbox runs on: a Vercel-managed runtime, or a Vercel Container Registry image (the
 * project's own, or one another team shares: `team/project/repo:tag`, `repo@sha256:…`). A snapshot
 * source boots its own saved environment and ignores this.
 */
export type VercelSandboxEnvironment = Data.TaggedEnum<{
  Runtime: { readonly runtime: VercelSandboxRuntime }
  Image: { readonly image: string }
}>

export const VercelSandboxEnvironment = Data.taggedEnum<VercelSandboxEnvironment>()

export type VercelNetworkPolicy = NetworkPolicy

export type VercelCommandOutput = {
  readonly stdout: string
  readonly stderr: string
}

export type VercelCommandSignal = 'SIGTERM' | 'SIGKILL'

export type VercelFinishedCommand = {
  readonly id: string
  readonly exitCode: number
  readonly output: Effect.Effect<VercelCommandOutput, unknown>
}

export type VercelDetachedCommand = {
  readonly id: string
  readonly exitCode: number | null
  readonly wait: Effect.Effect<VercelFinishedCommand, unknown>
  readonly kill: (signal: VercelCommandSignal) => Effect.Effect<void, unknown>
  readonly output: Effect.Effect<VercelCommandOutput, unknown>
}

export type VercelSandboxFile = {
  readonly path: string
  readonly content: string | Uint8Array
  readonly mode?: number
}

/** `readFile` stopped because the file is larger than its `maxBytes`. */
export class VercelSandboxFileTooLargeError extends Data.TaggedError(
  'VercelSandboxFileTooLargeError'
)<{ readonly maxBytes: number }> {}

export type VercelRunCommandInput = {
  readonly cmd: string
  readonly args?: ReadonlyArray<string>
  readonly cwd?: string
}

export type VercelSandboxCreateInput = {
  readonly name: string
  readonly source: SandboxInitialSource
  readonly ports: ReadonlyArray<number>
  readonly timeoutMs: number
  readonly resources: SandboxResources
  readonly environment: VercelSandboxEnvironment
  readonly env?: Readonly<Record<string, string>> | undefined
  readonly persistent: boolean
  readonly snapshotExpirationMs?: number | undefined
  readonly keepLastSnapshots?: SandboxSnapshotRetention | undefined
  readonly networkPolicy?: VercelNetworkPolicy | undefined
}

export type VercelSandboxGetInput = {
  readonly name: string
}

export type VercelSandboxHandle = {
  readonly name: string
  readonly writeFiles: (files: ReadonlyArray<VercelSandboxFile>) => Effect.Effect<void, unknown>
  /** The file's bytes, `null` when it does not exist; fails past `maxBytes` while streaming. */
  readonly readFile: (input: {
    readonly path: string
    readonly maxBytes: number
  }) => Effect.Effect<Uint8Array | null, VercelSandboxFileTooLargeError | unknown>
  readonly runDetachedCommand: (
    input: VercelRunCommandInput
  ) => Effect.Effect<VercelDetachedCommand, unknown>
  readonly getCommand: (id: string) => Effect.Effect<VercelDetachedCommand, unknown>
  readonly extendTimeout: (durationMs: number) => Effect.Effect<void, unknown>
  readonly delete: Effect.Effect<void, unknown>
  readonly domain: (port: number) => string
}

export type VercelSandboxClientApi = {
  readonly get: (input: VercelSandboxGetInput) => Effect.Effect<VercelSandboxHandle | null, unknown>
  readonly create: (input: VercelSandboxCreateInput) => Effect.Effect<VercelSandboxHandle, unknown>
}

export class VercelSandboxClient extends Context.Service<
  VercelSandboxClient,
  VercelSandboxClientApi
>()('@yolk-sdk/sandbox/vercel/VercelSandboxClient') {}

export const isVercelMissingSandboxError = (
  error: unknown
): error is APIError<unknown> & {
  readonly response: Response & { readonly status: 404 | 410 }
} => error instanceof APIError && (error.response.status === 404 || error.response.status === 410)

// The client contract passes raw SDK rejections through unchanged (`unknown`): the layer and
// hosts inspect them (`isVercelMissingSandboxError`, `VercelSandboxFileTooLargeError`, messages).
const tryVercelPromise = <A>(body: () => Promise<A>) =>
  // @effect-diagnostics-next-line unknownInEffectCatch:off -- raw SDK error is the client contract
  Effect.tryPromise({
    try: body,
    catch: error => error
  })

const commandOutput = (
  command: Command | CommandFinished
): Effect.Effect<VercelCommandOutput, unknown> =>
  Effect.all({
    stdout: tryVercelPromise(() => command.stdout()),
    stderr: tryVercelPromise(() => command.stderr())
  })

const toFinishedCommand = (command: CommandFinished): VercelFinishedCommand => ({
  id: command.cmdId,
  exitCode: command.exitCode,
  output: commandOutput(command)
})

const toDetachedCommand = (command: Command): VercelDetachedCommand => ({
  id: command.cmdId,
  exitCode: command.exitCode,
  wait: tryVercelPromise(() => command.wait()).pipe(Effect.map(toFinishedCommand)),
  kill: signal => tryVercelPromise(() => command.kill(signal)),
  output: commandOutput(command)
})

type VercelWriteFilePayload = {
  readonly path: string
  readonly content: string | Uint8Array
  mode?: number
}

const chunkBytes = (chunk: unknown) =>
  chunk instanceof Uint8Array
    ? chunk
    : Predicate.isString(chunk)
      ? new TextEncoder().encode(chunk)
      : new Uint8Array(0)

// Reads at most `maxBytes`, failing as soon as the stream goes past it.
const readBounded = async (
  stream: AsyncIterable<unknown>,
  maxBytes: number
): Promise<Uint8Array> => {
  const chunks: Array<Uint8Array> = []
  let total = 0

  for await (const chunk of stream) {
    const bytes = chunkBytes(chunk)

    total += bytes.byteLength

    if (total > maxBytes) throw new VercelSandboxFileTooLargeError({ maxBytes })

    chunks.push(bytes)
  }

  const result = new Uint8Array(total)
  let offset = 0

  for (const bytes of chunks) {
    result.set(bytes, offset)
    offset += bytes.byteLength
  }

  return result
}

type VercelRunCommandPayload = {
  readonly cmd: string
  readonly args: Array<string>
  cwd?: string
}

type VercelSnapshotRetentionPayload = {
  readonly count: number
  expiration?: number
  deleteEvicted?: boolean
}

const toHandle = (sandbox: VercelSdkSandbox): VercelSandboxHandle => ({
  name: sandbox.name,
  writeFiles: files =>
    tryVercelPromise(() =>
      sandbox.writeFiles(
        files.map(file => {
          const payload: VercelWriteFilePayload = {
            path: file.path,
            content: file.content
          }

          if (file.mode !== undefined) {
            payload.mode = file.mode
          }

          return payload
        })
      )
    ),
  readFile: ({ path, maxBytes }) =>
    tryVercelPromise(async () => {
      const stream = await sandbox.readFile({ path })

      return stream === null ? null : readBounded(stream, maxBytes)
    }),
  runDetachedCommand: input =>
    tryVercelPromise(() => {
      const command: VercelRunCommandPayload = {
        cmd: input.cmd,
        args: input.args === undefined ? [] : [...input.args]
      }

      if (input.cwd !== undefined) {
        command.cwd = input.cwd
      }

      return sandbox.runCommand({
        ...command,
        detached: true
      })
    }).pipe(Effect.map(toDetachedCommand)),
  getCommand: id =>
    tryVercelPromise(() => sandbox.getCommand(id)).pipe(Effect.map(toDetachedCommand)),
  extendTimeout: durationMs =>
    tryVercelPromise(() => sandbox.extendTimeout(durationMs)).pipe(Effect.asVoid),
  delete: tryVercelPromise(() => sandbox.delete()).pipe(Effect.asVoid),
  domain: port => sandbox.domain(port)
})

const retentionObject = (retention: SandboxSnapshotRetention) => {
  const value: VercelSnapshotRetentionPayload = {
    count: retention.count
  }

  if (retention.expirationMs !== undefined) {
    value.expiration = retention.expirationMs
  }

  if (retention.deleteEvicted !== undefined) {
    value.deleteEvicted = retention.deleteEvicted
  }

  return value
}

type AnonymousGitSource = {
  readonly type: 'git'
  readonly url: string
  depth?: number
  revision?: string
}

type BasicAuthGitSource = AnonymousGitSource & {
  readonly username: string
  readonly password: string
}

type CommonCreateOptions = {
  readonly name: string
  readonly ports: Array<number>
  readonly timeout: number
  readonly resources: { readonly vcpus: number }
  readonly persistent: boolean
  env?: Record<string, string>
  networkPolicy?: NetworkPolicy
  snapshotExpiration?: number
  keepLastSnapshots?: VercelSnapshotRetentionPayload
}

const commonCreateOptions = (input: VercelSandboxCreateInput) => {
  const { env, networkPolicy, snapshotExpirationMs, keepLastSnapshots } = input

  const options: CommonCreateOptions = {
    name: input.name,
    ports: [...input.ports],
    timeout: input.timeoutMs,
    resources: { vcpus: input.resources.vcpus },
    persistent: input.persistent
  }

  if (env !== undefined) options.env = { ...env }

  if (networkPolicy !== undefined) options.networkPolicy = networkPolicy

  if (snapshotExpirationMs !== undefined) options.snapshotExpiration = snapshotExpirationMs

  if (keepLastSnapshots !== undefined) {
    options.keepLastSnapshots = retentionObject(keepLastSnapshots)
  }

  return options
}

const gitSource = (
  source: Extract<SandboxInitialSource, { readonly _tag: 'Git' }>
): AnonymousGitSource | BasicAuthGitSource => {
  if ('username' in source || 'password' in source) {
    throw new Error('Vercel git source credentials must use the auth field')
  }

  if (source.auth !== undefined) {
    const git: BasicAuthGitSource = {
      type: 'git',
      url: source.url,
      username: source.auth.username,
      password: source.auth.password
    }

    if (source.depth !== undefined) {
      git.depth = source.depth
    }

    if (source.revision !== undefined) {
      git.revision = source.revision
    }

    return git
  }

  const git: AnonymousGitSource = {
    type: 'git',
    url: source.url
  }

  if (source.depth !== undefined) {
    git.depth = source.depth
  }

  if (source.revision !== undefined) {
    git.revision = source.revision
  }

  return git
}

const environmentOptions = (environment: VercelSandboxEnvironment) =>
  VercelSandboxEnvironment.$match(environment, {
    Runtime: ({ runtime }) => ({ runtime }),
    Image: ({ image }) => ({ image })
  })

const createSandbox = (input: VercelSandboxCreateInput) => {
  const common = commonCreateOptions(input)

  return Match.value(input.source).pipe(
    Match.tag('Empty', () =>
      VercelSdkSandbox.create({
        ...common,
        ...environmentOptions(input.environment)
      })
    ),
    Match.tag('Snapshot', source =>
      VercelSdkSandbox.create({
        ...common,
        source: { type: 'snapshot', snapshotId: source.snapshotId }
      })
    ),
    Match.tag('Git', source =>
      VercelSdkSandbox.create({
        ...common,
        ...environmentOptions(input.environment),
        source: gitSource(source)
      })
    ),
    Match.tag('Tarball', source =>
      VercelSdkSandbox.create({
        ...common,
        ...environmentOptions(input.environment),
        source: { type: 'tarball', url: source.url }
      })
    ),
    Match.exhaustive
  )
}

export const VercelSandboxClientLive = Layer.succeed(
  VercelSandboxClient,
  VercelSandboxClient.of({
    get: input =>
      tryVercelPromise(() => VercelSdkSandbox.get({ name: input.name })).pipe(
        Effect.map(toHandle),
        Effect.catch(error =>
          isVercelMissingSandboxError(error) ? Effect.succeed(null) : Effect.fail(error)
        )
      ),
    create: input => tryVercelPromise(() => createSandbox(input)).pipe(Effect.map(toHandle))
  })
)
