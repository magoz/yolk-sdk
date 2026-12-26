import { getStepMetadata, getWorkflowMetadata, getWritable } from 'workflow'
import { Cause, Clock, Effect, Layer, Predicate, Ref, Result, Stream } from 'effect'
import * as Schema from 'effect/Schema'
import {
  durableAgentEventId,
  makeDurableAgentEventSequencerState,
  writeDurableAgentEvent,
  type SerializableWorkflowState,
  type VercelAgentWorkflowModelStepResult,
  type VercelAgentWorkflowToolBatchStepInput,
  type VercelAgentWorkflowToolBatchStepResult
} from '@yolk-sdk/vercel-workflows'

import type { AgentAwaitingInput } from '@yolk-sdk/agent/protocol'
import {
  addAgentUsage,
  AgentEnd,
  AgentError,
  AgentUsage,
  AgentMessage,
  ToolCall,
  ToolResult,
  HitlRequest,
  HitlResponse,
  ToolResultMessage,
  toolResultMessageFromResult,
  ToolExecutionStarted,
  SubagentStarted,
  SubagentCompleted,
  makeSubagentTurnId,
  AgentEvent,
  zeroAgentUsage
} from '@yolk-sdk/agent/protocol'

import {
  AbortError,
  collectModelStep,
  decorateLLMProvider,
  LLMError,
  prepareToolBatch,
  runModelStep,
  runToolBatch,
  ToolError,
  ToolExecutor
} from '@yolk-sdk/agent/loop'

import { AppLayer } from '@/lib/layers'

import { reportError } from '@/lib/services/telemetry/report-error'

import {
  AgentRouteRequest,
  validateAgentRouteDocuments,
  validateAgentRouteImages
} from '@/lib/agents/route-handler'

import {
  AgentWorkflowStore,
  decodeWorkflowOwnership
} from '@/lib/services/agent-workflow/live-layer'
import { answersHitlRequest, WorkflowHitlPause } from '@/lib/services/agent-workflow/registry'

import { addWorkflowToolResultUsage } from './workflow-tool-usage'

import { decodeSavedStep } from './saved-step'
import { AgentWorkflowStepError, workflowErrorEvent, workflowStepError } from './workflow-error'
import { assertChildAdmission, workflowRuntime, WorkflowAgentContext } from './child-control'
import { agentWorkflowHitlHookToken } from './workflow-contract'

type IndexedToolResultMessage = {
  readonly index: number
  readonly message: ToolResultMessage
}

/**
 * Model-visible rejection for dispatch after Stop, shared by tool calls and code mode nested calls.
 */
const workflowStoppedMessage = 'Workflow execution is stopped or unavailable'

const workflowEventStreamId = (workflowRunId: string) => `workflow:${workflowRunId}`

const workflowErrorEventStreamId = (workflowRunId: string) => `workflow:${workflowRunId}:error`

const encodeAgentEvent = Schema.encodeEffect(AgentEvent)

const writeSequencedWorkflowEvent = (input: {
  readonly writer: WritableStreamDefaultWriter<Uint8Array>
  readonly event: AgentEvent
  readonly workflowRunId: string
  readonly step: number
  readonly eventSequence: Ref.Ref<number>
  /** Set on the model call's live events only; host and tool-batch events stay plain. */
  readonly executionId?: string
}) =>
  Effect.gen(function* () {
    const sequence = yield* Ref.get(input.eventSequence)

    const result = yield* writeDurableAgentEvent({
      writer: input.writer,
      encode: encodeAgentEvent,
      event: input.event,
      streamId: workflowEventStreamId(input.workflowRunId),
      step: input.step,
      executionId: input.executionId,
      state: makeDurableAgentEventSequencerState(sequence)
    })

    yield* Ref.set(input.eventSequence, result.nextEventSequence)
  })

/**
 * `<stepId>:<attempt>:<uuid>` of the running step: unique per execution of its body. Call it once
 * per body. `attempt` alone repeats once a step allows retries: Workflow 5.8 re-runs a discarded
 * speculative body of a `maxRetries > 0` step under it (the steps here set `maxRetries = 0`).
 */
const stepExecutionId = () => {
  const { stepId, attempt } = getStepMetadata()

  return `${stepId}:${attempt}:${crypto.randomUUID()}`
}

const closeWorkflowWriter = (writer: WritableStreamDefaultWriter<Uint8Array>) =>
  Effect.promise(() => writer.close())

const releaseWorkflowWriter = (writer: WritableStreamDefaultWriter<Uint8Array>) =>
  Effect.sync(() => writer.releaseLock())

const decodeMessages = (messages: ReadonlyArray<unknown>) =>
  Schema.decodeUnknownEffect(Schema.Array(AgentMessage))(messages)

const decodeNonEmptyMessages = (messages: ReadonlyArray<unknown>) =>
  Schema.decodeUnknownEffect(Schema.NonEmptyArray(AgentMessage))(messages)

const encodeMessage = Schema.encodeUnknownEffect(AgentMessage)

const encodeAgentError = Schema.encodeUnknownEffect(AgentError)

const encodeToolCall = Schema.encodeUnknownEffect(ToolCall)

const encodeHitlRequest = Schema.encodeUnknownEffect(HitlRequest)

/** Admission at the durable hook boundary; stale responses must not enter the batch history. */
export const matchesWorkflowHitlResponse = (
  requests: ReadonlyArray<unknown>,
  response: unknown
): boolean => {
  const decodedRequests = Schema.decodeUnknownResult(Schema.Array(HitlRequest))(requests)
  const decodedResponse = Schema.decodeUnknownResult(HitlResponse)(response)

  if (Result.isFailure(decodedRequests) || Result.isFailure(decodedResponse)) return false

  const current = decodedResponse.success

  return decodedRequests.success.some(request => answersHitlRequest(request, current))
}

/**
 * Filters a hook payload like `matchesWorkflowHitlResponse`; when the workflow takes it, marks
 * the pause delivered so the resume route reports a retried answer as delivered instead of
 * waiting for a hook that is gone. A failed mark fails the step and the platform retries it (the
 * mark is idempotent): after a run's last pause nothing else would ever settle that answer.
 */
export async function acceptWorkflowHitlResponse(input: {
  readonly userId: string
  readonly hookToken: string
  readonly requests: ReadonlyArray<unknown>
  readonly response: unknown
}): Promise<boolean> {
  if (!matchesWorkflowHitlResponse(input.requests, input.response)) return false

  const runId = getWorkflowMetadata().workflowRunId

  await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* AgentWorkflowStore
      const ownership = yield* decodeWorkflowOwnership({ runId, userId: input.userId })
      yield* store.change(ownership.runId, ownership.userId, {
        type: 'deliver',
        hookToken: input.hookToken
      })
    }).pipe(Effect.provide(AgentWorkflowStore.layer.pipe(Layer.provideMerge(AppLayer))))
  )

  return true
}

/** Records the pause before its `AgentAwaitingInput` reaches the client: the route resumes it. */
const recordWorkflowHitlPause = (input: {
  readonly context: WorkflowAgentContext
  readonly workflowRunId: string
  readonly pauseId: string
  readonly hookToken: string
  readonly requests: ReadonlyArray<HitlRequest>
}) =>
  Effect.gen(function* () {
    // Children never pause for a person (no HITL tools, no awaitInput) and own no registry row.
    if (input.context.parentRunId !== undefined) return

    const store = yield* AgentWorkflowStore

    const ownership = yield* decodeWorkflowOwnership({
      runId: input.workflowRunId,
      userId: input.context.userId
    })

    yield* store.change(ownership.runId, ownership.userId, {
      type: 'pause',
      pause: WorkflowHitlPause.make({
        pauseId: input.pauseId,
        hookToken: input.hookToken,
        requests: input.requests,
        answer: null,
        delivered: false
      })
    })
  })

const encodeUsage = Schema.encodeUnknownEffect(AgentUsage)

const decodeHitlResponses = (responses: ReadonlyArray<unknown> | undefined) =>
  responses === undefined
    ? Effect.succeed<ReadonlyArray<HitlResponse>>([])
    : Schema.decodeUnknownEffect(Schema.Array(HitlResponse))(responses)

const decodeStepRequest = (state: SerializableWorkflowState) =>
  Effect.gen(function* () {
    const request = yield* Schema.decodeUnknownEffect(AgentRouteRequest)(state.request)

    const messages = yield* state.messages === undefined
      ? Effect.succeed(request.messages)
      : decodeNonEmptyMessages(state.messages)

    return new AgentRouteRequest({ ...request, messages })
  })

const orderedToolResultMessages = (results: ReadonlyArray<IndexedToolResultMessage>) =>
  [...results].sort((left, right) => left.index - right.index).map(result => result.message)

const workflowAwaitingInput = (input: {
  readonly hookToken: string
  readonly event: AgentAwaitingInput
  readonly eventSequence: number
}) =>
  Effect.gen(function* () {
    const firstRequest = input.event.requests[0]

    if (firstRequest === undefined) {
      return yield* Effect.fail(
        new AgentWorkflowStepError({ message: 'Workflow HITL pause has no requests' })
      )
    }

    return {
      hookToken: input.hookToken,
      requests: yield* Effect.forEach(input.event.requests, request => encodeHitlRequest(request)),
      messages: yield* Effect.forEach(input.event.messages, message => encodeMessage(message)),
      usage: yield* encodeUsage(input.event.usage),
      steps: input.event.steps,
      eventSequence: input.eventSequence
    }
  })

export async function runAgentWorkflowModelStep(input: {
  readonly context: unknown
  readonly state: SerializableWorkflowState
}): Promise<VercelAgentWorkflowModelStepResult> {
  const writable = getWritable<Uint8Array>()
  const writer = writable.getWriter()
  const workflowRunId = getWorkflowMetadata().workflowRunId
  // Every execution of this step (loop retry, redelivery, and a platform retry or speculative
  // re-run once it allows retries) streams from the same `eventSequence`, so its live events carry
  // their own.
  const executionId = stepExecutionId()

  return await Effect.runPromise(
    Effect.gen(function* () {
      const step = yield* decodeSavedStep(input.state.step)
      const request = yield* decodeStepRequest(input.state)
      yield* validateAgentRouteImages(request)
      yield* validateAgentRouteDocuments(request)
      const createdMessages = yield* decodeMessages(input.state.createdMessages)
      const initialUsageInput = input.state.usage

      const initialUsage = yield* initialUsageInput === undefined
        ? Effect.succeed(zeroAgentUsage)
        : Schema.decodeUnknownEffect(AgentUsage)(initialUsageInput)

      const context = yield* Schema.decodeUnknownEffect(WorkflowAgentContext)(input.context)
      yield* assertChildAdmission(context, getWorkflowMetadata().workflowRunId)
      const runtime = yield* workflowRuntime(request, context)
      const store = yield* AgentWorkflowStore
      const eventSequence = yield* Ref.make(input.state.eventSequence ?? 0)

      // Stream construction can happen eagerly during retry setup. Admission belongs at
      // subscription, after the retry delay, before every provider attempt's effects.
      const {
        assistantMessage: currentAssistantMessage,
        toolCalls: currentToolCalls,
        usage: currentUsage,
        stopReason
      } = yield* collectModelStep(
        runModelStep({
          messages: runtime.input.messages,
          systemPrompt: runtime.config.systemPrompt,
          tools: runtime.config.tools,
          reasoningEffort: runtime.input.reasoningEffort ?? runtime.config.reasoningEffort,
          capabilities: runtime.config.capabilities,
          model: runtime.config.model,
          step
        }),
        {
          initialUsage,
          onEvent: event =>
            writeSequencedWorkflowEvent({
              writer,
              event,
              workflowRunId,
              step,
              eventSequence,
              executionId
            })
        }
      ).pipe(
        Effect.provide(
          decorateLLMProvider(provider => ({
            stream: request =>
              Stream.unwrap(
                assertChildAdmission(context, workflowRunId).pipe(
                  Effect.mapError(error =>
                    Predicate.isTagged(error, 'WorkflowRegistryError') ||
                    Predicate.isTagged(error, 'WorkflowRunForbidden')
                      ? new AbortError({ reason: 'user' })
                      : new LLMError({
                          cause: 'provider_error',
                          message: 'Workflow admission unavailable',
                          retryable: false
                        })
                  ),
                  Effect.map(() => provider.stream(request)),
                  Effect.provideService(AgentWorkflowStore, store)
                )
              )
          })).pipe(Layer.provideMerge(runtime.layer))
        )
      )

      const needsContinuation = stopReason === 'tool_use'

      const nextCreatedMessages =
        currentAssistantMessage === undefined
          ? createdMessages
          : [...createdMessages, currentAssistantMessage]

      const nextMessages =
        currentAssistantMessage === undefined
          ? runtime.input.messages
          : [...runtime.input.messages, currentAssistantMessage]

      if (!needsContinuation) {
        yield* writeSequencedWorkflowEvent({
          writer,
          event: AgentEnd.make({
            messages: nextCreatedMessages,
            steps: step,
            usage: currentUsage
          }),
          workflowRunId,
          step,
          eventSequence
        })
      }

      const nextEventSequence = yield* Ref.get(eventSequence)

      return {
        done: !needsContinuation,
        messages: yield* Effect.forEach(nextMessages, message => encodeMessage(message)),
        createdMessages: yield* Effect.forEach(nextCreatedMessages, message =>
          encodeMessage(message)
        ),
        toolCalls: yield* Effect.forEach(currentToolCalls, call => encodeToolCall(call)),
        usage: yield* encodeUsage(currentUsage),
        step,
        eventSequence: nextEventSequence
      }
    }).pipe(
      Effect.ensuring(releaseWorkflowWriter(writer)),
      Effect.provide(AgentWorkflowStore.layer.pipe(Layer.provideMerge(AppLayer))),
      Effect.scoped
    )
  )
}

export async function runAgentWorkflowToolBatchStep(input: {
  readonly context: unknown
  readonly request: unknown
  readonly calls: ReadonlyArray<unknown>
  readonly createdMessages: ReadonlyArray<unknown>
  readonly hitlResponses?: ReadonlyArray<unknown>
  readonly awaitingRequests?: ReadonlyArray<unknown> | undefined
  readonly usage?: unknown
  readonly step?: number
  readonly eventSequence?: number | undefined
  readonly preflightOnly?: boolean
  readonly result?: unknown
  readonly eventNamespace?: string
  readonly executionStartedAtMs?: number
}): Promise<
  VercelAgentWorkflowToolBatchStepResult & { readonly executableIds?: ReadonlyArray<string> }
> {
  const writable = getWritable<Uint8Array>()
  const writer = writable.getWriter()
  const workflowRunId = getWorkflowMetadata().workflowRunId

  const eventRunId =
    input.eventNamespace === undefined
      ? workflowRunId
      : `${workflowRunId}:tool:${input.eventNamespace}`

  let latestUsage = zeroAgentUsage
  let latestEventSequence = input.eventSequence
  let latestToolResultMessages: ReadonlyArray<ToolResultMessage> = []

  const result = await Effect.runPromiseExit(
    Effect.gen(function* () {
      const step = yield* decodeSavedStep(input.step)
      const request = yield* Schema.decodeUnknownEffect(AgentRouteRequest)(input.request)
      const calls = yield* Schema.decodeUnknownEffect(Schema.Array(ToolCall))(input.calls)
      const createdMessages = yield* decodeMessages(input.createdMessages)
      const hitlResponses = yield* decodeHitlResponses(input.hitlResponses)

      // Unique per pause: a batch pauses again only after it took one more answer.
      const hookToken = agentWorkflowHitlHookToken({
        runId: workflowRunId,
        step,
        answers: hitlResponses.length
      })

      // The pause being resumed: an unanswered approval stays pending even after a policy change.
      const awaitingRequests =
        input.awaitingRequests === undefined
          ? undefined
          : yield* Schema.decodeUnknownEffect(Schema.Array(HitlRequest))(input.awaitingRequests)

      const usageInput = input.usage

      const usage = yield* usageInput === undefined
        ? Effect.succeed(zeroAgentUsage)
        : Schema.decodeUnknownEffect(AgentUsage)(usageInput)

      latestUsage = usage
      const context = yield* Schema.decodeUnknownEffect(WorkflowAgentContext)(input.context)
      yield* assertChildAdmission(context, getWorkflowMetadata().workflowRunId)

      const store = yield* AgentWorkflowStore

      // Code mode nested calls bypass the ToolExecutor decorator below, so they get the same
      // stop/admission check before each dispatch.
      const runtime = yield* workflowRuntime(request, context, {
        beforeNestedCall: () =>
          assertChildAdmission(context, workflowRunId).pipe(
            Effect.provideService(AgentWorkflowStore, store),
            Effect.mapError(() => workflowStoppedMessage)
          )
      })

      const prepared = yield* prepareToolBatch({
        calls,
        tools: runtime.config.tools,
        inputs: runtime.config.inputs,
        responses: hitlResponses,
        awaitingRequests
      })

      if (input.preflightOnly === true && prepared.pendingRequests.length === 0) {
        return {
          messages: [],
          createdMessages: input.createdMessages,
          usage: input.usage,
          eventSequence: input.eventSequence,
          executableIds: prepared.callsToExecute.map(item => item.call.id)
        }
      }

      const suppliedResult =
        input.result === undefined
          ? undefined
          : yield* Schema.decodeUnknownEffect(ToolResult)(input.result)

      const toolResultMessages = yield* Ref.make<ReadonlyArray<IndexedToolResultMessage>>([])
      const cumulativeUsage = yield* Ref.make(usage)
      const awaitingInput = yield* Ref.make<AgentAwaitingInput | undefined>(undefined)
      const eventSequence = yield* Ref.make(input.eventSequence ?? 0)

      const toolStream = runToolBatch({
        calls,
        tools: runtime.config.tools,
        inputs: runtime.config.inputs,
        hitlResponses,
        awaitingRequests,
        model: runtime.config.model,
        createdMessages,
        step,
        usage
      })

      const executor = yield* ToolExecutor.pipe(Effect.provide(runtime.layer))
      yield* toolStream.pipe(
        Stream.provideService(ToolExecutor, {
          execute: (call, options) =>
            assertChildAdmission(context, workflowRunId).pipe(
              Effect.provideService(AgentWorkflowStore, store),
              Effect.mapError(
                () =>
                  new ToolError({
                    tool: call.name,
                    cause: 'execution',
                    message: workflowStoppedMessage
                  })
              ),
              Effect.flatMap(() => {
                // Interaction results settle only through the host receipt port;
                // a supplied replay must never stand in for an admitted execution.
                if (
                  suppliedResult !== undefined &&
                  runtime.config.tools.some(
                    tool => tool.name === call.name && tool.interaction !== undefined
                  )
                ) {
                  return Effect.fail(
                    new ToolError({
                      tool: call.name,
                      cause: 'denied',
                      message: `Interaction tool "${call.name}" cannot replay a supplied result.`
                    })
                  )
                }

                return suppliedResult === undefined
                  ? executor.execute(call, options)
                  : Effect.succeed(suppliedResult)
              })
            )
        }),
        Stream.filter(
          event =>
            input.executionStartedAtMs === undefined ||
            (!Predicate.isTagged(event, 'ToolExecutionStarted') &&
              !Predicate.isTagged(event, 'SubagentStarted'))
        ),
        Stream.map(event =>
          Predicate.isTagged(event, 'SubagentCompleted') && input.executionStartedAtMs !== undefined
            ? SubagentCompleted.make({
                ...event,
                durationMs: Math.max(
                  0,
                  (event.createdAtMs ?? input.executionStartedAtMs) - input.executionStartedAtMs
                )
              })
            : event
        ),
        Stream.runForEach(event =>
          (Predicate.isTagged(event, 'AgentAwaitingInput')
            ? Ref.get(eventSequence).pipe(
                Effect.flatMap(sequence =>
                  recordWorkflowHitlPause({
                    context,
                    workflowRunId,
                    // The id `writeSequencedWorkflowEvent` gives this event below: the client
                    // names the pause by it when it answers.
                    pauseId: durableAgentEventId({
                      streamId: workflowEventStreamId(eventRunId),
                      step,
                      eventSequence: sequence
                    }),
                    hookToken,
                    requests: event.requests
                  })
                ),
                Effect.provideService(AgentWorkflowStore, store)
              )
            : Effect.void
          ).pipe(
            Effect.andThen(
              writeSequencedWorkflowEvent({
                writer,
                event,
                workflowRunId: eventRunId,
                step,
                eventSequence
              })
            ),
            Effect.tap(() =>
              Ref.get(eventSequence).pipe(
                Effect.tap(sequence =>
                  Effect.sync(() => {
                    latestEventSequence = sequence
                  })
                )
              )
            ),
            Effect.flatMap(() => {
              if (Predicate.isTagged(event, 'AgentAwaitingInput')) {
                return Ref.set(awaitingInput, event)
              }

              if (
                !Predicate.isTagged(event, 'ToolExecutionCompleted') &&
                !Predicate.isTagged(event, 'ToolExecutionAccepted')
              ) {
                return Effect.void
              }

              return Effect.gen(function* () {
                if (Predicate.isTagged(event, 'ToolExecutionCompleted')) {
                  yield* Ref.update(cumulativeUsage, current =>
                    addWorkflowToolResultUsage(current, event.result)
                  )
                }

                latestUsage = yield* Ref.get(cumulativeUsage)
                yield* Ref.update(toolResultMessages, messages => {
                  const callIndex = calls.findIndex(call => call.id === event.result.toolCallId)

                  const nextMessages = [
                    ...messages,
                    {
                      index: callIndex < 0 ? calls.length : callIndex,
                      message: toolResultMessageFromResult(event.result)
                    }
                  ]

                  latestToolResultMessages = orderedToolResultMessages(nextMessages)

                  return nextMessages
                })
              })
            })
          )
        ),
        Effect.provide(runtime.layer)
      )

      const messages = orderedToolResultMessages(yield* Ref.get(toolResultMessages))
      const nextCreatedMessages = [...createdMessages, ...messages]
      const currentAwaitingInput = yield* Ref.get(awaitingInput)
      const currentUsage = yield* Ref.get(cumulativeUsage)
      const nextEventSequence = yield* Ref.get(eventSequence)

      return {
        messages: yield* Effect.forEach(messages, message => encodeMessage(message)),
        createdMessages: yield* Effect.forEach(nextCreatedMessages, message =>
          encodeMessage(message)
        ),
        usage: yield* encodeUsage(currentUsage),
        awaitingInput:
          currentAwaitingInput === undefined
            ? undefined
            : yield* workflowAwaitingInput({
                hookToken,
                event: currentAwaitingInput,
                eventSequence: nextEventSequence
              }),
        eventSequence: nextEventSequence
      }
    }).pipe(
      Effect.ensuring(releaseWorkflowWriter(writer)),
      Effect.provide(AgentWorkflowStore.layer.pipe(Layer.provideMerge(AppLayer))),
      Effect.scoped
    )
  )

  if (Predicate.isTagged(result, 'Success')) {
    return result.value
  }

  if (Cause.hasDies(result.cause) || Cause.hasInterrupts(result.cause)) {
    return await Effect.runPromise(Effect.failCause(result.cause))
  }

  const expectedFailure = Cause.findFail(result.cause)

  if (Result.isFailure(expectedFailure)) {
    return await Effect.runPromise(Effect.failCause(result.cause))
  }

  const failureMessages = await Effect.runPromise(
    Effect.forEach(latestToolResultMessages, message => encodeMessage(message))
  )

  return {
    messages: failureMessages,
    createdMessages: [...input.createdMessages, ...failureMessages],
    usage: await Effect.runPromise(encodeUsage(latestUsage)),
    eventSequence: latestEventSequence,
    failure: await Effect.runPromise(
      encodeAgentError(workflowErrorEvent(expectedFailure.success.error))
    )
  }
}

export async function closeAgentWorkflowStream() {
  const writable = getWritable<Uint8Array>()
  const writer = writable.getWriter()

  await Effect.runPromise(closeWorkflowWriter(writer).pipe(Effect.catch(() => Effect.void)))
}

export async function writeAgentWorkflowError(error: unknown) {
  const writable = getWritable<Uint8Array>()
  const writer = writable.getWriter()
  const workflowRunId = getWorkflowMetadata().workflowRunId

  await Effect.runPromise(
    writeDurableAgentEvent({
      writer,
      encode: encodeAgentEvent,
      event: workflowErrorEvent(error),
      streamId: workflowErrorEventStreamId(workflowRunId),
      step: 0,
      state: makeDurableAgentEventSequencerState()
    }).pipe(
      Effect.asVoid,
      Effect.tap(() => reportError(workflowStepError(error), { operation: 'agent.workflow.step' })),
      Effect.catch(() => Effect.void),
      Effect.ensuring(closeWorkflowWriter(writer))
    )
  )
}

export async function mergeWorkflowToolResultsStep(
  input: VercelAgentWorkflowToolBatchStepInput,
  results: ReadonlyArray<VercelAgentWorkflowToolBatchStepResult>,
  executionFailure?: unknown
) {
  return await Effect.runPromise(
    Effect.gen(function* () {
      const usageInput = input.usage

      let usage = yield* usageInput === undefined
        ? Effect.succeed(zeroAgentUsage)
        : Schema.decodeUnknownEffect(AgentUsage)(usageInput)

      for (const result of results) {
        const resultUsageInput = result.usage
        usage = addAgentUsage(
          usage,
          yield* resultUsageInput === undefined
            ? Effect.succeed(zeroAgentUsage)
            : Schema.decodeUnknownEffect(AgentUsage)(resultUsageInput)
        )
      }

      const messages = results.flatMap(result => result.messages)
      const calls = yield* Schema.decodeUnknownEffect(Schema.Array(ToolCall))(input.calls)
      const decoded = yield* Schema.decodeUnknownEffect(Schema.Array(ToolResultMessage))(messages)

      const complete =
        decoded.length === calls.length &&
        decoded.every((message, index) => message.toolCallId === calls[index]?.id) &&
        results.every(result => result.awaitingInput === undefined)

      const failure =
        (executionFailure === undefined
          ? undefined
          : yield* encodeAgentError(workflowErrorEvent(executionFailure))) ??
        results.find(result => result.failure !== undefined)?.failure ??
        (complete
          ? undefined
          : yield* encodeAgentError(
              AgentError.make({
                code: 'tool_error',
                message: 'Workflow tool batch did not produce one ordered result per call',
                retryable: false
              })
            ))

      const createdMessages = [...input.createdMessages, ...messages]
      const encodedUsage = yield* encodeUsage(usage)

      if (failure === undefined) {
        return {
          messages,
          createdMessages,
          usage: encodedUsage,
          eventSequence: input.eventSequence
        }
      }

      return {
        messages,
        createdMessages,
        usage: encodedUsage,
        eventSequence: input.eventSequence,
        failure
      }
    })
  )
}

export async function startWorkflowChildToolStep(input: {
  readonly context: unknown
  readonly request: unknown
  readonly call: unknown
  readonly step?: number
  readonly eventNamespace: string
  readonly childModel: string | null
}) {
  const workflowRunId = getWorkflowMetadata().workflowRunId
  const writer = getWritable<Uint8Array>().getWriter()

  return await Effect.runPromise(
    Effect.gen(function* () {
      const step = yield* decodeSavedStep(input.step)
      const context = yield* Schema.decodeUnknownEffect(WorkflowAgentContext)(input.context)
      yield* assertChildAdmission(context, workflowRunId)
      const call = yield* Schema.decodeUnknownEffect(ToolCall)(input.call)
      const startedAtMs = yield* Clock.currentTimeMillis
      const events: AgentEvent[] = [ToolExecutionStarted.make({ call, createdAtMs: startedAtMs })]

      if (call.name === 'subagent' && input.childModel !== null) {
        const params = yield* Schema.decodeUnknownEffect(
          Schema.Struct({ subagent_type: Schema.String, description: Schema.String })
        )(call.params)

        events.push(
          SubagentStarted.make({
            parentToolCallId: call.id,
            subagentTurnId: makeSubagentTurnId(call.id),
            subagentType: params.subagent_type,
            description: params.description,
            model: input.childModel,
            createdAtMs: startedAtMs
          })
        )
      }

      const eventSequence = yield* Ref.make(0)

      for (const event of events)
        yield* writeSequencedWorkflowEvent({
          writer,
          event,
          workflowRunId: `${workflowRunId}:tool:${input.eventNamespace}`,
          step,
          eventSequence
        })

      return { startedAtMs, eventSequence: yield* Ref.get(eventSequence) }
    }).pipe(
      Effect.ensuring(releaseWorkflowWriter(writer)),
      Effect.provide(AgentWorkflowStore.layer)
    )
  )
}

export async function executableWorkflowCallStep(call: unknown, ids: ReadonlyArray<string>) {
  return await Effect.runPromise(
    Schema.decodeUnknownEffect(ToolCall)(call).pipe(
      Effect.map(call => (ids.includes(call.id) ? call.id : null))
    )
  )
}
