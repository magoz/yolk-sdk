# E2E Tests

Playwright tests with Effect-based setup/teardown and a separate `.env.test` database.

See `examples/next/patterns/E2E_TESTING.md` for detailed locator, isolation, seeding, streaming,
redirect, and gotcha guidance.

## Local Rules

- Import `{ test, expect }` from `../fixtures` for authenticated specs; use `@playwright/test` for
  public specs.
- Never mutate user-level state on `TEST_USER_ID`; create a dedicated user for user-level mutations.
- Domain data on `TEST_USER_ID` uses unique deterministic names/IDs per file.
- `process.env.TEST_SESSION_TOKEN` is an approved Playwright setup → fixture handoff boundary only.
- Never add direct `dotenv.config()`; import centralized `examples/next/lib/dotenv` from Playwright
  boundaries.
- Playwright loads only `.env.test`; under `pnpm test:pg run` (root `pnpm test:e2e`) the container's
  `DATABASE_URL` replaces its database. `provision env --database` overlays a disposable test
  database from Vercel's custom `test` environment, which `pnpm test:e2e:provisioned` uses; do not
  point e2e at Development or Production URLs.
- Route-stub nondeterministic external streams only when asserting UI/request encoding or streamed
  UI projection.

## Files

| Path                     | Role                                                              |
| ------------------------ | ----------------------------------------------------------------- |
| `playwright.config.ts`   | App-local runner; loads `.env.test`; starts fixed-port app server |
| `e2e/global-setup.ts`    | Truncate every table, seed test user, create signed session       |
| `e2e/global-teardown.ts` | TRUNCATE CASCADE cleanup                                          |
| `e2e/fixtures.ts`        | `authedContext`, `authedPage`, `apiContext`                       |
| `e2e/test-ids.ts`        | Deterministic IDs shared by setup/specs                           |
| `e2e/utils/*`            | Test DB/auth/session/context helpers                              |
| `e2e/ui/*`               | Browser specs                                                     |
| `e2e/assets/*`           | Checked-in audio fixtures                                         |

## Exploration

`pnpm test:e2e:explore` opts into `ui/agent-exploration.spec.ts`. Keep `bombadil/agent.ts` limited
to the local composer. The `explorationReplay` fixture reads `BOMBADIL_REPLAY` (an absolute trace
path). Replay and artifact handling: `patterns/MODEL_BASED_TESTING.md`.

## Voice E2E

- `e2e/ui/agent-voice.spec.ts` mocks Realtime SDP/WebRTC; keep assertions below live provider
  behavior.
- `e2e/ui/agent-voice-live.spec.ts` is live OpenAI Realtime coverage, skips without
  `OPENAI_API_KEY`, and uses `e2e/assets/voice-alpha-beta-gamma-delayed.wav`.

## Commands

- Run all E2E: `pnpm test:e2e`
- Run the specs a change affects: `pnpm test:e2e e2e/ui/knowledge.spec.ts` (Playwright filters)
- UI/debug: `pnpm test:e2e:ui`, `pnpm test:e2e:debug`
- Override port: `E2E_PORT=41774 pnpm test:e2e`

While iterating, agents run only the specs their change affects; the full suite runs once per wave
of changes (before a PR is ready), not after every edit.

The root `pnpm test:e2e*` run on `pnpm test:pg`'s local container (`pnpm test:pg run`): every run
resets the container's database, never `.env.test`'s, and `lib/dotenv.ts` keeps the container's
`DATABASE_URL` over `.env.test`'s and refuses any other. The app's other env (`BETTER_AUTH_SECRET`,
`NEXT_PUBLIC_POSTHOG_KEY` and the rest) still comes from `.env.test` or the shell.
`pnpm test:e2e:provisioned` runs on `.env.test`'s database instead and resets it. CI's `e2e` job
(`.github/workflows/verify.yml`) runs `pnpm test:e2e` the same way, with dummy app env. The three
users of the database that use Neon's HTTP driver (`@neondatabase/serverless`), which reaches only
Neon, take a TCP driver (`pg`) for a URL on this machine (`lib/services/db/database-url.ts`): Better
Auth's adapter (`lib/services/auth/live-layer.ts`), `scripts/push-test-db.ts` (`test:db:push`'s
schema reset) and `scripts/setup-db.ts` (the `vector` extension, through `scripts/database-sql.ts`).
Only two databases are reset (`test:db:push`'s schema drop, global setup's and teardown's table
wipe): the container's, exactly `YOLK_TEST_PG_URL`, and the clean Neon URL selected from `.env.test`
(`lib/services/db/testing/reset-guard.ts`). Forced pushes through `drizzle.config.ts` repeat the
check. Anything else, a shell-only Neon URL, a developer's own Postgres, a socket or a Neon URL with
`?host=` included, is refused before any SQL runs, and both resets take the guard's branded
`ResettableDatabaseUrl`.

## Anti-Patterns

- Worker-scoped authenticated browser state.
- Positional selectors (`first`, `nth`, CSS) when accessible names can be fixed.
- `waitForTimeout`, manual visibility checks, or hard reload loops.
- Generated `playwright-report/**` or `test-results/**` as source/docs.
