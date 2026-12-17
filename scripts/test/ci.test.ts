import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import { parse } from 'yaml'
import { record } from '../ci-reporter.ts'

const scratch = () => {
  // The fake pnpm must execute even in a runner with a noexec temporary directory.
  const dir = mkdtempSync(resolve('node_modules/yolk-ci-'))

  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))

  return dir
}

describe('CI gates', () => {
  it('installs only into a free hooks directory and respects custom hooks', () => {
    const dir = scratch()

    const env: NodeJS.ProcessEnv = {
      NODE_ENV: 'test',
      PATH: process.env.PATH,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1'
    }

    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' })

    const install = () =>
      execFileSync(process.execPath, [resolve('scripts/install-hooks.mjs')], { cwd: dir, env })

    git('init', '-q')
    mkdirSync(join(dir, 'hooks'))
    writeFileSync(join(dir, 'hooks/pre-push'), '')
    writeFileSync(join(dir, '.git/hooks/pre-commit'), '')
    install()
    expect(git('config', '--local', '--list')).not.toContain('hookspath')
    rmSync(join(dir, '.git/hooks/pre-commit'))
    install()
    expect(git('config', 'core.hooksPath').trim()).toBe('hooks')
    git('config', 'core.hooksPath', 'custom')
    install()
    expect(git('config', 'core.hooksPath').trim()).toBe('custom')
  })

  it('keeps every full check and unit shard behind a fail-closed hosted job', () => {
    const workflow: unknown = parse(readFileSync('.github/workflows/verify.yml', 'utf8'))

    expect(workflow).toMatchObject({
      permissions: { contents: 'read' },
      jobs: {
        static: {
          'runs-on': 'ubuntu-latest',
          strategy: { matrix: { suite: ['types', 'packages', 'tools', 'source'] } }
        },
        suites: {
          'runs-on': 'ubuntu-latest',
          strategy: { matrix: { part: ['1/3', '2/3', '3/3', 'db', 'workflow'] } }
        },
        fast: { 'runs-on': 'ubuntu-latest' },
        e2e: { 'runs-on': 'ubuntu-24.04' }
      }
    })

    for (const [name, dependency] of [
      ['check', 'static'],
      ['test', 'suites']
    ]) {
      expect(workflow).toMatchObject({
        jobs: {
          [name]: {
            needs: dependency,
            if: 'always() && github.event.pull_request.draft != true',
            steps: [{ run: 'test "${{ needs.' + dependency + '.result }}" = success' }]
          }
        }
      })
    }
  })

  it('collects parallel failures and never treats a failed push lane as success', () => {
    const dir = scratch()

    writeFileSync(join(dir, 'pnpm'), '#!/bin/sh\necho "$1"\ntest "$1" != check:source\n', {
      mode: 0o755
    })

    const result = spawnSync('bash', ['scripts/ci.sh', 'push'], {
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
      encoding: 'utf8'
    })

    expect(result.status).toBe(1)
    expect(result.stdout.trim().split('\n').sort()).toEqual([
      'check:source',
      'check:types',
      'models:check',
      'test:unit:since'
    ])
    expect(result.stderr).toContain('check:source failed')
  })
})

describe('test history', () => {
  it('never excuses a persistent failure or lets a new flake quarantine itself', () => {
    expect(record(['flake'], 'flake').blocks).toBe(true)
    expect(record(['flake', 'flake'], 'flake').blocks).toBe(false)
    expect(record(['flake', 'flake'], 'fail').blocks).toBe(true)
    expect(
      record(
        [
          'flake',
          'flake',
          'pass',
          'pass',
          'pass',
          'pass',
          'pass',
          'pass',
          'pass',
          'pass',
          'pass',
          'pass'
        ],
        'flake'
      ).blocks
    ).toBe(true)
  })

  it('a real Vitest retry fails until two main observations, then still runs the test', () => {
    const dir = scratch()
    const file = join(dir, 'sample.test.js')
    const previous = join(dir, 'previous')

    mkdirSync(previous)
    writeFileSync(file, `let runs = 0; it('recovers', () => expect(++runs).toBe(2))`)

    for (const status of [1, 1, 0]) {
      const result = spawnSync(
        process.execPath,
        [
          resolve('node_modules/vitest/vitest.mjs'),
          'run',
          '--globals',
          '--retry=1',
          `--reporter=${resolve('scripts/ci-reporter.ts')}`
        ],
        {
          cwd: dir,
          env: { ...process.env, RUNNER_TEMP: dir, GITHUB_STEP_SUMMARY: '' },
          encoding: 'utf8'
        }
      )

      expect(result.stderr).toContain('Retry passed')
      expect(result.status).toBe(status)
      writeFileSync(join(previous, 'history.json'), readFileSync(join(dir, 'history.json')))
    }
  })
})
