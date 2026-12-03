---
'@yolk-sdk/agent': minor
---

Providers stream a tool call's input as it arrives. Breaking (0.x minor): code that reads a
provider's or the loop's events now sees `ToolInputStart` and `ToolInputDelta` on streamed tool
calls where it saw none before.

Before the call itself (`LLMToolCall`, unchanged, still the only source of the call), a provider
emits `LLMToolInputStart` with the call's id and name, then `LLMToolInputDelta`s of its arguments,
on every protocol that streams them:

- Chat Completions (`tool_calls` deltas: OpenAI-compatible providers, the Vercel AI Gateway,
  OpenCode Go's chat models): the start once the call's id and name are both known, arguments seen
  before it as its first delta. A new id at an index a call already holds starts a new call.
- Messages (`input_json_delta`: Claude, OpenCode Go's Messages models): from the `tool_use` block's
  start.
- Responses (`function_call_arguments.delta`: Codex, Grok, OpenCode Go's Responses models): from
  `response.output_item.added`, any arguments the item opens with as the first delta, each delta
  found by its `item_id` (else its `call_id`).

Each call's deltas, joined, are its raw arguments. A provider sends at most one delta per call per
network read (consecutive deltas of a read are joined), so a 100 KB input is a few hundred events
rather than one per streamed fragment (about 12,800 at 8 characters each). The loop maps them to
the protocol's `ToolInputStart` and `ToolInputDelta`, which the chat projection and the client
state show as a call being written. They are not throttled further.

A call's streamed input is display only, and does not count as the model's output having started:

- the loop retries a provider error that cuts a call's input, and OpenCode Go reroutes a response
  malformed mid input; at `AgentRetry` the chat projection and the client state now drop the
  retried attempt's unfinished stream (`discardUnfinishedStream`: only a call's streamed input can
  precede a retry), so the retry's call shows alone;
- a turn cut mid input is redone from scratch, never continued from an empty partial (the harness's
  partial holds no tool input, and Messages refuses an empty assistant turn).

Two places still count it as output: the first-event deadline (a model that begins with a tool call
is not stalled), and the context-overflow compaction retry, which a context overflow after a call's
input started does not run.
