// RFC 4918 (WebDAV), 4791 (CalDAV), 6352 (CardDAV), 6578 (collection sync).
import { Effect } from 'effect'
import * as Schema from 'effect/Schema'
import { defineAction } from '../action.ts'
import { closedInput } from '../closed-input.ts'
import { ActionResult } from '../result.ts'
import { singleHeader } from '../transfer-internal.ts'
import {
  davRequest,
  Etag,
  resourcePath,
  servers,
  validPath,
  type DavCommand,
  type Service
} from './dav-client.ts'
import { escapeXml, FastmailDavListing, listing, namespaces } from './dav-xml.ts'
import { httpFailure, invalid, noInput } from './shared.ts'

type Input = Schema.Schema<unknown> & { readonly DecodingServices: never }

const properties =
  '<d:displayname/><d:resourcetype/><d:getetag/><d:getcontenttype/><d:getcontentlength/><d:getlastmodified/><d:sync-token/>'

const propfind = `<d:propfind ${namespaces}><d:prop>${properties}</d:prop></d:propfind>`

const collectionInfo = (calendar: boolean) => {
  const extra = calendar
    ? '<c:calendar-description/><c:calendar-timezone/><c:supported-calendar-component-set/>'
    : '<a:addressbook-description/>'

  return `<d:propfind ${namespaces}><d:prop>${properties}${extra}</d:prop></d:propfind>`
}

const readListing = <S extends Input>(
  service: Service,
  id: string,
  description: string,
  inputSchema: S,
  command: (input: S['Type']) => DavCommand
) =>
  defineAction({
    id: `fastmail.${id}`,
    description,
    access: 'read',
    inputSchema,
    outputSchema: FastmailDavListing,
    execute: ({ integration, input }) =>
      Effect.gen(function* () {
        const response = yield* davRequest(integration, service, command(input))

        if (response.status !== 207) return httpFailure(response.status)

        return ActionResult.success(
          yield* listing(response.body, servers[service].origin, path => validPath(service, path))
        )
      })
  })

const metadata = Schema.Struct({ status: Schema.Int, etag: Schema.optionalKey(Schema.String) })

const info = (status: number, headers: Readonly<Record<string, string>>) => {
  const etag = singleHeader(headers, 'etag')

  return etag ? { status, etag } : { status }
}

const mutate = <S extends Input>(
  service: Service,
  id: string,
  description: string,
  access: 'write' | 'destructive',
  inputSchema: S,
  command: (input: S['Type']) => DavCommand
) =>
  defineAction({
    id: `fastmail.${id}`,
    description,
    access,
    inputSchema,
    outputSchema: metadata,
    execute: ({ integration, input }) =>
      Effect.gen(function* () {
        const request = command(input)
        const response = yield* davRequest(integration, service, request)

        if (request.method === 'PROPPATCH' && response.status === 207) {
          const { items } = yield* listing(response.body, servers[service].origin, path =>
            validPath(service, path)
          )

          const [item] = items

          if (
            item === undefined ||
            items.length !== 1 ||
            item.path !== request.path ||
            item.status !== 200 ||
            item.displayName === undefined ||
            item.failedProperties.length
          ) {
            return httpFailure(207)
          }
        } else if (![200, 201, 204].includes(response.status)) return httpFailure(response.status)

        return ActionResult.success(info(response.status, response.headers))
      })
  })

const content = Schema.Struct({ ...metadata.fields, data: Schema.String })

const readData = <S extends Input>(
  service: 'calendar' | 'contacts',
  id: string,
  description: string,
  inputSchema: S,
  command: (input: S['Type']) => DavCommand
) =>
  defineAction({
    id: `fastmail.${id}`,
    description,
    access: 'read',
    inputSchema,
    outputSchema: content,
    execute: ({ integration, input }) =>
      Effect.gen(function* () {
        const response = yield* davRequest(integration, service, command(input))

        if (response.status !== 200) return httpFailure(response.status)

        if (!Schema.is(documentFor(service))(response.body))
          return yield* Effect.fail(invalid('Invalid DAV document'))

        return ActionResult.success({
          ...info(response.status, response.headers),
          data: response.body
        })
      })
  })

const documentFor = (service: 'calendar' | 'contacts') => {
  const kind = service === 'calendar' ? 'VCALENDAR' : 'VCARD'

  return Schema.String.check(
    Schema.makeFilter(value => {
      const text = value.trimEnd()

      return (
        (text.startsWith(`BEGIN:${kind}\r\n`) || text.startsWith(`BEGIN:${kind}\n`)) &&
        text.endsWith(`\nEND:${kind}`)
      )
    })
  )
}

const sync = (service: Service, id: string) =>
  readListing(
    service,
    id,
    'List changes since a DAV syncToken. Omit for initial sync. Item status 404 means removal; 207 means no requested property succeeded.' +
      (service === 'files' ? ' If WebDAV returns HTTP 501, use list_files instead.' : ''),
    closedInput({
      path: resourcePath(service, true),
      syncToken: Schema.optionalKey(Schema.NonEmptyString)
    }),
    ({ path, syncToken }) => ({
      method: 'REPORT',
      path,
      headers: { depth: '0' },
      body: `<d:sync-collection ${namespaces}><d:sync-token>${escapeXml(syncToken ?? '')}</d:sync-token><d:sync-level>1</d:sync-level><d:prop>${properties}</d:prop></d:sync-collection>`
    })
  )

const collectionActions = (service: 'calendar' | 'contacts', collection: string, item: string) => {
  const calendar = service === 'calendar'
  const path = resourcePath(service, true)
  const member = resourcePath(service, false)
  const data = documentFor(service)
  const format = calendar ? 'iCalendar' : 'vCard'
  const type = calendar ? 'text/calendar; charset=utf-8' : 'text/vcard; charset=utf-8'
  const named = closedInput({ path, displayName: Schema.NonEmptyString })

  return [
    readListing(
      service,
      `list_${collection}s`,
      `Discover ${collection} collections. Use the returned URL paths for DAV actions.`,
      noInput,
      () => ({ method: 'PROPFIND', headers: { depth: '1' }, body: collectionInfo(calendar) })
    ),
    sync(service, `sync_${collection}`),
    readListing(
      service,
      `get_${item}s`,
      `Fetch several ${format} documents by their resource paths within one collection.`,
      closedInput({ path, paths: Schema.NonEmptyArray(member) }).check(
        Schema.makeFilter(({ path, paths }) =>
          paths.every(href => href.slice(0, href.lastIndexOf('/') + 1) === path)
        )
      ),
      ({ path, paths }) => {
        const tag = calendar ? 'c:calendar-multiget' : 'a:addressbook-multiget'
        const data = calendar ? '<c:calendar-data/>' : '<a:address-data/>'
        const hrefs = paths.map(href => `<d:href>${escapeXml(href)}</d:href>`).join('')

        const request: DavCommand = {
          method: 'REPORT',
          path,
          body: `<${tag} ${namespaces}><d:prop><d:getetag/>${data}</d:prop>${hrefs}</${tag}>`
        }

        return calendar ? request : { ...request, headers: { depth: '0' } }
      }
    ),
    mutate(
      service,
      `create_${collection}`,
      `Create a ${collection} at a new collection path.`,
      'write',
      named,
      input => {
        const tag = calendar ? 'c:mkcalendar' : 'd:mkcol'

        const resource = calendar
          ? ''
          : '<d:resourcetype><d:collection/><a:addressbook/></d:resourcetype>'

        return {
          method: calendar ? 'MKCALENDAR' : 'MKCOL',
          path: input.path,
          headers: { 'if-none-match': '*' },
          body: `<${tag} ${namespaces}><d:set><d:prop>${resource}<d:displayname>${escapeXml(input.displayName)}</d:displayname></d:prop></d:set></${tag}>`
        }
      }
    ),
    mutate(
      service,
      `rename_${collection}`,
      `Change the display name for a ${collection}.`,
      'write',
      named,
      input => ({
        method: 'PROPPATCH',
        path: input.path,
        body: `<d:propertyupdate ${namespaces}><d:set><d:prop><d:displayname>${escapeXml(input.displayName)}</d:displayname></d:prop></d:set></d:propertyupdate>`
      })
    ),
    mutate(
      service,
      `delete_${collection}`,
      `Delete the entire ${collection} and its contents.`,
      'destructive',
      closedInput({ path }),
      input => ({ method: 'DELETE', path: input.path })
    ),
    readData(
      service,
      `get_${item}`,
      `Get a complete ${format} document and its ETag.`,
      closedInput({ path: member }),
      input => ({ method: 'GET', path: input.path })
    ),
    mutate(
      service,
      `create_${item}`,
      `Create a ${format} document at a new resource path.${calendar ? ' Attendees may receive invitations.' : ''}`,
      calendar ? 'destructive' : 'write',
      closedInput({ path: member, data }),
      input => ({
        method: 'PUT',
        path: input.path,
        headers: { 'content-type': type, 'if-none-match': '*' },
        body: input.data
      })
    ),
    mutate(
      service,
      `update_${item}`,
      `Replace the whole ${format} document using its strong ETag.${calendar ? ' Attendees may be notified.' : ''}`,
      calendar ? 'destructive' : 'write',
      closedInput({ path: member, data, etag: Etag }),
      input => ({
        method: 'PUT',
        path: input.path,
        headers: { 'content-type': type, 'if-match': input.etag },
        body: input.data
      })
    ),
    mutate(
      service,
      `delete_${item}`,
      `Delete the ${format} resource using its strong ETag.`,
      'destructive',
      closedInput({ path: member, etag: Etag }),
      input => ({ method: 'DELETE', path: input.path, headers: { 'if-match': input.etag } })
    )
  ]
}

export const calendarPath = resourcePath('calendar', true)

const utc = Schema.String.check(
  Schema.isPattern(/^\d{8}T\d{6}Z$/u),
  Schema.makeFilter(text => {
    const iso = `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 11)}:${text.slice(11, 13)}:${text.slice(13, 15)}.000Z`
    const date = new Date(iso)

    return Number.isFinite(date.getTime()) && date.toISOString() === iso
  })
)

const range = { path: calendarPath, start: utc, end: utc }

const ordered = Schema.makeFilter(
  (value: { readonly start: string; readonly end: string }) => value.start < value.end
)

const file = resourcePath('files', false)

const folder = resourcePath('files', true)

const entry = Schema.Union([file, folder])

const relocate = (method: 'COPY' | 'MOVE') =>
  mutate(
    'files',
    method === 'MOVE' ? 'move_file' : 'copy_file',
    `${method} a file or directory to a new path without overwriting.`,
    'write',
    closedInput({ path: entry, destination: entry, etag: Schema.optionalKey(Etag) }).check(
      Schema.makeFilter(
        input =>
          input.path !== input.destination &&
          input.path.endsWith('/') === input.destination.endsWith('/')
      )
    ),
    ({ path, destination, etag }) => {
      const headers = { destination: `${servers.files.origin}${destination}`, overwrite: 'F' }

      return { method, path, headers: etag ? { ...headers, 'if-match': etag } : headers }
    }
  )

export const listEvents = readListing(
  'calendar',
  'list_events',
  'Read events overlapping a UTC range (YYYYMMDDTHHMMSSZ), optionally expanding recurring instances.',
  closedInput({ ...range, expand: Schema.optionalKey(Schema.Boolean) }).check(ordered),
  ({ path, start, end, expand }) => {
    const bounds = `start="${start}" end="${end}"`

    const data = expand
      ? `<c:calendar-data><c:expand ${bounds}/></c:calendar-data>`
      : '<c:calendar-data/>'

    return {
      method: 'REPORT',
      path,
      headers: { depth: '1' },
      body: `<c:calendar-query ${namespaces}><d:prop><d:getetag/>${data}</d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range ${bounds}/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`
    }
  }
)

export const fastmailDavActions = [
  ...collectionActions('calendar', 'calendar', 'event'),
  listEvents,
  readData(
    'calendar',
    'get_free_busy',
    'Request iCalendar availability for a UTC range (YYYYMMDDTHHMMSSZ).',
    closedInput(range).check(ordered),
    ({ path, start, end }) => ({
      method: 'REPORT',
      path,
      headers: { depth: '1' },
      body: `<c:free-busy-query ${namespaces}><c:time-range start="${start}" end="${end}"/></c:free-busy-query>`
    })
  ),
  ...collectionActions('contacts', 'carddav_address_book', 'vcard'),
  readListing(
    'contacts',
    'list_vcards',
    'List vCards in a CardDAV address book, optionally filtering by name.',
    closedInput({
      path: resourcePath('contacts', true),
      name: Schema.optionalKey(Schema.NonEmptyString)
    }),
    ({ path, name }) => ({
      method: 'REPORT',
      path,
      headers: { depth: '1' },
      body: `<a:addressbook-query ${namespaces}><d:prop><d:getetag/><a:address-data/></d:prop><a:filter>${name ? `<a:prop-filter name="FN"><a:text-match>${escapeXml(name)}</a:text-match></a:prop-filter>` : ''}</a:filter></a:addressbook-query>`
    })
  ),
  readListing(
    'files',
    'list_files',
    'List a WebDAV directory, starting at / for all available folders.',
    closedInput({ path: Schema.optionalKey(Schema.Union([Schema.Literal('/'), folder])) }),
    ({ path }) => ({
      method: 'PROPFIND',
      path: path ?? '/',
      headers: { depth: '1' },
      body: propfind
    })
  ),
  readListing(
    'files',
    'get_file_metadata',
    'Get file or directory properties.',
    closedInput({ path: entry }),
    ({ path }) => ({ method: 'PROPFIND', path, headers: { depth: '0' }, body: propfind })
  ),
  sync('files', 'sync_files'),
  mutate(
    'files',
    'create_folder',
    'Make a new WebDAV directory.',
    'write',
    closedInput({ path: folder }),
    ({ path }) => ({ method: 'MKCOL', path, headers: { 'if-none-match': '*' } })
  ),
  relocate('COPY'),
  relocate('MOVE'),
  mutate(
    'files',
    'delete_file',
    'Delete a file at its current ETag.',
    'destructive',
    closedInput({ path: file, etag: Etag }),
    ({ path, etag }) => ({ method: 'DELETE', path, headers: { 'if-match': etag } })
  ),
  mutate(
    'files',
    'delete_folder',
    'Recursively delete a directory.',
    'destructive',
    closedInput({ path: folder }),
    ({ path }) => ({ method: 'DELETE', path })
  )
]
