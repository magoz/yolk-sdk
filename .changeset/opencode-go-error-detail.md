---
'@yolk-sdk/agent': patch
---

OpenCode Go errors keep what the protocol layer said: `OpenCode Go <cause>: <detail>` (for example `OpenCode Go provider_error: returned 504`), the detail with the API key and bearer tokens redacted, whitespace collapsed and capped at 300 characters, beside the kept `provider.kind`, `provider.status` and `provider.providerCode`. Before, every message was replaced by `OpenCode Go <cause>`.
