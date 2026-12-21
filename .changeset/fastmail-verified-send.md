---
'@yolk-sdk/connectors': minor
---

Fastmail drafts accept `fromName`, the sender's display name. `fastmailFindSendingIdentity` finds the
one identity that matches an address.

`fastmail.send_verified_message` re-reads a saved draft and submits it only if the sender,
recipients, subject, body, reply headers, files, folders and identity match what was reviewed. A
repeated or hidden address, subject or reply header does not match.
`fastmailVerifyDraft` runs the same check without sending, for previews. `fastmail_draft_mismatch`,
`fastmail_draft_unverified` and `fastmail_send_unavailable` mean nothing was sent.
`fastmail.send_message` is unchanged. `fastmailAccountCanSend` checks one account for writable mail
and submission.

New drafts mark their files with an `attachment` disposition.

`fastmailJmapOutputs` types the documented fields of the native actions, including common triage
headers. `downloadFastmailAttachment` and `streamFastmailAttachment` read a file only if the message
lists it, and only at its listed size. `ConnectorError` gains an optional `code`, which Fastmail sets
for transport, credential, endpoint and response failures.

Breaking (0.x): each address book in `fastmail.set_address_books` accepts only `name`,
`description`, `sortOrder` and `isSubscribed`, so it can no longer share an address book. To change
sharing, call `fastmailJmapRequest` from the host.
