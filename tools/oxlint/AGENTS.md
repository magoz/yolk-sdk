# Oxlint lint engine

Oxlint is the repository lint engine. Oxfmt is the repository formatter. ESLint is not a lint
engine, test engine, or config owner in this tree.

## Split

| Tool                                     | Owns                                                                                                                                                                                           |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Oxlint 1.78.0 + `@oxlint/plugins` 1.78.0 | Native checks, type-aware rules, local JS rules, React compat plugins, 19 active anti-slop rules at error, 4 retired unsound blankets explicitly off, plus native `oxc/no-accumulating-spread` |
| Oxfmt 0.63.0                             | Formatting (`format:check` / `format:fix`); Markdown prose wraps at 100 (`proseWrap: always`, not `CHANGELOG.md`, `.changeset/` or `SKILL.md`)                                                 |
| `eslint-plugin-react-hooks` 7.0.1        | Original compiler rules loaded as `hooks-compat/*` (reserved `react-hooks` name)                                                                                                               |
| `eslint-plugin-react` 7.37.5             | Original `no-deprecated` loaded as `react-compat/no-deprecated`                                                                                                                                |

This folder owns the vendor pin, root Oxlint config, DB-free harness, and focused `test:anti-slop`
runner. Do not rewrite anti-slop visitors. Root policy retires exactly four unsound syntax-only
blankets as `"off"`: `anti-slop/no-unknown-parameters`, `anti-slop/no-unknown-returns`,
`anti-slop/no-object-parameters`, and `anti-slop-effect/no-service-constructor-imports`. Vendor
`src/` stays byte-identical but for the one line `anti-slop/UPSTREAM.md` records (deviation 4: the
root type check needs it), and all 23 upstream RuleTester suites still run. Never disable remaining
anti-slop rules, type-widening/any/assertion duals, or other active production rules to hide
application debt. `anti-slop-effect/no-manual-tagged-construction` stays an error in runtime source
and is off only in standard `*.test.*` / `*.spec.*` files. `anti-slop/no-module-mocking` (`vi.mock`
/ `vi.doMock`) is an error in tests too, the owner's decision on #465: tests fake services with
typed layers or ports. It has two exceptions, each with its reason:
`packages/vercel-workflows/test/testing-workflow-mock.test.ts`, a single-file override in
`.oxlintrc.json` (JSONC: Oxlint reads whole-line `//` comments, and so does every script that
decodes it), which tests the `vi.mock('workflow')` host pattern the package's README documents; and,
pending #474, `examples/next/lib/agents/workflow-runtime/workflow-host.test.ts`, a file-level
directive until the example's Workflow steps get a host port its typed fakes can use. A `SAFETY:`
comment does not authorize assertions banned by `typescript/consistent-type-assertions`. Categories
stay off. `pnpm lint` runs with `--type-aware --max-warnings 0` and the pinned `oxlint-tsgolint`.
Keep type-aware mode on the CLI so the syntax-only corpus runs without a project. The floating and
misused promise checks cover every file, tests and apps included. In Workflow cancellation, never
await a never-settling sentinel in a try/finally that must release an in-flight step.

## Rules ported from o-o

o-o curates its rules by name with categories off, as this repo does. Adopted at error, each with
zero violations and, but for the type-aware entry, no disable comment (the few hits were fixed):

- ESLint core bug checks: `for-direction`, `no-async-promise-executor`, `no-case-declarations`,
  `no-compare-neg-zero`, `no-cond-assign`, `no-constant-binary-expression`, `no-constant-condition`,
  `no-debugger`, `no-delete-var`, `no-dupe-else-if`, `no-duplicate-case`, `no-empty`,
  `no-empty-character-class`, `no-empty-static-block`, `no-ex-assign`, `no-extra-bind`,
  `no-extra-boolean-cast`, `no-fallthrough`, `no-global-assign`, `no-implied-eval`,
  `no-invalid-regexp`, `no-loss-of-precision`, `no-misleading-character-class`, `no-new-wrappers`,
  `no-nonoctal-decimal-escape`, `no-prototype-builtins`, `no-regex-spaces`, `no-self-assign`,
  `no-self-compare`, `no-shadow-restricted-names`, `no-sparse-arrays`, `no-unsafe-finally`,
  `no-unsafe-optional-chaining`, `no-unused-labels`, `no-useless-backreference`, `no-useless-catch`,
  `no-useless-rename`, `prefer-promise-reject-errors`, `use-isnan`, `valid-typeof`; `eqeqeq` (allows
  `== null`).
- Syntax rules: `array-callback-return` (it matches `Effect.map` too: a side-effect-only callback is
  `Effect.andThen(… Effect.sync(…))`, and an exhaustive `switch` lives in its own function),
  `no-useless-assignment`, `object-shorthand`, `preserve-caught-error` (a rethrown error passes
  `{ cause }`), `typescript/no-import-type-side-effects` (`import type { X }`, never
  `import { type X }` alone), `typescript/no-non-null-assertion`,
  `typescript/no-non-null-asserted-nullish-coalescing`,
  `typescript/no-unnecessary-parameter-property-assignment`.
- `oxc/*` bug patterns: `approx-constant`, `bad-array-method-on-arguments`, `bad-bitwise-operator`,
  `bad-char-at-comparison`, `bad-comparison-sequence`, `bad-match-all-arg`, `bad-min-max-func`,
  `bad-object-literal-comparison`, `bad-replace-all-arg`, `const-comparisons`, `double-comparisons`,
  `erasing-op`, `misrefactored-assign-op`, `missing-throw`, `no-this-in-exported-function`,
  `number-arg-out-of-range`, `only-used-in-recursion`, `uninvoked-array-callback`;
  `oxc/no-barrel-file` (`threshold: 0`), off only for the eight public subpath entry modules that
  are `export *` by design (the override lists them; `patterns/TYPESCRIPT_CONVENTIONS.md` keeps
  package entry points).
- The `vitest` plugin: `no-focused-tests`, `no-identical-title`, `require-awaited-expect-poll`,
  `valid-describe-callback`, `valid-expect` (`maxArgs: 2`).
- `local/max-comment-width` and `local/effect-native-control-flow` (`eslint-local-rules/AGENTS.md`).
- Type-aware, everywhere: `await-thenable`, `no-array-delete`, `no-floating-promises`,
  `no-misused-promises`, `only-throw-error`, `prefer-promise-reject-errors`,
  `require-array-sort-compare`, `restrict-template-expressions` and `switch-exhaustiveness-check`
  (no `default` that no value reaches). A test that throws or rejects with a value that is not an
  `Error` on purpose says so on the line; a caught `unknown` may be thrown again.

Evaluated and left off, with their hit counts on this repo when ported:

- `local/no-test-throw-guard` (335) and `local/no-effect-run-in-test` (227): test-style rules that
  would rewrite a third of the suites; `patterns/EFFECT_TESTING.md` still allows both forms.
- `local/no-exported-data-tagged-error` (99): `patterns/EFFECT_BEST_PRACTICES.md` allows
  `Data.TaggedError` for internal typed failures, and the SDK exports many as public API.
- o-o's wider `local/no-catch-cause` (`catchDefect`, `ignoreCause`, `sandbox`, `matchCause*`): 12
  deliberate defect boundaries (the tool registry, loop, ledger, voice, MCP client, code mode) would
  each need a reviewed exemption first.
- `local/effect-native-control-flow` in `emulators`, `sandbox`, `vercel-workflows`, `codemode`,
  `mcp` and `extractors` (400+): Promise boundaries by design.
- (Adopted after review, #465:) no module mocking in tests. Of the 7 calls in 4 files, 2 were
  converted to typed seams (`examples/next/lib/dotenv.ts` takes an env-file reader, and the
  extractor's `loadMammoth` option takes the mammoth build). The documented `vi.mock('workflow')`
  test above stays; `examples/next/lib/agents/workflow-runtime/workflow-host.test.ts` (4 calls)
  keeps a file-level directive with its reason until #474 gives the example's Workflow steps a host
  port.
- o-o's app rules (`agent-session-row-writes`, `no-http-transport-outside-boundary`,
  `no-untyped-tool-files`, `no-node-deps-in-mcp-tools`): o-o paths and products.

## Files

| File                    | Role                                                                                           |
| ----------------------- | ---------------------------------------------------------------------------------------------- |
| `../../.oxlintrc.json`  | Root Oxlint config: native rules, local plugin, React compat, anti-slop, accumulating-spread   |
| `../../.oxfmtrc.json`   | Root Oxfmt config matching current style; vendor/generated ignored                             |
| `plugins/`              | Production `hooks-compat` / `react-compat` loaders (direct package imports)                    |
| `anti-slop/`            | Vendored upstream `src/` at the pin in `anti-slop/UPSTREAM.md`                                 |
| `anti-slop/UPSTREAM.md` | Provenance, licenses, local deviations, update plan                                            |
| `anti-slop.test.ts`     | DB-free anti-slop integration harness                                                          |
| `root-config.test.ts`   | Root-config reachability, React-compat proof, retired-blanket policy, documented negative gaps |
| `vitest.config.ts`      | Minimal Node Vitest config; no dotenv/DB                                                       |
| `package.json`          | ESM marker so native Node can load vendored RuleTester files                                   |

## Commands

- `pnpm lint` / `pnpm lint:fix` — Oxlint using `.oxlintrc.json`
- `pnpm format:check` / `pnpm format:fix` — Oxfmt using `.oxfmtrc.json`
- `pnpm test:anti-slop` — focused harness + native upstream suites + root-config tests

The root Vitest config's projects (packages, `apps`, `apps-dom`, `db`) include no `tools/oxlint/**`
file. `pnpm test:anti-slop` is the sole safe entry for this harness.

Native diagnostic spans use UTF-8 byte offsets, not JavaScript/TypeScript UTF-16 indices. Convert
both span endpoints against the same source snapshot before AST edits; require exact matches rather
than guessing at an encoding mismatch.

## Ignores

Oxlint ignore patterns cover generated artifacts, gitignored reference clones, agent skill assets,
and this vendor tree. Never ignore `packages/*`, `apps/*`, `examples/*`, `cloudflare/*`,
`scripts/*`, or test files to dodge findings.

Vendor source stays in the root TypeScript check. Exclude it from Oxfmt, Oxlint, and Vitest
discovery only.

## Anti-Patterns

- Parser shims or visitor rewrites of vendored / upstream React rules
- Hidden ESLint `Linter` / `RuleTester` as a second engine
- Resolving plugins through `eslint-config-next` or hardcoded `node_modules` paths
- Effect/compiler upgrades as part of tooling changes
- Blind vendor overwrites; follow `anti-slop/UPSTREAM.md`
- Formatting vendored `anti-slop/**` with Oxfmt
- Rule-off overrides or ignore patterns that hide application debt (the four retired blankets, the
  test-only tagged-construction override and the two module-mocking files, one pending #474, are the
  documented exceptions)
- Copying 10x/Speldosa plugin lists that omit `oxc` (drops `oxc/no-accumulating-spread`)
