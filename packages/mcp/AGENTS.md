# MCP Package

`@yolk-sdk/mcp` is the top-level package for Model Context Protocol client/server APIs.

## Subpaths

| Subpath                     | Source                   | Role                                                      |
| --------------------------- | ------------------------ | --------------------------------------------------------- |
| `@yolk-sdk/mcp/client`      | `src/client`             | What Effect's `McpClient` lacks: see the client README    |
| `@yolk-sdk/mcp/conformance` | `src/conformance`        | Experimental MCP conformance cases, target, and fixtures  |
| `@yolk-sdk/mcp/protocol`    | `src/client/protocol.ts` | Tool and result adapters alone                            |
| `@yolk-sdk/mcp/server`      | `src/server`             | Yolk tools on Effect's `McpServer`, per-request HTTP host |

## Boundaries

- MCP is external protocol infrastructure, not agent-core.
- App auth, persisted config, credential storage, policy, and product catalogs stay outside this
  package.
- What `effect/ai` does is used from there, never wrapped or re-exported. When Effect gains one of
  the things below, delete ours (`docs/adr/0029-effect-mcp.md` says what stands in for what).
- The official SDK is a devDependency: only tests may import it, as the independent party that says
  how a server or a client is to be treated (`test/official-client.ts`, `test/server/clients.ts`,
  the server in `test/client/elicitation.test.ts`).
- Client/server may use `@yolk-sdk/agent/protocol` for generic tool/content adapters; agent
  loop/providers remain MCP-agnostic.
- Package architecture constraints live in `patterns/PACKAGE_ARCHITECTURE.md`.

## Client rules

- `connectMcp` (`src/client/connect.ts`) is Effect's `McpClient.make` over `McpClient.http`, with
  the version found out. Its rules for the era are the official client's; every one is a row of the
  referee table in `test/client/connect.test.ts`, which runs both clients against one server. Add a
  row before changing a rule. `initialize` names no `mcp-protocol-version` (none is agreed), later
  requests name the one answered.
- Every server of the `initialize` era is served with Effect's `2025-11-25` adapter: its schemas
  take what the earlier ones hold, and `resource_link`, which older servers send all the same.
  Effect refuses an answer in another version than it asked for, so `initialize` is shown to it as
  that one; the wire and `client.protocolVersion` keep the server's (`2025-03-26` for one of 2024).
- `unawaited` (`src/client/unawaited.ts`) holds the messages whose answer changes nothing. A
  client's answer to a request of the server counts as taken whatever becomes of it: Effect would
  fail the call with that status, and a host that reads the 401 as the call's own runs the tool
  twice. The cancellation is let go of, detached, as the call's scope closes next and would abort
  it. A closing connection waits for it, 250 ms at most: the host's HTTP client may close next and
  drop a request that has only begun (`test/client/unawaited.test.ts`, over the Node clients). It
  and the `DELETE` share 2 s; an interrupted connection sends no `DELETE`.
- `readable` (`src/client/readable.ts`) is the one place that changes a raw answer before Effect
  decodes it: what Effect refuses and the official client takes. An answer refused there is lost
  although the tool has run. A result that is no finished call (a pause, a task) stays as it is.
  Compare with the official client in `test/client/readable.test.ts`.
- `readEventStreams` (`src/client/event-streams.ts`) stands before Effect's reader in both eras: it
  drops events of another type than `message` and, in the `initialize` era, asks for the rest of a
  stream that broke off (`last-event-id`), never sooner than half a second later. It passes whole
  events only, so the bound of a message (`maxMessageBytes`) has to be kept there: the reader behind
  it never sees an event that does not end. A failure of the scan of streamed files is ours, not a
  connection that broke: it ends the reading.
- `withBody` hands a rewritten body the services of whoever asked (clock, tracer, logger) and reads
  no faster than it is read. A status without a body (204) keeps none.
- `callMcpTool` / `resumeMcpTool` (`src/client/call.ts`) take the client as a value, so they work
  over any transport of Effect. The files of a call reach the connection through the fiber
  (`CallResultFiles`): one place to pass them, and none to pass them to the wrong half.
- A result is held to the listed `outputSchema` (`src/json-schema.ts`, `@cfworker/json-schema`: an
  interpreter, because workerd allows no code generation; it writes on the schema it reads, so it
  gets a copy). A schema that cannot be read is logged and the answer accepted: the tool has run,
  and calling that a failure asks for it a second time.
- Remote failures stay Effect's `McpClientError`. Yolk's own errors are only for what Effect has no
  word for: `McpInputRequiredError` (a pause we cannot use) and `McpClientCapabilityRequiredError`.
- Events (`src/client/events.ts`, `src/client/webhook.ts`) stand in for Effect-TS/effect#12784 and
  keep its names and behaviour (`listEvents`, `subscribeEvent`, `unsubscribeEvent`), so a host
  changes only imports when ours goes: change one with the other. The requests go over the
  connection's own transport, which sets no `Mcp-Name` or `Mcp-Param-*` for methods it does not
  know: those reach the HTTP client through the fiber (`EventHeaders`), and only on event requests,
  as the same fiber may answer the server in between. A failed subscription never repeats the
  secret, which a server may send back (`withoutSecret`). Only a server that declares the extension
  on `2026-07-28` is asked. One entry that is no event hides itself, never the rest.
  `verifyMcpWebhook` reads nothing of a body before its signature is checked, and its error carries
  nothing of the request. Tests sign with Node's HMAC, never with the code they check.
- `mcpToolHints` reads what `keepSentHints` put in the listed tool's `_meta`, where a server's own
  word under that name is dropped. Effect refuses a whole listing for one malformed hint, so such a
  hint is taken out first.
- Remote MCP requires `https:`; `allowHttpLocalhost` lets this computer through. A refused address
  is refused before anything is sent to it.
- Decode wire JSON in two steps: JSON string → unknown (`Schema.fromJsonString(Schema.Unknown)`) →
  protocol schema.

## Server rules

- The server is Effect's (`effect/ai` `McpServer`, `docs/adr/0029-effect-mcp.md`). `src/server`
  holds only what that lacks: never wrap or re-export its skills, resources, prompts, stdio or
  shared HTTP layers. When Effect gains one of the things below, delete ours.
- `mcpServerTools` (`src/server/layer.ts`) is one `McpServer.toolSource` over a set of Yolk tools: a
  value for a server built per request, an Effect (run on every list and call) for a shared one.
  `McpRequestContext` is what it knows of the request, and its headers for the check below. It lists
  no `outputSchema`: official clients then require matching `structuredContent` on every result and
  refuse a pause.
- Arguments are checked against the listed input schema (`src/server/arguments.ts`) before the host
  is asked anything, on every round and for every kind of tool. Effect checks none for a tool
  source. The validator is the client's (`src/json-schema.ts`). Tests:
  `test/server/arguments.test.ts`.
- `Mcp-Param-*` headers are compared with the arguments (`src/server/parameter-headers.ts`) before
  anything else of a `2026-07-28` call over HTTP. A source cannot fail with `400` and `-32020`, so
  the response is replaced as it leaves (`HttpEffect.appendPreResponseHandler`). Every row of
  `test/server/parameter-headers.test.ts` is put to the official server too.
- `handleMcpHttpRequest` (`src/server/http.ts`) builds a server for one web request and closes it.
  It exists because Effect serves 2025-era versions only inside a session it holds in memory: a
  legacy request opens one in its own server, uses it, and its id never leaves. Everything it adds
  to `McpServer.layerHttp` is a gap in Effect: `413` over `maxRequestBodySize` (Effect: `200` with a
  parse error), `500` naming an unusable bound, `listChanged: false` at a legacy `initialize`
  (nothing is ever sent, and a client that believes otherwise may reconnect and relist), origins
  allowed by hostname, any `Accept` (Effect: `406` unless both types are named), no notice of an
  `mcp-session-id` a client brings along (`404`), and `405` for every method but `POST` (no route).
- No tool outlives `handleMcpHttpRequest`'s Effect, whose caller may close a request layer when it
  returns: an SSE answer (a tool that reports progress) is read to its end first, and a cancelled
  call (an aborted `request.signal`, or the host's interruption) is interrupted and its finalizers
  awaited. Tests: `test/server/server.test.ts`, `test/server/interop.test.ts`.
- A tool that dies answers an error result without the cause. The log names the tool alone, as the
  cause can hold secrets; the cause goes to `ErrorReporter`.
- Server approvals and elicited tools (`src/server/approval.ts`, forms in `src/server/form.ts`):
  `McpServerTool` is `McpServerDirectTool | McpServerApprovalTool | McpServerElicitedTool`
  (discriminated by `approval` / `prompt`; "asking" tools are the last two). An approval tool is an
  elicited tool asking `approvalForm`, one required approve/deny choice (`approvalPrompt` over
  `elicitedPrompt`; a deny answers `declinedApprovalMessage`). A form without fields is a problem
  and is never asked: a client may accept an empty form unseen (OpenCode does); an elicited tool is
  built only by `makeMcpServerElicitedTool` (branded `mcpElicitedToolBrand`, not exported from the
  entry), whose `prompt` returns a type-erased `McpServerPrompt` (`run` decodes the answer with the
  form's Effect Schema, untrusted, then executes). Forms have only boolean, single-choice and
  multi-select (at least one value) fields, all required and built only by `form.ts`
  (`mcpFormFieldBrand`, forms `mcpServerFormBrand`); every form lists `required`. A form built from
  bad data (repeated option values, defaults the field would not accept, `maxItems` out of range, a
  `__proto__` key) carries `problems`, and `elicitedPrompt` fails with them before anything is
  signed. An asking tool answers its first call with Effect's `InputRequired` (one form elicitation
  under `approvalInputKey`) and a `requestState` minted by `makeStateCodec` (`src/server/state.ts`:
  HMAC on Effect's `Mac`, expiry on its `Clock`; bound to `approvals.serverName`,
  `approvals.principal` and the method; payload: tool, `mcpArgumentsDigest` of the arguments,
  `formDigest` of the prompt's message and form, a fresh `elicitationId`). The prompt is rebuilt
  every round (so hosts must build it deterministically, decline and cancel rounds included): an
  accept whose `formDigest` no longer matches answers `changedPromptMessage`, and a prompt over
  `mcpServerMaxPromptBytes` answers `oversizedPromptMessage` (never cut). A state that fails
  verification, belongs to another tool or arguments, comes without a decision, or accepts an answer
  that does not fit the form asks again instead of answering an error; only a fitting `accept` runs
  `execute` (approval tools get `{ approvalId }`, the `elicitationId`). Once-only is the host's (key
  it on that id). A direct tool refuses a call that carries a `requestState` or an
  `approvalInputKey` answer (`answersApproval`, `staleApprovalMessage`): the host's policy changed
  since the prompt, and a decline or replayed accept must not run as a plain call. Requests that do
  not declare form elicitation get a tool error result (not Effect's `-32021`: the agent reads why
  nothing ran) before anything is signed. Asking tools are listed only on `2026-07-28` requests with
  `approvals`: an earlier client cannot bring its answer back to the call. Called without being
  listed, they answer why nothing ran. Configuration that cannot be used (a key under 32 bytes, an
  empty principal, a non-positive or fractional `ttlSeconds`) leaves them listed, answering an error
  result that names the field. Tests: `test/server/approval.test.ts` (including 2025-era requests
  and the real resumable client against this server) and `test/server/elicitation.test.ts` (forms,
  changed and oversized prompts, a multi-select through the resumable client); shared builders in
  `test/server/mcp-requests.ts`.
- `toolCallResultToToolResult` keeps a remote error result's structured content that decodes as
  Yolk's input-required marker (ADR 0014) under `remoteStructuredContent`: a remote server never
  forges a paused call.
- Server forwarding tools (`src/server/forward.ts`, ADR 0014): `McpServerForwardingTool`
  (`forward: true`, optional `approval`) proxies a remote tool. `execute(call, round)` gets
  `McpForwardRound.Initial({ clientElicitation, approvalId })` or
  `Resume({ roundId, inputRequired, responses, approvalId })` and answers the remote
  `McpToolCallOutcome`. `clientElicitation` is true only on a modern request declaring form
  elicitation with approvals configured (hosts opt the remote call into elicitation only then). A
  remote pause is answered as this server's `InputRequired` (the remote forms, checked with Effect's
  own schema first: it answers a form it cannot encode with a bare internal error) under a
  `requestState` signed by `forwardCodec` (the approvals key; binding adds `\0forward`; signed, not
  encrypted), holding tool, arguments digest, the pause's `roundId` and `expiresAtMs`
  (`Configured.ttlSeconds` after it was forwarded), the approval id and the pause, bounded by
  `mcpForwardMaxStateBytes`. A new pause's `roundId` (`newRoundId`) is the digest of its origin (the
  `approvalId`, or the `roundId` it resumed) and the pause (forms, remote `requestState`, binding;
  not `tool`), hashed as canonical JSON (keys sorted at every level, so a host's store may reorder
  them), so a host that answers a retried accept or `Resume` with its stored outcome forwards that
  pause again in the same round. A replay is accepted only while its origin (the approval or round
  state) is still valid, and the replayed pause then gets a fresh expiry. A first round without
  approval has no once-only key and gets a random one. Only a verified, unexpired state for the same
  call whose answers fit every form (`toMcpInputResponses`) resumes; otherwise the server asks again
  under the same `roundId` and expiry. Never a fresh round for one remote pause: that would open a
  second resume of it (issue #297). A state that does not verify answers `forwardStaleMessage`
  without calling the remote tool; on an `approval` tool it falls to the approval round, which asks
  again. With `approval`, the approval round runs first and the forward rounds carry its
  `approvalId`. `Resume` re-derives `clientElicitation` from the request. 2025-era requests run only
  `Initial` with `clientElicitation: false`. Once-only resumption is the host's (key on `roundId`).
  Approval rounds and forward rounds answer `McpServerCallOutcome` (a result or an `InputRequired`).
  Tests: `test/server/forward.test.ts`.
- Preserve discovered MCP `title`, input/output schemas, and annotations when adapting tools.
- Typed results (ADR 0013): `mcpToolToToolDef` declares `mcpToolOutputSchema` as
  `ToolDef.outputSchema` (never sent to providers): `{ value, files }`, `value` the server's
  plain-JSON-object `outputSchema` (its `$defs`/`definitions` hoisted to the root; a colliding or
  `$id` schema, or any other value, leaves it unknown), `files` `Array<FileRef | FileUnavailable>`
  with the protocol's `toolFileJsonSchemaDefinitions`. `callMcpTool` and `resumeMcpTool` answer
  `mcpToolResult`: `value` is the server's `structuredContent`, else the text of its text blocks and
  embedded text resources, parsed once when it is one JSON object or array (`mcpTextValue`; never
  `resource_link`s); blobs, images and audio are captured through `fileCapture`, else the ambient
  `ToolFileCapture`. Bytes that are not base64 fail the answer in Effect's decoder. Registrations
  set `decodeOutput: mcpToolOutputDecoder`. Error results stay `toolCallResultToToolResult`. Tests:
  `test/client/typed-result.test.ts`, `test/client/remote.test.ts`,
  `test/client/elicitation.test.ts` (resumed blobs with and without `fileCapture`).
- Streamed result files (ADR 0021): `files` (`McpResultFileSink`) of a call makes the connection
  stream its answer through `makeMcpResultFiles`' rewrite (`result-files.ts`), a byte scan
  (`result-scan-internal.ts`: JSON, or each SSE event's `data` lines) that diverts strings of more
  than `minStreamedChars` bytes (texts: `minStreamedTextChars`; both finite, clamped to 4 through
  `maxInlineBytes`) into the sink's `stage` (one fiber per file in the call's scope, a one-chunk
  queue) and leaves a placeholder token: base64 (`result.content[i].data`,
  `result.content[i].resource.blob`) decoded as `atob` reads it, text (`result.content[i].text`,
  `result.content[i].resource.text`) as the UTF-8 the client's parse reads (escapes, surrogate pairs
  across chunks, U+FFFD where the parse would put it). `mcpToolResultWithFiles` commits each staged
  file under its block's name and type and returns `FileStored`; a text shows its first
  `textPreviewBytes` and a truncation note, and is a file field, never in `value`. Everything else
  passes byte for byte, bounded by `maxInlineBytes` (`LimitError`); the call's scope releases every
  staging. Without `files` the client reads the body whole. Tests:
  `test/client/streamed-files.test.ts` (chunk boundaries, escapes and surrogates, `atob`'s rules,
  SSE framing, a 60 MiB image and a 60 MiB text, a cut response, small results unchanged).
- Listing never fails on an `outputSchema` it cannot use. Exposure is host policy: it sets
  `callableBy`/`discovery`/`loading` only from its `exposure` option (`McpToolExposureResolver`: a
  `ToolExposure` value or `(tool, serverName) => ToolExposure`), which `resolveMcpTools` takes per
  server; without it none is set. `resolveTools` keeps the fail-closed rules. Tests:
  `test/client/tool-exposure.test.ts`.
- Preserve MCP `structuredContent` (as `value`), `isError`, and supported content blocks when
  adapting tool results.
- Form elicitation (MRTR, `src/client/elicitation.ts`) is host-owned and durable: never a blocking
  callback. The host declares it on the connection (`capabilities`), and `connectMcp` tells it to
  modern servers only; `elicitation` on the call bounds the pause. The pause (`McpInputRequired`)
  carries its binding (`mcpToolName`, `argumentsDigest` over canonical JSON) and the listed tool
  (`name`, `inputSchema`, `outputSchema`: what a later call needs for its routing headers and the
  check of its result). `resumeMcpTool` refuses another tool or other arguments
  (`mismatched_resume`), lists nothing, and sends a new request; a carried tool that is not a valid
  one fails `malformed`, never a silent minimal one. `maxInputRequiredBytes` bounds two parts
  separately: the server's pause, and the listed tool, which is checked before the call so that an
  oversized one fails `too_large` with nothing sent. Without declared forms a server can still ask
  to be called again later (`requestState` alone); that pause carries the tool when it fits. Effect
  decodes the envelope, so what is no pause is its `ValidationError`. Format checks are linear
  syntax validators (RFC 3339 with offset-aware leap seconds, RFC 3986 absolute URI with the
  `IPv6address` grammar, pragmatic dot-atom mailbox), never `URL`/`Date.UTC` parsing. Accepted
  content is checked against the whole 2026-07-28 form-schema subset (see `toMcpInputResponses`).
  Form mode only; an older server's elicitation is unsupported (`unsupported_era`). Tests:
  `test/client/elicitation.test.ts`.
- Server maps protocol documents and files to MCP resource blocks with encoded `file:///...` URIs
  (`src/server/content.ts`). Effect's blocks hold bytes, so data that is not base64 leaves as its
  label.
- Export normal tool results/content; agent loop/providers stay MCP-agnostic.

## Conformance cases

- `src/conformance/` owns the generic MCP cases (`mcpConformanceCases`, nine `read` cases; plus the
  opt-in `mcpElicitationDeclarationCase` and its `mcpConformanceElicitationFixtures`, kept out of
  the default suite, the emulator copies and the provider fixtures because the declaration is a host
  opt-in; and the opt-in `mcpServerPingCase` (`mcp.legacy.server-ping`) and its
  `mcpConformanceServerPingFixtures`, kept out of the default suite and the provider fixtures
  because a server MAY ping but never must, copied into the emulator, which answers it on the
  synthetic legacy profile under the seed `legacyInitialize: 'server-ping'`),
  `McpConformanceTarget`, `McpConformanceConfig`, the observing `HttpClient`, the era filter
  (`selectMcpConformanceCases`), and the synthetic fixtures. Only this directory may import
  `@yolk-sdk/conformance/*` (`scripts/check-package-boundaries.ts`); client and server code never
  do.
- Cases run the REAL client (`operations.ts`: `layerMcpHttp`, `callMcpTool`, a connection for each
  operation) and observe the wire through `makeMcpObservingHttpClient`. Its guarantees are exactly
  these, and nothing more:
  - it never keeps `authorization` or any other credential-named header (allowlisted MCP headers
    only);
  - it never keeps the URL query or fragment (origin and path only);
  - it never keeps a raw `mcp-session-id` header value (only `McpObservedSession` evidence: an
    equality class such as `session#1`, through a SHA-256 digest, and whether it is visible ASCII);
  - request and response bodies are kept exactly as received. They may reflect anything a server
    echoes, credentials and session ids included: sensitive, in memory only, never logged or
    persisted. There is no body, URL-path or header-value redaction (it corrupted evidence);
    persisted or printed output is the live runner's job (its redacting IO and staging guards). It
    never sends a request of its own; with a `callGate` it may refuse to forward a `tools/call`.
    Never add a case-side request or a product name; provider targets and seeds live with the
    provider.
- Mismatch messages and `expected`/`actual` details carry only structural facts (methods, statuses,
  counts, positions such as `page 2 tool 1`, codes, enums, host-supplied seeds), never response body
  text or the target URL. A client failure a case re-raises is reported as the client words it (an
  `McpClientError` message can quote a server); the runner sanitizes it
  (`sanitizeConformanceMessage`).
- `mcp.modern.*` and `mcp.legacy.*` ids apply to one era (`mcpConformanceCaseEra`); other ids apply
  to both. Era-specific cases also refuse the other era with a `precondition:` mismatch.
- Call safety is a FAIL-CLOSED ALLOWLIST (`call-gate.ts`), never a blocklist. The four calling cases
  run `callTool` through an observer with a `callGate` (`absent` for `mcp.modern.stateless` and
  `mcp.errors.unknown-tool`, `read-only` for the two call cases). The `tools/call` is forwarded ONLY
  when every exchange of that operation is fully understood, the operation's own listing is complete
  (every page answered and parsed, the last without `nextCursor`), and that listing proves the call
  safe. The client stops reading a stream at the response to its request, so a stream counts with
  what arrived of it (`responseOpen`). Uncertainty refuses: a 202 answer to a request, a message on
  a GET, an unparseable body, an SSE line that means nothing in SSE (another parser could read it),
  two responses for one id, an unknown shape, or an era probe whose 2xx answer holds anything but
  its own response, notifications and error responses, or any server request but one: a plain server
  `ping` in a POST's answer (`jsonrpc: "2.0"`, a string or number id, no member but `params`, which
  is absent or empty) that the client answered exactly once, after it, in the carrier's session,
  with a POST whose body is only the empty result, accepted with 202 and no body (`pingsSettled`).
  The client reads on only once that answer was accepted, so it is settled by the time of the call.
  A ping is side-effect free (`2025-11-25` basic/utilities/ping: its only answer is an empty
  result), resolves no client request, carries no listing, and its accepted answer delivers nothing
  back (#382). A ping with params, a ping not answered exactly once, an answer with no status yet,
  rejected, with a body, or in another session, any other server request, and any other client-sent
  response stay uncertainty. A refusal is answered locally with a transport failure and recorded
  with its `refused` reason. A refusal before any forwarded `tools/call` fails the precondition with
  zero forwarded calls (drills assert this); a refused client retry after a forwarded call (this
  client makes none) is reported as such, never as zero forwarded calls. Preflight listings
  (`requireReadOnlyTool`, `requireAbsent` over every answer carrying `result.tools`) are only
  friendly early failures; safety comes from the gate. Never weaken the gate into a blocklist.
- Fixtures are synthetic only (`https://mcp.example.test/{modern,legacy}/mcp`, session ids
  `yolk-synthetic-session-NNNN`). They keep the exchange order and the exact JSON-RPC ids and
  `_meta` envelope Effect's client sends (ids count from 1 on each connection), and they never
  record `authorization`. The auth case sends the public reserved invalid credential
  (`Bearer yolk-conformance-invalid-credential-0000`). An Effect upgrade that changes ids, headers
  or order shows up in the replay request-equality test. The sixteen fixtures are copied as data
  into `packages/emulators/src/mcp/recordings.ts` (the `@yolk-sdk/emulators/mcp` emulator);
  `packages/emulators/test/mcp.test.ts` fails when the copy drifts, so a fixture change updates that
  copy in the same change.
- What the operations send (spec: modelcontextprotocol.io, revisions `2025-11-25` and `2026-07-28`):
  `server/discover`, `initialize`, `notifications/initialized`, `tools/list`, `tools/call`, the
  answer to a server's `ping` (legacy only: `2026-07-28` removed `ping`, changelog major changes 5
  and 7; `mcp.legacy.server-ping` covers it), and, closing a legacy connection that holds a session,
  `DELETE` (basic/transports, "Session Management" item 5; `mcp.legacy.session` covers it: exactly
  one after the last POST with the session id, answered 2xx, 404 or 405, none without a session). No
  standing `GET`. No case covers what they never send: a `ping` of their own, `resources/*`,
  `prompts/*`, `completion/*`, `logging/setLevel` (removed in `2026-07-28`), `tasks/*` and JSON-RPC
  batches (removed in `2025-06-18`). Add a case when the operations start sending one.
- The real-code facts the cases pin are the header of `cases.ts`; keep it in sync with
  `effect/ai/McpClient` and `src/client/connect.ts`, trusting the source over the design. SSE is
  read with the client's own parser (`effect/encoding` `Sse`), never by hand.

## Tests

- `test/client/connect.test.ts` and `event-streams.test.ts` hold the connection (versions, the
  referee table, sessions, streams that break off); `remote.test.ts` what a host gets of each answer
  and how a session ends; `one-connection.ts` runs one operation per connection for the tests of
  pauses and files, the server's included.
- Server protocol tests and stdio fixtures live under `test/server`. `interop.test.ts` runs the
  official SDK client and Effect's against the per-request host in both eras, beside a skill;
  `shared.test.ts` runs one server for many callers.
- Conformance tests live under `test/conformance`. `replay.test.ts` covers every case through the
  real client, request equality with the fixtures, and the SSE truncate fault. `drills.test.ts`
  holds the disagreement drills (at least one per case) and passing variants of real client
  behaviour (legacy fallbacks, the corrective probe retry, priming and non-message SSE events, an
  encoded `mcp-name`, stripped annotation keys) and header values that collide with wire values. The
  `mcp.legacy.session` drills also pin the session end: a `DELETE` answered 404 or 405 passes, 400,
  410 or 500 fails, an unanswered one fails, and a server that issues no session id gets none.
  `gate.test.ts` holds the call-gate refusals (a listing answered 202, priming then GET replay, a
  `1e400` listing, a `readOnlyHint` downgrade or removal, a `ï»¿`-prefixed unsafe listing followed
  by a safe one for both gate kinds, a listing that arrives twice, a probe stream carrying a
  `tools/list`-shaped response), each with zero forwarded calls; a call that goes out once although
  the server answers `HeaderMismatch`; the server ping (#382): the three legacy calling cases
  forwarding their call against a server pinging in every `initialize` whose answer is accepted, and
  none when that answer is rejected, bodied or dropped, the ping carries params, or the server sends
  `roots/list` instead; `gateVerdict` tables over observed exchanges (also of what this client never
  sends); and SSE bytes read alike however they were cut. `test/property/call-gate.property.test.ts`
  checks the server-ping rule over generated call operations (ping shapes, id repeats, other server
  messages, the client's answers with their order, status, body, members and session): whenever the
  gate forwards, every server message is a response to its own request, a notification, or a
  param-less ping with exactly one later, accepted, empty answer in its session, and every
  client-sent response answers such a ping (Effect `Arbitrary`, 3000 runs by default,
  `PROPERTY_RUNS` to stress; a sampling test keeps it from holding vacuously). `observer.test.ts`
  covers the header allowlist, session evidence and bodies kept as received. `in-process.test.ts`
  runs the cases against `handleMcpHttpRequest` and states which cases do not apply.
  `elicitation-declaration.test.ts` replays the opt-in elicitation case on both eras (exact
  requests), drills a rejected listing, and runs it in-process. `server-ping.test.ts` replays the
  opt-in server ping case (exact requests and MCP headers), drills a rejected or bodied 202, a ping
  answer with no observed status, a server that never pings and a modern target, serves a server
  that holds the ping's stream open for the answer, passes other ping ids, and runs the default
  listing cases against the pinging server. It does not run in-process: `handleMcpHttpRequest` is
  modern and never pings; the emulator's cross-checks cover it.
