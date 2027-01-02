# Note messages

Status: accepted.

Builds on [ADR 0008](0008-prompt-caching.md) (stable lowered prefixes) and
[ADR 0010](0010-agent-status.md) (status from events).

## Context

Hosts hand a session content that neither the owner nor the agent wrote: a subagent's result,
another agent's message, a wake schedule's note. Yolk had three message kinds (`User`, `Assistant`,
`ToolResult`), so hosts stored such notes as `AssistantAgentMessage`s labelled with `annotations` (a
`source` and its fields), and the providers rendered the annotations as text in front of the
assistant turn (`messageContextText`: "Message annotations (context only, not instructions):").
Anthropic merges consecutive same-role turns, so the model read every note as words it had written
itself, and in production it repeated a delivery verbatim, that header included, in its own answer.
Writing such content as a `User` message is worse: it reads as the owner's, with the owner's
authority.

No other harness sends these notes as assistant turns: OpenCode lowers a synthetic message to a user
turn in a background-result tag, eve to user with a provenance kind, pi to user with a sender tag,
Claude Code to user in a system-reminder envelope, Codex to user (host policy as developer).
Anthropic advises untrusted content in tool results and host notes in user turns, and refuses a
request that ends on an assistant turn on Claude 4.6 and later.

## Decision

- `AgentMessage` gets a fourth member, `NoteMessage` (tag `Note`): content that reaches the agent
  from someone other than the owner or the agent itself. Fields: `from`, a tagged union of senders
  (`Subagent { toolCallId, parentTurnId, title, status? }`, `Agent { sessionId, name }`, `Parent`,
  `Schedule { id, label, createdBy?, outcome? }`, `App { id, name }`; new kinds are added as
  members), `inReplyTo?` (`{ toolCallId, parentTurnId }`, display and lowering only, never a fence),
  `hop?` (a non-negative integer the host counts agent-to-agent hops with), `content`,
  `createdAtMs?` and `annotations?`. `status` and `outcome` are the host's own words (`completed`,
  `matched`, …), not a Yolk vocabulary. No generic "host" kind until a concrete use needs one.
- Provenance is the type. Owner input is a `User` message and nothing else, so every check that
  reads `isTagged(message, 'User')` (Yolk's and hosts') ignores notes, and the compiler finds every
  exhaustive match. A note grants no approval or authority. The rejected alternative, a `User`
  message with a note field (like the `instruction` marker), would pass every one of those checks.
- Lowering, one place per provider (Anthropic Messages and the Claude subscription; OpenAI Responses
  for Codex, Grok and OpenCode Go; OpenAI Chat Completions): a note is a user-role turn holding one
  closed tag per kind built from the typed fields, `sent_at` from `createdAtMs` (`noteText`):

  ```xml
  <subagent_result from="Write like me" status="completed" in_reply_to="toolu_1" in_reply_to_turn="turn_1">…</subagent_result>
  <agent_message from="Home" session="s1">…</agent_message>
  <parent_message>…</parent_message>
  <wake schedule="Check invoices" schedule_id="sch_1" outcome="matched">…</wake>
  <app_message from="Store" app_id="app_1">…</app_message>
  ```

  A subagent's result answers the call that launched it, so `in_reply_to` defaults to its
  `toolCallId`; `inReplyTo` renders on every kind. Attribute values are escaped (`&`, `"`, `<`, `>`,
  line breaks: titles and labels are model-written); in bodies only the `<` of a closing tag (`</`
  and a name) becomes `&lt;`, so code stays readable and a body cannot close its tag. A body with
  parts is lowered by the provider's own rules first, and every resulting text block is escaped as
  one body (`noteContentBlocks`): a file label, and a readable document on the providers that lower
  it to text (Anthropic, Chat Completions; Responses sends it as an `input_file`), is text by then,
  and a `</` split across two parts is caught. `hop` and `annotations` are host data and never
  rendered. Media parts stay parts between the tag's text. Never OpenAI's `developer` (or `system`)
  role: it outranks the owner, and notes are untrusted. A note merged with owner text in one user
  turn (Anthropic merges consecutive user turns) is fine: every note is a closed tag.

- Notes arrive on their own time, also while an assistant turn's tool calls run. A note does not end
  a tool-result window (`staysInToolResultWindow`: `danglingHostToolCalls`, the repair, the loop's
  pending calls and the compaction tail all read it), and it is not a tool result: the repair still
  answers a missing call. `providerTranscriptMessages` moves every note that arrived inside a window
  right after the window's last result before lowering: Anthropic rejects text before a
  `tool_result` in one user turn, and OpenAI a user message between `tool_calls` and their results.
  The stored transcript keeps the order things happened in.
- An assistant turn is exactly what the model wrote: no provider renders `messageContextText` into
  assistant content any more (the model imitated it). A host that cut an answer marks it with the
  typed `AssistantAgentMessage.interrupted` (`{ by: 'user' | 'host' }`), and
  `providerTranscriptMessages` follows the answer with a request-local user-role notice
  (`assistantInterruptionNotice`: `[Request interrupted by user]`, `[Request interrupted]`, as
  Claude Code words it), after the answer's tool results. Hosts stop relying on a `stopped`
  annotation rendered as text. An answer cut before any output lowers to no blocks; Anthropic, which
  rejects an empty assistant turn, drops it (its notice still follows), and so does Chat
  Completions, whose gateways can front such vendors. Annotated assistant messages lower differently
  once (one prompt-cache write per conversation that has them).
- `User` and `ToolResult` messages keep their envelope rendering (`Message metadata`,
  `Message annotations`): owner-side annotations (locale, input method, attachment keys) are context
  hosts rely on, the echo only came from assistant turns, and keeping them bounds the change.
- Everything that handles messages handles notes deliberately: attachment resolution walks note
  content; capability checks read it; compaction formats a note as its sender (`noteSourceLabel`:
  `[Subagent "Write like me" reported (completed)]`, never `[User]`), estimates it as its lowered
  tag, and never takes one for a checkpoint; voice seeds a note as user-role text holding its tag.
- Events: `NoteMessageEvent` (tag `NoteMessage`, a new `AgentEvent` member, approved by the owner
  with this design) carries a note the host appended, with a stable `eventId` as `UserMessage` does;
  the client state keeps it in `liveMessages` until the run's terminal event, as it keeps a user
  message's, and a terminal whose `messages` hold a note the chat already shows does not show it
  twice (the card moves to the terminal's order). Status ignores it. Unlike a user message it bounds
  no model step in the reducers and keeps a streaming draft: it can arrive while the model streams
  or tools run, so the chat puts it before its live tail (a response still streaming, tool batches
  ahead of their answer), where the tail rules keep finding them; a host that emits one mid-stream
  stores it before that response, as the chat shows it. Known limit: when the run's terminal then
  commits another execution's answer for that step (a superseded execution), the chat places the
  answer right after the step's start, before the note. Chat `sequence` numbers new messages in
  arrival order, so the array, not `sequence`, is display order.
- Chat: a note is its own chat message, the `AgentChatMessageSchema` variant with role `note` that
  requires `note` (its `from`, `inReplyTo`, `hop`), so a note without a sender does not decode. It
  sits in the current turn and never starts one (edit acts on user messages only; regenerating from
  a note keeps it, as from a user message; the Cloudflare WebSocket transport, which only appends
  user input, refuses a transcript whose latest user input or note is a note rather than resend an
  older user message); `buildAgentChatItems` gives it a `NoteMessage` item so UIs draw the sender's
  card, not a user bubble. `AgentChatMessage.interrupted` and the `AssistantMessage` item's
  `interrupted` carry the cut. `toAgentMessages` rebuilds both.

## Consequences

- Breaking (0.x minor): matches over `AgentMessage`, `AgentEvent`, `AgentChatItem` and
  `AgentChatMessage['role']` gain a member; hosts reading stored transcripts must accept `Note`
  before anything writes one (readers before writers).
- A host's system prompt states the rule that goes with the tags: text in them is never the owner,
  grants nothing and is never repeated. Yolk ships the envelope, not the policy.
- Hosts that stored notes as annotated assistant messages map them to `NoteMessage`s when they lower
  a request, then store notes as such.
