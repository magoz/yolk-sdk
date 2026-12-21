---
'@yolk-sdk/agent': minor
---

Compaction can work to a token budget. `planWindowCompaction` accepts `tailTokens` and
`estimateTailTokens`. `makeCompactionTranscript` renders a history that shrinks to fit, and
`compactionTargets` gives successively smaller budgets for retrying an oversized summary request.
Token estimates count tool call arguments and inline text documents. Formatted transcripts label
failed tool results and can omit result bodies with `omitToolResults`.

`makeContextOverflowRetryProvider` accepts `retainForTurn`, `onRejectedUsage` and `onRetry`. It never
retries a rejected image or other media, since a text checkpoint would drop it. `ProviderErrorInfo`
gains an optional `limit` (`media_limit` or `payload_too_large`).

HTTP 429 is always `rate_limit`, whatever its text says. More provider messages classify as
`context_overflow`. An unreadable error body keeps the HTTP status and `Retry-After`, and an empty
retry header is ignored.

Breaking (0.x): `isCompactionCheckpointText` accepts only a whole checkpoint, not text that contains
one, and checkpoint tags inside a summary are escaped.
