---
'@yolk-sdk/connectors': minor
---

Schedule Fastmail emails. Drafts and `fastmail.send_verified_message` accept an optional
`scheduledSendAt`, an exact time with an offset. Fastmail holds the email in Scheduled and sends it
at that time. Omit it to send immediately, as before. `fastmail_schedule_refused` means nothing was
sent; after `fastmail_schedule_unconfirmed`, look in Scheduled and Sent and do not resend.

`fastmail.cancel_scheduled_send` stops a scheduled email and moves it back to Drafts.

`fastmail.send_verified_message` now also refuses a draft dated in the future when
`scheduledSendAt` is omitted, and any draft with a repeated or unreadable `Date` header. The typed outputs of the send actions include `sendAt` and
`undoStatus`.
