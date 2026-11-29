---
'@yolk-sdk/mcp': patch
---

`McpResultFileSink.minStreamedTextChars`: a streamed text's own threshold (a text block's `text`, a resource's `text`), so a host can keep bounded texts such as JSON answers inline, their value parsed as before, while images, audio and blobs stream from `minStreamedChars`. Defaults to `minStreamedChars` (unchanged behaviour). The scan holds a candidate string in a buffer it grows up to that threshold. A streamed text's ASCII escapes join its raw run instead of flushing the UTF-8 decoder each time (a 60 MiB escaped text scans about five times faster).
