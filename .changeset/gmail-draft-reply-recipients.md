---
'@yolk-sdk/connectors': minor
---

Breaking (0.x minor): `gmail.draft_reply` and `replyGmailDraftStreamed` answer only the sender. They used to put everyone from the original's From, To and Cc in To, and ignored Reply-To.

- `To` is the original's Reply-To, else its From. For a message the user sent, it is that message's To recipients.
- The new optional input `replyAll: true` answers everyone: the sender in To, the other To and Cc recipients in Cc.
- The user's own addresses (the account and its send-as aliases) are left out, and nobody is named twice. A header that names only the user is passed over for the next one, so a contact form that sends as the user is answered at its Reply-To. A note to self is still addressed to the user.
- The output is now `GmailDraftReplyOutput` (new export): Gmail's `id` and `message` (`id`, `threadId`, `labelIds`), plus the draft's recipients in `to` and `cc`. It was Gmail's undecoded answer. An accepted write whose answer names no draft fails with a `ConnectorError` whose `underlying` is `{ outcome: 'unknown', retryable: false }`: check the drafts before trying again.

What hosts do: a host with its own input schema for this action adds `replyAll` and passes it on, or its users can no longer answer everyone. Tell the model which of the two happens, and update tests that expect the other recipients in To. The tool's description, input and output schemas change, so hosts that key grants or caches on a tool's listing see one change.
