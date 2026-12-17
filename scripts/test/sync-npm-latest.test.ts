import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { syncLatest, taggedRelease } from '../sync-npm-latest.ts'

const version = '0.1.0-canary.100'

const old = '0.1.0-canary.99'

const release = { names: ['agent', 'connectors'], version }

const published = { versions: [old, version], canary: version, latest: old }

it('requires a tagged lockstep ancestor and rejects stale runs before npm catches up', async ({
  onTestFinished
}) => {
  const root = mkdtempSync(join(tmpdir(), 'sync-npm-'))
  onTestFinished(() => rmSync(root, { recursive: true, force: true }))

  const git = (...args: string[]) =>
    execFileSync(
      'git',
      [
        '-c',
        'commit.gpgsign=false',
        '-c',
        'tag.gpgsign=false',
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.com',
        ...args
      ],
      {
        cwd: root
      }
    )

  const pkg = (name: string, value: string, hidden: boolean) => {
    const dir = join(root, 'packages', name)
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, 'package.json'),
      JSON.stringify({ name: `@yolk-sdk/${name}`, version: value, private: hidden })
    )
  }

  git('init', '-q')
  pkg('internal', '0.0.0', true)
  pkg('agent', version, false)
  pkg('connectors', version, false)
  git('add', 'packages')
  git('commit', '-qm', 'base')
  git('commit', '--allow-empty', '-qm', 'release')
  git('tag', '-a', `v${version}`, '-m', 'release')
  git('update-ref', 'refs/remotes/origin/release-main', 'HEAD')
  pkg('connectors', old, false)
  await expect(taggedRelease(root)).rejects.toThrow('lockstep')
  pkg('connectors', version, false)
  git('checkout', '-q', 'HEAD~1')
  await expect(taggedRelease(root)).rejects.toThrow('merge-base')
  git('checkout', '-q', `v${version}`)
  await expect(taggedRelease(root)).resolves.toEqual({
    names: ['@yolk-sdk/agent', '@yolk-sdk/connectors'],
    version
  })
  pkg('agent', '0.1.0', false)
  git('commit', '-qam', 'prepare stable')
  git('update-ref', 'refs/remotes/origin/release-main', 'HEAD')
  git('checkout', '-q', `v${version}`)
  await expect(taggedRelease(root)).rejects.toThrow('advanced on main')
  git('tag', 'v0.1.0-canary.101')
  await expect(taggedRelease(root)).rejects.toThrow('newer canary')
  git('tag', 'v0.1.0')
  await expect(taggedRelease(root)).resolves.toBeUndefined()
})

it('waits for all packages, skips current tags and verifies after a delayed registry update', async () => {
  let waits = 0
  const promote = vi.fn()

  await syncLatest(release, {
    view: async name => {
      if (name === 'agent') return waits < 3 ? published : { ...published, latest: version }

      if (waits === 0) return { ...published, versions: [old] }

      if (waits === 1) return { ...published, canary: old }

      return { ...published, latest: version }
    },
    promote,
    wait: async () => {
      expect(promote).toHaveBeenCalledTimes(waits < 2 ? 0 : 1)
      waits++
    }
  })

  expect(waits).toBe(3)
  expect(promote.mock.calls).toEqual([['agent', version]])
})

it('reserves verification reads when npm exposes the canary on the last attempt', async () => {
  let waits = 0
  const promote = vi.fn()

  await syncLatest(release, {
    view: async () => ({
      ...published,
      canary: waits < 44 ? old : version,
      latest: waits < 45 ? old : version
    }),
    promote,
    wait: async () => {
      waits++
    }
  })

  expect(waits).toBe(45)
  expect(promote).toHaveBeenCalledTimes(2)
})

it('stops promotion for the whole group after even one stable release', async () => {
  const promote = vi.fn()

  await syncLatest(release, {
    view: async name =>
      name === 'agent' ? published : { ...published, versions: ['0.0.1', version] },
    promote,
    wait: async () => expect.fail('unexpected wait')
  })

  expect(promote).not.toHaveBeenCalled()
})

it('rejects a stale workflow before changing any tags', async () => {
  const promote = vi.fn()

  await expect(
    syncLatest(release, {
      view: async name =>
        name === 'agent' ? published : { ...published, latest: '0.1.0-canary.101' },
      promote,
      wait: async () => expect.fail('unexpected wait')
    })
  ).rejects.toThrow('newer canary')

  expect(promote).not.toHaveBeenCalled()
})

it('resumes a partial failure without repeating successful writes', async () => {
  const updated = new Set<string>()

  const promote = vi.fn((name: string) => {
    if (name === 'connectors' && promote.mock.calls.length === 2) throw new Error('npm denied')
    updated.add(name)
  })

  const registry = {
    view: async (name: string) =>
      updated.has(name) ? { ...published, latest: version } : published,
    promote,
    wait: async () => expect.fail('unexpected wait')
  }

  await expect(syncLatest(release, registry)).rejects.toThrow('npm denied')
  await syncLatest(release, registry)
  await syncLatest(release, registry)
  expect(promote.mock.calls.map(([name]) => name)).toEqual(['agent', 'connectors', 'connectors'])
})
