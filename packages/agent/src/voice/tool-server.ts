import { Data, Effect, Match, Option } from 'effect'
import { backgroundVoiceUnsupportedMessage } from '../background-execution-internal.ts'
import * as Schema from 'effect/Schema'
import type { ToolExecutor } from '@yolk-sdk/agent/loop'
import {
  ToolApprovalRequest,
  ToolCall,
  type ToolApprovalResponse,
  type ToolDef
} from '@yolk-sdk/agent/protocol'
import {
  VoiceToolCallApprovalRequiredOutcome,
  VoiceToolCallDeniedOutcome,
  VoiceToolCallExecutedOutcome,
  type VoiceToolCall,
  type VoiceToolCallOutcome
} from './protocol.ts'
import { executeVoiceToolCall, VoiceToolCallRequest } from './tool-bridge.ts'

/** Pure approval decision for one voice tool call against a resolved toolset. */
export type VoiceToolCallDecision =
  | { readonly _tag: 'Execute' }
  | { readonly _tag: 'Deny'; readonly reason: string }
  | { readonly _tag: 'RequireApproval'; readonly request: ToolApprovalRequest }

export const VoiceToolCallDecision = Data.taggedEnum<VoiceToolCallDecision>()

/** Matches the loop's deterministic approval request id convention. */
export const voiceApprovalRequestId = (callId: string) => `approval:${callId}`

/** Voice sessions stay approvals-only: generic typed input tools have no voice renderer or
 * resume path and must never execute server-side through the voice bridge.
 */
export const voiceInputUnsupportedMessage =
  'Input tools are not supported in voice sessions. Do not retry them here.'

/** Action-backed interactions have no voice renderer, admission, or receipt
 * storage and must never execute server-side through the voice bridge.
 */
export const voiceInteractionUnsupportedMessage =
  'Interaction tools are not supported in voice sessions. Do not retry them here.'

const decodeArgumentsOption = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Json))

const argumentsForApprovalDisplay = (argumentsJson: string): Schema.Json =>
  Option.getOrElse(decodeArgumentsOption(argumentsJson), () => ({ argumentsJson }))

/**
 * Decide whether a voice tool call may execute now or requires manual
 * approval, based on `ToolDef.approval` in the session's resolved toolset.
 * Unknown tools fall through to `Execute`; the executor returns a
 * model-visible not-found failure. Approval request params are best-effort
 * display data; execution still parses/validates through the tool bridge.
 */
export const decideVoiceToolCall = (
  tools: ReadonlyArray<ToolDef>,
  call: VoiceToolCall
): VoiceToolCallDecision => {
  const def = tools.find(tool => tool.name === call.name)

  // Codemode-only tools are never advertised to providers; a provider call fails closed as unknown.
  if (def?.callableBy === 'codemode') {
    return VoiceToolCallDecision.Deny({ reason: `Tool is not configured: ${call.name}` })
  }

  // Voice cannot bind activated approvals or represent background acceptance yet.
  if (def?.execution === 'background-v1') {
    return VoiceToolCallDecision.Deny({ reason: backgroundVoiceUnsupportedMessage })
  }

  // Voice HITL is approvals-only; generic input tools (and their responses) are rejected.
  if (def?.input !== undefined) {
    return VoiceToolCallDecision.Deny({ reason: voiceInputUnsupportedMessage })
  }

  // Action-backed interactions require an accepted interaction reference admitted
  // through a host receipt port; voice has neither admission nor receipt storage.
  if (def?.interaction !== undefined) {
    return VoiceToolCallDecision.Deny({ reason: voiceInteractionUnsupportedMessage })
  }

  if (def?.approval?.mode !== 'manual') {
    return VoiceToolCallDecision.Execute()
  }

  return VoiceToolCallDecision.RequireApproval({
    request: ToolApprovalRequest.make({
      requestId: voiceApprovalRequestId(call.callId),
      toolCallId: call.callId,
      call: ToolCall.make({
        id: call.callId,
        name: call.name,
        params: argumentsForApprovalDisplay(call.argumentsJson)
      }),
      policy: def.approval
    })
  })
}

const executeCall = (call: VoiceToolCall) =>
  executeVoiceToolCall(
    VoiceToolCallRequest.make({
      callId: call.callId,
      name: call.name,
      arguments: call.argumentsJson
    })
  ).pipe(
    Effect.map(result =>
      VoiceToolCallExecutedOutcome.make({
        callId: result.toolCallId,
        output: result.output
      })
    )
  )

const encodeDenialOutput = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))

/** Model-visible denial output for a denied voice tool call. */
export const voiceToolDenialOutput = (call: VoiceToolCall, reason?: string) =>
  encodeDenialOutput({
    error: `Tool ${call.name} was denied${reason === undefined ? '' : `: ${reason}`}. Do not retry it.`
  }).pipe(Effect.orElseSucceed(() => '{"error":"Tool was denied. Do not retry it."}'))

const approvalMatchesCall = (approval: ToolApprovalResponse, call: VoiceToolCall) =>
  approval.toolCallId === call.callId && approval.requestId === voiceApprovalRequestId(call.callId)

/**
 * Server-side voice tool handler: applies approval policy from the session's
 * resolved toolset, then executes through the ambient `ToolExecutor`.
 *
 * Approval resume: when the call requires manual approval, a matching
 * approved `approval` response executes the tool and a matching denial
 * returns a `Denied` outcome with model-visible output. Missing or
 * mismatched responses return `ApprovalRequired` again; the tool never
 * executes without a valid matching approval. Hosts own authentication,
 * session binding, toolset resolution, and persistence around this call.
 */
export const handleVoiceToolCall = (input: {
  readonly call: VoiceToolCall
  readonly tools: ReadonlyArray<ToolDef>
  readonly approval?: ToolApprovalResponse | undefined
}): Effect.Effect<VoiceToolCallOutcome, never, ToolExecutor> =>
  Effect.suspend((): Effect.Effect<VoiceToolCallOutcome, never, ToolExecutor> => {
    const decision = decideVoiceToolCall(input.tools, input.call)

    return Match.value(decision).pipe(
      Match.tag('Deny', current =>
        voiceToolDenialOutput(input.call, current.reason).pipe(
          Effect.map(output =>
            VoiceToolCallDeniedOutcome.make({
              callId: input.call.callId,
              output,
              reason: current.reason
            })
          )
        )
      ),
      Match.tag('Execute', () => executeCall(input.call)),
      Match.tag('RequireApproval', current => {
        if (input.approval === undefined || !approvalMatchesCall(input.approval, input.call)) {
          return Effect.succeed(
            VoiceToolCallApprovalRequiredOutcome.make({ request: current.request })
          )
        }

        if (input.approval.decision === 'denied') {
          return voiceToolDenialOutput(input.call, input.approval.reason).pipe(
            Effect.map(output =>
              VoiceToolCallDeniedOutcome.make({
                callId: input.call.callId,
                output,
                reason: input.approval?.reason
              })
            )
          )
        }

        return executeCall(input.call)
      }),
      Match.exhaustive
    )
  })
