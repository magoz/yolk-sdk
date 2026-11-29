---
'@yolk-sdk/connectors': minor
---

Stream IMAP/POP3 attachments: `EmailClientApi.streamAttachmentBytes` (optional, host-only) answers an attachment's decoded bytes as a scoped stream, and **`streamEmailAttachment`** (`email`) checks the request as `downloadEmailAttachment` does, refuses a host answer naming another message or attachment before reading its body (`invalid_metadata`), and counts the body again against `maxBytes` (`response_too_large`) and a declared `contentLength` (`partial_content`). `checkedBody` is shared with the other streamed downloads.
