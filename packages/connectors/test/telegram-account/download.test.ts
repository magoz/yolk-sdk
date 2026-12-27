import { FileLocation, networkMiddlewares, type TelegramClient, tl } from '@mtcute/web'
import { describe, expect, it } from '@effect/vitest'
import { Context, Effect, Exit } from 'effect'
import { partsBody } from '../../src/telegram-account/mtcute/stream-internal.ts'
import {
  fileParts,
  longestPartWaitMs,
  partsAhead,
  tellLongPauses
} from '../../src/telegram-account/mtcute/download.ts'
import { failure, partFailure } from '../../src/telegram-account/mtcute/failure.ts'

const file = new FileLocation(new Uint8Array())

type Download = TelegramClient['downloadAsIterable']

/** Asks for every part as soon as it may, as `mtcute`'s workers do, whoever takes them. */
const telegramOf = (parts: number) => {
  const seen = { asked: 0, signal: new AbortController().signal }

  const downloadAsIterable: Download = (_, params = {}) => {
    seen.signal = params.abortSignal ?? seen.signal

    const asking = Array.from({ length: parts }, async (_part, index) => {
      await params.throttle?.(1)
      seen.asked += 1

      return new Uint8Array([index])
    })

    for (const asked of asking) asked.catch(() => undefined)

    return (async function* () {
      yield* asking
    })()
  }

  return { client: { downloadAsIterable }, seen }
}

describe('a telegram file’s parts', () => {
  it.effect('come in order, asked for only a little ahead of their reader', () =>
    Effect.gen(function* () {
      const { client, seen } = telegramOf(40)
      const next = yield* fileParts(client, file, failure)
      const taken: Array<number | undefined> = []

      for (let part = yield* next; part !== undefined; part = yield* next) {
        taken.push(part[0])
        expect(seen.asked).toBeLessThanOrEqual(taken.length + partsAhead)
      }

      expect(taken).toEqual(Array.from({ length: 40 }, (_, index) => index))
    })
  )

  it.effect('stop with their scope', () =>
    Effect.gen(function* () {
      const { client, seen } = telegramOf(40)

      yield* Effect.scoped(fileParts(client, file, failure).pipe(Effect.flatten))
      yield* Effect.promise(() => Promise.resolve())

      expect(seen.signal.aborted).toBe(true)
      expect(seen.asked).toBeLessThan(40)
    })
  )
})

describe('a pause Telegram asks for', () => {
  /** Asks for parts through `mtcute`'s own waiter, as `client.ts` lines them up. */
  const askerOf = (seconds: number) => {
    const calls = { count: 0 }
    const waiter = networkMiddlewares.floodWaiter({ maxWait: 3_000 })

    const context: Parameters<typeof waiter>[0] = Object.create({
      request: { _: 'upload.getFile' },
      manager: { teardownSignal: new AbortController().signal, _log: { warn: () => undefined } },
      params: { floodSleepThreshold: Infinity, maxRetryCount: Infinity }
    })

    const ask = Effect.promise(() =>
      tellLongPauses(
        { request: context.request, manager: context.manager, params: context.params ?? {} },
        asked =>
          waiter(asked, async () => {
            calls.count += 1

            return calls.count === 1
              ? { _: 'mt_rpc_error', errorCode: 420, errorMessage: `FLOOD_WAIT_${seconds}` }
              : 'the part'
          })
      )
    )

    return { ask, calls }
  }

  it.effect('is waited out when short, and told when long, to the next one who asks too', () =>
    Effect.gen(function* () {
      const short = askerOf(1)
      expect(yield* short.ask).toBe('the part')
      expect(short.calls.count).toBe(2)

      const seconds = longestPartWaitMs / 1000 + 5
      const told = { errorMessage: `FLOOD_WAIT_${seconds}` }
      const long = askerOf(seconds)
      expect(yield* long.ask).toMatchObject(told)
      expect(yield* long.ask).toMatchObject(told)
      expect(long.calls.count).toBe(1)
    })
  )

  it('keeps its seconds, and nothing else a part meets counts for the account', () => {
    const errorOf = (code: number, text: string) =>
      tl.RpcError.fromTl({ _: 'mt_rpc_error', errorCode: code, errorMessage: text })

    for (const pause of ['FLOOD_WAIT_30', 'FLOOD_PREMIUM_WAIT_30']) {
      expect(partFailure(errorOf(420, pause))).toMatchObject({
        reason: 'rate_limited',
        seconds: 30
      })
    }

    // As an ordinary answer this one ends the session.
    const refusal = errorOf(401, 'AUTH_KEY_UNREGISTERED')
    expect(failure(refusal).reason).toBe('session_ended')
    expect(partFailure(refusal).reason).toBe('failed')
    expect(partFailure(new Error('closed')).reason).toBe('failed')
  })
})

describe('the body of a telegram file', () => {
  const bodyOf = (parts: ReadonlyArray<Uint8Array<ArrayBuffer>>) => {
    const left = [...parts]
    const seen = { closed: 0 }

    const body = partsBody(
      Effect.sync(() => left.shift()),
      Effect.sync(() => {
        seen.closed += 1
      }),
      Context.empty()
    )

    return { reader: body.getReader(), seen }
  }

  it.effect('lets go of its download as it ends, and when a part cannot be passed on', () =>
    Effect.gen(function* () {
      const whole = bodyOf([new Uint8Array([1])])
      expect(yield* Effect.promise(() => whole.reader.read())).toMatchObject({ done: false })
      expect(whole.seen.closed).toBe(0)
      expect(yield* Effect.promise(() => whole.reader.read())).toMatchObject({ done: true })
      expect(whole.seen.closed).toBe(1)

      const broken = bodyOf([new Uint8Array()])
      const read = yield* Effect.exit(Effect.promise(() => broken.reader.read()))
      expect(Exit.isFailure(read)).toBe(true)
      expect(broken.seen.closed).toBe(1)
    })
  )

  it.effect('ends at an empty part', () =>
    Effect.gen(function* () {
      const downloadAsIterable = () =>
        (async function* () {
          yield new Uint8Array([1])
          yield new Uint8Array()
        })()

      const next = yield* fileParts({ downloadAsIterable }, file, failure)
      expect(yield* next).toEqual(new Uint8Array([1]))
      expect(yield* next).toBeUndefined()
    })
  )
})
