# Agent Package

`@yolk-sdk/agent` is the main package for building and running agents. Root export stays
intentionally empty; use explicit subpaths.

## Structure

`package.json` is the export source of truth. See `patterns/PACKAGE_ARCHITECTURE.md` for the public
subpath catalog, dependency direction, physical layout, and tree-shaking constraints.

## Boundaries

- Core subpaths have no React, Next.js, app imports, auth, storage drivers, provider SDKs, or
  product concepts.
- `src/react` and `src/voice/react.ts` are the only React-using areas; React is an optional peer.
- `src/chat` (`@yolk-sdk/agent/chat`) is the framework-neutral chat projection (messages, items, the
  event fold, the chat reducer, actions, session events and their Schemas): no React, by any import,
  type imports included (boundary rule, `test/chat/entry.test.ts`). `src/react/index.ts` re-exports
  it whole (`export *`) and adds only `useAgentChat` and its transport types; React-free chat code
  never goes in `src/react`.
- Saved names are the names in code (ADR 0028): never map one to another (`Schema.encodeKeys`), and
  read no old format. Renaming a field, tag or id format of what is saved or sent strands stored
  data, so it needs a decision and a conversion. What is saved or sent goes through its Schema's
  encode, never a plain `JSON.stringify`. `test/saved-names/recorded/current/` holds what the code
  saves; only ever add lines.
- `src/convert-saved-names` (`@yolk-sdk/agent/convert-saved-names`) converts what canary.196 and
  canary.197 saved, once, in a host's migration. No other code imports it (boundary rule). It goes
  by tag and position (a chat message's `note` by its `role`), and tells a subagent's
  `structuredContent` by the SDK's own checks: the call's `subagent:<call id>` with the `type`, or
  every field of a finished result. A look-alike stays as it is; the host names exceptions with
  `isSubagentContent`. It refuses what is already new or neither format. Its Schemas are today's, so
  a new required field makes it refuse old data: give it that field or delete it.
- Chat state Schemas live in `src/chat/chat-schemas.ts` (the list is there; the generic
  `AgentExecutionsSchema(output)` sits in `client/executions.ts` beside its hand-written type): the
  chat types are derived from them (change the Schema, never a hand-written copy). Naming, stated
  once in `chat-schemas.ts`: constructors keep the plain name and Schemas get `Schema`
  (`ChatToolState` / `ChatToolStateSchema`); `AgentChatSessionEvent` and the client's `HitlPauses`
  are Schemas named before it and keep their names. Every field must stay JSON-safe through
  `Schema.toCodecJson` (round trip and continued fold: `test/chat/chat-schemas.test.ts`).
  `seenEventIds` is a `HashSet` (JSON: array of ids). Cost: a streamed event (deltas, tool input,
  the answer, tool-batch updates) reads and replaces only its step's tail and keeps every other
  message's reference (`test/chat/chat-projection-identity.test.ts`); step boundaries
  (`LLMStreamStart`, `AgentStart`, terminals, errors) and events that add a message scan the chat
  once (`finalizeUnfinishedStream`, `settleUnfinishedStream`, `clearTransientParts`,
  `markChatError`, `nextMessageSequence`, the disputed-step reconciliation). The messages an event
  removed (`removedMessages`, for `forgetRemovedMessages`) are read only where it can remove one
  (`removalScanStart`): the whole chat at those boundaries and start routes, the model step's tail
  at `ToolInputEnd` and `AssistantMessage` (`twinsStart` with no start known), never for deltas,
  tool input starts, the tool batch, requests or answers. The executions ledger keeps one entry per
  model step folded: a tagged event finds its execution searching back from the latest turn, and
  per-event work skips released turns (ended or retired: they hold no output or calls,
  `isReleasedAgentExecutionTurn`, checked by
  `test/property/chat-execution-output.property.test.ts`); a new execution's start reads the whole
  ledger once. Execution output compares only the step (`chatExecutionOutput`), checked against a
  whole-chat reference fold in the same property test. Measure with `pnpm bench:chat` (both tables).
  `stepAgentChatProjectionAll` is only a fold of `stepAgentChatProjection` (status events:
  `missedStart`, then `statusEvent`, per event) plus `messageIdsChanged`; never give it rules of its
  own.
- Provider subpaths own vendor mechanics only; hosts still own token storage/refresh and app policy.
- Providers turn a returned tool call into an `LLMToolCall` only through `providerToolCallEvent`
  (`src/providers/tool-call-internal.ts`), never `ToolCall.make` on provider data: models return
  calls with an empty name, and the constructor's throw is a defect that skips the loop's retries
  and the host's fallback and failure handling. The decode fails with the provider's own typed error
  (the chat provider's `invalid_tool_call`).
- Providers stream a host tool call's input as it arrives, before the call: `LLMToolInputStart` (its
  id and name), then `LLMToolInputDelta`s of its arguments, on every protocol that streams them
  (Chat Completions' `tool_calls` deltas, once the call's id and name are both known, the arguments
  before then as its first delta, a new id at a held index a new call; Messages' `input_json_delta`
  from `content_block_start`; Responses' `function_call_arguments.delta` from
  `response.output_item.added`, its opening arguments as the first delta, by `item_id`, else
  `call_id`). Each call's deltas, joined, are its raw arguments, at most one per call per network
  read (`coalesceToolInputDeltas`, `src/providers/tool-input-internal.ts`). The call itself still
  comes whole, as `LLMToolCall`, and it alone is the call: the input events are display only (a host
  shows a call being written) and never parsed. They do not count as the model's output having
  started: the loop retries a stream cut mid input (`withProviderRetries`), OpenCode Go reroutes one
  (`streamWithReroute`), and the harness redoes such a step rather than continuing an empty partial
  (`eventStartsOutput`, `loop/collect.ts`). The first-event deadline counts them. The
  context-overflow retry counts them unless its host supplies `onRetry` to clear provisional inputs.
  A response read whole (JSON, not a stream) streams none.
- Streaming providers emit one `LLMHeartbeat` (tag `Heartbeat`, no fields) for a body read that
  produced no other event (a `ping`, an SSE comment, an empty, ignored or unknown frame, part of
  one), never more than one per read and none for a read with events (`bodyChunkEvents`,
  `src/providers/heartbeat-internal.ts`; a new streaming provider must use it too). It is never
  output: `toLlmEvent` emits no agent event, the accumulator and the step's kept events skip it, and
  every "has the stream started" check ignores it through the one exported predicate,
  `isLlmHeartbeat` (`loop/llm-event.ts`; never the tag by hand, so a new wrapper cannot forget it):
  `withProviderRetries`, the first-event deadline (which passes it through unheld), Go's
  `streamWithReroute`, the pool's failover, the Cloudflare Codex WS fallback, conformance `tagsOf`;
  `llmEventStartsOutput` lists it in its exhaustive match. Bodies are decoded by `decodeBodyReads`,
  which tells the decoder's final flush (a cut multi-byte character) from a read, so the flush makes
  no heartbeat. Its reader is `withStreamLivenessDeadline` (`loop/stream-liveness-deadline.ts`):
  each pull is timed (`Stream.transformPull` + `Effect.timeoutOrElse`) over the provider's stream
  wrapped in `Stream.unwrap`, so building and acquiring it (a `Stream.fromPull` does its work there)
  is inside the first timed pull, and the consumer's time never counts; a silent pull fails
  retryable `provider_error`, `responseIssue: 'connection_idle'`. Once a `Usage` (or any event but
  streamed input and keepalives) reached the loop, the loop does not retry it; before that it is
  eligible for the loop's configured retry (Messages send `Usage` at `message_start`, but
  `withFirstEventDeadline` holds it back before the first output), so docs state that rule and say
  hosts retry the step themselves; never "never retried". It goes closest to the provider: a
  decorator around it may hold events back (the first-event deadline holds pre-output `Usage`).
  Provider tests that assert model events filter keepalives (`withoutHeartbeats`,
  `test/providers/heartbeat.ts`; chunking decides how many), and conformance `tagsOf` drops them;
  `test/providers/heartbeat.test.ts` pins them per protocol.
- Provider wire fixtures live under `src/providers/<vendor>/conformance/`; only agent `src` code
  there may import `@yolk-sdk/conformance/*` (tests may import it). The rule is stated once in
  `patterns/PACKAGE_ARCHITECTURE.md` (Dependency Direction) and boundary-enforced.
  `providers/vercel/conformance` exports verified live Gateway recordings (`evidence: 'verified'`,
  `account: 'synthetic'`, recorded 2026-09-30; the DeepSeek one with the default reasoning model
  `deepseek/deepseek-v4.1-flash`) for plain text, DeepSeek-style reasoning, split tool-call deltas,
  and an error envelope; `pnpm conformance:gateway --live --owner-approved --account <label>`
  (synthetic, non-identifying label) is the only path that may re-record them: it runs the Gateway
  conformance cases live through the wire recorder and writes nothing unless the new fixtures pass
  the same cases on replay, so new wire claims belong in `cases.ts`, not the script. Re-recording
  also means updating `liveObservation` (account and date) in `cases.ts` by hand: the script does
  not touch it, and the tests require each case's `observed` to match its fixtures' `account` and
  `recordedAt`. Fixture prompts and labels stay synthetic: no credentials, customer data, or private
  references. Gateway streaming tests replay these fixtures through `ReplayHttpClient` instead of
  hand-written SSE.
- `providers/vercel/conformance/cases.ts` defines four `read` Gateway conformance cases (plain text,
  DeepSeek reasoning order, tool-call delta assembly, error envelope) that need only `HttpClient` +
  `VercelAiGatewayConformanceConfig`, assert claims from `LLMProvider` events (never the replay
  ledger, which exists only under replay), carry `observed` from the owner-approved live probe that
  recorded the fixtures (`synthetic`, 2026-09-30), and are run through
  `@yolk-sdk/conformance/runner` in `test/providers/vercel/ai-gateway-conformance-cases.test.ts`
  with disagreement drills.
- `providers/openai/conformance` mirrors it for the generic OpenAI-compatible chat provider
  (`makeOpenAiProviderLayer`, default endpoint and `max_completion_tokens`) against OpenAI Chat
  Completions: seven synthetic fixtures and seven `read` cases (streamed plain text, tool-call delta
  assembly, the error envelope, non-streamed JSON plain text, and for the reasoning model
  `models.reasoning`: `reasoning_effort` sent with streamed and JSON usage counting reasoning tokens
  and no reasoning text, and the `max_tokens` rejection, a non-retryable 400
  `unsupported_parameter`) that need only `HttpClient` + `OpenAiConformanceConfig` (required:
  `models.reasoning`, `reasoningMaxCompletionTokens`, `reasoningEffort`). Claims must hold live too
  (no delta counts; the error case rejects 401/403 and `auth`; the reasoning cases need a positive
  reasoning token count, so the probe refuses `minimal`).
  `pnpm conformance:openai --live --owner-approved --account <label>` (needs `OPENAI_API_KEY`) is
  the only path that may replace the fixtures, with the same replay-verified write gate. Tests:
  `test/providers/openai/openai-chat-conformance-cases.test.ts` (replay, ledger request claims,
  drills over parsed SSE/JSON).
- `providers/anthropic/conformance` covers Anthropic Messages with five synthetic fixtures and five
  `read` cases (streamed plain text without thinking, forced
  `tool_choice: { type: 'tool', disable_parallel_tool_use: true }` input-fragment assembly, thinking
  before text, the 404 error envelope, and `stop_reason: max_tokens` as a non-retryable
  `invalid_response` without `Done`) that need only `HttpClient` + `AnthropicConformanceConfig`.
  They run native Messages through the same private layer OpenCode Go `messages` uses
  (`anthropic-messages-provider-internal.ts`, identity `anthropic_messages`, `x-api-key`, default
  `https://api.anthropic.com/v1/messages`), not the Claude subscription provider (OAuth-only,
  subscription fingerprint); `tool_choice` and `thinking` go through that layer's internal
  `extraBody` (lowered fields win; OpenCode Go never sets it). The native layer surfaces the
  envelope `error.type` as `providerCode` (the Claude rule: `error.details.error_code`, then `type`,
  then `code`), so besides status 404, not `auth`, non-retryable, `providerCode: 'not_found_error'`,
  and a sanitized message, the error case wraps its own `HttpClient` (conformance-local; the
  provider is unchanged) to read the 404 body and requires the whole envelope
  `{ type: 'error', error: { type: 'not_found_error', message } }`.
  `pnpm conformance:anthropic --live --owner-approved --account <label>` (needs `ANTHROPIC_API_KEY`,
  a native API key) is the only path that may replace the fixtures, with the same replay-verified
  write gate; thinking signatures and `redacted_thinking` `data` are redacted in text chunks only
  (never re-chunked), and a value left in a base64 chunk or split across chunks, a non-string value,
  or a repeated key refuses the write (checked on every occurrence in the reassembled wire, never
  through `JSON.parse`), as does any SSE `data:` payload or body the member scanner cannot fully
  scan (only `[DONE]` is exempt). Tests:
  `test/providers/anthropic/anthropic-messages-conformance-cases.test.ts` (replay, ledger request
  claims, drills over parsed SSE).
- The Responses-based subscription providers share one conformance case shape, built by the private
  `providers/openai/conformance/responses-cases-internal.ts` (inside a conformance directory, so it
  may import `@yolk-sdk/conformance/*`). `providers/openai/conformance` adds four Codex cases
  (`openai.codex.stream.*`) through the public `makeOpenAiCodexProviderLayer` (default
  `https://chatgpt.com/backend-api/codex/responses`), and `providers/xai/conformance` (the
  vendor-owned home for Grok, since the Grok provider lives under `providers/xai`) adds four Grok
  cases (`xai.grok.stream.*`) through the public `makeXAiGrokProviderLayer` (default CLI proxy, host
  `clientVersion`, `maxOutputTokens`); each has four synthetic unverified fixtures and needs only
  `HttpClient` + `OpenAiCodexConformanceConfig` / `XAiGrokConformanceConfig` (OAuth token, models,
  and for Grok the client version and output limit). Cases: streamed plain text (text, one
  Done(stop), Usage), `function_call` argument assembly (at least one call, all `lookup_weather`
  with distinct ids and a non-empty `city`, one Done(tool_use); the providers cannot force
  `tool_choice`, so no exactly-one claim; the providers read only completed items, so the case also
  tees the body and requires the `response.function_call_arguments.delta` fragments joined per
  `item_id` to equal every completed copy's `arguments`, with no fragment-count claim), the
  unknown-model error (non-retryable 400/404, not `auth`, status-only message, and a JSON error body
  with a message read by a conformance-local `HttpClient` wrapper), and the terminal event (the
  success body, teed chunk for chunk by that wrapper, ends with exactly one `response.completed`
  whose status is `completed`). Tests replay both families with ledger request claims (Codex:
  `originator`, reasoning `{ effort: 'low', summary: 'auto' }`, never `max_output_tokens`; Grok:
  `X-XAI-Token-Auth`, model override, client version, `max_output_tokens`, no `reasoning`) and
  structural drills that pin Grok's required terminal event and Codex's EOF-completion compatibility
  (`test/providers/responses-conformance-cases.test.ts`). `pnpm conformance:codex` /
  `pnpm conformance:grok` are dry-run probes; live runs need subscription OAuth tokens
  (`OPENAI_CODEX_ACCESS_TOKEN`, optional `OPENAI_CODEX_ACCOUNT_ID`; `XAI_GROK_ACCESS_TOKEN` plus
  `--client-version`), the repository owner's approval (`--owner-approved`; `--live` is refused
  whenever `CI` is set to any non-empty value, `0` and `false` included), and the same
  replay-verified write gate.
- `providers/opencode/conformance` covers OpenCode Go through the public
  `makeOpenCodeGoProviderLayer` and `fetchOpenCodeGoSubscriptionUsage` (default
  `https://opencode.ai/inference/go/v1`): five synthetic unverified fixtures and five `read` cases
  needing only `HttpClient` + `OpenCodeGoConformanceConfig` (redacted API key, positive
  `maxOutputTokens`, one model id per protocol; the defaults `synthetic-go-*` are placeholders).
  Streamed plain text per protocol (`chat-completions`: Bearer, `max_tokens`,
  `stream_options.include_usage`; `messages`: `x-api-key`, `anthropic-version`, no OAuth
  fingerprint, required `message_stop`; `responses`: Bearer, `max_output_tokens`, required
  `response.completed`) claims text, one Done(stop), and Usage;
  `opencode.go.responses.stream.commentary-replay` reads the request at its own `HttpClient`
  boundary and requires the replayed turn in order (user, assistant text with `phase: "commentary"`,
  `function_call`, `function_call_output` with the same `call_id`, no other phase) and an accepted
  stream with one Done; `opencode.go.usage.snapshot` is the Go usage case below. Tests:
  `test/providers/opencode/go-conformance-cases.test.ts` (replay, ledger request claims, structural
  drills). `pnpm conformance:opencode` is a dry-run probe; live runs need `OPENCODE_API_KEY`,
  `--owner-approved`, `--account`, and real Go model ids for every protocol (`--chat-model`,
  `--messages-model`, `--responses-model`), are refused whenever `CI` is non-empty, and use the same
  fail-closed redaction (`scripts/fixture-probe-internal.ts`) and replay-verified write gate.
- Subscription-usage cases share one shape (private
  `providers/openai/conformance/subscription-usage-cases-internal.ts`):
  `anthropic.claude.usage.snapshot` (`providers/anthropic/conformance`,
  `AnthropicClaudeUsageConformanceConfig`), `openai.codex.usage.snapshot`
  (`providers/openai/conformance`, `OpenAiCodexUsageConformanceConfig`, token with `accountId`),
  `xai.grok.usage.snapshot` (`providers/xai/conformance`, `XAiGrokUsageConformanceConfig` with the
  real `xAiUserId` and truthful `clientVersion`), and `opencode.go.usage.snapshot`, each exported
  apart from the model-route case arrays (`*UsageConformanceCases` / `*UsageConformanceFixtures`).
  Each calls the public fetcher at its default URL and requires the vendor provider id, at least one
  window with distinct known ids in vendor order, and, from the raw body read at its own
  `HttpClient` boundary by a case-local reader, one window per wire window with a valid percentage
  with the same id, percentage, and reset instant (none fabricated, none dropped); Claude's case
  also accepts model-scoped `seven-day-<model>` windows after the known ones
  (`scopedWindowIdPrefix`) and checks their `models`. Tests:
  `test/providers/subscription-usage-conformance-cases.test.ts` (replay, ledger request claims,
  structural drills, and tampered-snapshot drills).
  `pnpm conformance:usage --family claude|codex|grok` is a dry-run probe (live:
  `ANTHROPIC_CLAUDE_ACCESS_TOKEN`; `OPENAI_CODEX_ACCESS_TOKEN` + `OPENAI_CODEX_ACCOUNT_ID`;
  `XAI_GROK_ACCESS_TOKEN` + `XAI_GROK_USER_ID` + `--client-version`; owner approval, never in CI,
  account identifiers redacted fail-closed); Go usage is recorded by `pnpm conformance:opencode`.
- `@yolk-sdk/agent/classification` is the provider-neutral classifier model contract
  (`docs/adr/0003-classifier-models.md`): Effect Schemas for questions (`boolean`, `choice` with
  2-255 options, `score` with 2-10 levels), answers, `ClassificationRequest` (`state` is a string,
  JSON object, or JSON array; an array is one state), `ClassificationResult`, usage, the
  `ClassifierModel` service, the typed `classify` helper (a choice answer's `choice` is the union of
  its option keys), and typed errors. It never imports Node, React, or provider code
  (boundary-enforced, relative paths included). Every answer is checked against its question through
  the shared `decodeClassifierAnswers` (missing, unexpected, type mismatch, non-finite or
  out-of-range probability/confidence, unknown choice: typed `ClassificationResponseInvalid` keeping
  the billed `usage`); probabilities are kept as returned, never renormalized. Use "classifier"
  names everywhere; "evaluation" is only the AI Gateway wire name. Classification is a read; host
  policy owns authorization.
- `providers/vercel/ai-gateway-classifier` calls AI Gateway `POST {baseUrl}/v1/evaluate` (default
  `https://ai-gateway.vercel.sh`, model `typesafe-ai/jev`) with the shared Gateway credential config
  (`ai-gateway-credential-internal.ts`: `AI_GATEWAY_API_KEY`, else `VERCEL_OIDC_TOKEN`, redacted).
  It passes `providerOptions` through unchanged, maps `providerMetadata.gateway.cost` (decimal US
  dollars) to `usage.costUsd`, keeps `x-ai-gateway-evaluation-fallback-*` headers in
  `providerMetadata.evaluationFallbackHeaders`, and reads `choice`/`score` confidence from the
  answer or, when absent there, `providerMetadata.typesafe.confidence[questionId]` (the live Gateway
  sends both; confirmed 2026-10-02). Non-2xx answers become `ClassificationProviderError` with a
  status-only message, classified from the status and the Gateway `error_type` (or OpenAI-style
  `error.type`/`error.code`); never copy body text or credentials into errors. It retries 408, 429,
  5xx, and transport failures (no status, kind `network`) up to `maxRetries` (config, default 2)
  through an Effect `Schedule` with full-jitter exponential backoff (base 250 ms, cap 4 s, `Random`)
  or `Retry-After`/`retry-after-ms` capped at 10 s (HTTP dates read against `Clock`, passed as
  `nowMs` to `classifyProviderFailure`); never other 4xx or `ClassificationResponseInvalid` (decode
  failures). The final error is the last attempt's, unchanged. Chat providers leave retries to the
  loop; the classifier owns them because it has no loop. Tests drive delays with `TestClock`
  (`it.effect`), so tests of failing statuses set `maxRetries: 0` or advance the clock.
- `providers/vercel/conformance` also exports four classifier `read` cases
  (`vercel-ai-gateway.classify.{boolean,choice,score,error-envelope}`, config
  `VercelAiGatewayClassifierConformanceConfig`) and their synthetic unverified fixtures, apart from
  the chat arrays (`vercelAiGatewayClassifierConformanceCases` /
  `vercelAiGatewayClassifierConformanceFixtures`), so the verified chat suite and
  `pnpm conformance:gateway` are unchanged. No case is observed live yet; the live probe that would
  record them is not wired. Claims must hold live (score claims a value in the zero-based level
  range; live scores are probability-weighted and may be fractional). Tests:
  `test/providers/vercel/ai-gateway-classifier-conformance-cases.test.ts` (replay, ledger request
  claims, drills).
- Subscription-usage adapters expose best-effort snapshots from private provider endpoints. Each
  fetcher defaults to its exported URL constant and accepts an optional `url` override for trusted
  proxies or local emulators only (the credential is sent there). They accept fresh host-owned
  credentials (`OAuthAccessToken` for Claude/Codex/Grok, a redacted API key for OpenCode Go) and an
  Effect `HttpClient`, force manual Fetch redirect handling, and reject non-2xx redirects; hosts own
  polling, persistence, stale-data rules, labels, alerts, billing interpretation, and UI. Grok usage
  additionally requires the actual authenticated xAI `user_id` and a truthful host client version as
  explicit options; never infer `x-userid` from generic `OAuthAccessToken.accountId` or impersonate
  an official Grok version.
- Client depends on protocol + Effect HTTP/Stream. HTTP helpers are runtime-portable; attachment
  helpers require `Blob`/`File` and may use `FileReader`, while Cloudflare WebSocket transport
  constructs the global `WebSocket` when its stream runs. Browser globals are never read at import
  time.
- `makeWebSocketVoiceTransport` needs a host `Socket.WebSocketConstructor` layer.
- `voice/browser` is the only WebRTC-using area; it accesses browser globals lazily at transport
  creation, never at import time, and exposes a `WebRtcVoiceRuntime` seam for fakes. Client
  attachment/WebSocket helpers also use browser APIs as described above.
- Voice tools execute server-side only: the client `makeVoiceController` forwards provider tool
  calls to a host endpoint (`VoiceSessionToolCallRequest` in, `VoiceToolCallOutcome` out);
  `handleVoiceToolCall` applies `ToolDef.approval` policy before the executor and never runs
  approval-gated tools without a matching approved response.
- Voice HITL supports tool approval only in v1; question, generalized input, and action-backed
  interaction tools are denied, and `submitHitlResponse` ignores all three response types.
- If a voice session ends while awaiting approval, the approval stays pending host-side and the
  event stream completes; durable resume is host/session-log policy.
- One-shot speech contracts live in voice: `VoiceSpeechSynthesizer`, `VoiceTranscriber`,
  `VoiceSpeechRequest`, and `speechResultToAudioPart`. `VoiceSpeechRequest.instructions` is
  delivery-style steering only (tone, pacing), not model-visible content instructions.
- `providers/openai/speech` is host/server integration: it requires runtime `FormData`/`Blob`, an
  Effect `HttpClient`, and a secret API key. Do not invoke it directly from browsers.
- `projectVoiceEvent` keeps assistant drafts per segment key (`itemId`, falling back to
  `responseId`): a delta for a new segment flushes the previous draft, and finals for
  already-flushed keys project nothing. Providers emit transcript finals per output item, duplicate
  final event families, and back-to-back responses; response-level keying wipes later items of the
  same response, key-less/global drafts concatenate or duplicate.
- `voiceSeedTextsFromMessages` seeds visible text only; pass `{ includeAuthors: true }` to prefix
  user seeds with author display names for multi-user transcripts (assistant seeds never carry
  names).
- Segment finals with empty transcripts keep the streamed draft text (truncated/interrupted segments
  must never lose text the user already heard).
- Voice session logs are host-persisted: `VoiceSessionLogState` is the versioned serializable fold
  state and `foldStoredVoiceEvents` is the pure, replay-safe batch fold; hosts run it inside their
  storage transaction and append the returned messages. Bump `VOICE_SESSION_LOG_STATE_VERSION` on
  breaking state-shape changes.
- Tool lifecycle events use deterministic per-call ids (`voiceToolEventId`); `storedVoiceToolEvents`
  splits requested batches per call and `storedToolEventsFromOutcome` lets tool endpoints log
  server-witnessed activity that dedupes against client outbox replays.
- `makeVoiceEventOutbox` (and the `useYolkVoice` `eventLog` option) is client transport mechanics
  only: at-least-once batching with boundary flushes and a scope-close drain; hosts own the flush
  endpoint, auth, and storage, and should flush with keepalive-capable transport.
- `@yolk-sdk/agent/tools` owns the domain-free `subagent` tool contract for subagents; host apps
  provide subagent execution, available model/reasoning choices, prompts, provider layers, and tool
  policy. Optional subagent runtime selections inherit host settings when omitted.
- `@yolk-sdk/agent/tools` owns the domain-free `question` HITL tool contract; loop intercepts
  enabled questions before executor dispatch. If omitted from `tools`, even
  provider-emitted/replayed questions return unavailable results without HITL or executor dispatch.
- `@yolk-sdk/agent/tools` exposes `makeTool` for Effect-Schema-backed registrations; avoid
  hand-written JSON Schema when validation schema can be the source of truth.
- Files (ADR 0009): tools that yield bytes emit `FilePart` (`filePartFromBytes`);
  `resolveTools({ files })` captures every executed result in `runRegistration` (direct, nested,
  staged) before the ledger, so the ledger, transcript and scripts only hold `fileId`s and
  `ToolResult.files`. Providers lower `FilePart` to its label only (`filePartText`), never as an
  attachment; inline `File` bytes without a store become a `File` part with an `Omitted { reason }`
  source (`FileSource`, `FilePart` only), lowered as the "not captured" label. Inline
  image/document/audio parts keep their source (the model still sees them) and are followed by a
  `File` part with their `Ref`. Labels are never plain `TextPart`s (ADR 0013), and capture is
  idempotent: a viewable part already followed by a `File` part (`Ref` or `Omitted`, same MIME type)
  is left alone. The ledger keeps `files` through every reduction.
- Typed tool results (ADR 0013, `protocol/tool-output.ts`): `FileBytes` (`view?` shows the model the
  image/audio/document) and `FileStored` (a file the host already wrote to the store, no bytes;
  `view?` shows the model a media part whose source is a `Ref` to its `fileId`, once verified, which
  the host's attachment resolver turns into what the provider reads; `makeToolFileCapture` checks it
  with `store.head` only, never `put`/`read`, and answers the `FileRef` its bytes would get, else
  `FileUnavailable` `not found` (malformed id, `None`, `not_found`, another file's descriptor: the
  store's scope is the authorization) or `size mismatch`; capture and `capturedFileParts` switch on
  `_tag`, never the class, so another package copy's files still work, while the `ToolFile`
  declaration keeps its class check; ADR 0013 "Stored files"), together `ToolFileOutput`, the
  `ToolFile` field schema (encoded `FileRef | FileUnavailable`, decoding forbidden),
  `ToolFileCapture` (ambient service, receives both variants; `resolveTools` provides
  `makeToolFileCapture(files)` around every registration's `execute`, a store-less one without
  `files`, so nested resolutions never inherit a store), `encodeToolOutput` (records captures; only
  file values present in the final encoding count), `typedToolResult` (encoded `structuredContent`,
  `files` derived from file fields, default content `toolOutputText`: a string as is, else compact
  JSON with file fields lowered to labels), and `toolFileJsonSchemaDefinitions` (the canonical
  `$defs`, pinned against the lowering by `test/tools/typed-output.test.ts`). `FileStoreApi` is
  scope-bound and host-owned; `@yolk-sdk/files` ships the object-storage store and the tools, and
  the agent package never imports it.
- Model-produced tool/interaction/input call arguments decode through `Schema.toCodecJson(schema)`
  (`tools/arguments.ts` `decodeToolArguments`; the loop `question` decode uses the codec directly
  because loop cannot import tools), matching the advertised `ToolDef.parameters`, with
  `onExcessProperty: 'error'` because objects are advertised closed (never silently strip a key the
  model believes it set); non-finite decoded numbers are validation errors. `resolveTools` is the
  single boundary that drops `null` only on declared optional properties whose own schema rejects
  `null` (`omitNullOptionalToolArguments`; never undeclared keys, so it cannot lose meaning) for
  every registration, including raw/MCP, background business calls, and interaction/input
  `validateCall`; receipts and approvals keep the original call. User responses, results, and
  persistence keep their own decoders. See `patterns/AI_TOOL_SCHEMAS.md#tool-arguments`.
- Argument validation errors are model-facing: append `withToolArgumentsErrorHint`
  (`protocol/tool-argument-hints.ts`, re-exported from `@yolk-sdk/agent/tools`) so unknown keys are
  named with the allowed keys, and a number or boolean sent as a JSON string is named with the
  literal to send; the loop uses it for `question` and interaction/input call errors. Effect issues
  carry no input without `reportInput` (which would also print rejected values in the error text),
  so `decodeToolArguments` and the loop `question` decode record the rejected arguments per error
  (`recordToolArgumentsInput`, a `WeakMap`); the wrong-type line exists only for errors they
  produced. It reads the wire (encoded) side and never claims a type for a string the schema, or
  another tried union member, could take. `makeTool` separately appends `containerArgumentHint`
  after default or custom messages for strings in container fields.
- `ModelVisibleToolError` is for recoverable, model-visible tool failures; `makeTool` returns
  `ToolResult.isError` with structured `{ type, tool, reason, message, code?, details? }` content.
  `code` is the tool's own machine-readable code; code mode scripts get it as `error.code`.
- `makeInputTool` owns original call/response schema validation; hosts pass `ResolvedToolSet.inputs`
  into loop/runtime configs alongside serializable `ToolDef.input` metadata. Inputs collect JSON
  data, never authorize actions or directly execute. Missing handlers and approval/background
  combinations fail closed. Keep the first valid submission/cancellation on replay while allowing
  corrections after invalid attempts.
- `makeInteractionTool` is opt-in action-backed HITL, not an input or permission. Hosts authenticate
  and atomically accept one immutable slot across all actions/cancellation in the active
  session/run/generation before SDK execution. Pass both `ResolvedToolSet.interactions` and
  `interactionHost` to loop/runtime configs; direct durable preflight first loads
  `loadInteractionReceipts` and supplies `interactionReceipts`. `prepareToolBatch` never reads
  receipts, claims, or dispatches; interaction call validators may read host storage (the plan
  review reads the plan store) and an `InteractionHostError` from them fails the batch with
  `ToolError` `unavailable`. `claim(ref)` only advances existing accepted records; neither raw
  responses nor IDs/brands grant authority. Replay settled receipts before current schemas/actions;
  missing handlers cannot start work. JSON-changing transforms/defaults are unsupported. Escaped
  post-dispatch errors are unknown, not definite failure; preserve defects/interruption and never
  take over started slots. `InteractionSubmitted` stays active and local submit must not synthesize
  acceptance. See `patterns/AGENT_HITL.md` and the generic fake host in
  `test/tools/interaction-host.ts`.
- Tool approval is host-enforced policy on normal tools, not a model-callable permission tool; v1
  approvals are per-call, no persistent allow-always rules.
- Use `EmptyToolParams` for no-arg `makeTool` tools instead of `Schema.Struct({})` when author
  intent is no parameters.
- v1 subagents may use normal tools but must not receive the `subagent` tool recursively unless a
  future explicit capability enables it.
- The `subagent` registration is `access: 'read'`, but `defaultToolLedgerPolicy` ledgers it by name:
  a re-executed step would otherwise re-run the whole child turn, whose tool calls get fresh ids
  (fresh ledger keys). `makeSubagentToolRegistration` forwards `idempotencyKey` to
  `SubagentExecutionInput`. Hosts with their own delegation tools must add them through
  `isLedgered`.
- Protocol owns `SubagentStarted`/`SubagentCompleted` and `makeSubagentTurnId`; loop emits lifecycle
  events around `subagent` calls while preserving generic tool lifecycle as the source of truth.

## Protocol/loop rules

- `AgentReasoningEffort` is protocol-only request config (`none`, `minimal`, `low`, `medium`,
  `high`, `xhigh`, `max`); app/provider layers choose and pass through values. Widening it is a
  public change: every adapter decides each value (`anthropicEffortLowering` is a full record so a
  new value must choose).
- Anthropic Messages (Claude, OpenCode Go `messages`) lowers `low`, `medium`, `high`, `xhigh`, and
  `max` to `output_config.effort`; omits `minimal` and an absent effort (Anthropic has no such value
  and must not receive an empty output config); rejects `none` with a `validation_error` `LLMError`
  before HTTP (omitting it would leave the model's default effort, which reasons).
- OpenAI Chat Completions (`makeOpenAiProviderLayer`) sends every effort in
  `reasoningEffortFormat`'s field. Without a format it defaults to `reasoning-effort` only on the
  native endpoint (no `chatCompletionsUrl`, or a URL whose origin is `https://api.openai.com` and
  path `/v1/chat/completions`, one trailing slash and any query ignored; unparseable URLs and Azure
  are not native: `isNativeOpenAiChatCompletionsUrl`, `openAiReasoningEffortFormat`); on any other
  endpoint, and in `toOpenAiRequestBody` without a format, a request with an effort fails
  `validation_error` before attachment I/O, never dropping it silently.
  `reasoningEffortFormat: 'omit'` is the explicit opt-out: never sent, never fails, and reserves no
  `extraBody` key. Gateway and Go chat always set a format. Responses adapters (Codex, Grok, Go
  `responses`) pass every effort through as `reasoning.effort`.
- Anthropic tool schemas require a provider compatibility projection because Claude subscription
  OAuth rejects valid JSON Schema constructs that Effect Schema can emit, including `anyOf`,
  `oneOf`, `allOf`, and tuple-only `prefixItems`. The projection is model guidance only: preserve
  the original Effect Schema as the execution validator, recursively remove unsupported constructs
  only in schema positions, keep literal data (`enum`, `const`, defaults, examples) opaque, and
  widen unrepresentable constraints rather than narrowing the set of originally valid calls. The one
  narrowing: on non-required properties (inline, or through a `$ref` to a root definition, copied
  and never edited) it drops `null` members marked `toolJsonSchemaOmittedNullComment`, which
  `tools/omitted-null.ts` puts only on the `null` the JSON codec adds for `Schema.optional(X)` ("not
  sent"); never infer that from unmarked JSON, whose `null` may mean "clear". The marker value is a
  stable wire contract. Every other provider adapter in this package strips it with
  `withoutToolJsonSchemaOmittedNullMarker` (`protocol/tool-json-schema-marker.ts`) before sending
  (`openAiRealtimeToolParameters` included); new in-package adapters must too. The Claude projection
  normalizes every property exactly once, against its declaring object's `required`; never normalize
  merged union properties again. `outputSchema` keeps the marker; HITL response schemas are lowered
  without it (`responseJsonSchemaFromSchema`). See `patterns/AI_TOOL_SCHEMAS.md`.
- `AgentMessage` envelope fields are optional: `createdAtMs`, `author.displayName`, and JSON
  `annotations`; preserve them through protocol round-trips. They are model-visible on `User` and
  `ToolResult` messages only: provider lowering renders them there via `messageContextText` +
  `prependMessageContextToContent` (context only, not instructions), and never into an assistant
  turn, which is exactly what the model wrote (ADR 0023: the model imitated rendered annotations). A
  cut answer is the typed `AssistantAgentMessage.interrupted`, never an annotation.
- Notes (ADR 0023, `protocol/note.ts`): `NoteMessage` (tag `Note`) is content from someone other
  than the owner or the agent (`from`: `Subagent`, `Agent`, `Parent`, `Schedule`, `App`). Owner
  input is `User` and nothing else: never treat a note as one, and never add a note marker to `User`
  instead. Every provider lowers a note as a user-role turn holding one closed tag per kind (escaped
  attributes, only a closing-tag `<` escaped in bodies; never `developer`/`system`): `noteText` for
  a string note, else `noteContentBlocks` over its own lowered blocks, so text it makes from
  documents and file labels is escaped with the body (escaping runs over the body's text joined, a
  `</` split across parts included). Before lowering, `providerTranscriptMessages` moves notes that
  arrived among an assistant turn's tool results after the last one and adds the interruption
  notice; a new provider must call both. Anthropic and Chat Completions drop an assistant turn that
  lowers to nothing (an answer cut before any output). A note stays in a tool-result window
  (`staysInToolResultWindow`) but is no result. `hop` and `annotations` on a note are never
  model-visible. Compaction attributes notes with `noteSourceLabel`. Tests:
  `test/protocol/note.test.ts`, `test/providers/note-lowering.test.ts`,
  `test/chat/chat-notes.test.ts`, `test/compaction/compaction-notes.test.ts`,
  `test/loop/notes.test.ts`.
- `Content = string | ContentPart[]`; parts include text, image, document, and audio. Media parts
  carry `InlineBase64`, `Url`, or host-owned `Ref` sources. Use protocol helpers (non-exhaustive:
  source factories, text/preview/parts, emptiness/append, hydration, document inference, attachment
  accessors) instead of app-local duplication.
- `resolveMessageAttachmentSources` / `resolveMessagesAttachmentSources` reuse content resolution
  across user, assistant text, nested provider tool results, and host tool results; opaque
  tool/provider payloads stay untouched. Resolution does not add vendor media capabilities. For
  fresh signing, hosts put resolution inside overflow retry (retry → resolve → transport), not
  solely in a `ContextTransformer`; compaction and durable history keep refs.
- OpenAI Codex lowering preserves text, image, and document `ToolResultMessage` content as native
  function output blocks. Anthropic Claude preserves text, images, inline text documents, and
  URL/base64 PDFs as nested tool-result blocks. Audio and unresolved `Ref` sources remain
  unsupported.
- Keep semantic `ImagePart`/`DocumentPart`/`AudioPart` over generic file parts; capability checks,
  provider lowering, validation, and UI rendering branch by media kind. Add generic file content
  only when arbitrary non-media files become first-class.
- `AgentModelCapabilities` is protocol-only; app/provider config chooses input media support, and
  loop rejects unsupported input before provider calls.
- Loop stays stateless: no persistence, sessions, WebSockets/SSE, compaction policy, app context, or
  provider SDKs.
- Loop composition is four Layers (`LLMProvider`, `ToolExecutor`, `ContextTransformer`,
  `LoopConfig`) plus `run` / `runModelStep` / `runToolBatch`. Interception is decorating a service
  (`decorateLLMProvider`), not hooks. Durable hosts fold model-step streams with `collectModelStep`;
  its `ModelStepResult.usageUnavailable` (from a marked `LLMStreamEnd`, also on harness
  `Completed`/`Continue`) is what a tool running child model steps reports as
  `ToolResult.usageIncomplete`. Partial-failure collection (output-started, retained deltas, sink vs
  stream errors) is `collectModelStepAttempt`; `collectModelStep` remains the success-only wrapper.
- Model-produced text is untrusted input: `replaceLoneSurrogates` / `replaceLoneSurrogatesDeep` in
  protocol harden lone UTF-16 surrogates (unencodable UTF-8); provider request lowering and the
  realtime client codec apply them to outbound payloads. Storage-specific constraints (e.g. Postgres
  rejecting NUL) remain host sanitization policy.
- Provider adapters classify retryable failures, attach safe provider metadata, and normalize raw
  usage. Rebuild `LLMError` with explicit fields, not object spread: native Error's `cause` is
  non-enumerable on Effect 4, so `{ ...error }` silently loses the required typed cause and defects
  during Schema construction. `LLMUsage` events are additive deltas; convert vendor cumulative
  snapshots before emitting. Loop owns retry/usage aggregation. A stream that completes without the
  usage report its request asked for (chat SSE without the `include_usage` chunk; streamed Responses
  `response.completed` without `usage`; Codex EOF completion without `response.completed`, or an SSE
  `response.completed` whose `output` is missing or misses a required key and whose own `usage` is
  missing or does not decode (`recoverMissingFinalOutput` reads a `usage` that decodes; decided from
  the decode issue by `isMissingFinalOutputIssue`, a `MissingKey` whose path starts at `output`,
  never from the message; the parser recovers SSE and JSON alike, the Codex wrapper only names
  context-window errors; Grok pins the flag off; the JSON recovery stays unmarked); Messages/Claude
  `message_stop` without a `message_delta` output count) emits `LLMDone.usageUnavailable: true`,
  never a failure; the loop forwards it on `LLMStreamEnd`. Set it only where the request asked for
  usage and none (or not the final report) arrived; never add an event tag for missing usage. Any
  new `LLMEvent` or `AgentEvent` tag breaks hosts that match exhaustively: it needs the owner's
  approval and a minor changeset flagged breaking; `LLMHeartbeat` (`Heartbeat`, approved 2026-12-08,
  #519) and `NoteMessageEvent` (`NoteMessage`, approved 2026-12-09, ADR 0023) are such cases.
  Optional `LLMError.responseIssue` (protocol `AgentResponseIssue`, copied onto
  `AgentError.responseIssue` by `agentLoopErrorToAgentError`): `first_event_timeout` only from
  `withFirstEventDeadline`, `connection_idle` only from `withStreamLivenessDeadline`, and
  `missing_done` is set solely when a provider stream ends with zero `Done` events, by the kernel,
  or by a provider parser whose wire requires a terminal event that never came before any `Done`
  (Anthropic Messages, Claude included: no `message_stop`; Responses without EOF completion, Grok
  and Go `responses`: no `response.completed`, keeping `providerCode: 'incomplete_stream'`; Google
  Interactions: no `interaction.completed`, the same code), so direct provider consumers see it too.
  Codex's EOF completion emits a `Done`, so its cut streams never carry it. It stays
  `invalid_response` / `retryable: false`. Multiple `Done`, mismatched `Done`, content-filter,
  length, and max_tokens terminals must never set `missing_done`. Only `missing_done` drives
  incomplete-stream recovery. The Anthropic decoder sets separate issues for explicit stops,
  malformed responses and missing metadata. Widening the public issue union breaks exhaustive
  matches: list the new members in a minor changeset.
- Subscription quota exhaustion (ADR 0011): `ProviderErrorInfo.quotaResetsAtMs` is set only on
  `rate_limit` failures that signal an exhausted subscription quota, parsed by
  `providers/quota-reset-internal.ts` (Claude unified rate-limit headers of a `429`: rejected
  `5h`/`7d` resets, else the unified reset; model-scoped `7d_oi` and overage-only rejections carry
  none; Responses `429` bodies with `usage_limit_reached`). Resets in the past or more than a year
  ahead are dropped. Never derive it from `Retry-After` or message text, and never change retry
  behavior for it here; account pools (`@yolk-sdk/pool`) act on it. Claude usage reports window
  durations and model-scoped weekly limits (`limits[]` `weekly_scoped` → `seven-day-<model>`,
  `models: [<model>]`).
- Provider subscription usage is distinct from protocol `AgentUsage`: it reports consumer
  subscription allowance percentages and reset windows, not per-request token counts. Keep provider
  labels and alert eligibility in the host.
- `classifyProviderFailure` (`providers/provider-error.ts`) reads HTTP 429 as `rate_limit` before
  anything else (Google AI plan maps its own exhausted allowances), then decides the kind from
  structured fields: a `providerCode` (`error.type`/`code`) or `kindCodes` entry that names a kind
  (Claude/Messages report `details.error_code`, OpenAI-compatible envelopes `code`, and both also
  classify from `error.type`), then the HTTP status (408 is `network`). Free text (`message`,
  `body`) is the fallback only without a status (stream error events); with one it may name a
  non-retryable kind (Anthropic 400 "prompt is too long") or refine a retryable status (503 "service
  unavailable" → `overloaded`), never make a non-retryable status (4xx model errors, 401) retryable.
  Pass request values a provider echoes (`request.model`, the object `param` values via
  `echoedParamValues`, e.g. the Gateway's `param.modelId`; a string `param` is a parameter name and
  echoes nothing) as `echoedValues`, on HTTP errors and on Chat Completions, Responses and
  Messages/Claude in-stream error events alike (`ChatStreamContext.request.model`,
  `OpenAiResponsesProviderDescriptor.echoedValues` and `AnthropicResponseOptions.echoedValues`, set
  per request; the request-less public stream helpers pass none); values of three characters or more
  are removed before the text scan, which reads a JSON body as its decoded strings (keys and `param`
  left out) so escapes never hide an echo. Only the first 64 KiB of a body is scanned, and a body
  nesting deeper than 32 levels (checked in one non-recursive pass before decoding) is scanned as
  raw text, so a hostile body classifies by status instead of overflowing the stack. Tests:
  `test/providers/provider-error.test.ts`,
  `packages/emulators/test/provider-error-classification.test.ts`.
- Anthropic prompt-too-long signals normalize to non-retryable `context_overflow`; generic loop
  retry must not retry them. `makeContextOverflowRetryProvider` is the explicit exception and may
  compact and retry once per provider stream, only before published output. Shared overflow
  primitives (`applyOverflowCompaction`, `overflowCompactionMayRun`) do not persist transformer
  checkpoints. Durable persist-then-retry is a host/harness step; do not treat the silent in-process
  retry as that step.
- Anthropic `stop_reason: "max_tokens"` is a non-retryable `invalid_response` in JSON and SSE
  responses; never emit `LLMDone` or report normal completion for a truncated step.
- OpenAI-compatible JSON Chat Completions, including Vercel AI Gateway, treat
  `finish_reason: "length"` and `"content_filter"` as non-retryable `invalid_response`; never report
  truncated or filtered output as normal completion.
- Every Chat Completions parser rejection carries `provider` (`kind: 'invalid_response'`,
  `providerCode` from `openAiChatResponseIssues`, plus `stream` diagnostics when streamed); never
  add a provider-less `invalid_response` there, since hosts cannot tell which check failed. Codes
  are fixed literals naming the check, never upstream values; messages keep their existing text.
  `invalid_stream_chunk` adds `stream.invalidField` (`invalid-field-internal.ts`: the first rejected
  path in schema field names, `[]` for array items, non-identifier keys masked, plus the JSON type
  found there; never the value).
- Chat Completions with model IDs starting with `deepseek-` or `deepseek/deepseek-` may quote object
  and array arguments. `decodeQuotedContainers` runs after call assembly, before the transcript and
  dispatch. The shared `protocol/tool-argument-walk.ts` limits repair to declared fields accepting
  only objects, arrays and optionally `null`. Leave malformed values to validation; never echo them.
- Chat Completions schemas read `null` as absent in every optional field (stream chunks, tool-call
  deltas, `message.tool_calls`, `usage` and its details; OpenAI-compatible hosts send them).
  Required fields and `choices` stay strict: `choices: null` is no chat chunk and must not decode as
  an empty one. Missing ids or names still fail `invalid_tool_call` at the end of the stream.
- OpenAI-compatible chat, Vercel AI Gateway, Anthropic, and Grok providers require host-owned
  output-token limits; never infer model limits or add hidden fallbacks. ChatGPT subscription Codex
  does not expose or send an output-token limit because its endpoint rejects the vendor
  `max_output_tokens` field; the optional deprecated `maxOutputTokens` config field is ignored for
  compatibility.
- Vercel AI Gateway defaults to JSON Chat Completions; factory `streaming: true` opts into SSE and
  `reasoningContent: true` preserves compatible reasoning output and assistant replay (which spends
  input tokens). Both default to false. It uses the endpoint at
  `https://ai-gateway.vercel.sh/v1/chat/completions` and lowers the host limit to Gateway
  `max_tokens`. It forwards request `reasoningEffort` as `{ reasoning: { effort } }` by default;
  `reasoningEffortFormat: 'reasoning-effort'` sends the literal field instead (e.g. for
  DeepSeek-style hosts, with an optional `thinking` toggle merged into the request body); `'omit'`
  never sends it and never fails. Hosts must offer only efforts supported by the selected model.
  Model ids remain opaque `provider/model` strings; optional fallback models and provider routing
  are host policy. Routing is emitted under `providerOptions.gateway`, with official `sort` literals
  `cost`, `ttft`, and `tps`. Authentication accepts an AI Gateway API key or Vercel OIDC token as
  Bearer auth, required auth/content-negotiation headers override extras, and custom endpoint URLs
  are trusted credential-bearing proxies.
- OpenAI-compatible native PDF lowering covers user-message PDF parts and tool-result PDF
  attachments (lowered to labeled supplementary user content after the complete tool-result block,
  never between assistant tool calls and sibling results). Tool-result images and readable text
  documents use that same supplementary-user lowering. Other document formats, audio, and unresolved
  references fail before any network call. Generic chat opts in with `supportsPdfAttachments`;
  Gateway defaults it on and can disable it. URL-backed PDFs are fetched and buffered by the
  host-provided `HttpClient`, not by Gateway. Hosts authorize destinations and redirects, enforce
  streamed limits/timeouts, keep provider credentials off attachment requests, and sanitize logs;
  validated inline bytes avoid this transport boundary.
- The Grok subscription provider defaults to the fixed xAI CLI proxy, not the developer API-key
  origin. Every request sends Bearer auth, `X-XAI-Token-Auth: xai-grok-cli`, the selected model in
  `x-grok-model-override`, and the required host-owned `clientVersion` in `x-grok-client-version`
  because the proxy version-gates requests with HTTP 426; custom response URLs are trusted-proxy
  configuration because they receive the bearer.
- Google AI plan (`providers/google/ai-plan`, `ai-plan-provider`): Gemini on a user's Google AI
  Ultra plan through a host-supplied allowlisted Desktop client (`GoogleAiPlanClient`: the SDK ships
  no client credentials; PKCE, a pasted loopback callback whose `state` the host checks, refresh
  tokens DPoP-bound to a stored P-256 key; the device key and latest `DPoP-Nonce` live in
  `GoogleAiPlanCredential`, so hosts persist the credential whole after every refresh). The provider
  posts Interactions to `interactions:createPerUserQuota` with a bearer and the host's plain
  `<harness>/<semver>` `User-Agent`; private lowering/parser in `google/interactions-internal.ts`,
  Gemini tool-schema rewrite in `google/tool-schema-internal.ts`. Stateless: thoughts replay as
  `Signed` parts of provider `google_interactions` (`googleAiPlanReasoningReplayProvider`); a call's
  own signature is a `Signed` part (prefix `function_call:`) right before its `HostToolCall`, and a
  call with none gets `skip_thought_signature_validator` unless a signed step precedes it. A call
  signature that closes an open unsigned thought replays only the signature, not that thought's
  text. Interactions `incomplete` is non-retryable `invalid_response` (`max_output_tokens`); a body
  without `interaction.completed` fails `missing_done` (`incomplete_stream`), and the read ends at
  that frame. `requires_continuation` resumes with its token (bounded), only from a new checkpoint
  with no output after it, counted as OpenCode does (a step starting with content or a call, any
  delta, a call's stop; else `unsafe_continuation` or `continuation_without_progress`). One
  deliberate departure: OpenCode takes any token in the completed frame as fresh, Yolk only a
  different one, since resuming from a repeated checkpoint after output repeats it. Input usage
  comes from the first request, output summed, and `Done` is `usageUnavailable` when the first
  request reported no input count or any request no output count. Function arguments that are not an
  object fail `invalid_tool_arguments`; no `ToolCall` is emitted. `classifyGoogleAiPlanFailure` owns
  the plan codes: `plan_allowance_exhausted` (`rate_limit`, never retried; Google's longest
  structured delay of 5+ minutes as `retryAfterMs`, which a pool takes as the account's cooldown
  once it reaches the pool's quota floor, 30 minutes), `plan_not_eligible` (`auth`, only from
  Google's error envelope), `model_unavailable` and `region_unavailable` (`unknown`, so a pool does
  not cool the account down); a per-minute 429 stays a retryable `rate_limit`. Google's delays never
  become `quotaResetsAtMs`. In-stream errors read string, numeric and RPC status codes
  (`UNAVAILABLE` is `overloaded`; `code`, then `error_type`, then `status`), nullable fields, the
  content filter and invalid-output codes, and remove the echoed model. Gemini takes attachments
  inline only: `Url` image, audio and supported document sources are fetched through the host's
  `HttpClient` (no plan token sent) and inlined, at most `maxAttachmentBytes` each (default 20 MiB,
  past it non-retryable `validation_error`). Google allows plan requests up to 60 minutes: hosts
  keep their liveness and first-event deadlines that long: a cut request is retried only as the
  loop's rules allow, and each retry is a new billed request. Not ported from OpenCode: resuming a
  dropped connection from its last checkpoint. A port of OpenCode's Google AI plan provider plugin
  and its Google Interactions protocol.
- OpenCode Go exposes `providers/opencode/go-provider` with explicit host-selected
  `chat-completions`, `messages`, or `responses` protocol, opaque unprefixed API model IDs, redacted
  API key, and required positive `maxOutputTokens`. Default base is
  `https://opencode.ai/inference/go/v1`, the documented Go base (the earlier `/zen/go/v1` still
  answers); custom bases are trusted credential-bearing proxies. Chat uses JSON
  `max_tokens`/`reasoning_effort` and preserves provider `reasoning_content`; Messages uses native
  system/tool names and `x-api-key`, without Claude OAuth fingerprints; Responses uses Bearer auth
  and `max_output_tokens`. Responses parsing preserves output-item order for JSON fallback and
  completion-only SSE as well as streamed deltas; item text takes precedence over aggregate
  `output_text` when present. Responses replay preserves ordered text/`function_call` segments and
  tags only assistant text that precedes a later host `function_call` with `phase: commentary`;
  trailing and final-answer text omit phase. Required headers override case-insensitive extras. Go
  sanitizes streamed provider error text, and Messages/Responses require terminal events. Go pins
  `x-opencode-session` to one upstream server, so `makeOpenCodeGoProviderLayer` sends a request once
  more under `<session>.reroute` (the request `cacheKey`, else the host's `x-opencode-session` extra
  header, else the request's fresh `yolk-request-<uuid>`) when it fails `invalid_response` with a
  malformed-response code (`openAiChatResponseIssues`, `incomplete_stream`,
  `unexpected_content_type`) before emitting any event; never after an event, never for model
  decisions (`length`, `content_filter`, `max_tokens`), and never more than once. Go rewrites every
  error with provider metadata to `OpenCode Go <cause>`, plus `: returned <status>` for a failed
  HTTP response: Yolk's words only, never the protocol layer's text (a provider's echoed message can
  carry the prompt), so coded chat parser rejections lose the parser text there; `providerCode`
  carries the check, and the key and bearer tokens are redacted as a defence. JSON fallback requires
  a non-empty Messages `stop_reason` or Responses `status: completed`; incomplete JSON must not emit
  `Done`. Subscription-provider JSON compatibility remains unchanged.
- Go usage (`providers/opencode/usage`) uses `GET https://opencode.ai/inference/go/v1/usage` by
  default (optional trusted `url` override) with Bearer API key, not console cookies/OAuth.
  Normalize `usage.rolling/weekly/monthly` `{ percent, resetsAt }` to
  `five-hour`/`seven-day`/`monthly` (lengths 300 and 10080 minutes on the rolling windows only;
  `monthly` has none); trust provider reset instants, never infer calendar-month boundaries or fill
  missing windows with zero. The local reference checkout may lack this route: verified upstream
  implementation is `anomalyco/opencode` commit `9f8db119fcbd4999379129ac7734375ac23460fb`,
  `packages/console/app/src/routes/zen/go/v1/usage.ts`.
- Prompt caching is always on (`docs/adr/0008-prompt-caching.md`). Anthropic lowering places at most
  four `cache_control` breakpoints (last tool, native system prompt, conversation end, the message
  before the latest assistant turn); `LLMRequest.stepContext` goes after all of them and never into
  history. `LLMRequest.cacheKey` maps to each vendor's key/session header (`cacheKeyHeaders` on the
  private transports and as an opt-in on the public generic chat config); never send it to generic
  OpenAI-compatible endpoints by default. Header order everywhere: host extras, then cache-key
  headers, then required auth/protocol headers (Claude keeps its documented exception: extras may
  override its defaults). On Anthropic a changed `tool_choice` invalidates cached messages; prefer
  an instruction when a request should reuse a conversation's cache. Keep lowered prefixes
  byte-stable: no per-request randomness or reordering before the last breakpoint.
- Claude and native Go Messages share lowering/parser mechanics in
  `src/providers/anthropic-provider-internal.ts`; Claude's public wrapper preserves its existing
  typed API and default compatibility behavior. Native Messages disables OAuth system relocation,
  tool-name rewriting, and Claude-only schema projection. Messages `content_filter`, like
  `max_tokens`, is non-retryable `invalid_response`; frames after `message_stop` are ignored before
  JSON decoding. Both require the terminal event: a stream ending without `message_stop` (even after
  a `message_delta` stop reason, which is not terminal) never emits `Done` and fails non-retryable
  `invalid_response`; the failure, at `message_stop` or at the end of the stream, is the first of: a
  `max_tokens` or `content_filter` stop reason (the same `responseIssue`), an unsigned thinking
  block, a tool block whose input is not JSON (`invalidToolInput`), and only then, with none of
  them, `responseIssue: 'missing_done'`. Both reject an omitted JSON `stop_reason`; only Claude
  accepts null or blank (`requireJsonStopReason`). Keep this distinction. Claude tools carry
  `eager_input_streaming: true` (`anthropicToolEagerInputStreaming`: `eagerInputStreaming`, default
  on for Claude, off for native Messages, which accepts it on OpenCode Go but no host needs it,
  never for Sonnet 4.5, which rejects it), so their input is unvalidated: a tool block closing with
  input that is not JSON fails at the message end, like unsigned thinking, so a `max_tokens` or
  `content_filter` stop wins. Until then the stream goes on: a later valid sibling still emits its
  `LLMToolCall` (the loop's `ToolInputEnd`) before the step fails, and the failed step never
  executes it.
- Codex, Grok, and Go share the private OpenAI Responses lowering/stream parser in
  `src/providers/openai-responses-provider-internal.ts`; public vendor wrappers supply their own
  endpoint, required auth headers, output-limit policy, provider id, and display name, and own
  vendor-named request/reasoning types so generated declarations never reference the private module.
  Commentary-phase tagging is opt-in on that private helper and enabled only for Go Responses, which
  preserve ordered text/`function_call` segments; Codex and Grok keep flattened untagged assistant
  messages.
- The shared Responses SSE parser treats the first `response.completed` as terminal and ignores
  later frames. Grok and Go `responses` require an explicit terminal event (no `Done` before EOF:
  non-retryable `invalid_response`, `incomplete_stream`, `responseIssue: 'missing_done'`); Codex
  retains EOF-completion compatibility (a `Done` marked `usageUnavailable`).
- Compaction is host-owned through `ContextTransformer`. Persist the raw transcript and host-owned
  compaction payload, not the synthetic `UserMessage` returned by `makeCompactionCheckpointMessage`;
  use `compactionSummarySourceMessages` to exclude the previous leading checkpoint when summarizing
  again.
- `@yolk-sdk/agent/compaction` provides pure planning/estimation, checkpoint formatting, ordered
  rich transcript formatting, budgeted summary transcripts (`makeCompactionTranscript`), and
  one-shot context-overflow retry helpers (per stream, or per step with `retainForStep`). A
  `media_limit` rejection is never retried, here or in the harness: a text checkpoint would silently
  drop the media. Hosts own thresholds, summary wording, LLM summarization, durable storage, and
  active-turn guards.
- Built-in token estimates are provider-neutral heuristics. `countTextTokens` improves selected
  message text/reasoning/inline text document/host-call (arguments included) estimates only; exact
  provider-request accounting must also include non-message input and vendor framing. Hosts may
  inject a whole-transcript `estimateTokens`, reuse one estimator across
  warnings/planning/before-after checks, and keep tokenizer dependencies outside the package.
- Only preserve provider-supplied reasoning summaries (`LLMReasoningDelta` / assistant reasoning
  parts); never fabricate reasoning.
- `AssistantReasoningPart.replay` is opaque provider state (`Signed` signature or `Redacted` data)
  naming its producing provider. The provider-level `LLMReasoningReplay` closes a block with it (a
  closed part never takes more text) and the loop forwards it as the agent event
  `LLMReasoningReplay`, so any fold of the event stream (`AssistantMessage`,
  `collectModelStepAttempt` partials) keeps it; it does not count as started output in `collect`
  (the provider-level overflow retry does count it), and live chat projections ignore it. Provider
  lowering replays only its own blocks, verbatim and in produced order, with no envelope context
  text (a block the model never wrote in front of signed thinking); never edit, truncate or reorder
  a part with `replay` (Anthropic rejects modified thinking in the latest assistant turn), and never
  send it to another provider (a foreign signature always fails). The Claude subscription provider
  captures and replays (`anthropic_claude`, `anthropicClaudeReasoningReplayProvider`), failing a
  step whose thinking block ends unsigned; native Messages does neither. The Google AI plan provider
  replays its thought and call signatures (`google_interactions`, see its bullet). Assistant
  messages without replayable reasoning keep the flattened lowering (text, then host calls; no
  envelope text since ADR 0023). `AnthropicClaudeProviderConfig.thinking` sends
  `thinking: { type: 'adaptive', display }` and, with `prefixMismatchBehavior`, `block_binding` plus
  the `thinking-binding-controls-2026-08-01` beta. React `toAgentMessages` rebuilds reasoning from
  chat parts without `replay`: hosts that resend history must keep the protocol messages.
- Durable replay may use `LLMTextDelta.textSoFar` / `LLMReasoningDelta.reasoningSoFar`; chat
  projection prefers snapshots and de-dupes by `eventId`.
- Events carry optional `executionId`/`streamId` (one execution of a model step, its turn; the
  vercel-workflows sequencer sets `streamId` on every event) and `executionStep` (the execution's
  `LLMStreamStart.step`, set by the sequencer with `executionId` from its `step`). A missed start is
  replayed, not inferred: `missedAgentExecutionStart` (`client/executions.ts`) gives an event of an
  unseen `executionId` that carries `executionStep` the `LLMStreamStart` it missed, without
  `eventId`; only events a model call streams after its start qualify (`followsModelStreamStart`:
  never `LLMStreamStart`, whose `step` decides, `StepStart`, which precedes it, or host events). All
  three reducers apply it first through their normal start path (client
  `applyAgentEventWithOptions`, chat `stepAgentChatProjection`), so staleness, supersession (first
  seen counts as older), `stepStart` and the chat `After` anchor follow the existing rules, except
  that it keeps the draft (origin `missed`: no `discardUnfinishedStream`/`finalizeUnfinishedStream`;
  a rebuilt draft is that execution's output: the chat records a still-streaming last assistant
  message, `streamingDraftMessage`, as its `Message` output and anchors its step before it, when it
  supersedes nothing, so a newer execution removes it as the client clears `text`). Its status folds
  too: client in `applyAgentEventRouted`, chat through `AgentChatProjectionStep.missedStart` (absent
  when stale), which the `useAgentChat` reducer and hosts fold before `statusEvent`. A known
  execution's ledger step always wins over `executionStep`. `client/executions.ts` is the shared
  ledger both reducers use (`executions` on
  `AgentClientState`/`AgentChatEventProjectionState`/`AgentChatState`): turns keyed by `streamId`,
  each with its executions per `LLMStreamStart.step`. A newer start supersedes the step's older
  execution (remove what it produced: live messages / chat messages it created, tool parts or runs
  it touched whose call no other event acknowledged; restore the prior part, run or earlier message
  it overwrote through a reused call id; drop its later events). Only terminal events close a turn
  (`AgentEnd`/`AgentError`: ended; `AgentAwaitingInput`: closed through its step), recorded from the
  terminal's `streamId` even with no execution seen; a start in an ended turn, at/below the closed
  step, or below the turn's latest step is stale (dropped, recorded settled). A start settles only
  earlier steps and other turns; a later step, terminal, `UserMessage` or `AgentStart` settles (keep
  output, drop later events, clear `calls`/`output`/`answer`, except the shown execution of a step
  that ran more than once, which keeps them until its turn's terminal; a superseded one keeps
  `answer`, also from a dropped `AssistantMessage`); `AgentStart` retires the turn so a reused
  `streamId` starts fresh. `AgentEnd`/`AgentAwaitingInput` reconcile every such step
  (`disputedAgentSteps`, latest first): the committed answer is the step's execution answer found in
  the terminal's `messages` by `Equal.equals` (turn-wide, not per step; only `step === event.steps`
  can fall back to the last assistant message); when it is not the shown one, the reducers discard
  the shown execution's output (state: only runs still in a model-stream state, so a later reused-id
  call's run stays), and the chat puts the committed message where the step started (`After`,
  recorded at start and inherited from the superseded execution) with the state of each committed
  call's first part within the step (through `Until`, recorded on kept executions when a later step
  starts). Without the anchor (older state, or the message is gone) the step starts after the last
  user message and the answer goes where the execution's first message was. The discard keeps
  everything up to the user message at the anchor, not the last user message. A host event
  acknowledges a kept execution's calls only while its step is the turn's latest. An owned event
  never changes a message another execution keeps as output (`applyExecutionEventToChatMessages`
  with `foreignMessages`): its output goes to its own message. An `AssistantMessage` never deletes a
  part a host event acted on (a batch that ran another execution's call placed it there). Limits:
  README open cases. Untagged `LLMStreamStart` discards the tail draft; a tagged one finalizes
  drafts. `reduceAgentEvents` has one draft buffer, cleared by every start.
- Chat ids count protocol messages including paired results, excluding hidden instructions (no live
  event). Tool matching still uses raw input indices. A terminal closes `AgentChatStepStart`
  (`closed`) and clears `hasTurnOutput`: until then, an answer or execution result shown in this
  turn prevents a terminal from appending the turn's messages again after an unanswered steer.
  `AgentEnd` and `AgentAwaitingInput` clear an earlier failure notice even without `AgentStart`. A
  new stream's host events ahead of its first start can reach a closed stream's cards only by
  matching the call or request (`hostStep`), never by a reused call id alone.
- Chat tool parts are step-scoped (providers reuse call ids across steps):
  `applyExecutionEventToChatMessages` matches and places a call only after its step's start
  (`stepStartIndex`), the owner execution's `After` for owned events, else the chat state's
  `stepStart` (`AgentChatStepStart`, both chat states: the latest applied `LLMStreamStart`, tagged
  at its execution's `After`, untagged after the last message unless it retries the latest step
  (never a turn start), skipping back over the chat's trailing tool-batch messages
  (`trailingBatchMessages`); `AgentStart` and the chat reducer's local submit/HITL/regenerate/edit
  (`restarted`) set a turn start, `turnStepStart`: step 0, after the last message, `turn: true`). A
  turn start bounds host events only (a loop resume's tool batch runs before the turn's first model
  step, #352); model tool events then replay an earlier turn's (`ChatEventScope.turnOutput`, the
  turn's messages from `messagesAfterAnchor`): a part before them holding the id first, never the
  resumed batch's call reusing it (#354), else any step (`modelStep` unknown; hosts streaming
  without `LLMStreamStart`), so the accepted fence holds. Unknown start (none seen, its message
  gone, `applyAgentEventToChatMessages`): the last message holding the call, any step, so replays of
  an accepted call without event ids keep their fence. Host events (batch, approvals, questions,
  answers) act on the latest step's call; on a miss there (`replays` scope; model events never),
  requests and batch events act on the last earlier part holding the same call (`Equal.equals`;
  hosts must send the call as the model emitted it), answers on the last earlier part carrying their
  `requestId` (`toolStateRequestId`; denials: a pending `ApprovalRequested` part), else nothing
  (answers) or a new part after the start (requests, batch events); never a later call reusing the
  id. Exception in both reducers (`freshBatch`, `hostRunIndex`): after a model start, a new event id
  for `ToolExecutionStarted`, `ToolExecutionCompleted` or `ToolExecutionError` on that stream before
  the terminal can be an early poll. Only the client includes `ToolExecutionAccepted` alone and also
  closes that window at `UserMessage`. With no current part or run for the id, give the poll its own
  unless the earlier match is running or accepted. A missed start can still leave a repeat poll
  open. The latest step's last part with the id also gives way to that earlier part when it is known
  to be another call or to hold another request (`ReplayedPart` answers `true`/`false`/`undefined`,
  as the client's `ReplayedRun`; `InputStreaming` and parts without a request do not say;
  `matchedToolCallIndex`, #361): a replayed earlier step's request, pause, batch event or answer
  then reaches the earlier part, which `keepsToolState` keeps, and status (`hostToolCallMessage`)
  reads it too; no earlier match: the latest step's part for requests and batch events; an answer
  whose reached part is known not to be its own changes nothing (`updateToolCallState`, a stale
  answer, as the client's `answerRunIndex`; denials use `pendingApproval`: `true` for
  `ApprovalRequested`, `false` for a part or run with its result or holding a question, input or
  interaction request or answer, else `undefined` (`Called`/`InputReady`, `Running`/`Executing`,
  `InputStreaming`, `Denied`), same in both reducers). `answeredRequest` reads parts as the client's
  reads runs: answered/cancelled by `response.requestId`, `Denied` by its kept approval `request`
  (`deniedState`/`approvalRequestOf`, as the client's `deniedRun`), and a part with its result
  (`hasToolResultState`; client `hasToolResultRun`:
  `Completed`/`Accepted`/`Errored`/`ProviderCompleted`) is `false` in both (the loop asks only
  before a result), `Running` `undefined` (an answer can precede its request). Limits (both
  reducers, README): request ids are name + call id, so a same-tool reuse cannot tell an earlier
  step's answer or denial from the later one's; an `InputStreaming` part keeps the event; no start
  known means no earlier step to give way to; a replay that gives way still acknowledges the latest
  step's provisional call with the id (`client/executions.ts` matches ids), so a superseded
  execution no longer discards it. A request (event or `AgentAwaitingInput` request) never changes a
  part past its request (`keepsToolState`/`isPastRequestToolState`: answered, cancelled, denied,
  finished; not `Running`, which has no result, so an aborted call is asked again on resume) holding
  the same call, with or without event id: the loop asks only until a call has a result or used an
  answer (an invalid input re-pends while the part still pends; a later step reusing the id asks on
  its own part; hosts never re-ask a call whose answer or denial the chat applied locally,
  `patterns/AGENT_HITL.md`), so it is a replay. A start (`Running`) never changes a finished part
  (`Completed`/`Accepted`/`Errored`, `isFinishedToolState`) of the same call (`keepsToolState`), as
  the client's `keepsToolRun`. A completed or errored part holds its call (`upsertToolCallPart`,
  #449): a host event naming another call with the id gets a part of its own (the client's
  `hostRunIndex` adds a separate run), and the model's tool input never moves it back
  (`keepsFinishedAgainstModel`): `ToolInputStart` appends a part (`callPartId` numbers a second part
  of an id in one message), and `ToolInputEnd` (`endToolInput`) drops the input when a part of the
  scope already holds the same call (`isPlacedTwin`, `Equal.equals`: the call arriving after its
  batch, or an untagged retry; same arguments under a reused id count as the same call, hosts send
  calls as the model emitted them), else sets `Called`. An `AssistantMessage` takes over a part of
  its scope holding a call it places (`gatherPlacedTwins`), so one card per call shows in each model
  step, as `buildAgentChatMessages` builds it; within a model step an equal call is the same call,
  never widen this past the step's scope (models poll identical calls across steps, providers reuse
  ids per step). With no model step start known (`modelStep` undefined:
  `applyAgentEventToChatMessages`, or a turn start before its first `LLMStreamStart`) the search
  starts after the last user message or placed answer (`ToolPartScope.twinsFrom`, `twinsStart`). A
  rollback (`discardChatExecutionOutput`) keeps every part a host event set (`isHostToolState`) and
  restores a touched call once per message. A missed start that supersedes nothing, and an untagged
  `LLMStreamStart` starting a new step, anchor before the chat's trailing tool-batch messages
  (`trailingBatchMessages`: a batch delivered ahead of the answer is the step's own). A tool-batch
  message is only one a host event created (`appendToolCallPart` with a host state sets
  `AgentChatMessage.toolBatch`) and no `AssistantMessage` placed into since (`placedMessage` clears
  it): never infer it from a message's parts, as a call-only answer (no text, Gateway JSON output)
  holds only host-set calls too. A host event's new call joins a streaming draft or a tool-batch
  message, never an answer already placed (another step's call, its batch ahead of its answer, gets
  a tool-batch message of its own). `DeleteRound` forgets removed messages (`forgetDeletedMessages`:
  ids are reused, so `stepStart` moves to the last kept message and executions drop output naming
  one), and so does every event that removes one (`removedMessages`, `forgetRemovedMessages` in
  `projectExecutionEvent`: output naming it goes, an `After`/`Until`/`stepStart` anchor on it moves
  to the nearest earlier kept message; read only from the event's step on, the whole chat at step
  boundaries). Known limit, the one named exclusion in
  `test/property/chat-execution-output.property.test.ts` (`knownLimits`, pinned there; it exempts
  only the model steps it reaches from the one-card check, which `chatInvariants` runs per model
  step with `modelSteps`, and a floor test keeps the check reaching every batch position): an
  untagged retry of a step whose first execution came before any `LLMStreamStart` (it cannot tell
  itself from a new step, which may poll the same call). Another limit, pinned but no one-card
  exclusion, since the per-model-step check cannot see it: an early batch of a missed-start step
  after a step whose call never ran updates that step's open card, and the answer shows the call
  again. The same suite checks each model step whose answer placed a call still shows a card holding
  it (`lostCards`: as many cards of a call as live steps placed it, so a poll taking over an earlier
  poll's card fails), with the steps the projection loses today exempt from their limit's step on
  (`lostCardLimits`: that early batch, an untagged step whose start the chat never saw, a turn whose
  `AgentStart` it missed after an ended turn); dropping `toolBatch` from `isBatchOnlyMessage` fails
  it. `test/property/chat-fold.property.test.ts` checks it on the tagged main path with no exemption
  (a twin search spanning model steps fails it on polls). The chat reducer blocks on an
  `AgentAwaitingInput`'s requests the chat shows pending after applying it (`pendingRequests`, read
  through the event's own step with `isPastRequestToolCall`; `eventForStatus`), and skips status
  when there are none; it folds `stepAgentChatProjection`'s `statusEvent`, the public step hosts use
  beside the projection, so the two cannot drift. `isSettledToolCall` (`isFinishedToolCall`: the
  same lookup, `hostToolCallMessage`, same call, finished) skips status for a replayed start, as the
  client's `isFinishedCall`. HITL answers and `appendProtocolMessage` acceptance/interaction results
  update one part, not every part with the id. A later start, tagged or not, records `Until` once on
  earlier kept executions (`endEarlierSteps`; untagged ones can still be live); a disputed step
  without `After` starts after the user message before its first message. A discard restoring a
  replaced message keeps the current part of each call a host event acted on (`restoredMessage`).
  `reduceAgentEvents` mirrors this for `toolRuns` (`client/state.ts`): `stepStart`
  (`AgentClientStepStart`: `streamId`, `step`, `firstRun` = index of the latest step's first run, a
  union: `AgentClientModelStepStart` with `closed` after a terminal or user message and `earlier`,
  or `AgentClientTurnStart`, `turn: true`, step 0, neither) is set by each applied `LLMStreamStart`
  unless it retries the latest model step start, unclosed (same stream and step; never a turn start,
  so a host's step 0 starts a new step); `AgentStart` and `submitAgentUserMessage` set a turn start
  (`turnStepStart`: `firstRun` = retained runs, no `earlier`: neither leaves a model-stream run of
  an earlier step to reconcile; the next start keeps it in `earlier` as step 0); every removal goes
  through `flatMapToolRuns` so `firstRun` keeps pointing at the same runs. Model events act only on
  runs from `firstRun` on (`toolRunIndex` without `replayed`; under a turn start `modelRunScope`:
  the runs before it when one holds the id, else the turn's own), else add one; except for early
  polls (`hostRunIndex` above), host events fall back to the last earlier run with the same call
  (`sameCall`, `Equal.equals`) or, for answers, holding their request (`answeredRequest`; denials
  `pendingApproval`), else add a run (an answer too: after `AgentStart` dropped its pending run, the
  resumed answer adds one; it carries only its response, README limit). `ReplayedRun` predicates
  answer `true`/`false`/`undefined` (unknown); a latest-step run known to be another call or request
  gives way to an earlier run that matches. `answerRunIndex` answers nothing when the latest-step
  run it reaches holds another request and no run holds its own (a stale answer). `putToolRun` keeps
  the `Accepted` fence, a finished-start fence (`Executing` never replaces a `Completed`/`Errored`
  run of the same call) and the chat's request rule (`keepsToolRun`/`isPastRequestToolRun`, the same
  settled list: answered or submitted, cancelled, denied, finished; not `Executing`, so a stopped
  turn re-asks a running call; `Denied` keeps the approval's `request` for the same-call check).
  Status follows the chat's fence, decided from the result (`eventForStatus`): a pause blocks only
  on requests whose call is not past its request (none: status unchanged), and a start of a finished
  call leaves it; the transcript fence (`acknowledgedReplay`) with a known start only fences host
  events naming the acknowledged call when the latest step lacks the id (model events under a turn
  start: any event about the id, dropping only stale active runs before the turn start, #354).
  Execution output and discards act on the execution's step (`executionStepRuns`; discards latest
  first): the latest step from `firstRun`, an earlier one between its `stepStart.earlier` entry
  (`AgentClientEarlierStepStart`, appended by each new step start, remapped by `flatMapToolRuns`)
  and the next start, an unseen earlier step nothing. No `stepStart` (states built before it, no
  start seen): lookup spans all runs. `putModelToolRun` ignores `ToolInputStart` when any finished
  run (completed, accepted or errored) in `modelRunScope` holds the id, and `ToolInputEnd` when one
  holds the same call. This protects a sibling run against late input. Without model starts an A/B/A
  poll sequence under one id can look like an A replay (README). Tests:
  `test/chat/resume-step-boundary.test.ts` (real loop resumes through all three reducers).
- Snapshot rebuilds: `buildAgentChatMessages` gives each `toolRuns` run to one part
  (`collectToolRunsByPart`, later runs first, one run per part). Phase 1, runs holding a call
  (`toolRunCall`, own or request's): the last untaken part holding the same call (`Equal.equals`;
  all taken: none), else, no part holding it (host-normalized arguments), the last untaken part with
  its id and name and no result message (pending requests stay visible; another name shows nowhere).
  Phase 2, runs without a call: one answering an earlier phase-1 run on a part (`answersToolRun`: a
  denial a pending approval, else the same `toolRunRequestId`) replaces it there (a later denial
  wins, #357); else the last untaken part with its id (one without a result first only for a run
  still waiting on its result, `isActiveToolRun`: `InputStreaming`, `InteractionSubmitted`; settled
  answers take the plain last). Each `ToolResult` message goes to the last part with its id before
  it (`collectToolResultPairs`); one with no part before it shows on its own (`pairedResults`),
  never on a later call reusing the id. `markChatTurnStart` (react, either chat state) and
  `markAgentTurnStart` (client) set the turn start `AgentStart` would (`turnStepStart`) for hosts
  rebuilding from a snapshot whose turn may resume after a cursor past `AgentStart` (#355); a
  mid-step snapshot's later host events find the snapshot's calls as the same call; its later tagged
  model events start their step (`missedAgentExecutionStart`, below), untagged ones still replay
  (README limit). Tests: `test/chat/chat-messages-reused-call-ids.test.ts`,
  `test/chat/resume-step-boundary.test.ts`.
- Message envelopes reach the chat: `buildAgentChatMessages` keeps
  `createdAtMs`/`author`/`annotations` on user and assistant messages (`chatMessageEnvelope`;
  `toAgentMessages` emits them back), and `buildAgentChatItems` copies them onto
  `UserMessage`/`AssistantMessage` items (`AgentChatItemEnvelope`, each field only when set) so
  hosts render annotated host messages from items. Tests: `test/chat/chat-items.test.ts`.
- Notes reach the chat as `role: 'note'` messages, the `AgentChatMessageSchema` variant that
  requires `note` (its sender), and a `NoteMessage` item; they take the current round id and never
  start a round (edit acts on user messages only; regenerating from a note keeps it, as from a user
  message). The `NoteMessage` event appends one (`appendProtocolMessage`) before the chat's live
  tail (`liveTailStart`: a response still streaming, unplaced tool batches), so tail rules (retry
  discard, missed starts, early batches) still find them last; unlike `UserMessage`, it bounds no
  step in either reducer and keeps a streaming draft. The client keeps it in `liveMessages` until
  the terminal, as a user message's; a terminal whose `messages` hold a note the chat shows after
  the last user message does not append it again: it is built in the terminal's order in its card's
  ids (`reusedNoteCard`: the build's round and instructions; the terminal decides every instruction
  it holds, and the card keeps before them only the ones it does not hold, each occurrence once),
  and a shown message the terminal lacks stays after the shown note it followed, in its round
  (`shownNoteCards`: `Equal.equals` on the note as it was sent, queues in `Hash.hash` buckets, once
  each). Known limit: a note shown mid-stream in a step whose terminal commits another execution's
  answer ends up after that answer. Inserted notes take the next `sequence`, so array order, not
  `sequence`, is display order. `interrupted` and `toolBatch` exist only on the
  user/assistant/system variant (`undefined` on notes). Drop one with `withoutChatMessageField`
  (`Struct.omit` over the union merges its variants). The Cloudflare WebSocket transport refuses a
  transcript whose latest user input or note is a note (it would resend the older user message).
- `UserMessageEvent` is the replay-safe durable-stream projection for host-promoted user input.
  Hosts own queue/promotion policy and must supply a stable `eventId`.
- `accumulateAssistantMessage` preserves ordered assistant parts: text, reasoning, host tool calls,
  provider tool calls/results.
- Same-step sibling tool calls are native parallelism: providers emit normal tool calls, loop runs
  them concurrently within `toolConcurrency`, and dependent work waits for the next model step.
- OpenAI Codex streaming preserves every sibling function call and deduplicates `response.completed`
  replays by call id or output item `id` (`responseWithoutReplayedToolCalls`) before parsing
  replayed arguments; a malformed replay of an already-emitted call must not invalidate unseen
  sibling calls. Missing-output recovery (`recoveredFinalResponse`) decodes the final `output` item
  by item: valid items count (unstreamed calls emit, `tool_use`), others drop, and an item whose
  loss would drop what the model said (`losesUnstreamedOutput`: a `function_call` that does not
  replay an emitted call by `call_id` or item `id`, `functionCallItemIds`; a `message` carrying
  text, a non-empty `content[].text`, when no text streamed) fails the response with its decode
  error, so nothing is lost silently. Its `usage` is read when it decodes on its own (Usage emitted,
  Done unmarked).
- Tool executor `ToolError`s are model-visible failed tool results, not stream failures; every host
  tool call must have a matching `ToolResultMessage` before the next provider request.
- Use `validateNoDanglingHostToolCalls` before provider lowering and `repairDanglingHostToolCalls`
  only for persisted/replayed transcripts that already have gaps.
- HITL semantics live in `patterns/AGENT_HITL.md`: approvals/questions/typed inputs pause with
  `AgentAwaitingInput`; responses resume through `hitlResponses`/typed client inputs.
- Question resume content must be model-visible text with selected answer labels plus structured
  answers; never replay only `answered`.
- React input submission stays pending until server acceptance: never synthesize replayable input
  results optimistically. Replay `AgentAwaitingInput.requests` into pending tool states, including
  when no separate request event was observed.
- Use SDK HITL helpers for durable apps: `plainHitlResponse`, `questionResponseStructuredContent`,
  `hitlResponseEvent`, and `toolRunsFromHitlRequests`.
- Client HTTP transport treats `AgentEnd`/`AgentError`/`AgentAwaitingInput` as logical end, but only
  pre-terminal consumer cancellation should abort the body.
- HTTP callback producers forward failed exits to their output queues with the original Cause.
  Typed-only catches strand consumers when host callbacks or cleanup defect; preserve defects rather
  than wrapping them as recoverable transport errors.
- Use `isTerminalAgentEvent` as the canonical protocol helper for
  `AgentEnd`/`AgentError`/`AgentAwaitingInput` checks.
- Client durable-run helpers are transport-only: they follow NDJSON continuation chunks via run/tail
  headers, poll empty non-terminal chunks without advancing `startIndex`, require outbound
  `startIndex >= 0`, and do not own Workflow hook tokens, route auth, turn ownership, or HITL
  request matching.
- HITL answers name their pause (the latest `AgentAwaitingInput` `eventId` holding the request):
  `StreamAgentTurnHitlResponseEventsRequest.pause` goes on the POST only as `?pause=` (blank fails
  before sending), never on continuation reads. Rewritten endpoints keep their form (`EndpointForm`:
  absolute, `//host` network-path, `/path`, path-relative resolved against the root); queries are
  re-serialized. `client/hitl-pauses.ts` (`HitlPauses` Schema, pure
  `rememberHitlPause`/`hitlPauseFor`) tracks it; `useAgentChat` keeps `AgentChatState.hitlPauses`
  (every `AgentAwaitingInput`, seen or not, recorded before the dedupe so a replay from an earlier
  index ends at the latest pause; reset with `seenEventIds` by `restarted`) and reads the answer's
  pause before dispatching `SubmitHitlResponse`, putting it on `AgentChatTransportRequest.pause`.
- Blank NDJSON lines are heartbeats (`AgentStreamSignal.Heartbeat` in `src/client/transport.ts`):
  never events, never counted toward `startIndex`, but each restarts the `idleReconnect` wait, so a
  server that sends them while its turn is quiet keeps one connection instead of reconnecting every
  `idleTimeoutMs`. Public stream helpers emit events only. The route side (a leading blank line
  commits Next.js response headers; periodic ones under `idleTimeoutMs`) is documented in
  `apps/docs/content/docs/vercel-workflows/routes.mdx` (Quiet runs).
- Client public helpers are Effect-native: stream helpers return `Stream`; `cancelAgentTurn`,
  `collectAgentEvents`, `textFromBlob`, and `documentPartFromTextFile` return `Effect`; HTTP helpers
  accept `httpClientLayer`.

## Agent status

- ADR `docs/adr/0010-agent-status.md`; OSC 7501 vocabulary, not its wire format.
  `protocol/status.ts` owns `AgentStatus` (`Idle`, `Working{activity}`, `Blocked{kind, requests}`,
  `Done`, `Failed{message, error?}`), `AgentActivity`, `AgentBlockedKind` (exactly
  `permission | question | auth`), and `AgentStatusTree`.
- `nextAgentStatus` is the only event → status mapping; client and React reducers fold
  `nextAgentStatusTree` and never set status by hand except through `startAgentStatusTree` (local
  submit/resume/regenerate/edit) and `settleAgentStatusTree` (transport failure, abort). Keep its
  `Match` exhaustive so new events must choose a mapping.
- Work events move any status to `Working` (durable resumes may skip `AgentStart`); neutral events
  never change a settled status. A person's cancel is `Idle`; `aborted` errors carry `abortReason`
  and only `user` (or absent, older events) maps to `Idle`. Never derive status from message text.
- Stored statuses go through `reconcileAgentStatus(status, { turnActive })`: live statuses need
  host-proven liveness. Seen/unread, labels, notifications, and terminal output stay host-owned.
- Background subagent entries are host-owned via `withSubagentStatus`. Detection: a
  `ToolExecutionCompleted` whose result passes `isSubagentAcceptedToolResult` (the loop's own
  predicate for skipping `SubagentCompleted`; never duplicate it) or a `ToolExecutionAccepted`. Turn
  settlement idles only live inline entries.
- Reducers skip status for replayed starts of calls already settled in their transcript (both: a
  `Completed`/`Accepted`/`Errored` run or part of the same call; client also a call its transcript
  acknowledged, `acknowledgedReplay`). The React chat reducer also skips status for a replayed
  `AgentAwaitingInput` whose every request names a call past its request (`isPastRequestToolCall`:
  answered, cancelled, denied or finished), and blocks a pause naming some such calls only on its
  other requests (`eventForStatus`). `applyAgentEventToChatProjection` has no status: hosts folding
  status beside the projection use `stepAgentChatProjection` (same projection plus `statusEvent`:
  the event to fold, the pause filtered to its pending requests, `undefined` for seen, dropped or
  stale events, replayed finished starts and all-past pauses; plus `missedStart`, the start a
  mid-step rebuild missed, folded first; the reducer folds the same `missedStart` and `statusEvent`;
  `apps/docs/content/docs/agent/status.mdx`, tests `test/chat/chat-projection-status.test.ts`).
- Client/React state has no `error`/`errorInfo`/`retryInfo`: use `Failed` and `agentStatusRetry`.
- Tests: `test/protocol/status.test.ts`, `test/property/status.property.test.ts`.

## Tests

- Area tests live under `test/protocol`, `test/loop`, `test/runtime`, `test/client`,
  `test/classification`, `test/compaction`, `test/tools`, `test/chat`, `test/react`, `test/oauth`,
  `test/providers`, `test/skillset`, `test/voice`, and `test/property`.
- Package suites run in Node as their own root Vitest project; DOM-dependent hook suites declare
  `@vitest-environment jsdom` per file. Keep runtime-portability suites in Node.
- Relative-URL transport fixtures use `HttpClient.makeWith` at the request-service seam.
  `HttpClient.make` resolves URLs before invoking its fake runner and fails without a browser origin
  in Node; assert specific parse/header failures and captured requests so an early URL error cannot
  falsely pass.
- Use `@yolk-sdk/agent/loop/testing` for fake providers/tool executors outside loop internals.
- Cover subagent tool schema, unknown subagent rejection, and result formatting in `test/tools`.
- Cover subagent protocol round-trips in `test/protocol` and same-step parallel subagent lifecycle
  in `test/loop`.

## Durable subagent host seams

- `prepareToolBatch` is public via `./loop`; `pendingRequests` fences **all** launches, including
  otherwise executable sibling calls. Hosts preserve synthetic results and original order.
- `makeSubagentAcceptedToolResult` is an opt-in background acknowledgement (`background: true`
  registration option); it must never emit `SubagentCompleted` or contribute child usage. Default
  model guidance is host-neutral: registration supplies no status/wait tools or automatic delivery.
  Preserve model-visible lookup identities in acceptance text; structured metadata alone is not
  guaranteed to reach the provider.
- Keep logical `subagent:<callId>` identity independent of physical run ids. Status/wait
  observations use their own tool-call ids and must not duplicate original usage accounting. Host
  results marked `type: 'subagent_observation'` with the matching logical `subagent_turn_id`
  suppress child completion (not tool completion); uncertainty/budget exhaustion must not claim a
  terminal outcome.
- Existing inline registrations do not advertise background execution and retain final-result
  compatibility.

## Code mode tool contract

See `docs/adr/0002-code-mode.md`. `@yolk-sdk/agent` owns the contract only; it never imports code
mode.

- `makeTool` has three overloads (ADR 0013): with `output` (a `ToolOutputSchema`: encoding needs no
  services), `execute` returns `{ output }`, encoded through `typedToolResult` (a value that does
  not encode is a value-free `execution` `ToolError`) with optional `render(value, files)` for model
  prose; without `output`, `execute` returns `{ content }` (`ToolContent` forbids `output`,
  `structuredContent` and `toolCallId`, so a structured value without a schema does not compile);
  deprecated: a raw `ToolResult`. With explicit type arguments the typed overload takes three (no
  default for the output schema, so `makeTool<Context, Params>` never accepts a typed `{ output }`);
  `MakeToolOptions` is the implementation's union and not barreled. `ToolFile` in `parameters`
  throws (`containsToolFile`). With `output`, `makeTool` sets `decodeOutput` (`toolOutputDecoder`).
  Result boundary: `resolveTools` runs `checkToolResultOutput` on every registration's result
  (`runRegistration`, after capture); interaction tools check the action's own value
  (`structuredContent.result` of a completed outcome) inside `executeInteractionTool` before the
  receipt is settled (`checkedInteractionActionResult`, under `restore` and bounded by
  `interactionOutputCheckTimeout`, the value dropped past it), never the settled envelope: a
  successful result's `structuredContent` is decoded against
  `Schema.toEncoded(Schema.toCodecJson(output))` with `onExcessProperty: 'error'` then
  `Schema.Json`, replaced by the checked value, or dropped with a value-free warning (error results,
  acceptances and value-less results untouched). A registration with `def.outputSchema` and no
  `decodeOutput` fails `output_validation_required`. `encodeToolOutput` fails closed on a non-JSON
  encoding (`Schema.Any` passes bytes through the codec). `output` lowers into
  `ToolDef.outputSchema` with the same lowering as `parameters`; it is never sent to providers.
  Connector registrations pass action `outputSchema` through; MCP defs declare `{ value, files }`.
- Error results (`isError`) keep their own `structuredContent` (the `model_visible_tool_error`
  envelope, an encoded connector `ProviderFailure`); never force errors into the success schema.
- Ledger: `executeLedgered({ typed })` (from `def.outputSchema`) stores a typed success with its
  value whole (content cut first) or, when the value alone exceeds `maxResultBytes`, a fixed
  `isError` result (`typedResultTooLargeMessage`); decided when recording, never at replay.
- Exposure is `ToolDef.callableBy` (`all` default, `model`, `codemode`) plus `discovery` (`listed`
  default, `search`, `pinned`) only for `codemode` and `loading` only for model-callable tools;
  `makeTool` options type it as the `ToolExposure` union. `isCodeModeCallable`,
  `isCodeModeFailClosed`, `providerToolDefs`, `declaredToolDefs`, `isDeferredTool`, and
  `toolDiscovery` in protocol are the single source of the rules.
- Fail-closed set: `approval`, `input`, `interaction`, `execution: 'background-v1'`, and the
  `question`/`subagent` names never run from code mode (stageable approval tools are only staged;
  see Staged tool plans); `all` on them behaves as `model`. `resolveTools` rejects `codemode` on
  them (also on activated background, registration-level approval, and nested-access registrations)
  with `codemode_unsupported_tool`, except a stageable approval tool, which may be stage-only (ADR
  0007: never declared, never in `nested.tools`, only staged; a warning when it resolves without
  staging), and `discovery` without `codemode` with `invalid_tool_exposure`. It logs a warning when
  codemode-only tools resolve without any nested-access registration (models cannot reach them;
  host-run scripts still can through `nestedExecutor`).
- Codemode-only definitions stay in `ResolvedToolSet.tools`/`metadata` but never reach providers:
  the loop sends `declaredToolDefs(config.tools, transcript)` (`run`, `runModelStep`;
  `providerToolDefs` filtering plus deferred loading; capability checks use `providerToolDefs`) and
  realtime session builders filter with `providerToolDefs` (they declare deferred tools eagerly).
  Provider-issued calls fail closed as `Tool is not configured: <name>`: `prepareToolBatch` returns
  a synthetic error result without dispatch, `ResolvedToolSet.execute` fails `not_found`, and voice
  denies before approval. Hosts calling providers directly must use `declaredToolDefs`.
- `nestedToolAccess: true` registrations receive `nested: NestedToolExecutor` in their execute input
  (raw and `makeTool`; wrappers must forward it). `nested.tools` lists code-mode-callable
  registrations except nested-access ones (no recursion) with their `moduleId`. `nested.execute`
  uses the same registration path as `ResolvedToolSet.execute` (decoding, resolution-time
  `isEnabled`, registration wrappers, same host context) and never fails: unknown/disabled tools
  become `not_found`, non-callable ones `unavailable` model-visible error results, and `ToolError`s
  become error results. Executor decorators outside the resolved set do not see nested calls.
  Callers assign nested ids as `<parentToolCallId>/<seq>`; each registration's `nested` is bound to
  its own call, so nested calls are ledgered with that call id as `parentKey`.
  `ResolvedToolSet.nestedExecutor({ parentCallId })` is the same executor for scripts a host runs
  outside any tool call (`runCodeModeScript`): `nestedAccess` and `nestedExecute(parentCallId)`
  shared with `nestedFor`, ledger parent key `parentCallId`, never `staging` (plan ids come from a
  call). An optional registration `describe({ tools })` hook (also a `makeTool` option) computes the
  resolved definition's description from `nested.tools` for nested-access registrations only (built
  with explicit field selection, never a spread `ToolDef`); the static `def.description` stays the
  fallback, and the hook is ignored without `nestedToolAccess`. `@yolk-sdk/codemode` uses it to list
  callable tools.
- `ToolRegistration.invokesModel` (and the `makeTool` option): the tool calls a model when it runs
  (classifier, child turn). A host-policy trait, not an access level and never on `ToolDef`:
  `resolveTools` copies it to `ToolMetadata.invokesModel` and `NestedTool.invokesModel` (`true`
  only, absent otherwise). Package tools that call a model set it (`subagent`; code mode's
  `classify`); new ones must too.
- `ToolResult.nestedCalls` (bounded `NestedToolCalls`) and summed `ToolResult.usage` are host/UI
  audit data, not model-visible: `toolResultMessageFromResult` drops them, so transcripts and
  providers never see them, and the loop does not add `usage` to turn usage.
  `ToolResult.usageIncomplete` (`Literal(true)`, may stand without `usage`) says `usage`
  under-counts nested model work that completed without its usage report
  (`LLMStreamEnd`/`LLMDone.usageUnavailable`, a classification without usage); the recorder ORs
  `NestedToolCallInput.usageIncomplete` over every call, dropped ones included, onto
  `NestedToolCallRecord.usageIncomplete` and `nestedToolCallResultFields`. Every explicit
  `ToolResult` field copy (`withCheckedValue` in `registry.ts`, `withCaptured` in `files.ts`, the
  ledger's stored copy, typed-too-large and replay) carries it with `usage`. Build `nestedCalls` and
  `usage` only with `recordNestedToolCall` + `nestedToolCallResultFields` over
  `makeNestedToolCallRecorder({ maxCalls })` (default `nestedToolCallMaxCalls` = 256; size it to the
  caller's own call limit), which enforce `maxCalls` calls, 8 KiB compact-JSON args per call, 32 KiB
  args total (cut args or dropped calls mark `complete: false`), and 500-character errors, and keep
  per-status `counts` over every call, dropped ones included (optional in the Schema for older
  records). Never pass extra arguments to the fold: it is used directly as an `Array.reduce`
  callback. Nested results are never stored.
- Tests: `test/tools/code-mode-exposure.test.ts`,
  `test/protocol/{tool-exposure,nested-tool-calls}.test.ts`, `test/loop/code-mode-exposure.test.ts`,
  `test/voice/code-mode-exposure.test.ts`, `test/providers/tool-output-schema.test.ts`.

## Tool exposure and catalog (ADR 0007)

- Two axes: `callableBy` (who: `model`/`codemode`/`all`) and `loading` (when: `eager` default, or
  `deferred`). `loading` on a `codemode` tool is `invalid_tool_exposure`; deferring `tool_search`,
  `question`/`subagent`, input, interaction, plan review, background (`background: true`, with or
  without a background host) or nested-access registrations is `deferred_unsupported_tool`. Approval
  tools may be deferred.
- `resolveTools` adds the package `tool_search` (`makeToolSearchTool`, read, model-only) when any
  model-callable tool is deferred, unless `toolSearch: false` or a tool already has that name. It
  ranks deferred tools with `rankToolSearchDocuments` (BM25 shared with code mode search) and
  returns `structuredContent.toolSearch.activated`.
- Activation is derived, never stored: the loop declares
  `declaredToolDefs(config.tools, input.currentMessages)` per request (eager tools plus deferred
  tools named by results answering a `tool_search` call of the assistant message they follow;
  look-alike results of other tools and reused call ids never count). `makeToolSearchTool` and the
  BM25 ranking live in `tools/tool-search.ts`. The full transcript is read before any
  `ContextTransformer`. Deferral saves context, not authority: a call by name to an allowed deferred
  tool runs (the tool-batch step has no transcript).
- Instructions: `TurnInstruction` (`{ key, state, render }`; `render(current)` never sees the
  previous state, so every message is self-contained),
  `TurnConfig.instructions`/`RuntimeConfig.instructions`, `instructionMessages`; messages are
  `UserMessage`s with the non-model-visible `instruction: { key, state? }` envelope (no `state` =
  removal; `isInstructionMessage`, `latestInstructionState`, `latestInstructionMessages`). The loop
  appends one only when the state changed (`interactionJsonEquals`), adds it to created messages,
  and never emits a `UserMessage` event. Window compaction keeps the latest instruction of each key
  after its summary. `instruct` needs `nestedToolAccess` (`invalid_tool_exposure`); duplicate keys
  are `duplicate_instruction`. Durable hosts using `runModelStep` append and persist
  `instructionMessages(...)` themselves; `ModelStepConfig` rejects `instructions` (a step cannot
  report appended messages). Nested-access registrations contribute through `instruct`, collected in
  `ResolvedToolSet.instructions`. The React chat projection never shows instruction messages; it
  keeps them on the previous chat message (`instructionsAfter`) and `toAgentMessages` emits them
  back in place.

## Durable tool ledger

- `@yolk-sdk/agent/tools` owns the ledger contract (`tools/ledger.ts`; ADR 0002 "Durable tool-call
  ledger"): `ToolLedgerStore` (host storage scoped by `scope`: atomic `claim` → `ToolLedgerClaim`
  `Fresh | Completed | InFlight | Abandoned`, `heartbeat`, `complete` once, `list(parentKey)`), the
  persisted `ToolLedgerEntry` Schema (outcome `ToolLedgerSucceeded` with a bounded wire-safe
  `ToolResult` from `toolLedgerResult`, or `ToolLedgerFailed` with `ToolError` fields only),
  `classifyToolLedgerEntry` for host `claim` implementations, and the reference
  `makeInMemoryToolLedgerStore` (not durable).
- It is an explicit `resolveTools(..., { ledger })` option, like `interactionHost`, not an Effect
  service: it is resolution-scoped (one step/run scope) and keeps `ResolvedToolSet.execute` free of
  requirements. Absent means unchanged behavior; never add an implicit in-memory fallback.
- The only seam is `executeRegistration` in `registry.ts`, shared by `ResolvedToolSet.execute` and
  every `nested.execute`; never add a second dispatch path that skips it. Interaction
  (receipt-backed) and input tools are not ledgered. Keys: `call.id`; nested `<parentCallId>/<seq>`
  with `parentKey`. Policy `isLedgered` defaults to `defaultToolLedgerPolicy` (access not `read` and
  not a `readCall`, plus the built-in `subagent` tool by name; hosts add custom delegation tools).
  `readCall` comes from `toolCallAccess`: a non-`read` registration's optional `isReadCall(call)`
  (`makeTool` decodes the arguments for its typed `isReadCall`; arguments that do not decode are a
  read, since its `execute` then runs nothing and answers the validation error, so no ledger or host
  write check refuses that answer; failures and defects of a raw `isReadCall` mean not a read).
  `executeRegistration` computes it once per call, before the policy, on the null-normalized call
  (`effectiveCallAccess`, like every handler); `nested.access` exposes the same effective access to
  code mode, which records it on `NestedToolCallRecord.access` (optional: older records and
  unresolvable tools have none). Applied plan calls (`executeRegistration(..., { staged: true })`),
  the plan `ledgered` check and plan admission (`nestedAccess`) keep the registration's access, so
  the plan runtime's view of what is ledgered matches what runs. `isReadCall` must be pure: code
  mode evaluates it for the record and again on execution.
- Semantics: `Fresh` runs with a heartbeat fiber and completes with the outcome; `Completed` replays
  (stored `ToolError`s re-fail identically); `InFlight` polls `claim` on `Clock` until
  completed/abandoned or `maxWaitMs`/`deadline` (non-finite deadlines ignored), each poll bounded by
  the remaining wait (`timeoutOption`) and the last sleep shortened so one final poll runs within
  the wait, then returns a model-visible `timeout` result; `Abandoned` never re-runs and returns
  `abandonedToolCallResult` or the registration's `abandonedResult({ call, entry, nested, plan? })`
  (code mode uses it; `nested` is `undefined` when `list` fails, and must then be reported as
  unavailable, never empty; `plan` is the unclaimed, intact plan a nested-access call saved, which
  `executeRegistration` reads with `savedToolPlanRef` from the plan store under
  `plans.planId({ call })`, never from model data; a throwing or invalid plan id names nothing, and
  a store failure or a read past `toolLedgerCompleteTimeoutMs` is logged and leaves it absent). A
  different tool name or `argsDigest` under the same key is a model-visible conflict:
  `toolLedgerArgs` returns the 8 KiB `args` preview, `argsTruncated`, and `argsDigest` (lower-case
  hex SHA-256 of the UTF-8 canonical JSON of the raw `call.params`: compact, keys sorted by UTF-16
  code units; a stable format hosts persist, so never change the canonical form); never compare the
  preview. `tools/sha256.ts` (`sha256HexSync`) is a synchronous runtime-neutral non-security
  fingerprint so `toolLedgerArgs` stays pure and synchronous with no failure path before `claim` and
  no async work hidden from `TestClock`; keep its FIPS/`node:crypto` tests. Claim failures, polls
  included, fail closed (`ToolError` `unavailable`); heartbeat/completion failures are logged and
  leave the entry claimed; each `complete` attempt is bounded by `toolLedgerCompleteTimeoutMs`
  (completion inside the uninterruptible region), each heartbeat by `heartbeatTimeoutMs` (that or a
  sixth of `leaseMs`, whichever is shorter), and `resolveToolLedgerOptions` clamps
  `heartbeatIntervalMs` to half the lease minus it (2 × interval + 2 × timeout ≤ lease: after one
  heartbeat fails at its bound the next still lands in the lease; defaults 30 s/10 s/5 s sit exactly
  there, keep them unchanged). These timeouts only cut interruptible store work: the
  `ToolLedgerStore` contract requires interruptible operations, and docs must keep that condition
  wherever they call timings bounded. `deadline` bounds only the duplicate wait; completion can add
  about 15 s after it. The call runs under `uninterruptibleMask` with only `execute` restored, so
  every success or `ToolError` exit is recorded before an interruption takes effect (a `ToolError`
  also when its cause carries interruptions); defects, and interruption without a `ToolError`, never
  complete an entry (unknown outcome). The stored copy is built lazily and a defect while building
  or recording it is only logged, never masking the live result. `toolLedgerResult` measures the
  serialized UTF-8 JSON and reduces inline media bytes to placeholders (parts without inline bytes,
  `File` parts and `Ref` media, stay parts), then drops `nestedCalls`, then `structuredContent`,
  then cuts text; review refs survive every step (`keptReviewRefs`; ADR 0014 pauses, ADR 0005 staged
  plans): an input-required error result keeps its marker (alone) and its review call
  (`inputRequiredInstruction`), a code mode result keeps `{ codemode: { ok, plan, inputRequired } }`
  (matched by shape; the package never imports code mode) and their notices (`stagedToolPlanNotice`,
  then `inputRequiredNotice`, code mode's order), each only when its text ends with that notice
  where code mode writes it (never rebuilt: any tool can return that shape), each review text uncut
  after the cut text (the marker's review call rebuilt when the text does not end with it), so
  replays still name their pauses and plan; the kept refs and text may exceed `maxResultBytes`; with
  `typed` (ADR 0013) a successful result's `structuredContent` is never dropped or cut (the content
  is cut instead, and a value over the bound alone is stored as `typedResultTooLargeMessage`).
  `File` parts without inline bytes (`Ref`, `Omitted`) stay parts through every step, after the cut
  text, so replayed labels never become script text; `files` is always kept. Model-visible ledger
  results carry `structuredContent.details` `{ type: 'tool_ledger', state, key }`.
- Executors receive `idempotencyKey` (`toolIdempotencyKey(scope, key)`) whenever a ledger is
  configured, ledgered or not; `makeTool` and wrappers must forward it with `nested`.
- Clocks: `claim` (`ToolLedgerClaimRequest`) and `heartbeat` (`ToolLedgerHeartbeatRequest`) always
  carry both `leaseMs` (stores on their own clock, for example database `now()`) and the caller's
  `Clock` times `nowMs`/`leaseExpiresAtMs` (clock-agnostic stores, the in-memory one). Keep both; a
  store uses one clock for every lease.
- `onLedgerDecision` (`ToolLedgerDecisionEvent`) is called once per ledgered call, after any wait
  and before running or returning (`fresh`, `completed`, `in_flight_wait`, `in_flight_timeout`,
  `abandoned`, `conflict`; `waitedMs` when the first claim was in flight). It goes through
  `reportDecision`: never awaited, throws and rejected promises only logged. Not called when the
  claim fails.
- Bounded text (`utf8ByteLength`, `truncateUtf8`, `truncateCodePoints`, `compactToolArguments`,
  `boundNestedToolCallArgs`) lives in `protocol/bounded-text.ts` and
  `protocol/nested-tool-calls.ts`; the ledger (relative imports) and code mode reuse them, never
  local copies. `@yolk-sdk/agent/protocol` exports only what code mode imports
  (`truncateCodePoints`, `boundNestedToolCallArgs`, `nestedToolCallRecordLimit`,
  `makeNestedToolCallRecorder`); keep the byte-level helpers internal. `nestedToolCallRecordLimit`
  clamps every record's `maxCalls` to `nestedToolCallMaxRecordedCalls` (4096).
- Tests: `test/tools/ledger.test.ts` (TestClock for waits, leases, heartbeats, and decisions),
  `test/property/ledger-lease.property.test.ts` (a model-based suite of the lease against the
  README's timing) and `test/property/ledger-bounds.property.test.ts` (result bounding: review refs
  and notices kept, and replayed).

## Staged tool plans

- ADR `docs/adr/0005-staged-tool-plans.md`. Files: `tools/plan.ts` (schemas `StagedCall`/`ToolPlan`,
  digests, `ToolPlanStore` port, `makeInMemoryToolPlanStore`, staging/review types),
  `tools/plan-notice.ts` (`StagedToolPlanRef` Schema and `stagedToolPlanNotice`, the saved-plan
  shape and notice code mode writes and the ledger matches; its own file because `plan.ts` imports
  the ledger), `tools/plan-runtime.ts` (staging builder, privileged plan executor, previews;
  internal), `tools/plan-review.ts` (`makePlanReviewTool`, `previewToolPlan`,
  `previewStoredToolPlan`). Protocol owns `ToolDef.staging` and `isToolStageable`.
- Stageable = `def.staging` + `def.approval`, not `callableBy: 'model'`, no
  input/interaction/background/nested access, not `question`/`subagent`, with a side-effect-free
  `validate` (`staging_unsupported_policy`, `staging_validation_required`). Direct script calls stay
  fail-closed: stageable tools are never in `nested.tools`. `stage()` of an unknown name suggests at
  most five close stageable tools and points to `searchTools`.
- Staging exists only with `resolveTools(..., { plans, interactionHost })` and exactly one
  `planReview` registration (`plan_review_duplicate` otherwise). It reaches nested-access
  registrations as `nested.staging` (bound to the parent call: plan id = `plans.planId({ call })`,
  default the call id; keys `<planId>/s<n>`) and describers as `describe({ tools, staging })`. Never
  inject it elsewhere; voice/subagent resolutions without both never get it.
- Builder guardrails: `stage` validates (registry normalization, then `validate`), executes and
  ledgers nothing; once staged, non-`read` nested calls are rejected by `admit`; `stage` is rejected
  after a non-`read` call was admitted; duplicates (tool + `argsDigest`) and calls past
  `maxCalls`/`maxArgsBytes` are rejected, never truncated; limits are rechecked in the synchronous
  commit. `finish` puts once (idempotent by id and digest).
- `argsDigest` reuses the ledger canonical JSON (`canonicalToolArguments` + `sha256HexSync`), so the
  applied call's ledger entry carries the staged digest; the plan digest is `toolPlanDigest` over
  ordered `[toolName, argsDigest]`. Fingerprints, not signatures; never change the format.
- Plan review registrations carry `planReview(runtime)` instead of `interaction`; `resolveTools`
  binds the handlers (`interactionOf`) only when plans are configured. `ToolPlanRuntime` must not
  take `Context` in covariant positions (it would make `ToolRegistration` covariant in `Context`);
  it uses the resolution context.
- `apply` re-reads the receipt (started, submitted with action `apply`, the resolved review tool,
  same call/plan/digest/selection) before anything, then re-checks integrity and claims (`claimed`
  runs; `taken` refuses as `failed`; `same` reports `unknown`). Calls run through
  `executeRegistration` with ids `<reviewCallId>/<n>` (staged position) and the review call as
  `parentKey`; `beforeCall` first; `onFailure` `stop` (default) or `continue`. Decoding or receipt
  failures before running are `failed`; outages after the receipt claim are `failed` with nothing
  applied by this review (receipt/plan read or fence claim: `refusedByOutage` reads the plan again
  and says a new review can apply it only when it found it unclaimed; plan claim: the plan may be
  locked), never a takeover of the started receipt; a partial apply is `completed` with per-call
  statuses; `callId` only on attempted calls.
- Applied plan calls bypass code mode `beforeNestedCall` and every `ToolExecutor` decorator:
  `beforeCall` is the only per-call host authority hook. Keep saying so in JSDoc and docs; hosts
  wire their nested-write authorizer there.
- Plan store errors are never verdicts: `load` fails with `InteractionHostError`
  (`cause: 'storage'`). Protocol `InteractionCallValidator` and `validateAction` allow it;
  `prepareToolBatch` then fails the batch closed (`ToolError` `unavailable`, its only failure),
  `validateInteractionSubmission` answers `InteractionAdmissionError` `unavailable`, and
  `executeInteractionTool` fails closed with `unavailable`. On any other validation failure
  `executeInteractionTool` re-reads the receipt and reports a `started` (unknown) or `settled`
  receipt instead; loop preflight dispatches accepted receipts even when the call no longer
  validates so this can happen.
- `stage` snapshots the arguments once (canonical JSON decoded with
  `Schema.fromJsonString(Schema.Json)`) and validates, digests, and stores that snapshot. Prechecks
  run with `toolPlanPrecheckConcurrency` (8).
- `InteractionToolRegistration.unknownOutcome({ call, submissionId, phase })` describes a started
  action without a receipt outcome. Phase `seal` (the executing action ended without an outcome) is
  bounded by its own 3 s (generic notice on timeout or defect) so seal settlement keeps its 5 s, and
  is always `unknown`; phase `replay` (another execution found the receipt started) is unbounded
  beyond the registration's own waits, may return an `outcome` the registration proves, and is
  replaced by the receipt's settlement when one appeared meanwhile.
- Apply fence: with a ledger, `apply` runs behind `resolution.fence` (`executeLedgered` on the
  review call id, outside the ledger policy, with `inFlightTimeoutResult`/`abandonedResult` hooks),
  claimed before `ToolPlanStore.claim` and any call. Replays claim the same entry: completed → the
  recorded result; in flight → wait, then the real outcome; fresh → this execution holds the fence,
  nothing ran (`not_run`, outcome `failed`); timed out or abandoned → the uncertain listing. A fresh
  fence is proof only when the plan store re-read succeeds and agrees (plan not claimed by this
  review, ledger lists no call, plan and selection known); that check only catches applies that
  already claimed the plan, so the same ledger scope for every execution of a review call, with
  fence entries kept as long as the receipt, is a mandatory host requirement. Never report a
  selected call without a ledger entry as `not_run` unless provable (another review owns the plan,
  the fence is held fresh, or the apply's own seal for a ledgered tool): an earlier execution may
  still be applying (Vercel redelivers running steps). `InteractionActionHandler.validate` (raw
  registrations) receives the normalized `call`; `makeInteractionTool`'s typed action `validate`
  does not.
- `ToolPlanOutcome`, `ToolPlanCallOutcome`, `ToolPlanPreview`, and `ToolPlanPreviewPage` are Effect
  Schemas (types derived). `previewStoredToolPlan` loads through `plans.store` with scope,
  integrity, and digest checks and reports `claimed`; `toolPlanKeyPages` pages keys for
  `previewToolPlan`. Plan previews come from the tool's `changePreview` (see Tool change previews);
  `ok` entries keep `params` with `preview` or `previewError`, `status: 'error'` is only for keys
  outside the plan or tools no longer stageable.
- An answer about a plan or a call says only what a read or the fence proved: what this review did
  is "this review" in its text, and the plan or another review is named only from a read of the
  claim. A read that only adds to a known answer is bounded (`advisoryPlanReadTimeoutMs`). A failed
  read never empties a listing, and `ledgered` asks the ledger policy through `ledgerPolicyInput`,
  as the dispatch does.
- `src/tools/formal/` models the claims, the fence, the refusals and the listings in TLA+; editing
  `plan.ts`, `plan-runtime.ts`, `plan-review.ts`, `ledger.ts` or `registry.ts` fails
  `pnpm models:check` until the model is re-checked (`patterns/FORMAL_VERIFICATION.md`). In
  `registry.ts` it stands for `executeInteractionTool`, the ledger step of `executeRegistration` and
  the plan resolution (`ledgered`, `fence`); a change elsewhere there needs only the sync.
- Tests: `test/tools/plan.test.ts`; `test/tools/plan-model.test.ts` (the model's counterexamples
  replayed on the code) and `test/property/plan-apply.property.test.ts` (a model-based suite), both
  on `test/tools/plan-deliveries.ts`, which stops real deliveries at the operations `PlanOp` names
  (receipt claim, plan read, fence, plan claim, external call and its answer, settlement) and says
  what runs between two stops.

## Input-required tool calls

- ADR `docs/adr/0014-input-required-tool-calls.md`. Files: `protocol/input-required.ts`
  (`makeInputRequiredToolResult`, `toolInputRequired`, `ToolInputRequiredRef`,
  `mergeInputRequiredRefs`, `inputRequiredNotice`), `tools/input-review.ts` (`makeInputReviewTool`,
  the `InputReviewHost` port, `InputPauseResolution`, `InputReviewOutcome`).
- A tool never pauses: a call a remote system paused stores the pause host-side and returns an error
  result whose `structuredContent` is
  `{ code: 'input_required', inputRequired: { reviewToolName, pauseIds } }`. Keep it an error
  result: output checks skip it, the ledger records it (the call never re-runs), code mode rejects
  the nested call with that `code`, and plan apply reports it.
- Plan apply: `input_required` is a `ToolPlanCallStatus` with the call's `inputRequired` ref; it
  never sets `stopped`. `ToolPlanCallCounts.input_required` is optional (outcomes recorded before it
  decode). Listings classify ledger entries through `ledgerCallFields`, the same `resultAttempt` the
  apply uses.
- `makeInputReviewTool` is a raw interaction registration (renderer `input_review`, action
  `submit`): call validation and admission go through the host (`load` for present, in-scope,
  waiting pauses; `validateAnswer` per answer); the action resumes pauses in order through
  `host.resume`, which must claim each pause before sending and never send after a claim;
  `unknownOutcome` lists `host.recorded` and reports a proven outcome only in `replay` with every
  pause resolved. Pauses come from host storage only, never from model params.
- Tests: `test/tools/input-review.test.ts`, `test/tools/plan.test.ts`.

## Tool change previews

- ADR `docs/adr/0006-tool-change-previews.md`. Schemas (`ToolChangePreview`, `ToolFieldChange`
  variants `Value`/`Text`/`Set`/`List`/`Structured`, cut markers, `ToolChangePreviewError`) and the
  `ToolApprovalPreviewer` loop seam live in `protocol/change-preview.ts` (loop and
  `ToolApprovalRequest` need them; tools re-exports them). Bounding, signature, grouping, and the
  internal runner live in `tools/change-preview.ts`.
- One hook: `ToolRegistration.changePreview` / `makeTool({ changePreview })` (decodes first; invalid
  arguments report an error without calling it), only with `def.approval`
  (`change_preview_unsupported_policy`). Every preview goes through `runToolChangePreview` inside
  `resolveTools` (normalized args, fresh context, `timeoutMs`, Schema decode,
  `boundToolChangePreview`); never add a second path. Consumers: `ResolvedToolSet.approvalPreviews`
  (activated background calls unwrap the envelope) and `previewToolPlanWith`.
- `prepareToolBatch` previews only still-pending approval requests, after preparing the whole batch,
  at most 8 at a time, and rebuilds the request and its `ToolApprovalRequested` event with explicit
  fields. Typed failures and defects become `previewError` (`ToolChangePreviewFailure`
  `{ cause, message }`, message bounded by `toolChangePreviewMaxErrorChars`; defects logged);
  interruption propagates. Approval identity never includes the preview. Voice ignores previews.
- Truncation is deterministic and marked: drop `Set.unchanged`, then cap all cuttable values at a
  shared water level per round (windows anchored before the first `before`/`after` difference with
  `offset`; `Structured` → `null` with a `bytes` marker); labels/target/summary/warnings/blocked are
  never cut (`too_large`). Markers the hook already set keep their original size and add offsets
  (`composeCut`); a hook marker in another unit is kept unchanged. Each round must shrink a value so
  the loop ends.
- `toolChangeSignature` ignores target/summary/warnings/blocked/`Set.unchanged` and sorts `Set`
  members; `groupToolChangePreviews` keys by tool name + signature and never groups truncated
  previews.
- Tests: `test/tools/change-preview.test.ts`, `test/loop/approval-preview.test.ts`,
  `test/tools/plan.test.ts`, `test/property/change-preview.property.test.ts`.

## Background tool calls

- `ToolDef`/`makeTool`/`ToolRegistration` `background: true` is an inert capability flag;
  `resolveTools(modules, context, { backgroundHost })` activates it. A `BackgroundToolHost` asserts
  a real lifecycle owner; never supply one from a request-scoped detached task.
- Activated definitions carry `execution: 'background-v1'` and a required `{ execution, arguments }`
  envelope built by `backgroundToolDef` (original schema under `arguments`, `$defs` at the root).
  Activated definitions are advertisements only; re-registering one fails with
  `background_definition_already_active`.
- Activation only supports document-root `#/$defs/...` pointers without percent-encoded fragments.
  Other `$ref` forms and resource/anchor keywords fail with `background_unsupported_schema`;
  traverse schema positions only, never business defaults/examples/const/enum data. Do not turn this
  narrow guard into a reference compiler.
- Activated definitions are unsupported in voice/realtime, including foreground envelope calls:
  synchronous realtime mappers throw `VoiceToolBridgeError`, while the `toOpenAiRealtimeToolEffect`,
  `makeOpenAiRealtimeSessionConfigEffect`, and `openAiRealtimeSessionConfigFromVoiceEffect`
  counterparts return it in the typed error channel (use these in Effect programs); voice decisions
  deny before approval matching (even replayed approvals), and the private fiber-local
  `VoiceToolDispatch` marker fences direct low-level bridge dispatch in the activated registry
  before validation/admission/inline effects. Do not expose the marker as public API or infer
  activation from business params. Resolve ordinary voice toolsets without a host.
- `executeBackgroundTool` decodes the protocol `BackgroundToolInput` envelope exactly, applies the
  registry's `businessCall` argument normalization, runs the registration `validate` (schema-only,
  no business effects), strips control fields, then executes inline or calls `host.accept` and
  returns `makeBackgroundToolAcceptedResult`. Raw registrations without `validate` fail closed
  (`background_validation_required`); `question`/`subagent` fail closed
  (`background_unsupported_tool`).
- `makeTool` invalid business arguments remain structured `model_visible_tool_error` results in both
  activated execution modes, with no business/admission effects. Envelope errors and
  raw-registration/host `ToolError`s retain their typed failure semantics.
- Use protocol `toolResultMessageFromResult(result, envelope?)` for receipt-preserving
  result-to-message conversion; it adds no implicit message context. Reverse projection must
  explicitly select result fields: `Schema.Class.make` retains excess own keys, so never pass a
  message instance directly to `ToolResult.make`.
- Loop emits `ToolExecutionAccepted` for results carrying `acceptance`; never
  `ToolExecutionCompleted`/`SubagentCompleted` and never usage. Client `AgentToolRun`, chat
  `ChatToolState`, and `ToolRunState` have a distinct `Accepted` tag that is inactive, non-error,
  and not completed. Preserve the whole accepted call across active and mixed assistant-message
  replays without dropping siblings or moving acknowledged calls into another message; retain
  acknowledged runs through step cleanup. Both batch projection and the hook's `HydrateMessage`
  reducer must settle transcript receipts, with result message context kept separately in
  `Accepted.resultEnvelope` for round-trip serialization.
- Approval ids for activated calls are
  `approval:<callId>:background-v1:<canonical JSON of name/execution/arguments>`; legacy ids stay
  `approval:<callId>`. `prepareToolBatch` rejects malformed envelopes with a synthetic `isError`
  result before prompting or launching. IDs intentionally include the full canonical payload without
  truncation/hashing: hosts must accommodate these opaque, potentially long IDs or enforce input
  bounds before admission.
- Tests live in `test/tools/background.test.ts`, `test/loop/background-tools.test.ts`,
  `test/react/background-tools.test.ts`, `test/client/background-tools.test.ts`, and
  `test/voice/background-tools.test.ts`.
