# @yolk-sdk/mcp

MCP tools for Yolk agents, over Effect's own MCP client and server (`effect/ai`): what Yolk adds to
those two, and nothing they already do. Speaks `2026-07-28` and the versions before it.

The root export is intentionally empty. Import APIs from explicit subpaths.

## Install

```bash
pnpm add @yolk-sdk/mcp@canary @yolk-sdk/agent@canary effect@4.2.2
```

Running the experimental `@yolk-sdk/mcp/conformance` cases? Also add `@yolk-sdk/conformance@canary`
(usually as a dev dependency); the examples import `@yolk-sdk/conformance/*` subpaths directly.

Canary APIs are unstable. Keep all `@yolk-sdk/*` packages on the same version. Install the peer
`effect` `~4.2.0` (tested on 4.2.2) in host code. Effect marks its MCP client experimental, so a
minor of Effect can change what this package builds on. Published package metadata requires Node.js
22+.

## Subpaths

| Subpath                     | Purpose                                                         |
| --------------------------- | --------------------------------------------------------------- |
| `@yolk-sdk/mcp/client`      | Connect to remote servers, call their tools, get their events   |
| `@yolk-sdk/mcp/server`      | Yolk tools on Effect's MCP server, and an HTTP host per request |
| `@yolk-sdk/mcp/protocol`    | Tool and result adapters alone, for a client of your own        |
| `@yolk-sdk/mcp/conformance` | Experimental MCP conformance cases, target, seeds, and fixtures |

Everything else of MCP comes from `effect/ai`: resources, prompts, skills, stdio.

## Connect and list

`layerMcpHttp` (or `connectMcp`, the same as an Effect) gives Effect's `McpClient` over Streamable
HTTP, in the version the server speaks:

```ts
import { Effect, Layer } from 'effect'
import { McpClient } from 'effect/ai'
import { FetchHttpClient } from 'effect/http'
import { layerMcpHttp, mcpToolHints, resolveMcpTools } from '@yolk-sdk/mcp/client'

const docs = layerMcpHttp({
  name: 'my-app',
  version: '1.0.0',
  url: 'https://example.com/mcp',
  headers: { authorization: `Bearer ${token}` },
  timeout: '30 seconds'
}).pipe(Layer.provide(FetchHttpClient.layer))

const listing = Effect.gen(function* () {
  const client = yield* McpClient.McpClient
  const tools = yield* client.listTools()

  return yield* resolveMcpTools([{ serverName: 'docs', tools }])
}).pipe(Effect.provide(docs))
```

- It asks for `2026-07-28` (`server/discover`) and falls back to `initialize` by the rules of the
  official client. A server may then answer `2025-11-25`, `2025-06-18` or `2025-03-26`, or name a
  version of 2024, which is served as `2025-03-26`.
- A session of an older server is ended with `DELETE` when the layer's scope closes. The
  cancellation of a call that took too long and this `DELETE` take at most 2 s together, whatever
  the server does. An interrupted call is over at once, and the server told of it meanwhile. Only
  when the connection closes with it does closing wait for that message, 250 ms at most, as the HTTP
  client may close next and drop it. The session is then left to expire.
- An answer an older server breaks off, after numbering its events, is asked for again
  (`last-event-id`), every half second at most.
- When a server asks something while a tool runs (a `ping`), what it makes of the client's reply
  never changes the result of the call.
- The address must be `https:`. `allowHttpLocalhost: true` lets `http:` through to this computer.
- `timeout` bounds connecting and listing (default 60 s). `maxMessageBytes` bounds one message
  (default 16 MiB).
- `resolveMcpTools` answers `{ serverName, tool, def }` per tool: `tool` is what calls take, `def`
  what the agent gets. It fails when two tools end up with one name. `exposure` sets code mode's
  `callableBy`, `discovery` and `loading`: a value, or a function of the tool.
- `mcpToolHints(tool)` answers `readOnlyHint`, `destructiveHint`, `idempotentHint` and
  `openWorldHint` as the server sent them, `undefined` where it said nothing (or nothing valid).
  Effect's own `tool.annotations` has the protocol's defaults in those places. Hints are the
  server's claims: trust them as far as you trust the server.

A process that lives can keep one connection for many calls. A host that does not (a Worker, a
workflow step) provides the layer around each operation.

## Call a tool

```ts
import { callMcpTool } from '@yolk-sdk/mcp/client'

const search = Effect.gen(function* () {
  const client = yield* McpClient.McpClient

  return yield* callMcpTool(client, {
    server: 'docs',
    tool: resolved.tool,
    toolCallId: call.id,
    arguments: call.params,
    timeout: '30 seconds'
  })
}).pipe(Effect.provide(docs))
```

The outcome is `Complete`, with a Yolk `ToolResult`, or `InputRequired`, a paused call
([below](#calls-that-pause-for-a-person)). How long it may take is `timeout`, which every call names
(`'Infinity'` included). A tool that reports its own failure is a `Complete` result with `isError`.

A failure is Effect's `McpClientError`; its `reason` says which:

| Reason               | When                                                                              |
| -------------------- | --------------------------------------------------------------------------------- |
| `HttpError`          | A status that is no success; `code` when the body was a JSON-RPC error            |
| `ProtocolError`      | A JSON-RPC error, or an answer that is no JSON-RPC                                |
| `ValidationError`    | An answer that breaks the protocol, or `structuredContent` that breaks its schema |
| `TimeoutError`       | Over `timeout`                                                                    |
| `TransportError`     | The connection failed, or ended before the answer                                 |
| `LimitError`         | Over `maxMessageBytes`, or over the bound of streamed files                       |
| `ClosedError`        | The connection is closed, or the session has expired                              |
| `ConfigurationError` | An address that is refused, or two tools with one name                            |
| `UnsupportedError`   | An event asked for of a server that has none                                      |

A pause Yolk cannot use is an `McpInputRequiredError`. A capability the server asks for (`-32021`)
is an `McpClientCapabilityRequiredError`.

### What a result holds

A successful call's `structuredContent` is `{ value, files }`
([ADR 0013](https://github.com/magoz/yolk-sdk/blob/main/docs/adr/0013-typed-tool-results.md)), which
`ToolDef.outputSchema` declares:

- `value` is the server's `structuredContent`, checked against the listed `outputSchema`; else the
  text of its text blocks and embedded text resources, parsed once when it is one JSON object or
  array; else the text. `resource_link` blocks never enter it. An `outputSchema` that cannot be read
  is logged and the answer accepted: the tool has run.
- `files` are its blobs, images and audio, each a `FileRef` `{ fileId, name, mimeType, size }` (blob
  names come from the URI) or a `FileUnavailable` `{ unavailable, name, mimeType }`.

The model sees the server's content: blob resources as file labels (never base64), images and audio
as the server sent them, followed by their label once stored. Registrations of these tools set
`decodeOutput: mcpToolOutputDecoder` (`resolveTools` fails `output_validation_required` without it).

Files are stored while the call runs. Inside a `resolveTools` registration they go to the
resolution's `files` store. A call made anywhere else (a route that resumes a call, a direct one)
passes `fileCapture: makeToolFileCapture({ store })` (`@yolk-sdk/agent/tools`); without it every
file is `FileUnavailable` (`no file store`), and the blob cannot be fetched again later. See
[Move files between tools](https://github.com/magoz/yolk-sdk/blob/main/apps/docs/content/docs/integrations/files.mdx).

### Large files

Pass `files` (`McpResultFileSink`) to `callMcpTool` or `resumeMcpTool`, and an image's or audio's
`data`, an embedded resource's `blob` or `text`, or a text block's `text`, of more than
`minStreamedChars` bytes, is decoded into your storage as the answer arrives, never whole in memory
([ADR 0021](https://github.com/magoz/yolk-sdk/blob/main/docs/adr/0021-streamed-mcp-result-files.md)).
The rest of the answer is bounded by `maxInlineBytes`, over all the streams it comes in; an event
that was cut and is sent again counts once. It takes a client of `layerMcpHttp` or `connectMcp`;
with another client the answer is held whole.

## Calls that pause for a person

A server can pause a `tools/call` with an MCP `2026-07-28` `InputRequiredResult` (for example to
confirm a destructive tool with a form). A durable host cannot block on a person inside a tool step,
so Yolk returns the pause as data and resumes later, possibly in another process:

```ts
import { Effect, Layer } from 'effect'
import { McpClient } from 'effect/ai'
import { makeToolFileCapture } from '@yolk-sdk/agent/tools'
import {
  callMcpTool,
  layerMcpHttp,
  resumeMcpTool,
  type McpElicitationResponse,
  type McpElicitationResponses
} from '@yolk-sdk/mcp/client'

// Declared to the server: it may ask with a form.
const books = layerMcpHttp({
  name: 'my-app',
  version: '1.0.0',
  url,
  capabilities: { elicitation: { form: {} } }
}).pipe(Layer.provide(httpClientLayer))

const call = {
  server: 'books',
  toolCallId: 'call_1',
  arguments: params,
  timeout: '30 seconds',
  elicitation: { form: true },
  // A resume runs outside `resolveTools`: without a capture its files are lost.
  fileCapture: makeToolFileCapture({ store })
} as const

const step = Effect.gen(function* () {
  const client = yield* McpClient.McpClient
  const outcome = yield* callMcpTool(client, { ...call, tool })

  if (outcome._tag === 'Complete') return outcome.result

  // Integration fragment: persist outcome.inputRequired (a Schema class) and show its forms to a
  // person; resume later, possibly in another process, with their decisions, one per form keyed
  // by its `key`. This sketch declines every form (the safe default when nobody decides); never
  // auto-accept a confirmation.
  const decline: McpElicitationResponse = { action: 'decline' }
  const responses: McpElicitationResponses = Object.fromEntries(
    outcome.inputRequired.elicitations.map(form => [form.key, decline])
  )

  return yield* resumeMcpTool(client, {
    ...call,
    toolName: tool.name,
    inputRequired: outcome.inputRequired,
    responses
  })
}).pipe(Effect.provide(books))
```

- A host opts in twice, for two things: `capabilities` on the connection tells the server that forms
  can be shown, and `elicitation: { form: true }` on the call bounds the pause. An older server is
  told nothing: its elicitation is a request to answer while the call is open, which a durable host
  cannot do.
- `InputRequired` holds `McpInputRequired`: the decoded forms with `key`, `message` and
  `requestedSchema`, the opaque `requestState`, the binding `mcpToolName` and `argumentsDigest`, and
  the listed tool (`name`, `inputSchema`, `outputSchema`).
- The bound is 256 KiB of JSON by default (`elicitation.maxInputRequiredBytes`, a positive integer)
  plus 16 requests, applied separately to what the server sent and to the listed tool. The tool is
  checked before the call, so a pause is never lost to its bound: a tool that does not fit fails
  `too_large` with nothing sent.
- The resume sends the same call again, checked against the pause's binding, with the exact
  `requestState` and the decisions (`accept` with `content`, `decline`, `cancel`). It lists nothing:
  it calls with the pause's tool and checks the result against its `outputSchema`. A server that
  changed the tool's `x-mcp-header` declarations since then answers an error; list and call anew.
- Decisions are checked before anything is sent (type (integer vs number), `required`, `const`,
  `enum`, titled `oneOf`, `minLength`/`maxLength`, `format` (email, uri, date, date-time),
  `minimum`/`maximum`, `items.enum`, titled `items.anyOf`, `minItems`/`maxItems`); the server
  validates them again. It may pause again.
- Formats are syntax checks, all linear: `date`/`date-time` per RFC 3339 on the proleptic Gregorian
  calendar (years 0000-9999; second `60` only at `23:59:60` UTC after the offset); `uri` an absolute
  RFC 3986 URI (no WHATWG normalisation); `email` a dot-atom local part, `@`, and a hostname of at
  least two labels.
- An answer that is no valid pause is a `ValidationError`. A valid one Yolk cannot use is an
  `McpInputRequiredError`: `malformed` (a form that requires a field it does not have, a pause whose
  tool is none), `too_large`, `unsupported_request` (URL mode, sampling, roots, or input without the
  opt-in), `invalid_responses`, `mismatched_resume` (another tool or other arguments) and
  `unsupported_era` (the server speaks `2026-07-28` no more).
- In an agent session, a registration stores the pause and returns `makeInputRequiredToolResult`
  (`@yolk-sdk/agent/protocol`); a person answers through `makeInputReviewTool`
  (`@yolk-sdk/agent/tools`), whose host checks each answer with `toMcpInputResponses` and resumes
  the pause once with `resumeMcpTool`. See
  [Finish calls that ask for input](https://github.com/magoz/yolk-sdk/blob/main/apps/docs/content/docs/integrations/mcp-tools.mdx#finish-calls-that-ask-for-input).

## Wait for a server's events

A server with MCP Events
([SEP-3415](https://github.com/modelcontextprotocol/ext-events/blob/main/specification/beta/events/events.mdx),
beta) can tell a host what happens, instead of being asked again and again. Yolk has the webhook
part, which needs no open connection: the host subscribes with an address and a secret, and the
server POSTs to it. `events/stream` and `events/poll` are not here. What is here is
[proposed to Effect](https://github.com/Effect-TS/effect/issues/12784), and goes when Effect has it.

```ts
import { Effect } from 'effect'
import { makeMcpWebhookSecret, McpEventClient } from '@yolk-sdk/mcp/client'

const subscribe = Effect.gen(function* () {
  const client = yield* McpEventClient
  const events = yield* client.listEvents()
  const event = events.find(({ name }) => name === 'feedback.waiting')

  if (event === undefined || !event.delivery.includes('webhook')) return

  const secret = yield* makeMcpWebhookSecret
  const url = `https://app.example.com/hooks/${subscriptionKey}`

  // First: the server asks this address whether it wants deliveries before it answers.
  yield* storeSecret(subscriptionKey, secret)

  const granted = yield* client.subscribeEvent({
    event,
    arguments: { board: 'studio-sign' },
    url,
    secret,
    ttl: '1 day'
  })

  // Its `id`, `refreshBefore` and `cursor`.
  yield* storeSubscription(subscriptionKey, granted)
}).pipe(Effect.provide(docs))
```

The route of that address checks each request with `verifyMcpWebhook`, without a connection:

```ts
import { Data, Effect, Stream } from 'effect'
import { verifyMcpWebhook } from '@yolk-sdk/mcp/client'

class BodyError extends Data.TaggedError('BodyError')<{ readonly status: 400 | 413 }> {}

// Anyone can send to this address, so a body is bounded before it is checked. 256 KiB is the
// protocol's advice to servers.
const boundedBody = (request: Request) =>
  Stream.fromReadableStream({
    evaluate: () => request.body ?? new Blob().stream(),
    onError: () => new BodyError({ status: 400 })
  }).pipe(
    Stream.limitBytes(256 * 1024, () => Stream.fail(new BodyError({ status: 413 }))),
    Stream.mkUint8Array
  )

const receive = (request: Request) =>
  Effect.gen(function* () {
    const delivery = yield* verifyMcpWebhook({
      headers: Object.fromEntries(request.headers),
      body: yield* boundedBody(request),
      secrets: [secret] // of the subscription this address is for
    })

    if (delivery._tag === 'Verification') return Response.json({ challenge: delivery.challenge })

    // Not known yet, as the subscription is being made: the server tries again.
    if (delivery.subscriptionId !== subscription?.id) return new Response(null, { status: 503 })

    // Once per `delivery.messageId`, and before the answer.
    yield* storeDelivery(delivery)

    return new Response(null, { status: 204 })
  }).pipe(
    Effect.catchTag('McpWebhookError', ({ reason }) =>
      Effect.succeed(new Response(null, { status: reason === 'invalid_body' ? 410 : 401 }))
    ),
    Effect.catchTag('BodyError', ({ status }) => Effect.succeed(new Response(null, { status })))
    // What fails in your storage is left to be a 5xx: the server sends the delivery again.
  )
```

- `layerMcpHttp` provides `McpEventClient` beside `McpClient`; the client of `connectMcp` is both. A
  server without events lists none and is never asked for them.
- A subscription ends at `refreshBefore` unless `subscribeEvent` is called again with the same
  event, arguments and address. Send the last `cursor` you have with it: every grant and every
  delivery may carry one, and while nothing happens only a grant's moves on. Without it the server
  begins from now, and what happened in between is lost unseen. `refreshBefore: null` has no end,
  which only `ttl: Infinity` asks for.
- `truncated: true` in a grant is a `Gap`: events were lost.
- Subscribing is bounded by the connection's `timeout` unless the call names one. After a timeout
  the server may have subscribed all the same: subscribe again, which makes no second one.
- A server whose schema changed refuses the old headers (`code` `-32020`). Nothing is listed or sent
  again on its own: list the events, and make the same request again with the new one.
- A delivery is an `Event`, a `Gap` (events were lost: look for yourself), `Terminated` (the server
  ended it) or the `Verification`. They can come out of order. One sent again has the same
  `messageId`; the same event replayed from a cursor has a new one, and the same `eventId`. An
  `eventId` is that of one subscription only: on another it is another delivery.
- The signature does not cover `subscriptionId`. Give each subscription an address and a secret of
  its own, and compare the id with the one you stored.
- An event's `data` is as trustworthy as a tool's result: it is no instruction and approves nothing.
- Storage, renewing in time and dropping repeats are the host's.

## Local servers over stdio

Yolk adds nothing to them. Use Effect's `McpClient.layerStdio` with the platform's process spawner,
then `callMcpTool` as above. `layerStdio` takes the one version the server speaks (`protocol`), and
`mcpToolHints` knows only what `layerMcpHttp` or `connectMcp` listed: over stdio it answers
`undefined` for every hint. Give the child process its environment explicitly, and only run commands
you trust.

## Serve Yolk tools over MCP

The server is Effect's: `McpServer` from `effect/ai` serves tools, skills, resources, prompts, stdio
and HTTP. This package adds Yolk tools to it, and a host for one request at a time.

```ts
import { Layer } from 'effect'
import { McpServer } from 'effect/ai'
import { handleMcpHttpRequest, mcpServerTools } from '@yolk-sdk/mcp/server'

const respond = (request: Request) =>
  handleMcpHttpRequest(
    {
      name: 'my-server',
      version: '1.0.0',
      registrations: Layer.mergeAll(
        mcpServerTools({ tools }),
        McpServer.skill({ uri: 'skill://refunds/SKILL.md', files }).pipe(Layer.orDie)
      )
    },
    request
  )
```

`handleMcpHttpRequest` is an Effect of a web `Response`, for hosts such as a Cloudflare Worker,
where nothing may outlive a request and the tools depend on who asks:

- It answers `2026-07-28` and 2025-era clients, and keeps no session for either. Effect's own
  `McpServer.layerHttpRequestScoped` serves `2026-07-28` only; this host stands in until it serves
  the others too.
- No tool outlives the Effect, so its requirements may come from a scoped request layer. An SSE
  answer is read to its end first. A call that the client cancels (by closing its request) or the
  host interrupts is interrupted, and its finalizers awaited.
- A body over `maxRequestBodySize` (default 4 MiB) is answered `413`. A value that is no positive
  whole number answers `500` and names itself.
- A browser is let in from the request's own hostname, or from `allowedOriginHostnames`.
- Discovery says `listChanged: false`: a client lists again when it needs a fresh catalog.
- Authentication is the host's. Do it first, and pass the tools of whoever asked.

`mcpServerTools` works on any Effect `McpServer`. When one server answers many callers, pass an
Effect of the tools: it runs on every list and call, and may read what an `HttpRouter` middleware
provides.

```ts
import { McpProtocol, McpServer } from 'effect/ai'
import { mcpServerTools } from '@yolk-sdk/mcp/server'

const routes = McpServer.layerHttpRequestScoped({
  name: 'my-server',
  version: '1.0.0',
  path: '/mcp',
  protocols: [McpProtocol.v2026_07_28],
  registrations: mcpServerTools(CallerTools)
})
```

For stdio, pass the same layer to `McpServer.runStdio` or `McpServer.layerStdio`.

A tool's arguments are checked against its input schema before the tool runs and before anyone is
asked; a call that does not fit answers an error result. A tool may carry `annotations` (`title`,
`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`). A tool that dies answers an
error result without the cause. The log names the tool alone, as a cause can hold what the tool was
working with; the cause goes to Effect's `ErrorReporter`, so provide one to see it.
`ToolDef.outputSchema` is not listed: official clients would then refuse a result without matching
`structuredContent`, after the tool has run, and a call that asks first.

A parameter marked `x-mcp-header` is compared with its `Mcp-Param-*` header on `2026-07-28`
requests, as the official server does: a header that is missing or says something else is answered
`400` (`-32020`), and nothing runs. A mark without a valid header name, or on a parameter without
one primitive `type`, is ignored.

### Ask the user before a tool runs

An approval tool (`McpServerApprovalTool`) runs only after the user accepts the call through MCP
form elicitation over multi round-trip requests (`2026-07-28`). Give the tool set `approvals`:

```ts
import { Effect } from 'effect'
import { ToolDef, ToolResult } from '@yolk-sdk/agent/protocol'
import { mcpServerTools, type McpServerTool } from '@yolk-sdk/mcp/server'

declare const signingKey: string // at least 32 bytes, the same on every instance
declare const tokenId: string // the authenticated principal of this request

const send: McpServerTool = {
  def: ToolDef.make({
    name: 'send',
    description: 'Send a message',
    parameters: { type: 'object' }
  }),
  annotations: { destructiveHint: false },
  approval: { message: call => Effect.succeed(`Send ${JSON.stringify(call.params)}?`) },
  execute: (call, approved) =>
    // Run the call at most once per `approved.approvalId`.
    Effect.succeed(ToolResult.make({ toolCallId: call.id, content: 'sent' }))
}

const registrations = mcpServerTools({
  tools: [send],
  approvals: { serverName: 'my-server', key: signingKey, principal: tokenId }
})
```

- The first call answers an `input_required` result: one form elicitation under `approvalInputKey`
  (`'approval'`, one required choice, `approvalForm`: approve or deny) with the policy's `message`,
  and a signed `requestState` (HMAC-SHA256, `ttlSeconds` default 600) bound to `serverName`,
  `principal` and `tools/call`. Its payload names the tool, the digest of the arguments
  (`mcpArgumentsDigest`), the digest of the prompt (message and form) and a fresh `elicitationId`,
  which `execute` receives as `approvalId`.
- Only a retry that answers `accept` with a state that verifies for the same principal, tool,
  arguments and prompt runs the tool, with `{ approvalId }`. The prompt is built again on that
  retry: if the message changed since the user saw it, the call answers `changedPromptMessage` and
  nothing runs. So build the message deterministically from the call and current data (no clocks or
  random ids), or every accept is refused. A deny choice, a decline or a cancel answers an error
  result. The form is never empty: some clients accept an empty form without showing it, so an
  accept without the choice is no approval and asks again. A state that fails verification, belongs
  to another call, or arrives without a decision asks again with a new state.
- `principal` is the caller of this request, so the tool set is made per request.
- The server keeps no state, so an accepted retry replays until the state expires: key once-only
  execution on `approvalId`.
- A direct tool refuses a call that answers an approval prompt (a `requestState` or an answer under
  `approvalInputKey`, `staleApprovalMessage`): when the host's policy turned an approval tool into a
  direct one between the prompt and the answer, neither a decline nor a replayed accept becomes a
  plain call.
- A request that does not declare form elicitation gets an error result and nothing runs. Approval
  tools are not listed on 2025-era requests (such a client cannot bring the answer back to its call)
  or without `approvals`; called anyway, they answer why nothing ran. Unusable `approvals` (a key
  under 32 bytes, an empty `principal`, a `ttlSeconds` that is not a positive integer) leave them
  listed but answering an error result that names the problem.
- A prompt larger than `mcpServerMaxPromptBytes` (64 KiB of message plus form JSON) answers
  `oversizedPromptMessage`: it is refused, never cut.

### Ask the user a form

An elicited tool asks a form before it runs: yes/no (`mcpFormBoolean`), one choice (`mcpFormChoice`)
or several choices (`mcpFormMultiSelect`), every field required. An approval tool is the same tool
with one required approve/deny choice. A form without fields is never asked (it lists a problem): a
client may accept an empty form without showing it. `execute` gets the answer decoded with the
form's schema; an answer that does not fit (a value not offered, a duplicate, an empty or too long
selection, a missing field) asks again and runs nothing. The types accept only fields and forms from
these builders and elicited tools from `makeMcpServerElicitedTool`, so every answer is decoded
before `execute`.

```ts
import { Effect } from 'effect'
import { ToolDef, ToolResult } from '@yolk-sdk/agent/protocol'
import {
  makeMcpServerElicitedTool,
  mcpFormBoolean,
  mcpFormMultiSelect,
  mcpServerForm
} from '@yolk-sdk/mcp/server'

const apply = makeMcpServerElicitedTool({
  def: ToolDef.make({ name: 'apply', description: 'Apply a plan', parameters: { type: 'object' } }),
  elicit: () =>
    Effect.succeed({
      message: 'Apply which steps?',
      form: mcpServerForm({
        steps: mcpFormMultiSelect({
          title: 'Steps',
          options: [
            { value: 's1', title: 'Post "Ship it"' },
            { value: 's2', title: 'Delete the draft' }
          ],
          default: ['s1', 's2']
        }),
        notify: mcpFormBoolean({ title: 'Notify the channel', default: false })
      })
    }),
  execute: (call, answered) =>
    // `answered.answer` is `{ steps: ReadonlyArray<'s1' | 's2'>, notify: boolean }`; run at
    // most once per `answered.elicitationId`.
    Effect.succeed(
      ToolResult.make({ toolCallId: call.id, content: answered.answer.steps.join(',') })
    )
})
```

- `elicit` runs on every round, a decline's and a cancel's included, so build the prompt
  deterministically from the call and current data (no clocks or random ids): when it changed
  between the question and the answer (a plan item edited meanwhile), the accept answers
  `changedPromptMessage` and nothing runs.
- A multi-select needs at least one value; `maxItems` (an integer from 1 to the number of options)
  caps it.
- A form that cannot be shown faithfully (repeated option values, a default that is not an option or
  not itself a fitting answer, a `maxItems` out of range, a field named `__proto__`) lists why in
  `form.problems`; the tool then answers an error result naming them and asks nothing. Options often
  come from data, so check `problems` when building forms from it.
- A `default` only preselects in the client: a missing field is never filled from it.
- Everything else (signing, binding, era and capability rules, once-only on `elicitationId`) is as
  for approval tools above.

### Forward a remote tool's forms

A forwarding tool (`McpServerForwardingTool`: `forward: true`, optional `approval`) proxies a remote
MCP tool and passes the remote server's form elicitation on to this server's client. `execute` runs
one round (`McpForwardRound`) and answers the remote `McpToolCallOutcome`:

```ts
import { Effect } from 'effect'
import { McpClient } from 'effect/ai'
import { callMcpTool, layerMcpHttp, resumeMcpTool } from '@yolk-sdk/mcp/client'
import { McpForwardRound, McpServerError, type McpServerTool } from '@yolk-sdk/mcp/server'

// `remoteTool` is the tool as the remote server lists it.
const proxyDelete: McpServerTool = {
  def,
  forward: true,
  execute: (call, round) => {
    const remote = {
      server: 'remote',
      toolCallId: call.id,
      arguments: call.params,
      timeout: '30 seconds'
    } as const

    const books = (asks: boolean) =>
      layerMcpHttp({
        ...remoteConnection,
        capabilities: asks ? { elicitation: { form: {} } } : {}
      })

    return McpForwardRound.$match(round, {
      Initial: ({ clientElicitation }) =>
        Effect.gen(function* () {
          return yield* callMcpTool(yield* McpClient.McpClient, {
            ...remote,
            tool: remoteTool,
            elicitation: clientElicitation ? { form: true } : undefined
          })
        }).pipe(Effect.provide(books(clientElicitation))),
      // Resume at most once per `roundId`.
      Resume: ({ inputRequired, responses }) =>
        Effect.gen(function* () {
          return yield* resumeMcpTool(yield* McpClient.McpClient, {
            ...remote,
            toolName: remoteTool.name,
            inputRequired,
            responses,
            elicitation: { form: true }
          })
        }).pipe(Effect.provide(books(true)))
    }).pipe(
      Effect.provide(httpClientLayer),
      Effect.mapError(error => new McpServerError({ message: error.message, cause: 'tool_error' }))
    )
  }
}
```

- `Initial({ clientElicitation, approvalId })`: call the remote tool. `clientElicitation` is true
  only on a `2026-07-28` request that declares form elicitation, with `approvals` configured; opt
  the remote call into elicitation only then, so a remote server that needs input refuses to run
  instead of pausing a call nobody can answer.
- A remote pause is answered as this server's `input_required` result (the remote forms under their
  keys) with a `requestState` signed by the approvals key under its own binding (server name,
  principal, method, forward purpose; signed, not encrypted), holding the tool, the arguments
  digest, the pause's `roundId` and expiry (`ttlSeconds` after it was forwarded), the approval id
  and the remote pause, bounded by `mcpForwardMaxStateBytes` (64 KiB of JSON).
- `Resume({ roundId, inputRequired, responses, approvalId })`: only a round whose verified state
  matches the call and answers every forwarded form (checked against the forms) resumes; other
  rounds are asked again in the same round (same `roundId` and expiry). A state that does not verify
  answers `forwardStaleMessage` without calling the remote tool (with `approval`, the approval is
  asked again). The server keeps no state: key once-only resumption on `roundId`.
- A host may answer a duplicate key (a retried accept on `approvalId`, a retried `Resume` on
  `roundId`) with the outcome it stored: a remote pause's `roundId` is derived from the approval or
  round it came from and the pause itself, so a replayed pause is forwarded again under the same
  `roundId` and still resumes once. A replay is accepted only while its origin (the approval or
  round state) is still valid, and the replayed pause then gets a fresh expiry. A first round
  without `approval` has no key; its pause gets a random `roundId`.
- With `approval`, the tool is offered like an approval tool and runs its approval round first;
  every forward round carries its `approvalId`. Without it, the tool is listed everywhere, and
  2025-era requests run only `Initial` with `clientElicitation: false`.
- A pause that cannot be forwarded answers an error result: `forwardUnsupportedMessage`,
  `forwardEmptyPauseMessage` (no form), `forwardOversizedMessage`, or `forwardMalformedMessage`.
- `McpServerCallOutcome` (a `ToolResult` or Effect's `McpSchema.InputRequired`) is what one round of
  an asking or forwarding tool answers.

## Coming from the official SDK

Until `0.1.0-canary.199` this package was built on `@modelcontextprotocol/*` and re-exported it. Now
it is built on `effect/ai`. An app that wants the official SDK installs it itself.

### Client

| Before                                                                                                                 | Now                                                                                              |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `listRemoteMcpServerTools(config, options)`                                                                            | `client.listTools()`, then `resolveMcpTools([{ serverName, tools }])`, inside `layerMcpHttp`     |
| `listMcpTools(configs)`                                                                                                | `resolveMcpTools` with one entry per server                                                      |
| `callRemoteMcpServerTool({ config, mcpToolName, params, … })`                                                          | `callMcpTool(client, { server, tool, arguments, toolCallId, … })`, whose outcome may be a pause  |
| `callRemoteMcpServerToolResumable(…)`                                                                                  | the same `callMcpTool`                                                                           |
| `resumeRemoteMcpServerToolCall({ mcpToolName, params, … })`                                                            | `resumeMcpTool(client, { toolName, arguments, … })`                                              |
| `McpRemoteServerConfig` (`url`, `headers`; `enabled`)                                                                  | options of `layerMcpHttp`; `enabled` is your own filter                                          |
| `options.clientInfo`, default `yolk`                                                                                   | `name` and `version` of `layerMcpHttp`, required                                                 |
| `options.timeoutMs`, default 30 s for each request                                                                     | `timeout` of `layerMcpHttp` for connecting and listing (60 s), `timeout` of a call, **required** |
| `options.securityPolicy.allowDevHttpLocalhost`                                                                         | `allowHttpLocalhost`                                                                             |
| `options.elicitation`                                                                                                  | `capabilities: { elicitation: { form: {} } }` on the connection, `elicitation` on the call       |
| `options.exposure`                                                                                                     | `exposure` in `resolveMcpTools` or `mcpToolToToolDef`                                            |
| `options.sdk`, `options.configureClient`                                                                               | gone; use Effect's `McpClient` directly                                                          |
| `resolved.mcpToolName`, `.title`, `.outputSchema`                                                                      | `resolved.tool.name`, `.title`, `.outputSchema`                                                  |
| `resolved.annotations?.readOnlyHint`                                                                                   | `mcpToolHints(resolved.tool).readOnlyHint`; `tool.annotations` has defaults filled in            |
| `mcpToolToToolDef({ tool: McpTool })`                                                                                  | takes Effect's `McpSchema.Tool`                                                                  |
| `McpError` `cause: 'protocol'`                                                                                         | `McpClientError` `ProtocolError`; `HttpError` with a `code` when it came with another status     |
| `McpError` `'transport'`                                                                                               | `HttpError` (it has the `status` now) or `TransportError`                                        |
| `McpError` `'timeout'`                                                                                                 | `TimeoutError`                                                                                   |
| `McpError` `'validation'`, or a result that breaks its schema                                                          | `ValidationError`                                                                                |
| `McpError` `'too_large'`                                                                                               | `LimitError`                                                                                     |
| `McpError` `'security'`, duplicate names                                                                               | `ConfigurationError`                                                                             |
| `McpInputRequiredError` `malformed`, for an answer that is no pause                                                    | `ValidationError`                                                                                |
| `error.server`                                                                                                         | not on `McpClientError`; you know which client you called                                        |
| local servers: `listLocalMcpServerTools`, `./client/node`, …                                                           | Effect's `McpClient.layerStdio`                                                                  |
| `JsonRpc*`, `Initialize*`, `ToolsCallParams`, `ToolsListResult`, `McpTool`, `make*`, `decode*`, `encodeJsonRpcMessage` | gone; `McpSchema` in `effect/ai`                                                                 |
| `./core`, and the SDK exported from `./client`                                                                         | gone; `McpSchema` in `effect/ai`, or your own dependency on the SDK                              |

What behaves differently:

- A call names its `timeout`. It was 30 s when nothing was said.
- One message is bounded (16 MiB, `maxMessageBytes`). There was no bound.
- A call takes the listed `tool` and lists nothing itself. Before, each call listed first.
- An `outputSchema` that cannot be read used to fail the call before it was sent. Now the call is
  made, the answer accepted, and a warning logged.
- A batch, or an answer whose id is `"1"` for `1`, is refused.
- After `HeaderMismatch` (`-32020`) nothing is listed and called again on its own.
- The client opens no standing `GET` to an older server.
- A refusal of our version (`-32022`) is asked about once more only if it names the version it
  refuses (`requested`), as the protocol has it.
- Clocks, tracers and loggers of the caller reach the whole exchange. A test under `TestClock` that
  relied on real timeouts needs `it.live`.

### Server

| Before                                                   | Now                                                                           |
| -------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `makeMcpToolServer({ name, version, tools, approvals })` | `mcpServerTools({ tools, approvals })` as `registrations`                     |
| `server.handleHttpRequest(request)`                      | `handleMcpHttpRequest({ name, version, registrations }, request)`             |
| `approvals: { key, principal, ttlSeconds }`              | also `serverName`                                                             |
| `runStdioMcpServer`, `./server/node`                     | Effect's `McpServer.runStdio` or `McpServer.layerStdio` with `mcpServerTools` |
| `handleLine`, `handleJson`, `declaresFormElicitation`    | gone                                                                          |
| `McpServerCallOutcome` with the SDK's pause              | with Effect's `McpSchema.InputRequired`                                       |
| `McpServerError` `cause: 'parse'`, `'protocol'`          | gone                                                                          |
| `McpServer`, `createMcpHandler` from `./server`          | `McpServer` from `effect/ai`, or your own dependency on the SDK               |

What stays different for older clients:

- A request that names `MCP-Protocol-Version: 2024-10-07` is answered `400`. Effect's server begins
  at `2024-11-05`.
- On `2025-03-26` and `2024-11-05` the root of a listed `inputSchema` keeps `type`, `properties`,
  `required` and `$defs`. Other keywords there (`additionalProperties`, `oneOf`, `description`, …)
  are not listed. The arguments are checked against the whole schema all the same.

## Conformance cases (experimental)

`@yolk-sdk/mcp/conformance` holds nine `read` conformance cases for `@yolk-sdk/conformance/runner`,
plus two opt-in cases. `mcpServerPingCase` (fixtures: `mcpConformanceServerPingFixtures`) checks
legacy server pings. `mcpElicitationDeclarationCase` (fixtures: `mcpConformanceElicitationFixtures`)
is for hosts that declare form elicitation; it only lists, so it never triggers a confirmation. They
check the wire claims the remote client relies on: era negotiation, the modern stateless headers,
the legacy session, response encoding, the tool listing, a read call, a tool error, an unknown tool,
and a rejected credential. Every case runs the real client (`layerMcpHttp`, `callMcpTool`) through
an observing `HttpClient`. The observer never sends a request of its own (it may refuse to forward
one, see below). It never keeps `authorization` or any other credential-named header, never keeps
the URL query, and never keeps a raw `mcp-session-id` value (only evidence: an equality class such
as `session#1`). It keeps request and response bodies exactly as received; they may reflect anything
a server echoes, credentials and session ids included, so they are sensitive: in memory only, never
logged or persisted. Persisted or printed output is the live runner's job.

A case that calls a tool (`mcp.modern.stateless`, `mcp.errors.unknown-tool`, `mcp.tools.call-read`,
`mcp.tools.call-tool-error`) is protected by the observer's fail-closed call gate. The `tools/call`
is forwarded only when every exchange of the call operation is fully understood, that operation's
own listing (made right before the call) is complete, and that listing proves the call safe: the
absent tool is not listed, or the read tool is marked `readOnlyHint: true`. Anything else, including
any uncertainty (a 202 answer to a request, a message delivered on a GET, an unparseable body, two
responses for one id, an unknown shape), refuses to forward. A refusal before any forwarded call
fails the precondition with zero forwarded calls; a refused client retry after a forwarded call is
reported as a retry. Earlier preflight listings stay as friendly early failures. Answers are read as
the client reads them: JSON with `JSON.parse` semantics, and event streams with Effect's own parser,
as far as they arrived by the time the client had its response.

Mismatch messages carry only structural facts (methods, statuses, counts, positions, codes), never
body text or the target URL. A client failure a case re-raises is reported as the client words it
(it can quote a server body) and is sanitized by the runner. A host provides an `HttpClient`, an
`McpConformanceTarget` (server URL, headers, era, protocol version, timeout), and
`McpConformanceConfig` seeds. The cases name no product: provider targets and seeds live with the
provider. `selectMcpConformanceCases` leaves out the cases of the other era. The synthetic fixtures
replay on `https://mcp.example.test/modern/mcp` and `https://mcp.example.test/legacy/mcp`. See the
conformance API reference for every claim.

```ts
import { Effect, Layer } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { runConformance } from '@yolk-sdk/conformance/runner'
import {
  McpConformanceConfig,
  McpConformanceTarget,
  mcpConformanceCases,
  selectMcpConformanceCases
} from '@yolk-sdk/mcp/conformance'

const target = {
  name: 'docs',
  url: 'https://example.com/mcp',
  headers: {},
  era: 'modern',
  protocolVersion: '2026-07-28',
  timeoutMs: 30_000
} as const

const { applicable } = selectMcpConformanceCases(mcpConformanceCases, target.era)

const report = await Effect.runPromise(
  runConformance(applicable, {
    target: { kind: 'live', account: 'practice' },
    layer: () =>
      Layer.mergeAll(
        FetchHttpClient.layer,
        Layer.succeed(McpConformanceTarget, target),
        Layer.succeed(McpConformanceConfig, {})
      )
  })
)
```

No case is observed live yet. Only code under `src/conformance/` may import `@yolk-sdk/conformance`.

## Host responsibilities

- Own persisted server config, credentials, authorization policy, and enabled capabilities.
- Partition private MCP caches by authorization context.
- Validate HTTP `Origin` and `Host` at deployment boundaries.
- Run local servers from trusted Node hosts only, and control child commands and environments
  explicitly.
- Treat tool annotations, server identity, icons, and request state as untrusted input.
- Decide about redirects in the `HttpClient` you provide. This package neither follows nor refuses
  them; `fetch` follows them on its own. A `307` or `308` to another origin then carries the
  arguments of the call along, and custom credential headers such as `x-api-key` with them, to an
  address the server chose (Node leaves out `authorization` and `cookie`). To refuse redirects,
  provide `FetchHttpClient.RequestInit` with `redirect: 'manual'`; one is then an `HttpError` with
  its status:

  ```ts
  import { Layer } from 'effect'
  import { FetchHttpClient } from 'effect/http'

  const httpWithoutRedirects = FetchHttpClient.layer.pipe(
    Layer.provide(Layer.succeed(FetchHttpClient.RequestInit, { redirect: 'manual' }))
  )
  ```

Remote MCP requires HTTPS by default; localhost HTTP is an explicit development policy.

## Boundaries

- MCP is external protocol infrastructure, not agent-loop or provider policy.
- What Effect's MCP client or server does is used from `effect/ai`, never wrapped or re-exported.
- App auth, credential storage, persisted server config, and product catalogs remain host-owned.
