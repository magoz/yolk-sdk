// Runs in publish.yml with OIDC. Only npm dist-tag needs credentials.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { Effect, Schema } from 'effect'

const canary = /^\d+\.\d+\.\d+-canary\.\d+$/

const stable = /^\d+\.\d+\.\d+$/

const manifest = Schema.decodeUnknownPromise(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.String.check(Schema.isPattern(/^@yolk-sdk\/[a-z0-9-]+$/)),
      version: Schema.String,
      private: Schema.optionalKey(Schema.Boolean)
    })
  )
)

const metadata = Schema.decodeUnknownPromise(
  Schema.Struct({
    'dist-tags': Schema.Struct({
      latest: Schema.String,
      canary: Schema.optionalKey(Schema.String)
    }),
    versions: Schema.Record(Schema.String, Schema.Unknown)
  })
)

const newerCanary = (candidate: string, version: string) =>
  canary.test(candidate) && candidate.localeCompare(version, 'en', { numeric: true }) > 0

export async function taggedRelease(root: string) {
  const dirs = readdirSync(resolve(root, 'packages'), { withFileTypes: true }).filter(dir =>
    dir.isDirectory()
  )

  const manifests = await Promise.all(
    dirs.map(dir =>
      manifest(readFileSync(resolve(root, 'packages', dir.name, 'package.json'), 'utf8'))
    )
  )

  const packages = manifests.filter(pkg => !pkg.private)
  const names = packages.map(pkg => pkg.name)
  const versions = new Set(packages.map(pkg => pkg.version))
  const [version] = versions
  assert(
    versions.size === 1 && version && canary.test(version),
    'Expected one lockstep canary version'
  )
  execFileSync('git', ['merge-base', '--is-ancestor', `refs/tags/v${version}`, 'HEAD'], {
    cwd: root
  })

  // Reruns check out the original commit. A newer release tag can precede npm visibility.
  const tags = execFileSync('git', ['tag', '--list', 'v*'], { cwd: root, encoding: 'utf8' })

  const releases = tags
    .trim()
    .split('\n')
    .map(tag => tag.slice(1))

  if (releases.some(tag => stable.test(tag))) return
  assert(!releases.some(tag => newerCanary(tag, version)), 'A newer canary is tagged')

  // A partial stable publish has no git tag. Check main before trusting cached npm data.
  for (const dir of dirs) {
    const current = await manifest(
      execFileSync(
        'git',
        ['show', `refs/remotes/origin/release-main:packages/${dir.name}/package.json`],
        { cwd: root, encoding: 'utf8' }
      )
    )

    if (!current.private) assert.equal(current.version, version, `${current.name} advanced on main`)
  }

  return { names, version }
}

async function view(name: string) {
  const response = await fetch(`https://registry.npmjs.org/${name.replace('/', '%2f')}`, {
    headers: { accept: 'application/vnd.npm.install-v1+json' },
    signal: AbortSignal.timeout(30_000)
  })

  assert(response.ok, `${name}: npm returned ${response.status}`)
  const data = await metadata(await response.json())

  return { ...data['dist-tags'], versions: Object.keys(data.versions) }
}

export async function syncLatest(
  { names, version }: { names: readonly string[]; version: string },
  registry: {
    view: typeof view
    promote: (name: string, version: string) => void
    wait: () => Promise<void>
  }
) {
  assert(names.length && canary.test(version), 'Expected a canary release')
  // npm may accept a publish minutes before the version becomes public. Never start
  // writing during that window. After writing, wait for visibility without writing again.
  let verifying = false

  let waits = 0

  while (true) {
    const packages = await Promise.all(
      names.map(async name => ({ name, ...(await registry.view(name)) }))
    )

    if (packages.some(pkg => pkg.versions.some(v => stable.test(v)) || stable.test(pkg.latest))) {
      console.log('Stable release exists; leaving latest alone.')

      return
    }

    for (const pkg of packages) {
      for (const value of [...pkg.versions, pkg.latest, pkg.canary ?? version]) {
        assert(!newerCanary(value, version), `${pkg.name} already has a newer canary: ${value}`)
      }

      assert(canary.test(pkg.latest), `Unexpected latest for ${pkg.name}: ${pkg.latest}`)
    }

    const pending = packages.filter(
      pkg => pkg.canary !== version || !pkg.versions.includes(version)
    )

    const behind = packages.filter(pkg => pkg.latest !== version)

    if (!pending.length && !behind.length) {
      console.log(`Verified ${names.length} packages: latest = canary = ${version}`)

      return
    }

    if (!pending.length && !verifying) {
      for (const pkg of behind) registry.promote(pkg.name, version)
      verifying = true
      waits = 0
      continue
    }

    if (waits >= (verifying ? 5 : 44)) {
      throw new Error('npm tags did not converge. Run sync-latest after npm validation completes.')
    }

    console.log(
      `Waiting for ${version}:`,
      (pending.length ? pending : behind).map(pkg => pkg.name)
    )
    await registry.wait()
    waits++
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  assert(process.argv[2] === '--apply' && process.env.GITHUB_REF === 'refs/heads/main')
  const release = await taggedRelease(process.cwd())

  if (!release) console.log('Stable release tagged; leaving latest alone.')
  else
    await syncLatest(release, {
      view,
      promote: (name, version) => {
        execFileSync('npm', ['dist-tag', 'add', `${name}@${version}`, 'latest'], {
          stdio: 'inherit'
        })
      },
      wait: () => Effect.runPromise(Effect.sleep('30 seconds'))
    })
}
