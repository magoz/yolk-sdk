import { describe, expect, expectTypeOf, it } from 'vitest'
import { Cause, Effect, Exit } from 'effect'
import {
  commitThenWriteTerminalEvent,
  durableAgentEventId,
  makeDurableAgentEventSequencerState,
  sequenceDurableAgentEvent,
  writeDurableAgentEvent
} from '../src/workflow.ts'
import {
  CommitThenWriteTerminalEventResult,
  DurableAgentEventWriteError,
  type DurableAgentEvent
} from '../src/workflow-events.ts'

describe('durable workflow agent events', () => {
  it('builds stable event ids from stream, step, and sequence', () => {
    expect(durableAgentEventId({ streamId: 'workflow:run-1', step: 2, eventSequence: 3 })).toBe(
      'workflow:run-1:2:3'
    )
  })

  it('appends an execution id so two executions of one step never share an id', () => {
    const sequenced = (executionId: string | undefined) =>
      sequenceDurableAgentEvent({
        state: makeDurableAgentEventSequencerState(3),
        streamId: 'workflow:run-1',
        step: 2,
        executionId,
        event: { _tag: 'LLMTextDelta', text: 'hej' }
      })

    expect(sequenced('step-1:1').event).toEqual({
      _tag: 'LLMTextDelta',
      text: 'hej',
      eventId: 'workflow:run-1:2:3:step-1:1',
      executionId: 'step-1:1',
      executionStep: 2,
      streamId: 'workflow:run-1'
    })
    expect(sequenced('step-1:2').event.eventId).toBe('workflow:run-1:2:3:step-1:2')
    expect(sequenced(undefined).event.eventId).toBe('workflow:run-1:2:3')
    expect(Object.hasOwn(sequenced(undefined).event, 'executionId')).toBe(false)
    expect(Object.hasOwn(sequenced(undefined).event, 'executionStep')).toBe(false)
    expect(sequenced('step-1:1').nextEventSequence).toBe(4)
  })

  it('keeps the execution fields in step with the id and rejects a blank execution or stream id', () => {
    const stale = {
      _tag: 'LLMTextDelta',
      text: 'hej',
      executionId: 'old',
      executionStep: 9,
      streamId: 'other'
    }

    const plain = sequenceDurableAgentEvent({
      state: makeDurableAgentEventSequencerState(0),
      streamId: 'workflow:run-1',
      step: 1,
      event: stale
    })

    expect(plain.event).toEqual({
      _tag: 'LLMTextDelta',
      text: 'hej',
      eventId: 'workflow:run-1:1:0',
      streamId: 'workflow:run-1'
    })

    const tagged = sequenceDurableAgentEvent({
      state: makeDurableAgentEventSequencerState(0),
      streamId: 'workflow:run-1',
      step: 1,
      executionId: 'step-1:2',
      event: stale
    })

    expect(tagged.event.executionId).toBe('step-1:2')
    expect(tagged.event.executionStep).toBe(1)
    expect(tagged.event.streamId).toBe('workflow:run-1')

    // A tagged event names its step, so the step must be one a client can start.
    for (const step of [-1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() =>
        sequenceDurableAgentEvent({
          state: makeDurableAgentEventSequencerState(0),
          streamId: 'workflow:run-1',
          step,
          executionId: 'step-1:1',
          event: { _tag: 'LLMTextDelta', text: 'hej' }
        })
      ).toThrow(TypeError)
    }

    // Untagged events keep any step the host numbers them by.
    expect(
      sequenceDurableAgentEvent({
        state: makeDurableAgentEventSequencerState(0),
        streamId: 'workflow:run-1',
        step: -1,
        event: { _tag: 'LLMTextDelta', text: 'hej' }
      }).event.eventId
    ).toBe('workflow:run-1:-1:0')

    expect(() =>
      sequenceDurableAgentEvent({
        state: makeDurableAgentEventSequencerState(0),
        streamId: ' workflow:run-1',
        step: 1,
        executionId: 'step-1:1',
        event: { _tag: 'LLMTextDelta', text: 'hej' }
      })
    ).toThrow(TypeError)

    // Without an execution a padded stream id only leaves the field off; the id is unchanged.
    expect(
      sequenceDurableAgentEvent({
        state: makeDurableAgentEventSequencerState(0),
        streamId: ' workflow:run-1',
        step: 1,
        event: { _tag: 'LLMTextDelta', text: 'hej' }
      }).event
    ).toEqual({ _tag: 'LLMTextDelta', text: 'hej', eventId: ' workflow:run-1:1:0' })

    for (const executionId of ['', ' ', ' step-1:1']) {
      expect(() =>
        sequenceDurableAgentEvent({
          state: makeDurableAgentEventSequencerState(0),
          streamId: 'workflow:run-1',
          step: 1,
          executionId,
          event: { _tag: 'LLMTextDelta', text: 'hej' }
        })
      ).toThrow(TypeError)
    }
  })

  it('sequences normal events monotonically', () => {
    const first = sequenceDurableAgentEvent({
      state: makeDurableAgentEventSequencerState(4),
      streamId: 'workflow:run-1',
      step: 2,
      event: { _tag: 'LLMTextDelta', text: 'hej' },
      createdAtMs: 123
    })

    const second = sequenceDurableAgentEvent({
      state: first.nextState,
      streamId: 'workflow:run-1',
      step: 2,
      event: { _tag: 'LLMTextDelta', text: ' då' }
    })

    expect(first.event).toEqual({
      _tag: 'LLMTextDelta',
      text: 'hej',
      eventId: 'workflow:run-1:2:4',
      streamId: 'workflow:run-1',
      createdAtMs: 123
    })
    expect(first.nextEventSequence).toBe(5)
    expect(second.event).toEqual({
      _tag: 'LLMTextDelta',
      text: ' då',
      eventId: 'workflow:run-1:2:5',
      streamId: 'workflow:run-1'
    })
    expect(Object.hasOwn(second.event, 'createdAtMs')).toBe(false)
    expect(second.nextEventSequence).toBe(6)
  })

  it('omits createdAtMs unless supplied, keeps event createdAtMs when override is absent, and overwrites eventId in place', () => {
    const omitted = sequenceDurableAgentEvent({
      state: makeDurableAgentEventSequencerState(4),
      streamId: 'workflow:run-1',
      step: 2,
      event: { text: 'hej' }
    })

    expect(Object.keys(omitted.event)).toEqual(['text', 'eventId', 'streamId'])
    expect(Object.hasOwn(omitted.event, 'createdAtMs')).toBe(false)
    expect(JSON.stringify(omitted.event)).toBe(
      '{"text":"hej","eventId":"workflow:run-1:2:4","streamId":"workflow:run-1"}'
    )

    const present = sequenceDurableAgentEvent({
      state: makeDurableAgentEventSequencerState(4),
      streamId: 'workflow:run-1',
      step: 2,
      event: { text: 'hej' },
      createdAtMs: 123
    })

    expect(Object.keys(present.event)).toEqual(['text', 'eventId', 'createdAtMs', 'streamId'])
    expect(JSON.stringify(present.event)).toBe(
      '{"text":"hej","eventId":"workflow:run-1:2:4","createdAtMs":123,"streamId":"workflow:run-1"}'
    )

    const kept = sequenceDurableAgentEvent({
      state: makeDurableAgentEventSequencerState(4),
      streamId: 'workflow:run-1',
      step: 2,
      event: { text: 'hej', createdAtMs: 5 }
    })

    expect(kept.event.createdAtMs).toBe(5)
    expect(Object.keys(kept.event)).toEqual(['text', 'createdAtMs', 'eventId', 'streamId'])

    const overwritten = sequenceDurableAgentEvent({
      state: makeDurableAgentEventSequencerState(4),
      streamId: 'workflow:run-1',
      step: 2,
      event: { eventId: 'stale', text: 'hej' }
    })

    expect(overwritten.event.eventId).toBe('workflow:run-1:2:4')
    expect(Object.keys(overwritten.event)).toEqual(['eventId', 'text', 'streamId'])
  })

  it('sequences error events through the same path', () => {
    const result = sequenceDurableAgentEvent({
      state: makeDurableAgentEventSequencerState(),
      streamId: 'workflow:run-1',
      step: 1,
      event: { _tag: 'AgentError', code: 'unknown', message: 'Nope', retryable: false }
    })

    expect(result.event).toEqual({
      _tag: 'AgentError',
      code: 'unknown',
      message: 'Nope',
      retryable: false,
      eventId: 'workflow:run-1:1:0',
      streamId: 'workflow:run-1'
    })
    expect(result.nextState).toEqual({ eventSequence: 1 })
  })

  it('fails with DurableAgentEventWriteError keeping the writer rejection as cause', async () => {
    const writeWith = (rejection: unknown) =>
      Effect.runPromise(
        writeDurableAgentEvent({
          encode: Effect.succeed,
          writer: new WritableStream<Uint8Array>({
            write: () => Promise.reject(rejection)
          }).getWriter(),
          state: makeDurableAgentEventSequencerState(),
          streamId: 'workflow:run-1',
          step: 1,
          event: { _tag: 'LLMTextDelta', text: 'hej' }
        }).pipe(Effect.flip)
      )

    const failure = new Error('stream closed')
    const fromError = await writeWith(failure)
    const fromString = await writeWith('disk full')

    expect(fromError).toBeInstanceOf(DurableAgentEventWriteError)
    expect(fromError.message).toBe('stream closed')
    expect(fromError.cause).toBe(failure)
    expect(fromString.message).toBe('disk full')
    expect(fromString.cause).toBe('disk full')
  })

  it('writes sequenced NDJSON', async () => {
    const chunks: Array<Uint8Array> = []

    const writable = new WritableStream<Uint8Array>({
      write: chunk => {
        chunks.push(chunk)
      }
    })

    const writer = writable.getWriter()

    const result = await Effect.runPromise(
      writeDurableAgentEvent({
        encode: Effect.succeed,
        writer,
        state: makeDurableAgentEventSequencerState(),
        streamId: 'workflow:run-1',
        step: 1,
        event: { _tag: 'LLMTextDelta', text: 'hej' }
      })
    )

    writer.releaseLock()

    const firstChunk = chunks[0]

    if (firstChunk === undefined) throw new Error('Missing NDJSON chunk')

    expect(result.event).toEqual({
      _tag: 'LLMTextDelta',
      text: 'hej',
      eventId: 'workflow:run-1:1:0',
      streamId: 'workflow:run-1'
    })
    expect(result.nextEventSequence).toBe(1)
    expect(chunks).toHaveLength(1)
    expect(new TextDecoder().decode(firstChunk)).toBe(
      '{"_tag":"LLMTextDelta","text":"hej","eventId":"workflow:run-1:1:0","streamId":"workflow:run-1"}\n'
    )
  })

  it('types the fields the sequencer owns by what it does with them, not by the event', () => {
    type Saved =
      | {
          readonly _tag: 'A'
          readonly text: string
          readonly eventId: 'old'
          readonly executionId: string
          readonly executionStep: number
          readonly streamId: string
          readonly createdAtMs: number
        }
      | { readonly _tag: 'B'; readonly usage: number }

    const saved: Saved = {
      _tag: 'A',
      text: 'hej',
      eventId: 'old',
      executionId: 'old',
      executionStep: 1,
      streamId: 'old',
      createdAtMs: 1
    }

    const { event } = sequenceDurableAgentEvent<Saved>({
      state: makeDurableAgentEventSequencerState(),
      streamId: ' blank ',
      step: 1,
      event: saved
    })

    expect(event).toEqual({ _tag: 'A', text: 'hej', eventId: ' blank :1:0', createdAtMs: 1 })

    expectTypeOf(event).toEqualTypeOf<DurableAgentEvent<Saved>>()

    // Read from the member that has the fields: over the union, the other one hides a wrong type.
    type A = Extract<typeof event, { readonly _tag: 'A' }>

    expectTypeOf<A['eventId']>().toEqualTypeOf<string>()
    expectTypeOf<A['executionId']>().toEqualTypeOf<string | undefined>()
    expectTypeOf<A['executionStep']>().toEqualTypeOf<number | undefined>()
    expectTypeOf<A['streamId']>().toEqualTypeOf<string | undefined>()
    // Each member keeps its own fields: a union is not reduced to what its members share.
    expectTypeOf<A['text']>().toEqualTypeOf<string>()
    expectTypeOf<Extract<typeof event, { readonly _tag: 'B' }>['usage']>().toEqualTypeOf<number>()
    // Kept from the event unless the input sets it.
    expectTypeOf<A['createdAtMs']>().toEqualTypeOf<number>()
  })

  it('writes the encoded event, never the event as it is in code', async () => {
    const chunks: Array<Uint8Array> = []

    const writer = new WritableStream<Uint8Array>({
      write: chunk => {
        chunks.push(chunk)
      }
    }).getWriter()

    const write = (encode: (event: { readonly step: number }) => Effect.Effect<object, string>) =>
      writeDurableAgentEvent({
        writer,
        encode,
        state: makeDurableAgentEventSequencerState(),
        streamId: 'workflow:run-1',
        step: 1,
        event: { step: 1 }
      })

    const result = await Effect.runPromise(write(event => Effect.succeed({ encoded: event.step })))
    const failure = await Effect.runPromise(write(() => Effect.fail('invalid')).pipe(Effect.flip))

    writer.releaseLock()

    expect(result.event).toEqual({
      encoded: 1,
      eventId: 'workflow:run-1:1:0',
      streamId: 'workflow:run-1'
    })
    expect(failure).toBe('invalid')
    expect(chunks.map(chunk => new TextDecoder().decode(chunk))).toEqual([
      '{"encoded":1,"eventId":"workflow:run-1:1:0","streamId":"workflow:run-1"}\n'
    ])
  })

  // `@yolk-sdk/agent` clients decode this exact line (its transport test reads it back): the
  // writer keeps an event's optional fields, such as the stream end usage mark.
  it('writes the stream end usage mark into the NDJSON line', async () => {
    const chunks: Array<Uint8Array> = []

    const writer = new WritableStream<Uint8Array>({
      write: chunk => {
        chunks.push(chunk)
      }
    }).getWriter()

    await Effect.runPromise(
      writeDurableAgentEvent({
        encode: Effect.succeed,
        writer,
        state: makeDurableAgentEventSequencerState(4),
        streamId: 'workflow:run-1',
        step: 1,
        event: { _tag: 'LLMStreamEnd', step: 1, usageUnavailable: true }
      })
    )

    writer.releaseLock()

    expect(chunks.map(chunk => new TextDecoder().decode(chunk))).toEqual([
      '{"_tag":"LLMStreamEnd","step":1,"usageUnavailable":true,"eventId":"workflow:run-1:1:4","streamId":"workflow:run-1"}\n'
    ])
  })

  it('commits before writing terminal events', async () => {
    const operations: Array<string> = []
    const terminal = { text: 'last' }
    let written: typeof terminal | undefined

    const result = await Effect.runPromise(
      commitThenWriteTerminalEvent({
        terminal,
        commit: Effect.sync(() => {
          operations.push('commit')
        }),
        write: event =>
          Effect.sync(() => {
            written = event
            operations.push(`write:${event.text}`)

            return { nextEventSequence: 2 }
          }),
        writeCommitError: () =>
          Effect.sync(() => {
            operations.push('write-error')

            return { nextEventSequence: 2 }
          })
      })
    )

    expect(operations).toEqual(['commit', 'write:last'])
    expect(written).toBe(terminal)
    expect(result._tag).toBe('Committed')
    expect(result).toMatchObject({ writeResult: { nextEventSequence: 2 } })
  })

  it('writes terminal error when commit fails', async () => {
    const operations: Array<string> = []
    const commitError = new Error('commit failed')
    const terminal = { text: 'end' }

    const result = await Effect.runPromise(
      commitThenWriteTerminalEvent({
        terminal,
        commit: Effect.gen(function* () {
          yield* Effect.sync(() => {
            operations.push('commit')
          })

          return yield* Effect.fail(commitError)
        }),
        write: event =>
          Effect.sync(() => {
            operations.push(`write:${event.text}`)

            return event
          }),
        writeCommitError: error =>
          Effect.sync(() => {
            operations.push(error === commitError ? 'write-error:commit' : 'write-error:unknown')

            return { written: true }
          })
      })
    )

    expect(operations).toEqual(['commit', 'write-error:commit'])
    expect(result).toMatchObject(
      CommitThenWriteTerminalEventResult.CommitFailed({
        commitError,
        writeResult: { written: true }
      })
    )
  })

  it('reports terminal write failures', async () => {
    const operations: Array<string> = []
    const writeError = new Error('write failed')
    const terminal = { text: 'end' }

    const result = await Effect.runPromise(
      commitThenWriteTerminalEvent({
        terminal,
        commit: Effect.sync(() => {
          operations.push('commit')
        }),
        write: () =>
          Effect.gen(function* () {
            yield* Effect.sync(() => {
              operations.push('write')
            })

            return yield* Effect.fail(writeError)
          }),
        writeCommitError: () =>
          Effect.sync(() => {
            operations.push('write-error')

            return { written: true }
          })
      })
    )

    expect(operations).toEqual(['commit', 'write'])
    expect(result).toEqual(
      CommitThenWriteTerminalEventResult.TerminalWriteFailed({ error: writeError })
    )
  })

  it('reports commit error terminal write failures', async () => {
    const operations: Array<string> = []
    const commitError = new Error('commit failed')
    const writeError = new Error('write commit error failed')
    const terminal = { text: 'end' }

    const result = await Effect.runPromise(
      commitThenWriteTerminalEvent({
        terminal,
        commit: Effect.gen(function* () {
          yield* Effect.sync(() => {
            operations.push('commit')
          })

          return yield* Effect.fail(commitError)
        }),
        write: event =>
          Effect.sync(() => {
            operations.push(`write:${event.text}`)

            return event
          }),
        writeCommitError: error =>
          Effect.gen(function* () {
            yield* Effect.sync(() => {
              operations.push(error === commitError ? 'write-error:commit' : 'write-error:unknown')
            })

            return yield* Effect.fail(writeError)
          })
      })
    )

    expect(operations).toEqual(['commit', 'write-error:commit'])
    expect(result).toEqual(
      CommitThenWriteTerminalEventResult.CommitErrorWriteFailed({
        commitError,
        error: writeError
      })
    )
  })

  it('passes typed non-Error commit failures by identity to writeCommitError', async () => {
    const operations: Array<string> = []
    const commitError = { reason: 'commit-denied' }
    let captured: typeof commitError | undefined
    const terminal = { text: 'commit-denied-terminal' }

    const result = await Effect.runPromise(
      commitThenWriteTerminalEvent({
        terminal,
        commit: Effect.gen(function* () {
          yield* Effect.sync(() => {
            operations.push('commit')
          })

          return yield* Effect.fail(commitError)
        }),
        write: event =>
          Effect.sync(() => {
            operations.push(`write:${event.text}`)

            return event
          }),
        writeCommitError: error =>
          Effect.sync(() => {
            captured = error
            operations.push(
              error === commitError && error.reason === 'commit-denied'
                ? 'write-error:commit'
                : 'write-error:unknown'
            )

            return { written: true }
          })
      })
    )

    expect(operations).toEqual(['commit', 'write-error:commit'])
    expect(terminal.text).toBe('commit-denied-terminal')
    expect(captured).toBe(commitError)
    expect(result).toEqual(
      CommitThenWriteTerminalEventResult.CommitFailed({
        commitError,
        writeResult: { written: true }
      })
    )
  })

  it('does not route commit defects through writeCommitError', async () => {
    const operations: Array<string> = []
    const defect = { phase: 'commit' }
    const terminal = { text: 'defect-terminal' }

    const exit = await Effect.runPromiseExit(
      commitThenWriteTerminalEvent({
        terminal,
        commit: Effect.gen(function* () {
          yield* Effect.sync(() => {
            operations.push('commit')
          })

          return yield* Effect.die(defect)
        }),
        write: event =>
          Effect.sync(() => {
            operations.push(`write:${event.text}`)

            return event
          }),
        writeCommitError: () =>
          Effect.sync(() => {
            operations.push('write-error')

            return { written: true }
          })
      })
    )

    expect(operations).toEqual(['commit'])
    expect(terminal.text).toBe('defect-terminal')
    expect(Exit.isFailure(exit)).toBe(true)

    if (!Exit.isFailure(exit)) {
      throw new Error('expected commit defect to bypass writeCommitError')
    }

    expect(Cause.hasDies(exit.cause)).toBe(true)
    expect(Cause.hasFails(exit.cause)).toBe(false)
    expect(Cause.squash(exit.cause)).toBe(defect)
  })
})
