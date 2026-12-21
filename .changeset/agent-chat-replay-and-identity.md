---
'@yolk-sdk/agent': patch
---

Keep chat row and part ids consistent across streaming and stored tool turns. Preserve completed
runs when call ids are reused, separate keyed early polls from replays, and avoid duplicate answers
and stale stop notices after retries or steers. `AgentChatTurnStart` gains optional `closed` and
`hasRunOutput` flags. Hosts should treat generated ids as opaque and
rebuild cached projections when upgrading if they compare them to newly generated ids.
