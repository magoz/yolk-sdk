import { relative } from 'node:path'
import { BaseSequencer, type TestSpecification } from 'vitest/node'
import weights from './unit-durations.json' with { type: 'json' }

// Every runner must see identical weights. Never partition from a runner-local cache or
// download: a partial restore on even one runner could silently omit files.
export const partition = <T>(
  files: readonly T[],
  count: number,
  identify: (file: T) => string,
  durations: Readonly<Record<string, number>> = weights
) => {
  const shards = Array.from({ length: count }, () => ({ ms: 0, files: new Array<T>() }))

  const jobs = files.map(file => {
    const path = identify(file)

    // Include a fixed worker/import cost even for a new file.
    return { file, path, ms: 400 + (durations[path] ?? 0) }
  })

  jobs.sort((a, b) => b.ms - a.ms || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))

  for (const job of jobs) {
    const next = shards.reduce((a, b) => (a.ms <= b.ms ? a : b))
    next.files.push(job.file)
    next.ms += job.ms
  }

  return shards
}

export class UnitSequencer extends BaseSequencer {
  override shard(files: TestSpecification[]) {
    const shard = this.ctx.config.shard

    if (!shard) return Promise.resolve(files)

    const shards = partition(files, shard.count, spec =>
      relative(this.ctx.config.root, spec.moduleId)
    )

    const selected = shards[shard.index - 1]

    if (!selected) throw new Error('Invalid shard index')

    return Promise.resolve(selected.files)
  }
}
