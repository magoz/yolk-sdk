import { Data, Effect } from 'effect'

export type DurableAgentEventSequencerState = {
  readonly eventSequence: number
}

/** Set or removed by the sequencer on every event, whatever the event had there. */
type SequencerField = 'eventId' | 'executionId' | 'executionStep' | 'streamId'

/** Distributes over a union, so each event keeps its own fields. */
type WithoutSequencerFields<Event> = Event extends unknown ? Omit<Event, SequencerField> : never

export type DurableAgentEvent<Event extends object = object> = WithoutSequencerFields<Event> & {
  readonly eventId: string
  readonly createdAtMs?: number
  /** Set from `SequenceDurableAgentEventInput.executionId`; clients route live events by it. */
  readonly executionId?: string
  /**
   * The model step's number, set with `executionId` (removed without it): clients that missed the
   * execution's `LLMStreamStart` start its step from it.
   */
  readonly executionStep?: number
  /**
   * The `streamId`, set on every event (omitted when blank or padded, which clients reject) so
   * clients group executions per turn and a terminal event closes its turn.
   */
  readonly streamId?: string
}

export type DurableAgentEventIdInput = {
  readonly streamId: string
  readonly step: number
  readonly eventSequence: number
  /** See `SequenceDurableAgentEventInput.executionId`. */
  readonly executionId?: string | undefined
}

export type SequenceDurableAgentEventInput<Event extends object = object> = {
  readonly state: DurableAgentEventSequencerState
  /**
   * Stable id namespace for one independent durable stream.
   *
   * Include the workflow/session/run id when multiple logical runs can be
   * projected in the same client. Replay-safe clients de-dupe by `eventId`, so
   * reusing a stream id across runs can drop legitimate follow-up events.
   */
  readonly streamId: string
  /**
   * The model step's number: it must equal the one its model call streams (`LLMStreamStart.step`,
   * `runModelStep`'s `step`), because tagged events also carry it, as `executionStep`, which
   * clients that missed the execution's `LLMStreamStart` start its step from (a lower step drops
   * the execution's events as stale). With `executionId` it must be a non-negative safe integer
   * (sequencing throws a `TypeError` otherwise).
   */
  readonly step: number
  /**
   * Identifies one execution of a model step. It is appended to the id and set as the event's
   * `executionId` field, with `step` as its `executionStep` (both removed without it), which
   * `@yolk-sdk/agent` clients route by, per turn (the event's `streamId` field, set on every event)
   * and step. It and `streamId` must be non-empty without surrounding whitespace (clients reject
   * anything else); otherwise sequencing throws a `TypeError` (a defect in
   * `writeDurableAgentEvent`).
   *
   * Every execution of a step starts from the same `eventSequence`, and a step runs more than
   * once (opt-in loop retries, platform retries, queue redelivery beside a running execution,
   * Workflow 5.8 speculative execution). Make it unique per execution of the step body, not per
   * attempt: a speculative re-execution repeats `getStepMetadata()`'s `stepId` and `attempt`.
   * Generate it once at the start of the body (for example
   * `${stepId}:${attempt}:${crypto.randomUUID()}`; bodies are not replayed) and set it on
   * every event the model call produces, from `LLMStreamStart` through `AssistantMessage` and
   * `UsageUpdate`; `LLMStreamStart` must carry it. Leave it off host events (a promoted user
   * message, the terminal event written after the commit). A receipt replay writes only that
   * terminal event, never the live events again.
   */
  readonly executionId?: string | undefined
  /** The event as it is saved: its encoded form (ADR 0028). */
  readonly event: Event
  readonly createdAtMs?: number
}

export type SequencedDurableAgentEvent<Event extends object = object> = {
  readonly event: DurableAgentEvent<Event>
  readonly eventSequence: number
  readonly nextEventSequence: number
  readonly nextState: DurableAgentEventSequencerState
}

export type WriteDurableAgentEventInput<
  Event extends object = object,
  Saved extends object = object,
  EncodeError = never,
  EncodeServices = never
> = Omit<SequenceDurableAgentEventInput, 'event'> & {
  /** The event as code has it; `encode` makes what is written. */
  readonly event: Event
  readonly writer: WritableStreamDefaultWriter<Uint8Array>
  /**
   * Turns the event into the JSON object to save, before its ids are added: for `@yolk-sdk/agent`
   * events `Schema.encodeEffect(AgentEvent)`, for an event that already is its JSON object
   * `Effect.succeed`. What is saved goes through its Schema (ADR 0028), so an event is never
   * written unchecked.
   */
  readonly encode: (event: Event) => Effect.Effect<Saved, EncodeError, EncodeServices>
}

export type CommitThenWriteTerminalEventInput<
  TerminalEvent extends object,
  TerminalWriteResult,
  CommitErrorWriteResult,
  CommitError,
  TerminalWriteError,
  CommitErrorWriteError
> = {
  readonly commit: Effect.Effect<void, CommitError>
  readonly terminal: TerminalEvent
  readonly write: (event: TerminalEvent) => Effect.Effect<TerminalWriteResult, TerminalWriteError>
  readonly writeCommitError: (
    error: CommitError
  ) => Effect.Effect<CommitErrorWriteResult, CommitErrorWriteError>
}

export type CommitThenWriteTerminalEventResult<TerminalWriteResult, CommitErrorWriteResult> =
  Data.TaggedEnum<{
    Committed: {
      readonly writeResult: TerminalWriteResult
    }
    CommitFailed: {
      readonly commitError: unknown
      readonly writeResult: CommitErrorWriteResult
    }
    TerminalWriteFailed: {
      readonly error: unknown
    }
    CommitErrorWriteFailed: {
      readonly commitError: unknown
      readonly error: unknown
    }
  }>

interface CommitThenWriteTerminalEventResultDefinition extends Data.TaggedEnum.WithGenerics<2> {
  readonly taggedEnum: CommitThenWriteTerminalEventResult<this['A'], this['B']>
}

export const CommitThenWriteTerminalEventResult =
  Data.taggedEnum<CommitThenWriteTerminalEventResultDefinition>()

const textEncoder = new TextEncoder()

export const makeDurableAgentEventSequencerState = (
  eventSequence = 0
): DurableAgentEventSequencerState => ({ eventSequence })

export const durableAgentEventId = (input: DurableAgentEventIdInput) =>
  input.executionId === undefined
    ? `${input.streamId}:${input.step}:${input.eventSequence}`
    : `${input.streamId}:${input.step}:${input.eventSequence}:${input.executionId}`

const isNonBlankTrimmed = (value: string) => value.length > 0 && value.trim() === value

// The body works on any object; the first signature says what it returns for the caller's event.
export function sequenceDurableAgentEvent<Event extends object>(
  input: SequenceDurableAgentEventInput<Event>
): SequencedDurableAgentEvent<Event>
export function sequenceDurableAgentEvent(
  input: SequenceDurableAgentEventInput
): SequencedDurableAgentEvent {
  const eventSequence = input.state.eventSequence
  const nextEventSequence = eventSequence + 1

  type SequencedDurableAgentEventFields = {
    eventId: string
    createdAtMs?: number
    executionId?: string
    executionStep?: number
    streamId?: string
  }

  // A host bug: clients reject a blank or padded id, so fail loudly (a defect in an Effect).
  if (input.executionId !== undefined && !isNonBlankTrimmed(input.executionId)) {
    throw new TypeError('executionId must be non-empty, without surrounding whitespace')
  }

  if (input.executionId !== undefined && !isNonBlankTrimmed(input.streamId)) {
    throw new TypeError('streamId must be non-empty, without surrounding whitespace')
  }

  if (input.executionId !== undefined && !(Number.isSafeInteger(input.step) && input.step >= 0)) {
    throw new TypeError('step must be a non-negative safe integer for a tagged event')
  }

  const event: SequencedDurableAgentEventFields = {
    ...input.event,
    eventId: durableAgentEventId({
      streamId: input.streamId,
      step: input.step,
      eventSequence,
      executionId: input.executionId
    })
  }

  if (input.createdAtMs !== undefined) {
    event.createdAtMs = input.createdAtMs
  }

  // The fields always agree with the id: set from the input, or removed when it has none. Every
  // event carries its `streamId` (when clients can decode it), so a terminal event closes its turn.
  if (input.executionId === undefined) {
    delete event.executionId
    delete event.executionStep
  } else {
    event.executionId = input.executionId
    event.executionStep = input.step
  }

  if (isNonBlankTrimmed(input.streamId)) {
    event.streamId = input.streamId
  } else {
    delete event.streamId
  }

  return {
    event,
    eventSequence,
    nextEventSequence,
    nextState: makeDurableAgentEventSequencerState(nextEventSequence)
  }
}

const encodeDurableAgentEventNdjson = <Event extends object>(event: DurableAgentEvent<Event>) =>
  textEncoder.encode(`${JSON.stringify(event)}\n`)

/**
 * The stream writer rejected a durable event write. `message` repeats the writer's own error
 * message (`String(cause)` for a non-`Error` rejection); `cause` is the original rejection.
 */
export class DurableAgentEventWriteError extends Data.TaggedError('DurableAgentEventWriteError')<{
  readonly message: string
  readonly cause: unknown
}> {}

/** Encodes and sequences an event and writes it as one NDJSON line; returns what it wrote. */
export const writeDurableAgentEvent = <
  Event extends object,
  Saved extends object,
  EncodeError,
  EncodeServices
>(
  input: WriteDurableAgentEventInput<Event, Saved, EncodeError, EncodeServices>
): Effect.Effect<
  SequencedDurableAgentEvent<Saved>,
  DurableAgentEventWriteError | EncodeError,
  EncodeServices
> =>
  Effect.gen(function* () {
    const sequenced = sequenceDurableAgentEvent({
      ...input,
      event: yield* input.encode(input.event)
    })

    yield* Effect.tryPromise({
      try: () => input.writer.write(encodeDurableAgentEventNdjson(sequenced.event)),
      catch: cause =>
        new DurableAgentEventWriteError({
          message: cause instanceof Error ? cause.message : String(cause),
          cause
        })
    })

    return sequenced
  })

export const commitThenWriteTerminalEvent = <
  TerminalEvent extends object,
  TerminalWriteResult,
  CommitErrorWriteResult,
  CommitError,
  TerminalWriteError,
  CommitErrorWriteError
>(
  input: CommitThenWriteTerminalEventInput<
    TerminalEvent,
    TerminalWriteResult,
    CommitErrorWriteResult,
    CommitError,
    TerminalWriteError,
    CommitErrorWriteError
  >
): Effect.Effect<
  CommitThenWriteTerminalEventResult<TerminalWriteResult, CommitErrorWriteResult>,
  never
> =>
  input.commit.pipe(
    Effect.matchEffect({
      onFailure: commitError =>
        input.writeCommitError(commitError).pipe(
          Effect.match({
            onFailure: error =>
              CommitThenWriteTerminalEventResult.CommitErrorWriteFailed<
                TerminalWriteResult,
                CommitErrorWriteResult
              >({
                commitError,
                error
              }),
            onSuccess: writeResult =>
              CommitThenWriteTerminalEventResult.CommitFailed<
                TerminalWriteResult,
                CommitErrorWriteResult
              >({
                commitError,
                writeResult
              })
          })
        ),
      onSuccess: () =>
        input.write(input.terminal).pipe(
          Effect.match({
            onFailure: error =>
              CommitThenWriteTerminalEventResult.TerminalWriteFailed<
                TerminalWriteResult,
                CommitErrorWriteResult
              >({ error }),
            onSuccess: writeResult =>
              CommitThenWriteTerminalEventResult.Committed<
                TerminalWriteResult,
                CommitErrorWriteResult
              >({ writeResult })
          })
        )
    })
  )
