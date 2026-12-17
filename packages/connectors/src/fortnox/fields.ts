// Internal Fortnox field building blocks shared by every resource module. Not re-exported from
// the `@yolk-sdk/connectors/fortnox` barrel: public schemas are the resource Classes built here.
import * as Schema from 'effect/Schema'

export { closedInput } from '../closed-input.ts'

export const NonEmptyString = Schema.Trimmed.check(Schema.isNonEmpty())

// Reject dot segments and malformed UTF-16 before encoding identifiers into URL paths.
// The `u` flag keeps the pattern exportable to JSON Schema; the positive BMP class keeps the
// pre-`u` acceptance exactly (no controls, DEL, surrogates or astral characters).
export const Identifier = NonEmptyString.check(
  Schema.isPattern(/^(?!\.{1,2}$)[\u0020-\u007e\u0080-\ud7ff\ue000-\uffff]+$/u)
)

export const OptionalString = Schema.optional(Schema.String)

export const OptionalNonEmptyString = Schema.optional(NonEmptyString)

export const OptionalBoolean = Schema.optional(Schema.Boolean)

export const OptionalNumber = Schema.optional(Schema.Finite)

export const OptionalInt = Schema.optional(Schema.Int)

// Fortnox uses JSON null for unset response fields. Preserve null; do not require omission.
export const NullableString = Schema.optional(Schema.NullOr(Schema.String))

export const NullableNumber = Schema.optional(Schema.NullOr(Schema.Finite))

export const NullableBoolean = Schema.optional(Schema.NullOr(Schema.Boolean))

export const NullableInt = Schema.optional(Schema.NullOr(Schema.Int))

// Fortnox bookkeeping account numbers are four digits.
export const AccountNumber = Schema.Int.check(Schema.isBetween({ minimum: 1000, maximum: 9999 }))

const isCalendarDate = (value: string) => {
  const date = new Date(`${value}T00:00:00Z`)

  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

// Fortnox dates are `YYYY-MM-DD` (formats guide,
// https://www.fortnox.se/developer/guides-and-good-to-know/formats-and-encoding); real calendar
// dates only, so `2026-02-30` fails before any request.
export const CalendarDate = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u),
  Schema.makeFilter(value => (isCalendarDate(value) ? true : 'Expected a real calendar date'))
)

// Fortnox searches ignore case (ILIKE, parameters guide), so voucher series codes compare
// case-insensitively.
export const sameVoucherSeries = (left: string, right: string) =>
  left.toUpperCase() === right.toUpperCase()

export const optionalMaxLength = (maxLength: number) =>
  Schema.optional(Schema.String.check(Schema.isMaxLength(maxLength)))

export const PaginationFields = {
  page: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))),
  lastModified: Schema.optional(NonEmptyString)
}
