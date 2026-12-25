import { Cause, Data, Effect, Exit, Match, Ref, Result, Stream } from 'effect'
import {
  AssistantAgentMessage,
  addAgentUsage,
  zeroAgentUsage,
  type AgentEvent,
  type AgentMessage,
  type AgentUsage,
  type AssistantPart,
  type ToolCall
} from '@yolk-sdk/agent/protocol'
import { applyAssistantLlmEvent } from './accumulator.ts'
import {
  LLMProviderToolResult,
  LLMReasoningDelta,
  LLMReasoningReplay,
  LLMTextDelta,
  LLMToolCall,
  type LLMEvent
} from './llm-event.ts'

export type ModelStepResult = {
  readonly assistantMessage: AgentMessage | undefined
  readonly toolCalls: ReadonlyArray<ToolCall>
  readonly usage: AgentUsage
  readonly stopReason: 'stop' | 'tool_use'
  /**
   * The model stream completed without (all of) the usage report it asked for (its
   * `LLMStreamEnd.usageUnavailable`): `usage` under-counts the step. A tool that runs model steps
   * reports it as `ToolResult.usageIncomplete`. Absent when the report arrived.
   */
  readonly usageUnavailable?: true
}

export type ModelStepCollection = ModelStepResult & {
  readonly outputStarted: boolean
  readonly partialAssistantMessage: AgentMessage | undefined
}

export type CollectModelStepAttemptResult<E, E2 = never> = Data.TaggedEnum<{
  Collected: {
    readonly collection: ModelStepCollection
  }
  StreamFailed: {
    readonly error: E
    readonly collection: ModelStepCollection
  }
  SinkFailed: {
    readonly error: E2
    readonly collection: ModelStepCollection
  }
}>

interface CollectModelStepAttemptResultDef extends Data.TaggedEnum.WithGenerics<2> {
  readonly taggedEnum: CollectModelStepAttemptResult<this['A'], this['B']>
}

const CollectModelStepAttemptResult = Data.taggedEnum<CollectModelStepAttemptResultDef>()

class CollectModelStepSinkError<E2> extends Data.TaggedError('CollectModelStepSinkError')<{
  readonly error: E2
}> {}

const isPureTypedFailure = <E>(cause: Cause.Cause<E>): boolean =>
  Cause.hasFails(cause) && !Cause.hasDies(cause) && !Cause.hasInterrupts(cause)

// Effect beta.80 Cause.map constructs `new Fail(mapped)` and drops Fail.annotations.
const mapFailReason = <E, E2>(reason: Cause.Fail<E>, error: E2): Cause.Fail<E2> =>
  Cause.makeFailReason(error).annotate(Cause.reasonAnnotations(reason))

const markSinkCause = <E2>(cause: Cause.Cause<E2>): Cause.Cause<CollectModelStepSinkError<E2>> =>
  Cause.fromReasons(
    cause.reasons.map(reason =>
      Cause.isFailReason(reason)
        ? mapFailReason(reason, new CollectModelStepSinkError({ error: reason.error }))
        : reason
    )
  )

const restoreAttemptCause = <E, E2>(
  cause: Cause.Cause<E | CollectModelStepSinkError<E2>>
): Cause.Cause<E | E2> =>
  Cause.fromReasons(
    cause.reasons.map((reason): Cause.Reason<E | E2> => {
      if (!Cause.isFailReason(reason)) {
        return reason
      }

      if (reason.error instanceof CollectModelStepSinkError) {
        return mapFailReason(reason, reason.error.error)
      }

      return mapFailReason(reason, reason.error)
    })
  )

const withSinkProvenance = <A, E2, R2>(
  effect: Effect.Effect<A, E2, R2>
): Effect.Effect<A, CollectModelStepSinkError<E2>, R2> =>
  effect.pipe(
    Effect.exit,
    Effect.flatMap(exit =>
      Exit.isSuccess(exit)
        ? Effect.succeed(exit.value)
        : Effect.failCause(markSinkCause(exit.cause))
    )
  )

const emptyCollection = (initialUsage?: AgentUsage): ModelStepCollection => ({
  assistantMessage: undefined,
  toolCalls: [],
  usage: initialUsage ?? zeroAgentUsage,
  stopReason: 'stop',
  outputStarted: false,
  partialAssistantMessage: undefined
})

const toModelStepResult = (collection: ModelStepCollection): ModelStepResult => {
  const result: ModelStepResult = {
    assistantMessage: collection.assistantMessage,
    toolCalls: collection.toolCalls,
    usage: collection.usage,
    stopReason: collection.stopReason
  }

  return collection.usageUnavailable === true ? { ...result, usageUnavailable: true } : result
}

// `LLMReasoningReplay` alone published nothing visible: a step that fails after only that is
// redone from scratch rather than continued from a partial holding bare signed thinking. A call's
// streamed input (`ToolInputStart`, `ToolInputDelta`) is display only: the partial never holds it
// (the accumulator keeps the call once it ends), so a step cut mid input is redone too, never
// continued from an empty partial.
const eventStartsOutput = (event: AgentEvent) =>
  Match.value(event).pipe(
    Match.tag(
      'LLMTextDelta',
      'LLMReasoningDelta',
      'AssistantMessage',
      'ToolInputEnd',
      'ProviderToolResult',
      () => true
    ),
    Match.orElse(() => false)
  )

const llmEventFromAgentEvent = (event: AgentEvent): LLMEvent | undefined =>
  Match.value(event).pipe(
    Match.tag('LLMTextDelta', current => LLMTextDelta.make({ text: current.text })),
    Match.tag('LLMReasoningDelta', current => LLMReasoningDelta.make({ text: current.text })),
    Match.tag('LLMReasoningReplay', current => LLMReasoningReplay.make({ replay: current.replay })),
    Match.tag('ToolInputEnd', current => LLMToolCall.make({ call: current.call })),
    Match.tag('ProviderToolResult', current =>
      LLMProviderToolResult.make({ call: current.call, result: current.result })
    ),
    Match.orElse(() => undefined)
  )

const assistantParts = (message: AgentMessage | undefined): ReadonlyArray<AssistantPart> =>
  message?._tag === 'Assistant' ? message.parts : []

const withAssistantParts = (parts: ReadonlyArray<AssistantPart>): AgentMessage | undefined =>
  parts.length === 0 ? undefined : AssistantAgentMessage.make({ parts })

const applyPartialAssistant = (
  message: AgentMessage | undefined,
  event: AgentEvent
): AgentMessage | undefined => {
  const llmEvent = llmEventFromAgentEvent(event)

  if (llmEvent === undefined) return message

  return withAssistantParts(applyAssistantLlmEvent(assistantParts(message), llmEvent))
}

const applyModelStepEvent = (acc: ModelStepCollection, event: AgentEvent): ModelStepCollection => {
  const outputStarted = acc.outputStarted || eventStartsOutput(event)

  const partialAssistantMessage = Match.value(event).pipe(
    Match.tag('AssistantMessage', current => current.message),
    Match.orElse(current => applyPartialAssistant(acc.partialAssistantMessage, current))
  )

  return Match.value(event).pipe(
    Match.tag('AssistantMessage', current => ({
      ...acc,
      assistantMessage: current.message,
      partialAssistantMessage,
      outputStarted
    })),
    Match.tag('ToolInputEnd', current => ({
      ...acc,
      toolCalls: [...acc.toolCalls, current.call],
      partialAssistantMessage,
      outputStarted
    })),
    Match.tag('StepEnd', current => ({
      ...acc,
      stopReason: current.reason,
      partialAssistantMessage,
      outputStarted
    })),
    Match.tag('UsageUpdate', current => ({
      ...acc,
      usage: addAgentUsage(acc.usage, current.usage),
      partialAssistantMessage,
      outputStarted
    })),
    Match.tag('LLMStreamEnd', (current): ModelStepCollection => {
      const next: ModelStepCollection = { ...acc, partialAssistantMessage, outputStarted }

      return current.usageUnavailable === true ? { ...next, usageUnavailable: true } : next
    }),
    Match.orElse(() => ({
      ...acc,
      partialAssistantMessage,
      outputStarted
    }))
  )
}

export const collectModelStepAttempt = <E, R, E2 = never, R2 = never>(
  stream: Stream.Stream<AgentEvent, E, R>,
  options?: {
    readonly onEvent?: ((event: AgentEvent) => Effect.Effect<void, E2, R2>) | undefined
    readonly initialUsage?: AgentUsage | undefined
  }
): Effect.Effect<CollectModelStepAttemptResult<E, E2>, E | E2, R | R2> =>
  Effect.gen(function* () {
    const collection = yield* Ref.make(emptyCollection(options?.initialUsage))
    const onEvent = options?.onEvent

    const exit = yield* stream.pipe(
      Stream.runForEach(event =>
        Ref.update(collection, current => applyModelStepEvent(current, event)).pipe(
          Effect.flatMap(() =>
            onEvent === undefined ? Effect.void : withSinkProvenance(onEvent(event))
          )
        )
      ),
      Effect.exit
    )

    const state = yield* Ref.get(collection)

    if (Exit.isSuccess(exit)) {
      return CollectModelStepAttemptResult.Collected({ collection: state })
    }

    if (!isPureTypedFailure(exit.cause)) {
      return yield* Effect.failCause(restoreAttemptCause(exit.cause))
    }

    const found = Cause.findError(exit.cause)

    if (Result.isFailure(found)) {
      return yield* Effect.failCause(restoreAttemptCause(exit.cause))
    }

    if (found.success instanceof CollectModelStepSinkError) {
      return CollectModelStepAttemptResult.SinkFailed({
        error: found.success.error,
        collection: state
      })
    }

    return CollectModelStepAttemptResult.StreamFailed({
      error: found.success,
      collection: state
    })
  })

export const collectModelStep = <E, R, E2 = never, R2 = never>(
  stream: Stream.Stream<AgentEvent, E, R>,
  options?: {
    readonly onEvent?: (event: AgentEvent) => Effect.Effect<void, E2, R2>
    readonly initialUsage?: AgentUsage
  }
): Effect.Effect<ModelStepResult, E | E2, R | R2> =>
  collectModelStepAttempt(stream, options).pipe(
    Effect.flatMap((outcome): Effect.Effect<ModelStepResult, E | E2> =>
      Match.value(outcome).pipe(
        Match.tag('Collected', current => Effect.succeed(toModelStepResult(current.collection))),
        Match.tag('StreamFailed', 'SinkFailed', current => Effect.fail(current.error)),
        Match.exhaustive
      )
    )
  )
