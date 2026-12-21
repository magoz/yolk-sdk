---
'@yolk-sdk/harness': patch
---

`attemptModelTurn` no longer compacts a turn whose image or other media the provider rejected
(`provider.limit` is `media_limit`). A text checkpoint would silently drop the media, so the error is
returned instead.
