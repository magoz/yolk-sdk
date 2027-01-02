# MCP on Effect

Status: accepted.

Changes the MCP part of [ADR 0014](0014-input-required-tool-calls.md): the rules of pauses,
approvals and forwarded forms stay, the client and server under them are others. The same goes for
the checks of results in [ADR 0013](0013-typed-tool-results.md) and the streamed files of
[ADR 0021](0021-streamed-mcp-result-files.md), whose function names are now `callMcpTool` and
`resumeMcpTool`.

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

| Kept                                                    | What Effect does                                                                    |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Rounds that ask a person                                | Carries `InputRequired` and hands the returned state to the tool, unverified        |
| A signed, expiring `requestState`                       | Nothing; ours is now on its `Mac` and `Clock`                                       |
| Forms with a decoder                                    | `McpServer.elicit`, for open sessions only                                          |
| 2025-era clients without a session                      | Serves them only in a session held in memory; `layerHttpRequestScoped` refuses them |
| Arguments against the JSON Schema                       | Skips the check for a tool source, by its documentation                             |
| `Mcp-Param-*` headers against the arguments             | Skips that for a tool source too                                                    |
| Any `Accept`, a stale session id, `405` for odd methods | Answers `406`, `404`, and fails without a route                                     |
| `413` over the body bound                               | Answers `200` with a parse error                                                    |
| `listChanged: false` in both eras                       | Only on `2026-07-28`                                                                |

**A session per request.** A 2025-era request opens a session in a server built for that request,
uses it, and drops both. The client never sees its id. That uses only Effect's public surface and
its own code for each dated version. Rewriting old requests into `2026-07-28` ones would have made
us the owner of those differences. This host is meant to go.

**The validator** is `@cfworker/json-schema`, an interpreter, because workerd allows no
`new Function`. Effect's own JSON Schema import would add nothing to the bundle, but it refuses
schemas that remote tools do list: `if`, `not`, `contains`, typed extra properties beside named
ones, and references such as `#/properties/to`. A tool with such a schema would be called unchecked
or not at all. The interpreter costs 23 kB minified and about 0.01 ms for a tool's schema. It is a
direct dependency, and the client checks results with it too.

**Behaviour that changed**, because the new one is right:

- A tool that dies answers an error result without the cause. The old one sent the message.
- `subscriptions/listen` is refused. It used to be acknowledged and ended at once.
- `initialize` needs its parameters, and invalid `tools/call` parameters are `-32602`.
- 2025-era answers are JSON unless a tool reports progress, and the version is negotiated.
- Listed annotations carry all four hints, with the protocol's defaults.

**Not taken over.** A tool's `outputSchema` stays unlisted: official clients would refuse a result
without matching `structuredContent`, and any call that asks first.

## Client

The remote functions that listed and called on a connection of their own are three pieces over
Effect's `McpClient`:

- `connectMcp` / `layerMcpHttp`, a connection in the version the server speaks.
- `callMcpTool` and `resumeMcpTool`, which take that client (or any of Effect's) and answer in
  Yolk's terms: a `ToolResult`, or a paused call to store and go on with.
- `resolveMcpTools`, listed tools as definitions for the agent.

**Ours for good**, because it is about Yolk and not about MCP: results as `{ value, files }`, files
streamed into the host's storage, a pause as data that another process can resume (its binding to
the call, its bounds, the check of the person's decisions), tool names, exposure to code mode.

**Standing in until Effect has it:**

| Ours                                                                                                                             | What Effect does                                | What it takes upstream                                             |
| -------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------ |
| The version is found out                                                                                                         | Takes one from the caller and refuses any other | `protocol` as a list, and the rules of fallback                    |
| Servers that name a version of 2024                                                                                              | Has no such protocol for a client               | The versions among those it takes                                  |
| Hints as sent (`mcpToolHints`)                                                                                                   | Fills in the protocol's defaults                | Optional hints                                                     |
| Results against the listed output schema                                                                                         | Checks only a schema the caller passes          | A validator option in `callTool`                                   |
| Streams that break off are resumed                                                                                               | Ignores event ids and fails                     | A `GET` with `last-event-id`, 2025 era only                        |
| Events of other types are skipped                                                                                                | Reads each as a message and fails               | One condition                                                      |
| A discovery without cache hints counts                                                                                           | Refuses it                                      | Two defaults                                                       |
| A server's request answered at best effort                                                                                       | Fails the call with the status the answer got   | Ignoring a failed answer                                           |
| Cancellation and `DELETE` within 2 s; on interruption 250 ms for the first alone                                                 | Waits 5 s for each, always                      | Sending the first without waiting, a look at the exit of the scope |
| Results without `content`, unpadded base64, `resource_link` from older servers, malformed `properties` or `required` of one tool | Refuses the answer, or the whole listing        | Lenient decoding                                                   |
| Webhooks of a server's events (2027-01-02): list, subscribe, unsubscribe, the check of a delivery                                | Has no events in its client                     | Methods of `McpClient` and a module (Effect-TS/effect#12784)       |

When Effect gains one, ours goes.

**No answer of a tool that has run is lost.** A call that fails after its tool has run is one a host
repeats, so what Effect refuses is read here first, as the official client reads it. The worst of
these was a refused answer to the server's own request: a server that pings in the middle of a call
and refuses the answer with a 401 made the host renew its token and run the tool again.

**The rules of the era are the official client's.** Which refusals mean "an older server" and which
mean "no" is nowhere written down as clearly as in its behaviour. So it stays in the tests as the
referee: both clients meet the same fake server, and the test compares what they did.

**One call, one outcome.** There were two functions, one of which could not represent a pause. Now a
call always answers `Complete` or `InputRequired`. A host that declares no forms gets a pause only
from a server that asks to be called again later, and has to say what it does then.

**A call takes the listed tool** and lists nothing itself. Listing before every call was a round
trip to learn what the host already had.

**Errors are Effect's.** `McpError` folded eleven reasons into ten causes and lost the HTTP status.
Yolk keeps two errors of its own, for a pause it cannot use and for a capability the server asks
for.

**Behaviour that changed**, because the new one is right:

- An output schema that cannot be read is logged and the answer accepted. It used to fail the call
  before it was sent. The tool is not at fault, and a check after the call that fails for the
  schema's sake asks for a second run.
- A batch, and an answer whose id is `"1"` for `1`, are refused.
- `HeaderMismatch` is an error. The official client lists and calls again on its own; a second call
  is the host's to make.
- One message is bounded at 16 MiB unless the host says otherwise.

**Given up**: local servers over stdio (Effect has them, nobody here used ours), the official
client's response cache, `configureClient`, and the debug log of a session that could not be ended.

## Consequences

- Effect marks `effect/ai` unstable and its MCP client experimental. Its version stays pinned to the
  minor, and an upgrade reruns `packages/mcp/test/server/interop.test.ts`, which holds both real
  clients against the server, and `packages/mcp/test/client/connect.test.ts`, which holds ours
  against the official one.
- The official SDK is a devDependency. No code that ships imports it.
- The conformance fixtures record the wire of Effect's client: ids from 1 on each connection, no
  standing `GET`, `params: {}` on a legacy listing, capabilities on the era probe too, `accept` on
  `DELETE`.
- Bundled for a Worker (minified, gzip in brackets), the client and the server together are 950 kB
  (307 kB), against 1131 kB (339 kB) before. The client alone is 789 kB against 898 kB, the server
  alone 688 kB against 1009 kB.

- Hosts change their code once. The package README has a table of every name, old and new.
