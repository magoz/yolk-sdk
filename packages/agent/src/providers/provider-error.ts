import { Option, Predicate } from 'effect'
import * as Schema from 'effect/Schema'
import {
  ProviderErrorInfo,
  type AgentErrorCode,
  type ProviderFailureKind,
  type ProviderStreamDiagnostics
} from '@yolk-sdk/agent/protocol'

type HeaderMap = Readonly<Record<string, string>>

type ProviderFailureInput = {
  readonly provider: string
  readonly status?: number | undefined
  readonly headers?: HeaderMap
  readonly body?: string
  readonly message?: string
  readonly providerCode?: string | undefined
  /**
   * Further structured codes, in order, consulted when `providerCode` names no kind: Anthropic
   * reports the specific `details.error_code` as `providerCode` and classifies from `error.type`.
   * They are never reported.
   */
  readonly kindCodes?: ReadonlyArray<string>
  /**
   * Request values the provider may echo back in its error text (the requested model id, the
   * Gateway's `param.modelId`). They are removed from `message` and the decoded `body` before the
   * text fallback, so a model id containing words such as "overload" or "rate_limit" never decides
   * the failure kind. Values shorter than three characters are ignored.
   */
  readonly echoedValues?: ReadonlyArray<string>
  readonly fallbackKind?: ProviderFailureKind | undefined
  /** Quota reset already parsed by the vendor adapter; see `ProviderErrorInfo.quotaResetsAtMs`. */
  readonly quotaResetsAtMs?: number
  /** Current time for HTTP-date `Retry-After` values; defaults to `Date.now()`. */
  readonly nowMs?: number
}

type ProviderErrorInfoInput = {
  readonly provider: string
  readonly kind: ProviderFailureKind
  readonly limit?: ProviderErrorInfo['limit']
  readonly status?: number
  readonly providerCode?: string
  readonly retryAfterMs?: number | undefined
  readonly quotaResetsAtMs?: number
  readonly stream?: ProviderStreamDiagnostics
}

export type ProviderLlmErrorCause = Extract<
  AgentErrorCode,
  'provider_error' | 'rate_limit' | 'overloaded' | 'context_overflow' | 'invalid_response'
>

const numericDelayMs = (value: number) =>
  Number.isFinite(value) && value >= 0 ? Math.floor(value) : undefined

const headerValue = (headers: HeaderMap, name: string) => {
  const lowerName = name.toLowerCase()

  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lowerName) {
      return value
    }
  }

  return undefined
}

export const parseRetryAfterMs = (value: string | undefined) => {
  if (value === undefined || value.trim() === '') {
    return undefined
  }

  return numericDelayMs(Number(value.trim()))
}

/** `Retry-After` as delta-seconds or an HTTP-date relative to `nowMs` (default `Date.now()`). */
export const parseRetryAfter = (value: string | undefined, nowMs?: number) => {
  if (value === undefined) {
    return undefined
  }

  const trimmed = value.trim()

  if (!trimmed) return undefined
  const seconds = Number(trimmed)
  const secondsDelay = numericDelayMs(seconds * 1000)

  if (secondsDelay !== undefined) {
    return secondsDelay
  }

  const timestamp = Date.parse(trimmed)

  if (Number.isNaN(timestamp)) {
    return undefined
  }

  return numericDelayMs(timestamp - (nowMs ?? Date.now()))
}

export const retryAfterMsFromHeaders = (headers: HeaderMap | undefined, nowMs?: number) => {
  if (headers === undefined) {
    return undefined
  }

  return (
    parseRetryAfterMs(headerValue(headers, 'retry-after-ms')) ??
    parseRetryAfter(headerValue(headers, 'retry-after'), nowMs)
  )
}

const kindFromStatus = (status: number | undefined): ProviderFailureKind | undefined => {
  if (status === undefined) {
    return undefined
  }

  if (status === 429) {
    return 'rate_limit'
  }

  if (status === 529) {
    return 'overloaded'
  }

  if (status === 413) {
    return 'context_overflow'
  }

  if (status === 401 || status === 403) {
    return 'auth'
  }

  // A request timeout: the request never got an answer, so it is a transport failure.
  if (status === 408) {
    return 'network'
  }

  if (status >= 500) {
    return 'server_error'
  }

  return undefined
}

/**
 * The request values an error envelope's `param` echoes: the string fields of an object (the
 * Gateway's `{ modelId }`). A string `param` (OpenAI `'input'`, `'messages'`) names the rejected
 * parameter, not a value the request sent, so it echoes nothing; so does anything else.
 */
export const echoedParamValues = (param: unknown): ReadonlyArray<string> =>
  Predicate.isObject(param) ? Object.values(param).filter(Predicate.isString) : []

/** Shorter echoed values could match inside ordinary words, so they are never removed. */
const minEchoedValueLength = 3

const JsonFromString = Schema.fromJsonString(Schema.Json)

/** Only the head of an error body is scanned: a body is classified, never fully read as text. */
const maxScannedBodyLength = 64 * 1024

/** Deeper JSON bodies are scanned as raw text, so decoding and `jsonStrings` stay shallow. */
const maxJsonDepth = 32

/**
 * Whether the JSON text nests arrays and objects at most `maxDepth` deep, checked in one pass
 * without recursion (brackets inside strings do not count), before anything recursive reads it.
 */
const jsonNestsWithin = (text: string, maxDepth: number): boolean => {
  let depth = 0
  let inString = false
  let escaped = false

  for (const char of text) {
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (char === '\\') {
        escaped = true
      } else if (char === '"') {
        inString = false
      }
    } else if (char === '"') {
      inString = true
    } else if (char === '{' || char === '[') {
      depth += 1

      if (depth > maxDepth) {
        return false
      }
    } else if (char === '}' || char === ']') {
      depth -= 1
    }
  }

  return true
}

const isJsonArray = (value: Schema.JsonArray | Schema.JsonObject): value is Schema.JsonArray =>
  Array.isArray(value)

/**
 * The string values of a decoded JSON body (its keys and the `param` subtree, which holds request
 * values, left out), so echoed values compare against decoded text, never JSON escapes. Its
 * recursion is bounded by `maxJsonDepth`: `bodyStrings` decodes only bodies that nest within it.
 */
const jsonStrings = (value: Schema.Json): ReadonlyArray<string> => {
  if (Predicate.isString(value)) {
    return [value]
  }

  if (value === null || Predicate.isNumber(value) || Predicate.isBoolean(value)) {
    return []
  }

  if (isJsonArray(value)) {
    return value.flatMap(item => jsonStrings(item))
  }

  return Object.entries(value).flatMap(([key, field]) =>
    key === 'param' ? [] : jsonStrings(field)
  )
}

/**
 * A JSON body as its decoded strings; any other body, one longer than `maxScannedBodyLength`, or
 * one nested deeper than `maxJsonDepth`, as the raw text of its head.
 */
const bodyStrings = (body: string): ReadonlyArray<string> => {
  const head = body.slice(0, maxScannedBodyLength)
  // JSON that is cut off or malformed still has its fields between quotes.
  const raw = /^\s*[[{]/.test(head) ? head.split(/(?<!\\)"/) : [head]

  if (head.length < body.length || !jsonNestsWithin(head, maxJsonDepth)) {
    return raw
  }

  return Option.match(Schema.decodeUnknownOption(JsonFromString)(head), {
    onNone: () => raw,
    onSome: jsonStrings
  })
}

const fieldSeparator = '\0'

/** The free texts of a failure, one per field, lower-cased, every echoed request value removed. */
const scannedTexts = (input: ProviderFailureInput): ReadonlyArray<string> =>
  (input.echoedValues ?? [])
    .reduce(
      (text, value) => {
        const echoed = value.trim().toLowerCase()

        return echoed.length < minEchoedValueLength ? text : text.replaceAll(echoed, ' ')
      },
      [
        ...(input.message === undefined ? [] : [input.message]),
        ...(input.body === undefined ? [] : bodyStrings(input.body))
      ]
        .join(fieldSeparator)
        .toLowerCase()
    )
    .split(fieldSeparator)

const kindFromSignal = (signal: string): ProviderFailureKind | undefined => {
  if (
    signal.includes('rate_limit') ||
    signal.includes('rate limit') ||
    signal.includes('too_many_requests') ||
    signal.includes('too many request')
  ) {
    return 'rate_limit'
  }

  if (
    signal.includes('overloaded_error') ||
    signal.includes('overloaded') ||
    signal.includes('overload') ||
    signal.includes('service unavailable')
  ) {
    return 'overloaded'
  }

  if (
    signal.includes('context_length') ||
    signal.includes('context length') ||
    signal.includes('context_window_exceeded') ||
    signal.includes('exceeds the context window') ||
    signal.includes('context window exceeded') ||
    signal.includes('context_overflow') ||
    signal.includes('context overflow') ||
    signal.includes('prompt is too long') ||
    signal.includes('input is too long') ||
    signal.includes('too many tokens') ||
    signal.includes('input_length_error') ||
    /input (?:token count|length).{0,80}exceeds (?:the )?maximum/.test(signal) ||
    /input tokens exceeds? the model(?:'s)? context limit/.test(signal) ||
    /too large for the model['’]s configured input limit/.test(signal) ||
    signal.includes('exceeded this model context window limit') ||
    signal.includes('number of input tokens exceeds maximum length')
  ) {
    return 'context_overflow'
  }

  return undefined
}

export const providerFailureRetryable = (kind: ProviderFailureKind) => {
  switch (kind) {
    case 'rate_limit':
    case 'overloaded':
    case 'server_error':
    case 'network':
    case 'stream':
      return true
    case 'auth':
    case 'context_overflow':
    case 'invalid_response':
    case 'unknown':
      return false
  }
}

/**
 * HTTP 429 is always `rate_limit`: a token quota's text ("too many tokens") is no context
 * overflow, and compacting cannot fix it. Otherwise classify from structured fields first: the
 * vendor's `providerCode` (`error.type`/`code`), then its `kindCodes`, when one names a kind, then
 * the HTTP status. Free text (`message`, `body`, echoed request values removed) is the fallback
 * when no status exists (stream error events), and otherwise only refines the status: it may name
 * a non-retryable kind (an Anthropic 400 "prompt is too long" is `context_overflow`) or a more
 * specific retryable one for a retryable status (a 503 "service unavailable" is `overloaded`), but
 * never makes a failure retryable that its status (a 404 model error, a 401) leaves non-retryable.
 */
export const providerFailureKind = (input: ProviderFailureInput): ProviderFailureKind => {
  if (input.status === 429) return 'rate_limit'

  for (const code of [input.providerCode, ...(input.kindCodes ?? [])]) {
    const fromCode = code === undefined ? undefined : kindFromSignal(code.toLowerCase())

    if (fromCode !== undefined) {
      return fromCode
    }
  }

  const fromStatus = kindFromStatus(input.status)
  const fromText = kindFromSignal(scannedTexts(input).join(' '))

  if (
    input.status === 400 ||
    input.status === 413 ||
    input.status === 422 ||
    input.status === undefined
  ) {
    if (requestLimit(input) !== undefined) return 'context_overflow'
  }

  if (
    fromText !== undefined &&
    (input.status === undefined ||
      !providerFailureRetryable(fromText) ||
      (fromStatus !== undefined && providerFailureRetryable(fromStatus)))
  ) {
    return fromText
  }

  return fromStatus ?? input.fallbackKind ?? 'unknown'
}

export const providerFailureCause = (kind: ProviderFailureKind): ProviderLlmErrorCause => {
  switch (kind) {
    case 'rate_limit':
      return 'rate_limit'
    case 'overloaded':
      return 'overloaded'
    case 'context_overflow':
      return 'context_overflow'
    case 'invalid_response':
      return 'invalid_response'
    case 'auth':
    case 'network':
    case 'server_error':
    case 'stream':
    case 'unknown':
      return 'provider_error'
  }
}

type ProviderErrorInfoFields = {
  provider: ProviderErrorInfoInput['provider']
  kind: ProviderErrorInfoInput['kind']
  limit?: Exclude<ProviderErrorInfo['limit'], undefined>
  status?: Exclude<ProviderErrorInfoInput['status'], undefined>
  providerCode?: Exclude<ProviderErrorInfoInput['providerCode'], undefined>
  retryAfterMs?: Exclude<ProviderErrorInfoInput['retryAfterMs'], undefined> | undefined
  quotaResetsAtMs?: Exclude<ProviderErrorInfoInput['quotaResetsAtMs'], undefined>
  stream?: Exclude<ProviderErrorInfoInput['stream'], undefined>
}

export const providerErrorInfo = (input: ProviderErrorInfoInput) =>
  ProviderErrorInfo.make(
    (() => {
      const fields: ProviderErrorInfoFields = {
        provider: input.provider,
        kind: input.kind
      }

      if (input.limit !== undefined) fields.limit = input.limit

      if (input.status !== undefined) {
        fields.status = input.status
      }

      if (input.providerCode !== undefined) {
        fields.providerCode = input.providerCode
      }

      if (input.retryAfterMs !== undefined) {
        fields.retryAfterMs = input.retryAfterMs
      }

      if (input.quotaResetsAtMs !== undefined) {
        fields.quotaResetsAtMs = input.quotaResetsAtMs
      }

      if (input.stream !== undefined) {
        fields.stream = input.stream
      }

      return fields
    })()
  )

const mediaLimits = [
  /too many (?:images|audio files|videos|pdf pages|media)/,
  /number of (?:images|audio files|videos) exceeds/,
  /maximum of \d+ (?:images|audio files|videos|pdf pages)/,
  /\b(?:images?|audio|videos?|pdf)\b.{0,60}(?:too large|too long|exceed)/,
  // "Image size must be less than 5 MB". Needs a measure of the media itself and a number, so a
  // rule about an image's URL or another field does not match.
  /\b(?:image|audio|video|pdf) (?:file )?(?:size|dimensions?|width|height|length|duration)\b.{0,40}must be (?:less|smaller|shorter|at most|under|below|no (?:more|larger|longer))\b\D{0,20}\d/
]

/**
 * Whether a sentence names a media limit or, although it mentions media, the token limit. Each
 * field is read on its own, so tokens in one cannot hide a media limit in another.
 */
const mediaSentence = (texts: ReadonlyArray<string>) => {
  const sentences = texts
    .flatMap(text => text.replace(/\s+/g, ' ').split(/;|\.(?!\d)/))
    .filter(sentence => mediaLimits.some(pattern => pattern.test(sentence)))

  if (sentences.length === 0) return undefined

  return sentences.every(sentence => /token|context (?:window|length)/.test(sentence))
    ? 'token_limit'
    : 'media_limit'
}

/** Which request limit a code or the text names. Shrinking the text cannot fix a media limit. */
const requestLimit = (input: ProviderFailureInput) => {
  const codes = [input.providerCode, ...(input.kindCodes ?? [])].flatMap(code =>
    code === undefined ? [] : [code.toLowerCase().replaceAll('_', ' ')]
  )

  const texts = [...codes, ...scannedTexts(input)]
  const media = mediaSentence(texts)

  if (media !== undefined) return media

  if (
    /request body too large|payload too large|request exceeds the maximum size|request_too_large|request too large/.test(
      texts.join('; ')
    )
  )
    return 'payload_too_large'

  return undefined
}

export const classifyProviderFailure = (input: ProviderFailureInput) => {
  const kind = providerFailureKind(input)

  return providerErrorInfo(
    (() => {
      const fields: ProviderErrorInfoFields = {
        provider: input.provider,
        kind
      }

      if (input.status !== undefined) {
        fields.status = input.status
      }

      if (input.providerCode !== undefined) {
        fields.providerCode = input.providerCode
      }

      if (kind === 'context_overflow') {
        const named = requestLimit(input)

        if (named === 'media_limit' || named === 'payload_too_large') fields.limit = named
        else if (input.status === 413) fields.limit = 'payload_too_large'
      }

      if (input.headers !== undefined) {
        fields.retryAfterMs = retryAfterMsFromHeaders(input.headers, input.nowMs)
      }

      if (input.quotaResetsAtMs !== undefined && kind === 'rate_limit') {
        fields.quotaResetsAtMs = input.quotaResetsAtMs
      }

      return fields
    })()
  )
}
