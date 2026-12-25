import { VercelWorkflows } from '@yolk-sdk/vercel-workflows/effect'
import { readWorkflowChild, type WorkflowChildRead } from '@/lib/services/agent-workflow/read-child'
import { Data, Effect, Layer, Predicate } from 'effect'
import * as Schema from 'effect/Schema'
import { ToolExecutor, ToolError } from '@yolk-sdk/agent/loop'
import {
  AgentEnd,
  AgentMessage,
  AgentUsage,
  ToolCall,
  ToolResult,
  UserMessage,
  zeroAgentUsage
} from '@yolk-sdk/agent/protocol'
import {
  makeTool,
  makeSubagentAcceptedToolResult,
  makeSubagentToolResult,
  subagentResultFromEvents,
  subagentToolTurnId,
  withToolArgumentsErrorHint,
  type SubagentToolParams,
  type ToolModule
} from '@yolk-sdk/agent/tools'
import type { SerializableWorkflowState } from '@yolk-sdk/vercel-workflows'
import { AppLayer } from '@/lib/layers'
import { reportError } from '@/lib/services/telemetry/report-error'
import { AgentRouteRequest } from '@/lib/agents/route-handler'
import type { AgentToolContext } from '@/lib/agents/tools/tool-context'
import {
  AgentWorkflowStore,
  decodeWorkflowOwnership
} from '@/lib/services/agent-workflow/live-layer'
import { WorkflowChildRecord, WorkflowRegistryError } from '@/lib/services/agent-workflow/registry'
import { AgentTextRuntimeFactory, ChildWorkflowIdentity } from './child-runtime-host'
import type { AgentTextRuntimeOptions } from './text-response'
import { AgentTextRuntimeFactoryLive, ChildWorkflowIdentityLive } from './child-runtime-live'

export class WorkflowAgentContext extends Schema.Class<WorkflowAgentContext>(
  'WorkflowAgentContext'
)({
  userId: Schema.String,
  parentRunId: Schema.optionalKey(Schema.String),
  callId: Schema.optionalKey(Schema.String),
  childType: Schema.optionalKey(Schema.String)
}) {}

export class WorkflowChildPreparationError extends Data.TaggedClass(
  'WorkflowChildPreparationError'
)<{
  readonly message: string
}> {}

const LookupParams = Schema.Struct({
  tool_call_id: Schema.String,
  parent_turn_id: Schema.optionalKey(
    Schema.String.pipe(
      Schema.annotate({
        description:
          'Original parent turn from the accepted handle. Required when reading a child launched in an earlier turn.'
      })
    )
  )
})

/**
 * These calls never reach `makeTool`, which would check their arguments: the orchestration answers
 * them. So the same rule stands here (`patterns/AI_TOOL_SCHEMAS.md`): a key the schema does not
 * have is an error, never dropped, or a parent under another name would silently be the current
 * one.
 */
const decodeLookupParams = Schema.decodeUnknownEffect(Schema.toCodecJson(LookupParams), {
  onExcessProperty: 'error',
  errors: 'all'
})

/** Top-level Workflow runtime modules for reading children launched earlier. */
export const lookupModules: ReadonlyArray<ToolModule<AgentToolContext>> = [
  {
    id: 'workflow-subagent-control',
    description: 'Check on and wait for previously launched child agents.',
    tools: ['subagent_status', 'subagent_wait'].map(name =>
      makeTool({
        name,
        description:
          name === 'subagent_status'
            ? 'Read a previously launched child by its original tool call id.'
            : 'Durably wait for a previously launched child by its original tool call id.',
        parameters: LookupParams,
        access: 'read',
        execute: ({ call }) =>
          Effect.succeed(
            ToolResult.make({
              toolCallId: call.id,
              content: 'Workflow orchestration required',
              isError: true
            })
          )
      })
    )
  }
]

const unavailableSubagent = ({ call }: { readonly call: ToolCall }) =>
  Effect.fail(
    new ToolError({
      tool: call.name,
      cause: 'execution',
      message: 'Workflow orchestration required'
    })
  )

export const workflowRuntime = (
  request: AgentRouteRequest,
  context: WorkflowAgentContext,
  options: Pick<AgentTextRuntimeOptions, 'beforeNestedCall'> = {}
) =>
  Effect.gen(function* () {
    const factory = yield* AgentTextRuntimeFactory

    return yield* factory.make(
      request,
      context.userId,
      '/agent/workflow',
      context.childType === undefined
        ? { executeSubagent: unavailableSubagent, modules: lookupModules, ...options }
        : { childType: context.childType }
    )
  }).pipe(Effect.provide(AgentTextRuntimeFactoryLive))

export const assertChildAdmission = (context: WorkflowAgentContext, physicalRunId: string) =>
  Effect.gen(function* () {
    const store = yield* AgentWorkflowStore

    if (context.parentRunId === undefined || context.callId === undefined) {
      const ownership = yield* decodeWorkflowOwnership({
        runId: physicalRunId,
        userId: context.userId
      })

      const registry = yield* store.read(ownership.runId, ownership.userId)

      if (registry.stopped)
        return yield* Effect.fail(
          new WorkflowRegistryError({ message: 'Parent execution is stopped' })
        )

      return
    }

    const ownership = yield* decodeWorkflowOwnership({
      runId: context.parentRunId,
      userId: context.userId
    })

    const registry = yield* store.read(ownership.runId, ownership.userId)

    if (
      registry.stopped ||
      !registry.children.some(
        child => child.callId === context.callId && child.workflowRunId === physicalRunId
      )
    ) {
      return yield* Effect.fail(new WorkflowRegistryError({ message: 'Child execution is fenced' }))
    }
  })

const childControlLayer = Layer.merge(AgentWorkflowStore.layer, ChildWorkflowIdentityLive)

const runChildControl = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(Effect.provide(childControlLayer))

export async function registerWorkflowStep(userId: string) {
  await Effect.runPromise(
    Effect.gen(function* () {
      const identity = yield* ChildWorkflowIdentity
      const store = yield* AgentWorkflowStore

      const ownership = yield* decodeWorkflowOwnership({
        runId: identity.workflowRunId(),
        userId
      })

      yield* store.register(ownership.runId, ownership.userId)
    }).pipe(runChildControl)
  )
}

export type ChildLaunch = {
  readonly parentRunId: string
  readonly userId: string
  readonly callId: string
}

export type WorkflowCallPlan =
  | { readonly type: 'normal' }
  | { readonly type: 'result'; readonly result: unknown }
  | { readonly type: 'lookup'; readonly child: ChildLaunch; readonly wait: boolean }
  | {
      readonly type: 'launch'
      readonly child: ChildLaunch
      readonly background: boolean
      readonly model: string
      readonly workflowRunId: string | null
    }

const failureResult = (callId: string, message: string) =>
  ToolResult.make({ toolCallId: callId, content: message, isError: true })

const withChildHandle = (message: string, callId: string, parentRunId?: string) =>
  `${message}\nUse subagent_status or subagent_wait with tool_call_id=${callId}${parentRunId === undefined ? '' : ` parent_turn_id=${parentRunId}`}.`

const controlFailureResult = (
  callId: string,
  parentRunId: string,
  childCallId: string,
  message: string
) =>
  ToolResult.make({
    toolCallId: callId,
    content: withChildHandle(message, childCallId, parentRunId),
    isError: true,
    structuredContent: {
      type: 'subagent_observation',
      subagent_turn_id: subagentToolTurnId(callId),
      parent_turn_id: parentRunId,
      tool_call_id: childCallId,
      done: false,
      workflow_run_id: null,
      result: null
    }
  })

export const planWorkflowCall = (input: {
  readonly context: unknown
  readonly request: unknown
  readonly call: unknown
}) =>
  Effect.gen(function* () {
    const identity = yield* ChildWorkflowIdentity
    const parentRunId = identity.workflowRunId()
    const context = yield* Schema.decodeUnknownEffect(WorkflowAgentContext)(input.context)
    const call = yield* Schema.decodeUnknownEffect(ToolCall)(input.call)

    if (call.name === 'subagent_status' || call.name === 'subagent_wait') {
      const params = yield* decodeLookupParams(call.params).pipe(Effect.result)

      if (Predicate.isTagged(params, 'Failure'))
        return {
          type: 'result',
          result: yield* Schema.encodeEffect(ToolResult)(
            failureResult(
              call.id,
              withToolArgumentsErrorHint(
                `Invalid child handle: ${params.failure.message}`,
                params.failure
              )
            )
          )
        } as const

      return {
        type: 'lookup',
        child: {
          parentRunId: params.success.parent_turn_id ?? parentRunId,
          userId: context.userId,
          callId: params.success.tool_call_id
        },
        wait: call.name === 'subagent_wait'
      } as const
    }

    if (call.name !== 'subagent') return { type: 'normal' } as const
    let reservationAttempted = false

    return yield* Effect.gen(function* () {
      const request = yield* Schema.decodeUnknownEffect(AgentRouteRequest)(input.request)
      let params: SubagentToolParams | undefined

      const factory = yield* AgentTextRuntimeFactory

      const runtime = yield* factory.make(request, context.userId, '/agent/workflow', {
        executeSubagent: input =>
          Effect.sync(() => {
            params = input.params

            return ToolResult.make({ toolCallId: input.call.id, content: '' })
          })
      })

      const validated = yield* Effect.gen(function* () {
        const executor = yield* ToolExecutor

        return yield* executor.execute(call)
      }).pipe(
        Effect.provide(runtime.layer),
        Effect.catchTag('ToolError', error => Effect.succeed(failureResult(call.id, error.message)))
      )

      if (params === undefined)
        return {
          type: 'result',
          result: yield* Schema.encodeEffect(ToolResult)(validated)
        } as const

      const childRequest = AgentRouteRequest.make({
        sessionId: `${request.sessionId}:subagent:${call.id}`,
        messages: [UserMessage.make({ content: params.prompt })],
        model: params.model ?? runtime.config.model,
        reasoningEffort:
          params.reasoning_effort ?? request.reasoningEffort ?? runtime.config.reasoningEffort
      })

      const store = yield* AgentWorkflowStore

      const ownership = yield* decodeWorkflowOwnership({
        runId: parentRunId,
        userId: context.userId
      })

      const reservation = WorkflowChildRecord.make({
        callId: call.id,
        request: yield* Schema.encodeEffect(AgentRouteRequest)(childRequest),
        subagentType: params.subagent_type,
        description: params.description,
        startedAtMs: Date.now(),
        workflowRunId: null,
        result: null
      })

      reservationAttempted = true

      const registry = yield* store.change(ownership.runId, ownership.userId, {
        type: 'reserve',
        child: reservation
      })

      const child = registry.children.find(child => child.callId === call.id)

      if (registry.stopped || child === undefined)
        return {
          type: 'result',
          result: yield* Schema.encodeEffect(ToolResult)(
            failureResult(call.id, 'Child launch stopped or run child limit reached')
          )
        } as const
      const reservedRequest = yield* Schema.decodeUnknownEffect(AgentRouteRequest)(child.request)

      return {
        type: 'launch',
        child: { parentRunId, userId: context.userId, callId: call.id },
        background: params.background === true,
        model: reservedRequest.model ?? runtime.config.model,
        workflowRunId: child.workflowRunId
      } as const
    }).pipe(
      Effect.catch(error =>
        Effect.gen(function* () {
          const expectedAuthFailure = [
            'WorkflowRunForbidden',
            'OpenAiCodexAuthNotFoundError',
            'OpenAiCodexAuthInvalidError',
            'AnthropicClaudeAuthNotFoundError',
            'AnthropicClaudeAuthInvalidError'
          ].includes(error._tag)

          if (!expectedAuthFailure) {
            // Error messages/causes can contain SQL parameters, prompts or credentials.
            yield* reportError(
              new WorkflowChildPreparationError({
                message: 'Child launch preparation failed'
              }),
              {
                operation: 'agent.workflow.child.prepare',
                runId: parentRunId,
                toolCallId: call.id,
                cause_type: error._tag
              }
            )
          }

          const uncertain = reservationAttempted && !expectedAuthFailure

          if (uncertain) {
            // A commit response can be lost; an immutable duplicate reservation may
            // already have launched. Never free/reuse it or persist a terminal failure.
            const store = yield* AgentWorkflowStore

            const ownership = yield* decodeWorkflowOwnership({
              runId: parentRunId,
              userId: context.userId
            })

            yield* store
              .change(ownership.runId, ownership.userId, {
                type: 'launch-uncertain',
                callId: call.id
              })
              .pipe(
                Effect.catch(recoveryError =>
                  reportError(
                    new WorkflowChildPreparationError({
                      message: 'Child reservation recovery unavailable'
                    }),
                    {
                      operation: 'agent.workflow.child.prepare.recover',
                      runId: parentRunId,
                      toolCallId: call.id,
                      cause_type: recoveryError._tag
                    }
                  )
                )
              )
          }

          const result = yield* Schema.encodeEffect(ToolResult)(
            uncertain
              ? controlFailureResult(
                  call.id,
                  parentRunId,
                  call.id,
                  'Child launch preparation failed'
                )
              : failureResult(call.id, 'Child launch preparation failed')
          )

          return { type: 'result', result } as const
        })
      )
    )
  })

export async function planWorkflowCallStep(input: {
  readonly context: unknown
  readonly request: unknown
  readonly call: unknown
}): Promise<WorkflowCallPlan> {
  return await Effect.runPromise(
    planWorkflowCall(input).pipe(
      runChildControl,
      Effect.provide(AgentTextRuntimeFactoryLive.pipe(Layer.provideMerge(AppLayer))),
      Effect.scoped
    )
  )
}

export const admitChildWorkflow = (input: ChildLaunch) =>
  Effect.gen(function* () {
    const identity = yield* ChildWorkflowIdentity
    const workflowRunId = identity.workflowRunId()
    const store = yield* AgentWorkflowStore

    const ownership = yield* decodeWorkflowOwnership({
      runId: input.parentRunId,
      userId: input.userId
    })

    const registry = yield* store.change(ownership.runId, ownership.userId, {
      type: 'admit',
      callId: input.callId,
      workflowRunId
    })

    const child = registry.children.find(child => child.callId === input.callId)

    if (registry.stopped || child === undefined || child.workflowRunId !== workflowRunId)
      return null

    return {
      request: child.request,
      context: {
        userId: input.userId,
        parentRunId: input.parentRunId,
        callId: input.callId,
        childType: child.subagentType
      }
    }
  })

export async function admitChildWorkflowStep(input: ChildLaunch) {
  return await Effect.runPromise(admitChildWorkflow(input).pipe(runChildControl))
}

export const persistChildTerminal = (
  input: ChildLaunch,
  terminal: { readonly status: 'completed' | 'error'; readonly state: SerializableWorkflowState }
) =>
  Effect.gen(function* () {
    const identity = yield* ChildWorkflowIdentity
    const workflowRunId = identity.workflowRunId()
    const store = yield* AgentWorkflowStore

    const ownership = yield* decodeWorkflowOwnership({
      runId: input.parentRunId,
      userId: input.userId
    })

    const registry = yield* store.read(ownership.runId, ownership.userId)
    const child = registry.children.find(child => child.callId === input.callId)

    if (child === undefined)
      return yield* Effect.fail(new WorkflowRegistryError({ message: 'Child reservation missing' }))
    const request = yield* Schema.decodeUnknownEffect(AgentRouteRequest)(child.request)

    const messages = yield* Schema.decodeUnknownEffect(Schema.Array(AgentMessage))(
      terminal.state.createdMessages
    )

    const usage =
      terminal.state.usage === undefined
        ? zeroAgentUsage
        : yield* Schema.decodeUnknownEffect(AgentUsage)(terminal.state.usage)

    const summary = subagentResultFromEvents([
      AgentEnd.make({ messages, usage, steps: terminal.state.step })
    ])

    const result = makeSubagentToolResult({
      callId: child.callId,
      subagentTurnId: subagentToolTurnId(child.callId),
      subagentType: child.subagentType,
      description: child.description,
      startedAtMs: child.startedAtMs,
      endedAtMs: Date.now(),
      model: request.model ?? '',
      reasoningEffort: request.reasoningEffort,
      status: terminal.status,
      output: terminal.status === 'completed' ? summary.text : 'Child workflow failed',
      usage,
      steps: terminal.state.step
    })

    const encoded = yield* Schema.encodeEffect(ToolResult)(result)
    yield* store.change(ownership.runId, ownership.userId, {
      type: 'complete',
      callId: input.callId,
      workflowRunId,
      result: encoded
    })

    return { status: terminal.status, result: encoded }
  })

export async function persistChildTerminalStep(
  input: ChildLaunch,
  terminal: { readonly status: 'completed' | 'error'; readonly state: SerializableWorkflowState }
) {
  return await Effect.runPromise(persistChildTerminal(input, terminal).pipe(runChildControl))
}

export type ChildRead = WorkflowChildRead

export async function readChildWorkflowStep(
  input: ChildLaunch,
  attemptedRunId?: string
): Promise<ChildRead> {
  return await Effect.runPromise(
    readWorkflowChild(input, attemptedRunId).pipe(
      // Expected model-supplied unavailable handles must resolve inside this step, not
      // reject into durable retries. HTTP keeps the service's typed ownership error.
      Effect.catchTag('WorkflowRunForbidden', () =>
        Schema.encodeEffect(ToolResult)(failureResult(input.callId, 'Child handle not found')).pipe(
          Effect.map(result => ({ done: true, workflowRunId: null, result }))
        )
      ),
      runChildControl,
      Effect.provide(VercelWorkflows.layer)
    )
  )
}

export const attachChildWorkflow = (input: ChildLaunch, workflowRunId: string) =>
  Effect.gen(function* () {
    // Response-path repair: if the child already self-admitted this is a no-op. A lost
    // start response is also safe because the child's own admission does not depend on it.
    const store = yield* AgentWorkflowStore

    const ownership = yield* decodeWorkflowOwnership({
      runId: input.parentRunId,
      userId: input.userId
    })

    const registry = yield* store.change(ownership.runId, ownership.userId, {
      type: 'admit',
      callId: input.callId,
      workflowRunId
    })

    return registry.stopped
      ? null
      : (registry.children.find(child => child.callId === input.callId)?.workflowRunId ?? null)
  })

export async function attachChildWorkflowStep(input: ChildLaunch, workflowRunId: string) {
  return await Effect.runPromise(attachChildWorkflow(input, workflowRunId).pipe(runChildControl))
}

export async function childToolResultStep(input: {
  readonly callId: string
  readonly childCallId?: string
  readonly child: ChildRead
  readonly lookup: boolean
  readonly background?: boolean
  readonly parentRunId?: string
}) {
  return await Effect.runPromise(
    Effect.gen(function* () {
      if (!input.lookup && input.background === true && input.child.workflowRunId !== null) {
        const accepted = {
          callId: input.callId,
          workflowRunId: input.child.workflowRunId
        }

        const acceptedInput =
          input.parentRunId === undefined
            ? accepted
            : { ...accepted, parentTurnId: input.parentRunId }

        return yield* Schema.encodeEffect(ToolResult)(makeSubagentAcceptedToolResult(acceptedInput))
      }

      if (!input.lookup && input.child.done && !input.child.uncertain) return input.child.result

      // Lookup results deliberately nest the original result. They are observations, not new usage
      // deltas.
      const terminal = input.child.done
        ? yield* Schema.decodeUnknownEffect(ToolResult)(input.child.result)
        : undefined

      const content = terminal?.content ?? 'Child is pending or running.'
      const outcomeKnown = input.child.done && !input.child.uncertain

      return yield* Schema.encodeEffect(ToolResult)(
        ToolResult.make({
          toolCallId: input.callId,
          content:
            !outcomeKnown && Predicate.isString(content)
              ? withChildHandle(content, input.childCallId ?? input.callId, input.parentRunId)
              : content,
          isError: terminal?.isError,
          structuredContent: {
            type: 'subagent_observation',
            subagent_turn_id: subagentToolTurnId(input.callId),
            parent_turn_id: input.parentRunId ?? null,
            tool_call_id: input.childCallId ?? input.callId,
            done: outcomeKnown,
            workflow_run_id: input.child.workflowRunId,
            result: input.child.result
          }
        })
      )
    })
  )
}

export async function uncertainChildLaunchStep(input: ChildLaunch) {
  await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* AgentWorkflowStore

      const ownership = yield* decodeWorkflowOwnership({
        runId: input.parentRunId,
        userId: input.userId
      })

      yield* store.change(ownership.runId, ownership.userId, {
        type: 'launch-uncertain',
        callId: input.callId
      })
    }).pipe(runChildControl)
  )
}

export async function childControlFailureStep(
  callId: string,
  parentRunId: string,
  childCallId = callId
) {
  return await Effect.runPromise(
    Schema.encodeEffect(ToolResult)(
      controlFailureResult(
        callId,
        parentRunId,
        childCallId,
        'Child control is unconfirmed; use subagent_status to inspect the reservation. No execution outcome is known.'
      )
    )
  )
}
