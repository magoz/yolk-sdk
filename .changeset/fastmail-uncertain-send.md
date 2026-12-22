---
'@yolk-sdk/connectors': patch
---

After an unclear Fastmail send, the action descriptions and docs now say to look in Sent instead of
checking submissions. Fastmail can drop a submission record within moments of sending, so a missing
one does not mean the email was not sent.
