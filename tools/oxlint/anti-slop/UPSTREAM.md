# anti-slop provenance

- Repository: https://github.com/dmmulroy/anti-slop
- Whole-install baseline: `c44ef22ca116d0ba62a3ff663a0bd13a3f3fa40b`
- Canonical mapping: upstream `src/` → `tools/oxlint/anti-slop/`, including all 23
  RuleTester files and the separate spacing CLI test (not the generated skill assets).
- Root upstream `LICENSE` is copied beside this file: MIT, copyright 2026 Dillon Mulroy.
  `vendor/eslint-stylistic/LICENSE` and `vendor/eslint-stylistic/UPSTREAM.md` are retained
  verbatim and describe the separately adapted Stylistic engine and its copyright notices.
- Runtime: Node 24, exact `oxlint@1.78.0` and `@oxlint/plugins@1.78.0`.
- Both entry points are registered in the root `.oxlintrc.json`. Vendor production and
  test TypeScript stay at upstream defaults; root severity is a separate policy (see
  Local deviations). Native `oxc/no-accumulating-spread` stays an error. Oxlint 1.78.0
  is the lint engine; Oxfmt 0.63.0 is the formatter. Default unrelated Oxlint categories
  stay off. ESLint is not a lint engine in this tree.

## Local deviations

1. Test-only `rules/require-readable-spacing-cli.test.ts`: replace `pnpm exec oxlint`
   with `process.execPath` plus the repository's pinned `node_modules/oxlint/bin/oxlint`.
   pnpm 11's temporary-package dependency guard otherwise attempts installation and aborts
   without a TTY. All original rejection, exact fix, re-lint, and idempotence assertions remain.
2. This provenance file and the separately copied upstream root license are additions.
3. Root `.oxlintrc.json` policy only (vendored production/test TypeScript unchanged, no
   pin bump): explicit `"off"` for four unsound generic heuristics that cannot determine
   ownership, validation, or lifetimes from type/name syntax:
   `anti-slop/no-unknown-parameters`, `anti-slop/no-unknown-returns`,
   `anti-slop/no-object-parameters`, `anti-slop-effect/no-service-constructor-imports`.
   `anti-slop-effect/no-manual-tagged-construction` remains an error in runtime
   source and is `"off"` only for standard `*.test.*` / `*.spec.*` globs;
   `anti-slop/no-module-mocking` is an error in tests too, `"off"` for two documented
   test files, one pending #474 (`tools/oxlint/AGENTS.md`). All 23 upstream RuleTester
   suites still execute. This does not modify vendored production bytes.

Yolk does **not** take 10x's production `shared/dictionary-types.ts` `unsafeMembers[0] ?? null`
adjustment. That existed only for 10x `noUncheckedIndexedAccess`; this tree does not enable
that compiler flag, so vendored production TypeScript stays byte-identical to the immutable
base. Vendored production and test TypeScript remain in the root typecheck.

`../anti-slop.test.ts` runs each upstream file in a separate native Node 24 process because
RuleTester assertions execute at import, not as Vitest suites. Only vendor discovery is excluded
from Vitest, Oxfmt, and Oxlint; the wrapper is the focused `pnpm test:anti-slop`
entry. Formatter convergence uses Yolk Oxfmt with `.oxfmtrc.json`, not Prettier.

## Recovering the pristine base and updating

Recover the exact base from the immutable commit, not the current branch or skill bundle:

```sh
git clone https://github.com/dmmulroy/anti-slop.git /tmp/anti-slop-upstream
git -C /tmp/anti-slop-upstream archive c44ef22ca116d0ba62a3ff663a0bd13a3f3fa40b src LICENSE > /tmp/anti-slop-base.tar
```

The initial copy was byte-compared against canonical `src/` plus root `LICENSE` before the
spacing-CLI deviation. Reconstruct local source by extracting `src/` and applying the
deviation above, then adding root LICENSE and this record.
The immutable git object is the recoverable base; no second active plugin source tree is kept.
Future updates: recover base, stage incoming separately, compare base→local and base→incoming,
merge reviewed changes, retain the local spacing-CLI deviation and both licenses, run
upstream/CLI/root-reachability/Oxfmt-convergence/local-plugin tests and `pnpm tsc`.
Never overwrite the local tree blindly.
Record unresolved conflicts; partial updates keep this whole-install baseline and list individual
incoming commits. Change source identity only when the installed bytes actually match it.
