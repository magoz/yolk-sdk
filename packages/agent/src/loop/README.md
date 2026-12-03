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
- Opt-in first-event deadline, `withFirstEventDeadline(provider, { timeoutMs, retries, onStall })`
  (`retries` default 1, at most `maxFirstEventDeadlineRetries`, 5; `defaultFirstEventTimeoutMs`, 90
  s, is the suggested `timeoutMs`): a provider decorator that cancels a stream with no model output
  (any event but `Usage`, which Messages reports at `message_start`) within `timeoutMs`, aborting
  its request, and sends the identical request again, logging a warning and calling `onStall`
  (`{ stall, timeoutMs }`, before each retry), with which a host can show that it is retrying.
  `Usage` before the first output is held back until that output and dropped with a stalled attempt,
  so it is counted once. When the last attempt stalls too, it fails non-retryable: `provider_error`,
  `responseIssue: 'first_event_timeout'`, `firstEventStalls` (its retries are its own, outside
  `maxRetries`, and emit no `AgentRetry`). A stream that yielded output is never cut; the provider's
  own errors pass through. A host with a fallback model wraps each model with it under its fallback
  route (`decorateLLMProvider(provider => withFirstEventDeadline(provider, options))` per model),
  which treats `first_event_timeout` as fallback-eligible; one without sets
  `LoopConfig.firstEventTimeoutMs`, which applies it to the loop's provider with one retry. Use one,
  not both. The deadline must exceed the longest silent prefill plus reasoning before a model's
  first output; leave it off for a non-streaming transport.

Defaults: identity transformer, `LoopConfig.defaultLayer`, and `ToolExecutor.unavailable` when tools
are omitted.

## Boundaries

- No sessions or persistence.
- No provider SDK imports.
- No app tool catalogs or product permissions.
- No hook or plugin registry; interception is a Layer around an existing service.
