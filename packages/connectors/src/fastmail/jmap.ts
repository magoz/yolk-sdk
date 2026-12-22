// RFC 8620 §§2–3. Session URLs are provider data; never send a token to an arbitrary origin.
import { Effect, Predicate } from 'effect'
import * as Schema from 'effect/Schema'
import { defineAction } from '../action.ts'
import { closedInput } from '../closed-input.ts'
import { ConnectorError } from '../error.ts'
import { ConnectorHttpClient, ConnectorHttpRequest } from '../http.ts'
import type { ConnectorIntegration } from '../integration.ts'
import { ActionResult, ProviderFailure } from '../result.ts'
import {
  authorization,
  fastmailScopes,
  fastmailSessionUrl,
  httpFailure,
  Id,
  invalid,
  invalidResponse,
  json,
  ObjectData,
  scopesFor,
  transportError,
  noInput,
  type Capability
} from './shared.ts'

const Account = Schema.Struct({
  name: Schema.String,
  isPersonal: Schema.Boolean,
  isReadOnly: Schema.Boolean,
  accountCapabilities: Schema.Record(Schema.String, ObjectData)
})

export const FastmailSession = Schema.Struct({
  username: Schema.String,
  state: Schema.String,
  accounts: Schema.Record(Id, Account),
  primaryAccounts: Schema.Record(Schema.String, Id),
  capabilities: Schema.Record(Schema.String, ObjectData),
  apiUrl: Schema.String,
  downloadUrl: Schema.String,
  uploadUrl: Schema.String,
  eventSourceUrl: Schema.String
})

export const discover = (
  integration: ConnectorIntegration,
  capabilities: ReadonlyArray<Capability>
) =>
  Effect.gen(function* () {
    const auth = yield* authorization(integration, capabilities)
    const http = yield* ConnectorHttpClient

    const response = yield* http
      .request(
        ConnectorHttpRequest.make({
          url: fastmailSessionUrl,
          method: 'GET',
          headers: { authorization: auth },
          redirect: 'manual',
          credentials: 'omit'
        })
      )
      .pipe(Effect.mapError(transportError))

    if (response.status !== 200) return httpFailure(response.status)
    const session = yield* json(FastmailSession, response.body)
    const using = scopesFor(capabilities)

    if (using.some(scope => !Object.hasOwn(session.capabilities, scope))) {
      return ActionResult.failure({
        code: 'fastmail_unsupported',
        message: 'Missing JMAP capability or scope'
      })
    }

    return ActionResult.success({ auth, session, using })
  })

export const fastmailGetSessionAction = defineAction({
  id: 'fastmail.get_session',
  access: 'read',
  description: 'Discover Fastmail accounts, capabilities, limits and JMAP URLs.',
  inputSchema: noInput,
  outputSchema: FastmailSession,
  execute: ({ integration }) =>
    Effect.gen(function* () {
      const result = yield* discover(integration, [])

      return Predicate.isTagged(result, 'Failure')
        ? result
        : ActionResult.success(result.value.session)
    })
})

const Invocation = Schema.Tuple([Schema.NonEmptyString, ObjectData, Schema.NonEmptyString])

const Response = Schema.Struct({
  methodResponses: Schema.Array(Invocation),
  sessionState: Schema.String,
  createdIds: Schema.optionalKey(Schema.Record(Schema.String, Id))
})

const Batch = closedInput({
  capabilities: Schema.Array(
    Schema.Literals(['core', 'mail', 'contacts', 'submission', 'vacation', 'masked'])
  ),
  methodCalls: Schema.NonEmptyArray(Invocation),
  createdIds: Schema.optionalKey(Schema.Record(Schema.String, Id))
})

type Connection = Extract<Effect.Success<ReturnType<typeof discover>>, { _tag: 'Success' }>['value']

export type AccountConnection = Connection & { readonly accountId: string }

const post = (connection: Connection, request: object) =>
  Effect.gen(function* () {
    const { session, auth, using } = connection

    if (
      !/^https:\/\/(?:api|(?:ams|phl|stl)\.api|jmap)\.fastmail\.com\/jmap\/api\/?$/u.test(
        session.apiUrl
      )
    ) {
      return yield* Effect.fail(
        invalid('Untrusted Fastmail API URL', 'fastmail_endpoint_unsupported')
      )
    }

    const http = yield* ConnectorHttpClient

    const response = yield* http
      .request(
        ConnectorHttpRequest.make({
          method: 'POST',
          url: session.apiUrl,
          headers: { authorization: auth, 'content-type': 'application/json' },
          body: JSON.stringify({ using, ...request }),
          redirect: 'manual',
          credentials: 'omit'
        })
      )
      .pipe(Effect.mapError(transportError))

    if (response.status !== 200) return httpFailure(response.status)

    return ActionResult.success(yield* json(Response, response.body))
  })

/** Fixed SDK batches over one discovered session. The caller checks every method response. */
export const postMethods = (
  connection: AccountConnection,
  methodCalls: ReadonlyArray<readonly [method: string, args: object, callId: string]>
) => post(connection, { methodCalls })

/** Host-only RFC 8620 batches, including back-references, push subscriptions and implicit calls.
 * Hosts must inspect each method response, including errors inside successful HTTP responses. */
export const fastmailJmapRequest = (integration: ConnectorIntegration, input: typeof Batch.Type) =>
  Effect.gen(function* () {
    if (integration.connectorId !== 'fastmail')
      return yield* Effect.fail(invalid('Expected Fastmail integration'))

    const { capabilities, ...request } = yield* Schema.decodeUnknownEffect(Batch)(input).pipe(
      Effect.mapError(() => invalid('Invalid JMAP batch'))
    )

    const connection = yield* discover(integration, capabilities)

    if (Predicate.isTagged(connection, 'Failure')) return connection

    return yield* post(connection.value, request)
  })

const methodErrors = new Set([
  'accountNotFound',
  'accountNotSupportedByMethod',
  'accountReadOnly',
  'forbidden',
  'rateLimit',
  'cannotCalculateChanges',
  'stateMismatch',
  'invalidArguments',
  'unsupportedFilter',
  'unsupportedSort',
  'anchorNotFound',
  'tooManyChanges',
  'requestTooLarge',
  'serverFail',
  'serverUnavailable',
  'serverPartialFail'
])

const errorKeys = ['notCreated', 'notUpdated', 'notDestroyed', 'notCopied']

// Invocation arguments and results are already validated JSON. Avoid re-decoding a whole map
// for every individual acknowledgement in a batch.
const isRecord = (value: Schema.Json | undefined): value is Schema.JsonObject =>
  Predicate.isObject(value)

const failureIds = (data: Schema.JsonObject) =>
  errorKeys.flatMap(key => {
    const errors = data[key]

    return isRecord(errors) ? Object.keys(errors) : []
  })

const idList = Schema.is(Schema.Array(Id))

const references = Schema.is(Schema.Array(Schema.String))

const isId = Schema.is(Id)

const confirmsUpdate = (updated: Schema.Json | undefined, id: string) =>
  isRecord(updated) && Object.hasOwn(updated, id) && (updated[id] === null || isRecord(updated[id]))

// RFC 8620 permits omitted null maps. For a write, absence of an error alone cannot prove
// that each requested mutation committed. A partial response must never suggest resubmission.
const confirmsChanges = (args: Schema.JsonObject, result: Schema.JsonObject) => {
  const create = args.create ?? args.emails
  const created = result.created
  const updated = result.updated
  const destroyed = result.destroyed
  const copied = result.copied

  if (
    isRecord(create) &&
    Object.keys(create).some(key => {
      const item = isRecord(created) ? created[key] : undefined

      return !isRecord(item) || !isId(item.id)
    })
  )
    return false

  if (isRecord(args.update) && Object.keys(args.update).some(key => !confirmsUpdate(updated, key)))
    return false

  if (idList(args.destroy)) {
    const removed = new Set(idList(destroyed) ? destroyed : [])

    if (args.destroy.some(key => !removed.has(key))) return false
  }

  if (args.fromAccountId !== undefined && result.fromAccountId !== args.fromAccountId) return false

  if (
    args.fromAccountId !== undefined &&
    idList(args.blobIds) &&
    args.blobIds.some(key => !isRecord(copied) || !Object.hasOwn(copied, key))
  )
    return false

  return true
}

// Match the implicit /set to the original records. An existing submission's emailId is not in
// its patch, so only creation references can be checked against a specific message here.
const confirmsImplicit = (args: Schema.JsonObject, result: Schema.JsonObject) => {
  const removed = new Set(idList(result.destroyed) ? result.destroyed : [])
  const created = args.create

  if (args.onSuccessDestroyOriginal === true) {
    return (
      isRecord(created) &&
      Object.values(created).every(item => isRecord(item) && isId(item.id) && removed.has(item.id))
    )
  }

  const confirmsEmail = (ref: string, operation: 'update' | 'destroy') => {
    if (!ref.startsWith('#')) {
      return operation === 'destroy'
        ? removed.size > 0
        : isRecord(result.updated) && Object.keys(result.updated).length > 0
    }

    const submission = isRecord(created) ? created[ref.slice(1)] : undefined

    if (!isRecord(submission) || !isId(submission.emailId)) return false

    return operation === 'destroy'
      ? removed.has(submission.emailId)
      : confirmsUpdate(result.updated, submission.emailId)
  }

  return (
    (!isRecord(args.onSuccessUpdateEmail) ||
      Object.keys(args.onSuccessUpdateEmail).every(ref => confirmsEmail(ref, 'update'))) &&
    (!references(args.onSuccessDestroyEmail) ||
      args.onSuccessDestroyEmail.every(ref => confirmsEmail(ref, 'destroy')))
  )
}

export const JmapResult = Schema.Struct({
  result: ObjectData,
  additionalResults: Schema.Array(ObjectData)
})

export const connectAccount = (
  integration: ConnectorIntegration,
  capability: Capability,
  requested: string | undefined,
  withMail = false
) =>
  Effect.gen(function* () {
    const capabilities: Capability[] = withMail ? ['mail', capability] : [capability]

    const connection = yield* discover(integration, capabilities)

    if (Predicate.isTagged(connection, 'Failure')) return connection
    const { session } = connection.value
    const scope = fastmailScopes[capability]

    // Blob/copy is a Core method. RFC 8620 discourages a primary account for Core itself.
    const accountId =
      requested ??
      (capability === 'core'
        ? (session.primaryAccounts[fastmailScopes.mail] ??
          session.primaryAccounts[fastmailScopes.contacts])
        : session.primaryAccounts[scope])

    const account =
      accountId && Object.hasOwn(session.accounts, accountId)
        ? session.accounts[accountId]
        : undefined

    if (
      !accountId ||
      !account ||
      (capability !== 'core' && !Object.hasOwn(account.accountCapabilities, scope))
    ) {
      return ActionResult.failure({
        code: 'fastmail_account_unavailable',
        message: 'No matching Fastmail account'
      })
    }

    return ActionResult.success({ ...connection.value, accountId })
  })

// One method may trigger an implicit /set. Keep all responses until the caller checks each one.
export const invokeMethod = (connection: AccountConnection, method: string, input: object) =>
  Effect.gen(function* () {
    const args = { ...input, accountId: connection.accountId }
    const response = yield* post(connection, { methodCalls: [[method, args, '0']] })

    if (Predicate.isTagged(response, 'Failure')) return response
    const [first, ...rest] = response.value.methodResponses

    if (!first || first[2] !== '0')
      return yield* Effect.fail(invalidResponse('Missing JMAP method response'))
    const [name, result] = first

    if (name === 'error') {
      if (rest.length || !Predicate.isString(result.type) || !result.type.trim())
        return yield* Effect.fail(
          invalidResponse('Invalid JMAP method error. Reconcile writes before retrying.')
        )

      const code = methodErrors.has(result.type) ? result.type : 'method_error'

      return ActionResult.failure({
        code: `fastmail_${code}`,
        message: `Fastmail ${method} failed: ${code}`
      })
    }

    if (name !== method || result.accountId !== connection.accountId) {
      return yield* Effect.fail(
        invalidResponse('Mismatched JMAP response. Reconcile writes before retrying.')
      )
    }

    return ActionResult.success({ result, rest })
  })

export const call = (
  integration: ConnectorIntegration,
  capability: Capability,
  method: string,
  input: { readonly accountId?: string | undefined },
  responseSchema: Schema.ConstraintDecoder<unknown, never>
) =>
  Effect.gen(function* () {
    const connection = yield* connectAccount(
      integration,
      capability,
      input.accountId,
      method === 'EmailSubmission/set'
    )

    if (Predicate.isTagged(connection, 'Failure')) return connection

    return yield* callConnected(connection.value, method, input, responseSchema)
  })

const callMethod = (
  connection: AccountConnection,
  method: string,
  input: object,
  responseSchema: Schema.ConstraintDecoder<unknown, never>
) =>
  Effect.gen(function* () {
    const { accountId } = connection
    const args = { ...input, accountId }
    const response = yield* invokeMethod(connection, method, args)

    if (Predicate.isTagged(response, 'Failure')) return response
    const { result, rest } = response.value

    if (!Schema.is(responseSchema)(result))
      return yield* Effect.fail(
        invalidResponse('Invalid JMAP response. Reconcile writes before retrying.')
      )

    const implicit =
      method === 'EmailSubmission/set' ? 'Email/set' : method.replace('/copy', '/set')

    const failedIds = failureIds(result)

    const needsImplicit =
      'onSuccessUpdateEmail' in args ||
      'onSuccessDestroyEmail' in args ||
      ('onSuccessDestroyOriginal' in args && args.onSuccessDestroyOriginal === true)

    if (
      failedIds.length ||
      !confirmsChanges(args, result) ||
      (needsImplicit && rest.length !== 1) ||
      (rest.length > 0 && (implicit === method || method === 'Blob/copy' || rest.length !== 1)) ||
      rest.some(
        ([op, data, id]) =>
          id !== '0' ||
          op !== implicit ||
          !Predicate.isString(data.newState) ||
          data.accountId !== (method.endsWith('/copy') ? result.fromAccountId : accountId) ||
          failureIds(data).length > 0 ||
          !confirmsImplicit(args, data)
      )
    ) {
      return ActionResult.failure({
        code: 'fastmail_operation_failed',
        message: 'One or more JMAP operations failed. Check committed changes before retrying.',
        underlying: {
          failedIds,
          createdIds: isRecord(result.created)
            ? Object.values(result.created).flatMap(item =>
                isRecord(item) && isId(item.id) ? [item.id] : []
              )
            : [],
          retryable: false
        }
      })
    }

    return ActionResult.success({ result, additionalResults: rest.map(([, data]) => data) })
  })

const sendUnclear = [
  'Do not resend automatically: the email may have been sent. Look for it in Sent.',
  'A missing Sent copy or submission record, or a remaining draft, does not rule out sending.'
].join(' ')

// A partial failure can commit the send. An unknown error type proves nothing.
const unclearSendCodes = [
  'fastmail_operation_failed',
  'fastmail_serverPartialFail',
  'fastmail_method_error'
]

// "Check, then retry" is wrong advice for a send: RFC 8621 §7 lets the server drop the submission
// record, and the move to Sent can fail on its own. Other method errors and HTTP 4xx except 408
// reject the send, so they keep their message.
const adviseSend = <A, R>(send: Effect.Effect<ActionResult<A>, ConnectorError, R>) =>
  send.pipe(
    Effect.mapBoth({
      // The API URL is checked before the request leaves.
      onFailure: error =>
        error.code === 'fastmail_endpoint_unsupported'
          ? error
          : new ConnectorError({
              cause: error.cause,
              message: sendUnclear,
              connectorId: error.connectorId,
              actionId: error.actionId,
              slotId: error.slotId,
              code: error.code,
              underlying: error.underlying
            }),
      onSuccess: (result): ActionResult<A> => {
        if (Predicate.isTagged(result, 'Success')) return result
        const { code, status } = result.error

        const unclear =
          status === undefined
            ? unclearSendCodes.includes(code)
            : status === 408 || status < 400 || status >= 500

        return unclear
          ? ActionResult.failure(new ProviderFailure({ ...result.error, message: sendUnclear }))
          : result
      }
    })
  )

export const callConnected = (
  connection: AccountConnection,
  method: string,
  input: object,
  responseSchema: Schema.ConstraintDecoder<unknown, never>
) => {
  const run = callMethod(connection, method, input, responseSchema)

  const sends =
    method === 'EmailSubmission/set' &&
    'create' in input &&
    Predicate.isObject(input.create) &&
    Object.keys(input.create).length > 0

  return sends ? adviseSend(run) : run
}
