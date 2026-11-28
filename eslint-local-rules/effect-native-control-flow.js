/**
 * @fileoverview Effect-native SDK modules write control flow as Effects, never as Promise code.
 *
 * The SDK packages in `SCOPES` are composed and run by their hosts. Inside them, `try`/`catch`,
 * `async` functions, `await` and `new Promise` hide failures from the error channel and cleanup
 * from interruption, so they are `Effect.try`/`Effect.tryPromise` with a tagged error,
 * `Effect.acquireRelease`/`Effect.ensuring`, `Effect.callback`, or `Result.try` (or a check such as
 * `URL.canParse`) around a throwing built-in instead. See `eslint-local-rules/AGENTS.md`.
 *
 * Ported from o-o (`local/effect-native-control-flow`). Searched before porting: nothing shipped
 * bans `try`; `oxc/no-async-await` has no path scope and misses `try` and `new Promise`; the
 * vendored anti-slop rules have none of these.
 *
 * The packages left out are boundary code by design: Workflow steps must be `async` functions
 * (`vercel-workflows`), the MCP SDK and the Node workers take Promise callbacks (`mcp`,
 * `extractors`, `codemode`), and the sandbox clients and emulator servers sit on Node and HTTP
 * APIs (`sandbox`, `emulators`). `model-testing` is out for the reason `testing/` directories are:
 * it is private and only tests import it (its `tla.ts` wraps the checker's process in `try`).
 */

import path from 'node:path'

// Boundary files inside the scopes, each with its reason. Keep it to code a framework calls with a
// Promise contract that an Effect cannot meet; never add one to save a conversion. None today.
const ALLOWED_FILES = new Map()

const SCOPES = [
  'packages/agent/src/',
  'packages/conformance/src/',
  'packages/connectors/src/',
  'packages/files/src/',
  'packages/harness/src/',
  'packages/knowledge/src/',
  'packages/pool/src/'
]

const FIXTURE_ROOT = /^eslint-local-rules\/test\/fixtures\/(?:valid|invalid)\//

// Repository-relative path; rule fixtures are checked as if rooted at the repository.
const scopedPath = (filename, cwd) =>
  path.relative(cwd, filename).split(path.sep).join('/').replace(FIXTURE_ROOT, '')

// Tests and test fakes drive Effects from Vitest and fake Promise ports, so they stay out.
const isTestFile = file => /\.test\.tsx?$/.test(file) || file.split('/').includes('testing')

const isCheckedFile = file =>
  SCOPES.some(scope => file.startsWith(scope)) && !isTestFile(file) && !ALLOWED_FILES.has(file)

export const effectNativeControlFlow = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow try/catch, async functions, await and new Promise in Effect-native modules',
      category: 'Best Practices',
      recommended: true
    },
    messages: {
      try: '`try` in an Effect-native module. Use Effect.try or Effect.tryPromise with a tagged error, Effect.acquireRelease or Effect.ensuring for cleanup, or Result.try for a throwing built-in. See eslint-local-rules/AGENTS.md',
      async:
        'An `async` function in an Effect-native module. Return an Effect (Effect.gen, Effect.tryPromise with a tagged error); a Promise port returns Effect.runPromise(...) at its boundary. See eslint-local-rules/AGENTS.md',
      await:
        '`await` in an Effect-native module. Yield an Effect instead (yield* Effect.tryPromise({ try, catch })). See eslint-local-rules/AGENTS.md',
      promiseConstructor:
        '`new Promise` in an Effect-native module. Use Effect.callback for a callback API, or Effect.tryPromise around the call that returns a Promise. See eslint-local-rules/AGENTS.md'
    },
    schema: []
  },
  create(context) {
    const filename = context.filename ?? context.getFilename()
    const cwd = context.cwd ?? process.cwd()

    if (!isCheckedFile(scopedPath(filename, cwd))) {
      return {}
    }

    const reportAsync = node => {
      if (node.async === true) context.report({ node, messageId: 'async' })
    }

    return {
      TryStatement(node) {
        context.report({ node, messageId: 'try' })
      },
      FunctionDeclaration: reportAsync,
      FunctionExpression: reportAsync,
      ArrowFunctionExpression: reportAsync,
      AwaitExpression(node) {
        context.report({ node, messageId: 'await' })
      },
      ForOfStatement(node) {
        if (node.await === true) context.report({ node, messageId: 'await' })
      },
      NewExpression(node) {
        if (node.callee.type === 'Identifier' && node.callee.name === 'Promise') {
          context.report({ node, messageId: 'promiseConstructor' })
        }
      }
    }
  }
}
