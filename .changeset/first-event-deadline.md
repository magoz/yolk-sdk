---
'@yolk-sdk/agent': minor
---

An opt-in first-event deadline. Breaking (0.x): new API (`LoopConfigSettings.firstEventTimeoutMs`, `defaultFirstEventTimeoutMs`) and a new `LLMResponseIssue` member, `first_event_timeout`, which code matching every member must now handle.

With `LoopConfig.firstEventTimeoutMs` set (`defaultFirstEventTimeoutMs`, 90 s, is the suggested value; unset means none), the loop cancels a provider stream that yields no model output (any event but `Usage`) within it, aborting the request, and sends the same request once more, within `maxRetries`: an `AgentRetry` names the deadline and a warning logs `firstEventTimeoutMs`. `Usage` before the first output is held back until that output and dropped with a stalled attempt, so it is counted once. A second stall, or a stall with no retry left, fails as non-retryable `provider_error` with `responseIssue: 'first_event_timeout'`; Yolk has no fallback-model layer, so a host with a fallback model should treat it as fallback-eligible. A stream that yielded output is never cut. The deadline must exceed the longest silent prefill plus reasoning before a model's first output; leave it unset for a non-streaming transport.
