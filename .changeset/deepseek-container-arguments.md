---
'@yolk-sdk/agent': patch
---

Decode stringified object and array fields in DeepSeek Chat Completions calls when their tool
schema unambiguously requires a container. Report rejected container strings without echoing them.
