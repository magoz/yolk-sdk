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
    if (
      file.startsWith('.') ||
      !file.endsWith('.md') ||
      file === 'README.md' ||
      consumed.has(file.slice(0, -3))
    )
      continue

    const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(
      readFileSync(join(directory, file), 'utf8')
    )

    if (!match || !match[2]?.trim())
      throw new Error(`Missing front matter or release note: ${file}`)

    const changes = Option.getOrThrowWith(
      bumps(parse(match[1])),
      () => new Error(`Invalid changeset: ${file}`)
    )

    for (const [name, bump] of Object.entries(changes)) {
      if (!group.includes(name)) throw new Error(`${file}: unexpected package ${name}`)

      if (bump !== 'none') covered.add(name)
    }
  }

  return publicNames.filter(name => !covered.has(name))
}
