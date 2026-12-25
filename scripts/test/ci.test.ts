import { execFile, execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { Predicate } from 'effect'
import { describe, expect, it, onTestFinished } from 'vitest'
import { parse, parseDocument } from 'yaml'
import { readHistory, record } from '../ci-reporter.ts'
import { partition } from '../ci-shards.ts'

const scratch = () => {
  // The fake pnpm must execute even in a runner with a noexec temporary directory.
  const dir = mkdtempSync(resolve('node_modules/yolk-ci-'))

  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))

  return dir
}

describe('CI gates', () => {
  it('installs only pre-push, respects existing hooks and opts in per worktree', async () => {
    const dir = scratch()

    const env: NodeJS.ProcessEnv = {
      NODE_ENV: 'test',
      PATH: `${dir}:${process.env.PATH}`,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1'
    }

    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' })

    const install = () =>
      execFileSync(process.execPath, [resolve('scripts/install-hooks.mjs')], { cwd: dir, env })

    git('init', '-q')
    mkdirSync(join(dir, 'hooks'))
    mkdirSync(join(dir, 'scripts'))
    writeFileSync(join(dir, 'scripts/ci.sh'), '')
    writeFileSync(join(dir, 'hooks/pre-push'), readFileSync('hooks/pre-push'))
    writeFileSync(join(dir, 'pnpm'), '#!/bin/sh\necho "$1"\n', { mode: 0o755 })
    const hook = join(dir, '.git/hooks/pre-push')

    for (const path of ['custom', '/dev/null']) {
      git('config', 'core.hooksPath', path)
      install()
      expect(git('config', 'core.hooksPath').trim()).toBe(path)
      expect(existsSync(hook)).toBe(false)
    }

    git('config', '--unset', 'core.hooksPath')
    writeFileSync(hook, 'custom')
    install()
    expect(readFileSync(hook, 'utf8')).toBe('custom')
    rmSync(hook)
    writeFileSync(join(dir, '.git/hooks/pre-commit'), 'keep')
    install()
    install()
    expect(git('config', '--local', '--list')).not.toContain('hookspath')
    expect(readFileSync(join(dir, '.git/hooks/pre-commit'), 'utf8')).toBe('keep')

    const push = (cwd: string, input: string) =>
      execFileSync(hook, [], { cwd, env, input, encoding: 'utf8' })

    expect(push(dir, '(delete) a b c\n')).toBe('')
    expect(push(dir, 'refs/heads/main a b c\n')).toBe('pre-push\n')
    git('add', 'hooks', 'scripts')
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'init')
    git('worktree', 'add', '-q', '--detach', 'other')
    expect(push(join(dir, 'other'), 'refs/heads/main a b c\n')).toBe('')

    rmSync(hook)
    rmSync(join(dir, '.git/yolk-pre-push'))

    const installs = [dir, join(dir, 'other'), dir].map(cwd =>
      promisify(execFile)(process.execPath, [resolve('scripts/install-hooks.mjs')], { cwd, env })
    )

    await Promise.all(installs)
    expect(readFileSync(hook)).toEqual(readFileSync('hooks/pre-push'))
    expect(push(dir, 'refs/heads/main a b c\n')).toBe('pre-push\n')
    expect(push(join(dir, 'other'), 'refs/heads/main a b c\n')).toBe('pre-push\n')
  })

  it('warns without breaking dependency installation when Git cannot store hooks', () => {
    const dir = scratch()

    const env: NodeJS.ProcessEnv = {
      NODE_ENV: 'test',
      PATH: process.env.PATH,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1'
    }

    execFileSync('git', ['init', '-q', '--template='], { cwd: dir, env })
    mkdirSync(join(dir, 'hooks'))
    writeFileSync(join(dir, 'hooks/pre-push'), readFileSync('hooks/pre-push'))
    writeFileSync(join(dir, '.git/hooks'), 'occupied')

    const result = spawnSync(process.execPath, [resolve('scripts/install-hooks.mjs')], {
      cwd: dir,
      env,
      encoding: 'utf8'
    })

    expect(result.status).toBe(0)
    expect(result.stderr).toContain('pnpm pre-push')
    expect(readFileSync(join(dir, '.git/hooks'), 'utf8')).toBe('occupied')
    expect(existsSync(join(dir, '.git/yolk-pre-push'))).toBe(false)
  })

  it('keeps every full check and unit shard behind a fail-closed hosted job', () => {
    const workflow: unknown = parse(readFileSync('.github/workflows/verify.yml', 'utf8'))
    const event = "(github.event.action != 'edited' || github.event.changes.base)"
    const full = `github.event.pull_request.draft != true && ${event}`

    expect(workflow).toMatchObject({
      on: {
        pull_request: {
          branches: ['main'],
          types: [
            'opened',
            'synchronize',
            'reopened',
            'ready_for_review',
            'edited',
            'converted_to_draft'
          ]
        }
      },
      permissions: { contents: 'read' },
      concurrency: {
        group:
          "verify-${{ github.event.action == 'edited' && !github.event.changes.base && format('edit-{0}', github.run_id) || github.event.pull_request.number || github.run_id }}",
        'cancel-in-progress': "${{ github.event_name == 'pull_request' }}"
      },
      jobs: {
        static: {
          if: full,
          'runs-on': 'ubuntu-latest',
          strategy: {
            matrix: {
              suite: [
                'check:types',
                'check:packages',
                'test:anti-slop',
                'test:scripts --shard=1/2',
                'test:scripts --shard=2/2',
                'models:check',
                'lint',
                'check:metadata',
                'packages:api',
                'packages:report'
              ]
            }
          }
        },
        suites: {
          if: full,
          'runs-on': 'ubuntu-latest',
          strategy: { matrix: { part: ['1/4', '2/4', '3/4', '4/4', 'db', 'workflow'] } }
        },
        fast: {
          'runs-on': 'ubuntu-latest',
          strategy: { matrix: { part: ['source', '1/4', '2/4', '3/4', '4/4'] } },
          if: `github.event_name == 'pull_request' && github.event.pull_request.draft && ${event}`
        },
        e2e: { 'runs-on': 'ubuntu-latest', if: full }
      }
    })

    for (const name of ['check', 'test', 'e2e']) {
      expect(workflow).toMatchObject({
        jobs: {
          [name]: {
            name: `\${{ (github.event.pull_request.draft || (github.event.action == 'edited' && !github.event.changes.base)) && 'deferred ${name}' || '${name}' }}`
          }
        }
      })
    }

    for (const [name, dependency] of [
      ['check', 'static'],
      ['test', 'suites']
    ] as const) {
      expect(workflow).toMatchObject({
        jobs: {
          [name]: {
            needs: dependency,
            if: `always() && ${full}`,
            steps: [{ run: 'test "${{ needs.' + dependency + '.result }}" = success' }]
          }
        }
      })
    }
  })

  it('installs browser libraries only after a failed launch and requires both setup steps', () => {
    const workflow = parseDocument(readFileSync('.github/workflows/verify.yml', 'utf8'))
    const setup = workflow.getIn(['jobs', 'e2e', 'steps', 2, 'run'])

    if (!Predicate.isString(setup)) throw new Error('Missing browser setup')
    expect(workflow.getIn(['jobs', 'e2e', 'steps', 3, 'run'])).toBe('pnpm test:e2e')

    const dir = scratch()
    writeFileSync(
      join(dir, 'pnpm'),
      `#!/bin/bash
echo "$*"
case "$*" in
  'test:pg up') [[ $failure != pg ]] ;;
  *'playwright install --only-shell chromium') [[ $failure != download ]] ;;
  *'exec node '*) [[ $failure != launch && $failure != deps ]] ;;
  *'playwright install-deps chromium') [[ $failure != deps ]] ;;
  *) exit 2 ;;
esac`,
      { mode: 0o755 }
    )

    for (const failure of ['none', 'pg', 'download', 'launch', 'deps']) {
      const result = spawnSync('bash', ['-eo', 'pipefail', '-c', setup], {
        env: { NODE_ENV: 'test', failure, PATH: `${dir}:${process.env.PATH}` },
        encoding: 'utf8'
      })

      expect(result.status).toBe(failure === 'none' || failure === 'launch' ? 0 : 1)
      expect(result.stdout.includes('install-deps')).toBe(
        failure === 'launch' || failure === 'deps'
      )
    }
  })

  it('starts strict on history lookup failure or partial download', () => {
    const workflow = parseDocument(readFileSync('.github/workflows/verify.yml', 'utf8'))
    const restore = workflow.getIn(['jobs', 'suites', 'steps', 1, 'run'])

    if (!Predicate.isString(restore)) throw new Error('Missing history step')

    for (const failure of ['list', 'download', 'none']) {
      const dir = scratch()
      writeFileSync(
        join(dir, 'gh'),
        `#!/bin/bash
if [[ $2 == list ]]; then echo 10; else mkdir -p "\${!#}"; touch "\${!#}/history.json"; fi
[[ $2 != ${failure} ]]
`,
        { mode: 0o755 }
      )

      const output = execFileSync('bash', ['-euc', restore], {
        env: {
          NODE_ENV: 'test',
          PATH: `${dir}:${process.env.PATH}`,
          RUNNER_TEMP: dir,
          GITHUB_RUN_ID: '11',
          PART: '0'
        },
        encoding: 'utf8'
      })

      expect(output.includes('::warning::')).toBe(failure !== 'none')
      expect(existsSync(join(dir, 'previous/history.json'))).toBe(failure === 'none')
    }
  })

  it('finishes the source-writing lint corpus before all Box lanes, including DB and Workflow', () => {
    const dir = scratch()
    writeFileSync(
      join(dir, 'pnpm'),
      `#!/bin/sh
echo "$1"
case "$1" in
  install) exit 0 ;;
  test:anti-slop) touch "$CI_RUNNER_CACHE/clean" ;;
  *) test -f "$CI_RUNNER_CACHE/clean" ;;
esac
`,
      { mode: 0o755 }
    )

    const output = execFileSync('bash', ['scripts/ci.sh', 'box'], {
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, CI_RUNNER_CACHE: dir },
      encoding: 'utf8'
    })
      .trim()
      .split('\n')

    expect(output.slice(0, 3)).toEqual(['install', 'test:anti-slop', 'docs:check'])
    expect(output.slice(3).sort()).toEqual([
      '--filter',
      'check:packages',
      'check:root',
      'check:source',
      'models:check',
      'test:db',
      'test:scripts',
      'test:unit'
    ])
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
    const output = result.stdout.trim().split('\n')

    expect(output[0]).toBe('docs:check')
    expect(output.slice(1).sort()).toEqual([
      'check:root',
      'check:source',
      'models:check',
      'test:unit:since'
    ])
    expect(result.stderr).toContain('check:source failed')
  })

  it.each(['push', 'box'])('waits for docs generation before starting %s readers', mode => {
    const dir = scratch()

    writeFileSync(
      join(dir, 'pnpm'),
      '#!/bin/sh\necho "$1"\nif [ "$1" = docs:check ]; then exit 23; fi\n',
      { mode: 0o755 }
    )

    const result = spawnSync('bash', ['scripts/ci.sh', mode], {
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, CI_RUNNER_CACHE: dir },
      encoding: 'utf8'
    })

    expect(result.status).toBe(23)
    expect(result.stdout.trim().split('\n')).toEqual(
      mode === 'push' ? ['docs:check'] : ['install', 'test:anti-slop', 'docs:check']
    )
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
    const previous = join(dir, 'previous', 'vitest-2-a1')

    mkdirSync(previous, { recursive: true })
    const flaky = `let runs = 0; it('recovers', () => expect(++runs).toBe(2))`

    for (const { status, sibling, ambiguous } of [
      { status: 1 },
      { status: 1 },
      { status: 0 },
      { status: 1, sibling: 'it.skip', ambiguous: 1 },
      { status: 1 }, // A unique case with competing reports must start strict.
      { status: 1, sibling: 'it', ambiguous: 2 }
    ]) {
      writeFileSync(file, sibling ? `${flaky}; ${sibling}('recovers', () => {})` : flaky)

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

      if (sibling === 'it.skip') {
        const duplicate = join(dir, 'previous', 'vitest-3-a1')
        mkdirSync(duplicate)
        writeFileSync(join(duplicate, 'history.json'), readFileSync(join(previous, 'history.json')))
      }

      writeFileSync(join(previous, 'history.json'), readFileSync(join(dir, 'history.json')))

      if (ambiguous !== undefined) {
        const rows = readHistory(join(dir, 'previous')).filter(row => row.history.length === 0)
        expect(rows).toHaveLength(ambiguous)
      }
    }
  })

  it('reports entries and expiry against prior observations only', () => {
    expect(record(['flake'], 'flake')).toMatchObject({
      quarantined: false,
      next: true,
      blocks: true
    })
    expect(
      record(
        ['flake', 'flake', 'pass', 'pass', 'pass', 'pass', 'pass', 'pass', 'pass', 'pass'],
        'pass'
      )
    ).toMatchObject({ quarantined: true, next: false })
  })

  it('balances long files and partitions every file exactly once across independent runners', () => {
    const files = ['new', 'b', 'c', 'a', 'unknown']

    const plan = (paths: string[]) =>
      partition(paths, 2, path => path, { a: 3000, b: 1300, c: 1300 })

    const shards = plan(files)
    expect(plan([...files].reverse())).toEqual(shards)
    expect(shards.flatMap(shard => shard.files).sort()).toEqual([...files].sort())
    expect(shards.map(shard => shard.ms)).toEqual([3800, 3800])
  })
})
