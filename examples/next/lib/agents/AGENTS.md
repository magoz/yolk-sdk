# App Agent Wiring

App-owned provider/runtime glue over the domain-free `packages/*` agent stack.

## Current Mode

- `/agent` runtime chooser; `/agent/next`, `/agent/cloudflare`, and `/agent/workflow` share
  text+image/PDF input, hold-to-speak STT, realtime voice, and TTS controls.
- Text `/api/agent` route, Workflow text `/api/agent/workflow` route, Realtime voice
  `/api/agent/realtime/*`, and one-shot voice `/api/agent/voice/{transcribe,speak}` routes.
- Default text prompt says tools run in parallel and distinguishes durable user knowledge from
  storage sources.
- Next text runtime has no durable transcript: client sends full protocol transcript each request.
- Workflow text runtime has durable execution/streaming; product transcript is still client-owned
  per request in v1.
- Cloudflare direct WS uses append-backed runtime. Missing env/bootstrap is explicit; no
  `/api/agent` fallback.
- Route/runtime adapters choose package provider layers + tool modules explicitly; do not hide
  model/tool policy in globals.
- Route streams NDJSON token events to browser, including `UsageUpdate`, `AgentRetry`, compaction
  lifecycle, and in-band `AgentError` failures with safe provider metadata.
- Client terminal events end consumers while HTTP bodies drain; pre-terminal cancellation still
  aborts active response readers.

## Map

| Area                    | Docs                                    |
| ----------------------- | --------------------------------------- |
| Providers               | `providers/AGENTS.md`                   |
| Tools                   | `tools/AGENTS.md`                       |
| MCP config source       | `mcp/AGENTS.md`                         |
| Skillset sources        | `skillset/AGENTS.md`                    |
| Workflow runtime        | `workflow-runtime/AGENTS.md`            |
| Realtime voice adapters | `realtime/AGENTS.md`                    |
| Agent UI                | `examples/next/app/agent/AGENTS.md`     |
| Agent API routes        | `examples/next/app/api/agent/AGENTS.md` |

## Models + Providers

- Configured in `text-agent-config.ts`; UI/routes import `agentTextModelOptions`,
  `agentTextCapabilities`, `agentTextModelMaxOutputTokens`, and reasoning defaults from there.
- Model-specific output limits are host policy where supported: Claude Sonnet 4.6 receives `64_000`.
  ChatGPT Codex rejects `max_output_tokens`, so Next and Workflow Codex construction do not pass an
  output limit; its configured `128_000` value remains available for host context budgeting.
- Package providers are Codex OAuth (`@yolk-sdk/agent/providers/openai/codex-provider`) and
  Anthropic Claude OAuth (`@yolk-sdk/agent/providers/anthropic/claude-provider`).
- Next/Workflow providers receive text+image/PDF capabilities; Cloudflare direct WS currently shares
  UI flags but does not pass package capability validation.
- Providers use Effect `HttpClient`; app runtimes provide `FetchHttpClient.layer`.
- Providers normalize raw usage, mark retryable errors, and attach protocol-visible retry/error
  metadata; loop owns retry policy and UI status chrome surfaces retry state.
- Show reasoning only from `LLMReasoningDelta` / assistant reasoning parts; never synthesize or
  label missing reasoning as available.

## Runtime Contracts

- Text route request: `{ sessionId, messages, hitlResponses?, model?, reasoningEffort? }`, where
  `messages` is non-empty `AgentMessage[]`.
- Text route calls stateless `@yolk-sdk/agent/runtime` transcript mode; Cloudflare DO uses
  append-backed runtime mode.
- Shared text runtime construction lives in `workflow-runtime/text-response.ts` for both
  `/api/agent` and Workflow.
- `runtime-layer.ts` builds host loop layers with `makeAgentLoopLayer` (app transformer + default
  loop config).
- `context-budget.ts` and `context-transformer.ts` wrap `@yolk-sdk/agent/compaction`; app owns
  thresholds and summary policy.
- Text/Workflow/Cloudflare runtimes pass protocol transcripts with message envelopes intact; package
  providers render envelopes through protocol helpers.
- Next/Workflow/Cloudflare text runtimes expose package `question` HITL; Next/Workflow also expose
  package `subagent` for top-level delegation.
- Code mode (ADR 0002) is opt-in through `YOLK_CODEMODE` (Effect `Config.Boolean`, default off;
  invalid values fail with `AgentCodeModeConfigError`). `codemode-tool-modules.ts`
  `withAgentCodeMode` returns the top-level text modules unchanged when off.
- When on it adds `codemode` (process-wide `makePiCodeModeExecutor()`; no `deadline`/`loadStore`, so
  scripts use the 120 s package default and start with an empty store) and, only when
  `AI_GATEWAY_API_KEY` or `VERCEL_OIDC_TOKEN` is set, `classify` over
  `VercelAiGatewayClassifierLayer`. Exposure choices: `tools/AGENTS.md` "Code mode exposure".
- Code mode is top-level text only (`/agent/next`, `/agent/workflow`); voice, inline subagents, and
  child workflows never get it. In Workflow, scripts run inside the tool-batch `'use step'`;
  `next.config.ts` lists `@yolk-sdk/codemode`, `@earendil-works/pi-codemode`, and `quickjs-wasi` in
  `serverExternalPackages`.
- Nested script calls bypass `ToolExecutor` decorators. The Workflow tool-batch step therefore
  passes `assertChildAdmission` as `beforeNestedCall` (through `workflowRuntime` and
  `AgentTextRuntimeOptions`), so a Stop rejects later nested calls of a running script; keep any new
  per-call admission check on both paths.
- Subagent types are `general` and `explore` in `workflow-runtime/text-response.ts`; children run
  non-HITL text tools without `question` or `subagent`, because nested HITL resume and recursive
  delegation are disabled in v1.
- Subagent results include structured metadata for status, timing, model, ids, usage/`steps`, and
  typed failures. Workflow foreground tool results add child usage once; background status/wait
  observations do not re-charge it.
- Parallel delegation requires multiple `subagent` calls in the same assistant turn;
  `parallel_tool_calls: true` is a hint.
- Workflow children execute as independent durable runs (foreground by default, optional
  background); host registry/Stop/ownership policy is documented in `workflow-runtime/AGENTS.md`.
- Workflow text runtime exposes run id in Activity; replay uses `GET /api/agent/workflow/:runId`;
  HITL resume posts one response; stop calls `DELETE`.
- Realtime voice seeds current protocol transcript via `conversation.item.create`; hold-to-speak
  routes use OpenAI speech adapters and the normal text runtime. TTS and realtime are mutually
  exclusive in the UI.

## JSON Boundaries

- Use Effect Schema at production JSON boundaries; prefer `Schema.fromJsonString(Schema.Unknown)`
  for unknown JSON strings.
- Avoid raw `JSON.parse/stringify` and `Effect.try` wrappers in providers/routes/packages when
  Schema/HTTP helpers fit.
- Web-native Workflow run routes may use `request.json()`/`Effect.tryPromise` at the route boundary.
- Browser-only Realtime hook may use raw JSON for data-channel payloads; HTTP uses Effect
  `HttpClient`.
- Direct JSON helpers are fine in tests.

## Tests

- Provider tests: `providers/*-provider.test.ts`.
- Route encoding/schema tests: `route-handler.test.ts`.
- Workflow source guard: `workflow-runtime/run-agent-workflow.test.ts` keeps Effect runtime calls
  out of `"use workflow"` orchestration; put Effect work in `"use step"` functions only.
- Mock HTTP with `HttpClient` test layers, not fetch-style helpers.
