import { describe, expect, it } from '@effect/vitest'
import { Effect, Layer, Option, Predicate, Schema } from 'effect'
import { ToolCall } from '@yolk-sdk/agent/protocol'
import { resolveTools } from '@yolk-sdk/agent/tools'
import { makeConnectorToolModule } from '@yolk-sdk/connectors/agent'
import {
  BearerTokenCredential,
  ConnectorBinaryHttpClient,
  ConnectorBinaryWriteHttpClient,
  ConnectorHttpClient,
  ConnectorHttpResponse,
  CredentialResolver,
  UsernamePasswordCredential,
  makeCredentialBinding,
  makeIntegration,
  type ConnectorHttpRequest,
  type ConnectorBinaryWriteHttpRequest
} from '@yolk-sdk/connectors'
import {
  FastmailConnector,
  FastmailDavClient,
  downloadFastmailBlob,
  fastmailDavRequest,
  fastmailGetAttachmentAction,
  fastmailJmapRequest,
  fastmailScopes,
  fastmailSessionUrl,
  uploadFastmailFile,
  uploadFastmailBlob,
  type FastmailDavRequest
} from '@yolk-sdk/connectors/fastmail'

const integration = makeIntegration({
  connectorId: 'fastmail',
  credentialBindings: ['token', 'calendar', 'contacts', 'files'].map(slot =>
    makeCredentialBinding({ slotId: `fastmail.${slot}`, credentialRef: slot })
  )
})

const username = 'user@example.test'

const capabilities = Object.fromEntries(Object.values(fastmailScopes).map(key => [key, {}]))

const session = {
  username,
  state: '1',
  capabilities,
  accounts: {
    user: { name: username, isPersonal: true, isReadOnly: false, accountCapabilities: capabilities }
  },
  primaryAccounts: Object.fromEntries(Object.keys(capabilities).map(key => [key, 'user'])),
  apiUrl: 'https://api.fastmail.com/jmap/api/',
  downloadUrl: 'https://api.fastmail.com/jmap/download/{accountId}/{blobId}/{name}?type={type}',
  uploadUrl: 'https://api.fastmail.com/jmap/upload/{accountId}/',
  eventSourceUrl: 'https://api.fastmail.com/jmap/event/'
}

const sites = [
  session,
  {
    ...session,
    apiUrl: 'https://jmap.fastmail.com/jmap/api',
    downloadUrl:
      'https://www.fastmailusercontent.com/jmap/download/{accountId}/{blobId}/{name}?type={type}',
    uploadUrl: 'https://jmap.fastmail.com/jmap/upload/{accountId}/'
  },
  ...['ams', 'phl', 'stl'].map(site => ({
    ...session,
    apiUrl: `https://${site}.api.fastmail.com/jmap/api/`,
    downloadUrl: `https://${site}-www.fastmailusercontent.com/jmap/download/{accountId}/{blobId}/{name}?type={type}`,
    uploadUrl: `https://${site}.api.fastmail.com/jmap/upload/{accountId}/`
  }))
]

const response = (status: number, body: string) =>
  ConnectorHttpResponse.make({ status, body, headers: {} })

const json = (body: Schema.Json) => {
  if (!Schema.is(Schema.Json)(body)) throw new Error('Invalid fixture')

  return response(200, JSON.stringify(body))
}

const methods = (...methodResponses: Schema.Json[]) => json({ sessionState: '1', methodResponses })

const host = (...answers: ConnectorHttpResponse[]) => {
  const requests: (ConnectorHttpRequest | FastmailDavRequest)[] = []
  const slots: string[] = []

  const request = (req: ConnectorHttpRequest | FastmailDavRequest) => {
    requests.push(req)
    const answer = answers.shift()

    return answer ? Effect.succeed(answer) : Effect.die(new Error('Unexpected request'))
  }

  const layer = Layer.mergeAll(
    Layer.succeed(ConnectorHttpClient, { request }),
    Layer.succeed(FastmailDavClient, { request }),
    Layer.succeed(CredentialResolver, {
      resolve: ({ slot }) => {
        slots.push(slot.id)

        return Effect.succeed(
          slot.id === 'fastmail.token'
            ? BearerTokenCredential.make({ token: 'synthetic' })
            : UsernamePasswordCredential.make({ username, password: 'synthetic-app' })
        )
      }
    })
  )

  const invoke = (action: string, input: unknown = {}) =>
    FastmailConnector.invoke({ integration, action: `fastmail.${action}`, input }).pipe(
      Effect.provide(layer)
    )

  return { requests, slots, layer, invoke }
}

const path = `/dav/calendars/user/${username}/Default/`

const data =
  'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:test\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n'

const range = { path, start: '20261201T000000Z', end: '20270101T000000Z' }

const get = (list: Schema.Json[], method = 'Email/get', notFound: string[] = []) =>
  methods([method, { accountId: 'user', state: '1', list, notFound }, '0'])

const set = (result: Schema.JsonObject) =>
  methods(['Email/set', { accountId: 'user', newState: '2', ...result }, '0'])

const mailboxes = get(
  [
    { id: 'D', role: 'drafts' },
    { id: 'T', role: 'trash' },
    { id: 'I', role: 'inbox' }
  ],
  'Mailbox/get'
)

const draft = {
  id: 'm',
  keywords: { $draft: true },
  mailboxIds: { D: true },
  inReplyTo: ['parent@example.test']
}

const compose = {
  messageId: 'm',
  from: username,
  to: ['recipient@example.test'],
  text: 'new',
  subject: 'New'
}

const file = { blobId: 'B', size: 3, type: 'text/plain', name: 'sample.txt' }

const email = {
  id: 'm',
  threadId: 't',
  keywords: { $flagged: true },
  mailboxIds: { I: true },
  subject: 'Hello',
  receivedAt: '2026-01-02T10:00:00Z',
  from: [{ email: username }],
  to: null,
  preview: 'Preview',
  attachments: [file]
}

const xml = (href: string, props: string) =>
  response(
    207,
    `<multistatus xmlns="DAV:" xmlns:x="urn:ietf:params:xml:ns:caldav"><response><href>${href}</href><propstat><prop>${props}</prop><status>HTTP/1.1 200 OK</status></propstat><propstat><prop><getcontentlength/></prop><status>HTTP/1.1 404 Not Found</status></propstat></response><sync-token>token</sync-token></multistatus>`
  )

describe('Fastmail', () => {
  it.effect('rejects stray discovery arguments before direct or agent execution', () =>
    Effect.gen(function* () {
      const h = host()

      const tools = yield* resolveTools(
        [makeConnectorToolModule(FastmailConnector, { integration, layer: h.layer })],
        {}
      )

      for (const action of ['get_session', 'list_calendars', 'list_carddav_address_books']) {
        const params = { unexpected: true }
        expect((yield* Effect.flip(h.invoke(action, params))).cause).toBe('validation_failed')

        const failure = yield* tools.execute(
          ToolCall.make({ id: 'c', name: `fastmail.${action}`, params })
        )

        expect(failure).toMatchObject({
          isError: true,
          structuredContent: { reason: 'validation' }
        })
        expect(failure.content).toContain('unexpected')
      }

      expect(h.slots).toEqual([])
    })
  )

  it.effect('keeps property failures distinct from removed resources during DAV sync', () =>
    Effect.gen(function* () {
      const status = '<status>HTTP/1.1 404 Not Found</status>'
      const propstat = `<propstat><prop><getetag/></prop>${status}</propstat>`

      const item = (name: string, body: string) =>
        `<response><href>${path}${name}.ics</href>${body}</response>`

      const xml = (items: string) =>
        response(
          207,
          `<multistatus xmlns="DAV:">${items}<sync-token>next</sync-token></multistatus>`
        )

      const h = host(
        xml(item('present', propstat) + item('gone', status)),
        xml(item('mixed', status + propstat))
      )

      expect(yield* h.invoke('sync_calendar', { path })).toMatchObject({
        value: {
          items: [
            { path: `${path}present.ics`, status: 207, failedProperties: ['getetag'] },
            { path: `${path}gone.ics`, status: 404, failedProperties: [] }
          ],
          syncToken: 'next'
        }
      })
      yield* Effect.flip(h.invoke('sync_calendar', { path }))
    })
  )

  it.effect(
    'inherits a duration’s zone and refuses to keep a timed UNTIL on an all-day event',
    () =>
      Effect.gen(function* () {
        const original = data.replace(
          'UID:test',
          'UID:test\r\nDTSTART;TZID=Europe/Stockholm:20261201T090000\r\nDURATION:PT1H\r\nRRULE:FREQ=DAILY;UNTIL=20261210T080000Z'
        )

        const etag = '"v1"'
        const read = ConnectorHttpResponse.make({ status: 200, body: original, headers: { etag } })
        const h = host(read, read, read, response(204, ''))
        const target = { path: `${path}a.ics` }
        expect(yield* h.invoke('calendar_get_event', target)).toMatchObject({
          value: {
            events: [
              {
                end: '2026-12-01T10:00:00',
                timeZone: 'Europe/Stockholm',
                endTimeZone: 'Europe/Stockholm'
              }
            ]
          }
        })
        const when = { start: '2026-12-01', end: '2026-12-02' }
        yield* Effect.flip(
          h.invoke('calendar_update_event', { ...target, etag, changes: { when } })
        )
        expect(h.requests.map(r => r.method)).toEqual(['GET', 'GET'])
        expect(
          yield* h.invoke('calendar_update_event', {
            ...target,
            etag,
            changes: { when, recurrence: null }
          })
        ).toMatchObject({ value: { uid: 'test' } })
        expect(h.requests.at(-1)?.body).not.toContain('RRULE')
      })
  )

  it.effect(
    'normalizes missing subjects in a thread and constructs single-line reply subjects',
    () =>
      Effect.gen(function* () {
        for (const [subject, expected] of [
          [null, 'Re:'],
          ['First\r\nSecond', 'Re: First Second']
        ] as const) {
          const raw = { ...email, subject, messageId: ['msg@example.test'] }

          const h = host(
            json(session),
            get([{ id: 't', emailIds: ['m'] }], 'Thread/get'),
            get([raw]),
            json(session),
            get([raw]),
            mailboxes,
            set({ created: { draft: { id: 'r' } } })
          )

          expect(yield* h.invoke('get_thread', { threadId: 't' })).toMatchObject({
            value: { messages: [{ subject: subject ?? '' }] }
          })
          expect(
            yield* h.invoke('draft_reply', { messageId: 'm', from: username, text: 'Answer' })
          ).toMatchObject({ value: { messageId: 'r' } })
          expect(
            JSON.parse(h.requests.at(-1)?.body ?? '').methodCalls[0][1].create.draft.subject
          ).toBe(expected)
        }
      })
  )

  it.effect('distinguishes method rejections from unconfirmed batch writes', () =>
    Effect.gen(function* () {
      for (const [type, status, code] of [
        ['rateLimit', 'failed', 'rate_limited'],
        ['stateMismatch', 'failed', 'state_mismatch'],
        ['accountNotFound', 'failed', 'account_not_found'],
        ['accountNotSupportedByMethod', 'failed', 'account_not_supported_by_method'],
        ['requestTooLarge', 'failed', 'request_too_large'],
        ['serverFail', 'failed', 'server_fail'],
        ['serverUnavailable', 'failed', 'server_unavailable'],
        ['vendorSpecific', 'failed', 'method_error'],
        ['serverPartialFail', 'unknown', 'write_unconfirmed']
      ] as const) {
        const h = host(json(session), methods(['error', { type }, '0']))
        expect(
          yield* h.invoke('batch_set_read', { messageIds: ['a', 'b'], isRead: true })
        ).toMatchObject({
          value: {
            results: [
              { messageId: 'a', status, code },
              { messageId: 'b', status, code }
            ]
          }
        })
      }
    })
  )

  it.effect('distinguishes HTTP rejections from uncertain writes in batch and single actions', () =>
    Effect.gen(function* () {
      for (const [httpStatus, status, code] of [
        [400, 'failed', 'invalid_request'],
        [408, 'unknown', 'write_unconfirmed'],
        [429, 'failed', 'rate_limited'],
        [500, 'unknown', 'write_unconfirmed']
      ] as const) {
        const answer = response(httpStatus, 'private')
        const h = host(json(session), answer, json(session), answer)

        expect(
          yield* h.invoke('batch_set_read', { messageIds: ['a'], isRead: true })
        ).toMatchObject({
          value: { results: [{ messageId: 'a', status, code }] }
        })
        expect(yield* h.invoke('set_read', { messageId: 'a', isRead: true })).toMatchObject({
          error: {
            code: `fastmail_${code}`,
            message:
              status === 'failed'
                ? 'The message was not changed.'
                : expect.stringContaining('unconfirmed')
          }
        })
        expect(h.requests).toHaveLength(4)
      }
    })
  )

  it.effect('keeps malformed or contradictory method errors unconfirmed', () =>
    Effect.gen(function* () {
      for (const answer of [
        methods(['error', {}, '0']),
        methods(
          ['error', { type: 'forbidden' }, '0'],
          ['Email/set', { accountId: 'user', updated: { a: null } }, '0']
        )
      ]) {
        const h = host(json(session), answer)
        expect(
          yield* h.invoke('batch_set_read', { messageIds: ['a'], isRead: true })
        ).toMatchObject({
          value: { results: [{ messageId: 'a', status: 'unknown', code: 'write_unconfirmed' }] }
        })
      }
    })
  )

  it.effect('writes only the requested flags or mailbox changes in single and batch mode', () =>
    Effect.gen(function* () {
      const cases = [
        { action: 'set_read', fields: { isRead: true }, patch: { 'keywords/$seen': true } },
        {
          action: 'set_starred',
          fields: { isStarred: false },
          patch: { 'keywords/$flagged': null }
        },
        {
          action: 'move',
          fields: { destinationMailboxId: 'work' },
          patch: { mailboxIds: { work: true } }
        },
        { action: 'trash', fields: {}, patch: { mailboxIds: { T: true } } },
        {
          action: 'modify_labels',
          fields: { addLabelIds: ['keep', 'both'], removeLabelIds: ['both'] },
          patch: { 'mailboxIds/keep': true, 'mailboxIds/both': null }
        }
      ]

      for (const { action, fields, patch } of cases) {
        for (const batch of [false, true]) {
          const h = host(
            json(session),
            ...(action === 'trash' ? [mailboxes] : []),
            set({ updated: { m: null } })
          )

          const target = batch ? { messageIds: ['m'] } : { messageId: 'm' }

          const result = yield* h.invoke(batch ? `batch_${action}` : action, {
            ...fields,
            ...target
          })

          expect(result).toMatchObject({
            _tag: 'Success',
            value: batch ? { summary: { succeeded: 1 } } : { messageId: 'm' }
          })
          expect(JSON.parse(h.requests.at(-1)?.body ?? '').methodCalls).toEqual([
            ['Email/set', { accountId: 'user', update: { m: patch } }, '0']
          ])
        }
      }
    })
  )

  it.effect('composes HTML with an uploaded attachment and deletes only the saved draft', () =>
    Effect.gen(function* () {
      const h = host(
        json(session),
        mailboxes,
        set({ created: { draft: { id: 'm' } } }),
        json(session),
        mailboxes,
        get([draft]),
        set({ destroyed: ['m'] })
      )

      const attachments = [{ name: file.name, type: file.type, blobId: file.blobId }]
      expect(
        yield* h.invoke('draft_compose', {
          from: username,
          to: [],
          text: '<b>hi</b>',
          contentType: 'html',
          subject: 'note',
          attachments
        })
      ).toMatchObject({ value: { messageId: 'm' } })
      const created = JSON.parse(h.requests[2]?.body ?? '').methodCalls[0][1].create.draft
      expect(created).toMatchObject({
        htmlBody: [{ type: 'text/html', partId: 'text' }],
        bodyValues: { text: { value: '<b>hi</b>' } },
        attachments
      })
      expect(created).not.toHaveProperty('textBody')
      expect(yield* h.invoke('draft_delete', { messageId: 'm' })).toMatchObject({
        value: { messageId: 'm' }
      })
      expect(JSON.parse(h.requests.at(-1)?.body ?? '').methodCalls).toEqual([
        ['Email/set', { accountId: 'user', ifInState: '1', destroy: ['m'] }, '0']
      ])
    })
  )
  it.effect('searches by keyword conjunction and orders projected metadata by query ID', () =>
    Effect.gen(function* () {
      const h = host(
        json(session),
        methods([
          'Email/query',
          { accountId: 'user', ids: ['m', 'n'], total: 2, position: 0, queryState: 'q' },
          '0'
        ]),
        get([{ ...email, id: 'n', subject: null }, email])
      )

      expect(
        yield* h.invoke('search', { isRead: false, isStarred: true, text: 'Hello' })
      ).toMatchObject({
        value: {
          messages: [
            {
              id: 'm',
              isRead: false,
              isFlagged: true,
              from: email.from,
              to: [],
              attachments: [file]
            },
            { id: 'n', subject: '' }
          ],
          total: 2
        }
      })
      expect(JSON.parse(h.requests[1]?.body ?? '')).toMatchObject({
        methodCalls: [
          [
            'Email/query',
            {
              filter: {
                operator: 'AND',
                conditions: [{ text: 'Hello' }, { notKeyword: '$seen' }, { hasKeyword: '$flagged' }]
              }
            },
            '0'
          ]
        ]
      })
      expect(h.requests[2]?.body).not.toContain('bodyValues')
    })
  )

  it.effect('prefers bounded plain text, ignores inline images and falls back to HTML', () =>
    Effect.gen(function* () {
      const bodyValues = {
        p: { value: '😀'.repeat(16001), isTruncated: false, isEncodingProblem: false },
        h: { value: '<b>hi</b>', isTruncated: false, isEncodingProblem: true }
      }

      const raw = { ...email, bodyValues, htmlBody: [{ type: 'text/html', partId: 'h' }] }

      const h = host(
        json(session),
        get([
          {
            ...raw,
            textBody: [
              { type: 'image/png', partId: 'h' },
              { type: 'text/plain', partId: 'p' }
            ]
          }
        ]),
        json(session),
        get([raw])
      )

      expect(yield* h.invoke('get_message', { messageId: 'm' })).toMatchObject({
        value: {
          body: '😀'.repeat(16000),
          bodyMimeType: 'text/plain',
          truncated: true,
          encodingProblem: false
        }
      })
      expect(yield* h.invoke('get_message', { messageId: 'm' })).toMatchObject({
        value: {
          body: '<b>hi</b>',
          bodyMimeType: 'text/html',
          truncated: false,
          encodingProblem: true
        }
      })
    })
  )

  it.effect('uses Reply-To, extends references and never submits the reply', () =>
    Effect.gen(function* () {
      const h = host(
        json(session),
        get([
          {
            ...email,
            messageId: ['msg@example.test'],
            references: ['first@example.test'],
            replyTo: [{ email: 'reply@example.test' }]
          }
        ]),
        mailboxes,
        set({ created: { draft: { id: 'r' } } })
      )

      expect(
        yield* h.invoke('draft_reply', { messageId: 'm', from: username, text: 'Answer' })
      ).toMatchObject({ value: { messageId: 'r', draftsMailboxId: 'D' } })
      expect(JSON.parse(h.requests[3]?.body ?? '')).toMatchObject({
        methodCalls: [
          [
            'Email/set',
            {
              create: {
                draft: {
                  subject: 'Re: Hello',
                  to: [{ email: 'reply@example.test' }],
                  inReplyTo: ['msg@example.test'],
                  references: ['first@example.test', 'msg@example.test'],
                  mailboxIds: { D: true }
                }
              }
            },
            '0'
          ]
        ]
      })
      expect(h.requests).toHaveLength(4)
    })
  )

  it.effect('guards both draft writes, returns the new ID and preserves the reply chain', () =>
    Effect.gen(function* () {
      const h = host(
        json(session),
        mailboxes,
        get([draft]),
        set({ created: { draft: { id: 'new' } } }),
        set({ newState: '3', destroyed: ['m'] })
      )

      expect(yield* h.invoke('draft_update', compose)).toMatchObject({
        value: { messageId: 'new', state: '3' }
      })
      expect(JSON.parse(h.requests[3]?.body ?? '')).toMatchObject({
        methodCalls: [
          ['Email/set', { ifInState: '1', create: { draft: { inReplyTo: draft.inReplyTo } } }, '0']
        ]
      })
      expect(JSON.parse(h.requests[4]?.body ?? '')).toMatchObject({
        methodCalls: [['Email/set', { ifInState: '2', destroy: ['m'] }, '0']]
      })
    })
  )

  it.effect(
    'refuses non-drafts, retains originals on failed creation and reports partial replacement',
    () =>
      Effect.gen(function* () {
        const h = host(json(session), mailboxes, get([{ ...draft, keywords: {} }]))
        expect(yield* h.invoke('draft_delete', { messageId: 'm' })).toMatchObject({
          error: { code: 'fastmail_not_draft' }
        })

        const malformed = host(
          json(session),
          mailboxes,
          get([{ ...draft, mailboxIds: { D: true, 'not.an.id': true } }])
        )

        yield* malformed.invoke('draft_delete', { messageId: 'm' }).pipe(Effect.flip)
        expect(malformed.requests.some(({ body }) => body?.includes('Email/set'))).toBe(false)

        const failed = host(
          json(session),
          mailboxes,
          get([draft]),
          set({ notCreated: { draft: { type: 'forbidden' } } })
        )

        expect(yield* failed.invoke('draft_update', compose)).toMatchObject({
          error: { code: 'fastmail_draft_unconfirmed' }
        })
        expect(failed.requests).toHaveLength(4)

        const partial = host(
          json(session),
          mailboxes,
          get([draft]),
          set({ created: { draft: { id: 'new' } } }),
          methods(['error', { type: 'stateMismatch' }, '0'])
        )

        expect(yield* partial.invoke('draft_update', compose)).toMatchObject({
          error: {
            code: 'fastmail_draft_update_partial',
            underlying: { messageId: 'new', originalId: 'm', retryable: false }
          }
        })
        expect(partial.requests).toHaveLength(5)
      })
  )

  it.effect(
    'correlates mixed batch acknowledgements, including missing and contradictory ones',
    () =>
      Effect.gen(function* () {
        const h = host(
          json(session),
          set({
            updated: { a: null, d: {} },
            notUpdated: {
              b: { type: 'forbidden', description: 'private' },
              d: { type: 'notFound' }
            }
          })
        )

        const result = yield* h.invoke('batch_set_read', {
          messageIds: ['a', 'b', 'c', 'd'],
          isRead: false
        })

        expect(result).toMatchObject({
          value: {
            results: [
              { messageId: 'a', status: 'succeeded' },
              { messageId: 'b', status: 'failed', code: 'forbidden' },
              { messageId: 'c', status: 'unknown' },
              { messageId: 'd', status: 'unknown' }
            ],
            summary: { requested: 4, succeeded: 1, failed: 1, unknown: 2, notAttempted: 0 }
          }
        })
        expect(JSON.stringify(result)).not.toContain('private')
        expect(h.requests[1]?.body).toContain('"keywords/$seen":null')
        expect(h.requests).toHaveLength(2)
      })
  )

  it.effect('only restores existing trashed messages, with a state guard', () =>
    Effect.gen(function* () {
      const h = host(
        json(session),
        mailboxes,
        get(
          [
            { id: 'a', mailboxIds: { T: true } },
            { id: 'b', mailboxIds: { I: true } }
          ],
          'Email/get',
          ['c']
        ),
        set({ updated: { a: null } })
      )

      expect(yield* h.invoke('batch_untrash', { messageIds: ['c', 'a', 'b'] })).toMatchObject({
        value: {
          results: [
            { status: 'failed', code: 'not_found' },
            { status: 'succeeded' },
            { status: 'not_attempted', code: 'not_in_trash' }
          ]
        }
      })
      expect(JSON.parse(h.requests[3]?.body ?? '').methodCalls[0][1]).toEqual({
        accountId: 'user',
        ifInState: '1',
        update: { a: { 'mailboxIds/T': null, 'mailboxIds/I': true } }
      })
    })
  )

  it.effect(
    'does not retry uncertain writes and enforces batch limits before credential lookup',
    () =>
      Effect.gen(function* () {
        const h = host(json(session), response(503, 'unavailable'))

        for (const messageIds of [
          [],
          ['a', 'a'],
          ['a/b'],
          Array.from({ length: 101 }, (_, i) => String(i))
        ])
          yield* Effect.flip(h.invoke('batch_trash', { messageIds }))
        yield* Effect.flip(h.invoke('modify_labels', { messageId: 'm' }))
        expect(h.slots).toEqual([])
        expect(
          yield* h.invoke('batch_move', { destinationMailboxId: 'I', messageIds: ['a', 'b'] })
        ).toMatchObject({ value: { summary: { requested: 2, unknown: 2 } } })
        expect(h.requests).toHaveLength(2)
      })
  )

  it.effect.each(sites)(
    'binds attachments to the message, checks length and separates file bytes at $apiUrl',
    site =>
      Effect.gen(function* () {
        const attachments = get([{ id: 'm', attachments: [file] }])

        const h = host(
          json(session),
          attachments,
          json(site),
          attachments,
          json(session),
          attachments
        )

        const urls: string[] = []

        const fetch = (blobId: string) =>
          h.invoke('get_attachment', { messageId: 'm', blobId }).pipe(
            Effect.provideService(ConnectorBinaryHttpClient, {
              request: req => {
                urls.push(req.url)

                return Effect.succeed({
                  status: 200,
                  headers: {},
                  bodyComplete: true,
                  bytes: new TextEncoder().encode(urls.length === 1 ? 'abc' : 'ab')
                })
              }
            })
          )

        expect(yield* fetch('unrelated')).toMatchObject({ error: { code: 'fastmail_not_found' } })
        expect(urls).toEqual([])
        const result = yield* fetch('B')
        expect(result).toMatchObject({ value: { contentBase64: 'YWJj' } })

        if (Predicate.isTagged(result, 'Success')) {
          const split = fastmailGetAttachmentAction.fileOutput?.split(result.value)
          expect(split).toMatchObject({
            value: { files: [{ base64: 'YWJj', filename: 'sample.txt', mimeType: 'text/plain' }] }
          })

          if (split && Option.isSome(split))
            expect(split.value.value).not.toHaveProperty('contentBase64')
        }

        expect(h.requests[3]?.url).toBe(site.apiUrl)
        expect(urls[0]).toBe(
          `${new URL(site.downloadUrl).origin}/jmap/download/user/B/download?type=application%2Foctet-stream`
        )
        yield* Effect.flip(fetch('B'))
      })
  )

  it.effect(
    'round trips a recurring zoned event, attendee, alarm and escaped text through DAV',
    () =>
      Effect.gen(function* () {
        const h = host(response(201, ''))
        const summary = 'Review, planning; notes\nATTENDEE:mailto:fake@example.test'

        const when = {
          start: '2026-12-10T09:00',
          end: '2026-12-10T09:45',
          timeZone: 'Europe/Stockholm'
        }

        expect(
          yield* h.invoke('calendar_create_event', {
            path,
            summary,
            when,
            meeting: { organizer: username, attendees: ['guest@example.test'] },
            recurrence: { frequency: 'WEEKLY', count: 3, weekdays: ['TH'] },
            reminderMinutes: 15
          })
        ).toMatchObject({ _tag: 'Success' })
        const body = h.requests[0]?.body ?? ''
        expect(body).toContain('BEGIN:VTIMEZONE')
        expect(body).toContain('DTSTART;TZID=Europe/Stockholm:20261210T090000')
        expect(h.requests[0]?.headers).toMatchObject({ 'if-none-match': '*' })

        const read = host(
          response(200, body),
          xml(
            `${path}a.ics`,
            `<getetag>"v1"</getetag><x:calendar-data><![CDATA[${body}]]></x:calendar-data>`
          )
        )

        const expected = {
          summary,
          timeZone: when.timeZone,
          start: '2026-12-10T09:00:00',
          end: '2026-12-10T09:45:00',
          attendees: ['guest@example.test'],
          reminders: ['-PT15M'],
          recurrenceRule: expect.stringContaining('FREQ=WEEKLY')
        }

        expect(yield* read.invoke('calendar_get_event', { path: `${path}a.ics` })).toMatchObject({
          value: { events: [expected] }
        })
        expect(yield* read.invoke('calendar_list_events', range)).toMatchObject({
          value: { events: [{ ...expected, etag: '"v1"' }] }
        })
      })
  )

  it.effect('preserves unedited fields, guards updates and rejects invalid calendar dates', () =>
    Effect.gen(function* () {
      const original = data.replace(
        'UID:test',
        'UID:test\r\nDTSTART:20261201T010000Z\r\nX-PRIVATE:preserve\r\nSEQUENCE:2'
      )

      const etag = '"v1"'

      const h = host(
        ConnectorHttpResponse.make({ status: 200, body: original, headers: { etag } }),
        response(204, ''),
        response(412, '')
      )

      for (const start of ['2026-02-29', '2026-12-02', '2026-12-01T10:00'])
        yield* Effect.flip(
          h.invoke('calendar_create_event', {
            path,
            summary: 'Day',
            when: { start, end: '2026-12-02' }
          })
        )
      expect(h.slots).toEqual([])

      const input = {
        path: `${path}a.ics`,
        etag,
        changes: { when: { start: '2026-12-01', end: '2026-12-02' }, summary: 'Day' }
      }

      expect(yield* h.invoke('calendar_update_event', input)).toMatchObject({
        value: { uid: 'test' }
      })
      expect(h.requests[1]?.headers).toMatchObject({ 'if-match': etag })

      for (const line of [
        'SEQUENCE:3',
        'X-PRIVATE:preserve',
        'DTSTART;VALUE=DATE:20261201',
        'DTEND;VALUE=DATE:20261202'
      ])
        expect(h.requests[1]?.body).toContain(line)
      expect(yield* h.invoke('calendar_update_event', input)).toMatchObject({
        error: { status: 412 }
      })
      expect(h.requests).toHaveLength(3)
    })
  )
  it('keeps host-only operations out of the action catalog and marks irreversible operations', () => {
    const actions = new Map(FastmailConnector.actions.map(action => [action.id, action.access]))
    expect(actions.size).toBe(104)
    expect(actions.size).toBe(FastmailConnector.actions.length)

    for (const [id, access] of actions) {
      expect(id).not.toMatch(/upload|download|jmap_request|dav_request/u)

      if (
        /\.(delete_|send_message|send_verified_message|set_submissions|update_event|create_event)/u.test(
          id
        )
      )
        expect(access).toBe('destructive')
    }
  })

  it.effect('discovers the account and forwards typed searches and native filters', () =>
    Effect.gen(function* () {
      const result = {
        accountId: 'user',
        queryState: 'q',
        canCalculateChanges: true,
        position: 0,
        ids: ['m']
      }

      const h = host(json(session), methods(['Email/query', result, '0']))

      const input = {
        filter: { from: username, hasKeyword: '$flagged' },
        limit: 2,
        collapseThreads: true
      }

      expect(yield* h.invoke('query_emails', input)).toEqual({
        _tag: 'Success',
        value: { result, additionalResults: [] }
      })
      expect(h.requests[0]).toMatchObject({
        method: 'GET',
        url: fastmailSessionUrl,
        redirect: 'manual',
        credentials: 'omit'
      })
      expect(h.requests[1]).toMatchObject({
        method: 'POST',
        url: session.apiUrl,
        headers: { authorization: 'Bearer synthetic' }
      })
      expect(JSON.parse(h.requests[1]?.body ?? '')).toEqual({
        using: [fastmailScopes.core, fastmailScopes.mail],
        methodCalls: [['Email/query', { accountId: 'user', ...input }, '0']]
      })
    })
  )

  it.effect(
    'keeps drafts separate from submissions and reports a failed Sent move without resending',
    () =>
      Effect.gen(function* () {
        const h = host(
          json(session),
          methods([
            'Email/set',
            { accountId: 'user', newState: '2', created: { draft: { id: 'm' } } },
            '0'
          ]),
          json(session),
          methods(
            [
              'EmailSubmission/set',
              { accountId: 'user', newState: '3', created: { send: { id: 's' } } },
              '0'
            ],
            [
              'Email/set',
              { accountId: 'user', newState: '4', notUpdated: { m: { type: 'forbidden' } } },
              '0'
            ]
          )
        )

        expect(
          yield* h.invoke('create_draft', {
            from: username,
            to: ['recipient@example.test'],
            draftsMailboxId: 'D',
            text: 'Hi',
            subject: 'Test'
          })
        ).toMatchObject({ _tag: 'Success' })
        expect(JSON.parse(h.requests[1]?.body ?? '')).toMatchObject({
          methodCalls: [
            [
              'Email/set',
              {
                create: {
                  draft: { keywords: { $draft: true }, bodyValues: { text: { value: 'Hi' } } }
                }
              },
              '0'
            ]
          ]
        })

        const sent = yield* h.invoke('send_message', {
          emailId: 'm',
          identityId: 'i',
          draftsMailboxId: 'D',
          sentMailboxId: 'S'
        })

        expect(sent).toMatchObject({
          _tag: 'Failure',
          error: { underlying: { retryable: false, createdIds: ['s'] } }
        })
        expect(h.requests).toHaveLength(4)
        expect(JSON.parse(h.requests[3]?.body ?? '')).toMatchObject({
          methodCalls: [
            [
              'EmailSubmission/set',
              {
                onSuccessUpdateEmail: {
                  '#send': { 'keywords/$draft': null, 'mailboxIds/D': null, 'mailboxIds/S': true }
                }
              },
              '0'
            ]
          ]
        })
      })
  )

  it.effect('does not infer success from missing write acknowledgements or a method error', () =>
    Effect.gen(function* () {
      const h = host(
        json(session),
        methods(['ContactCard/set', { accountId: 'user', newState: '2' }, '0']),
        json(session),
        methods(['error', { type: 'stateMismatch', description: 'private' }, '0'])
      )

      expect(
        yield* h.invoke('set_contacts', { update: { a: { kind: 'individual' } } })
      ).toMatchObject({ _tag: 'Failure' })

      const result = yield* h.invoke('set_vacation_response', {
        update: { singleton: { isEnabled: false } }
      })

      expect(result).toMatchObject({ error: { code: 'fastmail_stateMismatch' } })
      expect(JSON.stringify(result)).not.toContain('private')
    })
  )

  it.effect('matches implicit changes to the exact submitted message and copied original', () =>
    Effect.gen(function* () {
      const submitted = { accountId: 'user', newState: '3', created: { send: { id: 's' } } }

      const sent = (updated: Schema.JsonObject) =>
        methods(
          ['EmailSubmission/set', submitted, '0'],
          ['Email/set', { accountId: 'user', newState: '4', updated }, '0']
        )

      const h = host(
        json(session),
        sent({ other: null }),
        json(session),
        sent({ m: null }),
        json(session),
        methods(
          ['Email/copy', { ...submitted, fromAccountId: 'source' }, '0'],
          ['Email/set', { accountId: 'source', newState: '5', destroyed: ['other'] }, '0']
        )
      )

      const input = { emailId: 'm', identityId: 'i', draftsMailboxId: 'D', sentMailboxId: 'S' }

      expect(yield* h.invoke('send_message', input)).toMatchObject({
        error: { underlying: { retryable: false, createdIds: ['s'] } }
      })
      expect(yield* h.invoke('send_message', input)).toMatchObject({
        value: { result: submitted, additionalResults: [{ updated: { m: null } }] }
      })
      expect(
        yield* h.invoke('copy_emails', {
          fromAccountId: 'source',
          create: { send: { id: 'm' } },
          onSuccessDestroyOriginal: true
        })
      ).toMatchObject({ error: { code: 'fastmail_operation_failed' } })
      expect(h.requests).toHaveLength(6)
    })
  )

  it.effect('selects the Masked Email account without requiring mail access', () =>
    Effect.gen(function* () {
      const accountCapabilities = { [fastmailScopes.core]: {}, [fastmailScopes.masked]: {} }

      const h = host(
        json({
          ...session,
          capabilities: accountCapabilities,
          primaryAccounts: { [fastmailScopes.masked]: 'masked' },
          accounts: { masked: { ...session.accounts.user, accountCapabilities } }
        }),
        methods([
          'MaskedEmail/set',
          {
            accountId: 'masked',
            newState: 'updated',
            created: { mask: { id: 'x', email: username } }
          },
          '0'
        ])
      )

      const input = { create: { mask: { state: 'enabled', emailPrefix: 'test' } } }
      expect(yield* h.invoke('set_masked_emails', input)).toMatchObject({
        value: { result: { created: { mask: { email: username } } } }
      })
      expect(JSON.parse(h.requests[1]?.body ?? '')).toEqual({
        using: [fastmailScopes.core, fastmailScopes.masked],
        methodCalls: [['MaskedEmail/set', { accountId: 'masked', ...input }, '0']]
      })
    })
  )

  it.effect('preserves empty vacation and masked email states but still requires strings', () =>
    Effect.gen(function* () {
      for (const [action, method, list] of [
        ['get_vacation_response', 'VacationResponse/get', [{ id: 'singleton', isEnabled: false }]],
        ['get_masked_emails', 'MaskedEmail/get', []]
      ] as const) {
        const result = { accountId: 'user', list: [...list], state: '', notFound: [] }
        const h = host(json(session), methods([method, result, '0']))
        expect(yield* h.invoke(action)).toMatchObject({ value: { result } })

        const malformed = host(json(session), methods([method, { ...result, state: null }, '0']))
        expect((yield* Effect.flip(malformed.invoke(action))).cause).toBe('validation_failed')
      }
    })
  )

  it.effect('rejects empty mailbox states and empty write guards', () =>
    Effect.gen(function* () {
      const result = { accountId: 'user', list: [], state: '', notFound: [] }
      const read = host(json(session), methods(['Mailbox/get', result, '0']))
      expect((yield* Effect.flip(read.invoke('get_mailboxes'))).cause).toBe('validation_failed')

      const write = host()
      const input = { ifInState: '', update: { singleton: { isEnabled: false } } }
      const error = yield* Effect.flip(write.invoke('set_vacation_response', input))
      expect(error.cause).toBe('validation_failed')
      expect(write.requests).toHaveLength(0)
    })
  )

  it.effect('rejects regional lookalikes before posting a JMAP request', () =>
    Effect.gen(function* () {
      for (const apiUrl of [
        'https://ams.api.fastmail.com.example.test/jmap/api/',
        'https://other.api.fastmail.com/jmap/api/',
        'https://ams.api.fastmail.com/jmap/api/?other'
      ]) {
        const h = host(json({ ...session, apiUrl }))
        expect((yield* Effect.flip(h.invoke('get_mailboxes'))).cause).toBe('validation_failed')
        expect(h.requests).toHaveLength(1)
      }
    })
  )

  it.effect('rejects untrusted API URLs, missing capabilities and miscorrelated results', () =>
    Effect.gen(function* () {
      const h = host(
        json({ ...session, apiUrl: 'https://example.test/jmap/api/' }),
        json({ ...session, capabilities: { [fastmailScopes.core]: {} } }),
        json(session),
        methods(['MaskedEmail/get', { accountId: 'other', state: '1', list: [] }, '0'])
      )

      expect((yield* Effect.flip(h.invoke('get_mailboxes'))).cause).toBe('validation_failed')
      expect(yield* h.invoke('get_contacts')).toMatchObject({
        error: { code: 'fastmail_unsupported' }
      })
      expect((yield* Effect.flip(h.invoke('get_masked_emails'))).cause).toBe('validation_failed')
      expect(h.requests).toHaveLength(4)
    })
  )

  it.effect('supports host batches with references and method-level error results', () =>
    Effect.gen(function* () {
      const h = host(
        json(session),
        methods(
          ['Email/query', { ids: [] }, 'q'],
          ['error', { type: 'invalidResultReference' }, 'g']
        )
      )

      const result = yield* fastmailJmapRequest(integration, {
        capabilities: ['mail'],
        methodCalls: [
          ['Email/query', { accountId: 'user' }, 'q'],
          [
            'Email/get',
            { accountId: 'user', '#ids': { name: 'Email/query', path: '/ids', resultOf: 'q' } },
            'g'
          ]
        ]
      }).pipe(Effect.provide(h.layer))

      expect(result).toMatchObject({
        value: {
          methodResponses: [
            ['Email/query', { ids: [] }, 'q'],
            ['error', { type: 'invalidResultReference' }, 'g']
          ]
        }
      })
    })
  )

  it.effect(
    'discovers calendars and decodes namespaced DAV properties and expanded event data',
    () =>
      Effect.gen(function* () {
        const h = host(
          xml(
            path,
            '<displayname>A &amp; B</displayname><resourcetype><collection/><x:calendar/></resourcetype><x:supported-calendar-component-set><x:comp name="VEVENT"/></x:supported-calendar-component-set>'
          ),
          xml(
            `${path}a.ics`,
            `<getetag>"v1"</getetag><x:calendar-data><![CDATA[${data}]]></x:calendar-data>`
          )
        )

        expect(yield* h.invoke('list_calendars')).toMatchObject({
          value: {
            syncToken: 'token',
            items: [
              {
                displayName: 'A & B',
                calendar: true,
                calendarComponents: ['VEVENT'],
                collection: true,
                failedProperties: ['getcontentlength']
              }
            ]
          }
        })
        expect(h.requests[0]).toMatchObject({
          method: 'PROPFIND',
          url: `https://caldav.fastmail.com/dav/calendars/user/${username}/`,
          headers: { depth: '1', authorization: `Basic ${btoa(`${username}:synthetic-app`)}` }
        })
        expect(yield* h.invoke('list_events', { ...range, expand: true })).toMatchObject({
          value: { items: [{ etag: '"v1"', calendarData: data.replaceAll('\r\n', '\n') }] }
        })
        expect(h.requests[1]?.body).toContain(
          '<c:expand start="20261201T000000Z" end="20270101T000000Z"/>'
        )
      })
  )

  it.effect('batches collection members and rejects paths from other collections', () =>
    Effect.gen(function* () {
      const book = `/dav/addressbooks/user/${username}/Default/`
      const event = `${path}a&b.ics`
      const card = `${book}a.vcf`

      const h = host(
        xml(`${path}a&amp;b.ics`, '<x:calendar-data>event</x:calendar-data>'),
        xml(card, '<address-data xmlns="urn:ietf:params:xml:ns:carddav">card</address-data>')
      )

      yield* Effect.flip(h.invoke('get_events', { path, paths: [`${path}other/a.ics`] }))
      expect(h.slots).toEqual([])
      expect(yield* h.invoke('get_events', { path, paths: [event] })).toMatchObject({
        value: { items: [{ path: event, calendarData: 'event' }] }
      })
      expect(h.requests[0]?.body).toContain(`<d:href>${path}a&amp;b.ics</d:href>`)
      expect(h.requests[0]?.headers).not.toHaveProperty('depth')
      expect(yield* h.invoke('get_vcards', { path: book, paths: [card] })).toMatchObject({
        value: { items: [{ path: card, addressData: 'card' }] }
      })
      expect(h.requests[1]?.headers).toMatchObject({ depth: '0' })
      expect(h.requests[1]?.body).toContain('<a:addressbook-multiget')
    })
  )

  it.effect('keeps extension requests on the service origin and refuses redirects', () =>
    Effect.gen(function* () {
      const h = host(response(302, 'private'))

      const options = (path: string) =>
        fastmailDavRequest(integration, {
          service: 'calendar',
          method: 'OPTIONS',
          path
        }).pipe(Effect.provide(h.layer))

      yield* Effect.flip(options('//example.test'))
      expect(h.slots).toEqual([])
      expect(yield* options('/')).toMatchObject({ _tag: 'Failure', error: { status: 302 } })
      expect(h.requests).toMatchObject([
        {
          method: 'OPTIONS',
          url: 'https://caldav.fastmail.com/',
          redirect: 'manual',
          credentials: 'omit'
        }
      ])
    })
  )

  it.effect('writes conditionally and separates CalDAV, CardDAV and file credentials', () =>
    Effect.gen(function* () {
      const h = host(
        response(201, ''),
        response(412, 'private'),
        response(204, ''),
        response(201, '')
      )

      const event = { path: `${path}a.ics`, data }
      yield* h.invoke('create_event', event)
      expect(h.requests[0]?.headers).toMatchObject({ 'if-none-match': '*' })
      expect(yield* h.invoke('update_event', { ...event, etag: '"old"' })).toMatchObject({
        error: { code: 'fastmail_conflict' }
      })
      expect(h.requests[1]?.headers).toMatchObject({ 'if-match': '"old"' })
      yield* h.invoke('delete_vcard', {
        path: `/dav/addressbooks/user/${username}/Default/a.vcf`,
        etag: '"v"'
      })
      yield* h.invoke('copy_file', { path: '/a', destination: '/b' })
      expect(h.requests[3]?.headers).toMatchObject({
        overwrite: 'F',
        destination: 'https://webdav.fastmail.com/b'
      })
      expect(h.slots).toEqual([
        'fastmail.calendar',
        'fastmail.calendar',
        'fastmail.contacts',
        'fastmail.files'
      ])
    })
  )

  it.effect('rejects unsafe inputs before credentials and malformed XML after transport', () =>
    Effect.gen(function* () {
      const h = host(
        response(207, '<!DOCTYPE x><multistatus xmlns="DAV:"/>'),
        xml('https://example.test/', '')
      )

      for (const unsafe of ['//example.test/', '/%2e%2e/', '/a%2fb/', '/a%0Ab/', '/a%252fb/']) {
        yield* Effect.flip(h.invoke('delete_folder', { path: unsafe }))
      }

      yield* Effect.flip(h.invoke('set_emails', { destroy: ['x'], update: { x: {} } }))
      yield* Effect.flip(h.invoke('list_events', { ...range, start: '20260230T000000Z' }))
      yield* Effect.flip(h.invoke('list_events', { ...range, end: range.start }))
      yield* Effect.flip(h.invoke('delete_event', { path: `${path}a.ics`, etag: '*' }))
      expect(h.slots).toEqual([])
      yield* Effect.flip(h.invoke('list_files'))
      yield* Effect.flip(h.invoke('list_files'))
    })
  )

  it.effect('rejects regional blob lookalikes before transferring bytes', () =>
    Effect.gen(function* () {
      const metadata = {
        ...session,
        downloadUrl:
          'https://phl-www.fastmailusercontent.com.example.test/jmap/download/{accountId}/{blobId}/{name}',
        uploadUrl: 'https://stl.api.fastmail.com.example.test/jmap/upload/{accountId}/'
      }

      const layer = Layer.mergeAll(
        host().layer,
        Layer.succeed(ConnectorBinaryHttpClient, {
          request: req => {
            expect(req.url).toBe(fastmailSessionUrl)

            return Effect.succeed({
              status: 200,
              bytes: new TextEncoder().encode(JSON.stringify(metadata)),
              headers: {},
              bodyComplete: true
            })
          }
        }),
        Layer.succeed(ConnectorBinaryWriteHttpClient, {
          request: () => Effect.die(new Error('Unexpected upload'))
        })
      )

      const budget = { maxBytes: 2, maxMetadataBytes: 4096, maxErrorBodyBytes: 128 }
      const download = downloadFastmailBlob(integration, { accountId: 'user', blobId: 'B' }, budget)

      const upload = uploadFastmailBlob(
        integration,
        { accountId: 'user', type: 'text/plain', bytes: new Uint8Array([0]) },
        budget
      )

      expect((yield* Effect.flip(download.pipe(Effect.provide(layer)))).code).toBe(
        'invalid_metadata'
      )
      expect((yield* Effect.flip(upload.pipe(Effect.provide(layer)))).code).toBe('invalid_metadata')
    })
  )

  it.effect.each(sites)(
    'checks upload budgets, metadata and WebDAV preconditions at $apiUrl',
    site =>
      Effect.gen(function* () {
        const h = host()
        const writes: ConnectorBinaryWriteHttpRequest[] = []

        const binary = (status: number, body: string) => ({
          status,
          bytes: new TextEncoder().encode(body),
          headers: {},
          bodyComplete: true
        })

        const layer = Layer.mergeAll(
          h.layer,
          Layer.succeed(ConnectorBinaryHttpClient, {
            request: () => Effect.succeed(binary(200, JSON.stringify(site)))
          }),
          Layer.succeed(ConnectorBinaryWriteHttpClient, {
            request: req => {
              writes.push(req)

              return Effect.succeed(
                req.method === 'POST'
                  ? binary(201, '{"accountId":"user","blobId":"b","size":2,"type":"text/plain"}')
                  : binary(204, '')
              )
            }
          })
        )

        const budget = { maxBytes: 2, maxMetadataBytes: 4096, maxErrorBodyBytes: 128 }
        const input = { type: 'text/plain', bytes: new Uint8Array([0, 1]) }
        yield* Effect.flip(
          uploadFastmailBlob(
            integration,
            { ...input, accountId: 'user' },
            { ...budget, maxBytes: 1 }
          ).pipe(Effect.provide(layer))
        )
        expect(h.slots).toEqual([])
        expect(
          yield* uploadFastmailBlob(integration, { ...input, accountId: 'user' }, budget).pipe(
            Effect.provide(layer)
          )
        ).toMatchObject({ blobId: 'b' })
        yield* uploadFastmailFile(
          integration,
          { ...input, path: '/file', etag: '"v1"' },
          budget
        ).pipe(Effect.provide(layer))
        expect(writes[0]?.url).toBe(`${new URL(site.uploadUrl).origin}/jmap/upload/user/`)
        expect(writes[1]?.headers).toMatchObject({ 'if-match': '"v1"' })
      })
  )
})
