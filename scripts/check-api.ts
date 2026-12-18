import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { Option, Predicate, Schema } from 'effect'
import { compareApi, type Entry } from './api-compatibility.ts'
import { isNote, unexpectedBreaks } from './release-notes.ts'

const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.String,
      version: Schema.String,
      private: Schema.optionalKey(Schema.Boolean),
      exports: Schema.Record(
        Schema.String,
        Schema.Union([Schema.String, Schema.Struct({ types: Schema.String })])
      )
    })
  )
)

const versions = new Map<string, string>()

const entries = (dir: string) => {
  const manifest = Option.getOrThrowWith(
    decode(readFileSync(resolve(dir, 'package.json'), 'utf8')),
    () => new Error(`Invalid package manifest: ${dir}`)
  )

  if (manifest.private) return []

  if (!versions.has(manifest.name)) versions.set(manifest.name, manifest.version)

  return Object.entries(manifest.exports).flatMap(([path, target]) => {
    if (path === './package.json') return []
    const file = resolve(dir, Predicate.isString(target) ? target : target.types)

    return [{ specifier: manifest.name + path.slice(1), file }]
  })
}

const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim()

const args = process.argv.slice(2).filter(arg => arg !== '--all')

if (args.length > 1 || args[0]?.startsWith('-'))
  throw new Error('Usage: pnpm packages:api [base] [--all]')

const base = git(
  'rev-parse',
  '--verify',
  '--end-of-options',
  `${args[0] ?? 'origin/main'}^{commit}`
)

const before: Entry[] = []

const after: Entry[] = []

const scratch: string[] = []

try {
  // Only materialize tracked base sources. Never install, import or execute the old code.
  // Below the package so both revisions resolve external imports from its node_modules.
  for (const name of git('ls-tree', '--name-only', `${base}:packages`).split('\n')) {
    if (!/^[a-z0-9-]+$/.test(name)) continue
    const dir = `packages/${name}`
    const changed = git('diff', '--name-only', base, '--', `${dir}/src`, `${dir}/package.json`)

    if (!changed && !process.argv.includes('--all')) continue

    if (!existsSync(`${dir}/package.json`)) throw new Error(`Package removed: ${name}`)
    const temp = mkdtempSync(`${dir}/node_modules/.api-`)
    scratch.push(temp)

    const archive = execFileSync('git', ['archive', `${base}:${dir}`, 'package.json', 'src'], {
      maxBuffer: 64 * 1024 * 1024
    })

    execFileSync('tar', ['-xf', '-', '-C', temp], { input: archive })
    before.push(...entries(temp))
    after.push(...entries(dir))
  }

  const addedNotes = git('diff', '--name-only', '--diff-filter=A', base, '--', '.changeset/*.md')
    .split('\n')
    .filter(path => /^\.changeset\/[^/]+$/.test(path) && isNote(path.slice('.changeset/'.length)))

  const failures = unexpectedBreaks(compareApi(before, after), addedNotes, versions)
  console.log(`Compared ${before.length} public entry points against ${base}`)

  if (failures.length) {
    console.error(failures.join('\n'))
    process.exitCode = 1
  }
} finally {
  for (const dir of scratch) rmSync(dir, { recursive: true, force: true })
}
