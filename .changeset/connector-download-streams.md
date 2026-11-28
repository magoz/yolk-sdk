---
'@yolk-sdk/connectors': minor
---

Keep host-only downloads out of the host's memory (#439). All of it is additive: existing ports, helpers, signatures and errors are unchanged.

- **Pre-authorized links:** `getDropboxTemporaryLink` (`/2/files/get_temporary_link`, 4 hours) and `getOneDriveDownloadUrl` (Graph's `@microsoft.graph.downloadUrl`, about 1 hour, treated as an upper bound) answer the provider's link as a `Redacted` `url`, with `source` and `requested`. Another component can then fetch the file without the host downloading it. Their `expiresAt` is conservative: the documented lifetime minus `connectorLinkExpiryMarginMs` (5 minutes).
- **Drive text export:** `exportGoogleDriveText` exports Google Docs as Markdown, Sheets as CSV and Slides as plain text, decoded as UTF-8.
- **Streaming port:** `ConnectorBinaryHttpClientApi` gains an optional, scoped `stream` method. It answers `ConnectorBinaryHttpStreamResponse.Stream` for HTTP 200 (body as `Stream<Uint8Array>`, `maxBytes` enforced while streaming, `contentLength` the decoded length, omitted for an encoded body) or the bounded `Bytes` for any other status.
- **Streamed helpers:** `streamDropboxFile`, `streamOneDriveItem`, `streamGoogleDriveFile`, `streamGoogleDriveExport` and `streamTodoistAttachment` answer their buffered twin's metadata plus `body` and `contentLength` (`ConnectorFileStream`).
  - The body fails with `response_too_large` past `maxBytes`, and with `partial_content` when it does not end at the provider's byte size (Dropbox, Drive blobs) or the declared length.
  - Each redirect hop and each answer that fails before the body closes its connection at once.
  - A host without `stream` gets the body from `request` as one chunk.
- **Revisions:** Drive download and export results gain optional `version` and `headRevisionId` fields in `source`, beside Dropbox `rev` and OneDrive `eTag`/`cTag`, for host reuse caches. They are read leniently: a missing or odd value is omitted and never fails a download, so the existing helpers behave as before.
- **Conformance bridge:** `connectorBinaryHttpClientFromEffectHttpClientLayer` implements `stream`. Both of its methods now read non-200 bodies only up to `maxErrorBodyBytes`.
