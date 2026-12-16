---
'@yolk-sdk/connectors': patch
---

Gmail now finds message bodies and attachments inside multipart containers marked inline or
given a `Content-ID`. Previously, the container itself could appear as an empty attachment.
