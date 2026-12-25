import { Data, Match, Predicate, Result } from 'effect'
import * as Schema from 'effect/Schema'
import * as SchemaIssue from 'effect/SchemaIssue'
import {
  AgentChatEventProjectionStateSchema,
  AgentChatMessageSchema,
  AgentChatSessionEvent,
  AgentChatStateSchema
} from '@yolk-sdk/agent/chat'
import {
  AgentEvent,
  AgentMessage,
  AgentStatus,
  AgentStatusTree,
  makeSubagentTurnId,
  SubagentStatusEntry,
  ToolResult
} from '@yolk-sdk/agent/protocol'
import { RuntimeSessionEvent } from '@yolk-sdk/agent/runtime'

/**
 * A value the conversion refuses, so nothing is passed on half read:
 *
 * - `AlreadyNew`: it (or something in it) already has the new names. It was converted before, or
 *   the new code wrote it.
 * - `NotRecognized`: it is not what canary.196 or canary.197 saved as `expected`, or not JSON.
 *
 * `path` says where (`$.messages[2].from`). The error never holds the value: it can be a
 * transcript.
 */
export class SavedNamesConversionError extends Data.TaggedError('SavedNamesConversionError')<{
  readonly reason: 'AlreadyNew' | 'NotRecognized'
  readonly expected: string
  readonly path: string
}> {
  override get message() {
    return this.reason === 'AlreadyNew'
      ? `${this.expected} already has the new names, at ${this.path}: it was converted before, or the new code wrote it`
      : `Not what canary.196 or canary.197 saved as ${this.expected}, at ${this.path}`
  }
}

type Refusal = Pick<SavedNamesConversionError, 'reason' | 'path'>

type Converted = Result.Result<Schema.Json, Refusal>

type JsonObject = Schema.JsonObject

export type ConvertSavedOptions = {
  /**
   * Says whose output a tool result's `structuredContent` is, where the host knows better than the
   * conversion: `true` for a subagent result Yolk made, `false` for a tool's own output that looks
   * like one, `undefined` to leave it to the conversion's own rule. `toolCallId` is the call the
   * content answers. Asked about every object a host tool returned, a nested result included.
   */
  readonly isSubagentContent?: (
    content: JsonObject,
    toolCallId: string | undefined
  ) => boolean | undefined
}

/** Converts the value at `path`. */
type Convert = (value: Schema.Json, path: string, options: ConvertSavedOptions) => Converted

const alreadyNew = (path: string): Converted => Result.fail({ reason: 'AlreadyNew', path })

const notRecognized = (path: string): Converted => Result.fail({ reason: 'NotRecognized', path })

const isJson = Schema.is(Schema.Json)

const isJsonObject = (value: Schema.Json | undefined): value is JsonObject =>
  Predicate.isObject(value) && !Array.isArray(value)

/** An own field; never one of `Object.prototype`. */
const field = (value: JsonObject, key: string): Schema.Json | undefined =>
  Object.hasOwn(value, key) ? value[key] : undefined

const pathKey = (path: string, key: string) =>
  /^[A-Za-z_]\w*$/u.test(key) ? `${path}.${key}` : `${path}[${JSON.stringify(key)}]`

type Names = Readonly<Record<string, string>>

type Fields = Readonly<Record<string, Convert>>

const noNames: Names = {}

/**
 * An object whose keys are renamed (`names`: old name to new) and whose known fields (`fields`, by
 * their old name) are converted. Every other key stays, with its value, in its place. A key that
 * is only a new name refuses the object: the old code never wrote it.
 *
 * A field that is `null` stays: `Schema.toCodecJson` writes an absent optional field so.
 */
const object =
  (names: Names, fields: Fields = {}): Convert =>
  (value, path, options) => {
    if (!isJsonObject(value)) return notRecognized(path)

    const isNewOnly = (key: string) =>
      Object.values(names).includes(key) && !Object.hasOwn(names, key)

    const newName = Object.keys(value).find(isNewOnly)

    if (newName !== undefined) return alreadyNew(pathKey(path, newName))

    return Result.gen(function* () {
      const entries: Array<readonly [string, Schema.Json]> = []

      for (const [key, current] of Object.entries(value)) {
        const convert = Object.hasOwn(fields, key) ? fields[key] : undefined
        const name = Object.hasOwn(names, key) ? names[key] : undefined

        entries.push([
          name ?? key,
          convert === undefined || current === null
            ? current
            : yield* convert(current, pathKey(path, key), options)
        ])
      }

      return Object.fromEntries(entries)
    })
  }

const array =
  (convert: Convert): Convert =>
  (value, path, options) => {
    if (!Array.isArray(value)) return notRecognized(path)

    return Result.all(value.map((item, index) => convert(item, `${path}[${index}]`, options)))
  }

type Member = {
  /** The new tag, when it changed. */
  readonly tag?: string
  readonly convert: Convert
}

const retag =
  (tag: string): Convert =>
  (value, path) =>
    isJsonObject(value) ? Result.succeed({ ...value, _tag: tag }) : notRecognized(path)

/** A tagged value: its old tag (`members`) decides how it converts, never the keys it has. */
const tagged = (members: Readonly<Record<string, Member>>): Convert => {
  const newTags = new Set(Object.values(members).flatMap(({ tag }) => tag ?? []))

  return (value, path, options) => {
    const tag = isJsonObject(value) ? field(value, '_tag') : undefined

    if (!Predicate.isString(tag)) return notRecognized(path)

    const member = Object.hasOwn(members, tag) ? members[tag] : undefined

    if (member === undefined) {
      const at = pathKey(path, '_tag')

      return newTags.has(tag) ? alreadyNew(at) : notRecognized(at)
    }

    const { tag: newTag, convert } = member
    const converted = convert(value, path, options)

    return newTag === undefined
      ? converted
      : Result.flatMap(converted, current => retag(newTag)(current, path, options))
  }
}

const unchanged: Convert = value => Result.succeed(value)

const same: Member = { convert: unchanged }

// Tool results. `structuredContent` is the tool's own. Only what Yolk made for a subagent changes,
// and it is told apart by more than its keys (`subagentContentKind`).

type SubagentContentKind = 'Finished' | 'Accepted' | 'Observation'

/** The keys that differ between the formats. */
const contentKeys = {
  old: { id: 'subagent_run_id', steps: 'turns' },
  new: { id: 'subagent_turn_id', steps: 'steps' }
} as const

type Format = keyof typeof contentKeys

const optional = Schema.optional

/** What `makeSubagentToolResult` always writes, and the types of what it may add. */
const isFinishedContent = Schema.is(
  Schema.Struct({
    subagent_type: Schema.String,
    description: Schema.String,
    started_at_ms: Schema.Number,
    ended_at_ms: Schema.Number,
    duration_ms: Schema.Number,
    status: Schema.Literals(['completed', 'awaiting_input', 'error']),
    model: Schema.String,
    reasoning_effort: optional(Schema.String),
    usage: optional(
      Schema.Struct({
        input: Schema.Struct({ total: Schema.Number }),
        output: Schema.Struct({ total: Schema.Number })
      })
    ),
    hitl_requests: optional(Schema.Array(Schema.Unknown)),
    error: optional(
      Schema.Struct({ code: Schema.String, message: Schema.String, retryable: Schema.Boolean })
    )
  })
)

const isCompleteFinishedContent = (content: JsonObject, format: Format) => {
  const steps = field(content, contentKeys[format].steps)

  return (
    isFinishedContent(content) &&
    content.duration_ms === Math.max(0, content.ended_at_ms - content.started_at_ms) &&
    (steps === undefined || Predicate.isNumber(steps))
  )
}

/** The text `formatSubagentResult` puts around every finished result. */
const isSubagentResultText = (content: Schema.Json | undefined) =>
  Predicate.isString(content) &&
  content.startsWith('<subagent_result>\n') &&
  content.endsWith('\n</subagent_result>')

type ContentOf = {
  /** The calls whose subagent the content can be about. */
  readonly calls: ReadonlyArray<string>
  /** The text beside it, when it has one. */
  readonly text: Schema.Json | undefined
}

/**
 * Whether Yolk made the content for a subagent, by what the SDK itself asks of one
 * (`isSubagentAcceptedToolResult`, `isSubagentObservationToolResult`): the id of the call it
 * answers (`subagent:<call id>`), with its `type`, or with every field of a finished result. A host
 * can choose a finished result's id: then the text Yolk puts around the answer has to be there too.
 * Anything else is a tool's own output, whatever its keys are called.
 */
const subagentContentKind = (
  content: JsonObject,
  { calls, text }: ContentOf,
  format: Format
): SubagentContentKind | undefined => {
  const id = field(content, contentKeys[format].id)
  const type = field(content, 'type')

  if (!Predicate.isString(id)) return undefined

  const isOwnId = calls.some(call => id === makeSubagentTurnId(call))

  if (type === 'subagent_accepted') {
    return isOwnId && field(content, 'status') === 'accepted' ? 'Accepted' : undefined
  }

  if (type === 'subagent_observation') return isOwnId ? 'Observation' : undefined

  return type === undefined &&
    (isOwnId || isSubagentResultText(text)) &&
    isCompleteFinishedContent(content, format)
    ? 'Finished'
    : undefined
}

/** The kind of content a host says is Yolk's: only its `type` is left to read. */
const declaredKind = (content: JsonObject): SubagentContentKind => {
  const type = field(content, 'type')

  if (type === 'subagent_accepted') return 'Accepted'

  return type === 'subagent_observation' ? 'Observation' : 'Finished'
}

/** An acceptance and an observation: the child's id, its parent's, and the host's for its run. */
const handleNames = {
  subagent_run_id: 'subagent_turn_id',
  parent_run_id: 'parent_turn_id',
  workflow_run_id: 'host_run_id'
} satisfies Names

const stringField = (value: JsonObject, key: string) => {
  const current = field(value, key)

  return Predicate.isString(current) ? [current] : []
}

/**
 * What an observation holds of the child: its whole tool result, or that result's
 * `structuredContent` alone. The latter names no call, so it is the child's when its id is of the
 * call observed (`tool_call_id`) or of this one.
 */
const observedResult =
  (observation: JsonObject, calls: ReadonlyArray<string>): Convert =>
  (value, path, options) => {
    if (!isJsonObject(value)) return Result.succeed(value)

    return Predicate.isString(field(value, 'toolCallId'))
      ? toolResult(value, path, options)
      : structuredContent({
          calls: [...stringField(observation, 'tool_call_id'), ...calls],
          text: undefined
        })(value, path, options)
  }

const convertKind = (
  kind: SubagentContentKind,
  content: JsonObject,
  calls: ReadonlyArray<string>
): Convert =>
  Match.value(kind).pipe(
    Match.when('Finished', () => object({ subagent_run_id: 'subagent_turn_id', turns: 'steps' })),
    Match.when('Accepted', () => object(handleNames)),
    Match.when('Observation', () =>
      object(handleNames, { result: observedResult(content, calls) })
    ),
    Match.exhaustive
  )

const structuredContent =
  (of: ContentOf): Convert =>
  (value, path, options) => {
    if (!isJsonObject(value)) return Result.succeed(value)

    const declared = options.isSubagentContent?.(value, of.calls[0])

    if (declared === false) return Result.succeed(value)

    if (declared === true && !Object.hasOwn(value, contentKeys.old.id)) {
      return Object.hasOwn(value, contentKeys.new.id)
        ? alreadyNew(pathKey(path, contentKeys.new.id))
        : notRecognized(path)
    }

    if (declared === undefined && subagentContentKind(value, of, 'new') !== undefined) {
      return alreadyNew(pathKey(path, contentKeys.new.id))
    }

    const kind = declared === true ? declaredKind(value) : subagentContentKind(value, of, 'old')

    return kind === undefined
      ? Result.succeed(value)
      : convertKind(kind, value, of.calls)(value, path, options)
  }

/**
 * Every shape that holds a host tool's result: a `ToolResult`, its message, its chat part. Never a
 * provider's own tool result: Yolk makes subagent results for host calls only.
 */
const toolResult: Convert = (value, path, options) =>
  isJsonObject(value)
    ? object(noNames, {
        structuredContent: structuredContent({
          calls: stringField(value, 'toolCallId'),
          text: field(value, 'content')
        })
      })(value, path, options)
    : notRecognized(path)

// Messages.

const replyNames = { parentRunId: 'parentTurnId' } satisfies Names

const noteFrom = tagged({
  Subagent: { convert: object(replyNames) },
  Agent: same,
  Parent: same,
  Schedule: same
})

const noteFields = { from: noteFrom, inReplyTo: object(replyNames) } satisfies Fields

const message = tagged({
  User: same,
  // Its only tool results are a provider's own.
  Assistant: same,
  ToolResult: { convert: toolResult },
  Note: { convert: object(noNames, noteFields) }
})

const messages = array(message)

// Events. A model call was a turn (`turn`, `turns`, `executionTurn`); it is a step.

const eventNames = { executionTurn: 'executionStep' } satisfies Names

const event = (names: Names = {}, fields: Fields = {}): Convert =>
  object({ ...eventNames, ...names }, fields)

const plainEvent: Member = { convert: event() }

const resultEvent: Member = { convert: event({}, { result: toolResult }) }

const messageEvent: Member = { convert: event({}, { message }) }

const abortReason: Convert = (value, path) =>
  value === 'max_steps'
    ? alreadyNew(path)
    : Result.succeed(value === 'max_turns' ? 'max_steps' : value)

const errorEvent: Member = { convert: event({}, { abortReason }) }

const modelStep = event({ turn: 'step' })

const subagentEvent: Member = { convert: event({ subagentRunId: 'subagentTurnId' }) }

const agentEvent = tagged({
  AgentStart: plainEvent,
  AgentError: errorEvent,
  AgentEnd: { convert: event({ turns: 'steps' }, { messages }) },
  AgentAwaitingInput: { convert: event({ turns: 'steps' }, { messages }) },
  UsageUpdate: plainEvent,
  AgentRetry: plainEvent,
  CompactionStart: plainEvent,
  CompactionEnd: plainEvent,
  TurnStart: { tag: 'StepStart', convert: modelStep },
  TurnEnd: { tag: 'StepEnd', convert: modelStep },
  LLMStreamStart: { convert: modelStep },
  LLMTextDelta: plainEvent,
  LLMReasoningDelta: plainEvent,
  LLMReasoningReplay: plainEvent,
  ToolInputStart: plainEvent,
  ToolInputDelta: plainEvent,
  ToolInputEnd: plainEvent,
  LLMStreamEnd: { convert: modelStep },
  UserMessage: messageEvent,
  NoteMessage: messageEvent,
  AssistantMessage: messageEvent,
  ToolApprovalRequested: plainEvent,
  ToolApprovalGranted: plainEvent,
  ToolApprovalDenied: plainEvent,
  QuestionRequested: plainEvent,
  QuestionAnswered: plainEvent,
  QuestionCancelled: plainEvent,
  InputRequested: plainEvent,
  InputSubmitted: plainEvent,
  InputCancelled: plainEvent,
  InteractionRequested: plainEvent,
  InteractionSubmitted: plainEvent,
  InteractionCancelled: plainEvent,
  ToolExecutionStarted: plainEvent,
  ToolExecutionAccepted: resultEvent,
  ToolExecutionCompleted: resultEvent,
  ToolExecutionError: plainEvent,
  ProviderToolResult: plainEvent,
  SubagentStarted: subagentEvent,
  SubagentCompleted: subagentEvent
})

// Status: a failure and a pending retry hold the event they came from.

const agentStatus = tagged({
  Idle: same,
  Working: {
    convert: object(noNames, {
      activity: tagged({
        Busy: same,
        Generating: same,
        Tools: same,
        Compacting: same,
        Retrying: { convert: object(noNames, { retry: tagged({ AgentRetry: plainEvent }) }) }
      })
    })
  },
  Blocked: same,
  Done: same,
  Failed: { convert: object(noNames, { error: tagged({ AgentError: errorEvent }) }) }
})

const subagentStatusEntry = object({ subagentRunId: 'subagentTurnId' }, { status: agentStatus })

const agentStatusTree = object(noNames, {
  root: agentStatus,
  subagents: array(subagentStatusEntry)
})

// Session events. The agent's response was a run; it is a turn. In the chat, a person's message
// with its answers was a turn; it is a round.

const turnEvent = (tag: string, fields: Fields = {}): Member => ({
  tag,
  convert: object({ runId: 'turnId' }, fields)
})

const runtimeSessionEvent = tagged({
  InputAppended: { convert: object(noNames, { message }) },
  HitlResponseAppended: same,
  RunStarted: turnEvent('TurnStarted'),
  RunCompleted: turnEvent('TurnCompleted', { messages }),
  RunAwaitingInput: turnEvent('TurnAwaitingInput', { messages }),
  RunFailed: turnEvent('TurnFailed', { error: tagged({ AgentError: errorEvent }) }),
  RunInterrupted: turnEvent('TurnInterrupted')
})

const chatSessionEvent = tagged({
  ProtocolMessageAppended: { convert: object(noNames, { message }) },
  UserMessageSubmitted: same,
  TurnDeleted: {
    tag: 'RoundDeleted',
    convert: object({ turnStartMessageId: 'roundStartMessageId' })
  },
  MessagesRegenerated: same,
  UserMessageEdited: same
})

// Chat state.

const settledTool: Member = { convert: object(noNames, { result: toolResult }) }

const toolState = tagged({
  Called: same,
  InputStreaming: same,
  ApprovalRequested: same,
  Denied: same,
  QuestionRequested: same,
  QuestionAnswered: same,
  QuestionCancelled: same,
  InputRequested: same,
  InputSubmitted: same,
  InputCancelled: same,
  InteractionRequested: same,
  InteractionSubmitted: same,
  InteractionCancelled: same,
  Running: same,
  Completed: settledTool,
  Accepted: settledTool,
  Errored: same,
  ProviderCompleted: same
})

/**
 * A chat part. A call's state says whose its result is (`ProviderCompleted` or not); a `ToolResult`
 * part does not, so where it stands decides (`standalone`).
 */
const chatPart = (standalone: Member) =>
  tagged({
    Text: same,
    Reasoning: same,
    ToolCall: { convert: object(noNames, { state: toolState }) },
    ToolResult: standalone,
    Error: same
  })

/** A part whose `ToolResult`, if it is one, is not known to be a host's. */
const otherPart = chatPart(same)

const chatMessageNames = { turnId: 'roundId' } satisfies Names

/**
 * The converters of a chat message by its `role`, which alone says two things. Only a `note` holds
 * a note: a `note` beside another role is the host's own key. And only a `system` message holds a
 * host tool's result as a part, one without its call; in an `assistant` message such a part is what
 * the provider ran for the answer.
 */
const noteMessage = object(chatMessageNames, {
  parts: array(otherPart),
  note: object(noNames, noteFields)
})

const systemMessage = object(chatMessageNames, { parts: array(chatPart({ convert: toolResult })) })

const personOrAssistantMessage = object(chatMessageNames, { parts: array(otherPart) })

const chatMessageOf = (role: Schema.Json | undefined) => {
  if (role === 'note') return noteMessage

  return role === 'system' ? systemMessage : personOrAssistantMessage
}

const chatMessage: Convert = (value, path, options) =>
  isJsonObject(value)
    ? chatMessageOf(field(value, 'role'))(value, path, options)
    : notRecognized(path)

const option = (convert: Convert) =>
  tagged({ None: same, Some: { convert: object(noNames, { value: convert }) } })

const executionOutput = tagged({
  Message: same,
  // Always a tool call's part.
  ToolPart: { convert: object(noNames, { prior: option(otherPart) }) },
  ReplacedMessage: { convert: object(noNames, { prior: chatMessage }) },
  After: same,
  Until: same
})

const executions = array(
  object(
    { closedThroughTurn: 'closedThroughStep' },
    {
      executions: array(object({ turn: 'step' }, { output: array(executionOutput) }))
    }
  )
)

/** `turn` was the step's number and `run` marked a turn's start: `turn` is that mark now. */
const stepStart = object({ turn: 'step', run: 'turn', hasRunOutput: 'hasTurnOutput' })

const projectionNames = { turnStart: 'stepStart' } satisfies Names

const projectionFields = {
  chatMessages: array(chatMessage),
  executions,
  turnStart: stepStart
} satisfies Fields

/** What a chat state has beside its projection, and holds names of its own. */
const stateFields = {
  status: agentStatus,
  subagents: array(subagentStatusEntry),
  sessionEvents: array(chatSessionEvent)
} satisfies Fields

/**
 * A chat state is a projection too, by its keys. Taken for one, its own fields would keep their old
 * names, so it is refused.
 */
const chatProjection: Convert = (value, path, options) => {
  const stateKey = isJsonObject(value)
    ? Object.keys(stateFields).find(key => Object.hasOwn(value, key))
    : undefined

  return stateKey === undefined
    ? object(projectionNames, projectionFields)(value, path, options)
    : notRecognized(pathKey(path, stateKey))
}

const chatState = object(projectionNames, {
  ...projectionFields,
  ...stateFields
})

// What hosts call.

const issuePath = SchemaIssue.makeFormatterStandardSchemaV1()

const schemaPath = (issue: SchemaIssue.Issue) =>
  (issuePath(issue).issues[0]?.path ?? []).reduce<string>((path, segment) => {
    const key = Predicate.isObject(segment) ? segment.key : segment

    return Predicate.isNumber(key) ? `${path}[${key}]` : pathKey(path, String(key))
  }, '$')

/**
 * The conversion of one kind of saved value. What it returns decodes with `schema`, so a value the
 * old code could not have read is refused too.
 */
const conversion = <S extends Schema.Constraint & { readonly DecodingServices: never }>(
  expected: string,
  convert: Convert,
  schema: S
) => {
  const decode = Schema.decodeUnknownResult(Schema.toCodecJson(schema))

  const refuse = (refusal: Refusal) => new SavedNamesConversionError({ expected, ...refusal })

  return (
    saved: unknown,
    options: ConvertSavedOptions = {}
  ): Result.Result<Schema.Json, SavedNamesConversionError> => {
    if (!isJson(saved)) return Result.fail(refuse({ reason: 'NotRecognized', path: '$' }))

    return convert(saved, '$', options).pipe(
      Result.flatMap(converted =>
        decode(converted).pipe(
          Result.map(() => converted),
          Result.mapError((error): Refusal => ({
            reason: 'NotRecognized',
            path: schemaPath(error.issue)
          }))
        )
      ),
      Result.mapError(refuse)
    )
  }
}

/** An `AgentEvent` a host saved: a line of an event log or a durable stream. */
export const convertSavedAgentEvent = conversion('AgentEvent', agentEvent, AgentEvent)

/** An `AgentMessage` of a saved transcript. */
export const convertSavedAgentMessage = conversion('AgentMessage', message, AgentMessage)

/**
 * A `ToolResult` a host saved by itself, such as the `result` of a tool ledger's outcome. Only the
 * `structuredContent` of a subagent's result changes; any other tool's output stays as it is
 * (`ConvertSavedOptions` for what the conversion cannot tell).
 */
export const convertSavedToolResult = conversion('ToolResult', toolResult, ToolResult)

/** A `RuntimeSessionEvent`: the `event` of each entry of a session event store. */
export const convertSavedRuntimeSessionEvent = conversion(
  'RuntimeSessionEvent',
  runtimeSessionEvent,
  RuntimeSessionEvent
)

/** An `AgentChatSessionEvent`. */
export const convertSavedChatSessionEvent = conversion(
  'AgentChatSessionEvent',
  chatSessionEvent,
  AgentChatSessionEvent
)

/** An `AgentChatMessage` saved by itself. */
export const convertSavedChatMessage = conversion(
  'AgentChatMessage',
  chatMessage,
  AgentChatMessageSchema
)

/** An `AgentChatState`, as `Schema.toCodecJson(AgentChatStateSchema)` wrote it. */
export const convertSavedChatState = conversion('AgentChatState', chatState, AgentChatStateSchema)

/**
 * An `AgentChatEventProjectionState`, as its `Schema.toCodecJson` wrote it. Refuses a whole chat
 * state, and a projection saved in one object with a `status`, `subagents` or `sessionEvents`:
 * convert those apart.
 */
export const convertSavedChatProjection = conversion(
  'AgentChatEventProjectionState',
  chatProjection,
  AgentChatEventProjectionStateSchema
)

/** An `AgentStatus` saved by itself. */
export const convertSavedAgentStatus = conversion('AgentStatus', agentStatus, AgentStatus)

/** A `SubagentStatusEntry` saved by itself. */
export const convertSavedSubagentStatusEntry = conversion(
  'SubagentStatusEntry',
  subagentStatusEntry,
  SubagentStatusEntry
)

/** An `AgentStatusTree`: a turn's status with its subagents'. */
export const convertSavedAgentStatusTree = conversion(
  'AgentStatusTree',
  agentStatusTree,
  AgentStatusTree
)
