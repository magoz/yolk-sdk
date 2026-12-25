---
'@yolk-sdk/agent': minor
'@yolk-sdk/vercel-workflows': patch
---

Two published types named things that did not exist, which `skipLibCheck` hides: the value was `any` in every host.

- `@yolk-sdk/agent/react`: `state.sessionEvents` of `useAgentChat` is typed again. Code that relied on `any` there may show type errors. `UseAgentChatResult` names what the hook returns.
- `@yolk-sdk/vercel-workflows`: the Cloudflare stores no longer ask Cloudflare's module for a type it does not have.
