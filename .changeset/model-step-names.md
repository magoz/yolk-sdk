---
'@yolk-sdk/agent': minor
'@yolk-sdk/harness': minor
'@yolk-sdk/vercel-workflows': minor
---

One model call is now a step in the agent loop, its events, the chat and client state, the harness and the Workflow loop; it was a turn. Providers' and voice turns keep their word. Saved and sent data does not change (ADR 0027).

| Before                                                                                                                                                      | After                                                   |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `TurnStart`, `TurnEnd` and their `turn`                                                                                                                     | `StepStart`, `StepEnd`, `step`                          |
| `turn` on `LLMStreamStart` and `LLMStreamEnd`                                                                                                               | `step`                                                  |
| `turns` on `AgentEnd`, `AgentAwaitingInput`, `SubagentRunResult` and `makeSubagentToolResult`                                                               | `steps`                                                 |
| `executionTurn` on decoded events (the sequencer's `DurableAgentEvent` keeps it)                                                                            | `executionStep`                                         |
| `max_turns` (`AgentAbortReason`)                                                                                                                            | `max_steps`                                             |
| `LoopConfig` `maxTurns`; `turn` of `runModelTurn` and `runToolBatch`                                                                                        | `maxSteps`; `step`                                      |
| `runModelTurn`, `collectModelTurn`, `collectModelTurnAttempt`, `ModelTurnConfig`, `ModelTurnResult`, `ModelTurnCollection`, `CollectModelTurnAttemptResult` | the same with `ModelStep`                               |
| `LLMRequest.turnContext`, `retainForTurn`                                                                                                                   | `stepContext`, `retainForStep`                          |
| `attemptModelTurn`, `ModelTurnOutcome`, `CompletedTurn` (harness)                                                                                           | `attemptModelStep`, `ModelStepOutcome`, `CompletedStep` |
| chat and client state `turnStart` and its `turn`, `closedThroughTurn`, `turn` of an execution                                                               | `stepStart`, `closedThroughStep`, `step`                |
| `AgentChatTurnStart`, `AgentChatTurnStartSchema`, `AgentClientTurnStart`, `AgentClientModelTurnStart`, `AgentClientEarlierTurnStart`                        | the same with `StepStart`                               |
| Workflow loop `maxTurns`, `defaultMaxWorkflowTurns`                                                                                                         | `maxSteps`, `defaultMaxWorkflowSteps`                   |
| `turn` of `writeDurableAgentEvent`, `sequenceDurableAgentEvent`, `durableAgentEventId`                                                                      | `step`                                                  |

- Workflow step inputs, step results and run results keep `turn`, `turns`, `maxTurns` and `MaxTurnsExceeded`: the platform saves them as they are.
- Protocol events are plain objects, no longer class instances. Replace `event instanceof AgentEnd` with `Predicate.isTagged(event, 'AgentEnd')`, and `new AgentError(...)` with `AgentError.make(...)`.
- Decode an event once. On an event you already have, `Schema.decodeUnknownEffect(AgentAwaitingInput)(event)` now fails, and decoding a delta drops its `executionStep` without an error.
- `sequenceDurableAgentEvent` takes the encoded event. A decoded one no longer type-checks.
- Encode events before you write them, and read stored JSON through the Schema: `TurnStart`, `turn`, `turns` and `executionTurn` are still the names in JSON.

Breaking API: `Incompatible value: @yolk-sdk/agent/chat: initialAgentChatState`
Breaking API: `Incompatible value: @yolk-sdk/agent/chat: markChatRunStart`
Breaking API: `Incompatible value: @yolk-sdk/agent/chat: reduceAgentChatState`
Breaking API: `Incompatible value: @yolk-sdk/agent/chat: AgentChatEventProjectionStateSchema`
Breaking API: `Incompatible value: @yolk-sdk/agent/chat: AgentChatExecutionsSchema`
Breaking API: `Incompatible value: @yolk-sdk/agent/chat: AgentChatStateSchema`
Breaking API: `Removed export: @yolk-sdk/agent/chat: AgentChatTurnStartSchema`
Breaking API: `Incompatible type: @yolk-sdk/agent/chat: AgentChatEventProjectionState`
Breaking API: `Incompatible type: @yolk-sdk/agent/chat: AgentChatState`
Breaking API: `Removed export: @yolk-sdk/agent/chat: AgentChatTurnStart`
Breaking API: `Incompatible value: @yolk-sdk/agent/chat: AgentExecutionsSchema`
Breaking API: `Incompatible type: @yolk-sdk/agent/chat: AgentExecution`
Breaking API: `Incompatible type: @yolk-sdk/agent/chat: AgentExecutionRun`
Breaking API: `Incompatible value: @yolk-sdk/agent/chat: AgentChatAction`
Breaking API: `Incompatible type: @yolk-sdk/agent/chat: AgentChatAction`
Breaking API: `Incompatible value: @yolk-sdk/agent/chat: applyAgentEventToChatMessages`
Breaking API: `Incompatible value: @yolk-sdk/agent/client: initialAgentClientState`
Breaking API: `Incompatible value: @yolk-sdk/agent/client: markAgentRunStart`
Breaking API: `Incompatible value: @yolk-sdk/agent/client: submitAgentUserMessage`
Breaking API: `Incompatible value: @yolk-sdk/agent/client: AgentExecutionsSchema`
Breaking API: `Incompatible type: @yolk-sdk/agent/client: AgentExecution`
Breaking API: `Incompatible type: @yolk-sdk/agent/client: AgentExecutionRun`
Breaking API: `Incompatible type: @yolk-sdk/agent/client: AgentClientState`
Breaking API: `Removed export: @yolk-sdk/agent/client: AgentClientEarlierTurnStart`
Breaking API: `Removed export: @yolk-sdk/agent/client: AgentClientModelTurnStart`
Breaking API: `Incompatible type: @yolk-sdk/agent/client: AgentClientRunStart`
Breaking API: `Removed export: @yolk-sdk/agent/client: AgentClientTurnStart`
Breaking API: `Incompatible value: @yolk-sdk/agent/client: collectAgentEvents`
Breaking API: `Incompatible value: @yolk-sdk/agent/client: streamInputResponseEventStream`
Breaking API: `Incompatible value: @yolk-sdk/agent/client: streamInteractionResponseEventStream`
Breaking API: `Incompatible value: @yolk-sdk/agent/client: streamQuestionResponseEventStream`
Breaking API: `Incompatible value: @yolk-sdk/agent/client: streamCloudflareAgentEventStream`
Breaking API: `Incompatible value: @yolk-sdk/agent/client: streamAgentEventStreamUntilTerminal`
Breaking API: `Incompatible value: @yolk-sdk/agent/client: streamAgentEventStream`
Breaking API: `Incompatible value: @yolk-sdk/agent/client: streamAgentRunEventStreamUntilTerminal`
Breaking API: `Incompatible value: @yolk-sdk/agent/client: streamAgentRunEventStream`
Breaking API: `Incompatible value: @yolk-sdk/agent/client: streamAgentRunHitlResponseEventStreamUntilTerminal`
Breaking API: `Incompatible value: @yolk-sdk/agent/client: streamAgentRunHitlResponseEventStream`
Breaking API: `Incompatible value: @yolk-sdk/agent/client: streamToolApprovalResponseEventStream`
Breaking API: `Incompatible value: @yolk-sdk/agent/compaction: makeContextOverflowRetryProvider`
Breaking API: `Incompatible type: @yolk-sdk/agent/compaction: ContextOverflowRetryProviderInput`
Breaking API: `Incompatible value: @yolk-sdk/agent/loop: agentLoopErrorToAgentError`
Breaking API: `Removed export: @yolk-sdk/agent/loop: collectModelTurn`
Breaking API: `Removed export: @yolk-sdk/agent/loop: collectModelTurnAttempt`
Breaking API: `Removed export: @yolk-sdk/agent/loop: CollectModelTurnAttemptResult`
Breaking API: `Removed export: @yolk-sdk/agent/loop: ModelTurnCollection`
Breaking API: `Removed export: @yolk-sdk/agent/loop: ModelTurnResult`
Breaking API: `Incompatible value: @yolk-sdk/agent/loop: run`
Breaking API: `Removed export: @yolk-sdk/agent/loop: runModelTurn`
Breaking API: `Incompatible value: @yolk-sdk/agent/loop: runToolBatch`
Breaking API: `Removed export: @yolk-sdk/agent/loop: ModelTurnConfig`
Breaking API: `Incompatible type: @yolk-sdk/agent/loop: ToolBatchConfig`
Breaking API: `Incompatible type: @yolk-sdk/agent/loop: LLMRequest`
Breaking API: `Incompatible value: @yolk-sdk/agent/loop: LoopConfig`
Breaking API: `Incompatible type: @yolk-sdk/agent/loop: LoopConfig`
Breaking API: `Incompatible type: @yolk-sdk/agent/loop: LoopConfigSettings`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: AgentAbortReason`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: AgentAbortReason`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: AgentAwaitingInput`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: AgentAwaitingInput`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: AgentEnd`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: AgentEnd`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: AgentError`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: AgentError`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: AgentEvent`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: AgentEvent`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: AgentRetry`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: AgentRetry`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: AgentStart`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: AgentStart`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: AssistantMessageEvent`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: AssistantMessageEvent`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: CompactionEnd`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: CompactionEnd`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: CompactionStart`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: CompactionStart`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: LLMReasoningDelta`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: LLMReasoningDelta`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: LLMReasoningReplay`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: LLMReasoningReplay`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: LLMStreamEnd`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: LLMStreamEnd`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: LLMStreamStart`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: LLMStreamStart`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: LLMTextDelta`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: LLMTextDelta`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: ProviderToolResult`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: ProviderToolResult`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: QuestionAnswered`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: QuestionAnswered`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: QuestionCancelled`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: QuestionCancelled`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: QuestionRequested`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: QuestionRequested`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: InputCancelled`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: InputCancelled`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: InputRequested`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: InputRequested`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: InputSubmitted`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: InputSubmitted`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: InteractionCancelled`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: InteractionCancelled`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: InteractionRequested`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: InteractionRequested`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: InteractionSubmitted`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: InteractionSubmitted`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: SubagentCompleted`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: SubagentCompleted`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: SubagentStarted`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: SubagentStarted`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: ToolApprovalDenied`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: ToolApprovalDenied`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: ToolApprovalGranted`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: ToolApprovalGranted`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: ToolApprovalRequested`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: ToolApprovalRequested`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: ToolExecutionAccepted`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: ToolExecutionAccepted`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: ToolExecutionCompleted`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: ToolExecutionCompleted`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: ToolExecutionError`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: ToolExecutionError`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: ToolExecutionStarted`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: ToolExecutionStarted`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: ToolInputDelta`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: ToolInputDelta`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: ToolInputEnd`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: ToolInputEnd`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: ToolInputStart`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: ToolInputStart`
Breaking API: `Removed export: @yolk-sdk/agent/protocol: TurnEnd`
Breaking API: `Removed export: @yolk-sdk/agent/protocol: TurnStart`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: UsageUpdate`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: UsageUpdate`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: UserMessageEvent`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: UserMessageEvent`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: NoteMessageEvent`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: NoteMessageEvent`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: TerminalAgentEvent`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: nextAgentStatus`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: AgentWebSocketServerMessage`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: AgentWebSocketServerMessage`
Breaking API: `Incompatible value: @yolk-sdk/agent/tools: subagentResultFromEvents`
Breaking API: `Incompatible type: @yolk-sdk/agent/tools: SubagentRunResult`
Breaking API: `Incompatible type: @yolk-sdk/agent/tools: SubagentToolResultInput`
Breaking API: `Incompatible value: @yolk-sdk/agent/react: useAgentChat`
Breaking API: `Incompatible value: @yolk-sdk/agent/react: initialAgentChatState`
Breaking API: `Incompatible value: @yolk-sdk/agent/react: markChatRunStart`
Breaking API: `Incompatible value: @yolk-sdk/agent/react: reduceAgentChatState`
Breaking API: `Incompatible value: @yolk-sdk/agent/react: AgentChatEventProjectionStateSchema`
Breaking API: `Incompatible value: @yolk-sdk/agent/react: AgentChatExecutionsSchema`
Breaking API: `Incompatible value: @yolk-sdk/agent/react: AgentChatStateSchema`
Breaking API: `Removed export: @yolk-sdk/agent/react: AgentChatTurnStartSchema`
Breaking API: `Incompatible type: @yolk-sdk/agent/react: AgentChatEventProjectionState`
Breaking API: `Incompatible type: @yolk-sdk/agent/react: AgentChatState`
Breaking API: `Removed export: @yolk-sdk/agent/react: AgentChatTurnStart`
Breaking API: `Incompatible value: @yolk-sdk/agent/react: AgentExecutionsSchema`
Breaking API: `Incompatible type: @yolk-sdk/agent/react: AgentExecution`
Breaking API: `Incompatible type: @yolk-sdk/agent/react: AgentExecutionRun`
Breaking API: `Incompatible value: @yolk-sdk/agent/react: AgentChatAction`
Breaking API: `Incompatible type: @yolk-sdk/agent/react: AgentChatAction`
Breaking API: `Incompatible value: @yolk-sdk/agent/react: applyAgentEventToChatMessages`
Breaking API: `Incompatible value: @yolk-sdk/agent/providers/anthropic/conformance: anthropicMessagesMaxTokensCase`
Breaking API: `Removed export: @yolk-sdk/harness/outcome: CompletedTurn`
Breaking API: `Removed export: @yolk-sdk/harness/outcome: ModelTurnOutcome`
Breaking API: `Removed export: @yolk-sdk/harness/outcome: attemptModelTurn`
Breaking API: `Incompatible value: @yolk-sdk/vercel-workflows: durableAgentEventId`
Breaking API: `Removed export: @yolk-sdk/vercel-workflows: defaultMaxWorkflowTurns`
Breaking API: `Incompatible value: @yolk-sdk/vercel-workflows: sequenceDurableAgentEvent`
Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows: DurableAgentEventIdInput`
Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows: SequenceDurableAgentEventInput`
Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows: VercelAgentWorkflowLoopConfig`
Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows: WriteDurableAgentEventInput`
Breaking API: `Removed export: @yolk-sdk/vercel-workflows/workflow: defaultMaxWorkflowTurns`
Breaking API: `Incompatible value: @yolk-sdk/vercel-workflows/workflow: durableAgentEventId`
Breaking API: `Incompatible value: @yolk-sdk/vercel-workflows/workflow: sequenceDurableAgentEvent`
Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows/workflow: VercelAgentWorkflowLoopConfig`
Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows/workflow: DurableAgentEventIdInput`
Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows/workflow: SequenceDurableAgentEventInput`
Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows/workflow: WriteDurableAgentEventInput`
