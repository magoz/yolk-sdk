/** Read-only practice checks. Never include mailbox data in a mismatch report. */
import { Context, Effect, Predicate, Schema } from 'effect'
import {
  ConformanceMismatch,
  defineConformanceCase,
  expectConformance,
  type ConformanceCase
} from '@yolk-sdk/conformance/case'
import { makeCredentialBinding, type CredentialResolver } from '../../credential.ts'
import type { ConnectorError } from '../../error.ts'
import type { ConnectorHttpClient } from '../../http.ts'
import { makeIntegration } from '../../integration.ts'
import { fastmailGetSessionAction } from '../jmap.ts'
import { fastmailGetMessageAction, fastmailGetThreadAction } from '../messages.ts'
import { fastmailScopes, Id } from '../shared.ts'

export const FastmailConformanceSeeds = Schema.Struct({
  messageId: Schema.optionalKey(Id),
  threadId: Schema.optionalKey(Id)
})

export type FastmailConformanceSeeds = typeof FastmailConformanceSeeds.Type

export class FastmailConformanceConfig extends Context.Service<
  FastmailConformanceConfig,
  FastmailConformanceSeeds
>()('FastmailConformanceConfig') {}

export type FastmailConformanceRequirements =
  | ConnectorHttpClient
  | CredentialResolver
  | FastmailConformanceConfig

export type FastmailConformanceError = ConnectorError | ConformanceMismatch

export type FastmailConformanceCase = ConformanceCase<
  FastmailConformanceError,
  FastmailConformanceRequirements
>

const integration = makeIntegration({
  connectorId: 'fastmail',
  credentialBindings: [
    makeCredentialBinding({ slotId: 'fastmail.token', credentialRef: 'practice' })
  ]
})

const seed = (key: keyof FastmailConformanceSeeds) =>
  Effect.gen(function* () {
    const value = (yield* FastmailConformanceConfig)[key]

    if (!Schema.is(Id)(value))
      return yield* new ConformanceMismatch({ message: `precondition: missing or invalid ${key}` })

    return value
  })

const check = (
  id: string,
  docs: string,
  wire: string,
  run: FastmailConformanceCase['run']
): FastmailConformanceCase =>
  defineConformanceCase({ id, docs, wire, safety: 'read', fixtures: [`${id}.synthetic`], run })

export const fastmailConformanceCases: readonly FastmailConformanceCase[] = [
  check(
    'fastmail.session.mail',
    'RFC 8620 §2: primary accounts are keyed by capability.',
    'The session advertises a primary account with mail access.',
    Effect.gen(function* () {
      const result = yield* fastmailGetSessionAction.executeTyped({ integration, input: {} })

      if (Predicate.isTagged(result, 'Failure'))
        return yield* new ConformanceMismatch({ message: 'Session discovery failed' })
      const id = result.value.primaryAccounts[fastmailScopes.mail]
      yield* expectConformance(
        !!id && !!result.value.accounts[id]?.accountCapabilities[fastmailScopes.mail],
        'Missing primary mail account'
      )
    })
  ),
  check(
    'fastmail.mail.message',
    'RFC 8621 §4.2: Email/get returns body values keyed by part ID.',
    'The practice message has readable plain text and attachment metadata.',
    Effect.gen(function* () {
      const messageId = yield* seed('messageId')

      const result = yield* fastmailGetMessageAction.executeTyped({
        integration,
        input: { messageId }
      })

      yield* expectConformance(
        Predicate.isTagged(result, 'Success') &&
          result.value.id === messageId &&
          result.value.bodyMimeType === 'text/plain' &&
          !!result.value.body &&
          !result.value.encodingProblem &&
          result.value.attachments.length > 0,
        'Expected plain text and an attachment'
      )
    })
  ),
  check(
    'fastmail.mail.thread',
    'RFC 8621 §3: Thread/get supplies email IDs in thread order.',
    'The first page of the practice thread contains the practice message and excludes body text in metadata mode.',
    Effect.gen(function* () {
      const threadId = yield* seed('threadId')
      const messageId = yield* seed('messageId')

      const result = yield* fastmailGetThreadAction.executeTyped({
        integration,
        input: { threadId, format: 'metadata' }
      })

      yield* expectConformance(
        Predicate.isTagged(result, 'Success') &&
          result.value.messages.some(
            message =>
              message.id === messageId &&
              message.threadId === threadId &&
              message.body === undefined
          ),
        'Practice message missing from thread metadata'
      )
    })
  ),
  check(
    'fastmail.mail.missing',
    'RFC 8620 §5.1: absent records appear in notFound.',
    'An absent message produces a not-found outcome.',
    Effect.gen(function* () {
      const result = yield* fastmailGetMessageAction.executeTyped({
        integration,
        input: { messageId: 'M_yolk_absent', format: 'metadata' }
      })

      yield* expectConformance(
        Predicate.isTagged(result, 'Failure') &&
          result.error.code === 'fastmail_not_found' &&
          result.error.status === undefined,
        'Expected an absent message in a successful JMAP exchange'
      )
    })
  )
]
