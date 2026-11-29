# Agent API Routes

Route-local contracts for text, Workflow, commands, Realtime, and one-shot voice endpoints.

## Routes

| Route                       | Role                                                          |
| --------------------------- | ------------------------------------------------------------- |
| `route.ts`                  | Stateless text NDJSON via Next runtime                        |
| `workflow/route.ts`         | Start Vercel Workflow and stream NDJSON                       |
| `workflow/[runId]/route.ts` | Resume/cancel Workflow runs and append HITL responses by id   |
| `commands/route.ts`         | Authenticated command list/render                             |
| `realtime/call/route.ts`    | OpenAI Realtime SDP exchange                                  |
| `realtime/tool/route.ts`    | Voice tool execution bridge                                   |
| `voice/transcribe/route.ts` | Hold-to-speak STT (`VoiceTranscriber` + OpenAI adapter)       |
| `voice/speak/route.ts`      | Hold-to-speak TTS (`VoiceSpeechSynthesizer` + OpenAI adapter) |

## Text Runtime

- Text route delegates provider/tool/prompt construction to `makeAgentTextResponse` /
  `makeAgentTextRuntime`.
- Shared text runtime construction lives in
  `examples/next/lib/agents/workflow-runtime/text-response.ts` for both `/api/agent` and Workflow.
- Request body is `AgentRouteRequest`: `sessionId`, non-empty `messages`, optional `hitlResponses`,
  optional `model`, optional `reasoningEffort`.
- Validate image/PDF count, MIME, base64, per-attachment size, and total payload before provider
  calls.
- Return in-band protocol `AgentError` for runtime failures after stream starts.

## Workflow Runtime

- `workflow/route.ts` uses `VercelWorkflows.start(runAgentWorkflow, ...)`, returns
  `run.getReadable()` and `x-workflow-run-id`.
- `workflow/[runId]/route.ts` uses `VercelWorkflows.getReadable`, `tailIndex`, `resumeHook`, and
  `cancel` for replay, HITL resume, and cancellation.
- GET replay accepts optional `startIndex`; HITL resume returns `x-workflow-stream-tail-index` for
  the stream tail before the returned body.
- HITL resume body is `{ hitlResponses: [response] }` plus the `pause` query parameter;
  route/workflow own hook-token routing, not the SDK client.
- Hook tokens are per pause; persisted registry ownership is enforced on replay/resume/Stop, and
  loop response matching validates `requestId`/`toolCallId`.
- HITL resume (`resumeWorkflowHitlAnswer`,
  `examples/next/lib/services/agent-workflow/hitl-resume.ts`): the answer names the pause it answers
  with `?pause=<eventId of its AgentAwaitingInput>` (`workflowHitlPauseFromUrl`); the body stays
  `{ hitlResponses: [response] }`. Matching is strictly by that pause. The current pause records its
  first answer to a request it holds (before `resumeHook`, which then resumes the pause's token),
  and an identical retry reuses the record. A delivered pause among the last `maxHitlAnsweredPauses`
  reports an identical answer as delivered without resuming. Everything else is 409, never recorded
  for the current pause: a different answer to the named pause, a request it does not hold, an
  unknown or evicted pause, Stop recorded, or no `pause` named (old clients: a request id alone
  cannot tell a re-pended or reused-call-id request from an earlier one). A 409 is final for that
  answer to that pause; answering the request again for its later pause, once that
  `AgentAwaitingInput` arrives, can succeed. `HookNotFoundError` retries (bounded) while the pause
  is pending and counts as delivered once it moved on; 503 means the answer is recorded but the hook
  never opened: retry the same answer. Status mapping: `workflowHitlResumeErrorResponse` (route
  model).
- HITL resume captures `VercelWorkflows.tailIndex(runId)` before recording; replay starts after the
  recorded answer's tail index, so a retry replays the same continuation.
- Workflow routes use route-model helpers for response/header contracts; keep tests beside helpers.
- Workflow `[runId]` handlers may use `Effect.runPromise` + raw `Response`; start route stays
  `HttpEffect` + `HttpServerResponse.raw(...)`.

## Commands + Voice

- Commands require auth and render command macros as prompt text; no model/provider calls here.
- Realtime `/call` uses `OPENAI_API_KEY` and raw SDP.
- Realtime `/tool` uses `@yolk-sdk/agent/voice` (`handleVoiceToolCall` with
  `VoiceSessionToolCallRequest`/`VoiceToolCallOutcome`, including approval resume); current voice
  toolset is `web_fetch` + `web_search` + knowledge + storage + optional Telegram.
- `voice/transcribe` accepts a raw `audio/*` body (15MB cap), uses OpenAI speech adapter defaults
  (`gpt-4o-mini-transcribe`, English), and returns `VoiceTranscriptionResult` JSON; console Realtime
  transcription selection does not affect hold-to-speak STT.
- `voice/speak` accepts `{ text, voice? }` (4k char cap), defaults TTS voice to `marin` with
  app-owned delivery instructions, and returns audio bytes. Both one-shot voice routes require auth
  and `OPENAI_API_KEY`; provider failures map to 502 with safe bodies.
- Realtime `/call` and both one-shot voice routes map upstream OpenAI 429 (rate limit or
  `insufficient_quota` credits) to a distinct 429 `OpenAI quota or rate limit exceeded` body; other
  upstream failures stay generic 502. Voice hooks parse `{ "error": ... }` bodies for display.

## Tests

- Route-model tests cover Workflow stream headers/resume/cancel without starting real Workflow runs.
- Route-handler tests cover schema failures, provider/tool failures, image/PDF validation, and
  NDJSON errors.
- Keep transport tests below Playwright unless browser-visible `/agent` behavior is under test.

## Workflow child control

- `GET workflow/:runId/children/:toolCallId` reads a child result after parent completion/failure;
  auth checks both parent id and user ownership before platform reads. It returns
  `{ done, workflowRunId, result, uncertain? }` (result is a plain ToolResult or null). `done` ends
  observation polling, not necessarily the child lifecycle: `uncertain: true` means no terminal
  execution outcome is known, even with `done: true`; retry the owned lookup later.
- Run start registers ownership before returning a stream; the workflow also idempotently registers
  before model work. Pre-registry legacy runs are not authorized implicitly.
- Explicit DELETE persists the Stop tombstone before a bounded registry sweep. A terminal parent
  does not suppress child cancellation. 503 means Stop was recorded but cancellation needs retry;
  active work may finish until the platform observes cancellation.
- Child HITL/recursive delegation and automatic completion callbacks/parent restarts are not
  exposed.
- Child lookup routes share the run-route `Effect.runPromise` + web `Response` boundary exception.
