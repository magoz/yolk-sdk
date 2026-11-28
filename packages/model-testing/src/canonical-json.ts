import { Predicate, type Schema } from 'effect'

const isJsonObject = (value: Schema.Json): value is Schema.JsonObject =>
  value !== null && !Array.isArray(value) && Predicate.isObject(value)

/** A JSON value with object keys sorted at every depth, so equal values serialize equally. */
export const canonicalJson = (value: Schema.Json): string => {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`

  if (isJsonObject(value)) {
    return `{${Object.entries(value)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
      .join(',')}}`
  }

  return JSON.stringify(value)
}
