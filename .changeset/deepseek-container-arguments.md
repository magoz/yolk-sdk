---
'@yolk-sdk/agent': patch
---

Decode quoted object and array fields in Chat Completions for `deepseek-*` and `deepseek/deepseek-*`
models when the tool schema unambiguously requires a container. `makeTool` reports rejected
container strings without echoing them across providers.
