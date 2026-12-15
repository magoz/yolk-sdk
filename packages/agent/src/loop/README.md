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
  provider terminals are distinct from `missing_done`. The Anthropic decoder sets `responseIssue`
  for `max_tokens`, `content_filter`, malformed calls, invalid JSON and missing response metadata.
- Opt-in first-event deadline, `withFirstEventDeadline(provider, { timeoutMs, retries, onStall })`
  (`retries` default 1, at most `maxFirstEventDeadlineRetries`, 5; `defaultFirstEventTimeoutMs`, 90
  s, is the suggested `timeoutMs`): a provider decorator that cancels a stream with no model output
  (any event but `Usage`, which Messages reports at `message_start`, and `Heartbeat`) within
  `timeoutMs`, aborting its request, and sends the identical request again, logging a warning and
  calling `onStall` (`{ stall, timeoutMs }`, before each retry), with which a host can show that it
  is retrying. `Usage` before the first output is held back until that output and dropped with a
  stalled attempt, so it is counted once. When the last attempt stalls too, it fails non-retryable:
  `provider_error`, `responseIssue: 'first_event_timeout'`, `firstEventStalls` (its retries are its
  own, outside `maxRetries`, and emit no `AgentRetry`). A stream that yielded output is never cut;
  the provider's own errors pass through. A host with a fallback model wraps each model with it
  under its fallback route
  (`decorateLLMProvider(provider => withFirstEventDeadline(provider, options))` per model), which
  treats `first_event_timeout` as fallback-eligible; one without sets
  `LoopConfig.firstEventTimeoutMs`, which applies it to the loop's provider with one retry. Use one,
  not both. The deadline must exceed the longest silent prefill plus reasoning before a model's
  first output; leave it off for a non-streaming transport. A `Heartbeat` passes through it at once,
  neither ending its wait nor held back.
- `LLMHeartbeat` (tag `Heartbeat`) is a provider keepalive: streaming providers emit one for a body
  read that produced no other event (a `ping`, an SSE comment, an empty, ignored or unknown frame,
  part of one), at most one per read. It is never output: `run` emits no agent event for it and
  keeps it out of the assistant message, and the retry, the first-event deadline and the overflow
  compaction retry do not count it as a started stream.
- Opt-in stream liveness deadline, `withStreamLivenessDeadline(provider, { timeoutMs })`
  (`defaultStreamLivenessTimeoutMs`, 15 minutes, is the suggested `timeoutMs`): a wait of
  `timeoutMs` for the stream's next event of any kind (`Heartbeat` and `Usage` included), from the
  request's start to the stream's end, interrupts the pull, cancelling the request, and fails with a
  retryable `provider_error` `LLMError`, `responseIssue: 'connection_idle'`. Each pull is timed, not
  the time between events, so the consumer's processing never counts, and the provider's stream is
  built and acquired inside the first timed pull. It only fails. Once a `Usage` (or any event but a
  call's streamed input and keepalives) reached the loop, `withProviderRetries` does not retry;
  before that, `connection_idle` is eligible for the loop's configured retry (Messages report usage
  at `message_start`, unless `withFirstEventDeadline` holds it back before the first output). Hosts
  should retry the turn themselves on `connection_idle`. Put it closest to the provider, inside any
  other decorator such as `withFirstEventDeadline`, which holds pre-output `Usage` back.
  `agentLoopErrorToAgentError` keeps `responseIssue` on the `AgentError`. `isLlmHeartbeat` is the
  one keepalive predicate: every "has the stream started" check uses it.

Defaults: identity transformer, `LoopConfig.defaultLayer`, and `ToolExecutor.unavailable` when tools
are omitted.

## Boundaries

- No sessions or persistence.
- No provider SDK imports.
- No app tool catalogs or product permissions.
- No hook or plugin registry; interception is a Layer around an existing service.
