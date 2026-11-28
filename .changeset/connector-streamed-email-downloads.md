---
'@yolk-sdk/connectors': minor
---

Stream the remaining file downloads, so a host never holds one whole:

- **`streamGmailAttachment`** (`google`): Gmail answers base64url inside JSON; the response streams through `ConnectorBinaryHttpClient.stream` and `data` is decoded as it arrives (an internal top-level JSON scanner and a streaming base64url decoder), so neither the JSON, nor its base64, nor the file is ever whole. The response may be the base64 of `maxBytes` plus `maxMetadataBytes`; the body fails with `response_too_large` past `maxBytes` decoded and with `invalid_metadata` on JSON or base64 that is not Gmail's or a length other than Gmail's `size`. No `contentLength` (known only at the end).
- **`streamOutlookAttachment`** (`microsoft`): `downloadOutlookAttachment`'s metadata checks and slots, then the raw `/$value` bytes streamed. Exports `OutlookAttachmentSource` and `OutlookAttachmentStream`.
- **`streamNotionFile`**, **`streamTelegramFile`** (bound to `file_size` when `getFile` reports one), **`streamFortnoxInvoicePreview`** (PDF magic checked as it streams) and **`streamFortnoxArchiveFile`**: each its buffered twin's checks and requests, the body streamed.

Every one answers what its buffered twin answers over a host with and without `stream` (`test/download-streams.test.ts`).
