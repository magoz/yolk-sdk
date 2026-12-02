---
'@yolk-sdk/agent': patch
---

OpenCode Go conformance cases name a synthetic session (`cacheKey`, sent as `x-opencode-session`) on every protocol request: Go refuses a Chat Completions request without one (400 `MissingSessionID`), so the chat case could not pass live.
