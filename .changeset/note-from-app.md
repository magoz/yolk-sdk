---
'@yolk-sdk/agent': minor
---

Notes: a fifth sender, `NoteFromApp { id, name }`, for an app of the host's that writes to the agent, such as one whose button the person pressed. Breaking (0.x): `NoteFrom` gains a member (`_tag: 'App'`), so code matching every sender needs a case, and a host reads it before anything writes one (readers before writers, ADR 0023).

Providers lower it as `<app_message from="…" app_id="…">` in a user-role turn, and `noteSourceLabel` names it `App "…" wrote`. The words are the app's, never the person's, and grant nothing: a host whose system prompt names the note tags adds this one.

What changes type is all of one kind: every Schema, type and value that holds a sender takes the fifth.

Breaking API: `Incompatible value: @yolk-sdk/agent/chat: initialAgentChatState`
Breaking API: `Incompatible value: @yolk-sdk/agent/chat: AgentChatEventProjectionStateSchema`
Breaking API: `Incompatible value: @yolk-sdk/agent/chat: AgentChatExecutionOutput`
Breaking API: `Incompatible type: @yolk-sdk/agent/chat: AgentChatExecutionOutput`
Breaking API: `Incompatible value: @yolk-sdk/agent/chat: AgentChatExecutionOutputSchema`
Breaking API: `Incompatible value: @yolk-sdk/agent/chat: AgentChatMessageSchema`
Breaking API: `Incompatible value: @yolk-sdk/agent/chat: AgentChatNoteSchema`
Breaking API: `Incompatible value: @yolk-sdk/agent/chat: AgentChatStateSchema`
Breaking API: `Incompatible type: @yolk-sdk/agent/chat: AgentChatEventProjectionState`
Breaking API: `Incompatible type: @yolk-sdk/agent/chat: AgentChatMessage`
Breaking API: `Incompatible type: @yolk-sdk/agent/chat: AgentChatNote`
Breaking API: `Incompatible type: @yolk-sdk/agent/chat: AgentChatState`
Breaking API: `Incompatible value: @yolk-sdk/agent/chat: AgentChatAction`
Breaking API: `Incompatible type: @yolk-sdk/agent/chat: AgentChatAction`
Breaking API: `Incompatible value: @yolk-sdk/agent/chat: appendProtocolMessage`
Breaking API: `Incompatible value: @yolk-sdk/agent/protocol: NoteFrom`
Breaking API: `Incompatible type: @yolk-sdk/agent/protocol: NoteFrom`
Breaking API: `Incompatible value: @yolk-sdk/agent/react: initialAgentChatState`
Breaking API: `Incompatible value: @yolk-sdk/agent/react: AgentChatEventProjectionStateSchema`
Breaking API: `Incompatible value: @yolk-sdk/agent/react: AgentChatExecutionOutput`
Breaking API: `Incompatible type: @yolk-sdk/agent/react: AgentChatExecutionOutput`
Breaking API: `Incompatible value: @yolk-sdk/agent/react: AgentChatExecutionOutputSchema`
Breaking API: `Incompatible value: @yolk-sdk/agent/react: AgentChatMessageSchema`
Breaking API: `Incompatible value: @yolk-sdk/agent/react: AgentChatNoteSchema`
Breaking API: `Incompatible value: @yolk-sdk/agent/react: AgentChatStateSchema`
Breaking API: `Incompatible type: @yolk-sdk/agent/react: AgentChatEventProjectionState`
Breaking API: `Incompatible type: @yolk-sdk/agent/react: AgentChatMessage`
Breaking API: `Incompatible type: @yolk-sdk/agent/react: AgentChatNote`
Breaking API: `Incompatible type: @yolk-sdk/agent/react: AgentChatState`
Breaking API: `Incompatible value: @yolk-sdk/agent/react: AgentChatAction`
Breaking API: `Incompatible type: @yolk-sdk/agent/react: AgentChatAction`
Breaking API: `Incompatible value: @yolk-sdk/agent/react: appendProtocolMessage`
