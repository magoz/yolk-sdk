# @yolk-sdk/pool

Subscription account pools for Yolk agents
([ADR 0011](https://github.com/magoz/yolk-sdk/blob/main/docs/adr/0011-subscription-pools.md)).
Several accounts of one provider (for example two Claude Max subscriptions) serve as one
`LLMProvider`:

- each request goes to the account whose longest usage window (usually the weekly one) resets
  soonest and still has quota, so quota that would reset unused is spent first (expiring-first); on
  a tie (resets compare by the minute), the account whose next shorter window (the five-hour one)
  resets soonest;
- without fresh usage readings, a route stays on the account that served it last (sticky
  fill-first);
- when an account runs out of quota or its credentials are rejected before any output, it cools down
  and the same request moves to the next account.

It is the in-process counterpart of a CLIProxyAPI gateway with the
[`expiring-first`](https://github.com/magoz/cpa-expiring-first) scheduler plugin.

## Install

```bash
pnpm add @yolk-sdk/pool@canary @yolk-sdk/agent@canary effect@4.2.0
```

Canary APIs are unstable. Keep all `@yolk-sdk/*` packages on the same version. Install the peer
`effect` `~4.2.0` (tested on 4.2.0) in host code. Published package metadata requires Node.js 22+.
The package is runtime-neutral.

## Subpaths

| Subpath                | Purpose                                                                                 |
| ---------------------- | --------------------------------------------------------------------------------------- |
| `@yolk-sdk/pool`       | `makePool`, `recordPoolReading`, the pure ranking (`rankPool`, `staleQuotaCooldowns`)   |
| `@yolk-sdk/pool/store` | `PoolStoreApi` port, `makeMemoryPoolStore`, and the `poolStoreContract` semantics cases |

## Usage

This server-side fragment assumes `claudeWork` and `claudePersonal` are `LLMProvider` services you
built, one per account with its credentials, and `workToken` is that account's fresh OAuth token:

```ts
import { Effect, Layer } from 'effect'
import { LLMProvider } from '@yolk-sdk/agent/loop'
import { fetchAnthropicClaudeSubscriptionUsage } from '@yolk-sdk/agent/providers/anthropic/usage'
import { makePool } from '@yolk-sdk/pool'
import { makeMemoryPoolStore } from '@yolk-sdk/pool/store'

const program = Effect.gen(function* () {
  const pool = yield* makePool({
    id: 'claude',
    accounts: [
      // LLMProvider services the host builds, one per account and its credentials.
      { id: 'claude-work', priority: 1, provider: claudeWork },
      { id: 'claude-personal', provider: claudePersonal }
    ],
    // Serverless hosts implement PoolStoreApi on their database.
    store: makeMemoryPoolStore()
  })

  // The loop's provider: innermost, under host retry or attachment wrappers.
  const llm = Layer.succeed(LLMProvider, pool.provider)

  // On the host's own schedule (cron, background job), never per request.
  yield* pool.recordReading('claude-work', yield* fetchAnthropicClaudeSubscriptionUsage(workToken))

  // For a settings page: pins, active cooldowns, readings.
  const state = yield* pool.state
})
```

Accounts must be interchangeable for the requests the pool serves (same provider, same models). Each
account's provider is built by the host with that account's credentials; the pool never sees tokens.

| `makePool` option     | Meaning                                                               |
| --------------------- | --------------------------------------------------------------------- |
| `id`                  | pool id; pins are keyed by pool id and route                          |
| `accounts[].id`       | unique within the store; cooldowns and readings are keyed by it       |
| `accounts[].priority` | breaks remaining ties, orders fill-first, higher first (default 0)    |
| `accounts[].provider` | the account's `LLMProvider` service                                   |
| `store`               | a `PoolStoreApi` (`makeMemoryPoolStore` for one process)              |
| `maxAgeMs`            | how old a reading may be and still rank accounts (default 30 minutes) |
| `reservePercent`      | quota left untouched on every window, from 0 to below 100 (default 0) |

## Failover and retries

| Failure before the first event                            | Pool                                                                                           |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| `rate_limit` with `quotaResetsAtMs` (Claude, Codex quota) | Cooldown until the reset, next account                                                         |
| `rate_limit` with `retryAfterMs` of 30 minutes or more    | Cooldown for that long, next account                                                           |
| `auth`, or HTTP `402` (a lapsed plan)                     | 30-minute cooldown, next account                                                               |
| anything else, or any failure after an event              | Unchanged to the caller; the loop retries it only when it is retryable and nothing was emitted |
| every account out on quota                                | `rate_limit`, `retryable: false`, earliest quota reset                                         |
| every account out on rejected credentials only            | `auth` (`provider_error`), `retryable: false`                                                  |

The loop's own retry calls the pool again, which picks again; the pool never retries transient
errors itself, so attempts never multiply. A hint that is not finite or is more than a year ahead is
ignored on its own; another trusted hint on the same error (a long `retryAfterMs`) can still cool
the account down, otherwise the error passes through.

When no account is usable by a fresh reading, the pool falls back to the route's pin or fill-first,
skipping accounts a fresh reading shows used up unless nothing else is left.

## Store

`PoolStoreApi` holds pins (per pool and route), one cooldown per account, and the latest reading per
account. Implementations must be atomic per key (`movePin` is a compare-and-set).

`putCooldown` over an existing cooldown: one that ended before the other began gives way to it; two
that overlap merge into the later end and its kind (on a tie, the later start's; on a full tie,
quota), with the later `startedAtMs` of the two (the newest failure), so a reading taken before that
failure never clears it. A kept quota cooldown records the end of an auth failure it absorbed as
`authUntilMs`; readings do not clear it before then (a reading cannot vouch for the rejected
credential). `clearCooldown` removes only the observed `PoolQuotaCooldown` (same `startedAtMs` and
`authUntilMs`), never a `PoolAuthCooldown`. Two requests failing on one account write concurrently,
so merge in one atomic statement, not a read followed by a write: for example an upsert that sets
the greatest start, picks the end and kind with a `CASE` on which ends later (then which started
later, then quota), and sets `authUntilMs` to the greatest auth end of the two (an auth cooldown's
end, a quota cooldown's `authUntilMs`) when the kept one is quota and that end is after the merged
start, else null.

Run every case of `poolStoreContract` against a fresh store of your implementation in your tests.
Store failures never fail a request: the pool routes fill-first without state and logs a warning.

## Host responsibilities

- Credentials: one refresher per OAuth grant (refresh tokens rotate). Separate logins of the same
  account are separate grants.
- Readings: poll each account's usage (`anthropic/usage`, `openai/codex-usage`, `xai/usage`,
  `opencode/usage` under `@yolk-sdk/agent/providers/`) on a schedule and call `recordReading`.
  Readings older than `maxAgeMs` (default 30 minutes) are ignored. A reading's `fetchedAt` (and a
  reset given as `resetsAfterSeconds`) comes from the host's clock, while the pool judges by its own
  `Clock`: run both on one clock. A process that polls without building providers calls
  `recordPoolReading({ store, poolId, reading })` instead: it stores the reading and clears the
  account's quota cooldown when the store's latest reading shows it over, returning the cooldowns it
  removed.
- Which accounts form a pool, labels, alerts, and UI.

## Boundaries

- Depends only on `@yolk-sdk/agent/{loop,protocol,providers/subscription-usage}` and Effect; no Node
  builtins. `@yolk-sdk/agent` never imports this package.
- The pool never sees tokens and never calls usage endpoints; hosts build each account's provider
  and record its readings.
