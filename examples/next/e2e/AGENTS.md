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
- Playwright loads only `.env.test`. `provision env --database` overlays a disposable test database
  from Vercel's custom `test` environment; do not point e2e at Development or Production URLs.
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
of changes (before a PR is ready), not after every edit. Every run resets `.env.test`'s database. It
cannot yet run on `pnpm test:pg`'s local container: three users of the database reach it through
Neon's HTTP driver (`@neondatabase/serverless`), which reaches only Neon: Better Auth's adapter
(`lib/services/auth/live-layer.ts`), `scripts/push-test-db.ts` (`test:db:push`'s schema reset) and
`scripts/setup-db.ts` (the `vector` extension). The follow-up that runs e2e locally gives all three
a TCP driver (`pg`, through `drizzle-orm/node-postgres`) for local URLs.

## Anti-Patterns

- Worker-scoped authenticated browser state.
- Positional selectors (`first`, `nth`, CSS) when accessible names can be fixed.
- `waitForTimeout`, manual visibility checks, or hard reload loops.
- Generated `playwright-report/**` or `test-results/**` as source/docs.
