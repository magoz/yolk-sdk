---
'@yolk-sdk/agent': minor
---

Add the Google AI plan provider: Gemini on a user's Google AI Ultra plan, as OpenCode signs in to it.

`@yolk-sdk/agent/providers/google/ai-plan` holds the sign-in: a host-supplied allowlisted Desktop OAuth client (`GoogleAiPlanClient`) with PKCE and a loopback redirect the user pastes back (`makeGoogleAiPlanAuthorizationUrl`, `parseGoogleAiPlanAuthorizationCode`), refresh tokens bound to a P-256 device key with DPoP (`makeGoogleAiPlanDpopKey`, `exchangeGoogleAiPlanAuthorizationCode`, `refreshGoogleAiPlanToken`, which retries a stale nonce and a skewed clock once each), `revokeGoogleAiPlanToken` and `googleAiPlanUserAgent`. A `GoogleAiPlanCredential` carries the device key and latest nonce; hosts store it whole.

`@yolk-sdk/agent/providers/google/ai-plan-provider` streams Gemini's Interactions API on Google's per-user quota endpoint (`interactions:createPerUserQuota`, the access token as a bearer). It is stateless (`store: false`), replays signed thoughts and function call signatures through `Signed` reasoning parts (`google_interactions`), resumes `requires_continuation` interactions, maps `reasoningEffort` to Gemini thinking levels (`none` and `max` fail validation), and sanitizes tool schemas for Gemini. `classifyGoogleAiPlanFailure` reads Google's plan signals: a per-minute burst is a retryable `rate_limit` (15 s by default), the monthly allowance is `plan_allowance_exhausted` with `quotaResetsAtMs` when Google says, and `plan_not_eligible`, `model_unavailable` and `region_unavailable` are non-retryable `auth` failures. `Url` attachment sources are fetched with the host's `HttpClient` and sent inline (`maxAttachmentBytes`, 20 MiB by default); `googleAiPlanReasoningReplayProvider` names the reasoning the provider replays.
