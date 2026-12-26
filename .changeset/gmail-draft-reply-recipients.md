---
'@yolk-sdk/connectors': minor
---

Breaking (0.x minor): `gmail.draft_reply` and `replyGmailDraftStreamed` answer only the sender. They used to put everyone from the original's From, To and Cc in To, and ignored Reply-To.

- `To` is the original's Reply-To, else its From. For a message the user sent (Gmail's `SENT` label), it is that message's To recipients.
- The new optional input `replyAll: true` answers everyone: the sender in To, the other To and Cc recipients in Cc.
- The user's own addresses (the account, its send-as aliases, their `+tag` forms and, at gmail.com, other dots) are left out, and nobody is named twice. A header that names only the user is passed over for the next one, so a contact form that sends as the user is answered at its Reply-To. A note to self is still addressed to the user.
- The output is now `GmailDraftReplyOutput` (new export): Gmail's `id` and, when Gmail returns it, `message` (`id`, `threadId`, `labelIds`), plus the draft's recipients in `to` and `cc`. It was Gmail's undecoded answer. An accepted write whose answer cannot be read, or names no draft, fails with a `ConnectorError` whose `underlying` is `{ outcome: 'unknown', retryable: false }`: check the drafts before trying again.
- No reply draft is written when the send-as aliases cannot be read, or the answer names none: the result is the lookup's failure. A missing alias would be taken for someone to answer. Nor is one written for a message From the user that Gmail did not send, to others, without a Reply-To that names someone else: whom to answer is not known. `replyAll: true` answers its list, unless a Reply-To is there that cannot be read.
- Address headers are read by their structure, for draft recipients too: an address, a comma or an escaped quote inside a name is not a recipient, and a group (`Team: a@x.org, b@x.org;`) counts as its members. A name that needs quotes gets them, an address header that names nobody is left out, and `from` must be one address.

What hosts do: a host with its own input schema for this action adds `replyAll` and passes it on, or its users can no longer answer everyone. Tell the model which of the two happens, and update tests that expect the other recipients in To. The tool's description, input and output schemas change, so hosts that key grants or caches on a tool's listing see one change.
