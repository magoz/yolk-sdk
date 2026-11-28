/**
 * Whether `url` names a PostgreSQL server on this machine (`127.0.0.1`, `localhost`, `::1`), such
 * as `pnpm test:pg`'s container. Neon's HTTP driver (`@neondatabase/serverless`) reaches only
 * Neon, so the code that uses it (Better Auth's adapter, `scripts/push-test-db.ts`,
 * `scripts/setup-db.ts`) talks to a local server over TCP (`pg`) instead.
 */
export const isLocalDatabaseUrl = (url: string) =>
  URL.canParse(url) && ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(url).hostname)
