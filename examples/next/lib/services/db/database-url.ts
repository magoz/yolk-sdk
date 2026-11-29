/**
 * Whether `url` names a PostgreSQL server on this machine (`127.0.0.1`, `localhost`, `::1`), such
 * as `pnpm test:pg`'s container. Neon's HTTP driver (`@neondatabase/serverless`) reaches only
 * Neon, so the code that uses it (Better Auth's adapter, `scripts/push-test-db.ts`,
 * `scripts/setup-db.ts`) talks to a local server over TCP (`pg`) instead.
 *
 * Driver selection only, not a safety check: it accepts any local server, a developer's own
 * Postgres included. Resets decide with `ensureResettableDatabase`
 * (`testing/reset-guard.ts`), which takes a local URL only when it is the container's database.
 */
export const isLocalDatabaseUrl = (url: string) =>
  URL.canParse(url) && ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname)
