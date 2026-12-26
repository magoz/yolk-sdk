# Saved names

Status: superseded by [ADR 0028](0028-saved-names-follow-code.md) (saved names follow code). What is
saved or sent still goes through its Schema's encode; its names are now the ones in code.

## Context

Yolk's events, chat state and session events are saved by hosts and sent to open browser tabs. Their
names in code were also their names in JSON, so some code wrote them with a plain `JSON.stringify`
and some stored the objects as they were. That works only while both names are the same.

The loop's words change in code (ADR 0027): a model call becomes a step, a run becomes a turn, and a
user's message with its answer becomes a round. Changing what is saved as well would need every host
to migrate stored sessions, and a rollback would no longer read what the new version wrote.

## Decision

- What is saved or sent keeps its names for good. Code may use other names; the Schema maps them.
- Events, messages, chat state, session events and requests are encoded through their Schema when
  they are saved or sent, and decoded through it when they are read. `writeDurableAgentEvent`
  therefore requires `encode`, so the compiler finds each caller.
- State without a Schema keeps its names in code, because nothing can map them:
  - the Workflow step inputs, step results and run results (`SerializableWorkflowState` and the
    types beside it), and the SQLite tables and keys of the Workflow runtime on Cloudflare, whose
    run and step are Workflow's own words;
  - the names inside a tool result's `structuredContent` (`subagent_run_id`, `workflow_run_id`,
    `parent_run_id`, `turns`) and the attributes of a note's tag (`in_reply_to_run`);
  - the harness's `DurableRunStoreSnapshot`, storage keys such as `harness-run-store`, and the
    formats of event ids, chat message and round ids (`turn-0`) and ledger keys.
- Error texts keep their words, such as `Agent run aborted: max_turns` and
  `Agent run request failed`: they are saved, and models and hosts read them.
- `AgentClientState` (`@yolk-sdk/agent/client`) is not a saved format. It is what a client holds in
  memory, has no Schema, and its names can change in any release. Hosts that keep a projection keep
  the chat's, which has one.
- `packages/agent/test/saved-names/recorded/` holds what canary.196 saves: every event with only its
  required fields and with all of them, a run that pauses and resumes, the chat states it folds
  into, a chat state from before `executions`, subagent results, and every saved name that uses the
  loop's words, read from the exported Schemas. A name of the loop that is not recorded fails the
  test too, so a renamed field without its mapping fails.
  `packages/vercel-workflows/test/saved-names.test.ts` feeds recorded step results and SQLite rows
  to today's code and compares what it saves. Recorded lines are only ever added, never edited or
  regenerated.

Rejected: writing new names and reading both. Old tabs and rolled-back servers would meet names they
do not know, and stored data would hold two spellings for good.

## Consequences

- The client validates a request's messages before sending it. A plain object of the right form is
  sent as its Schema class would be, its keys in the Schema's order; an invalid one fails with
  `AgentTransportError`.
- The recorded files show that names are kept, not that every host encodes. Hosts that write events
  themselves use `Schema.encodeEffect(AgentEvent)`.
