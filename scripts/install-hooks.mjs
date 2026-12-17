import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'

// A source archive, CI runner or checkout with its own hook manager needs no Git writes.
if (!process.env.CI && existsSync('.git') && existsSync('hooks/pre-push')) {
  const git = (...args) => spawnSync('git', args, { encoding: 'utf8' })
  const current = git('config', '--get', 'core.hooksPath')

  const hooks = git('rev-parse', '--git-path', 'hooks')

  const available =
    hooks.status === 0 &&
    (!existsSync(hooks.stdout.trim()) ||
      readdirSync(hooks.stdout.trim()).every(file => file.endsWith('.sample')))

  if (current.status === 1 && available) {
    if (git('config', '--local', 'core.hooksPath', 'hooks').status !== 0) {
      throw new Error('Could not install pre-push hook; check repository permissions')
    }
  } else if (current.stdout?.trim() !== 'hooks') {
    console.warn('Leaving Git hooks unchanged. Run pnpm pre-push before pushing.')
  }
}
