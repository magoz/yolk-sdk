---
'@yolk-sdk/agent': patch
'@yolk-sdk/codemode': patch
'@yolk-sdk/conformance': patch
'@yolk-sdk/connectors': patch
'@yolk-sdk/emulators': patch
'@yolk-sdk/extractors': patch
'@yolk-sdk/files': patch
'@yolk-sdk/harness': patch
'@yolk-sdk/knowledge': patch
'@yolk-sdk/mcp': patch
'@yolk-sdk/pool': patch
'@yolk-sdk/sandbox': patch
'@yolk-sdk/vercel-workflows': patch
---

Upgrade the coordinated Effect runtime and platform dependencies to Effect 4.1.6 (patch releases of Effect 4.1). Every package now depends on exactly `effect@4.1.6` (was 4.1.5), so hosts must move `effect` and the coordinated `@effect/*` runtime packages to 4.1.6 together with Yolk to keep one Effect copy. Yolk APIs are unchanged.
