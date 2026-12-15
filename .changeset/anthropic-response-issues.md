---
'@yolk-sdk/agent': minor
---

Claude and native Anthropic Messages (including OpenCode Go `messages`) report why a response
failed without quoting malformed input. Retryability and incomplete-stream recovery stay the same.

Breaking (0.x): exhaustive matches and stored event readers for `AgentResponseIssue` /
`LLMResponseIssue` must handle `max_tokens`, `content_filter`, `invalid_tool_call`,
`invalid_tool_arguments`, `invalid_stream_event`, `invalid_message`, `missing_stop_reason` and
`missing_thinking_signature`. Upgrade readers before writers.
