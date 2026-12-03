# @yolk-sdk/agent/loop

Stateless provider-neutral LLM/tool loop.

## What it provides

- `run` for executing model turns over a protocol transcript.
- `runModelTurn` / `runToolBatch` for durable hosts that own the step boundary.
- `LLMProvider`, `ToolExecutor`, `LoopConfig`, and `ContextTransformer` Effect service contracts.
- `makeAgentLoopLayer` to merge those four services, `decorateLLMProvider` to intercept the
  provider, and `collectModelTurn` / `collectModelTurnAttempt` to fold a model-turn stream.
- Assistant text/reasoning/tool-call accumulation helpers.
- HITL pauses for manual tool approvals and structured questions.
- Typed loop errors.
- `@yolk-sdk/agent/loop/testing` test helpers.

## Use it when

- You have a provider adapter and tool executor and need to run an agent turn.
- You want protocol events, not UI-specific state.

## Composition kernel

The loop is four Effect Layers plus the stateless run functions:

- Provide `LLMProvider`, `ToolExecutor`, `ContextTransformer`, and `LoopConfig` with
  `makeAgentLoopLayer`.
- Run `run`, `runModelTurn`, or `runToolBatch` against that layer.
- Intercept by decorating a service (`decorateLLMProvider`), not by registering hooks.
- Durable hosts fold each `runModelTurn` stream with `collectModelTurn` instead of embedding host
  I/O in the kernel. `collectModelTurn` success still only finalizes `assistantMessage` from
  `AssistantMessage` events. Use `collectModelTurnAttempt` when a failed stream must still yield
  partial text/reasoning/completed calls (`partialAssistantMessage`) and distinguish `onEvent` sink
  errors from provider failures.
- A provider stream that ends with zero `Done` events fails as `LLMError` `invalid_response` /
  `retryable: false` with `responseIssue: 'missing_done'`. Multiple or mismatched `Done` events and
  provider terminals (content-filter, length, max_tokens) do not set `responseIssue`.
- Opt-in first-event deadline: with `LoopConfig.firstEventTimeoutMs` set
  (`defaultFirstEventTimeoutMs`, 60 s, is the suggested value; unset means none), a provider stream
  that yields no model output (any event but `Usage`, which Messages reports at `message_start`)
  within it is cancelled and sent once more with `LLMRequest.freshRoute`, within `maxRetries`: an
  `AgentRetry` names the deadline and a warning logs `firstEventTimeoutMs`. A second stall fails as
  non-retryable `provider_error` with `responseIssue: 'first_event_timeout'`. A stream that yielded
  output is never cut. Set it for streaming providers whose output starts early, above all one that
  pins a conversation to a server (OpenCode Go); a model that thinks silently past it, or a
  non-streaming transport, counts as stalled.

Defaults: identity transformer, `LoopConfig.defaultLayer`, and `ToolExecutor.unavailable` when tools
are omitted.

## Boundaries

- No sessions or persistence.
- No provider SDK imports.
- No app tool catalogs or product permissions.
- No hook or plugin registry; interception is a Layer around an existing service.
