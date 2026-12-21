---
'@yolk-sdk/agent': minor
---

Align chat row and part ids for matching live and stored tool turns. Preserve completed
runs when call ids are reused, separate keyed early polls from replays, and avoid duplicate answers
and stale stop notices after retries or steers. `AgentChatTurnStart` gains optional `closed` and
`hasRunOutput` flags. Treat generated ids as opaque. If you compare cached ids with new ones,
rebuild cached projections on upgrade.
