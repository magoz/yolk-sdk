import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Option, Schema } from 'effect'
import { parse } from 'yaml'

const config = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ fixed: Schema.Tuple([Schema.Array(Schema.String)]) }))
)

const pre = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      mode: Schema.Literals(['pre', 'exit']),
      changesets: Schema.Array(Schema.String)
    })
  )
)

const manifest = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({ name: Schema.String, private: Schema.optionalKey(Schema.Boolean) })
  )
)

const bumps = Schema.decodeUnknownOption(
  Schema.Record(Schema.String, Schema.Literals(['major', 'minor', 'patch', 'none']))
)

export const isNote = (file: string) =>
  !file.startsWith('.') && file.endsWith('.md') && file.toLowerCase() !== 'readme.md'

const readNote = (file: string, text = readFileSync(file, 'utf8')) => {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text)

  const [, front, body] = match ?? []

  if (front === undefined || !body?.trim())
    throw new Error(`Missing front matter or release note: ${file}`)

  return {
    body,
    changes: Option.getOrThrowWith(
      bumps(parse(front)),
      () => new Error(`Invalid changeset: ${file}`)
    )
  }
}

// Only newly added notes can acknowledge a break. Reusing an old canary note would
// let a second, unrelated change to the same symbol through without review.
export const unexpectedBreaks = (
  failures: readonly string[],
  addedNotes: readonly string[],
  versions: ReadonlyMap<string, string>
) => {
  const remaining = new Set(failures)
  const errors: string[] = []

  for (const file of addedNotes) {
    const text = readFileSync(file, 'utf8')

    if (!text.includes('Breaking API:')) continue
    const { body, changes } = readNote(file, text)

    for (const [, diagnostic] of body.matchAll(/Breaking API:\s*`([^`]+)`/g)) {
      if (diagnostic === undefined) continue

      const owner = diagnostic.match(/: (@yolk-sdk\/[^/:\s]+)/)?.[1]
      const bump = owner && changes[owner]

      if (
        !owner ||
        !(bump === 'major' || (bump === 'minor' && versions.get(owner)?.startsWith('0.')))
      )
        errors.push(`${file}: missing breaking bump for ${diagnostic}`)
      else if (!remaining.delete(diagnostic))
        errors.push(`${file}: stale or duplicate break: ${diagnostic}`)
    }
  }

  return [...remaining, ...errors]
}

export const noteCoverage = (root: string) => {
  const directory = join(root, '.changeset')

  const [group] = Option.getOrThrowWith(
    config(readFileSync(join(directory, 'config.json'), 'utf8')),
    () => new Error('Expected one fixed changeset group')
  ).fixed

  const publicNames = readdirSync(join(root, 'packages'), { withFileTypes: true }).flatMap(
    entry => {
      const path = join(root, 'packages', entry.name, 'package.json')

      if (!entry.isDirectory() || !existsSync(path)) return []

      const pkg = Option.getOrThrowWith(
        manifest(readFileSync(path, 'utf8')),
        () => new Error(`Invalid manifest: ${path}`)
      )

      return pkg.private ? [] : [pkg.name]
    }
  )

  if (!publicNames.length || publicNames.sort().join('\n') !== [...group].sort().join('\n'))
    throw new Error('Fixed group must contain every public package exactly once')

  const state = join(directory, 'pre.json')

  const previous = existsSync(state)
    ? Option.getOrThrowWith(
        pre(readFileSync(state, 'utf8')),
        () => new Error('Invalid prerelease state')
      )
    : undefined

  const consumed = new Set(previous?.mode === 'pre' ? previous.changesets : [])
  const covered = new Set<string>()

  for (const file of readdirSync(directory)) {
    if (!isNote(file) || consumed.has(file.slice(0, -3))) continue

    const { changes } = readNote(join(directory, file))

    for (const [name, bump] of Object.entries(changes)) {
      if (!group.includes(name)) throw new Error(`${file}: unexpected package ${name}`)

      if (bump !== 'none') covered.add(name)
    }
  }

  return publicNames.filter(name => !covered.has(name))
}
