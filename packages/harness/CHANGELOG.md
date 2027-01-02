# @yolk-sdk/harness

## 0.1.0-canary.202

### Patch Changes

- Advance in lockstep with `@yolk-sdk/mcp`. No code changes in this package.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.202

## 0.1.0-canary.201

### Patch Changes

- Advance in lockstep with `@yolk-sdk/agent`, `@yolk-sdk/codemode` and `@yolk-sdk/connectors`. No code changes in this package.
- Updated dependencies [4fa27ef]
- Updated dependencies [db68faf]
  - @yolk-sdk/agent@0.1.0-canary.201

## 0.1.0-canary.200

### Patch Changes

- Advance in lockstep with `@yolk-sdk/mcp`, which is now built on Effect's own MCP client and server. No code changes in this package.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.200

## 0.1.0-canary.199

### Patch Changes

- bfd7086: Advance in lockstep with `@yolk-sdk/connectors`, which adds a person's Telegram account. No code changes in this package.
- Updated dependencies [bfd7086]
  - @yolk-sdk/agent@0.1.0-canary.199

## 0.1.0-canary.198

### Patch Changes

- 59202c5: Advance in lockstep with `@yolk-sdk/agent` and `@yolk-sdk/vercel-workflows`, whose saved names are now the names in code, and with `@yolk-sdk/connectors`, whose Gmail reply drafts answer the sender. No code changes in this package.
- Updated dependencies [59202c5]
  - @yolk-sdk/agent@0.1.0-canary.198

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

### Patch Changes

- Updated dependencies [c1c5d56]
- Updated dependencies [8f7d145]
- Updated dependencies [77b4f86]
- Updated dependencies [c363d6e]
- Updated dependencies [c1c5d56]
- Updated dependencies [5cdb7d4]
  - @yolk-sdk/agent@0.1.0-canary.197

## 0.1.0-canary.196

### Patch Changes

- cd67f2f: Advance in lockstep with Fastmail scheduled sends. No code changes in these packages.
- Updated dependencies [cd67f2f]
  - @yolk-sdk/agent@0.1.0-canary.196

## 0.1.0-canary.195

### Patch Changes

- 09de63b: Test against Effect 4.2.2, a patch release of Effect 4.2. The peer range stays `~4.2.0`, so hosts can
  move `effect` and the coordinated `@effect/*` packages to 4.2.2 on their own. Yolk APIs are unchanged.
- Updated dependencies [09de63b]
  - @yolk-sdk/agent@0.1.0-canary.195

## 0.1.0-canary.194

### Patch Changes

- 6f37c0c: Advance in lockstep with the media size wording and the stricter Fastmail folder check. No code
  changes in these packages.
- Updated dependencies [d1352b5]
  - @yolk-sdk/agent@0.1.0-canary.194

## 0.1.0-canary.193

### Patch Changes

- 7102326: `attemptModelTurn` no longer compacts a turn whose image or other media the provider rejected
  (`provider.limit` is `media_limit`). A text checkpoint would silently drop the media, so the error is
  returned instead.
- Updated dependencies [7102326]
  - @yolk-sdk/agent@0.1.0-canary.193

## 0.1.0-canary.192

### Patch Changes

- 9b7835b: Advance in lockstep with the agent chat replay and provider stop reason updates, the code mode
  stack formatting fix and the optional Vercel Sandbox peer. No direct changes.
- Updated dependencies [8dd2cae]
- Updated dependencies [8dd2cae]
  - @yolk-sdk/agent@0.1.0-canary.192

## 0.1.0-canary.191

### Patch Changes

- 1d59be9: Advance in lockstep with the Fastmail connector fixes. No direct changes.
- Updated dependencies [1d59be9]
  - @yolk-sdk/agent@0.1.0-canary.191

## 0.1.0-canary.190

### Patch Changes

- 016ae81: Advance in lockstep with the Fastmail connector and emulator. No direct changes.
- Updated dependencies [016ae81]
  - @yolk-sdk/agent@0.1.0-canary.190

## 0.1.0-canary.189

### Patch Changes

- 48d5f98: Advance in lockstep with microphone input turns in `@yolk-sdk/agent`. No direct changes.
- Updated dependencies [48d5f98]
  - @yolk-sdk/agent@0.1.0-canary.189

## 0.1.0-canary.188

### Patch Changes

- 01e42da: Advance in lockstep with the Gmail multipart fix in `@yolk-sdk/connectors`. No direct changes.
- Updated dependencies [01e42da]
  - @yolk-sdk/agent@0.1.0-canary.188

## 0.1.0-canary.187

### Patch Changes

- a823dcf: Advance in lockstep with the stateless HTTP discovery fix in `@yolk-sdk/mcp`. No direct changes.
- Updated dependencies [a823dcf]
  - @yolk-sdk/agent@0.1.0-canary.187

## 0.1.0-canary.186

### Patch Changes

- 172a49c: Advance in lockstep with the Anthropic response diagnostics in `@yolk-sdk/agent`.
- Updated dependencies [172a49c]
  - @yolk-sdk/agent@0.1.0-canary.186

## 0.1.0-canary.185

### Patch Changes

- a33be84: Advance in lockstep with the DeepSeek tool argument fix in `@yolk-sdk/agent`. No direct changes.
- Updated dependencies [a33be84]
  - @yolk-sdk/agent@0.1.0-canary.185

## 0.1.0-canary.184

### Patch Changes

- Updated dependencies [424d083]
  - @yolk-sdk/agent@0.1.0-canary.184

## 0.1.0-canary.183

### Patch Changes

- Updated dependencies [25655ce]
  - @yolk-sdk/agent@0.1.0-canary.183

## 0.1.0-canary.182

### Patch Changes

- Updated dependencies [ab82b31]
- Updated dependencies [9931da0]
  - @yolk-sdk/agent@0.1.0-canary.182

## 0.1.0-canary.181

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.181

## 0.1.0-canary.180

### Patch Changes

- Updated dependencies [b11f01b]
  - @yolk-sdk/agent@0.1.0-canary.180

## 0.1.0-canary.179

### Patch Changes

- Updated dependencies [6bb309e]
- Updated dependencies [86627b8]
- Updated dependencies [6bb309e]
  - @yolk-sdk/agent@0.1.0-canary.179

## 0.1.0-canary.178

### Minor Changes

- 81966e5: Breaking (0.x minor): Effect 4.2.0, and `effect` is now a peer dependency. Every package moves from an exact `effect@4.1.7` dependency to the peer range `~4.2.0` (tested on 4.2.0): the host installs `effect` and every package shares that copy. Effect patch releases satisfy the range; a new Effect minor needs a new Yolk release, because Yolk calls Effect's unstable `http`, `process`, and `socket` modules. Hosts that pin `effect@4.1.7` must move to 4.2: npm fails the install with ERESOLVE, and pnpm warns about the unmet peer. `@yolk-sdk/mcp` takes `@effect/platform-node` as an optional peer (`~4.2.0`): hosts that import `@yolk-sdk/mcp/client/node` install it at the same version as `effect`. `@effect/platform-node` 4.2.0 needs `ws` ^8.23.1; dedupe `ws` if a Workflow build reports duplicate step ids. Adopt Effect 4.2's own breaking changes where host code uses the affected APIs (`ChildProcessSpawner.makeHandle` needs `exitStatus`, `Cookies.cookies` is an array, `HttpClient.withRateLimiter` error type, `FileSystem.glob`, `Yaml.parse`, `RpcServer.layerProtocolStdio()`, `Pool.Stats.acquiring`, `Toolkit.HandlerContext.modelOutput`, `SystemErrorTag` `DirectoryNotEmpty`), and move `@effect/opentelemetry` hosts to the OpenTelemetry SDK v3. Yolk APIs are unchanged; see the canary.178 migration notes.

### Patch Changes

- Updated dependencies [81966e5]
  - @yolk-sdk/agent@0.1.0-canary.178

## 0.1.0-canary.177

### Patch Changes

- Advance in lockstep with `@yolk-sdk/agent` (precomputed tool JSON Schemas: `makeToolWithJsonSchemas`, `precomputeToolJsonSchemas`, `makeTool`'s `precomputedJsonSchemas`). These packages have no direct changes in this release.
- Updated dependencies [d20d6e6]
  - @yolk-sdk/agent@0.1.0-canary.177

## 0.1.0-canary.176

### Patch Changes

- Advance in lockstep with `@yolk-sdk/agent`, `@yolk-sdk/codemode` and `@yolk-sdk/files` (streamed tool arguments: a code mode script's long `file_save` content reaches the host as a stream, ADR 0022). These packages have no direct changes in this release.
- Updated dependencies [2ceb6bc]
  - @yolk-sdk/agent@0.1.0-canary.176

## 0.1.0-canary.175

### Patch Changes

- Advance in lockstep with `@yolk-sdk/connectors` (Dropbox and OneDrive upload sessions past the single upload; `email.get_message` says attachment sizes may be estimates) and `@yolk-sdk/mcp` (`McpResultFileSink.minStreamedTextChars`, a streamed text's own threshold). These packages have no direct changes in this release.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.175

## 0.1.0-canary.174

### Patch Changes

- Advance in lockstep with `@yolk-sdk/connectors` (outgoing email streams: streamed MIME, Gmail send and draft twins, Outlook attachment ranges from a stream). These packages have no direct changes in this release.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.174

## 0.1.0-canary.173

### Patch Changes

- Advance in lockstep with `@yolk-sdk/agent`, `@yolk-sdk/files` and `@yolk-sdk/connectors` (outgoing bytes stream: `FileStoreApi.stream`, `putStream`, `ObjectStorageApi.getStream`, `requestStream`, streamed Dropbox/OneDrive upload bodies) and `@yolk-sdk/mcp` (large remote result files and texts streamed into a host sink). These packages have no direct changes in this release.
- Updated dependencies [b09ba45]
  - @yolk-sdk/agent@0.1.0-canary.173

## 0.1.0-canary.172

### Patch Changes

- Advance in lockstep with `@yolk-sdk/agent` (`FileStored` `view`: a stored file shown to the model by a `Ref` to its `fileId`, without its bytes). These packages have no direct changes in this release.
- Updated dependencies [a943750]
  - @yolk-sdk/agent@0.1.0-canary.172

## 0.1.0-canary.171

### Patch Changes

- Advance in lockstep with `@yolk-sdk/connectors` (streams IMAP/POP3 attachments) and `@yolk-sdk/extractors` (`loadMammoth` for in-thread DOCX). These packages have no direct changes in this release.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.171

## 0.1.0-canary.170

### Patch Changes

- Advance in lockstep with `@yolk-sdk/connectors`, which now streams Gmail and Outlook attachments and Notion, Telegram and Fortnox files so a host never holds one whole. These packages have no direct changes in this release.
- Updated dependencies
  - @yolk-sdk/agent@0.1.0-canary.170

## 0.1.0-canary.169

### Patch Changes

- 5752c3c: Advance in lockstep with `@yolk-sdk/agent` and `@yolk-sdk/vercel-workflows`: in `@yolk-sdk/agent`, the chat projection no longer leaves a stuck tool card and every terminal settles the stream, a denial under another approval id wins over an exact approval, and a failed tool-ledger heartbeat retries sooner; in `@yolk-sdk/vercel-workflows/cloudflare`, a run object's alarm keeps the earliest wake-up. These packages have no direct changes in this release.
- Updated dependencies [3566cd7]
- Updated dependencies [68c3e11]
- Updated dependencies [1c6f116]
- Updated dependencies [47c8979]
  - @yolk-sdk/agent@0.1.0-canary.169

## 0.1.0-canary.168

### Patch Changes

- 3db34d8: Advance in lockstep with `@yolk-sdk/agent`: a typed tool can now return a file it already stored without its bytes (`FileStored`, checked with the file store's `head`). These packages have no direct changes in this release.
- Updated dependencies [4ad0382]
- Updated dependencies [e0bec50]
  - @yolk-sdk/agent@0.1.0-canary.168

## 0.1.0-canary.167

### Patch Changes

- b26568e: Upgrade the coordinated Effect runtime and platform dependencies to Effect 4.1.7 (patch releases of Effect 4.1). Every package now depends on exactly `effect@4.1.7` (was 4.1.5), so hosts must move `effect` and the coordinated `@effect/*` runtime packages to 4.1.7 together with Yolk to keep one Effect copy. `@effect/platform-node` 4.1.7 needs `ws` ^8.23.0; dedupe `ws` if a Workflow build reports duplicate step ids. Yolk APIs are unchanged.
- Updated dependencies [b26568e]
  - @yolk-sdk/agent@0.1.0-canary.167

## 0.1.0-canary.166

### Patch Changes

- 17616b8: Advance in lockstep with `@yolk-sdk/agent` and `@yolk-sdk/extractors`: `markChatRunStart` takes the chat Schemas' states under `exactOptionalPropertyTypes`, and `.docx` extraction works where mammoth's browser build is resolved, such as Cloudflare Workers under Vite. These packages have no direct changes in this release.
- Updated dependencies [c6a09c1]
  - @yolk-sdk/agent@0.1.0-canary.166

## 0.1.0-canary.165

### Patch Changes

- 76a643f: Advance in lockstep with `@yolk-sdk/agent`: its new `@yolk-sdk/agent/chat` subpath is the chat projection without React, an event's cost no longer grows with the chat's history, the projection's state has Effect Schemas, and `seenEventIds` is an Effect `HashSet`. These packages have no direct changes in this release.
- Updated dependencies [cfb0e27]
  - @yolk-sdk/agent@0.1.0-canary.165

## 0.1.0-canary.164

### Patch Changes

- 338a76f: Advance in lockstep with `@yolk-sdk/vercel-workflows`: its Cloudflare runtime can prepare a run's object before the run starts (`prepareRun`, `startWithRunId`, `registerRunPreloads`). These packages have no direct changes in this release.
- Updated dependencies [338a76f]
  - @yolk-sdk/agent@0.1.0-canary.164

## 0.1.0-canary.163

### Patch Changes

- f4b28c7: Advance in lockstep with `@yolk-sdk/vercel-workflows` and `@yolk-sdk/codemode`: Workflow `executionId`s must be unique per execution of a step body, cancelled Cloudflare runs abort their running steps (`getStepSignal()`) and settle, and Cloudflare code mode keeps the output a script sent before hitting its CPU limit. These packages have no direct changes in this release.
- Updated dependencies [f4b28c7]
  - @yolk-sdk/agent@0.1.0-canary.163

## 0.1.0-canary.162

### Patch Changes

- aab270f: Advance in lockstep with `@yolk-sdk/codemode`, which upgrades its script engine to `@earendil-works/pi-codemode` 1.6.0 (frozen built-ins, output limits, constraint tags in tool declarations). These packages have no direct changes in this release.
- Updated dependencies [aab270f]
  - @yolk-sdk/agent@0.1.0-canary.162

## 0.1.0-canary.161

### Patch Changes

- 34b7f96: Advance in lockstep with `@yolk-sdk/codemode`: `readOnlyNestedCallGate` can admit model-invoking reads such as `classify` through `admitModelCall`. These packages have no direct changes in this release.
- Updated dependencies [34b7f96]
  - @yolk-sdk/agent@0.1.0-canary.161

## 0.1.0-canary.160

### Patch Changes

- d55175d: Advance in lockstep with `@yolk-sdk/agent` and `@yolk-sdk/codemode`: hosts can run code mode scripts outside a model turn (`runCodeModeScript` over `ResolvedToolSet.nestedExecutor`), gate them to reads (`readOnlyNestedCallGate`), mark tools that call a model (`invokesModel`), and render annotated host messages from chat items. These packages have no direct changes in this release.
- Updated dependencies [6f9a9e3]
  - @yolk-sdk/agent@0.1.0-canary.160

## 0.1.0-canary.159

### Minor Changes

- 628ebd5: Mark tool-attributed usage that under-counts its nested work. `ToolResult` gains an optional `usageIncomplete: true`: `usage` misses (part of) a nested model call that completed without the usage report it was billed for (a child stream's `LLMStreamEnd.usageUnavailable`, a provider's `LLMDone.usageUnavailable`, a classification without usage). It may stand without `usage` (nothing was reported) and, like `usage`, is never model-visible: `toolResultMessageFromResult` drops it. Tools that run their own model calls set it.

  The nested-call recorder carries it: `NestedToolCallInput.usageIncomplete` is kept on the call's `NestedToolCallRecord.usageIncomplete`, and `recordNestedToolCall` ORs it over every call, dropped ones included, so `nestedToolCallResultFields` returns `usageIncomplete: true` beside the summed `usage`. The result boundary, file capture and the tool ledger (its stored copy, the typed-too-large copy and replays) keep it with `usage`.

  `collectModelTurn` and `collectModelTurnAttempt` carry a marked `LLMStreamEnd` as `ModelTurnResult.usageUnavailable: true` (absent otherwise), so a tool that runs child model turns can set `usageIncomplete` from them. Harness `attemptModelTurn` carries it on `StepOutcome.Completed` and `Continue`.

  Code mode copies each nested result's `usageIncomplete` onto its record and the script's result. `makeClassifierTool` marks a classification the classifier answered without usage (a result, or `ClassificationResponseInvalid`) as `usageIncomplete`; request and provider errors are not marked. It assumes a classifier that reports the usage it spends: one that never does marks every answered call.

  The fields are absent when every report arrived and on results recorded before they existed, so stored results and ledger entries decode unchanged.

### Patch Changes

- Updated dependencies [0e5d1ac]
- Updated dependencies [628ebd5]
  - @yolk-sdk/agent@0.1.0-canary.159

## 0.1.0-canary.158

### Patch Changes

- d4141e3: Advance in lockstep with `@yolk-sdk/connectors`, which adds Fortnox bookkeeping actions (financial years, accounts, voucher series, vouchers, voucher file connections, and SIE files). These packages have no direct changes in this release.
- Updated dependencies [d4141e3]
  - @yolk-sdk/agent@0.1.0-canary.158

## 0.1.0-canary.157

### Patch Changes

- 7892f30: Advance in lockstep with `@yolk-sdk/connectors`, whose Fortnox supplier invoice reads now accept the JSON forms Fortnox sends beyond its OpenAPI types, and whose Fortnox reads fail an amount past the double range as `validation_failed`. These packages have no direct changes in this release.
- Updated dependencies [7892f30]
  - @yolk-sdk/agent@0.1.0-canary.157

## 0.1.0-canary.156

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.156

## 0.1.0-canary.155

### Patch Changes

- d4d8714: Upgrade the coordinated Effect runtime and platform dependencies to Effect 4.1.5 (patch releases of Effect 4.1). Hosts must move `effect` and the coordinated `@effect/*` runtime packages to 4.1.5 together with Yolk. Yolk APIs are unchanged.
- Updated dependencies [d4d8714]
  - @yolk-sdk/agent@0.1.0-canary.155

## 0.1.0-canary.154

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.154

## 0.1.0-canary.153

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.153

## 0.1.0-canary.152

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.152

## 0.1.0-canary.151

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.151

## 0.1.0-canary.150

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.150

## 0.1.0-canary.149

### Patch Changes

- Updated dependencies [c112350]
- Updated dependencies [c112350]
- Updated dependencies [22f42c0]
- Updated dependencies [5039d29]
  - @yolk-sdk/agent@0.1.0-canary.149

## 0.1.0-canary.148

### Patch Changes

- Updated dependencies [1cd7e4c]
- Updated dependencies [e5bcedb]
- Updated dependencies [b501399]
- Updated dependencies [2c8e618]
- Updated dependencies [cb15a7b]
  - @yolk-sdk/agent@0.1.0-canary.148

## 0.1.0-canary.147

### Patch Changes

- Updated dependencies [e7bb9e6]
- Updated dependencies [6dc0b32]
- Updated dependencies [e7bb9e6]
  - @yolk-sdk/agent@0.1.0-canary.147

## 0.1.0-canary.146

### Patch Changes

- Updated dependencies [0de4b07]
- Updated dependencies [964b602]
- Updated dependencies [ad085cd]
  - @yolk-sdk/agent@0.1.0-canary.146

## 0.1.0-canary.145

### Patch Changes

- Updated dependencies [c1aaaeb]
  - @yolk-sdk/agent@0.1.0-canary.145

## 0.1.0-canary.144

### Patch Changes

- 6afa1c5: Advance in lockstep with `@yolk-sdk/sandbox`, which adds a Cloudflare Containers backend (`@yolk-sdk/sandbox/cloudflare`). These packages have no direct changes in this release.
- Updated dependencies [0bd8166]
- Updated dependencies [d8758cf]
- Updated dependencies [6afa1c5]
  - @yolk-sdk/agent@0.1.0-canary.144

## 0.1.0-canary.143

### Minor Changes

- 7f76400: Breaking (0.x minor): `Driver.pause` and `Inbox.park` take a non-empty request id list (`Array.NonEmptyReadonlyArray<string>` from `effect`), so an empty pause no longer type-checks (#321). A park with no request ids was Ready at once: the drain that paused then kept its claim (as for a Ready park whose continuation failed) and nothing woke the run, although a human pause releases the claim. `ParkedState.requestIds` and `StepOutcome.AwaitingInput` `requests` (from `attemptToolBatch`) are non-empty too, so a tool batch's request ids map straight to a pause with `Array.map(outcome.requests, request => request.requestId)`; the native `.map` returns `string[]` and no longer fits. Hosts that pause from their own list check it with `Array.isReadonlyArrayNonEmpty` first and do not pause on an empty one. The type enforces this; an empty list that still reaches the in-memory `Inbox.park` at runtime (an untyped caller or a cast) is a defect: it dies before any park state changes, so the drain's claim is released as for any drain defect. Custom `InboxApi` / `DriverApi` implementations take the narrower parameter, and hand-built `StepOutcome.AwaitingInput` values need at least one request.

### Patch Changes

- Updated dependencies [bfbc4e9]
- Updated dependencies [83e4a7b]
  - @yolk-sdk/agent@0.1.0-canary.143

## 0.1.0-canary.142

### Patch Changes

- 8a3c032: Advance in lockstep with `@yolk-sdk/vercel-workflows` and `@yolk-sdk/codemode`, which add Cloudflare Workers runtimes (`@yolk-sdk/vercel-workflows/cloudflare*` and `@yolk-sdk/codemode/cloudflare`). These packages have no direct changes in this release.
- Updated dependencies [8a3c032]
  - @yolk-sdk/agent@0.1.0-canary.142

## 0.1.0-canary.141

### Minor Changes

- 40946d2: A message admitted right after an interrupt is no longer dropped from scheduling. An owner that had already passed its stopping check could still run `Inbox.beginDrain` and consume the pending intent of a steer or input admitted after the interrupt; the successor started for that message then skipped, leaving it queued with no execution. Coordinator drains now receive a `stopping` read of their execution, Driver forwards it to `Inbox.beginDrain(runId, scope, stopping?)`, and `beginDrain` returns `Skip` without consuming intent when it reads true under the admission gate. An Inbox implementation must read `stopping` under the same lock that consumes intent and, when it is true, return `Skip` without touching pending intent; a wrapper must forward it. Driver now runs `beginDrain` uninterruptibly, so keep it short and non-blocking.

  Driver now issues the drain token and calls `endDrain` as one `Effect.acquireUseRelease`, so an interrupt landing between them can no longer leave the token live with no drain. The owner's `beginDrain`, including its wait for the Inbox gate, is therefore uninterruptible; an interrupt arriving there is delivered once it returns.

- 5c189b9: A park that stops blocking no longer strands work. New `Driver.clearPark(runId, generation)` drops a park without its answers and wakes the run when input was admitted while it blocked, so those messages are answered (#294). `DriverApi` gains this as a required `clearPark` member: custom `DriverApi` / `Driver.of` implementations must add it. `Inbox.clearPark` now takes that wake effect as a third argument, as `acceptHitl` does; direct callers and custom `InboxApi` adapters must pass it. When the continuation of a Ready park (all HITL answers in) fails with a defect, the run keeps its claim instead of releasing it with the answers parked and nothing scheduled (#296), also when a successor woken behind that defect skips and succeeds; `RunCoordinator.layer` gains the `keepClaimOnSettle` option behind this, asked whenever an owner settles without interruption. A later `resumeSuspended` in the same process re-delivers the answers under `maxResumeAttempts`, so hosts that want in-process recovery after a crashed continuation run `resumeSuspended` during runtime, not only at boot; after a restart the host rebuilds the park from its checkpoint. On exhaustion the claim is released but the park stays Ready, so the next admit or wake replays it with a fresh budget. Other drain defects still release the claim, and nothing retries automatically.

### Patch Changes

- Updated dependencies [d634a02]
- Updated dependencies [38f38cf]
- Updated dependencies [3fe00ec]
  - @yolk-sdk/agent@0.1.0-canary.141

## 0.1.0-canary.140

### Patch Changes

- Updated dependencies [8998b9e]
  - @yolk-sdk/agent@0.1.0-canary.140

## 0.1.0-canary.139

### Patch Changes

- 7c3a30d: Upgrade the coordinated Effect runtime and platform dependencies to Effect 4.1.4 (patch releases of Effect 4.1). Hosts must move `effect` and the coordinated `@effect/*` runtime packages to 4.1.4 together with Yolk. Yolk APIs are unchanged.
- Updated dependencies [7c3a30d]
  - @yolk-sdk/agent@0.1.0-canary.139

## 0.1.0-canary.138

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.138

## 0.1.0-canary.137

### Patch Changes

- Updated dependencies [41ba67b]
  - @yolk-sdk/agent@0.1.0-canary.137

## 0.1.0-canary.136

### Patch Changes

- Updated dependencies [12dfd4e]
  - @yolk-sdk/agent@0.1.0-canary.136

## 0.1.0-canary.135

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.135

## 0.1.0-canary.134

### Patch Changes

- dc74275: Advance in lockstep with `@yolk-sdk/agent`, whose tool argument validation errors now name a number or boolean the model sent as a JSON string, with the literal to send instead. The tools of `@yolk-sdk/connectors`, `@yolk-sdk/knowledge`, `@yolk-sdk/sandbox` and `@yolk-sdk/files` already append that hint, so their errors gain the line. These packages have no direct changes in this release.
- Updated dependencies [21fd3fe]
  - @yolk-sdk/agent@0.1.0-canary.134

## 0.1.0-canary.133

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.133

## 0.1.0-canary.132

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.132

## 0.1.0-canary.131

### Patch Changes

- 6e9bd7d: Advance in lockstep with `@yolk-sdk/agent`, whose providers now fail a returned tool call with an empty or padded id or name as a typed `invalid_response` instead of a defect, and `@yolk-sdk/vercel-workflows`, whose `TestWorkflowWorld` now stores step errors through the platform's serializer and records unstorable ones in `inspect(runId).unstorableStepErrors`. These packages have no direct changes in this release.
- Updated dependencies [59c9747]
  - @yolk-sdk/agent@0.1.0-canary.131

## 0.1.0-canary.130

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.130

## 0.1.0-canary.129

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.129

## 0.1.0-canary.128

### Patch Changes

- cae5998: Advance in lockstep with `@yolk-sdk/connectors`, which adds Microsoft Teams chats, channels, meeting lookup and transcripts to `@yolk-sdk/connectors/microsoft`. These packages have no direct changes in this release.
- Updated dependencies [cae5998]
  - @yolk-sdk/agent@0.1.0-canary.128

## 0.1.0-canary.127

### Patch Changes

- 5a12835: Advance in lockstep with `@yolk-sdk/connectors`, which adds SharePoint site search, site drive listing and sharing-link resolution to `@yolk-sdk/connectors/microsoft`. These packages have no direct changes in this release.
- Updated dependencies [5a12835]
  - @yolk-sdk/agent@0.1.0-canary.127

## 0.1.0-canary.126

### Patch Changes

- 74c1fe5: Advance in lockstep with `@yolk-sdk/agent`, `@yolk-sdk/codemode`, `@yolk-sdk/mcp` and `@yolk-sdk/connectors`, which adopt typed tool results (ADR 0013); `@yolk-sdk/connectors` also adds the Kie connector. These packages have no direct changes in this release.
- Updated dependencies [bcb26c8]
  - @yolk-sdk/agent@0.1.0-canary.126

## 0.1.0-canary.125

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.125

## 0.1.0-canary.124

### Patch Changes

- 6a1c1d4: Upgrade the coordinated Effect runtime and platform dependencies to Effect 4.1.2. Hosts must use the matching Effect version, and adopt Effect 4.1's own breaking changes where their code uses the affected APIs (`effect/Crypto`, `HttpClientRequest.method` as `string`, `KeyValueStore`, `FileSystem.make`, `ChildProcess` templates, `McpServer` registrations). `@effect/platform-node` 4.1 requires `ws` ^8.22.1; dedupe `ws` if a Workflow build reports duplicate step ids.

  Tool JSON Schemas generated from Effect schemas are flatter: Effect 4.1 merges a nested `anyOf` into its parent and no longer duplicates a named definition used by both a required and an optional property. What a schema admits is unchanged, and the `yolk:null-means-omitted` marker still tells the codec-added `null` from a `Schema.NullOr` `null`. Hosts that list tools over MCP serve changed tool schemas once, so grants keyed on a tool snapshot digest return to their default for the affected tools.

- Updated dependencies [6a1c1d4]
- Updated dependencies [4f6cd82]
  - @yolk-sdk/agent@0.1.0-canary.124

## 0.1.0-canary.123

### Patch Changes

- Updated dependencies [fc21cd8]
  - @yolk-sdk/agent@0.1.0-canary.123

## 0.1.0-canary.122

### Patch Changes

- 6d9787f: Advance in lockstep with `@yolk-sdk/connectors`, whose action inputs now advertise only finite numbers (integer counts and page sizes of at least 1, some with upper bounds, and finite GitHub issue-field numbers and Fortnox nullable amounts). These packages have no direct changes in this release.
- Updated dependencies [6d9787f]
  - @yolk-sdk/agent@0.1.0-canary.122

## 0.1.0-canary.121

### Patch Changes

- 59d338d: Advance in lockstep with `@yolk-sdk/mcp`, whose `makeMcpToolServer().handleHttpRequest` now finishes every exchange before it returns, so no tool call runs after the caller's scope has closed. These packages have no direct changes in this release.
- Updated dependencies [59d338d]
  - @yolk-sdk/agent@0.1.0-canary.121

## 0.1.0-canary.120

### Patch Changes

- 79595fc: Advance in lockstep with `@yolk-sdk/agent`, which now shows Claude (compatibility mode) the real type of `Schema.optional` tool params instead of an unconstrained value. These packages have no direct changes in this release.
- Updated dependencies [a9eee1b]
  - @yolk-sdk/agent@0.1.0-canary.120

## 0.1.0-canary.119

### Patch Changes

- Updated dependencies [67cfa52]
  - @yolk-sdk/agent@0.1.0-canary.119

## 0.1.0-canary.118

### Patch Changes

- f7f6d58: Republish every public package in lockstep after an incomplete `0.1.0-canary.117` publish: npm held `@yolk-sdk/extractors@0.1.0-canary.117`, so `@yolk-sdk/extractors`, `@yolk-sdk/pool`, `@yolk-sdk/sandbox` and `@yolk-sdk/vercel-workflows` were never published at that version. This release contains no implementation changes beyond `0.1.0-canary.117`; install this version (with all `@yolk-sdk/*` packages on it) instead of `0.1.0-canary.117`.
- Updated dependencies [f7f6d58]
  - @yolk-sdk/agent@0.1.0-canary.118

## 0.1.0-canary.117

### Patch Changes

- 47827d8: Advance unchanged public packages in lockstep with the `@yolk-sdk/connectors` fix for email attachments above ~3 MB (the attachment base64 is no longer pattern-checked) and the one-copy byte decoding and new `base64ToBytes` in `@yolk-sdk/agent`. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [190c928]
  - @yolk-sdk/agent@0.1.0-canary.117

## 0.1.0-canary.116

### Patch Changes

- 02953b4: Upgrade the coordinated Effect runtime and platform dependencies to Effect 4.0.5. Hosts must use the matching Effect version.

  Effect 4.0.5 drops a typed failure when an interruption skipped its recovery handler, so a connector conformance run interrupted while a case's cleanup fails, a write's outcome is unknown, or a cleanup is refused now ends interrupt-only instead of with the case's error. The problem still reaches `ConformanceCleanupReporter`. See the migration guide.

- Updated dependencies [02953b4]
- Updated dependencies [995762e]
  - @yolk-sdk/agent@0.1.0-canary.116

## 0.1.0-canary.115

### Patch Changes

- e662c70: Advance unchanged public packages in lockstep with `@yolk-sdk/agent`, which now reports one typed `AgentStatus` per run and per subagent (ADR 0010). These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [5f08b0f]
  - @yolk-sdk/agent@0.1.0-canary.115

## 0.1.0-canary.114

### Patch Changes

- e2de782: Advance unchanged public packages in lockstep with the file claim check (ADR 0009): agents move
  files between tools by `fileId`, and the new `@yolk-sdk/files` package provides the object-storage
  file store and file tools. These packages have no direct implementation changes in this release;
  keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [fddf4a6]
  - @yolk-sdk/agent@0.1.0-canary.114

## 0.1.0-canary.113

### Patch Changes

- 2b74f9c: Advance unchanged public packages in lockstep with `@yolk-sdk/agent`, which now streams Claude thinking summaries and replays signed thinking. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [67ec15e]
  - @yolk-sdk/agent@0.1.0-canary.113

## 0.1.0-canary.112

### Patch Changes

- Updated dependencies [c3da661]
- Updated dependencies [c3da661]
  - @yolk-sdk/agent@0.1.0-canary.112

## 0.1.0-canary.111

### Patch Changes

- a1e32bb: Advance unchanged public packages in lockstep with `@yolk-sdk/codemode`, whose description now tells the model to call known tools without searching again. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [a1e32bb]
  - @yolk-sdk/agent@0.1.0-canary.111

## 0.1.0-canary.110

### Patch Changes

- 47e7fb3: Advance unchanged public packages in lockstep with `@yolk-sdk/codemode`, whose `searchTools` hits now include each tool's call signature. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [47e7fb3]
  - @yolk-sdk/agent@0.1.0-canary.110

## 0.1.0-canary.109

### Patch Changes

- 8bb8c83: Advance unchanged public packages in lockstep with the `@yolk-sdk/codemode` fix that makes every stageable tool searchable and describable from code mode scripts, including model-callable and deferred ones. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [8bb8c83]
  - @yolk-sdk/agent@0.1.0-canary.109

## 0.1.0-canary.108

### Patch Changes

- 013b918: Advance unchanged public packages in lockstep with tool exposure and catalog instructions in `@yolk-sdk/agent` and `@yolk-sdk/codemode` (ADR 0007: deferred tool loading with `tool_search`, stage-only tools, the code mode catalog as a host instruction), deferred loading through `@yolk-sdk/mcp` and `@yolk-sdk/connectors` exposure, and the Claude Code 2.1.299 identity in `@yolk-sdk/agent`. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [013b918]
- Updated dependencies [3e34c1b]
- Updated dependencies [013b918]
- Updated dependencies [013b918]
  - @yolk-sdk/agent@0.1.0-canary.108

## 0.1.0-canary.107

### Patch Changes

- d3c2f98: Advance unchanged public packages in lockstep with the Fortnox Developer Portal scopes in `@yolk-sdk/connectors` (91 actions across the article, price, costcenter, payment, offer, print, inbox, settings, and profile scopes), the matching `@yolk-sdk/emulators` Fortnox read routes, and provider prompt caching in `@yolk-sdk/agent` (ADR 0008). These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [8972e3c]
  - @yolk-sdk/agent@0.1.0-canary.107

## 0.1.0-canary.106

### Patch Changes

- Updated dependencies [1cc86e7]
  - @yolk-sdk/agent@0.1.0-canary.106

## 0.1.0-canary.105

### Patch Changes

- c1b73d3: Advance unchanged public packages in lockstep with Gmail draft attachments in `@yolk-sdk/connectors` (optional `attachments` on `gmail.draft_compose`, `gmail.draft_update`, and `gmail.draft_reply`) and the matching `@yolk-sdk/emulators` README note: the Google emulator does not emulate the Gmail draft media upload, so a draft with attachments answers its unrecognised 400. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [c1b73d3]
  - @yolk-sdk/agent@0.1.0-canary.105

## 0.1.0-canary.104

### Patch Changes

- 31b7e48: Advance unchanged public packages in lockstep with tool change previews in `@yolk-sdk/agent` (one before → after preview for approval-gated calls, shown on direct approvals and staged plan reviews). These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [d5d557e]
  - @yolk-sdk/agent@0.1.0-canary.104

## 0.1.0-canary.103

### Patch Changes

- 1d51430: Advance unchanged public packages in lockstep with staged tool plans in `@yolk-sdk/agent` and `@yolk-sdk/codemode` (code mode scripts stage approval-gated tool calls that a person reviews once before they are applied). These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [e4ca456]
  - @yolk-sdk/agent@0.1.0-canary.103

## 0.1.0-canary.102

### Patch Changes

- b3584f5: Advance unchanged public packages in lockstep with the Gmail draft `multipart/alternative` bodies, the optional draft `contentType`, and the `gmail.get_thread` decoding fix in `@yolk-sdk/connectors`, and the matching Google emulator draft MIME in `@yolk-sdk/emulators`. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [b3584f5]
  - @yolk-sdk/agent@0.1.0-canary.102

## 0.1.0-canary.101

### Patch Changes

- 6afe855: Advance unchanged public packages in lockstep with the `gmail.list_threads` thread listing and `metadataHeaders` selections in `@yolk-sdk/connectors` and the matching Google emulator support in `@yolk-sdk/emulators`. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [6afe855]
  - @yolk-sdk/agent@0.1.0-canary.101

## 0.1.0-canary.100

### Patch Changes

- 36620a8: Advance unchanged public packages in lockstep with the Google Calendar `sendUpdates` support in `@yolk-sdk/connectors`. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [36620a8]
  - @yolk-sdk/agent@0.1.0-canary.100

## 0.1.0-canary.99

### Patch Changes

- ee80a4a: Advance unchanged public packages in lockstep with the durable tool-call ledger in `@yolk-sdk/agent` and `@yolk-sdk/codemode`, the at-least-once tool step guidance in `@yolk-sdk/vercel-workflows`, and the README updates in `@yolk-sdk/extractors`. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [c248eb0]
  - @yolk-sdk/agent@0.1.0-canary.99

## 0.1.0-canary.98

### Patch Changes

- def9f9c: Advance unchanged public packages in lockstep with the new `@yolk-sdk/extractors` package. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [def9f9c]
  - @yolk-sdk/agent@0.1.0-canary.98

## 0.1.0-canary.97

### Minor Changes

- b5c2b69: Upgrade the coordinated Effect runtime and platform dependencies to the stable Effect 4.0.0 release. Hosts must use the matching Effect version.

  Effect 4.0.0 removes the `effect/unstable/*` entrypoints: import from `effect/http`, `effect/socket`, `effect/sql`, `effect/process` and the other `effect/<area>` paths, and take `Arbitrary` from `effect`. The former `effect/Encoding` module is split into `effect/encoding/*` (for example `Base64.encode` from `effect/encoding/Base64`).

  Effect 4.0.0 exports `Schema.isPattern` to JSON Schema only when the regex flags are `u` (optionally with `d`, `g` or `y`; not `v`, and not `u` with `i`, `m` or `s`). Yolk's connector, emulator and conformance patterns now use `u`, so connector tool parameters keep their model-visible `pattern` hints with unchanged runtime validation; the Fortnox identifier pattern is advertised as its equivalent BMP-only character class. Add `u` to `Schema.isPattern` regexes in host tool parameter schemas to keep their patterns. String `Schema.isMinLength(n)` and the `Schema.isBetweenLength` minimum (n ≥ 2) are now advertised as `minLength: ceil(n / 2)`. See the migration guide.

### Patch Changes

- Updated dependencies [b5c2b69]
- Updated dependencies [4f24fe8]
  - @yolk-sdk/agent@0.1.0-canary.97

## 0.1.0-canary.96

### Patch Changes

- 23c322c: Advance unchanged public packages in lockstep with the new `@yolk-sdk/codemode` package, the new experimental `@yolk-sdk/conformance` and `@yolk-sdk/emulators` packages, classifier models and the code mode tool contract in `@yolk-sdk/agent`, and the new conformance subpaths in `@yolk-sdk/agent`, `@yolk-sdk/connectors`, and `@yolk-sdk/mcp`. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [367aceb]
- Updated dependencies [367aceb]
- Updated dependencies [367aceb]
- Updated dependencies [0ce9c3e]
- Updated dependencies [00904fd]
- Updated dependencies [425c172]
- Updated dependencies [9f7aba3]
- Updated dependencies [ccc64a3]
- Updated dependencies [6d3b497]
- Updated dependencies [9ff96b8]
- Updated dependencies [0c58a89]
- Updated dependencies [92f016f]
  - @yolk-sdk/agent@0.1.0-canary.96

## 0.1.0-canary.95

### Patch Changes

- 8d919b4: Advance unchanged public packages in lockstep with Gmail multipart sending and host-only Outlook draft attachment uploads in the connectors package. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [8d919b4]
  - @yolk-sdk/agent@0.1.0-canary.95

## 0.1.0-canary.94

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.94

## 0.1.0-canary.93

### Patch Changes

- @yolk-sdk/agent@0.1.0-canary.93

## 0.1.0-canary.92

### Patch Changes

- 7bc4f70: Advance unchanged public packages in lockstep with the new GitHub connector at `@yolk-sdk/connectors/github`. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [7bc4f70]
  - @yolk-sdk/agent@0.1.0-canary.92

## 0.1.0-canary.91

### Patch Changes

- bd61ed3: Advance unchanged public packages in lockstep with OpenAI-compatible tool-result attachment lowering and connector email Sent-copy plus OneDrive move and copy actions. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [b9c5610]
  - @yolk-sdk/agent@0.1.0-canary.91

## 0.1.0-canary.90

### Patch Changes

- 76d6c5c: Advance unchanged public packages in lockstep with native PDF attachment lowering in the agent package and Fortnox customer and invoice writes in the connectors package. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [6c7efcb]
  - @yolk-sdk/agent@0.1.0-canary.90

## 0.1.0-canary.89

### Patch Changes

- 7eab996: Advance unchanged public packages in lockstep with the host-neutral background subagent guidance in the agent package and the Dropbox create-folder response fix in the connectors package. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [4188847]
  - @yolk-sdk/agent@0.1.0-canary.89

## 0.1.0-canary.88

### Patch Changes

- 879f27b: Advance unchanged public packages in lockstep with the portable email batch, filter, and permanent-deletion primitives in the connectors package. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [879f27b]
  - @yolk-sdk/agent@0.1.0-canary.88

## 0.1.0-canary.87

### Patch Changes

- 30f73f0: Advance unchanged public packages in lockstep with the reviewed-email submission primitives in the connectors package. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [30f73f0]
  - @yolk-sdk/agent@0.1.0-canary.87

## 0.1.0-canary.86

### Patch Changes

- c8d74d8: Match action-backed interaction responses to their original request and tool-call IDs when resuming a paused run through the harness HITL helpers. Hosts still own authentication and immutable acceptance before executing the selected action.
- Updated dependencies [275d402]
  - @yolk-sdk/agent@0.1.0-canary.86

## 0.1.0-canary.85

### Patch Changes

- 979db9e: Advance unchanged public packages in lockstep with the generic-email label, flag, move, and header additions. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [979db9e]
  - @yolk-sdk/agent@0.1.0-canary.85

## 0.1.0-canary.84

### Patch Changes

- Advance unchanged public packages in lockstep with the agent's normalized reasoning parsing fix for OpenAI-compatible chat completions. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [a627921]
  - @yolk-sdk/agent@0.1.0-canary.84

## 0.1.0-canary.83

### Patch Changes

- Advance unchanged public packages in lockstep with the agent's Vercel AI Gateway DeepSeek thinking-parameter fix. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [245e0b0]
  - @yolk-sdk/agent@0.1.0-canary.83

## 0.1.0-canary.82

### Patch Changes

- 79a074a: Add schema-backed typed input interactions through the existing HITL lifecycle. `makeInputTool`
  keeps original call/response validators server-side while serializable descriptors identify app-owned
  renderers. Hosts pass resolved input handlers to loop/runtime configs; input requests support submit,
  cancel, validation correction, and first-valid-response replay without authorizing actions.

  Preserve question compatibility, add HTTP/WebSocket and headless React input submission/projection,
  and match input responses in harness outcomes. Input tools reject approval/background policy and
  direct execution; voice remains approvals-only. React waits for server acceptance before creating
  replayable results, including across failed submissions and pending-state hydration.

- Updated dependencies [16fa58c]
- Updated dependencies [79a074a]
  - @yolk-sdk/agent@0.1.0-canary.82

## 0.1.0-canary.81

### Patch Changes

- 0fae398: Advance the unchanged public packages in lockstep with the agent chat-stream diagnostics and Microsoft Outlook connector fixes. These packages have no direct implementation changes in this release; keep all `@yolk-sdk/*` dependencies on the same canary version.
- Updated dependencies [9f85933]
  - @yolk-sdk/agent@0.1.0-canary.81

## 0.1.0-canary.80

### Patch Changes

- Updated dependencies [82c3cad]
- Updated dependencies [df007e7]
- Updated dependencies [b3acb64]
  - @yolk-sdk/agent@0.1.0-canary.80

## 0.1.0-canary.79

### Minor Changes

- 746648a: Introduce selected branded identities while preserving string wire representations. This is a breaking pre-1.0 TypeScript API migration for hosts constructing the affected inputs or implementing adapters.

  - Knowledge scope/document references use `KnowledgeScopeId` and `KnowledgeDocumentId` from `@yolk-sdk/knowledge/documents`, including store, chunking, ingestion, and search contracts. Decode external/persisted IDs with their schemas; construct trusted constants with `.make`.
  - Harness Inbox/Driver lifecycle contracts distinguish `DrainToken` and `ParkGeneration` from `@yolk-sdk/harness/inbox`. Forward live returned values. These brands deliberately accept arbitrary strings and do not replace freshness, instance, or run-ownership checks.
  - Sandbox `normalizeWorkspaceCwd` returns `NormalizedWorkspaceCwd`, exported from the root. Raw command cwd inputs remain strings; normalization preserves directory-name whitespace and proves lexical shape only, not filesystem confinement.
  - Fortnox file discovery uses canonical `FortnoxGivenNumber` in both input and metadata; nonnumeric metadata is rejected. Invoice previews require `FortnoxDocumentNumber` and share invoice-read validation plus URL encoding rather than archive-ID restrictions. Archive IDs remain strings.
  - `defineAction` returns additive `TypedConnectorAction` with `executeTyped`, accepting and validating decoded input without replaying wire transforms, and retaining output types. Existing dynamic `execute`/`invoke` paths remain compatible. Implementations still validate external output data.

  Brands do not establish authorization or ownership. No database schema migration or agent-protocol ID changes are required.

### Patch Changes

- 3c243ee: Align all public SDK packages for the Go Responses replay fix and the branded-identity TypeScript migration. MCP and Vercel Workflows have no direct API or runtime changes in this release; they advance with the fixed SDK package group.
- Updated dependencies [3c243ee]
- Updated dependencies [2ab26c7]
  - @yolk-sdk/agent@0.1.0-canary.79

## 0.1.0-canary.78

### Minor Changes

- 5ff44d6: Export canonical tagged constructors on existing subpaths: `PlainHitlResponse` and `RuntimeRequest` values, React chat ADTs, harness inbox/outcome/`StopDecision` companions, knowledge source/scope `.make`, and workflow `WorkflowStepResult` / `VercelAgentWorkflowRunResult`.

  `Data.taggedEnum` values are plain objects with `_tag` last, not Equal/Hash classes. Prefer constructors over handwritten `{ _tag }` objects and omit absent optionals.

- 5ff44d6: Upgrade the coordinated Effect runtime and platform dependencies to 4.0.0-rc.115. Hosts must use the matching Effect version.

  Adopt rc.115 schema-order construction, including `_tag` first: JSON field values and optional presence remain unchanged, but serialized property order can change. Schema errors now use the rc.115 native Error/SchemaIssue representation. Preserve strict Calendar boundary validation, closed empty tool schemas, portable custom JSON Schema output, and explicit WebSocket close semantics.

  Contributor property tests use native Effect arbitraries and Vitest 5. See the migration guide for API replacements and JSON Schema definition-name changes.

- 5ff44d6: **Breaking type imports** (runtime and wire unchanged; no compatibility aliases):

  - `LoopConfigShape` → `LoopConfigSettings` from `@yolk-sdk/agent/loop`
  - `RunStoreShape` → `RunStoreApi` from `@yolk-sdk/harness/store`
  - `InboxShape` → `InboxApi` from `@yolk-sdk/harness/inbox`
  - `DriverShape` → `DriverApi` from `@yolk-sdk/harness/driver`

  ```ts
  import type { LoopConfigSettings } from '@yolk-sdk/agent/loop'
  import type { RunStoreApi } from '@yolk-sdk/harness/store'
  import type { InboxApi } from '@yolk-sdk/harness/inbox'
  import type { DriverApi } from '@yolk-sdk/harness/driver'
  ```

### Patch Changes

- 5ff44d6: Move service construction into owning static layer factories (`RunStore.inMemoryLayer`/`snapshotLayer`, `Inbox.layer`, `RunCoordinator.layer`, `Driver.layer`) with the public `make*` factories delegating; model step outcomes with `Data.taggedEnum` constructors.
- Updated dependencies [5ff44d6]
- Updated dependencies [5ff44d6]
- Updated dependencies [00e4d60]
- Updated dependencies [5ff44d6]
- Updated dependencies [5ff44d6]
- Updated dependencies [5ff44d6]
- Updated dependencies [5ff44d6]
- Updated dependencies [5ff44d6]
- Updated dependencies [5ff44d6]
- Updated dependencies [5ff44d6]
- Updated dependencies [5ff44d6]
- Updated dependencies [5ff44d6]
  - @yolk-sdk/agent@0.1.0-canary.78

## 0.1.0-canary.77

### Minor Changes

- 0b008d8: Add `@yolk-sdk/harness` with a process-local run coordinator, RunStore/Inbox/Driver contracts, in-memory driver, snapshot Durable Object claim driver, inbox admit, bounded claim resume, and loop step outcomes.
- 0ef7acd: Add Inbox/Driver HITL pause, resume, and user-stop on the existing coordinator, with payload-free park tokens and outcome protocol-match helpers. Memory Inbox waiting state is process-local, including Durable Object snapshot-claim factories.

  Canary API tightening: `Inbox.takePromotable(runId, scope, drainToken)` requires the live drain token (same explicit-token rule as `park`) and checks ownership atomically with dequeue. Missing, empty, inactive, stale, or wrong-run tokens do not take an item. There is no optional/unchecked take. `beginDrain(runId, scope)` and `wakeIfUnblocked(runId, scope, wake)` record/consume scope-aware pending intent; input subsumes steer, and a steer drain does not consume a later input wake.

- 4198aa7: Admit in-process restart recovery through the existing Inbox gate with current-key eligibility, a validated finite resume budget, and host-owned HITL re-parking via Driver.run/pause.

  Optional factory configuration remains forwardable (`options?: DriverLayerOptions`). Omitted or explicit `undefined` `maxResumeAttempts` stays infallible (`E = never`); a numeric or `number | undefined` config types `InvalidMaxResumeAttempts`.

  `resumeSuspended` is an explicit finite sweep: serialize concurrent calls, recheck live claim and coordinator activity at admission, charge or exhaust before granting pending input, and never wait for drain settlement while holding that gate. `Driver.stop` captures `terminalStop` under that same Inbox `invalidate` gate so a stale Idle receipt cannot release a live recovered owner's claim. Invalid `maxResumeAttempts` fails Layer init. Automatic failed-start settlement does not release a prior or unacquired claim. Explicit user interruption or `Driver.stop` still releases an existing leftover claim after that owner has actually settled. Wake/resume schedule work; awaitIdle is quiescence; run observes failures. Persisted partial HITL responses are re-admitted only against a fresh park.

- 7827908: Classify one model-turn attempt into Compacted, Retry, Continue, and RecoverFull without adding an outer retry loop; configured loop/provider retries still apply.

  `attemptModelTurn` isolates state per Effect execution. Incomplete streams recover only via kernel `responseIssue: 'missing_done'`. Continue keeps partial text/reasoning/completed calls without new IDs or tool execution. Durable overflow compact is persist-then-retry through `overflowCompactionAttempt` (once per logical step). Sink, compact, Abort, and mixed defect/interrupt Causes are not classified as provider failures. Hosts that own physical-attempt scheduling should use `LoopConfig.maxRetries: 0` and skip retry decorators.

### Patch Changes

- 6b9c60b: Release all seven public packages together.

  This canary introduces `@yolk-sdk/harness` run lifecycle and related agent loop composition, collection, Codex missing-final-output, and overflow-after-output changes. `@yolk-sdk/connectors`, `@yolk-sdk/knowledge`, `@yolk-sdk/mcp`, `@yolk-sdk/sandbox`, and `@yolk-sdk/vercel-workflows` are unchanged except for lockstep compatibility.

- 7827908: Publish snapshot RunStore claims only after durable save succeeds. Tool-batch Completed now continues when tools executed; pending HITL still fences mixed execution.
- 4198aa7: Acknowledge Coordinator interruption when the interruption-request fiber is joined: that receipt means the stop was delivered, not that the owner has settled. LiveStopping reuses the same outstanding request. Explicit whole `undefined` factory options keep `E = never`.
- 4e2099f: Carry Coordinator settlement as a successful `Exit` payload and flatten it at public waiters so interruption can reach every observer on Effect 4.0.0-beta.80. This does not globally fix native `Deferred.done`.
- Updated dependencies [978ea8f]
- Updated dependencies [978ea8f]
- Updated dependencies [7827908]
- Updated dependencies [6b9c60b]
  - @yolk-sdk/agent@0.1.0-canary.77
