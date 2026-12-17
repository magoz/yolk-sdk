import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

// A source archive, CI runner or checkout with its own hook manager needs no Git writes.
function install() {
  const git = (...args) => spawnSync('git', args, { encoding: 'utf8' })

  if (git('config', '--get', 'core.hooksPath').status !== 1) return false

  const hook = git('rev-parse', '--git-path', 'hooks/pre-push')
  const dir = git('rev-parse', '--git-dir')

  if (hook.status !== 0 || dir.status !== 0) return false

  const path = hook.stdout.trim()
  const source = readFileSync('hooks/pre-push')
  const current = lstatSync(path, { throwIfNoEntry: false })

  if (current) {
    if (!current.isFile() || !(current.mode & 0o111) || !readFileSync(path).equals(source)) {
      return false
    }
  } else {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, source, { flag: 'wx', mode: 0o755 })
  }

  const marker = join(dir.stdout.trim(), 'yolk-pre-push')

  if (!existsSync(marker)) writeFileSync(marker, '', { flag: 'wx' })

  return true
}

if (!process.env.CI && existsSync('.git') && existsSync('hooks/pre-push') && !install()) {
  console.warn('Leaving Git hooks unchanged. Run pnpm pre-push before pushing.')
}
