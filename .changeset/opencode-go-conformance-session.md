---
'@yolk-sdk/agent': patch
---

OpenCode Go always sends `x-opencode-session`, which Go requires: Chat Completions refuse a request without it (400 `MissingSessionID`). The session is the request's `cacheKey`, else the host's `x-opencode-session` header; a request with neither now gets a fresh id of its own, accepted but sharing no prompt cache with other requests (Go caches per session). A malformed-response reroute goes under that session's `<session>.reroute`, the generated one included. The OpenCode Go conformance cases also name a synthetic session, so the chat case can pass live.
