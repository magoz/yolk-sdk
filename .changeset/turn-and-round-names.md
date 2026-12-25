---
'@yolk-sdk/agent': minor
'@yolk-sdk/codemode': minor
'@yolk-sdk/vercel-workflows': minor
---

The agent's whole response is now a turn in code; it was a run. A person's message with the turns that answer it is a round; the chat called it a turn. Saved and sent data does not change (ADR 0027).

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
