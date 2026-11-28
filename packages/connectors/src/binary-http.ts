import { Context, Data } from 'effect'
import type { Effect, Scope, Stream } from 'effect'
import * as Schema from 'effect/Schema'

/** Host-only transport failure. Do not attach URLs, headers, bodies, or wrapped causes. */
export class ConnectorBinaryHttpError extends Schema.TaggedError<ConnectorBinaryHttpError>()(
  'ConnectorBinaryHttpError',
  { code: Schema.Literals(['transport_failed', 'response_too_large', 'network_policy_rejected']) }
) {}

/** Single-hop request; the host must never add ambient credentials or follow redirects. */
export interface ConnectorBinaryHttpRequest {
  readonly method: 'GET'
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
  readonly redirect: 'manual'
  readonly credentials: 'omit'
  /** Maximum actual decoded response bytes for HTTP 200, enforced while streaming. */
  readonly maxBytes: number
  /** Separate actual-byte bound for every non-200 body, including redirects and errors. */
  readonly maxErrorBodyBytes: number
}

export interface ConnectorBinaryHttpResponse {
  readonly status: number
  readonly headers: Readonly<Record<string, string>>
  readonly bytes: Uint8Array
  /** False only for bounded non-200 bodies. A successful body must be complete. */
  readonly bodyComplete: boolean
}

/**
 * What `stream` answers. Build answers with the constructors
 * (`ConnectorBinaryHttpStreamResponse.Stream(...)`, `.Bytes(...)`), never literal `_tag`
 * objects; branch with `Predicate.isTagged(response, 'Stream')` (as the SDK does) or the enum's
 * `$is`/`$match`.
 */
export type ConnectorBinaryHttpStreamResponse = Data.TaggedEnum<{
  /** An HTTP 200 whose body is still being read. Only valid inside the `stream` call's scope. */
  Stream: {
    readonly status: 200
    readonly headers: Readonly<Record<string, string>>
    /**
     * The DECODED body length the response declared, when the host knows it; never proof of the
     * actual length. Omit it when the response has a `Content-Encoding` other than `identity`:
     * `fetch` decompresses such bodies but keeps the compressed `Content-Length`. The SDK requires
     * a body that completes to be exactly this long, and ignores it on an encoded response.
     */
    readonly contentLength?: number | undefined
    /**
     * Actual decoded body bytes. Fails with `response_too_large` once more than `maxBytes` arrive
     * (never ends early as if complete) and with `transport_failed` when the connection breaks.
     */
    readonly body: Stream.Stream<Uint8Array, ConnectorBinaryHttpError>
  }
  /** Every non-200 answer: the same bounded bytes `request` answers. */
  Bytes: {
    readonly status: number
    readonly headers: Readonly<Record<string, string>>
    readonly bytes: Uint8Array
    /** False when the body was truncated at `maxErrorBodyBytes`. */
    readonly bodyComplete: boolean
  }
}>

export const ConnectorBinaryHttpStreamResponse =
  Data.taggedEnum<ConnectorBinaryHttpStreamResponse>()

/** The `Stream` answer of `stream`. */
export type ConnectorBinaryHttpBodyStream = Data.TaggedEnum.Value<
  ConnectorBinaryHttpStreamResponse,
  'Stream'
>

/** The `Bytes` answer of `stream`. */
export type ConnectorBinaryHttpBufferedResponse = Data.TaggedEnum.Value<
  ConnectorBinaryHttpStreamResponse,
  'Bytes'
>

export interface ConnectorBinaryHttpClientApi {
  /**
   * Hosts enforce connection-time public DNS/IP policy on EVERY hop, TLS verification,
   * timeouts, cancellation and streamed byte limits (including decompression). No automatic
   * redirects, cookie jar, ambient auth, or URL/header/body logging. Oversize HTTP 200 must
   * fail with response_too_large, never succeed with a truncated body. Non-200 bodies may
   * be truncated at their separate bound with bodyComplete=false. Always close/cancel I/O.
   */
  readonly request: (
    request: ConnectorBinaryHttpRequest
  ) => Effect.Effect<ConnectorBinaryHttpResponse, ConnectorBinaryHttpError>
  /**
   * Optional: the same request with every guarantee of `request`, but an HTTP 200 answers its
   * body as a stream (`_tag: 'Stream'`) instead of buffering it; every other status answers
   * bounded bytes (`_tag: 'Bytes'`). `maxBytes` is enforced while streaming: more bytes fail the
   * body with response_too_large. The host closes the connection when the scope closes, whether
   * or not the body was read to its end. Helpers fall back to `request` when this is absent.
   */
  readonly stream?: (
    request: ConnectorBinaryHttpRequest
  ) => Effect.Effect<ConnectorBinaryHttpStreamResponse, ConnectorBinaryHttpError, Scope.Scope>
}

/** Optional host port, independent of the existing complete-string ConnectorHttpClient. */
export class ConnectorBinaryHttpClient extends Context.Service<
  ConnectorBinaryHttpClient,
  ConnectorBinaryHttpClientApi
>()('@yolk-sdk/connectors/ConnectorBinaryHttpClient') {}
