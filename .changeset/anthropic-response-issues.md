---
'@yolk-sdk/agent': patch
---

Distinguish Anthropic output limits, content filters, invalid calls and arguments, malformed
events and messages, and missing response metadata through `responseIssue`. Hosts can report the
reason without logging provider text. Retryability and incomplete-stream recovery stay the same.
