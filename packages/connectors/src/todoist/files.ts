import { Chunk, Effect, Predicate, Result } from 'effect'
import type { Scope } from 'effect'
import * as Schema from 'effect/Schema'
import { defineAction } from '../action.ts'
import { ConnectorBinaryHttpClient } from '../binary-http.ts'
import type { ConnectorBinaryHttpRequest } from '../binary-http.ts'
import type { CredentialResolver } from '../credential.ts'
import { ConnectorError } from '../error.ts'
import { ConnectorFileTransferError } from '../file-transfer.ts'
import type { ConnectorFileStream, ConnectorFileTransferBudget } from '../file-transfer.ts'
import { ConnectorHttpClient, ConnectorHttpRequest, decodeJsonResponse } from '../http.ts'
import type { ConnectorIntegration } from '../integration.ts'
import { ActionResult } from '../result.ts'
import {
  OpaqueId,
  SafeText,
  checkResponse,
  credentialFailure,
  decodeInput,
  decodeMetadata,
  failTransfer,
  fileBytes,
  isBytes,
  readBytes,
  safeHttpsUrl,
  safeToken,
  singleHeader,
  validateTransfer,
  withOpenedBinary,
  checkedStream
} from '../transfer-internal.ts'
import type { BodyFailureCode } from '../transfer-internal.ts'
import { resolveTodoistToken, todoistApiBaseUrl } from './shared.ts'

const Attachment = Schema.Struct({
  file_url: SafeText,
  file_name: Schema.optional(SafeText),
  file_type: Schema.optional(SafeText)
})

const Comment = Schema.Struct({
  id: OpaqueId,
  content: Schema.String,
  task_id: Schema.optional(Schema.NullOr(OpaqueId)),
  project_id: Schema.optional(Schema.NullOr(OpaqueId)),
  file_attachment: Schema.optional(Schema.NullOr(Attachment))
})

export class TodoistCommentMetadata extends Schema.Class<TodoistCommentMetadata>(
  'TodoistCommentMetadata'
)({
  id: OpaqueId,
  content: Schema.String,
  taskId: Schema.optional(Schema.NullOr(OpaqueId)),
  projectId: Schema.optional(Schema.NullOr(OpaqueId)),
  hasAttachment: Schema.Boolean,
  filename: Schema.optional(SafeText),
  contentType: Schema.optional(SafeText)
}) {}

export class TodoistListCommentsInput extends Schema.Class<TodoistListCommentsInput>(
  'TodoistListCommentsInput'
)({
  taskId: Schema.optional(OpaqueId),
  projectId: Schema.optional(OpaqueId),
  cursor: Schema.optional(SafeText),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 })))
}) {}

export class TodoistListCommentsOutput extends Schema.Class<TodoistListCommentsOutput>(
  'TodoistListCommentsOutput'
)({ comments: Schema.Chunk(TodoistCommentMetadata), nextCursor: Schema.NullOr(Schema.String) }) {}

const List = Schema.Struct({
  results: Schema.Array(Comment),
  next_cursor: Schema.NullOr(Schema.String)
})

export const todoistListCommentsAction = defineAction({
  id: 'todoist.list_comments',
  access: 'read',
  description:
    'List one page of task or project comments and attachment metadata (never signed file URLs). Select exactly one taskId or projectId.',
  inputSchema: TodoistListCommentsInput,
  outputSchema: TodoistListCommentsOutput,
  execute: ({ integration, input }) =>
    Effect.gen(function* () {
      if ((input.taskId === undefined) === (input.projectId === undefined))
        return yield* Effect.fail(
          new ConnectorError({
            cause: 'validation_failed',
            message: 'Select exactly one taskId or projectId',
            connectorId: integration.connectorId
          })
        )
      const token = yield* resolveTodoistToken(integration)
      const query = new URLSearchParams()

      if (input.taskId !== undefined) query.set('task_id', input.taskId)

      if (input.projectId !== undefined) query.set('project_id', input.projectId)

      if (input.cursor !== undefined) query.set('cursor', input.cursor)

      if (input.limit !== undefined) query.set('limit', String(input.limit))
      const http = yield* ConnectorHttpClient

      const r = yield* http.request(
        ConnectorHttpRequest.make({
          method: 'GET',
          url: `${todoistApiBaseUrl}/comments?${query}`,
          headers: { authorization: `Bearer ${token}` }
        })
      )

      if (r.status !== 200)
        return ActionResult.failure({
          code: 'todoist_request_failed',
          message: 'Could not retrieve comments',
          status: r.status
        })
      const data = yield* decodeJsonResponse(List, r)

      return ActionResult.success(
        TodoistListCommentsOutput.make({
          comments: Chunk.fromIterable(
            data.results.map(c =>
              TodoistCommentMetadata.make({
                id: c.id,
                content: c.content,
                taskId: c.task_id,
                projectId: c.project_id,
                hasAttachment: c.file_attachment != null,
                filename: c.file_attachment?.file_name,
                contentType: c.file_attachment?.file_type
              })
            )
          ),
          nextCursor: data.next_cursor
        })
      )
    })
})

const cdnHosts = new Set(['todoist.b-cdn.net', 'd1ysz50cxb9zwl.cloudfront.net'])

const allowedHost = (url: URL) => url.hostname === 'files.todoist.com' || cdnHosts.has(url.hostname)

/** Read the owning comment (bounded metadata) and screen its attachment URL. */
const resolveAttachment = (
  integration: ConnectorIntegration,
  input: { readonly commentId: string },
  budget: ConnectorFileTransferBudget
) =>
  Effect.gen(function* () {
    const limits = yield* validateTransfer(integration, 'todoist', budget)
    const target = yield* decodeInput(Schema.Struct({ commentId: OpaqueId }), input)

    const token = yield* resolveTodoistToken(integration).pipe(
      Effect.mapError(credentialFailure),
      Effect.flatMap(safeToken)
    )

    const r = yield* readBytes(
      `${todoistApiBaseUrl}/comments/${encodeURIComponent(target.commentId)}`,
      { authorization: `Bearer ${token}` },
      limits,
      true
    )

    const comment = yield* decodeMetadata(Comment, r.bytes)

    if (comment.id !== target.commentId) return yield* failTransfer('invalid_metadata')

    if (comment.file_attachment == null) return yield* failTransfer('not_downloadable')
    const url = yield* safeHttpsUrl(comment.file_attachment.file_url)

    if (!allowedHost(url)) return yield* failTransfer('network_policy_rejected')

    return {
      limits,
      token,
      url,
      source: {
        commentId: comment.id,
        filename: comment.file_attachment.file_name,
        contentType: comment.file_attachment.file_type
      }
    }
  })

// Only the first request to files.todoist.com is authenticated; never after a redirect.
const hopHeaders = (url: URL, hop: number, token: string): Record<string, string> =>
  hop === 0 && url.hostname === 'files.todoist.com' ? { authorization: `Bearer ${token}` } : {}

/** The validated next hop of a 3xx answer. */
const redirectTarget = (headers: Readonly<Record<string, string>>, hop: number) =>
  Effect.gen(function* () {
    const location = singleHeader(headers, 'location')

    if (location === undefined || hop === 5) return yield* failTransfer('unexpected_redirect')
    const url = yield* safeHttpsUrl(location)

    // Never reauthenticate after a redirect, including same-origin redirects.
    if (!allowedHost(url)) return yield* failTransfer('network_policy_rejected')

    return url
  })

const isRedirect = (status: number) => [301, 302, 303, 307, 308].includes(status)

/** One hop's GET: the same bounds, manual redirects and omitted credentials, buffered or streamed. */
const hopRequest = (
  url: URL,
  hop: number,
  token: string,
  limits: ConnectorFileTransferBudget
): ConnectorBinaryHttpRequest => ({
  method: 'GET',
  url: url.href,
  headers: hopHeaders(url, hop, token),
  maxBytes: limits.maxBytes,
  maxErrorBodyBytes: limits.maxErrorBodyBytes,
  redirect: 'manual',
  credentials: 'omit'
})

/** Lookup by owning comment ID. files.todoist.com is authenticated; known CDN origins are not. */
export const downloadTodoistAttachment = (
  integration: ConnectorIntegration,
  input: { readonly commentId: string },
  budget: ConnectorFileTransferBudget
) =>
  Effect.gen(function* () {
    const attachment = yield* resolveAttachment(integration, input, budget)
    const { limits, token, source } = attachment
    let url = attachment.url
    const http = yield* ConnectorBinaryHttpClient

    for (let hop = 0; hop <= 5; hop++) {
      const response = yield* http
        .request(hopRequest(url, hop, token, limits))
        .pipe(Effect.mapError(e => new ConnectorFileTransferError({ code: e.code })))

      if (isRedirect(response.status)) {
        if (!isBytes(response.bytes) || response.bytes.byteLength > limits.maxErrorBodyBytes)
          return yield* failTransfer('response_too_large')
        url = yield* redirectTarget(response.headers, hop)
        continue
      }

      yield* checkResponse(response, limits.maxBytes, limits.maxErrorBodyBytes)

      return { ...fileBytes(response.bytes), source }
    }

    return yield* failTransfer('unexpected_redirect')
  })

/**
 * What a Todoist attachment download answers about its source. Todoist reports no file revision:
 * an attachment belongs to its comment, so a host reuse cache keys on `commentId`.
 */
export interface TodoistAttachmentSource {
  readonly commentId: string
  readonly filename: string | undefined
  readonly contentType: string | undefined
}

/** Host-only streamed attachment. Readable only inside the scope that opened it. */
export interface TodoistAttachmentStream extends ConnectorFileStream<ConnectorFileTransferError> {
  readonly source: TodoistAttachmentSource
}

const transferFailure = (code: BodyFailureCode) => new ConnectorFileTransferError({ code })

/**
 * `downloadTodoistAttachment` without holding the file: the same comment lookup, host allowlist,
 * first-request-only authentication and five-hop redirect loop (each hop closes before the next
 * opens), but the HTTP 200 body streams through `ConnectorBinaryHttpClient.stream` (or one
 * `request` chunk when the host has none). Todoist reports no size, so only `maxBytes` and a
 * declared length bound the body. Closing the scope closes the connection.
 */
export const streamTodoistAttachment = (
  integration: ConnectorIntegration,
  input: { readonly commentId: string },
  budget: ConnectorFileTransferBudget
): Effect.Effect<
  TodoistAttachmentStream,
  ConnectorFileTransferError,
  ConnectorBinaryHttpClient | CredentialResolver | Scope.Scope
> =>
  Effect.gen(function* () {
    const attachment = yield* resolveAttachment(integration, input, budget)
    const { limits, token, source } = attachment
    let url = attachment.url
    const http = yield* ConnectorBinaryHttpClient

    for (let hop = 0; hop <= 5; hop++) {
      const step = yield* withOpenedBinary(
        http,
        hopRequest(url, hop, token, limits),
        transferFailure,
        (
          opened
        ): Effect.Effect<
          Result.Result<ConnectorFileStream<ConnectorFileTransferError>, URL>,
          ConnectorFileTransferError
        > =>
          Predicate.isTagged(opened, 'Stream')
            ? checkedStream(opened, undefined, transferFailure).pipe(Effect.map(Result.succeed))
            : isRedirect(opened.status)
              ? redirectTarget(opened.headers, hop).pipe(Effect.map(Result.fail))
              : checkResponse(opened, limits.maxBytes, limits.maxErrorBodyBytes).pipe(
                  Effect.andThen(failTransfer('upstream_failed', opened.status))
                )
      )

      if (Result.isSuccess(step)) {
        const stream: TodoistAttachmentStream = { ...step.success, source }

        return stream
      }

      url = step.failure
    }

    return yield* failTransfer('unexpected_redirect')
  })
