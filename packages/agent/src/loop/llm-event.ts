import { Predicate } from 'effect'
import * as Schema from 'effect/Schema'
import {
  AgentUsage,
  AssistantReasoningReplay,
  ToolCall,
  ToolResult
} from '@yolk-sdk/agent/protocol'

export class LLMTextDelta extends Schema.TaggedClass<LLMTextDelta>()('TextDelta', {
  text: Schema.String
}) {}

export class LLMReasoningDelta extends Schema.TaggedClass<LLMReasoningDelta>()('ReasoningDelta', {
  text: Schema.String
}) {}

/**
 * Closes a reasoning block with the provider state that replays it. A `Signed` replay closes the
 * open reasoning part (the preceding `ReasoningDelta` text); a `Redacted` replay is a block of its
 * own. The loop forwards it as the protocol `LLMReasoningReplay` agent event.
 */
export class LLMReasoningReplay extends Schema.TaggedClass<LLMReasoningReplay>()(
  'ReasoningReplay',
  {
    replay: AssistantReasoningReplay
  }
) {}

export class LLMDone extends Schema.TaggedClass<LLMDone>()('Done', {
  stopReason: Schema.Literals(['stop', 'tool_use']),
  /** Raw completion reason or status when supplied by the provider. Never drives the loop. */
  providerStopReason: Schema.optional(Schema.String),
  /**
   * The stream completed without the final usage report its request asked for (a streamed chat
   * completion with `stream_options.include_usage` that ended without a usage chunk, a streamed
   * Responses `response.completed` without `usage`, a Codex stream without a readable
   * `response.completed`, a Messages `message_stop` without a `message_delta` output count).
   * The turn completed, but its token usage is missing, or partial when earlier `Usage` events
   * arrived. Absent when the report arrived; non-streamed (JSON) responses are never marked. The
   * loop forwards it on `LLMStreamEnd`; hosts decide how to account for it.
   */
  usageUnavailable: Schema.optional(Schema.Literal(true))
}) {}

export class LLMToolCall extends Schema.TaggedClass<LLMToolCall>()('ToolCall', {
  call: ToolCall
}) {}

export class LLMToolInputStart extends Schema.TaggedClass<LLMToolInputStart>()('ToolInputStart', {
  id: Schema.String,
  name: Schema.optional(Schema.String)
}) {}

export class LLMToolInputDelta extends Schema.TaggedClass<LLMToolInputDelta>()('ToolInputDelta', {
  id: Schema.String,
  delta: Schema.String
}) {}

export class LLMProviderToolResult extends Schema.TaggedClass<LLMProviderToolResult>()(
  'ProviderToolResult',
  {
    call: ToolCall,
    result: ToolResult
  }
) {}

export class LLMUsage extends Schema.TaggedClass<LLMUsage>()('Usage', {
  usage: AgentUsage
}) {}

/**
 * The provider's connection is alive but the read produced no other event: an Anthropic `ping`,
 * an SSE comment (`:`), an empty, ignored or unknown frame, or part of one. Streaming providers
 * emit at most one per body chunk read, and none for a read that produced another event.
 *
 * Never model output: the loop drops it (no agent event, not in the assistant message), and it
 * neither ends the first-event deadline nor marks a stream as started for retries, rerouting or
 * the overflow compaction retry. Its only reader is the stream liveness deadline
 * (`withStreamLivenessDeadline`), which tells a live-but-silent stream (a model writing a large
 * tool input, which providers buffer) from a dead connection.
 */
export class LLMHeartbeat extends Schema.TaggedClass<LLMHeartbeat>()('Heartbeat', {}) {}

export const LLMEvent = Schema.Union([
  LLMTextDelta,
  LLMReasoningDelta,
  LLMReasoningReplay,
  LLMDone,
  LLMToolCall,
  LLMToolInputStart,
  LLMToolInputDelta,
  LLMProviderToolResult,
  LLMUsage,
  LLMHeartbeat
])

export type LLMEvent = typeof LLMEvent.Type

/**
 * Whether an event is a keepalive (`LLMHeartbeat`): never output. Every check of whether a stream
 * has started (a retry, a reroute, a failover, a deadline) must skip it; use this predicate, not
 * the tag, so a new wrapper cannot forget it.
 */
export const isLlmHeartbeat = (event: LLMEvent): event is LLMHeartbeat =>
  Predicate.isTagged(event, 'Heartbeat')
