import { Effect, Option, Result, Schema, Stream } from 'effect'
import { describe, expect, it } from '@effect/vitest'
import { ToolCall } from '@yolk-sdk/agent/protocol'
import {
  makeTool,
  provideToolStreamedArgument,
  resolveTools,
  streamedToolArgumentPlaceholder,
  ToolStreamedArgumentError,
  toolStreamedArgument
} from '@yolk-sdk/agent/tools'

const call = (id: string, content: string) =>
  ToolCall.make({ id, name: 'save', params: { content } })

const bytes = (...values: ReadonlyArray<number>) => new Uint8Array(values)

const source = (input: {
  readonly callId?: string
  readonly size: number
  readonly chunks: ReadonlyArray<Uint8Array>
  readonly fail?: true
}) => ({
  callId: input.callId ?? 'call_1',
  field: 'content',
  size: input.size,
  stream:
    input.fail === true
      ? Stream.concat(
          Stream.fromIterable(input.chunks),
          Stream.fail(new ToolStreamedArgumentError({ message: 'The script stopped.' }))
        )
      : Stream.fromIterable(input.chunks)
})

const readBody = (id: string, size: number) =>
  toolStreamedArgument({
    call: call(id, streamedToolArgumentPlaceholder(size)),
    field: 'content',
    value: streamedToolArgumentPlaceholder(size)
  }).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.die('expected a streamed body'),
        onSome: body =>
          body.stream.pipe(
            Stream.runFold(
              () => 0,
              (total, chunk) => total + chunk.byteLength
            )
          )
      })
    )
  )

describe('toolStreamedArgument', () => {
  it.effect('answers None for a value that is no placeholder: the value itself', () =>
    Effect.gen(function* () {
      const value = yield* toolStreamedArgument({
        call: call('call_1', 'hello'),
        field: 'content',
        value: 'hello'
      }).pipe(provideToolStreamedArgument(source({ size: 2, chunks: [bytes(1, 2)] })))

      expect(Option.isNone(value)).toBe(true)
    })
  )

  it.effect('hands the call its stream once, held to the declared size', () =>
    Effect.gen(function* () {
      const both = yield* Effect.all([
        readBody('call_1', 3),
        readBody('call_1', 3).pipe(Effect.result)
      ]).pipe(provideToolStreamedArgument(source({ size: 3, chunks: [bytes(1, 2), bytes(3)] })))

      expect(both[0]).toBe(3)
      // Taken already: the second read finds no stream.
      expect(Result.isFailure(both[1])).toBe(true)
    })
  )

  it.effect('fails a placeholder without its stream: none, another call, another size', () =>
    Effect.gen(function* () {
      const none = yield* readBody('call_1', 3).pipe(Effect.flip)

      const otherCall = yield* readBody('call_2', 3).pipe(
        provideToolStreamedArgument(source({ size: 3, chunks: [bytes(1, 2, 3)] })),
        Effect.flip
      )

      const otherSize = yield* readBody('call_1', 4).pipe(
        provideToolStreamedArgument(source({ size: 3, chunks: [bytes(1, 2, 3)] })),
        Effect.flip
      )

      for (const error of [none, otherCall, otherSize]) {
        expect(error).toBeInstanceOf(ToolStreamedArgumentError)
        expect(error.message).toContain('did not reach this call')
      }
    })
  )

  it.effect(
    'fails a body that ends short, runs past its size, or fails, never ending as whole',
    () =>
      Effect.gen(function* () {
        const short = yield* readBody('call_1', 4).pipe(
          provideToolStreamedArgument(source({ size: 4, chunks: [bytes(1, 2, 3)] })),
          Effect.flip
        )

        const long = yield* readBody('call_1', 2).pipe(
          provideToolStreamedArgument(source({ size: 2, chunks: [bytes(1), bytes(2, 3)] })),
          Effect.flip
        )

        const cut = yield* readBody('call_1', 4).pipe(
          provideToolStreamedArgument(source({ size: 4, chunks: [bytes(1, 2)], fail: true })),
          Effect.flip
        )

        expect(short.message).toBe('The streamed argument ended before the 4 bytes it declared.')
        expect(long.message).toBe('The streamed argument ran past the 2 bytes it declared.')
        expect(cut.message).toBe('The script stopped.')
      })
  )

  it.effect('a registration streams only the parameter it names, which nested tools carry', () =>
    Effect.gen(function* () {
      const Params = Schema.Struct({ name: Schema.String, content: Schema.String })

      const save = makeTool<undefined, typeof Params>({
        name: 'save',
        description: 'Save',
        parameters: Params,
        access: 'write',
        callableBy: 'codemode',
        streamedArgument: 'content',
        execute: () => Effect.succeed({ content: 'saved' })
      })

      expect(save.streamedArgument).toBe('content')

      const toolSet = yield* resolveTools([{ id: 'files', tools: [save] }], undefined)

      expect(
        toolSet.nestedExecutor({ parentCallId: 'call_1' }).tools.map(tool => tool.streamedArgument)
      ).toEqual(['content'])
    })
  )

  it('refuses a streamed parameter whose schema says more than "string"', () => {
    // Any parameters whose `content` is a string (the type side already refuses other types).
    type Params = Schema.Schema<{ readonly content: string }> & {
      readonly DecodingServices: never
    }

    const make = (parameters: Params) =>
      makeTool<undefined, Params>({
        name: 'save',
        description: 'Save',
        parameters,
        access: 'write',
        callableBy: 'codemode',
        streamedArgument: 'content',
        execute: () => Effect.succeed({ content: 'saved' })
      })

    // A plain string (annotated or not) is fine: only the placeholder is validated.
    for (const content of [Schema.String, Schema.String.annotate({ description: 'The text' })])
      expect(make(Schema.Struct({ content })).streamedArgument).toBe('content')

    // Checks the placeholder would pass or fail in place of the bytes: a tool bug, refused.
    for (const content of [
      Schema.String.check(Schema.isMaxLength(1000)),
      Schema.NonEmptyString,
      Schema.Trimmed,
      Schema.String.check(Schema.isPattern(/^[a-z]*$/u)),
      Schema.Literal('fixed'),
      Schema.Union([Schema.Literal('a'), Schema.Literal('b')])
    ])
      expect(() => make(Schema.Struct({ content }))).toThrow(/only the placeholder is validated/u)

    // A struct-level check would see the placeholder too.
    expect(() =>
      make(
        Schema.Struct({ content: Schema.String }).check(
          Schema.makeFilter(params => params.content.length > 0)
        )
      )
    ).toThrow(/only the placeholder is validated/u)
  })
})
