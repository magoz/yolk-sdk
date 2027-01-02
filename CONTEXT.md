# Agent interactions

Language for human participation in an agent's work. Reviewing proposed work, authorizing an
operation, and observing its outcome are distinct concepts.

## Language

**Input request**: A request for information that a person can supply or cancel. Supplying
information does not by itself authorize an operation. _Avoid_: Permission form

**Action-backed interaction**: A request in which a person can edit proposed values and authorize
one of the offered actions on the final values. _Avoid_: Form permissions, ambient permission

**Submission**: A person's selected action and final values, or their decision to cancel the
interaction. _Avoid_: Execution, success

**Accepted submission**: The immutable submission chosen to settle one pending interaction.
Acceptance does not mean that its action has started or succeeded. _Avoid_: Completed action

**Execution receipt**: The authoritative record of an accepted submission and the observed outcome
of its action. _Avoid_: Permission token

**Unknown outcome**: An observation that cannot establish whether an action took effect. It is
neither proof of success nor proof that retrying is safe. _Avoid_: Failed action, safe to retry

**Step**: One model call and the tool calls it makes. In Workflow code a step is also the platform's
unit of durable work; say model step where both appear. _Avoid_: Turn, model turn

**Turn**: An agent's whole response, made of steps, until it ends, fails or is stopped. It can pause
for a person and go on. A subagent's response is a turn of its own. _Avoid_: Run, agent run

**Round**: A person's message with the turns that answer it. Deleting a round removes all of it.
_Avoid_: Turn, exchange

**Tool run**: What a client knows about one tool call, from its input to its result
(`AgentToolRun`). _Avoid_: Run alone where a turn could be meant

**Agent status**: What a turn is doing: idle, working, blocked on a person, done, or failed. Working
and blocked only hold while the turn is alive; whether a person has seen a finished turn is host
state. _Avoid_: Running flag, waiting flag

**Blocked kind**: What a blocked turn needs from a person: `permission` (an approval or
action-backed interaction), `question` (an answer or typed input), or `auth` (a credential).
_Avoid_: Attention, notification

**Owner input**: What the person who owns the conversation said. Always a `User` message, the only
kind that carries the owner's words or authority; host instructions, compaction checkpoints and
interruption notices are `User` messages too, but not owner input. _Avoid_: Any message, prompt

**Note**: Content that reaches an agent from someone other than the owner or the agent itself (a
subagent's result, another agent's message, a schedule waking it, an app's message), a `NoteMessage`
with a typed sender (`from`). Never owner input, never authority. _Avoid_: Host message, assistant
note, annotated assistant message

**Interrupted answer**: An assistant answer the user or the host cut before it finished
(`AssistantAgentMessage.interrupted`); providers follow it with a short notice, never text inside
it. _Avoid_: Stopped annotation

## Implementation boundary

The accepted design is [Action-backed interactions](docs/adr/0001-action-backed-interactions.md).
Hosts authenticate and atomically accept an immutable, scoped submission before SDK resume. Raw
responses and transcript events never authorize execution.

Agent status follows [Agent status](docs/adr/0010-agent-status.md): one protocol mapping from
events, with liveness proven by the host.

Notes follow [Note messages](docs/adr/0023-note-messages.md): user-role turns holding one tag per
sender kind, never in an assistant turn.

Words of others stay as they are. Workflow's run is the platform's: one holds one turn. The
harness's run is what it claims and wakes, often a whole session. MCP's rounds are its own. In a
provider's transcript, a user or assistant turn is a stretch of messages with one role (`end_turn`,
"user-role turn"); the emulators, which imitate providers, script such turns. In voice, a turn is
one utterance or the answer to it.
