// RFC 5545. Use the calendar codec for folding, escaping and preservation of unedited fields.
import { Clock, Effect, Predicate } from 'effect'
import * as Schema from 'effect/Schema'
import ICAL from 'ical.js'
import { tzlib_get_ical_block, tzlib_get_timezones } from 'timezones-ical-library'
import { defineAction } from '../action.ts'
import { closedInput } from '../closed-input.ts'
import type { ConnectorIntegration } from '../integration.ts'
import { ActionResult } from '../result.ts'
import { singleHeader } from '../transfer-internal.ts'
import { calendarPath, listEvents } from './dav.ts'
import { davRequest, Etag, resourcePath } from './dav-client.ts'
import { httpFailure, invalid } from './shared.ts'

const path = resourcePath('calendar', false)

const iso = (value: string) => {
  if (value.length === 10) return `${value}T00:00:00`

  return value.length === 16 ? `${value}:00` : value
}

const compact = (value: string) => value.replaceAll('-', '').replaceAll(':', '')

const date = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d)?)?$/u),
  Schema.makeFilter(value => {
    const expected = `${iso(value)}.000Z`
    const parsed = new Date(expected)

    return Number.isFinite(parsed.getTime()) && parsed.toISOString() === expected
  })
)

const available = tzlib_get_timezones()

const zones = new Set(Predicate.isString(available) ? [] : available)

const timeZone = Schema.String.check(Schema.makeFilter(zone => zone === 'UTC' || zones.has(zone)))

const when = Schema.Struct({
  start: date,
  end: date,
  timeZone: Schema.optionalKey(timeZone)
}).check(
  Schema.makeFilter(value => {
    const allDay = value.start.length === 10

    return (
      allDay === (value.end.length === 10) &&
      (!allDay || value.timeZone === undefined) &&
      iso(value.start) < iso(value.end)
    )
  })
)

const email = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+$/u))

const meeting = Schema.Struct({
  organizer: email,
  attendees: Schema.Array(email).check(Schema.isUnique(), Schema.isBetweenLength(1, 100))
})

const recurrence = Schema.Struct({
  frequency: Schema.Literals(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']),
  interval: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 999 }))),
  count: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 10000 }))),
  weekdays: Schema.optionalKey(
    Schema.Array(Schema.Literals(['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'])).check(
      Schema.isUnique(),
      Schema.isMinLength(1)
    )
  )
})

const text = Schema.String.check(Schema.isPattern(/^[^\x00-\x08\x0b-\x1f\x7f]*$/u))

const summary = text.check(Schema.isNonEmpty())

const fields = {
  description: Schema.optionalKey(text),
  location: Schema.optionalKey(text),
  meeting: Schema.optionalKey(meeting),
  recurrence: Schema.optionalKey(Schema.NullOr(recurrence)),
  reminderMinutes: Schema.optionalKey(
    Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 525600 })))
  )
}

const patch = Schema.Struct({
  ...fields,
  summary: Schema.optionalKey(summary),
  when: Schema.optionalKey(when)
}).check(Schema.makeFilter(input => Object.keys(input).length > 0))

export const FastmailCalendarEvent = Schema.Struct({
  path: Schema.String,
  etag: Schema.optional(Schema.String),
  uid: Schema.NonEmptyString,
  summary: Schema.String,
  description: Schema.optional(Schema.String),
  location: Schema.optional(Schema.String),
  start: Schema.String,
  end: Schema.optional(Schema.String),
  timeZone: Schema.optional(Schema.String),
  endTimeZone: Schema.optional(Schema.String),
  allDay: Schema.Boolean,
  recurrenceRule: Schema.optional(Schema.String),
  recurrenceId: Schema.optional(Schema.String),
  organizer: Schema.optional(Schema.String),
  attendees: Schema.Array(Schema.String),
  reminders: Schema.Array(Schema.String)
})

const textValue = (event: ICAL.Component, key: string) =>
  event.getFirstPropertyValue(key)?.toString()

const address = (value: string) => value.replace(/^mailto:/iu, '')

const parse = (data: string) => {
  const calendar = ICAL.Component.fromString(data)

  if (calendar.name !== 'vcalendar' || !calendar.getAllSubcomponents('vevent').length)
    throw new Error('Expected calendar events')

  return calendar
}

const eventDetails = (data: string, path: string, etag: string | undefined) =>
  Effect.try({
    try: () =>
      parse(data)
        .getAllSubcomponents('vevent')
        .map((event): typeof FastmailCalendarEvent.Type => {
          const uid = textValue(event, 'uid')
          const start = event.getFirstPropertyValue('dtstart')

          if (!uid || !(start instanceof ICAL.Time)) throw new Error('Missing UID or start')
          const organizer = textValue(event, 'organizer')

          const zone = (name: string) =>
            event.getFirstProperty(name)?.getFirstParameter('tzid') ??
            (textValue(event, name)?.endsWith('Z') ? 'UTC' : undefined)

          return {
            path,
            etag,
            uid,
            summary: textValue(event, 'summary') ?? '',
            description: textValue(event, 'description'),
            location: textValue(event, 'location'),
            start: start.toString(),
            end: textValue(event, 'dtend') ?? new ICAL.Event(event).endDate.toString(),
            allDay: start.isDate,
            timeZone: zone('dtstart'),
            endTimeZone: event.hasProperty('dtend') ? zone('dtend') : zone('dtstart'),
            recurrenceRule: textValue(event, 'rrule'),
            recurrenceId: textValue(event, 'recurrence-id'),
            organizer: organizer ? address(organizer) : undefined,
            attendees: event
              .getAllProperties('attendee')
              .map(prop => address(prop.getFirstValue()?.toString() ?? '')),
            reminders: event
              .getAllSubcomponents('valarm')
              .flatMap(alarm => textValue(alarm, 'trigger') ?? [])
          }
        }),
    catch: () => invalid('Invalid Fastmail calendar event')
  })

const setTime = (calendar: ICAL.Component, event: ICAL.Component, value: typeof when.Type) => {
  const zone = value.timeZone ?? 'UTC'
  const allDay = value.start.length === 10

  if (
    zone !== 'UTC' &&
    !calendar
      .getAllSubcomponents('vtimezone')
      .some(component => textValue(component, 'tzid') === zone)
  ) {
    const block = tzlib_get_ical_block(zone)

    if (Predicate.isString(block) || !block[0]) throw new Error('Unknown zone')
    const component = ICAL.Component.fromString(block[0])
    // The timezone library can use a canonical alias for the requested IANA name.
    component.updatePropertyWithValue('tzid', zone)
    component.updatePropertyWithValue('x-lic-location', zone)
    calendar.addSubcomponent(component)
  }

  event.removeAllProperties('duration')

  const set = (key: string, date: string) => {
    const parameter = allDay ? ';VALUE=DATE' : zone === 'UTC' ? '' : `;TZID=${zone}`
    const time = allDay ? compact(date) : compact(iso(date)) + (zone === 'UTC' ? 'Z' : '')
    event.removeAllProperties(key)
    event.addProperty(ICAL.Property.fromString(`${key.toUpperCase()}${parameter}:${time}`))
  }

  set('dtstart', value.start)
  set('dtend', value.end)
}

const edit = (
  calendar: ICAL.Component,
  event: ICAL.Component,
  input: typeof patch.Type,
  now: number
) => {
  event.removeAllProperties('dtstamp')
  event.addProperty(
    ICAL.Property.fromString(`DTSTAMP:${compact(new Date(now).toISOString().slice(0, 19))}Z`)
  )

  for (const key of ['summary', 'description', 'location'] as const) {
    if (input[key] !== undefined) event.updatePropertyWithValue(key, input[key])
  }

  if (input.when) {
    // RFC 5545 §3.3.10: a DATE needs a DATE limit. Structured timed starts
    // are UTC or zoned, so a retained UNTIL must be a UTC date-time.
    if (input.recurrence === undefined) {
      const rule = event.getFirstPropertyValue('rrule')

      if (rule instanceof ICAL.Recur && rule.until) {
        const allDay = input.when.start.length === 10

        if (rule.until.isDate !== allDay || (!allDay && !rule.until.toString().endsWith('Z')))
          throw new Error('Replace or clear the incompatible recurrence')
      }
    }

    setTime(calendar, event, input.when)
  }

  if (input.meeting) {
    const current = textValue(event, 'organizer')

    if (current && address(current).toLowerCase() !== input.meeting.organizer.toLowerCase())
      throw new Error('Organizer changed')

    if (!current) event.addPropertyWithValue('organizer', `mailto:${input.meeting.organizer}`)
    const previous = event.getAllProperties('attendee')
    event.removeAllProperties('attendee')

    for (const recipient of input.meeting.attendees) {
      const existing = previous.find(
        prop =>
          prop.getFirstValue()?.toString().toLowerCase() === `mailto:${recipient.toLowerCase()}`
      )

      if (existing) event.addProperty(existing)
      else
        event.addPropertyWithValue('attendee', `mailto:${recipient}`).setParameter('rsvp', 'TRUE')
    }
  }

  if (input.recurrence !== undefined) {
    event.removeAllProperties('rrule')

    if (input.recurrence) {
      const rule = input.recurrence
      let rrule = `FREQ=${rule.frequency};INTERVAL=${rule.interval ?? 1}`

      if (rule.count) rrule += `;COUNT=${rule.count}`

      if (rule.weekdays) rrule += `;BYDAY=${rule.weekdays.join(',')}`
      event.addPropertyWithValue('rrule', ICAL.Recur.fromString(rrule))
    }
  }

  if (input.reminderMinutes !== undefined) {
    event.removeAllSubcomponents('valarm')

    if (input.reminderMinutes !== null) {
      const alarm = new ICAL.Component('valarm')
      alarm.addPropertyWithValue('action', 'DISPLAY')
      alarm.addPropertyWithValue('description', textValue(event, 'summary') ?? 'Reminder')
      alarm.addProperty(ICAL.Property.fromString(`TRIGGER:-PT${input.reminderMinutes}M`))
      event.addSubcomponent(alarm)
    }
  }

  return `${calendar.toString()}\r\n`
}

const writeResult = Schema.Struct({
  path,
  uid: Schema.NonEmptyString,
  etag: Schema.optional(Schema.String)
})

const put = (
  integration: ConnectorIntegration,
  path: string,
  uid: string,
  body: string,
  etag?: string
) =>
  Effect.gen(function* () {
    const response = yield* davRequest(integration, 'calendar', {
      method: 'PUT',
      path,
      body,
      headers: {
        'content-type': 'text/calendar; charset=utf-8',
        [etag ? 'if-match' : 'if-none-match']: etag ?? '*'
      }
    })

    if (![200, 201, 204].includes(response.status)) return httpFailure(response.status)

    return ActionResult.success({ path, uid, etag: singleHeader(response.headers, 'etag') })
  })

export const fastmailCalendarCreateEventAction = defineAction({
  id: 'fastmail.calendar_create_event',
  access: 'destructive',
  description:
    'Create an event under a calendar path. Use YYYY-MM-DD dates (end exclusive) or local YYYY-MM-DDTHH:mm times with an IANA timeZone (default UTC). Attendees may receive invitations.',
  inputSchema: closedInput({ path: calendarPath, summary, when, ...fields }),
  outputSchema: writeResult,
  execute: ({ integration, input }) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis

      const { uid, body } = yield* Effect.try({
        try: () => {
          const uid = crypto.randomUUID()
          const calendar = new ICAL.Component('vcalendar')
          calendar.addPropertyWithValue('version', '2.0')
          calendar.addPropertyWithValue('prodid', '-//Yolk SDK//Fastmail//EN')
          const event = new ICAL.Component('vevent')
          event.addPropertyWithValue('uid', uid)
          calendar.addSubcomponent(event)

          return { uid, body: edit(calendar, event, input, now) }
        },
        catch: () => invalid('Cannot encode calendar event')
      })

      return yield* put(integration, `${input.path}${uid}.ics`, uid, body)
    })
})

export const fastmailCalendarUpdateEventAction = defineAction({
  id: 'fastmail.calendar_update_event',
  access: 'destructive',
  description:
    'Patch an event by path and strong etag. Omitted fields are preserved. meeting replaces attendees; reminderMinutes replaces alarms. Null clears reminder or recurrence. Attendees may be notified.',
  inputSchema: closedInput({ path, etag: Etag, changes: patch }),
  outputSchema: writeResult,
  execute: ({ integration, input }) =>
    Effect.gen(function* () {
      const response = yield* davRequest(integration, 'calendar', {
        method: 'GET',
        path: input.path,
        headers: { 'if-match': input.etag }
      })

      if (response.status !== 200) return httpFailure(response.status)

      if (singleHeader(response.headers, 'etag') !== input.etag) return httpFailure(412)
      const now = yield* Clock.currentTimeMillis

      const { uid, body } = yield* Effect.try({
        try: () => {
          const calendar = parse(response.body)
          const events = calendar.getAllSubcomponents('vevent')
          const event = events[0]

          if (
            !event ||
            events.length !== 1 ||
            event.hasProperty('recurrence-id') ||
            event.hasProperty('exdate') ||
            event.hasProperty('rdate')
          )
            throw new Error('Complex series')
          const uid = textValue(event, 'uid')
          const sequence = Number(textValue(event, 'sequence') ?? 0)

          if (!uid || !Number.isSafeInteger(sequence)) throw new Error('Invalid event')
          event.updatePropertyWithValue('sequence', sequence + 1)

          return { uid, body: edit(calendar, event, input.changes, now) }
        },
        catch: () =>
          invalid('Cannot patch event. Use get_event and update_event for complex series.')
      })

      return yield* put(integration, input.path, uid, body, input.etag)
    })
})

const events = Schema.Struct({ events: Schema.Array(FastmailCalendarEvent) })

export const calendarActions = [
  fastmailCalendarCreateEventAction,
  fastmailCalendarUpdateEventAction,
  defineAction({
    id: 'fastmail.calendar_get_event',
    access: 'read',
    description: 'Get structured calendar details, recurrence exceptions and ETag by event path.',
    inputSchema: closedInput({ path }),
    outputSchema: events,
    execute: ({ integration, input }) =>
      Effect.gen(function* () {
        const response = yield* davRequest(integration, 'calendar', {
          method: 'GET',
          path: input.path
        })

        if (response.status !== 200) return httpFailure(response.status)

        return ActionResult.success({
          events: yield* eventDetails(
            response.body,
            input.path,
            singleHeader(response.headers, 'etag')
          )
        })
      })
  }),
  defineAction({
    id: 'fastmail.calendar_list_events',
    access: 'read',
    description:
      'List structured events between UTC start and end (YYYYMMDDTHHMMSSZ). Set expand to include recurring instances.',
    inputSchema: listEvents.inputSchema,
    outputSchema: events,
    execute: ({ integration, input }) =>
      Effect.gen(function* () {
        const result = yield* listEvents.executeTyped({ integration, input })

        if (Predicate.isTagged(result, 'Failure')) return result
        const values: (typeof FastmailCalendarEvent.Type)[] = []

        for (const item of result.value.items) {
          if (item.status !== 200 || !item.calendarData)
            return yield* Effect.fail(invalid('Incomplete calendar listing'))
          values.push(...(yield* eventDetails(item.calendarData, item.path, item.etag)))
        }

        return ActionResult.success({ events: values })
      })
  })
]
