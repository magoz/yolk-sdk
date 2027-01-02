# @yolk-sdk/agent

Domain-free agent protocol, loop, runtime, Effect-native client, compaction, classifier models,
tools, React, providers, OAuth, skillset, and voice primitives.

Root export is intentionally empty. Import feature APIs from explicit subpaths.

## Install

```bash
pnpm add @yolk-sdk/agent@canary effect@4.2.2
```

Add `react` if you use `@yolk-sdk/agent/react` or `@yolk-sdk/agent/voice/react`.

Running the experimental `@yolk-sdk/agent/providers/*/conformance` cases? Also add
`@yolk-sdk/conformance@canary` (usually as a dev dependency); the cases run through
`@yolk-sdk/conformance/runner`.

Canary APIs are unstable. Keep all `@yolk-sdk/*` packages on the same version. Install the peer
`effect` `~4.2.0` (tested on 4.2.2) in host code. Published package metadata requires Node.js 22+.

## Subpaths

| Subpath                                                  | Purpose                                                                                                                                                                      |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@yolk-sdk/agent/protocol`                               | Wire messages, events, content (including `FilePart`), usage, tool schemas                                                                                                   |
| `@yolk-sdk/agent/loop`                                   | Stateless LLM/tool loop, host instructions                                                                                                                                   |
| `@yolk-sdk/agent/loop/testing`                           | Faux provider and tool executor test helpers                                                                                                                                 |
| `@yolk-sdk/agent/runtime`                                | Transcript or append-backed runtime orchestration                                                                                                                            |
| `@yolk-sdk/agent/client`                                 | HTTP/NDJSON transport, HITL resume, retry/error state helpers                                                                                                                |
| `@yolk-sdk/agent/compaction`                             | Host-owned compaction budgets, checkpoints, formatting, retry                                                                                                                |
| `@yolk-sdk/agent/classification`                         | Classifier model contract: typed questions, answers, usage, errors                                                                                                           |
| `@yolk-sdk/agent/tools`                                  | Tool registry, deferred loading (`tool_search`), typed inputs, interactions, subagents/questions, durable tool ledger, staged tool plans, tool change previews, file capture |
| `@yolk-sdk/agent/chat`                                   | Framework-neutral chat projection: event fold, reducer, selectors, render model, and their Schemas (no React)                                                                |
| `@yolk-sdk/agent/react`                                  | Headless React chat hook (`useAgentChat`); re-exports `@yolk-sdk/agent/chat`                                                                                                 |
| `@yolk-sdk/agent/convert-saved-names`                    | One-time conversion of what canary.196 and canary.197 saved, for a host’s migration (ADR 0028)                                                                               |
| `@yolk-sdk/agent/oauth`                                  | Provider-neutral OAuth token and broker contracts                                                                                                                            |
| `@yolk-sdk/agent/providers/openai`                       | OpenAI/Codex OAuth and broker helpers                                                                                                                                        |
| `@yolk-sdk/agent/providers/openai/codex`                 | OpenAI Codex request and auth helpers                                                                                                                                        |
| `@yolk-sdk/agent/providers/openai/codex-usage`           | Codex subscription-allowance snapshots                                                                                                                                       |
| `@yolk-sdk/agent/providers/openai/codex-provider`        | Codex LLM provider factory                                                                                                                                                   |
| `@yolk-sdk/agent/providers/openai/provider`              | OpenAI-compatible LLM provider factory                                                                                                                                       |
| `@yolk-sdk/agent/providers/openai/conformance`           | Synthetic OpenAI chat, Codex Responses, and Codex usage fixtures and conformance cases                                                                                       |
| `@yolk-sdk/agent/providers/openai/realtime`              | OpenAI Realtime session config and event codecs                                                                                                                              |
| `@yolk-sdk/agent/providers/openai/speech`                | OpenAI text-to-speech and transcription adapters                                                                                                                             |
| `@yolk-sdk/agent/providers/vercel/ai-gateway-provider`   | Vercel AI Gateway Chat Completions provider factory                                                                                                                          |
| `@yolk-sdk/agent/providers/vercel/ai-gateway-classifier` | Vercel AI Gateway classifier (`POST /v1/evaluate`) layer                                                                                                                     |
| `@yolk-sdk/agent/providers/vercel/conformance`           | Verified Gateway chat fixtures, synthetic classifier fixtures, and conformance cases                                                                                         |
| `@yolk-sdk/agent/providers/opencode/go-provider`         | OpenCode Go Chat Completions, Messages, and Responses provider                                                                                                               |
| `@yolk-sdk/agent/providers/opencode/usage`               | OpenCode Go subscription-allowance snapshots                                                                                                                                 |
| `@yolk-sdk/agent/providers/opencode/conformance`         | Synthetic OpenCode Go (per protocol, commentary replay, usage) fixtures and conformance cases                                                                                |
| `@yolk-sdk/agent/providers/anthropic`                    | Anthropic/Claude OAuth and broker helpers                                                                                                                                    |
| `@yolk-sdk/agent/providers/anthropic/claude`             | Claude request and auth helpers                                                                                                                                              |
| `@yolk-sdk/agent/providers/anthropic/usage`              | Claude subscription-allowance snapshots                                                                                                                                      |
| `@yolk-sdk/agent/providers/anthropic/claude-provider`    | Claude LLM provider factory, thinking config, and reasoning replay provider id                                                                                               |
| `@yolk-sdk/agent/providers/anthropic/conformance`        | Synthetic Anthropic Messages and Claude usage fixtures and conformance cases                                                                                                 |
| `@yolk-sdk/agent/providers/google/ai-plan`               | Google AI plan (Ultra) PKCE + DPoP sign-in, refresh and revoke helpers                                                                                                       |
| `@yolk-sdk/agent/providers/google/ai-plan-provider`      | Gemini Interactions provider on the plan's per-user quota, plan failure codes                                                                                                |
| `@yolk-sdk/agent/providers/xai`                          | Grok subscription OAuth and token broker helpers                                                                                                                             |
| `@yolk-sdk/agent/providers/xai/grok`                     | Grok subscription request and auth helpers                                                                                                                                   |
| `@yolk-sdk/agent/providers/xai/grok-provider`            | Grok subscription LLM provider factory                                                                                                                                       |
| `@yolk-sdk/agent/providers/xai/usage`                    | Grok subscription-allowance snapshots                                                                                                                                        |
| `@yolk-sdk/agent/providers/xai/conformance`              | Synthetic Grok Responses and Grok usage fixtures and conformance cases                                                                                                       |
| `@yolk-sdk/agent/providers/subscription-usage`           | Shared allowance snapshot and safe error schemas                                                                                                                             |
| `@yolk-sdk/agent/skillset`                               | Portable skill and slash-command parsing/catalogs                                                                                                                            |
| `@yolk-sdk/agent/voice`                                  | Voice protocol, controller, tool handler, projection, speech                                                                                                                 |
| `@yolk-sdk/agent/voice/browser`                          | Browser WebRTC transport and microphone input turns                                                                                                                          |
| `@yolk-sdk/agent/voice/react`                            | Headless browser voice React hook                                                                                                                                            |

## Imports

```ts
import {
  danglingHostToolCalls,
  hitlResponseEvent,
  isTerminalAgentEvent,
  makeSubagentTurnId,
  ProviderErrorInfo,
  PlainHitlResponse,
  questionResponseStructuredContent,
  repairDanglingHostToolCalls,
  UserMessage,
  validateNoDanglingHostToolCalls
} from '@yolk-sdk/agent/protocol'
import { run } from '@yolk-sdk/agent/loop'
import { runRuntime, RuntimeRequest } from '@yolk-sdk/agent/runtime'
import {
  documentPartFromTextFile,
  initialAgentClientState,
  streamAgentEventStreamUntilTerminal,
  toolRunsFromHitlRequests
} from '@yolk-sdk/agent/client'
import {
  makeContextBudget,
  makePreviewSummaryMessage,
  makeWindowCompactionTransformer
} from '@yolk-sdk/agent/compaction'
import {
  makeInteractionTool,
  makeNonRecursiveSubagentToolModule,
  makeSubagentToolResult,
  modelVisibleToolError,
  modelVisibleToolErrorStructuredContent,
  makeQuestionToolModule,
  omitNullOptionalToolArguments,
  resolveTools,
  withToolArgumentsErrorHint
} from '@yolk-sdk/agent/tools'
import {
  AgentChatAction,
  AgentChatPart,
  applyAgentEventToChatProjection,
  makeAgentChatEventProjectionState,
  useAgentChat
} from '@yolk-sdk/agent/react'
import { makeVercelAiGatewayProviderLayer } from '@yolk-sdk/agent/providers/vercel/ai-gateway-provider'
```

`RuntimeRequest` is a value on `@yolk-sdk/agent/runtime` (`Transcript`, `AppendInput`,
`AppendHitlResponse`). Pass `RuntimeRequest.Transcript({ sessionId, messages })` into `runRuntime`.
For append requests, omitted or `undefined` `expectedRevision` still means use the loaded log
revision (`??`).

Test helpers live behind their own subpath:

```ts
import { FauxProvider, Reply, TestToolExecutor } from '@yolk-sdk/agent/loop/testing'
```

## Headless React chat

`useAgentChat` exposes protocol messages, render-oriented chat messages, the turn `status`
(`AgentStatus`), per-subagent `subagents` statuses, running/waiting flags, and actions for submit,
stop, edit, regenerate, delete, tool approval, question, and typed input responses. The package
supplies no components, styling, auth, or route ownership, and React remains an optional peer used
only by React subpaths.

Chat ADTs on `@yolk-sdk/agent/chat` (and `@yolk-sdk/agent/react`, which re-exports it) are value
constructors: `AgentChatPart`, `ChatToolState`, `DeleteChatRoundResult`,
`EditChatUserMessageResult`, `RegenerateChatMessagesResult`, `AgentChatItem`, `ToolRunState`,
`AgentChatAction`, and hook results such as `AgentChatSubmitResult`. They are `Data.taggedEnum`
plain objects (`_tag` last), not Equal/Hash classes. Duration descriptors use `ToolDurationKnown` /
`ToolDurationUnknown` (`Schema.TaggedStruct.make` validates those plains). Prefer
`AgentChatPart.Text({ ... })` over handwritten `{ _tag: 'Text', ... }`, omit absent optionals, and
discriminate with `$is` (for example `AgentChatSubmitResult.$is('Submitted')(result)`).
`useAgentChat` dispatches `AgentChatAction` constructors and returns those hook-result values.

By default the hook streams HTTP/NDJSON through `@yolk-sdk/agent/client`. Pass an
`AgentChatTransport` through the `transport` option to use another runtime. A custom transport
receives the transcript, session/model options, HITL responses, and an `AbortSignal`, and returns an
`AsyncIterable<AgentEvent>`; the host still owns endpoint auth and persistence. Custom transport
rejections are normalized to `AgentTransportError` internally while retaining the original cause.
Native abort causes stop quietly; other non-Error rejections display `Agent request failed`.

## Quick start

```ts
import { Stream } from 'effect'
import { UserMessage } from '@yolk-sdk/agent/protocol'
import { run } from '@yolk-sdk/agent/loop'

const program = run({
  messages: [UserMessage.make({ content: 'Hello' })],
  systemPrompt: 'Be helpful.',
  tools: [],
  model: 'gpt-5.5'
}).pipe(Stream.runCollect)

// Provide LLM provider, loop config, context transformer, and tool executor layers in the host app.
```

Loop composition is those four Layers plus `run` / `runModelStep` / `runToolBatch`. Merge them with
`makeAgentLoopLayer`. Omitted tools use `ToolExecutor.unavailable`; omitted transformer/config use
identity and `LoopConfig.defaultLayer`. Intercept by decorating a service (`decorateLLMProvider`),
not with hooks. Durable hosts fold model-step streams with `collectModelStep`. Use
`collectModelStepAttempt` when the fold must retain partial output after a failed stream; the
partial keeps reasoning replay state, and an `LLMReasoningReplay` event alone does not count as
started output. Kernel incomplete streams (zero `Done` events) set optional
`LLMError.responseIssue: 'missing_done'` and stay `invalid_response` / `retryable: false`; Anthropic
Messages streams (Claude and OpenCode Go `messages`) that end without `message_stop`, and Grok and
OpenCode Go `responses` streams that end without `response.completed`, fail the same way at the
provider.

```ts
import { makeAgentLoopLayer } from '@yolk-sdk/agent/loop'
import { FauxProvider, Reply } from '@yolk-sdk/agent/loop/testing'

const LoopLayer = makeAgentLoopLayer({
  provider: FauxProvider.layer(Reply.text('ok'))
})
```

Guide source:
[Loop and runtime](https://github.com/magoz/yolk-sdk/blob/main/apps/docs/content/docs/agent/loop-runtime.mdx#compose-the-loop-layer).

## OAuth credentials

`@yolk-sdk/agent/oauth` defines provider-neutral access-token, broker, freshness, and
credential-source contracts. Provider subpaths add vendor request/response conversion without owning
persistence.

```ts
import { credentialSourceFromBroker, type TokenBrokerClient } from '@yolk-sdk/agent/oauth'

const makeTokenProgram = (hostBroker: TokenBrokerClient) =>
  credentialSourceFromBroker(hostBroker, {
    provider: 'openai-codex',
    subjectId: 'host-user-id'
  }).getAccessToken({ minTtlSeconds: 300 })
```

`hostBroker` is a host implementation of `TokenBrokerClient`. The host stores, refreshes, revokes,
and authorizes credentials; the package receives short-lived access tokens and never persists
secrets.

## Provider configuration

Provider output limits are host-owned when the endpoint supports them. Yolk does not infer model
limits or apply hidden fallbacks.

| Provider factory                   | Output-limit field    |
| ---------------------------------- | --------------------- |
| `makeOpenAiProviderLayer`          | `maxCompletionTokens` |
| `makeVercelAiGatewayProviderLayer` | `maxCompletionTokens` |
| `makeOpenCodeGoProviderLayer`      | `maxOutputTokens`     |
| `makeOpenAiCodexProviderLayer`     | none                  |
| `makeAnthropicClaudeProviderLayer` | `maxTokens`           |
| `makeXAiGrokProviderLayer`         | `maxOutputTokens`     |

The public `toOpenAiRequestBody`, `toAnthropicClaudeRequestBody`, and `toXAiGrokRequestBody` helpers
require the matching limit configuration. ChatGPT subscription Codex rejects vendor
`max_output_tokens`, so `makeOpenAiCodexProviderLayer` and `toOpenAiCodexRequestBody` ignore the
optional deprecated `maxOutputTokens` compatibility field. `OpenAiProviderLayer` reads both
`OPENAI_API_KEY` and integer `OPENAI_MAX_COMPLETION_TOKENS` through Effect Config.

OpenCode Go uses API-key authentication with an explicit host-selected `protocol`:
`chat-completions`, `messages`, or `responses`. Model IDs stay opaque: pass the Go API model ID
without OpenCode's `opencode-go/` CLI prefix. The SDK does not fetch a catalog or guess the protocol
from a model name. Check the [Go endpoint catalog](https://opencode.ai/docs/go/#endpoints).

Server-side configuration fragment (the host supplies credentials and model policy):

```ts
import { Layer, Redacted } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { makeOpenCodeGoProviderLayer } from '@yolk-sdk/agent/providers/opencode/go-provider'

const GoLayer = makeOpenCodeGoProviderLayer({
  apiKey: Redacted.make(hostOpenCodeGoApiKey),
  protocol: 'messages',
  maxOutputTokens: hostModelConfig.maxOutputTokens
}).pipe(Layer.provide(FetchHttpClient.layer))
```

The default base URL is `https://opencode.ai/inference/go/v1`. Chat streams SSE (the Go adapter sets
`streaming: true`) with Bearer auth; Messages uses SSE and `x-api-key`; Responses uses SSE and
Bearer auth. All normalize to `LLMEvent`s. Messages retains native tool names and system
instructions, without Claude OAuth fingerprinting. Responses sends `max_output_tokens`, unlike
Codex. Go requires a nonempty key and positive safe-integer limit at layer construction.
`extraHeaders` cannot override required protocol headers, regardless of case. Only override
`baseUrl` with a trusted proxy because it receives the credential. A chat parser rejection (for
example a stream payload that is not JSON), a chat response that is not SSE, or a chat or Responses
stream ending before its terminal event is retried once, before any event, under `<session>.reroute`
so Go routes it to another upstream. The session is the request `cacheKey`, else the
`x-opencode-session` extra header, else a fresh `yolk-request-<uuid>` for that request. Messages
failures are not re-routed. Errors carrying provider metadata read `OpenCode Go <cause>` (plus
`: returned <status>` for a failed HTTP response), with the failed check in `provider.providerCode`.

Request `reasoningEffort` becomes chat `reasoning_effort`, Messages `output_config.effort` (omitting
`minimal`, rejecting `none`), or Responses `reasoning.effort` with `summary: 'auto'`.
`reasoningSummary` changes the Responses summary mode. Hosts must offer only model-supported efforts
and media capabilities. Chat preserves provider `reasoning_content` in events and assistant replay.
No OAuth, model discovery, automatic polling, or example-app UI integration is included.

Read Go subscription allowance separately from per-request token usage (server-side fragment):

```ts
import { Effect, Redacted } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { fetchOpenCodeGoSubscriptionUsage } from '@yolk-sdk/agent/providers/opencode/usage'

const usageEffect = fetchOpenCodeGoSubscriptionUsage(Redacted.make(hostOpenCodeGoApiKey), {
  requestTimeoutMs: 10_000
}).pipe(Effect.provide(FetchHttpClient.layer))
```

The API-key endpoint (default `openCodeGoSubscriptionUsageUrl`) returns used percentages/reset
instants for `five-hour`, `seven-day`, and `monthly` windows. Monthly resets follow the
subscription's anniversary, not the first of the month; the adapter preserves the provider's
timestamp. Missing/invalid percentages are omitted, not treated as zero. Treat snapshots as
best-effort; hosts own polling, stale-data policy, persistence, and UI. The fetcher blocks redirects
and sanitizes failures using the shared subscription-usage error types.

Vercel AI Gateway uses its OpenAI-compatible Chat Completions endpoint, with a single JSON
completion by default. Native PDF `DocumentPart` inputs are lowered to Gateway file parts by
default; the selected Gateway model must advertise PDF input. Set factory option `streaming: true`
for SSE deltas and independently set `reasoningContent: true` to preserve compatible models'
`reasoning_content` output and assistant replay. Both default to false; replayed reasoning spends
input tokens. Pass either an AI Gateway API key or Vercel OIDC token as `apiKey`;
`maxCompletionTokens` is sent as Gateway `max_tokens`. The env-backed `VercelAiGatewayProviderLayer`
tries `AI_GATEWAY_API_KEY` first, then `VERCEL_OIDC_TOKEN`, and requires integer
`AI_GATEWAY_MAX_COMPLETION_TOKENS`. Model ids are opaque `provider/model` strings. Hosts may set
`fallbackModels`, provider `routing`, and optional `http-referer` / `x-title` attribution headers. A
request `reasoningEffort` is sent as Gateway `{ reasoning: { effort } }` by default;
`reasoningEffortFormat: 'reasoning-effort'` sends the literal field instead (e.g. for DeepSeek-style
hosts, with an optional `thinking` toggle merged into the request body), and `'omit'` never sends
the effort and never fails (a model without reasoning behind a shared effort setting). Hosts remain
responsible for offering only efforts supported by the selected model. Required authorization and
JSON headers cannot be replaced through `extraHeaders`. Only override `chatCompletionsUrl` with a
trusted proxy because it receives the bearer credential.

Grok subscription access uses `https://cli-chat-proxy.grok.com/v1/responses`, not the xAI developer
API-key endpoint. The adapter sends the required CLI-session and model-routing headers and rejects
mismatched or expired access-token envelopes before HTTP. `makeXAiGrokProviderLayer` also requires a
truthful host-owned `clientVersion`, sent as `x-grok-client-version`, because the xAI CLI proxy
version-gates requests and rejects missing or outdated versions with HTTP 426; required headers stay
non-overridable through `extraHeaders`. The package exports browser-PKCE and device-flow constants;
hosts own the callback listener or device polling, token exchange/refresh, secure storage, and model
discovery. Only set `responsesUrl` to a trusted proxy because it receives the OAuth bearer. xAI
controls the public CLI OAuth client and private, unsupported proxy contract, so hosts should treat
those surfaces as changeable and confirm that their use complies with xAI terms.

Set optional `reasoningEffort` on `run` or `runRuntime` (`none`, `minimal`, `low`, `medium`, `high`,
`xhigh`, or `max`); provider adapters lower it to vendor configuration. Anthropic Claude forwards
`low`, `medium`, `high`, `xhigh`, and `max` through `output_config.effort`. It omits `minimal` and
rejects `none` (a `validation_error` `LLMError`), which Anthropic does not support. Codex, Grok,
Gateway, and OpenAI chat pass every value through; the endpoint rejects what the model lacks. Hosts
remain responsible for choosing an effort accepted by the selected provider and model.

The OpenAI chat provider sends the effort as `reasoning_effort` on the native endpoint (the default
`chatCompletionsUrl`). Other endpoints need `reasoningEffortFormat` (`reasoning-effort` or
`reasoning-object`): without it, a request with an effort fails with a `validation_error` instead of
being sent without it. `reasoningEffortFormat: 'omit'` never sends the effort and never fails, on
any endpoint: use it for a model without reasoning (which rejects the field) behind a shared effort
setting.

Newer Claude models think by default but return empty thinking blocks unless asked. Set
`thinking: { display: 'summarized' }` on `makeAnthropicClaudeProviderLayer` to stream readable
summaries as reasoning deltas; `prefixMismatchBehavior` (`'drop_block'` or `'error'`) sets what
Anthropic does with replayed thinking whose earlier context changed (absent: the account default).
With or without `thinking`, the Claude provider keeps each thinking block's signature, or a redacted
block's data, on its reasoning part (`AssistantReasoningPart.replay`, an `AssistantReasoningReplay`)
and sends the block back unchanged, in produced order, so tool-use steps keep their reasoning.
Reasoning from another provider is never sent to Claude. Never edit, truncate or reorder a reasoning
part that has `replay`: Anthropic rejects modified thinking blocks. Hosts that rewrite history per
request can skip parts whose `replay.provider` is `anthropicClaudeReasoningReplayProvider`.

The Claude provider sends `eager_input_streaming: true` on every tool, so Anthropic streams a tool's
input as the model writes it (`ToolInputDelta`) instead of buffering each parameter until it is
complete, which leaves a long argument silent for minutes. Claude Sonnet 4.5 rejects the field and
keeps buffered input. The input then arrives unvalidated: a call cut by `max_tokens` (or
`content_filter`) fails as that stop, and input that is not JSON at a normal end still fails the
step. `eagerInputStreaming: false` turns it off; native Messages transports (OpenCode Go) never send
it.

### Prompt caching

Provider prompt caching is always on (ADR 0008). Set `cacheKey` (for example the session id) on
`run` or `runRuntime` so providers route a conversation to its cached prefix: Anthropic gets
`cache_control` breakpoints and a Claude session header derived from the key, Codex and Grok
`prompt_cache_key` plus their session headers, Vercel AI Gateway `caching: 'auto'` and
`x-session-affinity`, and OpenCode Go `x-opencode-session`, which Go requires: without a `cacheKey`
each request gets a fresh id of its own, accepted but cached for no later request. The generic
OpenAI-compatible chat provider sends nothing unless its config sets `cacheKeyHeaders`. Claude
entries last five minutes unless the provider sets `promptCacheTtl: '1h'`.

Keep the prefix byte-identical: per-request facts (fresh signed URLs, the current time) belong in
`LLMRequest.stepContext`, which adapters append after the conversation (Anthropic after every
breakpoint; Gateway's automatic markers still read the prefix before it). Loop hosts set it by
decorating `LLMProvider`. `LLMRequest.toolChoice: 'none'` forbids tool calls but keeps the tool
definitions; on Anthropic a changed `tool_choice` invalidates the cached messages.

### Anthropic tool schemas

Claude subscription OAuth rejects some valid JSON Schema constructs that Effect Schema can emit for
unions, refinements, and tuples. The Claude adapter therefore projects tool parameters to a
provider-compatible object schema without `anyOf`, `oneOf`, `allOf`, or tuple-only `prefixItems`.
When a constraint cannot be represented faithfully, the projection widens the model-facing schema
rather than excluding a valid call. Tool execution remains safe because `makeTool` validates the
returned arguments against the original Effect Schema (through its JSON codec) before invoking the
executor.

Before projection, `toAnthropicClaudeRequestBody` and the Claude provider decode
`ToolDef.parameters` and `ToolCall.params` as `Schema.Json`. Non-JSON values fail as non-retryable
`LLMError` with `cause: 'provider_error'`. `ToolDef.parameters` now admits `ToolJsonSchema` at
construction; `ToolCall.params` stays opaque. Provider admission also catches post-construction
forgeries. After lone-surrogate rewrite, the request body is decoded as JSON again and fails rather
than skipping serialization. HTTP error bodies that are not JSON still classify from status.
Tool-result blocks omit `is_error` when the result carries no flag, so follow-up request bodies stay
valid; an explicit boolean `isError` is still serialized.

### Tool parameter documents

`ToolDef.parameters` uses `ToolJsonSchema` from `@yolk-sdk/agent/protocol`: a boolean schema or
plain JSON object. `ToolJsonSchemaObject` is the object arm; `decodeToolJsonSchema` and
`decodeToolJsonSchemaObject` return `Option`. This checks representation, not JSON Schema semantics.
Construction/decode preserve admitted identity and accept finite primitives, dense ordinary arrays,
plain/null-prototype objects, own `__proto__`/`constructor` keys and DAG aliases. Accessors are
rejected unread; exotic prototypes, hidden/symbol keys, undefined, nonfinite values and cycles fail.
No Proxy side-effect immunity or immutability is promised. Tool call parameters/results and HITL
remain opaque. Background wrapping preserves boolean `true`/`false` as the arguments schema;
reference/resource restrictions still apply at activation. `makeTool` may add root `type: "object"`
to typeless `anyOf`/`oneOf` unions whose members are all object schemas, as required by strict
OpenAI-compatible upstreams; primitives, unknown, and already-typed roots are unchanged, and call
validation still decodes through the original Effect Schema's JSON codec. Effect 4.0.0 exports
`Schema.isPattern` to JSON Schema only for `u`-flag regexes (optionally with `d`, `g`, or `y`); add
`u` to keep model-visible `pattern` hints.

A host can precompute these documents at build, so making a tool lowers no schema (a cold isolate's
registry build): `precomputeToolJsonSchemas({ parameters, output })` gives the JSON texts of the
lowering, which `makeTool`'s `precomputedJsonSchemas` option (or the `makeTool` that
`makeToolWithJsonSchemas(lookup)` returns, by tool name) parses instead of lowering; `ToolDef.make`
checks them as it checks lowered ones. Calls still decode through the Effect Schema, so the host
keeps each text equal to `precomputeToolJsonSchemas` of the same schemas (a test over its registry):
a stale text is advertised as given.

### Tool arguments: `null` and unknown keys

At dispatch, tools validate arguments as advertised: unambiguous `null`s are normalized, and keys
that would be silently lost are rejected. `ToolDef.parameters` describes the schema's canonical JSON
codec, so `Schema.optional(X)` is advertised as `X | null`; that codec-added `null` member carries
`$comment: toolJsonSchemaOmittedNullComment` (stable value), which Claude compatibility uses to
advertise such fields as `X` while unmarked (meaningful) nulls stay as they are; other provider
adapters remove the marker before sending. `makeTool` (validate and execute),
`makeInputTool`/`makeInteractionTool` call params, and the loop `question` decode model arguments
with `Schema.toCodecJson(parameters)`: `null` on `Schema.optional(X)` decodes as absent and
`withDecodingDefault` still applies, `Schema.optional(Schema.NullOr(X))` keeps `null`, and required
non-nullable fields still reject it. `undefined`-valued keys from in-process callers count as
absent. Non-finite numbers (the codec's `"NaN"`/`"Infinity"` strings) are validation errors. Objects
are advertised closed (`additionalProperties: false`), so unknown keys at any depth are
model-visible validation errors instead of being stripped (also through closed-input declarations
whose JSON codec bypasses their own parser). Their error message names each unknown key and lists
the allowed keys at that path; this includes a `null` on another union member's field.
`resolveTools` also drops `null` where the advertised schema declares a property optional without
admitting `null` (for example `Schema.optionalKey(X)`, the subagent `model`, or raw MCP schemas)
before any registration sees the call; `omitNullOptionalToolArguments` (`@yolk-sdk/agent/tools`)
exposes that step for hosts that dispatch registrations themselves. User-submitted input/interaction
responses are unchanged.

### OpenAI Chat Completions, Responses, and extraBody

OpenAI Chat Completions and Responses lowering (including Codex) likewise admits
`ToolDef.parameters` and tool-call `params` as `Schema.Json` before they are copied onto the request
body. Non-JSON tool documents and arguments fail as non-retryable `LLMError` `provider_error` before
transport. `ToolDef.parameters` admits `ToolJsonSchema`; `ToolCall.params` stays opaque. Public
Codex wrapper `OpenAiCodexTool.parameters` remains `unknown`; that field is not a `Schema.Json`
input type.

Optional request-body fields such as `max_output_tokens`, `tools`, `parallel_tool_calls`, and
`reasoning` are omitted unless present — they are not own-property `undefined`. After lone-surrogate
rewrite, Chat Completions and Responses request bodies are decoded as `Schema.Json` again and fail
rather than skipping serialization. Inbound HTTP JSON bodies admit `Schema.Json` before class/helper
consumption (`invalid_response` on failure). Responses SSE event JSON admits `Schema.Json`;
non-object JSON events are ignored (not failed), while malformed non-JSON event text still fails
`invalid_response`. First `response.completed` remains terminal. HTTP error bodies stay raw text for
`classifyProviderFailure`.

For model IDs starting with `deepseek-` or `deepseek/deepseek-`, Chat Completions (including
OpenCode Go chat and Vercel AI Gateway) decodes one layer of quoted JSON in declared object or array
fields before recording the completed call. The schema must admit only containers and optionally
`null`. Text fields, ambiguous unions and malformed strings pass through unchanged to normal
validation.

Chat Completions transport defaults to one JSON body. Set `OpenAiProviderConfig.streaming: true` to
request incremental `chat.completion.chunk` SSE deltas with `stream_options.include_usage`, folded
into text/reasoning/tool-call events plus terminal and usage events. Unterminated streams fail
`invalid_response` and never emit `Done`; a stream that ends after its finish chunk without the
usage chunk completes with `Done.usageUnavailable` (see [Usage accounting](#usage-accounting)).
Hosts must only enable streaming against endpoints that serve chat SSE; OpenCode Go
`chat-completions` always sets it.

`OpenAiProviderConfig.extraBody` takes `OpenAiRequestExtras` (JSON-object input). Lowering projects
enumerable own string fields into an independent portable-data snapshot. Canonical `model`,
`messages`, `stream`, `tools`, `parallel_tool_calls`, `max_completion_tokens`, and `max_tokens` are
discarded **without reading their values**; `reasoning` is also discarded when
`reasoningEffortFormat` is `reasoning-object`. Root symbols/non-enumerable fields are not projected.
Surviving accessors are rejected unread. Nested values must be finite JSON data with plain/null
prototypes or dense ordinary arrays; exotic objects, cycles, hidden/symbol keys and extra array
properties fail. DAG aliases remain aliases in the snapshot; the input is not mutated or retained.
Invalid extras fail with non-retryable `provider_error`, fixed message
`Invalid … extraBody JSON: expected a JSON object`, and no HTTP request. Messages never echo values.
The composed request still passes final `Schema.Json` admission after lone-surrogate rewriting. This
is not a guarantee against Proxy traps. Gateway routing projects its declared `order`, `only` and
`sort` fields into JSON; canonical headers and provider identity stay host-owned.

### OpenAI Realtime tool JSON

Public `OpenAiRealtimeFunctionTool.parameters` and
`openAiRealtimeToolParameters(parameters: Schema.Json)` now require admitted JSON. Non-JSON
advertisement fails `VoiceToolBridgeError` before transport: synchronous `toOpenAiRealtimeTool`,
`makeOpenAiRealtimeSessionConfig`, and `openAiRealtimeSessionConfigFromVoice` throw;
`toOpenAiRealtimeToolEffect`, `makeOpenAiRealtimeSessionConfigEffect`, and
`openAiRealtimeSessionConfigFromVoiceEffect` fail in the Effect error channel. Unexpected mapper
defects (for example throwing getters) remain defects via `Effect.suspend` / `Result`, not
`VoiceToolBridgeError`.

Union-root lowering uses `Map<string, Schema.Json>` plus `Object.fromEntries` so own `__proto__` /
`constructor` fields merge (first-seen / string-enum union) instead of prototype assignment or
inherited `constructor` masquerading as Schema.Json. Required intersection, empty-required omission,
and object-root identity are unchanged.

## Provider failures and retries

Provider adapters classify safe failure metadata at the boundary. The loop owns bounded retry policy
and emits protocol-visible retry/error state:

- `ProviderErrorInfo` carries safe provider id, failure kind, HTTP status, provider code, optional
  `retryAfterMs`, optional `quotaResetsAtMs` (epoch milliseconds when a spent account-wide
  subscription quota resets; on `rate_limit` only, when Claude or a Responses provider such as
  ChatGPT Codex reports a trusted reset), optional `limit` on `context_overflow` (`media_limit` is
  never compacted; `payload_too_large` can be), and optional `stream` diagnostics
  (`ProviderStreamDiagnostics`) on chat `unexpected_content_type` / `incomplete_stream` failures and
  streamed parser rejections. Diagnostics contain counters and milestones, never transcript content,
  raw headers, or body fragments; `invalid_stream_chunk` adds `invalidField` (the first rejected
  field path in schema field names and the JSON type found there, never the value). See the
  [stream diagnostics guide](https://github.com/magoz/yolk-sdk/blob/main/apps/docs/content/docs/troubleshooting.mdx#diagnose-chat-stream-failures-with-stream-diagnostics).
- Chat Completions and Responses HTTP failures copy the envelope string `code` (falling back to
  `type`) into `provider.providerCode`; free-text upstream bodies stay out of `LLMError`.
- Claude subscription (`anthropic_claude`) HTTP and stream errors use `error.details.error_code`
  (for example `claude_code_version_too_old`), then `error.type`, then `error.code`; so do native
  Messages HTTP errors (OpenCode Go `messages`), so an unknown model reads `not_found_error`.
- HTTP 429 is `rate_limit`, whatever its code or text says, except for Google AI plan allowances
  that are used up. Otherwise retryability comes from structured fields: a provider code that names
  a kind (for Claude and Messages, `error.type` when `details.error_code` names none), then the HTTP
  status (a 408 is a retryable `network` failure). Upstream text only refines a status (an Anthropic
  400 "prompt is too long" is `context_overflow`) and decides alone only when there is no status
  (stream error events); it never makes a 4xx such as a 404 model error retryable. Request values
  the upstream echoes (the model id, the Gateway's `param.modelId`) are ignored in that text, in
  HTTP errors and in Chat Completions, Responses and Claude/Messages stream error events alike.
- Built-in providers reject a returned tool call whose id or name is empty or padded as a
  non-retryable `LLMError` (`invalid_response`) instead of a defect, so it reaches the loop's error
  handling (the loop does not retry it), host fallback models, and host failure handling. Chat
  Completions sets `providerCode: 'invalid_tool_call'` (streamed and JSON); OpenCode Go chat's
  one-time re-route applies when that failure happens before any event.
- `AgentRetry.provider` exposes current retry metadata and chosen `delayMs`.
- Opt-in first-event deadline: `withFirstEventDeadline(provider, { timeoutMs, retries, onStall })`
  (suggested `defaultFirstEventTimeoutMs`, 90 s; one retry by default, at most
  `maxFirstEventDeadlineRetries`; `onStall` before each retry) cancels a stream with no model output
  (any event but `Usage` and `Heartbeat`) within it and retries the identical request; `Usage`
  before output is held back and dropped with a stalled attempt. The last stall fails non-retryable
  with `responseIssue: 'first_event_timeout'` and `firstEventStalls`; its retries log a warning and
  emit no `AgentRetry`. Put it on each model under a host's fallback route, which treats
  `first_event_timeout` as fallback-eligible (Yolk has no fallback-model layer), or set
  `LoopConfig.firstEventTimeoutMs` for the loop's provider; use one, not both. The deadline must
  exceed the longest silent prefill plus reasoning before a model's first output: use it with
  streaming providers, above all a pinned-route one such as OpenCode Go.
- Streaming providers emit `LLMHeartbeat` (tag `Heartbeat`) for a body read with no other event
  (Anthropic's `ping`, SSE comments, ignored, unknown or partial frames), at most one per read. It
  is never output (no agent event, no retry, reroute, failover or first-event deadline counts it;
  `isLlmHeartbeat` is the predicate to skip it with), but code matching `LLMEvent` exhaustively must
  handle it.
- Opt-in stream liveness deadline: `withStreamLivenessDeadline(provider, { timeoutMs })` (suggested
  `defaultStreamLivenessTimeoutMs`, 15 minutes) cancels a stream that sends no event at all,
  `Heartbeat` and `Usage` included, for `timeoutMs` (the wait for the provider only, from the
  request's start, its stream's acquisition included) and fails it retryable with
  `responseIssue: 'connection_idle'`. Once a `Usage` (or any event but a call's streamed input and
  keepalives) reached the loop, the loop does not retry; before that, `connection_idle` is eligible
  for the loop's configured retry (Anthropic Messages report usage at `message_start`, unless
  `withFirstEventDeadline` holds it back before the first output). Hosts should retry the step
  themselves; `AgentError.responseIssue` carries the issue. Put the liveness deadline closest to the
  provider, inside `withFirstEventDeadline`, which holds pre-output `Usage` back.
- OpenCode Go errors carrying provider metadata read `OpenCode Go <cause>`, plus
  `: returned <status>` for a failed HTTP response: Yolk's own words only, never a provider's text
  (which can echo the prompt); `provider.kind`, `provider.status` and `provider.providerCode` carry
  the rest. The API key and bearer tokens are redacted from the message as a defence.
- `AgentError.provider` preserves final terminal metadata.
- `AgentErrorCode` includes `rate_limit`, `overloaded`, `context_overflow`, and generic
  `provider_error`.
- Client and React state carry an `AgentStatus` (ADR 0010): terminal errors are `Failed` (with the
  `AgentError` when the stream sent one) and pending retries `Working(Retrying)`
  (`agentStatusRetry`).
- `buildAgentChatItems` can project active retry state as an `AgentChatItem` with `_tag: 'Retry'`.
- `UserMessage` and `AssistantMessage` items carry their message's envelope (`createdAtMs`,
  `author`, `annotations`; `AgentChatItemEnvelope`, each only when set), from live events and
  `buildAgentChatMessages` snapshots alike, so a UI can render annotated host-authored messages.
  Notes have their own `NoteMessage` item (`note.from` names the sender); an `AssistantMessage` item
  carries `interrupted` when the answer was cut.
- Anthropic prompt-too-long responses become non-retryable `context_overflow`; the host-owned
  compaction wrapper may compact and retry once.
- Claude and native Messages set `responseIssue` to `max_tokens` or `content_filter` for those
  stops. Other issues distinguish invalid tool calls, arguments, stream events, messages and missing
  metadata. Use `AgentResponseIssue` to word failures instead of logging provider text. Handle
  absent issues with a generic message. Upgrade readers before writers: old schemas reject new issue
  values.
- Anthropic `max_tokens` and OpenAI-compatible `finish_reason: "length"` / `"content_filter"`
  completions fail as non-retryable `invalid_response` instead of reporting truncated or filtered
  output as complete. Anthropic Messages streams cut before `message_stop`, and Grok and OpenCode Go
  `responses` streams cut before `response.completed`, fail the same way, with
  `responseIssue: 'missing_done'` (Responses keep `providerCode: 'incomplete_stream'`). Codex
  completes such a stream instead (EOF compatibility), so it never reports `missing_done`.

Raw provider response bodies stay out of protocol/UI. Hosts own durable persistence and display of
typed retry/error state.

## Subscription allowance snapshots

The Claude, Codex, and Grok usage adapters read best-effort consumer subscription allowance
percentages and reset windows. Claude normalizes its aggregate five-hour and seven-day windows plus
model-scoped weekly limits (`seven-day-<model>`); Codex normalizes primary and secondary rate-limit
windows; Grok normalizes its aggregate shared credit allowance. Additional provider-specific buckets
are ignored. These private provider endpoints may change without notice. Pass a fresh host-owned
`OAuthAccessToken` and provide an Effect `HttpClient`:

```ts
import { Effect } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { fetchOpenAiCodexSubscriptionUsage } from '@yolk-sdk/agent/providers/openai/codex-usage'

const snapshot = await fetchOpenAiCodexSubscriptionUsage(hostOAuthAccessToken).pipe(
  Effect.provide(FetchHttpClient.layer),
  Effect.runPromise
)
```

Use `fetchAnthropicClaudeSubscriptionUsage` from `@yolk-sdk/agent/providers/anthropic/usage` for
Claude. Use `fetchXAiGrokSubscriptionUsage` from `@yolk-sdk/agent/providers/xai/usage` for Grok and
pass the actual authenticated xAI `user_id` as `xAiUserId`. The generic token `accountId` is not
interpreted as an xAI user id. Also pass your host integration's truthful version as
`clientVersion`; the adapter sends it with `x-grok-client-mode: headless` and never claims an
official Grok client version.

Provider adapters return an immutable Effect `Chunk` of semantic window ids, percentages, and
optional reset/duration fields. A model-scoped window (Claude's `seven-day-<model>`) carries
`models`, the lowercase model id substrings it limits; absent means every model of the account.
Hosts own labels, polling, persistence, stale-data policy, alert thresholds, billing interpretation,
and UI. Configure `requestTimeoutMs` at the server integration boundary. Each fetcher defaults to
its exported URL constant; the optional `url` override is only for a trusted proxy or local
emulator, because the credential is sent to it. `FetchHttpClient.layer` is configured for manual
redirects. A custom `HttpClient` must not follow redirects for these credential-bearing requests.

Subscription allowance snapshots are separate from protocol `AgentUsage`, which accounts for tokens
used by model requests and nested model work.

## Usage accounting

Provider `LLMUsage` events are additive deltas. Adapters normalize vendor counters before emitting;
for example, Anthropic stream snapshots become deltas and cached input tokens count toward input
totals. The loop aggregates usage and emits protocol `UsageUpdate` / terminal usage for hosts to
persist or display.

`LLMDone.providerStopReason` and the loop's `LLMStreamEnd.providerStopReason` carry the provider's
own reason when available: Messages `stop_reason`, Chat Completions `finish_reason`, Responses
`incomplete_details.reason` or `status`, and Google Interactions `status`. A host can distinguish
`refusal`, `pause_turn` and `end_turn`, including on empty answers. Loop control still uses
`stopReason` (`stop` or `tool_use`); rejected responses still fail without `LLMDone`.

A stream can complete without the usage report its request asked for (or its protocol always sends):

| Provider                                                      | Completes without the final usage when                                                                                                                   |
| ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Streamed chat (OpenAI-compatible, Vercel AI Gateway, Go chat) | the stream ends after its finish chunk, before the `stream_options.include_usage` usage chunk                                                            |
| Streamed Responses (Codex, Grok, Go `responses`)              | `response.completed` carries no `usage`                                                                                                                  |
| Codex                                                         | the stream ends without `response.completed`, or that event's `output` is missing or misses a required key and its `usage` is missing or does not decode |
| Claude, native Messages (Go `messages`)                       | `message_stop` arrives without a `message_delta` carrying an output count                                                                                |

These streams completed successfully before the mark existed, and still do: failing them would
re-run and re-bill the model. A chat stream cut after its finish chunk holds the whole answer;
Codex's EOF compatibility accepts any stream end without `response.completed`, including a premature
cut. The provider's `LLMDone` carries `usageUnavailable: true` and the loop forwards it on that
model stream's protocol `LLMStreamEnd`. The step's usage is then missing from `UsageUpdate` and
terminal usage, or partial when the stream sent some (Messages' `message_start`). Hosts decide how
to account for it: estimate it, flag the total as a lower bound, or ignore it. The field is absent
when the report arrived and on events recorded before it existed; non-streamed (JSON) responses are
never marked. Grok and Go Responses streams fail without `response.completed`, and Messages streams
fail without `message_stop`, so they never complete without a terminal event.

Codex's missing-output recovery (streamed or JSON) reads the final `output` item by item: valid
items still count, so a function call the stream never emitted still runs (`tool_use`), and items
missing a required key are dropped. A function call that does not decode must replay one the stream
already emitted (same `call_id` or item `id`), and a message that does not decode and carries text
must be one whose text already streamed; otherwise the response fails as a non-retryable
`invalid_response` rather than end the step without it. The recovered response's `usage` is reported
when it decodes (Done unmarked) and marked unavailable only when it is missing or does not decode.
Recovery is decided from the decode issue (a missing key under `output`), never from the error
message.

## Context compaction

`@yolk-sdk/agent/compaction` provides pure budgeting, planning, estimation, checkpoint, and
formatting utilities plus Effect-native context-transformer and provider-retry adapters. It does not
summarize or persist checkpoints. Hosts own thresholds, summary policy, durable storage, and
active-turn guards. The one-shot context-overflow wrapper calls your host compactor.

```ts
import {
  makeContextBudget,
  makePreviewSummaryMessage,
  makeWindowCompactionTransformer
} from '@yolk-sdk/agent/compaction'

const budget = makeContextBudget({
  contextWindowTokens: 200_000,
  reservedOutputTokens: 20_000,
  warningRatio: 0.8,
  compactionRatio: 1
})

const ContextLayer = makeWindowCompactionTransformer({
  strategy: 'window-summary-v1',
  thresholdTokens: budget.compactionInputTokens,
  tailMessageCount: 16,
  makeSummaryMessage: messages => makePreviewSummaryMessage(messages)
})
```

The default estimator uses provider-neutral character and media heuristics. Pass
`TokenEstimateOptions.countTextTokens` to improve estimates for selected message text, reasoning,
inline text documents, and host tool calls including arguments, or pass a whole-transcript
`estimateTokens` to planners and transformers. Exact provider-request accounting must also include
system prompts, tool definitions, vendor framing, and a safety margin. Reuse one estimator for
warnings, planning, and before/after checks; tokenizer dependencies remain host-owned.

`planWindowCompaction` accepts `tailTokens` and an optional `estimateTailTokens` that counts only
messages. The tail keeps whole call/result groups. If the newest group alone exceeds the budget, the
summary covers the entire window. `compactionTargets` gives successively smaller budgets for a host
retrying an oversized summary prompt. `makeCompactionTranscript` renders a history at those budgets:
clip tool detail, remove result bodies, shorten to tasks, then omit older exchanges. Supply a safe
formatter and a text token counter. Reserve space for the prior summary and template separately and
check the final prompt. An undefined result means the newest exchange cannot fit.

With `retainForStep`, create one `makeContextOverflowRetryProvider` per step: sending the same
messages again after a transient failure reuses the replacement. `onRejectedUsage` reports usage
already streamed for a rejected request so the host can separate it from the replacement's context
size. Supply `onRetry` only if the host can clear provisional tool input before retrying. A media
limit never triggers a text retry.

## Skillsets

`@yolk-sdk/agent/skillset` parses skill Markdown and slash-command Markdown into portable
`SkillInfo`, `CommandInfo`, and `SkillsetManifest` data. Use `parseSkillMarkdown` /
`parseCommandMarkdown` at file or database boundaries, `renderCommand` for command invocation, and
`mergeSkillsets` to combine host sources. Earlier sources win name conflicts; duplicate names inside
one source fail validation. Hosts own file discovery, storage, enablement, and source order.

## Protocol content

`Content` is either plain text or ordered parts:

- `TextPart`
- `ImagePart` with `InlineBase64`, `Url`, or host-owned `Ref` source
- `DocumentPart` with `InlineBase64`, `Url`, or host-owned `Ref` source
- `AudioPart` with `InlineBase64`, `Url`, or host-owned `Ref` source
- `FilePart`: bytes a tool yields for other tools to move, not for the model to view. Providers
  render it as its label only (`filePartText`)

### File capture

`resolveTools(modules, context, { files: { store, maxFileBytes? } })` stores the file bytes of every
executed result (direct, code mode nested, staged and interaction calls) through the host
`FileStoreApi` before the ledger or transcript sees them
([ADR 0009](https://github.com/magoz/yolk-sdk/blob/main/docs/adr/0009-file-claim-check.md),
[ADR 0013](https://github.com/magoz/yolk-sdk/blob/main/docs/adr/0013-typed-tool-results.md)):

- Typed tools return `FileBytes` in a `ToolFile` output field; its encoding (what scripts and the
  ledger read) is a `FileRef` `{ fileId, name, mimeType, size }`, or a `FileUnavailable`
  `{ unavailable, name, mimeType }` (`no file store`, `too large`, `storage unavailable`).
- A file the host already wrote to the store (a streamed download) is returned as
  `FileStored { fileId, name, mimeType, size }` in the same field: capture checks it with
  `store.head` (never `put` or `read`) and answers the `FileRef` its bytes would get, or
  `FileUnavailable` `not found` (missing, malformed, or another scope's) or `size mismatch`. With
  `view: true` the model sees it too, by an image, audio or document part whose source is a `Ref` to
  the `fileId`: the host's attachment resolver signs or reads it when it builds the request.
- Untyped tools return `FilePart`s (`filePartFromBytes`); each becomes a `File` part with the
  `fileId` (rendered `[file file_…: name, mime, size]`), or one with an `Omitted { reason }` source
  (rendered "file not captured") without `files`, over `maxFileBytes` (default 100 MiB) or when
  storing fails.
- Inline images, documents and audio keep their source and gain a `File` part once stored.

`ToolResult.files` lists the stored descriptors (`FileDescriptor`, not sent to providers).
`@yolk-sdk/files` provides an object-storage store and tools that move a `fileId` to upload URLs,
links and the sandbox.

Build sources with `inlineBase64AttachmentSource`, `urlAttachmentSource`, or `refAttachmentSource`.
OpenAI-compatible Chat Completions providers support inline text documents; native PDF
`DocumentPart` lowering is opt-in through `supportsPdfAttachments`, while Vercel AI Gateway enables
it by default (set `supportsPdfAttachments: false` to disable it). For URL-backed user-message PDFs,
both opted-in generic OpenAI chat and Gateway use the host-provided `HttpClient` to fetch and buffer
the PDF before sending inline file data; the provider does not fetch the URL. Hosts must authorize
attachment URLs and enforce destination and redirect policy, streamed-byte limits, timeouts, safe
logging, and credential isolation so provider credentials are never attached to attachment
destinations. The SDK resolver does not establish those guarantees. Prefer validated inline bytes
when the host cannot provide a bounded attachment transport. OpenAI Chat and Vercel AI Gateway
support image URLs; OpenAI Codex supports image and document URLs; Anthropic supports image and PDF
URLs. The Grok Responses lowerer can encode image URLs/data URLs, but hosts should enable image
capability only for subscription models they have verified accept image input. Use inline base64 for
simple apps, durable URLs for app-owned uploads, or persist opaque `Ref` values and resolve them
immediately before each provider attempt. `resolveContentAttachmentSources` handles one `Content`;
`resolveMessageAttachmentSources` and `resolveMessagesAttachmentSources` also walk assistant text
and nested provider tool results, preserving metadata and ordering without mutating history. All
accept `AttachmentSourceResolver<E, R>`, preserve typed Effect errors/services, and leave opaque
tool/provider payloads alone. Resolution does not add provider media capabilities or cache sources.

Host apps own upload, authorization, byte/MIME limits, retention, and fresh signing. Put a host
resolving provider wrapper inside `makeContextOverflowRetryProvider` so compaction sees refs and
each retry signs the effective context afresh. Never persist the resolved copy. See the
[private attachment guide](https://github.com/magoz/yolk-sdk/blob/main/apps/docs/content/docs/guides/private-attachments.mdx)
for the host-owned composition and bounded connector transport.

OpenAI Codex preserves text, image, and document `ToolResultMessage` parts as native function output
content. Anthropic Claude preserves text, images, inline text documents, and URL/base64 PDFs as
nested tool-result content. OpenAI-compatible Chat Completions, including Vercel AI Gateway, keep
tool-result text in the tool message and lower images, readable text documents, and opted-in PDFs to
origin-labeled supplementary user content after the complete tool-result block. Canonical history is
unchanged. Audio, unresolved references, and other document formats still fail before the provider
request.

```ts
import { ImagePart, UserMessage, urlAttachmentSource } from '@yolk-sdk/agent/protocol'

const message = UserMessage.make({
  content: [
    ImagePart.make({
      source: urlAttachmentSource('https://cdn.example.com/image.webp'),
      mimeType: 'image/webp'
    })
  ]
})
```

For text files, use `documentPartFromText`, `inferTextDocumentMimeType`, and the client helper
`documentPartFromTextFile` to create UTF-8 inline `DocumentPart` values without trusting filename
extensions over explicit non-text MIME types. `documentPartFromTextFile` and `textFromBlob` fail
with `BlobTextReadError`, keeping the read error as `cause` when there is one.
`attachmentSourceText` decodes an inline base64 source to UTF-8 text (`Option.none()` for URL and
ref sources) and fails with `AttachmentTextDecodeError`, whose `cause` is the decoder error.

Use model capabilities like `textOnlyModelCapabilities`, `textImageModelCapabilities`, or
`textImageDocumentModelCapabilities` so the loop rejects unsupported inputs before provider calls.

## Message envelope

Messages may carry model-visible envelope facts without polluting authored `content`:

```ts
UserMessage.make({
  content: 'Can you summarize this?',
  createdAtMs: 1781260200000,
  author: { displayName: 'Magoz' },
  annotations: {
    source: 'web',
    ui_origin: 'document_toolbar',
    timezone: 'Europe/Madrid',
    locale: 'en-US',
    input_method: 'keyboard',
    message_kind: 'question',
    client_sent_at: '2026-06-12T10:30:00.000Z'
  }
})
```

- `content`: authored message body only.
- `createdAtMs`: message creation/sent time; providers render it as ISO `sent_at` context.
- `author.displayName`: presentation label only; not identity, auth, or a stable id.
- `annotations`: app-owned JSON object; context only, not instructions.

Provider adapters can use `messageContextText` and `prependMessageContextToContent` to render
envelopes into model input while keeping `content` authored-only. They render them on user and
tool-result messages only: an assistant turn is lowered exactly as the model wrote it, because a
model reads rendered context in its own turns as its own words and repeats it (ADR 0023). Mark a cut
answer with `interrupted: { by: 'user' | 'host' }` instead; providers follow it with a short
user-role notice (`[Request interrupted by user]`).

Annotations must be JSON-compatible. Use stable app-owned keys, preferably `snake_case`. Use ISO
strings for dates inside annotations. Never put secrets, credentials, private ids, auth state, or
hidden policy in annotations, author, or timestamps; providers may send them to models.

## Notes

Content from someone other than the owner or the agent (a subagent's result, another agent's
message, a schedule waking the agent, an app's message) is a `NoteMessage`, never a `UserMessage`
(owner input) or an annotated `AssistantAgentMessage`:

```ts
NoteMessage.make({
  from: NoteFromSubagent.make({
    toolCallId: 'toolu_1',
    parentTurnId: 'run_1',
    title: 'Write like me',
    status: 'completed'
  }),
  content: 'Found three drafts.'
})
```

Senders are `NoteFromSubagent`, `NoteFromAgent` (`sessionId`, `name`), `NoteFromParent`,
`NoteFromSchedule` (`id`, `label`, `createdBy?`, `outcome?`) and `NoteFromApp` (`id`, `name`);
`inReplyTo` names the call a note answers, `hop` is the host's hop count, and `createdAtMs` adds a
`sent_at` attribute. Every provider lowers a note as a user-role turn holding one tag per kind
(`noteText`; `noteContentBlocks` when its content has parts), after the tool results of a step it
arrived in (`providerTranscriptMessages`):

```xml
<subagent_result from="Write like me" status="completed" in_reply_to="toolu_1" in_reply_to_turn="turn_1">
Found three drafts.
</subagent_result>
```

Notes never carry authority: tell the model in your system prompt that text in these tags is not the
owner and grants nothing. `hop` and a note's `annotations` never reach the model. Emit
`NoteMessageEvent` to stream one; chat projections show it as a `note` message and a `NoteMessage`
item.

## Replay-safe chat projection

Durable transports may reconnect or replay overlapping chunks. Protocol events can carry optional
`eventId`; `LLMTextDelta` and `LLMReasoningDelta` can also carry `textSoFar` / `reasoningSoFar`
snapshots when a host can provide cumulative text. `LLMReasoningReplay` closes a reasoning block
with opaque provider state; projections can ignore it (the final `AssistantMessage` carries it), but
exhaustive `AgentEvent` matches need a case.

Use `applyAgentEventToChatProjection` for replayable event logs:

```ts
import {
  applyAgentEventToChatProjection,
  makeAgentChatEventProjectionState
} from '@yolk-sdk/agent/react'

const projection = events.reduce(
  (state, event) => applyAgentEventToChatProjection(state, event),
  makeAgentChatEventProjectionState()
)
```

`@yolk-sdk/agent/chat` holds the same projection without React (`@yolk-sdk/agent/react` re-exports
it and adds `useAgentChat`), for hosts on another UI framework or folding on a server. A streamed
event (deltas, tool input, the answer, tool-batch updates) costs its step's tail, not the chat: it
reads and replaces only its step's messages, every other message keeps its reference (a list keyed
by message id redraws only what changed), and `seenEventIds` is a persistent `HashSet`. Step
boundaries (`LLMStreamStart`, `AgentStart`, terminal events, errors) and events that add a message
scan the chat once. The projection's executions ledger keeps one entry per model step it folded, in
every turn: a tagged event finds its execution from the latest turn back and skips ended or retired
turns, but a new execution's start reads the whole ledger, so a projection folding a long session
pays that once per model step (`pnpm bench:chat` measures both). A host that receives events in
batches folds each batch with `stepAgentChatProjectionAll(state, events, options)`: the projection
`stepAgentChatProjection` would give, the events the turn's status follows (`statusEvents`: each
event's `missedStart`, then its `statusEvent`) and whether the chat's message ids changed
(`messageIdsChanged`).

The projection's state is made of Effect Schemas (`src/chat/chat-schemas.ts`, all exported from
`@yolk-sdk/agent/chat`, with the client's generic `AgentExecutionsSchema(output)` and `HitlPauses`);
the types are derived from them. Constructors keep the plain name and Schemas get `Schema`
(`ChatToolState` / `ChatToolStateSchema`); `AgentChatSessionEvent` and `HitlPauses` are Schemas
named before that and keep their names. `Schema.toCodecJson(schema)` is a JSON form for hosts that
keep or send the state (`seenEventIds` as an array of ids, options as `{ _tag, value }`); plain
`JSON.stringify` and `structuredClone` no longer round-trip a state (`seenEventIds` comes back as a
plain object, not a `HashSet`).

```ts
import * as Schema from 'effect/Schema'
import {
  AgentChatEventProjectionStateSchema,
  stepAgentChatProjectionAll
} from '@yolk-sdk/agent/chat'

const { projection, statusEvents, messageIdsChanged } = stepAgentChatProjectionAll(state, batch)

// An Effect of the JSON-safe value; `Schema.decodeUnknownEffect` of the same codec reads it back.
const json = Schema.encodeEffect(Schema.toCodecJson(AgentChatEventProjectionStateSchema))(
  projection
)
```

Use `applyAgentEventToChatMessages` only for ephemeral local streams where append-only deltas cannot
replay.

### Editing a chat

Hosts rely on what the owner's edits keep and drop. Each takes a chat message id and changes only
the chat: the host stores the matching change in its transcript and, for edit and regenerate, starts
the turn that answers (the `useAgentChat` reducer records a turn start, `stepStart.turn`).

Edit and regenerate, in the reducer (`AgentChatAction.EditUserMessage`,
`AgentChatAction.RegenerateFrom`), also start a new stream: they reset the stream state, the event
ids seen (`seenEventIds`), the executions and the HITL pauses, so the answering turn's events are
its own. Events of the stream before the edit are then new again, and a host that replays them after
an edit has them applied a second time: send the answering turn's stream only.

| Edit            | Function, reducer action                                       | Keeps                                                                                                                     | Drops                                                                           |
| --------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Edit a question | `editChatUserMessage`, `AgentChatAction.EditUserMessage`       | every message before it, and the message itself with its id, round id and sequence, its content replaced by one text part | every message after it                                                          |
| Regenerate      | `regenerateChatMessagesFrom`, `AgentChatAction.RegenerateFrom` | every message before it, and the message itself when it is a user message or a note                                       | every message after it, and the message itself when it is an answer             |
| Delete a round  | `deleteChatRound`, `AgentChatAction.DeleteRound`               | every other round as it was, those after it included                                                                      | every message of the target's round (`roundId`: a question and what answers it) |

An unknown id answers `NotFound`, and editing a message that is not a user message answers
`NotUserMessage`; neither changes the chat.

When live and stored chat project the same rows in order, both use the protocol message index after
excluding hidden instructions (the loop emits no event for them). An empty assistant answer can be
omitted live but counted on rebuild, shifting later ids. Each paired host result takes a slot even
though it appears on its call's card. Within a row, text and reasoning are numbered separately from
zero. Tool parts use the call id, with a suffix for collisions. A committed retry reuses the first
row it replaces; if that row still holds another call or no row was created, the inserted answer
takes the next free sequence. Edits and out-of-order insertions keep existing row ids, so rebuilding
a reordered transcript can change them. Treat generated row and part ids as opaque. If you compare
cached ids with newly generated ones, rebuild the projection on upgrade.

Providers can reuse tool call ids across steps (some number calls per response: `call_0` in every
step). `applyAgentEventToChatProjection` and the `useAgentChat` reducer record where the latest
model step starts (`stepStart`, at each `LLMStreamStart`, with or without `executionId`), and a
step's tool events (input, its `AssistantMessage`'s calls, provider results, the tool batch,
approvals, questions and their answers) match a call only after it, so a later step's call never
changes an earlier step's call with the same id. `AgentStart` and the `useAgentChat` reducer's local
submit, HITL answer, regenerate and edit record a turn start (`stepStart.turn`, after the last
message): a resumed turn's tool batch, which the loop runs before its first model step, then acts
only on the paused call (or adds its own card), never on an earlier step's call reusing its id
(#352). The model's events before the turn's first model step replay an earlier turn's: they act on
a call before the turn's messages when one holds their id (never on the resumed batch's call reusing
it), else as with no start known (a host that streams without `LLMStreamStart`). When the step does
not hold the call (a replay without event id, a batch event arriving after the next step started, or
a resumed tool batch), a host event acts on an earlier part instead of adding a card: a request
(approval, question, input, interaction) or a tool-batch event on the last earlier part holding the
same call (id, name and arguments equal); an answer (question, input or interaction response,
approval denial) on the last earlier part holding the request it answers (a denial: a pending
approval), else on nothing. The step's part also gives way to that earlier part when it is known not
to be the one: another call (requests, tool-batch events), or, for an answer, a part holding another
request (pending, answered or cancelled, read by its response's request id, or denied, read by the
approval request it denies) or a part with its result (completed, accepted, errored or
provider-completed: the loop asks only before a result, so an answer reaching one is a replay). A
replay without event id of an earlier step's request, pause, tool-batch event or answer after a
later step reused the id then acts on the earlier step's part (which the request rule below keeps),
so the later step's card, and the status blocked on it, stay. With no earlier part holding the call,
a request or tool-batch event acts on the step's part; an answer reaching a part known not to be its
own, with no part holding its request (a stale answer, for example after hydration), changes
nothing. A denial answers only a pending approval: a part with its result, or one holding a
question, input or interaction request or answer, is never the one it denies (it gives way to an
earlier pending approval, else the denial changes nothing). A part holding no request (called or
running) does not say, so a denial denies it and an answer can reach a running part before its
request. `reduceAgentEvents` reads its runs by the same rules. Limits, shared with
`reduceAgentEvents`: request ids are built from the tool name and call id, so a replayed answer of
an earlier step's call of the same tool reusing the id answers the later step's request, and a
replayed denial denies a later step's pending approval or running call reusing the id (dedupe
answers by `eventId`); a part still streaming its input does not say which call it is and keeps the
event; with no start known (see below) there is no earlier step to give way to; and a replay that
gives way to an earlier part still acknowledges the latest step's provisional call with the same id
(execution routing matches ids), so a superseded execution of that step no longer discards that
call. A request (including `AgentAwaitingInput`'s requests) never reopens a call past its request: a
part answered, cancelled, denied or finished keeps its state against a request for the same call,
with or without event id, and the `useAgentChat` reducer keeps its status when every request of an
`AgentAwaitingInput` names such a call (a replayed pause does not block the turn again) and blocks
only on the pending requests of a pause that names some. A host that folds status itself beside the
projection uses `stepAgentChatProjection`: it applies the event as `applyAgentEventToChatProjection`
does and returns `statusEvent`, the event the reducer's status follows (the pause with only its
pending requests), or `undefined` when the status must not move (a seen or dropped event, a replayed
start of a finished call, a pause naming only such calls); fold it with `nextAgentStatus` or collect
it for `agentStatusFromEvents`, after the step's `missedStart` when it returns one (the start a
mid-step rebuild missed, applied first). The loop asks for a call only until it has a result or used
an answer: an invalid input answer re-pends the same request while the part is still pending (only a
valid payload emits `InputSubmitted`), a running call has no result, so an abort leaves it running
and the next turn that resumes it asks again (the card shows), and a later step reusing the id asks
on its own part. Tool-batch and request events must therefore carry the call exactly as the model
emitted it: a host that normalizes arguments between the model's events and its own adds a second
card for a replayed or late event. A replayed start of the same call leaves a completed, accepted or
errored part, and the `useAgentChat` reducer's status, alone. A completed or errored part holds its
call: a start or request whose arguments differ is another call's and gets a part of its own (an
accepted part keeps its fence; `reduceAgentEvents` adds a separate run too), and the model's tool
input never moves it back to its input. `ToolInputStart` then streams on a part of its own (that
transient card goes at a terminal event if no `ToolInputEnd` comes), and `ToolInputEnd`, which
carries the call's final arguments, sets it `Called`, unless a part of the model step already holds
the same call (`Equal.equals`): that is the call arriving again (after its tool batch, out of order,
or from an untagged retry of the step), and its input part goes. The same arguments under a reused
id count as the same call within a model step, as for tool-batch events. An `AssistantMessage`
placing a call its model step already shows takes that part over with its state, so the chat shows
one card per call in each model step, with its result, as `buildAgentChatMessages` builds the stored
turn. A model polling the same call in a later step gets a card per step: with no model step start
known (`applyAgentEventToChatMessages`, or before a turn's first `LLMStreamStart`), the model step's
messages start after the chat's last user message or placed answer. Until a start is seen (a state
built before `stepStart` too), and always in `applyAgentEventToChatMessages`, a tool event matches
the last message holding the call, so a reused id can still update an earlier step's call there (in
`applyAgentEventToChatMessages`, a later call reusing the id whose `AssistantMessage` arrives
without `ToolInputStart`/`ToolInputEnd` while the earlier call's message is the last assistant
message replaces that message, keeps the earlier call's settled state and ignores its own request;
the loop always emits `ToolInputEnd`, which resets the part); answers, approval denials and added
acceptance or interaction results update that one call, not every call with the id.

`reduceAgentEvents` scopes tool runs the same way: its state records where the latest step's runs
start in `toolRuns` (`stepStart`, an `AgentClientStepStart`), so a later step's call reusing an id
gets a run of its own after the earlier step's (`toolRuns` can hold several runs for an id; read by
id, the last is the latest). The model's events (input, provider results) act only on the latest
step's run; host events act on it first, else a request or tool-batch event on the last earlier run
holding the same call and an answer on the last earlier run holding its request, else they add a run
to the latest step; the latest step's run also gives way to that earlier run when it holds another
call or request, or, for an answer, its result (an answer reaching a latest-step run that holds
another request or its result, with no run holding its own, changes nothing). A replay without event
id of an accepted (background) call's start or request still leaves its `Accepted` run alone, and
with a step start known, the transcript's acknowledgement fences only events naming the acknowledged
call, not a later call reusing its id. The request rule and status fence are the chat's: a request
never reopens a run past its request (answered or submitted, cancelled, denied or finished) when it
names the same call, with or without event id (a `Denied` run keeps the approval request it denies,
`request`, for that check); a running call is not past it, so the turn that resumes it after an
abort or a pause asks again and that request applies; a pause blocks only on its requests still
pending (none: the status stays). A replayed start of the same call also leaves a completed, errored
or accepted run, and the status, alone. A step reconciled after later steps started
(`AgentAwaitingInput`, `AgentEnd`) changes only its own runs, between its start and the next
(`stepStart.earlier`). `AgentStart` and `submitAgentUserMessage` record a turn start
(`AgentClientTurnStart`, `stepStart.turn`; the runs kept so far are earlier steps'; the turn's first
`LLMStreamStart` starts a new step, kept in `earlier` as step `0`), so a loop resume's tool batch,
which runs before the turn's first model step, acts only on the paused call's run or adds its own
(an answer whose pending run `AgentStart` dropped adds one), never on an earlier step's run reusing
its id (#352). The model's events before that first step act on an earlier run holding their id (a
replay; the transcript fence drops only earlier runs), else on the turn's own. An answer that adds a
run carries only its response: it names its request id and call id, not the request or call, which
the client no longer holds, so a later request or start of that call cannot tell it from another
call reusing the id. A replay without event ids of a whole finished resumed turn (`AgentStart`
included) therefore adds a second answered run, which its replayed start and result complete again;
dedupe such replays by `eventId`.

Send `LLMStreamStart` for every model step. The client ignores `ToolInputStart` when a finished run
(completed, accepted or errored) already holds the id in scope. At `ToolInputEnd` it checks the call
against all those finished runs, so late input leaves a sibling with the same id alone. With no
start seen (including older state without `stepStart`), lookup spans all runs. Without model starts,
calls A, B, A under one id can therefore look like a replay of A and a later result can replace A's
first result. A model start scopes this input check to one step.

Hosts that keep their own snapshot (stored messages, pending requests, accepted interaction
receipts) rebuild state from it. `toolRuns` can hold runs of several steps for one call id, so
`buildAgentChatMessages` gives each run to one card, later runs first, each card taking at most one:
a run holding a call (its own or its request's) takes the last card holding the same call (id, name
and arguments equal); a run holding no call (an input still streaming, an answer or denial without
its request) that answers an earlier run's request takes that run's card (a later denial wins over
the pending approval it denies), else the last card with its id that no run took (one without a
result message first while the run still waits on its result: an input streaming, a submitted
interaction). A card no run reaches shows its own result message: the `ToolResult` after it, never
another step's reusing the id (a result with no card before it shows on its own). Give each run the
call as the transcript holds it (`toolRunsFromHitlRequests` does, from the loop's requests): a run
whose call equals no card's (arguments the host normalized or re-serialized) falls back to the last
card with its id and name that no run took and that has no result message, and shows nowhere when
there is none (a different name is another step's call). When the snapshot's turn may resume (a HITL
answer, a stopped turn going on), mark a turn start on the rebuilt state:

```ts
import { initialAgentClientState, markAgentTurnStart } from '@yolk-sdk/agent/client'
import {
  buildAgentChatMessages,
  makeAgentChatEventProjectionState,
  markChatTurnStart
} from '@yolk-sdk/agent/react'

const projection = markChatTurnStart(
  makeAgentChatEventProjectionState(
    buildAgentChatMessages({
      messages,
      toolRuns,
      userDraft: '',
      assistantDraft: '',
      reasoningDraft: '',
      error: null
    })
  )
)

const client = markAgentTurnStart({ ...initialAgentClientState, messages, toolRuns })
```

The resumed turn's `AgentStart` can lie before the snapshot's stream cursor, and its tool batch runs
before its first model step; without a start, the batch acts on the last card or run holding its
call id, which can be an earlier step's (a client snapshot that keeps earlier steps' runs, or
messages that lag the turn). With the turn start (`markChatTurnStart` after the last message,
`markAgentTurnStart` after the last run), the batch reaches the snapshot's cards and runs only as
the same call or, for answers, the one holding their request, and adds its own otherwise. A snapshot
taken mid-step keeps working: that step's later host events name calls in the snapshot's last
message (or runs holding them) and find them as the same call. Its model events that carry
`executionStep` with their `executionId` (the vercel-workflows sequencer sets both) start the step
they name first, as its missed `LLMStreamStart` would. Model events without it before the next
`LLMStreamStart` count as replays of an earlier turn's, so a reused id among them can still reach an
earlier step's call, as without a start; a call that turn finished stays as it is, and a new call
reusing its id shows in the run once its `ToolInputEnd` names other arguments (its streaming input
does not show: `ToolInputStart` names none to tell it from a replay). A client that missed a turn's
`LLMStreamStart` otherwise (it connected mid-step after a local submit, or an `AgentStart` replayed
without `eventId` after the step's `LLMStreamStart`, whose replay its event id then dedupes) has the
same limit for such events. The next `AgentStart` or `LLMStreamStart` replaces the turn start.

A retried or redelivered model step streams a second answer for the same step. Events carry optional
`executionId` and `streamId` (set by `@yolk-sdk/vercel-workflows`' sequencer) naming the execution
and turn that produced them, and `reduceAgentEvents`, `applyAgentEventToChatProjection` and the
`useAgentChat` reducer route by them, per turn and step (`LLMStreamStart.step`):

- An event a model call streams after its start (not `LLMStreamStart`, `StepStart` or a host event)
  whose execution this client never saw start and that names its step (`executionStep`, set with
  `executionId`) first applies that missed start, without an `eventId`, so every rule below holds
  for it (a client rebuilt from a snapshot resumes mid-step). The missed start keeps the draft
  streaming, folds into status (`stepAgentChatProjection` returns it as `missedStart`, to fold
  before `statusEvent`), and is not remembered.
- A newer execution's `LLMStreamStart` supersedes the older one of that step: its provisional output
  (streaming text, its `AssistantMessage`, tool calls no host event acted on, restored to a call
  whose id it reused) is removed and its later events are dropped.
- Only terminal events close a turn: a start after its `AgentEnd`/`AgentError`, at or below the step
  an `AgentAwaitingInput` paused, or for a step older than one its turn already started is dropped
  with its later events (known from the terminal's `streamId` even when no execution was seen).
  `AgentStart` begins a fresh turn.
- A later step, another turn, a terminal event, a user message or `AgentStart` settles executions
  (output kept, later events dropped).
- At `AgentEnd` and `AgentAwaitingInput`, each step of the turn in which a newer execution
  superseded an older one shows the committed answer from the event's messages in its place, with
  the state of its tool calls; the uncommitted execution's calls no host event acted on are removed,
  and a later step's output never changes it. Before that event, a non-final step whose older
  execution committed shows the newer answer. A step retried after a user message and a client that
  connected mid-step have limits (the vercel-workflows README, "One step, several executions", open
  cases).
- A step whose start the chat missed starts before the tool batch delivered ahead of its answer: the
  trailing messages a tool-batch or request event created that no `AssistantMessage` has placed into
  since (`AgentChatMessage.toolBatch`), so the answer shows the batch's call with its result; an
  untagged `LLMStreamStart` that starts a new step does the same. An answer, a call-only one (no
  text) too, is never such a message, and a tool-batch event's call the chat has no part for never
  joins an answer already placed: it gets a message of its own. A rolled-back execution keeps each
  part a host event set, and goes back to one part per call where it added a second. A message an
  event removes is forgotten as a deleted one is (below): executions drop output naming it, and an
  anchor on it moves to the nearest earlier message kept.
- A delete (`DeleteRound`) forgets the messages it removed: later messages take their ids, so the
  step start anchored on one moves to the last kept message and executions drop output naming one.
- Some cases show a call wrongly, as no event tells the chat where the step starts: a tool batch
  delivered ahead of the answer of a step whose start the chat missed, when the step before still
  has a call that never ran, updates that step's card (and the answer shows the call again); an
  untagged retry of a step whose first execution came before any `LLMStreamStart` shows both
  answers, each with the call; an untagged step whose start the chat never saw acts on the last
  message holding its call id or open for a call (above, "Until a start is seen"); and a turn whose
  `AgentStart` the chat missed after its stream's last turn ended is that turn's to the projection,
  whose model events it drops and whose host events act on that turn's steps.
- A poll can repeat an earlier step's call before its answer arrives. When the current step lacks
  the call id, both reducers treat a new `ToolExecutionStarted`, `ToolExecutionCompleted` or
  `ToolExecutionError` event id on its stream after its model start as a new poll unless the earlier
  call is running or accepted. This ends at a terminal, or in the client also at a `UserMessage`.
  Deliver `ToolExecutionStarted` before `ToolExecutionAccepted`, as the loop does. Only the client
  applies the early poll rule to an acceptance alone; chat can attach that acceptance to an older
  matching card. Keep event ids stable on redelivery: without `streamId`, `eventId` or a known
  start, a batch can overwrite the earlier result. This and the missed starts above can leave a
  `Called` card beside a result. Deliver human input requests after the model's call: an earlier
  identical call can make a request arriving first look like a replay and leave the pause with no
  pending request.
- After a promoted steer, an empty answer leaves earlier output in place once. A successful end or
  pause also clears a previous failure notice when the client missed `AgentStart`.

Carry `executions` and `stepStart` along with `seenEventIds` when you keep projection or client
state yourself, and reset `executions` to `[]` per turn if your events carry no `streamId`. Feed one
state one turn at a time (two turns streaming into it at once are unsupported). `reduceAgentEvents`
keeps one draft buffer (`text`, `reasoning`) that every `LLMStreamStart` clears. Without
`executionId`, the next `LLMStreamStart` only discards output still streaming.

When the host promotes queued user input into a durable stream, emit a replay-safe user event:

```ts
import { UserMessage, UserMessageEvent } from '@yolk-sdk/agent/protocol'

const event = UserMessageEvent.make({
  eventId: 'session_1:user-message_42',
  message: UserMessage.make({ content: 'Please also compare the alternatives.' })
})
```

The host owns queueing and promotion policy and must assign a stable `eventId` so reconnects do not
project the same promoted message twice.

## Parallel tool calls

OpenAI, Vercel AI Gateway, OpenAI Codex, and Grok requests enable vendor parallel tool calls when
tools are available. The Codex stream adapter preserves every sibling function call and suppresses
final-response replays by call id. The loop executes calls emitted in the same model step
concurrently, bounded by the host-configured `LoopConfig.toolConcurrency`; dependent work waits for
the next model step.

## Transcript invariants

Every assistant host tool call must be followed by a matching `ToolResultMessage` before the next
non-tool message/provider request. Use `validateNoDanglingHostToolCalls` for preflight checks,
`danglingHostToolCalls` for diagnostics, and `repairDanglingHostToolCalls` only when loading older
persisted transcripts that already have gaps. Built-in providers reject dangling host tool calls
before vendor lowering with a non-retryable validation error.

## Human-in-the-loop

HITL is protocol-level, not UI-level:

- Add `approval: { mode: 'manual' }` to a `ToolDef` to pause before execution.
- `run` / `runRuntime` emit `ToolApprovalRequested` then `AgentAwaitingInput`.
- Resume by passing `hitlResponses`, using `useAgentChat` methods like `submitToolApprovalResponse`
  / `submitQuestionResponse`, or using client stream helpers like
  `streamToolApprovalResponseEventStream`.
- Denials become model-visible `ToolResult` messages with `isError = true`.
- Give approval-gated tools a `changePreview` hook (`makeTool({ approval, changePreview })`) and
  pass `resolveTools(...).approvalPreviews` as `approvalPreviews` to loop/runtime configs: pending
  `ToolApprovalRequest`s then carry a tool-agnostic before → after `preview` (`ToolChangePreview`)
  or `previewError`. Previews are display only and never block the approval. See
  [ADR 0006](https://github.com/magoz/yolk-sdk/blob/main/docs/adr/0006-tool-change-previews.md).
- Use `makeQuestionToolModule` to expose the package-owned `question` tool; answers resume as
  structured tool results and model-visible text with selected labels. The loop intercepts questions
  only when the tool is enabled in `tools`; omitted questions return an unavailable result without
  HITL or executor dispatch, even if a provider emits one.
- Use `makeInputTool({ name, description, response, renderer })` for custom typed input. Apps own
  the response Effect schema and renderer; the SDK carries JSON data only. Pass
  `resolveTools(...).inputs` alongside `tools` to loop/runtime configs. The original
  `callParameters` and `response` schemas validate server-side, including refinements; display JSON
  Schema is not the validator. Invalid calls fail before prompting; invalid submissions remain
  pending for correction. The first valid submission or cancellation settles the request and cannot
  be overwritten by stale responses.
- Resume custom inputs with `submitInputResponse`, `streamInputResponseEventStream`, or WebSocket
  `InputResponseInput`. Echo request/call IDs; do not reconstruct them. Input collection is not
  authorization: a draft composer never grants permission to send. Input tools cannot carry
  approval/background policy or execute directly.
- Use `makeInteractionTool` when a person must edit proposed values and authorize one server-defined
  action. Unlike data-only inputs, interactions execute the selected action on the exact validated
  values before the next model step. Hosts own renderers, authentication, scoped immutable receipt
  storage, and atomic acceptance; browser responses alone never authorize execution. Pass
  `interactionHost` to `resolveTools`, then both `toolSet.interactions` and
  `toolSet.interactionHost` to loop/runtime configs. Durable hosts load `loadInteractionReceipts`
  before passing `interactionReceipts` to `prepareToolBatch`.
- Submit interactions with `submitInteractionResponse`, `streamInteractionResponseEventStream`, or
  WebSocket `InteractionResponseInput`; the host must authenticate and atomically accept the
  response server-side before SDK resume. Submission is not completion; only real server results
  settle the UI. An `unknown` outcome needs host reconciliation, never automatic action retry.
  Voice/realtime and background activation are unsupported. See
  [action-backed interactions](https://github.com/magoz/yolk-sdk/blob/main/packages/agent/src/tools/README.md#action-backed-interactions)
  for registration and host-boundary details.
- Use `questionResponseStructuredContent` / `plainHitlResponse` before storing durable HITL payloads
  that must be plain JSON. `PlainHitlResponse` is a `Data.taggedEnum` value (`QuestionResponse` /
  `ToolApprovalResponse` / `InputResponse` / `InteractionResponse`); the helpers omit absent
  optionals then call those constructors (`_tag` last, plain objects, not Schema classes).
- A call a remote system paused for input (an MCP server's form) returns
  `makeInputRequiredToolResult`; a person finishes it through the `makeInputReviewTool` interaction.
  See [Input-required tool calls](#input-required-tool-calls).
- Use `toolRunsFromHitlRequests` to hydrate paused UI state from `AgentAwaitingInput.requests`.
  After rebuilding state from a snapshot whose turn may resume, mark a turn start
  (`markChatTurnStart`, `markAgentTurnStart`; see
  [Replay-safe chat projection](#replay-safe-chat-projection)).
- Use `hitlResponseEvent` when a client needs optimistic approval/question UI updates before resumed
  stream events arrive. Typed input and interaction submissions stay pending until server
  acceptance; accepted interactions stay active until the actual outcome. Never synthesize an
  interaction result from local submission or acceptance.
- Approval is a host-enforced per-call gate for normal tools, not a model-callable permission tool
  or persisted allow-always system.

HTTP client helpers treat `AgentEnd`, `AgentError`, and `AgentAwaitingInput` as logical stream end
for consumers. Use `isTerminalAgentEvent` when projecting generic protocol streams. After a terminal
event the response body drains to EOF; cancellation before a terminal event still aborts the active
body reader. Durable Workflow clients can use `streamAgentEventStreamUntilTerminal`,
`streamAgentTurnEventStreamUntilTerminal`, and `streamAgentTurnHitlResponseEventStreamUntilTerminal`
to follow continuation chunks by `x-workflow-run-id` and `x-workflow-stream-tail-index` headers.
These helpers fail with `AgentTransportError` if no terminal event is reached before the
continuation limit. A HITL answer names the pause it answers: pass `pause` (the `eventId` of the
latest `AgentAwaitingInput` holding its request, tracked with `rememberHitlPause` / `hitlPauseFor`,
or by `useAgentChat` as `request.pause`), sent as `?pause=` on the POST only (see
[the client README](https://github.com/magoz/yolk-sdk/blob/main/packages/agent/src/client/README.md#name-the-pause-an-answer-is-for)).
Empty non-terminal continuation chunks are polling gaps: the client waits briefly, retries from the
same `startIndex`, and respects the request `signal` while waiting. Blank lines in a body are
heartbeats: never events, never counted toward `startIndex`. With
`idleReconnect: { idleTimeoutMs, maxAttempts }` each one restarts the idle wait, so a server that
sends them while its turn is quiet keeps one connection (see the Workflow routes guide, "Quiet
runs"). Outbound `startIndex` values must be non-negative safe integers; invalid values fail before
the HTTP request is sent. For HITL resume responses, `x-workflow-stream-tail-index` means the stream
tail before the returned body. The returned body starts at `tail + 1`; the next continuation starts
after all returned events. `continuationLimit: 0` disables follow-up chunks, so any non-terminal
response fails immediately.

```ts
import { Stream } from 'effect'
import { streamAgentEventStreamUntilTerminal } from '@yolk-sdk/agent/client'
import { UserMessage } from '@yolk-sdk/agent/protocol'

const events = Stream.toAsyncIterable(
  streamAgentEventStreamUntilTerminal({
    endpoint: '/api/agent/workflow',
    sessionId: 'session_1',
    messages: [UserMessage.make({ content: 'Hello' })],
    turnEndpoint: turnId => `/api/agent/workflow/${encodeURIComponent(turnId)}`
  })
)

for await (const event of events) {
  // Apply AgentEvent to app state.
}
```

The SDK client does not own durable route auth, turn ownership, Workflow hook-token routing, or HITL
request matching. Hosts expose the turn endpoints and validate access/response identity server-side.

## Voice

`VoiceSession.layer` (`@yolk-sdk/agent/voice`) composes a supplied `VoiceTransport` layer,
`VoiceController`, and an optional `VoiceEventOutbox`. Configured `eventLog` captures events without
an external stream consumer; omitting it never captures an ambient outbox. The returned event stream
has one queue consumer and is not a broadcast subscription. Without a consumer, events accumulate in
memory; hosts should normally drain it. Seeds run during acquisition.

Breaking 0.x migration: `makeVoiceController` no longer takes `options.transport`; provide
`VoiceTransport` with `Effect.provideService`, or use `VoiceSession.layer`.
`webRtcVoiceTransportLayer` (`voice/browser`) and `webSocketVoiceTransportLayer` (`voice`) acquire
scoped transports. `Layer.succeed(VoiceTransport, transport)` injects a caller-owned value; it does
not allocate/finalize it or guarantee fresh resources. Keep the entire usage effect inside a
provided layer, or use `Layer.buildWithScope` when an explicit session scope owns its lifetime.
`useYolkVoice` builds each attempt in that attempt's scope and retains stop/unmount cleanup.

Voice is a first-class modality: browser WebRTC transport, client controller, server tool handler,
approval HITL, transcript projection, and one-shot TTS/STT contracts.

- `useYolkVoice` (`@yolk-sdk/agent/voice/react`) owns browser session lifecycle, user drafts, and
  pending approvals; provider codecs come from `@yolk-sdk/agent/providers/openai/realtime`.
- Tools execute server-side only: the controller forwards the normalized
  `VoiceSessionToolCallRequest` JSON envelope to your endpoint; `handleVoiceToolCall` returns a
  JSON-compatible `VoiceToolCallOutcome` envelope, applies `ToolDef.approval` policy, and never runs
  approval-gated tools without a matching approved response.
- Approval-gated calls pause with `AwaitingInput`; approvals/denials resume through
  `submitHitlResponse`. Voice questions and custom typed inputs are unsupported in v1.
- `projectVoiceEvent` turns voice events into protocol messages with no dangling host tool calls.
  Assistant drafts are keyed per provider output item (falling back to response id), so back-to-back
  responses, multi-item responses, and duplicate final transcript event families never concatenate,
  wipe, or duplicate messages. `sequenceVoiceEvent`/`dedupeStoredVoiceEvents` give replay-safe
  durable event ids; `voiceSeedTextsFromMessages` seeds new provider sessions after reconnect,
  optionally prefixing user seeds with author display names via `{ includeAuthors: true }` for
  multi-user transcripts.
- `makeWebSocketVoiceTransport` covers Node/server realtime sessions and requires a host-provided
  `Socket.WebSocketConstructor` layer, such as `Socket.layerWebSocketConstructorGlobal`;
  `@yolk-sdk/agent/providers/openai/speech` provides `makeOpenAiSpeechSynthesizerLayer` and
  `makeOpenAiTranscriberLayer` for the provider-neutral voice services.
  `VoiceSpeechRequest.instructions` steers delivery style only, and provider 429s (rate limit or
  exhausted credits) surface as `VoiceSpeechError` code `rate_limited` so hosts can distinguish
  quota from outage.
- Create one `makeVoiceInputTurns()` from `@yolk-sdk/agent/voice/browser` per connection. The host
  orders events and drops late finals. Pass only final microphone transcripts to
  `heard(itemId, transcript)`. `take(callId)` returns a `VoiceInputTurn` at most once per final.
  Call `endResponse()` after the first response and `interrupt()` on barge-in or disconnect. Check
  `turn.current()` before playing a delayed answer. The host still authorizes requests, persists
  receipts and decides when to cancel work.
- Browser WebRTC hosts that implement `WebRtcPeerConnectionLike` (`@yolk-sdk/agent/voice/browser`)
  treat `addTrack(track, stream)` as a void command. The transport discards the DOM `RTCRtpSender`.
  Hosts and fakes must not read a sender from this capability. Real `RTCPeerConnection.addTrack`
  remains assignable.
- `protocolToolCallFromVoice` still returns `ToolCall`. Voice raw argument JSON admits finite JSON
  (`Schema.Json`). Actual `null`, `false`, and `0` still admit as those values. Non-JSON and
  non-finite numbers fail admission: raw text `1e999` projects as the argument string `'1e999'`, and
  `decideVoiceToolCall` approval display params are `{ argumentsJson: '1e999' }` (not `Infinity`; do
  not demonstrate with `JSON.stringify(Infinity)`, which is `null`). Nested overflow such as
  `{"n":1e999}` takes the same mapper-specific fallbacks. Approval identifiers, gates, deny, and
  execution schema validation are unchanged.

## Classifier models

`@yolk-sdk/agent/classification` is a provider-neutral contract for classifier models such as
TypeSafe's Jev: one `state` (a string, JSON object, or JSON array) and named `boolean`, `choice`
(2-255 options), or `score` (2-10 levels, lowest first) questions, answered together with
probabilities. `classify` types each answer from its question (a choice answer's `choice` is the
union of its option keys) and checks every answer against its question. Probabilities are kept as
returned, never renormalized. Failures are typed (`ClassificationRequestInvalid`,
`ClassificationProviderError`, `ClassificationResponseInvalid`); a response that fails to decode
keeps the billed `usage`. Classification is a read; authorization stays host policy.

`@yolk-sdk/agent/providers/vercel/ai-gateway-classifier` calls AI Gateway `POST /v1/evaluate`
(Gateway calls this evaluation) with `typesafe-ai/jev` by default and the same Gateway credential as
the chat provider:

```ts
import { Effect, Redacted } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { classify } from '@yolk-sdk/agent/classification'
import { makeVercelAiGatewayClassifierLayer } from '@yolk-sdk/agent/providers/vercel/ai-gateway-classifier'

const program = classify({
  state: { subject: 'Invoice question', body: 'I was charged twice.' },
  questions: {
    route: {
      type: 'choice',
      instructions: 'Which team should handle this ticket?',
      criteria: { billing: 'Payments and refunds.', bug: 'Product defects.' }
    }
  }
}).pipe(
  Effect.map(result => result.answers.route.choice), // 'billing' | 'bug'
  Effect.provide(makeVercelAiGatewayClassifierLayer({ apiKey: Redacted.make(gatewayKey) })),
  Effect.provide(FetchHttpClient.layer)
)
```

`providerOptions` passes through unchanged (for example `{ gateway: { zeroDataRetention: true } }`).
`providerMetadata.gateway.cost` becomes `usage.costUsd`, and `x-ai-gateway-evaluation-fallback-*`
response headers are kept in `providerMetadata.evaluationFallbackHeaders`.

## Subagents

`subagent` is the package-owned contract for child-agent delegation. The SDK provides schema,
validation, non-recursive module wiring, subagent result extraction, and structured result metadata.
Host apps provide inline or independently durable child execution.

Recommended setup:

- expose `makeNonRecursiveSubagentToolModule` only to the top-level agent
- resolve subagent tools with `subagent: true`
- omit `subagent` from subagent toolsets
- include only tools that are safe for autonomous delegated work
- use `makeSubagentTurnId(call.id)` for protocol-aligned turn ids
- optionally configure model and reasoning-effort choices so the parent can select child runtime
  settings
- treat omitted `model` and `reasoning_effort` parameters as inheritance of host runtime settings
- return `makeSubagentToolResult(...)` so UI can show subagent id, type, status, model, reasoning
  effort, timing, optional usage/steps, and typed failure metadata
- use `subagentUsageFromToolResult(...)` when a host must add child usage to cumulative workflow
  usage

Durable hosts may opt into `background: true` in the tool registration options. This advertises an
optional model parameter `background`; inline hosts keep their existing schema and behavior. Return
`makeSubagentAcceptedToolResult({ callId, hostRunId, parentTurnId })` for background acceptance. The
optional parent identity lets a later conversation turn address the original child. Keep acceptance
independent of how quickly the child finishes. It emits normal tool completion but **not**
`SubagentCompleted`, and carries no usage. Keep the logical `subagent:<toolCallId>` identity
separate from the host's own id of what runs the child (`hostRunId`, for example a Workflow run's).
Never append a second tool result for the original launch. Hosts may deliver findings automatically
or expose host-owned status/wait tools whose observations do not masquerade as fresh child usage.
The SDK registers none of those observation tools and promises no automatic delivery. Its default
background parameter and acceptance text therefore defer to host instructions instead of naming
unavailable tools. Hosts should describe their actual completion policy in model-visible
instructions and retain lookup identities in accepted-result text if they customize it; structured
metadata alone may not survive provider lowering. Host-owned storage must remain readable after
parent end.

A lost control response or exhausted observation budget is not a terminal child failure. Hosts can
return a `ToolResult` with `structuredContent.type: 'subagent_observation'` and a matching
`subagent_turn_id: makeSubagentTurnId(call.id)`. The loop completes the tool observation but
suppresses `SubagentCompleted`; nested results do not contribute child usage. Include truthful
status and an owned recovery handle in the observation. Use normal final results for genuine
terminal outcomes, not this marker. These child observations are separate from generic background
tool `acceptance`.

`prepareToolBatch` from `@yolk-sdk/agent/loop` exposes the same HITL preflight used by the loop.
Durable orchestration must check `pendingRequests` before dispatching **any** tool, even calls
listed in `callsToExecute`. Preserve synthetic results and original call ordering when committing.
It fails with `ToolError` `unavailable` only when host storage read by an interaction call validator
(for example a plan review's plan store) is unavailable; nothing runs, so fail the step and retry
it. Admission (`validateInteractionSubmission`) answers `InteractionAdmissionError` `unavailable`
for the same outage.

Keep host-owned subagent execution wiring outside this package; pass only the package subagent
contract across the boundary.

## Background tool calls

Any `makeTool` registration can opt into model-chosen background execution with `background: true`.
The flag is inert until `resolveTools(modules, context, { backgroundHost })` receives a
`BackgroundToolHost`, which asserts a real lifecycle owner (durable run, queue, or session) exists.
Without a host, definitions, approval ids, and inline behavior are unchanged.

- Activated tools advertise a required `{ execution: 'foreground' | 'background', arguments }`
  envelope; the original parameter schema nests under `arguments` and `$defs` stay at the root. Only
  document-root `#/$defs/...` references (without percent-encoded fragments) are supported. Other
  reference forms and resource/anchor keywords (`$id`, legacy `id`, `$anchor`, `$dynamicAnchor`,
  `$dynamicRef`, `$recursiveAnchor`, `$recursiveRef`) fail activation with
  `ToolRegistryError.cause: 'background_unsupported_schema'`. Literal defaults/examples/const/enum
  data are not traversed as schemas.
- The registry validates the envelope and original parameters without business effects, strips the
  control fields, then executes inline or calls `host.accept({ call, request, context })`.
  `makeTool` invalid business arguments still return structured model-visible errors in either mode,
  without business/admission effects. Raw validator and host errors remain typed failures.
- `accept` returns a versioned `BackgroundToolAccepted` receipt (`{ version: 1, executionId }`),
  never a closure. Make it idempotent per call id; fail with a `ToolError` to decline. The registry
  never falls back to inline execution.
- Use protocol `toolResultMessageFromResult(result, envelope?)` to preserve every result field and
  receipt when creating transcript messages; timestamps/authors remain explicit host inputs.
- The result is one acknowledgement `ToolResult` with typed `acceptance` metadata; the loop emits
  `ToolExecutionAccepted` (no `ToolExecutionCompleted`, no usage). Client state, chat projection,
  and tool cards treat `Accepted` as settled but not completed; active input/approval/Started
  replays cannot replace accepted calls or receipts, including across step cleanup and hydration.
- Activated definitions are unsupported in voice/realtime, including foreground envelope calls.
  Resolve voice toolsets without a background host. Synchronous realtime tool/config mappers throw
  `VoiceToolBridgeError` for unsupported activation **and** for non-JSON tool `parameters`; use
  `toOpenAiRealtimeToolEffect`, `makeOpenAiRealtimeSessionConfigEffect`, or
  `openAiRealtimeSessionConfigFromVoiceEffect` inside Effect programs to catch that typed error.
  Unexpected mapper defects stay defects, not `VoiceToolBridgeError`. Voice handlers deny before
  approval matching, and the low-level bridge rejects activated registry dispatch before validation,
  inline execution, or admission.
- Raw `ToolRegistration` objects need a side-effect-free `validate` to activate; the loop-owned
  `question` and `subagent` tools cannot activate (subagents keep `makeSubagentAcceptedToolResult`).
- Manual approval fences the whole batch; activated calls bind the approval `requestId` to the tool
  name, mode, and canonical arguments, and malformed envelopes are rejected before any prompt. IDs
  intentionally contain the full canonical payload: hosts must accommodate opaque, potentially long
  IDs or enforce input bounds before admission; never truncate or rebuild them.
- Hosts own authorization, status/wait tools, cancellation, terminal storage, usage, and delivery.
  Never append a second result for the original call.

## Code mode tool contract

These options are the tool contract that
[`@yolk-sdk/codemode`](https://github.com/magoz/yolk-sdk/blob/main/packages/codemode/README.md)
builds on. This package declares them; it does not run scripts.

- Typed tool results (ADR 0013): with `output`, `execute` returns `{ output }`; the schema becomes
  `ToolDef.outputSchema`, and Yolk encodes the value with `Schema.toCodecJson(output)` into
  `structuredContent` (what code mode scripts receive). File fields are `ToolFile` (return
  `FileBytes`, scripts get `FileRef | FileUnavailable`). The model sees the optional
  `render(value, files)`, else a string output as is, else the compact JSON of the encoding with
  file labels. Without `output`, `execute` returns `{ content }`. With explicit type arguments the
  typed form takes three: `makeTool<Context, typeof Params, typeof Output>`. Returning a raw
  `ToolResult` is deprecated.
- `resolveTools` checks every successful result of a registration with `def.outputSchema` through
  its `decodeOutput` (excess properties rejected, plain JSON only) and passes on the checked value;
  a mismatch is dropped (warning without the value), so scripts reject the call. `makeTool` sets it
  from `output`; raw registrations pass `toolOutputDecoder(schema)` (MCP: `mcpToolOutputDecoder`),
  or resolution fails with `output_validation_required`.
- `callableBy: 'all' | 'model' | 'codemode'` (default `all`) decides who may call a tool. For
  `codemode` only, `discovery: 'listed' | 'search' | 'pinned'` (default `listed`; `pinned` is always
  listed, outside the catalog budget) decides how scripts find it. Codemode-only tools never reach
  providers. Approval, input, interaction, activated background, `question`, `subagent`, and
  nested-access tools never run from code mode (stageable approval tools are only staged; see Staged
  tool plans); `resolveTools` rejects `callableBy: 'codemode'` on them, except a stageable approval
  tool, which may be stage-only: never declared, only `stage()`d from scripts (see
  [ADR 0007](https://github.com/magoz/yolk-sdk/blob/main/docs/adr/0007-tool-exposure-and-catalog.md)).
- `instruct: ({ tools }) => TurnInstruction` on a nested-access registration contributes a host
  instruction (see Host instructions), collected in `ResolvedToolSet.instructions`.
- `nestedToolAccess: true` gives a registration's `execute` a `nested` executor over the other
  code-mode-callable tools of the same resolution and host context. Nested calls run through the
  resolved execute path and fail closed with model-visible error results. Assign nested call ids as
  `<parentToolCallId>/<seq>`.
- `ResolvedToolSet.nestedExecutor({ parentCallId })` returns the same nested executor for a script
  the host runs outside any tool call (for example `runCodeModeScript` from `@yolk-sdk/codemode`):
  nested ids `<parentCallId>/<seq>`, ledgered under parent key `parentCallId`; no staging.
- `invokesModel: true` (`makeTool` option or raw registration) marks a tool that calls a model when
  it runs, whatever its access; `resolveTools` copies it to `ToolMetadata` and `NestedTool` for host
  policy (code mode's `readOnlyNestedCallGate` refuses it). `subagent` sets it.
- `describe: ({ tools }) => string` on a nested-access registration computes its resolved
  description from those nested tools; `def.description` stays the static fallback.
- Report nested calls with protocol `recordNestedToolCall` and `nestedToolCallResultFields`. The
  bounded `ToolResult.nestedCalls` record and summed `ToolResult.usage` never reach the model:
  `toolResultMessageFromResult` drops both, and the loop does not add `ToolResult.usage` to turn
  usage. Capture them from the `ToolResult` or tool events when you need audit or billing records.
  `ToolResult.usageIncomplete: true` (also never model-visible) says `usage` under-counts: a nested
  model call completed without (all of) its usage report (`LLMStreamEnd.usageUnavailable`,
  `LLMDone.usageUnavailable`). Tools running their own model calls set it; the recorder ORs it from
  every recorded call (`NestedToolCallInput.usageIncomplete`), dropped ones included. Size the
  record with `makeNestedToolCallRecorder({ maxCalls })`; per-status `counts` cover every call,
  dropped ones included.

## Deferred tools

`loading: 'deferred'` (on `makeTool`, `ToolDef`, or the MCP/connector `exposure` resolvers) keeps a
model-callable tool out of provider requests until the model loads it, so hosts can connect many
tools without spending context on them
([ADR 0007](https://github.com/magoz/yolk-sdk/blob/main/docs/adr/0007-tool-exposure-and-catalog.md)).

- When any tool is deferred, `resolveTools` adds the package `tool_search` tool (read access,
  model-only; `makeToolSearchTool`). Its result names the tools it loaded; opt out with
  `resolveTools(modules, context, { toolSearch: false })`, or register your own `tool_search`.
- Activation is derived from the transcript, never stored: each request declares
  `declaredToolDefs(tools, messages)`, the eager tools plus deferred tools a `tool_search` result
  activated, so replayed and resumed steps declare the same tools. Loading a tool changes the
  declared tools, which start the request, so that request misses the prompt cache once; later
  requests reuse the new prefix. Prefer code mode scripts for exploratory use.
- Deferral saves context; it is not authority. Approval-gated tools keep their approval when
  deferred. `loading` on a `callableBy: 'codemode'` tool is a type error (`invalid_tool_exposure` at
  resolution for raw definitions); `tool_search`, `question`, `subagent`, input, interaction, plan
  review, background, and nested-access tools cannot be deferred (`deferred_unsupported_tool`).

## Host instructions

A `TurnInstruction` (`{ key, state, render }`) is host context kept current in the conversation, for
example the code mode catalog (`ResolvedToolSet.instructions`). Pass it as `TurnConfig.instructions`
or `RuntimeConfig.instructions`.

- Before each model request the loop compares `state` with the latest instruction message of the
  same `key` and, only when it changed, appends a user-role message with `render(state)` and the
  non-model-visible `instruction: { key, state }` envelope. Earlier messages never change, so a
  changing instruction never invalidates the cached request prefix. `state: undefined` appends a
  removal notice once.
- `render` gets only the current state: compaction keeps the latest message of each key
  (`latestInstructionMessages`), so each one must stand alone.
- The appended messages join the turn's created messages (persist them with the turn's messages) but
  emit no `UserMessage` event. Durable hosts driving `runModelStep` append and persist
  `instructionMessages(transcript, instructions)` before each step themselves; `runModelStep` does
  not accept `instructions`.
- Window compaction keeps instruction messages after its summary; custom compaction must keep
  `latestInstructionMessages(...)` too. Chat projections hide them (`isInstructionMessage`) and
  `toAgentMessages` round-trips them. Duplicate keys fail resolution (`duplicate_instruction`).
- Hosts that cannot append messages to their conversation may put `render(state)` into the system
  prompt instead, only while `state` is defined (`undefined` renders the removal notice).

## Durable tool ledger

Steps that hosts re-execute (Vercel Workflow's queue is at-least-once) must not repeat writes. Pass
`resolveTools(modules, context, { ledger: { store } })` with a host-implemented durable
`ToolLedgerStore` scoped to the turn: every ledgered call (by default every non-`read` call plus the
built-in `subagent` tool, top-level or nested in code mode) runs at most once per ledger key. Add
custom delegation tools with `isLedgered`. Input and interaction tools are never ledgered; their
at-most-once guarantee is the host's `InteractionHost` receipts. A different call under the same key
(tool name or a SHA-256 `argsDigest` of the full arguments, a stable format hosts persist) is a
conflict, never a replay. Completed calls return their stored result, concurrent duplicates wait,
and calls abandoned by a crash are never re-run (the model is told to verify). Executors receive a
stable `idempotencyKey`. Stores get the lease length (`leaseMs`) so they can use database time, and
must keep their operations interruptible (the ledger's timeouts cannot cut uninterruptible store
work). `deadline` bounds only waiting for a duplicate; recording an outcome can take about 15 s
more. `onLedgerDecision` reports each call's decision (`fresh`, `completed`, `in_flight_wait`, ...)
for logs and metrics. Without the option behavior is unchanged. See
[the tools README](https://github.com/magoz/yolk-sdk/blob/main/packages/agent/src/tools/README.md#durable-tool-ledger).

## Staged tool plans

A code mode script can stage calls of approval-gated tools marked `staging`
(`makeTool({ approval, staging })`) instead of running them; a person reviews the saved plan once
through `makePlanReviewTool` (`review_plan({ planId, planDigest })`, response `{ selectedKeys }`),
and Yolk applies exactly the selected recorded calls, in staged order and at most once, through the
normal execute path and ledger. Enable it with
`resolveTools(modules, context, { interactionHost, plans: { store, planId? } })` and one review
tool. Applied calls bypass `beforeNestedCall` and `ToolExecutor` decorators: wire your per-call
authorizer as `makePlanReviewTool({ beforeCall })`. With a ledger, a redelivered review waits for an
in-flight apply and returns its real outcome. `previewStoredToolPlan` pages each staged call's
arguments with the tool's change preview (the same `changePreview` hook approvals use) for review
screens; `ToolPlanOutcome` and `ToolPlanPreviewPage` are Effect Schemas. Each call is `applied`,
`failed`, `skipped`, `not_run`, `unknown`, or `input_required` (it paused for input, below; it
carries its `inputRequired` ref and never stops the apply). See
[ADR 0005](https://github.com/magoz/yolk-sdk/blob/main/docs/adr/0005-staged-tool-plans.md).

## Input-required tool calls

A remote system can pause a call for a person's input after it was made (an MCP server asking a
form). A tool never pauses: it stores the pause host-side and returns
`makeInputRequiredToolResult({ toolCallId, content, reviewToolName, pauseIds })` from
`@yolk-sdk/agent/protocol`, an error result whose `structuredContent` is
`{ code: 'input_required', inputRequired: { reviewToolName, pauseIds } }` (`toolInputRequired` reads
it back). The call is over: output checks skip it, the ledger records it, code mode rejects the
nested call with `error.code === 'input_required'`, and plan apply reports it `input_required`.

`makeInputReviewTool({ host })` from `@yolk-sdk/agent/tools` is the interaction that finishes such
calls (`review_input({ pauseIds })`, renderer `input_review`, action `submit` with `{ answers }`,
one JSON answer per pause). The host implements `InputReviewHost`: `load` (the listed pauses, in
this scope and still waiting), `validateAnswer`, `resume` (claim the pause for the submission before
sending, never send after a claim, return an `InputPauseResolution`: `Completed`, `InputRequired`,
`NotSent`, or `Unknown`), and optional `recorded` (resolutions of a review interrupted after its
claim). The result lists each pause as `completed`, `input_required`, `not_sent`, or `unknown` with
each completed call's own result content; `InputReviewOutcome` is its Effect Schema. The SDK stores
nothing. See
[ADR 0014](https://github.com/magoz/yolk-sdk/blob/main/docs/adr/0014-input-required-tool-calls.md).

## Tool failures

Use `modelVisibleToolError(...)` for expected tool-domain failures the model can recover from, such
as invalid arguments, not-found resources, denied policy, or unavailable upstream data. `makeTool`
converts these failures into `ToolResult.isError = true` so the agent can see the message and
continue. The result includes structured content with `type`, `tool`, `reason`, `message`, and
optional `details` for UI/runtime handling.

Optional `makeTool({ invalidParamsMessage })` receives the `Schema.SchemaError` produced by decoding
`parameters` through its JSON codec (validate and execute). The decode error is passed through
unwrapped. Default text is `Invalid ${name} arguments: ${String(error)}`, which keeps the
`SchemaError(...)` wrapper, followed by one line per object (path and allowed-key set) naming its
unknown keys and listing the allowed keys, and one line per number or boolean argument the model
sent as a JSON string
(`Argument "offset" must be a JSON number, but it was the string "120": send 120 without quotes.`).
Custom callbacks can append the same hint with `withToolArgumentsErrorHint(message, error)`; the
wrong-type lines appear only for the error Yolk passed to the callback, not for one from your own
decode. In Effect 4, `SchemaError` extends native `Error`, but the wrapper remains part of this
tool-message contract; do not default to `.message`. Existing `(error: unknown) => string` callbacks
remain assignable.

When a declared object or array field receives a string instead, `makeTool` appends a reminder to
send native JSON even after a custom message. This hint does not repeat the rejected value.

Thrown `ToolError`s become model-visible failed tool results plus `ToolExecutionError` events, so
keep messages safe and non-secret. Reserve stream failure for provider/runtime defects, aborts, and
implementation bugs outside typed tool execution.

## Host responsibilities

- Choose models/providers and provide an LLM provider layer, using SDK provider subpaths or host
  adapters.
- Store, refresh, revoke, and authorize OAuth credentials; expose only runtime access tokens.
- Configure model-specific provider output-token limits.
- Build UI components and styling, own auth, and wire headless React hooks to host transports.
- Persist sessions, transcripts, and append logs.
- Persist/return one `ToolResultMessage` for every host tool call, including `isError` failures.
- Persist terminal provider failures and clear active turn ids where applicable.
- Provide tools, approval policy, auth, storage, and observability.
- When steps can re-execute, implement a durable `ToolLedgerStore` scoped to one turn (plus the
  model step when call ids can repeat), keep its operations interruptible, and reserve about 15 s of
  the step budget after `deadline` for recording outcomes.
- If you send `ToolDef`s to providers yourself (outside `run`/`runModelStep`), filter them with
  protocol `declaredToolDefs(tools, messages)`: codemode-only tools must never reach providers, and
  deferred tools only once a `tool_search` result activated them.
- Durable hosts driving `runModelStep` append and persist `instructionMessages(...)` before each
  model step (see Host instructions).
- Executor decorators outside `ResolvedToolSet.execute` do not see nested code mode calls.
- For input-required calls, store pauses scoped to the session and claim each one atomically before
  resuming it (`InputReviewHost`).
- Compact context and decide memory/search policy.

## Boundaries

- Core loop/protocol/runtime/tools have no React, Next.js, provider SDKs, auth, storage drivers, or
  app concepts.
- `@yolk-sdk/agent/compaction` combines pure planning/formatting helpers with Effect-native
  transformer and retry adapters; hosts own thresholds, summaries, compaction payloads, and durable
  compactor policy.
- `@yolk-sdk/agent/classification` is provider-neutral (no Node, React, or provider code); provider
  subpaths supply `ClassifierModel` layers.
- `@yolk-sdk/agent/chat` is the framework-neutral chat projection: it never imports React.
- `@yolk-sdk/agent/convert-saved-names` is for a host's migration only. No Yolk code imports it. It
  leaves a tool's own output alone; name what it cannot tell with `isSubagentContent`.
- `@yolk-sdk/agent/react` is headless and uses React as an optional peer; it re-exports
  `@yolk-sdk/agent/chat` and adds `useAgentChat`.
- Provider subpaths own vendor wire/auth mechanics only; hosts own token storage, refresh, routing,
  and policy.
- `@yolk-sdk/agent/providers/openai/speech` is server integration requiring runtime
  `FormData`/`Blob`, a host `HttpClient` layer, and a secret API key; do not invoke it from browser
  code.
- Loop stays stateless: transcript in, events out.
- Runtime owns generic session orchestration only; host apps own persistence adapters and policy.
- Client HTTP helpers are runtime-portable with a host `HttpClient` layer. Attachment helpers need
  `Blob`/`File` and may use `FileReader`; the Cloudflare WebSocket transport needs the global
  `WebSocket` constructor when its stream runs. None read browser globals at import time.
- Tools model generic metadata/execution; host apps own concrete tool catalogs.
- `subagent` is the standard delegation tool. Packages define the schema; host apps execute
  subagents and omit `subagent` from child toolsets in v1.

## Testing

Use `@yolk-sdk/agent/loop/testing` for deterministic provider/tool tests.

## Tree-shaking

- ESM package with `sideEffects: false`.
- Explicit subpath exports only.
- No top-level env reads, network calls, SDK clients, or service construction.
