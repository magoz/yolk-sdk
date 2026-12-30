import { Match, Predicate } from 'effect'
import { TextPart, contentPartPreview, type Content, type ContentPart } from './content.ts'
import {
  UserMessage,
  assistantHostToolCalls,
  formatCreatedAtMs,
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

const closingTagStart = /<(?=\/\s*[A-Za-z_])/g

/**
 * Escapes the text pieces of one note body as the model reads them, joined: every `<` that starts
 * a closing tag (`</name`, also one split across two pieces) becomes `&lt;`, so the body cannot
 * close its tag early, while code and prose stay as written.
 */
export const escapeNoteBodyTexts = (texts: ReadonlyArray<string>): ReadonlyArray<string> => {
  // Ascending offsets in the joined text, consumed by one cursor as the pieces are walked.
  const starts = Array.from(texts.join('').matchAll(closingTagStart), match => match.index)
  let offset = 0
  let next = 0

  return texts.map(text => {
    const from = offset
    offset += text.length
    let escaped = ''
    let kept = 0

    while (next < starts.length && (starts[next] ?? offset) < offset) {
      const index = (starts[next] ?? offset) - from
      escaped += `${text.slice(kept, index)}&lt;`
      kept = index + 1
      next += 1
    }

    return kept === 0 ? text : `${escaped}${text.slice(kept)}`
  })
}

/** The tag a note is lowered in, one per kind of sender. */
export const noteTagName = (note: NoteMessage) =>
  Match.value(note.from).pipe(
    Match.tag('Subagent', () => 'subagent_result'),
    Match.tag('Agent', () => 'agent_message'),
    Match.tag('Parent', () => 'parent_message'),
    Match.tag('Schedule', () => 'wake'),
    Match.tag('App', () => 'app_message'),
    Match.exhaustive
  )

type NoteAttribute = readonly [name: string, value: string | undefined]

const replyAttributes = (
  reply: { readonly toolCallId: string; readonly parentTurnId: string } | undefined
): ReadonlyArray<NoteAttribute> => [
  ['in_reply_to', reply?.toolCallId],
  ['in_reply_to_turn', reply?.parentTurnId]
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
      ['outcome', from.outcome],
      ...replyAttributes(note.inReplyTo)
    ]),
    Match.tag('App', from => [
      ['from', from.name],
      ['app_id', from.id],
      ...replyAttributes(note.inReplyTo)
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
      note.createdAtMs === undefined ? undefined : formatCreatedAtMs(note.createdAtMs)
    ] as const
  ].flatMap(([name, value]) => (value === undefined ? [] : [[name, value] as const]))

const noteOpenTag = (note: NoteMessage) =>
  `<${[
    noteTagName(note),
    ...noteAttributes(note).map(([name, value]) => `${name}="${escapeNoteAttribute(value)}"`)
  ].join(' ')}>`

const noteCloseTag = (note: NoteMessage) => `</${noteTagName(note)}>`

/** How a provider reads, rewrites and makes the text blocks of its lowered content. */
export type NoteTextBlocks<Block> = {
  /** The block's text when it is a text block the model reads as such, else `undefined`. */
  readonly text: (block: Block) => string | undefined
  readonly withText: (block: Block, text: string) => Block
  readonly make: (text: string) => Block
}

/**
 * A note's body for a provider that lowers parts: `blocks` is `note.content` lowered by the
 * provider's own rules (a readable document or a file label is text by then), returned between
 * the note's open and close tags with every text block escaped as one body
 * (`escapeNoteBodyTexts`). Media blocks stay as they are, so the model still sees them.
 */
export const noteContentBlocks = <Block>(
  note: NoteMessage,
  blocks: ReadonlyArray<Block>,
  textBlocks: NoteTextBlocks<Block>
): ReadonlyArray<Block> => {
  const texts = blocks.flatMap(block => {
    const text = textBlocks.text(block)

    return text === undefined ? [] : [text]
  })

  const escaped = escapeNoteBodyTexts(texts)
  let next = 0

  return [
    textBlocks.make(`${noteOpenTag(note)}\n`),
    ...blocks.map(block => {
      const text = textBlocks.text(block)

      if (text === undefined) return block

      const replacement = escaped[next] ?? text
      next += 1

      return textBlocks.withText(block, replacement)
    }),
    textBlocks.make(`\n${noteCloseTag(note)}`)
  ]
}

/**
 * What the model reads for a note as one text: its tag built from the typed fields
 * (`noteAttributes`, escaped), the body escaped (`escapeNoteBodyTexts`), a media part as its
 * preview. Voice seeds use it; a provider lowering a string note sends exactly this.
 *
 * ```xml
 * <subagent_result from="Write like me" status="completed" in_reply_to="toolu_1">
 * …
 * </subagent_result>
 * ```
 */
export const noteText = (note: NoteMessage) => {
  const pieces = Predicate.isString(note.content)
    ? [note.content]
    : note.content.map(part =>
        Predicate.isTagged(part, 'Text') ? part.text : contentPartPreview(part)
      )

  return `${noteOpenTag(note)}\n${escapeNoteBodyTexts(pieces).join('')}\n${noteCloseTag(note)}`
}

/**
 * A note as the content of a user-role turn: `noteText` for a string note; for parts, the text
 * parts escaped as one body between the tags, media parts kept (`noteContentBlocks`). Providers
 * lower parts themselves (`noteContentBlocks` over their own blocks, so text they make from
 * documents and file labels is escaped too); token estimates read this.
 */
export const noteContent = (note: NoteMessage): Content =>
  Predicate.isString(note.content)
    ? noteText(note)
    : noteContentBlocks<ContentPart>(note, note.content, {
        text: part => (Predicate.isTagged(part, 'Text') ? part.text : undefined),
        withText: (part, text) =>
          Predicate.isTagged(part, 'Text') ? TextPart.make({ text }) : part,
        make: text => TextPart.make({ text })
      })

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
    Match.tag('App', from => `App ${quoted(from.name)} wrote`),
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
