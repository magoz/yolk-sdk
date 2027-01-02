---
'@yolk-sdk/mcp': minor
---

Get a remote MCP server's events by webhook (MCP Events, SEP-3415, beta). The connection of `connectMcp` and `layerMcpHttp` has `listEvents`, `subscribeEvent` and `unsubscribeEvent` (`McpEventClient`), with the routing headers the protocol asks for. `makeMcpWebhookSecret` makes a subscription's secret, and `verifyMcpWebhook` checks a request over its raw body and answers what it delivers: an event, a gap, the end of the subscription, or the server's question whether the address wants deliveries. Storing, renewing and dropping repeats are the host's. This stands in until Effect's `McpClient` has events (Effect-TS/effect#12784).
