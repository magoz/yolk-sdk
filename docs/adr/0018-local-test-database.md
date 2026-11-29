# Tests run in one Vitest run, and DB suites on a local test database

Status: accepted.

`pnpm test:run` pushed the Next example's schema into `.env.test`'s Neon database (dropping its
`public` schema), ran the root suite in jsdom, then each package's suite in its own Vitest process
through `pnpm --filter`. A checkout without `.env.test` skipped the DB suites (`describe.skip` when
`DATABASE_URL` is absent), so most runs, `publish.yml`'s included, never ran them, and a run that
did reset a remote database. Ported from o-o (its ADR 0061, parallel test databases, magoz/o-o#335).

## Decision

- **One Vitest run.** The root `vitest.config.ts` lists every package as a project (its own
  `vitest.config.ts`, or Vitest's defaults; named by its `package.json`) beside three app projects:
  `apps` (`examples/*`, `cloudflare/*`, `apps/*` in Node), `apps-dom` (`*.dom.test.ts[x]` in jsdom)
  and `db` (`*.db.test.ts`). `pnpm test:unit` runs every project but `db` in one worker pool;
  `pnpm test:unit:since` runs only the tests whose recorded imports changed since their last run,
  and the last failures (Vitest's `--sinceLastRun`). Each package's own `test:run` still works.
- **The test database is local and disposable.** `pnpm test:pg` (`scripts/test-pg.ts`) starts or
  reuses the checkout's own PostgreSQL container (`pgvector/pgvector:pg17` pinned by digest, data on
  tmpfs, `fsync`, `synchronous_commit` and `full_page_writes` off, a free loopback port), named and
  labelled by the checkout's path so worktrees never share or remove another's. `pnpm test:db` runs
  the `db` project through it (`test:pg run -- …`); `pnpm test:run` is `test:unit` then `test:db`.
  DB suites never skip: without the container they fail, saying how to run them.
- **One source for the URL and the permission to reset it.** `test:pg run` hands the command its
  container's URL as `YOLK_TEST_PG_URL` and `DATABASE_URL` (and unsets `DATABASE_URL_UNPOOLED`),
  after checking the container is this checkout's. `examples/next/lib/dotenv.ts` then keeps that
  `DATABASE_URL` over `.env.test`'s, and refuses one that is not on the same loopback server. The DB
  setup drops and creates databases only through a `TestPgUrl`, a branded URL only `testPgUrl`
  builds: on `127.0.0.1` and naming the container's `yolk_test_<hash>` database, so a developer's
  own local Postgres is never one. Every name read back from `pg_database` is checked before its
  `DROP`.
- **Each worker gets its own copy, cloned from a template.** The `db` project's global setup creates
  `<database>_template` with the `vector` extension and the schema `drizzle-kit export` prints for
  `examples/next/lib/services/db/schema.ts` (what `drizzle-kit push` would apply to an empty
  database); each Vitest worker clones it on its first suite (`<database>_w<pool id>`,
  `CREATE DATABASE … TEMPLATE … STRATEGY FILE_COPY`) and runs on it
  (`examples/next/lib/services/db/testing/`). The next run drops them.
- **Docker is a test prerequisite.** A user outside the `docker` group runs the suites under
  `newgrp docker`; the CLI says so when the socket refuses it.

## Consequences

- Package suites share one pool and one start-up. On the owner's 32-core host, before and after back
  to back: `pnpm test:run` 42–51 s before (DB suites skipped) and 21–32 s after (DB suites run);
  `pnpm check` 277–304 s before and 153–162 s after, mostly from the tooling and anti-slop suites
  running their files in parallel (206 s to 72 s, 41 s to 24 s). Vitest 5.1's file module cache and
  Node's compile cache (`NODE_COMPILE_CACHE`, set in `vitest.config.ts`) make warm runs faster; a
  `test:unit:since` run with nothing changed takes about a second.
- `pnpm test:run` no longer touches `.env.test`'s database; `pnpm test:db:push` remains for e2e.
- e2e runs on the container too: the root `pnpm test:e2e*` run under `pnpm test:pg run`, and the
  code that reached the database through Neon's HTTP driver takes `pg` over TCP for a URL on this
  machine. `pnpm test:e2e:provisioned` keeps the `.env.test` run. A database on this machine is
  reset (the schema drop, the table wipe) only through the container check
  (`examples/next/lib/services/db/testing/reset-guard.ts`, the same `TestPgUrl` test the DB suites
  use), never a developer's own Postgres.
- `publish.yml` runs the DB suites (`pnpm test:db`) in its read-only `checks` job, which `publish`
  needs, so no container starts in the job holding the npm OIDC token; `publish` runs
  `pnpm test:unit`.
- Two runs of the `db` project on one checkout at once take each other's copies; other checkouts
  have their own container.
