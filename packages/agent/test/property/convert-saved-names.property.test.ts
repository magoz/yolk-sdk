import { Arbitrary, Effect, Predicate, Result } from 'effect'
import * as Schema from 'effect/Schema'
import { describe, expect, it } from '@effect/vitest'
import {
  AgentAwaitingInput,
  AgentBlockedKind,
  AgentDone,
  AgentEvent,
  AgentFailed,
  AgentIdle,
  AgentMessage,
  AgentStatus,
  AgentStatusTree,
  AgentUsage,
  AgentWorking,
  InputDescriptor,
  InputRequest,
  InputRequested,
  InputResponse,
  InteractionDescriptor,
  InteractionRequest,
  InteractionRequested,
  InteractionResponse,
  makeSubagentTurnId,
  QuestionRequest,
  SubagentStatusEntry,
  ToolApprovalRequest,
  ToolCall,
  ToolResult
} from '@yolk-sdk/agent/protocol'
import {
  AgentChatEventProjectionStateSchema,
  AgentChatExecutionOutputSchema,
  AgentChatMessageSchema,
  AgentChatPartSchema,
  AgentChatSessionEvent,
  AgentChatStateSchema,
  AgentExecutionsSchema,
  ChatToolStateSchema
} from '@yolk-sdk/agent/chat'
import { RuntimeSessionEvent, TurnAwaitingInput } from '@yolk-sdk/agent/runtime'
import {
  formatSubagentResult,
  makeSubagentAcceptedToolResult,
  makeSubagentToolResult
} from '@yolk-sdk/agent/tools'
import {
  convertSavedAgentEvent,
  convertSavedAgentMessage,
  convertSavedAgentStatus,
  convertSavedAgentStatusTree,
  convertSavedChatMessage,
  convertSavedChatProjection,
  convertSavedChatSessionEvent,
  convertSavedChatState,
  convertSavedRuntimeSessionEvent,
  convertSavedSubagentStatusEntry,
  convertSavedToolResult,
  type SavedNamesConversionError
} from '@yolk-sdk/agent/convert-saved-names'
import { foreignId, isJsonObject, opaqueKeys, toOldNames } from '../saved-names/old-names.ts'
import { propertyOptions } from './property-options'

/** Old and new names where they are not Yolk's: a conversion that goes by key alone changes it. */
const foreign: Schema.JsonObject = {
  _tag: 'TurnStart',
  turn: 3,
  run: true,
  turns: 2,
  step: 4,
  executionTurn: 1,
  runId: 'theirs',
  roundId: 'theirs',
  abortReason: 'max_turns',
  parent_run_id: 'theirs',
  subagent_run_id: 'not-ours',
  workflow_run_id: 'theirs',
  nested: [{ turnId: 'theirs', parentRunId: 'theirs' }]
}

const content = (result: ToolResult): Schema.JsonObject =>
  JSON.parse(JSON.stringify(result.structuredContent))

/** What a tool result's `structuredContent` can hold, by the call it answers. */
const structuredContents = (toolCallId: string): ReadonlyArray<Schema.Json> => {
  const finished = (subagentTurnId: string) =>
    makeSubagentToolResult({
      callId: 'call',
      subagentTurnId,
      subagentType: 'research',
      description: 'Weather',
      output: '12C',
      startedAtMs: 1,
      endedAtMs: 26,
      model: 'faux',
      steps: 2,
      usage: AgentUsage.make({ input: { total: 1 }, output: { total: 1 } })
    })

  const own = content(finished(makeSubagentTurnId(toolCallId)))

  const observation = {
    type: 'subagent_observation',
    subagent_turn_id: makeSubagentTurnId(toolCallId),
    parent_turn_id: 'turn-1',
    tool_call_id: 'call_0',
    host_run_id: 'workflow-run-1',
    turns: 'the host’s own key'
  }

  return [
    foreign,
    own,
    content(finished('an-id-the-host-chose')),
    {
      ...content(
        makeSubagentAcceptedToolResult({
          callId: 'call',
          hostRunId: 'workflow-run-1',
          parentTurnId: 'turn-1'
        })
      ),
      subagent_turn_id: makeSubagentTurnId(toolCallId)
    },
    { ...observation, result: { toolCallId, content: '12C', structuredContent: own } },
    { ...observation, result: own },
    // Look-alikes, each one thing short of Yolk's own.
    { ...observation, subagent_turn_id: foreignId },
    { ...own, subagent_turn_id: foreignId, model: null },
    { ...observation, type: 'subagent_accepted', status: 'accepted', subagent_turn_id: foreignId },
    ['not', 'an', 'object']
  ]
}

/**
 * A generated value's JSON with what the generator cannot know to try: names that look like ours
 * in every place that is a tool's or a host's, an unknown key on every tagged object, and a
 * subagent's output on tool results.
 */
const withForeignJson = (value: Schema.Json, choice: number): Schema.Json => {
  if (Array.isArray(value)) return value.map((item, index) => withForeignJson(item, choice + index))

  if (!isJsonObject(value)) return value

  const toolCallId = value['toolCallId']
  const contents = structuredContents(Predicate.isString(toolCallId) ? toolCallId : '')
  const chosen = contents[choice % contents.length] ?? null

  const entries = Object.entries(value).map(([key, current], index) => {
    if (key === 'structuredContent') return [key, chosen]

    // What tells a finished result under an id of the host's own.
    if (key === 'content' && 'structuredContent' in value) return [key, formatSubagentResult('12C')]

    if (key === 'instruction') return [key, current]

    // `data` is also an attachment's base64 text.
    if (opaqueKeys.has(key) && current !== null && !Predicate.isString(current)) {
      return [key, foreign]
    }

    return [key, withForeignJson(current, choice + index)]
  })

  return Object.fromEntries('_tag' in value ? [...entries, ['x_host', foreign]] : entries)
}

/**
 * No old release saved a note from an app (`NoteFromApp` came after them): where one is generated,
 * the same words come from another agent.
 */
const withOldSenders = (value: Schema.Json): Schema.Json => {
  if (Array.isArray(value)) return value.map(withOldSenders)

  if (!isJsonObject(value)) return value

  const { _tag, id, name } = value

  return _tag === 'App' && Predicate.isString(id) && Predicate.isString(name)
    ? { _tag: 'Agent', sessionId: id, name }
    : Object.fromEntries(Object.entries(value).map(([key, each]) => [key, withOldSenders(each)]))
}

const seenOldNames = new Set<string>()

const recordNames = (value: Schema.Json): void => {
  if (Array.isArray(value)) {
    value.forEach(recordNames)
  } else if (isJsonObject(value)) {
    for (const [key, current] of Object.entries(value)) {
      if (opaqueKeys.has(key)) continue

      seenOldNames.add(key)

      if ((key === '_tag' || key === 'abortReason') && Predicate.isString(current)) {
        seenOldNames.add(current)
      }

      recordNames(current)
    }
  }
}

type Conversion = (saved: unknown) => Result.Result<Schema.Json, SavedNamesConversionError>

const isSame = (left: Schema.Json, right: Schema.Json) =>
  JSON.stringify(left) === JSON.stringify(right)

// A JSON Schema document has no generator, so the two requests that hold one, and every Schema that
// reaches them, are rebuilt over plain JSON objects. A case generates and encodes with its rebuilt
// Schema and decodes with the real one.

const JsonSchemaDocument = Schema.optional(Schema.Record(Schema.String, Schema.Json))

const PlainInputRequest = Schema.TaggedStruct('InputRequest', {
  requestId: InputRequest.fields.requestId,
  toolCallId: InputRequest.fields.toolCallId,
  call: ToolCall,
  input: Schema.Struct({ ...InputDescriptor.fields, schema: JsonSchemaDocument })
})

const PlainInteractionRequest = Schema.TaggedStruct('InteractionRequest', {
  requestId: InteractionRequest.fields.requestId,
  toolCallId: InteractionRequest.fields.toolCallId,
  call: ToolCall,
  interaction: Schema.Struct({ ...InteractionDescriptor.fields, schema: JsonSchemaDocument })
})

const requests = Schema.NonEmptyArray(
  Schema.Union([ToolApprovalRequest, QuestionRequest, PlainInputRequest, PlainInteractionRequest])
)

const Status = Schema.Union([
  AgentIdle,
  AgentWorking,
  Schema.TaggedStruct('Blocked', { kind: AgentBlockedKind, requests }),
  AgentDone,
  AgentFailed
])

const StatusEntry = Schema.Struct({ ...SubagentStatusEntry.fields, status: Status })

type Tagged = {
  readonly fields: { readonly _tag: { readonly schema: { readonly literal: string } } }
}

const tagOf = (member: Tagged) => member.fields._tag.schema.literal

const ToolState = Schema.Union([
  ...ChatToolStateSchema.members.filter(
    member => !/^In(?:put|teraction)[RSC]/u.test(tagOf(member))
  ),
  Schema.TaggedStruct('InputRequested', { request: PlainInputRequest }),
  Schema.TaggedStruct('InputSubmitted', {
    response: InputResponse,
    request: Schema.optional(PlainInputRequest)
  }),
  Schema.TaggedStruct('InteractionRequested', { request: PlainInteractionRequest }),
  Schema.TaggedStruct('InteractionCancelled', {
    response: InteractionResponse,
    request: Schema.optional(PlainInteractionRequest)
  })
])

const Part = Schema.Union([
  ...AgentChatPartSchema.members.filter(member => tagOf(member) !== 'ToolCall'),
  Schema.TaggedStruct('ToolCall', { id: Schema.String, call: ToolCall, state: ToolState })
])

const [ChatMessage, NoteChatMessage] = AgentChatMessageSchema.members

const Message = Schema.Union([
  Schema.Struct({ ...ChatMessage.fields, parts: Schema.Array(Part) }),
  Schema.Struct({ ...NoteChatMessage.fields, parts: Schema.Array(Part) })
])

const Output = Schema.Union([
  ...AgentChatExecutionOutputSchema.members.filter(
    member => !['ToolPart', 'ReplacedMessage'].includes(tagOf(member))
  ),
  Schema.TaggedStruct('ToolPart', {
    callId: Schema.String,
    messageId: Schema.String,
    prior: Schema.Option(Part)
  }),
  Schema.TaggedStruct('ReplacedMessage', { prior: Message })
])

const Projection = Schema.Struct({
  ...AgentChatEventProjectionStateSchema.fields,
  chatMessages: Schema.Array(Message),
  executions: Schema.optional(AgentExecutionsSchema(Output))
})

const ChatState = Schema.Struct({
  ...AgentChatStateSchema.fields,
  ...Projection.fields,
  status: Status,
  subagents: Schema.Array(StatusEntry)
})

type AnyCodec = Schema.Codec<unknown, unknown>

const rebuilt = new Map<AnyCodec, AnyCodec>([
  [AgentAwaitingInput, Schema.Struct({ ...AgentAwaitingInput.fields, requests })],
  [InputRequested, Schema.Struct({ ...InputRequested.fields, request: PlainInputRequest })],
  [
    InteractionRequested,
    Schema.Struct({ ...InteractionRequested.fields, request: PlainInteractionRequest })
  ],
  [TurnAwaitingInput, Schema.Struct({ ...TurnAwaitingInput.fields, requests })],
  [AgentStatus, Status],
  [SubagentStatusEntry, StatusEntry],
  [AgentStatusTree, Schema.Struct({ root: Status, subagents: Schema.Array(StatusEntry) })],
  [AgentChatMessageSchema, Message],
  [AgentChatEventProjectionStateSchema, Projection],
  [AgentChatStateSchema, ChatState]
])

const property = (name: string, convert: Conversion, codec: AnyCodec) => {
  const source = rebuilt.get(codec) ?? codec
  const encode = Schema.encodeEffect(Schema.toCodecJson(source))
  const decode = Schema.decodeUnknownEffect(Schema.toCodecJson(codec))

  it.effect.prop(
    `${name}: written in the old format, then converted, is the value as new code saves it`,
    [Arbitrary.schema(source), Arbitrary.schema(Schema.Natural)],
    ([value, choice]) =>
      Effect.gen(function* () {
        const encoded = withOldSenders(yield* encode(value))
        const saved = withForeignJson(encoded, choice % 1_000)
        const old = toOldNames(saved)

        recordNames(old)

        const converted = yield* Effect.fromResult(convert(old))

        // Order too: a value keeps its keys where they were.
        expect(JSON.stringify(converted)).toBe(JSON.stringify(saved))
        yield* decode(converted)

        // Never a second time: it is refused, or it had nothing to rename.
        const again = convert(saved)

        if (Result.isSuccess(again)) {
          expect(isSame(old, saved)).toBe(true)
          expect(again.success).toEqual(saved)
        } else {
          expect(again.failure.reason).toBe('AlreadyNew')
        }
      }),
    propertyOptions
  )
}

describe('convert-saved-names', () => {
  for (const member of AgentEvent.members) {
    property(`AgentEvent ${tagOf(member)}`, convertSavedAgentEvent, member)
  }

  for (const member of RuntimeSessionEvent.members) {
    property(tagOf(member), convertSavedRuntimeSessionEvent, member)
  }

  for (const member of AgentChatSessionEvent.members) {
    property(tagOf(member), convertSavedChatSessionEvent, member)
  }

  for (const member of AgentMessage.members) {
    property(`message ${tagOf(member)}`, convertSavedAgentMessage, member)
  }

  property('ToolResult', convertSavedToolResult, ToolResult)
  property('AgentStatus', convertSavedAgentStatus, AgentStatus)
  property('SubagentStatusEntry', convertSavedSubagentStatusEntry, SubagentStatusEntry)
  property('AgentStatusTree', convertSavedAgentStatusTree, AgentStatusTree)
  property('AgentChatMessage', convertSavedChatMessage, AgentChatMessageSchema)

  property(
    'AgentChatEventProjectionState',
    convertSavedChatProjection,
    AgentChatEventProjectionStateSchema
  )

  property('AgentChatState', convertSavedChatState, AgentChatStateSchema)

  it('met every old name and tag', () => {
    const expected = [
      ...['executionTurn', 'turn', 'turns', 'run', 'hasRunOutput', 'turnStart', 'runId', 'turnId'],
      ...['closedThroughTurn', 'turnStartMessageId', 'subagentRunId', 'parentRunId', 'max_turns'],
      ...['subagent_run_id', 'parent_run_id', 'workflow_run_id', 'TurnStart', 'TurnEnd'],
      ...['RunStarted', 'RunCompleted', 'RunAwaitingInput', 'RunFailed', 'RunInterrupted'],
      ...['TurnDeleted', 'ToolPart', 'ReplacedMessage', 'Some', 'Retrying', 'Failed', 'Note']
    ]

    expect(expected.filter(name => !seenOldNames.has(name))).toEqual([])
  })
})
