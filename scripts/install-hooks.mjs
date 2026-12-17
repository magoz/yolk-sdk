import { spawnSync } from 'node:child_process'
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'

function createOnce(create) {
  try {
    create()
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }
}

// Publish only complete bytes. A parallel install can win the link; never replace its file.
function publish(path, source) {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = mkdtempSync(join(dirname(path), '.yolk-'))
  const staged = join(tmp, 'pre-push')

  try {
    writeFileSync(staged, source, { flag: 'wx', mode: 0o755 })
    createOnce(() => linkSync(staged, path))
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

function install() {
  const git = (...args) => spawnSync('git', args, { encoding: 'utf8' })

  if (git('config', '--get', 'core.hooksPath').status !== 1) return false

  const hook = git('rev-parse', '--git-path', 'hooks/pre-push')
  const dir = git('rev-parse', '--git-dir')

  if (hook.status !== 0 || dir.status !== 0) return false

  const path = hook.stdout.trim()
  const source = readFileSync('hooks/pre-push')

  if (!lstatSync(path, { throwIfNoEntry: false })) publish(path, source)

  const current = lstatSync(path)

  if (!current.isFile() || !(current.mode & 0o111) || !readFileSync(path).equals(source))
    return false

  const marker = join(dir.stdout.trim(), 'yolk-pre-push')

  createOnce(() => writeFileSync(marker, '', { flag: 'wx' }))

  return lstatSync(marker).isFile()
}

if (!process.env.CI && existsSync('.git') && existsSync('hooks/pre-push')) {
  try {
    if (!install()) console.warn('Leaving Git hooks unchanged. Run pnpm pre-push before pushing.')
  } catch (error) {
    // Git metadata can be read-only or on a filesystem without hard links.
    if (!error.syscall) throw error

    console.warn(`Hook setup failed: ${error.message}. Run pnpm pre-push before pushing.`)
  }
}
