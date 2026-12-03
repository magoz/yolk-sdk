---
'@yolk-sdk/agent': minor
---

OpenCode Go error messages name the HTTP status. Breaking (0.x): the message format changes. An error carrying provider metadata now reads `OpenCode Go <cause>: returned <status>` for a failed HTTP response (for example `OpenCode Go provider_error: returned 504`), and `OpenCode Go <cause>` otherwise, as before. These are Yolk's words only, never a provider's text; `provider.kind`, `provider.status` and `provider.providerCode` are unchanged, and the API key and bearer tokens are redacted from the message as a defence.
