import { Data, Effect, Exit, Predicate, Ref, Scope, Stream } from 'effect'
import * as Schema from 'effect/Schema'
import { ConnectorBinaryHttpClient } from './binary-http.ts'
import type {
  ConnectorBinaryHttpClientApi,
  ConnectorBinaryHttpError,
  ConnectorBinaryHttpRequest,
  ConnectorBinaryHttpResponse
} from './binary-http.ts'
import { ConnectorBinaryWriteHttpClient } from './binary-write-http.ts'
import type {
  ConnectorBinaryWriteHttpRequest,
  ConnectorBinaryWriteStreamRequest
} from './binary-write-http.ts'
import { ConnectorFileTransferError } from './file-transfer.ts'
import type {
  ConnectorFileStream,
  ConnectorFileTransferBudget,
  ConnectorUploadBody,
  ConnectorUploadContent
} from './file-transfer.ts'
import type { ConnectorIntegration } from './integration.ts'

export const failTransfer = (code: ConnectorFileTransferError['code'], status?: number) =>
  Effect.fail(
    status === undefined
      ? new ConnectorFileTransferError({ code })
      : new ConnectorFileTransferError({ code, status })
  )

const isUint8ArrayView = (value: ArrayBufferView) =>
  Object.prototype.toString.call(value) === '[object Uint8Array]'

export const isBytes = (value: unknown): value is Uint8Array =>
  ArrayBuffer.isView(value) && isUint8ArrayView(value)

export const ByteLimit = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })
)

// Reject malformed UTF-16 before encodeURIComponent, dot normalization, control/header injection.
export const SafeText = Schema.String.check(
  Schema.isNonEmpty(),
  Schema.makeFilter(s => !/[\ud800-\udfff]/u.test(s) && !/[\u0000-\u001f\u007f]/.test(s))
)

export const OpaqueId = SafeText.check(Schema.isPattern(/^(?!\.+$)[^\s/\\?#]+$/u))

export const Budget = Schema.Struct({
  maxBytes: ByteLimit,
  maxMetadataBytes: ByteLimit,
  maxErrorBodyBytes: ByteLimit
})

export const decodeInput = <A>(
  schema: Schema.Schema<A> & { readonly DecodingServices: never },
  input: unknown
) =>
  Schema.decodeUnknownEffect(schema)(input).pipe(
    Effect.mapError(() => new ConnectorFileTransferError({ code: 'invalid_input' }))
  )

export const validateTransfer = (
  integration: ConnectorIntegration,
  connectorId: string,
  budget: ConnectorFileTransferBudget
) =>
  Effect.gen(function* () {
    if (integration.connectorId !== connectorId) return yield* failTransfer('invalid_input')

    return yield* decodeInput(Budget, budget)
  })

export const safeToken = (token: string) =>
  /^[\x21-\x7e]+$/.test(token) ? Effect.succeed(token) : failTransfer('credential_failed')

export const credentialFailure = () => new ConnectorFileTransferError({ code: 'credential_failed' })

export const singleHeader = (headers: Readonly<Record<string, string>>, name: string) => {
  const entries = Object.entries(headers).filter(([key]) => key.toLowerCase() === name)

  return entries.length === 1 ? entries[0]?.[1] : undefined
}

const isJson = Schema.is(Schema.Json)

export const headerSafeJson = (value: Schema.Json) => {
  if (!isJson(value)) {
    throw new TypeError('Header JSON requires a finite JSON value')
  }

  return JSON.stringify(value).replace(
    /[\u007f-\uffff]/g,
    c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`
  )
}

export const decodeMetadata = <A>(
  schema: Schema.Schema<A> & { readonly DecodingServices: never },
  bytes: Uint8Array
) =>
  Effect.try({
    try: () => new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    catch: () => new ConnectorFileTransferError({ code: 'invalid_metadata' })
  }).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))),
    Effect.flatMap(Schema.decodeUnknownEffect(schema)),
    Effect.mapError(() => new ConnectorFileTransferError({ code: 'invalid_metadata' }))
  )

export const checkResponse = (
  r: ConnectorBinaryHttpResponse,
  maxBytes: number,
  maxErrorBodyBytes: number,
  writing = false
) =>
  Effect.gen(function* () {
    const success = r.status === 200 || (writing && r.status === 201)

    if (!isBytes(r.bytes) || r.bytes.byteLength > (success ? maxBytes : maxErrorBodyBytes))
      return yield* failTransfer('response_too_large')

    if (success) {
      if (!r.bodyComplete || Object.keys(r.headers).some(k => k.toLowerCase() === 'content-range'))
        return yield* failTransfer('partial_content')

      return r
    }

    if (r.status >= 300 && r.status < 400)
      return yield* failTransfer('unexpected_redirect', r.status)

    switch (r.status) {
      case 401:
        return yield* failTransfer('unauthorized', r.status)
      case 403:
        return yield* failTransfer('forbidden', r.status)
      case 404:
        return yield* failTransfer('not_found', r.status)
      case 409:
      case 412:
        return yield* failTransfer('conflict', r.status)
      case 413:
        return yield* failTransfer('response_too_large', r.status)
      case 429:
        return yield* failTransfer('rate_limited', r.status)
      case 206:
        return yield* failTransfer('partial_content', r.status)
      default:
        return yield* failTransfer('upstream_failed', r.status)
    }
  })

export const readBytes = (
  url: string,
  headers: Readonly<Record<string, string>>,
  budget: ConnectorFileTransferBudget,
  metadata = false
) =>
  Effect.gen(function* () {
    const http = yield* ConnectorBinaryHttpClient
    const maxBytes = metadata ? budget.maxMetadataBytes : budget.maxBytes

    const response = yield* http
      .request({
        method: 'GET',
        url,
        headers,
        redirect: 'manual',
        credentials: 'omit',
        maxBytes,
        maxErrorBodyBytes: budget.maxErrorBodyBytes
      })
      .pipe(Effect.mapError(e => new ConnectorFileTransferError({ code: e.code })))

    return yield* checkResponse(response, maxBytes, budget.maxErrorBodyBytes)
  })

/** Codes an opened body can fail with; each helper maps them into its own error. */
export type BodyFailureCode = ConnectorBinaryHttpError['code'] | 'partial_content'

/**
 * An HTTP 200 whose body is not yet read or checked, or any other status as bounded bytes. A
 * `Stream` answer's body is reachable only through `checkedStream`, which applies the limits.
 */
export type OpenedBinary<E> = Data.TaggedEnum<{
  Stream: {
    readonly headers: Readonly<Record<string, string>>
    /** The decoded length the response declared (never for an encoded body). */
    readonly contentLength: number | undefined
    readonly maxBytes: number
    readonly unchecked: Stream.Stream<Uint8Array, E>
  }
  Bytes: {
    readonly status: number
    readonly headers: Readonly<Record<string, string>>
    readonly bytes: Uint8Array
    readonly bodyComplete: boolean
  }
}>

interface OpenedBinaryDefinition extends Data.TaggedEnum.WithGenerics<1> {
  readonly taggedEnum: OpenedBinary<this['A']>
}

const OpenedBinary = Data.taggedEnum<OpenedBinaryDefinition>()

const hasContentRange = (headers: Readonly<Record<string, string>>) =>
  Object.keys(headers).some(k => k.toLowerCase() === 'content-range')

// fetch decompresses an encoded body but keeps its compressed Content-Length.
const isEncoded = (headers: Readonly<Record<string, string>>) =>
  Object.entries(headers).some(
    ([name, value]) =>
      name.toLowerCase() === 'content-encoding' && value.trim().toLowerCase() !== 'identity'
  )

const isByteCount = (value: number) => Number.isSafeInteger(value) && value >= 0

/**
 * Count a body's bytes as they stream, on top of the host's own limit: more than `maxBytes` fails
 * with response_too_large, and with a known `length` the body must end exactly there
 * (partial_content otherwise), so a completed stream is never a truncated file.
 */
export const checkedBody = <E>(
  body: Stream.Stream<Uint8Array, E>,
  limits: { readonly maxBytes: number; readonly length: number | undefined },
  fail: (code: BodyFailureCode) => E
): Stream.Stream<Uint8Array, E> =>
  Stream.unwrap(
    Ref.make(0).pipe(
      Effect.map(received =>
        body.pipe(
          Stream.mapEffect(chunk =>
            isBytes(chunk)
              ? Ref.updateAndGet(received, n => n + chunk.byteLength).pipe(
                  Effect.flatMap(n =>
                    n > limits.maxBytes
                      ? Effect.fail(fail('response_too_large'))
                      : limits.length !== undefined && n > limits.length
                        ? Effect.fail(fail('partial_content'))
                        : Effect.succeed(chunk)
                  )
                )
              : Effect.fail(fail('transport_failed'))
          ),
          Stream.concat(
            Stream.fromEffectDrain(
              Ref.get(received).pipe(
                Effect.flatMap(n =>
                  limits.length !== undefined && n !== limits.length
                    ? Effect.fail(fail('partial_content'))
                    : Effect.void
                )
              )
            )
          )
        )
      )
    )
  )

const bufferedAnswer = <E>(
  response: ConnectorBinaryHttpResponse,
  request: ConnectorBinaryHttpRequest,
  fail: (code: BodyFailureCode) => E
): Effect.Effect<OpenedBinary<E>, E> => {
  if (response.status === 200 || !isBytes(response.bytes))
    return Effect.fail(fail('transport_failed'))

  return response.bytes.byteLength > request.maxErrorBodyBytes
    ? Effect.fail(fail('response_too_large'))
    : Effect.succeed(
        OpenedBinary.Bytes({
          status: response.status,
          headers: response.headers,
          bytes: response.bytes,
          bodyComplete: response.bodyComplete
        })
      )
}

/**
 * Open one GET through the port's optional `stream`, or through `request` when the host has none
 * (the body is then one bounded chunk). Non-200 answers stay bounded bytes. An HTTP 200 must be
 * whole (no `Content-Range`), and a declared length over `maxBytes` fails before any body is read.
 */
const openBinary = <E>(
  http: ConnectorBinaryHttpClientApi,
  request: ConnectorBinaryHttpRequest,
  fail: (code: BodyFailureCode) => E
): Effect.Effect<OpenedBinary<E>, E, Scope.Scope> =>
  Effect.gen(function* () {
    if (http.stream === undefined) {
      const response = yield* http.request(request).pipe(Effect.mapError(e => fail(e.code)))

      if (response.status !== 200) return yield* bufferedAnswer(response, request, fail)

      if (!isBytes(response.bytes) || response.bytes.byteLength > request.maxBytes)
        return yield* Effect.fail(fail('response_too_large'))

      if (!response.bodyComplete || hasContentRange(response.headers))
        return yield* Effect.fail(fail('partial_content'))

      return OpenedBinary.Stream({
        headers: response.headers,
        contentLength: response.bytes.byteLength,
        maxBytes: request.maxBytes,
        unchecked: Stream.succeed<Uint8Array>(response.bytes)
      })
    }

    const response = yield* http.stream(request).pipe(Effect.mapError(e => fail(e.code)))

    if (Predicate.isTagged(response, 'Bytes')) return yield* bufferedAnswer(response, request, fail)

    // The type says 200; a host is still a runtime boundary.
    if (response.status !== 200) return yield* Effect.fail(fail('transport_failed'))

    if (hasContentRange(response.headers)) return yield* Effect.fail(fail('partial_content'))

    // A host that passed on the compressed length of an encoded body would fail every download.
    const declared = isEncoded(response.headers) ? undefined : response.contentLength

    if (declared !== undefined && !isByteCount(declared))
      return yield* Effect.fail(fail('transport_failed'))

    if (declared !== undefined && declared > request.maxBytes)
      return yield* Effect.fail(fail('response_too_large'))

    return OpenedBinary.Stream({
      headers: response.headers,
      contentLength: declared,
      maxBytes: request.maxBytes,
      unchecked: response.body.pipe(Stream.mapError(e => fail(e.code)))
    })
  })

/**
 * Open one request in its own child of the caller's scope and hand the answer to `use`. The child
 * closes at once when the answer is bounded bytes (a redirect or an error, so a redirect chain
 * holds one connection at a time) or when opening or `use` fails or is interrupted (a check
 * before the body fails); a `Stream` answer that `use` accepts stays open until the caller's scope
 * closes, since its body is read later.
 */
export const withOpenedBinary = <E, A, R>(
  http: ConnectorBinaryHttpClientApi,
  request: ConnectorBinaryHttpRequest,
  fail: (code: BodyFailureCode) => E,
  use: (opened: OpenedBinary<E>) => Effect.Effect<A, E, R>
): Effect.Effect<A, E, R | Scope.Scope> =>
  Effect.gen(function* () {
    const child = yield* Scope.fork(yield* Scope.Scope)

    const [, value] = yield* openBinary(http, request, fail).pipe(
      Effect.flatMap(opened => use(opened).pipe(Effect.map(value => [opened, value] as const))),
      Scope.provide(child),
      Effect.onExit(exit =>
        Exit.isSuccess(exit) && Predicate.isTagged(exit.value[0], 'Stream')
          ? Effect.void
          : Scope.close(child, exit)
      )
    )

    return value
  })

/**
 * The checked body of a `Stream` answer, applied once: more than `maxBytes` fails with
 * response_too_large, and the body must end at exactly `size` (a provider-reported length) or,
 * without one, the declared length; a declared length that differs from `size` fails at once.
 */
export const checkedStream = <E>(
  opened: Data.TaggedEnum.Value<OpenedBinary<E>, 'Stream'>,
  size: number | undefined,
  fail: (code: BodyFailureCode) => E
): Effect.Effect<ConnectorFileStream<E>, E> => {
  if (size !== undefined && size > opened.maxBytes) return Effect.fail(fail('response_too_large'))

  if (size !== undefined && opened.contentLength !== undefined && opened.contentLength !== size)
    return Effect.fail(fail('partial_content'))
  const length = size ?? opened.contentLength

  return Effect.succeed({
    contentLength: length,
    body: checkedBody(opened.unchecked, { maxBytes: opened.maxBytes, length }, fail)
  })
}

const transferFailure = (code: BodyFailureCode) => new ConnectorFileTransferError({ code })

/**
 * `readBytes` for the file body itself, streamed: same request, checks and error codes; the body
 * must end at `size` when the provider reported one.
 */
export const streamBytes = (
  url: string,
  headers: Readonly<Record<string, string>>,
  budget: ConnectorFileTransferBudget,
  size: number | undefined
) =>
  Effect.gen(function* () {
    const http = yield* ConnectorBinaryHttpClient

    return yield* withOpenedBinary(
      http,
      {
        method: 'GET',
        url,
        headers,
        redirect: 'manual',
        credentials: 'omit',
        maxBytes: budget.maxBytes,
        maxErrorBodyBytes: budget.maxErrorBodyBytes
      },
      transferFailure,
      opened =>
        Predicate.isTagged(opened, 'Bytes')
          ? // Non-200 answers keep `readBytes`' status mapping.
            checkResponse(opened, budget.maxBytes, budget.maxErrorBodyBytes).pipe(
              Effect.andThen(failTransfer('upstream_failed', opened.status))
            )
          : checkedStream(opened, size, transferFailure)
    )
  })

export const writeBytes = (request: ConnectorBinaryWriteHttpRequest) =>
  Effect.gen(function* () {
    const http = yield* ConnectorBinaryWriteHttpClient

    const response = yield* http
      .request(request)
      .pipe(Effect.mapError(e => new ConnectorFileTransferError({ code: e.code })))

    return yield* checkResponse(response, request.maxBytes, request.maxErrorBodyBytes, true)
  })

/** The byte count of `content`, refusing a value that is neither bytes nor a sized stream. */
export const uploadSize = <E>(content: ConnectorUploadContent<E>) => {
  if ('bytes' in content)
    return isBytes(content.bytes)
      ? Effect.succeed(content.bytes.byteLength)
      : failTransfer('invalid_input')

  const size: unknown = content.body.size

  return Predicate.isNumber(size) && isByteCount(size) && Stream.isStream(content.body.stream)
    ? Effect.succeed(size)
    : failTransfer('invalid_input')
}

/** `upload_session_required` past the provider's single-request limit, then the budget. */
export const validateUploadSize = (
  size: number,
  budget: ConnectorFileTransferBudget,
  providerLimit: number
) => {
  if (size > providerLimit) return failTransfer('upload_session_required')

  if (size > budget.maxBytes) return failTransfer('response_too_large')

  return Effect.void
}

export const validateUpload = (
  bytes: Uint8Array,
  budget: ConnectorFileTransferBudget,
  providerLimit: number
) =>
  ArrayBuffer.isView(bytes) && isUint8ArrayView(bytes)
    ? validateUploadSize(bytes.byteLength, budget, providerLimit)
    : failTransfer('invalid_input')

/**
 * `body` held to exactly its `size`: a byte past it, or an end before it, fails with
 * partial_content (the request is aborted, so the provider never gets a different file).
 */
export const exactUploadBody = <E>(
  body: ConnectorUploadBody<E>
): Stream.Stream<Uint8Array, E | ConnectorFileTransferError> =>
  checkedBody<E | ConnectorFileTransferError>(
    body.stream,
    { maxBytes: body.size, length: body.size },
    code =>
      new ConnectorFileTransferError({
        code: code === 'response_too_large' ? 'partial_content' : code
      })
  )

/**
 * A streamed body collected into one buffer of its size (held to it), for hosts without
 * `requestStream` and for small files a provider takes whole: callers bound `size` first.
 */
export const collectUploadBody = <E>(body: ConnectorUploadBody<E>) =>
  exactUploadBody(body).pipe(
    Stream.runFold(
      () => ({ bytes: new Uint8Array(body.size), offset: 0 }),
      (held, chunk) => {
        held.bytes.set(chunk, held.offset)

        return { bytes: held.bytes, offset: held.offset + chunk.byteLength }
      }
    ),
    Effect.map(held => held.bytes)
  )

const isPortError = (error: unknown): error is ConnectorBinaryHttpError =>
  Predicate.isTagged(error, 'ConnectorBinaryHttpError')

const portFailure = (error: ConnectorBinaryHttpError) =>
  new ConnectorFileTransferError({ code: error.code })

/**
 * One write request for either content, its answer unchecked (any status): bytes through the
 * port's `request`; a streamed body through `requestStream` (held to its size), or collected and
 * sent through `request` when the host has none. Port failures carry their code; a body that
 * fails fails the call with its own error. Helpers with their own status handling (Gmail's
 * submission outcomes) read the answer; `writeContent` checks it as `writeBytes` does.
 */
export const sendUploadContent = <E>(
  request: Omit<ConnectorBinaryWriteHttpRequest, 'bytes'>,
  content: ConnectorUploadContent<E>
): Effect.Effect<
  ConnectorBinaryHttpResponse,
  ConnectorFileTransferError | E,
  ConnectorBinaryWriteHttpClient
> =>
  Effect.gen(function* () {
    const http = yield* ConnectorBinaryWriteHttpClient

    if ('bytes' in content)
      return yield* http
        .request({ ...request, bytes: content.bytes })
        .pipe(Effect.mapError(portFailure))

    if (http.requestStream === undefined) {
      const bytes = yield* collectUploadBody(content.body)

      return yield* http.request({ ...request, bytes }).pipe(Effect.mapError(portFailure))
    }

    const streamed: ConnectorBinaryWriteStreamRequest<E | ConnectorFileTransferError> = {
      ...request,
      body: { size: content.body.size, stream: exactUploadBody(content.body) }
    }

    // Called as a method so class-based host ports keep their receiver.
    return yield* http
      .requestStream(streamed)
      .pipe(Effect.mapError(error => (isPortError(error) ? portFailure(error) : error)))
  })

/**
 * `writeBytes` for either content: `sendUploadContent`, its answer checked as `writeBytes` checks
 * it (complete 200/201 metadata, statuses mapped to codes).
 */
export const writeContent = <E>(
  request: Omit<ConnectorBinaryWriteHttpRequest, 'bytes'>,
  content: ConnectorUploadContent<E>
): Effect.Effect<
  ConnectorBinaryHttpResponse,
  ConnectorFileTransferError | E,
  ConnectorBinaryWriteHttpClient
> =>
  sendUploadContent(request, content).pipe(
    Effect.flatMap(response =>
      checkResponse(response, request.maxBytes, request.maxErrorBodyBytes, true)
    )
  )

/**
 * `body` cut into parts of exactly `partBytes` (the last shorter), one part filled at a time: an
 * upload session's ranges taken from a stream, holding a range, never the file.
 */
export const fixedUploadParts = <E>(
  body: Stream.Stream<Uint8Array, E>,
  partBytes: number
): Stream.Stream<Uint8Array, E> =>
  Stream.unwrap(
    Effect.sync(() => {
      let part = new Uint8Array(partBytes)
      let filled = 0

      return body.pipe(
        Stream.flatMap(chunk => {
          const full: Array<Uint8Array> = []
          let offset = 0

          while (offset < chunk.byteLength) {
            const take = Math.min(partBytes - filled, chunk.byteLength - offset)

            part.set(chunk.subarray(offset, offset + take), filled)
            filled += take
            offset += take

            if (filled === partBytes) {
              full.push(part)
              part = new Uint8Array(partBytes)
              filled = 0
            }
          }

          return Stream.fromIterable(full)
        }),
        Stream.concat(
          Stream.suspend(() =>
            filled === 0 ? Stream.empty : Stream.succeed(part.slice(0, filled))
          )
        )
      )
    })
  )

/** `bytes` in parts of `partBytes` (the last shorter): views into it, never copies. */
export const bytesUploadParts = (bytes: Uint8Array, partBytes: number) =>
  Stream.fromIterable(
    Array.from({ length: Math.ceil(bytes.byteLength / partBytes) }, (_, index) =>
      bytes.subarray(index * partBytes, (index + 1) * partBytes)
    )
  )

export const fileBytes = (bytes: Uint8Array) => ({ bytes, byteLength: bytes.byteLength })

/** Syntax screen only. Hosts MUST enforce connection-time DNS/IP policy. No redirects. */
export const safeHttpsUrl = (raw: string) =>
  Effect.try({
    try: () => new URL(raw),
    catch: () => new ConnectorFileTransferError({ code: 'network_policy_rejected' })
  }).pipe(
    Effect.flatMap(url => {
      const h = url.hostname.toLowerCase()

      if (
        !Predicate.isString(raw) ||
        !/^https:\/\/[a-zA-Z0-9]/.test(raw) ||
        /%(?![0-9a-f]{2})/i.test(raw) ||
        raw.includes('#') ||
        /[\ud800-\udfff]/u.test(raw) ||
        /[\s\\\u0000-\u001f\u007f]/.test(raw) ||
        url.protocol !== 'https:' ||
        url.username ||
        url.password ||
        url.hash ||
        (url.port && url.port !== '443') ||
        !h.includes('.') ||
        !h.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) ||
        /(?:^|\.)(?:localhost|local|internal|test|invalid|lan|home|onion)$/.test(h) ||
        /^[\d.]+$/.test(h) ||
        h.includes(':') ||
        h.endsWith('.')
      )
        return failTransfer('network_policy_rejected')

      return Effect.succeed(url)
    })
  )
