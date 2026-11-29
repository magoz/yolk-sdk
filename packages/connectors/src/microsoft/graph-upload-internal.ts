import { Effect, Predicate } from 'effect'
import { ConnectorFileTransferError } from '../file-transfer.ts'
import { ConnectorHttpRequest } from '../http.ts'
import type { ConnectorHttpClientApi } from '../http.ts'
import { checkResponse, failTransfer } from '../transfer-internal.ts'

/**
 * What Graph's upload sessions share (Outlook attachments, OneDrive files): the authenticated JSON
 * POST that creates a session, and the check of the range a session expects next.
 */

const encoder = new TextEncoder()

/** Exactly one remaining range that starts at `start` and runs to the end of the file. */
export const expectsRangeFrom = (
  ranges: ReadonlyArray<string> | undefined,
  start: number,
  total: number
) => {
  if (ranges?.length !== 1) return false
  const match = /^(\d+)-?(\d*)$/.exec(ranges[0] ?? '')

  return (
    match !== null &&
    Number(match[1]) === start &&
    (match[2] === '' || Number(match[2]) === total - 1)
  )
}

const graphJsonHeaders = (token: string, preferImmutableIds: boolean) => {
  const headers = {
    authorization: `Bearer ${token}`,
    accept: 'application/json',
    'content-type': 'application/json'
  }

  return preferImmutableIds ? { ...headers, prefer: 'IdType="ImmutableId"' } : headers
}

/**
 * One authenticated Graph JSON POST through the regular string `ConnectorHttpClient`. The body is
 * ASCII-only JSON (non-ASCII escaped), so its string length equals its byte length on any host.
 * Status mapping matches the binary write port. Success bodies are bounded after the adapter
 * returns them (hosts enforce their own streaming cap); error bodies are never read, so an
 * oversized error still keeps its mapped status. Transport failures never expose their cause.
 */
export const graphJsonPost = (input: {
  readonly http: ConnectorHttpClientApi
  readonly url: string
  readonly token: string
  readonly body: string
  readonly maxBytes: number
  /** Outlook's `Prefer: IdType="ImmutableId"` (mail ids that survive moves); drives take none. */
  readonly preferImmutableIds?: boolean
}) =>
  input.http
    .request(
      ConnectorHttpRequest.make({
        method: 'POST',
        url: input.url,
        headers: graphJsonHeaders(input.token, input.preferImmutableIds === true),
        body: input.body,
        redirect: 'manual',
        credentials: 'omit'
      })
    )
    .pipe(
      Effect.mapError(() => new ConnectorFileTransferError({ code: 'transport_failed' })),
      Effect.flatMap(response => {
        if (response.status !== 200 && response.status !== 201)
          return checkResponse(
            {
              status: response.status,
              headers: response.headers,
              bytes: new Uint8Array(0),
              bodyComplete: true
            },
            input.maxBytes,
            0,
            true
          )

        const body: unknown = response.body

        // UTF-8 is never shorter than UTF-16 code units: reject oversized bodies before encoding.
        if (!Predicate.isString(body) || body.length > input.maxBytes)
          return failTransfer('response_too_large')

        return checkResponse(
          {
            status: response.status,
            headers: response.headers,
            bytes: encoder.encode(body),
            bodyComplete: true
          },
          input.maxBytes,
          0,
          true
        )
      })
    )
