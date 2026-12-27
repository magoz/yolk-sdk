import {
  Cause,
  Context,
  Data,
  Deferred,
  Effect,
  Exit,
  Option,
  Predicate,
  Queue,
  Scope,
  Stream
} from 'effect'
import * as Schema from 'effect/Schema'
import {
  makeJsonScanner,
  makeSseScanner,
  ScanAction,
  type ScanEncoding,
  type ScanFailure
} from './result-scan-internal.ts'

/**
 * Streamed result files (ADR 0021): a remote call's large blocks (an image's or audio's `data`, an
 * embedded resource's `blob` or `text`, a text block's `text`) leave the response as they arrive,
 * decoded (base64's bytes, text's UTF-8) into the host's `McpResultFileSink`, so neither the
 * JSON-RPC response nor the string nor the file is ever whole in memory; the client parses the rest
 * of the response, each such string replaced by a placeholder, and the adapted result names the
 * stored file (`FileStored`), a text with a bounded preview.
 */

/** Why a streamed file's body failed: its text was no base64, or the response ended inside it. */
export const McpResultFileBodyFailure = Schema.Literals(['invalid_base64', 'cut'])

export type McpResultFileBodyFailure = typeof McpResultFileBodyFailure.Type

/** A streamed file's body failed (`reason`); a sink that gets it stores nothing. */
export class McpResultFileBodyError extends Schema.TaggedError<McpResultFileBodyError>()(
  'McpResultFileBodyError',
  { reason: McpResultFileBodyFailure }
) {}

/** The host could not store a streamed file. Value-free: it never carries server text. */
export class McpResultFileStoreError extends Schema.TaggedError<McpResultFileStoreError>()(
  'McpResultFileStoreError',
  {}
) {}

/** The block a streamed file came from: an image, audio, a text block, an embedded resource. */
export type McpResultFileKind = 'image' | 'audio' | 'text' | 'resource'

/** A file whose bytes the sink staged: their length, and how to name them as a stored file. */
export type McpStagedResultFile = {
  readonly size: number
  /**
   * Makes the staged bytes a file of the store the call's `ToolFileCapture` checks, named as the
   * block names it, and answers its `fileId`. Runs once the response was read, at most once, before
   * the call's scope closes; a call whose result is never adapted (an error answer, a cut response,
   * an interruption) never commits, so it stores nothing.
   */
  readonly commit: (file: {
    readonly name: string
    readonly mimeType: string
  }) => Effect.Effect<{ readonly fileId: string }, McpResultFileStoreError>
}

/**
 * Where a remote call's large blocks go (`files` of the remote call functions): an image's or
 * audio's `data`, an embedded resource's `blob` (their bytes) or `text`, a text block's `text`
 * (their UTF-8). Without it a call holds its whole response, as before.
 */
export type McpResultFileSink = {
  /**
   * Takes one file's decoded bytes as the response streams them, to their end, and stages them
   * (`McpStagedResultFile`). Its scope is the call's: what it stages stays until the call's result
   * was adapted (committed or not), then its finalizers run. The body fails with
   * `McpResultFileBodyError` (no base64, or cut); the sink must then fail and keep nothing. It must
   * honour backpressure: the response is read only as fast as the sink takes it.
   */
  readonly stage: (
    body: Stream.Stream<Uint8Array, McpResultFileBodyError>
  ) => Effect.Effect<
    McpStagedResultFile,
    McpResultFileBodyError | McpResultFileStoreError,
    Scope.Scope
  >
  /**
   * The most bytes a response may have once its streamed strings are out (its structure, short
   * strings, `structuredContent`, SSE framing, placeholders); past it the call fails
   * (`McpClientError`, `LimitError`) before it is parsed. A finite number
   * (otherwise the call dies: a host bug).
   */
  readonly maxInlineBytes: number
  /**
   * A divertable base64 string (an image's or audio's `data`, a resource's `blob`) of more than
   * this many bytes of JSON text streams; one of at most this many stays in the response, its block
   * adapted as before, held while it is read (so this bounds that buffer). Default
   * `defaultMcpMinStreamedChars`. A finite number (otherwise the call dies: a host bug), at least 4
   * and at most `maxInlineBytes` (clamped: a string past `maxInlineBytes` could never stay).
   */
  readonly minStreamedChars?: number
  /**
   * The same for a text (a text block's `text`, a resource's `text`), so a host can keep bounded
   * texts (a JSON answer) inline while files stream: one of more than this many bytes streams, and
   * a candidate text is held up to this many while it is read. Default `minStreamedChars`; finite,
   * clamped to 4 through `maxInlineBytes` as it is.
   */
  readonly minStreamedTextChars?: number
  /**
   * The most UTF-8 bytes of a streamed text the model sees in its place (cut at a character), then
   * a truncation note naming the file. Default `defaultMcpTextPreviewBytes`. A finite number
   * (otherwise the call dies: a host bug), at least 0.
   */
  readonly textPreviewBytes?: number
  /**
   * Whether the model also views a stored file (`FileStored` `view: true`: an image or audio part
   * whose source is a `Ref` to the file id, which the host's attachment resolver serves). Default:
   * images and audio are viewed, as held ones are; embedded resources never.
   */
  readonly view?: (file: {
    readonly kind: McpResultFileKind
    readonly mimeType: string
    readonly size: number
  }) => boolean
}

/** JSON text bytes up to which a block's string stays in the response: 64 KiB. */
export const defaultMcpMinStreamedChars = 64 * 1024

/** The UTF-8 bytes of a streamed text the model sees by default: 16 KiB. */
export const defaultMcpTextPreviewBytes = 16 * 1024

/** What became of one streamed file once its body ended. */
export type McpStreamedFileOutcome = Data.TaggedEnum<{
  /** `head`: a streamed text's first bytes (at most the preview's), empty for base64. */
  Staged: { readonly staged: McpStagedResultFile; readonly head: Uint8Array }
  /** Nothing staged: its text was no base64, or the sink failed or was stopped. */
  Unstaged: { readonly reason: 'invalid_base64' | 'failed'; readonly head: Uint8Array }
}>

export const McpStreamedFileOutcome = Data.taggedEnum<McpStreamedFileOutcome>()

/**
 * One call's streamed files: `rewrite` scans the answer as the client reads it, `outcome`
 * answers a placeholder's file once its body ended, `failure` why a rewritten body failed (an
 * oversized response, or a diverted string that is no JSON text).
 */
export type McpResultFiles = {
  readonly sink: McpResultFileSink
  readonly rewrite: (
    contentType: string | undefined,
    body: Stream.Stream<Uint8Array, unknown>
  ) => Stream.Stream<Uint8Array, unknown>
  readonly outcome: (token: string) => Option.Option<Effect.Effect<McpStreamedFileOutcome>>
  readonly failure: () => McpResultScanFailure | undefined
}

/** The streamed files of the call being made, which its connection reads the answer with. */
export const CallResultFiles = Context.Reference<McpResultFiles | undefined>(
  '@yolk-sdk/mcp/client/CallResultFiles',
  { defaultValue: () => undefined }
)

/** Why a rewritten response body failed. */
export type McpResultScanFailure = 'too_large' | ScanFailure

class McpResultScanError extends Schema.TaggedError<McpResultScanError>()('McpResultScanError', {
  reason: Schema.Literals(['too_large', 'invalid_json'])
}) {}

const mediaType = (contentType: string | undefined) =>
  (contentType ?? '').split(';', 1)[0]?.trim().toLowerCase() ?? ''

/** The placeholder prefix: base64 letters, so Effect's client decodes it. */
const tokenPrefix = 'yolkMcpStreamedFile'

/** Pads to a whole base64 quantum, so `atob` reads it without `=`. */
const quantum = (text: string) => text.padEnd(Math.ceil(text.length / 4) * 4, 'A')

type OpenFile = {
  readonly queue: Queue.Queue<Uint8Array, McpResultFileBodyError | Cause.Done>
  /** A text's first bytes, kept as they pass (at most the preview's); none for base64. */
  readonly head: { readonly bytes: Uint8Array; length: number } | undefined
}

/** One body's scan: the file whose string it is in, and the bytes it passed on so far. */
type ScanState = { file: OpenFile | undefined; inline: number }

const outcomeOf = (
  exit: Exit.Exit<McpStagedResultFile, McpResultFileBodyError | McpResultFileStoreError>,
  head: Uint8Array
): McpStreamedFileOutcome => {
  if (Exit.isSuccess(exit)) return McpStreamedFileOutcome.Staged({ staged: exit.value, head })

  const failure = Cause.findErrorOption(exit.cause)

  return Option.isSome(failure) &&
    Predicate.isTagged(failure.value, 'McpResultFileBodyError') &&
    failure.value.reason === 'invalid_base64'
    ? McpStreamedFileOutcome.Unstaged({ reason: 'invalid_base64', head })
    : McpStreamedFileOutcome.Unstaged({ reason: 'failed', head })
}

/**
 * A sink's threshold as the scan uses it: a whole number of bytes from 4 through `maxInlineBytes`
 * (a string held past that could never stay inline, and holding it would cost that much memory).
 * A threshold or `maxInlineBytes` that is not finite is a host bug: the call dies, never
 * diverting every string (`NaN`) or holding any string whole (`Infinity`).
 */
const streamedThreshold = (name: string, value: number, maxInlineBytes: number) =>
  Number.isFinite(value) && Number.isFinite(maxInlineBytes)
    ? Effect.succeed(Math.max(4, Math.floor(Math.min(value, maxInlineBytes))))
    : Effect.die(
        new Error(`McpResultFileSink.${name} and maxInlineBytes must be finite numbers of bytes`)
      )

/** The preview's bytes: a whole number from 0; not finite (an unbounded preview) is a host bug. */
const previewByteCount = (value: number) =>
  Number.isFinite(value)
    ? Effect.succeed(Math.max(0, Math.floor(value)))
    : Effect.die(new Error('McpResultFileSink.textPreviewBytes must be a finite number of bytes'))

/**
 * The streamed files of one call, in `scope` (the call's): each diverted string's sink runs on a
 * fiber of its own there, fed through a one-chunk queue (the scan waits for the sink), and its
 * staging stays until `scope` closes. A sink that ended early stops taking bytes: the scan goes on
 * and its file is `Failed`.
 */
export const makeMcpResultFiles = (
  sink: McpResultFileSink,
  scope: Scope.Scope
): Effect.Effect<McpResultFiles> =>
  Effect.gen(function* () {
    const nonce = (yield* Effect.sync(() => crypto.randomUUID())).replaceAll('-', '')
    // The call's services (its logger, tracer, anything the sink reads): the scan runs where the
    // client reads the body, outside the call's fiber.
    const context = yield* Effect.context<never>()
    const outcomes = new Map<string, Deferred.Deferred<McpStreamedFileOutcome>>()

    const minStreamedChars = yield* streamedThreshold(
      'minStreamedChars',
      sink.minStreamedChars ?? defaultMcpMinStreamedChars,
      sink.maxInlineBytes
    )

    const minStreamedTextChars = yield* streamedThreshold(
      'minStreamedTextChars',
      sink.minStreamedTextChars ?? minStreamedChars,
      sink.maxInlineBytes
    )

    const previewBytes = yield* previewByteCount(
      sink.textPreviewBytes ?? defaultMcpTextPreviewBytes
    )

    let counter = 0
    let failed: McpResultScanFailure | undefined

    const token = () => {
      counter++

      return quantum(`${tokenPrefix}${nonce}${counter.toString(10).padStart(8, '0')}`)
    }

    const open = (name: string, encoding: ScanEncoding): Effect.Effect<OpenFile> =>
      Effect.gen(function* () {
        const queue = yield* Queue.bounded<Uint8Array, McpResultFileBodyError | Cause.Done>(1)

        const head =
          encoding === 'text' ? { bytes: new Uint8Array(previewBytes), length: 0 } : undefined

        const outcome = yield* Deferred.make<McpStreamedFileOutcome>()
        // The sink's own scope closes after the fiber is interrupted (finalizers run in reverse).
        const staging = yield* Scope.fork(scope)

        outcomes.set(name, outcome)

        yield* sink.stage(Stream.fromQueue(queue)).pipe(
          Effect.provideService(Scope.Scope, staging),
          Effect.exit,
          Effect.flatMap(exit =>
            Deferred.succeed(
              outcome,
              outcomeOf(
                exit,
                head === undefined ? new Uint8Array(0) : head.bytes.subarray(0, head.length)
              )
            )
          ),
          Effect.onInterrupt(() =>
            Deferred.succeed(
              outcome,
              McpStreamedFileOutcome.Unstaged({ reason: 'failed', head: new Uint8Array(0) })
            )
          ),
          // A sink that ended (refused, failed) takes nothing more: offers return at once.
          Effect.ensuring(Queue.shutdown(queue)),
          Effect.forkIn(scope),
          Effect.provideContext(context)
        )

        return { queue, head }
      })

    /** Runs a chunk's actions: the rewritten bytes out, each file's bytes into its sink. */
    const run = (
      actions: ReadonlyArray<ScanAction>,
      state: ScanState
    ): Effect.Effect<Uint8Array, McpResultScanError> =>
      Effect.gen(function* () {
        const out: Array<Uint8Array> = []
        let length = 0

        for (const action of actions) {
          yield* ScanAction.$match(action, {
            Out: ({ bytes }) =>
              Effect.suspend(() => {
                state.inline += bytes.byteLength

                if (state.inline > sink.maxInlineBytes) {
                  failed = 'too_large'

                  return Effect.fail(new McpResultScanError({ reason: 'too_large' }))
                }

                out.push(bytes)
                length += bytes.byteLength

                return Effect.void
              }),
            Open: ({ token, encoding }) =>
              Effect.gen(function* () {
                state.file = yield* open(token, encoding)
              }),
            Data: ({ bytes }) => {
              const file = state.file

              if (file === undefined) return Effect.void

              const head = file.head

              if (head !== undefined && head.length < head.bytes.byteLength) {
                const kept = bytes.subarray(0, head.bytes.byteLength - head.length)

                head.bytes.set(kept, head.length)
                head.length += kept.byteLength
              }

              return Queue.offer(file.queue, bytes)
            },
            Close: ({ end }) => {
              const file = state.file

              state.file = undefined

              if (file === undefined) return Effect.void

              return end === 'valid'
                ? Queue.end(file.queue)
                : Queue.fail(
                    file.queue,
                    new McpResultFileBodyError({ reason: end === 'cut' ? 'cut' : 'invalid_base64' })
                  )
            }
          })
        }

        if (out.length === 1 && out[0] !== undefined) return out[0]

        const joined = new Uint8Array(length)
        let at = 0

        for (const bytes of out) {
          joined.set(bytes, at)
          at += bytes.byteLength
        }

        return joined
      })

    const scanned = (
      body: Stream.Stream<Uint8Array, unknown>,
      scanner: {
        readonly feed: (bytes: Uint8Array, actions: Array<ScanAction>) => ScanFailure | undefined
      }
    ) =>
      Stream.suspend(() => {
        const state: ScanState = { file: undefined, inline: 0 }

        // A body that ends, fails or stops inside a file's string cuts that file: nothing stored.
        const cut = Effect.suspend(() =>
          state.file === undefined
            ? Effect.void
            : Queue.fail(state.file.queue, new McpResultFileBodyError({ reason: 'cut' })).pipe(
                Effect.tap(() =>
                  Effect.sync(() => {
                    state.file = undefined
                  })
                )
              )
        )

        return body.pipe(
          Stream.mapEffect(chunk => {
            const actions: Array<ScanAction> = []
            const failure = scanner.feed(chunk, actions)

            if (failure !== undefined) {
              failed = failure

              return Effect.fail(new McpResultScanError({ reason: failure }))
            }

            return run(actions, state)
          }),
          Stream.concat(Stream.fromEffect(cut.pipe(Effect.as(new Uint8Array(0))))),
          Stream.onExit(() => cut),
          Stream.filter(bytes => bytes.byteLength > 0)
        )
      })

    // Bytes of a body that is neither JSON nor SSE count against the bound too.
    const counted = (body: Stream.Stream<Uint8Array, unknown>) =>
      Stream.suspend(() => {
        let inline = 0

        return body.pipe(
          Stream.mapEffect(chunk => {
            inline += chunk.byteLength

            if (inline <= sink.maxInlineBytes) return Effect.succeed(chunk)

            failed = 'too_large'

            return Effect.fail(new McpResultScanError({ reason: 'too_large' }))
          })
        )
      })

    const rewrite: McpResultFiles['rewrite'] = (contentType, body) => {
      const type = mediaType(contentType)

      if (type === 'application/json')
        return scanned(body, makeJsonScanner({ minStreamedChars, minStreamedTextChars, token }))

      if (type === 'text/event-stream')
        return scanned(body, makeSseScanner({ minStreamedChars, minStreamedTextChars, token }))

      return counted(body)
    }

    return {
      sink,
      rewrite,
      outcome: name =>
        Option.map(Option.fromUndefinedOr(outcomes.get(name)), deferred =>
          Deferred.await(deferred)
        ),
      failure: () => failed
    }
  })
