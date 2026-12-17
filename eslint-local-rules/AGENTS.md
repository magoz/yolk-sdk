# Local Oxlint Rules

Small project-local Oxlint JS plugin enforcing Effect/type-safety conventions from `patterns/*`.

## Files

| File                 | Role                                          |
| -------------------- | --------------------------------------------- |
| `index.js`           | Default-export plugin `local`                 |
| other `*.js`         | Individual AST rules                          |
| `test.oxlintrc.json` | Isolated local-rule corpus config             |
| `test/rules.test.js` | Pinned Oxlint CLI harness (temp fixtures)     |
| `test/fixtures/`     | Committed valid/invalid corpus                |
| `package.json`       | ESM marker only; not a pnpm workspace package |

## Rule Conventions

- Add a local rule only for repeated, high-cost mistakes that docs cannot reliably prevent.
- Keep rules syntax-only unless type services are explicitly wired.
- Keep messages actionable: name the forbidden pattern and the allowed replacement.
- Root `.oxlintrc.json` lists each `local/*` rule; update both when adding a rule.
- Update `AGENTS.md` and relevant `patterns/*` docs when adding/removing enforced rules.

## Enforced Rules

| Rule                          | Contract                                                               |
| ----------------------------- | ---------------------------------------------------------------------- |
| `no-disable-validation`       | Ban `{ disableValidation: true }`                                      |
| `no-catch-all-cause`          | Ban `Effect.catchCause`                                                |
| `no-schema-from-self`         | Ban removed `*FromSelf` schemas                                        |
| `no-schema-decode-sync`       | Ban synchronous Schema decode/encode                                   |
| `prefer-option-from-nullable` | Prefer Effect nullish helpers                                          |
| `no-node-deps-in-agent-tools` | Ban Node-only deps and raw `fetch()` in Next app tools                 |
| `no-stacked-jsdoc`            | Ban a JSDoc block directly followed by another one                     |
| `max-comment-width`           | Comment lines fit 100 columns where wrapping can fix                   |
| `effect-native-control-flow`  | Ban `try`/`async`/`await`/`new Promise` in core SDK                    |
| `no-effect-promise-import`    | Handle rejected dynamic imports with `Effect.tryPromise` outside tests |
| `no-fixed-wait-in-e2e`        | Use events or assertions instead of Playwright `waitForTimeout`        |

TypeScript's `no-explicit-any` and `consistent-type-assertions` rules enforce the related bans on
`any` and `as Type`; see `patterns/TYPESCRIPT_CONVENTIONS.md`.

## Current Limits

- Most rules match identifiers named exactly `Effect`, `Schema`, or `Option`; aliased/direct imports
  may bypass checks. Only `prefer-option-from-nullable` resolves real Effect imports through Oxlint
  `sourceCode.getScope`: `{ Option }` from `effect` (incl. aliases), `E.Option` from
  `import * as E from 'effect'`, namespace/direct helpers from `effect/Option`. Root `E.some` /
  `import { some } from 'effect'` are invalid code and stay silent, as do shadowed locals.
  Re-exported helper wrappers are still invisible. TS-generic `none<T>()` is covered by the native
  Oxlint CLI corpus (no ESLint parser).
- `prefer-option-from-nullable` is a warning; the other local rules are errors. There is no autofix.
  `pnpm lint` fails on any warning (`--max-warnings 0`).
- `max-comment-width` (ported from o-o) counts UTF-16 code units. Oxfmt wraps code but never
  comments, so it reports a comment line past 100 columns only when the comment is the overflow and
  can be fixed: whitespace inside the comment falls within 100 columns, or a trailing comment can
  move above code that fits. A lone long token (a URL, a path), code or a string after a closing
  `*/`, and string literals are not reported. A directive's reason goes on the comment line above
  the directive. Generated fixture modules wrap their JSDoc through `scripts/comment-lines.ts`.
- `effect-native-control-flow` (ported from o-o) scopes by cwd-relative path to
  `packages/{agent,conformance,connectors,files,harness,knowledge,pool}/src/`, outside
  `*.test.ts[x]` and `testing/` directories, with an empty `ALLOWED_FILES`. It reports every `try`,
  `async` function, `await`, `for await` and `new Promise` (bare name). Replace them with
  `Effect.try`/`Effect.tryPromise`, `Effect.acquireRelease`/`Effect.ensuring`, `Effect.callback`, or
  `Result.try` (or `URL.canParse`) around a throwing built-in. The other packages are Promise
  boundaries by design (Workflow steps, MCP SDK and worker callbacks, sandbox clients, emulator
  servers: 400+ hits) and stay out; so does the private `model-testing`, for the reason `testing/`
  directories do: only tests import it. `.then` chains, `Promise` aliases and `Promise.all` pass
  (syntax-only). Its committed corpus (`test/fixtures/{valid,invalid}/packages/…`, read as the
  repository root through the rule's `FIXTURE_ROOT`) covers every form, `for await`, `async`
  declarations and methods included; temp-directory cases run Oxlint from elsewhere, since the scope
  is the cwd-relative path. `max-comment-width` has its own corpus there (o-o's), JSX `{` comments,
  block continuation lines, code after `*/` and trailing comments behind long code included. Root
  lint, `tsconfig.json`, Oxfmt and knip leave `test/fixtures/` alone.
- `no-node-deps-in-agent-tools` applies only to non-test files under
  `examples/next/lib/agents/tools/*`; it bans Node imports, `@effect/platform-node`,
  `@yolk-sdk/mcp/client/node`, and raw `fetch()`.
- Dedicated rule tests live in `test/rules.test.js`; run them with
  `vitest run --config tools/tooling/vitest.config.ts` (or `pnpm test:tooling`). The root Vitest
  config's projects include none of this tree, so the tooling gate is the sole runner.

## Anti-Patterns

- Type-aware rule without configuring type services.
- Broad AST selector that flags unrelated libraries.
- Rule message with no migration path.
- Weakening `prefer-option-from-nullable` to identifier-only matching, or dropping `getScope` /
  `ImportBinding`.
- ESLint `RuleTester` as the local-rule runner.
