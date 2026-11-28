---
'@yolk-sdk/agent': patch
---

`@yolk-sdk/agent/tools`: the tool ledger retries a heartbeat that failed or timed out one heartbeat timeout later, instead of a full interval later (#473). The lease of a running call then keeps a margin after one late heartbeat: its retry lands within `interval + 3 × timeout` of the last renewal, about a sixth of the lease or more before its end (5 s at the defaults: 30 s lease, 10 s interval, 5 s timeout). Before, the margin was zero for every lease of 30 s or less at the default interval and for any clamped interval (`2 × interval + 2 × timeout = leaseMs`). A claim a few milliseconds slow, or a renewal that took its whole timeout after a hung heartbeat, then let the lease lapse, and a duplicate reported the running call as abandoned ("may already have been applied") while it ran. Heartbeats that land still run one interval apart, so stores see no extra load while they answer.
