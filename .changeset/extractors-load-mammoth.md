---
'@yolk-sdk/extractors': minor
---

`FileExtractorOptions.loadMammoth` loads mammoth in the calling thread for DOCX, as `loadSheetJs` does for SheetJS: only with `isolation: 'none'` (any other isolation is a defect when the layer is built), defaulting to a lazy `import('mammoth')`. A host can pass mammoth's browser build, which reads the archive from `arrayBuffer` only. `MammothLoader` and `MammothModule` are exported from `@yolk-sdk/extractors/node`.
