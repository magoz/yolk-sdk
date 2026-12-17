/** Synthetic RFC 8620/8621 exchanges only. Replace mailbox data wholesale before promotion. */
import type { WireExchange, WireFixture } from '@yolk-sdk/conformance/fixture'

export {
  FastmailConformanceSeeds,
  FastmailConformanceConfig,
  fastmailConformanceCases,
  type FastmailConformanceCase,
  type FastmailConformanceRequirements,
  type FastmailConformanceError
} from './cases.ts'

export { fastmailConformanceFixtureSeeds } from './seeds.ts'

const endpoint = 'https://api.fastmail.com'

const core = 'urn:ietf:params:jmap:core'

const mail = 'urn:ietf:params:jmap:mail'

const headers = { 'content-type': 'application/json' }

const apiUrl = `${endpoint}/jmap/api/`

const session: WireExchange = {
  request: { method: 'GET', url: `${endpoint}/jmap/session` },
  response: {
    status: 200,
    headers,
    body: JSON.stringify({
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
      downloadUrl: `${endpoint}/jmap/download/{accountId}/{blobId}/{name}?type={type}`,
      uploadUrl: `${endpoint}/jmap/upload/{accountId}/`,
      eventSourceUrl: `${endpoint}/jmap/event/`
    })
  }
}

const get = (
  method: string,
  args: object,
  list: readonly object[],
  notFound: string[] = []
): WireExchange => ({
  request: {
    method: 'POST',
    url: apiUrl,
    headers,
    body: { using: [core, mail], methodCalls: [[method, { ...args, accountId: 'u1' }, '0']] }
  },
  response: {
    status: 200,
    headers,
    body: JSON.stringify({
      sessionState: '1',
      methodResponses: [[method, { accountId: 'u1', state: '2', list, notFound }, '0']]
    })
  }
})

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

const email = (full: boolean, missing = false) => {
  const record = full
    ? {
        ...metadata,
        textBody: [{ partId: '1', type: 'text/plain' }],
        htmlBody: [],
        bodyValues: { '1': { value: 'Hello', isTruncated: false, isEncodingProblem: false } }
      }
    : metadata

  const ids = [missing ? 'M_yolk_absent' : 'Mpractice']

  return get(
    'Email/get',
    {
      ids,
      properties: Object.keys(record),
      bodyProperties: ['partId', 'type', 'blobId', 'name', 'size', 'disposition', 'cid'],
      fetchTextBodyValues: full,
      fetchHTMLBodyValues: full,
      maxBodyValueBytes: 64000
    },
    missing ? [] : [record],
    missing ? ids : []
  )
}

const fixture = (caseId: string, ...calls: WireExchange[]): WireFixture => ({
  id: `${caseId}.synthetic`,
  caseId,
  evidence: 'unverified',
  recordedAt: '2026-12-17',
  account: 'synthetic',
  endpoint,
  note: 'Synthetic Fastmail session and JMAP responses. No live observations.',
  exchanges: [session, ...calls]
})

export const fastmailConformanceFixtures: readonly WireFixture[] = [
  fixture('fastmail.session.mail'),
  fixture('fastmail.mail.message', email(true)),
  fixture(
    'fastmail.mail.thread',
    get('Thread/get', { ids: ['Tpractice'], properties: ['id', 'emailIds'] }, [
      { id: 'Tpractice', emailIds: ['Mpractice'] }
    ]),
    email(false)
  ),
  fixture('fastmail.mail.missing', email(false, true))
]
