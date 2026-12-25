import { Array as Arr, Data, Effect, Match, Option, Predicate, Ref, Stream } from 'effect'
import type {
  AgentEvent,
  AgentMessage,
  AgentModelCapabilities,
  AgentReasoningEffort,
  HitlResponse,
  HitlRequest,
  InputToolHandler,
  InteractionPreflight,
  InteractionHost,
  ToolApprovalPreviewer,
  ToolDef
} from '@yolk-sdk/agent/protocol'
import {
  run,
  type AgentLoopError,
  type ContextTransformer,
  type LLMProvider,
  type LoopConfig,
  type TurnConfig,
  type TurnInstruction,
  type ToolExecutor
} from '@yolk-sdk/agent/loop'
import { runtimeErrorToAgentError, SessionConflictError } from './error.ts'
import {
  HitlResponseAppended,
  InputAppended,
  replayRuntimeHitlResponses,
  replayRuntimeSessionEvents,
  TurnAwaitingInput,
  TurnCompleted,
  TurnFailed,
  TurnStarted,
  SessionEventStore,
  type RuntimeSessionEventLog,
  type SessionEventStoreApi,
  type SessionRevision
} from './session-event-store.ts'
import type { RuntimeError } from './error.ts'

export type RuntimeTranscript = readonly [AgentMessage, ...Array<AgentMessage>]

export type RuntimeConfig = {
  readonly systemPrompt: string
  readonly tools: ReadonlyArray<ToolDef>
  readonly hitlResponses?: ReadonlyArray<HitlResponse> | undefined
  /** Server-side input validators by tool name (from ResolvedToolSet.inputs). */
  readonly inputs?: Readonly<Record<string, InputToolHandler>> | undefined
  /** Server-side interaction preflight by tool name (from ResolvedToolSet.interactions). */
  readonly interactions?: Readonly<Record<string, InteractionPreflight>> | undefined
  readonly interactionHost?: InteractionHost | undefined
  /** Change previewers by tool name (from ResolvedToolSet.approvalPreviews). */
  readonly approvalPreviews?: Readonly<Record<string, ToolApprovalPreviewer>>
  readonly model: string
  readonly reasoningEffort?: AgentReasoningEffort | undefined
  readonly capabilities?: AgentModelCapabilities | undefined
  /** Forwarded as `LLMRequest.cacheKey`; typically the session id. */
  readonly cacheKey?: string
  /** Host instructions kept current in the conversation (ADR 0007), for example
   * `ResolvedToolSet.instructions`; forwarded as `TurnConfig.instructions`.
   */
  readonly instructions?: ReadonlyArray<TurnInstruction>
}

export type RuntimeRequest = Data.TaggedEnum<{
  readonly Transcript: {
    readonly sessionId: string
    readonly messages: RuntimeTranscript
  }
  readonly AppendInput: {
    readonly sessionId: string
    readonly input: AgentMessage
    readonly turnId: string
    readonly expectedRevision?: SessionRevision | undefined
  }
  readonly AppendHitlResponse: {
    readonly sessionId: string
    readonly response: HitlResponse
    readonly turnId: string
    readonly expectedRevision?: SessionRevision | undefined
  }
}>

export const RuntimeRequest = Data.taggedEnum<RuntimeRequest>()

export type TranscriptRuntimeRequest = Extract<RuntimeRequest, { readonly _tag: 'Transcript' }>

export type AppendInputRuntimeRequest = Extract<RuntimeRequest, { readonly _tag: 'AppendInput' }>

export type AppendHitlResponseRuntimeRequest = Extract<
  RuntimeRequest,
  { readonly _tag: 'AppendHitlResponse' }
>

type LoopRequirements = ContextTransformer | LLMProvider | LoopConfig | ToolExecutor

type AppendRuntimeRequirements = LoopRequirements | SessionEventStore

type RuntimeRequirements = LoopRequirements | AppendRuntimeRequirements

type RuntimeErrorUnion = RuntimeError | AgentLoopError

const extractNewMessages = (event: AgentEvent) =>
  Predicate.isTagged(event, 'AgentEnd') ? event.messages : []

type TurnConfigFields = { -readonly [Key in keyof TurnConfig]: TurnConfig[Key] }

const runtimeTurnConfig = (
  config: RuntimeConfig,
  messages: ReadonlyArray<AgentMessage>
): TurnConfig => {
  const turnConfig: TurnConfigFields = {
    messages,
    systemPrompt: config.systemPrompt,
    tools: config.tools,
    hitlResponses: config.hitlResponses,
    inputs: config.inputs,
    interactions: config.interactions,
    interactionHost: config.interactionHost,
    approvalPreviews: config.approvalPreviews,
    reasoningEffort: config.reasoningEffort,
    capabilities: config.capabilities,
    model: config.model
  }

  if (config.cacheKey !== undefined) {
    turnConfig.cacheKey = config.cacheKey
  }

  if (config.instructions !== undefined) {
    turnConfig.instructions = config.instructions
  }

  return turnConfig
}

const runAndCollectMessages = (
  config: RuntimeConfig,
  messages: ReadonlyArray<AgentMessage>,
  createdMessages: Ref.Ref<ReadonlyArray<AgentMessage>>
) =>
  run(runtimeTurnConfig(config, messages)).pipe(
    Stream.tap(event => {
      const newMessages = extractNewMessages(event)

      return newMessages.length === 0
        ? Effect.void
        : Ref.update(createdMessages, messages => [...messages, ...newMessages])
    })
  )

const makeTranscriptRuntimeStream = (request: TranscriptRuntimeRequest, config: RuntimeConfig) =>
  Stream.unwrap(
    Ref.make<ReadonlyArray<AgentMessage>>([]).pipe(
      Effect.map(createdMessages =>
        runAndCollectMessages(config, request.messages, createdMessages)
      )
    )
  )

const emptyRuntimeSessionEventLog = (sessionId: string): RuntimeSessionEventLog => ({
  sessionId,
  revision: 0,
  events: []
})

const loadAppendLogOrEmpty = (store: SessionEventStoreApi, sessionId: string) =>
  store
    .load(sessionId)
    .pipe(
      Effect.catchTag('SessionNotFoundError', () =>
        Effect.succeed(emptyRuntimeSessionEventLog(sessionId))
      )
    )

const latestAwaitingRequests = (log: RuntimeSessionEventLog): ReadonlyArray<HitlRequest> =>
  log.events.reduceRight<ReadonlyArray<HitlRequest> | undefined>((found, stored) => {
    if (found !== undefined) return found

    return Match.value(stored.event).pipe(
      Match.tag('TurnAwaitingInput', awaiting => awaiting.requests),
      Match.tag('TurnCompleted', 'TurnFailed', 'TurnInterrupted', () => []),
      Match.tag('HitlResponseAppended', 'InputAppended', 'TurnStarted', () => undefined),
      Match.exhaustive
    )
  }, undefined) ?? []

/**
 * The responses of the paused batch: those logged after the event that recorded the batch's
 * assistant message (the transcript's last assistant message: a pause ends the turn right after
 * its batch). They include answers to earlier siblings of the batch (each answer resumes the same
 * batch until it settles), and never an answer to an earlier batch, even one settled inside the
 * same turn without a turn terminator, where a provider-reused call id would match it.
 */
const pausedBatchResponses = (log: RuntimeSessionEventLog): ReadonlyArray<HitlResponse> => {
  const transcript = replayRuntimeSessionEvents(log.events)

  return Option.match(
    Arr.findLastIndex(transcript, message => Predicate.isTagged(message, 'Assistant')),
    {
      onNone: () => [],
      onSome: batchMessage => {
        const counts = Arr.scan(
          log.events,
          0,
          (count, stored) => count + replayRuntimeSessionEvents([stored]).length
        ).slice(1)

        return Option.match(
          Arr.findFirstIndex(counts, count => count > batchMessage),
          {
            onNone: () => [],
            onSome: recorded => replayRuntimeHitlResponses(log.events.slice(recorded + 1))
          }
        )
      }
    }
  )
}

const hitlResponseMatchesRequest = (response: HitlResponse, request: HitlRequest) =>
  Match.value(response).pipe(
    Match.tag(
      'ToolApprovalResponse',
      approval =>
        Predicate.isTagged(request, 'ToolApprovalRequest') &&
        approval.requestId === request.requestId &&
        approval.toolCallId === request.toolCallId
    ),
    Match.tag(
      'QuestionResponse',
      answer =>
        Predicate.isTagged(request, 'QuestionRequest') &&
        answer.requestId === request.requestId &&
        answer.toolCallId === request.toolCallId
    ),
    Match.tag(
      'InputResponse',
      answer =>
        Predicate.isTagged(request, 'InputRequest') &&
        answer.requestId === request.requestId &&
        answer.toolCallId === request.toolCallId
    ),
    Match.tag(
      'InteractionResponse',
      answer =>
        Predicate.isTagged(request, 'InteractionRequest') &&
        answer.requestId === request.requestId &&
        answer.toolCallId === request.toolCallId
    ),
    Match.exhaustive
  )

const validateHitlResponse = (
  request: AppendHitlResponseRuntimeRequest,
  log: RuntimeSessionEventLog
) => {
  if (
    latestAwaitingRequests(log).some(item => hitlResponseMatchesRequest(request.response, item))
  ) {
    return Effect.void
  }

  return Effect.fail(
    new SessionConflictError({
      sessionId: request.sessionId,
      message: `HITL response does not match pending requests: ${request.response.requestId}`
    })
  )
}

const appendTurnFailed = (
  store: SessionEventStoreApi,
  request: AppendInputRuntimeRequest | AppendHitlResponseRuntimeRequest,
  revision: SessionRevision,
  error: AgentLoopError
) =>
  store.append({
    sessionId: request.sessionId,
    expectedRevision: revision,
    events: [TurnFailed.make({ turnId: request.turnId, error: runtimeErrorToAgentError(error) })]
  })

const makeAppendInputRuntimeStream = (request: AppendInputRuntimeRequest, config: RuntimeConfig) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const store = yield* SessionEventStore
      const initialLog = yield* loadAppendLogOrEmpty(store, request.sessionId)

      const startedLog = yield* store.append({
        sessionId: request.sessionId,
        expectedRevision: request.expectedRevision ?? initialLog.revision,
        events: [
          InputAppended.make({ message: request.input }),
          TurnStarted.make({ turnId: request.turnId })
        ]
      })

      const messages = [...replayRuntimeSessionEvents(initialLog.events), request.input]

      return run(runtimeTurnConfig(config, messages)).pipe(
        Stream.tap(event =>
          Match.value(event).pipe(
            Match.tag('AgentEnd', end =>
              store
                .append({
                  sessionId: request.sessionId,
                  expectedRevision: startedLog.revision,
                  events: [TurnCompleted.make({ turnId: request.turnId, messages: end.messages })]
                })
                .pipe(Effect.asVoid)
            ),
            Match.tag('AgentAwaitingInput', awaiting =>
              store
                .append({
                  sessionId: request.sessionId,
                  expectedRevision: startedLog.revision,
                  events: [
                    TurnAwaitingInput.make({
                      turnId: request.turnId,
                      requests: awaiting.requests,
                      messages: awaiting.messages
                    })
                  ]
                })
                .pipe(Effect.asVoid)
            ),
            Match.orElse(() => Effect.void)
          )
        ),
        Stream.catchTags({
          AbortError: error =>
            Stream.fromEffect(appendTurnFailed(store, request, startedLog.revision, error)).pipe(
              Stream.flatMap(() => Stream.fail(error))
            ),
          ContextTransformError: error =>
            Stream.fromEffect(appendTurnFailed(store, request, startedLog.revision, error)).pipe(
              Stream.flatMap(() => Stream.fail(error))
            ),
          FauxExhaustedError: error =>
            Stream.fromEffect(appendTurnFailed(store, request, startedLog.revision, error)).pipe(
              Stream.flatMap(() => Stream.fail(error))
            ),
          LLMError: error =>
            Stream.fromEffect(appendTurnFailed(store, request, startedLog.revision, error)).pipe(
              Stream.flatMap(() => Stream.fail(error))
            ),
          ToolError: error =>
            Stream.fromEffect(appendTurnFailed(store, request, startedLog.revision, error)).pipe(
              Stream.flatMap(() => Stream.fail(error))
            )
        })
      )
    })
  )

const makeAppendHitlResponseRuntimeStream = (
  request: AppendHitlResponseRuntimeRequest,
  config: RuntimeConfig
) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const store = yield* SessionEventStore
      const initialLog = yield* loadAppendLogOrEmpty(store, request.sessionId)
      yield* validateHitlResponse(request, initialLog)

      const startedLog = yield* store.append({
        sessionId: request.sessionId,
        expectedRevision: request.expectedRevision ?? initialLog.revision,
        events: [
          HitlResponseAppended.make({ response: request.response }),
          TurnStarted.make({ turnId: request.turnId })
        ]
      })

      const messages = replayRuntimeSessionEvents(initialLog.events)
      const priorResponses = pausedBatchResponses(initialLog)
      const hitlResponses = [...priorResponses, request.response]

      // The pause being resumed binds its unanswered approval requests (see `prepareToolBatch`).
      const resumeConfig = {
        ...runtimeTurnConfig({ ...config, hitlResponses }, messages),
        awaitingRequests: latestAwaitingRequests(initialLog)
      }

      return run(resumeConfig).pipe(
        Stream.tap(event =>
          Match.value(event).pipe(
            Match.tag('AgentEnd', end =>
              store
                .append({
                  sessionId: request.sessionId,
                  expectedRevision: startedLog.revision,
                  events: [TurnCompleted.make({ turnId: request.turnId, messages: end.messages })]
                })
                .pipe(Effect.asVoid)
            ),
            Match.tag('AgentAwaitingInput', awaiting =>
              store
                .append({
                  sessionId: request.sessionId,
                  expectedRevision: startedLog.revision,
                  events: [
                    TurnAwaitingInput.make({
                      turnId: request.turnId,
                      requests: awaiting.requests,
                      messages: awaiting.messages
                    })
                  ]
                })
                .pipe(Effect.asVoid)
            ),
            Match.orElse(() => Effect.void)
          )
        ),
        Stream.catchTags({
          AbortError: error =>
            Stream.fromEffect(appendTurnFailed(store, request, startedLog.revision, error)).pipe(
              Stream.flatMap(() => Stream.fail(error))
            ),
          ContextTransformError: error =>
            Stream.fromEffect(appendTurnFailed(store, request, startedLog.revision, error)).pipe(
              Stream.flatMap(() => Stream.fail(error))
            ),
          FauxExhaustedError: error =>
            Stream.fromEffect(appendTurnFailed(store, request, startedLog.revision, error)).pipe(
              Stream.flatMap(() => Stream.fail(error))
            ),
          LLMError: error =>
            Stream.fromEffect(appendTurnFailed(store, request, startedLog.revision, error)).pipe(
              Stream.flatMap(() => Stream.fail(error))
            ),
          ToolError: error =>
            Stream.fromEffect(appendTurnFailed(store, request, startedLog.revision, error)).pipe(
              Stream.flatMap(() => Stream.fail(error))
            )
        })
      )
    })
  )

export function runRuntime(
  request: TranscriptRuntimeRequest,
  config: RuntimeConfig
): Stream.Stream<AgentEvent, AgentLoopError, LoopRequirements>
export function runRuntime(
  request: AppendInputRuntimeRequest,
  config: RuntimeConfig
): Stream.Stream<AgentEvent, RuntimeErrorUnion, AppendRuntimeRequirements>
export function runRuntime(
  request: AppendHitlResponseRuntimeRequest,
  config: RuntimeConfig
): Stream.Stream<AgentEvent, RuntimeErrorUnion, AppendRuntimeRequirements>
export function runRuntime(
  request: RuntimeRequest,
  config: RuntimeConfig
): Stream.Stream<AgentEvent, RuntimeErrorUnion, RuntimeRequirements>
export function runRuntime(
  request: RuntimeRequest,
  config: RuntimeConfig
): Stream.Stream<AgentEvent, RuntimeErrorUnion, RuntimeRequirements> {
  return Match.value(request).pipe(
    Match.withReturnType<Stream.Stream<AgentEvent, RuntimeErrorUnion, RuntimeRequirements>>(),
    Match.tagsExhaustive({
      Transcript: transcript => makeTranscriptRuntimeStream(transcript, config),
      AppendInput: appendInput => makeAppendInputRuntimeStream(appendInput, config),
      AppendHitlResponse: appendHitl => makeAppendHitlResponseRuntimeStream(appendHitl, config)
    })
  )
}
