// @vitest-environment node
// Pending #474, the second of the two module-mocking exceptions (`tools/oxlint/AGENTS.md`): this
// suite still mocks `workflow`, `workflow/api` (the host pattern
// `packages/vercel-workflows/README.md` documents), `@/lib/layers` and `./text-response`. The
// Workflow steps import those modules directly, so typed fakes need a host port the example's
// Workflow runtime does not have yet. Remove this once the suite injects them.
/* oxlint-disable anti-slop/no-module-mocking */
import { Effect, Layer, Predicate, Result, Stream, type LogLevel, type References } from 'effect'
import { EffectDrizzleQueryError } from 'drizzle-orm/effect-core/errors'
import { getWorkflowMetadata, type sleep as workflowSleep } from 'workflow'
import { HookNotFoundError, WorkflowRunNotFoundError } from 'workflow/errors'
import * as Schema from 'effect/Schema'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AgentEvent,
  AgentUsage,
  AssistantAgentMessage,
  AssistantTextPart,
  HitlRequest,
  HitlResponse,
  HostToolCallPart,
  InputDescriptor,
  InputRequest,
  InputResponse,
  ToolCall,
  ToolResult,
  ToolResultMessage,
  UserMessage,
  ToolApprovalPolicy,
  ToolApprovalResponse,
  type InputToolHandler
} from '@yolk-sdk/agent/protocol'
import {
  ContextTransformer,
  LLMDone,
  LLMError,
  LLMUsage,
  LLMProvider,
  LLMTextDelta,
  LLMToolCall,
  LoopConfig,
  ToolExecutor,
  type LLMRequest
} from '@yolk-sdk/agent/loop'
import { makeInputTool, makeSubagentToolRegistration, makeTool } from '@yolk-sdk/agent/tools'
import { TestWorkflowWorld } from '@yolk-sdk/vercel-workflows/testing'
import { AgentRouteRequest } from '@/lib/agents/route-handler'
import { agentTextCapabilities } from '@/lib/agents/text-agent-config'
import {
  AgentWorkflowStore,
  decodeWorkflowOwnership,
  WorkflowRunForbidden
} from '@/lib/services/agent-workflow/live-layer'
import {
  emptyWorkflowRegistry,
  isHitlPausePending,
  transitionWorkflowRegistry,
  WorkflowHitlAnswer,
  WorkflowHitlPause,
  WorkflowRegistry,
  WorkflowRegistryError
} from '@/lib/services/agent-workflow/registry'
import { stopAgentWorkflow } from '@/lib/services/agent-workflow/stop'
import { resumeWorkflowHitlAnswer } from '@/lib/services/agent-workflow/hitl-resume'
import { maxHitlAnsweredPauses } from '@/lib/services/agent-workflow/policy'
import { VercelWorkflows } from '@yolk-sdk/vercel-workflows/effect'
import { AppLayer } from '@/lib/layers'
import { reportError } from '@/lib/services/telemetry/report-error'
import { reportWarning } from '@/lib/services/telemetry/report-warning'
import { admitTelemetryLogContext } from '@/lib/services/telemetry/telemetry-context'
import type { makeAgentTextRuntime } from './text-response'
import { acceptWorkflowHitlResponseStep, runAgentWorkflow } from './run-agent-workflow'
import { readChildWorkflowStep } from './workflow-child-steps'

type CapturedLogEntry = {
  readonly message: unknown
  readonly logLevel: LogLevel.LogLevel
  readonly annotations: ReturnType<typeof References.CurrentLogAnnotations.defaultValue>
}

const capturedLogs = vi.hoisted(() => {
  const entries: Array<CapturedLogEntry> = []

  return {
    entries,
    record(entry: CapturedLogEntry) {
      entries.push(entry)
    },
    clear() {
      entries.length = 0
    }
  }
})

const reportedLogs = () =>
  capturedLogs.entries.filter(
    entry =>
      entry.annotations.error_type !== undefined || entry.annotations.warning_type !== undefined
  )

// Exercise the real host entrypoints, loop, serializers, registry transitions and tool dispatch.
// Only provider/runtime construction, persistence and the platform transport are behavioral fakes.
// AppLayer is still a test Layer (no Auth/Db/OTel); it owns a capturing Effect Logger so
// real reportError emission is observed without mocking the reporter.
vi.mock('@/lib/layers', async () => {
  const { Logger } = await import('effect')
  const { CurrentLogAnnotations } = await import('effect/References')

  return {
    AppLayer: Logger.layer([
      Logger.make(options => {
        capturedLogs.record({
          message: options.message,
          logLevel: options.logLevel,
          annotations: { ...options.fiber.getRef(CurrentLogAnnotations) }
        })
      })
    ])
  }
})

vi.mock('./text-response', () => ({
  makeAgentTextRuntime: (...args: Parameters<typeof makeAgentTextRuntime>) =>
    runtimeFactory(...args)
}))

let inlineStepExecutions = 0

vi.mock('workflow', async () => {
  const { testWorkflowModule } = await import('@yolk-sdk/vercel-workflows/testing')

  const sleep: typeof workflowSleep = async duration => {
    sleepDurations.push(duration)

    // Test-harness runaway guard, not a claim about platform quotas.
    if (autoSleep) {
      if (advanceSleepClock && Predicate.isNumber(duration)) vi.setSystemTime(Date.now() + duration)

      if (sleepDurations.length > 40) throw new Error('Unbounded observation')

      return
    }

    sleeping.release()
    await new Promise<void>(resolve => sleepers.push(resolve))
  }

  return {
    ...testWorkflowModule,
    createHook: <T>(input: { token: string }) => {
      hitlEntered.release()

      if (hookGate === undefined) return testWorkflowModule.createHook<T>(input)

      // The workflow has reached its hook, but the platform opens it only after the gate.
      let opened: ReturnType<typeof testWorkflowModule.createHook<T>> | undefined

      const hook = hookGate.promise.then(() => {
        opened = testWorkflowModule.createHook<T>(input)

        return opened
      })

      return Object.assign(hook, { [Symbol.dispose]: () => opened?.[Symbol.dispose]() })
    },
    // Steps run inline here, outside a platform step context: each call is a fresh execution.
    getStepMetadata: () => {
      inlineStepExecutions += 1

      return {
        stepName: 'inline-step',
        stepId: `inline-step-${inlineStepExecutions}`,
        stepStartedAt: new Date(0),
        attempt: 1
      }
    },
    sleep
  }
})

vi.mock('workflow/api', () => ({
  start: async <A extends unknown[], R>(fn: (...args: A) => Promise<R>, args: A) => {
    workflowStarts++

    if (rejectStart) throw new Error('launch transport failed')
    const run = await world.sdk.start(fn, args)

    if (loseStartResponse) throw new Error('start response lost')

    return run
  },
  getRun: <R>(runId: string) => {
    const run = world.sdk.getRun<R>(runId)

    return {
      runId,
      getReadable: run.getReadable,
      cancel: run.cancel,
      get returnValue() {
        return run.returnValue
      },
      get status() {
        statusReads++

        return missingStatus
          ? Promise.reject(new WorkflowRunNotFoundError(runId))
          : failStatus
            ? Promise.reject(new Error('platform unavailable'))
            : run.status
      }
    }
  },
  resumeHook: async (token: string, payload: unknown) => {
    try {
      await world.sdk.resumeHook(token, payload)
    } catch (error) {
      hookMisses++
      throw error
    }
  }
}))

const latch = () => {
  let release = () => {}

  const promise = new Promise<void>(resolve => {
    release = resolve
  })

  return { promise, release }
}

let world: TestWorkflowWorld

let sleeping = latch()

let childEntered = latch()

let childGate = latch()

let hitlEntered = latch()

let hookGate: ReturnType<typeof latch> | undefined

let hookMisses = 0

let failDeliver = 0

let sleepers: Array<() => void> = []

let sleepDurations: unknown[] = []

let autoSleep = false

let advanceSleepClock = false

let missingStatus = false

let rejectStart = false

let loseStartResponse = false

let retryChild = false

let childQuestion = false

let failStatus = false

let failAttachment = false

let loseReservationResponse = false

let failRead = false

let failReadArmed = false

let failChild = false

let failComplete = false

let completionAttempts = 0

let statusReads = 0

let preparationFailure: WorkflowRegistryError | WorkflowRunForbidden | undefined

let parentInputCall = false

let siblingInputCall = false

let background = true

let childModel: string | undefined

let gated = false

let waitAfterFailure = false

let previousParent: string | undefined

let childToolCalls = 0

let workflowStarts = 0

let requests: LLMRequest[] = []

let parentStream:
  | ((request: LLMRequest) => Stream.Stream<LLMTextDelta | LLMToolCall | LLMUsage | LLMDone>)
  | undefined

let registries = new Map<string, { userId: string; state: WorkflowRegistry }>()

const originalStoreLayer = AgentWorkflowStore.layer

const childCall = () => {
  const params = {
    description: 'Research',
    prompt: 'Only child context',
    subagent_type: 'general'
  }

  const modelParams = childModel === undefined ? params : { ...params, model: childModel }

  return ToolCall.make({
    id: 'child-call',
    name: 'subagent',
    params: { ...modelParams, background }
  })
}

const reply = (calls: ToolCall[]) =>
  Stream.fromIterable([
    ...calls.map(call => LLMToolCall.make({ call })),
    LLMDone.make({ stopReason: 'tool_use' })
  ])

const childUsage = AgentUsage.make({ input: { total: 12 }, output: { total: 4 } })

const finished = (text: string) =>
  Stream.fromIterable([
    LLMTextDelta.make({ text }),
    ...(text === 'Child final answer' ? [LLMUsage.make({ usage: childUsage })] : []),
    LLMDone.make({ stopReason: 'stop' })
  ])

const provider = (child: boolean) =>
  Layer.succeed(LLMProvider, {
    stream: (request: LLMRequest) => {
      requests.push(request)

      if (!child && parentStream !== undefined) return parentStream(request)

      const results = request.messages.filter(message => Predicate.isTagged(message, 'ToolResult'))

      if (child) {
        if (results.length > 0) return finished('Child final answer')
        childEntered.release()

        if (retryChild || failChild)
          return Stream.fail(
            new LLMError({ cause: 'rate_limit', message: 'Retry later', retryable: retryChild })
          )

        return Stream.fromEffect(Effect.promise(() => childGate.promise)).pipe(
          Stream.flatMap(() =>
            reply([
              childQuestion
                ? ToolCall.make({
                    id: 'child-question',
                    name: 'question',
                    params: {
                      questions: [
                        {
                          id: 'choice',
                          prompt: 'Pick one',
                          options: [{ id: 'a', label: 'A' }],
                          allowCustom: true
                        }
                      ]
                    }
                  })
                : ToolCall.make({ id: 'child-read', name: 'read', params: {} })
            ])
          )
        )
      }

      if (request.model === 'follow-up') {
        return results.length === 0
          ? reply([
              ToolCall.make({
                id: 'lookup',
                name: 'subagent_status',
                params: { tool_call_id: 'child-call', parent_turn_id: previousParent }
              })
            ])
          : finished('Follow-up done')
      }

      if (parentInputCall && results.length === 0)
        return reply([
          ToolCall.make({ id: 'nick-call', name: 'nickname', params: {} }),
          ...(siblingInputCall
            ? [ToolCall.make({ id: 'nick-sibling', name: 'nickname', params: {} })]
            : [])
        ])

      if (results.length === 0)
        return reply([
          childCall(),
          ...(gated ? [ToolCall.make({ id: 'gated', name: 'gated', params: {} })] : [])
        ])

      if (waitAfterFailure && !results.some(result => result.toolCallId === 'wait')) {
        return reply([
          ToolCall.make({
            id: 'wait',
            name: 'subagent_wait',
            params: { tool_call_id: 'child-call' }
          })
        ])
      }

      return finished('Parent done')
    }
  })

const runtimeFactory: typeof makeAgentTextRuntime = (request, userId, _route, options = {}) => {
  const child = options.childType !== undefined

  const tool = makeSubagentToolRegistration({
    subagents: [{ name: 'general', description: 'Research' }],
    models: [{ id: 'child-model', description: 'Alternate child model' }],
    background: true,
    execute:
      options.executeSubagent ??
      (() => Effect.succeed(ToolResult.make({ toolCallId: '', content: 'unavailable' })))
  })

  const read = makeTool({
    name: 'read',
    description: 'Read',
    parameters: Schema.Struct({}),
    access: 'read',
    execute: ({ call }) =>
      Effect.sync(() => {
        childToolCalls++

        return ToolResult.make({ toolCallId: call.id, content: 'read result' })
      })
  })

  const approval = makeTool({
    name: 'gated',
    description: 'Write',
    parameters: Schema.Struct({}),
    access: 'write',
    approval: ToolApprovalPolicy.make({ mode: 'manual' }),
    execute: ({ call }) =>
      Effect.succeed(ToolResult.make({ toolCallId: call.id, content: 'written' }))
  })

  const nickname = makeInputTool({
    name: 'nickname',
    description: 'Collect a nickname.',
    response: Schema.String.pipe(Schema.check(Schema.isNonEmpty())),
    renderer: 'nickname-field',
    title: 'Nickname'
  })

  const tools = child
    ? [read]
    : [tool, read, approval, nickname, ...(options.modules ?? []).flatMap(module => module.tools)]

  const inputs: Readonly<Record<string, InputToolHandler>> = Object.fromEntries(
    tools.flatMap(registration =>
      registration.input === undefined ? [] : [[registration.def.name, registration.input]]
    )
  )

  return Effect.succeed({
    input: request,
    config: {
      model: request.model ?? 'parent',
      reasoningEffort: 'high',
      systemPrompt: child ? 'Child' : 'Parent',
      tools: tools.map(tool => tool.def),
      inputs,
      capabilities: agentTextCapabilities
    },
    layer: Layer.mergeAll(
      ContextTransformer.identity,
      LoopConfig.defaultLayer,
      provider(child),
      Layer.succeed(ToolExecutor, {
        execute: call => {
          const registration = tools.find(tool => tool.def.name === call.name)

          if (registration === undefined)
            return Effect.succeed(
              ToolResult.make({ toolCallId: call.id, content: 'not found', isError: true })
            )

          return registration.execute({
            call,
            context: { userId, surface: 'text', route: '/agent/workflow', subagent: child }
          })
        }
      })
    )
  })
}

beforeEach(() => {
  world = new TestWorkflowWorld()
  registries = new Map()
  sleeping = latch()
  childEntered = latch()
  childGate = latch()
  hitlEntered = latch()
  hookGate = undefined
  hookMisses = 0
  failDeliver = 0
  sleepers = []
  sleepDurations = []
  autoSleep = false
  advanceSleepClock = false
  missingStatus = false
  rejectStart = false
  loseStartResponse = false
  retryChild = false
  childQuestion = false
  failStatus = false
  failAttachment = false
  loseReservationResponse = false
  failRead = false
  failReadArmed = false
  failChild = false
  failComplete = false
  completionAttempts = 0
  statusReads = 0
  preparationFailure = undefined
  capturedLogs.clear()
  parentInputCall = false
  siblingInputCall = false
  background = true
  childModel = undefined
  gated = false
  waitAfterFailure = false
  previousParent = undefined
  childToolCalls = 0
  workflowStarts = 0
  requests = []
  parentStream = undefined

  const row = (
    runId: string,
    userId: string
  ): Effect.Effect<{ userId: string; state: WorkflowRegistry }, WorkflowRunForbidden> => {
    const value = registries.get(runId)

    return value?.userId === userId
      ? Effect.succeed(value)
      : Effect.fail(new WorkflowRunForbidden({ message: 'Not found' }))
  }

  AgentWorkflowStore.layer = Layer.succeed(AgentWorkflowStore, {
    register: (runId, userId) =>
      Effect.sync(() => {
        if (!registries.has(runId))
          registries.set(runId, { userId, state: emptyWorkflowRegistry() })

        return undefined
      }),
    read: (runId, userId) =>
      row(runId, userId).pipe(
        Effect.flatMap(row => {
          if (failReadArmed && getWorkflowMetadata().workflowRunId === runId) {
            failReadArmed = false

            return Effect.fail(
              new EffectDrizzleQueryError({
                query: 'read owned registry',
                params: [],
                cause: 'Storage unavailable'
              })
            )
          }

          return Effect.succeed(row.state)
        })
      ),
    change: (runId, userId, command) =>
      Effect.gen(function* () {
        const value = yield* row(runId, userId)

        if (
          command.type === 'admit' &&
          failAttachment &&
          getWorkflowMetadata().workflowRunId === runId
        )
          return yield* Effect.fail(
            new WorkflowRegistryError({ message: 'Attachment response unavailable' })
          )

        if (command.type === 'deliver' && failDeliver > 0) {
          failDeliver -= 1

          return yield* Effect.fail(new WorkflowRegistryError({ message: 'Write unavailable' }))
        }

        if (command.type === 'complete') {
          completionAttempts += 1

          if (failComplete) {
            return yield* Effect.fail(
              new WorkflowRegistryError({ message: 'Terminal storage unavailable' })
            )
          }
        }

        if (command.type === 'reserve' && preparationFailure !== undefined) {
          return yield* Effect.fail(preparationFailure)
        }

        value.state = transitionWorkflowRegistry(value.state, command)

        if (command.type === 'reserve' && loseReservationResponse)
          return yield* Effect.fail(new WorkflowRegistryError({ message: 'Commit response lost' }))

        if (command.type === 'admit' && failRead && getWorkflowMetadata().workflowRunId === runId)
          failReadArmed = true

        return value.state
      })
  })
})

afterEach(() => {
  vi.useRealTimers()
  AgentWorkflowStore.layer = originalStoreLayer
})

const launch = async (model: string | null = 'parent', userId = 'owner') => {
  const request = await Effect.runPromise(
    Schema.encodeEffect(AgentRouteRequest)(
      AgentRouteRequest.make({
        sessionId: 'session',
        messages: [UserMessage.make({ content: 'Parent private context' })],
        model: model ?? undefined
      })
    )
  )

  return world.start(runAgentWorkflow, [{ userId, request }]).runId
}

const childId = (parent: string) => {
  const id = registries.get(parent)?.state.children[0]?.workflowRunId

  if (!id) throw new Error('Expected admitted child')

  return id
}

const nickname = (id: string, data: string) =>
  InputResponse.make({
    requestId: `input:nickname:${id}`,
    toolCallId: id,
    outcome: 'submitted',
    source: 'user',
    data
  })

// Bounds `resumePauseHook`: the hook opens within a task of the workflow reaching it.
const maxHookOpenAttempts = 20

/** The hook token of the run's current pause, as the tool step recorded it. */
const pauseToken = (runId: string) => {
  const token = registries.get(runId)?.state.hitlPause?.hookToken

  if (token === undefined) throw new Error('Expected a recorded HITL pause')

  return token
}

/**
 * Resumes the current pause's hook directly, bypassing the route's answer record (to reach the
 * workflow's hook-boundary filter), but as a real host must: the hook opens only once the
 * workflow suspends after creating it, so retry `HookNotFoundError` while the pause is still
 * pending, as `resumeWorkflowHitlAnswer` does.
 */
const resumePauseHook = async (runId: string, payload: HitlResponse) => {
  const token = pauseToken(runId)

  for (let attempt = 1; ; attempt++) {
    try {
      return await world.sdk.resumeHook(token, payload)
    } catch (error) {
      const state = registries.get(runId)?.state

      const pending =
        HookNotFoundError.is(error) && state !== undefined && isHitlPausePending(state, token)

      if (!pending || attempt >= maxHookOpenAttempts) throw error

      await new Promise(resolve => setTimeout(resolve, 0))
    }
  }
}

/** The resume route's record-then-resume program, against the fake store and platform. */
const answer = (runId: string, pauseId: string, response: HitlResponse, tailIndex = 0) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const ownership = yield* decodeWorkflowOwnership({ runId, userId: 'owner' })

      return yield* resumeWorkflowHitlAnswer({ ...ownership, pauseId, response, tailIndex })
    }).pipe(
      Effect.result,
      Effect.provide(Layer.merge(AgentWorkflowStore.layer, VercelWorkflows.layer))
    )
  )

/** What the client names when it answers: the eventId of the latest `AgentAwaitingInput`. */
const awaitingPause = async (runId: string) => {
  const pauseId = (await events(runId))
    .filter(event => Predicate.isTagged(event, 'AgentAwaitingInput'))
    .at(-1)?.eventId

  if (pauseId === undefined) throw new Error('Expected an AgentAwaitingInput with an eventId')

  return pauseId
}

const events = (runId: string) =>
  Effect.runPromise(
    Effect.forEach(world.inspect(runId).chunks, chunk => {
      if (!(chunk instanceof Uint8Array)) throw new Error('Expected encoded chunk')

      return Schema.decodeUnknownEffect(Schema.fromJsonString(AgentEvent))(
        new TextDecoder().decode(chunk)
      )
    })
  )

describe('actual Next Workflow host with fake external boundaries', () => {
  it('continues after background acceptance and can retrieve the result in a later parent run', async () => {
    const parent = await launch()
    await childEntered.promise
    await world.settled(parent)
    expect(workflowStarts).toBe(1)
    expect(world.inspect(parent).status).toBe('completed')
    const id = childId(parent)
    expect(world.inspect(id).status).toBe('running')
    const parentEvents = await events(parent)
    expect(parentEvents.filter(event => Predicate.isTagged(event, 'SubagentStarted'))).toHaveLength(
      1
    )
    expect(parentEvents.some(event => Predicate.isTagged(event, 'SubagentCompleted'))).toBe(false)
    expect(parentEvents.find(event => Predicate.isTagged(event, 'AgentEnd'))).toMatchObject({
      usage: { input: { total: 0 }, output: { total: 0 } }
    })
    expect(requests.find(request => request.systemPrompt === 'Child')?.messages).toEqual([
      UserMessage.make({ content: 'Only child context' })
    ])
    childGate.release()
    await world.settled(id)
    expect(childToolCalls).toBe(1)
    previousParent = parent
    const followup = await launch('follow-up')
    await world.settled(followup)
    expect(
      (await events(followup)).find(event => Predicate.isTagged(event, 'ToolExecutionCompleted'))
    ).toMatchObject({ result: { content: expect.stringContaining('Child final answer') } })
  })

  it.each([
    { parentModel: null, override: undefined, expected: 'parent' },
    { parentModel: 'parent', override: 'child-model', expected: 'child-model' }
  ])(
    'starts with the resolved child model: $expected',
    async ({ parentModel, override, expected }) => {
      childModel = override
      childGate.release()
      const parent = await launch(parentModel)
      await world.settled(parent)
      await world.settled(childId(parent))
      expect(
        (await events(parent)).find(event => Predicate.isTagged(event, 'SubagentStarted'))
      ).toMatchObject({
        model: expected
      })
    }
  )

  it('emits exactly one foreground start before child completion and one completion afterward', async () => {
    background = false
    const parent = await launch()
    await childEntered.promise
    await sleeping.promise
    const during = await events(parent)
    expect(during.filter(event => Predicate.isTagged(event, 'SubagentStarted'))).toHaveLength(1)
    expect(during.some(event => Predicate.isTagged(event, 'SubagentCompleted'))).toBe(false)
    childGate.release()
    await world.settled(childId(parent))
    sleepers.forEach(resume => resume())
    await world.settled(parent)
    const after = await events(parent)
    expect(after.filter(event => Predicate.isTagged(event, 'SubagentStarted'))).toHaveLength(1)
    expect(after.filter(event => Predicate.isTagged(event, 'SubagentCompleted'))).toHaveLength(1)
    expect(after.find(event => Predicate.isTagged(event, 'AgentEnd'))).toMatchObject({
      usage: childUsage
    })
    expect(world.inspect(parent).status).toBe('completed')
  })

  it('does not reserve or launch until every sibling approval is resolved', async () => {
    gated = true
    const parent = await launch()
    await hitlEntered.promise
    expect(registries.get(parent)?.state.children).toHaveLength(0)
    expect((await events(parent)).some(event => Predicate.isTagged(event, 'SubagentStarted'))).toBe(
      false
    )
    await resumePauseHook(
      parent,
      ToolApprovalResponse.make({
        requestId: 'approval:gated',
        toolCallId: 'gated',
        decision: 'denied',
        source: 'user'
      })
    )
    await childEntered.promise
    await world.settled(parent)
    expect(
      (await events(parent))
        .filter(event => Predicate.isTagged(event, 'ToolExecutionCompleted'))
        .map(event => event.result.toolCallId)
    ).toHaveLength(2)
    childGate.release()
    await world.settled(childId(parent))
  })

  it('pauses for typed input and resumes with the submitted value', async () => {
    parentInputCall = true
    const parent = await launch()
    await hitlEntered.promise
    const paused = await events(parent)
    expect(paused.some(event => Predicate.isTagged(event, 'InputRequested'))).toBe(true)
    expect(paused.some(event => Predicate.isTagged(event, 'AgentAwaitingInput'))).toBe(true)
    await resumePauseHook(
      parent,
      InputResponse.make({
        requestId: 'input:nickname:nick-call',
        toolCallId: 'nick-call',
        outcome: 'submitted',
        source: 'user',
        data: 'Ada'
      })
    )
    await world.settled(parent)
    const after = await events(parent)
    expect(
      after.find(
        event =>
          Predicate.isTagged(event, 'ToolExecutionCompleted') &&
          event.result.toolCallId === 'nick-call'
      )
    ).toMatchObject({
      result: { structuredContent: { type: 'input_response', name: 'nickname' } }
    })
    expect(after.find(event => Predicate.isTagged(event, 'AgentEnd'))).toBeDefined()
    expect(world.inspect(parent).status).toBe('completed')
  })

  it.each(['submitted', 'cancelled'] as const)(
    'preserves a sibling %s while rejecting stale hook responses and accepting corrections',
    async outcome => {
      parentInputCall = true
      siblingInputCall = true
      const parent = await launch()
      await hitlEntered.promise

      const response = (id: string, data: string) =>
        InputResponse.make({
          requestId: `input:nickname:${id}`,
          toolCallId: id,
          outcome: 'submitted',
          source: 'user',
          data
        })

      const resumeAndAwait = async (value: HitlResponse) => {
        hitlEntered = latch()
        await resumePauseHook(parent, value)
        await hitlEntered.promise
      }

      await resumeAndAwait(response('nick-call', ''))
      await resumeAndAwait(
        InputResponse.make({
          requestId: 'input:nickname:nick-call',
          toolCallId: 'nick-call',
          outcome,
          source: 'user',
          data: 'Ada'
        })
      )
      const beforeStale = await events(parent)
      expect(
        beforeStale.filter(event => Predicate.isTagged(event, 'AgentAwaitingInput')).at(-1)
      ).toMatchObject({ requests: [{ toolCallId: 'nick-sibling' }] })
      await resumeAndAwait(response('nick-call', 'Overwrite'))
      // Stale/duplicate submissions are discarded by hook admission, not added to batch history.
      expect(await events(parent)).toEqual(beforeStale)
      await resumeAndAwait(response('nick-sibling', ''))
      await resumePauseHook(parent, response('nick-sibling', 'Grace'))
      await world.settled(parent)
      expect(world.inspect(parent).status).toBe('completed')

      const results = requests
        .at(-1)
        ?.messages.filter(message => Predicate.isTagged(message, 'ToolResult'))

      expect(results).toHaveLength(2)
      expect(results?.[0]).toMatchObject({
        toolCallId: 'nick-call',
        structuredContent: { outcome, data: 'Ada' }
      })
      expect(results?.[1]).toMatchObject({
        toolCallId: 'nick-sibling',
        structuredContent: { outcome: 'submitted', data: 'Grace' }
      })
    }
  )

  it('reports a late duplicate of pause 1 as delivered and refuses other late answers to it', async () => {
    parentInputCall = true
    siblingInputCall = true
    const parent = await launch()
    await hitlEntered.promise
    const first = await awaitingPause(parent)
    // The client names the pause by the id the host recorded it under.
    expect(registries.get(parent)?.state.hitlPause?.pauseId).toBe(first)

    hitlEntered = latch()
    expect(Result.isSuccess(await answer(parent, first, nickname('nick-call', 'Ada'), 7))).toBe(
      true
    )
    await hitlEntered.promise
    const second = await awaitingPause(parent)
    expect(second).not.toBe(first)

    // All reach the route while pause 2 waits; the real answer to pause 2 comes last.
    const [duplicate, overwrite, sibling] = await Promise.all([
      answer(parent, first, nickname('nick-call', 'Ada'), 20),
      answer(parent, first, nickname('nick-call', 'Overwrite'), 20),
      answer(parent, second, nickname('nick-sibling', 'Grace'), 20)
    ])

    // The identical retry is the delivered answer, replayed from its own stream tail.
    expect(duplicate).toMatchObject({ success: { response: { data: 'Ada' }, tailIndex: 7 } })
    expect(overwrite).toMatchObject({ failure: { _tag: 'WorkflowHitlAnswerRefused' } })
    expect(sibling).toMatchObject({ success: { response: { data: 'Grace' }, tailIndex: 20 } })
    await world.settled(parent)
    expect(world.inspect(parent).status).toBe('completed')

    const results = requests
      .at(-1)
      ?.messages.filter(message => Predicate.isTagged(message, 'ToolResult'))

    expect(results).toMatchObject([
      { toolCallId: 'nick-call', structuredContent: { data: 'Ada' } },
      { toolCallId: 'nick-sibling', structuredContent: { data: 'Grace' } }
    ])
  })

  it('lets a corrected answer win over a late duplicate of the invalid answer it replaces', async () => {
    parentInputCall = true
    const parent = await launch()
    await hitlEntered.promise
    const first = await awaitingPause(parent)

    hitlEntered = latch()
    expect(Result.isSuccess(await answer(parent, first, nickname('nick-call', ''), 3))).toBe(true)
    // The empty nickname is invalid: the same request pends again in pause 2.
    await hitlEntered.promise
    const second = await awaitingPause(parent)

    const [duplicate, corrected] = await Promise.all([
      answer(parent, first, nickname('nick-call', ''), 9),
      answer(parent, second, nickname('nick-call', 'Ada'), 9)
    ])

    expect(duplicate).toMatchObject({ success: { response: { data: '' }, tailIndex: 3 } })
    expect(corrected).toMatchObject({ success: { response: { data: 'Ada' }, tailIndex: 9 } })
    await world.settled(parent)
    expect(world.inspect(parent).status).toBe('completed')
    expect(
      requests.at(-1)?.messages.filter(message => Predicate.isTagged(message, 'ToolResult'))
    ).toMatchObject([{ toolCallId: 'nick-call', structuredContent: { data: 'Ada' } }])
  })

  it('refuses a late duplicate of an invalid answer whose pause left the history', async () => {
    parentInputCall = true
    const parent = await launch()
    await hitlEntered.promise
    const first = await awaitingPause(parent)
    let current = first

    // Pause 1 plus `maxHitlAnsweredPauses` more invalid answers: pause 1 leaves the history.
    for (let round = 0; round <= maxHitlAnsweredPauses; round++) {
      hitlEntered = latch()
      expect(Result.isSuccess(await answer(parent, current, nickname('nick-call', '')))).toBe(true)
      await hitlEntered.promise
      current = await awaitingPause(parent)
    }

    expect(registries.get(parent)?.state.hitlAnswered?.some(entry => entry.pauseId === first)).toBe(
      false
    )
    expect(await answer(parent, first, nickname('nick-call', ''))).toMatchObject({
      failure: { _tag: 'WorkflowHitlAnswerRefused' }
    })
    // Never recorded for the current pause, which still takes its own answer.
    expect(registries.get(parent)?.state.hitlPause?.answer).toBeNull()
    expect(Result.isSuccess(await answer(parent, current, nickname('nick-call', 'Ada')))).toBe(true)
    await world.settled(parent)
    expect(world.inspect(parent).status).toBe('completed')
  })

  it('resumes a later step whose approval reuses a call id and decision of an earlier step', async () => {
    const reused = ToolCall.make({ id: 'reused', name: 'gated', params: {} })

    parentStream = request => {
      const results = request.messages.filter(message => Predicate.isTagged(message, 'ToolResult'))

      return results.length < 2 ? reply([reused]) : finished('Parent done')
    }

    const approved = ToolApprovalResponse.make({
      requestId: 'approval:reused',
      toolCallId: 'reused',
      decision: 'approved',
      source: 'user'
    })

    const parent = await launch()
    await hitlEntered.promise
    const first = await awaitingPause(parent)

    hitlEntered = latch()
    expect(Result.isSuccess(await answer(parent, first, approved, 2))).toBe(true)
    await hitlEntered.promise
    const second = await awaitingPause(parent)
    expect(second).not.toBe(first)

    // A late retry of step 1's answer is delivered and never fills step 2's pause.
    expect(await answer(parent, first, approved, 30)).toMatchObject({
      success: { tailIndex: 2 }
    })
    expect(registries.get(parent)?.state.hitlPause).toMatchObject({
      pauseId: second,
      answer: null
    })

    // The same decision for the same call id, naming pause 2, resumes pause 2.
    expect(await answer(parent, second, approved, 40)).toMatchObject({
      success: { tailIndex: 40 }
    })
    await vi.waitFor(() => expect(world.inspect(parent).status).toBe('completed'))
    expect(
      (await events(parent)).filter(
        event =>
          Predicate.isTagged(event, 'ToolExecutionCompleted') && event.result.content === 'written'
      )
    ).toHaveLength(2)
  })

  it('fails the delivery step on a transient mark failure so the platform retries it', async () => {
    failDeliver = 1
    const response = nickname('nick-call', 'Ada')

    const request = InputRequest.make({
      requestId: 'input:nickname:nick-call',
      toolCallId: 'nick-call',
      call: ToolCall.make({ id: 'nick-call', name: 'nickname', params: {} }),
      input: InputDescriptor.make({ kind: 'nickname-field', title: 'Nickname' })
    })

    const probe = world.start(async () => {
      registries.set(getWorkflowMetadata().workflowRunId, {
        userId: 'owner',
        state: WorkflowRegistry.make({
          stopped: false,
          children: [],
          hitlPause: WorkflowHitlPause.make({
            pauseId: 'event-1',
            hookToken: 'pause-1',
            requests: [request],
            answer: WorkflowHitlAnswer.make({ response, tailIndex: 0 }),
            delivered: false
          })
        })
      })

      return await world.runStep(acceptWorkflowHitlResponseStep, [
        {
          userId: 'owner',
          hookToken: 'pause-1',
          requests: [await Effect.runPromise(Schema.encodeEffect(HitlRequest)(request))],
          response: await Effect.runPromise(Schema.encodeEffect(HitlResponse)(response))
        }
      ])
    }, [])

    await world.settled(probe.runId)
    expect(await world.sdk.getRun(probe.runId).returnValue).toBe(true)
    expect(world.inspect(probe.runId).stepAttempts.get('acceptWorkflowHitlResponseStep')).toBe(2)
    // Marked: an identical retry after the run's last pause is reported, not resumed into a 503.
    expect(registries.get(probe.runId)?.state.hitlPause?.delivered).toBe(true)
  })

  it('retries a recorded answer that arrives before its pause hook exists', async () => {
    parentInputCall = true
    hookGate = latch()
    const parent = await launch()
    await hitlEntered.promise

    const resumed = answer(
      parent,
      await awaitingPause(parent),
      InputResponse.make({
        requestId: 'input:nickname:nick-call',
        toolCallId: 'nick-call',
        outcome: 'submitted',
        source: 'user',
        data: 'Ada'
      })
    )

    await vi.waitFor(() => expect(hookMisses).toBe(1))
    hookGate.release()
    expect(await resumed).toMatchObject({ success: { response: { data: 'Ada' } } })
    expect(hookMisses).toBe(1)
    await world.settled(parent)
    expect(world.inspect(parent).status).toBe('completed')
    expect(registries.get(parent)?.state.hitlPause).toMatchObject({ delivered: true })
  })

  it('keeps a lost reservation response recoverably uncertain without releasing the logical slot', async () => {
    loseReservationResponse = true
    waitAfterFailure = true
    autoSleep = true
    const parent = await launch()
    await world.settled(parent)
    const output = await events(parent)
    expect(registries.get(parent)?.state.children).toHaveLength(1)
    expect(registries.get(parent)?.state.children[0]).toMatchObject({
      launchUncertain: true,
      workflowRunId: null,
      result: null
    })
    expect(output.some(event => Predicate.isTagged(event, 'SubagentCompleted'))).toBe(false)
    expect(
      output.find(
        event =>
          Predicate.isTagged(event, 'ToolExecutionCompleted') && event.result.toolCallId === 'wait'
      )
    ).toMatchObject({
      result: {
        content: expect.stringContaining('unconfirmed'),
        structuredContent: { done: false }
      }
    })
    expect(sleepDurations).toHaveLength(0)
    expect(requests.some(request => request.systemPrompt === 'Child')).toBe(false)
  })

  it('rejects invalid child preparation before committing any reservation', async () => {
    childModel = 'not-enabled'
    const parent = await launch()
    await world.settled(parent)
    expect(registries.get(parent)?.state.children).toHaveLength(0)
    expect(requests.some(request => request.systemPrompt === 'Child')).toBe(false)
    expect(
      (await events(parent)).find(event => Predicate.isTagged(event, 'ToolExecutionCompleted'))
    ).toMatchObject({ result: { isError: true } })
  })

  it('reports recovered preparation failure once without leaking error messages or request data', async () => {
    preparationFailure = new WorkflowRegistryError({
      message: 'Sensitive SQL parameters and credentials'
    })
    const parent = await launch()
    await world.settled(parent)
    expect(world.inspect(parent).status).toBe('completed')
    expect(reportedLogs()).toEqual([
      {
        message: ['Child launch preparation failed'],
        logLevel: 'Error',
        annotations: {
          error_type: 'WorkflowChildPreparationError',
          operation: 'agent.workflow.child.prepare',
          runId: parent,
          toolCallId: 'child-call',
          cause_type: 'WorkflowRegistryError'
        }
      }
    ])
    expect(JSON.stringify(capturedLogs.entries)).not.toContain(
      'Sensitive SQL parameters and credentials'
    )
    expect(
      (await events(parent)).find(event => Predicate.isTagged(event, 'ToolExecutionCompleted'))
    ).toMatchObject({
      result: {
        isError: true,
        content: expect.stringContaining('Child launch preparation failed'),
        structuredContent: { type: 'subagent_observation', done: false }
      }
    })
    expect(registries.get(parent)?.state.children).toHaveLength(0)
  })

  it('keeps expected preparation authorization failures quiet and model-visible', async () => {
    preparationFailure = new WorkflowRunForbidden({ message: 'Not found' })
    const parent = await launch()
    await world.settled(parent)
    expect(world.inspect(parent).status).toBe('completed')
    expect(reportedLogs()).toEqual([])
    expect(
      (await events(parent)).find(event => Predicate.isTagged(event, 'ToolExecutionCompleted'))
    ).toMatchObject({ result: { isError: true, content: 'Child launch preparation failed' } })
    expect(registries.get(parent)?.state.children).toHaveLength(0)
  })

  it("makes another owner's handle unavailable without leaking the child identity", async () => {
    const parent = await launch()
    await childEntered.promise
    await world.settled(parent)
    previousParent = parent
    const other = await launch('follow-up', 'intruder')
    await world.settled(other)
    const output = await events(other)
    expect(output.find(event => Predicate.isTagged(event, 'ToolExecutionCompleted'))).toMatchObject(
      {
        result: {
          isError: true,
          content: 'Child handle not found',
          structuredContent: { workflow_run_id: null }
        }
      }
    )
    expect(JSON.stringify(output)).not.toContain(childId(parent))
    expect(reportedLogs()).toEqual([])

    const probe = world.start(
      async () =>
        world.runStep(readChildWorkflowStep, [
          { parentRunId: parent, userId: 'intruder', callId: 'child-call' }
        ]),
      []
    )

    await world.settled(probe.runId)
    expect(world.inspect(probe.runId).status).toBe('completed')
    expect(world.inspect(probe.runId).stepAttempts.get('readChildWorkflowStep')).toBe(1)
    expect(await world.sdk.getRun(probe.runId).returnValue).toMatchObject({
      done: true,
      workflowRunId: null,
      result: { content: 'Child handle not found' }
    })
    childGate.release()
    await world.settled(childId(parent))
  })

  it('acknowledges confirmed background attachment without a platform status read', async () => {
    failStatus = true
    const parent = await launch()
    await childEntered.promise
    await world.settled(parent)
    const output = await events(parent)
    expect(output.find(event => Predicate.isTagged(event, 'ToolExecutionCompleted'))).toMatchObject(
      {
        result: {
          structuredContent: { type: 'subagent_accepted', workflow_run_id: childId(parent) }
        }
      }
    )
    expect(statusReads).toBe(0)
    expect(output.some(event => Predicate.isTagged(event, 'SubagentCompleted'))).toBe(false)
    childGate.release()
    await world.settled(childId(parent))
  })

  it.each(['lost-start', 'attachment', 'status', 'read'])(
    'does not declare a child terminal after %s uncertainty and recovers its result',
    async failure => {
      loseStartResponse = failure === 'lost-start'
      failAttachment = failure === 'attachment'
      failStatus = failure === 'status'
      failRead = failure === 'read'
      background = failure === 'lost-start' || failure === 'attachment'
      const parent = await launch()
      await childEntered.promise
      await world.settled(parent)
      const output = await events(parent)
      expect(output.filter(event => Predicate.isTagged(event, 'SubagentCompleted'))).toHaveLength(0)
      expect(output.find(event => Predicate.isTagged(event, 'AgentEnd'))).toMatchObject({
        usage: { input: { total: 0 }, output: { total: 0 } }
      })
      expect(
        output.find(event => Predicate.isTagged(event, 'ToolExecutionCompleted'))
      ).toMatchObject({
        result: {
          structuredContent: { type: 'subagent_observation', done: false, parent_turn_id: parent }
        }
      })
      childGate.release()
      await world.settled(childId(parent))
      failStatus = false
      failRead = false
      previousParent = parent
      const followup = await launch('follow-up')
      await world.settled(followup)
      expect(
        (await events(followup)).find(event => Predicate.isTagged(event, 'ToolExecutionCompleted'))
      ).toMatchObject({
        result: { content: expect.stringContaining('Child final answer') }
      })
    }
  )

  it('failed start leaves an actionable uncertainty result instead of hanging a subsequent wait', async () => {
    rejectStart = true
    waitAfterFailure = true
    const parent = await launch()
    await world.settled(parent)
    expect(world.inspect(parent).status).toBe('completed')
    expect(registries.get(parent)?.state.children[0]).toMatchObject({
      launchUncertain: true,
      workflowRunId: null
    })
    expect(
      (await events(parent)).find(
        event =>
          Predicate.isTagged(event, 'ToolExecutionCompleted') && event.result.toolCallId === 'wait'
      )
    ).toMatchObject({ result: { isError: true, content: expect.stringContaining('unconfirmed') } })
  })

  it('ends a resilient-start grace as nonterminal uncertainty and still recovers the child outcome', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(10_000)
    background = false
    autoSleep = true
    advanceSleepClock = true
    missingStatus = true
    const parent = await launch()
    await childEntered.promise
    await world.settled(parent)
    const output = await events(parent)
    expect(output.find(event => Predicate.isTagged(event, 'ToolExecutionCompleted'))).toMatchObject(
      {
        result: {
          content: expect.stringContaining('unconfirmed'),
          structuredContent: { done: false, workflow_run_id: childId(parent) }
        }
      }
    )
    expect(output.some(event => Predicate.isTagged(event, 'SubagentCompleted'))).toBe(false)
    expect(sleepDurations).toEqual([1000, 5000, 15000, 30000, 30000])
    expect(registries.get(parent)?.state.children[0]?.result).toBeNull()
    missingStatus = false
    childGate.release()
    await world.settled(childId(parent))
    previousParent = parent
    const followup = await launch('follow-up')
    await world.settled(followup)
    expect(
      (await events(followup)).find(event => Predicate.isTagged(event, 'ToolExecutionCompleted'))
    ).toMatchObject({ result: { content: expect.stringContaining('Child final answer') } })
  })

  it.each([false, true])(
    'bounds %s background/foreground waiting and preserves later retrieval',
    async backgroundMode => {
      background = backgroundMode
      waitAfterFailure = backgroundMode
      autoSleep = true
      const parent = await launch()
      await childEntered.promise
      await world.settled(parent)
      const output = await events(parent)
      const callId = backgroundMode ? 'wait' : 'child-call'
      expect(
        output.find(
          event =>
            Predicate.isTagged(event, 'ToolExecutionCompleted') &&
            event.result.toolCallId === callId
        )
      ).toMatchObject({
        result: {
          content: expect.stringContaining(`tool_call_id=child-call parent_turn_id=${parent}`),
          structuredContent: {
            type: 'subagent_observation',
            done: false,
            workflow_run_id: childId(parent),
            parent_turn_id: parent,
            tool_call_id: 'child-call'
          }
        }
      })
      expect(output.find(event => Predicate.isTagged(event, 'AgentEnd'))).toMatchObject({
        usage: { input: { total: 0 }, output: { total: 0 } }
      })

      const parentObservation = requests
        .filter(request => request.systemPrompt === 'Parent')
        .at(-1)
        ?.messages.find(
          (message): message is ToolResultMessage =>
            Predicate.isTagged(message, 'ToolResult') && message.toolCallId === callId
        )

      expect(parentObservation?.content).toEqual(
        expect.stringContaining(`tool_call_id=child-call parent_turn_id=${parent}`)
      )
      expect(sleepDurations).toHaveLength(31)
      expect(sleepDurations.slice(0, 5)).toEqual([1000, 5000, 15000, 30000, 30000])
      expect(output.some(event => Predicate.isTagged(event, 'SubagentCompleted'))).toBe(false)
      childGate.release()
      await world.settled(childId(parent))
      previousParent = parent
      waitAfterFailure = false
      const followup = await launch('follow-up')
      await world.settled(followup)
      const followupEvents = await events(followup)
      expect(
        followupEvents.find(event => Predicate.isTagged(event, 'ToolExecutionCompleted'))
      ).toMatchObject({
        result: { content: expect.stringContaining('Child final answer') }
      })
      expect(followupEvents.find(event => Predicate.isTagged(event, 'AgentEnd'))).toMatchObject({
        usage: { input: { total: 0 }, output: { total: 0 } }
      })
    }
  )

  it('rejects an unadvertised child question without HITL and continues the model', async () => {
    childQuestion = true
    childGate.release()
    const parent = await launch()
    await world.settled(parent)
    const id = childId(parent)
    await world.settled(id)
    const output = await events(id)
    expect(
      output.some(
        event =>
          Predicate.isTagged(event, 'QuestionRequested') ||
          Predicate.isTagged(event, 'AgentAwaitingInput')
      )
    ).toBe(false)
    expect(world.inspect(id).status).toBe('completed')

    const childQuestionResult = requests
      .filter(request => request.systemPrompt === 'Child')
      .at(-1)
      ?.messages.find(
        message =>
          Predicate.isTagged(message, 'ToolResult') && message.toolCallId === 'child-question'
      )

    expect(childQuestionResult).toMatchObject({
      isError: true,
      content: 'Question tool is unavailable'
    })
    expect(childToolCalls).toBe(0)
  })

  it('retains a real failed child boundary and emits one truthful foreground failure', async () => {
    background = false
    failChild = true
    const parent = await launch()
    await childEntered.promise
    const id = childId(parent)
    await world.settled(id)
    sleepers.forEach(resume => resume())
    await world.settled(parent)
    expect(world.inspect(id).status).toBe('failed')
    const output = await events(parent)
    expect(output.filter(event => Predicate.isTagged(event, 'SubagentCompleted'))).toMatchObject([
      { status: 'error' }
    ])
    expect(output.find(event => Predicate.isTagged(event, 'ToolExecutionCompleted'))).toMatchObject(
      {
        result: { isError: true, content: expect.stringContaining('Child workflow failed') }
      }
    )
  })

  it('reports failed child terminal persistence without inventing success or charging usage', async () => {
    background = false
    failComplete = true
    childGate.release()

    const parent = await launch()

    await childEntered.promise

    const id = childId(parent)

    await world.settled(id)
    sleepers.forEach(resume => resume())
    await world.settled(parent)

    expect(completionAttempts).toBeGreaterThan(0)
    expect(world.inspect(id).status).toBe('failed')
    expect(registries.get(parent)?.state.children[0]?.result).toBeNull()
    expect(world.inspect(parent).status).toBe('completed')
    expect(world.inspect(parent).streamClosed).toBe(true)

    const childEvents = await events(id)
    const output = await events(parent)

    expect(childEvents.find(event => Predicate.isTagged(event, 'AgentEnd'))).toMatchObject({
      usage: childUsage
    })
    expect(output.filter(event => Predicate.isTagged(event, 'SubagentCompleted'))).toMatchObject([
      { status: 'error' }
    ])
    expect(output.find(event => Predicate.isTagged(event, 'ToolExecutionCompleted'))).toMatchObject(
      {
        result: {
          isError: true,
          content: 'Child workflow failed without a stored outcome'
        }
      }
    )
    expect(output.find(event => Predicate.isTagged(event, 'AgentEnd'))).toMatchObject({
      usage: { input: { total: 0 }, output: { total: 0 } }
    })

    const ids = output.map(event => event.eventId)

    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.every(id => id?.startsWith(`workflow:${parent}:`))).toBe(true)
  })

  it('Stop while foreground waiting fences both later provider and child tool work', async () => {
    background = false
    const parent = await launch()
    await childEntered.promise
    await sleeping.promise
    await Effect.runPromise(
      stopAgentWorkflow(parent, 'owner').pipe(
        Effect.provide(Layer.merge(AgentWorkflowStore.layer, VercelWorkflows.layer))
      )
    )
    childGate.release()
    sleepers.forEach(resume => resume())
    await world.settled(childId(parent))
    await world.settled(parent)
    expect(world.inspect(parent).status).toBe('cancelled')
    expect(world.inspect(childId(parent)).status).toBe('cancelled')
    expect(requests.filter(request => request.systemPrompt === 'Parent')).toHaveLength(1)
    expect(childToolCalls).toBe(0)
  })

  it('fences provider retries when Stop lands during the retry delay', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    retryChild = true
    const parent = await launch()
    await childEntered.promise
    await world.settled(parent)
    const id = childId(parent)
    await vi.waitFor(async () => {
      expect((await events(id)).some(event => Predicate.isTagged(event, 'AgentRetry'))).toBe(true)
    })
    await Effect.runPromise(
      stopAgentWorkflow(parent, 'owner').pipe(
        Effect.provide(Layer.merge(AgentWorkflowStore.layer, VercelWorkflows.layer))
      )
    )
    await vi.advanceTimersByTimeAsync(20_000)
    await world.settled(id)
    expect(requests.filter(request => request.systemPrompt === 'Child')).toHaveLength(1)
    expect(
      (await events(id)).filter(event => Predicate.isTagged(event, 'AgentRetry'))
    ).toHaveLength(1)
  })

  it('Stop after parent completion cancels and fences the live child before further tools', async () => {
    const parent = await launch()
    await childEntered.promise
    await world.settled(parent)
    await Effect.runPromise(
      stopAgentWorkflow(parent, 'owner').pipe(
        Effect.provide(Layer.merge(AgentWorkflowStore.layer, VercelWorkflows.layer))
      )
    )
    expect(world.inspect(childId(parent)).status).toBe('cancelled')
    childGate.release()
    await world.settled(childId(parent))
    expect(childToolCalls).toBe(0)
  })

  it('fails a partial text stream with missing Done without continuing or retrying the provider', async () => {
    parentStream = () => Stream.fromIterable([LLMTextDelta.make({ text: 'partial' })])
    const parent = await launch()
    await world.settled(parent)
    const inspection = world.inspect(parent)
    const output = await events(parent)
    const result = await world.sdk.getRun(parent).returnValue

    expect(inspection.status).toBe('completed')
    expect(inspection.streamClosed).toBe(true)
    expect(Predicate.isTagged(result, 'ModelStepFailed')).toBe(true)
    expect(result).toMatchObject({ step: 1 })
    expect(requests).toHaveLength(1)
    expect(workflowStarts).toBe(0)
    expect(childToolCalls).toBe(0)
    expect(output.some(event => Predicate.isTagged(event, 'AgentEnd'))).toBe(false)
    expect(output.some(event => Predicate.isTagged(event, 'ToolExecutionCompleted'))).toBe(false)
    expect(output.some(event => Predicate.isTagged(event, 'AssistantMessage'))).toBe(false)
    expect(output.filter(event => Predicate.isTagged(event, 'StepStart'))).toHaveLength(1)
    expect(output.find(event => Predicate.isTagged(event, 'LLMTextDelta'))).toMatchObject({
      text: 'partial'
    })
    expect(output.find(event => Predicate.isTagged(event, 'AgentError'))).toMatchObject({
      code: 'invalid_response',
      retryable: false,
      message: 'Expected exactly one LLM done event, received 0'
    })
  })

  it('does not dispatch a completed tool call when Done is missing', async () => {
    parentStream = () => Stream.fromIterable([LLMToolCall.make({ call: childCall() })])
    const parent = await launch()
    await world.settled(parent)
    const output = await events(parent)
    const result = await world.sdk.getRun(parent).returnValue

    expect(world.inspect(parent).status).toBe('completed')
    expect(Predicate.isTagged(result, 'ModelStepFailed')).toBe(true)
    expect(result).toMatchObject({ step: 1 })
    expect(requests).toHaveLength(1)
    expect(workflowStarts).toBe(0)
    expect(childToolCalls).toBe(0)
    expect(output.find(event => Predicate.isTagged(event, 'ToolInputEnd'))).toMatchObject({
      call: { id: 'child-call', name: 'subagent' }
    })
    expect(output.some(event => Predicate.isTagged(event, 'ToolExecutionStarted'))).toBe(false)
    expect(output.some(event => Predicate.isTagged(event, 'ToolExecutionCompleted'))).toBe(false)
    expect(output.some(event => Predicate.isTagged(event, 'SubagentStarted'))).toBe(false)
    expect(output.some(event => Predicate.isTagged(event, 'AgentEnd'))).toBe(false)
    expect(output.find(event => Predicate.isTagged(event, 'AgentError'))).toMatchObject({
      code: 'invalid_response',
      retryable: false,
      message: 'Expected exactly one LLM done event, received 0'
    })
  })

  it('preserves transcript, cumulative usage, and unique durable event ids on a successful tool step', async () => {
    const firstUsage = AgentUsage.make({ input: { total: 3 }, output: { total: 1 } })
    const secondUsage = AgentUsage.make({ input: { total: 5 }, output: { total: 2 } })
    const readCall = ToolCall.make({ id: 'read-call', name: 'read', params: {} })
    const hostToolCallPart = HostToolCallPart.make({ call: readCall })
    const toolTurnAssistant = AssistantAgentMessage.make({ parts: [hostToolCallPart] })

    const readToolResult = ToolResultMessage.make({
      toolCallId: 'read-call',
      content: 'read result'
    })

    const finalAssistant = AssistantAgentMessage.make({
      parts: [AssistantTextPart.make({ content: 'Parent done' })]
    })

    parentStream = request => {
      const results = request.messages.filter(message => Predicate.isTagged(message, 'ToolResult'))

      return results.length === 0
        ? Stream.fromIterable([
            LLMToolCall.make({
              call: ToolCall.make({ id: 'read-call', name: 'read', params: {} })
            }),
            LLMUsage.make({ usage: firstUsage }),
            LLMDone.make({ stopReason: 'tool_use' })
          ])
        : Stream.fromIterable([
            LLMTextDelta.make({ text: 'Parent done' }),
            LLMUsage.make({ usage: secondUsage }),
            LLMDone.make({ stopReason: 'stop' })
          ])
    }

    const parent = await launch()
    await world.settled(parent)
    const inspection = world.inspect(parent)
    const output = await events(parent)
    const result = await world.sdk.getRun(parent).returnValue
    const eventIds = output.map(event => event.eventId)
    const end = output.find(event => Predicate.isTagged(event, 'AgentEnd'))

    expect(inspection.status).toBe('completed')
    expect(inspection.streamClosed).toBe(true)
    expect(Predicate.isTagged(result, 'Completed')).toBe(true)
    expect(result).toMatchObject({
      steps: 2,
      state: {
        messages: [
          UserMessage.make({ content: 'Parent private context' }),
          toolTurnAssistant,
          readToolResult,
          finalAssistant
        ],
        createdMessages: [toolTurnAssistant, readToolResult, finalAssistant],
        usage: { input: { total: 8 }, output: { total: 3 } }
      }
    })
    expect(requests).toHaveLength(2)
    expect(childToolCalls).toBe(1)
    expect(workflowStarts).toBe(0)
    expect(requests[1]?.messages).toEqual([
      UserMessage.make({ content: 'Parent private context' }),
      expect.objectContaining(toolTurnAssistant),
      expect.objectContaining(readToolResult)
    ])
    expect(output.find(event => Predicate.isTagged(event, 'ToolExecutionCompleted'))).toMatchObject(
      {
        result: { toolCallId: 'read-call', content: 'read result' }
      }
    )
    expect(end).toMatchObject({
      steps: 2,
      usage: { input: { total: 8 }, output: { total: 3 } }
    })
    expect(end?.messages).toEqual([
      expect.objectContaining(toolTurnAssistant),
      expect.objectContaining(readToolResult),
      expect.objectContaining(finalAssistant)
    ])
    // Keep literal tag oracles independent of the expected-message constructors.
    expect(end?.messages.map(message => message._tag)).toEqual([
      'Assistant',
      'ToolResult',
      'Assistant'
    ])
    expect(
      end?.messages.flatMap(message =>
        Predicate.isTagged(message, 'Assistant') ? message.parts.map(part => part._tag) : []
      )
    ).toEqual(['HostToolCall', 'Text'])
    const tags = output.map(event => event._tag)
    expect(tags.indexOf('ToolInputEnd')).toBeGreaterThan(-1)
    expect(tags.indexOf('ToolExecutionCompleted')).toBeGreaterThan(tags.indexOf('ToolInputEnd'))
    expect(tags.lastIndexOf('LLMTextDelta')).toBeGreaterThan(tags.indexOf('ToolExecutionCompleted'))
    expect(tags.indexOf('AgentEnd')).toBeGreaterThan(tags.lastIndexOf('LLMTextDelta'))
    expect(output.some(event => Predicate.isTagged(event, 'AgentError'))).toBe(false)
    expect(
      eventIds.every(eventId => eventId !== undefined && eventId.startsWith(`workflow:${parent}:`))
    ).toBe(true)
    expect(new Set(eventIds).size).toBe(eventIds.length)

    const sequenced = eventIds.flatMap(eventId => {
      if (eventId === undefined) return []
      const rest = eventId.slice(`workflow:${parent}:`.length)
      const [step, sequence] = rest.split(':')
      const parsedStep = Number(step)
      const parsedSequence = Number(sequence)

      return Number.isInteger(parsedStep) && Number.isInteger(parsedSequence)
        ? [{ step: parsedStep, sequence: parsedSequence }]
        : []
    })

    const firstStep = sequenced.filter(event => event.step === 1).map(event => event.sequence)
    const secondStep = sequenced.filter(event => event.step === 2).map(event => event.sequence)
    expect(firstStep.length).toBeGreaterThan(0)
    expect(secondStep.length).toBeGreaterThan(0)
    expect(Math.max(...firstStep)).toBeLessThan(Math.min(...secondStep))
  })
})

describe('telemetry context admission', () => {
  beforeEach(() => {
    capturedLogs.clear()
  })

  it('projects allowlisted fields and drops unknown, sensitive, symbol, and invalid values', async () => {
    const secret = Symbol('secret')

    const context = {
      operation: 'agent.workflow.step',
      status: 500,
      runId: 'run_1',
      toolCallId: 'call_1',
      cause_type: 'WorkflowRegistryError',
      entityId: 'entity_1',
      userId: 'user_1',
      retries: 3,
      error_type: 'spoofed',
      warning_type: 'spoofed',
      password: 'hunter2',
      token: 'abc',
      prompt: 'SYSTEM PROMPT',
      [secret]: 'symbol-leak',
      statusCode: 500
    }

    await Effect.runPromise(
      reportError(
        new LLMError({
          cause: 'provider_error',
          retryable: false,
          message: 'visible message token=caller-owned'
        }),
        context
      ).pipe(Effect.provide(AppLayer))
    )

    expect(capturedLogs.entries).toEqual([
      {
        message: ['visible message token=caller-owned'],
        logLevel: 'Error',
        annotations: {
          operation: 'agent.workflow.step',
          status: 500,
          runId: 'run_1',
          toolCallId: 'call_1',
          cause_type: 'WorkflowRegistryError',
          entityId: 'entity_1',
          userId: 'user_1',
          retries: 3,
          error_type: 'LLMError'
        }
      }
    ])
    expect(JSON.stringify(capturedLogs.entries)).not.toContain('spoofed')
    expect(JSON.stringify(capturedLogs.entries)).not.toContain('hunter2')
    expect(JSON.stringify(capturedLogs.entries)).not.toContain('SYSTEM PROMPT')
    expect(JSON.stringify(capturedLogs.entries)).not.toContain('symbol-leak')
    expect(JSON.stringify(capturedLogs.entries)).toContain('token=caller-owned')
  })

  it('keeps valid fields when some context values are nonfinite or mistyped', async () => {
    const context = {
      operation: 'agent.workflow.child.prepare',
      status: Number.POSITIVE_INFINITY,
      retries: Number.NaN,
      runId: 12,
      toolCallId: null,
      cause_type: { tag: 'nested' }
    }

    const admitted = await Effect.runPromise(admitTelemetryLogContext(context))
    expect(admitted).toEqual({ operation: 'agent.workflow.child.prepare' })

    await Effect.runPromise(
      reportError(
        new LLMError({ cause: 'provider_error', retryable: false, message: 'still reported' }),
        admitted
      ).pipe(Effect.provide(AppLayer))
    )

    expect(capturedLogs.entries).toEqual([
      {
        message: ['still reported'],
        logLevel: 'Error',
        annotations: {
          operation: 'agent.workflow.child.prepare',
          error_type: 'LLMError'
        }
      }
    ])
  })

  it('does not let invalid context mask the original tapError failure', async () => {
    const decoded = Schema.decodeUnknownResult(Schema.String)(42)

    if (Result.isSuccess(decoded)) throw new Error('Expected invalid string fixture')

    const business = decoded.failure

    expect(business).toBeInstanceOf(Error)

    const exploding = {
      get operation(): never {
        throw new Error('context exploded')
      },
      password: 'hunter2'
    }

    const result = await Effect.runPromise(
      Effect.fail(business).pipe(
        Effect.tapError(error => reportError(error, exploding)),
        Effect.catch(error => Effect.succeed(error)),
        Effect.provide(AppLayer)
      )
    )

    expect(result).toBe(business)
    expect(capturedLogs.entries).toEqual([
      {
        message: [business.message],
        logLevel: 'Error',
        annotations: { error_type: 'SchemaError' }
      }
    ])
    expect(JSON.stringify(capturedLogs.entries)).not.toContain('hunter2')
    expect(JSON.stringify(capturedLogs.entries)).not.toContain('context exploded')
  })

  it('ignores non-object context and still logs the warning type', async () => {
    expect(await Effect.runPromise(admitTelemetryLogContext(['operation', 'secret']))).toEqual({})
    expect(await Effect.runPromise(admitTelemetryLogContext(null))).toEqual({})

    const arrayWithContext = Object.assign([], { operation: 'not a context record' })

    const functionWithContext = Object.assign(() => undefined, {
      operation: 'not a context record'
    })

    expect(await Effect.runPromise(admitTelemetryLogContext(arrayWithContext))).toEqual({})
    expect(await Effect.runPromise(admitTelemetryLogContext(functionWithContext))).toEqual({})

    await Effect.runPromise(
      reportWarning(
        new LLMError({ cause: 'provider_error', retryable: false, message: 'fallback used' })
      ).pipe(Effect.provide(AppLayer))
    )

    expect(capturedLogs.entries).toEqual([
      {
        message: ['fallback used'],
        logLevel: 'Warn',
        annotations: { warning_type: 'LLMError' }
      }
    ])
  })
})
