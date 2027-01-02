import { createHmac } from 'node:crypto'
import { Cause, Effect, Exit, Fiber, Predicate, Redacted } from 'effect'
import { TestClock } from 'effect/testing'
import { describe, expect, it } from '@effect/vitest'
import { makeMcpWebhookSecret, verifyMcpWebhook } from '../../src/client/index.ts'

const bytes = Buffer.alloc(32, 7)

const secret = Redacted.make(`whsec_${bytes.toString('base64')}`)

const other = Redacted.make(`whsec_${Buffer.alloc(32, 8).toString('base64')}`)

const occurrence = {
  eventId: 'evt-1',
  name: 'feedback.waiting',
  timestamp: '2027-01-02T12:00:00Z',
  data: { board: 'studio-sign' }
}

/** Signed with Node's HMAC, so that the check is not held against itself. */
const signed = (
  body: unknown,
  { id = 'msg_1', key = bytes, seconds = 0 }: { id?: string; key?: Buffer; seconds?: number } = {}
) => {
  const text = Predicate.isString(body) ? body : JSON.stringify(body)
  const tag = createHmac('sha256', key).update(`${id}.${seconds}.${text}`).digest('base64')

  return {
    body: text,
    headers: {
      'Webhook-Id': id,
      'Webhook-Timestamp': String(seconds),
      'Webhook-Signature': `v1,${tag}`,
      'X-MCP-Subscription-Id': 'sub_1'
    },
    secrets: [secret]
  }
}

const refusal = (request: Parameters<typeof verifyMcpWebhook>[0]) =>
  Effect.map(Effect.flip(verifyMcpWebhook(request)), ({ reason }) => reason)

const ids = { messageId: 'msg_1', subscriptionId: 'sub_1' }

const error = { code: -32_024, message: 'Forbidden', data: { reason: 'Access revoked' } }

describe('a webhook request of MCP Events', () => {
  it.effect.each([
    [
      { ...occurrence, cursor: 'c1' },
      { _tag: 'Event', ...ids, event: { ...occurrence, cursor: 'c1' } }
    ],
    [
      { type: 'gap', cursor: 'c2' },
      { _tag: 'Gap', ...ids, cursor: 'c2' }
    ],
    [{ type: 'gap' }, { _tag: 'Gap', ...ids, cursor: null }],
    [
      { type: 'terminated', error },
      { _tag: 'Terminated', ...ids, error }
    ],
    [
      { type: 'verification', challenge: 'nonce' },
      { _tag: 'Verification', ...ids, challenge: 'nonce' }
    ]
  ] as const)('delivers %j', ([body, delivery]) =>
    Effect.gen(function* () {
      expect(yield* verifyMcpWebhook(signed(body))).toEqual(delivery)
    })
  )

  it.effect('takes any of its signatures, made with any of the secrets', () =>
    Effect.gen(function* () {
      const request = signed(occurrence)
      const signature = `v1a,AAAA v1,AAAA ${request.headers['Webhook-Signature']}`

      expect(
        yield* verifyMcpWebhook({
          body: new TextEncoder().encode(request.body),
          headers: { ...request.headers, 'Webhook-Signature': signature },
          secrets: [other, secret]
        })
      ).toMatchObject({ _tag: 'Event' })
    })
  )

  it.effect('is refused when no secret signed it as it arrived', () =>
    Effect.gen(function* () {
      const request = signed(occurrence)
      const moved = { ...request.headers, 'Webhook-Id': 'msg_2' }

      expect(yield* refusal({ ...request, secrets: [other] })).toBe('invalid_signature')
      expect(yield* refusal({ ...request, secrets: [] })).toBe('invalid_signature')
      expect(yield* refusal({ ...request, body: `${request.body} ` })).toBe('invalid_signature')
      expect(yield* refusal({ ...request, headers: moved })).toBe('invalid_signature')
      // Nothing of a body is read that is not signed.
      expect(yield* refusal({ ...signed('{'), secrets: [other] })).toBe('invalid_signature')
    })
  )

  it.effect.each(['Webhook-Id', 'Webhook-Timestamp', 'Webhook-Signature', 'X-MCP-Subscription-Id'])(
    'is refused without %s',
    name =>
      Effect.gen(function* () {
        const request = signed(occurrence)

        const headers = Object.fromEntries(
          Object.entries(request.headers).filter(([header]) => header !== name)
        )

        expect(yield* refusal({ ...request, headers })).toBe('invalid_headers')
      })
  )

  it.effect('is refused when its id could hide a part of what was signed', () =>
    Effect.gen(function* () {
      expect(yield* refusal(signed(occurrence, { id: 'msg.1' }))).toBe('invalid_headers')
    })
  )

  it.effect('is refused more than five minutes from when it was signed', () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(1_000_000)

      for (const seconds of [700, 1300])
        expect(yield* verifyMcpWebhook(signed(occurrence, { seconds }))).toMatchObject(ids)

      for (const seconds of [699, 1301])
        expect(yield* refusal(signed(occurrence, { seconds }))).toBe('stale')
    })
  )

  it.effect.each([
    '{',
    '[]',
    { type: 'later' },
    { ...occurrence, type: 'later' },
    { eventId: 'e' }
  ])('is refused when it was signed and says nothing known: %j', body =>
    Effect.gen(function* () {
      expect(yield* refusal(signed(body))).toBe('invalid_body')
    })
  )

  it.effect('is read as it was checked, whatever becomes of the caller’s buffer', () =>
    Effect.gen(function* () {
      const request = signed(occurrence)
      const body = new TextEncoder().encode(request.body)

      const reading = yield* Effect.forkChild(verifyMcpWebhook({ ...request, body }), {
        startImmediately: true
      })

      body.fill(32)

      expect(yield* Fiber.join(reading)).toMatchObject({ event: occurrence })
    })
  )

  it.effect('is refused, and not mended, when it was signed with broken text', () =>
    Effect.gen(function* () {
      const text = JSON.stringify({ ...occurrence, data: { board: '?' } })
      const body = Buffer.from(text).map(byte => (byte === 63 ? 255 : byte))
      const tag = createHmac('sha256', bytes).update('msg_1.0.').update(body).digest('base64')

      const headers = { ...signed(text).headers, 'Webhook-Signature': `v1,${tag}` }

      expect(yield* refusal({ headers, body, secrets: [secret] })).toBe('invalid_body')
    })
  )

  it.effect.each(['', 'whsec_', 'whsec_AAAA', bytes.toString('base64')])(
    'is never held against a secret that is none: %j',
    text =>
      Effect.gen(function* () {
        const exit = yield* Effect.exit(
          verifyMcpWebhook({ ...signed(occurrence), secrets: [secret, Redacted.make(text)] })
        )

        expect(Exit.isFailure(exit) && Cause.hasDies(exit.cause)).toBe(true)
      })
  )

  it.effect('is signed with a secret of 32 bytes, another each time, that no log shows', () =>
    Effect.gen(function* () {
      const [one, two] = [yield* makeMcpWebhookSecret, yield* makeMcpWebhookSecret]
      const text = Redacted.value(one)
      const key = Buffer.from(text.replace('whsec_', ''), 'base64')

      expect(text).toMatch(/^whsec_/)
      expect(key).toHaveLength(32)
      expect(text).not.toBe(Redacted.value(two))
      expect(JSON.stringify(one)).not.toContain(text)
      expect(
        yield* verifyMcpWebhook({ ...signed(occurrence, { key }), secrets: [one] })
      ).toMatchObject(ids)
    })
  )
})
