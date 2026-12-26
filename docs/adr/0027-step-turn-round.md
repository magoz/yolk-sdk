# Step, turn and round

Status: accepted. What is saved and sent uses these words too since
[ADR 0028](0028-saved-names-follow-code.md), which replaced [ADR 0026](0026-saved-names.md).

## Context

"Turn" had two meanings. In the loop, the events and the client it was one model call (`TurnStart`,
`maxTurns`). In the chat, deleting a turn removed a person's message with everything that answered
it. The agent's whole response had a third name, run. Hosts with several people in one conversation
need a word for each of the three.

## Decision

- A **step** is one model call and the tool calls it makes. A **turn** is the agent's whole
  response, from its start until it ends, fails or is stopped; it can hold many steps. A **round**
  is a person's message with the turns that answer it.
- Code and saved data use these words. ADR 0028 has the table of every name that changed and of
  those that stay. (Canary.197 renamed code only and mapped the old names in each Schema.)
- The names change one word at a time: step first, which frees "turn", then turn and round. No
  version is published between the two, so no release uses one word for two things.
- Protocol events are `Schema.Opaque` structs, no longer `Schema.TaggedClass`es: a class could not
  save its keys under other names, as canary.197 did. An event is a plain object: compare its
  `_tag`, never `instanceof`.
- "Run" alone is left for a tool run (`AgentToolRun`) and the verb (`run`, `runToolBatch`).
- Words of others stay: a provider's user or assistant turn, `end_turn`, the emulators' scripted
  turns, a voice turn, Workflow's run and step, and MCP's rounds. The harness's run stays too: it is
  the key a host claims and wakes, often a session, and can hold many turns. So do model-visible
  texts, such as the subagent tool's "same-turn subagent calls": a model reads them in its
  provider's words.

Rejected: checking the words with a linter. The tests over saved names fail on a saved name nobody
recorded; which "run" is meant elsewhere takes a reader.

Rejected: aliases for the old names. `TurnStart` as an alias of `StepStart` would keep the old
meaning alive beside the new one.

## Consequences

- Hosts rename in one upgrade; the migration page lists the names. Some old names return with
  another meaning (`turnId`, `AgentClientTurnStart`), so the order of the renames matters.
- Decision records before this one say run for a turn.
