---
'@yolk-sdk/agent': patch
---

Recognize provider messages such as "Image size must be less than 5 MB" as a `context_overflow` with
the `media_limit` limit. On an HTTP 413, compaction could otherwise replace the rejected image with
text. A sentence about a token limit or the context window that also names images is a
`context_overflow` without `media_limit`, so compaction can run.
