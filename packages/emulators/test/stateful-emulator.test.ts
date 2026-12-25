/**
 * The shared `src/stateful-emulator.ts` wrapper's opt-in guarantees, over a fake core (no
 * `@emulators/core`): multi-segment `{name+}` parameters, raw parameter patterns (matched in full,
 * no `g` or `y` flag), the fail-closed mode (constant-text ledger entries for unrecognised requests
 * and Authorization headers, every parameter patterned at build, the bearer guarded as a secret in
 * queries, recorded headers, bodies, a route's decoded body views, and plan-time reasons), the
 * opt-in per-origin bearer digest (`bearerDigest`), per-origin bearer prefixes (`bearerPrefixes`:
 * the remainder guarded and digested; build checks), route variants (manifest rows, ledger routes,
 * coverage, `match.route`, build checks), truncation faults on streamed commits
 * (`makeChunkedStatefulEmulator`; one that cannot apply answers 500 unused), constant refusals
 * (`constantRefusals`: no request text before admission, a match-all fault unused), the resolved
 * mode (`resolveRequest`: a path-carried token guarded and scrubbed), `json-or-empty` bodies,
 * header-free ledgers (`makeHeaderlessStatefulEmulator`), and `errorTexts`, and that an emulator
 * without these options keeps the earlier behaviour (the Dropbox and Notion suites cover it fully).
 */
import { createHash } from 'node:crypto'
import { Predicate, Result } from 'effect'
import { describe, expect, it } from '@effect/vitest'
import type * as Schema from 'effect/Schema'
import {
  DecodedViewRefusal,
  exactBodyKeys,
  exactObject,
  exactQuery,
  isJsonObject,
  isNotEmulated,
  makeChunkedStatefulEmulator,
  makeHeaderlessStatefulEmulator,
  makeStatefulEmulator,
  notEmulated,
  repeatsJsonKey,
  routeManifest,
  routeMatcher,
  statefulRoute,
  streamedCommit,
  type CoreDispatch,
  type EmulatedRequest,
  type StatefulEmulatorConfig,
  type StatefulResolution,
  type StatefulRoute
} from '../src/stateful-emulator.ts'
import {
  isRecognisableBearerValue,
  secretClosureCaps,
  secretClosureOutcome,
  textClosureOutcome,
  textRepeatsSecret,
  tolerantJsonUnescape,
  tolerantPercentDecode
} from '../src/stateful-secrets.ts'

type State = { writes: number }

const echo = statefulRoute<State, undefined, string>(
  {
    method: 'GET',
    path: '/files/{path+}',
    kind: 'connector',
    write: false,
    caseIds: ['synthetic.case'],
    evidence: 'unverified',
    params: { path: /^[a-z]+(?:\/[a-z]+)*$/ }
  },
  'none',
  request => request.params.path ?? '',
  (_state, path) => () => new Response(path)
)

const write = statefulRoute<State, undefined, string>(
  {
    method: 'POST',
    path: '/notes/{id}',
    kind: 'connector',
    write: true,
    caseIds: ['synthetic.case'],
    evidence: 'unverified',
    params: { id: /^[0-9]+$/ }
  },
  'json',
  request => (request.query.has('x') ? notEmulated(`query ${request.query.get('x')}`) : 'ok'),
  state => () => {
    state.writes += 1

    return new Response('written')
  }
)

/** A route whose plan echoes token-carrying input into its reason (two halves of the bearer). */
const echoPlan = statefulRoute<State, undefined, string>(
  {
    method: 'POST',
    path: '/echo/{id}',
    kind: 'connector',
    write: false,
    caseIds: ['synthetic.case'],
    evidence: 'unverified',
    params: { id: /^[0-9]+$/ }
  },
  'json',
  request => {
    const body = exactObject(request.json, 'the echo body', ['a', 'b'])

    if (isNotEmulated(body)) return body

    return [body.a, body.b].map(half => (Predicate.isString(half) ? half : '')).join('')
  },
  (_state, joined) => notEmulated(`the plan saw ${joined}`)
)

const build = (
  routes: ReadonlyArray<StatefulRoute<State, undefined>>,
  failClosed: boolean,
  extra: Partial<StatefulEmulatorConfig<State, undefined>> = {}
) => {
  const base: StatefulEmulatorConfig<State, undefined> = {
    ...extra,
    routes,
    env: undefined,
    initial: { writes: 0 },
    buildSeed: () => ({ writes: 0 }),
    recordHeaders: [{ name: 'x-note', json: false }],
    clearRuntime: () => undefined,
    runtimeState: () => ({}),
    seedSummary: () => ({}),
    inputInvalid: (input, reason) => new Error(`${input}: ${reason}`)
  }

  const config: StatefulEmulatorConfig<State, undefined> = failClosed
    ? {
        ...base,
        failClosed: {
          unrecognised: 'synthetic: no route',
          unrecognisedAuthorization: 'synthetic: unrecognisable authorization'
        }
      }
    : base

  return makeStatefulEmulator(config, async dispatch => {
    let state = { writes: 0 }

    return {
      fetch: request => Promise.resolve(dispatch(state, request)),
      baseUrl: 'http://core.invalid',
      snapshot: () => ({ ...state }),
      restore: next => {
        state = { ...next }

        return Promise.resolve()
      },
      close: () => Promise.resolve()
    }
  })
}

const get = (path: string, headers: Record<string, string> = {}) =>
  new Request(`https://api.example.test${path}`, { headers })

describe('route templates', () => {
  it('matches {name+} across segments, each decoded once, and never a decoded slash', () => {
    const loose = statefulRoute<State, undefined, string>(
      { ...echo, path: '/files/{path+}', params: {} },
      'none',
      () => '',
      () => () => new Response('')
    )

    const match = routeMatcher([loose])

    expect(match('GET', '/files/a/b%20c')?.params).toEqual({ path: 'a/b c' })
    expect(match('GET', '/files/a%2Fb')).toBeUndefined()
    expect(match('GET', '/files/a//b')).toBeUndefined()
    expect(match('GET', '/files/%E0')).toBeUndefined()
  })

  it('a raw parameter outside its pattern matches no route', () => {
    const match = routeMatcher([echo])

    expect(match('GET', '/files/a/b')?.params).toEqual({ path: 'a/b' })
    expect(match('GET', '/files/a/B')).toBeUndefined()
    expect(match('GET', '/files/%61')).toBeUndefined()
  })

  it('a raw pattern must match the whole parameter, even when it is not anchored', () => {
    const unanchored = statefulRoute<State, undefined, string>(
      { ...echo, path: '/things/{id}', params: { id: /[a-z]+/ } },
      'none',
      () => '',
      () => () => new Response('')
    )

    const match = routeMatcher([unanchored])

    expect(match('GET', '/things/abc')?.params).toEqual({ id: 'abc' })
    // `abc` is only part of `abc%2Fdef`: no shape of this route (never decoded to `abc/def`).
    expect(match('GET', '/things/abc%2Fdef')).toBeUndefined()
    expect(match('GET', '/things/ABCabc')).toBeUndefined()
  })

  it('tries alternation and lazy quantifiers against the whole parameter', () => {
    const route = (path: string, pattern: RegExp) =>
      statefulRoute<State, undefined, string>(
        { ...echo, path, params: { id: pattern } },
        'none',
        () => '',
        () => () => new Response('')
      )

    const match = routeMatcher([
      route('/alternation/{id}', /[0-9]+|[0-9]+-[a-z]+/),
      route('/lazy/{id}', /[a-z]+?/)
    ])

    // The first alternative alone matches only `12`; the whole value matches the second.
    expect(match('GET', '/alternation/12-ab')?.params).toEqual({ id: '12-ab' })
    expect(match('GET', '/alternation/12')?.params).toEqual({ id: '12' })
    expect(match('GET', '/alternation/12-ab%2F')).toBeUndefined()
    // A lazy quantifier alone matches only `a`; anchored, it takes the whole value.
    expect(match('GET', '/lazy/abc')?.params).toEqual({ id: 'abc' })
    expect(match('GET', '/lazy/abc1')).toBeUndefined()
  })

  it('refuses a raw pattern with the g or y flag (matches depend on earlier ones)', () => {
    for (const pattern of [/^[a-z]+$/g, /[a-z]+/y]) {
      const flagged = statefulRoute<State, undefined, string>(
        { ...echo, path: '/things/{id}', params: { id: pattern } },
        'none',
        () => '',
        () => () => new Response('')
      )

      expect(() => routeMatcher([flagged])).toThrow('raw patterns take no g or y flag')
    }
  })

  it('one method and template on two recorded origins: the arrival origin picks the route', () => {
    const on = (origin: string | undefined) => {
      const evidence = { ...echo, path: '/mcp', params: {} }

      return statefulRoute<State, undefined, string>(
        origin === undefined ? evidence : { ...evidence, origin },
        'none',
        () => '',
        () => () => new Response('')
      )
    }

    const first = on('https://one.example.test')
    const second = on('https://two.example.test')
    const match = routeMatcher([first, second])

    expect(match('GET', '/mcp', 'https://one.example.test')?.route).toBe(first)
    expect(match('GET', '/mcp', 'https://two.example.test')?.route).toBe(second)
    // Another origin (or none) gets the first route of the table, whose origin check refuses it.
    expect(match('GET', '/mcp', 'https://three.example.test')?.route).toBe(first)
    expect(match('GET', '/mcp')?.route).toBe(first)
    // The same template on one origin twice, or twice without an origin, is still refused.
    expect(() => routeMatcher([first, on('https://one.example.test')])).toThrow(
      'duplicate emulator route'
    )
    expect(() => routeMatcher([on(undefined), on(undefined)])).toThrow('duplicate emulator route')

    // A shared template needs a recorded origin on every route that shares it.
    for (const routes of [
      [first, on(undefined)],
      [on(undefined), second],
      [first, second, on(undefined)]
    ]) {
      expect(() => routeMatcher(routes)).toThrow(
        'shared emulator route GET /mcp needs a recorded origin on every route'
      )
    }
  })

  it('a handling failure behind a loopback rewrite is tagged with the arrival origin route', async () => {
    const on = (origin: string, evidence: 'verified' | 'unverified') =>
      statefulRoute<State, undefined, string>(
        { ...echo, path: '/mcp', params: {}, origin, evidence },
        'none',
        () => '',
        () => () => new Response('')
      )

    const api = await build(
      [on('https://one.example.test', 'verified'), on('https://two.example.test', 'unverified')],
      false
    )

    // Only unverified evidence is tagged (a verified route's answer carries no header).
    for (const [origin, evidence] of [
      ['https://one.example.test', null],
      ['https://two.example.test', 'unverified']
    ] as const) {
      // The loopback URL's own origin is never the recorded one: `fetchOn` names it. Headers that
      // cannot be read make handling itself fail, so the last-resort 500 answers.
      const request = new Request('http://127.0.0.1:4000/mcp')

      Object.defineProperty(request, 'headers', {
        get: () => {
          throw new Error('synthetic handling failure')
        }
      })

      const failed = await api.fetchOn(origin)(request)

      expect(failed.status, origin).toBe(500)
      expect(await failed.json(), origin).toEqual({
        error: { type: 'emulator_error', message: 'the emulator failed to handle the request' }
      })
      expect(failed.headers.get('x-emulator-evidence'), origin).toBe(evidence)
    }
  })
})

describe('fail-closed mode', () => {
  it('refuses to build with a route parameter that has no raw pattern', async () => {
    const unpatterned = statefulRoute<State, undefined, string>(
      { ...echo, params: {} },
      'none',
      () => '',
      () => () => new Response('')
    )

    await expect(build([unpatterned], true)).rejects.toThrow('needs raw patterns for path')
    // Without fail-closed mode the parameter needs no pattern (the earlier behaviour).
    await expect(build([unpatterned], false)).resolves.toBeDefined()
  })

  it('ledgers unrecognised requests and Authorization headers as constants', async () => {
    const api = await build([echo, write], true)
    const secret = 'synthetic-wrapper-secret'

    const answers = await Promise.all([
      api.fetch(get(`/files/A?${secret}=1`, { authorization: `Bearer ${secret}` })),
      api.fetch(get(`/files/a?q=${secret}`, { authorization: `Bearer ${secret} extra` })),
      api.fetch(get('/files/a', { authorization: `Basic ${secret}` })),
      api.fetch(new Request(`https://api.example.test/notes/${secret}`, { method: 'PATCH' }))
    ])

    expect(answers.map(answer => answer.status)).toEqual([400, 400, 400, 400])
    expect(
      api.ledger.entries().map(entry => [entry.method, entry.path, entry.notEmulated])
    ).toEqual([
      ['GET', '/<unrecognised>', 'synthetic: no route'],
      ['GET', '/<unrecognised>', 'synthetic: unrecognisable authorization'],
      ['GET', '/<unrecognised>', 'synthetic: unrecognisable authorization'],
      ['PATCH', '/<unrecognised>', 'synthetic: no route']
    ])

    const texts = await Promise.all(answers.map(answer => answer.text()))

    expect([...texts, JSON.stringify(api.ledger.entries())].join('\n')).not.toContain(secret)
  })

  it('guards the bearer: scrubbed everywhere, and a request repeating it is refused', async () => {
    const api = await build([echo, write], true)
    const secret = 'synthetic-wrapper-secret'
    const authorization = `Bearer ${secret}`

    const post = (path: string, body: string, headers: Record<string, string> = {}) =>
      api.fetch(
        new Request(`https://api.example.test${path}`, {
          method: 'POST',
          headers: { authorization, 'content-type': 'application/json', ...headers },
          body
        })
      )

    const refused = [
      await post(`/notes/1?y=${secret}`, '{}'),
      await post('/notes/1', `{"note":"${secret}"}`),
      await post('/notes/1', `{"${secret.replace('s', '\\u0073')}":1}`),
      await post('/notes/1?x=1', '{}', { 'x-note': secret })
    ]

    expect(refused.map(response => response.status)).toEqual([400, 400, 400, 400])
    expect(api.ledger.entries().map(entry => entry.notEmulated)).toEqual([
      'the query repeats the credential',
      'the request body repeats the credential',
      'the request body repeats the credential',
      'a recorded request header repeats the credential'
    ])

    // Every such request is ledgered with constant text only: nothing request-derived.
    for (const entry of api.ledger.entries()) {
      expect(entry).toEqual({
        seq: expect.any(Number),
        method: 'POST',
        path: '/<unrecognised>',
        route: '/notes/{id}',
        query: {},
        headers: {},
        status: 400,
        evidence: 'unverified',
        notEmulated: expect.stringMatching(/ repeats the credential$/)
      })
    }

    expect(api.snapshot()).toEqual({ writes: 0 })

    const texts = await Promise.all(refused.map(response => response.text()))

    expect([...texts, JSON.stringify(api.ledger.entries())].join('\n')).not.toContain(secret)

    // A missing bearer is a recognised request refused with the route's ledger entry.
    const missing = await api.fetch(get('/files/a'))

    expect(missing.status).toBe(400)
    expect(api.ledger.entries().at(-1)).toMatchObject({
      path: '/files/a',
      route: '/files/{path+}',
      notEmulated: expect.stringContaining('Authorization: Bearer')
    })

    const answered = await api.fetch(get('/files/a/b', { authorization }))

    expect(await answered.text()).toBe('a/b')
  })
})

/** A route answering the digest it sees (or `none`), and whether the bearer reached it. */
const digestEcho = statefulRoute<State, undefined, string>(
  {
    method: 'GET',
    path: '/digest',
    kind: 'connector',
    write: false,
    caseIds: ['synthetic.case'],
    evidence: 'unverified'
  },
  'none',
  request => request.bearerDigest ?? 'none',
  (_state, seen) => () => new Response(seen)
)

/** A real one-way digest: SHA-256 (hex) of the origin, a space, and the bearer. */
const sha256Digest = (bearer: string, origin: string) =>
  createHash('sha256').update(`${origin} ${bearer}`).digest('hex')

describe('fail-closed mode: the opt-in per-origin bearer digest', () => {
  const secret = 'synthetic-wrapper-secret'
  const authorization = `Bearer ${secret}`

  it('refuses to build without fail-closed mode', async () => {
    await expect(build([digestEcho], false, { bearerDigest: sha256Digest })).rejects.toThrow(
      'bearerDigest needs fail-closed mode'
    )
  })

  it('routes see the digest for the arrival origin, never the bearer', async () => {
    const api = await build([digestEcho], true, { bearerDigest: sha256Digest })

    const direct = await api.fetch(get('/digest', { authorization }))

    const rewritten = await api.fetchOn('https://other.example.test')(
      get('/digest', { authorization })
    )

    const texts = [await direct.text(), await rewritten.text()]

    // SHA-256 of `<origin> synthetic-wrapper-secret`, precomputed: one per origin.
    expect(texts).toEqual([
      '0bc47171540cb5c4125257df87cf22e75d70e3cf00d717e79d1931e0d4dc5396',
      'ba9cbba97cefa1e9dded86fd3470f13e6a1f4f9fa4db10bc18746991601c1f9a'
    ])

    const controlReads = await Promise.all(
      ['ledger', 'state', 'coverage', 'faults'].map(route =>
        api
          .fetch(new Request(`https://api.example.test/_emulate/${route}`))
          .then(response => response.text())
      )
    )

    const seen = [
      ...texts,
      JSON.stringify(api.ledger.entries()),
      JSON.stringify(api.snapshot()),
      ...controlReads
    ].join('\n')

    expect(seen).not.toContain(secret)
    expect(seen).not.toContain('wrapper-secret')
  })

  it('without the option, routes see no digest (the earlier behaviour)', async () => {
    const api = await build([digestEcho], true)

    expect(await (await api.fetch(get('/digest', { authorization }))).text()).toBe('none')
  })

  it.each([
    [
      'a digest that throws',
      () => {
        throw new Error(`synthetic digest failure ${secret}`)
      }
    ],
    ['a digest that repeats the bearer', (bearer: string) => `digest-of-${bearer}`],
    // A host callback typed loosely (untyped JavaScript, say) may answer a non-string.
    ['a digest that is no string', (): string => JSON.parse('42')],
    [
      'a digest that repeats the bearer JSON-escaped',
      (bearer: string) => `digest-of-${bearer.replace('s', '\\u0073')}`
    ]
  ] as const)('%s answers the 500 emulator error, no fault used', async (_label, bearerDigest) => {
    const api = await build([digestEcho, write], true, { bearerDigest })

    api.faults.add({ kind: 'status', status: 503, count: 1 })

    const failed = await api.fetch(get('/digest', { authorization }))
    const text = await failed.text()

    expect(failed.status).toBe(500)
    expect(JSON.parse(text)).toEqual({
      error: { type: 'emulator_error', message: 'the emulator could not build the response' }
    })
    expect(api.ledger.entries().at(-1)).toMatchObject({
      path: '/digest',
      status: 500,
      responseError: 'the bearer digest failed'
    })
    expect(api.faults.list()[0]).toMatchObject({ applied: 0, remaining: 1 })
    expect(api.snapshot()).toEqual({ writes: 0 })
    expect([text, JSON.stringify(api.ledger.entries())].join('\n')).not.toContain(secret)

    // A request without a bearer never computes a digest: refused by the shape as before.
    expect((await api.fetch(get('/digest'))).status).toBe(400)
  })
})

describe('fail-closed mode: the opt-in per-origin bearer prefixes', () => {
  const origin = 'https://api.example.test'
  const remainder = 'synthetic-prefixed-remainder-0001'
  const prefixed = `pre_${remainder}`

  it.each([
    [
      'without fail-closed mode',
      false,
      { [origin]: 'pre_' },
      'bearerPrefixes needs fail-closed mode'
    ],
    [
      'with a key that is no origin',
      true,
      { [`${origin}/path`]: 'pre_' },
      'bearerPrefixes takes origins only'
    ],
    [
      'with an empty prefix',
      true,
      { [origin]: '' },
      'bearerPrefixes takes 1 to 32 b64token characters'
    ],
    [
      'with a prefix outside b64token',
      true,
      { [origin]: 'pre fix' },
      'bearerPrefixes takes 1 to 32 b64token characters'
    ],
    [
      'with a prefix over 32 characters',
      true,
      { [origin]: 'p'.repeat(33) },
      'bearerPrefixes takes 1 to 32 b64token characters'
    ]
  ] as const)('refuses to build %s', async (_label, failClosed, bearerPrefixes, message) => {
    await expect(build([digestEcho], failClosed, { bearerPrefixes })).rejects.toThrow(message)
  })

  it('without the option, a fail-closed emulator guards and digests the whole bearer', async () => {
    const whole = 'synthetic-whole-bearer-0001'
    const api = await build([digestEcho], true, { bearerDigest: sha256Digest })
    const authorization = `Bearer ${whole}`

    expect(await (await api.fetch(get('/digest', { authorization }))).text()).toBe(
      sha256Digest(whole, origin)
    )

    // A part of the bearer is no repeat; the whole bearer is.
    const part = await api.fetch(get('/digest', { authorization, 'x-note': 'whole-bearer-0001' }))

    expect(part.status).toBe(200)

    const repeat = await api.fetch(get('/digest', { authorization, 'x-note': whole }))

    expect(repeat.status).toBe(400)
    expect(api.ledger.entries().at(-1)?.notEmulated).toBe(
      'a recorded request header repeats the credential'
    )
    expect(JSON.stringify(api.ledger.entries())).not.toContain(whole)

    // A prefixed key keeps the plain rule: the prefix is part of the bearer it digests.
    expect(
      await (await api.fetch(get('/digest', { authorization: `Bearer ${prefixed}` }))).text()
    ).toBe(sha256Digest(prefixed, origin))
  })

  it('on its origin, the remainder after the prefix is the bearer it guards and digests', async () => {
    const api = await build([digestEcho], true, {
      bearerDigest: sha256Digest,
      bearerPrefixes: { [origin]: 'pre_' }
    })

    const authorization = `Bearer ${prefixed}`

    expect(await (await api.fetch(get('/digest', { authorization }))).text()).toBe(
      sha256Digest(remainder, origin)
    )

    // The remainder alone, repeated, is a credential repeat.
    const repeat = await api.fetch(get('/digest', { authorization, 'x-note': remainder }))

    expect(repeat.status).toBe(400)
    expect(api.ledger.entries().at(-1)?.notEmulated).toBe(
      'a recorded request header repeats the credential'
    )

    // A bearer without the prefix is unrecognisable there, and so is a remainder that fails the
    // recognisable-bearer rule (it starts with a hex digit).
    for (const bearer of ['synthetic-unprefixed-bearer-0001', `pre_0${remainder}`]) {
      const refused = await api.fetch(get('/digest', { authorization: `Bearer ${bearer}` }))

      expect(refused.status, bearer).toBe(400)
      expect(api.ledger.entries().at(-1)?.notEmulated, bearer).toBe(
        'synthetic: unrecognisable authorization'
      )
    }

    // Another origin keeps the plain rule: the whole prefixed bearer is guarded and digested.
    const elsewhere = await api.fetchOn('https://other.example.test')(
      get('/digest', { authorization })
    )

    expect(await elsewhere.text()).toBe(sha256Digest(prefixed, 'https://other.example.test'))

    const kept = [JSON.stringify(api.ledger.entries()), JSON.stringify(api.snapshot())].join('\n')

    expect(kept).not.toContain(remainder)
  })
})

/** Base64url of UTF-8 text, as a provider wire format may wrap request content. */
const base64Url = (text: string): string =>
  btoa(String.fromCharCode(...new TextEncoder().encode(text)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')

/** A tolerant view: the base64url-decoded `raw` of a JSON body, or none. */
const rawView = (body: string): ReadonlyArray<string> => {
  const raw = Result.try(() => {
    const parsed: unknown = JSON.parse(body)

    return Predicate.isObject(parsed) && Predicate.isString(parsed.raw) ? parsed.raw : undefined
  })

  const text = Result.isFailure(raw) ? undefined : raw.success

  if (text === undefined) return []

  const decoded = Result.try(() => atob(text.replaceAll('-', '+').replaceAll('_', '/')))

  return Result.isFailure(decoded) ? [] : [decoded.success]
}

/** A write route whose body carries base64url content (`{ raw }`), with a decoded view. */
const encodedWrite = (
  binding: {
    readonly decodedViews?: (body: string) => ReadonlyArray<string>
    readonly viewRefusalReasons?: ReadonlyArray<string>
  } = {}
) =>
  statefulRoute<State, undefined, string>(
    {
      method: 'POST',
      path: '/encoded/{id}',
      kind: 'connector',
      write: true,
      caseIds: ['synthetic.case'],
      evidence: 'unverified',
      params: { id: /^[0-9]+$/ },
      ...binding
    },
    'json',
    () => 'ok',
    state => () => {
      state.writes += 1

      return new Response('written')
    }
  )

describe('fail-closed mode: decoded views of a route body', () => {
  const secret = 'synthetic-wrapper-secret'

  const post = (api: Awaited<ReturnType<typeof build>>, raw: string) =>
    api.fetch(
      new Request('https://api.example.test/encoded/1', {
        method: 'POST',
        headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
        body: JSON.stringify({ raw })
      })
    )

  it('checks each decoded view like the raw body, before any fault or write', async () => {
    const api = await build([encodedWrite({ decodedViews: rawView })], true)

    api.faults.add({ kind: 'status', status: 503, count: 1 })

    // The bearer only inside base64url content, also JSON-escaped and percent-encoded there.
    const forms = [
      `Subject: ${secret}`,
      `Subject: ${secret.replace('s', '\\u0073')}`,
      `Subject: ${secret.replace('s', '%73')} (100% done)`
    ]

    for (const form of forms) {
      const response = await post(api, base64Url(form))
      const text = await response.text()

      expect(response.status, form).toBe(400)
      expect(text, form).not.toContain(secret)
    }

    for (const entry of api.ledger.entries()) {
      expect(entry).toEqual({
        seq: expect.any(Number),
        method: 'POST',
        path: '/<unrecognised>',
        route: '/encoded/{id}',
        query: {},
        headers: {},
        status: 400,
        evidence: 'unverified',
        notEmulated: 'the request body repeats the credential'
      })
    }

    expect(api.snapshot()).toEqual({ writes: 0 })
    expect(api.faults.list()[0]).toMatchObject({ applied: 0, remaining: 1 })

    // A view without the bearer, and a body the view cannot decode, reach the route (and the
    // fault, which answers the first of them).
    expect((await post(api, base64Url('Subject: safe'))).status).toBe(503)
    expect((await post(api, '***not base64***')).status).toBe(200)
    expect(api.snapshot()).toEqual({ writes: 1 })
  })

  it('a view that throws refuses the body as uncheckable: a constant entry, no fault, no write', async () => {
    const api = await build(
      [
        encodedWrite({
          decodedViews: () => {
            throw new Error('synthetic view failure')
          }
        })
      ],
      true
    )

    api.faults.add({ kind: 'status', status: 503, count: 1 })

    // With the bearer in the encoded content, and without it: the same constant entry, which never
    // says the body repeats the credential.
    const responses = [
      await post(api, base64Url(`Subject: ${secret}`)),
      await post(api, base64Url('Subject: safe'))
    ]

    const texts = await Promise.all(responses.map(response => response.text()))

    expect(responses.map(response => response.status)).toEqual([400, 400])
    expect(texts).toEqual(
      texts.map(() =>
        JSON.stringify({
          error: {
            type: 'not_emulated',
            message: 'Not emulated: the request body cannot be checked for the credential'
          }
        })
      )
    )

    for (const entry of api.ledger.entries()) {
      expect(entry).toEqual({
        seq: expect.any(Number),
        method: 'POST',
        path: '/<unrecognised>',
        route: '/encoded/{id}',
        query: {},
        headers: {},
        status: 400,
        evidence: 'unverified',
        notEmulated: 'the request body cannot be checked for the credential'
      })
    }

    expect(JSON.stringify(api.ledger.entries())).not.toContain(base64Url('Subject: safe'))
    expect(api.snapshot()).toEqual({ writes: 0 })
    expect(api.faults.list()[0]).toMatchObject({ applied: 0, remaining: 1 })
  })

  describe('declared view-refusal reasons', () => {
    const declared = 'synthetic: the encoded note is not the recorded one'

    /** A view that decodes `{ raw }` and refuses it with `reason`, passing what it decoded. */
    const refusing = (reason: string) => (body: string) => {
      throw new DecodedViewRefusal({ reason, decoded: rawView(body) })
    }

    const entryOf = (reason: string) => ({
      seq: expect.any(Number),
      method: 'POST',
      path: '/<unrecognised>',
      route: '/encoded/{id}',
      query: {},
      headers: {},
      status: 400,
      evidence: 'unverified',
      notEmulated: reason
    })

    const refusedWith = async (
      binding: Parameters<typeof encodedWrite>[0],
      raw: string,
      reason: string
    ) => {
      const api = await build([encodedWrite(binding)], true)

      api.faults.add({ kind: 'status', status: 503, count: 1 })

      const response = await post(api, raw)
      const text = await response.text()

      expect(response.status).toBe(400)
      expect(JSON.parse(text)).toEqual({
        error: { type: 'not_emulated', message: `Not emulated: ${reason}` }
      })
      expect(api.ledger.entries()).toEqual([entryOf(reason)])
      expect(api.snapshot()).toEqual({ writes: 0 })
      expect(api.faults.list()[0]).toMatchObject({ applied: 0, remaining: 1 })

      // Nothing the request carried is echoed or recorded.
      expect([text, JSON.stringify(api.ledger.entries())].join('\n')).not.toContain(raw)

      return text
    }

    it('a declared reason is ledgered in the constant entry', async () => {
      await refusedWith(
        { decodedViews: refusing(declared), viewRefusalReasons: [declared] },
        base64Url('Subject: safe'),
        declared
      )
    })

    it('an undeclared reason falls back to the uncheckable reason (never request text)', async () => {
      const raw = base64Url('Subject: safe')

      // The view tries to answer with text derived from the request.
      const text = await refusedWith(
        {
          decodedViews: body => {
            throw new DecodedViewRefusal({ reason: `echo ${body}`, decoded: [] })
          },
          viewRefusalReasons: [declared]
        },
        raw,
        'the request body cannot be checked for the credential'
      )

      expect(text).not.toContain('echo')
    })

    it('a plain throw falls back to the uncheckable reason, even with declared reasons', async () => {
      await refusedWith(
        {
          decodedViews: () => {
            throw new Error(declared)
          },
          viewRefusalReasons: [declared]
        },
        base64Url('Subject: safe'),
        'the request body cannot be checked for the credential'
      )
    })

    it('a refusal whose cleanly decoded text holds the bearer is a credential repeat', async () => {
      const text = await refusedWith(
        { decodedViews: refusing(declared), viewRefusalReasons: [declared] },
        base64Url(`Subject: ${secret}`),
        'the request body repeats the credential'
      )

      expect(text).not.toContain(secret)
    })

    it('a declared reason that names the bearer is scrubbed (defensively)', async () => {
      const naming = `synthetic: refused near ${secret}`

      const text = await refusedWith(
        { decodedViews: refusing(naming), viewRefusalReasons: [naming] },
        base64Url('Subject: safe'),
        'synthetic: refused near <redacted>'
      )

      expect(text).not.toContain(secret)
    })
  })

  it('a route without decoded views is checked exactly as before (the encoded bearer passes)', async () => {
    const api = await build([encodedWrite()], true)

    expect((await post(api, base64Url(`Subject: ${secret}`))).status).toBe(200)
    expect(api.snapshot()).toEqual({ writes: 1 })
  })
})

describe('fail-closed mode: plan-time reasons and recorded headers', () => {
  it('scrubs a plan-time reason that echoes token-carrying input', async () => {
    const api = await build([echoPlan], true)
    const secret = 'synthetic-wrapper-secret'

    // Neither half repeats the bearer, so the request reaches the plan, which joins them.
    const refused = await api.fetch(
      new Request('https://api.example.test/echo/1', {
        method: 'POST',
        headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
        body: JSON.stringify({ a: 'synthetic-wrapper', b: '-secret' })
      })
    )

    const text = await refused.text()

    expect(refused.status).toBe(400)
    expect(api.ledger.entries()[0]?.notEmulated).toBe('the plan saw <redacted>')

    const control = await Promise.all(
      ['ledger', 'state', 'coverage', 'faults'].map(route =>
        api.fetch(get(`/_emulate/${route}`)).then(response => response.text())
      )
    )

    expect([text, JSON.stringify(api.ledger.entries()), ...control].join('\n')).not.toContain(
      secret
    )
  })

  it('records a JSON-looking header redacted even when it is declared plain', async () => {
    const value = '{"nested":{"access_token":"synthetic-other-secret"}}'
    const failClosed = await build([echo], true)
    const legacy = await build([echo], false)

    for (const api of [failClosed, legacy]) {
      await api.fetch(
        get('/files/a', { authorization: 'Bearer synthetic-wrapper-secret', 'x-note': value })
      )
    }

    expect(failClosed.ledger.entries()[0]?.headers).toEqual({
      'x-note': '{"nested":{"access_token":"<redacted>"}}'
    })
    // Without fail-closed mode a header declared plain is recorded as sent (the earlier
    // behaviour, which Dropbox and Notion keep).
    expect(legacy.ledger.entries()[0]?.headers).toEqual({ 'x-note': value })
  })
})

describe('fail-closed credential guard', () => {
  const secret = 'synthetic-wrapper-secret'

  // Needs `depth` percent-decodings to show the secret: its `s` as `%73`, then `%2573`, ...
  const encoded = (depth: number): string =>
    depth === 0 ? secret : secret.replace('s', `%${'25'.repeat(depth - 1)}73`)

  it('textRepeatsSecret is caught at any depth until the cap; the cap refuses', () => {
    expect(secretClosureCaps).toEqual({ rounds: 64, texts: 1024, characters: 8 * 1024 * 1024 })

    // A fixpoint, not a round budget: every depth below the round cap is caught.
    for (const depth of [0, 1, 2, 3, 4, 5, 6, 8, 16, 32, 63, 64]) {
      expect(secretClosureOutcome(encoded(depth), [secret]), String(depth)).toBe('repeats')
    }

    // Past the round cap the closure stops: uncertainty refuses, it never admits.
    expect(secretClosureOutcome(encoded(65), [secret])).toBe('capped')
    expect(textRepeatsSecret(encoded(65), [secret])).toBe(true)
    expect(textRepeatsSecret('%' + '25'.repeat(100) + '41', [secret])).toBe(true)

    // Percent-decoding and JSON compose: an encoded JSON string, a JSON string in a JSON string,
    // object keys, and `\u` escapes.
    const escaped = `"${secret.replace('s', '\\u0073')}"`

    for (const text of [
      encodeURIComponent(escaped),
      JSON.stringify(escaped),
      encodeURIComponent(JSON.stringify(escaped)),
      `{"k":{${escaped}:1}}`,
      `[1,${JSON.stringify(encodeURIComponent(secret))}]`
    ]) {
      expect(textRepeatsSecret(text, [secret]), text).toBe(true)
    }

    // A text whose closure converges without the secret is clear.
    expect(secretClosureOutcome('{"k":"synthetic-wrapper"} %2541 \\\\u0041', [secret])).toBe(
      'clear'
    )
    expect(textRepeatsSecret('anything', [])).toBe(false)
  })

  it('textClosureOutcome walks the same closure for any predicate, and secrets use it', () => {
    const bearer = /\bbearer\s+[A-Za-z0-9._~+/=-]{8,}/i
    const matches = (text: string) => bearer.test(text)

    for (const text of [
      'Bearer synthetic-token-0001',
      'Bearer%20synthetic-token-0001',
      encodeURIComponent(encodeURIComponent('Bearer synthetic-token-0001')),
      '"Bearer\\u0020synthetic-token-0001"'
    ]) {
      expect(textClosureOutcome(text, matches), text).toBe('matches')
    }

    expect(textClosureOutcome('no token here %41 \\u0041', matches)).toBe('clear')
    expect(textClosureOutcome('%' + '25'.repeat(100) + '41', () => false)).toBe('capped')

    // The GitHub and Google semantics are unchanged: secrets under four characters are not
    // guarded by the shared helpers (the R2 port emulator guards those at its own call site).
    expect(textRepeatsSecret('fixtures/object.txt', ['txt'])).toBe(false)
    expect(secretClosureOutcome('fixtures/object.txt', ['txt'])).toBe('clear')
    expect(textRepeatsSecret('fixtures/object.text', ['text'])).toBe(true)

    // The secret closure is exactly the text closure with a substring predicate.
    for (const depth of [0, 3, 64, 65]) {
      const viaText = textClosureOutcome(encoded(depth), text => text.includes(secret))

      expect(secretClosureOutcome(encoded(depth), [secret]), String(depth)).toBe(
        viaText === 'matches' ? 'repeats' : viaText
      )
    }
  })

  it('the two transforms are total: every malformed sequence is left as it is', () => {
    expect(tolerantPercentDecode('100% %73x %E9 %zz %2 %7e%25')).toBe('100% sx %E9 %zz %2 ~%')
    expect(tolerantPercentDecode('%')).toBe('%')
    expect(
      tolerantJsonUnescape('v=\\u0073 \\u00e9 \\" \\\\ \\/ \\b \\f \\n \\r \\t \\x \\u12 \\')
    ).toBe('v=s \\u00e9 " \\ / \b \f \n \r \t \\x \\u12 \\')
    // One left-to-right pass: an escaped backslash before `u0073` takes another round.
    expect(tolerantJsonUnescape(String.raw`\\u0073`)).toBe(String.raw`\u0073`)

    // So the closure sees an encoded bearer next to a stray `%` or a non-UTF-8 escape, and every
    // string of a JSON text with duplicate keys.
    for (const text of [
      `${secret.replace('s', '%73')} (100% done)`,
      `caf%E9 ${secret.replace('s', '%73')}`,
      String.raw`{"x":"\u0073ynthetic-wrapper-secret","x":"safe"}`,
      String.raw`v=\u0073ynthetic-wrapper-secret`
    ]) {
      expect(textRepeatsSecret(text, [secret]), text).toBe(true)
    }
  })

  /** 64 KiB of `unit`, repeated. */
  const fill = (unit: string): string =>
    unit.repeat(Math.ceil((64 * 1024) / unit.length)).slice(0, 64 * 1024)

  const timed = <A>(run: () => A): readonly [A, number] => {
    const started = performance.now()
    const result = run()

    return [result, performance.now() - started]
  }

  it('a converging 64 KiB body of nested escapes is checked well under a second', async () => {
    const api = await build([echoPlan], true)

    // Nested escapes of every kind, none of them the bearer: the closure reaches its fixpoint.
    const nested = fill(String.raw`\\\\u0025%2525\"\\u005c%5C\/`)
    const body = JSON.stringify({ a: nested, b: '' })

    expect(body.length).toBeGreaterThan(64 * 1024)

    const send = () =>
      api.fetch(
        new Request('https://api.example.test/echo/1', {
          method: 'POST',
          headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
          body
        })
      )

    await send()

    const started = performance.now()
    const response = await send()

    expect(performance.now() - started).toBeLessThan(1000)
    expect(response.status).toBe(400)
    // Admitted past the credential check: the route's own plan refused it.
    expect(api.ledger.entries().at(-1)?.notEmulated).toContain('the plan saw')

    const [outcome, elapsed] = timed(() => secretClosureOutcome(nested, [secret]))

    expect(outcome).toBe('clear')
    expect(elapsed).toBeLessThan(1000)
  })

  it('a capped 64 KiB body is refused as a credential repeat well under a second', async () => {
    const api = await build([echoPlan], true)

    // One escape that needs ~32000 percent-decodings (round cap), and two independent kinds of
    // deep escapes whose interleavings multiply the distinct texts (text and character caps).
    const deep = `%${'25'.repeat(32_000)}41`
    const interleaved = fill(`%${'25'.repeat(100)}41 ${'\\'.repeat(4096)}q `)

    for (const text of [deep, interleaved]) {
      const [outcome, elapsed] = timed(() => secretClosureOutcome(text, [secret]))

      expect(outcome).toBe('capped')
      expect(elapsed).toBeLessThan(1000)
    }

    const response = await api.fetch(
      new Request('https://api.example.test/echo/1', {
        method: 'POST',
        headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
        body: JSON.stringify({ a: interleaved, b: '' })
      })
    )

    expect(response.status).toBe(400)
    expect(api.ledger.entries().at(-1)).toMatchObject({
      path: '/<unrecognised>',
      query: {},
      headers: {},
      notEmulated: 'the request body repeats the credential'
    })
  })

  it('recognises only a b64token bearer with a safe first character, not a number', async () => {
    const api = await build([echo], true)

    const refused = [
      // Characters the transforms consume (`\`, `%`, `"`), separators, and `=` before the end.
      String.raw`\nabcdefg`,
      'Gbcd\\efgh',
      'Gbcd%41efgh',
      'Gbcd"efgh',
      'Gbcd efgh',
      'Gbcd,efgh',
      'Gbcd=efgh',
      'Gbcd:efgh',
      'Gbcd!efgh',
      // First characters that complete an escape: hex digits and the JSON escape letters.
      ...['0', '4', '9', 'a', 'b', 'c', 'd', 'e', 'f', 'A', 'B', 'C', 'D', 'E', 'F'].map(
        first => `${first}1abcdfgh`
      ),
      ...['n', 'r', 't', 'u'].map(first => `${first}abcdefgh`),
      // The number alphabet, and non-ASCII.
      '12345678',
      '1.2345678e7',
      '-1.5E+10000',
      '12345678901234567890',
      'synth\u00e9tique-token'
    ]

    for (const value of refused) {
      const response = await api.fetch(get('/files/a', { authorization: `Bearer ${value}` }))

      expect(response.status, value).toBe(400)
      expect(await response.text(), value).not.toContain(value)
      expect(isRecognisableBearerValue(value), value).toBe(false)
    }

    expect(api.ledger.entries().map(entry => [entry.path, entry.notEmulated])).toEqual(
      refused.map(() => ['/<unrecognised>', 'synthetic: unrecognisable authorization'])
    )

    const control = await Promise.all(
      ['ledger', 'state', 'coverage', 'faults'].map(route =>
        api.fetch(get(`/_emulate/${route}`)).then(response => response.text())
      )
    )

    for (const value of refused) expect(control.join('\n'), value).not.toContain(value)

    // GitHub and Google token forms, the allowed first characters (upper-case `N`, `R`, `T`, `U`
    // included: the JSON escape letters are lower-case only), and trailing `=` padding.
    for (const value of [
      'ghp_SyntheticToken0123456789',
      'github_pat_11SYNTHETIC0_abcdefghijklmnopqrstuvwxyz',
      'gho_SyntheticToken0123456789',
      'ya29.a0Synthetic-Token_value',
      'S3ludGhldGljLXRva2Vu==',
      'Zbc+def/ghi~jkl',
      'Nabcdefg',
      'Rabcdefg',
      'Tabcdefg',
      'Uabcdefg',
      '/abcdefg',
      '_abcdefg',
      '~abcdefg',
      'x1234567'
    ]) {
      expect(isRecognisableBearerValue(value), value).toBe(true)
      expect((await api.fetch(get('/files/a', { authorization: `Bearer ${value}` }))).status).toBe(
        200
      )
    }
  })

  it('a bearer with a safe first character is found beside any stray escape introducer', () => {
    const strays = ['%', '%4', '%7', '\\', '\\u', '\\u00', '\\u006', '%25', '%5C', '%255C']

    for (const bearer of ['Nabcdefg', 'Uabcdefg', '/abcdefg', 'gabcdefg', 'zabcdefg']) {
      const hex = bearer.charCodeAt(0).toString(16).padStart(2, '0')
      const rest = bearer.slice(1)

      // The first character unencoded, percent-encoded once and twice, and JSON-escaped once and
      // twice, each with the rest of the bearer as it is.
      const encodings = [
        bearer,
        `%${hex}${rest}`,
        `%25${hex}${rest}`,
        `\\u00${hex}${rest}`,
        `\\\\u00${hex}${rest}`
      ]

      for (const stray of strays) {
        for (const encoded of encodings) {
          const text = `${stray}${encoded}`

          expect(textRepeatsSecret(text, [bearer]), text).toBe(true)
        }
      }
    }
  })
})

describe('constant-text shape checks (exactBodyKeys, exactQuery)', () => {
  const request = (query: string, json?: Schema.Json): EmulatedRequest => ({
    method: 'POST',
    path: '/x',
    params: {},
    query: new URLSearchParams(query),
    header: () => undefined,
    json,
    bytes: undefined
  })

  const reasonOf = (result: unknown): string => (isNotEmulated(result) ? result.reason : 'admitted')

  // A request key that carries text (here another credential) is never echoed into a reason.
  const foreign = '{"access_token":"synthetic-other-secret"}'

  it('exactBodyKeys answers the object or a constant reason', () => {
    expect(exactBodyKeys({ a: 1 }, 'the body', ['a'])).toEqual({ a: 1 })
    expect(exactBodyKeys({ a: 1, b: 2 }, 'the body', ['a'], ['b'])).toEqual({ a: 1, b: 2 })
    expect(reasonOf(exactBodyKeys({ a: 1, [foreign]: 2 }, 'the body', ['a']))).toBe(
      'the body has a key this route does not take'
    )
    expect(reasonOf(exactBodyKeys({}, 'the body', ['a']))).toBe(
      "the body without 'a' is not emulated"
    )
    expect(reasonOf(exactBodyKeys([foreign], 'the body', ['a']))).toBe(
      'the body must be a JSON object'
    )
  })

  it('exactQuery answers the values or a constant reason', () => {
    expect(exactQuery(request('a=1&b=2'), ['a'], ['b'])).toEqual({ a: '1', b: '2' })
    expect(reasonOf(exactQuery(request(`a=1&${encodeURIComponent(foreign)}=1`), ['a']))).toBe(
      'a query parameter this route does not take is not emulated'
    )
    expect(reasonOf(exactQuery(request('a=1&a=2'), ['a']))).toBe(
      'repeated query parameters are not emulated'
    )
    expect(reasonOf(exactQuery(request(''), ['a']))).toBe(
      'requests without query parameter a are not emulated on this route'
    )
  })

  it('exactQuery with repeatable lets only the listed keys repeat, leaving them out of the record', () => {
    const query = request('a=1&h=x&h=y')

    expect(exactQuery(query, ['a'], ['h'], { repeatable: ['h'] })).toEqual({ a: '1' })
    expect(query.query.getAll('h')).toEqual(['x', 'y'])
    expect(exactQuery(request('a=1'), ['a'], ['h'], { repeatable: ['h'] })).toEqual({ a: '1' })
    expect(reasonOf(exactQuery(request('a=1&a=2&h=x'), ['a'], ['h'], { repeatable: ['h'] }))).toBe(
      'repeated query parameters are not emulated'
    )
    expect(reasonOf(exactQuery(request('a=1&z=1'), ['a'], ['h'], { repeatable: ['h'] }))).toBe(
      'a query parameter this route does not take is not emulated'
    )
  })

  it('exactQuery with rawNames compares every raw parameter name with its plain name', () => {
    const raw = (query: string): EmulatedRequest => ({ ...request(query), rawQuery: query })
    const plain = 'the_name=https%3A%2F%2Fx.example.test%2Fa'
    const encoded = 'a query parameter name in any but its plain form is not emulated'

    // Values may be encoded; only names are compared raw.
    expect(exactQuery(raw(plain), ['the_name'], [], { rawNames: true })).toEqual({
      the_name: 'https://x.example.test/a'
    })
    expect(exactQuery(raw(''), [], ['the_name'], { rawNames: true })).toEqual({})

    for (const name of ['%74he_name', 'the%5Fname', 'the_nam%65', 'the_name%20', 'the+name']) {
      const query = plain.replace('the_name', name)

      // Without the option the decoded name is accepted (where it decodes to the route's name).
      if (!name.includes('+') && !name.endsWith('%20')) {
        expect(exactQuery(raw(query), ['the_name'])).toEqual({
          the_name: 'https://x.example.test/a'
        })
      }

      expect(reasonOf(exactQuery(raw(query), ['the_name'], [], { rawNames: true })), name).toMatch(
        /not emulated/
      )
    }

    expect(
      reasonOf(
        exactQuery(raw(plain.replace('the_name', '%74he_name')), ['the_name'], [], {
          rawNames: true
        })
      )
    ).toBe(encoded)
    // A request built without its raw query cannot prove its names plain: refused.
    expect(reasonOf(exactQuery(request(plain), ['the_name'], [], { rawNames: true }))).toBe(encoded)
  })

  it('the wrapper hands routes the raw query, never decoded', async () => {
    const seen: Array<string | undefined> = []

    const rawEcho = statefulRoute<State, undefined, string>(
      { ...digestEcho, path: '/raw' },
      'none',
      routed => {
        seen.push(routed.rawQuery)

        return ''
      },
      () => () => new Response('ok')
    )

    const api = await build([rawEcho], true)

    await api.fetch(
      get('/raw?%74he_name=a%20b#fragment', { authorization: 'Bearer synthetic-wrapper-secret' })
    )
    await api.fetch(get('/raw', { authorization: 'Bearer synthetic-wrapper-secret' }))

    expect(seen).toEqual(['%74he_name=a%20b', ''])
  })
})

describe('opt-in route variants, truncation faults, and constant refusals', () => {
  const variant = (name: string) => ({
    method: 'RPC',
    path: `https://api.example.test/rpc#${name}`,
    kind: 'connector' as const,
    write: false,
    caseIds: ['synthetic.case'],
    evidence: 'unverified' as const
  })

  const read = variant('read').path
  const bump = variant('bump').path

  /**
   * One JSON endpoint answering two manifest rows: `read` (two chunks, writes nothing) and `bump`
   * (two chunks; its commit writes once and would persist `minted-bump-0001`).
   */
  const rpc: StatefulRoute<State, undefined> = {
    method: 'POST',
    path: '/rpc',
    kind: 'connector',
    write: false,
    caseIds: ['synthetic.case'],
    evidence: 'unverified',
    variants: [variant('read'), variant('bump')],
    body: 'json',
    admit: request => {
      const name = isJsonObject(request.json) ? request.json['name'] : undefined

      const twoChunks = () => ({
        status: 200,
        headers: { 'content-type': 'text/plain' },
        chunks: ['one ', 'two']
      })

      switch (name) {
        case 'read':
          return { variant: read, plan: () => streamedCommit(twoChunks()) }
        case 'bump':
          return {
            variant: bump,
            plan: state =>
              state.writes > 0
                ? notEmulated('the synthetic counter moves once')
                : streamedCommit(
                    {
                      status: 200,
                      headers: { 'x-minted': 'minted-header-0001' },
                      chunks: ['bumped ', 'once']
                    },
                    () => {
                      state.writes += 1
                    },
                    ['minted-bump-0001']
                  )
          }
        case 'plain':
          return { variant: read, plan: () => () => new Response('plain') }
        case 'split':
          return {
            variant: read,
            plan: () =>
              streamedCommit({ status: 200, headers: {}, chunks: ['abc-split-', 'token-xyz'] })
          }
        case 'stray':
          return { variant: variant('stray').path, plan: () => () => new Response('stray') }
        default:
          return notEmulated('no synthetic name')
      }
    }
  }

  type Options = {
    readonly constantRefusals?: boolean
    readonly guardOutput?: boolean
    readonly guardAllHeaders?: boolean
    readonly uniqueJsonKeys?: boolean
  }

  const config = (
    routes: ReadonlyArray<StatefulRoute<State, undefined>>,
    options: Options
  ): StatefulEmulatorConfig<State, undefined> => ({
    routes,
    env: undefined,
    initial: { writes: 0 },
    buildSeed: () => ({ writes: 0 }),
    recordHeaders: [{ name: 'x-note', json: false }],
    failClosed: {
      unrecognised: 'synthetic: no route',
      unrecognisedAuthorization: 'synthetic: unrecognisable authorization'
    },
    constantRefusals: options.constantRefusals ?? true,
    guardOutput: options.guardOutput ?? false,
    guardAllHeaders: options.guardAllHeaders ?? false,
    uniqueJsonKeys: options.uniqueJsonKeys ?? false,
    clearRuntime: () => undefined,
    runtimeState: () => ({}),
    seedSummary: () => ({}),
    inputInvalid: (input, reason) => new Error(`${input}: ${reason}`)
  })

  const fakeCore = () => {
    let state = { writes: 0 }

    return async (dispatch: CoreDispatch<State>) => ({
      fetch: (request: Request) => Promise.resolve(dispatch(state, request)),
      baseUrl: 'http://core.invalid',
      snapshot: () => ({ ...state }),
      restore: (next: State) => {
        state = { ...next }

        return Promise.resolve()
      },
      close: () => Promise.resolve()
    })
  }

  /** The chunked wrapper (truncation faults) with constant refusals unless told otherwise. */
  const make = (
    options: Options = {},
    routes: ReadonlyArray<StatefulRoute<State, undefined>> = [rpc]
  ) => makeChunkedStatefulEmulator<State, undefined, unknown>(config(routes, options), fakeCore())

  const call = (
    api: { fetch: (request: Request) => Promise<Response> },
    name: string,
    send: { readonly bearer?: string; readonly headers?: Record<string, string> } = {}
  ) =>
    api.fetch(
      new Request('https://api.example.test/rpc', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${send.bearer ?? 'synthetic-wrapper-secret'}`,
          'content-type': 'application/json',
          'x-note': 'note',
          ...send.headers
        },
        body: JSON.stringify({ name })
      })
    )

  const post = (api: { fetch: (request: Request) => Promise<Response> }, body: string) =>
    api.fetch(
      new Request('https://api.example.test/rpc', {
        method: 'POST',
        headers: {
          authorization: 'Bearer synthetic-wrapper-secret',
          'content-type': 'application/json'
        },
        body
      })
    )

  it('variants are the manifest rows, ledger routes, and coverage rows', async () => {
    const api = await make()

    expect(routeManifest(rpc).map(row => `${row.method} ${row.path}`)).toEqual([
      `RPC ${read}`,
      `RPC ${bump}`
    ])

    await call(api, 'read')
    await call(api, 'read')
    await call(api, 'bump')
    await call(api, 'nothing')

    expect(api.ledger.entries().map(entry => [entry.route, entry.status])).toEqual([
      [read, 200],
      [read, 200],
      [bump, 200],
      ['/rpc', 400]
    ])
    expect(api.coverage().routes.map(row => [row.path, row.requests])).toEqual([
      [read, 2],
      [bump, 1]
    ])
  })

  it('refuses to build inconsistent variants or constant refusals without fail-closed', async () => {
    await expect(
      make({}, [{ ...rpc, variants: [{ ...variant('read'), evidence: 'verified' }] }])
    ).rejects.toThrow("must carry its route's evidence")
    await expect(
      make({}, [{ ...rpc, variants: [variant('read'), variant('read')] }])
    ).rejects.toThrow('repeats a route template or another variant path')
    await expect(make({}, [{ ...rpc, variants: [] }])).rejects.toThrow('empty variants list')

    for (const option of ['constantRefusals', 'guardAllHeaders', 'guardOutput'] as const) {
      await expect(build([echo], false, { [option]: true })).rejects.toThrow(
        `${option} needs fail-closed mode`
      )
    }
  })

  it('an admission naming no row of its route answers the 500 emulator error', async () => {
    const api = await make()
    const answer = await call(api, 'stray')

    expect(answer.status).toBe(500)
    expect(api.ledger.entries().at(-1)?.responseError).toBe(
      'the route admitted the request as no row of its manifest'
    )
  })

  it('truncates a streamed answer after its chunks, matched by route row', async () => {
    const api = await make()

    api.faults.add({ kind: 'truncate-after-chunks', chunks: 1, match: { route: read }, count: 1 })

    // The fault matches only the read row: a bump is answered whole.
    expect(await (await call(api, 'bump')).text()).toBe('bumped once')
    expect(await (await call(api, 'read')).text()).toBe('one ')
    expect(await (await call(api, 'read')).text()).toBe('one two')
    expect(api.ledger.entries().map(entry => entry.fault ?? null)).toEqual([
      null,
      'truncate-after-chunks',
      null
    ])
    expect(api.faults.list().map(fault => fault.applied)).toEqual([1])
  })

  it('a truncation that cannot apply answers 500 and is not used up', async () => {
    const api = await make()

    api.faults.add({ kind: 'truncate-after-chunks', chunks: 2, match: { route: read } })

    // A streamed answer of no more chunks, and an answer that is not streamed.
    expect((await call(api, 'read')).status).toBe(500)
    expect((await call(api, 'plain')).status).toBe(500)
    expect(api.faults.list().map(fault => fault.applied)).toEqual([0])
    expect(api.ledger.entries().map(entry => entry.responseError)).toEqual([
      expect.stringContaining('emulator fault cannot apply'),
      expect.stringContaining('emulator fault cannot apply')
    ])
  })

  it('a truncated writing row answers the prepared answer cut short and writes nothing', async () => {
    const api = await make()

    api.faults.add({ kind: 'truncate-after-chunks', chunks: 1, match: { route: bump }, count: 1 })

    expect(await (await call(api, 'bump')).text()).toBe('bumped ')
    expect(api.snapshot()).toEqual({ writes: 0 })
    expect(api.ledger.entries().at(-1)).toMatchObject({ fault: 'truncate-after-chunks' })

    // The fault is used up; the next bump commits (once) and is answered whole.
    expect(await (await call(api, 'bump')).text()).toBe('bumped once')
    expect(api.snapshot()).toEqual({ writes: 1 })
  })

  it('match.route must name a manifest row (an unknown route or a variant template refused)', async () => {
    const api = await make()

    for (const route of ['https://api.example.test/rpc#nothing', '/rpc']) {
      expect(() => api.faults.add({ kind: 'status', status: 503, match: { route } })).toThrow(
        'match.route must name a manifest row of this emulator'
      )

      const posted = await api.fetch(
        new Request('https://api.example.test/_emulate/faults', {
          method: 'POST',
          body: JSON.stringify({
            faults: [
              { kind: 'status', status: 503 },
              { kind: 'status', status: 503, match: { route } }
            ]
          })
        })
      )

      // A list is added whole or not at all.
      expect(posted.status).toBe(400)
      expect(await posted.text()).toContain('match.route must name a manifest row')
    }

    expect(api.faults.list()).toEqual([])
  })

  it('without chunkFaults, a truncation fault is invalid input (the earlier behaviour)', async () => {
    const api = await makeStatefulEmulator<State, undefined, unknown>(config([rpc], {}), fakeCore())

    // Parsed from JSON, as untyped host input would be.
    const truncation = JSON.parse('{ "kind": "truncate-after-chunks", "chunks": 1 }')

    expect(() => api.faults.add(truncation)).toThrow('fault')

    const posted = await api.fetch(
      new Request('https://api.example.test/_emulate/faults', {
        method: 'POST',
        body: JSON.stringify({ kind: 'truncate-after-chunks', chunks: 1 })
      })
    )

    expect(posted.status).toBe(400)
    expect(api.faults.list()).toEqual([])
  })

  it('constant refusals keep no request text; admitted requests are recorded', async () => {
    const api = await make()

    api.faults.add({ kind: 'status', status: 503 })

    // Refused by shape (admit), then by state (plan) after one admitted write.
    expect((await call(api, 'nothing')).status).toBe(400)
    expect(api.faults.list().map(fault => fault.applied)).toEqual([0])

    api.faults.clear()
    expect((await call(api, 'bump')).status).toBe(200)
    api.faults.add({ kind: 'status', status: 503 })
    expect((await call(api, 'bump')).status).toBe(400)
    expect(api.snapshot()).toEqual({ writes: 1 })
    expect(api.faults.list().map(fault => fault.applied)).toEqual([0])

    // The unused match-all fault still answers the next valid request.
    expect((await call(api, 'read')).status).toBe(503)

    const [byRequest, admitted, byState, faulted] = api.ledger.entries()

    for (const [refused, route, reason] of [
      [byRequest, '/rpc', 'no synthetic name'],
      [byState, bump, 'the synthetic counter moves once']
    ] as const) {
      expect(refused).toEqual({
        seq: expect.any(Number),
        method: 'POST',
        path: '/<unrecognised>',
        route,
        query: {},
        headers: {},
        status: 400,
        evidence: 'unverified',
        notEmulated: reason
      })
    }

    expect(admitted).toMatchObject({
      path: '/rpc',
      route: bump,
      headers: { 'x-note': 'note' },
      body: { name: 'bump' }
    })
    expect(faulted).toMatchObject({ route: read, status: 503, fault: 'status' })
  })

  /** A refusal row: a 400, the constant entry, nothing written, and the fault left unused. */
  const expectConstantRefusal = async (
    api: Awaited<ReturnType<typeof make>>,
    answer: Response,
    reason: string,
    secret: string
  ) => {
    const text = await answer.text()

    expect(answer.status).toBe(400)
    expect(JSON.parse(text)).toEqual({
      error: { type: 'not_emulated', message: `Not emulated: ${reason}` }
    })
    expect(text).not.toContain(secret)
    expect([...answer.headers.values()].join('\n')).not.toContain(secret)
    expect(api.ledger.entries().at(-1)).toEqual({
      seq: expect.any(Number),
      method: 'POST',
      path: '/<unrecognised>',
      route: '/rpc',
      query: {},
      headers: {},
      status: 400,
      evidence: 'unverified',
      notEmulated: reason
    })
    expect(api.snapshot()).toEqual({ writes: 0 })
    expect(api.faults.list().map(fault => fault.applied)).toEqual([0])

    const reads = await Promise.all(
      ['ledger', 'state', 'coverage', 'faults'].map(route =>
        api
          .fetch(new Request(`https://api.example.test/_emulate/${route}`))
          .then(response => response.text())
      )
    )

    expect(reads.join('\n')).not.toContain(secret)

    // The unused match-all fault still answers the next valid request.
    expect((await call(api, 'read')).status).toBe(503)
    expect(api.faults.list().map(fault => fault.applied)).toEqual([1])
  }

  it('guardOutput refuses a prepared answer or persisted text holding the bearer', async () => {
    for (const [name, bearer] of [
      ['bump', 'minted-bump-0001'],
      ['bump', 'minted-header-0001'],
      ['split', 'split-token'],
      ['read', 'synthetic-wrapper-secret']
    ] as const) {
      const api = await make({ guardOutput: true })

      api.faults.add({ kind: 'status', status: 503 })

      if (name === 'read') {
        // The answer holds no bearer: answered by the fault, as before.
        expect((await call(api, name, { bearer })).status).toBe(503)
        continue
      }

      const answer = await call(api, name, { bearer })

      await expectConstantRefusal(api, answer, 'the answer would repeat the credential', bearer)
    }
  })

  it('guardOutput takes only streamed commits; without it, answers are not checked', async () => {
    const guarded = await make({ guardOutput: true })

    expect((await call(guarded, 'plain')).status).toBe(500)
    expect(guarded.ledger.entries().at(-1)?.responseError).toBe('the route handler failed')

    const unguarded = await make()

    expect((await call(unguarded, 'bump', { bearer: 'minted-bump-0001' })).status).toBe(200)
  })

  it('guardAllHeaders refuses a repeat in any header name or value, raw or encoded', async () => {
    const secret = 'synthetic-wrapper-secret'

    const repeats: ReadonlyArray<Record<string, string>> = [
      { 'x-other': secret },
      { 'x-other': `prefix ${secret.replace('s', '%73')}` },
      { 'x-other': secret.replace('s', '\\u0073') },
      { [`x-${secret}`]: '1' }
    ]

    for (const headers of repeats) {
      const api = await make({ guardAllHeaders: true })

      api.faults.add({ kind: 'status', status: 503 })

      const answer = await call(api, 'bump', { headers })

      await expectConstantRefusal(api, answer, 'a request header repeats the credential', secret)
    }

    // Without the option, only recorded headers are checked (the earlier behaviour).
    const api = await make()

    expect((await call(api, 'bump', { headers: { 'x-other': secret } })).status).toBe(200)
  })

  it('uniqueJsonKeys refuses a body repeating a key, after unescaping, at any depth', async () => {
    for (const body of [
      '{"name":"read","name":"bump"}',
      '{"name":"read","n\\u0061me":"read"}',
      '{"name":"read","x":{"a":1,"a":2}}'
    ]) {
      const api = await make({ uniqueJsonKeys: true })

      api.faults.add({ kind: 'status', status: 503 })

      expect((await post(api, body)).status).toBe(400)
      expect(api.ledger.entries().at(-1)?.notEmulated).toBe(
        'a JSON body with a repeated key is not emulated'
      )
      expect(api.faults.list().map(fault => fault.applied)).toEqual([0])
    }

    const api = await make({ uniqueJsonKeys: true })

    // Equal keys in sibling objects, or inside strings, are no repeat.
    expect((await post(api, '{"name":"read","x":[{"a":1},{"a":2}],"y":"\\"name\\""}')).status).toBe(
      200
    )

    // Without the option, JSON.parse keeps the last value (the earlier behaviour).
    const lenient = await make()

    expect(await (await post(lenient, '{"name":"read","name":"bump"}')).text()).toBe('bumped once')
  })

  it('without constantRefusals, a fail-closed refusal keeps its recorded fields', async () => {
    const api = await make({ constantRefusals: false })

    await call(api, 'nothing')

    expect(api.ledger.entries().at(-1)).toMatchObject({
      path: '/rpc',
      route: '/rpc',
      headers: { 'x-note': 'note' },
      body: { name: 'nothing' },
      notEmulated: 'no synthetic name'
    })
  })
})

describe('match.route on an emulator without variants', () => {
  it('names a route template; an unknown route is rejected when the fault is added', async () => {
    const api = await build([echo, write], true)

    api.faults.add({ kind: 'status', status: 503, match: { route: '/notes/{id}' } })

    expect(() =>
      api.faults.add({ kind: 'status', status: 503, match: { route: '/nope' } })
    ).toThrow('match.route must name a manifest row of this emulator')

    const authorization = 'Bearer synthetic-wrapper-secret'

    expect((await api.fetch(get('/files/a', { authorization }))).status).toBe(200)

    const posted = await api.fetch(
      new Request('https://api.example.test/notes/1', {
        method: 'POST',
        headers: { authorization, 'content-type': 'application/json' },
        body: '{}'
      })
    )

    expect(posted.status).toBe(503)
    expect(api.faults.list().map(fault => fault.applied)).toEqual([1])
  })
})

describe('repeatsJsonKey', () => {
  it('compares keys after unescaping, per object, never inside strings', () => {
    expect(repeatsJsonKey('{"a":1,"a":2}')).toBe(true)
    expect(repeatsJsonKey('{"a":1,"\\u0061":2}')).toBe(true)
    expect(repeatsJsonKey('[{"a":{"b":1,"b":2}}]')).toBe(true)
    expect(repeatsJsonKey('{"a":{"a":1},"b":[{"a":1},{"a":2}]}')).toBe(false)
    expect(repeatsJsonKey('{"a":"\\"a\\":1,\\"a\\"","b":"{\\"a\\":2}"}')).toBe(false)
    expect(repeatsJsonKey('{"a\\\\":1,"a":2}')).toBe(false)
  })
})

describe('without fail-closed mode', () => {
  it('keeps the earlier behaviour: any bearer, unknown routes ledgered as sent', async () => {
    const api = await build([echo, write], false)

    expect((await api.fetch(get('/files/a', { authorization: 'Bearer x' }))).status).toBe(200)
    expect((await api.fetch(get('/nope?q=1', { authorization: 'Bearer x' }))).status).toBe(400)
    expect(api.ledger.entries().at(-1)).toMatchObject({
      path: '/nope',
      query: { q: '1' },
      notEmulated: 'no emulated route for this method and path'
    })
  })
})

/** A path-carried token (`<word>:<secret>`) whose secret part is guarded on its own too. */
const pathToken = 'synthetic:87654321'

const pathSecret = '87654321'

type ResolvedInput = { readonly id: string; readonly json: Schema.Json | undefined }

/** The path and header names each admission of `pathNote` saw. */
const pathNoteSeen: Array<{ readonly path: string; readonly headerNames: unknown }> = []

/** A route of the resolved-mode emulator: its plan echoes `echo` into a reason, else writes. */
const pathNote = statefulRoute<State, undefined, ResolvedInput>(
  {
    method: 'POST',
    path: '/t/{token}/notes/{id}',
    kind: 'connector',
    write: true,
    caseIds: ['synthetic.case'],
    evidence: 'unverified'
  },
  'json-or-empty',
  request => {
    pathNoteSeen.push({ path: request.path, headerNames: request.headerNames })

    return { id: request.params.id ?? '', json: request.json }
  },
  (state, input) => {
    const echoed = isJsonObject(input.json) ? input.json.echo : undefined

    if (Predicate.isString(echoed)) return notEmulated(`the plan saw ${echoed}`)

    return () => {
      state.writes += 1

      return Response.json({ id: input.id, json: input.json ?? null })
    }
  }
)

const pathNotePattern = /^\/t\/([a-z]+:([0-9A-Za-z]{8,}))\/notes\/([0-9A-Za-z]+)$/

/** Resolution of the path-token emulator: the token from its exact segment, `q` only. */
const resolvePathToken = (request: Request, url: URL): StatefulResolution<State, undefined> => {
  const matched = pathNotePattern.exec(url.pathname)

  if (matched === null || request.method !== 'POST') {
    return { kind: 'unrecognised', reason: 'synthetic: no path-token route' }
  }

  const [, token = '', secret = '', id = ''] = matched
  const secrets = [token, secret]
  const ledgerPath = `/t/<redacted>/notes/${id}`

  if ([...url.searchParams.keys()].some(key => key !== 'q')) {
    return {
      kind: 'refused',
      route: pathNote,
      ledgerPath,
      reason: 'synthetic: a query key this route does not take',
      secrets
    }
  }

  return {
    kind: 'route',
    route: pathNote,
    params: { id },
    ledgerPath,
    guardedPath: `/notes/${id}`,
    secrets
  }
}

/**
 * A resolved-mode, headerless emulator over a fake core that records the paths it is sent and,
 * like the real core, errors every body it answered once it is reset or closed, and answers its own
 * 503 without dispatching once it is closed.
 */
const buildResolved = async (
  extra: Partial<Omit<StatefulEmulatorConfig<State, undefined>, 'recordHeaders'>> = {}
) => {
  const corePaths: Array<string> = []
  const abortBodies: Array<() => void> = []

  const tracked = (response: Response): Response => {
    const source = response.body?.getReader()

    if (source === undefined) return response

    const body = new ReadableStream<Uint8Array>({
      start: controller => {
        abortBodies.push(() => controller.error(new Error('synthetic: the core aborted the body')))
      },
      pull: async controller => {
        const next = await source.read()

        if (next.done) controller.close()
        else controller.enqueue(next.value)
      }
    })

    return new Response(body, { status: response.status, headers: response.headers })
  }

  const abortAll = () => {
    for (const abort of abortBodies.splice(0)) abort()
  }

  const api = await makeHeaderlessStatefulEmulator<State, undefined, State>(
    {
      routes: [pathNote],
      env: undefined,
      initial: { writes: 0 },
      buildSeed: () => ({ writes: 0 }),
      resolveRequest: resolvePathToken,
      clearRuntime: () => undefined,
      runtimeState: () => ({}),
      seedSummary: () => ({}),
      inputInvalid: (input, reason) => new Error(`${input}: ${reason}`),
      ...extra
    },
    async dispatch => {
      let state = { writes: 0 }
      let closed = false

      return {
        fetch: request => {
          corePaths.push(request.url)

          if (closed) return Promise.resolve(Response.json({ error: 'closed' }, { status: 503 }))

          return Promise.resolve(tracked(dispatch(state, request)))
        },
        baseUrl: 'http://core.invalid',
        snapshot: () => ({ ...state }),
        restore: next => {
          abortAll()
          state = { ...next }

          return Promise.resolve()
        },
        close: () => {
          closed = true
          abortAll()

          return Promise.resolve()
        }
      }
    }
  )

  return { api, corePaths }
}

const postNote = (path: string, body?: string, contentType = 'application/json') =>
  new Request(`https://api.example.test${path}`, {
    method: 'POST',
    headers: body === undefined ? {} : { 'content-type': contentType },
    body: body ?? null
  })

/** Every text the emulator keeps or answers, for a leak check. */
const keptTexts = async (api: Awaited<ReturnType<typeof buildResolved>>['api']) => {
  const control = await Promise.all(
    ['ledger', 'state', 'coverage', 'faults'].map(path =>
      api.fetch(new Request(`https://api.example.test/_emulate/${path}`)).then(r => r.text())
    )
  )

  return [JSON.stringify([api.ledger.entries(), api.snapshot(), api.coverage()]), ...control]
}

describe('opt-in resolved mode (resolveRequest)', () => {
  it('refuses to build together with fail-closed mode or recorded headers', async () => {
    const resolveRequest = () => ({ kind: 'unrecognised', reason: 'x' }) as const

    await expect(build([echo], true, { resolveRequest })).rejects.toThrow(
      'resolveRequest (resolved mode) and failClosed exclude each other'
    )
    await expect(build([echo], false, { resolveRequest })).rejects.toThrow(
      'resolveRequest (resolved mode) records no request header (recordHeaders)'
    )
  })

  it('a resolution that throws answers the untagged 500 with the unhandled text', async () => {
    const resolveRequest = () => {
      throw new Error('synthetic resolution failure')
    }

    const errorTexts = { failed: 'x', closed: 'y', unhandled: 'Synthetic: unhandled.' }

    for (const [extra, message] of [
      [{ resolveRequest, errorTexts }, 'Synthetic: unhandled.'],
      [{ resolveRequest }, 'the emulator failed to handle the request']
    ] as const) {
      const { api } = await buildResolved(extra)
      const failed = await api.fetch(postNote(`/t/${pathToken}/notes/1`, '{}'))

      expect(failed.status).toBe(500)
      expect(failed.headers.get('x-emulator-evidence')).toBeNull()
      expect(await failed.json()).toEqual({ error: { message, type: 'emulator_error' } })
      expect(api.ledger.entries()).toEqual([])
    }
  })

  it('refuses a consumed or locked body as unreadable, ledgered, with no fault used', async () => {
    const consumed = postNote(`/t/${pathToken}/notes/1`, '{}')

    await consumed.text()

    const locked = postNote(`/t/${pathToken}/notes/1`, '{}')

    expect(locked.body?.getReader()).toBeDefined()

    for (const request of [consumed, locked]) {
      const { api } = await buildResolved()

      api.faults.add({ kind: 'status', status: 503, count: 1 })

      const refused = await api.fetch(request)

      expect(refused.status).toBe(400)
      expect(await refused.json()).toEqual({
        error: { type: 'not_emulated', message: 'Not emulated: the request body is unreadable' }
      })
      expect(api.ledger.entries()[0]).toMatchObject({
        path: '/t/<redacted>/notes/1',
        status: 400,
        notEmulated: 'the request body is unreadable'
      })
      expect(api.faults.list()[0]).toMatchObject({ applied: 0, remaining: 1 })
    }
  })

  it.each(['reset', 'close'] as const)(
    'fault answers and refusals are answered outside the core: readable after %s',
    async step => {
      const { api } = await buildResolved()

      api.faults.add({ kind: 'status', status: 503, count: 1 })

      const faulted = await api.fetch(postNote(`/t/${pathToken}/notes/1`, '{}'))
      const refused = await api.fetch(postNote(`/t/${pathToken}/notes/1`, '{"echo":"plain"}'))
      const committed = await api.fetch(postNote(`/t/${pathToken}/notes/2`, '{}'))

      await (step === 'reset' ? api.reset() : api.close())

      expect(await faulted.json()).toEqual({
        error: { type: 'emulator_fault', message: 'Emulator fault: status 503.' }
      })
      expect(await refused.json()).toEqual({
        error: { type: 'not_emulated', message: 'Not emulated: the plan saw plain' }
      })
      // The commit's answer is the core's own: the core's lifecycle applies to it.
      await expect(committed.text()).rejects.toThrow('synthetic: the core aborted the body')
    }
  )

  it('reads the body once: a body repeat consumes it, a query repeat does not', async () => {
    const { api } = await buildResolved()
    const repeating = postNote(`/t/${pathToken}/notes/1`, `{"a":"${pathSecret}"}`)

    expect((await api.fetch(repeating)).status).toBe(400)
    expect(repeating.bodyUsed).toBe(true)
    expect((await api.fetch(repeating)).status).toBe(400)

    const queried = postNote(`/t/${pathToken}/notes/1?q=${pathSecret}`, '{}')

    expect((await api.fetch(queried)).status).toBe(400)
    expect(queried.bodyUsed).toBe(false)
    expect(api.ledger.entries().map(entry => entry.notEmulated)).toEqual([
      'the request body repeats the credential',
      'the request body is unreadable',
      'the query repeats the credential'
    ])
  })

  it('a core that answers without dispatching (closed meanwhile) gives the 500', async () => {
    const { api } = await buildResolved()
    const pending = api.fetch(postNote(`/t/${pathToken}/notes/1`, '{}'))

    await api.close()

    const failed = await pending

    expect(failed.status).toBe(500)
    expect(failed.headers.get('x-emulator-evidence')).toBe('unverified')
    expect(await failed.json()).toEqual({
      error: { message: 'the emulator could not build the response', type: 'emulator_error' }
    })
    expect(api.ledger.entries()[0]).toMatchObject({
      status: 500,
      responseError: 'the route handler answered no eligibility verdict'
    })
    expect(api.snapshot()).toEqual({ writes: 0 })
  })

  it('routes and header rules read the content type only', async () => {
    const seen: Array<ReadonlyArray<string | undefined>> = []

    const { api } = await buildResolved({
      requestProblem: header => {
        seen.push([header('content-type'), header('x-note'), header('authorization')])

        return undefined
      }
    })

    const request = new Request(`https://api.example.test/t/${pathToken}/notes/1`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-note': pathSecret, authorization: 'x' },
      body: '{}'
    })

    expect((await api.fetch(request)).status).toBe(200)
    expect(seen).toEqual([['application/json', undefined, undefined]])
  })

  it('a plan reason that cannot be percent-encoded answers the handler-failure 500', async () => {
    const { api } = await buildResolved()

    api.faults.add({ kind: 'status', status: 503, count: 1 })

    // An unpaired surrogate the plan echoes into its reason.
    const failed = await api.fetch(postNote(`/t/${pathToken}/notes/1`, '{"echo":"\\ud800"}'))

    expect(failed.status).toBe(500)
    expect(failed.headers.get('x-emulator-evidence')).toBe('unverified')
    expect(await failed.json()).toEqual({
      error: { message: 'the emulator could not build the response', type: 'emulator_error' }
    })
    expect(api.ledger.entries()[0]).toMatchObject({
      status: 500,
      responseError: 'the route handler failed'
    })
    expect(api.ledger.entries()[0]?.notEmulated).toBeUndefined()
    expect(api.faults.list()[0]).toMatchObject({ applied: 0, remaining: 1 })
  })

  it('ledgers an unrecognised request with constant text only, the method as sent', async () => {
    const { api } = await buildResolved()

    api.faults.add({ kind: 'status', status: 503, count: 1 })

    for (const [method, path] of [
      ['GET', `/t/${pathToken}/notes/1?q=${pathToken}`],
      ['POST', `/t/${encodeURIComponent(pathToken)}/notes/1`],
      ['patch', `/t/${pathToken}/notes/1`]
    ] as const) {
      const response = await api.fetch(
        new Request(`https://api.example.test${path}`, {
          method,
          body: method === 'GET' ? null : pathToken
        })
      )

      expect(response.status).toBe(400)
      expect(await response.text()).not.toContain(pathSecret)
    }

    expect(api.ledger.entries().map(entry => entry.method)).toEqual(['GET', 'POST', '<other>'])
    expect(api.ledger.entries()[0]).toEqual({
      seq: 1,
      method: 'GET',
      path: '/<unrecognised>',
      query: {},
      status: 400,
      evidence: 'unknown-route',
      notEmulated: 'synthetic: no path-token route'
    })
    expect(api.faults.list()[0]).toMatchObject({ applied: 0, remaining: 1 })
    expect((await keptTexts(api)).join('\n')).not.toContain(pathSecret)
  })

  it('a refused resolution answers before the body is read, its fields scrubbed', async () => {
    const { api } = await buildResolved()

    const response = await api.fetch(
      postNote(`/t/${pathToken}/notes/1?x=${pathSecret}`, `{"a":"${pathToken}"}`)
    )

    expect(response.status).toBe(400)
    expect(response.headers.get('x-emulator-evidence')).toBe('unverified')
    expect(api.ledger.entries()).toEqual([
      {
        seq: 1,
        method: 'POST',
        path: '/t/<redacted>/notes/1',
        route: '/t/{token}/notes/{id}',
        query: { x: '<redacted>' },
        status: 400,
        evidence: 'unverified',
        notEmulated: 'synthetic: a query key this route does not take'
      }
    ])
  })

  it.each([
    ['the query, raw', `?q=${pathSecret}`, '1', undefined, 'the query repeats the credential'],
    [
      'the query, percent-encoded',
      `?q=${encodeURIComponent(pathToken)}`,
      '1',
      undefined,
      'the query repeats the credential'
    ],
    ['the guarded path', '', pathSecret, undefined, 'the request path repeats the credential'],
    ['a body value', '', '1', `{"a":"x ${pathSecret}"}`, 'the request body repeats the credential'],
    [
      'a JSON-escaped body value',
      '',
      '1',
      `{"a":"${pathSecret.slice(0, -1)}\\u0031"}`,
      'the request body repeats the credential'
    ],
    ['a body key', '', '1', `{"${pathSecret}":1}`, 'the request body repeats the credential'],
    [
      'an exponent-notation number',
      '',
      '1',
      '{"a":8.7654321e7}',
      'the request body repeats the credential'
    ],
    [
      'a percent-encoded body',
      '',
      '1',
      // Every digit percent-encoded: the raw text holds no digit of the secret.
      `{"a":"${pathSecret.replace(/[0-9]/g, digit => `%3${digit}`)}"}`,
      'the request body repeats the credential'
    ]
  ] as const)(
    'refuses a repeat in %s, keeping no body, no fault used, nothing written',
    async (_label, query, id, body, reason) => {
      const { api } = await buildResolved()

      api.faults.add({ kind: 'status', status: 503, count: 1 })

      const response = await api.fetch(postNote(`/t/${pathToken}/notes/${id}${query}`, body))

      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({
        error: { type: 'not_emulated', message: `Not emulated: ${reason}` }
      })
      expect(api.ledger.entries()[0]).toMatchObject({
        method: 'POST',
        route: '/t/{token}/notes/{id}',
        notEmulated: reason
      })
      expect(api.ledger.entries()[0]?.body).toBeUndefined()
      expect(api.faults.list()[0]).toMatchObject({ applied: 0, remaining: 1 })
      expect(api.snapshot()).toEqual({ writes: 0 })
      expect((await keptTexts(api)).join('\n')).not.toContain(pathSecret)
    }
  )

  it('scrubs plan-time reasons; faults match, and the core sees, the ledgered path', async () => {
    const { api, corePaths } = await buildResolved()

    pathNoteSeen.length = 0

    const echoed = await api.fetch(postNote(`/t/${pathToken}/notes/1`, '{"echo":"plain"}'))

    expect(await echoed.json()).toEqual({
      error: { type: 'not_emulated', message: 'Not emulated: the plan saw plain' }
    })

    api.faults.add({ kind: 'status', status: 502, match: { path: `/t/${pathToken}/*` } })
    api.faults.add({ kind: 'status', status: 503, match: { path: '/t/<redacted>/notes/*' } })

    const faulted = await api.fetch(postNote(`/t/${pathToken}/notes/2`, '{}'))

    expect(faulted.status).toBe(503)
    expect(api.faults.list().map(fault => fault.applied)).toEqual([0, 1])
    expect(api.snapshot()).toEqual({ writes: 0 })

    api.faults.clear()

    const written = await api.fetch(postNote(`/t/${pathToken}/notes/3`, '{"n":1}'))

    expect(await written.json()).toEqual({ id: '3', json: { n: 1 } })
    expect(api.snapshot()).toEqual({ writes: 1 })
    expect(api.ledger.entries().map(entry => entry.path)).toEqual([
      '/t/<redacted>/notes/1',
      '/t/<redacted>/notes/2',
      '/t/<redacted>/notes/3'
    ])
    expect(corePaths.join('\n')).not.toContain(pathSecret)
    expect(corePaths).toHaveLength(3)

    // Routes see the ledgered path and no header names, never the path-carried credential.
    expect(pathNoteSeen).toEqual([
      { path: '/t/<redacted>/notes/1', headerNames: [] },
      { path: '/t/<redacted>/notes/2', headerNames: [] },
      { path: '/t/<redacted>/notes/3', headerNames: [] }
    ])
  })

  it('records the query as sent (credential-named keys redacted), never parsed', async () => {
    const { api } = await buildResolved()

    await api.fetch(postNote(`/t/${pathToken}/notes/1?q={ "a" : 1 }`, '{}'))
    await api.fetch(postNote(`/t/${pathToken}/notes/1?access_token=x`, '{}'))

    expect(api.ledger.entries().map(entry => entry.query)).toEqual([
      { q: '{ "a" : 1 }' },
      { access_token: '<redacted>' }
    ])
  })
})

describe('opt-in json-or-empty bodies, headerless ledgers, and error texts', () => {
  const optional = statefulRoute<State, undefined, Schema.Json | undefined>(
    { ...write, path: '/optional/{id}', params: { id: /^[0-9]+$/ } },
    'json-or-empty',
    request => request.json,
    (_state, json) => () => Response.json({ json: json ?? 'none' })
  )

  const authorization = 'Bearer synthetic-wrapper-secret'

  const post = (body: string | undefined, contentType?: string) => {
    const headers = new Headers({ authorization })

    if (contentType !== undefined) headers.set('content-type', contentType)

    return new Request('https://api.example.test/optional/1', {
      method: 'POST',
      headers,
      body: body ?? null
    })
  }

  it('takes JSON of any media type or no body; anything else is not JSON', async () => {
    const api = await build([optional], false)

    expect(await (await api.fetch(post(undefined))).json()).toEqual({ json: 'none' })
    expect(await (await api.fetch(post('{"a":1}', 'text/plain'))).json()).toEqual({
      json: { a: 1 }
    })

    const refused = await api.fetch(post('a=1', 'application/x-www-form-urlencoded'))

    expect(await refused.json()).toEqual({
      error: { type: 'not_emulated', message: 'Not emulated: the request body is not JSON' }
    })

    await api.fetch(post('{"access_token":"x","a":1}', 'application/json'))

    expect(api.ledger.entries().map(entry => entry.body)).toEqual([
      undefined,
      { a: 1 },
      undefined,
      { access_token: '<redacted>', a: 1 }
    ])
  })

  it('a headerless ledger carries no headers field; the default ledger keeps it', async () => {
    const { api } = await buildResolved()

    await api.fetch(postNote(`/t/${pathToken}/notes/1`, '{}'))

    const ledger = await (
      await api.fetch(new Request('https://api.example.test/_emulate/ledger'))
    ).text()

    expect(api.ledger.entries()[0]).not.toHaveProperty('headers')
    expect(ledger).not.toContain('"headers"')

    const withHeaders = await build([optional], false)

    await withHeaders.fetch(post(undefined))

    expect(withHeaders.ledger.entries()[0]).toHaveProperty('headers', {})
  })

  it('answers recovery errors with the configured texts, the defaults otherwise', async () => {
    const throwing = statefulRoute<State, undefined, string>(
      { ...write, path: '/throws/{id}', params: { id: /^[0-9]+$/ } },
      'json-or-empty',
      () => 'x',
      () => () => {
        throw new Error('synthetic failure')
      }
    )

    const errorTexts = {
      failed: 'Synthetic: failed.',
      closed: 'Synthetic: closed.',
      unhandled: 'x'
    }

    const failing = new Request('https://api.example.test/throws/1', {
      method: 'POST',
      headers: { authorization }
    })

    for (const [api, texts] of [
      [await build([throwing], false, { errorTexts }), errorTexts],
      [await build([throwing], false), undefined]
    ] as const) {
      const failed = await api.fetch(failing.clone())

      expect(failed.status).toBe(500)
      expect(await failed.json()).toEqual({
        error: {
          message: texts?.failed ?? 'the emulator could not build the response',
          type: 'emulator_error'
        }
      })
      expect(api.ledger.entries()[0]).toMatchObject({ responseError: 'the route handler failed' })

      await api.close()

      expect(await (await api.fetch(failing.clone())).json()).toEqual({
        error: { message: texts?.closed ?? 'the emulator is closed', type: 'emulator_error' }
      })
    }
  })
})
