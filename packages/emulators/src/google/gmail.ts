/**
 * Gmail routes of the Google emulator (internal): message and thread listing by label with page
 * tokens, message and thread reads in the recorded formats (a `metadataHeaders` selection keeps
 * only the selected recorded headers), attachments, the label listing and lifecycle, label
 * changes, trash and untrash, the draft search (empty only) and lifecycle with its thread, and the
 * multipart practice send.
 *
 * Every answer comes from the Gmail fixtures, through the seed or the request, or is minted. The
 * practice send is irreversible on the real service: here it only records the sent message in the
 * state (nothing is delivered anywhere), and only a message whose sole recipient is the seeded
 * practice address, exactly as the send fixture records it, is accepted.
 *
 * @experimental
 */
import { Predicate } from 'effect'
import type * as Schema from 'effect/Schema'
import {
  DecodedViewRefusal,
  exactBodyKeys,
  exactQuery,
  isJsonObject,
  isNotEmulated,
  mediaType,
  type EmulatedRequest,
  notEmulated,
  parseJsonText,
  statefulRoute,
  type NotEmulated
} from '../stateful-emulator.ts'
import {
  answer,
  evidence,
  gmailIdSegment,
  googleEmulatorGmailOrigin,
  googleErrorBody,
  googleJson,
  googleNoContent,
  isRunText,
  listPage,
  pageSize,
  param,
  recordedInternalDate,
  recordedRunIdLength,
  recordedValue,
  runIdOf,
  withoutQuery,
  type GoogleApiEnv,
  type GoogleRoute
} from './shared.ts'
import {
  base64UrlOfText,
  lastLabelNumber,
  mintedLabelIdPattern,
  mintedDraftId,
  mintedMessageId,
  mintedMessageIdPattern,
  pad,
  type GoogleEmulatorGmailMessage,
  type GoogleEmulatorImpliedMessage,
  type GoogleEmulatorState
} from './state.ts'

/** Path prefix of every Gmail API route (`/gmail/v1/users/me`). */
export const gmailApiPath = '/gmail/v1/users/me'

const listCase = 'google.gmail.list-page-token'

const attachmentCase = 'google.gmail.attachment-base64url'

const notFoundCase = 'google.gmail.not-found-envelope'

const listThreadsCase = 'google.gmail.list-threads-page-token'

const metadataHeadersCase = 'google.gmail.metadata-headers'

const labelCase = 'google.gmail.label-create-apply-delete'

const draftCase = 'google.gmail.draft-compose-update-delete'

const trashCase = 'google.gmail.trash-untrash'

const sendCase = 'google.gmail.send-practice-address'

const labelListingCase = 'google.gmail.label-listing'

const draftSearchCase = 'google.gmail.draft-search'

const gmail = (
  method: string,
  path: string,
  write: boolean,
  caseIds: ReadonlyArray<string>,
  params: ReadonlyArray<string> = []
) =>
  evidence(
    googleEmulatorGmailOrigin,
    method,
    `${gmailApiPath}${path}`,
    write,
    caseIds,
    Object.fromEntries(params.map(name => [name, gmailIdSegment]))
  )

// Recorded constants and renderings.

/** The Gmail not-found envelope (`messages`, `labels`, and `drafts` reads and deletes). */
const notFound = (env: GoogleApiEnv): Response =>
  googleJson(
    404,
    env.drills.notFoundWithoutMessage
      ? { error: { code: 404, status: 'NOT_FOUND' } }
      : googleErrorBody(404, 'Requested entity was not found.', 'notFound', 'NOT_FOUND')
  )

/** A message id of the recorded absent form (16 lower-case hex digits). */
const absentMessageIdPattern = /^[0-9a-f]{16}$/

const draftIdPattern = /^r-\d{1,20}$/

/** The draft texts the draft fixture records (non-ASCII on purpose). */
const draftText = 'Synthetic conformance draft, safe to delete: grüße ✓'

const updatedDraftText = 'Updated synthetic conformance draft: ¡hola! ✓'

const draftSubjectRest = 'synthetic conformance draft, safe to delete'

const sendSubjectRest = 'synthetic conformance message, safe to delete'

/** The practice address the send fixture records (the sender and the only recipient). */
const recordedPracticeAddress = 'practice@example.test'

/** Why a draft or send subject with a run id of another length is not emulated. */
const sizedRunIdReason = (what: 'draft' | 'send'): string =>
  `a ${what} subject whose run id is not ${recordedRunIdLength} characters long (the fixtures' run-synthetic) is not emulated: the recorded sizeEstimate covers the subject`

/** The 7-bit MIME the send fixture records for `practiceAddress` and `subject`. */
const practiceMime = (practiceAddress: string, subject: string): string =>
  [
    `To: ${practiceAddress}`,
    `Subject: ${subject}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=us-ascii',
    '',
    'Synthetic conformance message sent to the seeded practice address only. Safe to delete.',
    ''
  ].join('\r\n')

/** The `multipart/related` upload body the send fixture records. */
const uploadBody = (boundary: string, mime: string): string =>
  [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    '{}',
    `--${boundary}`,
    'Content-Type: message/rfc822',
    '',
    mime,
    `--${boundary}--`
  ].join('\r\n')

type MessageFormat = 'minimal' | 'metadata' | 'full'

const head = (message: GoogleEmulatorGmailMessage): Schema.JsonObject => ({
  id: message.id,
  threadId: message.threadId,
  labelIds: [...message.labelIds],
  snippet: message.snippet,
  sizeEstimate: message.sizeEstimate,
  historyId: message.historyId,
  internalDate: message.internalDate
})

/** The recorded rendering of `message` in `format`, or `undefined` when none is recorded. */
const renderMessage = (
  message: GoogleEmulatorGmailMessage,
  format: MessageFormat
): Schema.JsonObject | undefined => {
  switch (format) {
    case 'minimal':
      return message.minimal ? head(message) : undefined
    case 'metadata':
      return message.metadataPayload === null
        ? undefined
        : { ...head(message), payload: message.metadataPayload }
    case 'full':
      return message.fullPayload === null
        ? undefined
        : { ...head(message), payload: message.fullPayload }
  }
}

/** The `{ id, threadId, labelIds }` answer of a label change, trash, or untrash. */
const labelsAnswer = (
  message: GoogleEmulatorGmailMessage,
  labelIds: ReadonlyArray<string>
): Response =>
  googleJson(200, { id: message.id, threadId: message.threadId, labelIds: [...labelIds] })

const findMessage = (state: GoogleEmulatorState, id: string) =>
  state.messages.find(message => message.id === id)

const isImpliedMessage = (state: GoogleEmulatorState, id: string): boolean =>
  state.impliedMessages.some(message => message.id === id)

const isDraftMessage = (message: GoogleEmulatorGmailMessage): boolean =>
  message.labelIds.includes('DRAFT')

const replaceMessage = (
  state: GoogleEmulatorState,
  next: GoogleEmulatorGmailMessage
): ReadonlyArray<GoogleEmulatorGmailMessage> =>
  state.messages.map(message => (message.id === next.id ? next : message))

// Listing by label.

type MessagesPageHead = {
  readonly messages: ReadonlyArray<Schema.Json>
  nextPageToken?: string
}

type ListInput = {
  readonly labelId: string
  readonly maxResults: number
  readonly pageToken: string | undefined
}

const listMessages: GoogleRoute = statefulRoute(
  gmail('GET', '/messages', false, [listCase, listThreadsCase]),
  'none',
  (request): ListInput | NotEmulated => {
    const query = exactQuery(request, ['labelIds', 'maxResults'], ['pageToken'])

    if (isNotEmulated(query)) return query

    const labelId = query['labelIds'] ?? ''

    if (!gmailIdSegment.test(labelId)) return notEmulated('labelIds must be one label id')

    const maxResults = pageSize(query['maxResults'], 'maxResults', 1, 500)

    if (isNotEmulated(maxResults)) return maxResults

    const pageToken = query['pageToken']

    return pageToken === ''
      ? notEmulated('an empty pageToken is not emulated')
      : { labelId, maxResults, pageToken }
  },
  (state, input, { env }) => {
    const known =
      state.impliedLabelIds.includes(input.labelId) ||
      state.labels.some(label => label.id === input.labelId)

    if (!known) return notEmulated('listing a label the state does not hold is not emulated')

    const matches: ReadonlyArray<GoogleEmulatorGmailMessage | GoogleEmulatorImpliedMessage> = [
      ...state.messages,
      ...state.impliedMessages
    ].filter(message => message.labelIds.includes(input.labelId))

    // Every recorded listing has results; an empty one is no fixture's answer.
    if (matches.length === 0) {
      return notEmulated('a listing without messages is not emulated (no fixture records one)')
    }

    if (matches.some(message => message.labelIds.some(id => id === 'TRASH' || id === 'SPAM'))) {
      return notEmulated('a listing that would leave out messages in Trash or Spam is not emulated')
    }

    return listPage(
      env,
      'gmail',
      `gmail\u0000${input.labelId}\u0000${input.maxResults}`,
      matches.map(message => ({ id: message.id, threadId: message.threadId })),
      input.maxResults,
      input.pageToken,
      env.drills.gmailPageRepeats,
      (page, nextPageToken) => {
        const head: MessagesPageHead = { messages: [...page] }

        // The last page carries no `nextPageToken`.
        if (nextPageToken !== undefined) head.nextPageToken = nextPageToken

        return googleJson(200, { ...head, resultSizeEstimate: matches.length })
      }
    )
  }
)

// Thread listing by label.

type ThreadsPageHead = {
  readonly threads: ReadonlyArray<Schema.Json>
  nextPageToken?: string
}

const listThreads: GoogleRoute = statefulRoute(
  gmail('GET', '/threads', false, [listThreadsCase]),
  'none',
  (request): ListInput | NotEmulated => {
    const query = exactQuery(request, ['labelIds', 'maxResults'], ['pageToken'])

    if (isNotEmulated(query)) return query

    const labelId = query['labelIds'] ?? ''

    if (!gmailIdSegment.test(labelId)) return notEmulated('labelIds must be one label id')

    const maxResults = pageSize(query['maxResults'], 'maxResults', 1, 500)

    if (isNotEmulated(maxResults)) return maxResults

    const pageToken = query['pageToken']

    return pageToken === ''
      ? notEmulated('an empty pageToken is not emulated')
      : { labelId, maxResults, pageToken }
  },
  (state, input, { env }) => {
    const known =
      state.impliedLabelIds.includes(input.labelId) ||
      state.labels.some(label => label.id === input.labelId)

    if (!known) return notEmulated('listing a label the state does not hold is not emulated')

    const messages: ReadonlyArray<GoogleEmulatorGmailMessage | GoogleEmulatorImpliedMessage> = [
      ...state.messages,
      ...state.impliedMessages
    ]

    const matches = messages.filter(message => message.labelIds.includes(input.labelId))

    if (matches.length === 0) {
      return notEmulated('a listing without threads is not emulated (no fixture records one)')
    }

    const threadIds = [...new Set(matches.map(message => message.threadId))]

    // Gmail leaves out threads in Trash or Spam; no fixture records that, so refuse it.
    const hidden = messages.some(
      message =>
        threadIds.includes(message.threadId) &&
        message.labelIds.some(id => id === 'TRASH' || id === 'SPAM')
    )

    if (hidden) {
      return notEmulated('a listing that would leave out threads in Trash or Spam is not emulated')
    }

    const threads = threadIds.map(id => state.impliedThreads.find(thread => thread.id === id))

    if (threads.some(thread => thread === undefined)) {
      return notEmulated('listing a thread no thread listing fixture names is not emulated')
    }

    return listPage(
      env,
      'gmail-threads',
      `gmail-threads\u0000${input.labelId}\u0000${input.maxResults}`,
      threads.flatMap(thread =>
        thread === undefined
          ? []
          : [{ id: thread.id, snippet: thread.snippet, historyId: thread.historyId }]
      ),
      input.maxResults,
      input.pageToken,
      env.drills.gmailThreadPageRepeats,
      (page, nextPageToken) => {
        const head: ThreadsPageHead = { threads: [...page] }

        // The last page carries no `nextPageToken`.
        if (nextPageToken !== undefined) head.nextPageToken = nextPageToken

        return googleJson(200, { ...head, resultSizeEstimate: threads.length })
      }
    )
  }
)

// Message reads.

/** Header names of one `metadataHeaders` selection, in request order (`undefined`: none sent). */
type HeaderSelection = ReadonlyArray<string> | undefined

type MessageRead = {
  readonly id: string
  readonly format: MessageFormat
  readonly metadataHeaders: HeaderSelection
}

const formats: ReadonlyArray<string> = ['minimal', 'metadata', 'full']

const isFormat = (value: string | undefined): value is MessageFormat =>
  value !== undefined && formats.includes(value)

/** The connector's bound on one selection (`gmailMetadataHeadersMaxItems`), copied as data. */
const metadataHeadersMaxItems = 50

/** One RFC 5322 header field name, as the connector sends it. */
const headerNamePattern = /^[!-9;-~]{1,128}$/

/**
 * The `format` and the `metadataHeaders` selection of a read: the selection only with
 * `format=metadata`, 1 to 50 distinct header names; not emulated otherwise.
 */
const readFormat = (
  request: EmulatedRequest
): { readonly format: MessageFormat; readonly metadataHeaders: HeaderSelection } | NotEmulated => {
  const query = exactQuery(request, ['format'], ['metadataHeaders'], {
    repeatable: ['metadataHeaders']
  })

  if (isNotEmulated(query)) return query

  const format = query['format']

  if (!isFormat(format)) return notEmulated('format must be minimal, metadata, or full')

  const names = request.query.getAll('metadataHeaders')

  if (names.length === 0) return { format, metadataHeaders: undefined }

  if (format !== 'metadata') {
    return notEmulated('metadataHeaders with a format other than metadata is not emulated')
  }

  const valid =
    names.length <= metadataHeadersMaxItems &&
    new Set(names).size === names.length &&
    names.every(name => headerNamePattern.test(name))

  return valid
    ? { format, metadataHeaders: names }
    : notEmulated('metadataHeaders must be 1 to 50 distinct header names')
}

const isHeader = (value: Schema.Json): value is Schema.JsonObject & { readonly name: string } =>
  isJsonObject(value) && Predicate.isString(value.name)

/**
 * `rendered` (a metadata rendering) keeping only the recorded top-level headers the selection
 * names, in recorded order; not emulated when a selected name is not exactly the name of one of its
 * recorded headers (no fixture records a selection of an absent header or in another case).
 * `ignore` (a drill) answers the rendering unchanged.
 */
const selectHeaders = (
  rendered: Schema.JsonObject,
  selection: HeaderSelection,
  ignore: boolean
): Schema.JsonObject | NotEmulated => {
  if (selection === undefined) return rendered

  const payload = rendered.payload
  const headers = isJsonObject(payload) && Array.isArray(payload.headers) ? payload.headers : []
  const recorded = headers.filter(isHeader)

  if (
    !isJsonObject(payload) ||
    recorded.length !== headers.length ||
    !selection.every(name => recorded.some(header => header.name === name))
  ) {
    return notEmulated(
      'a metadataHeaders selection naming a header the recorded rendering lacks is not emulated'
    )
  }

  if (ignore) return rendered

  return {
    ...rendered,
    payload: { ...payload, headers: recorded.filter(header => selection.includes(header.name)) }
  }
}

const getMessage: GoogleRoute = statefulRoute(
  gmail(
    'GET',
    '/messages/{messageId}',
    false,
    [attachmentCase, notFoundCase, metadataHeadersCase, labelCase, draftCase, trashCase, sendCase],
    ['messageId']
  ),
  'none',
  (request): MessageRead | NotEmulated => {
    const read = readFormat(request)

    return isNotEmulated(read) ? read : { id: param(request, 'messageId'), ...read }
  },
  (state, input, { env }) => {
    const message = findMessage(state, input.id)

    if (message !== undefined) {
      const rendered = renderMessage(message, input.format)

      if (rendered === undefined) {
        return notEmulated(`no fixture records this message with format=${input.format}`)
      }

      const selected = selectHeaders(
        rendered,
        input.metadataHeaders,
        env.drills.metadataHeadersIgnored
      )

      return isNotEmulated(selected) ? selected : answer(() => googleJson(200, selected))
    }

    if (isImpliedMessage(state, input.id)) {
      return notEmulated('reading a message a fixture only names in a listing is not emulated')
    }

    // The recorded not-found answer: a minimal read of an id the mailbox does not hold.
    return input.format === 'minimal' &&
      input.metadataHeaders === undefined &&
      absentMessageIdPattern.test(input.id)
      ? answer(() => notFound(env))
      : notEmulated('only a format=minimal read of an absent 16-hex-digit id is recorded')
  }
)

type AttachmentRead = { readonly messageId: string; readonly attachmentId: string }

const getAttachment: GoogleRoute = statefulRoute(
  gmail(
    'GET',
    '/messages/{messageId}/attachments/{attachmentId}',
    false,
    [attachmentCase],
    ['messageId', 'attachmentId']
  ),
  'none',
  (request): AttachmentRead | NotEmulated =>
    withoutQuery(request) ?? {
      messageId: param(request, 'messageId'),
      attachmentId: param(request, 'attachmentId')
    },
  (state, input, { env }) => {
    const attachment = state.attachments.find(
      item => item.messageId === input.messageId && item.attachmentId === input.attachmentId
    )

    if (attachment === undefined || findMessage(state, input.messageId) === undefined) {
      return notEmulated('an attachment the state does not hold is not emulated')
    }

    const data = env.drills.attachmentStandardBase64
      ? attachment.data.replaceAll('-', '+').replaceAll('_', '/')
      : attachment.data

    return answer(() => googleJson(200, { size: attachment.size, data }))
  }
)

// Labels.

/** The fields of a listed label, in the listing fixture's key order. */
type ListedLabelWire = {
  readonly id: string
  readonly name: string
  messageListVisibility?: string
  labelListVisibility?: string
  type?: string
}

/**
 * The label listing (`google.gmail.label-listing`, the leftover lookup's request): the seeded
 * labels as the listing fixture records them (`listedLabels`), then the labels created here in the
 * label fixture's shape. Not emulated: a state whose seeded labels the listing cannot render (an
 * implied label, or a system label a message carries, without a listed entry, or a listed user
 * label the state does not imply), and an empty listing (Gmail always lists its system labels).
 */
const listLabels: GoogleRoute = statefulRoute(
  gmail('GET', '/labels', false, [labelListingCase]),
  'none',
  request => withoutQuery(request) ?? 'labels',
  (state, _input, { env }) => {
    if (state.listedLabels.length === 0) {
      return notEmulated('a label listing without listed labels is not emulated')
    }

    const listed = new Set(state.listedLabels.map(label => label.id))

    const listedUsers = state.listedLabels
      .filter(label => label.type === 'user')
      .map(label => label.id)

    const carried = [...state.messages, ...state.impliedMessages].flatMap(
      message => message.labelIds
    )

    if (
      state.impliedLabelIds.some(id => !listed.has(id)) ||
      listedUsers.some(id => !state.impliedLabelIds.includes(id)) ||
      carried.some(id => !listed.has(id) && !state.labels.some(label => label.id === id))
    ) {
      return notEmulated('a label listing of labels no listing fixture records is not emulated')
    }

    return answer(() => {
      const seeded = state.listedLabels
        .filter(label => !(env.drills.labelListingOmitsUserLabels && label.type === 'user'))
        .map(label => {
          const wire: ListedLabelWire = { id: label.id, name: label.name }

          if (label.messageListVisibility !== undefined) {
            wire.messageListVisibility = label.messageListVisibility
          }

          if (label.labelListVisibility !== undefined) {
            wire.labelListVisibility = label.labelListVisibility
          }

          wire.type = label.type

          return wire
        })

      const created = env.drills.labelListingOmitsUserLabels
        ? []
        : state.labels.map(label => ({ ...label }))

      return googleJson(200, { labels: [...seeded, ...created] })
    })
  }
)

const createLabel: GoogleRoute = statefulRoute(
  gmail('POST', '/labels', true, [labelCase]),
  'json',
  (request): string | NotEmulated => {
    const body = withoutQuery(request) ?? exactBodyKeys(request.json, 'the label body', ['name'])

    if (isNotEmulated(body)) return body

    return Predicate.isString(body.name) && isRunText(body.name, 'label')
      ? body.name
      : notEmulated('a label name other than "yolk-conformance <runId> label" is not emulated')
  },
  (state, name) => {
    if (state.labels.some(label => label.name === name)) {
      return notEmulated('creating a label whose name exists is not emulated')
    }

    // Refused before any fault: no minted label id is left.
    if (state.counters.nextLabelNumber > lastLabelNumber) {
      return notEmulated('creating a label when no Label_<n> id is left is not emulated')
    }

    return () => {
      const number = state.counters.nextLabelNumber

      const label = {
        id: `Label_${number}`,
        name,
        messageListVisibility: 'show',
        labelListVisibility: 'labelShow',
        type: 'user'
      }

      state.counters = { ...state.counters, nextLabelNumber: number + 1 }
      state.labels = [...state.labels, label]

      return googleJson(200, { ...label })
    }
  }
)

const getLabel: GoogleRoute = statefulRoute(
  gmail('GET', '/labels/{labelId}', false, [labelCase], ['labelId']),
  'none',
  request => withoutQuery(request) ?? param(request, 'labelId'),
  (state, id, { env }) => {
    if (state.labels.some(label => label.id === id) || state.impliedLabelIds.includes(id)) {
      return notEmulated('no fixture records a label read of an existing label')
    }

    return mintedLabelIdPattern.test(id)
      ? answer(() => notFound(env))
      : notEmulated('only a read of an absent Label_<n> id is recorded')
  }
)

const deleteLabel: GoogleRoute = statefulRoute(
  gmail('DELETE', '/labels/{labelId}', true, [labelCase], ['labelId']),
  'none',
  request => withoutQuery(request) ?? param(request, 'labelId'),
  (state, id, { env }) => {
    if (!state.labels.some(label => label.id === id)) {
      return notEmulated('only deleting a label created here is recorded')
    }

    return () => {
      const without = <M extends { readonly labelIds: ReadonlyArray<string> }>(message: M): M =>
        message.labelIds.includes(id)
          ? { ...message, labelIds: message.labelIds.filter(label => label !== id) }
          : message

      state.labels = state.labels.filter(label => label.id !== id)

      // Deleting a label removes it from every message (the label fixture's last read).
      if (!env.drills.labelDeleteKeepsOnMessages) {
        state.messages = state.messages.map(without)
        state.impliedMessages = state.impliedMessages.map(without)
      }

      return googleNoContent()
    }
  }
)

// Label changes, trash, and untrash.

type ModifyInput = { readonly messageId: string; readonly labelId: string }

const modifyMessage: GoogleRoute = statefulRoute(
  gmail('POST', '/messages/{messageId}/modify', true, [labelCase], ['messageId']),
  'json',
  (request): ModifyInput | NotEmulated => {
    const body =
      withoutQuery(request) ?? exactBodyKeys(request.json, 'the modify body', ['addLabelIds'])

    if (isNotEmulated(body)) return body

    const added = body.addLabelIds

    if (!Array.isArray(added) || added.length !== 1 || !Predicate.isString(added[0])) {
      return notEmulated('a modify adding other than one label is not emulated')
    }

    return { messageId: param(request, 'messageId'), labelId: added[0] }
  },
  (state, input) => {
    const message = findMessage(state, input.messageId)

    if (message === undefined || isDraftMessage(message)) {
      return notEmulated('changing the labels of a message the state does not hold is not emulated')
    }

    if (!state.labels.some(label => label.id === input.labelId)) {
      return notEmulated('adding a label other than one created here is not emulated')
    }

    if (message.labelIds.includes(input.labelId)) {
      return notEmulated('adding a label the message carries already is not emulated')
    }

    return () => {
      const next = { ...message, labelIds: [...message.labelIds, input.labelId] }

      state.messages = replaceMessage(state, next)

      return labelsAnswer(next, next.labelIds)
    }
  }
)

const trashRoute = (action: 'trash' | 'untrash'): GoogleRoute =>
  statefulRoute(
    gmail('POST', `/messages/{messageId}/${action}`, true, [trashCase], ['messageId']),
    'none',
    request => withoutQuery(request) ?? param(request, 'messageId'),
    (state, id, { env }) => {
      const message = findMessage(state, id)

      if (message === undefined || isDraftMessage(message)) {
        return notEmulated(`${action} of a message the state does not hold is not emulated`)
      }

      const inTrash = message.labelIds.includes('TRASH')

      if (action === 'trash' ? inTrash : !inTrash) {
        return notEmulated(
          action === 'trash'
            ? 'trashing a message already in Trash is not emulated'
            : 'untrashing a message not in Trash is not emulated'
        )
      }

      return () => {
        const labelIds =
          action === 'trash'
            ? [...message.labelIds, 'TRASH']
            : message.labelIds.filter(label => label !== 'TRASH')

        const next = { ...message, labelIds }

        state.messages = replaceMessage(state, next)

        return labelsAnswer(
          next,
          action === 'trash' && env.drills.trashAnswerOmitsTrash
            ? labelIds.filter(label => label !== 'TRASH')
            : labelIds
        )
      }
    }
  )

// Drafts.

const base64UrlPattern = /^[A-Za-z0-9_-]*$/

/** The UTF-8 text of canonical unpadded base64url, or `undefined`. */
const decodeBase64UrlText = (raw: string): string | undefined => {
  if (!base64UrlPattern.test(raw) || raw.length % 4 === 1) return undefined

  try {
    const binary = atob(raw.replaceAll('-', '+').replaceAll('_', '/'))
    const bytes = Uint8Array.from(binary, char => char.charCodeAt(0))
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)

    // Canonical only: the encoding the connector writes, byte for byte.
    return base64UrlOfText(text) === raw ? text : undefined
  } catch {
    return undefined
  }
}

const draftBoundary = '=_yolk-draft-alternative'

const draftContentType = `multipart/alternative; boundary="${draftBoundary}"`

/** The quoted-printable part of the recorded draft MIME. */
const recordedDraftPart = (type: 'plain' | 'html', encoded: string): string =>
  `Content-Type: text/${type}; charset=UTF-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n${encoded}`

/** The draft MIME the draft fixture records after the `Subject` line, for each draft kind. */
const recordedDraftMime = (plain: string, html: string): string =>
  [
    'MIME-Version: 1.0',
    `Content-Type: ${draftContentType}`,
    '',
    `--${draftBoundary}`,
    recordedDraftPart('plain', plain),
    `--${draftBoundary}`,
    recordedDraftPart('html', html),
    `--${draftBoundary}--`
  ].join('\r\n')

const recordedDrafts: Record<
  'compose' | 'update',
  { readonly text: string; readonly mime: string }
> = {
  compose: {
    text: draftText,
    mime: recordedDraftMime(
      'Synthetic conformance draft, safe to delete: gr=C3=BC=C3=9Fe =E2=9C=93',
      '<div dir=3D"ltr">Synthetic conformance draft, safe to delete: gr=C3=BC=\r\n=C3=9Fe =E2=9C=93</div>'
    )
  },
  update: {
    text: updatedDraftText,
    mime: recordedDraftMime(
      'Updated synthetic conformance draft: =C2=A1hola! =E2=9C=93',
      '<div dir=3D"ltr">Updated synthetic conformance draft: =C2=A1hola! =E2=9C=93=\r\n</div>'
    )
  }
}

const draftMimePattern = /^Subject: ([^\r\n]*)\r\n([\s\S]*)$/

type DraftContent = { readonly subject: string; readonly body: string }

/** The reasons a draft `message.raw` is refused with (constants; never derived from a request). */
const draftKeysReason = 'message has a key this route does not take'

const canonicalRawReason = 'message.raw must be canonical base64url UTF-8 MIME'

const otherDraftReason = (kind: 'compose' | 'update'): string =>
  `a draft ${kind} other than the recorded run draft is not emulated`

/**
 * Every reason `readDraftRaw` refuses a draft of `kind` with: the route's declared
 * `viewRefusalReasons`, so the wrapper ledgers exactly these (and nothing derived from a request).
 */
const draftRefusalReasons = (kind: 'compose' | 'update'): ReadonlyArray<string> => [
  draftKeysReason,
  canonicalRawReason,
  otherDraftReason(kind),
  sizedRunIdReason('draft')
]

type DraftRaw = {
  /** The decoded MIME when `message.raw` is canonical base64url UTF-8 (decoded once). */
  readonly decoded: string | undefined
  readonly content: DraftContent | NotEmulated
}

/** The recorded draft MIME (no recipient) of a compose or an update, decoded once. */
const readDraftRaw = (message: Schema.Json | undefined, kind: 'compose' | 'update'): DraftRaw => {
  // Decode `raw` before the key check, so a cleanly decoded raw is always available to the
  // credential guard (a bearer inside it is a repeat, whatever else is wrong with `message`).
  const raw =
    Predicate.hasProperty(message, 'raw') && !Array.isArray(message) ? message.raw : undefined

  const decoded = Predicate.isString(raw) ? decodeBase64UrlText(raw) : undefined

  const fields = exactBodyKeys(message, 'message', ['raw'])

  if (isNotEmulated(fields)) return { decoded, content: fields }

  if (decoded === undefined) return { decoded, content: notEmulated(canonicalRawReason) }

  const parts = draftMimePattern.exec(decoded)
  const subject = parts?.[1] ?? ''
  const rest = parts?.[2] ?? ''

  const runId =
    kind === 'compose'
      ? runIdOf(subject, 'draft', draftSubjectRest)
      : runIdOf(subject, 'draft updated', draftSubjectRest)

  const recorded = recordedDrafts[kind]

  if (parts === null || runId === undefined || rest !== recorded.mime) {
    return { decoded, content: notEmulated(otherDraftReason(kind)) }
  }

  return {
    decoded,
    content:
      runId.length === recordedRunIdLength
        ? { subject, body: recorded.text }
        : notEmulated(sizedRunIdReason('draft'))
  }
}

/**
 * The decoded view of a draft body for the credential guard (Gmail's own wire format wraps the
 * draft MIME in base64url `message.raw`). Fail closed: when the body is a JSON object whose
 * `message` object carries `raw`, the view returns the decoded MIME only when it is exactly the
 * recorded draft MIME of this route (`kind`), the run id aside. Any other raw makes it throw a
 * `DecodedViewRefusal` with the route's own constant reason (one of `draftRefusalReasons`) and
 * whatever it decoded cleanly: the wrapper ledgers a repeat when that text holds the bearer, and
 * the declared reason otherwise, before anything is recorded, so a refused raw (line-wrapped, the
 * standard alphabet, a stray character, RFC 2047 words, quoted-printable, UTF-16, a 12-character
 * run id, ...) never reaches the ledger. A body without `message.raw` yields no view (the route's
 * own shape check refuses it).
 */
const draftRawViews =
  (kind: 'compose' | 'update') =>
  (body: string): ReadonlyArray<string> => {
    const parsed = parseJsonText(body)
    const message = isJsonObject(parsed) ? parsed.message : undefined

    if (!isJsonObject(message) || !('raw' in message)) return []

    const { decoded, content } = readDraftRaw(message, kind)

    if (isNotEmulated(content)) {
      throw new DecodedViewRefusal({
        reason: content.reason,
        decoded: decoded === undefined ? [] : [decoded]
      })
    }

    return decoded === undefined ? [] : [decoded]
  }

/** A draft's `multipart/alternative` payload as the draft fixture's metadata read records it. */
const draftPayload = (subject: string): Schema.JsonObject => ({
  partId: '',
  mimeType: 'multipart/alternative',
  filename: '',
  headers: [
    { name: 'Subject', value: subject },
    { name: 'Content-Type', value: draftContentType }
  ],
  body: { size: 0 }
})

/** A `format=full` text part, its `body.data` transfer-decoded as the draft fixture records it. */
const draftTextPart = (
  partId: string,
  type: 'plain' | 'html',
  content: string
): Schema.JsonObject => ({
  partId,
  mimeType: `text/${type}`,
  filename: '',
  headers: [
    { name: 'Content-Type', value: `text/${type}; charset=UTF-8` },
    { name: 'Content-Transfer-Encoding', value: 'quoted-printable' }
  ],
  body: {
    size: new TextEncoder().encode(content).byteLength,
    data: base64UrlOfText(content)
  }
})

/** A draft message as the draft fixture records it (the metadata rendering only on compose). */
const draftMessage = (
  id: string,
  threadId: string,
  content: DraftContent,
  withMetadata: boolean
): GoogleEmulatorGmailMessage => ({
  id,
  threadId,
  labelIds: ['DRAFT'],
  snippet: content.body,
  sizeEstimate: 512,
  historyId: '900020',
  internalDate: recordedInternalDate,
  minimal: false,
  metadataPayload: withMetadata ? draftPayload(content.subject) : null,
  fullPayload: {
    ...draftPayload(content.subject),
    parts: [
      draftTextPart('0', 'plain', content.body),
      draftTextPart('1', 'html', `<div dir="ltr">${content.body}</div>`)
    ]
  }
})

const draftAnswer = (draftId: string, message: GoogleEmulatorGmailMessage): Response =>
  googleJson(200, {
    id: draftId,
    message: { id: message.id, threadId: message.threadId, labelIds: [...message.labelIds] }
  })

const composeDraft: GoogleRoute = statefulRoute(
  {
    ...gmail('POST', '/drafts', true, [draftCase]),
    decodedViews: draftRawViews('compose'),
    viewRefusalReasons: draftRefusalReasons('compose')
  },
  'json',
  (request): DraftContent | NotEmulated => {
    const body = withoutQuery(request) ?? exactBodyKeys(request.json, 'the draft body', ['message'])

    return isNotEmulated(body) ? body : readDraftRaw(body.message, 'compose').content
  },
  (state, content) => () => {
    const draftNumber = state.counters.nextDraftNumber
    const messageNumber = state.counters.nextDraftMessageNumber
    const id = mintedMessageId('d', messageNumber)
    const message = draftMessage(id, id, content, true)
    const draftId = mintedDraftId(draftNumber)

    state.counters = {
      ...state.counters,
      nextDraftNumber: draftNumber + 1,
      nextDraftMessageNumber: messageNumber + 1
    }
    state.messages = [...state.messages, message]
    state.drafts = [...state.drafts, { id: draftId, messageId: id }]

    return draftAnswer(draftId, message)
  }
)

type UpdateInput = { readonly draftId: string; readonly content: DraftContent }

const updateDraft: GoogleRoute = statefulRoute(
  {
    ...gmail('PUT', '/drafts/{draftId}', true, [draftCase], ['draftId']),
    decodedViews: draftRawViews('update'),
    viewRefusalReasons: draftRefusalReasons('update')
  },
  'json',
  (request): UpdateInput | NotEmulated => {
    const draftId = param(request, 'draftId')

    const body =
      withoutQuery(request) ?? exactBodyKeys(request.json, 'the draft body', ['id', 'message'])

    if (isNotEmulated(body)) return body

    if (body.id !== draftId) return notEmulated('a body id other than the path draft id')

    const content = readDraftRaw(body.message, 'update').content

    return isNotEmulated(content) ? content : { draftId, content }
  },
  (state, input, { env }) => {
    const draft = state.drafts.find(candidate => candidate.id === input.draftId)
    const previous = draft === undefined ? undefined : findMessage(state, draft.messageId)

    if (draft === undefined || previous === undefined) {
      return notEmulated('updating a draft the state does not hold is not emulated')
    }

    return () => {
      const number = state.counters.nextDraftMessageNumber
      const id = mintedMessageId('d', number)

      const message: GoogleEmulatorGmailMessage = env.drills.draftUpdateKeepsContent
        ? { ...previous, id, metadataPayload: null }
        : draftMessage(id, previous.threadId, input.content, false)

      state.counters = { ...state.counters, nextDraftMessageNumber: number + 1 }
      state.messages = [
        ...state.messages.filter(candidate => candidate.id !== previous.id),
        message
      ]
      state.drafts = state.drafts.map(candidate =>
        candidate.id === draft.id ? { ...candidate, messageId: id } : candidate
      )

      return draftAnswer(draft.id, message)
    }
  }
)

/** The leftover lookup's draft search, the only `q` a fixture records. */
const recordedDraftQuery = 'subject:yolk-conformance'

/**
 * The draft search (`google.gmail.draft-search`, the leftover lookup's request): the recorded `q`
 * and a `maxResults` from 1 to 500, answered with the fixture's empty search while the state holds
 * no draft (no draft created here, and no held message labelled `DRAFT`). A search while a draft
 * exists is not emulated: no fixture records a matching draft, and Gmail's search syntax is not
 * emulated.
 */
const searchDrafts: GoogleRoute = statefulRoute(
  gmail('GET', '/drafts', false, [draftSearchCase]),
  'none',
  (request): number | NotEmulated => {
    const query = exactQuery(request, ['q', 'maxResults'])

    if (isNotEmulated(query)) return query

    const recorded = recordedValue(query, 'q', recordedDraftQuery)

    return recorded ?? pageSize(query['maxResults'], 'maxResults', 1, 500)
  },
  (state, _maxResults, { env }) =>
    // A held message labelled DRAFT (a seeded one included) is a draft Gmail would list.
    state.drafts.length > 0 ||
    [...state.messages, ...state.impliedMessages].some(message =>
      message.labelIds.includes('DRAFT')
    )
      ? notEmulated('a draft search while the state holds a draft is not emulated')
      : answer(() =>
          googleJson(
            200,
            env.drills.draftSearchDraftsNull
              ? { drafts: null, resultSizeEstimate: 0 }
              : { resultSizeEstimate: 0 }
          )
        )
)

const deleteDraft: GoogleRoute = statefulRoute(
  gmail('DELETE', '/drafts/{draftId}', true, [draftCase], ['draftId']),
  'none',
  request => withoutQuery(request) ?? param(request, 'draftId'),
  (state, id, { env }) => {
    const draft = state.drafts.find(candidate => candidate.id === id)

    if (draft === undefined) {
      // The recorded repeated delete: an absent draft answers the not-found envelope.
      return draftIdPattern.test(id)
        ? answer(() => notFound(env))
        : notEmulated('only deleting an absent r-<digits> draft id is recorded')
    }

    return () => {
      state.drafts = state.drafts.filter(candidate => candidate.id !== id)
      state.messages = state.messages.filter(message => message.id !== draft.messageId)

      return googleNoContent()
    }
  }
)

type ThreadRead = {
  readonly threadId: string
  readonly format: MessageFormat
  readonly metadataHeaders: HeaderSelection
}

const getThread: GoogleRoute = statefulRoute(
  gmail('GET', '/threads/{threadId}', false, [draftCase, metadataHeadersCase], ['threadId']),
  'none',
  (request): ThreadRead | NotEmulated => {
    const read = readFormat(request)

    if (isNotEmulated(read)) return read

    // Recorded: a full read of a draft thread, and a metadata read with a metadataHeaders
    // selection.
    if (
      read.format === 'minimal' ||
      (read.format === 'metadata') !== (read.metadataHeaders !== undefined)
    ) {
      return notEmulated(
        'a thread read other than format=full, or format=metadata with metadataHeaders, is not emulated'
      )
    }

    return { threadId: param(request, 'threadId'), ...read }
  },
  (state, input, { env }) => {
    const messages = state.messages.filter(message => message.threadId === input.threadId)

    if (state.impliedMessages.some(message => message.threadId === input.threadId)) {
      return notEmulated('a thread holding a message a fixture only names is not emulated')
    }

    const createdDrafts = messages.every(
      message => isDraftMessage(message) && mintedMessageIdPattern.test(message.id)
    )

    // Full: only draft threads created here are recorded (a seeded message's thread is not).
    // Metadata: only threads of stored messages that are not drafts are recorded.
    const recorded =
      messages.length > 0 &&
      (input.format === 'full' ? createdDrafts : !messages.some(isDraftMessage))

    if (!recorded) {
      return notEmulated(
        input.format === 'full'
          ? 'a thread other than a draft thread created here is not emulated'
          : 'a metadata read of a thread holding a draft is not emulated'
      )
    }

    const rendered: Array<Schema.JsonObject> = []

    for (const message of messages) {
      const rendering = renderMessage(message, input.format)

      if (rendering === undefined) {
        return notEmulated(
          `a thread with a message without a ${input.format} rendering is not emulated`
        )
      }

      const selected = selectHeaders(
        rendering,
        input.metadataHeaders,
        env.drills.metadataHeadersIgnored
      )

      if (isNotEmulated(selected)) return selected

      rendered.push(selected)
    }

    return answer(() =>
      googleJson(200, {
        id: input.threadId,
        historyId: messages.at(-1)?.historyId ?? '',
        messages: rendered
      })
    )
  }
)

// The practice send (upload endpoint).

const boundaryPattern = /^[A-Za-z0-9_]{1,70}$/

type SendInput = { readonly boundary: string; readonly subject: string; readonly text: string }

/**
 * The boundary of `multipart/related; boundary=<b>`, or `undefined`. The parameter list is parsed
 * whole: each parameter is split on its first `=`, and the content type must carry exactly one
 * parameter, `boundary`, whose whole value is 1 to 70 of `[A-Za-z0-9_]` (unquoted). Any other,
 * repeated, empty, or malformed parameter is refused (the send records no other parameter).
 */
const multipartBoundary = (contentType: string | undefined): string | undefined => {
  if (mediaType(contentType) !== 'multipart/related') return undefined

  const params = (contentType ?? '')
    .split(';')
    .slice(1)
    .map(param => {
      const separator = param.indexOf('=')

      return separator === -1
        ? undefined
        : {
            name: param.slice(0, separator).trim().toLowerCase(),
            value: param.slice(separator + 1)
          }
    })

  const [only] = params

  return params.length === 1 &&
    only !== undefined &&
    only.name === 'boundary' &&
    boundaryPattern.test(only.value)
    ? only.value
    : undefined
}

const sendMessage: GoogleRoute = statefulRoute(
  evidence(googleEmulatorGmailOrigin, 'POST', '/upload/gmail/v1/users/me/messages/send', true, [
    sendCase
  ]),
  'bytes',
  (request): SendInput | NotEmulated => {
    const query = exactQuery(request, ['uploadType'])

    if (isNotEmulated(query)) return query

    const problem = recordedValue(query, 'uploadType', 'multipart')

    if (problem !== undefined) return problem

    const boundary = multipartBoundary(request.header('content-type'))

    if (boundary === undefined) {
      return notEmulated(
        'a content-type other than multipart/related; boundary=<b> is not emulated'
      )
    }

    let text: string

    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(request.bytes)
    } catch {
      return notEmulated('an upload body that is not 7-bit text is not emulated')
    }

    const subject = /\r\nSubject: ([^\r\n]*)\r\n/.exec(text)?.[1] ?? ''

    const runId = runIdOf(subject, 'send', sendSubjectRest)

    if (runId === undefined) {
      return notEmulated(
        'a send other than the recorded run-scoped practice message is not emulated'
      )
    }

    return runId.length === recordedRunIdLength
      ? { boundary, subject, text }
      : notEmulated(sizedRunIdReason('send'))
  },
  (state, input, { env }) => {
    // The recorded sizeEstimate covers the To and From headers: only the recorded address.
    if (state.practiceAddress !== recordedPracticeAddress) {
      return notEmulated(
        `a send while the seeded practiceAddress is not the recorded ${recordedPracticeAddress} is not emulated (the recorded sizeEstimate covers the address)`
      )
    }

    // Only the recorded message, whose ONLY recipient is the seeded practice address.
    if (
      input.text !== uploadBody(input.boundary, practiceMime(state.practiceAddress, input.subject))
    ) {
      return notEmulated(
        'a send other than the recorded 7-bit message to the seeded practice address only is not emulated'
      )
    }

    return () => {
      // Read the clock before any write: a failing clock, or one answering an instant outside the
      // Date range (non-finite or not), writes nothing.
      const instant = new Date(env.now())

      if (!Number.isFinite(instant.getTime())) {
        throw new Error('the clock answered an instant outside the Date range')
      }

      const date = instant.toUTCString().replace(/GMT$/, '+0000')
      const number = state.counters.nextSentNumber
      const id = mintedMessageId('e', number)
      const address = state.practiceAddress

      const headers = [
        { name: 'MIME-Version', value: '1.0' },
        { name: 'Date', value: date },
        { name: 'Message-ID', value: `<synthetic-send-${pad(number, 4)}@example.test>` },
        { name: 'Subject', value: input.subject },
        { name: 'From', value: address },
        { name: 'To', value: address },
        { name: 'Content-Type', value: 'text/plain; charset=us-ascii' }
      ].filter(header => !(env.drills.sentMessageWithoutTo && header.name === 'To'))

      // Recorded in the state only: nothing is delivered anywhere.
      const sent: GoogleEmulatorGmailMessage = {
        id,
        threadId: id,
        labelIds: ['SENT', 'INBOX', 'UNREAD'],
        snippet: 'Synthetic conformance message sent to the seeded practice address only.',
        sizeEstimate: 640,
        historyId: '900030',
        internalDate: recordedInternalDate,
        minimal: false,
        metadataPayload: {
          partId: '',
          mimeType: 'text/plain',
          filename: '',
          headers,
          body: { size: 88 }
        },
        fullPayload: null
      }

      state.counters = { ...state.counters, nextSentNumber: number + 1 }
      state.messages = [...state.messages, sent]

      return googleJson(200, { id, threadId: id, labelIds: ['SENT'] })
    }
  }
)

/** The Gmail routes, in manifest order. */
export const gmailRoutes: ReadonlyArray<GoogleRoute> = [
  listMessages,
  listThreads,
  getMessage,
  getAttachment,
  modifyMessage,
  trashRoute('trash'),
  trashRoute('untrash'),
  listLabels,
  createLabel,
  getLabel,
  deleteLabel,
  searchDrafts,
  composeDraft,
  updateDraft,
  deleteDraft,
  getThread,
  sendMessage
]
