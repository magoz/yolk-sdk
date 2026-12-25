# Saved names

Status: accepted.

## Context

Yolk's events, chat state and session events are saved by hosts and sent to open browser tabs. Their
names in code were also their names in JSON, so some code wrote them with a plain `JSON.stringify`
and some stored the objects as they were. That works only while both names are the same.

The loop's words are about to change in code: a model call becomes a step, a run becomes a turn, and
a user's message with its answer becomes a round. Changing what is saved as well would need every
host to migrate stored sessions, and a rollback would no longer read what the new version wrote.

## Decision

- What is saved or sent keeps its names for good. Code may use other names; the Schema maps them.
- Everything Yolk saves or sends goes through its Schema's encode, and everything it reads through
  its decode. `writeDurableAgentEvent` therefore requires `encode`, so the compiler finds each
  caller. The client encodes its requests the same way.
- State without a Schema keeps its names in code, because nothing can map them: the Workflow step
  inputs and results (`SerializableWorkflowState` and the step types beside it), the names inside a
  tool result's `structuredContent` (`subagent_run_id`, `parent_run_id`), the attributes of a note's
  tag (`in_reply_to_run`), and the formats of event ids and ledger keys.
- `packages/agent/test/saved-names/recorded/` holds what canary.196 saved: every event with only its
  required fields and with all of them, a run that pauses and resumes, the chat states it folds
  into, and every saved name that uses the loop's words, read from the exported Schemas. Tests read
  each one and write it back. `packages/vercel-workflows/test/saved-names.test.ts` does the same for
  Workflow state. Recorded lines are only ever added, never edited or regenerated.

Rejected: writing new names and reading both. Old tabs and rolled-back servers would meet names they
do not know, and stored data would hold two spellings for good.

## Consequences

- Encoding accepts only values made by the Schema classes. A plain object typed like a message,
  which the client used to send as it was, now fails with `AgentTransportError`.
- The recorded files show that names are kept, not that every host encodes. Hosts that write events
  themselves use `Schema.encodeEffect(AgentEvent)`.
