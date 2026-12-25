---
'@yolk-sdk/vercel-workflows': minor
'@yolk-sdk/agent': minor
---

Events and requests are encoded through their Schemas before they are saved or sent, so names in code can change without changing stored data (ADR 0026). What is written stays the same.

- `@yolk-sdk/vercel-workflows`: `writeDurableAgentEvent` requires `encode`, which turns the event into the JSON object to save. Pass `Schema.encodeEffect(AgentEvent)` for `@yolk-sdk/agent` events, or `Effect.succeed` for events that already are JSON objects. The returned `event` is the encoded one, and `encode`'s error joins the error type. If you save the result of `sequenceDurableAgentEvent` yourself, encode the event before passing it.
  Breaking API: `Incompatible value: @yolk-sdk/vercel-workflows: writeDurableAgentEvent`
  Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows: WriteDurableAgentEventInput`
  Breaking API: `Incompatible value: @yolk-sdk/vercel-workflows/workflow: writeDurableAgentEvent`
  Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows/workflow: WriteDurableAgentEventInput`

- `@yolk-sdk/agent/client`: the messages and HITL responses of a request are validated before they are sent. An invalid one fails with `AgentTransportError`; before, it was sent unchecked. Plain objects, such as a structured clone, still work.
- If you write events to a stream or storage yourself, encode them inside an Effect: `const line = yield* Schema.encodeEffect(Schema.fromJsonString(AgentEvent))(event)` instead of `JSON.stringify(event)`. An upcoming release renames events in code only, and a raw write would then save the new names.
