---
'@yolk-sdk/agent': minor
---

Expose the provider's raw terminal reason on `LLMDone` and `LLMStreamEnd` as optional
`providerStopReason`. The normalized stop reason and retry behavior stay the same.
