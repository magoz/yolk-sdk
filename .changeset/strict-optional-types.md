---
'@yolk-sdk/agent': minor
'@yolk-sdk/codemode': minor
'@yolk-sdk/conformance': minor
'@yolk-sdk/connectors': minor
'@yolk-sdk/emulators': minor
'@yolk-sdk/extractors': minor
'@yolk-sdk/files': minor
'@yolk-sdk/harness': minor
'@yolk-sdk/knowledge': minor
'@yolk-sdk/mcp': minor
'@yolk-sdk/sandbox': minor
'@yolk-sdk/vercel-workflows': minor
---

Optional fields that accept `undefined` now say so in their type (`field?: T | undefined`). The packages compile with `exactOptionalPropertyTypes` and `noUncheckedIndexedAccess`, as most hosts do, so a type that breaks under them fails here first.

- A host that compiles with `exactOptionalPropertyTypes` can pass `undefined` for these fields. Where it copies such a field into its own type, that type needs `| undefined` too, or the field left out.
- `@yolk-sdk/sandbox`: options that are not set are left out of the Vercel SDK's `Sandbox.create` call. They were passed as `undefined`.

Breaking API: `Incompatible type: @yolk-sdk/agent/chat: AgentExecution`
Breaking API: `Incompatible type: @yolk-sdk/agent/client: AgentExecution`
Breaking API: `Incompatible type: @yolk-sdk/agent/tools: MakeInputToolOptions`
Breaking API: `Incompatible type: @yolk-sdk/agent/tools: MakeInteractionToolOptions`
Breaking API: `Incompatible type: @yolk-sdk/agent/tools: MakeContentToolOptions`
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
