/**
 * The Effect peer rule `pnpm packages:exports` checks for every public package
 * (`patterns/PACKAGE_DISTRIBUTION.md`, "Dependency Policy"). Pure functions over manifest fields,
 * source text, and the `pnpm-workspace.yaml` text, so tests drive them without the repository.
 */

/** A manifest's dependency map: package name to version range. */
export type DependencyRecord = Readonly<Record<string, string>>

/** The manifest fields the rule reads. */
export type EffectPeerManifest = {
  readonly dependencies: DependencyRecord
  readonly peerDependencies: DependencyRecord
  readonly devDependencies: DependencyRecord
}

/** `effect` and every `@effect/*` package: host-owned singletons. */
export const isEffectPackage = (name: string) => name === 'effect' || name.startsWith('@effect/')

/** The `catalog:` block of `pnpm-workspace.yaml`: `name: version` lines, two-space indented. */
export const parseCatalogVersions = (workspaceYaml: string): ReadonlyMap<string, string> => {
  const lines = workspaceYaml.split('\n')
  const start = lines.indexOf('catalog:')
  const block = start === -1 ? [] : lines.slice(start + 1)
  const end = block.findIndex(line => !line.startsWith('  '))

  return new Map(
    (end === -1 ? block : block.slice(0, end)).flatMap(line => {
      const match = /^ {2}'?([^':]+)'?: (\S+)$/.exec(line)

      return match?.[1] !== undefined && match[2] !== undefined ? [[match[1], match[2]]] : []
    })
  )
}

const plainVersion = /^(\d+)\.(\d+)\.(\d+)$/

/** Effect-family catalog entries that cannot anchor a peer range, and a missing `effect`. */
export const catalogFailures = (catalog: ReadonlyMap<string, string>): ReadonlyArray<string> => [
  ...(catalog.has('effect') ? [] : ['pnpm-workspace.yaml catalog does not pin effect']),
  ...[...catalog].flatMap(([name, version]) =>
    isEffectPackage(name) && !plainVersion.test(version)
      ? [`pnpm-workspace.yaml catalog ${name} must be a plain M.m.p version, not ${version}`]
      : []
  )
]

/**
 * Whether `range` is `~<major>.<minor>.<floor>` on the catalog version's major and minor, with a
 * floor no higher than its patch: hosts get Effect patch releases, and a minor (Yolk calls the
 * unstable `effect/http`, `effect/process`, and `effect/socket` modules, which minors change) is a
 * new Yolk release. Undefined when the catalog version is not plain (`catalogFailures` reports it).
 */
const admitsPeerRange = (range: string, version: string): boolean | undefined => {
  const catalogParts = plainVersion.exec(version)

  if (catalogParts === null) return undefined

  const [, major, minor, patch] = catalogParts
  const rangeParts = /^~(\d+)\.(\d+)\.(\d+)$/.exec(range)

  return (
    rangeParts !== null &&
    rangeParts[1] === major &&
    rangeParts[2] === minor &&
    Number(rangeParts[3]) <= Number(patch)
  )
}

const expectedPeerRange = (version: string) => {
  const [major, minor, patch] = version.split('.')

  return `~${major}.${minor}.<0 to ${patch}>`
}

/**
 * Effect-family packages one source file imports: static, type, re-export, bare side-effect, and
 * dynamic imports, in single or double quotes.
 */
export const importedEffectPackages = (sourceText: string): ReadonlyArray<string> =>
  Array.from(
    sourceText.matchAll(
      /\b(?:from|import)\s*\(?\s*(['"])(@effect\/[a-z0-9-]+|effect)(?:\/[^'"]*)?\1/g
    ),
    match => match[2] ?? ''
  ).filter(name => name !== '')

/**
 * Failures of one package against the rule: no Effect-family dependency, every imported one a
 * peer, each peer range a tilde range on its catalog version's minor, and each peer a `catalog:`
 * dev dependency.
 */
export const effectPeerFailures = (options: {
  readonly label: string
  readonly manifest: EffectPeerManifest
  readonly imports: ReadonlyArray<string>
  readonly catalog: ReadonlyMap<string, string>
}): ReadonlyArray<string> => {
  const { label, manifest, imports, catalog } = options
  const failures: Array<string> = []

  for (const name of Object.keys(manifest.dependencies).filter(isEffectPackage)) {
    failures.push(`${label} must take ${name} as a peer dependency, not a dependency`)
  }

  for (const name of [...new Set(imports)].sort()) {
    if (manifest.peerDependencies[name] === undefined) {
      failures.push(`${label} imports ${name} but does not declare it as a peer dependency`)
    }
  }

  for (const [name, range] of Object.entries(manifest.peerDependencies)) {
    if (!isEffectPackage(name)) continue

    const version = catalog.get(name)

    if (version === undefined) {
      failures.push(`${label} peers ${name}, which the pnpm-workspace.yaml catalog does not pin`)
      continue
    }

    if (admitsPeerRange(range, version) === false) {
      failures.push(
        `${label} peer ${name} must be ${expectedPeerRange(version)} (catalog ${version}), not ${range}`
      )
    }

    if (manifest.devDependencies[name] !== 'catalog:') {
      failures.push(`${label} must keep ${name} as a "catalog:" dev dependency`)
    }
  }

  return failures
}
