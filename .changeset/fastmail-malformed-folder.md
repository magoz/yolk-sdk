---
'@yolk-sdk/connectors': patch
---

Reject a Fastmail message whose `mailboxIds` holds a key that is not a JMAP ID. The key was dropped,
so a draft filed in a second folder could pass the reviewed send and draft replacement checks.
