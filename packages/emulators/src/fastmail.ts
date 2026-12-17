/**
 * Read-only JMAP fixtures. Only the shared fail-closed synthetic bearer, extra headers,
 * JSON key order and content-type parameters may differ. No queries or other method calls.
 * @experimental
 */
import { Data, Equal, Schema } from 'effect'
import { statefulCoreRuntime } from './stateful-core.ts'
import {
  exactQuery,
  isNotEmulated,
  makeStatefulEmulator,
  notEmulated,
  routeEvidence,
  statefulRoute,
  type StatefulEmulatorApi,
  type StatefulInputKind,
  type StatefulRoute
} from './stateful-emulator.ts'
import type { EmulatorRouteEvidence } from './route-evidence.ts'

export const fastmailEmulatorOrigin = 'https://api.fastmail.com'

const apiUrl = `${fastmailEmulatorOrigin}/jmap/api/`

const core = 'urn:ietf:params:jmap:core'

const mail = 'urn:ietf:params:jmap:mail'

const session = {
  username: 'practice@example.test',
  state: '1',
  capabilities: { [core]: {}, [mail]: {} },
  primaryAccounts: { [mail]: 'u1' },
  accounts: {
    u1: {
      name: 'practice',
      isPersonal: true,
      isReadOnly: false,
      accountCapabilities: { [mail]: {} }
    }
  },
  apiUrl,
  downloadUrl: `${fastmailEmulatorOrigin}/jmap/download/{accountId}/{blobId}/{name}?type={type}`,
  uploadUrl: `${fastmailEmulatorOrigin}/jmap/upload/{accountId}/`,
  eventSourceUrl: `${fastmailEmulatorOrigin}/jmap/event/`
}

// Data copy of the connector fixtures, guarded by a byte-for-byte parity test.
const metadata = {
  id: 'Mpractice',
  threadId: 'Tpractice',
  mailboxIds: { inbox: true },
  keywords: { $seen: true },
  subject: 'Practice',
  receivedAt: '2026-10-01T10:00:00Z',
  from: [{ email: 'sender@example.test' }],
  to: [{ email: 'practice@example.test' }],
  cc: null,
  bcc: null,
  replyTo: null,
  preview: 'Hello',
  attachments: [{ blobId: 'Bfile', name: 'sample.txt', type: 'text/plain', size: 3 }]
}

const full = {
  ...metadata,
  textBody: [{ partId: '1', type: 'text/plain' }],
  htmlBody: [],
  bodyValues: { '1': { value: 'Hello', isTruncated: false, isEncodingProblem: false } }
}

const get = (method: string, args: object, list: readonly object[], notFound: string[] = []) => ({
  request: { using: [core, mail], methodCalls: [[method, { ...args, accountId: 'u1' }, '0']] },
  response: {
    sessionState: '1',
    methodResponses: [[method, { accountId: 'u1', state: '2', list, notFound }, '0']]
  }
})

const properties = {
  bodyProperties: ['partId', 'type', 'blobId', 'name', 'size', 'disposition', 'cid'],
  maxBodyValueBytes: 64000
}

const summary = {
  ...properties,
  properties: Object.keys(metadata),
  fetchTextBodyValues: false,
  fetchHTMLBodyValues: false
}

const calls = [
  get('Thread/get', { ids: ['Tpractice'], properties: ['id', 'emailIds'] }, [
    { id: 'Tpractice', emailIds: ['Mpractice'] }
  ]),
  get(
    'Email/get',
    {
      ...properties,
      ids: ['Mpractice'],
      properties: Object.keys(full),
      fetchTextBodyValues: true,
      fetchHTMLBodyValues: true
    },
    [full]
  ),
  get('Email/get', { ...summary, ids: ['Mpractice'] }, [metadata]),
  get('Email/get', { ...summary, ids: ['M_yolk_absent'] }, [], ['M_yolk_absent'])
]

const cases = ['fastmail.mail.message', 'fastmail.mail.thread', 'fastmail.mail.missing']

const evidence = {
  kind: 'connector',
  write: false,
  evidence: 'unverified',
  origin: fastmailEmulatorOrigin,
  params: {}
} as const

type Empty = Record<string, never>

const routes: readonly StatefulRoute<Empty, Empty>[] = [
  statefulRoute(
    {
      ...evidence,
      method: 'GET',
      path: '/jmap/session',
      caseIds: ['fastmail.session.mail', ...cases]
    },
    'none',
    request => exactQuery(request, [], []),
    () => () => Response.json(session)
  ),
  statefulRoute(
    { ...evidence, method: 'POST', path: '/jmap/api/', caseIds: cases },
    'json',
    request => {
      const query = exactQuery(request, [], [])

      if (isNotEmulated(query)) return query

      return (
        calls.find(call => Equal.equals(call.request, request.json)) ??
        notEmulated('Unrecorded JMAP request')
      )
    },
    (_, call) => () => Response.json(call.response)
  )
]

export const fastmailEmulatorRoutes: readonly EmulatorRouteEvidence[] = routes.map(routeEvidence)

export type FastmailEmulator = StatefulEmulatorApi<Empty, Empty>

export class FastmailEmulatorInputInvalid extends Data.TaggedError('FastmailEmulatorInputInvalid')<{
  readonly input: StatefulInputKind
  readonly reason: string
}> {}

const inputInvalid = (input: StatefulInputKind, reason: string) =>
  new FastmailEmulatorInputInvalid({ input, reason })

const decodeState = (value: unknown): Empty | string =>
  Schema.is(Schema.JsonObject)(value) && Object.keys(value).length === 0
    ? {}
    : 'Expected an empty seed'

export const makeFastmailEmulator = (): Promise<FastmailEmulator> =>
  makeStatefulEmulator<Empty, Empty, Empty>(
    {
      routes,
      env: {},
      initial: {},
      buildSeed: decodeState,
      recordHeaders: [{ name: 'content-type', json: false }],
      failClosed: {
        unrecognised: 'No emulated Fastmail route',
        unrecognisedAuthorization: 'Unrecognised Fastmail bearer'
      },
      constantRefusals: true,
      guardAllHeaders: true,
      uniqueJsonKeys: true,
      clearRuntime: () => undefined,
      runtimeState: () => ({}),
      seedSummary: () => ({}),
      inputInvalid
    },
    statefulCoreRuntime({ name: 'fastmail', initial: {}, decodeState, inputInvalid })
  )
