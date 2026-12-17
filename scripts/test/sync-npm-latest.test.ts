import { expect, it, vi } from 'vitest'
import { syncLatest } from '../sync-npm-latest.ts'

const version = '0.1.0-canary.100'

const old = '0.1.0-canary.99'

const release = { names: ['agent', 'connectors'], version }

const published = { versions: [old, version], canary: version, latest: old }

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
