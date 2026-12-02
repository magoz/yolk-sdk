import { describe, expect, it } from 'vitest'
import {
  catalogFailures,
  effectPeerFailures,
  importedEffectPackages,
  parseCatalogVersions,
  type EffectPeerManifest
} from '../effect-peers.ts'

const label = 'packages/x/package.json'

const catalog = (version: string) =>
  new Map([
    ['effect', version],
    ['@effect/platform-node', version]
  ])

const peerManifest = (range: string): EffectPeerManifest => ({
  dependencies: {},
  peerDependencies: { effect: range },
  devDependencies: { effect: 'catalog:' }
})

const failuresFor = (range: string, version: string) =>
  effectPeerFailures({
    label,
    manifest: peerManifest(range),
    imports: ['effect'],
    catalog: catalog(version)
  })

describe('effect peer ranges', () => {
  it('accepts a tilde range on the catalog minor', () => {
    expect(failuresFor('~4.2.0', '4.2.0')).toEqual([])
  })

  it('accepts a patch floor up to the catalog patch on the same minor', () => {
    expect(failuresFor('~4.2.3', '4.2.3')).toEqual([])
    expect(failuresFor('~4.2.0', '4.2.3')).toEqual([])
  })

  it('refuses a caret range, which admits minors Yolk has not been tested on', () => {
    expect(failuresFor('^4.2.0', '4.2.0')).toEqual([
      `${label} peer effect must be ~4.2.<0 to 0> (catalog 4.2.0), not ^4.2.0`
    ])
  })

  it('refuses a floor above the catalog version or on another minor', () => {
    expect(failuresFor('~4.2.5', '4.2.3')).toEqual([
      `${label} peer effect must be ~4.2.<0 to 3> (catalog 4.2.3), not ~4.2.5`
    ])
    expect(failuresFor('~4.1.0', '4.2.0')).toEqual([
      `${label} peer effect must be ~4.2.<0 to 0> (catalog 4.2.0), not ~4.1.0`
    ])
    expect(failuresFor('>=4.2.0', '4.2.0')).toEqual([
      `${label} peer effect must be ~4.2.<0 to 0> (catalog 4.2.0), not >=4.2.0`
    ])
  })

  it('reports an Effect dependency, a missing peer, and a missing catalog dev dependency', () => {
    expect(
      effectPeerFailures({
        label,
        manifest: {
          dependencies: { effect: 'catalog:' },
          peerDependencies: { '@effect/platform-node': '~4.2.0' },
          devDependencies: {}
        },
        imports: ['effect', '@effect/platform-node'],
        catalog: catalog('4.2.0')
      })
    ).toEqual([
      `${label} must take effect as a peer dependency, not a dependency`,
      `${label} imports effect but does not declare it as a peer dependency`,
      `${label} must keep @effect/platform-node as a "catalog:" dev dependency`
    ])
  })
})

describe('imported Effect packages', () => {
  it('finds static, type, re-export, dynamic, and bare imports in either quote style', () => {
    const source = [
      "import { Effect } from 'effect'",
      'import type { Layer } from "effect/Layer"',
      "export * from 'effect/Schema'",
      "import '@effect/platform-node/NodeRuntime'",
      'import "@effect/opentelemetry"',
      "const sql = await import('@effect/sql-pg/PgClient')",
      'const otel = await import("@effect/platform-bun")',
      "import { x } from 'effectful'",
      "import { y } from '@effectx/thing'"
    ].join('\n')

    expect([...new Set(importedEffectPackages(source))].sort()).toEqual([
      '@effect/opentelemetry',
      '@effect/platform-bun',
      '@effect/platform-node',
      '@effect/sql-pg',
      'effect'
    ])
  })
})

describe('the catalog', () => {
  const workspace = (entries: ReadonlyArray<string>) =>
    ['packages:', "  - 'packages/*'", 'catalog:', ...entries, 'overrides:', '  ws: ^8.23.1'].join(
      '\n'
    )

  it('reads plain versions and leaves non-Effect ranges alone', () => {
    const versions = parseCatalogVersions(
      workspace(["  '@effect/vitest': 4.2.0", '  effect: 4.2.0', '  typescript: ^7.0.2'])
    )

    expect(versions.get('effect')).toBe('4.2.0')
    expect(versions.get('@effect/vitest')).toBe('4.2.0')
    expect(versions.has('ws')).toBe(false)
    expect(catalogFailures(versions)).toEqual([])
  })

  it('fails loudly on an Effect version that is not a plain M.m.p', () => {
    const versions = parseCatalogVersions(
      workspace(['  effect: ^4.2.0', "  '@effect/vitest': 4.2.0-beta.1", '  typescript: ^7.0.2'])
    )

    expect(catalogFailures(versions)).toEqual([
      'pnpm-workspace.yaml catalog effect must be a plain M.m.p version, not ^4.2.0',
      'pnpm-workspace.yaml catalog @effect/vitest must be a plain M.m.p version, not 4.2.0-beta.1'
    ])
  })

  it('fails loudly when the catalog has no effect entry', () => {
    expect(catalogFailures(parseCatalogVersions('packages:\n  - x\n'))).toEqual([
      'pnpm-workspace.yaml catalog does not pin effect'
    ])
  })

  it('does not derive a range from a version that is not plain', () => {
    expect(failuresFor('~4.2.0', '^4.2.0')).toEqual([])
  })
})
