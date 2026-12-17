import { Effect } from 'effect'
import * as Schema from 'effect/Schema'
import { ConnectorBinaryWriteHttpClient } from '../binary-write-http.ts'
import { ConnectorFileTransferError, type ConnectorFileTransferBudget } from '../file-transfer.ts'
import type { ConnectorIntegration } from '../integration.ts'
import {
  checkResponse,
  credentialFailure,
  decodeInput,
  decodeMetadata,
  failTransfer,
  fileBytes,
  readBytes,
  singleHeader,
  streamBytes,
  validateTransfer,
  validateUpload,
  writeBytes
} from '../transfer-internal.ts'
import { davAuth, Etag, resourcePath, servers } from './dav-client.ts'
import { authorization, fastmailScopes, fastmailSessionUrl, Id } from './shared.ts'

const File = Schema.Struct({ path: resourcePath('files', false) })

const Blob = Schema.Struct({ accountId: Id, blobId: Id })

const mediaType = Schema.String.check(Schema.isPattern(/^[\x21-\x7e]+\/[\x21-\x7e]+$/u))

const Upload = Schema.Struct({ accountId: Id, type: mediaType })

const Uploaded = Schema.Struct({ accountId: Id, blobId: Id, type: Schema.String, size: Schema.Int })

const FileUpload = Schema.Struct({
  ...File.fields,
  type: mediaType,
  etag: Schema.optionalKey(Etag)
})

const TransferSession = Schema.Struct({
  accounts: Schema.Record(Id, Schema.Struct({ accountCapabilities: Schema.JsonObject })),
  downloadUrl: Schema.String,
  uploadUrl: Schema.String
})

const blobAccess = (
  integration: ConnectorIntegration,
  accountId: string,
  budget: ConnectorFileTransferBudget
) =>
  Effect.gen(function* () {
    const token = yield* authorization(integration, []).pipe(Effect.mapError(credentialFailure))
    const headers = { authorization: token }
    const response = yield* readBytes(fastmailSessionUrl, headers, budget, true)
    const session = yield* decodeMetadata(TransferSession, response.bytes)
    const scopes = session.accounts[accountId]?.accountCapabilities

    if (
      !scopes ||
      !(
        Object.hasOwn(scopes, fastmailScopes.mail) || Object.hasOwn(scopes, fastmailScopes.contacts)
      )
    ) {
      return yield* failTransfer('forbidden')
    }

    return { session, headers }
  })

export const blobDownloadUrl = (template: string, source: typeof Blob.Type) => {
  if (
    !/^https:\/\/(?:(?:api|jmap)\.fastmail\.com|(?:(?:ams|phl|stl)-)?www\.fastmailusercontent\.com)\/jmap\/download\/\{accountId\}\/\{blobId\}\/\{name\}(?:\?type=\{type\})?$/u.test(
      template
    )
  )
    return undefined

  return template
    .replace('{accountId}', source.accountId)
    .replace('{blobId}', source.blobId)
    .replace('{name}', 'download')
    .replace('{type}', 'application%2Foctet-stream')
}

const resolveBlob = (
  integration: ConnectorIntegration,
  input: typeof Blob.Type,
  limits: ConnectorFileTransferBudget
) =>
  Effect.gen(function* () {
    const budget = yield* validateTransfer(integration, 'fastmail', limits)
    const source = yield* decodeInput(Blob, input)
    const { session, headers } = yield* blobAccess(integration, source.accountId, budget)

    const url = blobDownloadUrl(session.downloadUrl, source)

    if (!url) return yield* failTransfer('invalid_metadata')

    return { source, budget, headers, url }
  })

const resolveFile = (
  integration: ConnectorIntegration,
  input: typeof File.Type,
  limits: ConnectorFileTransferBudget
) =>
  Effect.gen(function* () {
    const budget = yield* validateTransfer(integration, 'fastmail', limits)
    const source = yield* decodeInput(File, input)
    const auth = yield* davAuth(integration, 'files').pipe(Effect.mapError(credentialFailure))

    return {
      source,
      budget,
      headers: { authorization: auth.authorization },
      url: `${servers.files.origin}${source.path}`
    }
  })

type Target<A> = {
  readonly source: A
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
  readonly budget: ConnectorFileTransferBudget
}

const buffered = <A>({ url, headers, budget, source }: Target<A>) =>
  readBytes(url, headers, budget).pipe(
    Effect.map(response => ({ source, ...fileBytes(response.bytes) }))
  )

const streamed = <A>({ url, headers, budget, source }: Target<A>) =>
  streamBytes(url, headers, budget, undefined).pipe(Effect.map(result => ({ source, ...result })))

export const downloadFastmailBlob = (...args: Parameters<typeof resolveBlob>) =>
  resolveBlob(...args).pipe(Effect.flatMap(buffered))

export const streamFastmailBlob = (...args: Parameters<typeof resolveBlob>) =>
  resolveBlob(...args).pipe(Effect.flatMap(streamed))

export const downloadFastmailFile = (...args: Parameters<typeof resolveFile>) =>
  resolveFile(...args).pipe(Effect.flatMap(buffered))

export const streamFastmailFile = (...args: Parameters<typeof resolveFile>) =>
  resolveFile(...args).pipe(Effect.flatMap(streamed))

const uploadLimits = (budget: ConnectorFileTransferBudget) => ({
  maxUploadBytes: budget.maxBytes,
  maxBytes: budget.maxMetadataBytes,
  maxErrorBodyBytes: budget.maxErrorBodyBytes
})

export const uploadFastmailBlob = (
  integration: ConnectorIntegration,
  input: typeof Upload.Type & { readonly bytes: Uint8Array },
  limits: ConnectorFileTransferBudget
) =>
  Effect.gen(function* () {
    const budget = yield* validateTransfer(integration, 'fastmail', limits)
    const { type, accountId } = yield* decodeInput(Upload, input)
    yield* validateUpload(input.bytes, budget, Number.MAX_SAFE_INTEGER)
    const { session, headers } = yield* blobAccess(integration, accountId, budget)

    if (
      !/^https:\/\/(?:api|(?:ams|phl|stl)\.api|jmap)\.fastmail\.com\/jmap\/upload\/\{accountId\}\/?$/u.test(
        session.uploadUrl
      )
    ) {
      return yield* failTransfer('invalid_metadata')
    }

    const response = yield* writeBytes({
      method: 'POST',
      url: session.uploadUrl.replace('{accountId}', accountId),
      bytes: input.bytes,
      headers: { ...headers, 'content-type': type },
      successStatuses: [200, 201],
      credentials: 'omit',
      redirect: 'manual',
      ...uploadLimits(budget)
    })

    const result = yield* decodeMetadata(Uploaded, response.bytes)

    if (result.accountId !== accountId || result.size !== input.bytes.byteLength)
      return yield* failTransfer('invalid_metadata')

    return result
  })

/** Without an ETag, only create. Replacements require a matching strong ETag. */
export const uploadFastmailFile = (
  integration: ConnectorIntegration,
  input: typeof FileUpload.Type & { readonly bytes: Uint8Array },
  limits: ConnectorFileTransferBudget
) =>
  Effect.gen(function* () {
    const budget = yield* validateTransfer(integration, 'fastmail', limits)
    const { path, etag, type } = yield* decodeInput(FileUpload, input)
    yield* validateUpload(input.bytes, budget, Number.MAX_SAFE_INTEGER)

    const { authorization } = yield* davAuth(integration, 'files').pipe(
      Effect.mapError(credentialFailure)
    )

    const http = yield* ConnectorBinaryWriteHttpClient

    const response = yield* http
      .request({
        method: 'PUT',
        url: `${servers.files.origin}${path}`,
        bytes: input.bytes,
        headers: {
          authorization,
          'content-type': type,
          [etag ? 'if-match' : 'if-none-match']: etag ?? '*'
        },
        successStatuses: [200, 201],
        credentials: 'omit',
        redirect: 'manual',
        ...uploadLimits(budget)
      })
      .pipe(Effect.mapError(error => new ConnectorFileTransferError({ code: error.code })))

    // RFC 4918: a replacement can return 204 with no representation to decode.
    if (response.status !== 204)
      yield* checkResponse(response, budget.maxMetadataBytes, budget.maxErrorBodyBytes, true)

    return { path, etag: singleHeader(response.headers, 'etag') }
  })
