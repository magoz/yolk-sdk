import { spawnSync } from 'node:child_process'
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  writeFileSync
} from 'node:fs'
import { join, relative } from 'node:path'
import process from 'node:process'
import { Option, Schema } from 'effect'

/**
 * Compiles a module that imports every published subpath from the built declarations, as a host
 * does, with and without the strict flags hosts use. `skipLibCheck` is off: with it on, a name the
 * declaration bundler lost is silently `any` in every host. Run it after `pnpm packages:build`.
 */

const Manifest = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.String,
    private: Schema.optional(Schema.Boolean),
    publishConfig: Schema.optional(
      Schema.Struct({ exports: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)) })
    )
  })
)

const decodeManifest = Schema.decodeUnknownOption(Manifest)

const decodeTypes = Schema.decodeUnknownOption(Schema.Struct({ types: Schema.String }))

const root = process.cwd()

const packagesRoot = join(root, 'packages')

const cacheDir = join(root, 'node_modules', '.cache', 'built-types')

const compiler = join(root, 'node_modules', '@effect', 'tsgo', 'dist', 'effect-tsgo.cjs')

/** Each published subpath with its declaration file. */
const builtSubpaths = readdirSync(packagesRoot).flatMap(directory => {
  const manifestPath = join(packagesRoot, directory, 'package.json')

  if (!existsSync(manifestPath)) return []

  const manifest = Option.getOrThrowWith(
    decodeManifest(readFileSync(manifestPath, 'utf8')),
    () => new Error(`Invalid manifest: ${manifestPath}`)
  )

  if (manifest.private === true) return []

  return Object.entries(manifest.publishConfig?.exports ?? {}).flatMap(([key, target]) =>
    Option.match(decodeTypes(target), {
      onNone: () => [],
      onSome: ({ types }) => [
        { specifier: `${manifest.name}${key.slice(1)}`, file: join(packagesRoot, directory, types) }
      ]
    })
  )
})

const hosts = {
  loose: {},
  strict: { exactOptionalPropertyTypes: true, noUncheckedIndexedAccess: true }
}

const compile = (name: string, flags: (typeof hosts)[keyof typeof hosts]) => {
  const directory = join(cacheDir, name)
  const host = join(directory, 'host.ts')

  mkdirSync(directory, { recursive: true })
  writeFileSync(
    host,
    [
      ...builtSubpaths.map(({ specifier }, index) => `import * as m${index} from '${specifier}'`),
      `export const all = [${builtSubpaths.map((_, index) => `m${index}`).join(', ')}]`
    ].join('\n')
  )
  writeFileSync(
    join(directory, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        strict: true,
        target: 'ES2022',
        lib: ['ES2023', 'DOM', 'DOM.Iterable'],
        module: 'ESNext',
        moduleResolution: 'Bundler',
        jsx: 'react-jsx',
        types: ['node'],
        noEmit: true,
        skipLibCheck: false,
        paths: Object.fromEntries(builtSubpaths.map(({ specifier, file }) => [specifier, [file]])),
        ...flags
      },
      files: [
        host,
        // What a Workers host gets from `@cloudflare/workers-types`.
        join(packagesRoot, 'sandbox', 'src', 'cloudflare', 'cloudflare-workers.d.ts')
      ]
    })
  )

  // To a file: the compiler exits before a pipe has taken all of its output.
  const outputFile = join(directory, 'output.txt')
  const output = openSync(outputFile, 'w')

  spawnSync(
    process.execPath,
    [compiler, 'tsrs', '-p', directory, '--pretty', 'false', '--listFiles'],
    { cwd: root, stdio: ['ignore', output, output] }
  )
  closeSync(output)

  // Dependencies' own declarations report errors too, so the exit code says nothing. Errors without
  // a file (a missing type package) do count.
  const lines = readFileSync(outputFile, 'utf8').split('\n')

  return lines.includes(host)
    ? lines.filter(
        line =>
          / error TS\d+: /.test(line) &&
          (/^error /.test(line) ||
            line.startsWith('packages/') ||
            line.startsWith(relative(root, directory)))
      )
    : [`${name}: the compiler did not read the host module`]
}

const main = () => {
  const missing = builtSubpaths.filter(({ file }) => !existsSync(file))

  if (builtSubpaths.length === 0 || missing.length > 0) {
    console.error('Built declarations are missing. Run `pnpm packages:build` first.')
    process.exitCode = 1

    return
  }

  const failures = [
    ...new Set([...compile('loose', hosts.loose), ...compile('strict', hosts.strict)])
  ]

  if (failures.length > 0) {
    console.error('Built declarations that do not compile in a host:')

    for (const failure of failures) console.error(`- ${failure}`)

    process.exitCode = 1

    return
  }

  console.log(`Built declarations of ${builtSubpaths.length} subpaths compile in a host.`)
}

main()
