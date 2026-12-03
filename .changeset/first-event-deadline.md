---
'@yolk-sdk/agent': patch
---

An opt-in first-event deadline: with `LoopConfig.firstEventTimeoutMs` set (`defaultFirstEventTimeoutMs`, 60 s, is the suggested value; unset means none), the loop cancels a provider stream that yields no model output (any event but `Usage`) within it and sends the request once more with the new `LLMRequest.freshRoute`, within `maxRetries`: an `AgentRetry` names the deadline and a warning logs `firstEventTimeoutMs`. A second stall fails as non-retryable `provider_error` with the new `responseIssue: 'first_event_timeout'`. A stream that yielded output is never cut. OpenCode Go sends a fresh-route request under `<session>.reroute`, leaving the upstream server it pinned the session to; other providers resend it unchanged.
