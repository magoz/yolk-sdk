---
'@yolk-sdk/connectors': minor
---

Stream Gmail and Outlook attachments and Notion, Telegram and Fortnox files, so a host never holds one whole:

- **`streamGmailAttachment`** (`google`): Gmail answers base64url inside JSON; the response streams through `ConnectorBinaryHttpClient.stream` and `data` is decoded as it arrives (an internal top-level JSON scanner and a streaming base64url decoder), so neither the JSON, nor its base64, nor the file is ever whole. It sends `downloadGmailAttachment`'s URL and headers with a larger bound, the base64 of `maxBytes` plus `maxMetadataBytes` (every byte but `data`'s base64 counts against `maxMetadataBytes`). The body fails with `response_too_large` past either limit or on a `size` over `maxBytes`, and with `invalid_metadata` on JSON or base64 that is not Gmail's or a length other than Gmail's `size`; a `size` before `data` is checked before any byte and binds the decoding at once. No `contentLength` (known only at the end).
- **`streamOutlookAttachment`** (`microsoft`): `downloadOutlookAttachment`'s metadata checks and slots, then the raw `/$value` bytes streamed. Exports `OutlookAttachmentSource` and `OutlookAttachmentStream`.
- **`streamNotionFile`** (`notion`), **`streamTelegramFile`** (`telegram`; bound to `file_size` when `getFile` reports one), and on `fortnox` **`streamFortnoxInvoicePreview`** and **`streamFortnoxOfferPreview`** (PDF magic checked as they stream), **`streamFortnoxArchiveFile`** and **`streamFortnoxInboxFile`** (exports `FortnoxInboxFileStream`): each its buffered twin's checks and requests, the body streamed.

Apart from Gmail's bound and checks above, each answers what its buffered twin answers over a host with and without `stream` (`test/download-streams.test.ts`, which now fails on an exported `stream*` helper without a twin case). `downloadEmailAttachment`, `downloadTeamsMeetingTranscript` and `getR2Object` stay buffered.
