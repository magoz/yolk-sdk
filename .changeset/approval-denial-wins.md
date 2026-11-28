---
'@yolk-sdk/agent': patch
---

`@yolk-sdk/agent/loop`: a resumed approval-gated call with both an exact-match approval and a denial under another of its approval ids recorded is now denied, never executed (#471). `prepareToolBatch` (and `runToolBatch` and `run`, which use it) took the exact approval first and ran the call; the denial, for example one recorded before an execution-mode change (`approval:<id>:background-v1:…`), now wins whichever came first. Between two exact-match answers, the first still settles the call. `patterns/AGENT_HITL.md` states the order.
