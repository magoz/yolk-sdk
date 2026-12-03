---
'@yolk-sdk/agent': minor
---

Providers stream a tool call's input as it arrives. Before the call itself (`LLMToolCall`, which
is unchanged and still the only source of the call), a provider now emits `LLMToolInputStart` with
the call's id and name, then an `LLMToolInputDelta` per arguments fragment, on every protocol that
streams them: Chat Completions (`tool_calls` deltas: OpenAI-compatible providers, the Vercel AI
Gateway, OpenCode Go's chat models), Messages (`input_json_delta`: Claude, OpenCode Go's Messages
models) and Responses (`function_call_arguments.delta`: Codex, Grok, OpenCode Go's Responses
models). The loop maps them to the protocol's `ToolInputStart` and `ToolInputDelta`, which the chat
projection and the client state already show as a call being written. The events are unthrottled,
so a host that shows progress paces it itself.

Code that reads a provider's or the loop's events sees these events on streamed tool calls where it
saw none before. Like any model output, they count as the stream having started: the loop no longer
retries a provider error after them, and the first-event deadline does not treat a model that
begins with a tool call as stalled.
