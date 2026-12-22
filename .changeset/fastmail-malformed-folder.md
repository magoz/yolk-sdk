---
'@yolk-sdk/connectors': patch
---

Normalized Fastmail reads, draft checks and restores from Trash reject a message whose `mailboxIds`
holds a key that is not a JMAP ID. The key was dropped, so a draft filed in a second folder could
pass the reviewed send, draft replacement and draft deletion checks.
