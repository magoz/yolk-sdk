# Package Distribution

Distribution policy for `packages/*` public npm packages under the `@yolk-sdk/*` scope.

## Reference Model

Use the Effect repository as the primary distribution model:

- pnpm workspaces for membership and version linking.
- Turbo for task orchestration/cache/order.
- Changesets for versioning and release notes.
- Fixed/lockstep versions for every public package.
- Source exports for local development.
- `publishConfig.exports` points npm consumers at built `dist` files.
- Explicit `files`, package metadata, provenance, and artifact checks before publish.

Use the AI SDK repository as a secondary reference for package hygiene:

- Clean `dist` exports.
- `publint` validation.
- Per-package README examples.
- Host-framework peer deps.

Do not copy AI SDK's independent versioning unless Yolk packages become independently useful and
stable.

## Versioning Policy

Yolk packages should release in lockstep.

Use canary releases for initial public distribution. Canary communicates fast-moving APIs and
matches the AI SDK prerelease style. Reserve `alpha`/`beta` for curated stability milestones if
needed later.

The first public canary was `0.0.1-canary.0`. Future canaries continue lockstep prerelease versions.

Current Changesets config:

```json
{
  "fixed": [
    [
      "@yolk-sdk/agent",
      "@yolk-sdk/connectors",
      "@yolk-sdk/knowledge",
      "@yolk-sdk/mcp",
      "@yolk-sdk/sandbox",
      "@yolk-sdk/vercel-workflows",
      "@yolk-sdk/harness",
      "@yolk-sdk/conformance",
      "@yolk-sdk/emulators",
      "@yolk-sdk/codemode",
      "@yolk-sdk/extractors",
      "@yolk-sdk/files",
      "@yolk-sdk/pool"
    ]
  ],
  "updateInternalDependencies": "patch",
  "ignore": ["@yolk-sdk/cloudflare-agent"],
  "access": "public",
  "privatePackages": false
}
```

Rationale:

- Agent APIs and the sibling MCP, connectors, knowledge, sandbox, and Workflow packages are tightly
  coupled.
- Users should not debug package version skew.
- Early APIs will move quickly.
- Docs can say: install matching `@yolk-sdk/*` versions.

Keep internal dependencies as `workspace:^`; Changesets rewrites publish ranges.

Use SemVer for all package versions. Before `1.0.0`, treat `0.x` as unstable: breaking changes may
land in minor releases, while patch releases should stay fixes/small compatible changes when
practical. After `1.0.0`, follow normal SemVer strictly: patch = compatible fix, minor = compatible
feature, major = breaking change.

Current release channel is `canary`. Consumers install canaries with npm dist-tag syntax:

```bash
pnpm add @yolk-sdk/agent@canary
```

Until the first stable release, npm `latest` also points at the newest canary on every public
package. An untagged install (`pnpm add @yolk-sdk/agent`) then resolves to the same lockstep version
as `@canary`. The workflow publishes with `--tag canary`, waits for npm to expose all packages, then
updates and verifies `latest` (see
[Move `latest` to the new canary](#move-latest-to-the-new-canary)). npm does not let you delete
`latest`, and it assigns `latest` to a brand-new package's first version.

## Turbo Boundary

Turbo is present for task orchestration/cache/order only.

- `pnpm-workspace.yaml` owns workspace membership, catalogs, lockfile, and `workspace:^` links.
- `turbo.json` owns task dependency order and cache outputs.
- Package publish scripts still use pnpm filters where direct package fan-out is simpler.
- Do not move package membership/version policy into Turbo config.

## Publish Shape

Packages keep source exports for local workspace/dev use:

```json
{
  "exports": {
    ".": {
      "types": "./src/index.ts",
      "default": "./src/index.ts"
    }
  }
}
```

For npm, keep local dev source exports but publish `dist` via `publishConfig.exports`, Effect-style:

```json
{
  "files": ["src/**/*.ts", "dist/**/*", "README.md"],
  "publishConfig": {
    "access": "public",
    "provenance": true,
    "exports": {
      ".": {
        "types": "./dist/index.d.mts",
        "import": "./dist/index.mjs",
        "default": "./dist/index.mjs"
      }
    }
  }
}
```

Use explicit subpath exports only. Keep roots tiny.

## Build Tooling

Use `tsdown` for publish prep unless a concrete package needs something else.

Requirements:

- ESM only.
- `.d.mts` declaration output.
- no bundled peer deps.
- source maps optional.
- package-local `build`, `check`, and `test:run` scripts stay consistent.

Exception: `@yolk-sdk/extractors` also builds `dist/node/extraction-worker.mjs` as one
self-contained file (its dependencies inlined, the optional `xlsx` peer left as a dynamic import).
It runs in its own worker thread, so Effect identity does not matter there, and hosts only have to
ship that file and `xlsx` (ADR 0004).

## Dependency Policy

Current canary policy: keep runtime libraries in package `dependencies` unless singleton identity
matters at runtime. This makes first canary installs simpler and avoids peer-resolution friction
while APIs are unstable.

Effect is the singleton that matters: Yolk exposes Effect services, tags, schemas and errors, and a
host with a second `effect` copy gets mismatched tags and types. So every public package takes
`effect`, and any `@effect/*` package its source imports, as a peer, never a dependency:

- `peerDependencies`: a tilde range on the catalog version's minor (`"effect": "~4.2.0"`; the floor
  may be any patch up to the catalog's, such as `~4.2.3`). A host's Effect patch release satisfies
  it; minors are a new Yolk release, because Yolk calls Effect's unstable `http`, `process`, and
  `socket` modules, which minors have changed (4.1 made `HttpClientRequest.method` a `string`; 4.2
  added `ChildProcessHandle.exitStatus`). A published range cannot be narrowed later, so do not
  widen it to `^`. Move the range with the catalog when it moves to a new minor.
- `devDependencies`: the same name as `catalog:`, for the package's own build and tests.
- `@yolk-sdk/mcp` peers `@effect/platform-node` as optional (`peerDependenciesMeta`): only the Node
  subpath `./client/node` imports it.
- `pnpm packages:exports` (part of `pnpm packages:check`) enforces this for every public package.
  `pnpm pack` and `npm publish` rewrite the `catalog:` dev dependency to the pinned version and keep
  the peer range as written.

Host-owned singletons/platform deps to revisit before stable releases:

- `react`: optional peer for `@yolk-sdk/agent/react`.
- `workflow`: current dependency for `@yolk-sdk/vercel-workflows`; revisit peer if host version skew
  matters.

Current exceptions:

- Every public package peers `effect` (above); `@yolk-sdk/mcp` also peers `@effect/platform-node`
  (optional).
- `@yolk-sdk/agent` keeps `react` as an optional peer for the `./react` subpath.
- `@yolk-sdk/sandbox` keeps `@vercel/sandbox` as an optional peer for `./vercel` only.
- `@yolk-sdk/connectors` keeps `@mtcute/web` as an optional peer for `./telegram-account/mtcute`
  only, at one exact version: stored sessions and `instanceof` checks depend on it (ADR 0029).
- `@yolk-sdk/vercel-workflows` keeps `vite` (`>=6`) as an optional peer: only `./cloudflare/vite`
  uses it, for types.
- `@yolk-sdk/extractors` keeps SheetJS (`xlsx`, `>=0.20.3`) as an optional peer, loaded lazily by
  `./node` only when an XLSX file is extracted. Fixed SheetJS releases ship only as a tarball from
  `cdn.sheetjs.com` (npm `xlsx` stops at the vulnerable 0.18.5), and a published package must not
  depend on a URL. Consumers install `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`; the
  workspace installs the same tarball as a dev dependency (see
  `docs/adr/0004-extractors-package.md`).

Keep platform-specific deps behind explicit subpaths.

## Public Package Set

Publish all public packages together:

- `@yolk-sdk/agent`
- `@yolk-sdk/mcp`
- `@yolk-sdk/knowledge`
- `@yolk-sdk/connectors`
- `@yolk-sdk/sandbox`
- `@yolk-sdk/vercel-workflows`
- `@yolk-sdk/harness`
- `@yolk-sdk/conformance` (experimental)
- `@yolk-sdk/emulators` (experimental)
- `@yolk-sdk/codemode`
- `@yolk-sdk/extractors`
- `@yolk-sdk/files`
- `@yolk-sdk/pool`

Rationale: lockstep versions are simpler when every public `packages/*` package is published
together. Private app workspaces stay private; unstable public packages document instability in
README.

`@yolk-sdk/model-testing` (`packages/model-testing`) is the one private package under `packages/*`
(ADR 0016): `"private": true`, version `0.0.0`, outside the fixed group, never given a changeset.
`pnpm packages:publint` skips it, the publish workflow's Pack step leaves it out
(`--filter '!@yolk-sdk/model-testing'`: pnpm 11's recursive pack includes private packages
otherwise) and its publish step fails on any private tarball, and the release version check counts
only public packages.

## Package Metadata Decisions

- License: `MIT`.
- npm scope: `@yolk-sdk/*`.
- npm org access: confirmed; `magoz` is owner.
- Node engine: `>=22` (`@yolk-sdk/codemode`: `>=22.19.0`).
- Prerelease npm tag: `canary`.
- Include source in npm tarballs: yes.
- Provenance: the publish Action publishes with `--provenance` (public repo, GitHub-hosted runner,
  `id-token: write`). Every manifest's `repository.url` must stay
  `git+https://github.com/magoz/yolk-sdk.git`; npm rejects provenance whose source repo does not
  match. Local publishes cannot produce an attestation and use `--provenance=false`.

## Actual npm Release Prep

Canary prep flow:

```bash
# if not already in canary prerelease mode
pnpm changeset:canary:enter
pnpm changeset:version
```

`pnpm changeset:version` runs `pnpm changeset:check` before versioning and
`pnpm install --lockfile-only` afterwards. Pending notes must cover every public package in the
fixed group. Use a shared lockstep note for packages with no direct changes. During prerelease,
consumed changesets and `none` bumps do not count. Exiting prerelease includes the earlier notes.

`pnpm packages:api [base]` compares changed packages with `origin/main` by default. Hosted checks
use the first parent of the tested commit. Add `--all` to include unchanged packages. The TypeScript
checker flags lost entry points, removed symbols, incompatible values and changes that break
assignability of public types in either direction. Both revisions use current installed
dependencies. Identical declarations and printed types suppress duplicate nominal identity errors;
review indirect changes, generics and runtime behavior separately. Maintain a compatible entry point
when evolving an existing API.

For an owner-approved break, explain the migration in a new changeset, bump the affected package by
a major (minor also accepted before 1.0), and copy each exact diagnostic in the following form:

```md
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: ExampleEvent`
```

Stage the file before running the comparison locally. Only added changesets relative to the selected
base count. Stale and duplicate diagnostics fail. Reviewers verify approval, the migration and notes
for compatible additions. The check cannot establish approval or judge note quality.

`pnpm packages:types` compiles a host that imports every built subpath, with `skipLibCheck` off and
with and without the strict flags hosts use. A name the declaration bundler lost, or one only a
private `.d.ts` declares, is silently `any` in a host otherwise. Errors inside dependencies' own
declarations are left out. `packages:report` (every ready pull request) and `packages:publint`
(every release) run it.

`pnpm packages:report` builds the packages and reports uncompressed `dist` size and median import
cost for one consumer entry per package. Hosted checks keep the report for 30 days. Compare timing
against the Effect baseline on the same runner. Times include measurement overhead and have no fixed
threshold. Use `pnpm packages:import-cost` after building to inspect every subpath.

Verify every public package got the same canary version. Then run full validation before publishing:

```bash
pnpm packages:build
pnpm packages:publint
pnpm packages:smoke
pnpm packages:check
pnpm cloudflare:check
pnpm tsc
pnpm lint
pnpm format:check
pnpm test:run
pnpm --filter @yolk-sdk/vercel-workflows test:workflow
```

Public `packages/*` manifests are publishable. Keep private workspaces such as `examples/next` and
`cloudflare/agent` private/ignored.

Verify `git status` is clean/understood. Normal publish path is GitHub Actions after merged
version-prep commit, not local publish. The Action validates versions/tags, publishes with npm CLI,
then creates `v<version>`.

Local publish is emergency-only. Require explicit approval, a clean checkout of the merged release
commit on `main`, and a recorded reason, commit SHA, package/version set, and approver:

```bash
release_dir="$(mktemp -d)"
pnpm packages:build
pnpm -r --filter './packages/*' pack --pack-destination "$release_dir"
for tarball in "$release_dir"/*.tgz; do
  npm publish "$tarball" --tag canary --access public --provenance=false
done
```

Use npm for the registry operation. Emergency local publishes are intentionally unprovenanced; a
local run cannot produce the GitHub Actions attestation, and the manifests' `provenance: true` would
otherwise make the local publish fail. After publishing, rerun `.github/workflows/publish.yml` as an
all-published/missing-tag repair so it validates the release commit and creates `v<version>`.

Verify npm after publish:

```bash
for package in \
  @yolk-sdk/agent \
  @yolk-sdk/mcp \
  @yolk-sdk/knowledge \
  @yolk-sdk/connectors \
  @yolk-sdk/sandbox \
  @yolk-sdk/vercel-workflows \
  @yolk-sdk/harness \
  @yolk-sdk/conformance \
  @yolk-sdk/emulators \
  @yolk-sdk/codemode \
  @yolk-sdk/extractors \
  @yolk-sdk/files \
  @yolk-sdk/pool; do
  npm view "$package" dist-tags --json
done
git fetch --tags
git tag --list "v<version>"
git ls-remote --tags origin "refs/tags/v<version>"
```

For lockstep canaries, verify every public package has the new `canary` dist-tag and `v<version>`
exists locally and on origin.

A package may report its new version as published while npm still holds it in its validation scan
(404 to `npm view <name>@<version>`, `409 ... previously staged` on a rerun). Before moving `latest`
or pinning the version downstream, check each package's status endpoint and wait while it reports
`validating` (`.agents/skills/package-release/references/troubleshooting.md` → Version published but
not visible).

### Move `latest` to the new canary

One-time setup per public package: on npmjs.com → package → Settings → Trusted Publisher, edit the
GitHub Actions entry for `magoz/yolk-sdk` and `publish.yml`. Keep `npm publish` enabled and select
**Allow npm dist-tag**. This separate
[OIDC permission](https://docs.npmjs.com/trusted-publishers/#managing-dist-tags-with-trusted-publishing)
covers every tag on the package. It requires npm 11.21+ on the 11.x line or 12.2+ on the 12.x line.
No stored npm token or per-release OTP is needed.

After a successful canary publish, `sync-latest` checks release ancestry and confirms the version
still matches `main`. It waits for the matching public version and `canary` on every package. It
runs `npm dist-tag add` only for packages behind, then verifies both tags. A newer canary blocks
stale runs. A stable version on any package ends automatic promotion for the whole group.

If npm validation outlasts the job or a package lacks permission, wait for visibility or fix the
permission. Rerun the failed job or sync the currently tagged canary from `main` without publishing:

```bash
gh workflow run publish.yml --ref main -f tag=sync-latest
```

Tag writes are per package. A failed run can leave mixed tags; the next sync skips completed
updates.

Requirements:

- `@yolk-sdk` org exists and `magoz` is owner.
- package names are available or already owned by `@yolk-sdk`.
- all public package versions are lockstep.
- no dirty/unclear release state.

Local npm login as `magoz` is required only for approved local first-publish or emergency-publish
exceptions.

Use the `package-release` skill for the guided release workflow.

## GitHub Actions Publish

`.github/workflows/publish.yml` runs manually from `main`. The workflow fails immediately when
dispatched against any other ref.

Requirements before a publish dispatch (`sync-latest` skips checks and publication):

- changesets consumed by `pnpm changeset:version`
- every public package has same version
- the requested npm dist-tag matches the version channel (`canary` for prereleases, `latest` for
  stable versions)
- `v<version>` tag does not exist
- normal publishes have at least one unpublished public package; all-published runs are only for
  missing-tag repair
- validation passes: the read-only `checks` job (`pnpm models:check`, `pnpm test:checker`, and the
  DB suites, `pnpm test:db`), then package build/publint/smoke/check, Cloudflare check, `pnpm tsc`,
  `pnpm lint`, `pnpm format:check`, `pnpm test:unit`, and
  `pnpm --filter @yolk-sdk/vercel-workflows test:workflow`
- the test suites also pass on the `node-version` pinned in `.github/workflows/publish.yml` when it
  differs from your local Node (commands in the `package-release` skill)

The Action publishes canaries with npm tag `canary` and stable versions with `latest`, then creates
annotated git tag `v<version>`. It skips already-published tarballs so partial failures can be
retried. It publishes with `--provenance`, so each Action-published version carries an npm
provenance attestation; versions published locally (first publish or emergency) have none.

## New Package First Publish

Trusted publishing can only be configured after a package exists on npm. For a renamed/new
`@yolk-sdk/*` package, the first publish is the only approved local publish exception.

Pending first publish: none. All public `@yolk-sdk/*` packages are published and use trusted
publishing. When a new public package is added, list it here until its trusted publisher is
configured.

Preconditions:

- release prep commit is already on `main`
- package version was validated with the full release checks
- `npm view @yolk-sdk/<name>` returns 404
- local `npm whoami` is `magoz`
- user explicitly approves local first publish

Create only the missing package from a packed tarball:

```bash
pnpm --filter @yolk-sdk/<name> build
pnpm --filter @yolk-sdk/<name> pack --pack-destination /tmp
npm publish /tmp/yolk-sdk-<name>-<version>.tgz \
  --tag canary \
  --access public \
  --provenance=false \
  --otp=<code>
```

Then configure npm trusted publishing for that package:

```bash
npm trust github @yolk-sdk/<name> \
  --repo magoz/yolk-sdk \
  --file publish.yml \
  --allow-publish
```

or npmjs.com → package → Settings → Trusted Publisher → GitHub Actions:

- Organization/user: `magoz`
- Repository: `yolk-sdk`
- Workflow filename: `publish.yml`
- Allowed action: `npm publish`
- Enable **Allow npm dist-tag** in npm settings even when using the CLI to configure publishing.

Rerun `.github/workflows/publish.yml` from `main`. The workflow skips already-published tarballs and
creates the missing `v<version>` tag. Verify all package dist-tags; npm assigns `latest` to the
first version of a brand-new package even when `--tag canary` is used, which matches the canary-only
`latest` policy above.

## Release Prep Order

1. Freeze public API surface.
   - Review every exported symbol.
   - Keep test helpers behind `./testing`.
   - Hide or defer unstable APIs.
2. Normalize manifests.
   - Done for public packages: description, license, repository directory, engines, keywords,
     `files`, `publishConfig`.
3. Add build output.
   - Done: `tsdown` emits `dist` JS and declarations; npm exports use `publishConfig.exports`.
4. Add release tooling.
   - Done: Changesets fixed group and package build/check/publint/smoke scripts.
   - Confirm canary prerelease mode exists; enter it before first canary versioning.
5. Add docs.
   - Root package overview.
   - Per-package README.
   - Install/import examples.
   - Host-owned responsibility notes.
6. Validate artifacts.
   - `pnpm packages:check`
   - `pnpm packages:build`
   - `pnpm packages:publint`
   - `pnpm packages:smoke`
   - `pnpm tsc`
   - `pnpm lint`
   - `pnpm format:check`
   - `pnpm test:run`
   - `pnpm --filter @yolk-sdk/vercel-workflows test:workflow`
   - clean fixture install from packed tarballs
7. Publish canary via GitHub Actions.
   - Public `packages/*` are publishable; private apps stay private.
   - The Action publishes with provenance; keep `repository.url` matching `magoz/yolk-sdk`.
   - Treat canary as feedback, not stability.

## Open Questions

- none
