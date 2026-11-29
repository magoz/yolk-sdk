---
'@yolk-sdk/agent': minor
'@yolk-sdk/files': minor
'@yolk-sdk/connectors': minor
---

Outgoing bytes stream. `FileStoreApi.stream` (optional, `@yolk-sdk/agent/tools`) answers a stored file as a scoped stream of known size (`FileStoreStream`), and `FileUploadTransportApi.putStream` (optional, `@yolk-sdk/files`) sends one: `file_upload` streams when both are there (no `maxTransferBytes` bound; a read that breaks fails as cut short, apart from the transport's unknown outcome). `createDropboxFile`, `updateDropboxFile`, `createOneDriveFile` and `updateOneDriveFile` take `body: { size, stream }` (`ConnectorUploadBody<E>`, `ConnectorUploadContent<E>`) instead of `bytes`, sent through the write port's new optional `requestStream` (`ConnectorBinaryWriteStreamRequest<E>`: `content-length: size`, never chunked) in the same one request, held to exactly `size` (`partial_content`), a failing body failing the write with its own error; hosts without `requestStream` get the body collected and sent through `request`.
