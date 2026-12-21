import { Effect } from 'effect'
import * as Schema from 'effect/Schema'
import { SaxesParser } from 'saxes'
import { invalidResponse } from './shared.ts'

export const dav = 'DAV:'

export const cal = 'urn:ietf:params:xml:ns:caldav'

export const card = 'urn:ietf:params:xml:ns:carddav'

export const namespaces = `xmlns:d="${dav}" xmlns:c="${cal}" xmlns:a="${card}"`

export const escapeXml = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')

export const FastmailDavListing = Schema.Struct({
  syncToken: Schema.optional(Schema.String),
  items: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      status: Schema.Int,
      collection: Schema.Boolean,
      displayName: Schema.optional(Schema.String),
      description: Schema.optional(Schema.String),
      calendarTimezone: Schema.optional(Schema.String),
      calendarComponents: Schema.optional(Schema.Array(Schema.String)),
      etag: Schema.optional(Schema.String),
      contentType: Schema.optional(Schema.String),
      size: Schema.optional(Schema.Int),
      lastModified: Schema.optional(Schema.String),
      syncToken: Schema.optional(Schema.String),
      calendar: Schema.Boolean,
      addressBook: Schema.Boolean,
      calendarData: Schema.optional(Schema.String),
      addressData: Schema.optional(Schema.String),
      failedProperties: Schema.Array(Schema.String)
    })
  )
})

interface Element {
  readonly uri: string
  readonly local: string
  readonly name?: string | undefined
  readonly children: Element[]
  text: string
}

// Match expanded names, never server-selected prefixes. The host bounds the HTTP body.
const parse = (xml: string) => {
  const parser = new SaxesParser({ xmlns: true })
  const document: Element = { uri: '', local: '', children: [], text: '' }
  const stack = [document]
  const current = () => stack.at(-1) ?? document

  const append = (text: string) => {
    current().text += text
  }

  parser.on('doctype', () => {
    throw new Error('Unexpected DTD')
  })
  parser.on('opentag', ({ uri, local, attributes }) => {
    if (stack.length > 64) throw new Error('DAV XML too deep')
    const element = { uri, local, name: attributes.name?.value, children: [], text: '' }
    current().children.push(element)
    stack.push(element)
  })
  parser.on('text', append)
  parser.on('cdata', append)
  parser.on('closetag', () => {
    stack.pop()
  })
  parser.write(xml).close()
  const root = document.children[0]

  if (!root || root.uri !== dav || root.local !== 'multistatus')
    throw new Error('Expected multistatus')

  return root
}

const children = (node: Element, local: string, uri = dav) =>
  node.children.filter(child => child.uri === uri && child.local === local)

const child = (node: Element, local: string, uri = dav) => children(node, local, uri)[0]

const statusOf = (node: Element) => {
  const match = /^HTTP\/\d(?:\.\d)? ([1-5]\d\d)(?: |$)/u.exec(
    child(node, 'status')?.text.trim() ?? ''
  )

  if (!match) throw new Error('Missing DAV status')

  return Number(match[1])
}

export const listing = (xml: string, origin: string, validPath: (path: string) => boolean) =>
  Effect.try({
    try: () => {
      const root = parse(xml)
      const syncToken = child(root, 'sync-token')?.text

      const items = children(root, 'response').map(response => {
        const href = child(response, 'href')?.text.trim() ?? ''
        const path = href.startsWith(`${origin}/`) ? href.slice(origin.length) : href

        if (!validPath(path)) throw new Error('Unexpected DAV href')
        const blocks = children(response, 'propstat')
        const failedProperties: string[] = []
        const props: Element = { uri: dav, local: 'prop', children: [], text: '' }
        let success = false

        for (const block of blocks) {
          const prop = child(block, 'prop')

          if (!prop) throw new Error('Missing DAV properties')

          if (statusOf(block) === 200) {
            props.children.push(...prop.children)
            success = true
          } else failedProperties.push(...prop.children.map(p => p.local))
        }

        // RFC 6578: only a resource status can signal deletion. Property failures
        // (including a missing optional property) stay inside the multistatus.
        if (blocks.length && child(response, 'status')) throw new Error('Mixed DAV statuses')
        const status = blocks.length ? (success ? 200 : 207) : statusOf(response)
        const types = child(props, 'resourcetype') ?? props
        const size = child(props, 'getcontentlength')?.text
        const displayName = child(props, 'displayname')?.text
        const components = child(props, 'supported-calendar-component-set', cal)
        const etag = child(props, 'getetag')?.text
        const contentType = child(props, 'getcontenttype')?.text
        const lastModified = child(props, 'getlastmodified')?.text
        const token = child(props, 'sync-token')?.text
        const calendarData = child(props, 'calendar-data', cal)?.text
        const addressData = child(props, 'address-data', card)?.text

        return {
          path,
          status,
          failedProperties,
          collection: !!child(types, 'collection'),
          calendar: !!child(types, 'calendar', cal),
          addressBook: !!child(types, 'addressbook', card),
          size:
            size && /^\d+$/u.test(size) && Number.isSafeInteger(Number(size))
              ? Number(size)
              : undefined,
          displayName,
          description:
            child(props, 'calendar-description', cal)?.text ??
            child(props, 'addressbook-description', card)?.text,
          calendarTimezone: child(props, 'calendar-timezone', cal)?.text,
          calendarComponents: components
            ? children(components, 'comp', cal).flatMap(comp => (comp.name ? [comp.name] : []))
            : undefined,
          etag,
          contentType,
          lastModified,
          syncToken: token,
          calendarData,
          addressData
        }
      })

      return { syncToken, items }
    },
    catch: () => invalidResponse('Invalid Fastmail DAV multistatus')
  })
