---
'@yolk-sdk/connectors': minor
---

Outgoing email streams. `streamBase64MimeLines`, `base64MimeLinesLength`, `streamedMime` and `StreamedMimePiece` build a message of streamed parts (base64 in 76-character CRLF lines, a chunk at a time) whose size is known before its first byte. Host-only `sendGmailMimeStreamed` (`gmail.send_message`'s twin for a host-streamed MIME) and `composeGmailDraftStreamed`, `updateGmailDraftStreamed`, `replyGmailDraftStreamed` (the draft actions' twins with `GmailDraftStreamedAttachment`s, writing the held draft's bytes) send one multipart media upload through `ConnectorBinaryWriteHttpClient` (`requestStream`), the same checks and outcomes as the actions, a failing body failing with its own error. `addOutlookAttachment` takes `body: { size, stream }` for `bytes`: upload-session ranges are read from the stream a range at a time (a small file is collected, at most 3 MiB), a failing body cancelling the session.
