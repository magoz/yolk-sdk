---
'@yolk-sdk/agent': minor
---

Compaction can work to a token budget. `planWindowCompaction` accepts `tailTokens` and
`estimateTailTokens`. `makeCompactionTranscript` renders a history that shrinks to fit, and
`compactionTargets` gives successively smaller budgets for retrying an oversized summary request.
Token estimates count tool call arguments and inline text documents. Formatted transcripts label
failed tool results `[Tool error …]`, can omit result bodies with `omitToolResults` and can include
inline text documents with `includeInlineDocuments`.

`makeContextOverflowRetryProvider` accepts `retainForTurn`, `onRejectedUsage` and `onRetry`. It never
retries a recognized image, audio, video or PDF limit, since a text checkpoint would drop the media.
`ProviderErrorInfo` gains an optional `limit` (`media_limit` or `payload_too_large`).

More provider messages classify as `context_overflow`. An unreadable error body keeps the HTTP
status and `Retry-After`, in the AI Gateway classifier too. An empty retry header is ignored.

Breaking (0.x): HTTP 429 is `rate_limit`, whatever its code or text says, so "too many tokens" on a
429 no longer triggers compaction. Google AI plan keeps its own rules for used-up allowances.
`isCompactionCheckpointText` accepts only a whole checkpoint, not text that contains one, and
checkpoint tags inside a summary are escaped.
