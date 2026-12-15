# MCP Package

`@yolk-sdk/mcp` is the top-level package for Model Context Protocol client/server APIs.

## Subpaths

| Subpath                     | Source                   | Role                                                       |
| --------------------------- | ------------------------ | ---------------------------------------------------------- |
| `@yolk-sdk/mcp/client`      | `src/client`             | Official full-core client plus Effect/Yolk tool adapters   |
| `@yolk-sdk/mcp/client/node` | `src/client/node.ts`     | Official stdio transport plus NodeServices wrappers        |
| `@yolk-sdk/mcp/conformance` | `src/conformance`        | Experimental MCP conformance cases, target, and fixtures   |
| `@yolk-sdk/mcp/core`        | `src/core.ts`            | Official MCP v2 wire schemas                               |
| `@yolk-sdk/mcp/protocol`    | `src/client/protocol.ts` | Yolk JSON-RPC/MCP adapter helpers                          |
| `@yolk-sdk/mcp/server`      | `src/server`             | Official full-core server plus Yolk tool-server primitives |
| `@yolk-sdk/mcp/server/node` | `src/server/node.ts`     | Official dual-era stdio server entrypoint                  |

## Boundaries

- MCP is external protocol infrastructure, not agent-core.
- App auth, persisted config, credential storage, policy, and product catalogs stay outside this
  package. Generic MCP OAuth protocol helpers may be re-exported from the official SDK.
- Keep NodeServices convenience wrappers behind `@yolk-sdk/mcp/client/node`; local client core stays
  in `@yolk-sdk/mcp/client`. Import `NodeServices` from `@effect/platform-node/NodeServices`, not
  the package root, which evaluates every Node platform module (HTTP, sockets, Redis; about 2.6 MB
  and 190 ms on import).
- Client/server may use `@yolk-sdk/agent/protocol` for generic tool/content adapters; agent
  loop/providers remain MCP-agnostic.
- Package architecture constraints live in `patterns/PACKAGE_ARCHITECTURE.md`.

## Client/server rules

- Effect/Yolk remote tool helpers use the official MCP v2 client over an Effect `HttpClient` fetch
  bridge; tests inject fake clients and apps provide runtime layers.
- Official `Client` defaults remain unchanged; callers must select
  `versionNegotiation: { mode: 'auto' }` or pin `2026-07-28` to use the modern protocol.
- Full-core server HTTP uses `createMcpHandler`; modern stdio uses `serveStdio` from the Node
  subpath. Both preserve legacy serving unless explicitly rejected.
- Remote MCP requires `https:` by default; `http://localhost` is dev-policy gated.
- Local stdio client core uses Effect platform process/stream APIs, not raw `node:child_process`;
  Node wrappers only provide `NodeServices.layer`.
- Local stdio receives explicit env only, uses `extendEnv: false`, ignores stderr, validates
  `initialize`, and matches responses by JSON-RPC id. Listings and calls share one session runner
  (`withLocalSession`) that keeps stdin open until the operation has its answers. Each stdout line
  is classified as JSON-RPC 2.0 does (MCP `2025-11-25` basic/transports, stdio: a line is one
  request, notification, or response, and nothing else may reach stdout): a server `ping` is
  answered `{"jsonrpc":"2.0","id":<id>,"result":{}}` on stdin (basic/utilities/ping: MUST respond
  promptly; basic/lifecycle: even before `notifications/initialized`), any other server request
  JSON-RPC `-32601` (the client declares no capability, so `roots/list`, `sampling/createMessage` or
  `elicitation/create` are not for it), and a notification is ignored (basic/index: no response); a
  line that is none of them (not JSON, no `method` and no `result`/`error`, a request `id` that is
  `null`, a request or notification whose `params` is not an object) still breaks the session.
  Server and client ids are separate spaces (a server ping may reuse a client id). Tests:
  `test/client/client.test.ts` ("local servers may ping, ask, and notify"; a real process that waits
  for each answer).
- Decode wire JSON in two steps: JSON string → unknown (`Schema.fromJsonString(Schema.Unknown)`) →
  protocol schema.
- Server `handleHttpRequest` maps JSON parse errors to `-32700`; invalid JSON-RPC/request params to
  `-32600`.
- Server body bound: `makeMcpToolServer`'s `maxRequestBodySize` goes to `createMcpHandler` (both
  eras answer `413` over it; default 4 MiB) and to `isLegacyRequest` in `isListenRequest`, so both
  read under one bound. An unusable value answers 500 (`-32603`, naming the field) on the SDK path
  instead of the SDK's `RangeError` on every request. The header-less JSON path is unbounded: hosts
  cap it. Tests: `test/server/body-size.test.ts`.
- Per-request HTTP servers cannot notify clients across requests. Keep `tools.listChanged` false
  after tool registration, or clients may reconnect and relist indefinitely.
  `test/server/server.test.ts` checks modern discovery and legacy HTTP initialization.
- Server `handleHttpRequest` lets no tool call outlive its Effect: tools run with the caller's
  context, whose scope (a host's request layer) closes on return, and the SDK fills SSE answers
  after returning the `Response` (always for 2025-era requests; for `2026-07-28` once a handler
  sends a related message). So an SSE answer is read to its end and re-answered with the same
  status, headers and events (a read failure answers 500 `-32603`), and tool calls run as fibers of
  a request-scoped `FiberSet` that interrupts and awaits any still running (a cancelled call's
  finalizers) before return. Only `subscriptions/listen` is returned unread: it runs no tool, and
  its stream ends only when the per-request handler closes, so it answers the acknowledgement plus
  `complete`. It is identified by `Mcp-Method` plus the SDK's own era routing (`isLegacyRequest` on
  a body clone, only when that header claims listen): the SDK checks `Mcp-Method` against the body
  only on requests it routes as modern, and a 2025-era request may carry any. Only the SDK branch is
  scoped; the header-less JSON path keeps the caller's scope. Tool Effects run with the SDK's
  `ctx.mcpReq.signal`, so cancelling an SDK-routed request (on Streamable HTTP, a closed response
  stream) interrupts the tool; the header-less JSON path runs tools inside the caller's Effect,
  whose interruption the host owns. Tests: `test/server/server.test.ts` (scoped resource incl. a
  2025-era request claiming listen, cancellation finalizers in both eras, listen, 202 notification).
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
  signed. An asking tool answers its first call with an MRTR `InputRequiredResult` (one form
  elicitation under `approvalInputKey`) and a `requestState` minted by the SDK's
  `createRequestStateCodec` (HMAC, TTL, bound to the server `name`, the host's `approvals.principal`
  and the method; payload: tool, `mcpArgumentsDigest` of the arguments, `formDigest` of the prompt's
  message and form, a fresh `elicitationId`). The prompt is rebuilt every round (so hosts must build
  it deterministically, decline and cancel rounds included): an accept whose `formDigest` no longer
  matches answers `changedPromptMessage`, and a prompt over `mcpServerMaxPromptBytes` answers
  `oversizedPromptMessage` (never cut). The handler verifies the state itself (no
  `ServerOptions.requestState.verify` hook), so a state that fails verification, belongs to another
  tool or arguments, comes without a decision, or accepts an answer that does not fit the form asks
  again instead of answering the SDK's `-32602`; only a fitting `accept` runs `execute` (approval
  tools get `{ approvalId }`, the `elicitationId`). Once-only is the host's (key it on that id). A
  direct tool refuses a call that carries a `requestState` or an `approvalInputKey` answer
  (`answersApproval`, `staleApprovalMessage`): the host's policy changed since the prompt, and a
  decline or replayed accept must not run as a plain call. Requests that do not declare form
  elicitation in their envelope get a tool error result (not `-32021`: the agent reads why nothing
  ran) before anything is signed. Asking tools are registered only on `modern` factory instances
  with `approvals`: the stateless legacy fallback builds one instance per request and holds no
  initialize-declared capabilities, and `completedExchange` buffers SSE answers to their end, so the
  SDK's legacy shim could never deliver a pushed elicitation. The header-less JSON path neither
  lists nor runs them. Configuration that cannot be used (a key under 32 bytes, an empty principal,
  a non-positive or fractional `ttlSeconds`) leaves them listed, answering an error result that
  names the field. Tool `annotations` (and `title`) are listed on both paths. Tests:
  `test/server/approval.test.ts` (including SDK-routed 2025-era requests and the real resumable
  client against this server) and `test/server/elicitation.test.ts` (forms, changed and oversized
  prompts, a multi-select through the resumable client); shared builders in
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
  remote pause is answered as this server's `InputRequiredResult` (the remote forms, typed again
  with the SDK's `isSpecType.ElicitRequestFormParams`) under a `requestState` signed by
  `forwardCodec` (the approvals key; binding adds `\0forward`; signed, not encrypted), holding tool,
  arguments digest, the pause's `roundId` and `expiresAtMs` (`Configured.ttlSeconds` after it was
  forwarded), the approval id and the pause, bounded by `mcpForwardMaxStateBytes`. A new pause's
  `roundId` (`newRoundId`) is the digest of its origin (the `approvalId`, or the `roundId` it
  resumed) and the pause (forms, remote `requestState`, binding; not `tool`), hashed as canonical
  JSON (keys sorted at every level, so a host's store may reorder them), so a host that answers a
  retried accept or `Resume` with its stored outcome forwards that pause again in the same round. A
  replay is accepted only while its origin (the approval or round state) is still valid, and the
  replayed pause then gets a fresh expiry. A first round without approval has no once-only key and
  gets a random one. Only a verified, unexpired state for the same call whose answers fit every form
  (`toMcpInputResponses`) resumes; otherwise the server asks again under the same `roundId` and
  expiry. Never a fresh round for one remote pause: that would open a second resume of it (issue
  #297). A state that does not verify answers `forwardStaleMessage` without calling the remote tool;
  on an `approval` tool it falls to the approval round, which asks again. With `approval`, the
  approval round runs first and the forward rounds carry its `approvalId`. `Resume` re-derives
  `clientElicitation` from the request. Legacy and the header-less JSON path run only `Initial` with
  `clientElicitation: false`. Once-only resumption is the host's (key on `roundId`). Approval
  `McpServerPrompt.run` and `McpApprovalRound.Run` answer `McpServerCallOutcome` (a result or an
  `InputRequiredResult`). Tests: `test/server/forward.test.ts`.
- Server stdio runner uses Effect `Stdio`; hosts provide the platform layer.
- Preserve discovered MCP `title`, input/output schemas, and annotations when adapting tools.
- Typed results (ADR 0013): `mcpToolToToolDef` declares `mcpToolOutputSchema` as
  `ToolDef.outputSchema` (never sent to providers): `{ value, files }`, `value` the server's
  plain-JSON-object `outputSchema` (its `$defs`/`definitions` hoisted to the root; a colliding or
  `$id` schema, or any other value, leaves it unknown), `files` `Array<FileRef | FileUnavailable>`
  with the protocol's `toolFileJsonSchemaDefinitions`. `callRemoteMcpServerTool`,
  `callLocalMcpServerTool` and resumable calls return `mcpToolResult`: `value` is
  `structuredContent`, else the text of `text` blocks and embedded text resources in order, parsed
  once when it is one JSON object or array (`mcpTextValue`), else the text, `null` without text
  (`resource_link` blocks are references and never enter it); blobs, images and audio are captured
  as file fields through `CallMcpServerToolInput.fileCapture` when given, else the ambient
  `ToolFileCapture` (calls outside `resolveTools`, such as HITL resumes, need the option);
  `ToolResult.files` comes from `toolOutputFiles`. Model content: a result without file blocks is
  byte-identical to `toolCallResultToToolResult`; otherwise each block in order, images and audio as
  the server sent them (never renamed or MIME-normalized) followed by their `File` part once stored.
  Registrations of adapted tools set `decodeOutput: mcpToolOutputDecoder` (`McpToolOutput`;
  `resolveTools` requires a decoder whenever `def.outputSchema` is set). The local client
  (`callLocalMcpServerTool`, `withLocalSession`) keeps one stdio session but awaits each answer
  before the next request: `initialize` and `tools/list` first, the listing decoded and the
  validator compiled, and only then `tools/call`, so nothing that fails before dispatch fails after
  a write ran. An `initialize` error, or a listed `outputSchema` that is not a usable MCP output
  schema (`isSpecType.Tool` over the tool's name, a fixed object input schema and the listed
  `outputSchema`; the input schema is never validated) or does not compile, fails before any
  `tools/call` (`validation`, the remote message). A broken session before the listing's answer (a
  stdout line that is no JSON-RPC message, an early end; a server's requests and notifications are
  handled, not breaks) fails the call with no `tools/call` sent. A listing answered with an error or
  an undecodable result, or one that lacks the tool (first page only), never fails the call: it runs
  without output validation and logs a value-free warning. The test fake reads stdin on its own
  detached fiber, so `sent` also holds requests written just before the client failed. Only a real
  `structuredContent` mismatch against a usable schema fails after the call, with the remote rules
  (`assertStructuredOutput`). Tests drive a scripted stdio fake that answers what it reads on stdin
  and assert the requests sent (`test/client/client.test.ts`, "local calls list before they call").
  Error results stay `toolCallResultToToolResult`. Tests: `test/client/typed-result.test.ts`,
  `test/client/client.test.ts` (local validation), `test/client/elicitation.test.ts` (resumed blobs
  with and without `fileCapture`).
- Streamed result files (ADR 0021): the remote call functions' `files` (`McpResultFileSink`) makes
  `makeEffectFetch` stream each body through `makeMcpResultFiles`' rewrite (`result-files.ts`), a
  byte scan (`result-scan-internal.ts`: JSON, or each SSE event's `data` lines) that diverts strings
  of more than `minStreamedChars` bytes (texts: `minStreamedTextChars`; both finite, clamped to 4
  through `maxInlineBytes`) into the sink's `stage` (one fiber per file in the call's scope, a
  one-chunk queue) and leaves a placeholder token: base64 (`result.content[i].data`,
  `result.content[i].resource.blob`) decoded as `atob` reads it, text (`result.content[i].text`,
  `result.content[i].resource.text`) as the UTF-8 the SDK's parse reads (escapes, surrogate pairs
  across chunks, U+FFFD where the parse would put it). `mcpToolResultWithFiles` commits each staged
  file under its block's name and type and returns `FileStored`; a text shows its first
  `textPreviewBytes` and a truncation note, and is a file field, never in `value`. Everything else
  passes byte for byte, bounded by `maxInlineBytes` (`too_large`); the call's scope (`Effect.scoped`
  around the step and its adaptation) releases every staging. Without `files` the body is read
  whole, as before. Tests: `test/client/streamed-files.test.ts` (chunk boundaries, escapes and
  surrogates, `atob`'s rules, SSE framing, a 60 MiB image and a 60 MiB text, a cut response, small
  results unchanged).
- Listing never fails on an `outputSchema` it cannot use. Exposure is host policy: it sets
  `callableBy`/`discovery`/`loading` only from its `exposure` option (`McpToolExposureResolver`: a
  `ToolExposure` value or `(tool, serverName) => ToolExposure`), which the listing functions take as
  `McpClientOptions.exposure`; without it none is set. `resolveTools` keeps the fail-closed rules.
  Tests: `test/client/tool-exposure.test.ts`.
- Preserve MCP `structuredContent` (as `value`), `isError`, and supported content blocks when
  adapting tool results.
- Form elicitation (MRTR, `src/client/elicitation.ts`) is host-owned and durable: never a blocking
  callback. `McpClientOptions.elicitation` is the only opt-in; it is declared as per-request `_meta`
  client capabilities on modern connections only (merged over `sdk.capabilities`; capabilities a
  `configureClient` registers are not merged), never in a legacy `initialize`, and never by
  `callRemoteMcpServerTool`. `callRemoteMcpServerToolResumable` answers `McpToolCallOutcome`
  (`Complete` | `InputRequired`). The pause (`McpInputRequired`) carries its binding (`mcpToolName`,
  `argumentsDigest` over canonical JSON) and the listed tool definition;
  `resumeRemoteMcpServerToolCall` refuses another tool or other arguments (`mismatched_resume`),
  lists nothing, and is re-sent as a new request on a new connection (distinct JSON-RPC ids are not
  promised). The SDK's `callTool` rejects an `input_required` answer for a tool with an
  `outputSchema` (it validates the pause as output, from `toolDefinition` or its response cache,
  which a host `responseCacheStore` keeps across connections), so every resumable call passes
  `toolDefinition` without `outputSchema` (the listed or paused definition, else a minimal one, so
  the cache is never read), compiles the output schema before calling, and validates complete
  results itself (`assertStructuredOutput`); a carried definition that is not a valid tool fails
  `malformed` (never a silent minimal fallback), and with `toolDefinition` set the SDK makes no
  `HEADER_MISMATCH` re-list-and-retry. The carried definition is `name`, `inputSchema` and
  `outputSchema` only: the fields the pinned SDK reads from `toolDefinition` (it removes `execution`
  from 2026 listings and has no task runtime). `maxInputRequiredBytes` is validated before
  connecting and bounds two parts separately: the server-provided pause (after the body is buffered,
  without the tool definition) and the listed definition (before the call, so an oversized
  definition fails `too_large` with nothing sent). The pause is decoded from the raw
  `input_required` response, captured by wrapping the transport's `send` (to learn the `tools/call`
  JSON-RPC id) and `onmessage` after connect, restored afterwards (`captureCallResponse`): only this
  invocation's first `tools/call` id is tracked, and the response kept is the first whose id matches
  under the SDK's `Number(id)` coercion (the one `_onresponse` resolves with); a matched id that is
  not identical to the sent one fails `malformed`, because the SDK's codec drops a non-string
  `requestState` and turns non-object `inputRequests` into `{}`; a malformed raw envelope, or none
  with the id, fails `malformed`. Format checks are linear syntax validators (RFC 3339 with
  offset-aware leap seconds, RFC 3986 absolute URI with the `IPv6address` grammar, pragmatic
  dot-atom mailbox), never `URL`/`Date.UTC` parsing. Accepted content is checked against the whole
  2026-07-28 form-schema subset (see `toMcpInputResponses`). Form mode only; legacy server-initiated
  elicitation is unsupported (`McpInputRequiredError` `unsupported_era`). Tests:
  `test/client/elicitation.test.ts`.
- Server maps protocol documents to MCP resource blocks with encoded `file:///...` URIs.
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
- Cases run the REAL client operations (`listRemoteMcpServerTools`, `callRemoteMcpServerTool`) and
  observe the wire through `makeMcpObservingHttpClient`. Its guarantees are exactly these, and
  nothing more:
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
  `McpError` message can quote a server body); the runner sanitizes it
  (`sanitizeConformanceMessage`).
- `mcp.modern.*` and `mcp.legacy.*` ids apply to one era (`mcpConformanceCaseEra`); other ids apply
  to both. Era-specific cases also refuse the other era with a `precondition:` mismatch.
- Call safety is a FAIL-CLOSED ALLOWLIST (`call-gate.ts`), never a blocklist. The four calling cases
  run `callRemoteMcpServerTool` through an observer with a `callGate` (`absent` for
  `mcp.modern.stateless` and `mcp.errors.unknown-tool`, `read-only` for the two call cases). The
  `tools/call` is forwarded ONLY when every exchange of that operation is fully understood, the
  operation's own listing is complete (every page answered and parsed, the last without
  `nextCursor`), and that listing proves the call safe. Uncertainty refuses: a 202 answer to a
  request, a message on a GET, an unparseable body, an unterminated stream, two responses for one
  id, an unknown shape, or an era probe whose 2xx answer holds anything but its own response,
  notifications and error responses (after the probe window closes, the rest of the probe stream
  reaches the client's protocol `onmessage`), or any server request but one: a plain server `ping`
  in a POST's answer (`jsonrpc: "2.0"`, a string or number id, no member but `params`, which is
  absent or empty) that the client answered exactly once, after it, in the carrier's session, with a
  POST whose body is only the empty result, accepted with 202 and no body (`pingsSettled`). A ping
  in the last `tools/list` page's answer almost always refuses live: the answer and the call go out
  together, so the call is gated before the 202 returns. A ping is side-effect free (`2025-11-25`
  basic/utilities/ping: its only answer is an empty result; the SDK's handler returns `{}`),
  resolves no client request, carries no listing, and its accepted answer delivers nothing back
  (#382). A ping with params, a ping not answered exactly once, an answer with no status yet,
  rejected, with a body, or in another session, any other server request, and any other client-sent
  response stay uncertainty. A refusal is answered locally with a transport failure and recorded
  with its `refused` reason. A refusal before any forwarded `tools/call` fails the precondition with
  zero forwarded calls (drills assert this); a refused client retry after a forwarded call (a
  `HeaderMismatch` retry or an input-required re-send) is reported as such, never as zero forwarded
  calls. Preflight listings (`requireReadOnlyTool`, `requireAbsent` over every answer carrying
  `result.tools`) are only friendly early failures; safety comes from the gate. Never weaken the
  gate into a blocklist.
- Fixtures are synthetic only (`https://mcp.example.test/{modern,legacy}/mcp`, session ids
  `yolk-synthetic-session-NNNN`). They keep the exchange order and the exact JSON-RPC ids and
  `_meta` envelope of the pinned SDK, and they never record `authorization`. The auth case sends the
  public reserved invalid credential (`Bearer yolk-conformance-invalid-credential-0000`). A pinned
  SDK upgrade that changes ids, headers or order shows up in the replay request-equality test. The
  sixteen fixtures are copied as data into `packages/emulators/src/mcp/recordings.ts` (the
  `@yolk-sdk/emulators/mcp` emulator); `packages/emulators/test/mcp.test.ts` fails when the copy
  drifts, so a fixture change updates that copy in the same change.
- Method coverage of the remote client (`listRemoteMcpServerTools`, `callRemoteMcpServerTool`; spec:
  modelcontextprotocol.io, revisions `2025-11-25` and `2026-07-28`, the two the pinned SDK speaks).
  The remote client sends only `server/discover`, `initialize`, `notifications/initialized`, the
  standing GET, `tools/list`, `tools/call` and, closing a legacy connection that holds a session,
  `DELETE` (basic/transports, "Session Management" item 5: a client SHOULD end a session it no
  longer needs; every operation is its own connection), plus the SDK's automatic answer to a server
  `ping` (its `Protocol` constructor registers a `ping` handler; legacy only: `2026-07-28` removed
  `ping` and server-to-client requests, changelog major changes 5 and 7, and the SDK drops inbound
  requests on modern connections). With Yolk's defaults (no host `sdk.capabilities` or
  `configureClient`), that answer is the only client-sent response a compliant server can provoke
  (Yolk then declares no `roots`, `sampling` or legacy `elicitation` capability), and
  `mcp.legacy.server-ping` covers it (`2025-11-25` basic/utilities/ping, basic/transports "Sending
  Messages to the Server" items 3, 4 and 6, basic/lifecycle). The `DELETE` is the SDK's
  `terminateSession()`, best effort: at most 2 s (`sessionTerminationTimeoutMs`, capped by
  `timeoutMs`; a `DELETE` still in flight is aborted by `close()`), a 405 (the server MAY refuse to
  end sessions) or 404 (the session is already gone: a server MUST answer 404 to a session it ended;
  servers that do not route `DELETE` may answer it too) accepted silently, any other failure (a
  defect included) only logged at debug level with no server text, never failing or changing the
  operation's result (it is awaited: one more round trip per legacy operation with a session);
  nothing is sent without a session id or on a modern connection (`2026-07-28` has no sessions). An
  operation interrupted before closing sends no `DELETE`; an interrupt that arrives during the
  `DELETE` waits at most 2 s. `mcp.legacy.session` covers it (exactly one `DELETE` after the last
  POST with the session id, answered 2xx, 404 or 405; none without a session), and every legacy
  fixture with a session ends with it (#381). No case covers what the client never sends: its own
  `ping`, `resources/*`, `prompts/*`, `completion/*`, `logging/setLevel` (removed in `2026-07-28`;
  servers' `notifications/message` are ignored and already in every legacy fixture answer),
  `tasks/*` (task-augmented requests need a declared capability in `2025-11-25`; an extension in
  `2026-07-28`) and JSON-RPC batches (removed in `2025-06-18`; basic/transports item 3 of
  `2025-11-25` allows one message per POST). Add a case when client code starts sending one.
  `makeEffectFetch` buffers each whole answer, so the remote client answers a ping only after the
  SSE stream carrying it ends (a server waiting for the answer before ending the stream stalls until
  the timeout; unverified live, as is a ping on the standing GET). The local stdio client answers a
  server `ping` too (see "Local stdio" above; #386). The calling cases run against a pinging server:
  the call gate understands an accepted answer to a plain ping (#382; see "Call safety" above).
- Real-code facts the cases pin (pinned `@modelcontextprotocol/client` 2.4.0; trust the SDK source
  over the design and keep the `cases.ts` header in sync):
  - `listTools(undefined)` follows `nextCursor`, also a repeated one (it stops silently only on a
    repeated page: the same items under the same `nextCursor`, not added twice), lists nothing
    without `capabilities.tools`, and on modern connections drops tools with an invalid
    `x-mcp-header`. Listed and resolved tools must correspond one to one.
  - The tool schema keeps only the five annotation keys and keeps `outputSchema` as received; the
    legacy schema rejects a listing whose `inputSchema` or `outputSchema` root is not
    `type: "object"` (SDK servers wrap non-object output roots for legacy clients).
  - Auto era negotiation: a discover result invalid for the client's loose discover dispatch schema
    (checked with core's exported `DiscoverResultSchema`, see `isValidDiscoverResult`; it ignores
    `resultType` and catches a bad `ttlMs` or `cacheScope`) or without `2026-07-28` falls back to
    legacy; `-32022` listing `2026-07-28` retries once; `-32022` listing only other modern versions
    is fatal; other JSON-RPC errors and other 4xx fall back; 401, 403 and 5xx abort.
  - SSE: the cases and the gate never mirror the SSE grammar by hand. They use the same
    `eventsource-parser` the client resolves: a direct dependency declared with the client's own
    range (`^3.0.8`), so a package manager resolves one copy; in this repository a parity test in
    `gate.test.ts` verifies the two resolve the same copy (3.0.8). Residual: a consumer whose
    package manager does not dedupe could install two copies, which the parity test cannot see.
    `makeEffectFetch` buffers the whole body, so `TextDecoderStream` gets one byte chunk and emits
    up to two text chunks: the streaming decode, and at flush the decode of an incomplete trailing
    UTF-8 sequence (U+FFFD). Each is a separate parser `feed`. The observer keeps those chunks
    (`responseFeeds`) and `sse.ts` feeds them one by one, with no parser flush, as the client does
    (a parity test compares with the real `TextDecoderStream` + `EventSourceParserStream` pipeline).
    Parser facts the client relies on: the first feed drops the literal characters `ï»¿` (char codes
    239, 187, 191; a real BOM is already removed by the decoder); a CR at the end of a feed stays
    pending, so the flush chunk (U+FFFD, no line break) never ends that line; an unterminated final
    event is never dispatched (no flush). `_handleSseStream` then reads only events with non-empty
    data and no `event:` or `event: message` (priming and other events are skipped); notifications
    after the response are harmless; an SSE answer that never ends fails only at `timeoutMs`.
  - Parsing: the SDK reads answers with `JSON.parse` (`1e400` is `Infinity`, accepted in loose
    positions); the cases and the observer read them the same way (`json.ts`).
  - Delivery: a request is resolved from any stream, its POST answer or a message on the standing
    GET (after a 202, or a SEP-1699 `last-event-id` resumption after a priming event and a closed
    POST stream). The cases do not accept GET delivery (unverified in their wire texts); the call
    gate treats it as uncertainty.
  - `callTool` sends a call for any name and enforces no annotation, and `callRemoteMcpServerTool`
    lists again on its own connection right before calling: only that listing can prove a call safe.
  - `mcp-name` is `encodeMcpParamValue(name)` (internal `param-value.ts`): the name unchanged when
    it is a safe plain-ASCII field value, else `=?base64?<base64 of UTF-8>?=` for an empty name, a
    character outside 0x20 to 0x7E other than tab (non-ASCII), leading or trailing whitespace
    (padded), or a value already shaped like the sentinel.

## Tests

- Client transport/protocol tests live under `test/client`.
- Server protocol tests and stdio fixtures live under `test/server`.
- Conformance tests live under `test/conformance`. `replay.test.ts` covers every case through the
  real client, request equality with the fixtures, and the SSE truncate fault. `drills.test.ts`
  holds the disagreement drills (at least one per case) and passing variants of real SDK behaviour
  (legacy fallbacks, the corrective probe retry, priming and non-message SSE events, an encoded
  `mcp-name`, stripped annotation keys) and header values that collide with wire values. The
  `mcp.legacy.session` drills also pin the session end: a `DELETE` answered 404 or 405 passes, 400,
  410 or 500 fails, an unanswered one fails, and a server that issues no session id gets none.
  `gate.test.ts` holds the call-gate refusals (standing-GET delivery, priming then GET replay, a
  `1e400` listing, an incomplete listing, a `readOnlyHint` downgrade or removal, a `ï»¿`-prefixed
  unsafe listing followed by a safe one for both gate kinds, a probe stream carrying a
  `tools/list`-shaped tail), each with zero forwarded calls; the refused `HeaderMismatch` retry (one
  forwarded call, reported as a retry); the server ping (#382): the three legacy calling cases
  forwarding their call against a server pinging in every `initialize` whose answer is accepted, and
  refusing with zero forwarded calls when that answer is rejected, bodied or dropped, the ping
  carries params, or the server sends `roots/list` instead, plus `gateVerdict` tables over observed
  exchanges (unanswered, in-flight, twice-answered, early, mismatched or non-empty answers;
  malformed pings; pings on the standing GET; other server requests answered with an accepted empty
  result, an answer in another session); the `JSON.parse`, dispatch-schema and terminal-CR edge
  cases; the `eventsource-parser` copy parity test; the decoder-and-parser parity with the real
  pipeline; and the decoder-flush regressions through the real client.
  `test/property/call-gate.property.test.ts` checks the server-ping rule over generated call
  operations (ping shapes, id repeats, other server messages, the client's answers with their order,
  status, body, members and session): whenever the gate forwards, every server message is a response
  to its own request, a notification, or a param-less ping with exactly one later, accepted, empty
  answer in its session, and every client-sent response answers such a ping (Effect `Arbitrary`,
  3000 runs by default, `PROPERTY_RUNS` to stress; a sampling test keeps it from holding vacuously).
  `observer.test.ts` covers the header allowlist, session evidence and bodies kept as received.
  `in-process.test.ts` runs the cases against `makeMcpToolServer` and states which cases do not
  apply. `elicitation-declaration.test.ts` replays the opt-in elicitation case on both eras (exact
  requests), drills a rejected listing, and runs it in-process. `server-ping.test.ts` replays the
  opt-in server ping case (exact requests and MCP headers), drills a rejected or bodied 202, a ping
  answer with no observed status (a transport failure; the client closing first), a server that
  never pings and a modern target, pins the timeout when a server holds the ping's stream open for
  the answer (the bridge buffers), passes other ping ids, and runs the default listing cases against
  the pinging server (`mcp.transport.response-encoding` skips client-sent responses). It does not
  run in-process: `makeMcpToolServer` is modern and never pings; the emulator's cross-checks cover
  it.
