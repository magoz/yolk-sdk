---
'@yolk-sdk/sandbox': minor
---

Make `@vercel/sandbox` an optional peer. If you import `@yolk-sdk/sandbox/vercel`, add
`@vercel/sandbox@^3.9.1` to your app's dependencies. Cloudflare, core, agent and testing consumers
can omit the Vercel SDK.
