---
'@yolk-sdk/agent': minor
'@yolk-sdk/vercel-workflows': minor
---

Saved and sent names are now the names in code (ADR 0028). Canary.197 renamed the code to step, turn and round and kept the old names in JSON; this release changes the JSON too, and nothing reads the old names.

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
