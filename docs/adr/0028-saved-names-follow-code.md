# Saved names follow code

Status: accepted. Supersedes [ADR 0026](0026-saved-names.md) (saved names).

## Context

ADR 0026 kept what is saved and sent under its old names while code took the words of
[ADR 0027](0027-step-turn-round.md). One release later the cost was clear. `turn` meant a step in
JSON and the agent's response in code. A Schema mapped some names, and the state without one (tool
results, note tags, Workflow state) kept the old words in code as well. Every reader of a log, a
query or a prompt had to know both vocabularies, for good.

Few hosts store Yolk's data today, and each can convert it once. That gets harder with every
release.

## Decision

- A name is the same in code and in JSON. No Schema maps one name to another. What a host stores is
  what the types say.
- That holds for what has no Schema too: a subagent result's `structuredContent`, the attributes of
  a note's tag, id formats, abort reasons, error texts, and the Workflow loop's step inputs, step
  results and run results. The table is below.
- No code reads the old format. There is no fallback, no alias and no union of both.
- `@yolk-sdk/agent/convert-saved-names` converts what canary.196 and canary.197 saved, for a host's
  migration. It is pure, takes and returns JSON, and no Yolk code imports it (a package boundary
  rule). It goes by tag and position, never by a key alone: a tool's own `turn` is not ours. It
  refuses a value that already has the new names, or is neither format, with a
  `SavedNamesConversionError` that says where and never holds the value.
- A tool's `structuredContent` has no tag and no fixed position, so a subagent's result is told
  apart by what the SDK itself asks of one: the id `subagent:<call id>` of the call it answers, with
  the `type` of an acceptance (and its `status`) or an observation, or with every field of a
  finished result. Under an id the host chose, a finished result also needs the text Yolk puts
  around it. An observation's nested result follows the same rule. What does not meet it stays byte
  for byte, and a provider's own tool result is never looked at, because Yolk makes subagent results
  for host calls only. In a chat its part looks like a host's, so the message's `role` decides: the
  chat puts a host's result part in a `system` message, a provider's in the `assistant` message. A
  host that knows better says so per content (`isSubagentContent`: Yolk's, or not); the conversion
  does not guess, because a wrong rename damages a tool's data and a missed one can still be found.
- `workflow_run_id` in what the agent package makes for a subagent is renamed too, though it is not
  one of the three words: only a Workflow host has a Workflow run there, and others stored a
  session's or a link's id under it. It is `host_run_id`.
- What was saved keeps its content. Ids stay (`turn-0` stays the id of a stored round), and so does
  text a model read, such as `parent_run_id=…` in a subagent's acknowledgement.
- What is saved or sent still goes through its Schema's encode, never a plain `JSON.stringify`: the
  chat's sets and options have a JSON form of their own, and an invalid value fails where it is
  written. `writeDurableAgentEvent` still requires `encode`.
- The Workflow loop checks the shape of every step result before it reads it, because the platform
  returns what an earlier deployment saved and no Schema decodes it. A result whose fields are not
  what its type says fails its step (`ModelStepFailed`, `ToolBatchStepFailed`) and is not retried.
  The check knows no old name. Before it, a result without `step` made the loop count from `NaN` and
  complete.
- `AgentClientState` (`@yolk-sdk/agent/client`) is still not a saved format. It has no Schema, and
  its names can change in any release.

| Old                                                                                         | New                                                                                               | Where                                                                 |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `TurnStart`, `TurnEnd`                                                                      | `StepStart`, `StepEnd`                                                                            | event tags                                                            |
| `turn`                                                                                      | `step`                                                                                            | those two, `LLMStreamStart`, `LLMStreamEnd`                           |
| `turns`                                                                                     | `steps`                                                                                           | `AgentEnd`, `AgentAwaitingInput`                                      |
| `executionTurn`                                                                             | `executionStep`                                                                                   | every event, the sequencer's too                                      |
| `max_turns`                                                                                 | `max_steps`                                                                                       | `abortReason`                                                         |
| `subagentRunId`                                                                             | `subagentTurnId`                                                                                  | `SubagentStarted`, `SubagentCompleted`, status entries                |
| `parentRunId`                                                                               | `parentTurnId`                                                                                    | a note's `from` (`Subagent`) and `inReplyTo`                          |
| `RunStarted`, `RunCompleted`, `RunAwaitingInput`, `RunFailed`, `RunInterrupted` and `runId` | `TurnStarted`, `TurnCompleted`, `TurnAwaitingInput`, `TurnFailed`, `TurnInterrupted` and `turnId` | runtime session events                                                |
| `TurnDeleted`, `turnStartMessageId`                                                         | `RoundDeleted`, `roundStartMessageId`                                                             | chat session events                                                   |
| `turnId`                                                                                    | `roundId`                                                                                         | chat messages                                                         |
| `turnStart` with `turn`, `run`, `hasRunOutput`                                              | `stepStart` with `step`, `turn`, `hasTurnOutput`                                                  | chat state and projection                                             |
| `closedThroughTurn`, `turn`                                                                 | `closedThroughStep`, `step`                                                                       | chat executions                                                       |
| `subagent_run_id`, `turns`                                                                  | `subagent_turn_id`, `steps`                                                                       | `structuredContent` of a subagent's result                            |
| `parent_run_id`                                                                             | `parent_turn_id`                                                                                  | the same, accepted and observed, and the acceptance's text            |
| `workflow_run_id`                                                                           | `host_run_id`                                                                                     | the same, accepted and observed: the host's id of what runs the child |
| `in_reply_to_run`                                                                           | `in_reply_to_turn`                                                                                | a note's tag                                                          |
| `turn-0`, `error-turn`, `draft-user-turn`, `draft-assistant-turn`                           | `round-0`, `error-round`, `draft-user-round`, `draft-assistant-round`                             | new round ids of the chat                                             |
| `Agent run …`, `Invalid agent run …`, `missing_run_id`                                      | `Agent turn …`, `Invalid agent turn …`, `missing_turn_id`                                         | error texts and a transport cause                                     |
| `turn`, `turns`, `maxTurns`, `MaxTurnsExceeded`, `exceeded max turns`                       | `step`, `steps`, `maxSteps`, `MaxStepsExceeded`, `exceeded max steps`                             | the Workflow loop's state, step inputs and results                    |

These stay, because they mean something else:

| Name                                                                              | Whose word it is                                                |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `x-workflow-run-id`, `VercelAgentWorkflowRunResult`, a host's own `workflowRunId` | Workflow's run                                                  |
| `wf_run`, `run_id`, `run:args`, `journal:step:…`, `wf_hook_run`                   | Workflow's run and step, in the Cloudflare runtime's SQLite     |
| `runId`, `harness-run-store`, `DurableRunStoreSnapshot`                           | the harness's run: the key a host claims, often a whole session |
| `AgentToolRun`, `toolRuns`, `not_run`                                             | a tool run, and the verb                                        |
| `turnToolCalls`, `turnToolResults`, `turnDetection`                               | a voice turn                                                    |
| `streamId:step:sequence` event ids, `subagent:<call id>`, tool ledger keys        | no word of the loop in the format                               |

## Why not keep both

Reading both formats would let hosts skip the conversion, and would keep the old words in the code
for as long as anyone has old data. Worse, some names changed meaning: `turnId` was a chat message's
round and is a session event's turn, and `turn` in a chat's step start was a number and is a mark.
Code that reads both has to guess which one it holds.

A conversion inside the runtime, on read, is the same thing with a delay: a store would hold both
formats until every value had been read.

## What a host must do

1. Let running turns and Workflow runs end, or cancel them, Workflow runs that wait for a person
   too. The platform holds their state, so nothing here converts it. A run that goes on under the
   new code fails at the first result saved before, with an error that says to start it again. A
   paused turn that the host stores itself converts and continues.
2. Stop every writer. Back up.
3. Convert each stored value once, with the function for its kind. Record that it is done, in the
   same transaction where the store allows it: a second pass is refused for a value that changed,
   but a value with nothing to rename looks the same before and after.
4. Deploy server and clients together. An open tab of the old version cannot read the new events.
5. There is no rollback without restoring the backup: the old version cannot read the new names.

## Consequences

- Stored data that is not converted fails to decode, except where only optional names changed: an
  old text delta decodes and loses its `executionTurn`, and an empty old chat state its `turnStart`.
  So a missed conversion is not always an error.
- A note is rendered into its tag on every request. A stored conversation with a note that names its
  call's turn is therefore sent with `in_reply_to_turn` where the last request had
  `in_reply_to_run`. Its prompt cache misses once from that note on. Claude also binds replayed
  thinking to what came before it: with `prefixMismatchBehavior: 'drop_block'` it drops that
  thinking, with `'error'` it refuses the request, and without either the account's default decides.
  Hosts that set `'error'` drop the `replay` of the reasoning after such a note when they convert.
- A model that reads an old acknowledgement sees `parent_run_id=…`. A host whose lookup tool took
  `parent_run_id` decides whether its tool still does; Yolk ships no such tool.
- Durable streams the platform keeps (a Workflow run's NDJSON) cannot be rewritten. Turns that ended
  before the upgrade can no longer be replayed from them, only from what the host stored.
- `packages/agent/test/saved-names/recorded/` holds three sets: `canary-196/`, the conversion's
  input, never edited; `converted/`, its output where new code writes something else; and
  `current/`, what the code saves now. A renamed field fails the tests over `current/`, so the next
  rename is a decision too.
- Protocol events stay plain objects (ADR 0027), although nothing maps their keys any more. Making
  them classes again would break hosts a second time for nothing.
- The conversion can be deleted once no host has data from canary.197 or before.
