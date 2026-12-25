---
'@yolk-sdk/agent': minor
'@yolk-sdk/codemode': minor
'@yolk-sdk/conformance': minor
'@yolk-sdk/connectors': minor
'@yolk-sdk/emulators': minor
'@yolk-sdk/extractors': minor
'@yolk-sdk/files': minor
'@yolk-sdk/harness': minor
'@yolk-sdk/knowledge': minor
'@yolk-sdk/mcp': minor
'@yolk-sdk/pool': minor
'@yolk-sdk/sandbox': minor
'@yolk-sdk/vercel-workflows': minor
---

Optional fields that accept `undefined` now say so in their type (`field?: T | undefined`). The packages compile with `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess`, as most hosts do, so a type that breaks under them fails here first.

- A host that compiles with `exactOptionalPropertyTypes` can pass `undefined` for these fields. Where it copies such a field into its own type, that type needs `| undefined` too, or the field left out.
- `@yolk-sdk/sandbox`: options that are not set are left out of the Vercel SDK's `Sandbox.create` call. They were passed as `undefined`.
