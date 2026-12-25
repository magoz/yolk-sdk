import { Effect, Match } from 'effect'
import * as Schema from 'effect/Schema'
import { CredentialSlot, resolveCredential } from '../credential.ts'
import { ConnectorError } from '../error.ts'
import type { ConnectorIntegration } from '../integration.ts'
import { ActionResult } from '../result.ts'

export const fastmailConnectorId = 'fastmail'

// Effect's empty Struct accepts arbitrary objects, including inside closedInput.
export const noInput = Schema.Record(Schema.String, Schema.Never)

export const fastmailSessionUrl = 'https://api.fastmail.com/jmap/session'

export const fastmailMcpServerUrl = 'https://api.fastmail.com/mcp'

export const fastmailOAuth = {
  metadata: 'https://api.fastmail.com/.well-known/oauth-authorization-server',
  register: 'https://api.fastmail.com/oauth/register',
  authorize: 'https://api.fastmail.com/oauth/authorize',
  token: 'https://api.fastmail.com/oauth/refresh',
  revoke: 'https://api.fastmail.com/oauth/revoke',
  // Open public client scopes advertised by the authorization server, distinct from JMAP URIs.
  scopes: {
    mail: 'urn:ietf:params:oauth:scope:mail',
    contacts: 'urn:ietf:params:oauth:scope:contacts',
    calendars: 'urn:ietf:params:oauth:scope:calendars',
    mcp: 'https://www.fastmail.com/dev/mcp'
  }
}

// https://www.fastmail.com/dev/#scopes
export const fastmailScopes = {
  core: 'urn:ietf:params:jmap:core',
  mail: 'urn:ietf:params:jmap:mail',
  submission: 'urn:ietf:params:jmap:submission',
  vacation: 'urn:ietf:params:jmap:vacationresponse',
  contacts: 'urn:ietf:params:jmap:contacts',
  masked: 'https://www.fastmail.com/dev/maskedemail'
}

export type Capability = keyof typeof fastmailScopes

export const scopesFor = (capabilities: ReadonlyArray<Capability>) =>
  Array.from(new Set([fastmailScopes.core, ...capabilities.map(key => fastmailScopes[key])]))

export const FastmailTokenSlot = CredentialSlot.make({ id: 'fastmail.token', kind: 'bearer_token' })

/** `ConnectorError.code` values for reads and setup. Writes keep their own recovery guidance. */
export const FastmailErrorCode = Schema.Literals([
  'fastmail_transport_failed',
  'fastmail_credential_invalid',
  'fastmail_endpoint_unsupported',
  'fastmail_response_invalid'
])

/** The same error with another message. Hosts react to the cause and code, so both stay. */
export const reworded = (error: ConnectorError, message: string) =>
  new ConnectorError({
    cause: error.cause,
    message,
    connectorId: error.connectorId,
    actionId: error.actionId,
    slotId: error.slotId,
    code: error.code,
    underlying: error.underlying
  })

export const invalid = (message: string, code?: typeof FastmailErrorCode.Type) =>
  new ConnectorError({
    cause: 'validation_failed',
    connectorId: fastmailConnectorId,
    message,
    code
  })

export const invalidResponse = (
  message = 'Invalid Fastmail response. Check write outcomes before retrying.'
) => invalid(message, 'fastmail_response_invalid')

export const badCredential = () =>
  new ConnectorError({
    cause: 'credential_invalid',
    connectorId: fastmailConnectorId,
    message: 'Invalid Fastmail credential',
    code: 'fastmail_credential_invalid'
  })

export const transportError = () =>
  new ConnectorError({
    cause: 'transport_failed',
    connectorId: fastmailConnectorId,
    message: 'Fastmail transport failed. Check write outcomes before retrying.',
    code: 'fastmail_transport_failed'
  })

export const authorization = (
  integration: ConnectorIntegration,
  capabilities: ReadonlyArray<Capability>
) =>
  Effect.gen(function* () {
    const credential = yield* resolveCredential(
      integration,
      CredentialSlot.make({
        ...FastmailTokenSlot,
        requiredScopes: scopesFor(capabilities)
      })
    )

    const token = Match.value(credential).pipe(
      Match.tag('OAuthCredential', value => value.accessToken),
      Match.tag('BearerTokenCredential', value => value.token),
      Match.tag('ApiKeyCredential', value => value.key),
      Match.orElse(() => undefined)
    )

    if (!token || !/^[\x21-\x7e]+$/u.test(token)) return yield* Effect.fail(badCredential())

    return `Bearer ${token}`
  })

const codes = new Map([
  [400, 'invalid_request'],
  [401, 'unauthorized'],
  [403, 'forbidden'],
  [404, 'not_found'],
  [409, 'conflict'],
  [412, 'conflict'],
  [413, 'too_large'],
  [423, 'locked'],
  [429, 'rate_limited']
])

export const httpFailure = (status: number) =>
  ActionResult.failure({
    code: `fastmail_${codes.get(status) ?? 'request_failed'}`,
    status,
    message: `Fastmail request failed (HTTP ${status}). Check write outcomes before retrying.`
  })

export const Id = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,255}$/u))

export const ObjectData = Schema.Record(Schema.String, Schema.Json)

export const json = <A>(
  schema: Schema.Schema<A> & { readonly DecodingServices: never },
  body: string
) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(body).pipe(
    Effect.mapError(() => invalidResponse())
  )
