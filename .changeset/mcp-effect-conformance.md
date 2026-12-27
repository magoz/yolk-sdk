---
'@yolk-sdk/mcp': minor
'@yolk-sdk/emulators': minor
'@yolk-sdk/connectors': patch
---

Breaking for `@yolk-sdk/mcp/conformance`, `@yolk-sdk/connectors/{afloat,figma}/conformance` and `@yolk-sdk/emulators/mcp`: the MCP conformance cases run Effect's client, and their fixtures record its wire. Case ids and the number of fixtures are the same; `mcp.legacy.session` no longer claims anything of a standing `GET`. What the recorded requests say differently: JSON-RPC ids are numbers counted from 1 on each connection (`mcpConformanceDiscoverRequestId` is `1`, it was `'server-discover-probe-1'`; `initialize` is `1`, a listing `2`, a call `3`), a legacy `tools/list` carries `params: {}`, the `DELETE` that ends a session carries `accept`, the era probe declares form elicitation too when the host does, and no standing `GET` is opened. A case's client failure is an `McpClientError`.

The observer's exchanges lose `responseFeeds` and gain `responseOpen`: the client stops reading an event stream at its response, and `responseBody` then holds what arrived. The call gate counts that, and refuses a stream with a line that means nothing in SSE. `eventsource-parser` is no longer a dependency.

`@yolk-sdk/emulators/mcp` answers these requests. The two `GET` rows are gone (nineteen rows), as no fixture records one, and the closing `DELETE` must carry the recorded `accept`.
