---
'@yolk-sdk/vercel-workflows': patch
---

`@yolk-sdk/vercel-workflows/cloudflare`: a run object's alarm now keeps the earliest wake-up asked of it (#469). `WorkflowRun` armed its alarm by reading it, awaiting, then setting it, so two wake-ups asked in one turn both read no alarm and the one set last won. For example, a step running beside `sleep('1h')` lost its 30 s step guard to the hour's sleep, and a run whose object was evicted during that step replayed after the hour instead of within 30 s (late, never lost). The alarm handler had the same race: it re-armed the step guard and the earliest pending sleep in one turn, so the sleep could replace the guard. `armAlarm` calls now run one at a time, each reading the alarm the one before set, from `wakeAt` and from the alarm handler alike. The alarm handler now also awaits its re-arms: a re-arm that fails fails the handler, so Cloudflare retries the alarm instead of the run going on without a guard.
