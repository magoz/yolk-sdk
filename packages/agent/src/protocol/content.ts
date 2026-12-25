import { Array as Arr, Effect, Match, Option, Predicate } from 'effect'
import * as Schema from 'effect/Schema'
import { fileLabel, fileNotCapturedLabel, isFileId } from './file.ts'

export class TextPart extends Schema.TaggedClass<TextPart>()('Text', {
  text: Schema.String
}) {}

export class InlineBase64AttachmentSource extends Schema.TaggedClass<InlineBase64AttachmentSource>()(
  'InlineBase64',
  {
    data: Schema.String
  }
) {}

export class UrlAttachmentSource extends Schema.TaggedClass<UrlAttachmentSource>()('Url', {
  url: Schema.String
}) {}

export class RefAttachmentSource extends Schema.TaggedClass<RefAttachmentSource>()('Ref', {
  id: Schema.String
}) {}

export const AttachmentSource = Schema.Union([
  InlineBase64AttachmentSource,
  UrlAttachmentSource,
  RefAttachmentSource
])

export type AttachmentSource = typeof AttachmentSource.Type

export class ImagePart extends Schema.TaggedClass<ImagePart>()('Image', {
  source: AttachmentSource,
  mimeType: Schema.String,
  filename: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  width: Schema.optional(Schema.Number),
  height: Schema.optional(Schema.Number)
}) {}

export class DocumentPart extends Schema.TaggedClass<DocumentPart>()('Document', {
  source: AttachmentSource,
  mimeType: Schema.String,
  filename: Schema.String,
  title: Schema.optional(Schema.String)
}) {}

export class AudioPart extends Schema.TaggedClass<AudioPart>()('Audio', {
  source: AttachmentSource,
  mimeType: Schema.String,
  filename: Schema.optional(Schema.String),
  durationMs: Schema.optional(Schema.Number)
}) {}

/**
 * Bytes that were not stored (ADR 0013): no file store, over the size bound, or storage failed.
 * Only a `FilePart` can carry it; the model sees a "not captured" label naming `reason`.
 */
export class OmittedFileSource extends Schema.TaggedClass<OmittedFileSource>()('Omitted', {
  reason: Schema.String
}) {}

/**
 * Where a `FilePart`'s bytes are: the attachment sources, or `Omitted` when capture dropped them.
 */
export const FileSource = Schema.Union([
  InlineBase64AttachmentSource,
  UrlAttachmentSource,
  RefAttachmentSource,
  OmittedFileSource
])

export type FileSource = typeof FileSource.Type

/**
 * Bytes the agent can move between tools, not content for the model to view (ADR 0009). Producers
 * emit an `InlineBase64` source; tool resolution captures it into the host file store and rewrites
 * it to `Ref { id: fileId }`, or to `Omitted { reason }` when it cannot store them. Providers lower
 * it to its text label only, never as an attachment.
 */
export class FilePart extends Schema.TaggedClass<FilePart>()('File', {
  source: FileSource,
  mimeType: Schema.String,
  filename: Schema.optional(Schema.String),
  size: Schema.optional(Schema.Number)
}) {}

export const ContentPart = Schema.Union([TextPart, ImagePart, DocumentPart, AudioPart, FilePart])

export type ContentPart = typeof ContentPart.Type

export const Content = Schema.Union([Schema.String, Schema.Array(ContentPart)])

export type Content = typeof Content.Type

export type AttachmentContentPart = ImagePart | DocumentPart | AudioPart

export type AttachmentSourceResolver<E = never, R = never> = (
  part: AttachmentContentPart
) => Effect.Effect<AttachmentSource, E, R>

const resolveContentPartAttachmentSource = <E, R>(
  part: ContentPart,
  resolver: AttachmentSourceResolver<E, R>
): Effect.Effect<ContentPart, E, R> =>
  Match.value(part).pipe(
    Match.tag('Text', current => Effect.succeed(current)),
    Match.tag('Image', current =>
      resolver(current).pipe(
        Effect.map(source =>
          ImagePart.make({
            source,
            mimeType: current.mimeType,
            filename: current.filename,
            title: current.title,
            width: current.width,
            height: current.height
          })
        )
      )
    ),
    Match.tag('Document', current =>
      resolver(current).pipe(
        Effect.map(source =>
          DocumentPart.make({
            source,
            mimeType: current.mimeType,
            filename: current.filename,
            title: current.title
          })
        )
      )
    ),
    Match.tag('Audio', current =>
      resolver(current).pipe(
        Effect.map(source =>
          AudioPart.make({
            source,
            mimeType: current.mimeType,
            filename: current.filename,
            durationMs: current.durationMs
          })
        )
      )
    ),
    // Files are never provider attachments: they lower to their label, so nothing to resolve.
    Match.tag('File', current => Effect.succeed(current)),
    Match.exhaustive
  )

export const resolveContentAttachmentSources = <E, R>(
  content: Content,
  resolver: AttachmentSourceResolver<E, R>
): Effect.Effect<Content, E, R> =>
  Predicate.isString(content)
    ? Effect.succeed(content)
    : Effect.forEach(content, part => resolveContentPartAttachmentSource(part, resolver))

/**
 * The model-visible text of a file part: its label when captured (`Ref` to a file id), otherwise a
 * "not captured" line (with the `Omitted` reason). Inline bytes are never rendered.
 */
export const filePartText = (part: FilePart) => {
  const name = part.filename ?? 'file'
  const source = part.source

  if (Predicate.isTagged(source, 'Ref') && isFileId(source.id)) {
    return part.size === undefined
      ? fileLabel({ fileId: source.id, name, mimeType: part.mimeType })
      : fileLabel({ fileId: source.id, name, mimeType: part.mimeType, size: part.size })
  }

  return fileNotCapturedLabel({
    name,
    mimeType: part.mimeType,
    reason: Predicate.isTagged(source, 'Omitted') ? source.reason : 'no file store'
  })
}

/** An `Omitted` file part: the structural "not captured" marker capture leaves for the model. */
export const omittedFilePart = (input: {
  readonly name: string
  readonly mimeType: string
  readonly reason: string
}) =>
  FilePart.make({
    source: OmittedFileSource.make({ reason: input.reason }),
    mimeType: input.mimeType,
    filename: input.name
  })

export const contentPartText = (part: ContentPart) =>
  Match.value(part).pipe(
    Match.tag('Text', current => current.text),
    Match.tag('Image', 'Document', 'Audio', () => ''),
    Match.tag('File', filePartText),
    Match.exhaustive
  )

export const contentPartPreview = (part: ContentPart) =>
  Match.value(part).pipe(
    Match.tag('Text', current => current.text),
    Match.tag('Image', () => 'Image'),
    Match.tag('Document', current => `Document: ${current.title ?? current.filename}`),
    Match.tag('Audio', () => 'Audio'),
    Match.tag('File', current => `File: ${current.filename ?? current.mimeType}`),
    Match.exhaustive
  )

const loneSurrogates = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

/**
 * Replace lone UTF-16 surrogates with U+FFFD. Models emit them in transcripts
 * and tool arguments; they are valid JS strings but unencodable as UTF-8, so
 * provider APIs and storage backends can reject payloads containing them.
 */
export const replaceLoneSurrogates = (text: string) => text.replace(loneSurrogates, '\uFFFD')

/**
 * Deep-apply `replaceLoneSurrogates` to every string (keys included) in a
 * JSON-shaped value. Providers harden lowered request bodies with this before
 * serialization so junk in replayed transcripts cannot poison model calls;
 * hosts may also use it when persisting model-produced JSON.
 */
export const replaceLoneSurrogatesDeep = (value: unknown): unknown => {
  if (Predicate.isString(value)) return replaceLoneSurrogates(value)

  if (Array.isArray(value)) return value.map(replaceLoneSurrogatesDeep)

  if (Predicate.isObjectOrArray(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        replaceLoneSurrogates(key),
        replaceLoneSurrogatesDeep(entry)
      ])
    )
  }

  return value
}

export const contentText = (content: Content) =>
  Predicate.isString(content) ? content : Arr.map(content, contentPartText).join('')

export const contentPreview = (content: Content) =>
  Predicate.isString(content) ? content : Arr.map(content, contentPartPreview).join(', ')

export const contentParts = (content: Content): ReadonlyArray<ContentPart> =>
  Predicate.isString(content) ? [TextPart.make({ text: content })] : content

export const isContentEmpty = (content: Content) =>
  Predicate.isString(content)
    ? content.length === 0
    : content.length === 0 ||
      Arr.every(content, part => Predicate.isTagged(part, 'Text') && part.text.length === 0)

export const appendTextToContent = (content: Content, text: string): Content => {
  if (Predicate.isString(content)) {
    return `${content}${text}`
  }

  return Option.match(Arr.last(content), {
    onNone: () => [TextPart.make({ text })],
    onSome: last =>
      !Predicate.isTagged(last, 'Text')
        ? [...content, TextPart.make({ text })]
        : Arr.map(content, (part, index) =>
            index === content.length - 1 && Predicate.isTagged(part, 'Text')
              ? TextPart.make({ text: `${part.text}${text}` })
              : part
          )
  })
}

export const inlineBase64AttachmentSource = (data: string) =>
  InlineBase64AttachmentSource.make({ data })

export const urlAttachmentSource = (url: string) => UrlAttachmentSource.make({ url })

export const refAttachmentSource = (id: string) => RefAttachmentSource.make({ id })

export const inlineBase64Source = inlineBase64AttachmentSource

const base64ChunkBytes = 0x8000

/** Standard base64 of `bytes`, chunked so large files do not exceed argument limits. */
export const bytesToBase64 = (bytes: Uint8Array) => {
  let binary = ''

  for (let offset = 0; offset < bytes.length; offset += base64ChunkBytes) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + base64ChunkBytes))
  }

  return globalThis.btoa(binary)
}

/**
 * Bytes of standard base64 (throws on invalid input, like `atob`). Copies into one preallocated
 * array: `Uint8Array.from(binary, mapFn)` first collects every character into a list, which
 * costs tens of bytes per decoded byte (~0.7 GB for 20 MiB).
 */
export const base64ToBytes = (data: string) => {
  const binary = globalThis.atob(data)
  const bytes = new Uint8Array(binary.length)

  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)

  return bytes
}

/** A `FilePart` carrying `bytes` inline, for tools that yield files (ADR 0009). */
export const filePartFromBytes = (input: {
  readonly bytes: Uint8Array
  readonly mimeType: string
  readonly filename?: string
}) =>
  input.filename === undefined
    ? FilePart.make({
        source: inlineBase64AttachmentSource(bytesToBase64(input.bytes)),
        mimeType: input.mimeType,
        size: input.bytes.byteLength
      })
    : FilePart.make({
        source: inlineBase64AttachmentSource(bytesToBase64(input.bytes)),
        mimeType: input.mimeType,
        filename: input.filename,
        size: input.bytes.byteLength
      })

export const attachmentSourcePreview = (source: FileSource) =>
  Match.value(source).pipe(
    Match.tag('InlineBase64', () => 'inline'),
    Match.tag('Url', current => current.url),
    Match.tag('Ref', current => current.id),
    Match.tag('Omitted', current => `omitted (${current.reason})`),
    Match.exhaustive
  )

export const attachmentSourceDataUrl = (source: FileSource, mimeType: string) =>
  Match.value(source).pipe(
    Match.tag('InlineBase64', current => Option.some(`data:${mimeType};base64,${current.data}`)),
    Match.tag('Url', 'Ref', 'Omitted', () => Option.none<string>()),
    Match.exhaustive
  )

export const attachmentSourceUrl = (source: FileSource, mimeType: string) =>
  Match.value(source).pipe(
    Match.tag('InlineBase64', current => Option.some(`data:${mimeType};base64,${current.data}`)),
    Match.tag('Url', current => Option.some(current.url)),
    Match.tag('Ref', 'Omitted', () => Option.none<string>()),
    Match.exhaustive
  )

const normalizeMimeType = (mimeType: string) =>
  mimeType.split(';', 1)[0]?.trim().toLowerCase() ?? ''

const textDocumentMimeTypeByExtension = {
  '.csv': 'text/csv',
  '.css': 'text/css',
  '.gql': 'application/graphql',
  '.graphql': 'application/graphql',
  '.html': 'text/html',
  '.js': 'application/javascript',
  '.jsx': 'application/javascript',
  '.json': 'application/json',
  '.jsonl': 'application/x-ndjson',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.sql': 'application/sql',
  '.toml': 'application/toml',
  '.ts': 'application/typescript',
  '.tsx': 'application/typescript',
  '.txt': 'text/plain',
  '.xml': 'application/xml',
  '.yaml': 'application/yaml',
  '.yml': 'application/yaml'
}

const isUnknownDocumentMimeType = (mimeType: string) =>
  mimeType.length === 0 ||
  mimeType === 'application/octet-stream' ||
  mimeType === 'binary/octet-stream'

export const isTextDocumentMimeType = (mimeType: string) => {
  const normalized = normalizeMimeType(mimeType)

  return (
    normalized.startsWith('text/') ||
    normalized === 'application/json' ||
    normalized === 'application/ld+json' ||
    normalized === 'application/jsonl' ||
    normalized === 'application/x-ndjson' ||
    normalized === 'application/javascript' ||
    normalized === 'application/x-javascript' ||
    normalized === 'application/typescript' ||
    normalized === 'application/x-typescript' ||
    normalized === 'application/xml' ||
    normalized === 'application/yaml' ||
    normalized === 'application/x-yaml' ||
    normalized === 'application/toml' ||
    normalized === 'application/markdown' ||
    normalized === 'application/sql' ||
    normalized === 'application/graphql' ||
    normalized.endsWith('+json') ||
    normalized.endsWith('+xml')
  )
}

export const textDocumentMimeTypeFromFilename = (filename: string) => {
  const normalized = filename.trim().toLowerCase()

  const entry = Object.entries(textDocumentMimeTypeByExtension).find(([extension]) =>
    normalized.endsWith(extension)
  )

  return entry?.[1]
}

export const inferTextDocumentMimeType = (input: {
  readonly filename: string
  readonly mimeType: string
}) => {
  const normalized = normalizeMimeType(input.mimeType)

  if (isTextDocumentMimeType(normalized)) return normalized

  if (!isUnknownDocumentMimeType(normalized)) return undefined

  return textDocumentMimeTypeFromFilename(input.filename)
}

export const textToBase64Utf8 = (text: string) => {
  const bytes = new TextEncoder().encode(text)
  let binary = ''

  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }

  return globalThis.btoa(binary)
}

export const documentPartFromText = (input: {
  readonly text: string
  readonly filename: string
  readonly mimeType: string
  readonly title?: string | undefined
}) => {
  const normalized = normalizeMimeType(input.mimeType)

  const mimeType =
    inferTextDocumentMimeType({
      filename: input.filename,
      mimeType: input.mimeType
    }) ?? (isUnknownDocumentMimeType(normalized) ? 'text/plain' : undefined)

  if (mimeType === undefined) return undefined

  const base = {
    source: inlineBase64AttachmentSource(textToBase64Utf8(input.text)),
    mimeType,
    filename: input.filename
  }

  return input.title === undefined
    ? DocumentPart.make(base)
    : DocumentPart.make({ ...base, title: input.title })
}

const decodeBase64Utf8 = (data: string) =>
  new TextDecoder('utf-8', { fatal: true }).decode(base64ToBytes(data))

/** Inline attachment data is not valid base64 or not valid UTF-8 text. */
export class AttachmentTextDecodeError extends Schema.TaggedError<AttachmentTextDecodeError>()(
  'AttachmentTextDecodeError',
  {
    message: Schema.String,
    cause: Schema.Unknown
  }
) {}

export const attachmentSourceText = (source: FileSource) =>
  Match.value(source).pipe(
    Match.tag('InlineBase64', current =>
      Effect.try({
        try: () => Option.some(decodeBase64Utf8(current.data)),
        catch: cause =>
          new AttachmentTextDecodeError({
            message: cause instanceof Error ? cause.message : String(cause),
            cause
          })
      })
    ),
    Match.tag('Url', 'Ref', 'Omitted', () => Effect.succeed(Option.none<string>())),
    Match.exhaustive
  )

export const attachmentSourceBase64 = (source: FileSource) =>
  Match.value(source).pipe(
    Match.tag('InlineBase64', current => Option.some(current.data)),
    Match.tag('Url', 'Ref', 'Omitted', () => Option.none<string>()),
    Match.exhaustive
  )
