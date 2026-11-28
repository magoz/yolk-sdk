import { Effect } from 'effect'
import type { Scope } from 'effect'
import * as Schema from 'effect/Schema'
import type { ConnectorBinaryHttpClient } from '../binary-http.ts'
import { CredentialSlot } from '../credential.ts'
import type { CredentialResolver } from '../credential.ts'
import type { ConnectorIntegration } from '../integration.ts'
import { ConnectorFileTransferError } from '../file-transfer.ts'
import type { ConnectorFileStream, ConnectorFileTransferBudget } from '../file-transfer.ts'
import {
  OpaqueId,
  SafeText,
  credentialFailure,
  decodeInput,
  decodeMetadata,
  failTransfer,
  fileBytes,
  readBytes,
  safeToken,
  streamBytes,
  validateTransfer
} from '../transfer-internal.ts'
import { GoogleDriveFileOAuthCredentialSlot, googleOAuthSlotId } from './oauth.ts'
import { resolveGoogleAccessToken } from './shared.ts'

export const googleDriveReadonlyScope = 'https://www.googleapis.com/auth/drive.readonly'

export const GoogleDriveReadonlyOAuthCredentialSlot = CredentialSlot.make({
  id: googleOAuthSlotId,
  kind: 'oauth',
  requiredScopes: [googleDriveReadonlyScope]
})

export const googleDriveExportMaxBytes = 10_000_000

export interface GoogleDriveDownloadInput {
  readonly fileId: string
  readonly resourceKey?: string
}

export interface GoogleDriveExportInput extends GoogleDriveDownloadInput {
  readonly mimeType: string
}

/** Host-owned consent selection; metadata-only consent never authorizes file content. */
export interface GoogleDriveDownloadBudget extends ConnectorFileTransferBudget {
  readonly contentAccess?: 'app_files' | 'readonly'
}

type DriveDownloadHeaders = {
  readonly authorization: string
  'X-Goog-Drive-Resource-Keys'?: string
}

const Input = Schema.Struct({
  fileId: OpaqueId.check(Schema.isPattern(/^[A-Za-z0-9_-]+$/u)),
  resourceKey: Schema.optional(Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]+$/u)))
})

const isRevision = Schema.is(SafeText)

/**
 * A revision marker, or `undefined` when Drive sent none or one this helper cannot use (empty,
 * not a string, control characters). Revisions only help host reuse caches, so an odd value never
 * fails a download; Drive sends `version` as an int64 string.
 */
const revision = (value: unknown): string | undefined => (isRevision(value) ? value : undefined)

/** Only the revisions Drive sent usable, so an omitted one is absent rather than `undefined`. */
/** The revision fields of `GoogleDriveFileSource`, built only from usable values. */
interface DriveRevisions {
  version?: string
  headRevisionId?: string
}

const revisions = (version: unknown, headRevisionId: unknown): DriveRevisions => {
  const usable: DriveRevisions = {}
  const v = revision(version)
  const head = revision(headRevisionId)

  if (v !== undefined) usable.version = v

  if (head !== undefined) usable.headRevisionId = head

  return usable
}

const Metadata = Schema.Struct({
  id: OpaqueId,
  name: SafeText,
  mimeType: SafeText,
  size: Schema.optional(Schema.String.check(Schema.isPattern(/^\d+$/u))),
  // Revision markers for host reuse caches, read leniently by `revision`: never a failure.
  version: Schema.optional(Schema.Unknown),
  headRevisionId: Schema.optional(Schema.Unknown),
  capabilities: Schema.Struct({ canDownload: Schema.Boolean }),
  downloadRestrictions: Schema.optional(
    Schema.Struct({
      effectiveDownloadRestrictionWithContext: Schema.optional(
        Schema.Struct({
          restrictedForReaders: Schema.optional(Schema.Boolean),
          restrictedForWriters: Schema.optional(Schema.Boolean)
        })
      )
    })
  )
})

// Focused, compatible standard exports. Vids, Forms, folders and shortcuts are not exports.
const exportTypes = {
  'application/vnd.google-apps.document': [
    'application/pdf',
    'text/plain',
    'text/html',
    'application/zip',
    'application/rtf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.oasis.opendocument.text',
    'application/epub+zip',
    'text/markdown'
  ],
  'application/vnd.google-apps.spreadsheet': [
    'application/pdf',
    'text/csv',
    'text/tab-separated-values',
    'application/zip',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.oasis.opendocument.spreadsheet'
  ],
  'application/vnd.google-apps.presentation': [
    'application/pdf',
    'text/plain',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/vnd.oasis.opendocument.presentation'
  ],
  'application/vnd.google-apps.script': ['application/vnd.google-apps.script+json'],
  'application/vnd.google-apps.drawing': [
    'application/pdf',
    'image/jpeg',
    'image/png',
    'image/svg+xml'
  ]
}

const isDriveExportSource = (mimeType: string): mimeType is keyof typeof exportTypes =>
  Object.hasOwn(exportTypes, mimeType)

/** What to read from a file of a given type: its blob, an export, or nothing (refused). */
type ContentChoice =
  | { readonly kind: 'blob' }
  | { readonly kind: 'export'; readonly mimeType: string }
  | { readonly kind: 'none' }

type ExportChoice = (sourceMimeType: string) => ContentChoice

/**
 * Validate, authorize and read bounded metadata, then decide the content request: original blob
 * bytes, or an export in the format `choose` picks. Shared by every Drive byte helper.
 */
const prepare = (
  integration: ConnectorIntegration,
  input: GoogleDriveDownloadInput,
  budget: GoogleDriveDownloadBudget,
  requestedMimeType: string | undefined,
  choose: ExportChoice
) =>
  Effect.gen(function* () {
    const limits = yield* validateTransfer(integration, 'google', budget)
    const target = yield* decodeInput(Input, input)

    const access = yield* decodeInput(
      Schema.Literals(['app_files', 'readonly']),
      budget.contentAccess ?? 'app_files'
    )

    if (requestedMimeType !== undefined) yield* decodeInput(SafeText, requestedMimeType)

    const token = yield* resolveGoogleAccessToken(
      integration,
      access === 'readonly'
        ? GoogleDriveReadonlyOAuthCredentialSlot
        : GoogleDriveFileOAuthCredentialSlot
    ).pipe(Effect.mapError(credentialFailure), Effect.flatMap(safeToken))

    const headers: DriveDownloadHeaders = { authorization: `Bearer ${token}` }

    if (target.resourceKey !== undefined)
      headers['X-Goog-Drive-Resource-Keys'] = `${target.fileId}/${target.resourceKey}`
    const root = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(target.fileId)}`

    const fields =
      'id,name,mimeType,size,version,headRevisionId,capabilities(canDownload),downloadRestrictions(effectiveDownloadRestrictionWithContext)'

    const metadataResponse = yield* readBytes(
      `${root}?supportsAllDrives=true&fields=${encodeURIComponent(fields)}`,
      headers,
      limits,
      true
    )

    const metadata = yield* decodeMetadata(Metadata, metadataResponse.bytes)

    if (metadata.id !== target.fileId) return yield* failTransfer('invalid_metadata')

    // canDownload is caller-specific. Role restriction flags alone do not identify caller role.
    if (!metadata.capabilities.canDownload) return yield* failTransfer('not_downloadable')

    const choice = choose(metadata.mimeType)

    if (choice.kind === 'none') return yield* failTransfer('not_downloadable')
    const mimeType = choice.kind === 'export' ? choice.mimeType : undefined

    if (mimeType === undefined && metadata.mimeType.startsWith('application/vnd.google-apps.'))
      return yield* failTransfer('not_downloadable')

    if (
      mimeType !== undefined &&
      (!isDriveExportSource(metadata.mimeType) ||
        !exportTypes[metadata.mimeType].includes(mimeType))
    )
      return yield* failTransfer('not_downloadable')
    const size = metadata.size === undefined ? undefined : Number(metadata.size)

    if (size !== undefined && !Number.isSafeInteger(size))
      return yield* failTransfer('invalid_metadata')

    if (mimeType === undefined && size !== undefined && size > limits.maxBytes)
      return yield* failTransfer('response_too_large')

    return {
      url:
        mimeType === undefined
          ? `${root}?alt=media&supportsAllDrives=true`
          : `${root}/export?mimeType=${encodeURIComponent(mimeType)}`,
      headers,
      limits: {
        ...limits,
        maxBytes:
          mimeType === undefined
            ? limits.maxBytes
            : Math.min(limits.maxBytes, googleDriveExportMaxBytes)
      },
      // Drive's `size` is the blob's; an export's length is unknown until it arrives.
      size: mimeType === undefined ? size : undefined,
      source: {
        fileId: metadata.id,
        name: metadata.name,
        mimeType: mimeType ?? metadata.mimeType,
        sourceMimeType: metadata.mimeType,
        exported: mimeType !== undefined,
        ...revisions(metadata.version, metadata.headRevisionId)
      }
    }
  })

const transfer = (
  integration: ConnectorIntegration,
  input: GoogleDriveDownloadInput,
  budget: GoogleDriveDownloadBudget,
  requestedMimeType: string | undefined,
  choose: ExportChoice
) =>
  Effect.gen(function* () {
    const plan = yield* prepare(integration, input, budget, requestedMimeType, choose)
    const r = yield* readBytes(plan.url, plan.headers, plan.limits)

    if (plan.size !== undefined && plan.size !== r.bytes.byteLength)
      return yield* failTransfer('partial_content')

    return { ...fileBytes(r.bytes), source: plan.source }
  })

const streamed = (
  integration: ConnectorIntegration,
  input: GoogleDriveDownloadInput,
  budget: GoogleDriveDownloadBudget,
  requestedMimeType: string | undefined,
  choose: ExportChoice
) =>
  Effect.gen(function* () {
    const plan = yield* prepare(integration, input, budget, requestedMimeType, choose)
    const sized = yield* streamBytes(plan.url, plan.headers, plan.limits, plan.size)
    const stream: GoogleDriveDownloadStream = { ...sized, source: plan.source }

    return stream
  })

const original: ExportChoice = () => ({ kind: 'blob' })

const exportAs =
  (mimeType: string): ExportChoice =>
  () => ({ kind: 'export', mimeType })

/** Blob bytes only; metadata checked before content. No abuse acknowledgement or shortcut chasing. */
export const downloadGoogleDriveFile = (
  integration: ConnectorIntegration,
  input: GoogleDriveDownloadInput,
  budget: GoogleDriveDownloadBudget
) => transfer(integration, input, budget, undefined, original)

/** Generated export, not original blob content. CSV/TSV cover the first sheet. */
export const exportGoogleDriveFile = (
  integration: ConnectorIntegration,
  input: GoogleDriveExportInput,
  budget: GoogleDriveDownloadBudget
) =>
  Effect.gen(function* () {
    const { mimeType } = yield* decodeInput(Schema.Struct({ mimeType: SafeText }), input)

    return yield* transfer(integration, input, budget, mimeType, exportAs(mimeType))
  })

/** What a Drive download or export answers about its source, buffered or streamed. */
export interface GoogleDriveFileSource {
  readonly fileId: string
  readonly name: string
  /** The bytes' type: the export format, or the blob's own type. */
  readonly mimeType: string
  readonly sourceMimeType: string
  readonly exported: boolean
  /**
   * Drive's file `version`, which grows with every change (metadata included): a revision for host
   * reuse caches, not a content hash.
   */
  readonly version?: string | undefined
  /** The blob's head revision id (blobs only); changes only when the content changes. */
  readonly headRevisionId?: string | undefined
}

/** Host-only streamed download or export. Readable only inside the scope that opened it. */
export interface GoogleDriveDownloadStream extends ConnectorFileStream<ConnectorFileTransferError> {
  readonly source: GoogleDriveFileSource
}

/**
 * `downloadGoogleDriveFile` without holding the file: the same metadata checks, slots and errors,
 * but the blob streams through `ConnectorBinaryHttpClient.stream` (or one `request` chunk when
 * the host has none). It fails with `response_too_large` past `maxBytes` and, when Drive reported
 * a `size`, with `partial_content` unless it ends at exactly that many bytes. Closing the scope
 * closes the connection.
 */
export const streamGoogleDriveFile = (
  integration: ConnectorIntegration,
  input: GoogleDriveDownloadInput,
  budget: GoogleDriveDownloadBudget
): Effect.Effect<
  GoogleDriveDownloadStream,
  ConnectorFileTransferError,
  ConnectorBinaryHttpClient | CredentialResolver | Scope.Scope
> => streamed(integration, input, budget, undefined, original)

/** `exportGoogleDriveFile`, streamed like `streamGoogleDriveFile`; exports stay capped at 10 MB. */
export const streamGoogleDriveExport = (
  integration: ConnectorIntegration,
  input: GoogleDriveExportInput,
  budget: GoogleDriveDownloadBudget
): Effect.Effect<
  GoogleDriveDownloadStream,
  ConnectorFileTransferError,
  ConnectorBinaryHttpClient | CredentialResolver | Scope.Scope
> =>
  Effect.gen(function* () {
    const { mimeType } = yield* decodeInput(Schema.Struct({ mimeType: SafeText }), input)

    return yield* streamed(integration, input, budget, mimeType, exportAs(mimeType))
  })

/**
 * The text format each Google-native type exports to for `exportGoogleDriveText`: Docs as
 * Markdown (keeps headings, lists and links), Sheets as CSV (the first sheet only), Slides as
 * plain text. Other types (Drawings, Apps Script, Forms, Vids) have no text export here.
 */
export const googleDriveTextExportTypes = {
  'application/vnd.google-apps.document': 'text/markdown',
  'application/vnd.google-apps.spreadsheet': 'text/csv',
  'application/vnd.google-apps.presentation': 'text/plain'
} as const

const isTextExportSource = (
  mimeType: string
): mimeType is keyof typeof googleDriveTextExportTypes =>
  Object.hasOwn(googleDriveTextExportTypes, mimeType)

const textExport: ExportChoice = sourceMimeType =>
  isTextExportSource(sourceMimeType)
    ? { kind: 'export', mimeType: googleDriveTextExportTypes[sourceMimeType] }
    : { kind: 'none' }

/** A Google-native file's text, exported by Drive. Host-only; the host decides what reads it. */
export interface GoogleDriveTextExport {
  readonly text: string
  /** UTF-8 bytes of the export as Drive sent it (a leading byte order mark included). */
  readonly byteLength: number
  readonly source: GoogleDriveFileSource
}

/**
 * Export a Google Doc, Sheet or Slides file as text (`googleDriveTextExportTypes`) through Drive's
 * export, so the host needs no binary download or document parser. The format follows the file's
 * own type, read from its metadata first; any other type (blobs included) fails with
 * `not_downloadable`. Bounded by `maxBytes` and Drive's 10 MB export cap. Text that is not valid
 * UTF-8 fails with `invalid_metadata`; a leading byte order mark is dropped.
 */
export const exportGoogleDriveText = (
  integration: ConnectorIntegration,
  input: GoogleDriveDownloadInput,
  budget: GoogleDriveDownloadBudget
): Effect.Effect<
  GoogleDriveTextExport,
  ConnectorFileTransferError,
  ConnectorBinaryHttpClient | CredentialResolver
> =>
  Effect.gen(function* () {
    const exported = yield* transfer(integration, input, budget, undefined, textExport)

    const text = yield* Effect.try({
      try: () => new TextDecoder('utf-8', { fatal: true }).decode(exported.bytes),
      // `ConnectorFileTransferError` has no content code; `invalid_metadata` already means "the
      // provider answered something this helper cannot read", and adding a code would break
      // exhaustive host switches over the shared error.
      catch: () => new ConnectorFileTransferError({ code: 'invalid_metadata' })
    })

    return { text, byteLength: exported.byteLength, source: exported.source }
  })
