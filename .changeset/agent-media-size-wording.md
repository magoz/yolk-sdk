---
'@yolk-sdk/agent': patch
---

Recognize provider messages such as "Image size must be less than 5 MB" as a `media_limit`. On an
HTTP 413, compaction could otherwise replace the rejected image with text.
