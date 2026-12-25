import { Data, Option, Predicate, Result } from 'effect'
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

/** Converts the value at `path`. */
type Convert = (value: Schema.Json, path: string) => Converted

type JsonObject = Schema.JsonObject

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
  (value, path) => {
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
            : yield* convert(current, pathKey(path, key))
        ])
      }

      return Object.fromEntries(entries)
    })
  }

const array =
  (convert: Convert): Convert =>
  (value, path) => {
    if (!Array.isArray(value)) return notRecognized(path)

    return Result.all(value.map((item, index) => convert(item, `${path}[${index}]`)))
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

  return (value, path) => {
    const tag = isJsonObject(value) ? field(value, '_tag') : undefined

    if (!Predicate.isString(tag)) return notRecognized(path)

    const member = Object.hasOwn(members, tag) ? members[tag] : undefined

    if (member === undefined) {
      const at = pathKey(path, '_tag')

      return newTags.has(tag) ? alreadyNew(at) : notRecognized(at)
    }

    const { tag: newTag, convert } = member
    const converted = convert(value, path)

    return newTag === undefined
      ? converted
      : Result.flatMap(converted, current => retag(newTag)(current, path))
  }
}

const unchanged: Convert = value => Result.succeed(value)

const same: Member = { convert: unchanged }

// Tool results: `structuredContent` is the tool's own, and only a subagent result's keys change.

type SubagentContent = Data.TaggedEnum<{
  Finished: Record<never, never>
  Accepted: Record<never, never>
  Observation: Record<never, never>
}>

const SubagentContent = Data.taggedEnum<SubagentContent>()

const isFinishedSubagent = Schema.is(
  Schema.Struct({
    subagent_type: Schema.String,
    description: Schema.String,
    started_at_ms: Schema.Number,
    ended_at_ms: Schema.Number,
    duration_ms: Schema.Number,
    status: Schema.Literals(['completed', 'awaiting_input', 'error']),
    model: Schema.String
  })
)

/**
 * Whether a tool's output is one Yolk makes for a subagent, by what only Yolk writes: the two
 * `type`s, or a finished result under the id the call gives its subagent (`subagent:<call id>`) or,
 * where a host chose the id, with every field of one. Any other output is the tool's own, whatever
 * its keys are called.
 */
const subagentContent = (
  content: JsonObject,
  toolCallId: Schema.Json | undefined,
  idKey: 'subagent_run_id' | 'subagent_turn_id'
): Option.Option<SubagentContent> => {
  const id = field(content, idKey)
  const type = field(content, 'type')

  if (!Predicate.isString(id)) return Option.none()

  if (type === 'subagent_accepted') return Option.some(SubagentContent.Accepted())

  if (type === 'subagent_observation') return Option.some(SubagentContent.Observation())

  const isOwnId = Predicate.isString(toolCallId) && id === makeSubagentTurnId(toolCallId)

  return (isOwnId && Predicate.isString(field(content, 'subagent_type'))) ||
    isFinishedSubagent(content)
    ? Option.some(SubagentContent.Finished())
    : Option.none()
}

const parentNames = {
  subagent_run_id: 'subagent_turn_id',
  parent_run_id: 'parent_turn_id'
} satisfies Names

/** The child's own result inside an observation, when the host nested one. */
const nestedResult: Convert = (value, path) =>
  isJsonObject(value) && Predicate.isString(field(value, 'toolCallId'))
    ? toolResult(value, path)
    : Result.succeed(value)

const convertSubagentContent = SubagentContent.$match({
  Finished: () => object({ subagent_run_id: 'subagent_turn_id', turns: 'steps' }),
  Accepted: () => object(parentNames),
  Observation: () => object(parentNames, { result: nestedResult })
})

/** The `structuredContent` of the result of `toolCallId`. */
const structuredContent =
  (toolCallId: Schema.Json | undefined): Convert =>
  (value, path) => {
    if (!isJsonObject(value)) return Result.succeed(value)

    if (Option.isSome(subagentContent(value, toolCallId, 'subagent_turn_id'))) {
      return alreadyNew(pathKey(path, 'subagent_turn_id'))
    }

    return Option.match(subagentContent(value, toolCallId, 'subagent_run_id'), {
      onNone: () => Result.succeed(value),
      onSome: content => convertSubagentContent(content)(value, path)
    })
  }

/** Every shape that holds a tool's result: a `ToolResult`, its message, its chat part. */
const toolResult: Convert = (value, path) =>
  isJsonObject(value)
    ? object(noNames, { structuredContent: structuredContent(field(value, 'toolCallId')) })(
        value,
        path
      )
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

const assistantPart = tagged({
  Text: same,
  Reasoning: same,
  HostToolCall: same,
  ProviderToolCall: same,
  ProviderToolResult: { convert: object(noNames, { result: toolResult }) }
})

const message = tagged({
  User: same,
  Assistant: { convert: object(noNames, { parts: array(assistantPart) }) },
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
  ProviderToolResult: resultEvent,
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
  ProviderCompleted: settledTool
})

const chatPart = tagged({
  Text: same,
  Reasoning: same,
  ToolCall: { convert: object(noNames, { state: toolState }) },
  ToolResult: { convert: toolResult },
  Error: same
})

const chatMessage = object(
  { turnId: 'roundId' },
  { parts: array(chatPart), note: object(noNames, noteFields) }
)

const option = (convert: Convert) =>
  tagged({ None: same, Some: { convert: object(noNames, { value: convert }) } })

const executionOutput = tagged({
  Message: same,
  ToolPart: { convert: object(noNames, { prior: option(chatPart) }) },
  ReplacedMessage: { convert: object(noNames, { prior: chatMessage }) },
  After: same,
  Until: same
})

const executions = array(
  object(
    { closedThroughTurn: 'closedThroughStep' },
    {
      executions: array(
        object({ turn: 'step' }, { output: array(executionOutput), answer: message })
      )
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

const chatProjection = object(projectionNames, projectionFields)

const chatState = object(projectionNames, {
  ...projectionFields,
  status: agentStatus,
  subagents: array(subagentStatusEntry),
  sessionEvents: array(chatSessionEvent)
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

  return (saved: unknown): Result.Result<Schema.Json, SavedNamesConversionError> => {
    if (!isJson(saved)) return Result.fail(refuse({ reason: 'NotRecognized', path: '$' }))

    return convert(saved, '$').pipe(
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
 * `structuredContent` of a subagent's result changes; any other tool's output stays as it is.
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

/** An `AgentChatEventProjectionState`, as its `Schema.toCodecJson` wrote it. */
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
