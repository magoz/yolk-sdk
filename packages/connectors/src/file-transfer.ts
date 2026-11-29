import type { Stream } from 'effect'
import * as Schema from 'effect/Schema'

/**
 * Code and optional HTTP status host boundary. Never attach provider bodies, URLs, credentials or
 * causes: status number only.
 */
export class ConnectorFileTransferError extends Schema.TaggedError<ConnectorFileTransferError>()(
  'ConnectorFileTransferError',
  {
    code: Schema.Literals([
      'invalid_input',
      'credential_failed',
      'transport_failed',
      'network_policy_rejected',
      'response_too_large',
      'upload_session_required',
      'unauthorized',
      'forbidden',
      'not_found',
      'conflict',
      'rate_limited',
      'upstream_failed',
      'invalid_metadata',
      'not_downloadable',
      'unexpected_redirect',
      'partial_content'
    ]),
    status: Schema.optional(Schema.Int)
  }
) {}

/** Trusted host limits, never model parameters. Actual bytes, including decoded HTTP bodies. */
export interface ConnectorFileTransferBudget {
  readonly maxBytes: number
  readonly maxMetadataBytes: number
  readonly maxErrorBodyBytes: number
}

/**
 * Bytes to upload as a stream (a host's stored file), so a write holds a chunk or one provider
 * range at a time, never the file: exactly `size` bytes, or a failure with the host's own `E`
 * (the SDK fails the upload with that error, the request aborted). `createDropboxFile`,
 * `updateDropboxFile`, `createOneDriveFile` and `updateOneDriveFile` take it as `body`, an
 * alternative to `bytes` (`ConnectorUploadContent`), as does `addOutlookAttachment`; the other
 * upload helpers take `bytes` only.
 */
export interface ConnectorUploadBody<E> {
  readonly size: number
  readonly stream: Stream.Stream<Uint8Array, E>
}

/** What an upload helper sends: bytes in hand, or a streamed body of known size. */
export type ConnectorUploadContent<E = never> =
  | { readonly bytes: Uint8Array }
  | { readonly body: ConnectorUploadBody<E> }

export interface ConnectorFileBytes {
  readonly bytes: Uint8Array
  readonly byteLength: number
}

/**
 * A download whose body is still being read; valid only inside the scope that opened it. The body
 * fails (never ends early as if complete) when more than the budget's `maxBytes` arrive or when it
 * ends short of `contentLength`.
 */
export interface ConnectorFileStream<E> {
  readonly body: Stream.Stream<Uint8Array, E>
  /** The exact length a completed body has, when the provider or the response declared one. */
  readonly contentLength: number | undefined
}

/**
 * Subtracted from every pre-authorized link's documented lifetime when the SDK reports its
 * `expiresAt` (`getDropboxTemporaryLink`, `getOneDriveDownloadUrl`): a link handed on near its end
 * would expire while another component is still fetching it, and clocks differ between hosts.
 */
export const connectorLinkExpiryMarginMs = 5 * 60 * 1000
