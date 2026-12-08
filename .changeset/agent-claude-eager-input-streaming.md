---
'@yolk-sdk/agent': minor
---

Stream Claude tool input as the model writes it.

By default Anthropic buffers each tool parameter until the model finishes it: a call writing a 40–60 KB argument sent no `input_json_delta` for over two minutes (only `ping`s), then all of it at once, so hosts saw no progress and output-silence deadlines fired. The Claude provider now sends `eager_input_streaming: true` on every tool definition, so `ToolInputDelta`s arrive continuously. Claude Sonnet 4.5 (`claude-sonnet-4-5*`) rejects the field and keeps buffered input. `AnthropicClaudeProviderConfig.eagerInputStreaming: false` (also on `toAnthropicClaudeRequestBody`) turns it off. Native Messages transports (OpenCode Go `messages`) do not send it.

Eager input is not validated by Anthropic. A tool block whose accumulated input is not JSON now fails the turn when the message ends instead of at the block's end, so a call cut by `max_tokens` (or `content_filter`) reports that stop, not a JSON parse error. Invalid input at a normal end still fails with the same `invalid_response` error as before. This applies to every Messages stream, OpenCode Go's included.
