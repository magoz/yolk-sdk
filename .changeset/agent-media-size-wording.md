---
'@yolk-sdk/agent': patch
---

Recognize provider messages such as "Image size must be less than 5 MB" as a `context_overflow` with
the `media_limit` limit. On an HTTP 413, compaction could otherwise replace the rejected image with
text. A limit counted in tokens is never a media limit, even when the message mentions images.
