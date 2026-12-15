---
'@yolk-sdk/mcp': patch
---

Stop advertising tool-list change notifications on stateless HTTP servers. Clients no longer open
and repeatedly reconnect a subscription that cannot deliver changes across requests.
