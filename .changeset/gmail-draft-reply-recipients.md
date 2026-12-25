---
'@yolk-sdk/connectors': minor
---

Breaking (0.x minor): `gmail.draft_reply` and `replyGmailDraftStreamed` answer only the sender. They used to put everyone from the original's From, To and Cc in To, and ignored Reply-To.

- `To` is the original's Reply-To, else its From. For a message the user sent (Gmail's `SENT` label), it is that message's To recipients.
- The new optional input `replyAll: true` answers everyone: the sender in To, the other To and Cc recipients in Cc.
- The user's own addresses (the account, its send-as aliases and their `+tag` forms) are left out, and nobody is named twice. A header that names only the user is passed over for the next one, so a contact form that sends as the user is answered at its Reply-To. A note to self is still addressed to the user.
- The output is now `GmailDraftReplyOutput` (new export): Gmail's `id` and, when Gmail returns it, `message` (`id`, `threadId`, `labelIds`), plus the draft's recipients in `to` and `cc`. It was Gmail's undecoded answer. An accepted write whose answer cannot be read, or names no draft, fails with a `ConnectorError` whose `underlying` is `{ outcome: 'unknown', retryable: false }`: check the drafts before trying again.
- No draft is written when the send-as aliases cannot be read: the result is the `gmail_list_send_as_failed` failure. A missing alias would be taken for someone to answer.
- Address headers are read by their structure, for draft recipients too: an address, a comma or an escaped quote inside a name is not a recipient, and a group (`Team: a@x.org, b@x.org;`) counts as its members.

What hosts do: a host with its own input schema for this action adds `replyAll` and passes it on, or its users can no longer answer everyone. Tell the model which of the two happens, and update tests that expect the other recipients in To. The tool's description, input and output schemas change, so hosts that key grants or caches on a tool's listing see one change.
