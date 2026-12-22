---
'@yolk-sdk/connectors': patch
---

After an unclear Fastmail send, the action descriptions and docs now say to look in Sent instead of
checking submissions, and never to resend automatically. Fastmail can drop a submission record within
moments of sending and the move to Sent can fail, so neither one missing means the email was not sent.
