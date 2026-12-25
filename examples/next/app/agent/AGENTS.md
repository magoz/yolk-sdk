# Agent Chat UI

App-local conversation UI over headless `@yolk-sdk/agent/react` chat state.

## Boundaries

- `page.tsx` is a runtime chooser; runtime pages live at `/agent/next`, `/agent/cloudflare`, and
  `/agent/workflow`; config lives at `/agent/connectors` and `/agent/skills`.
- `runtime-page.tsx` owns shared server bootstrap/session wiring for runtime pages. Shared runtime
  constructors live in `agent-runtime-info.ts`, outside `'use client'` modules; the server must not
  call constructors exported through a client boundary.
- `/agent/next` uses `/api/agent` NDJSON only.
- `/agent/cloudflare` bootstraps direct Cloudflare WS only; missing env/bootstrap shows explicit
  error, no Next fallback; remote MCP config is loaded by Next and passed in bootstrap.
- `/agent/workflow` uses `/api/agent/workflow`; the route starts via `VercelWorkflows.start(...)`,
  and the UI reads the returned durable NDJSON stream.
- Workflow runtime records `x-workflow-run-id` in Activity, can replay the durable stream by run id,
  and stop requests cancel the Workflow run.
- Workflow resume is for interrupted/aborted active runs only; keep resume disabled after `done` to
  avoid replaying completed stream chunks into duplicate UI messages.
- Workflow resume counts as text-busy UI state: disable submit/actions/model controls and route Stop
  through the resume abort controller.
- Workflow HITL approval/question/input controls submit through the active run id; do not start a
  new Workflow run when `hitlResponses` are present. Each answer names its pause (`?pause=`):
  `useAgentChat` remembers, per request id, the `eventId` of the latest `AgentAwaitingInput` that
  asked for it (`state.hitlPauses`), from every `AgentAwaitingInput` it receives, seen or not
  (start, HITL resume, and the replay through `applyEvent`, which so ends at the latest pause), and
  puts it on the transport request (`request.pause`), which the playground passes as `pause` to
  `streamAgentTurnHitlResponseEventStreamUntilTerminal` (POST only, never the tail reads).
- Workflow stop is optimistic in the UI: it aborts the browser stream and calls
  `cancelAgentTurn({ endpoint })` (`DELETE /api/agent/workflow/:runId`), but Vercel may not preempt
  an already-running model step immediately.
- Cloudflare session ids must be URL-safe before building `/connect/:sessionId`; avoid raw `:` in
  browser WS paths.
- `@yolk-sdk/agent/react` owns headless hook/core/messages/items; app imports `useAgentChat`,
  `buildAgentChatItems`, and chat item types.
- Chat text renders Markdown with `streamdown`; keep streaming-safe Markdown rendering in
  conversation view only.
- Slash command UI stays in `agent-composer.tsx`; command route transport stays in
  `command-client.ts` using Effect `HttpClient`.
- Refresh slash command lists after completed `manage_skills` tool runs; new/updated skills may
  create commands mid-session.
- Slash command parsing/selection helpers stay pure in `slash-command-model.ts`; test
  keyboard/index/hint behavior there.
- Keep attachment conversion and activity mapping pure/testable outside the full playground.
- Keep auth/status/config/debug controls in console chrome, not the chat layout.
- Activity rows include `SubagentStarted`/`SubagentCompleted`; conversation tool cards render
  structured subagent metadata with description/type fallback to tool params.
- `agent-usage-meter.tsx` formats provider-normalized usage/context budget from
  `lib/agents/context-budget`; do not duplicate threshold/status logic in UI.

## Chat Model

- Prefer chat language: `AgentChatMessage`, `AgentChatPart`, `AgentChatItem`; avoid “timeline”.
- `AgentChatState.chatMessages` is UI source of truth; protocol `AgentMessage[]` is replay format
  only.
- Cloudflare reconnect snapshots are transport/runtime state; UI reload hydration from
  `SessionSnapshot` is not implemented yet.
- Use `toAgentMessages(chatMessages)` before text transport; keep protocol conversion at the
  boundary.
- Agent events update parts directly: text/reasoning stream as parts; tools track input, approval,
  execution, completion, denial, and errors.
- Text may begin after reasoning in the same assistant turn; keep it streaming from first
  `LLMTextDelta`, not only final `AssistantMessage`.
- Tool rows are anchored by `ToolCall` parts; preserve `startedAtMs`/`endedAtMs` across lifecycle
  events.
- Only terminal tool rows show elapsed duration; called/input/approval/question states remain status
  labels.
- Question tool rows show original prompt/options from tool input and selected answer from HITL
  response; assistant recaps are normal model text, not the source of truth.
- Typed input tool rows render through an app-owned renderer registry keyed by
  `InputRequest.input.kind` (`agent-conversation.tsx` `InputControls`). The `draft-composer`
  renderer collects to/subject/body with accessible labelled fields, submit/cancel, and a server
  re-pend note (invalid payloads keep the same request pending with no validation detail in events).
  Unknown kinds render an explicit unsupported notice with cancel; never silently drop an input
  request. Submit/cancel go through `useAgentChat().submitInputResponse`, reusing the waiting-gated
  HITL path.
- Subagent tool rows should show subagent type/status/timing from structured result metadata; do not
  infer subagent state from text content. `subagent-metadata.ts` projects each own data field
  independently so malformed siblings do not hide valid labels; do not read inherited/accessor
  fields.
- Tool-origin error results (`ToolResult.isError`) render as failed tool output;
  `ToolExecutionError` is a lifecycle event, not necessarily a terminal transport error.
- Render standalone `ToolResult` only for orphan results.
- Pending agent state is an `AssistantStatus` item (`Thinking`, `Responding`, `Running …`), not
  fabricated reasoning.
- Voice user draft is transient UI only; completed voice transcripts append protocol user messages
  into chat parts.
- Attachments become protocol media parts with `InlineBase64` sources at the UI boundary;
  `toAgentMessages()` preserves multipart user content.
- Preserve protocol message envelopes (`createdAtMs`, `author.displayName`, `annotations`) through
  chat state and `toAgentMessages()` replay even if UI ignores them.
- Keep projection pure/deterministic; use Effect `Array`/`Option` helpers over mutable/null side
  channels.

## UX Rules

- Textarea stays focused and enabled; submit is disabled while text turn or voice mode is active.
- Attachment input supports picker, drag/drop, and clipboard paste; max 4 images and 4 PDFs;
  downscale/compress images before protocol conversion.
- Gate attachment input from `agentTextCapabilities.input.image` / `.document`; console exposes
  text/image/audio + tools support.
- Enter submits; Shift+Enter inserts newline; ignore Enter while IME composing.
- Auto-scroll only when user is near bottom.
- Message actions are round-level: delete removes a round (a user message and its answer);
  regenerate starts from an assistant message.
- Editing is user-message-only in app UI; save replaces text content and reruns from that round.
- Edit textarea shortcuts: Enter saves, Shift+Enter newline, Escape cancels; keep Save disabled for
  blank/unchanged edits.
- Text-only edits are app policy; multimodal `Content` support remains headless package capability.
- App-created transient messages must include `roundId` and `sequence`; keep IDs compatible but do
  not parse them for behavior.
- Show provider reasoning only (`LLMReasoningDelta` / assistant reasoning parts); never invent
  reasoning.
- Inline tools/reasoning are optional toggles; debug/status chrome belongs in console/activity, not
  core chat.
- Token usage/context meter belongs in header/console chrome, driven by `UsageUpdate`, `AgentEnd`,
  and compaction lifecycle only.
- Reasoning effort is disabled while text is running; transcription model is disabled while voice is
  connecting/live.
- Text model picker is disabled while text is running; selected model is forwarded through
  `@yolk-sdk/agent/react`/`@yolk-sdk/agent/client` to Next, Workflow, or Cloudflare runtimes.
- Composer dropdown section headings use plain text elements; Base UI `DropdownMenuLabel` requires
  an explicit `DropdownMenuGroup` parent.
- Realtime transcription selection belongs in console/status, not composer/chat.
- Keep touch targets ≥44px and dynamic status accessible (`role="status"`, `aria-live="polite"`).

## Attachment Rules

- Next and Workflow routes validate image+PDF count, MIME, base64 shape, per-attachment size, and
  total payload before provider calls.
- Keep provider capability copy in sync with `agentTextCapabilities`; do not hardcode media support
  in UI.
- Add full-suite E2E coverage when attachment flow becomes less route-stubbed.

## Voice lifecycle

- Composer exposes three voice controls side by side: hold-to-speak mic (STT into the input field),
  realtime toggle (fluid speech-to-speech), and a TTS speaker toggle (speak assistant replies
  aloud). No settings visit required.
- Realtime: guard stale async WebRTC starts/stops; close peer/data/media resources on
  cancel/failure.
- Voice earcons (`voice-earcon.ts`): speech before capture starts is lost, so generated Web Audio
  cues mark the real capture start — two-note chime on the realtime live rising edge, single blip
  when the hold-to-speak recorder starts (`onRecordingStarted`, after the getUserMedia delay). The
  context is primed in the toggle/pointer-down gesture.
- Realtime: completed transcripts append as protocol user messages; interim audio drafts remain
  transient UI state.
- Realtime assistant finals are emitted as `AssistantMessage` events (replace the streamed bubble
  deterministically) followed by `AgentEnd` for status; never rely on the `AgentEnd` fallback append
  alone — its ordering guard breaks under realtime races (late whisper user finals, duplicate final
  event families, back-to-back responses) and duplicates messages.
- Voice tool calls route through `/api/agent/realtime/tool`; do not execute tools in the browser
  hook.
- Hold-to-speak (`use-hold-to-speak.ts`): MediaRecorder while held, `/api/agent/voice/transcribe` on
  release, and the transcript is appended into the composer input for review/edit before the user
  sends. It never auto-submits. Sub-300ms holds are discarded.
- `speech-chunker.ts` owns pure sentence chunking/flush rules; keep tests there when changing
  streamed TTS boundaries.
- `use-hold-to-speak.ts` owns STT recording plus the sequential TTS playback queue/prefetch/reset
  lifecycle; `playground.tsx` decides when chunks are enqueued (`ttsEnabled && !isVoiceMode`).
- TTS toggle: while enabled, assistant `LLMTextDelta` output is sentence-chunked and queued through
  `/api/agent/voice/speak`; `AgentEnd` flushes the final partial chunk. Disabling stops playback.
  Speaker/hold controls are disabled while realtime is active, and realtime is disabled while
  holding/transcribing.
- TTS and realtime are mutually exclusive: starting realtime force-disables the TTS toggle, and the
  event handler additionally ignores TTS chunking while voice mode is active (realtime pipes
  projected `LLMTextDelta`/`AgentEnd` through the same `onEvent` path and narrates natively — two
  narrations otherwise).
- Hold-to-speak sends go through the normal text runtime, so they get the full toolset and HITL.

## Checks

- Keep tests for live result visibility, row-before-draft anchoring, orphan result fallback, and
  status labels.
- `examples/next/lib/agents/AGENTS.md` covers server/provider/runtime wiring.
- `packages/AGENTS.md` covers reusable package boundaries.
