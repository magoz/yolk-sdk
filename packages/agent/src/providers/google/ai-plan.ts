import { Clock, Data, Effect, Option, Result } from 'effect'
import { Base64Url } from 'effect/encoding'
import * as Schema from 'effect/Schema'
import { HttpClient, HttpClientRequest } from 'effect/http'
import { OAuthAccessToken } from '@yolk-sdk/agent/oauth'

/**
 * Google AI plan sign-in (Google AI Ultra): an OAuth Desktop client Google allowlisted for the
 * plan, with PKCE, a loopback redirect the host reads back from the user (paste the callback URL),
 * and refresh tokens bound to a device key with DPoP (RFC 9449). Usage counts against the plan's
 * per-user quota.
 */
export const googleAiPlanProviderId = 'google-ai-plan'

/**
 * The allowlisted OAuth client, host-supplied: Google allowlists each harness's own client, and
 * the host must use one only as Google's terms permit. A Desktop client's secret is not
 * confidential (RFC 8252), but Google's token endpoint requires it.
 */
export const GoogleAiPlanClient = Schema.Struct({
  clientId: Schema.NonEmptyString,
  clientSecret: Schema.NonEmptyString
})

export type GoogleAiPlanClient = typeof GoogleAiPlanClient.Type

export const googleAiPlanAuthorizeUrl = 'https://accounts.google.com/o/oauth2/v2/auth'

export const googleAiPlanTokenEndpoint = 'https://oauth2.googleapis.com/token'

export const googleAiPlanRevokeEndpoint = 'https://oauth2.googleapis.com/revoke'

/** Desktop clients accept any loopback port; nothing listens there, the user pastes the URL. */
export const googleAiPlanRedirectUri = 'http://127.0.0.1:8085/oauth2callback'

export const googleAiPlanQuotaScope =
  'https://www.googleapis.com/auth/generative-language.peruserquota'

export const googleAiPlanScopes = `openid email profile ${googleAiPlanQuotaScope}`

export const googleAiPlanBaseUrl = 'https://generativelanguage.googleapis.com/v1beta'

/** The Interactions endpoint that charges the signed-in user's plan instead of a project. */
export const googleAiPlanInteractionsUrl = `${googleAiPlanBaseUrl}/interactions:createPerUserQuota`

export const googleAiPlanRefreshBufferMs = 5 * 60 * 1000

/** Google's guide to using the plan in other apps, for host error copy. */
export const googleAiPlanGuideUrl = 'https://ai.dev/connect'

/** Where a Google account upgrades to an eligible plan, for host error copy. */
export const googleAiPlanUpgradeUrl = 'https://ai.dev/ultra'

/** Plan requests follow Google's Unpaid Services Terms; hosts show this before sign-in. */
export const googleAiPlanTermsNotice =
  "Requests on your Google AI Ultra plan follow Google's Unpaid Services Terms: Google logs " +
  'prompts, code and responses to improve its models, including through human review. ' +
  'https://ai.google.dev/gemini-api/terms#unpaid-services'

/** A private P-256 device key as a JWK, stored with the credential whose refresh token it binds. */
export const GoogleAiPlanDpopKey = Schema.Struct({
  kty: Schema.Literal('EC'),
  crv: Schema.Literal('P-256'),
  x: Schema.String,
  y: Schema.String,
  d: Schema.String
})

export type GoogleAiPlanDpopKey = typeof GoogleAiPlanDpopKey.Type

/**
 * A signed-in plan account. `subject` is Google's stable account id (`sub`). The refresh token is
 * usable only with `dpopKey`; `dpopNonce` is the token endpoint's latest nonce.
 */
export class GoogleAiPlanCredential extends Schema.Class<GoogleAiPlanCredential>(
  'GoogleAiPlanCredential'
)({
  accessToken: Schema.String,
  refreshToken: Schema.String,
  expiresAt: Schema.Number,
  subject: Schema.String,
  email: Schema.optional(Schema.String),
  dpopKey: GoogleAiPlanDpopKey,
  dpopNonce: Schema.optional(Schema.String)
}) {}

export const GoogleAiPlanOAuthErrorReason = Schema.Literals([
  'invalid_request',
  'state_mismatch',
  'request_failed',
  'http_error',
  'invalid_response',
  /** Google sends a refresh token only with fresh consent: authorize again with `consent`. */
  'missing_refresh_token',
  'missing_quota_scope',
  'invalid_identity',
  /** The refresh token was revoked or expired: the user signs in again. */
  'invalid_grant',
  'crypto_failed'
])

export type GoogleAiPlanOAuthErrorReason = typeof GoogleAiPlanOAuthErrorReason.Type

export class GoogleAiPlanOAuthError extends Schema.TaggedError<GoogleAiPlanOAuthError>()(
  'GoogleAiPlanOAuthError',
  {
    reason: GoogleAiPlanOAuthErrorReason,
    message: Schema.String,
    status: Schema.optional(Schema.Number)
  }
) {}

const oauthError = (reason: GoogleAiPlanOAuthErrorReason, message: string, status?: number) =>
  new GoogleAiPlanOAuthError(
    status === undefined ? { reason, message } : { reason, message, status }
  )

export const makeGoogleAiPlanAuthorizationUrl = (input: {
  readonly client: GoogleAiPlanClient
  readonly codeChallenge: string
  readonly state: string
  /** Echoed in the ID token; `exchangeGoogleAiPlanAuthorizationCode` checks it. */
  readonly nonce: string
  /**
   * Ask for consent again. Google's guidance: omit it, unless the last sign-in came back without a
   * refresh token (`missing_refresh_token`).
   */
  readonly consent?: boolean
}) => {
  const url = new URL(googleAiPlanAuthorizeUrl)
  url.searchParams.set('client_id', input.client.clientId)
  url.searchParams.set('redirect_uri', googleAiPlanRedirectUri)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('scope', googleAiPlanScopes)
  url.searchParams.set('access_type', 'offline')
  url.searchParams.set('code_challenge', input.codeChallenge)
  url.searchParams.set('code_challenge_method', 'S256')
  url.searchParams.set('state', input.state)
  url.searchParams.set('nonce', input.nonce)

  if (input.consent === true) {
    url.searchParams.set('prompt', 'consent')
  }

  return url.toString()
}

export type ParsedGoogleAiPlanAuthorizationCode = Data.TaggedEnum<{
  Code: { readonly code: string; readonly state: string | undefined }
  /** Google redirected with `error` (`access_denied` when the user cancelled). */
  Denied: { readonly error: string }
}>

export const ParsedGoogleAiPlanAuthorizationCode =
  Data.taggedEnum<ParsedGoogleAiPlanAuthorizationCode>()

const nonEmptyParam = (params: URLSearchParams, name: string) => {
  const value = params.get(name)?.trim()

  return value === undefined || value.length === 0 ? undefined : value
}

const fromCallbackParams = (
  params: URLSearchParams
): ParsedGoogleAiPlanAuthorizationCode | undefined => {
  const error = nonEmptyParam(params, 'error')

  if (error !== undefined) return ParsedGoogleAiPlanAuthorizationCode.Denied({ error })

  const code = nonEmptyParam(params, 'code')

  if (code === undefined) return undefined

  return ParsedGoogleAiPlanAuthorizationCode.Code({ code, state: nonEmptyParam(params, 'state') })
}

/**
 * Reads what the user pasted: the loopback callback URL (only `googleAiPlanRedirectUri`'s origin
 * and path), its query string, or a bare code.
 */
export const parseGoogleAiPlanAuthorizationCode = (
  value: string
): ParsedGoogleAiPlanAuthorizationCode | undefined => {
  const trimmed = value.trim()

  if (trimmed.length === 0) return undefined

  const url = Result.getOrUndefined(Result.try(() => new URL(trimmed)))

  if (url !== undefined) {
    const callback = new URL(googleAiPlanRedirectUri)

    if (url.origin !== callback.origin || url.pathname !== callback.pathname) return undefined

    return fromCallbackParams(url.searchParams)
  }

  if (trimmed.includes('://')) return undefined

  if (trimmed.includes('=')) return fromCallbackParams(new URLSearchParams(trimmed))

  return ParsedGoogleAiPlanAuthorizationCode.Code({ code: trimmed, state: undefined })
}

const ecdsa = { name: 'ECDSA', namedCurve: 'P-256' } as const

const cryptoError = (message: string) => () => oauthError('crypto_failed', message)

const decodeDpopKey = Schema.decodeUnknownEffect(GoogleAiPlanDpopKey)

/** A new DPoP device key; store it with the credential it signs for. */
export const makeGoogleAiPlanDpopKey: Effect.Effect<GoogleAiPlanDpopKey, GoogleAiPlanOAuthError> =
  Effect.tryPromise({
    try: () => crypto.subtle.generateKey(ecdsa, true, ['sign', 'verify']),
    catch: cryptoError('Could not create a DPoP key')
  }).pipe(
    Effect.flatMap(pair =>
      Effect.tryPromise({
        try: () => crypto.subtle.exportKey('jwk', pair.privateKey),
        catch: cryptoError('Could not export the DPoP key')
      })
    ),
    // Keeps only the JWK members a proof needs; WebCrypto also exports ext and key_ops.
    Effect.flatMap(jwk =>
      decodeDpopKey(jwk).pipe(Effect.mapError(cryptoError('Invalid DPoP key export')))
    )
  )

const encodeJsonSegment = (value: unknown) => Base64Url.encode(JSON.stringify(value))

/**
 * Signs a DPoP proof for a POST to `url`. `jti` is unique per request, `iat` in Unix seconds, and
 * `nonce` the server's latest `DPoP-Nonce`.
 */
export const googleAiPlanDpopProof = (input: {
  readonly key: GoogleAiPlanDpopKey
  readonly url: string
  readonly jti: string
  readonly iat: number
  /** Omitted from the proof when undefined. */
  readonly nonce: string | undefined
}): Effect.Effect<string, GoogleAiPlanOAuthError> =>
  Effect.gen(function* () {
    // Only the public members go in the header; servers reject `d` and WebCrypto's extras.
    const jwk = { kty: input.key.kty, crv: input.key.crv, x: input.key.x, y: input.key.y }
    const target = new URL(input.url)

    const claims = {
      jti: input.jti,
      htm: 'POST',
      // RFC 9449: the target URI without query or fragment.
      htu: `${target.origin}${target.pathname}`,
      iat: input.iat,
      nonce: input.nonce
    }

    const signing = `${encodeJsonSegment({ typ: 'dpop+jwt', alg: 'ES256', jwk })}.${encodeJsonSegment(claims)}`

    const signer = yield* Effect.tryPromise({
      try: () => crypto.subtle.importKey('jwk', { ...input.key }, ecdsa, false, ['sign']),
      catch: cryptoError('Could not import the DPoP key')
    })

    const signature = yield* Effect.tryPromise({
      try: () =>
        crypto.subtle.sign(
          { name: 'ECDSA', hash: 'SHA-256' },
          signer,
          new TextEncoder().encode(signing)
        ),
      catch: cryptoError('Could not sign a DPoP proof')
    })

    return `${signing}.${Base64Url.encode(new Uint8Array(signature))}`
  })

const randomId = (bytes: number) => {
  const buffer = new Uint8Array(bytes)
  crypto.getRandomValues(buffer)

  return Base64Url.encode(buffer)
}

const sha256Base64Url = (text: string) =>
  Effect.tryPromise({
    try: () => crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)),
    catch: cryptoError('Could not hash the authorization code')
  }).pipe(Effect.map(digest => Base64Url.encode(new Uint8Array(digest))))

const TokenResponse = Schema.Struct({
  access_token: Schema.String,
  refresh_token: Schema.optional(Schema.String),
  expires_in: Schema.Number,
  id_token: Schema.optional(Schema.String),
  scope: Schema.optional(Schema.String)
})

const decodeTokenResponse = Schema.decodeUnknownOption(Schema.fromJsonString(TokenResponse))

const decodeOAuthErrorCode = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ error: Schema.String }))
)

const IdTokenClaims = Schema.Struct({
  iss: Schema.String,
  aud: Schema.String,
  exp: Schema.Number,
  sub: Schema.String,
  email: Schema.optional(Schema.String),
  nonce: Schema.optional(Schema.String)
})

const decodeIdTokenClaims = Schema.decodeUnknownOption(Schema.fromJsonString(IdTokenClaims))

type TokenPostResult = {
  readonly status: number
  readonly tokens: typeof TokenResponse.Type | undefined
  readonly error: string | undefined
  readonly nonce: string | undefined
  /** The response's `Date` in Unix seconds, to re-sign a proof a skewed clock got rejected. */
  readonly serverTime: number | undefined
}

type DpopProofInput = {
  readonly key: GoogleAiPlanDpopKey
  readonly jti: string
  readonly nonce: string | undefined
  /** Unix seconds; the local clock when undefined. */
  readonly iat: number | undefined
}

const postToken = (
  client: HttpClient.HttpClient,
  oauthClient: GoogleAiPlanClient,
  form: Readonly<Record<string, string>>,
  proof: DpopProofInput
): Effect.Effect<TokenPostResult, GoogleAiPlanOAuthError> =>
  Effect.gen(function* () {
    const iat = proof.iat ?? Math.floor((yield* Clock.currentTimeMillis) / 1000)

    const dpop = yield* googleAiPlanDpopProof({
      key: proof.key,
      url: googleAiPlanTokenEndpoint,
      jti: proof.jti,
      iat,
      nonce: proof.nonce
    })

    const response = yield* client
      .execute(
        HttpClientRequest.post(googleAiPlanTokenEndpoint).pipe(
          HttpClientRequest.setHeaders({ accept: 'application/json', DPoP: dpop }),
          HttpClientRequest.bodyUrlParams({
            ...form,
            client_id: oauthClient.clientId,
            client_secret: oauthClient.clientSecret
          })
        )
      )
      .pipe(Effect.mapError(() => oauthError('request_failed', 'Google token request failed')))

    const text = yield* response.text.pipe(Effect.orElseSucceed(() => ''))
    const serverTime = Date.parse(response.headers['date'] ?? '')

    return {
      status: response.status,
      tokens:
        response.status === 200 ? Option.getOrUndefined(decodeTokenResponse(text)) : undefined,
      error: Option.getOrUndefined(decodeOAuthErrorCode(text))?.error,
      nonce: response.headers['dpop-nonce'],
      serverTime: Number.isNaN(serverTime) ? undefined : Math.floor(serverTime / 1000)
    }
  })

const tokenFailure = (result: TokenPostResult, operation: string) =>
  result.error === 'invalid_grant' || result.error === 'unauthorized_client'
    ? oauthError(
        'invalid_grant',
        `Google ${operation} was rejected (${result.error})`,
        result.status
      )
    : result.status === 200
      ? oauthError('invalid_response', `Invalid Google ${operation} response`, result.status)
      : oauthError(
          'http_error',
          `Google ${operation} failed with status ${result.status}${result.error === undefined ? '' : ` (${result.error})`}`,
          result.status
        )

/**
 * Exchanges the refresh token for a new access token. Retries once each for a stale or missing
 * DPoP nonce (`use_dpop_nonce`) and a clock ahead of Google's (`invalid_dpop_proof`, re-signed
 * with the response's `Date`), in either order. Fails `invalid_grant` when the user must sign in
 * again. Keeps the refresh token when Google sends none.
 */
export const refreshGoogleAiPlanToken = (
  credential: GoogleAiPlanCredential,
  oauthClient: GoogleAiPlanClient
): Effect.Effect<GoogleAiPlanCredential, GoogleAiPlanOAuthError, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const form = { grant_type: 'refresh_token', refresh_token: credential.refreshToken }
    let nonce = credential.dpopNonce
    let iat: number | undefined

    const send = () =>
      postToken(client, oauthClient, form, {
        key: credential.dpopKey,
        jti: randomId(24),
        nonce,
        iat
      })

    let result = yield* send()

    for (let retry = 0; retry < 2; retry++) {
      if (
        result.error === 'use_dpop_nonce' &&
        result.nonce !== undefined &&
        nonce !== result.nonce
      ) {
        nonce = result.nonce
      } else if (
        result.error === 'invalid_dpop_proof' &&
        iat === undefined &&
        result.serverTime !== undefined
      ) {
        iat = result.serverTime
      } else {
        break
      }

      result = yield* send()
    }

    const tokens = result.tokens

    if (tokens === undefined) return yield* Effect.fail(tokenFailure(result, 'token refresh'))

    return new GoogleAiPlanCredential({
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token ?? credential.refreshToken,
      expiresAt: (yield* Clock.currentTimeMillis) + tokens.expires_in * 1000,
      subject: credential.subject,
      email: credential.email,
      dpopKey: credential.dpopKey,
      dpopNonce: result.nonce ?? nonce
    })
  }).pipe(Effect.withSpan('GoogleAiPlan.refreshToken'))

const idTokenClaims = (idToken: string) => {
  const payload = idToken.split('.')[1]

  if (payload === undefined) return undefined

  const json = Result.getOrUndefined(Base64Url.decodeString(payload))

  return json === undefined ? undefined : Option.getOrUndefined(decodeIdTokenClaims(json))
}

/**
 * Exchanges the authorization code (bound to `dpopKey`, the same key every refresh signs with),
 * checks the ID token (issuer, audience, `nonce`, expiry) and the granted quota scope, then
 * refreshes once right away, as Google advises, so a bad key or proof fails at sign-in rather than
 * an hour later. A code is single-use, so the exchange is never retried.
 */
export const exchangeGoogleAiPlanAuthorizationCode = (input: {
  readonly client: GoogleAiPlanClient
  readonly code: string
  readonly codeVerifier: string
  readonly nonce: string
  readonly dpopKey: GoogleAiPlanDpopKey
}): Effect.Effect<GoogleAiPlanCredential, GoogleAiPlanOAuthError, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient

    const result = yield* postToken(
      client,
      input.client,
      {
        grant_type: 'authorization_code',
        code: input.code,
        code_verifier: input.codeVerifier,
        redirect_uri: googleAiPlanRedirectUri
      },
      // Google derives the code exchange proof's jti from the code.
      {
        key: input.dpopKey,
        jti: yield* sha256Base64Url(input.code),
        nonce: undefined,
        iat: undefined
      }
    )

    const tokens = result.tokens

    if (tokens === undefined) return yield* Effect.fail(tokenFailure(result, 'sign-in'))

    if (tokens.refresh_token === undefined) {
      return yield* Effect.fail(
        oauthError('missing_refresh_token', "Google didn't return a refresh token")
      )
    }

    if (!(tokens.scope ?? '').split(' ').includes(googleAiPlanQuotaScope)) {
      return yield* Effect.fail(
        oauthError('missing_quota_scope', "Google didn't grant access to the plan")
      )
    }

    const nowMs = yield* Clock.currentTimeMillis
    const claims = tokens.id_token === undefined ? undefined : idTokenClaims(tokens.id_token)

    if (
      claims === undefined ||
      !['https://accounts.google.com', 'accounts.google.com'].includes(claims.iss) ||
      claims.aud !== input.client.clientId ||
      claims.nonce !== input.nonce ||
      claims.exp * 1000 < nowMs - 60_000
    ) {
      return yield* Effect.fail(
        oauthError('invalid_identity', 'Google returned an unexpected identity')
      )
    }

    return yield* refreshGoogleAiPlanToken(
      new GoogleAiPlanCredential({
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
        expiresAt: nowMs + tokens.expires_in * 1000,
        subject: claims.sub,
        email: claims.email,
        dpopKey: input.dpopKey,
        dpopNonce: result.nonce
      }),
      input.client
    )
  }).pipe(Effect.withSpan('GoogleAiPlan.exchangeAuthorizationCode'))

/** Revokes the refresh token (no DPoP proof). Hosts delete their copy whatever this returns. */
export const revokeGoogleAiPlanToken = (
  refreshToken: string
): Effect.Effect<void, GoogleAiPlanOAuthError, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient

    const response = yield* client
      .execute(
        HttpClientRequest.post(googleAiPlanRevokeEndpoint).pipe(
          HttpClientRequest.bodyUrlParams({ token: refreshToken })
        )
      )
      .pipe(Effect.mapError(() => oauthError('request_failed', 'Google revoke request failed')))

    if (response.status !== 200) {
      return yield* Effect.fail(
        oauthError(
          'http_error',
          `Google revoke failed with status ${response.status}`,
          response.status
        )
      )
    }
  })

export const googleAiPlanNeedsRefresh = (credential: GoogleAiPlanCredential, nowMs: number) =>
  credential.accessToken.length === 0 || credential.expiresAt < nowMs + googleAiPlanRefreshBufferMs

export const toGoogleAiPlanOAuthAccessToken = (credential: GoogleAiPlanCredential) =>
  new OAuthAccessToken({
    provider: googleAiPlanProviderId,
    accessToken: credential.accessToken,
    expiresAt: credential.expiresAt,
    accountId: credential.subject
  })

/**
 * The `User-Agent` Google attributes plan traffic by: a plain `<harness>/<semver>`. The host owns
 * the harness name and version, and must use the plan only as Google's terms permit.
 */
export const googleAiPlanUserAgent = (harness: string, version: string) =>
  `${harness}/${/^\d+\.\d+\.\d+/.test(version) ? version : '0.0.0'}`
