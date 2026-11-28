---
'@yolk-sdk/connectors': minor
---

Keep host-only downloads out of the host's memory (#439). All of it is additive: existing ports, helpers, signatures and errors are unchanged.

- **Pre-authorized links:** `getDropboxTemporaryLink` (`/2/files/get_temporary_link`, 4 hours) and `getOneDriveDownloadUrl` (Graph's `@microsoft.graph.downloadUrl`, about 1 hour) answer the provider's link as a `Redacted` `url`, with `expiresAt`, `source` and `requested`. Another component can then fetch the file without the host downloading it.
- **Drive text export:** `exportGoogleDriveText` exports Google Docs as Markdown, Sheets as CSV and Slides as plain text, decoded as UTF-8.
- **Streaming port:** `ConnectorBinaryHttpClientApi` gains an optional, scoped `stream` method answering `ConnectorBinaryHttpStreamResponse.Stream` for HTTP 200 (body as `Stream<Uint8Array>`, `maxBytes` enforced while streaming) or the bounded `Bytes` for any other status.
- **Streamed helpers:** `streamDropboxFile`, `streamOneDriveItem`, `streamGoogleDriveFile`, `streamGoogleDriveExport` and `streamTodoistAttachment` answer their buffered twin's metadata plus `body` and `contentLength` (`ConnectorFileStream`). The body fails with `response_too_large` past `maxBytes` and with `partial_content` when it does not end at the provider's size. A host without `stream` gets the body from `request` as one chunk.
- **Conformance bridge:** `connectorBinaryHttpClientFromEffectHttpClientLayer` implements `stream`.
