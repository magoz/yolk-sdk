# @yolk-sdk/vercel-workflows

## 0.1.0-canary.202

### Patch Changes

- Advance in lockstep with `@yolk-sdk/mcp`. No code changes in this package.

## 0.1.0-canary.201

### Patch Changes

- Advance in lockstep with `@yolk-sdk/agent`, `@yolk-sdk/codemode` and `@yolk-sdk/connectors`. No code changes in this package.

## 0.1.0-canary.200

### Patch Changes

- Advance in lockstep with `@yolk-sdk/mcp`, which is now built on Effect's own MCP client and server. No code changes in this package.

## 0.1.0-canary.199

### Patch Changes

- bfd7086: Advance in lockstep with `@yolk-sdk/connectors`, which adds a person's Telegram account. No code changes in this package.

## 0.1.0-canary.198

### Minor Changes

- 59202c5: Saved and sent names are now the names in code (ADR 0028). Canary.197 renamed the code to step, turn and round and kept the old names in JSON; this release changes the JSON too, and nothing reads the old names.

  **Stored data must be converted once, and only a backup takes you back.** Let running turns and Workflow runs end or cancel them, stop every writer, back up, convert each stored value once, record that you did, then deploy server and clients together, with no old version still serving. The migration page has the steps and the table of every name.

  - New `@yolk-sdk/agent/convert-saved-names`, for that migration only: `convertSavedAgentEvent`, `convertSavedAgentMessage`, `convertSavedToolResult`, `convertSavedRuntimeSessionEvent`, `convertSavedChatSessionEvent`, `convertSavedChatState`, `convertSavedChatProjection`, `convertSavedChatMessage`, `convertSavedAgentStatus`, `convertSavedSubagentStatusEntry` and `convertSavedAgentStatusTree`. Each takes the JSON canary.196 or canary.197 saved and returns a `Result` with the JSON of today. It keeps ids, unknown keys, tool parameters and a tool's own output. It takes a `structuredContent` for a subagent's result by the SDK's own checks (the call's `subagent:<call id>` with the `type` or with every field of a finished result, or, for an id of the host's own, Yolk's `<subagent_result>` text), and `isSubagentContent` in its options names what it cannot tell. It refuses what already has the new names, or is neither format, with a `SavedNamesConversionError` (`reason`, `expected`, `path`).
  - Events, messages with notes, chat state, session events and status entries are saved as `StepStart`, `step`, `steps`, `executionStep`, `max_steps`, `turnId`, `TurnStarted`, `roundId`, `RoundDeleted`, `subagentTurnId`, `parentTurnId` and so on.
  - A subagent result's `structuredContent` has `subagent_turn_id`, `parent_turn_id` and `steps` (were `subagent_run_id`, `parent_run_id` and `turns`). In an accepted or observed one, `workflow_run_id` is `host_run_id`, the host's id of whatever runs the child, and `makeSubagentAcceptedToolResult` takes it as `hostRunId` (was `workflowRunId`). A host that makes `subagent_observation` results has to write the new keys, or the loop takes the observation for the child's end.
  - A note's tag names its turn as `in_reply_to_turn` (was `in_reply_to_run`), so a conversation that has one misses its prompt cache once.
  - New round ids of the chat are `round-0`, `error-round`, `draft-user-round` and `draft-assistant-round` (said `turn`); stored ones stay.
  - Error texts say turn and step: `Agent turn aborted: max_steps`, `Agent turn request failed`. The transport's cause `missing_run_id` is `missing_turn_id`.
  - `@yolk-sdk/vercel-workflows`: the loop's state, step inputs, step results and run results have `step` and `steps` (were `turn` and `turns`), and `MaxTurnsExceeded` with `maxTurns` is `MaxStepsExceeded` with `maxSteps`. The sequencer sets `executionStep` (was `executionTurn`). A run that started before the upgrade fails after it: the loop checks the shape of every step result (`step`, `eventSequence`, `done`, the message and call lists, `awaitingInput`) and ends with `ModelStepFailed` or `ToolBatchStepFailed` and an error that says to start the run again. It does not retry such a result.
  - Decoding an event you already decoded works again, and `sequenceDurableAgentEvent` accepts any event object. Its result, and `DurableAgentEvent`, type `eventId`, `executionId`, `executionStep` and `streamId` by what the sequencer does with them, no longer by the event's own fields.

  Breaking API: `Incompatible value: @yolk-sdk/agent/chat: AgentChatEventProjectionStateSchema`
  Breaking API: `Incompatible value: @yolk-sdk/agent/chat: AgentChatExecutionOutputSchema`
  Breaking API: `Incompatible value: @yolk-sdk/agent/chat: AgentChatExecutionsSchema`
  Breaking API: `Incompatible value: @yolk-sdk/agent/chat: AgentChatMessageSchema`
  Breaking API: `Incompatible value: @yolk-sdk/agent/chat: AgentChatNoteSchema`
  Breaking API: `Incompatible value: @yolk-sdk/agent/chat: AgentChatStateSchema`
  Breaking API: `Incompatible value: @yolk-sdk/agent/chat: AgentChatStepStartSchema`
  Breaking API: `Incompatible value: @yolk-sdk/agent/chat: AgentExecutionsSchema`
  Breaking API: `Incompatible value: @yolk-sdk/agent/chat: RoundDeleted`
  Breaking API: `Incompatible value: @yolk-sdk/agent/client: AgentExecutionsSchema`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: AgentAbortReason`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: AgentAwaitingInput`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: AgentEnd`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: AgentError`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: AgentRetry`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: AgentStart`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: AssistantMessageEvent`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: CompactionEnd`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: CompactionStart`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: LLMReasoningDelta`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: LLMReasoningReplay`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: LLMStreamEnd`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: LLMStreamStart`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: LLMTextDelta`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: ProviderToolResult`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: QuestionAnswered`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: QuestionCancelled`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: QuestionRequested`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: InputCancelled`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: InputRequested`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: InputSubmitted`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: InteractionCancelled`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: InteractionRequested`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: InteractionSubmitted`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: SubagentCompleted`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: SubagentStarted`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: ToolApprovalDenied`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: ToolApprovalGranted`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: ToolApprovalRequested`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: ToolExecutionAccepted`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: ToolExecutionCompleted`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: ToolExecutionError`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: ToolExecutionStarted`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: ToolInputDelta`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: ToolInputEnd`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: ToolInputStart`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: StepEnd`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: StepStart`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: UsageUpdate`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: UserMessageEvent`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: NoteMessageEvent`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: NoteFrom`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: NoteFromSubagent`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: NoteReplyTo`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: AgentStatusTree`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: SubagentStatusEntry`
  Breaking API: `Incompatible value: @yolk-sdk/agent/runtime: TurnAwaitingInput`
  Breaking API: `Incompatible value: @yolk-sdk/agent/runtime: TurnCompleted`
  Breaking API: `Incompatible value: @yolk-sdk/agent/runtime: TurnFailed`
  Breaking API: `Incompatible value: @yolk-sdk/agent/runtime: TurnInterrupted`
  Breaking API: `Incompatible value: @yolk-sdk/agent/runtime: TurnStarted`
  Breaking API: `Incompatible value: @yolk-sdk/agent/react: AgentChatEventProjectionStateSchema`
  Breaking API: `Incompatible value: @yolk-sdk/agent/react: AgentChatExecutionOutputSchema`
  Breaking API: `Incompatible value: @yolk-sdk/agent/react: AgentChatExecutionsSchema`
  Breaking API: `Incompatible value: @yolk-sdk/agent/react: AgentChatMessageSchema`
  Breaking API: `Incompatible value: @yolk-sdk/agent/react: AgentChatNoteSchema`
  Breaking API: `Incompatible value: @yolk-sdk/agent/react: AgentChatStateSchema`
  Breaking API: `Incompatible value: @yolk-sdk/agent/react: AgentChatStepStartSchema`
  Breaking API: `Incompatible value: @yolk-sdk/agent/react: AgentExecutionsSchema`
  Breaking API: `Incompatible value: @yolk-sdk/agent/react: RoundDeleted`
  Breaking API: `Incompatible value: @yolk-sdk/vercel-workflows: runVercelAgentWorkflow`
  Breaking API: `Incompatible value: @yolk-sdk/vercel-workflows: VercelAgentWorkflowRunResult`
  Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows: VercelAgentWorkflowRunResult`
  Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows: DurableAgentEvent`
  Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows: SequenceDurableAgentEventInput`
  Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows: SerializableWorkflowState`
  Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows: VercelAgentWorkflowAwaitingInput`
  Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows: VercelAgentWorkflowModelStepResult`
  Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows: VercelAgentWorkflowToolBatchStepInput`
  Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows: WriteDurableAgentEventInput`
  Breaking API: `Incompatible value: @yolk-sdk/vercel-workflows/workflow: runVercelAgentWorkflow`
  Breaking API: `Incompatible value: @yolk-sdk/vercel-workflows/workflow: VercelAgentWorkflowRunResult`
  Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows/workflow: VercelAgentWorkflowRunResult`
  Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows/workflow: SerializableWorkflowState`
  Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows/workflow: VercelAgentWorkflowAwaitingInput`
  Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows/workflow: VercelAgentWorkflowModelStepResult`
  Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows/workflow: VercelAgentWorkflowToolBatchStepInput`
  Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows/workflow: DurableAgentEvent`
  Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows/workflow: SequenceDurableAgentEventInput`
  Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows/workflow: WriteDurableAgentEventInput`
  Breaking API: `Incompatible value: @yolk-sdk/vercel-workflows: sequenceDurableAgentEvent`
  Breaking API: `Incompatible value: @yolk-sdk/vercel-workflows/workflow: sequenceDurableAgentEvent`
  Breaking API: `Incompatible value: @yolk-sdk/agent/tools: makeSubagentAcceptedToolResult`

## 0.1.0-canary.197

### Minor Changes

- 8f7d145: One model call is now a step in the agent loop, its events, the chat and client state, the harness and the Workflow loop; it was a turn. Providers' and voice turns keep their word. Saved and sent data does not change (ADR 0027).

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

- c363d6e: Events and requests are encoded through their Schemas before they are saved or sent, so names in code can change without changing stored data (ADR 0026). What is written stays the same.

  - `@yolk-sdk/vercel-workflows`: `writeDurableAgentEvent` requires `encode`, which turns the event into the JSON object to save. Pass `Schema.encodeEffect(AgentEvent)` for `@yolk-sdk/agent` events, or `Effect.succeed` for events that already are JSON objects. The returned `event` is the encoded one, and `encode`'s error joins the error type. If you save the result of `sequenceDurableAgentEvent` yourself, encode the event before passing it.
    Breaking API: `Incompatible value: @yolk-sdk/vercel-workflows: writeDurableAgentEvent`
    Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows: WriteDurableAgentEventInput`
    Breaking API: `Incompatible value: @yolk-sdk/vercel-workflows/workflow: writeDurableAgentEvent`
    Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows/workflow: WriteDurableAgentEventInput`

  - `@yolk-sdk/agent/client`: the messages and HITL responses of a request are validated before they are sent. An invalid one fails with `AgentTransportError`; before, it was sent unchecked. Plain objects, such as a structured clone, still work.
  - If you write events to a stream or storage yourself, encode them inside an Effect: `const line = yield* Schema.encodeEffect(Schema.fromJsonString(AgentEvent))(event)` instead of `JSON.stringify(event)`. This release renames events in code only, so a raw write would save the new names.

- c1c5d56: Optional inputs that accept `undefined` now say so in their type (`field?: T | undefined`), and so do the few outputs that can hold it. The packages compile with `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess`, as most hosts do, so a type that breaks under them fails here first.

  - A host that compiles with `exactOptionalPropertyTypes` can pass `undefined` for these fields. Where it copies such a field into its own type, that type needs `| undefined` too, or the field left out.
  - `@yolk-sdk/codemode`: `CodeModeCatalogSummary` rejects a namespace with `description: undefined`. Leave `description` out when there is none.
  - `@yolk-sdk/sandbox`: options that are not set are left out of the Vercel SDK's `Sandbox.create` call. They were passed as `undefined`.
  - `@yolk-sdk/agent`: an OpenCode Go protocol the types do not allow is no longer answered with an `LLMError`; the compiler refuses it.
  - `@yolk-sdk/conformance`, `@yolk-sdk/emulators`: internal changes only.

  Breaking API: `Incompatible type: @yolk-sdk/agent/chat: AgentExecution`
  Breaking API: `Incompatible type: @yolk-sdk/agent/client: AgentExecution`
  Breaking API: `Incompatible type: @yolk-sdk/agent/tools: MakeInputToolOptions`
  Breaking API: `Incompatible type: @yolk-sdk/agent/tools: MakeInteractionToolOptions`
  Breaking API: `Incompatible type: @yolk-sdk/agent/tools: MakeToolResultToolOptions`
  Breaking API: `Incompatible type: @yolk-sdk/agent/tools: ToolRegistration`
  Breaking API: `Incompatible type: @yolk-sdk/agent/tools: SubagentToolOptions`
  Breaking API: `Incompatible type: @yolk-sdk/agent/react: AgentExecution`
  Breaking API: `Incompatible type: @yolk-sdk/agent/voice: VoiceSessionOptions`
  Breaking API: `Incompatible value: @yolk-sdk/codemode: CodeModeCatalogSummary`
  Breaking API: `Incompatible type: @yolk-sdk/connectors: ConnectorAction`
  Breaking API: `Incompatible type: @yolk-sdk/connectors: Connector`
  Breaking API: `Incompatible type: @yolk-sdk/files: FileToolModuleOptions`
  Breaking API: `Incompatible type: @yolk-sdk/knowledge/agent: KnowledgeLookupHandlers`
  Breaking API: `Incompatible type: @yolk-sdk/sandbox/agent: SandboxToolModuleOptions`
  Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows: SequenceDurableAgentEventInput`
  Breaking API: `Incompatible type: @yolk-sdk/vercel-workflows/workflow: SequenceDurableAgentEventInput`

- 5cdb7d4: The agent's whole response is now a turn in code; it was a run. A person's message with the turns that answer it is a round; the chat called it a turn. Saved and sent data does not change (ADR 0027).

  Rename the steps of this release first, then the rounds, then the turns: `turnId` and `AgentClientTurnStart` come back with another meaning.

  Rounds:

  | Before                                                            | After                                                                |
  | ----------------------------------------------------------------- | -------------------------------------------------------------------- |
  | `turnId` of a chat message                                        | `roundId`                                                            |
  | `deleteChatTurn`, `DeleteChatTurnResult`                          | `deleteChatRound`, `DeleteChatRoundResult`                           |
  | `deleteTurn` of `useAgentChat`, `AgentChatDeleteTurnResult`       | `deleteRound`, `AgentChatDeleteRoundResult`                          |
  | `AgentChatAction.DeleteTurn`, `TurnDeleted`, `turnStartMessageId` | `AgentChatAction.DeleteRound`, `RoundDeleted`, `roundStartMessageId` |

  Turns:

  | Before                                                                                                                                                | After                                                                                          |
  | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
  | `RunStarted`, `RunCompleted`, `RunAwaitingInput`, `RunFailed`, `RunInterrupted` and their `runId`                                                     | `TurnStarted`, `TurnCompleted`, `TurnAwaitingInput`, `TurnFailed`, `TurnInterrupted`, `turnId` |
  | `runId` of `RuntimeRequest`; `latestIncompleteRuntimeRun`, `IncompleteRuntimeRun`                                                                     | `turnId`; `latestIncompleteRuntimeTurn`, `IncompleteRuntimeTurn`                               |
  | `RunConfig`, `RunInstruction`, `AgentLoopRunId`                                                                                                       | `TurnConfig`, `TurnInstruction`, `AgentLoopTurnId`                                             |
  | `streamAgentRun…`, `cancelAgentRun`, `agentRun…FromHeaders`, `agentRunEndpointWithStartIndex` and every other client function or type with `AgentRun` | the same with `AgentTurn`                                                                      |
  | `runEndpoint`, `onRunId`                                                                                                                              | `turnEndpoint`, `onTurnId`                                                                     |
  | `markChatRunStart`, `markAgentRunStart`, `AgentClientRunStart`                                                                                        | `markChatTurnStart`, `markAgentTurnStart`, `AgentClientTurnStart`                              |
  | `run` and `hasRunOutput` of the chat's `turnStart`, `run` of the client's                                                                             | `turn` and `hasTurnOutput` of `stepStart`, `turn`                                              |
  | `AgentExecutionRun`                                                                                                                                   | `AgentExecutionTurn`                                                                           |
  | `subagentRunId`, `parentRunId`, `makeSubagentRunId`, `subagentToolRunId`                                                                              | `subagentTurnId`, `parentTurnId`, `makeSubagentTurnId`, `subagentToolTurnId`                   |
  | `SubagentRunResult`, `SubagentRunError`, `SubagentRunStatus`                                                                                          | `SubagentTurnResult`, `SubagentTurnError`, `SubagentTurnStatus`                                |
  | `runActive` of `reconcileAgentStatus`                                                                                                                 | `turnActive`                                                                                   |
  - `AgentToolRun` and `toolRuns`, the harness's `runId` and Workflow's run keep their names. So do the error texts that are saved, such as `Agent run aborted: max_turns`, and the names inside `structuredContent`. The `TypeError` of `sequenceDurableAgentEvent` for an invalid number now says `step`.
  - Events, messages with notes, chat messages, chat state and projections, chat session events, runtime session events and `SubagentStatusEntry` have other names in code than in JSON. Encode them through their Schema before you save or send them, and decode what you read.
  - `@yolk-sdk/codemode`: `codeModeCatalogInstruction` returns a `TurnInstruction` (was `RunInstruction`).
  - The five `Turn…` session events and `RoundDeleted` are plain objects, no longer class instances: use `TurnStarted.make(...)` and compare `_tag`. `InputAppended` and `HitlResponseAppended` stay classes.
  - The compiler misses an old name in a string, and in `{ ...input, parentRunId }` inside a conditional: search for the old names too.

  Breaking API: `Incompatible value: @yolk-sdk/agent/chat: initialAgentChatState`
  Breaking API: `Removed export: @yolk-sdk/agent/chat: markChatRunStart`
  Breaking API: `Incompatible value: @yolk-sdk/agent/chat: reduceAgentChatState`
  Breaking API: `Incompatible value: @yolk-sdk/agent/chat: AgentChatEventProjectionStateSchema`
  Breaking API: `Incompatible value: @yolk-sdk/agent/chat: AgentChatExecutionOutput`
  Breaking API: `Incompatible type: @yolk-sdk/agent/chat: AgentChatExecutionOutput`
  Breaking API: `Incompatible value: @yolk-sdk/agent/chat: AgentChatExecutionOutputSchema`
  Breaking API: `Incompatible value: @yolk-sdk/agent/chat: AgentChatExecutionsSchema`
  Breaking API: `Incompatible value: @yolk-sdk/agent/chat: AgentChatMessageSchema`
  Breaking API: `Incompatible value: @yolk-sdk/agent/chat: AgentChatNoteSchema`
  Breaking API: `Incompatible value: @yolk-sdk/agent/chat: AgentChatStateSchema`
  Breaking API: `Incompatible value: @yolk-sdk/agent/chat: AgentChatStepStartSchema`
  Breaking API: `Incompatible type: @yolk-sdk/agent/chat: AgentChatEventProjectionState`
  Breaking API: `Incompatible type: @yolk-sdk/agent/chat: AgentChatMessage`
  Breaking API: `Incompatible type: @yolk-sdk/agent/chat: AgentChatNote`
  Breaking API: `Incompatible type: @yolk-sdk/agent/chat: AgentChatState`
  Breaking API: `Incompatible type: @yolk-sdk/agent/chat: AgentChatStepStart`
  Breaking API: `Removed export: @yolk-sdk/agent/chat: AgentExecutionRun`
  Breaking API: `Incompatible type: @yolk-sdk/agent/chat: AgentExecutions`
  Breaking API: `Incompatible value: @yolk-sdk/agent/chat: AgentChatAction`
  Breaking API: `Incompatible type: @yolk-sdk/agent/chat: AgentChatAction`
  Breaking API: `Removed export: @yolk-sdk/agent/chat: AgentChatDeleteTurnResult`
  Breaking API: `Incompatible value: @yolk-sdk/agent/chat: AgentChatSessionEvent`
  Breaking API: `Incompatible type: @yolk-sdk/agent/chat: AgentChatSessionEvent`
  Breaking API: `Removed export: @yolk-sdk/agent/chat: TurnDeleted`
  Breaking API: `Incompatible value: @yolk-sdk/agent/chat: appendProtocolMessage`
  Breaking API: `Incompatible value: @yolk-sdk/agent/chat: applyAgentEventToChatMessages`
  Breaking API: `Incompatible value: @yolk-sdk/agent/chat: buildAgentChatMessages`
  Breaking API: `Removed export: @yolk-sdk/agent/chat: deleteChatTurn`
  Breaking API: `Removed export: @yolk-sdk/agent/chat: DeleteChatTurnResult`
  Breaking API: `Incompatible value: @yolk-sdk/agent/chat: markChatError`
  Breaking API: `Removed export: @yolk-sdk/agent/client: markAgentRunStart`
  Breaking API: `Incompatible value: @yolk-sdk/agent/client: submitAgentUserMessage`
  Breaking API: `Removed export: @yolk-sdk/agent/client: AgentExecutionRun`
  Breaking API: `Incompatible type: @yolk-sdk/agent/client: AgentExecutions`
  Breaking API: `Incompatible type: @yolk-sdk/agent/client: AgentClientModelStepStart`
  Breaking API: `Removed export: @yolk-sdk/agent/client: AgentClientRunStart`
  Breaking API: `Incompatible type: @yolk-sdk/agent/client: AgentClientStepStart`
  Breaking API: `Removed export: @yolk-sdk/agent/client: agentRunEndpointWithStartIndex`
  Breaking API: `Removed export: @yolk-sdk/agent/client: agentRunIdFromHeaders`
  Breaking API: `Removed export: @yolk-sdk/agent/client: agentRunStreamStartIndexFromHeaders`
  Breaking API: `Removed export: @yolk-sdk/agent/client: agentRunStreamTailIndexFromHeaders`
  Breaking API: `Removed export: @yolk-sdk/agent/client: cancelAgentRun`
  Breaking API: `Incompatible value: @yolk-sdk/agent/client: streamAgentEventStreamUntilTerminal`
  Breaking API: `Removed export: @yolk-sdk/agent/client: streamAgentRunEventStreamUntilTerminal`
  Breaking API: `Removed export: @yolk-sdk/agent/client: streamAgentRunEventStream`
  Breaking API: `Removed export: @yolk-sdk/agent/client: streamAgentRunHitlResponseEventStreamUntilTerminal`
  Breaking API: `Removed export: @yolk-sdk/agent/client: streamAgentRunHitlResponseEventStream`
  Breaking API: `Removed export: @yolk-sdk/agent/client: AgentRunContinuationOptions`
  Breaking API: `Removed export: @yolk-sdk/agent/client: AgentRunIdleReconnectOptions`
  Breaking API: `Removed export: @yolk-sdk/agent/client: CancelAgentRunRequest`
  Breaking API: `Incompatible type: @yolk-sdk/agent/client: StreamAgentEventsUntilTerminalRequest`
  Breaking API: `Removed export: @yolk-sdk/agent/client: StreamAgentRunEventsRequest`
  Breaking API: `Removed export: @yolk-sdk/agent/client: StreamAgentRunEventsUntilTerminalRequest`
  Breaking API: `Removed export: @yolk-sdk/agent/client: StreamAgentRunHitlResponseEventsRequest`
  Breaking API: `Removed export: @yolk-sdk/agent/client: StreamAgentRunHitlResponseEventsUntilTerminalRequest`
  Breaking API: `Incompatible value: @yolk-sdk/agent/loop: instructionMessages`
  Breaking API: `Removed export: @yolk-sdk/agent/loop: RunInstruction`
  Breaking API: `Incompatible value: @yolk-sdk/agent/loop: run`
  Breaking API: `Removed export: @yolk-sdk/agent/loop: AgentLoopRunId`
  Breaking API: `Incompatible type: @yolk-sdk/agent/loop: ModelStepConfig`
  Breaking API: `Removed export: @yolk-sdk/agent/loop: RunConfig`
  Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: SubagentCompleted`
  Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: SubagentStarted`
  Breaking API: `Removed export: @yolk-sdk/agent/protocol: makeSubagentRunId`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: NoteFrom`
  Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: NoteFrom`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: NoteFromSubagent`
  Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: NoteFromSubagent`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: NoteReplyTo`
  Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: NoteReplyTo`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: AgentStatusTree`
  Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: AgentStatusTree`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: SubagentStatusEntry`
  Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: SubagentStatusEntry`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: initialAgentStatusTree`
  Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: reconcileAgentStatus`
  Breaking API: `Incompatible value: @yolk-sdk/agent/runtime: RuntimeRequest`
  Breaking API: `Incompatible type: @yolk-sdk/agent/runtime: RuntimeRequest`
  Breaking API: `Incompatible type: @yolk-sdk/agent/runtime: AppendInputRuntimeRequest`
  Breaking API: `Incompatible type: @yolk-sdk/agent/runtime: AppendHitlResponseRuntimeRequest`
  Breaking API: `Removed export: @yolk-sdk/agent/runtime: latestIncompleteRuntimeRun`
  Breaking API: `Incompatible value: @yolk-sdk/agent/runtime: replayRuntimeSessionEvents`
  Breaking API: `Removed export: @yolk-sdk/agent/runtime: RunAwaitingInput`
  Breaking API: `Removed export: @yolk-sdk/agent/runtime: RunCompleted`
  Breaking API: `Removed export: @yolk-sdk/agent/runtime: RunFailed`
  Breaking API: `Removed export: @yolk-sdk/agent/runtime: RunInterrupted`
  Breaking API: `Removed export: @yolk-sdk/agent/runtime: RunStarted`
  Breaking API: `Incompatible value: @yolk-sdk/agent/runtime: RuntimeSessionEvent`
  Breaking API: `Incompatible type: @yolk-sdk/agent/runtime: RuntimeSessionEvent`
  Breaking API: `Removed export: @yolk-sdk/agent/runtime: IncompleteRuntimeRun`
  Breaking API: `Incompatible value: @yolk-sdk/agent/tools: subagentResultFromEvents`
  Breaking API: `Removed export: @yolk-sdk/agent/tools: subagentToolRunId`
  Breaking API: `Removed export: @yolk-sdk/agent/tools: SubagentRunError`
  Breaking API: `Removed export: @yolk-sdk/agent/tools: SubagentRunResult`
  Breaking API: `Removed export: @yolk-sdk/agent/tools: SubagentRunStatus`
  Breaking API: `Incompatible type: @yolk-sdk/agent/tools: SubagentToolResultInput`
  Breaking API: `Incompatible value: @yolk-sdk/agent/react: useAgentChat`
  Breaking API: `Incompatible value: @yolk-sdk/agent/react: initialAgentChatState`
  Breaking API: `Removed export: @yolk-sdk/agent/react: markChatRunStart`
  Breaking API: `Incompatible value: @yolk-sdk/agent/react: reduceAgentChatState`
  Breaking API: `Incompatible value: @yolk-sdk/agent/react: AgentChatEventProjectionStateSchema`
  Breaking API: `Incompatible value: @yolk-sdk/agent/react: AgentChatExecutionOutput`
  Breaking API: `Incompatible type: @yolk-sdk/agent/react: AgentChatExecutionOutput`
  Breaking API: `Incompatible value: @yolk-sdk/agent/react: AgentChatExecutionOutputSchema`
  Breaking API: `Incompatible value: @yolk-sdk/agent/react: AgentChatExecutionsSchema`
  Breaking API: `Incompatible value: @yolk-sdk/agent/react: AgentChatMessageSchema`
  Breaking API: `Incompatible value: @yolk-sdk/agent/react: AgentChatNoteSchema`
  Breaking API: `Incompatible value: @yolk-sdk/agent/react: AgentChatStateSchema`
  Breaking API: `Incompatible value: @yolk-sdk/agent/react: AgentChatStepStartSchema`
  Breaking API: `Incompatible type: @yolk-sdk/agent/react: AgentChatEventProjectionState`
  Breaking API: `Incompatible type: @yolk-sdk/agent/react: AgentChatMessage`
  Breaking API: `Incompatible type: @yolk-sdk/agent/react: AgentChatNote`
  Breaking API: `Incompatible type: @yolk-sdk/agent/react: AgentChatState`
  Breaking API: `Incompatible type: @yolk-sdk/agent/react: AgentChatStepStart`
  Breaking API: `Removed export: @yolk-sdk/agent/react: AgentExecutionRun`
  Breaking API: `Incompatible type: @yolk-sdk/agent/react: AgentExecutions`
  Breaking API: `Incompatible value: @yolk-sdk/agent/react: AgentChatAction`
  Breaking API: `Incompatible type: @yolk-sdk/agent/react: AgentChatAction`
  Breaking API: `Removed export: @yolk-sdk/agent/react: AgentChatDeleteTurnResult`
  Breaking API: `Incompatible value: @yolk-sdk/agent/react: AgentChatSessionEvent`
  Breaking API: `Incompatible type: @yolk-sdk/agent/react: AgentChatSessionEvent`
  Breaking API: `Removed export: @yolk-sdk/agent/react: TurnDeleted`
  Breaking API: `Incompatible value: @yolk-sdk/agent/react: appendProtocolMessage`
  Breaking API: `Incompatible value: @yolk-sdk/agent/react: applyAgentEventToChatMessages`
  Breaking API: `Incompatible value: @yolk-sdk/agent/react: buildAgentChatMessages`
  Breaking API: `Removed export: @yolk-sdk/agent/react: deleteChatTurn`
  Breaking API: `Removed export: @yolk-sdk/agent/react: DeleteChatTurnResult`
  Breaking API: `Incompatible value: @yolk-sdk/agent/react: markChatError`

### Patch Changes

- c1c5d56: Two published types named things that did not exist, which `skipLibCheck` hides: the value was `any` in every host.

  - `@yolk-sdk/agent/react`: `state.sessionEvents` of `useAgentChat` is typed again. Code that relied on `any` there may show type errors. `UseAgentChatResult` names what the hook returns.
  - `@yolk-sdk/vercel-workflows`: the Cloudflare stores no longer ask Cloudflare's module for a type it does not have.

## 0.1.0-canary.196

### Patch Changes

- cd67f2f: Advance in lockstep with Fastmail scheduled sends. No code changes in these packages.

## 0.1.0-canary.195

### Patch Changes

- 09de63b: Test against Effect 4.2.2, a patch release of Effect 4.2. The peer range stays `~4.2.0`, so hosts can
  move `effect` and the coordinated `@effect/*` packages to 4.2.2 on their own. Yolk APIs are unchanged.

## 0.1.0-canary.194

### Patch Changes

- 6f37c0c: Advance in lockstep with the media size wording and the stricter Fastmail folder check. No code
  changes in these packages.

## 0.1.0-canary.193

### Patch Changes

- 7102326: Advance in lockstep with the agent compaction budgets and the reviewed Fastmail sending. No direct
  changes.

## 0.1.0-canary.192

### Patch Changes

- 9b7835b: Advance in lockstep with the agent chat replay and provider stop reason updates, the code mode
  stack formatting fix and the optional Vercel Sandbox peer. No direct changes.

## 0.1.0-canary.191

### Patch Changes

- 1d59be9: Advance in lockstep with the Fastmail connector fixes. No direct changes.

## 0.1.0-canary.190

### Patch Changes

- 016ae81: Advance in lockstep with the Fastmail connector and emulator. No direct changes.

## 0.1.0-canary.189

### Patch Changes

- 48d5f98: Advance in lockstep with microphone input turns in `@yolk-sdk/agent`. No direct changes.

## 0.1.0-canary.188

### Patch Changes

- 01e42da: Advance in lockstep with the Gmail multipart fix in `@yolk-sdk/connectors`. No direct changes.

## 0.1.0-canary.187

### Patch Changes

- a823dcf: Advance in lockstep with the stateless HTTP discovery fix in `@yolk-sdk/mcp`. No direct changes.

## 0.1.0-canary.186

### Patch Changes

- 172a49c: Advance in lockstep with the Anthropic response diagnostics in `@yolk-sdk/agent`.

## 0.1.0-canary.185

### Patch Changes

- a33be84: Advance in lockstep with the DeepSeek tool argument fix in `@yolk-sdk/agent`. No direct changes.

## 0.1.0-canary.184

## 0.1.0-canary.183

## 0.1.0-canary.182

## 0.1.0-canary.181

## 0.1.0-canary.180

## 0.1.0-canary.179

## 0.1.0-canary.178

### Minor Changes

- 81966e5: Breaking (0.x minor): Effect 4.2.0, and `effect` is now a peer dependency. Every package moves from an exact `effect@4.1.7` dependency to the peer range `~4.2.0` (tested on 4.2.0): the host installs `effect` and every package shares that copy. Effect patch releases satisfy the range; a new Effect minor needs a new Yolk release, because Yolk calls Effect's unstable `http`, `process`, and `socket` modules. Hosts that pin `effect@4.1.7` must move to 4.2: npm fails the install with ERESOLVE, and pnpm warns about the unmet peer. `@yolk-sdk/mcp` takes `@effect/platform-node` as an optional peer (`~4.2.0`): hosts that import `@yolk-sdk/mcp/client/node` install it at the same version as `effect`. `@effect/platform-node` 4.2.0 needs `ws` ^8.23.1; dedupe `ws` if a Workflow build reports duplicate step ids. Adopt Effect 4.2's own breaking changes where host code uses the affected APIs (`ChildProcessSpawner.makeHandle` needs `exitStatus`, `Cookies.cookies` is an array, `HttpClient.withRateLimiter` error type, `FileSystem.glob`, `Yaml.parse`, `RpcServer.layerProtocolStdio()`, `Pool.Stats.acquiring`, `Toolkit.HandlerContext.modelOutput`, `SystemErrorTag` `DirectoryNotEmpty`), and move `@effect/opentelemetry` hosts to the OpenTelemetry SDK v3. Yolk APIs are unchanged; see the canary.178 migration notes.

## 0.1.0-canary.177

### Patch Changes

- Advance in lockstep with `@yolk-sdk/agent` (precomputed tool JSON Schemas: `makeToolWithJsonSchemas`, `precomputeToolJsonSchemas`, `makeTool`'s `precomputedJsonSchemas`). These packages have no direct changes in this release.

## 0.1.0-canary.176

### Patch Changes

- Advance in lockstep with `@yolk-sdk/agent`, `@yolk-sdk/codemode` and `@yolk-sdk/files` (streamed tool arguments: a code mode script's long `file_save` content reaches the host as a stream, ADR 0022). These packages have no direct changes in this release.

## 0.1.0-canary.175

### Patch Changes

- Advance in lockstep with `@yolk-sdk/connectors` (Dropbox and OneDrive upload sessions past the single upload; `email.get_message` says attachment sizes may be estimates) and `@yolk-sdk/mcp` (`McpResultFileSink.minStreamedTextChars`, a streamed text's own threshold). These packages have no direct changes in this release.

## 0.1.0-canary.174

### Patch Changes

- Advance in lockstep with `@yolk-sdk/connectors` (outgoing email streams: streamed MIME, Gmail send and draft twins, Outlook attachment ranges from a stream). These packages have no direct changes in this release.

## 0.1.0-canary.173

### Patch Changes

- Advance in lockstep with `@yolk-sdk/agent`, `@yolk-sdk/files` and `@yolk-sdk/connectors` (outgoing bytes stream: `FileStoreApi.stream`, `putStream`, `ObjectStorageApi.getStream`, `requestStream`, streamed Dropbox/OneDrive upload bodies) and `@yolk-sdk/mcp` (large remote result files and texts streamed into a host sink). These packages have no direct changes in this release.

## 0.1.0-canary.172

### Patch Changes

- Advance in lockstep with `@yolk-sdk/agent` (`FileStored` `view`: a stored file shown to the model by a `Ref` to its `fileId`, without its bytes). These packages have no direct changes in this release.

## 0.1.0-canary.171

### Patch Changes

- Advance in lockstep with `@yolk-sdk/connectors` (streams IMAP/POP3 attachments) and `@yolk-sdk/extractors` (`loadMammoth` for in-thread DOCX). These packages have no direct changes in this release.

## 0.1.0-canary.170

### Patch Changes

- Advance in lockstep with `@yolk-sdk/connectors`, which now streams Gmail and Outlook attachments and Notion, Telegram and Fortnox files so a host never holds one whole. These packages have no direct changes in this release.

## 0.1.0-canary.169

### Patch Changes

- 375b679: `@yolk-sdk/vercel-workflows/cloudflare`: a run object's alarm now keeps the earliest wake-up asked of it (#469). `WorkflowRun` armed its alarm by reading it, awaiting, then setting it, so two wake-ups asked in one turn both read no alarm and the one set last won. For example, a step running beside `sleep('1h')` lost its 30 s step guard to the hour's sleep, and a run whose object was evicted during that step replayed after the hour instead of within 30 s (late, never lost). The alarm handler had the same race: it re-armed the step guard and the earliest pending sleep in one turn, so the sleep could replace the guard. `armAlarm` calls now run one at a time, each reading the alarm the one before set, from `wakeAt` and from the alarm handler alike. The alarm handler now also awaits its re-arms: a re-arm that fails fails the handler, so Cloudflare retries the alarm instead of the run going on without a guard.

## 0.1.0-canary.168

### Patch Changes

- 3db34d8: Advance in lockstep with `@yolk-sdk/agent`: a typed tool can now return a file it already stored without its bytes (`FileStored`, checked with the file store's `head`). These packages have no direct changes in this release.

## 0.1.0-canary.167

### Patch Changes

- b26568e: Upgrade the coordinated Effect runtime and platform dependencies to Effect 4.1.7 (patch releases of Effect 4.1). Every package now depends on exactly `effect@4.1.7` (was 4.1.5), so hosts must move `effect` and the coordinated `@effect/*` runtime packages to 4.1.7 together with Yolk to keep one Effect copy. `@effect/platform-node` 4.1.7 needs `ws` ^8.23.0; dedupe `ws` if a Workflow build reports duplicate step ids. Yolk APIs are unchanged.

## 0.1.0-canary.166

### Patch Changes

- 17616b8: Advance in lockstep with `@yolk-sdk/agent` and `@yolk-sdk/extractors`: `markChatRunStart` takes the chat Schemas' states under `exactOptionalPropertyTypes`, and `.docx` extraction works where mammoth's browser build is resolved, such as Cloudflare Workers under Vite. These packages have no direct changes in this release.

## 0.1.0-canary.165

### Patch Changes

- 76a643f: Advance in lockstep with `@yolk-sdk/agent`: its new `@yolk-sdk/agent/chat` subpath is the chat projection without React, an event's cost no longer grows with the chat's history, the projection's state has Effect Schemas, and `seenEventIds` is an Effect `HashSet`. These packages have no direct changes in this release.

## 0.1.0-canary.164

### Minor Changes

- e7ed5a5: Cloudflare runtime: prepare a run's object before its start. Every run gets a new `WorkflowRun` Durable Object, so a start pays for creating the object and evaluating the workflow's module in its fresh isolate; a host that knows a run is coming (someone is typing) can now do that ahead of time.

  New Cloudflare-only exports (not in Vercel's `workflow/api`, so import them from `@yolk-sdk/vercel-workflows/cloudflare/api`):

  - `createRunId()` makes a run id (`wrun_` and 32 hex digits, the shape `start` uses); `isRunId(value)` checks one.
  - `prepareRun(workflow, runId)` loads the workflow's module, and the modules registered with the new `registerRunPreloads({ name: () => import(...) })` (from `@yolk-sdk/vercel-workflows/cloudflare`), in the object that will run under `runId` (register them at the Worker entry's module scope, as plain `import()`s: every `prepareRun` calls them again). It stores nothing, so a prepared object that never starts costs only its preparation and is evicted; calling it again keeps a warm object resident.
  - `startWithRunId(workflow, args, { runId })` starts the run under a chosen id only when no run lives under it, answering `{ status: 'created', run }`. Otherwise it changes nothing and answers `alreadyStarted` (with `run`) when that run has the same workflow and arguments, most likely the caller's own earlier call whose answer was lost, or `taken` (no handle) for another run, so two callers never share one run. Ids that are not run ids (`isRunId`) are refused.

  `WorkflowRunStub` gains `startNew` (`StartNewOutcome`: `created`, `alreadyStarted` or `taken`) and `prepare`, so custom namespaces or stubs typed against it must add them. `start` is unchanged.

## 0.1.0-canary.163

### Minor Changes

- 048503f: Cloudflare runtime: cancelling a run now ends its running steps and lets the run's execution settle.

  - `getStepSignal()` (new, from `@yolk-sdk/vercel-workflows/cloudflare/workflow`; not part of Vercel's `workflow`, so import it from this subpath) returns the running step's `AbortSignal`. `run.cancel()` aborts it with a `WorkflowRunCancelledError` as the reason. Pass it to a step's fetch or model call so a cancelled run's step stops instead of running to its end for an outcome that is dropped.
  - A step waiting to retry stops at once when its run is cancelled, instead of after its backoff.
  - A run cancelled while its workflow module was still loading stays `cancelled`; before, its status was overwritten with `running` (or `failed` for a missing module) and a later alarm or `settled()` could run it again.
  - A cancelled run's body still stops where it waits, but its execution now ends once its steps in flight are done, instead of never settling. `WorkflowExecution.kick()` returns a promise that settles when the execution ends (it never rejects).

### Patch Changes

- d8cc970: Docs: an `executionId` must be unique per execution of the step body, not per attempt. Workflow 5.8's speculative execution starts the body of a step with `maxRetries > 0` before its start is recorded; when that start is refused it discards the outcome and runs the body again under the same `getStepMetadata()` `stepId` and `attempt`, possibly beside the first. The documented example `${stepId}:${attempt}` then repeats, both executions write the same event ids, and `@yolk-sdk/agent` clients splice the two answers without seeing the turn as re-executed. Generate the id once at the start of the step body instead, for example `${stepId}:${attempt}:${crypto.randomUUID()}` (step bodies are not replayed).

  `TestWorkflowWorld` takes an opt-in `discardStepExecution: (step: TestWorkflowStepMetadata) => boolean` option (`new TestWorkflowWorld({ discardStepExecution })`). Before each attempt of a step with `maxRetries > 0` (never `maxRetries: 0`), a `true` answer runs the body once, discards its outcome (never stored, retried or counted in `stepAttempts`; its stream writes stay) and runs it again with the same `stepId` and `attempt`; later attempts keep their numbers. The discarded execution settles before the kept one starts. `inspect(runId).discardedStepExecutions` lists each with its `outcome`, an Effect `Result` (new types `TestWorkflowWorldOptions`, `TestWorkflowDiscardedStepExecution`).

## 0.1.0-canary.162

### Patch Changes

- aab270f: Advance in lockstep with `@yolk-sdk/codemode`, which upgrades its script engine to `@earendil-works/pi-codemode` 1.6.0 (frozen built-ins, output limits, constraint tags in tool declarations). These packages have no direct changes in this release.

## 0.1.0-canary.161

### Patch Changes

- 34b7f96: Advance in lockstep with `@yolk-sdk/codemode`: `readOnlyNestedCallGate` can admit model-invoking reads such as `classify` through `admitModelCall`. These packages have no direct changes in this release.

## 0.1.0-canary.160

### Patch Changes

- d55175d: Advance in lockstep with `@yolk-sdk/agent` and `@yolk-sdk/codemode`: hosts can run code mode scripts outside a model turn (`runCodeModeScript` over `ResolvedToolSet.nestedExecutor`), gate them to reads (`readOnlyNestedCallGate`), mark tools that call a model (`invokesModel`), and render annotated host messages from chat items. These packages have no direct changes in this release.

## 0.1.0-canary.159

### Minor Changes

- 0e5d1ac: A client that rebuilds from a snapshot and resumes a run mid-turn, past that turn's `LLMStreamStart`, now starts the turn from its first model event instead of matching that turn's model events against any turn. Events gain an optional `executionTurn` identity field: the turn of the execution (`executionId`) that produced them, its `LLMStreamStart.turn`.

  `sequenceDurableAgentEvent` (and `writeDurableAgentEvent`) sets `executionTurn` from its `turn` on every event that carries an `executionId`, and removes it from events without one, as it does `executionId`. A step's `turn` must therefore be the turn its model call streams (`runModelTurn`'s `turn`): a lower one makes clients drop the execution's events as stale. With an `executionId`, a `turn` that is not a non-negative safe integer now throws a `TypeError`, like a blank `executionId`; untagged events are unchanged.

  `reduceAgentEvents`, `applyAgentEventToChatProjection` / `stepAgentChatProjection` and the `useAgentChat` reducer apply the `LLMStreamStart` an event's execution missed (no `eventId`) before the first event of an unseen `executionId` that carries `executionTurn`; only events a model call streams after its start qualify (never `LLMStreamStart`, `TurnStart` or host events). The missed start keeps a rebuilt draft streaming and moves the status as the real start would: `stepAgentChatProjection` returns it as `missedStart`, which hosts folding status beside the projection fold before `statusEvent` (the `useAgentChat` reducer does). The existing start rules then hold: a start in an ended run, or for a turn its run closed or moved past, drops the execution's events; a newer execution of the same turn supersedes the live one (after a rebuild, the execution seen first counts as the older one); otherwise the turn starts after the current messages and runs, so a call id the provider reuses in that turn no longer lands on an earlier turn's call. Hosts rebuilding from a snapshot keep calling `markChatRunStart` / `markAgentRunStart`; model events without `executionTurn` (older streams, hosts that sequence without `executionId`) behave as before.

## 0.1.0-canary.158

### Patch Changes

- d4141e3: Advance in lockstep with `@yolk-sdk/connectors`, which adds Fortnox bookkeeping actions (financial years, accounts, voucher series, vouchers, voucher file connections, and SIE files). These packages have no direct changes in this release.

## 0.1.0-canary.157

### Patch Changes

- 7892f30: Advance in lockstep with `@yolk-sdk/connectors`, whose Fortnox supplier invoice reads now accept the JSON forms Fortnox sends beyond its OpenAPI types, and whose Fortnox reads fail an amount past the double range as `validation_failed`. These packages have no direct changes in this release.

## 0.1.0-canary.156

## 0.1.0-canary.155

### Patch Changes

- d4d8714: Upgrade the coordinated Effect runtime and platform dependencies to Effect 4.1.5 (patch releases of Effect 4.1). Hosts must move `effect` and the coordinated `@effect/*` runtime packages to 4.1.5 together with Yolk. Yolk APIs are unchanged.

## 0.1.0-canary.154

## 0.1.0-canary.153

## 0.1.0-canary.152

## 0.1.0-canary.151

## 0.1.0-canary.150

## 0.1.0-canary.149

## 0.1.0-canary.148

## 0.1.0-canary.147

## 0.1.0-canary.146

## 0.1.0-canary.145

### Minor Changes

- ec5b902: Breaking (0.x minor): the Cloudflare runtime now refuses a hook whose token another live hook holds, as Vercel and `TestWorkflowWorld` do (#331). Before, a newer run's `createHook` overwrote the `hook:<token>` index and took the token from a run whose hook was still live, so later `resumeHook` calls reached the newer run, and disposing a hook did nothing. Now one live hook holds a token at a time: as the platform creates a hook at its run's next suspension, after the run's disposals since, the runtime decides once the body is idle (the next macrotask), applying the run's disposals first. A hook whose token another live hook (of any run, its own included) still holds is refused: creating it succeeds, awaiting it rejects with the new `HookConflictError` (`token`, `conflictingRunId`, exported from `./cloudflare`), the refusal is journaled so a replay sees it too, and the holder keeps the token and its answers. Disposing a hook (`using`, or the new `hook.dispose()`) frees its token only while it holds it, and a run's end frees its hooks' tokens; an answered hook keeps its token until then, and a further `resumeHook` to it succeeds with the payload dropped (before: `HookNotFoundError`). Hosts whose runs shared a token between live hooks now see the later hook refused: give each pause its own token, or dispose the previous hook before the run waits again. `ExecutionHost.registerHook` is replaced by `claimHook` (returning the new `HookClaim` type), and `WorkflowRunStub.hookRegister` by `hookClaim` and `hookHeld`: the index names the run that took the token last and asks it whether it still holds the token before another run takes it. The index decides one claim at a time, a hook takes payloads only once the index granted its claim (until then `resumeHook` answers `HookNotFoundError`; retry while the pause is pending), a failed call to the index is retried with backoff under the step guard alarm (an index waits at most 10 s for the holder's answer, then fails the claim undecided), a disposal ends its hook's claim at once, and a replay disposes its hooks again and asks the index again for a hook that still has its token entry, which repairs entries the previous build left. Drain or cancel runs waiting on tokens several runs share before upgrading (see the migration guide). README "Cloudflare runtime" lists what still differs from Vercel.

## 0.1.0-canary.144

### Patch Changes

- 6afa1c5: Advance in lockstep with `@yolk-sdk/sandbox`, which adds a Cloudflare Containers backend (`@yolk-sdk/sandbox/cloudflare`). These packages have no direct changes in this release.
- 0bd8166: The "Awaiting input" docs now say that an answer names the pause it is for (#334). A request id alone is ambiguous: a request pends again under the same id after an invalid answer, and approval request ids (`approval:${call.id}`) repeat when a provider reuses a call id, so a late retry could fill a later pause or a new answer be taken for an old one. Give each pause an id the client sees, the `eventId` its `AgentAwaitingInput` gets (`durableAgentEventId`), stored with the pause before the event is written; the client sends it with the answer (for example `?pause=<eventId>` on the endpoint it passes to `streamAgentRunHitlResponseEventStreamUntilTerminal`), and the resume route matches strictly by it. Keep a bounded history of delivered pauses so an identical retry is reported as delivered; refuse an answer naming no pause, or an unknown or evicted one, and never record it for the current pause. The pause id is computed without an `executionId`, so a re-executed tool step stores the same pause and keeps its recorded answer. Mark a pause delivered (idempotently, failing the step when the mark fails) when the workflow takes its answer, or a run's last pause never settles; store the stream tail index with the first record so every retry replays the same continuation, and answer a retryable status once resume attempts run out.

## 0.1.0-canary.143

### Minor Changes

- 0f5af75: Breaking (0.x minor): `TestWorkflowWorld` now refuses a hook whose token another live hook holds, as the platform does (#318). Before, it registered both: two live runs sharing a token sent every `resumeHook` to the older run, and within one run the newer hook replaced the older one. Now creating the hook still succeeds, but awaiting it rejects with `TestWorkflowHookConflictError` (named `HookConflictError`, with `token` and `conflictingRunId`, and the platform's message without its docs link), and the hook holding the token keeps it and its answers. As the platform creates a hook at its run's next suspension, after the run's disposals since, the world decides once the code that created the hook yields: disposing the previous hook right after creating the next one, before awaiting, frees the token for it. A token freed by disposing its hook or by its run ending can be taken again. Disposing a hook also no longer deletes a later hook that took its token since (a second dispose of an earlier hook used to). `TestWorkflowHookConflictError` is no longer deprecated; its constructor takes an optional `conflictingRunId`. Host tests in which two live hooks share a token now see the later one refused: give each pause its own token.

## 0.1.0-canary.142

### Minor Changes

- 8a3c032: Add a Vercel Workflow-compatible runtime on Cloudflare Durable Objects, so code written with `'use workflow'`, `'use step'`, `workflow` and `workflow/api` runs on Workers without a Vercel backend.

  - `./cloudflare`: the `WorkflowRun` Durable Object class (bind it as `WORKFLOW_RUNS`, a SQLite class), `registerWorkflowModules` (load workflow modules when a run needs them, not at Worker startup), `WorkflowExecution`, `makeMemoryRunStore`, `makeSqliteRunStore`, `workflowRunsBinding`, the step errors and run store types.
  - `./cloudflare/workflow` and `./cloudflare/api`: drop-in `workflow` (`createHook`, `sleep`, `getWritable`, `getStepMetadata`, `getWorkflowMetadata`, `FatalError`, `RetryableError`) and `workflow/api` (`start`, `getRun`, `resumeHook`) modules hosts alias in server environments.
  - `./cloudflare/directives` and `./cloudflare/vite`: the `workflowDirectives` Vite plugin compiles top-level `'use step'` and `'use workflow'` functions to `workflowStep`/`workflowEntry` calls (`runtime` defaults to `@yolk-sdk/vercel-workflows/cloudflare/directives`).
  - Semantics follow the platform: each run's body runs in its object with a SQLite journal (replay after eviction), devalue serialization, at-least-once steps with `maxRetries` (default 3), `RetryableError` and `FatalError`, exhausted steps wrapped in `FatalError`, hooks through a `hook:<token>` index, durable sleeps on alarms, a per-run stream (`getReadable({ startIndex })`, `getTailIndex()`), and cancellation (`WorkflowRunCancelledError`).
  - Requires the Worker's `nodejs_compat` flag. Adds `devalue` as a dependency and `vite` (`>=6`) as an optional peer (types of `./cloudflare/vite`). See the README section "Cloudflare runtime".

## 0.1.0-canary.141

### Minor Changes

- 38f38cf: Retried and redelivered model steps no longer splice two answers in the client, and a final turn that ran more than once shows the committed answer, when the host tags its model events with `executionId` and clients are on this release (#305). Open cases remain (below).

  - `@yolk-sdk/vercel-workflows`: `sequenceDurableAgentEvent`, `writeDurableAgentEvent` and `durableAgentEventId` take an optional `executionId`. It is appended to the id (`${streamId}:${turn}:${eventSequence}:${executionId}`) and set as the event's `executionId` field (removed without it; ids are then unchanged). Every written event now also carries a `streamId` field, so a terminal event closes its own run. A blank or padded `executionId` or (with it) `streamId` throws (a defect in `writeDurableAgentEvent`). Every execution of a step starts from the same `eventSequence`, so before, a retried model step (`modelStepRetry`, platform `fn.maxRetries`, queue redelivery) wrote a different answer under the first execution's ids and `eventId` de-dupe showed parts of both.
  - `@yolk-sdk/agent`: events have optional `executionId` and `streamId`. `reduceAgentEvents`, `applyAgentEventToChatProjection` and the `useAgentChat` reducer keep the executions they saw (`executions` on their state, typed `AgentExecution`), per run (`streamId`) and turn (`LLMStreamStart.turn`):
    - a newer execution's `LLMStreamStart` removes the older one's provisional output (streaming text, its `AssistantMessage`, tool calls nothing acknowledged; a call or earlier message it overwrote through a reused call id is restored) and drops its later events;
    - only terminal events close a run: a start after its `AgentEnd`/`AgentError`, at or below an `AgentAwaitingInput`'s turn, or for a turn older than one its run already started is dropped with its later events (the run is known from the terminal's `streamId` even when no execution was seen); `AgentStart` begins a fresh run;
    - a later turn, another run, a terminal event, a user message or `AgentStart` settles executions (output kept, later events dropped);
    - at `AgentEnd` and `AgentAwaitingInput`, a final turn that ran more than once shows the committed answer from the event's messages, keeping its tool calls' state;
    - events without `executionId` only discard output still streaming at the next `LLMStreamStart`.
  - Hosts must: pass `executionId` unique per execution (for example `${stepId}:${attempt}` from `getStepMetadata()`) on every event the model call produces, `LLMStreamStart` included; leave it off host events (promoted user messages, the terminal event written after the commit; a receipt replay rewrites only that terminal event); upgrade clients and servers together; keep a projection's `executions` with its `seenEventIds` (and reset it per run if events carry no `streamId`); feed one state one run at a time; use a `streamId` unique per workflow run unless the stream emits `AgentStart` (a run's ended state sticks to its `streamId`); write `AgentError` only from the final failure path, never before a retry (it ends its run for good).
  - Caveats: an older client ignores the fields and shows both executions back to back. `reduceAgentEvents` keeps one draft buffer that every `LLMStreamStart` clears, so a stopped run's unfinished draft is not kept there. Open: a non-final turn whose older execution committed while a newer one streamed keeps the newer answer and its tool calls until reload, though the tool batch ran the older execution's calls; a terminal on a namespaced child stream (for example `workflow:<run>:tool:<ns>`) does not fence the main run's paused turn ([README, One step, several executions](https://github.com/magoz/yolk-sdk/blob/main/packages/vercel-workflows/README.md#one-step-several-executions)). Tool-batch steps are out of scope: read calls are not ledgered and can rerun with different results under the same ids.

- d925d06: Breaking (0.x minor): `TestWorkflowWorld` now treats a second close of a closed stream as Vercel does: it succeeds (still counted in `inspect(runId).streamCloseCount`) instead of throwing the 409 `TestWorkflowStreamConflictError`. Writes after close still throw that conflict. Host tests that expected a re-close to throw should expect it to succeed.

  `runVercelAgentWorkflow` now retries the close step by default (`closeStreamRetry` defaults to the new `defaultCloseStreamRetry`, `{ maxAttempts: 3 }`, retrying any rejection including a `FatalError`; other steps still default to `noWorkflowStepRetry`). Closing a Workflow stream is idempotent on Vercel, so a close-only step's retry writes nothing. After a close step's platform attempts are used up with the close applied (for example its completion was lost), a later attempt that succeeds now completes the run instead of returning `CloseStreamFailed` and calling `writeError` for a stream the client saw end with `AgentEnd`. Keep `closeStream` close-only and safe to repeat, or pass `closeStreamRetry: noWorkflowStepRetry` to close once.

### Patch Changes

- 120bc28: `TestWorkflowWorld` hooks now behave as on the platform (#304). `resumeHook` succeeds for every payload sent to a live hook, as Vercel does, instead of throwing `TestWorkflowHookConflictError` from the second one: `await hook` reads the first payload and the rest are dropped when the hook is disposed. Resuming a disposed hook, or a hook whose run ended, now fails with `TestWorkflowHookNotFoundError` (before: `TestWorkflowHookConflictError`, or success for an ended run's undisposed hook), and a token resumed in an earlier run no longer blocks a later run's hook with the same token. `resumeHook` no longer throws `TestWorkflowHookConflictError`, which is now deprecated (nothing throws it; it will be removed in a later minor release); host tests that expected it for a repeated answer now see the answer accepted and unused.

  The "Awaiting input" docs now state the host rules these semantics imply (#306): give every pause its own hook token (a token shared by several pauses hands a late duplicate of an earlier answer to the next pause), and do not read `resumeHook` success as "the answer was used": record the answer durably for its pause before resuming. `HookNotFoundError` means no hook is resumable under the token right now (not created yet, wrong token, already disposed or the run ended): retry the recorded answer while its pause is pending, and report it as delivered once the pause has moved on.

## 0.1.0-canary.140

## 0.1.0-canary.139

### Patch Changes

- 7c3a30d: Upgrade the coordinated Effect runtime and platform dependencies to Effect 4.1.4 (patch releases of Effect 4.1). Hosts must move `effect` and the coordinated `@effect/*` runtime packages to 4.1.4 together with Yolk. Yolk APIs are unchanged.

## 0.1.0-canary.138

### Patch Changes

- 7b60208: `VercelWorkflows.start` takes optional `{ attributes }` (new `VercelWorkflowStartOptions`), seeding Workflow run attributes at creation. `TestWorkflowWorld`'s `sdk.start` checks them with the installed runtime's validator (an invalid one rejects with a FatalError and creates no run) and shows them in `inspect(runId).attributes`.

## 0.1.0-canary.137

## 0.1.0-canary.136

## 0.1.0-canary.135

## 0.1.0-canary.134

### Patch Changes

- dc74275: Advance in lockstep with `@yolk-sdk/agent`, whose tool argument validation errors now name a number or boolean the model sent as a JSON string, with the literal to send instead. The tools of `@yolk-sdk/connectors`, `@yolk-sdk/knowledge`, `@yolk-sdk/sandbox` and `@yolk-sdk/files` already append that hint, so their errors gain the line. These packages have no direct changes in this release.

## 0.1.0-canary.133

## 0.1.0-canary.132

## 0.1.0-canary.131

### Patch Changes

- 59c9747: `TestWorkflowWorld` now passes step errors through the platform's own step-error serializer, as a deployment does.

  `world.runStep` used to rethrow the step body's error object as is. It now stores each thrown value with the installed `workflow` runtime's serializer (`@workflow/core/serialization`, resolved through `workflow`, unaffected by `vi.mock('workflow')`) and throws only the value read back: error tags, prototypes and custom fields are gone and `cause` survives. It also follows the platform's FatalError rules: a FatalError (named `FatalError`, or with `fatal: true`; an `AbortError` is promoted to one) is never retried, and an exhausted step fails with the platform's FatalError (`Step "<name>" failed after N retries: ...`) whose `cause` is the last thrown value.

  A thrown value the platform cannot store (a class instance anywhere in its `cause` chain, such as an Effect `Cause` or a schema issue) never reaches the workflow body. In production the queue handler fails on it and redelivers the step, which re-runs the body until its retries run out and fails with `Step "<name>" exceeded max retries (N retries)`. The world now does the same and records each such value in `world.inspect(runId).unstorableStepErrors`, so host tests catch an unstorable step error instead of passing while a deployment loops.

  Tests that read a step's error, from a rejected `runStep` or from `inspect(runId).runError` when the workflow body rethrows it, now see the stored value: compare messages, names and plain-data causes, not identity or class. `runStep` loads the workflow runtime, so tests that execute steps need Vitest's Node environment, not jsdom.

## 0.1.0-canary.130

## 0.1.0-canary.129

## 0.1.0-canary.128

### Patch Changes

- cae5998: Advance in lockstep with `@yolk-sdk/connectors`, which adds Microsoft Teams chats, channels, meeting lookup and transcripts to `@yolk-sdk/connectors/microsoft`. These packages have no direct changes in this release.

## 0.1.0-canary.127

### Patch Changes

- 5a12835: Advance in lockstep with `@yolk-sdk/connectors`, which adds SharePoint site search, site drive listing and sharing-link resolution to `@yolk-sdk/connectors/microsoft`. These packages have no direct changes in this release.

## 0.1.0-canary.126

### Patch Changes

- 74c1fe5: Advance in lockstep with `@yolk-sdk/agent`, `@yolk-sdk/codemode`, `@yolk-sdk/mcp` and `@yolk-sdk/connectors`, which adopt typed tool results (ADR 0013); `@yolk-sdk/connectors` also adds the Kie connector. These packages have no direct changes in this release.

## 0.1.0-canary.125

## 0.1.0-canary.124

### Minor Changes

- 4f6cd82: Some boundary failures are now typed instead of the global `Error` or `unknown`. Each error keeps the original failure as `cause` when one exists.

  - `@yolk-sdk/agent/client`: `textFromBlob` and `documentPartFromTextFile` fail with the new `BlobTextReadError` instead of `Error`, with the same message (`Could not read text`).
  - `@yolk-sdk/agent/protocol`: `attachmentSourceText` fails with the new `AttachmentTextDecodeError` instead of the raw decoding error; its `message` is that error's message (or `String(cause)` when it is not an `Error`).
  - `@yolk-sdk/vercel-workflows`: `writeDurableAgentEvent` fails with the new `DurableAgentEventWriteError` instead of the writer's raw rejection. Its `message` is the rejection's message (or `String(rejection)` when it is not an `Error`), and `cause` is the rejection itself, so code that inspected the raw rejection reads `cause`.

### Patch Changes

- 6a1c1d4: Upgrade the coordinated Effect runtime and platform dependencies to Effect 4.1.2. Hosts must use the matching Effect version, and adopt Effect 4.1's own breaking changes where their code uses the affected APIs (`effect/Crypto`, `HttpClientRequest.method` as `string`, `KeyValueStore`, `FileSystem.make`, `ChildProcess` templates, `McpServer` registrations). `@effect/platform-node` 4.1 requires `ws` ^8.22.1; dedupe `ws` if a Workflow build reports duplicate step ids.

  Tool JSON Schemas generated from Effect schemas are flatter: Effect 4.1 merges a nested `anyOf` into its parent and no longer duplicates a named definition used by both a required and an optional property. What a schema admits is unchanged, and the `yolk:null-means-omitted` marker still tells the codec-added `null` from a `Schema.NullOr` `null`. Hosts that list tools over MCP serve changed tool schemas once, so grants keyed on a tool snapshot digest return to their default for the affected tools.

## 0.1.0-canary.123

## 0.1.0-canary.122

### Patch Changes

- 6d9787f: Advance in lockstep with `@yolk-sdk/connectors`, whose action inputs now advertise only finite numbers (integer counts and page sizes of at least 1, some with upper bounds, and finite GitHub issue-field numbers and Fortnox nullable amounts). These packages have no direct changes in this release.

## 0.1.0-canary.121

### Patch Changes

- 59d338d: Advance in lockstep with `@yolk-sdk/mcp`, whose `makeMcpToolServer().handleHttpRequest` now finishes every exchange before it returns, so no tool call runs after the caller's scope has closed. These packages have no direct changes in this release.

## 0.1.0-canary.120

### Patch Changes

- 79595fc: Advance in lockstep with `@yolk-sdk/agent`, which now shows Claude (compatibility mode) the real type of `Schema.optional` tool params instead of an unconstrained value. These packages have no direct changes in this release.

## 0.1.0-canary.119

## 0.1.0-canary.118

### Patch Changes

- f7f6d58: Republish every public package in lockstep after an incomplete `0.1.0-canary.117` publish: npm held `@yolk-sdk/extractors@0.1.0-canary.117`, so `@yolk-sdk/extractors`, `@yolk-sdk/pool`, `@yolk-sdk/sandbox` and `@yolk-sdk/vercel-workflows` were never published at that version. This release contains no implementation changes beyond `0.1.0-canary.117`; install this version (with all `@yolk-sdk/*` packages on it) instead of `0.1.0-canary.117`.

## 0.1.0-canary.117

### Patch Changes

- 47827d8: Advance unchanged public packages in lockstep with the `@yolk-sdk/connectors` fix for email attachments above ~3 MB (the attachment base64 is no longer pattern-checked) and the one-copy byte decoding and new `base64ToBytes` in `@yolk-sdk/agent`. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.

## 0.1.0-canary.116

### Patch Changes

- 02953b4: Upgrade the coordinated Effect runtime and platform dependencies to Effect 4.0.5. Hosts must use the matching Effect version.

  Effect 4.0.5 drops a typed failure when an interruption skipped its recovery handler, so a connector conformance run interrupted while a case's cleanup fails, a write's outcome is unknown, or a cleanup is refused now ends interrupt-only instead of with the case's error. The problem still reaches `ConformanceCleanupReporter`. See the migration guide.

## 0.1.0-canary.115

### Patch Changes

- e662c70: Advance unchanged public packages in lockstep with `@yolk-sdk/agent`, which now reports one typed `AgentStatus` per run and per subagent (ADR 0010). These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.

## 0.1.0-canary.114

### Patch Changes

- e2de782: Advance unchanged public packages in lockstep with the file claim check (ADR 0009): agents move
  files between tools by `fileId`, and the new `@yolk-sdk/files` package provides the object-storage
  file store and file tools. These packages have no direct implementation changes in this release;
  keep all `@yolk-sdk/*` dependencies on the same canary version.

## 0.1.0-canary.113

### Patch Changes

- 2b74f9c: Advance unchanged public packages in lockstep with `@yolk-sdk/agent`, which now streams Claude thinking summaries and replays signed thinking. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.

## 0.1.0-canary.112

## 0.1.0-canary.111

### Patch Changes

- a1e32bb: Advance unchanged public packages in lockstep with `@yolk-sdk/codemode`, whose description now tells the model to call known tools without searching again. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.

## 0.1.0-canary.110

### Patch Changes

- 47e7fb3: Advance unchanged public packages in lockstep with `@yolk-sdk/codemode`, whose `searchTools` hits now include each tool's call signature. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.

## 0.1.0-canary.109

### Patch Changes

- 8bb8c83: Advance unchanged public packages in lockstep with the `@yolk-sdk/codemode` fix that makes every stageable tool searchable and describable from code mode scripts, including model-callable and deferred ones. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.

## 0.1.0-canary.108

### Patch Changes

- 013b918: Advance unchanged public packages in lockstep with tool exposure and catalog instructions in `@yolk-sdk/agent` and `@yolk-sdk/codemode` (ADR 0007: deferred tool loading with `tool_search`, stage-only tools, the code mode catalog as a host instruction), deferred loading through `@yolk-sdk/mcp` and `@yolk-sdk/connectors` exposure, and the Claude Code 2.1.299 identity in `@yolk-sdk/agent`. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.

## 0.1.0-canary.107

### Patch Changes

- d3c2f98: Advance unchanged public packages in lockstep with the Fortnox Developer Portal scopes in `@yolk-sdk/connectors` (91 actions across the article, price, costcenter, payment, offer, print, inbox, settings, and profile scopes), the matching `@yolk-sdk/emulators` Fortnox read routes, and provider prompt caching in `@yolk-sdk/agent` (ADR 0008). These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.

## 0.1.0-canary.106

### Patch Changes

- 1cc86e7: Bind tool approval to the call instead of the tool's current policy when a pause resumes. Previously `prepareApprovalCall` checked whether the tool still required approval before reading the recorded answer, so a tool whose policy flipped to automatic between the request and the answer ran even when the human denied it. In a resume batch, an exact-match recorded `ToolApprovalResponse` now wins (denied: the denied result, never executed; approved: executed), and a denial under another approval id of the same call (after an execution-mode change) also denies. New optional `awaitingRequests` (the resumed pause's `AgentAwaitingInput.requests`) on `run`, `runToolBatch` and `prepareToolBatch` keeps an unanswered approval request pending even when the tool no longer requires approval: the same request while it still names the call, else a fresh one, its preview recomputed (or dropped without a previewer). A fresh batch (a new model turn) never settles an approval from recorded answers: the current policy decides and a gated call asks again, because a provider may reuse call ids. This closes a consent bypass that predates this change, where a new gated call reusing an earlier approved id executed. Answers consumed by a resumed batch no longer reach later model turns of the same run, and a call is settled only by a result in its own result window, so a provider-reused call id stays pending. `run`, `prepareToolBatch` and `runToolBatch` take an explicit `resume` (default: transcript pending calls with responses, `awaitingRequests` or an interaction host for `run`; `awaitingRequests` or responses given for the batch functions). Append-backed `runRuntime` forwards its logged pause automatically with only the paused batch's responses (sibling answers included, never an earlier batch's, even within one run). Transcript-mode and stateless hosts must pass `awaitingRequests` and only the responses of the batch being resumed (non-empty `hitlResponses` means resume), or set `resume` explicitly. `@yolk-sdk/vercel-workflows` passes each resumed tool step the pause's requests (`VercelAgentWorkflowToolBatchStepInput.awaitingRequests`) for hosts to forward.

## 0.1.0-canary.105

### Patch Changes

- c1b73d3: Advance unchanged public packages in lockstep with Gmail draft attachments in `@yolk-sdk/connectors` (optional `attachments` on `gmail.draft_compose`, `gmail.draft_update`, and `gmail.draft_reply`) and the matching `@yolk-sdk/emulators` README note: the Google emulator does not emulate the Gmail draft media upload, so a draft with attachments answers its unrecognised 400. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.

## 0.1.0-canary.104

### Patch Changes

- 31b7e48: Advance unchanged public packages in lockstep with tool change previews in `@yolk-sdk/agent` (one before → after preview for approval-gated calls, shown on direct approvals and staged plan reviews). These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.

## 0.1.0-canary.103

### Patch Changes

- 1d51430: Advance unchanged public packages in lockstep with staged tool plans in `@yolk-sdk/agent` and `@yolk-sdk/codemode` (code mode scripts stage approval-gated tool calls that a person reviews once before they are applied). These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.

## 0.1.0-canary.102

### Patch Changes

- b3584f5: Advance unchanged public packages in lockstep with the Gmail draft `multipart/alternative` bodies, the optional draft `contentType`, and the `gmail.get_thread` decoding fix in `@yolk-sdk/connectors`, and the matching Google emulator draft MIME in `@yolk-sdk/emulators`. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.

## 0.1.0-canary.101

### Patch Changes

- 6afe855: Advance unchanged public packages in lockstep with the `gmail.list_threads` thread listing and `metadataHeaders` selections in `@yolk-sdk/connectors` and the matching Google emulator support in `@yolk-sdk/emulators`. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.

## 0.1.0-canary.100

### Patch Changes

- 36620a8: Advance unchanged public packages in lockstep with the Google Calendar `sendUpdates` support in `@yolk-sdk/connectors`. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.

## 0.1.0-canary.99

### Patch Changes

- c248eb0: Add a durable tool-call ledger, so a re-executed step never runs a ledgered tool call twice under the same ledger key. Details: [`@yolk-sdk/agent/tools` README, Durable tool ledger](https://github.com/magoz/yolk-sdk/blob/main/packages/agent/src/tools/README.md#durable-tool-ledger).

  - `@yolk-sdk/agent/tools`: `resolveTools(modules, context, { ledger: { store } })` takes a host-implemented `ToolLedgerStore` scoped by the host (for example the Workflow run id plus turn): an atomic `claim` returning `ToolLedgerClaim` (`Fresh | Completed | InFlight | Abandoned`), `heartbeat`, `complete`, and `list(parentKey)`. Ledgered calls (`defaultToolLedgerPolicy`: every non-`read` tool plus the built-in `subagent` tool; override with `isLedgered`, composing the default to keep `subagent`) share one seam for top-level calls (`call.id`) and nested code mode calls (`<parentCallId>/<seq>`). Input and interaction tools are never ledgered; their at-most-once guarantee is the host's `InteractionHost` receipts. A completed call returns its stored result without executing; an in-flight one waits until it completes or `maxWaitMs`/`deadline` passes, then returns a model-visible timeout; an abandoned one (lease expired, no result) is never re-run and tells the model it may already have been applied; the same key holding a different call is a model-visible conflict. Claim failures fail closed. Without `ledger`, behavior is unchanged.
  - Host obligations: persist `args` (an 8 KiB audit preview), `argsTruncated`, and `argsDigest` from each fresh claim and return them on every entry (`argsDigest` is lower-case hex SHA-256 of the canonical JSON of the raw `call.params`; store it as `char(64)`); keep store operations interruptible, since the ledger's per-attempt timeouts cannot cut uninterruptible store work; reserve about 15 s of the step budget after `deadline` for recording outcomes; keep call ids unique within a ledger scope.
  - Tool executors receive `idempotencyKey` (`<scope>:<ledger key>`) in `ToolExecutionInput` whenever a ledger is configured; `makeTool` and the built-in subagent registration (`SubagentExecutionInput.idempotencyKey`) forward it, and custom wrappers must forward it like `nested`. Registrations accept `abandonedResult` to describe an abandoned call; its `nested` input is `undefined` when the store cannot list the nested entries.
  - New ledger options: `leaseMs`, `heartbeatIntervalMs`, `pollIntervalMs`, `maxWaitMs`, `deadline`, `maxResultBytes`, and `onLedgerDecision` (one `ToolLedgerDecision` per ledgered call for logs and metrics; it never affects execution).
  - New exports: `ToolLedgerStore`, `ToolLedgerOptions`, `ToolLedgerClaim`, `ToolLedgerClaimRequest`, `ToolLedgerHeartbeatRequest`, `ToolLedgerEntry` (persist with `Schema.toCodecJson`), `ToolLedgerOutcome`, `ToolLedgerSucceeded`, `ToolLedgerFailed`, `ToolLedgerFailure`, `ToolLedgerError`, `ToolLedgerErrorDetails`, `ToolLedgerArgs`, `ToolLedgerPolicyInput`, `ToolLedgerAbandonedInput`, `ToolLedgerDecision`, `ToolLedgerDecisionEvent`, `InMemoryToolLedgerStore`, `makeInMemoryToolLedgerStore` (reference store; not durable), `classifyToolLedgerEntry`, `sortToolLedgerEntries`, `toolLedgerArgs`, `toolLedgerResult`, `toolIdempotencyKey`, `defaultToolLedgerPolicy`, `abandonedToolCallResult`, and the defaults `defaultToolLedgerLeaseMs`, `defaultToolLedgerPollIntervalMs`, `defaultToolLedgerMaxWaitMs`, `defaultToolLedgerMaxResultBytes`, `toolLedgerCompleteTimeoutMs`, and `toolLedgerMaxArgsBytes`.
  - `@yolk-sdk/agent/protocol`: `NestedToolCalls` gains optional per-status `counts` (`NestedToolCallCounts`) covering every call, dropped ones included. `makeNestedToolCallRecorder({ maxCalls })` sizes the record (default `nestedToolCallMaxCalls`, 256; clamped by `nestedToolCallRecordLimit` to at most `nestedToolCallMaxRecordedCalls`, 4096). New exports `truncateCodePoints`, `boundNestedToolCallArgs`, and `BoundedNestedToolCallArgs`.
  - `@yolk-sdk/codemode`: with a ledger, the `codemode` call itself is ledgered, so a re-executed call never re-runs its script. When the earlier execution was abandoned it returns an interrupted error result that lists the script's ledgered nested calls as applied, failed, or unknown (`structuredContent.codemode.interruptedCalls`, or `interruptedCallsUnavailable: true` when the store cannot list them). The `nestedCalls` record is sized from `limits.maxNestedCalls` (up to 4096) instead of a fixed 256 and carries per-status counts. New `afterNestedCall({ call, outcome, durationMs, context, result? })` hook reports `success`, `failure`, or `interrupted` for each nested call; a failing hook is logged and never changes the call's result.
  - `@yolk-sdk/vercel-workflows`: documents that tool-batch steps are at-least-once (redelivered after crashes and concurrently with a running execution, even with `noWorkflowStepRetry`), so hosts that resolve tools in a step must supply a durable ledger. No API change.

## 0.1.0-canary.98

### Patch Changes

- def9f9c: Advance unchanged public packages in lockstep with the new `@yolk-sdk/extractors` package. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.

## 0.1.0-canary.97

### Minor Changes

- b5c2b69: Upgrade the coordinated Effect runtime and platform dependencies to the stable Effect 4.0.0 release. Hosts must use the matching Effect version.

  Effect 4.0.0 removes the `effect/unstable/*` entrypoints: import from `effect/http`, `effect/socket`, `effect/sql`, `effect/process` and the other `effect/<area>` paths, and take `Arbitrary` from `effect`. The former `effect/Encoding` module is split into `effect/encoding/*` (for example `Base64.encode` from `effect/encoding/Base64`).

  Effect 4.0.0 exports `Schema.isPattern` to JSON Schema only when the regex flags are `u` (optionally with `d`, `g` or `y`; not `v`, and not `u` with `i`, `m` or `s`). Yolk's connector, emulator and conformance patterns now use `u`, so connector tool parameters keep their model-visible `pattern` hints with unchanged runtime validation; the Fortnox identifier pattern is advertised as its equivalent BMP-only character class. Add `u` to `Schema.isPattern` regexes in host tool parameter schemas to keep their patterns. String `Schema.isMinLength(n)` and the `Schema.isBetweenLength` minimum (n ≥ 2) are now advertised as `minLength: ceil(n / 2)`. See the migration guide.

## 0.1.0-canary.96

### Patch Changes

- 23c322c: Advance unchanged public packages in lockstep with the new `@yolk-sdk/codemode` package, the new experimental `@yolk-sdk/conformance` and `@yolk-sdk/emulators` packages, classifier models and the code mode tool contract in `@yolk-sdk/agent`, and the new conformance subpaths in `@yolk-sdk/agent`, `@yolk-sdk/connectors`, and `@yolk-sdk/mcp`. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.

## 0.1.0-canary.95

### Patch Changes

- 8d919b4: Advance unchanged public packages in lockstep with Gmail multipart sending and host-only Outlook draft attachment uploads in the connectors package. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.

## 0.1.0-canary.94

## 0.1.0-canary.93

## 0.1.0-canary.92

### Patch Changes

- 7bc4f70: Advance unchanged public packages in lockstep with the new GitHub connector at `@yolk-sdk/connectors/github`. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.

## 0.1.0-canary.91

### Patch Changes

- bd61ed3: Advance unchanged public packages in lockstep with OpenAI-compatible tool-result attachment lowering and connector email Sent-copy plus OneDrive move and copy actions. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.

## 0.1.0-canary.90

### Patch Changes

- 76d6c5c: Advance unchanged public packages in lockstep with native PDF attachment lowering in the agent package and Fortnox customer and invoice writes in the connectors package. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.

## 0.1.0-canary.89

### Patch Changes

- 7eab996: Advance unchanged public packages in lockstep with the host-neutral background subagent guidance in the agent package and the Dropbox create-folder response fix in the connectors package. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.

## 0.1.0-canary.88

### Patch Changes

- 879f27b: Advance unchanged public packages in lockstep with the portable email batch, filter, and permanent-deletion primitives in the connectors package. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.

## 0.1.0-canary.87

### Patch Changes

- 30f73f0: Advance unchanged public packages in lockstep with the reviewed-email submission primitives in the connectors package. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.

## 0.1.0-canary.86

### Patch Changes

- c8d74d8: Advance unchanged public packages in lockstep with action-backed interactions in the agent and harness packages. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.

## 0.1.0-canary.85

### Patch Changes

- 979db9e: Advance unchanged public packages in lockstep with the generic-email label, flag, move, and header additions. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.

## 0.1.0-canary.84

### Patch Changes

- Advance unchanged public packages in lockstep with the agent's normalized reasoning parsing fix for OpenAI-compatible chat completions. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.

## 0.1.0-canary.83

### Patch Changes

- Advance unchanged public packages in lockstep with the agent's Vercel AI Gateway DeepSeek thinking-parameter fix. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.

## 0.1.0-canary.82

### Patch Changes

- 0561764: Advance unchanged public packages in lockstep with typed input interactions and Vercel AI Gateway streaming/reasoning options. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.

## 0.1.0-canary.81

### Patch Changes

- 0fae398: Advance the unchanged public packages in lockstep with the agent chat-stream diagnostics and Microsoft Outlook connector fixes. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.

## 0.1.0-canary.80

## 0.1.0-canary.79

### Patch Changes

- 3c243ee: Align all public SDK packages for the Go Responses replay fix and the branded-identity TypeScript migration. MCP and Vercel Workflows have no direct API or runtime changes in this release; they advance with the fixed SDK package group.

## 0.1.0-canary.78

### Minor Changes

- 5ff44d6: Export canonical tagged constructors on existing subpaths: `PlainHitlResponse` and `RuntimeRequest` values, React chat ADTs, harness inbox/outcome/`StopDecision` companions, knowledge source/scope `.make`, and workflow `WorkflowStepResult` / `VercelAgentWorkflowRunResult`.

  `Data.taggedEnum` values are plain objects with `_tag` last, not Equal/Hash classes. Prefer constructors over handwritten `{ _tag }` objects and omit absent optionals.

- 5ff44d6: Upgrade the coordinated Effect runtime and platform dependencies to 4.0.0-rc.115. Hosts must use the matching Effect version.

  Adopt rc.115 schema-order construction, including `_tag` first: JSON field values and optional presence remain unchanged, but serialized property order can change. Schema errors now use the rc.115 native Error/SchemaIssue representation. Preserve strict Calendar boundary validation, closed empty tool schemas, portable custom JSON Schema output, and explicit WebSocket close semantics.

  Contributor property tests use native Effect arbitraries and Vitest 5. See the migration guide for API replacements and JSON Schema definition-name changes.

### Patch Changes

- 5ff44d6: Tighten `makeTool({ invalidParamsMessage })` on `@yolk-sdk/agent/tools` to
  `(error: Schema.SchemaError) => string`. Default remains
  `Invalid ${name} arguments: ${String(error)}`, including the `SchemaError(...)` wrapper.
  In Effect rc.115, `SchemaError` extends native `Error`, but the wrapper remains part of this
  tool-message contract; do not default to `.message`. Existing
  `(error: unknown) => string` callbacks remain assignable. No new export subpath.

  Tighten `commitThenWriteTerminalEvent({ writeCommitError })` on `@yolk-sdk/vercel-workflows` to
  the existing `CommitError` generic from `commit`. Result `commitError` / `error` fields stay
  `unknown`. Existing `(error: unknown) => …` callbacks remain assignable. No generic expansion.

- 5ff44d6: Keep each Workflow tool-batch HITL response array independent from the loop's accumulator, preserving response order and element identity. Normalize custom React chat transport rejections through the existing transport error owner, retaining their underlying cause and recognizing aborts.

  Return a JSON-RPC invalid-request response when a legacy MCP HTTP request body cannot be read. Precisely narrow missing-sandbox SDK errors to HTTP 404/410 without assuming an object-shaped error payload or discarding other API errors.

## 0.1.0-canary.77

### Patch Changes

- 6b9c60b: Release all seven public packages together.

  This canary introduces `@yolk-sdk/harness` run lifecycle and related agent loop composition, collection, Codex missing-final-output, and overflow-after-output changes. `@yolk-sdk/connectors`, `@yolk-sdk/knowledge`, `@yolk-sdk/mcp`, `@yolk-sdk/sandbox`, and `@yolk-sdk/vercel-workflows` are unchanged except for lockstep compatibility.

## 0.1.0-canary.76

### Patch Changes

- 8f5ea35: Add host-only retrieval for Google Drive download/export, Gmail, Outlook, IMAP/POP3, Notion, Telegram, Todoist attachments, Fortnox preview/archive, and R2 gets, plus bounded Dropbox/OneDrive writes and conditional R2 puts. Preserve GET-only binary adapters, base64 attachment actions, and R2 presigning. OneDrive update requires acknowledgeOverwrite and is unconditional, not CAS; Dropbox revision and R2 ETag preconditions stay strict. Add Fortnox list_supplier_invoice_files and Todoist list_comments read actions. Drive bytes default to drive.file with host-only drive.readonly opt-in; Fortnox archive/connectfile slots are opt-in and not added to the combined hint. No generic agent byte actions or app wiring.
- 34b4275: Add a host-only Dropbox original-byte download helper, `downloadDropboxFile`, on `@yolk-sdk/connectors/dropbox`. It mirrors the host-only OneDrive original-byte helper, but Dropbox never follows content redirects. It reuses the existing `dropbox.oauth` binding through a new `files.content.read` scope and `DropboxContentReadOAuthCredentialSlot` (now also included in `DropboxCombinedOAuthCredentialSlot`), calls the Dropbox content endpoint once through the optional bounded binary HTTP port, returns allowlisted `Dropbox-API-Result` metadata plus untouched bytes, and sanitizes failures to typed codes. Default Dropbox actions and agent serialization are unchanged. Hosts still implement connection-time network policy, streamed limits, and app-owned file materialization/read tools.

## 0.1.0-canary.75

### Minor Changes

- 7f238d8: Add a host-only OneDrive/SharePoint original-byte download helper and an optional bounded binary HTTP port. Reuse existing Microsoft read credentials, resolve remote item identities, sanitize failures, and strip all original headers on download redirects. Default Microsoft actions and agent serialization are unchanged. Hosts still implement connection-time network policy, streamed limits, and app-owned file materialization/read tools.

## 0.1.0-canary.74

### Patch Changes

- 79fe70b: Reject disabled question calls without entering HITL, and distinguish matching subagent
  observations from terminal child completion without charging nested usage. Supply deterministic
  zero-based read/sleep attempt indices to `awaitWorkflowChild` so durable hosts can bound
  observation polling and apply capped backoff while preserving existing zero-argument callbacks.

## 0.1.0-canary.73

### Patch Changes

- 6672571: Add opt-in background subagent acknowledgements without premature child-completion events,
  public whole-batch HITL preflight, and generic bounded Workflow tool orchestration and durable
  child read/sleep seams. Preserve inline subagent compatibility and logical usage identity.
  The Next example wires independent foreground/background child workflows with owned durable
  reservations/results and tombstone-first explicit Stop cancellation.
- 2749df0: Add Effect-native `resolveMessageAttachmentSources` and `resolveMessagesAttachmentSources` protocol helpers. Traverse user, assistant, and tool-result media, including nested assistant provider tool results, while preserving metadata and ordering without mutation or caching. Document host-owned fresh signing inside provider retries, native PDF/image tool results, and bounded attachment transport.

  Validate Gmail discovery attachment sizes as nonnegative integers and omit malformed optional size metadata. Keep download limits, decoded-byte validation, authorization, storage, and extraction policy host-owned.

## 0.1.0-canary.72

### Patch Changes

- 79b6ff8: Align installation examples with the SDK's Effect version, correct Google connector tool wiring, document Outlook optional read inputs, and date previously released canary migrations.
- 9897531: Add `@yolk-sdk/connectors/fortnox` with nine read-only actions for company information and list/get customers, invoices, suppliers, and supplier invoices. Include typed schemas, pagination, resource-scoped OAuth credential hints, provider failure handling, and agent-tool access metadata. Hosts retain HTTP execution, OAuth lifecycle, credentials, and policy; Fortnox OAuth scopes themselves still grant read and write access.
- 782092d: Normalize null and blank optional inputs for Outlook message search and listing, including null page sizes, before execution. Direct connector callers and generated agent tools now share the compatibility behavior while preserving real cursors, input validation, application-mailbox guards, and provider failures.

## 0.1.0-canary.71

## 0.1.0-canary.70

## 0.1.0-canary.69

## 0.1.0-canary.68

### Patch Changes

- 73e7a9b: Refresh public guidance for durable user-message events, voice WebSocket wiring, Calendar event boundaries, and Workflow testing.

## 0.1.0-canary.67

### Patch Changes

- 0da67d1: Add replay-safe durable user-message events and skip empty tool-batch steps when a workflow model turn continues without tool calls.
- 57795cf: Refresh public package descriptions, connector access guidance, and documented package subpaths.

## 0.1.0-canary.66

### Patch Changes

- Document the `workflow@^5.0.0-beta.42` requirement, the `./testing` subpath, and region-pinned streaming behavior in the published README.

## 0.1.0-canary.65

### Patch Changes

- a2b7057: Require `workflow@^5.0.0-beta.42`: the 5.x line makes Vercel Workflow runs region-pinned
  (multi-region default since 5.0.0-beta.33), serving storage, queuing, and durable streams
  region-locally instead of routing through `iad1`. Verified against the real v5 local world by the
  package directive integration tests.

## 0.1.0-canary.64

### Minor Changes

- a9bd5e2: Add a `./testing` subpath exporting `TestWorkflowWorld`, a behavioral Vercel
  Workflow platform emulator for host tests: run lifecycle, append-only durable
  streams with close-once -> HTTP 409 "already completed" conflicts, a step
  executor honoring `fn.maxRetries` with 1-based `getStepMetadata().attempt`
  metadata, hooks/resume, cancellation, a `VercelWorkflowsSdkClient` adapter for
  `VercelWorkflows.layerFromSdk`, and a `testWorkflowModule` surface for mocking
  the ambient `workflow` module.

## 0.1.0-canary.63

## 0.1.0-canary.62

## 0.1.0-canary.61

## 0.1.0-canary.60

## 0.1.0-canary.59

### Patch Changes

- a5581f7: Refresh public package documentation with verified imports, runtime boundaries, and host responsibilities.

## 0.1.0-canary.58

## 0.1.0-canary.57

### Patch Changes

- da9e8ba: Refresh package documentation with runtime requirements, host responsibilities, subpath boundaries, and corrected usage examples.
- de55946: Classify Codex context-window failures as context overflow, support endpoint-specific input budgets, expose subagent usage and redacted typed error summaries (including partial failed-run usage), reject subagent streams without terminal events, and clarify that ChatGPT Codex ignores output-token configuration. Carry tool-owned nested-model usage through durable workflow state and HITL failures, preserve wire-safe partial-progress failures, and normalize Workflow turn limits to positive integers.

## 0.1.0-canary.56

## 0.1.0-canary.55

## 0.1.0-canary.54

## 0.1.0-canary.53

## 0.1.0-canary.52

## 0.1.0-canary.51

## 0.1.0-canary.50

## 0.1.0-canary.49

### Patch Changes

- 9b50918: Normalize non-finite Workflow retry attempt counts to one attempt instead of retrying forever.

## 0.1.0-canary.48

## 0.1.0-canary.47

## 0.1.0-canary.46

## 0.1.0-canary.45

## 0.1.0-canary.44

## 0.1.0-canary.43

## 0.1.0-canary.42

### Patch Changes

- Add compaction checkpoint formatting and one-shot context-overflow retry helpers.

## 0.1.0-canary.41

### Patch Changes

- 6303c57: Remove terminal-event helper stream closing so workflow loop owns final close.

## 0.1.0-canary.40

### Patch Changes

- Make public client, Workflow, and sandbox helpers Effect-native.

## 0.1.0-canary.39

### Patch Changes

- Expose Effect-native attachment and durable workflow helpers, and refresh package documentation for current public exports.

## 0.1.0-canary.38

### Patch Changes

- Harden agent transport and voice Effect boundaries.

## 0.1.0-canary.37

### Patch Changes

- Publish canary with agent client stream continuation fixes and package docs updates.

## 0.1.0-canary.36

## 0.1.0-canary.35

## 0.1.0-canary.34

## 0.1.0-canary.33

### Patch Changes

- Voice as a first-class agent modality in `@yolk-sdk/agent`:

  - `@yolk-sdk/agent/voice`: provider-neutral voice protocol, client controller, server tool handler with approval HITL, transcript projection, durable voice event ids, WebSocket transport, and one-shot TTS/STT service contracts (`VoiceSpeechSynthesizer`, `VoiceTranscriber`, `VoiceSpeechRequest.instructions` for delivery-style steering).
  - `@yolk-sdk/agent/voice/browser`: Effect-native browser WebRTC voice transport with a fakeable runtime seam.
  - `@yolk-sdk/agent/voice/react`: headless `useYolkVoice` browser hook.
  - `@yolk-sdk/agent/providers/openai/realtime`: OpenAI Realtime session config, event codecs, and voice client codec.
  - `@yolk-sdk/agent/providers/openai/speech`: OpenAI TTS/STT adapters; 429 responses surface as `VoiceSpeechError` code `rate_limited` so hosts can distinguish quota exhaustion from outages.
  - Projection keys assistant drafts per provider output item (falling back to response id): back-to-back responses, multi-item responses, and duplicate final transcript event families no longer concatenate, wipe, or duplicate projected messages.

  Other `@yolk-sdk/*` packages ship as part of the lockstep canary release.

## 0.1.0-canary.32

### Patch Changes

- Add Effect-native Vercel Workflow host wrappers and refresh package documentation.

## 0.1.0-canary.31

### Patch Changes

- Simplify knowledge to document, file, chunk, context, and search contracts.

## 0.1.0-canary.30

## 0.1.0-canary.29

### Patch Changes

- Expose terminal agent event detection and add Workflow terminal commit-barrier helpers.

## 0.1.0-canary.28

## 0.1.0-canary.27

## 0.1.0-canary.26

### Minor Changes

- Add replay-safe workflow event sequencing and chat projection helpers.

## 0.1.0-canary.25

### Patch Changes

- Fix connector provider pagination, Google scoped OAuth, Gmail drafts/send-as, LinkedIn queued email lookup, and R2 public URL handling.

## 0.1.0-canary.24

## 0.1.0-canary.23

## 0.1.0-canary.22

## 0.1.0-canary.21

### Patch Changes

- Surface typed provider failure metadata, retry state, and retry-aware chat items.

## 0.1.0-canary.20

## 0.1.0-canary.19

## 0.1.0-canary.18

## 0.1.0-canary.17

### Patch Changes

- 92d966b: Expose structured model-visible tool error details.

## 0.1.0-canary.16

## 0.1.0-canary.15

### Minor Changes

- Unify public package shape around `@yolk-sdk/agent` subpaths, fold React/OAuth/provider/skillset/voice APIs into the agent package, and rename Vercel Workflow imports to `@yolk-sdk/vercel-workflows`.

## 0.1.0-canary.14

## 0.1.0-canary.13

### Minor Changes

- Add model-visible message envelopes with timestamps, author display names, and annotations.

## 0.0.1-canary.12

## 0.0.1-canary.11

## 0.0.1-canary.10

## 0.0.1-canary.9

## 0.0.1-canary.8

## 0.0.1-canary.7

### Patch Changes

- Add package-owned workflow orchestration with HITL await-input resume support.

## 0.0.1-canary.6

## 0.0.1-canary.5

## 0.0.1-canary.4

## 0.0.1-canary.3

## 0.0.1-canary.2

### Patch Changes

- 55bc6c7: Prepare next canary release.

## 0.0.1-canary.1

### Patch Changes

- Prepare next canary release.

## 0.0.1-canary.0

### Patch Changes

- 4232c86: Prepare first public canary release.
