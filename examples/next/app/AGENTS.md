# App Router

Next.js App Router UI and route composition. Keep app-specific wiring here; move only stable,
domain-free agent pieces to `packages/*`.

## Structure

| Area          | Role                                                            |
| ------------- | --------------------------------------------------------------- |
| `page.tsx`    | Public home page                                                |
| `(auth)/`     | Login, OTP, logout, auth error UI                               |
| `agent/`      | Text+image/PDF + hold-to-speak/realtime/TTS agent playground UI |
| `storage/`    | Storage source ingestion/list UI                                |
| `knowledge/`  | Agent-native knowledge document management                      |
| `api/`        | HTTP boundaries; see `examples/next/app/api/AGENTS.md`          |
| `globals.css` | Tailwind 4 globals/theme                                        |

## Page Rules

- Default to Server Components; add `'use client'` only for browser state/effects/events.
- Data/session-gated pages use Suspense shell + async `Content` component; see
  `examples/next/patterns/EFFECT_PAGES.md`.
- Run Effect page programs with `NextEffect.runPromise()`, not `Effect.runPromise()`.
- Protected/session-gated pages must be dynamic: `export const dynamic = 'force-dynamic'` or dynamic
  APIs like `cookies()`.
- Re-fail `NextEffect.isNavigationError(error)` before catch-all fallbacks.
- Route-level shareable filters/search state belongs in local `search-params.ts` with `nuqs/server`
  imports; see `examples/next/patterns/NUQS_URL_STATE.md`.
- After deleting routes, stale `examples/next/.next/dev/types/validator.ts` may reference removed
  pages; delete generated output if `pnpm tsc` reports a removed route.

## Auth UI

- Auth pages live under `(auth)/`; better-auth handler lives in
  `examples/next/app/api/auth/[...all]/route.ts`.
- Login redirects authenticated users via `NextEffect.redirect('/')`; OTP page renders verification
  form.
- Logout uses `window.location.href = '/'`; do not replace with `router.push()` because cached
  layouts can stay stale.
- Keep auth form controls accessible; E2E relies on labels/roles.

## Local Dev

- `pnpm dev` runs through portless; `pnpm dev:app` runs the Next example dev server.
- Keep `examples/next/next.config.ts` `allowedDevOrigins` in sync with portless app/e2e hostnames.

## Agent UI

- `/agent` chooses runtime; `/agent/next`, `/agent/cloudflare`, and `/agent/workflow` share
  text+image/PDF plus hold-to-speak STT, realtime, and TTS speaker controls.
- Voice is available inside each runtime page; no separate voice page route, but API routes live
  under `/api/agent/realtime/*` and `/api/agent/voice/*`.
- See `examples/next/app/agent/AGENTS.md` before touching chat state/rendering.
- Console/status/debug chrome stays out of core conversation layout.

## Anti-Patterns

- CRUD mutations in `examples/next/app/api` — use server actions in
  `examples/next/lib/core/[domain]/*-action.ts`; see
  `examples/next/patterns/EFFECT_SERVER_ACTIONS.md`.
- Direct data fetch in page body — use Suspense + `Content` pattern.
- Client component by default — isolate browser-only state to leaf components.
- `Effect.runPromise()` in pages — use `NextEffect.runPromise()`.
