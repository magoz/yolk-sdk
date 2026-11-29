import { Context, Data, Effect, Option, Predicate, Schema, SchemaAST, SchemaGetter } from 'effect'
import {
  AudioPart,
  bytesToBase64,
  DocumentPart,
  FilePart,
  ImagePart,
  inlineBase64AttachmentSource,
  omittedFilePart,
  refAttachmentSource,
  TextPart,
  type AttachmentSource,
  type ContentPart
} from './content.ts'
import { FileDescriptor, fileLabel, fileNotCapturedLabel, normalizeFileMimeType } from './file.ts'
import { ToolResult } from './tool.ts'

/**
 * Typed tool results (ADR 0013). A tool with an output schema returns a typed value; Yolk encodes
 * it with the schema's JSON codec, and that encoding is the single contract for code mode scripts.
 * Files are typed fields of the value: the tool returns `FileBytes` (capture stores the bytes) or
 * `FileStored` (capture checks the stored file) in a `ToolFile` field, and the encoded value holds
 * a `FileRef` (or a `FileUnavailable`) in its place.
 */

/** A stored file as scripts see it: the `FileDescriptor` fields. */
export const FileRef = Schema.Struct(FileDescriptor.fields).annotate({ identifier: 'FileRef' })

export type FileRef = typeof FileRef.Type

/**
 * A file field whose bytes were not stored: no file store, over the size bound, or storage failed.
 */
export const FileUnavailable = Schema.Struct({
  unavailable: Schema.String,
  name: Schema.String,
  mimeType: Schema.String
}).annotate({ identifier: 'FileUnavailable' })

export type FileUnavailable = typeof FileUnavailable.Type

/** The encoded value of a file field. */
export const ToolFileValue = Schema.Union([FileRef, FileUnavailable])

export type ToolFileValue = typeof ToolFileValue.Type

export const isFileRef = (value: ToolFileValue): value is FileRef =>
  Predicate.hasProperty(value, 'fileId')

/** The `unavailable` reason of a file field captured where the host configured no file store. */
export const noFileStoreReason = 'no file store'

/**
 * Bytes a tool returns in a `ToolFile` field of its output. With `view: true` the model also sees
 * the file: an image (`image/*`), audio (`audio/*`), or otherwise a document named `name` (only
 * formats the provider reads, such as PDF and text). Belongs only in tool output values: encoding
 * a `ToolFile` field stores the bytes.
 */
export class FileBytes extends Data.TaggedClass('FileBytes')<{
  readonly bytes: Uint8Array
  readonly name: string
  readonly mimeType: string
  readonly view?: boolean
}> {}

/**
 * A file the host already wrote to the file store of the resolution that runs the tool, returned
 * in a `ToolFile` field without its bytes (for example a download streamed straight to storage).
 * Capture never stores or reads it: it checks the file through the store (`head`) and answers the
 * `FileRef` that `FileBytes` with the same content would get, or a `FileUnavailable` when the
 * store's scope holds no such file or holds it with another `size`. `name` and `mimeType` are what
 * the tool names the file, as for `FileBytes`; a `FileDescriptor` from the host's own write
 * constructs it directly. With `view: true` the model also sees it, without its bytes: an image,
 * audio or document part whose source is a `Ref` to the `fileId`, which the host's attachment
 * resolver turns into what the provider reads (a signed URL, its bytes) at request time, as it does
 * for its own stored attachments. A host with no such resolver views `FileBytes` instead.
 */
export class FileStored extends Data.TaggedClass('FileStored')<{
  readonly fileId: string
  readonly name: string
  readonly mimeType: string
  readonly size: number
  readonly view?: boolean
}> {}

/** What a tool returns in a `ToolFile` field: bytes to store, or a file already stored. */
export type ToolFileOutput = FileBytes | FileStored

// Marks the `ToolFile` declaration, so `containsToolFile` finds it in any schema, even when two
// copies of this module are loaded.
const toolFileAnnotation = '@yolk-sdk/agent/ToolFile'

const ToolFileOutputSchema = Schema.declare(
  (input: unknown): input is ToolFileOutput =>
    input instanceof FileBytes || input instanceof FileStored,
  { title: 'ToolFileOutput', [toolFileAnnotation]: true }
)

/**
 * Turns file fields into their encoded values while a tool output is encoded: stores the bytes of
 * a `FileBytes`, checks a `FileStored` through the store. `resolveTools` provides it to every
 * registration it runs (a store-less one when the host passes no `files`), so a nested resolution
 * never inherits another's store. Without it, file fields encode as unavailable.
 */
export class ToolFileCapture extends Context.Service<
  ToolFileCapture,
  {
    readonly capture: (file: ToolFileOutput) => Effect.Effect<ToolFileValue>
  }
>()('@yolk-sdk/agent/protocol/ToolFileCapture') {}

export const fileUnavailable = (file: ToolFileOutput, reason: string): FileUnavailable => ({
  unavailable: reason,
  name: file.name,
  mimeType: normalizeFileMimeType(file.mimeType)
})

const captureWith =
  (capture: Option.Option<ToolFileCapture['Service']>) =>
  (file: ToolFileOutput): Effect.Effect<ToolFileValue> =>
    Option.isNone(capture)
      ? Effect.succeed(fileUnavailable(file, noFileStoreReason))
      : capture.value.capture(file)

/** The value of one file field, through the ambient `ToolFileCapture`; never fails. */
export const captureToolFileValue = (file: ToolFileOutput): Effect.Effect<ToolFileValue> =>
  Effect.flatMap(Effect.serviceOption(ToolFileCapture), capture => captureWith(capture)(file))

/**
 * A file field of an output schema. A tool returns `FileBytes` (bytes to store) or `FileStored` (a
 * file the host already stored) in it; the encoded value (what the model, scripts and the ledger
 * see) is a `FileRef` or a `FileUnavailable`. Values never decode back to files, and anything
 * other than `FileBytes` or `FileStored` (a look-alike plain object included) fails encoding.
 */
export const ToolFile = ToolFileValue.pipe(
  Schema.decodeTo(ToolFileOutputSchema, {
    decode: SchemaGetter.forbidden(() => 'A file field does not decode to bytes'),
    encode: SchemaGetter.transformEffect((file: ToolFileOutput) => captureToolFileValue(file))
  })
)

// Walks the type side of a schema: struct properties, index signatures, tuple and array members,
// union members, declaration type parameters (classes), suspended schemas once each.
const astContainsToolFile = (ast: SchemaAST.AST, seen: Set<SchemaAST.AST>): boolean => {
  if (seen.has(ast)) return false

  seen.add(ast)

  if (SchemaAST.resolve(ast)?.[toolFileAnnotation] === true) return true

  const children: ReadonlyArray<SchemaAST.AST> = SchemaAST.isObjects(ast)
    ? [
        ...ast.propertySignatures.map(property => property.type),
        ...ast.indexSignatures.map(signature => signature.type)
      ]
    : SchemaAST.isArrays(ast)
      ? [...ast.elements, ...ast.rest]
      : SchemaAST.isUnion(ast)
        ? ast.types
        : SchemaAST.isDeclaration(ast)
          ? ast.typeParameters
          : SchemaAST.isSuspend(ast)
            ? [ast.thunk()]
            : []

  return children.some(child => astContainsToolFile(child, seen))
}

/**
 * Whether a schema holds a `ToolFile` field. `ToolFile` belongs only in tool output schemas:
 * `makeTool` rejects it in `parameters`, where it could never decode.
 */
export const containsToolFile = (schema: Schema.Top): boolean =>
  astContainsToolFile(schema.ast, new Set())

/**
 * JSON Schema definitions of `FileRef` and `FileUnavailable` exactly as tool output schemas lower
 * them (`$defs` of `ToolDef.outputSchema`), for adapters that build output schemas by hand (MCP).
 */
export const toolFileJsonSchemaDefinitions = {
  FileRef: {
    type: 'object',
    properties: {
      fileId: {
        type: 'string',
        pattern: '^file_[A-Za-z0-9_-]{1,128}$',
        description: 'A file id (`file_…`) returned by a tool that yielded a file.'
      },
      name: { type: 'string' },
      mimeType: { type: 'string' },
      size: { type: 'integer', minimum: 0, maximum: 9007199254740991 }
    },
    required: ['fileId', 'name', 'mimeType', 'size'],
    additionalProperties: false
  },
  FileUnavailable: {
    type: 'object',
    properties: {
      unavailable: { type: 'string' },
      name: { type: 'string' },
      mimeType: { type: 'string' }
    },
    required: ['unavailable', 'name', 'mimeType'],
    additionalProperties: false
  }
} as const

/** JSON Schema of one file field value (`FileRef | FileUnavailable`) against those definitions. */
export const toolFileJsonSchema = {
  anyOf: [{ $ref: '#/$defs/FileRef' }, { $ref: '#/$defs/FileUnavailable' }]
} as const

/** The model-visible label of an encoded file field. */
export const toolFileLabel = (value: ToolFileValue) =>
  isFileRef(value)
    ? fileLabel(value)
    : fileNotCapturedLabel({
        name: value.name,
        mimeType: value.mimeType,
        reason: value.unavailable
      })

// Past the schema boundary files are told apart by tag, so a file of another installed copy of
// this package still counts.
const isViewed = (file: ToolFileOutput) => file.view === true

const mediaPart = (source: AttachmentSource, mimeType: string, filename: string): ContentPart => {
  if (mimeType.startsWith('image/')) return ImagePart.make({ source, mimeType, filename })

  if (mimeType.startsWith('audio/')) return AudioPart.make({ source, mimeType, filename })

  return DocumentPart.make({ source, mimeType, filename })
}

const viewPart = (file: FileBytes, mimeType: string): ContentPart =>
  mediaPart(inlineBase64AttachmentSource(bytesToBase64(file.bytes)), mimeType, file.name)

const valueFilePart = (value: ToolFileValue) =>
  isFileRef(value)
    ? FilePart.make({
        source: refAttachmentSource(value.fileId),
        mimeType: value.mimeType,
        filename: value.name,
        size: value.size
      })
    : omittedFilePart({ name: value.name, mimeType: value.mimeType, reason: value.unavailable })

/**
 * Content parts of one captured file. A file the model views (`view: true`) is its media part
 * followed by its `File` part (`Ref` or `Omitted`): a `FileBytes`'s media part holds its bytes
 * (alone when no file store exists), a `FileStored`'s a `Ref` to its `fileId` (only once capture
 * verified it: a stored file the store cannot serve is its `File` part alone). Any other file is
 * its `File` part. Providers lower the `File` part to its label.
 */
export const capturedFileParts = (
  file: ToolFileOutput,
  value: ToolFileValue
): ReadonlyArray<ContentPart> => {
  if (file.view !== true) return [valueFilePart(value)]

  if (Predicate.isTagged(file, 'FileStored')) {
    return isFileRef(value)
      ? [
          mediaPart(refAttachmentSource(value.fileId), value.mimeType, value.name),
          valueFilePart(value)
        ]
      : [valueFilePart(value)]
  }

  const media = viewPart(file, normalizeFileMimeType(file.mimeType))

  return !isFileRef(value) && value.unavailable === noFileStoreReason
    ? [media]
    : [media, valueFilePart(value)]
}

/** One file field captured while encoding a tool output. */
export type CapturedToolFile = {
  readonly file: ToolFileOutput
  readonly value: ToolFileValue
}

/** A tool output encoded through its schema's JSON codec, with the files it captured. */
export type EncodedToolOutput = {
  /** The JSON encoding; file fields hold their `FileRef` or `FileUnavailable`. */
  readonly value: unknown
  /** The file fields of `value`, in order of appearance, each file value once. */
  readonly captured: ReadonlyArray<CapturedToolFile>
}

/** A schema usable as a tool output: its encoding needs no services. */
export type ToolOutputSchema = Schema.Top & {
  readonly EncodingServices: never
}

const isFileRefValue = Schema.is(FileRef)

const isFileUnavailableValue = Schema.is(FileUnavailable)

// Identifies a file value of an encoded output: a `FileRef` by its `fileId`, a `FileUnavailable`
// by all its fields. Objects with other keys are never file values.
const fileValueKey = (value: unknown): string | undefined => {
  if (!Predicate.isObject(value) || Array.isArray(value)) return undefined

  const keys = Object.keys(value).length

  if (isFileRefValue(value) && keys === 4) return `ref:${value.fileId}`

  return isFileUnavailableValue(value) && keys === 3
    ? `unavailable:${JSON.stringify([value.unavailable, value.name, value.mimeType])}`
    : undefined
}

// Keys of the file values an encoded value holds, in order of appearance.
const fileValueKeys = (value: unknown, keys: Array<string>): Array<string> => {
  const key = fileValueKey(value)

  if (key !== undefined) {
    keys.push(key)

    return keys
  }

  if (Array.isArray(value)) {
    for (const item of value) fileValueKeys(item, keys)
  } else if (Predicate.isObject(value)) {
    for (const item of Object.values(value)) fileValueKeys(item, keys)
  }

  return keys
}

/** A typed tool returned a value its output schema does not encode. Value-free. */
export class ToolOutputEncodingError extends Schema.TaggedError<ToolOutputEncodingError>()(
  'ToolOutputEncodingError',
  { message: Schema.String }
) {}

const isJson = Schema.is(Schema.Json)

/**
 * Encodes a tool output with `Schema.toCodecJson(schema)`, capturing every `ToolFile` field
 * through the ambient `ToolFileCapture`. The captured files are the file values the encoding holds
 * (a union member that failed after capturing a file does not count), each `FileBytes` or
 * `FileStored` once. Fails
 * closed when the encoding is not plain JSON: `Schema.Any` passes values through unchanged, so a
 * `FileBytes` or `Uint8Array` (or `undefined`, a `Date`, a class instance) there never reaches
 * `structuredContent`. Outputs that encode to `undefined` (`Schema.Void`, `Schema.Undefined`)
 * encode as `null`, which `toCodecJson` does.
 */
export const encodeToolOutput = <S extends ToolOutputSchema>(
  schema: S,
  value: unknown
): Effect.Effect<EncodedToolOutput, Schema.SchemaError | ToolOutputEncodingError> =>
  Effect.gen(function* () {
    const recorded = new Map<ToolFileOutput, ToolFileValue>()
    const capture = captureWith(yield* Effect.serviceOption(ToolFileCapture))

    const recording = ToolFileCapture.of({
      capture: file =>
        capture(file).pipe(
          Effect.tap(captured =>
            Effect.sync(() => {
              recorded.set(file, captured)
            })
          )
        )
    })

    const encoded: unknown = yield* Schema.encodeUnknownEffect(Schema.toCodecJson(schema))(
      value
    ).pipe(Effect.provideService(ToolFileCapture, recording))

    if (!isJson(encoded)) {
      return yield* Effect.fail(
        new ToolOutputEncodingError({ message: 'The encoded output is not JSON.' })
      )
    }

    // Each file value of the encoding, in order, takes the first unused capture with its key: two
    // files that encode alike (the same unavailable name) both count, a file used twice once.
    const unused = [...recorded].map(([file, captured]) => ({
      file,
      value: captured,
      key: fileValueKey(captured)
    }))

    const captured = fileValueKeys(encoded, []).flatMap(key => {
      const index = unused.findIndex(entry => entry.key === key)
      const entry = unused[index]

      if (entry === undefined) return []

      unused.splice(index, 1)

      return [{ file: entry.file, value: entry.value }]
    })

    return { value: encoded, captured }
  })

/**
 * The default model content of a typed tool: a string output as it is, anything else as compact
 * JSON with every file field lowered to its label.
 */
export const toolOutputText = (encoded: EncodedToolOutput): string => {
  if (Predicate.isString(encoded.value)) return encoded.value

  const labels = new Map(
    encoded.captured.flatMap(({ value }) => {
      const key = fileValueKey(value)

      return key === undefined ? [] : [[key, toolFileLabel(value)] as const]
    })
  )

  return (
    JSON.stringify(encoded.value, (_key, item: unknown) => {
      const key = fileValueKey(item)
      const label = key === undefined ? undefined : labels.get(key)

      return label === undefined ? item : label
    }) ?? 'null'
  )
}

/**
 * Descriptors of the stored files of an encoded output (`ToolResult.files`), each `fileId` once,
 * in order. Takes any file field values (adapters that capture by hand, such as MCP).
 */
export const toolOutputFiles = (
  captured: ReadonlyArray<{ readonly value: ToolFileValue }>
): ReadonlyArray<FileDescriptor> =>
  captured.flatMap(({ value }, index) =>
    isFileRef(value) &&
    captured.findIndex(entry => isFileRef(entry.value) && entry.value.fileId === value.fileId) ===
      index
      ? [
          FileDescriptor.make({
            fileId: value.fileId,
            name: value.name,
            mimeType: value.mimeType,
            size: value.size
          })
        ]
      : []
  )

/**
 * Checks the `structuredContent` of a typed tool's successful result (ADR 0013). `resolveTools`
 * runs it on every result of a registration whose `ToolDef.outputSchema` is set, before the
 * ledger, the transcript and code mode scripts see the result. It succeeds with the checked value
 * (built by the decoder, never the input object) and fails when the value does not match.
 */
export type ToolOutputDecoder = (value: unknown) => Effect.Effect<Schema.Json, Schema.SchemaError>

const decodeJson = Schema.decodeUnknownEffect(Schema.Json)

/**
 * The `ToolOutputDecoder` of an output schema: decodes against the encoded side of
 * `Schema.toCodecJson(schema)` (what `encodeToolOutput` produces; file fields are
 * `FileRef | FileUnavailable`, never decoded to bytes) with excess properties rejected, then
 * requires plain JSON (`Schema.Any` fields accept anything, bytes included).
 */
export const toolOutputDecoder = (schema: ToolOutputSchema): ToolOutputDecoder => {
  const decode = Schema.decodeUnknownEffect(Schema.toEncoded(Schema.toCodecJson(schema)))

  return value =>
    decode(value, { onExcessProperty: 'error' }).pipe(
      Effect.flatMap(checked => decodeJson(checked))
    )
}

/**
 * The captured value of each file field, for `render`: `value(file)` is the `FileRef` or
 * `FileUnavailable` that replaced a `FileBytes` or `FileStored` of the output, `label(file)` its
 * model-visible label.
 */
export type ToolOutputRenderFiles = {
  readonly value: (file: ToolFileOutput) => ToolFileValue
  readonly label: (file: ToolFileOutput) => string
}

/** Renders a typed tool's model content from its output, after capture. */
export type ToolOutputRender<A> = (value: A, files: ToolOutputRenderFiles) => string

const renderFiles = (captured: ReadonlyArray<CapturedToolFile>): ToolOutputRenderFiles => {
  const byFile = new Map(captured.map(({ file, value }) => [file, value]))

  const value = (file: ToolFileOutput) => byFile.get(file) ?? fileUnavailable(file, 'not captured')

  return { value, label: file => toolFileLabel(value(file)) }
}

/**
 * The result of a typed tool: `structuredContent` is the JSON encoding of `value` (file fields
 * captured), `files` lists the stored files, and the content is `render(value, files)` (default:
 * compact JSON of the encoding with file fields lowered to their labels) followed by the files the
 * model views.
 */
export const typedToolResult = <S extends ToolOutputSchema>(input: {
  readonly toolCallId: string
  readonly tool: string
  readonly output: S
  readonly value: S['Type']
  readonly render?: ToolOutputRender<S['Type']> | undefined
}): Effect.Effect<ToolResult, ToolOutputEncodingError> =>
  encodeToolOutput(input.output, input.value).pipe(
    Effect.mapError(
      () =>
        new ToolOutputEncodingError({
          message: `${input.tool} returned a value that does not match its output schema.`
        })
    ),
    Effect.flatMap(encoded =>
      Effect.try({
        try: () => {
          const render = input.render

          return render === undefined
            ? toolOutputText(encoded)
            : render(input.value, renderFiles(encoded.captured))
        },
        catch: () =>
          new ToolOutputEncodingError({ message: `${input.tool} failed to render its output.` })
      }).pipe(Effect.map(text => ({ encoded, text })))
    ),
    Effect.map(({ encoded, text }) => {
      const views = encoded.captured.flatMap(({ file, value }) =>
        isViewed(file) ? capturedFileParts(file, value) : []
      )

      const files = toolOutputFiles(encoded.captured)

      const content = views.length === 0 ? text : [TextPart.make({ text }), ...views]

      return files.length === 0
        ? ToolResult.make({
            toolCallId: input.toolCallId,
            content,
            structuredContent: encoded.value
          })
        : ToolResult.make({
            toolCallId: input.toolCallId,
            content,
            structuredContent: encoded.value,
            files
          })
    })
  )
