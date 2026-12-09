import { Match, Predicate } from 'effect'
import { TextPart, type Content } from './content.ts'
import {
  UserMessage,
  assistantHostToolCalls,
  type AgentMessage,
  type AssistantInterruption,
  type NoteFrom,
  type NoteMessage
} from './message.ts'

/**
 * Escapes a value for a double-quoted note tag attribute. Titles and labels are model-written, so
 * a quote, an angle bracket or a line break must never end the attribute or the tag.
 */
export const escapeNoteAttribute = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('\n', '&#10;')
    .replaceAll('\r', '&#13;')

/**
 * Escapes a note body: only a closing-tag-like `</` (followed by a name) becomes `&lt;/`, so the
 * body cannot close its tag early, while code and prose stay as written.
 */
export const escapeNoteBody = (text: string) => text.replaceAll(/<\/(?=\s*[A-Za-z_])/g, '&lt;/')

/** The tag a note is lowered in, one per kind of sender. */
export const noteTagName = (note: NoteMessage) =>
  Match.value(note.from).pipe(
    Match.tag('Subagent', () => 'subagent_result'),
    Match.tag('Agent', () => 'agent_message'),
    Match.tag('Parent', () => 'parent_message'),
    Match.tag('Schedule', () => 'wake'),
    Match.exhaustive
  )

type NoteAttribute = readonly [name: string, value: string | undefined]

const formatSentAt = (createdAtMs: number) =>
  Number.isFinite(createdAtMs) ? new Date(createdAtMs).toISOString() : String(createdAtMs)

const replyAttributes = (
  reply: { readonly toolCallId: string; readonly parentRunId: string } | undefined
): ReadonlyArray<NoteAttribute> => [
  ['in_reply_to', reply?.toolCallId],
  ['in_reply_to_run', reply?.parentRunId]
]

const kindAttributes = (note: NoteMessage): ReadonlyArray<NoteAttribute> =>
  Match.value(note.from).pipe(
    Match.withReturnType<ReadonlyArray<NoteAttribute>>(),
    Match.tag('Subagent', from => [
      ['from', from.title],
      ['status', from.status],
      // A subagent's result answers the call that launched it.
      ...replyAttributes(note.inReplyTo ?? from)
    ]),
    Match.tag('Agent', from => [
      ['from', from.name],
      ['session', from.sessionId],
      ...replyAttributes(note.inReplyTo)
    ]),
    Match.tag('Parent', () => replyAttributes(note.inReplyTo)),
    Match.tag('Schedule', from => [
      ['schedule', from.label],
      ['schedule_id', from.id],
      ['created_by', from.createdBy],
      ['outcome', from.outcome]
    ]),
    Match.exhaustive
  )

/**
 * The note's attributes in a fixed order, absent ones left out. `hop` and `annotations` are host
 * data and never rendered.
 */
export const noteAttributes = (note: NoteMessage): ReadonlyArray<readonly [string, string]> =>
  [
    ...kindAttributes(note),
    [
      'sent_at',
      note.createdAtMs === undefined ? undefined : formatSentAt(note.createdAtMs)
    ] as const
  ].flatMap(([name, value]) => (value === undefined ? [] : [[name, value] as const]))

const noteOpenTag = (note: NoteMessage) =>
  `<${[
    noteTagName(note),
    ...noteAttributes(note).map(([name, value]) => `${name}="${escapeNoteAttribute(value)}"`)
  ].join(' ')}>`

/**
 * What the model reads for a note, as the content of a user-role turn: one closed tag per note,
 * built from its typed fields (`noteAttributes`), the body escaped with `escapeNoteBody`. Media
 * parts stay parts between the tag's text, so the model still sees them.
 *
 * ```xml
 * <subagent_result from="Write like me" status="completed" in_reply_to="toolu_1">
 * …
 * </subagent_result>
 * ```
 */
export const noteContent = (note: NoteMessage): Content => {
  const open = noteOpenTag(note)
  const close = `</${noteTagName(note)}>`

  if (Predicate.isString(note.content)) {
    return `${open}\n${escapeNoteBody(note.content)}\n${close}`
  }

  return [
    TextPart.make({ text: `${open}\n` }),
    ...note.content.map(part =>
      Predicate.isTagged(part, 'Text') ? TextPart.make({ text: escapeNoteBody(part.text) }) : part
    ),
    TextPart.make({ text: `\n${close}` })
  ]
}

const quoted = (value: string) => JSON.stringify(value)

/**
 * Who said it, for summaries, previews and UIs: `Subagent "Write like me" reported (completed)`,
 * never "User". Compaction uses it so a summary attributes a note to its sender. Takes a
 * `NoteMessage` or a chat message's `note`.
 */
export const noteSourceLabel = (note: { readonly from: NoteFrom }) =>
  Match.value(note.from).pipe(
    Match.tag(
      'Subagent',
      from =>
        `Subagent ${quoted(from.title)} reported${from.status === undefined ? '' : ` (${from.status})`}`
    ),
    Match.tag('Agent', from => `Agent ${quoted(from.name)} wrote`),
    Match.tag('Parent', () => 'Parent agent wrote'),
    Match.tag(
      'Schedule',
      from =>
        `Schedule ${quoted(from.label)} woke the agent${from.outcome === undefined ? '' : ` (${from.outcome})`}`
    ),
    Match.exhaustive
  )

/** The user-role notice providers send after an interrupted assistant answer. */
export const assistantInterruptionNotice = (interruption: AssistantInterruption) =>
  Match.value(interruption.by).pipe(
    Match.when('user', () => '[Request interrupted by user]'),
    Match.when('host', () => '[Request interrupted]'),
    Match.exhaustive
  )

/**
 * The transcript in the order providers lower it (ADR 0023): every note that arrived while an
 * assistant turn's host tool calls waited for their results moves right after the last of them
 * (Anthropic rejects text before a `tool_result` in one user turn, OpenAI a user message between
 * `tool_calls` and their results), and an interrupted assistant answer is followed by its notice
 * (`assistantInterruptionNotice`, a request-local `UserMessage`), after its tool results too. Every
 * other message keeps its place. Request-local: hosts persist the transcript as it happened.
 */
export const providerTranscriptMessages = (
  messages: ReadonlyArray<AgentMessage>
): ReadonlyArray<AgentMessage> => {
  const ordered: Array<AgentMessage> = []
  let held: Array<AgentMessage> = []
  let pending = new Set<string>()

  const closeWindow = () => {
    ordered.push(...held)
    held = []
    pending = new Set()
  }

  for (const message of messages) {
    if (pending.size > 0) {
      if (Predicate.isTagged(message, 'Note')) {
        held.push(message)
        continue
      }

      if (Predicate.isTagged(message, 'ToolResult')) {
        ordered.push(message)
        pending.delete(message.toolCallId)

        if (pending.size === 0) closeWindow()

        continue
      }

      closeWindow()
    }

    ordered.push(message)

    if (!Predicate.isTagged(message, 'Assistant')) continue

    const notice =
      message.interrupted === undefined
        ? []
        : [UserMessage.make({ content: assistantInterruptionNotice(message.interrupted) })]

    const calls = assistantHostToolCalls(message)

    if (calls.length === 0) {
      ordered.push(...notice)
      continue
    }

    pending = new Set(calls.map(call => call.id))
    held = [...notice]
  }

  closeWindow()

  return ordered
}
