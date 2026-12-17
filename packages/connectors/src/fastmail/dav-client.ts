import { Context, Effect, Option, Predicate, Result } from 'effect'
import * as Schema from 'effect/Schema'
import { bytesToBase64 } from '../base64-internal.ts'
import { closedInput } from '../closed-input.ts'
import { CredentialSlot, resolveCredential } from '../credential.ts'
import type { ConnectorError } from '../error.ts'
import type { ConnectorHttpResponse } from '../http.ts'
import type { ConnectorIntegration } from '../integration.ts'
import { ActionResult } from '../result.ts'
import { badCredential, httpFailure, invalid, transportError } from './shared.ts'

const DavMethod = Schema.Literals([
  'OPTIONS',
  'PROPFIND',
  'PROPPATCH',
  'REPORT',
  'MKCALENDAR',
  'MKCOL',
  'ACL',
  'LOCK',
  'UNLOCK'
])

// Effect's standard HTTP methods exclude DAV verbs. Hosts provide this single-hop text port only
// for DAV operations. Binary files use the existing bounded binary HTTP ports.
export interface FastmailDavRequest {
  readonly method: typeof DavMethod.Type | 'GET' | 'PUT' | 'DELETE' | 'MOVE' | 'COPY'
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
  readonly body?: string
  readonly redirect: 'manual'
  readonly credentials: 'omit'
}

export class FastmailDavClient extends Context.Service<
  FastmailDavClient,
  {
    readonly request: (
      request: FastmailDavRequest
    ) => Effect.Effect<ConnectorHttpResponse, ConnectorError>
  }
>()('@yolk-sdk/connectors/fastmail/FastmailDavClient') {}

export const FastmailCalendarSlot = CredentialSlot.make({
  id: 'fastmail.calendar',
  kind: 'username_password'
})

export const FastmailContactsSlot = CredentialSlot.make({
  id: 'fastmail.contacts',
  kind: 'username_password'
})

export const FastmailFilesSlot = CredentialSlot.make({
  id: 'fastmail.files',
  kind: 'username_password'
})

export const servers = {
  calendar: {
    origin: 'https://caldav.fastmail.com',
    root: '/dav/calendars/user/',
    slot: FastmailCalendarSlot
  },
  contacts: {
    origin: 'https://carddav.fastmail.com',
    root: '/dav/addressbooks/user/',
    slot: FastmailContactsSlot
  },
  files: { origin: 'https://webdav.fastmail.com', root: '/', slot: FastmailFilesSlot }
}

export type Service = keyof typeof servers

// Accept server href paths verbatim. Reject dot segments, escaped separators, URLs and ambiguous
// re-encodings before constructing the URL or a Destination header.
const safePath = (path: string) => {
  if (!path.startsWith('/') || path.includes('//') || /[^\x21-\x7e]|[\\?#]/u.test(path))
    return false

  return path.split('/').every(part => {
    const text = Result.getOrUndefined(Result.try(() => decodeURIComponent(part)))

    return (
      text !== undefined &&
      text !== '.' &&
      text !== '..' &&
      !/[\/\\\u0000-\u001f\u007f]|%[0-9a-f]{2}/iu.test(text)
    )
  })
}

export const validPath = (service: Service, path: string) =>
  path.startsWith(servers[service].root) && safePath(path)

export const resourcePath = (service: Service, collection: boolean) =>
  Schema.String.check(
    Schema.makeFilter(
      path =>
        validPath(service, path) &&
        path.endsWith('/') === collection &&
        path.slice(servers[service].root.length).split('/').filter(Boolean).length >=
          (service === 'files' ? 1 : collection ? 2 : 3)
    )
  )

export const Etag = Schema.String.check(Schema.isPattern(/^"[\x21\x23-\x7e]*"$/u))

export const davAuth = (integration: ConnectorIntegration, service: Service) =>
  Effect.gen(function* () {
    const credential = yield* resolveCredential(integration, servers[service].slot)

    if (
      Predicate.isTagged(credential, 'OAuthCredential') &&
      /^[\x21-\x7e]+$/u.test(credential.accessToken)
    ) {
      return {
        authorization: `Bearer ${credential.accessToken}`,
        username: integration.config.username
      }
    }

    if (
      !Predicate.isTagged(credential, 'UsernamePasswordCredential') ||
      !credential.password ||
      !credential.username ||
      credential.username.includes(':')
    ) {
      return yield* Effect.fail(badCredential())
    }

    const basic = bytesToBase64(
      new TextEncoder().encode(`${credential.username}:${credential.password}`)
    )

    return { authorization: `Basic ${basic}`, username: credential.username }
  })

export interface DavCommand {
  readonly method: FastmailDavRequest['method']
  readonly path?: string
  readonly headers?: Readonly<Record<string, string>>
  readonly body?: string
}

export const davRequest = (
  integration: ConnectorIntegration,
  service: Service,
  command: DavCommand
) =>
  Effect.gen(function* () {
    const client = yield* Effect.serviceOption(FastmailDavClient)

    if (Option.isNone(client))
      return yield* Effect.fail(invalid('Fastmail DAV requires FastmailDavClient'))
    const { authorization, username } = yield* davAuth(integration, service)
    const { origin, root } = servers[service]
    let path = command.path

    if (path === undefined) {
      if (
        !Predicate.isString(username) ||
        !/^[^\s/:@\\\ud800-\udfff]+@[^\s/:@\\\ud800-\udfff]+$/u.test(username)
      ) {
        return yield* Effect.fail(invalid('DAV discovery requires a Fastmail username'))
      }

      path = `${root}${encodeURIComponent(username).replace('%40', '@')}/`
    }

    if (!safePath(path)) return yield* Effect.fail(invalid('Invalid DAV path'))

    const request: FastmailDavRequest = {
      url: `${origin}${path}`,
      method: command.method,
      credentials: 'omit',
      redirect: 'manual',
      headers: { ...command.headers, authorization }
    }

    return yield* client.value
      .request(
        command.body === undefined
          ? request
          : {
              ...request,
              body: command.body,
              headers: { 'content-type': 'application/xml; charset=utf-8', ...request.headers }
            }
      )
      .pipe(Effect.mapError(transportError))
  })

const header = Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[\x20-\x7e]+$/u)))

const DavExtension = closedInput({
  service: Schema.Literals(['calendar', 'contacts', 'files']),
  path: Schema.String.check(Schema.makeFilter(safePath)),
  method: DavMethod,
  headers: Schema.optionalKey(
    Schema.Struct({
      depth: Schema.optionalKey(Schema.Literals(['0', '1', 'infinity'])),
      if: header,
      'if-match': Schema.optionalKey(Etag),
      'if-none-match': Schema.optionalKey(Schema.Literal('*')),
      'lock-token': header,
      timeout: header
    })
  ),
  body: Schema.optionalKey(Schema.NonEmptyString)
})

/** Host-only DAV discovery and XML extensions. A 207 may carry per-resource errors. */
export const fastmailDavRequest = (
  integration: ConnectorIntegration,
  input: typeof DavExtension.Type
) =>
  Effect.gen(function* () {
    if (integration.connectorId !== 'fastmail')
      return yield* Effect.fail(invalid('Expected Fastmail integration'))

    const { service, ...command } = yield* Schema.decodeUnknownEffect(DavExtension)(input).pipe(
      Effect.mapError(() => invalid('Invalid DAV request'))
    )

    const response = yield* davRequest(integration, service, command)

    return response.status >= 200 && response.status < 300
      ? ActionResult.success(response)
      : httpFailure(response.status)
  })
