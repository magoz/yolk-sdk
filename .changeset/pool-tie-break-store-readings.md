---
'@yolk-sdk/pool': minor
---

Three changes for hosts that run a pool from one object per pool (a Durable Object, a worker):

- **Tie-break.** Accounts whose longest window resets at the same time (providers round resets to the hour, so weekly ties are common) now rank by their next shorter applicable window (the five-hour one) the same way, its soonest started reset first and one that has not started after it, before priority and then id. Resets compare by the minute they fall in (floored), so readings that time a reset from their fetch (`resetsAfterSeconds`) seconds apart still tie. The five-hour quota that resets first is the one that would go unused first. Without a tie, ranking is unchanged.
- **`recordPoolReading({ store, poolId, reading, maxAgeMs? })`.** Records a usage reading straight into a `PoolStoreApi` without building providers, then clears the account's quota cooldown when the store's latest reading shows it to be over (the same rule and compare-and-clear as a pick), and returns the cooldowns it removed. A failed clear is logged and left to the next pick; a failed store read or write fails it with `PoolStoreError`, and an invalid `maxAgeMs` with `PoolConfigError`. `Pool.recordReading` is unchanged.
- **HTTP 402.** A failure before the first event whose `ProviderErrorInfo.status` is `402` (a lapsed plan or billing) now cools its account down for 30 minutes like `auth` and moves the request to the next account, whatever kind the provider classified it as. `@yolk-sdk/agent`'s classification of a 402 is unchanged.
