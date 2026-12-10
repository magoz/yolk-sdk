import { Effect, Layer, Result } from 'effect'
import type * as Schema from 'effect/Schema'
import { Base64Url } from 'effect/encoding'
import { HttpClient, HttpClientResponse, type HttpClientRequest } from 'effect/http'
import { describe, expect, it } from '@effect/vitest'
import {
  GoogleAiPlanCredential,
  ParsedGoogleAiPlanAuthorizationCode,
  exchangeGoogleAiPlanAuthorizationCode,
  googleAiPlanDpopProof,
  googleAiPlanQuotaScope,
  googleAiPlanRedirectUri,
  googleAiPlanScopes,
  googleAiPlanTokenEndpoint,
  googleAiPlanUserAgent,
  makeGoogleAiPlanAuthorizationUrl,
  makeGoogleAiPlanDpopKey,
  parseGoogleAiPlanAuthorizationCode,
  refreshGoogleAiPlanToken,
  type GoogleAiPlanDpopKey
} from '../../../src/providers/google/ai-plan.ts'

// Fake client; hosts supply Google's allowlisted one.
const client = { clientId: 'client-1.apps.example', clientSecret: 'client-secret' }

const googleAiPlanClientId = client.clientId

type Captured = Array<HttpClientRequest.HttpClientRequest>

const httpLayer = (responses: ReadonlyArray<Response>, captured: Captured) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(request =>
      Effect.sync(() => {
        const response = responses[captured.length] ?? new Response('', { status: 500 })
        captured.push(request)

        return HttpClientResponse.fromWeb(request, response)
      })
    )
  )

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    ...init,
    headers: { 'content-type': 'application/json', ...init.headers }
  })

const formOf = (request: HttpClientRequest.HttpClientRequest | undefined) => {
  const body = request?.body

  if (body?._tag !== 'Uint8Array') return expect.fail('Expected a form body')

  return Object.fromEntries(new URLSearchParams(new TextDecoder().decode(body.body)))
}

const decodeSegment = (segment: string | undefined) =>
  JSON.parse(Result.getOrElse(Base64Url.decodeString(segment ?? ''), () => 'null'))

const proofClaims = (request: HttpClientRequest.HttpClientRequest | undefined) =>
  decodeSegment(request?.headers['dpop']?.split('.')[1])

const idToken = (claims: Schema.JsonObject) => `e30.${Base64Url.encode(JSON.stringify(claims))}.sig`

const credential = (key: GoogleAiPlanDpopKey, dpopNonce?: string) =>
  new GoogleAiPlanCredential({
    accessToken: 'old-access',
    refreshToken: 'refresh-1',
    expiresAt: 0,
    subject: 'sub-1',
    email: 'owner@example.com',
    dpopKey: key,
    dpopNonce
  })

describe('Google AI plan OAuth helpers', () => {
  it('builds a PKCE authorization URL for the loopback callback', () => {
    const url = new URL(
      makeGoogleAiPlanAuthorizationUrl({
        client,
        codeChallenge: 'challenge',
        state: 'state',
        nonce: 'n'
      })
    )

    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: googleAiPlanClientId,
      redirect_uri: googleAiPlanRedirectUri,
      response_type: 'code',
      scope: googleAiPlanScopes,
      access_type: 'offline',
      code_challenge: 'challenge',
      code_challenge_method: 'S256',
      state: 'state',
      nonce: 'n'
    })

    expect(
      new URL(
        makeGoogleAiPlanAuthorizationUrl({
          client,
          codeChallenge: 'c',
          state: 's',
          nonce: 'n',
          consent: true
        })
      ).searchParams.get('prompt')
    ).toBe('consent')
  })

  it('parses the pasted callback URL, its query or a bare code', () => {
    expect(
      parseGoogleAiPlanAuthorizationCode(
        `${googleAiPlanRedirectUri}?state=s1&code=4/abc&scope=${encodeURIComponent(googleAiPlanScopes)}`
      )
    ).toEqual(ParsedGoogleAiPlanAuthorizationCode.Code({ code: '4/abc', state: 's1' }))
    expect(parseGoogleAiPlanAuthorizationCode('code=c2&state=s2')).toEqual(
      ParsedGoogleAiPlanAuthorizationCode.Code({ code: 'c2', state: 's2' })
    )
    expect(parseGoogleAiPlanAuthorizationCode(' c3 ')).toEqual(
      ParsedGoogleAiPlanAuthorizationCode.Code({ code: 'c3', state: undefined })
    )
    expect(
      parseGoogleAiPlanAuthorizationCode(`${googleAiPlanRedirectUri}?error=access_denied&state=s`)
    ).toEqual(ParsedGoogleAiPlanAuthorizationCode.Denied({ error: 'access_denied' }))
    expect(
      parseGoogleAiPlanAuthorizationCode('https://attacker.example/oauth2callback?code=x')
    ).toBeUndefined()
    expect(parseGoogleAiPlanAuthorizationCode('  ')).toBeUndefined()
  })

  it('names the harness with a plain semver', () => {
    expect(googleAiPlanUserAgent('opencode', '2.5.1')).toBe('opencode/2.5.1')
    expect(googleAiPlanUserAgent('opencode', 'dev')).toBe('opencode/0.0.0')
  })

  it.effect('signs a DPoP proof the public key verifies, without the private member', () =>
    Effect.gen(function* () {
      const key = yield* makeGoogleAiPlanDpopKey
      expect(Object.keys(key).sort()).toEqual(['crv', 'd', 'kty', 'x', 'y'])

      const proof = yield* googleAiPlanDpopProof({
        key,
        url: `${googleAiPlanTokenEndpoint}?ignored=1`,
        jti: 'jti-1',
        iat: 1700000000,
        nonce: 'nonce-1'
      })

      const [header, claims, signature] = proof.split('.')
      expect(decodeSegment(header)).toEqual({
        typ: 'dpop+jwt',
        alg: 'ES256',
        jwk: { kty: 'EC', crv: 'P-256', x: key.x, y: key.y }
      })
      expect(decodeSegment(claims)).toEqual({
        jti: 'jti-1',
        htm: 'POST',
        htu: googleAiPlanTokenEndpoint,
        iat: 1700000000,
        nonce: 'nonce-1'
      })

      const publicKey = yield* Effect.promise(() =>
        crypto.subtle.importKey(
          'jwk',
          { kty: 'EC', crv: 'P-256', x: key.x, y: key.y },
          { name: 'ECDSA', namedCurve: 'P-256' },
          false,
          ['verify']
        )
      )

      const bytes = Result.getOrElse(Base64Url.decode(signature ?? ''), () => new Uint8Array())

      const verified = yield* Effect.promise(() =>
        crypto.subtle.verify(
          { name: 'ECDSA', hash: 'SHA-256' },
          publicKey,
          new Uint8Array(bytes),
          new TextEncoder().encode(`${header}.${claims}`)
        )
      )

      expect(verified).toBe(true)
    })
  )

  it.effect('retries a refresh with the nonce Google asks for and keeps it', () =>
    Effect.gen(function* () {
      const key = yield* makeGoogleAiPlanDpopKey
      const captured: Captured = []

      const refreshed = yield* refreshGoogleAiPlanToken(credential(key), client).pipe(
        Effect.provide(
          httpLayer(
            [
              json({ error: 'use_dpop_nonce' }, { status: 400, headers: { 'dpop-nonce': 'N1' } }),
              json({ access_token: 'new-access', expires_in: 3600 })
            ],
            captured
          )
        )
      )

      expect(captured).toHaveLength(2)
      expect(proofClaims(captured[0]).nonce).toBeUndefined()
      expect(proofClaims(captured[1]).nonce).toBe('N1')
      expect(formOf(captured[1])).toMatchObject({
        grant_type: 'refresh_token',
        refresh_token: 'refresh-1',
        client_id: googleAiPlanClientId,
        client_secret: 'client-secret'
      })
      expect(refreshed).toMatchObject({
        accessToken: 'new-access',
        refreshToken: 'refresh-1',
        subject: 'sub-1',
        email: 'owner@example.com',
        dpopNonce: 'N1'
      })
    })
  )

  it.effect('re-signs a proof with the server time when the clock is ahead of Google', () =>
    Effect.gen(function* () {
      const key = yield* makeGoogleAiPlanDpopKey
      const captured: Captured = []

      yield* refreshGoogleAiPlanToken(credential(key, 'N0'), client).pipe(
        Effect.provide(
          httpLayer(
            [
              json(
                { error: 'invalid_dpop_proof' },
                { status: 400, headers: { date: 'Thu, 10 Dec 2026 06:00:00 GMT' } }
              ),
              json({ access_token: 'new-access', expires_in: 3600 })
            ],
            captured
          )
        )
      )

      expect(captured).toHaveLength(2)
      expect(proofClaims(captured[1]).iat).toBe(Date.parse('2026-12-10T06:00:00Z') / 1000)
      expect(proofClaims(captured[1]).nonce).toBe('N0')
      expect(proofClaims(captured[1]).jti).not.toBe(proofClaims(captured[0]).jti)
    })
  )

  it.effect('fails invalid_grant when the user must sign in again', () =>
    Effect.gen(function* () {
      const key = yield* makeGoogleAiPlanDpopKey

      const error = yield* refreshGoogleAiPlanToken(credential(key, 'N0'), client).pipe(
        Effect.provide(httpLayer([json({ error: 'invalid_grant' }, { status: 400 })], [])),
        Effect.flip
      )

      expect(error.reason).toBe('invalid_grant')
    })
  )

  it.effect('exchanges a code, checks the identity, then refreshes once', () =>
    Effect.gen(function* () {
      const key = yield* makeGoogleAiPlanDpopKey
      const captured: Captured = []

      const tokens = {
        access_token: 'first-access',
        refresh_token: 'refresh-1',
        expires_in: 3600,
        scope: `openid email ${googleAiPlanQuotaScope}`,
        id_token: idToken({
          iss: 'https://accounts.google.com',
          aud: googleAiPlanClientId,
          exp: Math.floor(Date.now() / 1000) + 3600,
          sub: 'sub-1',
          email: 'owner@example.com',
          nonce: 'nonce-1'
        })
      }

      const signedIn = yield* exchangeGoogleAiPlanAuthorizationCode({
        client,
        code: 'code-1',
        codeVerifier: 'verifier',
        nonce: 'nonce-1',
        dpopKey: key
      }).pipe(
        Effect.provide(
          httpLayer(
            [
              json(tokens, { headers: { 'dpop-nonce': 'N1' } }),
              json({ access_token: 'second-access', expires_in: 3600 })
            ],
            captured
          )
        )
      )

      expect(formOf(captured[0])).toMatchObject({
        grant_type: 'authorization_code',
        code: 'code-1',
        code_verifier: 'verifier',
        redirect_uri: googleAiPlanRedirectUri
      })

      // Google derives the exchange proof's jti from the single-use code.
      const codeDigest = yield* Effect.promise(() =>
        crypto.subtle.digest('SHA-256', new TextEncoder().encode('code-1'))
      )

      expect(proofClaims(captured[0]).jti).toBe(Base64Url.encode(new Uint8Array(codeDigest)))
      expect(proofClaims(captured[1]).nonce).toBe('N1')
      expect(signedIn).toMatchObject({
        accessToken: 'second-access',
        subject: 'sub-1',
        email: 'owner@example.com'
      })

      const wrongNonce = yield* exchangeGoogleAiPlanAuthorizationCode({
        client,
        code: 'code-1',
        codeVerifier: 'verifier',
        nonce: 'other',
        dpopKey: key
      }).pipe(Effect.provide(httpLayer([json(tokens)], [])), Effect.flip)

      expect(wrongNonce.reason).toBe('invalid_identity')

      const noRefresh = yield* exchangeGoogleAiPlanAuthorizationCode({
        client,
        code: 'code-1',
        codeVerifier: 'verifier',
        nonce: 'nonce-1',
        dpopKey: key
      }).pipe(
        Effect.provide(httpLayer([json({ ...tokens, refresh_token: undefined })], [])),
        Effect.flip
      )

      expect(noRefresh.reason).toBe('missing_refresh_token')
    })
  )
})
