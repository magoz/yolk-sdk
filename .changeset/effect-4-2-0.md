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

Upgrade the coordinated Effect runtime and platform dependencies to Effect 4.2.0 (from 4.1.7). `effect` is now a peer dependency of every package (`^4.2.0`) instead of an exact dependency, so the host installs it and a later Effect 4.x patch or minor no longer gives the host a second copy; hosts move `effect` and the coordinated `@effect/*` runtime packages to 4.2.0 or later together with Yolk, and adopt Effect 4.2's own breaking changes where their code uses the affected APIs (`ChildProcessSpawner.makeHandle` needs `exitStatus`, `Cookies.cookies` is an array, `HttpClient.withRateLimiter` error type, `FileSystem.glob`, `Yaml.parse`, `RpcServer.layerProtocolStdio()`, `Pool.Stats.acquiring`, `Toolkit.HandlerContext.modelOutput`, `SystemErrorTag` `DirectoryNotEmpty`). `@yolk-sdk/mcp` takes `@effect/platform-node` as an optional peer (`^4.2.0`): hosts that import `@yolk-sdk/mcp/client/node` install it. `@effect/platform-node` 4.2.0 needs `ws` ^8.23.1; dedupe `ws` if a Workflow build reports duplicate step ids. Yolk APIs are unchanged.
