---
'@yolk-sdk/agent': patch
---

The loop cancels a provider stream that yields no event within `LoopConfig.firstEventTimeoutMs` (default `defaultFirstEventTimeoutMs`, 60 s; `Infinity` or 0 turns it off) and sends the request once more with the new `LLMRequest.freshRoute`, within `maxRetries`: an `AgentRetry` names the deadline and a warning logs `firstEventTimeoutMs`. A second stall fails as non-retryable `provider_error` with the new `responseIssue: 'first_event_timeout'`. A stream that yielded an event is never cut. OpenCode Go sends a fresh-route request under `<session>.reroute`, leaving the upstream server it pinned the session to; other providers resend it unchanged.
