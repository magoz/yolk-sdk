import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Predicate,
  Ref,
  Schema,
  Stream
} from 'effect'
import { describe, expect, it } from '@effect/vitest'
import {
  FauxExhaustedError,
  LLMError,
  LLMProvider,
  LLMTextDelta,
  makeAgentLoopLayer,
  ToolExecutor,
  type LLMEvent,
  type LLMProviderError,
  type LLMRequest
} from '@yolk-sdk/agent/loop'
import { Reply } from '@yolk-sdk/agent/loop/testing'
import {
  appendRuntimeSessionEventsToLog,
  HitlResponseAppended,
  InputAppended,
  latestIncompleteRuntimeTurn,
  replayRuntimeSessionEvents,
  runRuntime,
  RuntimeRequest,
  TurnStarted,
  SessionConflictError,
  type AppendHitlResponseRuntimeRequest,
  type AppendInputRuntimeRequest,
  type RuntimeConfig,
  type RuntimeSessionEventLog
} from '@yolk-sdk/agent/runtime'
import {
  AgentWebSocketClientMessage,
  InputResponse,
  InputResponseInput,
  AssistantAgentMessage,
  AssistantTextPart,
  HostToolCallPart,
  SessionSnapshot,
  ToolApprovalPolicy,
  ToolApprovalRequest,
  ToolApprovalResponse,
  ToolCall,
  ToolDef,
  ToolResult,
  UserMessage,
  type AgentEvent,
  type AgentMessage,
  type HitlRequest
} from '@yolk-sdk/agent/protocol'
import { makeInputToolModule, resolveTools } from '@yolk-sdk/agent/tools'
import { Driver, type DriverApi } from '@yolk-sdk/harness/driver'
import { makeDurableObjectDriverLayer } from '@yolk-sdk/harness/driver/durable-object'
import { RunStore, type DurableRunStoreSnapshot } from '@yolk-sdk/harness/store'
import { makeLiveDrain, StartResult } from '../src/drain-lifecycle.ts'
import {
  emptyRuntimeEventLog,
  interruptLatestIncompleteTurn,
  loadRuntimeEventLogOrEmpty,
  makeRuntimeEventLogStorage,
  type RuntimeEventLogStorage,
  makeDurableObjectSessionEventStoreLayer
} from '../src/session-event-storage.ts'

const sessionId = 'session_cloudflare_1'

const orphanResumeCount = 2

const runtimeConfig: RuntimeConfig = {
  systemPrompt: 'Cloudflare composition test agent.',
  tools: [],
  model: 'faux-cloudflare'
}

const weatherTool = ToolDef.make({
  name: 'weather',
  description: 'Get weather.',
  parameters: {},
  approval: ToolApprovalPolicy.make({ mode: 'manual', reason: 'external lookup' })
})

const weatherConfig: RuntimeConfig = {
  ...runtimeConfig,
  tools: [weatherTool]
}

const weatherCall = ToolCall.make({
  id: 'call_1',
  name: 'weather',
  params: { city: 'Paris' }
})

const weatherAssistant = AssistantAgentMessage.make({
  parts: [HostToolCallPart.make({ call: weatherCall })]
})

const successorAssistant = AssistantAgentMessage.make({
  parts: [AssistantTextPart.make({ content: 'successor done' })]
})

const explicitAssistant = AssistantAgentMessage.make({
  parts: [AssistantTextPart.make({ content: 'explicit resume' })]
})

const sunnyAssistant = AssistantAgentMessage.make({
  parts: [AssistantTextPart.make({ content: 'sunny' })]
})

type ScriptedStep = (request: LLMRequest) => Stream.Stream<LLMEvent, LLMProviderError>

type LiveDrain = ReturnType<typeof makeLiveDrain> extends Effect.Effect<infer A> ? A : never

const eventTags = (log: RuntimeSessionEventLog) => log.events.map(stored => stored.event._tag)

const requireStoredEvent = (log: RuntimeSessionEventLog, tag: string) => {
  const stored = log.events.find(item => item.event._tag === tag)

  if (stored === undefined) {
    throw new Error(`Expected ${tag} in runtime log, got [${eventTags(log).join(', ')}]`)
  }

  return stored
}

const turnIds = (
  log: RuntimeSessionEventLog,
  tag: 'TurnStarted' | 'TurnCompleted' | 'TurnInterrupted' | 'TurnFailed'
) => log.events.flatMap(stored => (stored.event._tag === tag ? [stored.event.turnId] : []))

const requireToolResult = (messages: ReadonlyArray<AgentMessage>) => {
  const result = messages.find(message => Predicate.isTagged(message, 'ToolResult'))

  if (result === undefined) {
    throw new Error('Expected ToolResult in completed messages')
  }

  return result
}

const cloneValue = <A>(value: A): A => structuredClone(value)

const makeCloningStores = () =>
  Effect.gen(function* () {
    const harness = yield* Ref.make<DurableRunStoreSnapshot | undefined>(undefined)
    const events = yield* Ref.make<unknown>(undefined)

    return {
      harness: {
        load: Ref.get(harness).pipe(
          Effect.map(value => (value === undefined ? undefined : cloneValue(value)))
        ),
        save: (snapshot: DurableRunStoreSnapshot) => Ref.set(harness, cloneValue(snapshot))
      },
      events: makeRuntimeEventLogStorage('session_1', {
        get: () => Ref.get(events).pipe(Effect.map(cloneValue)),
        put: saved => Ref.set(events, cloneValue(saved))
      })
    }
  })

const delayedHarnessSave = (
  save: (snapshot: DurableRunStoreSnapshot) => Effect.Effect<void>,
  delayRelease: {
    readonly enabled: Ref.Ref<boolean>
    readonly entered: Deferred.Deferred<void>
    readonly hold: Deferred.Deferred<void>
  }
) => ({
  save: (snapshot: DurableRunStoreSnapshot) =>
    Ref.get(delayRelease.enabled).pipe(
      Effect.flatMap(enabled =>
        enabled && snapshot.claimed.length === 0
          ? Deferred.succeed(delayRelease.entered, undefined).pipe(
              Effect.andThen(Deferred.await(delayRelease.hold)),
              Effect.andThen(save(snapshot))
            )
          : save(snapshot)
      )
    )
})

const makeScriptedProviderLayer = (
  scripts: Ref.Ref<ReadonlyArray<ScriptedStep>>,
  requests: Ref.Ref<ReadonlyArray<LLMRequest>>
) =>
  Layer.succeed(
    LLMProvider,
    LLMProvider.of({
      stream: request =>
        Stream.unwrap(
          Effect.gen(function* () {
            yield* Ref.update(requests, current => [...current, request])
            const current = yield* Ref.get(scripts)
            const next = current[0]

            if (next === undefined) {
              return yield* Effect.fail(
                new FauxExhaustedError({ message: 'No more scripted provider turns' })
              )
            }

            yield* Ref.set(scripts, current.slice(1))

            return next(request)
          })
        )
    })
  )

const makeRecordingToolLayer = (executed: Ref.Ref<ReadonlyArray<ToolCall>>) =>
  Layer.succeed(
    ToolExecutor,
    ToolExecutor.of({
      execute: call =>
        Ref.update(executed, current => [...current, call]).pipe(
          Effect.andThen(Effect.succeed(ToolResult.make({ toolCallId: call.id, content: '72F' })))
        )
    })
  )

const makeRuntimeLayer = (input: {
  readonly eventStorage: RuntimeEventLogStorage
  readonly scripts: Ref.Ref<ReadonlyArray<ScriptedStep>>
  readonly requests: Ref.Ref<ReadonlyArray<LLMRequest>>
  readonly executedTools: Ref.Ref<ReadonlyArray<ToolCall>>
}) =>
  Layer.mergeAll(
    makeAgentLoopLayer({
      provider: makeScriptedProviderLayer(input.scripts, input.requests),
      tools: makeRecordingToolLayer(input.executedTools)
    }),
    makeDurableObjectSessionEventStoreLayer(sessionId, input.eventStorage)
  )

const snapshotOf = (log: RuntimeSessionEventLog) =>
  SessionSnapshot.make({
    revision: log.revision,
    messages: replayRuntimeSessionEvents(log.events)
  })

const startOwnedAppend = (input: {
  readonly live: LiveDrain
  readonly driver: DriverApi
  readonly eventStorage: RuntimeEventLogStorage
  readonly socketId: string
  readonly request: AppendInputRuntimeRequest | AppendHitlResponseRuntimeRequest
  readonly config: RuntimeConfig
  readonly runtimeLayer: ReturnType<typeof makeRuntimeLayer>
  readonly observedEvents: Ref.Ref<ReadonlyArray<AgentEvent>>
  readonly lastError: Ref.Ref<unknown>
}) =>
  Effect.gen(function* () {
    const prepareEpoch = yield* input.live.beginPrepare()

    const work = runRuntime(input.request, input.config).pipe(
      Stream.tap(event => Ref.update(input.observedEvents, current => [...current, event])),
      Stream.runDrain,
      Effect.tapError(error => Ref.set(input.lastError, error)),
      Effect.catch(() => Effect.void),
      Effect.provide(input.runtimeLayer)
    )

    return yield* input.live.runOwned(prepareEpoch, input.socketId, work, input.driver, sessionId)
  })

const withFreshHarness = <A, E, R>(
  input: {
    readonly live: LiveDrain
    readonly load: Effect.Effect<DurableRunStoreSnapshot | undefined>
    readonly save: (snapshot: DurableRunStoreSnapshot) => Effect.Effect<void>
    readonly drainStarts: Ref.Ref<number>
  },
  use: (services: {
    readonly driver: DriverApi
    readonly store: RunStore['Service']
  }) => Effect.Effect<A, E, R>
) =>
  Effect.gen(function* () {
    const driver = yield* Driver
    const store = yield* RunStore

    return yield* use({ driver, store })
  }).pipe(
    Effect.provide(
      makeDurableObjectDriverLayer({
        load: input.load,
        save: input.save,
        drain: () =>
          Ref.update(input.drainStarts, count => count + 1).pipe(Effect.andThen(input.live.runHeld))
      })
    )
  )

const waitingApprovalRequest = (log: RuntimeSessionEventLog): HitlRequest => {
  const stored = requireStoredEvent(log, 'TurnAwaitingInput')

  if (!Predicate.isTagged(stored.event, 'TurnAwaitingInput')) {
    throw new Error('Expected TurnAwaitingInput event payload')
  }

  const request = stored.event.requests[0]

  if (request === undefined) {
    throw new Error('Expected a persisted HITL request')
  }

  return request
}

const failedError = (log: RuntimeSessionEventLog) => {
  const stored = requireStoredEvent(log, 'TurnFailed')

  if (!Predicate.isTagged(stored.event, 'TurnFailed')) {
    throw new Error('Expected TurnFailed event payload')
  }

  return stored.event.error
}

const releaseHolds = (
  providerHold: Deferred.Deferred<void>,
  releaseHold: Deferred.Deferred<void>
) =>
  Effect.zip(Deferred.done(providerHold, Exit.void), Deferred.done(releaseHold, Exit.void)).pipe(
    Effect.asVoid
  )

describe('Cloudflare drain-runtime composition', () => {
  it.effect(
    'resumes typed WS input from reconstructed storage and rejects completed duplicates',
    () =>
      Effect.gen(function* () {
        const stores = yield* makeCloningStores()
        const requests = yield* Ref.make<ReadonlyArray<LLMRequest>>([])
        const executedTools = yield* Ref.make<ReadonlyArray<ToolCall>>([])
        const call = ToolCall.make({ id: 'draft-call', name: 'draft', params: {} })

        const scripts = yield* Ref.make<ReadonlyArray<ScriptedStep>>([
          () => Stream.fromIterable(Reply.toolCall(call).events),
          () => Stream.fromIterable(Reply.text('draft collected').events)
        ])

        const toolSet = yield* resolveTools(
          [
            makeInputToolModule({
              name: 'draft',
              description: 'Collect a draft.',
              response: Schema.Struct({ body: Schema.NonEmptyString })
            })
          ],
          {}
        )

        const config = { ...runtimeConfig, tools: toolSet.tools, inputs: toolSet.inputs }

        const runtime = () =>
          makeRuntimeLayer({ eventStorage: stores.events, requests, executedTools, scripts })

        const paused = yield* runRuntime(
          RuntimeRequest.AppendInput({
            sessionId,
            turnId: 'input-start',
            input: UserMessage.make({ content: 'draft' })
          }),
          config
        ).pipe(Stream.runCollect, Effect.provide(runtime()))

        expect(paused.some(event => Predicate.isTagged(event, 'InputRequested'))).toBe(true)
        const log = yield* loadRuntimeEventLogOrEmpty(sessionId, stores.events)
        const request = waitingApprovalRequest(log)
        expect(request._tag).toBe('InputRequest')

        const wire = yield* Schema.encodeEffect(Schema.fromJsonString(InputResponseInput))(
          InputResponseInput.make({
            expectedRevision: log.revision,
            response: InputResponse.make({
              requestId: request.requestId,
              toolCallId: call.id,
              outcome: 'submitted',
              source: 'user',
              data: { body: 'Hello' }
            })
          })
        )

        const input = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(AgentWebSocketClientMessage)
        )(wire)

        if (!Predicate.isTagged(input, 'InputResponseInput'))
          throw new Error('Expected typed input packet')

        const resumed = yield* runRuntime(
          RuntimeRequest.AppendHitlResponse({
            sessionId,
            turnId: 'input-resume',
            response: input.response,
            expectedRevision: input.expectedRevision
          }),
          config
        ).pipe(Stream.runCollect, Effect.provide(runtime()))

        expect(resumed.some(event => Predicate.isTagged(event, 'AgentEnd'))).toBe(true)
        expect(yield* Ref.get(executedTools)).toEqual([])
        const replayed = yield* loadRuntimeEventLogOrEmpty(sessionId, stores.events)
        expect(requireToolResult(replayRuntimeSessionEvents(replayed.events))).toMatchObject({
          structuredContent: { type: 'input_response', data: { body: 'Hello' } }
        })

        const duplicate = yield* runRuntime(
          RuntimeRequest.AppendHitlResponse({
            sessionId,
            turnId: 'duplicate',
            response: input.response
          }),
          config
        ).pipe(Stream.runCollect, Effect.flip, Effect.provide(runtime()))

        expect(duplicate).toBeInstanceOf(SessionConflictError)
        expect(yield* Ref.get(requests)).toHaveLength(2)
      })
  )

  it.effect(
    'interrupts a live runtime, settles the Driver claim, finalizes on reconnect, then accepts new input',
    () =>
      Effect.gen(function* () {
        const stores = yield* makeCloningStores()
        const live = yield* makeLiveDrain()
        const drainStarts = yield* Ref.make(0)
        const requests = yield* Ref.make<ReadonlyArray<LLMRequest>>([])
        const executedTools = yield* Ref.make<ReadonlyArray<ToolCall>>([])
        const observedEvents = yield* Ref.make<ReadonlyArray<AgentEvent>>([])
        const lastError = yield* Ref.make<unknown>(undefined)
        const providerEntered = yield* Deferred.make<void>()
        const providerHold = yield* Deferred.make<void>()
        const releaseEntered = yield* Deferred.make<void>()
        const releaseHold = yield* Deferred.make<void>()
        const delayEnabled = yield* Ref.make(false)
        const queuedWorkStarted = yield* Ref.make(false)
        const queuedAttempted = yield* Deferred.make<void>()

        const scripts = yield* Ref.make<ReadonlyArray<ScriptedStep>>([
          () =>
            Stream.fromIterable([LLMTextDelta.make({ text: 'partial' })]).pipe(
              Stream.concat(
                Stream.unwrap(
                  Deferred.succeed(providerEntered, undefined).pipe(
                    Effect.andThen(Deferred.await(providerHold)),
                    Effect.as(Stream.fromIterable(Reply.text('should-not-persist').events))
                  )
                )
              )
            ),
          () => Stream.fromIterable(Reply.text('successor done').events)
        ])

        const runtimeLayer = makeRuntimeLayer({
          eventStorage: stores.events,
          scripts,
          requests,
          executedTools
        })

        const harnessSave = delayedHarnessSave(stores.harness.save, {
          enabled: delayEnabled,
          entered: releaseEntered,
          hold: releaseHold
        }).save

        const firstInput = UserMessage.make({ content: 'live interrupt' })
        const successorInput = UserMessage.make({ content: 'fresh input' })

        yield* withFreshHarness(
          {
            live,
            load: stores.harness.load,
            save: harnessSave,
            drainStarts
          },
          ({ driver, store }) =>
            Effect.gen(function* () {
              const running = yield* startOwnedAppend({
                live,
                driver,
                eventStorage: stores.events,
                socketId: 'sock_live',
                request: RuntimeRequest.AppendInput({
                  sessionId,
                  input: firstInput,
                  turnId: 'run_live_1'
                }),
                config: runtimeConfig,
                runtimeLayer,
                observedEvents,
                lastError
              }).pipe(Effect.forkChild)

              yield* Deferred.await(providerEntered)
              const oldEpoch = yield* live.beginPrepare()
              const liveLog = yield* loadRuntimeEventLogOrEmpty(sessionId, stores.events)
              expect(eventTags(liveLog)).toEqual(['InputAppended', 'TurnStarted'])
              expect(liveLog.revision).toBe(2)
              expect(turnIds(liveLog, 'TurnStarted')).toEqual(['run_live_1'])
              expect(replayRuntimeSessionEvents(liveLog.events)).toEqual([firstInput])
              expect(yield* store.isClaimed(sessionId)).toBe(true)
              expect(yield* driver.isActive(sessionId)).toBe(true)
              expect((yield* Ref.get(requests)).map(request => request.messages)).toEqual([
                [firstInput]
              ])
              expect(yield* Ref.get(executedTools)).toEqual([])
              expect(
                (yield* Ref.get(observedEvents)).some(
                  event => Predicate.isTagged(event, 'LLMTextDelta') && event.text === 'partial'
                )
              ).toBe(true)

              yield* Ref.set(delayEnabled, true)

              const reconnecting = yield* live
                .reconnect(
                  driver,
                  sessionId,
                  interruptLatestIncompleteTurn(sessionId, stores.events)
                )
                .pipe(Effect.forkChild)

              yield* Deferred.await(releaseEntered)

              const queued = yield* Deferred.succeed(queuedAttempted, undefined).pipe(
                Effect.andThen(
                  live.runOwned(
                    oldEpoch,
                    'sock_blocked',
                    Ref.set(queuedWorkStarted, true),
                    driver,
                    sessionId
                  )
                ),
                Effect.forkChild
              )

              yield* Deferred.await(queuedAttempted)
              yield* Effect.yieldNow

              expect(reconnecting.pollUnsafe()).toBeUndefined()
              expect(queued.pollUnsafe()).toBeUndefined()
              expect(yield* Ref.get(queuedWorkStarted)).toBe(false)
              expect((yield* Ref.get(requests)).length).toBe(1)
              expect(yield* Ref.get(executedTools)).toEqual([])
              expect(
                eventTags(yield* loadRuntimeEventLogOrEmpty(sessionId, stores.events))
              ).toEqual(['InputAppended', 'TurnStarted'])
              expect(yield* store.isClaimed(sessionId)).toBe(true)
              expect(yield* driver.isActive(sessionId)).toBe(true)

              yield* Deferred.succeed(releaseHold, undefined)
              yield* Fiber.join(reconnecting)
              expect(yield* Fiber.join(queued)).toEqual(StartResult.Stale())
              expect(yield* Ref.get(queuedWorkStarted)).toBe(false)
              const ownerExit = yield* Fiber.join(running).pipe(Effect.exit)
              expect(Exit.isFailure(ownerExit) && Cause.hasInterruptsOnly(ownerExit.cause)).toBe(
                true
              )

              const finalized = yield* loadRuntimeEventLogOrEmpty(sessionId, stores.events)
              expect(eventTags(finalized)).toEqual([
                'InputAppended',
                'TurnStarted',
                'TurnInterrupted'
              ])
              expect(finalized.revision).toBe(3)
              expect(turnIds(finalized, 'TurnStarted')).toEqual(['run_live_1'])
              expect(turnIds(finalized, 'TurnInterrupted')).toEqual(['run_live_1'])
              expect(replayRuntimeSessionEvents(finalized.events)).toEqual([firstInput])
              expect(yield* store.isClaimed(sessionId)).toBe(false)
              expect(yield* driver.isActive(sessionId)).toBe(false)
              expect(yield* Ref.get(lastError)).toBeUndefined()

              const successor = yield* startOwnedAppend({
                live,
                driver,
                eventStorage: stores.events,
                socketId: 'sock_successor',
                request: RuntimeRequest.AppendInput({
                  sessionId,
                  input: successorInput,
                  turnId: 'run_successor_1'
                }),
                config: runtimeConfig,
                runtimeLayer,
                observedEvents,
                lastError
              })

              expect(successor._tag).toBe('Accepted')
              expect(yield* Ref.get(lastError)).toBeUndefined()

              const completed = yield* loadRuntimeEventLogOrEmpty(sessionId, stores.events)
              expect(eventTags(completed)).toEqual([
                'InputAppended',
                'TurnStarted',
                'TurnInterrupted',
                'InputAppended',
                'TurnStarted',
                'TurnCompleted'
              ])
              expect(completed.revision).toBe(6)
              expect(turnIds(completed, 'TurnStarted')).toEqual(['run_live_1', 'run_successor_1'])
              expect(turnIds(completed, 'TurnInterrupted')).toEqual(['run_live_1'])
              expect(turnIds(completed, 'TurnCompleted')).toEqual(['run_successor_1'])
              expect(replayRuntimeSessionEvents(completed.events)).toEqual([
                firstInput,
                successorInput,
                successorAssistant
              ])
              const successorRequest = (yield* Ref.get(requests))[1]

              if (successorRequest === undefined) {
                throw new Error('Expected successor provider request')
              }

              expect(successorRequest.messages).toEqual([firstInput, successorInput])
              expect(yield* store.isClaimed(sessionId)).toBe(false)
              expect(yield* driver.isActive(sessionId)).toBe(false)
              expect(yield* Ref.get(executedTools)).toEqual([])
              expect((yield* Ref.get(requests)).length).toBe(2)
            }).pipe(Effect.ensuring(releaseHolds(providerHold, releaseHold)))
        )
      })
  )

  it.effect(
    'reconstructs fresh lifecycle and Driver over a seeded claim and incomplete log without auto work',
    () =>
      Effect.gen(function* () {
        const stores = yield* makeCloningStores()
        const orphanedInput = UserMessage.make({ content: 'orphaned' })
        yield* stores.events.put(
          appendRuntimeSessionEventsToLog(emptyRuntimeEventLog(sessionId), {
            sessionId,
            events: [
              InputAppended.make({ message: orphanedInput }),
              TurnStarted.make({ turnId: 'run_orphaned_1' })
            ]
          })
        )
        yield* stores.harness.save({
          claimed: [sessionId],
          resumes: [[sessionId, orphanResumeCount]]
        })

        const live = yield* makeLiveDrain()
        const drainStarts = yield* Ref.make(0)
        const requests = yield* Ref.make<ReadonlyArray<LLMRequest>>([])
        const executedTools = yield* Ref.make<ReadonlyArray<ToolCall>>([])
        const observedEvents = yield* Ref.make<ReadonlyArray<AgentEvent>>([])
        const lastError = yield* Ref.make<unknown>(undefined)

        const scripts = yield* Ref.make<ReadonlyArray<ScriptedStep>>([
          () => Stream.fromIterable(Reply.text('explicit resume').events)
        ])

        const runtimeLayer = makeRuntimeLayer({
          eventStorage: stores.events,
          scripts,
          requests,
          executedTools
        })

        const nextInput = UserMessage.make({ content: 'explicit next' })

        yield* withFreshHarness(
          {
            live,
            load: stores.harness.load,
            save: stores.harness.save,
            drainStarts
          },
          ({ driver, store }) =>
            Effect.gen(function* () {
              expect(yield* Ref.get(drainStarts)).toBe(0)
              expect(yield* Ref.get(requests)).toEqual([])
              expect(yield* Ref.get(executedTools)).toEqual([])
              expect(yield* store.isClaimed(sessionId)).toBe(true)
              expect(yield* store.resumeCount(sessionId)).toBe(orphanResumeCount)
              expect(yield* driver.isActive(sessionId)).toBe(false)
              expect(
                Option.isSome(
                  latestIncompleteRuntimeTurn(
                    (yield* loadRuntimeEventLogOrEmpty(sessionId, stores.events)).events
                  )
                )
              ).toBe(true)

              yield* live.reconnect(
                driver,
                sessionId,
                interruptLatestIncompleteTurn(sessionId, stores.events)
              )
              const once = yield* loadRuntimeEventLogOrEmpty(sessionId, stores.events)
              expect(eventTags(once)).toEqual(['InputAppended', 'TurnStarted', 'TurnInterrupted'])
              expect(once.revision).toBe(3)
              expect(turnIds(once, 'TurnStarted')).toEqual(['run_orphaned_1'])
              expect(turnIds(once, 'TurnInterrupted')).toEqual(['run_orphaned_1'])
              expect(replayRuntimeSessionEvents(once.events)).toEqual([orphanedInput])
              expect(Option.isNone(latestIncompleteRuntimeTurn(once.events))).toBe(true)
              expect(yield* store.isClaimed(sessionId)).toBe(true)
              expect(yield* store.resumeCount(sessionId)).toBe(orphanResumeCount)
              expect(yield* driver.isActive(sessionId)).toBe(false)
              expect(yield* Ref.get(drainStarts)).toBe(0)
              expect(yield* Ref.get(requests)).toEqual([])
              const snapshot = snapshotOf(once)
              expect(snapshot.revision).toBe(3)
              expect(snapshot.messages).toEqual([orphanedInput])

              yield* live.reconnect(
                driver,
                sessionId,
                interruptLatestIncompleteTurn(sessionId, stores.events)
              )
              const again = yield* loadRuntimeEventLogOrEmpty(sessionId, stores.events)
              expect(again).toEqual(once)
              expect(yield* store.isClaimed(sessionId)).toBe(true)
              expect(yield* store.resumeCount(sessionId)).toBe(orphanResumeCount)

              const started = yield* startOwnedAppend({
                live,
                driver,
                eventStorage: stores.events,
                socketId: 'sock_explicit',
                request: RuntimeRequest.AppendInput({
                  sessionId,
                  input: nextInput,
                  turnId: 'run_explicit_1'
                }),
                config: runtimeConfig,
                runtimeLayer,
                observedEvents,
                lastError
              })

              expect(started._tag).toBe('Accepted')
              expect(yield* Ref.get(lastError)).toBeUndefined()
              const completed = yield* loadRuntimeEventLogOrEmpty(sessionId, stores.events)
              expect(eventTags(completed)).toEqual([
                'InputAppended',
                'TurnStarted',
                'TurnInterrupted',
                'InputAppended',
                'TurnStarted',
                'TurnCompleted'
              ])
              expect(completed.revision).toBe(6)
              expect(turnIds(completed, 'TurnStarted')).toEqual([
                'run_orphaned_1',
                'run_explicit_1'
              ])
              expect(turnIds(completed, 'TurnInterrupted')).toEqual(['run_orphaned_1'])
              expect(turnIds(completed, 'TurnCompleted')).toEqual(['run_explicit_1'])
              expect(replayRuntimeSessionEvents(completed.events)).toEqual([
                orphanedInput,
                nextInput,
                explicitAssistant
              ])
              const explicitRequest = (yield* Ref.get(requests))[0]

              if (explicitRequest === undefined) {
                throw new Error('Expected explicit provider request')
              }

              expect(explicitRequest.messages).toEqual([orphanedInput, nextInput])
              expect(yield* store.isClaimed(sessionId)).toBe(false)
              expect(yield* store.resumeCount(sessionId)).toBe(0)
              expect(yield* driver.isActive(sessionId)).toBe(false)
              expect((yield* Ref.get(requests)).length).toBe(1)
              expect(yield* Ref.get(executedTools)).toEqual([])
            })
        )
      })
  )

  it.effect(
    'restores persisted waiting HITL across fresh instances and only resumes a matching response',
    () =>
      Effect.gen(function* () {
        const stores = yield* makeCloningStores()
        const requests = yield* Ref.make<ReadonlyArray<LLMRequest>>([])
        const executedTools = yield* Ref.make<ReadonlyArray<ToolCall>>([])
        const observedEvents = yield* Ref.make<ReadonlyArray<AgentEvent>>([])
        const lastError = yield* Ref.make<unknown>(undefined)

        const scripts = yield* Ref.make<ReadonlyArray<ScriptedStep>>([
          () => Stream.fromIterable(Reply.toolCall(weatherCall).events),
          () => Stream.fromIterable(Reply.text('sunny').events)
        ])

        const runtimeLayer = makeRuntimeLayer({
          eventStorage: stores.events,
          scripts,
          requests,
          executedTools
        })

        const input = UserMessage.make({ content: 'weather?' })

        yield* Effect.gen(function* () {
          const live = yield* makeLiveDrain()
          const drainStarts = yield* Ref.make(0)
          yield* withFreshHarness(
            {
              live,
              load: stores.harness.load,
              save: stores.harness.save,
              drainStarts
            },
            ({ driver, store }) =>
              Effect.gen(function* () {
                const started = yield* startOwnedAppend({
                  live,
                  driver,
                  eventStorage: stores.events,
                  socketId: 'sock_hitl_a',
                  request: RuntimeRequest.AppendInput({
                    sessionId,
                    input,
                    turnId: 'run_hitl_1'
                  }),
                  config: weatherConfig,
                  runtimeLayer,
                  observedEvents,
                  lastError
                })

                expect(started._tag).toBe('Accepted')
                const waiting = yield* loadRuntimeEventLogOrEmpty(sessionId, stores.events)
                expect(eventTags(waiting)).toEqual([
                  'InputAppended',
                  'TurnStarted',
                  'TurnAwaitingInput'
                ])
                expect(turnIds(waiting, 'TurnStarted')).toEqual(['run_hitl_1'])
                expect(replayRuntimeSessionEvents(waiting.events)).toEqual([
                  input,
                  weatherAssistant
                ])
                expect(Option.isNone(latestIncompleteRuntimeTurn(waiting.events))).toBe(true)
                expect(yield* store.isClaimed(sessionId)).toBe(false)
                expect(yield* Ref.get(executedTools)).toEqual([])
              })
          )
        })

        const live = yield* makeLiveDrain()
        const drainStarts = yield* Ref.make(0)
        yield* withFreshHarness(
          {
            live,
            load: stores.harness.load,
            save: stores.harness.save,
            drainStarts
          },
          ({ driver, store }) =>
            Effect.gen(function* () {
              expect((yield* Ref.get(requests)).length).toBe(1)
              expect(yield* store.isClaimed(sessionId)).toBe(false)
              expect(yield* driver.isActive(sessionId)).toBe(false)

              yield* live.reconnect(
                driver,
                sessionId,
                interruptLatestIncompleteTurn(sessionId, stores.events)
              )
              const waiting = yield* loadRuntimeEventLogOrEmpty(sessionId, stores.events)
              expect(eventTags(waiting)).toEqual([
                'InputAppended',
                'TurnStarted',
                'TurnAwaitingInput'
              ])
              expect(waiting.revision).toBe(3)
              expect(Option.isNone(latestIncompleteRuntimeTurn(waiting.events))).toBe(true)
              const snapshot = snapshotOf(waiting)
              expect(snapshot.revision).toBe(3)
              expect(snapshot.messages).toEqual([input, weatherAssistant])

              const approval = yield* Schema.decodeUnknownEffect(ToolApprovalRequest)(
                waitingApprovalRequest(waiting)
              )

              const matching = ToolApprovalResponse.make({
                requestId: approval.requestId,
                toolCallId: approval.toolCallId,
                decision: 'approved',
                source: 'user'
              })

              const wrongToolCall = ToolApprovalResponse.make({
                requestId: approval.requestId,
                toolCallId: 'other',
                decision: 'approved',
                source: 'user'
              })

              const wrongRequest = ToolApprovalResponse.make({
                requestId: 'approval:other',
                toolCallId: approval.toolCallId,
                decision: 'approved',
                source: 'user'
              })

              const expectRejectedHitl = (input: {
                readonly socketId: string
                readonly turnId: string
                readonly response: ReturnType<typeof ToolApprovalResponse.make>
                readonly expectedRevision: number
              }) =>
                Effect.gen(function* () {
                  const before = yield* loadRuntimeEventLogOrEmpty(sessionId, stores.events)
                  yield* Ref.set(lastError, undefined)

                  const started = yield* startOwnedAppend({
                    live,
                    driver,
                    eventStorage: stores.events,
                    socketId: input.socketId,
                    request: RuntimeRequest.AppendHitlResponse({
                      sessionId,
                      response: input.response,
                      turnId: input.turnId,
                      expectedRevision: input.expectedRevision
                    }),
                    config: weatherConfig,
                    runtimeLayer,
                    observedEvents,
                    lastError
                  })

                  expect(started._tag).toBe('Accepted')
                  expect(yield* Ref.get(lastError)).toBeInstanceOf(SessionConflictError)
                  const after = yield* loadRuntimeEventLogOrEmpty(sessionId, stores.events)
                  expect(after).toEqual(before)
                  expect(after.revision).toBe(before.revision)
                  expect(yield* Ref.get(executedTools)).toEqual([])
                  expect((yield* Ref.get(requests)).length).toBe(1)
                  expect(yield* store.isClaimed(sessionId)).toBe(false)
                })

              yield* expectRejectedHitl({
                socketId: 'sock_hitl_stale',
                turnId: 'run_hitl_stale',
                response: matching,
                expectedRevision: waiting.revision + 1
              })
              yield* expectRejectedHitl({
                socketId: 'sock_hitl_wrong_call',
                turnId: 'run_hitl_wrong_call',
                response: wrongToolCall,
                expectedRevision: waiting.revision
              })
              yield* expectRejectedHitl({
                socketId: 'sock_hitl_wrong_request',
                turnId: 'run_hitl_wrong_request',
                response: wrongRequest,
                expectedRevision: waiting.revision
              })

              yield* Ref.set(lastError, undefined)

              const resumed = yield* startOwnedAppend({
                live,
                driver,
                eventStorage: stores.events,
                socketId: 'sock_hitl_ok',
                request: RuntimeRequest.AppendHitlResponse({
                  sessionId,
                  response: matching,
                  turnId: 'run_hitl_2',
                  expectedRevision: waiting.revision
                }),
                config: weatherConfig,
                runtimeLayer,
                observedEvents,
                lastError
              })

              expect(resumed._tag).toBe('Accepted')
              expect(yield* Ref.get(lastError)).toBeUndefined()
              const completed = yield* loadRuntimeEventLogOrEmpty(sessionId, stores.events)
              expect(eventTags(completed)).toEqual([
                'InputAppended',
                'TurnStarted',
                'TurnAwaitingInput',
                'HitlResponseAppended',
                'TurnStarted',
                'TurnCompleted'
              ])
              expect(completed.revision).toBe(6)
              expect(turnIds(completed, 'TurnStarted')).toEqual(['run_hitl_1', 'run_hitl_2'])
              expect(turnIds(completed, 'TurnCompleted')).toEqual(['run_hitl_2'])
              expect(requireStoredEvent(completed, 'HitlResponseAppended').event).toEqual(
                HitlResponseAppended.make({ response: matching })
              )
              const completedEvent = requireStoredEvent(completed, 'TurnCompleted').event

              if (!Predicate.isTagged(completedEvent, 'TurnCompleted')) {
                throw new Error('Expected TurnCompleted payload')
              }

              const toolResult = requireToolResult(completedEvent.messages)
              expect(toolResult._tag).toBe('ToolResult')
              expect(toolResult.toolCallId).toBe('call_1')
              expect(toolResult.content).toBe('72F')
              expect(replayRuntimeSessionEvents(completed.events)).toEqual([
                input,
                weatherAssistant,
                toolResult,
                sunnyAssistant
              ])
              expect(yield* Ref.get(executedTools)).toEqual([weatherCall])
              const resumedRequest = (yield* Ref.get(requests))[1]

              if (resumedRequest === undefined) {
                throw new Error('Expected resumed provider request')
              }

              expect(resumedRequest.messages).toEqual([input, weatherAssistant, toolResult])
              expect((yield* Ref.get(requests)).length).toBe(2)
              expect(yield* store.isClaimed(sessionId)).toBe(false)
              expect(yield* driver.isActive(sessionId)).toBe(false)
            })
        )
      })
  )

  it.effect('persists TurnFailed for missing Done before and after partial output', () =>
    Effect.gen(function* () {
      const runMissingDone = (input: {
        readonly content: string
        readonly turnId: string
        readonly socketId: string
        readonly script: ScriptedStep
        readonly expectPartial: boolean
      }) =>
        Effect.gen(function* () {
          const stores = yield* makeCloningStores()
          const live = yield* makeLiveDrain()
          const drainStarts = yield* Ref.make(0)
          const requests = yield* Ref.make<ReadonlyArray<LLMRequest>>([])
          const executedTools = yield* Ref.make<ReadonlyArray<ToolCall>>([])
          const observedEvents = yield* Ref.make<ReadonlyArray<AgentEvent>>([])
          const lastError = yield* Ref.make<unknown>(undefined)
          const scripts = yield* Ref.make<ReadonlyArray<ScriptedStep>>([input.script])

          const runtimeLayer = makeRuntimeLayer({
            eventStorage: stores.events,
            scripts,
            requests,
            executedTools
          })

          const userInput = UserMessage.make({ content: input.content })

          yield* withFreshHarness(
            {
              live,
              load: stores.harness.load,
              save: stores.harness.save,
              drainStarts
            },
            ({ driver, store }) =>
              Effect.gen(function* () {
                const started = yield* startOwnedAppend({
                  live,
                  driver,
                  eventStorage: stores.events,
                  socketId: input.socketId,
                  request: RuntimeRequest.AppendInput({
                    sessionId,
                    input: userInput,
                    turnId: input.turnId
                  }),
                  config: runtimeConfig,
                  runtimeLayer,
                  observedEvents,
                  lastError
                })

                expect(started._tag).toBe('Accepted')
                const log = yield* loadRuntimeEventLogOrEmpty(sessionId, stores.events)
                expect(eventTags(log)).toEqual(['InputAppended', 'TurnStarted', 'TurnFailed'])
                expect(log.revision).toBe(3)
                expect(turnIds(log, 'TurnStarted')).toEqual([input.turnId])
                expect(turnIds(log, 'TurnFailed')).toEqual([input.turnId])
                expect(replayRuntimeSessionEvents(log.events)).toEqual([userInput])
                const error = failedError(log)
                expect(error.code).toBe('invalid_response')
                expect(error.message).toContain('Expected exactly one LLM done event, received 0')
                expect(error.retryable).toBe(false)
                const capturedError = yield* Ref.get(lastError)

                if (!(capturedError instanceof LLMError)) {
                  throw new Error(`Expected captured LLMError, got ${String(capturedError)}`)
                }

                expect(capturedError._tag).toBe('LLMError')
                expect(capturedError.cause).toBe('invalid_response')
                expect(capturedError.retryable).toBe(false)
                expect(capturedError.responseIssue).toBe('missing_done')
                expect(capturedError.message).toContain(
                  'Expected exactly one LLM done event, received 0'
                )
                expect(yield* store.isClaimed(sessionId)).toBe(false)
                expect(yield* driver.isActive(sessionId)).toBe(false)
                expect(yield* Ref.get(executedTools)).toEqual([])
                expect((yield* Ref.get(requests)).length).toBe(1)
                expect(
                  (yield* Ref.get(observedEvents)).some(
                    event => Predicate.isTagged(event, 'LLMTextDelta') && event.text === 'partial'
                  )
                ).toBe(input.expectPartial)
                expect((yield* Ref.get(observedEvents)).some(Predicate.isTagged('AgentEnd'))).toBe(
                  false
                )
              })
          )
        })

      yield* runMissingDone({
        content: 'missing done before output',
        turnId: 'run_missing_before',
        socketId: 'sock_missing_before',
        script: () => Stream.empty,
        expectPartial: false
      })
      yield* runMissingDone({
        content: 'missing done after output',
        turnId: 'run_missing_after',
        socketId: 'sock_missing_after',
        script: () => Stream.fromIterable([LLMTextDelta.make({ text: 'partial' })]),
        expectPartial: true
      })
    })
  )
})
