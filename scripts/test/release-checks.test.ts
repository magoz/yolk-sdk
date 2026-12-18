import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { compareApi } from '../api-compatibility.ts'
import { subpathFailures } from '../package-catalog.ts'
import { noteCoverage, unexpectedBreaks } from '../release-notes.ts'

const fixture = () => {
  const root = mkdtempSync(join(tmpdir(), 'yolk-release-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))

  return root
}

it('requires real unconsumed notes across exactly the fixed group', () => {
  const root = fixture()
  const dir = join(root, '.changeset')
  mkdirSync(dir)

  for (const name of ['a', 'b', 'private']) {
    const pkg = join(root, 'packages', name)
    mkdirSync(pkg, { recursive: true })
    writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name, private: name === 'private' }))
  }

  writeFileSync(join(dir, 'config.json'), JSON.stringify({ fixed: [['a', 'b']] }))
  writeFileSync(join(dir, 'pre.json'), JSON.stringify({ mode: 'pre', changesets: ['old'] }))
  writeFileSync(join(dir, 'old.md'), '---\nb: major\n---\nPrior canary')
  writeFileSync(join(dir, 'readme.md'), '---\nb: major\n---\nIgnored by Changesets')
  writeFileSync(join(dir, 'new.md'), '---\na: patch\nb: none\n---\nFix a')
  expect(noteCoverage(root)).toEqual(['b'])
  writeFileSync(join(dir, 'rest.md'), '---\nb: patch\n---\n  ')
  expect(() => noteCoverage(root)).toThrow('Missing front matter or release note')
  writeFileSync(join(dir, 'rest.md'), '---\r\nb: patch\r\n---\r\nLockstep')
  expect(noteCoverage(root)).toEqual([])
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ fixed: [['a']] }))
  expect(() => noteCoverage(root)).toThrow('Fixed group')
})

it('matches only the exact break in a new note with the right owner and bump', () => {
  const file = join(fixture(), 'change.md')
  const failure = 'Incompatible type: @yolk-sdk/agent/protocol: Event'
  const versions = new Map([['@yolk-sdk/agent', '0.1.0-canary.191']])

  const note = (pkg: string, bump: string) =>
    writeFileSync(file, `---\n'${pkg}': ${bump}\n---\nBreaking API: \`${failure}\``)

  note('@yolk-sdk/agent', 'minor')
  expect(unexpectedBreaks([failure], [], versions)).toEqual([failure])
  expect(unexpectedBreaks([failure, 'another'], [file], versions)).toEqual(['another'])
  expect(unexpectedBreaks([], [file], versions)).toEqual([expect.stringContaining('stale')])
  note('@yolk-sdk/pool', 'major')
  expect(unexpectedBreaks([failure], [file], versions)).toContain(failure)
  note('@yolk-sdk/agent', 'patch')
  expect(unexpectedBreaks([failure], [file], versions)).toContain(failure)
  versions.set('@yolk-sdk/agent', '1.0.0')
  note('@yolk-sdk/agent', 'minor')
  expect(unexpectedBreaks([failure], [file], versions)).toContain(failure)
  note('@yolk-sdk/agent', 'major')
  expect(unexpectedBreaks([failure], [file], versions)).toEqual([])
})

it('checks subpaths in the owning package and each public document independently', () => {
  const architecture =
    '## Public Shape\n- `@yolk-sdk/a` exports `./x`\n- `@yolk-sdk/b` exports `./shared`'

  const keys = ['.', './package.json', './shared']
  const full = '`@yolk-sdk/a/shared`'
  expect(subpathFailures('@yolk-sdk/a', keys, architecture, full, full)).toEqual([
    `${full} missing from architecture`
  ])
  expect(
    subpathFailures('@yolk-sdk/a', keys, architecture.replace('./x', './shared'), '', '')
  ).toEqual([`${full} missing from README`, `${full} missing from API reference`])
})

it('accepts unchanged Effect unions inheriting methods from the same dependency', () => {
  // Both source copies must resolve the installed Effect declarations, like the real comparison.
  const dir = mkdtempSync(join(process.cwd(), 'node_modules', 'yolk-release-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))

  const entry = (version: string) => {
    const file = join(dir, `${version}.ts`)
    writeFileSync(
      file,
      `import { Schema } from 'effect'
      export class A extends Schema.TaggedClass<A>()('A', { value: Schema.String }) {}
      export class B extends Schema.TaggedClass<B>()('B', { value: Schema.String }) {}
      export const Union = Schema.Union([A, B])`
    )

    return { specifier: 'pkg', file }
  }

  expect(compareApi([entry('before')], [entry('after')])).toEqual([])
})

it('finds removed paths, lost re-exports, erased values, narrowed inputs and required fields', () => {
  const dir = fixture()

  const entry = (version: string, source: string) => {
    const file = join(dir, `${version}.ts`)
    writeFileSync(file, source)

    return { specifier: 'pkg', file }
  }

  writeFileSync(join(dir, 'helper.ts'), 'export const helper = 1; export class Item {}')

  const old = entry(
    'before',
    `export { helper, Item } from './helper';
    export interface Config { id: string; reservePercent?: number }
    export interface Channel { send(data: string): void }
    export interface Logger { log(data: string): void }
    export declare class Factory { static create(): Factory }
    export type Options = { id: string }; export declare function run(s: string): string;
    export declare function wider(s: string): string; export type Box<T> = { value: T }
    export class Stable { private id: string; read(): string { return this.id } }`
  )

  const current = entry(
    'after',
    `export type { Item } from './helper';
    export interface Config { id: string }
    export interface Channel { send(data: 'only'): void }
    export interface Logger { log(data: string | number): void }
    export declare class Factory { create(): Factory }
    export type Options = { id: string, required: boolean }; export declare function run(s: 'x'): string;
    export declare function wider(s: string | number): string; export type Box<T> = { value: T }; export const added = 0
    export class Stable { private id: string; read(): string { return this.id.trim() } }`
  )

  expect(compareApi([old, { ...old, specifier: 'pkg/lost' }], [current]).sort()).toEqual([
    'Incompatible type: pkg: Channel',
    'Incompatible type: pkg: Config',
    'Incompatible type: pkg: Factory',
    'Incompatible type: pkg: Options',
    'Incompatible value: pkg: Factory',
    'Incompatible value: pkg: Item',
    'Incompatible value: pkg: run',
    'Removed export: pkg: helper',
    'Removed subpath: pkg/lost'
  ])
})
