# Next example development

Private dogfood app for the Yolk SDK. Commands below run from the checkout root.

## Worktree provisioning

Use the operator-installed `provision env` / `provision db` tools used by Herdr; these are not SDK
dependencies or a copy of 10x's Factory. The installed tool guide is
[the `provision` README](https://github.com/magoz/provision).

Prerequisites:

- Installed provisioning tools, Bun, pnpm, and authenticated Vercel CLI.
- An app-local, ignored `examples/next/.vercel/project.json` linked to the existing
  `magoz-team/yolk` project. Verify its connected repository is `magoz/yolk-sdk` and its Root
  Directory is `examples/next`; do not create a new Vercel project.
- Readable Vercel **Development** and custom **test** environments.
- A complete Development-only Neon profile: `SANDBOX_DB_NEON_API_KEY`, `SANDBOX_DB_NEON_PROJECT_ID`,
  and `SANDBOX_DB_PARENT_BRANCH_ID`. Do not silently substitute an unrelated global profile.

Root `package.json#provision.appDir` selects `examples/next`. Herdr uses this setting when
provisioning a requested new worktree. For an existing checkout, stop its app servers before an
authorized provisioning run:

```bash
provision env --repo "$PWD" --check-vercel-link --non-interactive
provision env --repo "$PWD" --database --ttl 7d
```

This installs locked dependencies, pulls Development into `examples/next/.env.local` and custom test
into `examples/next/.env.test`, strips known generated deployment metadata and Vercel database URLs,
and overlays two independent Neon databases. Both env files are ignored, untracked, and mode `0600`.
`DATABASE_URL` and `DATABASE_URL_UNPOOLED` are written separately for each lease. Installation,
lease identity, and locking remain checkout-rooted.

The tool reuses unambiguous sibling Vercel links at the **same app-relative path**; it does not fall
back to an old root `.vercel` link. Repeated provisioning refreshes local env files by default. Use
`--env-conflict error` to refuse existing files or `--env-conflict preserve` when intentionally
retaining them. `--skip-install` is available when dependencies are already installed.

## Environment and baseline policy

Development app variables were copied from custom `test`, excluding database URLs and generated
deployment metadata. Keep required app variables available in both environments. Never print their
values or commit env files. Provisioning does not change Vercel variables; future remote changes
require approval.

**The configured parent in the Neon `yolk` project is named `production`, but the owner confirmed
that this app and its current data are testing-only and explicitly approved cloning that parent.**
Branch creation copies its schema and data as-is; it does not sanitize them or mutate the parent.
Reconfirm this policy if the app starts serving real production users or the configured
project/parent changes. Do not infer clone permission from a branch name alone.

Only the databases are isolated. Copied credentials and service URLs can still refer to shared
email, AI, telemetry, storage, or Cloudflare services. Provisioning copies service URLs as
configured; it does not rewrite `YOLK_APP_URL` for external callbacks. Do not assign `PORT` in
provisioning; Portless owns the development server port.

### Portless origins

Use root `pnpm dev` for Portless; `pnpm dev:app` runs Next directly. In development, Better Auth
uses the validated runtime `PORTLESS_URL` as its base URL and sole trusted origin, overriding copied
project/deployment URLs. The browser auth client already uses same-origin requests. Next adds the
exact runtime hostname to its dev allowlist, including custom proxy suffixes, without trusting an
entire suffix.

Production ignores `PORTLESS_URL` and retains the existing explicit project, Vercel branch, and
deployment origins. Fixed-port E2E (`NODE_ENV=test`) also ignores Portless and uses its configured
local URL. Direct Next development without Portless still needs `NEXT_PUBLIC_PROJECT_URL` set to the
intended app origin. Malformed or credential-bearing Portless URLs fail closed; request headers do
not expand the trusted-origin list.

## Authentication compatibility

The example uses Better Auth `^1.7.5`, which supports the workspace's Vitest 5. The configured
plugins are email OTP and Next cookies, with explicit validated origins and the built-in Drizzle
adapter. Better Auth 1.7.3+ removed the temporary 1.7.0–1.7.2 account `issuer` requirement; do not
add that obsolete column.

`lib/services/auth/compatibility.test.ts` checks actual Drizzle-backed initialization and existing
column coverage without DB queries, plus an OTP/signed-cookie roundtrip using the same options with
in-memory storage and fake email transport. This is not a live database or email-delivery test.

Before a separately authorized rollout, review the
[1.7 upgrade guide](https://better-auth.com/docs/guides/1-7-upgrade-guide), including duplicate
account keys and the OTP security change: proving mailbox control for an unverified account can
remove unproven linked credentials and revoke old sessions. No database migration or data inspection
is implicit in dependency installation or these tests.

## Lease verification and lifecycle

```bash
provision db status --worktree "$PWD" --lease default
provision db status --worktree "$PWD" --lease test
```

Before running DB commands, confirm both leases are live, use distinct branches, point to this
checkout's app-local env files, and clone the approved parent. Leases expire automatically; the
default and maximum requested lifetime is seven days. Renew each slot if needed:

```bash
provision db renew --worktree "$PWD" --lease default --ttl 7d
provision db renew --worktree "$PWD" --lease test --ttl 7d
```

When finished, stop the app and release only this checkout's disposable slots:

```bash
provision db release --worktree "$PWD" --lease default
provision db release --worktree "$PWD" --lease test
```

Release removes the leased DB URL keys. Keep the Development sandbox profile available for lifecycle
commands. If env files are lost or leases expire, rerun `provision env --repo "$PWD" --database` to
restore or replace the pair.

## Schema and tests are separate

Provisioning does **not** push schemas, migrate, reset tables, seed, or start the app. A cloned
baseline may already contain the schema. Review schema differences and obtain approval for DB
operations before using `pnpm db:push` on the verified development lease.

`pnpm test:db:push` and `pnpm test:e2e:provisioned` **drop and recreate the test public schema**;
Playwright also resets/truncates data. Run them only against the verified disposable test lease. The
root `pnpm test:e2e*` run on `pnpm test:pg`'s local container instead and reset only its database.
The current test guard checks `NODE_ENV=test`; that flag alone does not prove database isolation.
See [E2E rules](e2e/AGENTS.md). Do not run these as read-only provisioning checks.

After configuration and any separately approved schema preparation, start with `pnpm dev`. For
manual setup without provisioning, install dependencies and copy `examples/next/.env.example` to
`examples/next/.env.local`, supplying approved configuration; the template alone is not a runnable
environment.

## Extractor worker

`@yolk-sdk/extractors` parses PDF, DOCX, XLSX, and PPTX uploads in a `worker_threads` worker with
heap and time limits, at most four at once per JavaScript realm (see the package README). The worker
is one self-contained file, `packages/extractors/dist/node/extraction-worker.mjs`, whose only
package import is `xlsx`.

This app links the package from the workspace, and Turbopack bundles workspace links even when they
are listed in `serverExternalPackages`. The bundled module still knows its source location, and the
package maps `src/node/extraction-isolation.ts` to its built `dist` worker. So:

- `pnpm build` here builds `@yolk-sdk/extractors` before `next build` (`turbo build` does too). Run
  `pnpm --filter @yolk-sdk/extractors build` before `next dev`, and again after changing
  `packages/extractors/src`: `next dev` runs the host side from source but the worker from the built
  `dist`, so a stale worker can disagree with the host (a malformed message, reported as
  `reason: 'worker-failed'`). Without the built worker, uploads fail closed with
  `FileExtractionError` `reason: 'worker-unavailable'`.
- `next.config.ts` adds the worker file and SheetJS (`package.json` and `xlsx.mjs`, which has no
  dependencies) to output file tracing with `outputFileTracingIncludes`, for every route (`'/**'`):
  the upload server actions run in the function of whichever page imports them. A temporary
  `output: 'standalone'` build, run with `node server.js` from a copy outside the repository, passed
  the smoke below.

To check the worker in a production build, run `pnpm build`, then start the app with
`YOLK_EXTRACTORS_SMOKE=true next start`. Then call `GET /api/internal/extractors-smoke`, which is
404 without the variable. It returns one extraction, and the `reason` of a run against a 16 MB heap
(`resource-limit`) and of a 1 ms timeout (`timeout`). Unexpected failures are reported with
`reportError` and answer 500.
