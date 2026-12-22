---
'@yolk-sdk/connectors': patch
---

After an unclear Fastmail send, the action descriptions and docs now say to look in Sent instead of
checking submissions, and never to resend automatically. Fastmail can drop a submission record
within moments of sending and the move to Sent can fail, so a missing record or Sent copy does not
prove the email was not sent. The error messages of an unclear send say the same. Their codes are
unchanged.
