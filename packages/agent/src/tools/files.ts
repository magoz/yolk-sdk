import { Effect, Option, Predicate, Result } from 'effect'
import type { Scope, Stream } from 'effect'
import * as Schema from 'effect/Schema'
import {
  base64ToBytes,
  FilePart,
  fileUnavailable,
  isFileId,
  noFileStoreReason,
  normalizeFileMimeType,
  omittedFilePart,
  refAttachmentSource,
  replaceLoneSurrogates,
  ToolFileCapture,
  ToolResult,
  type AudioPart,
  type ContentPart,
  type DocumentPart,
  type FileDescriptor,
  type FileStored,
  type ImagePart,
  type ToolFileOutput,
  type ToolFileValue
} from '@yolk-sdk/agent/protocol'

/**
 * Store failures. `not_found`: no such file in the store's scope (a foreign `fileId` reads as
 * missing). `too_large`: over the caller's byte bound. `unavailable`: storage could not answer.
 */
export class FileStoreError extends Schema.TaggedError<FileStoreError>()('FileStoreError', {
  reason: Schema.Literals(['not_found', 'too_large', 'unavailable']),
  message: Schema.String
}) {}

/**
 * A stored file's bytes as a stream, their count known before the first byte (`FileStoreApi`'s
 * `stream`). `body` yields exactly `size` bytes, or fails: it never ends short as if complete.
 */
export type FileStoreStream = {
  readonly size: number
  readonly body: Stream.Stream<Uint8Array, FileStoreError>
}

/**
 * Host-owned file storage bound to one scope (for example a workspace and session), ADR 0009.
 * The host derives the scope; the model never supplies it, so a `fileId` from another scope does
 * not resolve: `head` answers `None` for it, as for any file the scope does not hold, and that is
 * what keeps a `FileStored` of another scope from becoming a `FileRef`. `put` is idempotent for
 * the same bytes.
 */
export type FileStoreApi = {
  readonly put: (input: {
    readonly bytes: Uint8Array
    readonly name: string
    readonly mimeType: string
  }) => Effect.Effect<FileDescriptor, FileStoreError>
  readonly head: (fileId: string) => Effect.Effect<Option.Option<FileDescriptor>, FileStoreError>
  readonly read: (input: {
    readonly fileId: string
    readonly maxBytes: number
  }) => Effect.Effect<Uint8Array, FileStoreError>
  readonly signRead: (input: {
    readonly fileId: string
    readonly ttlSeconds: number
  }) => Effect.Effect<string, FileStoreError>
  /**
   * Optional: a file's bytes as a stream, so a caller that sends them on (an upload) holds a
   * chunk at a time, never the file. The body is valid only inside the scope; closing it cancels
   * the read. Callers that need the bytes whole use `read`; callers that can stream use this when
   * present and `read` otherwise.
   */
  readonly stream?: (fileId: string) => Effect.Effect<FileStoreStream, FileStoreError, Scope.Scope>
  /**
   * Optional: `put` of bytes that arrive as a stream (a code mode script's `file_save` content),
   * held a chunk at a time, never whole. It answers what `put` answers for the same bytes (the
   * same `fileId`). `body.stream` yields exactly `body.size` bytes or fails; when it fails, or the
   * call is interrupted, nothing is stored and the call fails with that error.
   */
  readonly putStream?: <E>(input: {
    readonly name: string
    readonly mimeType: string
    readonly body: FileStoreStreamBody<E>
  }) => Effect.Effect<FileDescriptor, FileStoreError | E>
}

/** Bytes `FileStoreApi.putStream` stores: exactly `size` of them, or a failure. */
export type FileStoreStreamBody<E> = {
  readonly size: number
  readonly stream: Stream.Stream<Uint8Array, E>
}

/** Default bound of one captured file (100 MiB). */
export const defaultMaxCapturedFileBytes = 100 * 1024 * 1024

/**
 * `resolveTools({ files })`: capture bytes from tool results into `store`. Pass it only on
 * surfaces allowed to capture; without it, inline file parts become "not captured" labels.
 */
export type ToolFileCaptureOptions = {
  readonly store: FileStoreApi
  readonly maxFileBytes?: number
}

type InlineAttachmentPart = ImagePart | DocumentPart | AudioPart

const base64DecodedBytes = (data: string) => {
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0

  return Math.floor((data.length * 3) / 4) - padding
}

const decodeBase64 = (data: string) =>
  Effect.try({
    try: () => base64ToBytes(data),
    catch: () => 'invalid base64'
  })

const defaultName = (part: FilePart | InlineAttachmentPart) =>
  part.filename ??
  (Predicate.isTagged(part, 'Image')
    ? 'image'
    : Predicate.isTagged(part, 'Audio')
      ? 'audio'
      : 'file')

type Stored = Result.Result<FileDescriptor, string>

const storeBytes = (
  bytes: Uint8Array,
  name: string,
  mimeType: string,
  options: ToolFileCaptureOptions
): Effect.Effect<Stored> =>
  bytes.byteLength > (options.maxFileBytes ?? defaultMaxCapturedFileBytes)
    ? Effect.succeed(Result.fail('too large'))
    : options.store.put({ bytes, name, mimeType: normalizeFileMimeType(mimeType) }).pipe(
        Effect.map((file): Stored => Result.succeed(file)),
        Effect.catchTag('FileStoreError', error =>
          Effect.logWarning('Tool result file was not captured', { reason: error.reason }).pipe(
            Effect.as<Stored>(Result.fail('storage unavailable'))
          )
        )
      )

const storeInline = (
  data: string,
  name: string,
  mimeType: string,
  options: ToolFileCaptureOptions
): Effect.Effect<Stored> => {
  const maxBytes = options.maxFileBytes ?? defaultMaxCapturedFileBytes

  if (base64DecodedBytes(data) > maxBytes) {
    return Effect.succeed(Result.fail('too large'))
  }

  return decodeBase64(data).pipe(
    Effect.flatMap(bytes => storeBytes(bytes, name, mimeType, options)),
    Effect.catch(reason => Effect.succeed<Stored>(Result.fail(reason)))
  )
}

const notFound = 'not found'

// A `FileStored` is checked, never stored or read: the store's scope must hold the file under its
// `fileId` with its `size`. The `FileRef` names it as the tool did, as `put` answers for bytes.
const verifyStored = (
  file: FileStored,
  options: ToolFileCaptureOptions
): Effect.Effect<ToolFileValue> => {
  if (!isFileId(file.fileId)) return Effect.succeed(fileUnavailable(file, notFound))

  if (file.size > (options.maxFileBytes ?? defaultMaxCapturedFileBytes)) {
    return Effect.succeed(fileUnavailable(file, 'too large'))
  }

  return options.store.head(file.fileId).pipe(
    Effect.map(
      Option.match({
        onNone: (): ToolFileValue => fileUnavailable(file, notFound),
        onSome: (stored): ToolFileValue =>
          stored.fileId !== file.fileId
            ? fileUnavailable(file, notFound)
            : stored.size !== file.size
              ? fileUnavailable(file, 'size mismatch')
              : {
                  fileId: stored.fileId,
                  name: replaceLoneSurrogates(file.name),
                  mimeType: normalizeFileMimeType(file.mimeType),
                  size: stored.size
                }
      })
    ),
    Effect.catchTag('FileStoreError', error =>
      error.reason === 'not_found'
        ? Effect.succeed(fileUnavailable(file, notFound))
        : Effect.logWarning('Tool result file was not verified', { reason: error.reason }).pipe(
            Effect.as(fileUnavailable(file, 'storage unavailable'))
          )
    )
  )
}

/**
 * The `ToolFileCapture` that `resolveTools` provides to every registration it runs (ADR 0013): it
 * stores the `FileBytes` of typed tool outputs in `options.store` (bounded by `maxFileBytes`) and
 * checks each `FileStored` through `options.store.head` (same bound; `not found` when the store's
 * scope does not hold it, `size mismatch` when it holds another size), and without `options`
 * answers every file as unavailable (`no file store`). Never fails.
 */
export const makeToolFileCapture = (
  options: ToolFileCaptureOptions | undefined
): ToolFileCapture['Service'] =>
  ToolFileCapture.of({
    capture: (file: ToolFileOutput): Effect.Effect<ToolFileValue> => {
      if (options === undefined) return Effect.succeed(fileUnavailable(file, noFileStoreReason))

      // The tag, not the class: a `FileStored` of another installed copy of this package is still
      // a stored file, never bytes.
      if (Predicate.isTagged(file, 'FileStored')) return verifyStored(file, options)

      return storeBytes(file.bytes, file.name, file.mimeType, options).pipe(
        Effect.map(
          Result.match({
            onFailure: (reason): ToolFileValue => fileUnavailable(file, reason),
            onSuccess: (stored): ToolFileValue => ({
              fileId: stored.fileId,
              name: stored.name,
              mimeType: stored.mimeType,
              size: stored.size
            })
          })
        )
      )
    }
  })

type Captured = {
  readonly parts: ReadonlyArray<ContentPart>
  readonly files: ReadonlyArray<FileDescriptor>
}

// A structural "not captured" marker; providers lower it to the same label as before.
const notCaptured = (part: FilePart, reason: string): Captured => ({
  parts: [omittedFilePart({ name: defaultName(part), mimeType: part.mimeType, reason })],
  files: []
})

const captureFilePart = (
  part: FilePart,
  options: ToolFileCaptureOptions | undefined,
  uncapturedReason: string
): Effect.Effect<Captured> => {
  if (!Predicate.isTagged(part.source, 'InlineBase64')) {
    return Effect.succeed({ parts: [part], files: [] })
  }

  if (options === undefined) return Effect.succeed(notCaptured(part, uncapturedReason))

  return storeInline(part.source.data, defaultName(part), part.mimeType, options).pipe(
    Effect.map(
      Result.match({
        onFailure: (reason): Captured => notCaptured(part, reason),
        onSuccess: (file): Captured => ({
          parts: [
            FilePart.make({
              source: refAttachmentSource(file.fileId),
              mimeType: file.mimeType,
              filename: file.name,
              size: file.size
            })
          ],
          files: [file]
        })
      })
    )
  )
}

// Viewable parts keep their inline source (the model still sees them); the stored copy is what
// the model can move, named by the `File` part (lowered to its label) that follows the part.
const captureViewablePart = (
  part: InlineAttachmentPart,
  options: ToolFileCaptureOptions | undefined
): Effect.Effect<Captured> => {
  if (options === undefined || !Predicate.isTagged(part.source, 'InlineBase64')) {
    return Effect.succeed({ parts: [part], files: [] })
  }

  return storeInline(part.source.data, defaultName(part), part.mimeType, options).pipe(
    Effect.map(
      Result.match({
        onFailure: (): Captured => ({ parts: [part], files: [] }),
        onSuccess: (file): Captured => ({
          parts: [
            part,
            FilePart.make({
              source: refAttachmentSource(file.fileId),
              mimeType: file.mimeType,
              filename: file.name,
              size: file.size
            })
          ],
          files: [file]
        })
      })
    )
  )
}

const capturePart = (
  part: ContentPart,
  options: ToolFileCaptureOptions | undefined,
  uncapturedReason: string
): Effect.Effect<Captured> => {
  if (Predicate.isTagged(part, 'File')) return captureFilePart(part, options, uncapturedReason)

  if (Predicate.isTagged(part, 'Text')) return Effect.succeed({ parts: [part], files: [] })

  return captureViewablePart(part, options)
}

// Capture emits a viewable part followed by its `File` part (`Ref` or `Omitted`, same MIME type):
// such a pair is already captured, so capturing again changes nothing.
const isCapturedViewable = (part: ContentPart, next: ContentPart | undefined) =>
  !Predicate.isTagged(part, 'Text') &&
  !Predicate.isTagged(part, 'File') &&
  next !== undefined &&
  Predicate.isTagged(next, 'File') &&
  (Predicate.isTagged(next.source, 'Ref') || Predicate.isTagged(next.source, 'Omitted')) &&
  normalizeFileMimeType(next.mimeType) === normalizeFileMimeType(part.mimeType)

const isCapturable = (
  part: ContentPart,
  next: ContentPart | undefined,
  options: ToolFileCaptureOptions | undefined
) =>
  !Predicate.isTagged(part, 'Text') &&
  Predicate.isTagged(part.source, 'InlineBase64') &&
  (options !== undefined || Predicate.isTagged(part, 'File')) &&
  !isCapturedViewable(part, next)

const hasCapturable = (
  parts: ReadonlyArray<ContentPart>,
  options: ToolFileCaptureOptions | undefined
) => parts.some((part, index) => isCapturable(part, parts[index + 1], options))

type ToolResultFields = {
  toolCallId: string
  content: ToolResult['content']
  isError?: boolean
  structuredContent?: unknown
  acceptance?: ToolResult['acceptance']
  nestedCalls?: ToolResult['nestedCalls']
  usage?: ToolResult['usage']
  usageIncomplete?: ToolResult['usageIncomplete']
  files?: ToolResult['files']
}

const withCaptured = (result: ToolResult, captured: ReadonlyArray<Captured>) => {
  const fields: ToolResultFields = {
    toolCallId: result.toolCallId,
    content: captured.flatMap(item => item.parts)
  }

  if (result.isError !== undefined) fields.isError = result.isError

  if (result.structuredContent !== undefined) fields.structuredContent = result.structuredContent

  if (result.acceptance !== undefined) fields.acceptance = result.acceptance

  if (result.nestedCalls !== undefined) fields.nestedCalls = result.nestedCalls

  if (result.usage !== undefined) fields.usage = result.usage

  if (result.usageIncomplete !== undefined) fields.usageIncomplete = result.usageIncomplete

  const files = [...(result.files ?? []), ...captured.flatMap(item => item.files)]

  if (files.length > 0) fields.files = files

  return ToolResult.make(fields)
}

/**
 * Capture the bytes of one tool result (ADR 0009). With `options`, inline `File` parts are stored
 * and rewritten to `Ref { id: fileId }` (the model sees their label), inline image, document and
 * audio parts are stored and followed by a `File` part with that `Ref`, and `ToolResult.files`
 * lists every captured file. Without `options`, or when storing fails or the file is over the
 * bound, inline `File` parts become `Omitted { reason }` (`uncapturedReason` names why without a
 * store; the model sees a "not captured" label): base64 never reaches the model. A viewable part
 * already followed by its `File` part is left as it is, so capturing twice changes nothing.
 * Results without inline bytes are returned unchanged. Never fails.
 */
export const captureToolResultFiles = (
  result: ToolResult,
  options: ToolFileCaptureOptions | undefined,
  uncapturedReason = 'no file store'
): Effect.Effect<ToolResult> => {
  const content = result.content

  if (Predicate.isString(content) || !hasCapturable(content, options)) {
    return Effect.succeed(result)
  }

  return Effect.forEach(content, (part, index) =>
    isCapturable(part, content[index + 1], options)
      ? capturePart(part, options, uncapturedReason)
      : Effect.succeed<Captured>({ parts: [part], files: [] })
  ).pipe(Effect.map(captured => withCaptured(result, captured)))
}
