---
'@yolk-sdk/agent': patch
---

Recognize provider messages such as "Image size must be less than 5 MB" as a `context_overflow` with
the `media_limit` limit. On an HTTP 413, compaction could otherwise replace the rejected image with
text. A sentence that mentions tokens is never read as a media limit, even when it names images.
