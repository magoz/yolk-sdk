# Step, turn and round

Status: accepted. Builds on [ADR 0026](0026-saved-names.md) (saved names).

## Context

"Turn" had two meanings. In the loop, the events and the client it was one model call (`TurnStart`,
`maxTurns`). In the chat, deleting a turn removed a person's message with everything that answered
it. The agent's whole response had a third name, run. Hosts with several people in one conversation
need a word for each of the three.

## Decision

- A **step** is one model call and the tool calls it makes. A **turn** is the agent's whole
  response, from its start until it ends, fails or is stopped; it can hold many steps. A **round**
  is a person's message with the turns that answer it.
- Code uses these words. What is saved or sent keeps its names (ADR 0026): `StepStart` is saved as
  `TurnStart`, its `step` as `turn`, `steps` as `turns`, `executionStep` as `executionTurn`,
  `max_steps` as `max_turns`, and the chat state's `stepStart` as `turnStart`. `TurnStarted` and the
  other runtime session events are saved as `RunStarted` and so on, their `turnId` as `runId`,
  `subagentTurnId` as `subagentRunId`, `parentTurnId` as `parentRunId`, a chat message's `roundId`
  as `turnId`, and `RoundDeleted` as `TurnDeleted`.
- The names change one word at a time: step first, which frees "turn", then turn and round. No
  version is published between the two, so no release uses one word for two things.
- Protocol events are `Schema.Opaque` structs, no longer `Schema.TaggedClass`es, because a class
  cannot save its keys under other names. The mapping is part of each event's Schema, so encoding
  one event alone writes the same names as encoding the union. An event is a plain object: compare
  its `_tag`, never `instanceof`.
- "Run" alone is left for a tool run (`AgentToolRun`) and the verb (`run`, `runToolBatch`).
- Words of others stay: a provider's user or assistant turn, `end_turn`, the emulators' scripted
  turns, a voice turn, Workflow's run and step, and MCP's rounds. The harness's run stays too: it is
  the key a host claims and wakes, often a session, and can hold many turns. So do model-visible
  texts, such as the subagent tool's "same-turn subagent calls": a model reads them in its
  provider's words.

Rejected: checking the words with a linter. The tests over saved names fail on a saved name nobody
recorded; which "run" is meant elsewhere takes a reader.

Rejected: aliases for the old names. `TurnStart` as an alias of `StepStart` would keep the old
meaning alive beside the new one. Rejected: mapping only in the `AgentEvent` union, since an event
nested elsewhere (a stored failure's `AgentError`) would be saved under its new names.

## Consequences

- Hosts rename in one upgrade; the migration page lists the names. Some old names return with
  another meaning (`turnId`, `turnStart`, `AgentClientTurnStart`), so the order of the renames
  matters.
- Decision records before this one say run for a turn.
- An event is decoded once. Decoding a decoded event fails when a renamed field is required
  (`AgentAwaitingInput`), and drops `executionStep` without an error when it is not
  (`LLMTextDelta`). Before, it returned the same event.
