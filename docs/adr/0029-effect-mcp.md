# MCP on Effect

Status: accepted.

Changes the MCP server part of [ADR 0014](0014-input-required-tool-calls.md): the rules of approvals
and forwarded forms stay, the server under them is another.

## Context

`@yolk-sdk/mcp` was built on the official TypeScript SDK. Effect 4.2 has an MCP server and client of
its own, with skills, visibility per request, spans and typed layers. Keeping both meant two schema
libraries in every bundle, promises and abort signals between Effect programs, and Yolk code for
things Effect already does.

## Decision

Apps use `effect/ai` directly. Yolk keeps only what Effect does not have, adds it to Effect's
services as layers, and deletes it when Effect gains it. Where the two differ in behaviour, the
better one wins, not the older one.

## Server

`makeMcpToolServer` is two pieces:

- `mcpServerTools`, a layer over `McpServer.toolSource`: Yolk tool definitions and results, tools
  that ask first (approval, form), and tools that forward a remote server's forms.
- `handleMcpHttpRequest`, a host for one web request.

What Yolk still does, and why:

| Kept                               | What Effect does                                                                    |
| ---------------------------------- | ----------------------------------------------------------------------------------- |
| Rounds that ask a person           | Carries `InputRequired` and hands the returned state to the tool, unverified        |
| A signed, expiring `requestState`  | Nothing; ours is now on its `Mac` and `Clock`                                       |
| Forms with a decoder               | `McpServer.elicit`, for open sessions only                                          |
| 2025-era clients without a session | Serves them only in a session held in memory; `layerHttpRequestScoped` refuses them |
| Arguments against the JSON Schema  | Skips the check for a tool source, by its documentation                             |
| `413` over the body bound          | Answers `200` with a parse error                                                    |
| `listChanged: false` in both eras  | Only on `2026-07-28`                                                                |

**A session per request.** A 2025-era request opens a session in a server built for that request,
uses it, and drops both. The client never sees its id. That uses only Effect's public surface and
its own code for each dated version. Rewriting old requests into `2026-07-28` ones would have made
us the owner of those differences. This host is meant to go.

**The validator** is `@cfworker/json-schema`, an interpreter, because workerd allows no
`new Function`. Effect's own JSON Schema import would add nothing to the bundle, but it refuses
schemas that remote tools do list: `if`, `not`, `contains`, typed extra properties beside named
ones, and references such as `#/properties/to`. A tool with such a schema would be called unchecked
or not at all. The interpreter costs 23 kB minified and about 0.01 ms for a tool's schema. For now
it comes from inside `@modelcontextprotocol/server`, whose last use this is.

**Behaviour that changed**, because the new one is right:

- A tool that dies answers an error result without the cause. The old one sent the message.
- `subscriptions/listen` is refused. It used to be acknowledged and ended at once.
- `initialize` needs its parameters, and invalid `tools/call` parameters are `-32602`.
- 2025-era answers are JSON unless a tool reports progress, and the version is negotiated.
- Listed annotations carry all four hints, with the protocol's defaults.

**Not taken over.** A tool's `outputSchema` stays unlisted: official clients would refuse a result
without matching `structuredContent`, and any call that asks first.

## Client

## Consequences

- Effect marks `effect/ai` unstable. Its version stays pinned to the minor, and an upgrade reruns
  `packages/mcp/test/server/interop.test.ts`, which holds both real clients against the server.
- A Worker with this server alone is 689 kB minified, against 1009 kB before.
- Gaps to report upstream: the `413`; the 2025-03-26 and 2024-11-05 adapters drop root schema
  keywords such as `additionalProperties`; refused `subscriptions/listen` answers `200`, other
  unknown methods `404`; error bodies carry a `_tag`; a sourced tool's span has no name and its
  `x-mcp-header` parameters are not checked.
- Hosts change their code once. The changeset lists every name.
