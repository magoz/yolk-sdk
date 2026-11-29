import { Effect, Predicate } from 'effect'
import type { Scope } from 'effect'
import * as Schema from 'effect/Schema'
import type { ConnectorIntegration } from '../integration.ts'
import type { ConnectorBinaryHttpClient } from '../binary-http.ts'
import type {
  ConnectorFileStream,
  ConnectorFileTransferBudget,
  ConnectorFileTransferError
} from '../file-transfer.ts'
import {
  SafeText,
  decodeInput,
  failTransfer,
  fileBytes,
  readBytes,
  safeHttpsUrl,
  streamBytes,
  validateTransfer
} from '../transfer-internal.ts'

export type NotionDownloadFile =
  | {
      readonly type: 'file'
      readonly file: { readonly url: string; readonly expiry_time?: string }
    }
  | { readonly type: 'external'; readonly external: { readonly url: string } }

/**
 * Trusted host policy; not model parameters. Apply destination allowlists here and enforce
 * DNS/socket policy in the transport.
 */
export interface NotionFileDownloadPolicy {
  readonly allowHostedUrl: (url: URL) => boolean
  /** External attachments are denied unless explicitly authorized by host policy. */
  readonly allowExternalUrl?: (url: URL) => boolean
}

const File = Schema.Union([
  Schema.Struct({
    type: Schema.Literal('file'),
    file: Schema.Struct({ url: SafeText, expiry_time: Schema.optional(SafeText) })
  }),
  Schema.Struct({ type: Schema.Literal('external'), external: Schema.Struct({ url: SafeText }) })
])

/** The checked URL of a provider file object, within `policy`. */
const fileUrl = (
  integration: ConnectorIntegration,
  input: NotionDownloadFile,
  budget: ConnectorFileTransferBudget,
  policy: NotionFileDownloadPolicy
) =>
  Effect.gen(function* () {
    const limits = yield* validateTransfer(integration, 'notion', budget)
    const file = yield* decodeInput(File, input)
    const url = yield* safeHttpsUrl(file.type === 'file' ? file.file.url : file.external.url)

    if (
      policy === null ||
      !Predicate.isObjectOrArray(policy) ||
      !Predicate.isFunction(policy.allowHostedUrl)
    )
      return yield* failTransfer('invalid_input')

    const allowed =
      file.type === 'file' ? policy.allowHostedUrl(url) : policy.allowExternalUrl?.(url) === true

    if (!allowed) return yield* failTransfer('network_policy_rejected')

    return { limits, url }
  })

/**
 * Read provider file objects from pages/properties/blocks. No Notion bearer token ever reaches
 * download origins. Refresh expired URLs by rereading the owning object. file_upload IDs are not
 * download URLs.
 */
export const downloadNotionFile = (
  integration: ConnectorIntegration,
  input: NotionDownloadFile,
  budget: ConnectorFileTransferBudget,
  policy: NotionFileDownloadPolicy
) =>
  Effect.gen(function* () {
    const { limits, url } = yield* fileUrl(integration, input, budget, policy)
    const response = yield* readBytes(url.href, {}, limits)

    return fileBytes(response.bytes)
  })

/**
 * `downloadNotionFile` without holding the file: the same URL and policy checks, then the body
 * streamed through `ConnectorBinaryHttpClient.stream` (or one `request` chunk when the host has
 * none), failing with `response_too_large` past `maxBytes`. Only a declared length binds the body.
 * Closing the scope closes the connection.
 */
export const streamNotionFile = (
  integration: ConnectorIntegration,
  input: NotionDownloadFile,
  budget: ConnectorFileTransferBudget,
  policy: NotionFileDownloadPolicy
): Effect.Effect<
  ConnectorFileStream<ConnectorFileTransferError>,
  ConnectorFileTransferError,
  ConnectorBinaryHttpClient | Scope.Scope
> =>
  Effect.gen(function* () {
    const { limits, url } = yield* fileUrl(integration, input, budget, policy)

    return yield* streamBytes(url.href, {}, limits, undefined)
  })
