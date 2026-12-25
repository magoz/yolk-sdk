import { Effect, Predicate, Result } from 'effect'
import * as Schema from 'effect/Schema'
import type { ConnectorError } from '../error.ts'
import type { ConnectorIntegration } from '../integration.ts'
import { ActionResult, ProviderFailure } from '../result.ts'
import { connectAccount, invokeMethod, type AccountConnection } from './jmap.ts'
import { Id, invalidResponse } from './shared.ts'

export const accountId = Schema.optionalKey(Id)

export const message = { accountId, messageId: Id }

export const mailFailure = (code: string, message: string) =>
  new ProviderFailure({ code: `fastmail_${code}`, message })

/** Turns a provider failure into a failed result. Connector errors stay errors. */
export const settled = <A, R>(run: Effect.Effect<A, ConnectorError | ProviderFailure, R>) =>
  Effect.gen(function* () {
    const result = yield* run.pipe(Effect.result)

    if (Result.isSuccess(result)) return ActionResult.success(result.success)

    if (result.failure instanceof ProviderFailure) return ActionResult.failure(result.failure)

    return yield* Effect.fail(result.failure)
  })

export const withMail = <A, R>(
  integration: ConnectorIntegration,
  requested: string | undefined,
  run: (connection: AccountConnection) => Effect.Effect<A, ConnectorError | ProviderFailure, R>
) =>
  Effect.gen(function* () {
    const connection = yield* connectAccount(integration, 'mail', requested)

    if (Predicate.isTagged(connection, 'Failure')) return connection

    return yield* settled(run(connection.value))
  })

export const mailMethod = <A>(
  connection: AccountConnection,
  method: 'Email/get' | 'Thread/get' | 'Mailbox/get' | 'Email/query' | 'Email/set',
  input: object,
  schema: Schema.Schema<A> & { readonly DecodingServices: never }
) =>
  Effect.gen(function* () {
    const response = yield* invokeMethod(connection, method, input)

    if (Predicate.isTagged(response, 'Failure')) return yield* Effect.fail(response.error)

    if (response.value.rest.length)
      return yield* Effect.fail(invalidResponse('Unexpected JMAP response'))

    return yield* Schema.decodeUnknownEffect(schema)(response.value.result).pipe(
      Effect.mapError(() =>
        invalidResponse(`Invalid ${method} response. Check writes before retrying.`)
      )
    )
  })

export const getRecords = <A extends { readonly id: string }>(
  connection: AccountConnection,
  ids: readonly string[],
  record: Schema.Schema<A> & { readonly DecodingServices: never },
  options: object,
  method: 'Thread/get' | 'Email/get' = 'Email/get',
  missingPolicy: 'reject' | 'report' = 'reject'
) =>
  Effect.gen(function* () {
    const response = yield* mailMethod(
      connection,
      method,
      { ...options, ids },
      Schema.Struct({
        state: Schema.NonEmptyString,
        list: Schema.Array(record),
        notFound: Schema.optionalKey(Schema.NullOr(Schema.Array(Id)))
      })
    )

    const byId = new Map(response.list.map(item => [item.id, item]))
    const missing = new Set(response.notFound ?? [])

    if (
      byId.size !== response.list.length ||
      byId.size + missing.size !== ids.length ||
      ids.some(id => byId.has(id) === missing.has(id))
    )
      return yield* Effect.fail(invalidResponse('Mismatched JMAP records'))

    if (missing.size && missingPolicy === 'reject') {
      return yield* Effect.fail(
        mailFailure('not_found', 'Could not retrieve all requested Fastmail records')
      )
    }

    return { state: response.state, byId, missing }
  })

export const getOne = <A extends { readonly id: string }>(
  connection: AccountConnection,
  id: string,
  record: Schema.Schema<A> & { readonly DecodingServices: never },
  properties: readonly string[],
  method: 'Thread/get' | 'Email/get' = 'Email/get'
) =>
  Effect.gen(function* () {
    const { state, byId } = yield* getRecords(connection, [id], record, { properties }, method)
    const item = byId.get(id)

    if (!item) return yield* Effect.fail(invalidResponse('Missing JMAP record'))

    return { state, item }
  })

export const mailboxRoles = (connection: AccountConnection) =>
  Effect.gen(function* () {
    const { list } = yield* mailMethod(
      connection,
      'Mailbox/get',
      { properties: ['id', 'role'] },
      Schema.Struct({
        state: Schema.NonEmptyString,
        list: Schema.Array(
          Schema.Struct({ id: Id, role: Schema.optionalKey(Schema.NullOr(Schema.String)) })
        )
      })
    )

    return (role: 'trash' | 'inbox' | 'drafts' | 'scheduled') => {
      const matches = list.filter(box => box.role === role)
      const box = matches[0]

      if (!box || matches.length !== 1)
        return Effect.fail(mailFailure('mailbox_unavailable', `Expected one ${role} mailbox`))

      return Effect.succeed(box.id)
    }
  })

export const draftsMailbox = (connection: AccountConnection) =>
  mailboxRoles(connection).pipe(Effect.flatMap(resolve => resolve('drafts')))

export const EmailAddress = Schema.Struct({
  email: Schema.NonEmptyString,
  name: Schema.optionalKey(Schema.NullOr(Schema.String))
})

export const addresses = Schema.Array(EmailAddress)

export const optionalAddresses = Schema.optionalKey(Schema.NullOr(addresses))

export const flags = Schema.Record(Schema.String, Schema.Literal(true))

// `Schema.Record(Id, …)` drops keys that are not IDs, so a draft filed twice could look filed once.
export const mailboxIds = Schema.Record(Schema.String, Schema.Literal(true)).check(
  Schema.makeFilter(value => Object.keys(value).every(Schema.is(Id)))
)

export const Attachment = Schema.Struct({
  blobId: Id,
  name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  type: Schema.NonEmptyString,
  size: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  disposition: Schema.optionalKey(Schema.NullOr(Schema.String)),
  cid: Schema.optionalKey(Schema.NullOr(Schema.String))
})

export const attachments = Schema.Array(Attachment)
