import { existsSync, readdirSync } from 'node:fs'
import { createRequire, enableCompileCache } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tsconfigPaths from 'vite-tsconfig-paths'
import { UnitSequencer } from './scripts/ci-shards.ts'

const workspaceRoot = dirname(fileURLToPath(import.meta.url))

// Node's on-disk compile cache for this process and every worker it forks (they inherit the
// variable): workers re-parse the same dependencies. Keyed by file content, in `node_modules`.
process.env.NODE_COMPILE_CACHE ??= join(workspaceRoot, 'node_modules/.cache/node-compile')

enableCompileCache(process.env.NODE_COMPILE_CACHE)

// Each package's own suite, by its own `vitest.config.ts` (or Vitest's defaults): Node. Named by
// its `package.json`, so `--project '@yolk-sdk/*'` selects them. Every directory under `packages/`
// with a `package.json`, read here rather than given as a `packages/*` glob: Vitest takes each file
// a glob matches as a config file too, and `packages/AGENTS.md` is not one.
const packageProjects = readdirSync(join(workspaceRoot, 'packages'), { withFileTypes: true })
  .filter(entry => entry.isDirectory())
  .map(entry => join('packages', entry.name))
  .filter(path => existsSync(join(workspaceRoot, path, 'package.json')))

const requireFromExample = createRequire(join(workspaceRoot, 'examples/next/package.json'))

// Tests that need browser globals (`window`, `document`, React DOM rendering) get jsdom.
const domGlobs = ['**/*.dom.test.{ts,tsx}']

// Tests that need PostgreSQL: the `db` project, on `pnpm test:pg`'s container
// (`docs/adr/0018-local-test-database.md`).
const dbGlobs = ['{examples,cloudflare,apps}/**/*.db.test.ts']

const sharedExclude = [
  '**/e2e/**',
  '**/node_modules/**',
  '**/.repos/**',
  '**/.next/**',
  '**/*.integration.test.ts'
]

/**
 * The private apps (`examples/*`, `cloudflare/*`, `apps/*`) share the Next example's resolution:
 * its `@/` paths, React, and one copy of Workflow.
 */
const appSettings = {
  // pnpm peer contexts can install multiple copies of Workflow. Its mocked
  // platform boundary must resolve to the same module from app and SDK code.
  resolve: {
    alias: [
      { find: /^workflow$/, replacement: requireFromExample.resolve('workflow') },
      { find: /^workflow\/api$/, replacement: requireFromExample.resolve('workflow/api') }
    ]
  },
  plugins: [
    tsconfigPaths({
      projects: [
        join(workspaceRoot, 'tsconfig.json'),
        join(workspaceRoot, 'examples/next/tsconfig.json')
      ]
    }),
    react()
  ]
}

const appGlobs = [
  'examples/**/*.test.{ts,tsx}',
  'cloudflare/**/*.test.{ts,tsx}',
  'apps/**/*.test.{ts,tsx}'
]

// `examples/next/lib/dotenv.ts` loads `.env.test` for the app suites (`NODE_ENV=test`).
const appSetup = [join(workspaceRoot, 'examples/next/lib/dotenv.ts')]

export default defineConfig({
  test: {
    sequence: { sequencer: UnitSequencer },
    projects: [
      ...packageProjects,
      {
        ...appSettings,
        test: {
          name: 'apps',
          environment: 'node',
          include: appGlobs,
          exclude: [...sharedExclude, ...domGlobs, ...dbGlobs],
          setupFiles: appSetup
        }
      },
      {
        ...appSettings,
        test: {
          name: 'apps-dom',
          environment: 'jsdom',
          include: ['{examples,cloudflare,apps}/**/*.dom.test.{ts,tsx}'],
          exclude: sharedExclude,
          setupFiles: appSetup
        }
      },
      {
        ...appSettings,
        test: {
          name: 'db',
          environment: 'node',
          include: dbGlobs,
          exclude: sharedExclude,
          // Once per run: a fresh template with the app's schema for the workers' copies.
          globalSetup: [
            join(workspaceRoot, 'examples/next/lib/services/db/testing/db-global-setup.ts')
          ],
          // Before every suite: `.env.test`, then the suite moves to its worker's own copy of the
          // test database, so suites run in parallel.
          setupFiles: [
            ...appSetup,
            join(workspaceRoot, 'examples/next/lib/services/db/testing/db-worker-database.ts')
          ]
        }
      }
    ]
  }
})
