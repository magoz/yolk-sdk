import * as Schema from 'effect/Schema'
import { Match, Predicate } from 'effect'
import {
  AssistantAgentMessage,
  AgentMessage,
  AssistantReasoningReplay,
  NoteMessage,
  UserMessage
} from './message.ts'
import {
  HitlRequest,
  InputRequest,
  InputResponse,
  InteractionRequest,
  InteractionResponse,
  QuestionAnswer,
  QuestionRequest,
  QuestionResponse,
  ToolApprovalRequest,
  ToolApprovalResponse,
  ToolCall,
  ToolResult,
  type HitlResponse
} from './tool.ts'
import { AgentUsage } from './usage.ts'

const NonEmptyTrimmedString = Schema.Trimmed.pipe(Schema.check(Schema.isNonEmpty()))

const EventIdentity = {
  eventId: Schema.optional(NonEmptyTrimmedString),
  createdAtMs: Schema.optional(Schema.Number),
  /**
   * The execution of a model step that produced this live event, when the step can run more than
   * once (retry, redelivery). Clients route by it: once a newer execution of the same turn starts
   * (its `LLMStreamStart`), the older one's provisional output is removed and its later events are
   * dropped. Absent on host events every execution writes identically.
   */
  executionId: Schema.optional(NonEmptyTrimmedString),
  /**
   * The turn of the execution (`executionId`) that produced this event, its `LLMStreamStart.turn`;
   * set with `executionId` (the vercel-workflows sequencer sets both). A client that missed the
   * execution's `LLMStreamStart` (it rebuilt from a snapshot and resumed mid-turn) starts the turn
   * from the first such event it sees, as that start would. Once the start is known, its own
   * `turn` decides.
   */
  executionTurn: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  /**
   * The durable stream (one run) the event belongs to. Clients group executions and their turns by
   * it, and a terminal event closes its run, so turn numbers of different runs never meet.
   */
  streamId: Schema.optional(NonEmptyTrimmedString)
}

export const SubagentStatus = Schema.Literals(['running', 'completed', 'error'])

export type SubagentStatus = typeof SubagentStatus.Type

export const AgentErrorCode = Schema.Literals([
  'validation_error',
  'provider_error',
  'rate_limit',
  'overloaded',
  'context_overflow',
  'invalid_response',
  'tool_error',
  'tool_denied',
  'tool_timeout',
  'store_error',
  'aborted',
  'session_not_found',
  'conflict',
  'unknown'
])

export type AgentErrorCode = typeof AgentErrorCode.Type

/**
 * Why an `aborted` run stopped: `user` cancelled it, the `system` stopped it, or it hit
 * `max_turns`.
 */
export const AgentAbortReason = Schema.Literals(['user', 'system', 'max_turns'])

export type AgentAbortReason = typeof AgentAbortReason.Type

/**
 * What was wrong with a provider's response stream, beside the error's `code`:
 * - `missing_done`: the stream ended before its terminal event.
 * - `first_event_timeout`: it yielded no model output before its first-event deadline, on every
 *   attempt (`withFirstEventDeadline`).
 * - `connection_idle`: it sent nothing at all, not even a keepalive, for the stream liveness
 *   deadline (`withStreamLivenessDeadline`): the connection is presumed dead.
 *
 * - `max_tokens`, `content_filter`: the provider explicitly stopped generation.
 * - `invalid_tool_call`, `invalid_tool_arguments`: malformed call metadata or argument JSON.
 * - `invalid_stream_event`, `invalid_message`: malformed event JSON or a bad response body.
 * - `missing_stop_reason`, `missing_thinking_signature`: required response metadata was absent.
 *
 * The loop's `LLMError.responseIssue` and the `AgentError` it becomes share this list; hosts word
 * a failure by it.
 */
export const AgentResponseIssue = Schema.Literals([
  'missing_done',
  'first_event_timeout',
  'connection_idle',
  'max_tokens',
  'content_filter',
  'invalid_tool_call',
  'invalid_tool_arguments',
  'invalid_stream_event',
  'invalid_message',
  'missing_stop_reason',
  'missing_thinking_signature'
])

export type AgentResponseIssue = typeof AgentResponseIssue.Type

export const ProviderFailureKind = Schema.Literals([
  'rate_limit',
  'overloaded',
  'server_error',
  'network',
  'stream',
  'auth',
  'context_overflow',
  'invalid_response',
  'unknown'
])

export type ProviderFailureKind = typeof ProviderFailureKind.Type

export const ProviderStreamProtocol = Schema.Literals(['chat-completions', 'messages', 'responses'])

export type ProviderStreamProtocol = typeof ProviderStreamProtocol.Type

/** `unknown` means no Content-Type header was present. */
export const ProviderStreamResponseFormat = Schema.Literals(['sse', 'json', 'other', 'unknown'])

export type ProviderStreamResponseFormat = typeof ProviderStreamResponseFormat.Type

/** JSON type of the value found at a rejected field; `missing` when the key is absent. */
export const ProviderStreamFieldType = Schema.Literals([
  'missing',
  'null',
  'boolean',
  'number',
  'string',
  'array',
  'object'
])

export type ProviderStreamFieldType = typeof ProviderStreamFieldType.Type

/**
 * The first field of a stream payload that failed the provider's schema. `path` names only the
 * schema's own field names (`$.choices[].delta.tool_calls[].id`; `[]` for any array item), never
 * upstream keys or values.
 */
export class ProviderStreamInvalidField extends Schema.Class<ProviderStreamInvalidField>(
  'ProviderStreamInvalidField'
)({
  path: Schema.String,
  received: ProviderStreamFieldType
}) {}

/** Stream failure metadata; never retain transcript content, raw headers, or body fragments. */
export class ProviderStreamDiagnostics extends Schema.Class<ProviderStreamDiagnostics>(
  'ProviderStreamDiagnostics'
)({
  protocol: ProviderStreamProtocol,
  responseFormat: ProviderStreamResponseFormat,
  /** Bytes received from HTTP body chunks before text decoding. */
  receivedBytes: Schema.Natural,
  /** Undelivered tail characters pending in the SSE buffer, in UTF-16 code units. */
  bufferedChars: Schema.Natural,
  /** Whether text or reasoning output was actually emitted to the consumer. */
  outputStarted: Schema.Boolean,
  /** Whether a terminal SSE frame ([DONE] or a processed finish reason) was seen. */
  terminalSeen: Schema.Boolean,
  /** Set when a payload was valid JSON of the wrong shape (`invalid_stream_chunk`). */
  invalidField: Schema.optional(ProviderStreamInvalidField)
}) {}

export class ProviderErrorInfo extends Schema.Class<ProviderErrorInfo>('ProviderErrorInfo')({
  provider: NonEmptyTrimmedString,
  kind: ProviderFailureKind,
  limit: Schema.optional(Schema.Literals(['media_limit', 'payload_too_large'])),
  status: Schema.optional(Schema.Number),
  providerCode: Schema.optional(Schema.String),
  retryAfterMs: Schema.optional(Schema.Number),
  /**
   * When an exhausted subscription quota resets (epoch milliseconds), read from the provider's
   * quota signal (Claude unified rate-limit headers, Codex `usage_limit_reached`). Present only on
   * quota exhaustion, never on transient rate limits; account pools cool the account down until it.
   */
  quotaResetsAtMs: Schema.optional(Schema.Number),
  stream: Schema.optional(ProviderStreamDiagnostics)
}) {}

export class AgentStart extends Schema.TaggedClass<AgentStart>()('AgentStart', {
  ...EventIdentity
}) {}

export class AgentError extends Schema.TaggedClass<AgentError>()('AgentError', {
  ...EventIdentity,
  code: AgentErrorCode,
  message: Schema.String,
  retryable: Schema.Boolean,
  provider: Schema.optional(ProviderErrorInfo),
  /** Set with code `aborted`; absent on events recorded before it existed. */
  abortReason: Schema.optional(AgentAbortReason),
  /**
   * The provider stream's issue (`LLMError.responseIssue`) when a model request failed with one;
   * absent otherwise and on events recorded before it existed.
   */
  responseIssue: Schema.optional(AgentResponseIssue)
}) {}

export class AgentEnd extends Schema.TaggedClass<AgentEnd>()('AgentEnd', {
  ...EventIdentity,
  messages: Schema.Array(AgentMessage),
  turns: Schema.Number,
  usage: AgentUsage
}) {}

export class AgentAwaitingInput extends Schema.TaggedClass<AgentAwaitingInput>()(
  'AgentAwaitingInput',
  {
    ...EventIdentity,
    requests: Schema.NonEmptyArray(HitlRequest),
    messages: Schema.Array(AgentMessage),
    turns: Schema.Number,
    usage: AgentUsage
  }
) {}

export class UsageUpdate extends Schema.TaggedClass<UsageUpdate>()('UsageUpdate', {
  ...EventIdentity,
  usage: AgentUsage
}) {}

export class AgentRetry extends Schema.TaggedClass<AgentRetry>()('AgentRetry', {
  ...EventIdentity,
  attempt: Schema.Number,
  reason: AgentErrorCode,
  delayMs: Schema.Number,
  message: Schema.String,
  provider: Schema.optional(ProviderErrorInfo)
}) {}

export class CompactionStart extends Schema.TaggedClass<CompactionStart>()('CompactionStart', {
  ...EventIdentity,
  strategy: Schema.String
}) {}

export class CompactionEnd extends Schema.TaggedClass<CompactionEnd>()('CompactionEnd', {
  ...EventIdentity,
  strategy: Schema.String,
  beforeTokens: Schema.optional(Schema.Number),
  afterTokens: Schema.optional(Schema.Number)
}) {}

export class TurnStart extends Schema.TaggedClass<TurnStart>()('TurnStart', {
  ...EventIdentity,
  turn: Schema.Number
}) {}

export class TurnEnd extends Schema.TaggedClass<TurnEnd>()('TurnEnd', {
  ...EventIdentity,
  turn: Schema.Number,
  reason: Schema.Literals(['stop', 'tool_use'])
}) {}

export class LLMStreamStart extends Schema.TaggedClass<LLMStreamStart>()('LLMStreamStart', {
  ...EventIdentity,
  turn: Schema.Number
}) {}

export class LLMTextDelta extends Schema.TaggedClass<LLMTextDelta>()('LLMTextDelta', {
  ...EventIdentity,
  text: Schema.String,
  textSoFar: Schema.optional(Schema.String)
}) {}

export class LLMReasoningDelta extends Schema.TaggedClass<LLMReasoningDelta>()(
  'LLMReasoningDelta',
  {
    ...EventIdentity,
    text: Schema.String,
    reasoningSoFar: Schema.optional(Schema.String)
  }
) {}

/**
 * Closes the reasoning block streamed so far with the provider state that replays it (see
 * `AssistantReasoningReplay`), so a fold of the event stream rebuilds the same assistant message.
 * Opaque: UIs show nothing for it beyond ending the current reasoning block.
 */
export class LLMReasoningReplay extends Schema.TaggedClass<LLMReasoningReplay>()(
  'LLMReasoningReplay',
  {
    ...EventIdentity,
    replay: AssistantReasoningReplay
  }
) {}

export class ToolInputStart extends Schema.TaggedClass<ToolInputStart>()('ToolInputStart', {
  ...EventIdentity,
  id: Schema.String,
  name: Schema.optional(Schema.String)
}) {}

export class ToolInputDelta extends Schema.TaggedClass<ToolInputDelta>()('ToolInputDelta', {
  ...EventIdentity,
  id: Schema.String,
  delta: Schema.String
}) {}

export class ToolInputEnd extends Schema.TaggedClass<ToolInputEnd>()('ToolInputEnd', {
  ...EventIdentity,
  call: ToolCall
}) {}

export class ToolApprovalRequested extends Schema.TaggedClass<ToolApprovalRequested>()(
  'ToolApprovalRequested',
  {
    ...EventIdentity,
    call: ToolCall,
    request: Schema.optional(ToolApprovalRequest)
  }
) {}

export class ToolApprovalGranted extends Schema.TaggedClass<ToolApprovalGranted>()(
  'ToolApprovalGranted',
  {
    ...EventIdentity,
    toolCallId: Schema.String,
    response: Schema.optional(ToolApprovalResponse)
  }
) {}

export class ToolApprovalDenied extends Schema.TaggedClass<ToolApprovalDenied>()(
  'ToolApprovalDenied',
  {
    ...EventIdentity,
    toolCallId: Schema.String,
    reason: Schema.String,
    response: Schema.optional(ToolApprovalResponse)
  }
) {}

export class QuestionRequested extends Schema.TaggedClass<QuestionRequested>()(
  'QuestionRequested',
  {
    ...EventIdentity,
    request: QuestionRequest
  }
) {}

export class QuestionAnswered extends Schema.TaggedClass<QuestionAnswered>()('QuestionAnswered', {
  ...EventIdentity,
  response: QuestionResponse
}) {}

export class QuestionCancelled extends Schema.TaggedClass<QuestionCancelled>()(
  'QuestionCancelled',
  {
    ...EventIdentity,
    response: QuestionResponse
  }
) {}

export class InputRequested extends Schema.TaggedClass<InputRequested>()('InputRequested', {
  ...EventIdentity,
  request: InputRequest
}) {}

export class InputSubmitted extends Schema.TaggedClass<InputSubmitted>()('InputSubmitted', {
  ...EventIdentity,
  response: InputResponse
}) {}

export class InputCancelled extends Schema.TaggedClass<InputCancelled>()('InputCancelled', {
  ...EventIdentity,
  response: InputResponse
}) {}

export class InteractionRequested extends Schema.TaggedClass<InteractionRequested>()(
  'InteractionRequested',
  {
    ...EventIdentity,
    request: InteractionRequest
  }
) {}

/** Admission marker: the person submitted an action with final values. Not terminal
 * success and never a synthetic tool result; only a server execution result
 * settles the tool call.
 */
export class InteractionSubmitted extends Schema.TaggedClass<InteractionSubmitted>()(
  'InteractionSubmitted',
  {
    ...EventIdentity,
    response: InteractionResponse
  }
) {}

export class InteractionCancelled extends Schema.TaggedClass<InteractionCancelled>()(
  'InteractionCancelled',
  {
    ...EventIdentity,
    response: InteractionResponse
  }
) {}

export class LLMStreamEnd extends Schema.TaggedClass<LLMStreamEnd>()('LLMStreamEnd', {
  ...EventIdentity,
  turn: Schema.Number,
  /** The provider's raw completion reason, when present on `LLMDone`. */
  providerStopReason: Schema.optional(Schema.String),
  /**
   * The model stream completed without the final usage report its request asked for (the
   * provider's `LLMDone.usageUnavailable`): the turn's token usage is missing from `UsageUpdate`
   * and terminal usage, or partial when this stream sent earlier `UsageUpdate`s. Absent when the
   * report arrived, for non-streamed (JSON) responses, and on events recorded before it existed.
   * Hosts decide how to account for it (estimate, flag, or ignore).
   */
  usageUnavailable: Schema.optional(Schema.Literal(true))
}) {}

export class UserMessageEvent extends Schema.TaggedClass<UserMessageEvent>()('UserMessage', {
  ...EventIdentity,
  message: UserMessage
}) {}

/**
 * A note (ADR 0023) the host appended to the transcript: a subagent's result, another agent's
 * message, a schedule waking the agent. Never owner input: reducers append it as its own message
 * kind, never as a user message. Like `UserMessage`, a host event with a stable `eventId` the host
 * supplies; the client state keeps it in `liveMessages` until the run's terminal event, as it keeps
 * a `UserMessage`'s. Unlike `UserMessage`, it bounds no model turn and keeps a streaming draft: a
 * note can arrive while the model streams or tools run (the chat shows it before that response).
 */
export class NoteMessageEvent extends Schema.TaggedClass<NoteMessageEvent>()('NoteMessage', {
  ...EventIdentity,
  message: NoteMessage
}) {}

export class AssistantMessageEvent extends Schema.TaggedClass<AssistantMessageEvent>()(
  'AssistantMessage',
  {
    ...EventIdentity,
    message: AssistantAgentMessage
  }
) {}

export class ToolExecutionStarted extends Schema.TaggedClass<ToolExecutionStarted>()(
  'ToolExecutionStarted',
  {
    ...EventIdentity,
    call: ToolCall
  }
) {}

/** The host owns outstanding execution; this event only settles admission. */
export class ToolExecutionAccepted extends Schema.TaggedClass<ToolExecutionAccepted>()(
  'ToolExecutionAccepted',
  {
    ...EventIdentity,
    call: ToolCall,
    result: ToolResult
  }
) {}

export class ToolExecutionCompleted extends Schema.TaggedClass<ToolExecutionCompleted>()(
  'ToolExecutionCompleted',
  {
    ...EventIdentity,
    call: ToolCall,
    result: ToolResult
  }
) {}

export class ToolExecutionError extends Schema.TaggedClass<ToolExecutionError>()(
  'ToolExecutionError',
  {
    ...EventIdentity,
    call: ToolCall,
    message: Schema.String,
    code: AgentErrorCode
  }
) {}

export class ProviderToolResult extends Schema.TaggedClass<ProviderToolResult>()(
  'ProviderToolResult',
  {
    ...EventIdentity,
    call: ToolCall,
    result: ToolResult
  }
) {}

export class SubagentStarted extends Schema.TaggedClass<SubagentStarted>()('SubagentStarted', {
  ...EventIdentity,
  parentToolCallId: NonEmptyTrimmedString,
  subagentRunId: NonEmptyTrimmedString,
  subagentType: NonEmptyTrimmedString,
  description: Schema.String,
  model: Schema.String
}) {}

export class SubagentCompleted extends Schema.TaggedClass<SubagentCompleted>()(
  'SubagentCompleted',
  {
    ...EventIdentity,
    parentToolCallId: NonEmptyTrimmedString,
    subagentRunId: NonEmptyTrimmedString,
    subagentType: NonEmptyTrimmedString,
    description: Schema.String,
    model: Schema.String,
    status: SubagentStatus,
    durationMs: Schema.Number,
    summary: Schema.optional(Schema.String)
  }
) {}

export const makeSubagentRunId = (parentToolCallId: string) => `subagent:${parentToolCallId}`

const ownStringField = (input: unknown, key: string): string | undefined => {
  if (!Predicate.isObjectOrArray(input)) {
    return undefined
  }

  const value: unknown = Object.getOwnPropertyDescriptor(input, key)?.value

  return Predicate.isString(value) ? value : undefined
}

const isSubagentResultOfType = (callId: string, result: ToolResult, type: string) =>
  ownStringField(result.structuredContent, 'type') === type &&
  ownStringField(result.structuredContent, 'subagent_run_id') === makeSubagentRunId(callId)

/**
 * The `subagent` call's result acknowledges background work (`makeSubagentAcceptedToolResult`):
 * the call completed, the child did not.
 */
export const isSubagentAcceptedToolResult = (callId: string, result: ToolResult) =>
  isSubagentResultOfType(callId, result, 'subagent_accepted') &&
  ownStringField(result.structuredContent, 'status') === 'accepted'

/** A host observation of the subagent started by `callId`; never a child completion. */
export const isSubagentObservationToolResult = (callId: string, result: ToolResult) =>
  isSubagentResultOfType(callId, result, 'subagent_observation')

type QuestionAnswerCopyFields = {
  questionId: QuestionAnswer['questionId']
  optionIds?: QuestionAnswer['optionIds']
  customAnswer?: QuestionAnswer['customAnswer']
}

const questionAnswerValue = (answer: QuestionAnswer) =>
  QuestionAnswer.make(
    (() => {
      const fields: QuestionAnswerCopyFields = {
        questionId: answer.questionId
      }

      if (answer.optionIds !== undefined) {
        fields.optionIds = [...answer.optionIds]
      }

      if (answer.customAnswer !== undefined) {
        fields.customAnswer = answer.customAnswer
      }

      return fields
    })()
  )

type InputResponseCopyFields = {
  requestId: InputResponse['requestId']
  toolCallId: InputResponse['toolCallId']
  outcome: InputResponse['outcome']
  source: InputResponse['source']
  data?: InputResponse['data']
  reason?: InputResponse['reason']
}

const inputResponseValue = (response: InputResponse) =>
  InputResponse.make(
    (() => {
      const fields: InputResponseCopyFields = {
        requestId: response.requestId,
        toolCallId: response.toolCallId,
        outcome: response.outcome,
        source: response.source
      }

      if (response.data !== undefined) {
        fields.data = response.data
      }

      if (response.reason !== undefined) {
        fields.reason = response.reason
      }

      return fields
    })()
  )

type QuestionResponseCopyFields = {
  requestId: QuestionResponse['requestId']
  toolCallId: QuestionResponse['toolCallId']
  outcome: QuestionResponse['outcome']
  source: QuestionResponse['source']
  answers?: QuestionResponse['answers']
  reason?: QuestionResponse['reason']
}

const questionResponseValue = (response: QuestionResponse) =>
  QuestionResponse.make(
    (() => {
      const fields: QuestionResponseCopyFields = {
        requestId: response.requestId,
        toolCallId: response.toolCallId,
        outcome: response.outcome,
        source: response.source
      }

      if (response.answers !== undefined) {
        fields.answers = response.answers.map(answer => questionAnswerValue(answer))
      }

      if (response.reason !== undefined) {
        fields.reason = response.reason
      }

      return fields
    })()
  )

type ToolApprovalResponseCopyFields = {
  requestId: ToolApprovalResponse['requestId']
  toolCallId: ToolApprovalResponse['toolCallId']
  decision: ToolApprovalResponse['decision']
  source: ToolApprovalResponse['source']
  reason?: ToolApprovalResponse['reason']
}

const toolApprovalResponseValue = (response: ToolApprovalResponse) =>
  ToolApprovalResponse.make(
    (() => {
      const fields: ToolApprovalResponseCopyFields = {
        requestId: response.requestId,
        toolCallId: response.toolCallId,
        decision: response.decision,
        source: response.source
      }

      if (response.reason !== undefined) {
        fields.reason = response.reason
      }

      return fields
    })()
  )

type InteractionResponseCopyFields = {
  requestId: InteractionResponse['requestId']
  toolCallId: InteractionResponse['toolCallId']
  outcome: InteractionResponse['outcome']
  source: InteractionResponse['source']
  actionId?: InteractionResponse['actionId']
  data?: InteractionResponse['data']
  reason?: InteractionResponse['reason']
}

const interactionResponseValue = (response: InteractionResponse) =>
  InteractionResponse.make(
    (() => {
      const fields: InteractionResponseCopyFields = {
        requestId: response.requestId,
        toolCallId: response.toolCallId,
        outcome: response.outcome,
        source: response.source
      }

      if (response.actionId !== undefined) {
        fields.actionId = response.actionId
      }

      if (response.data !== undefined) {
        fields.data = response.data
      }

      if (response.reason !== undefined) {
        fields.reason = response.reason
      }

      return fields
    })()
  )

export const hitlResponseEvent = (response: HitlResponse): AgentEvent =>
  Match.value(response).pipe(
    Match.tag('QuestionResponse', current => {
      const responseValue = questionResponseValue(current)

      return current.outcome === 'answered'
        ? QuestionAnswered.make({ response: responseValue })
        : QuestionCancelled.make({ response: responseValue })
    }),
    Match.tag('ToolApprovalResponse', current => {
      const responseValue = toolApprovalResponseValue(current)

      return current.decision === 'approved'
        ? ToolApprovalGranted.make({ toolCallId: current.toolCallId, response: responseValue })
        : ToolApprovalDenied.make({
            toolCallId: current.toolCallId,
            reason: current.reason ?? 'Denied by user',
            response: responseValue
          })
    }),
    Match.tag('InputResponse', current => {
      const responseValue = inputResponseValue(current)

      return current.outcome === 'submitted'
        ? InputSubmitted.make({ response: responseValue })
        : InputCancelled.make({ response: responseValue })
    }),
    Match.tag('InteractionResponse', current => {
      const responseValue = interactionResponseValue(current)

      return current.outcome === 'submitted'
        ? InteractionSubmitted.make({ response: responseValue })
        : InteractionCancelled.make({ response: responseValue })
    }),
    Match.exhaustive
  )

export const AgentEvent = Schema.Union([
  AgentStart,
  AgentError,
  AgentEnd,
  AgentAwaitingInput,
  UsageUpdate,
  AgentRetry,
  CompactionStart,
  CompactionEnd,
  TurnStart,
  TurnEnd,
  LLMStreamStart,
  LLMTextDelta,
  LLMReasoningDelta,
  LLMReasoningReplay,
  ToolInputStart,
  ToolInputDelta,
  ToolInputEnd,
  LLMStreamEnd,
  UserMessageEvent,
  NoteMessageEvent,
  AssistantMessageEvent,
  ToolApprovalRequested,
  ToolApprovalGranted,
  ToolApprovalDenied,
  QuestionRequested,
  QuestionAnswered,
  QuestionCancelled,
  InputRequested,
  InputSubmitted,
  InputCancelled,
  InteractionRequested,
  InteractionSubmitted,
  InteractionCancelled,
  ToolExecutionStarted,
  ToolExecutionAccepted,
  ToolExecutionCompleted,
  ToolExecutionError,
  ProviderToolResult,
  SubagentStarted,
  SubagentCompleted
])

export type AgentEvent = typeof AgentEvent.Type

export type TerminalAgentEvent = Extract<
  AgentEvent,
  { readonly _tag: 'AgentEnd' | 'AgentError' | 'AgentAwaitingInput' }
>

export const isTerminalAgentEvent = (event: AgentEvent): event is TerminalAgentEvent =>
  Predicate.isTagged(event, 'AgentEnd') ||
  Predicate.isTagged(event, 'AgentError') ||
  Predicate.isTagged(event, 'AgentAwaitingInput')
