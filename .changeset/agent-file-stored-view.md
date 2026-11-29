---
'@yolk-sdk/agent': minor
---

`FileStored` takes `view?: boolean`: a file the host already wrote to the store can be shown to the model without its bytes. Once capture verified it (`store.head`), the tool result carries its media part (image, audio or document, by MIME type) with a `Ref` source naming the `fileId`, followed by its `File` part, as a viewed `FileBytes` carries its inline media part. The host's attachment resolver turns that `Ref` into what the provider reads when it builds the request (a signed URL, as for its stored attachments). A stored file capture could not verify (`not found`, `size mismatch`) has no media part. Hosts that have no resolver for file ids keep viewing `FileBytes`. `toolLedgerResult` keeps media parts without inline bytes (such as that `Ref`) as parts through every reduction, as it keeps `File` parts: only inline bytes become placeholders, so a replay of a stored copy over the bound still shows the file.
