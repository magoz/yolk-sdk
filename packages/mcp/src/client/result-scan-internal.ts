// Internal: an incremental scan of a JSON-RPC response body (JSON, or the `data` lines of SSE) that
// diverts large file blocks' base64 and large text out of the text the client parses. Not
// re-exported.
import { Data, Option } from 'effect'
import * as Schema from 'effect/Schema'

/** How a diverted string decodes: base64 to its bytes, text to its UTF-8. */
export type ScanEncoding = 'base64' | 'text'

/**
 * What one scanned chunk asks of its driver, in order: bytes of the rewritten body (`Out`), a file
 * whose string the scan diverts (`Open`, its placeholder already in `Out`), its decoded bytes
 * (`Data`), and its end (`Close`: `valid` when base64 was base64 as `atob` reads it, and for any
 * text; `cut` when its SSE event ended inside it). At most one file is open at a time: strings
 * never nest.
 */
export type ScanAction = Data.TaggedEnum<{
  Out: { readonly bytes: Uint8Array }
  Open: { readonly token: string; readonly encoding: ScanEncoding }
  Data: { readonly bytes: Uint8Array }
  Close: { readonly end: 'valid' | 'invalid' | 'cut' }
  /** An SSE event is whole: a stream that takes over from this one does not repeat it. */
  Whole: Record<never, never>
}>

export const ScanAction = Data.taggedEnum<ScanAction>()

/** A body that is not JSON text where the scan must read it (a raw control byte in a string). */
export type ScanFailure = 'invalid_json'

export type ScanOptions = {
  /** A base64 string of more JSON text bytes than this diverts; one of at most this many stays. */
  readonly minStreamedChars: number
  /** A text string of more JSON text bytes than this diverts; one of at most this many stays. */
  readonly minStreamedTextChars: number
  /** The placeholder of the next diverted string: base64 as `atob` reads it, never `=`. */
  readonly token: () => string
}

export type JsonScanner = {
  /** Scans `bytes`, appending its actions to `actions`. */
  readonly feed: (bytes: Uint8Array, actions: Array<ScanAction>) => ScanFailure | undefined
  /**
   * The line feed an SSE event puts between two `data` lines, which its JSON sees but the rewritten
   * body carries as the next line's `data:`: whitespace between tokens, never inside a string.
   */
  readonly join: () => ScanFailure | undefined
  /** Whether a diverted file is still open (the body ended inside its string). */
  readonly open: () => boolean
  /** The held buffer's capacity in bytes, never past the larger threshold (its bound, tested). */
  readonly heldCapacity: () => number
}

const encoder = new TextEncoder()

const quote = 0x22

const backslash = 0x5c

const isAsciiWhitespace = (byte: number) =>
  byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0c || byte === 0x0d

// Standard base64, as `atob` reads it.
const sextets = (() => {
  const table = new Int8Array(128).fill(-1)
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

  for (let index = 0; index < letters.length; index++) table[letters.charCodeAt(index)] = index

  return table
})()

const hexValue = (byte: number) =>
  byte >= 0x30 && byte <= 0x39
    ? byte - 0x30
    : byte >= 0x41 && byte <= 0x46
      ? byte - 0x37
      : byte >= 0x61 && byte <= 0x66
        ? byte - 0x57
        : -1

const simpleEscapes: ReadonlyMap<number, number> = new Map([
  [0x22, 0x22],
  [0x5c, 0x5c],
  [0x2f, 0x2f],
  [0x62, 0x08],
  [0x66, 0x0c],
  [0x6e, 0x0a],
  [0x72, 0x0d],
  [0x74, 0x09]
])

const decodeKey = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String))

/** Keys longer than this are kept as `undefined`: none the scan looks for is. */
const maxKeyBytes = 32

type Frame =
  | { readonly kind: 'object'; key: string | undefined; awaitingKey: boolean }
  | { readonly kind: 'array' }

const objectKey = (frame: Frame | undefined) =>
  frame?.kind === 'object' && !frame.awaitingKey ? frame.key : undefined

/**
 * What a string value at `frames` is, when the scan may divert it: a file block's base64
 * (`result.content[i].data`, an image or audio block; `result.content[i].resource.blob`, an
 * embedded resource) or text (`result.content[i].text`, a text block;
 * `result.content[i].resource.text`, an embedded text resource). The block's `type` may come after
 * it, so such a string of any block diverts; only the blocks that carry it read it back. Only a
 * top-level response object is followed: a JSON-RPC batch (a top-level array) diverts nothing, so
 * all of it counts against `maxInlineBytes`. MCP Streamable HTTP answers one `tools/call` with one
 * response, never a batch.
 */
const divertedEncoding = (frames: ReadonlyArray<Frame>): ScanEncoding | undefined => {
  if (objectKey(frames[0]) !== 'result' || objectKey(frames[1]) !== 'content') return undefined

  if (frames[2]?.kind !== 'array') return undefined

  const key = frames.length === 4 ? objectKey(frames[3]) : undefined

  if (key === 'data') return 'base64'

  if (key === 'text') return 'text'

  if (frames.length !== 5 || objectKey(frames[3]) !== 'resource') return undefined

  const resourceKey = objectKey(frames[4])

  if (resourceKey === 'blob') return 'base64'

  return resourceKey === 'text' ? 'text' : undefined
}

/**
 * The bytes a diverted string decodes to, fed its JSON text: `raw` bytes as they came (UTF-8),
 * `unit` each UTF-16 code unit an escape resolves to. `take` hands out what it decoded so far
 * (never written again), `end` the rest, or `undefined` when the string is not what its encoding
 * reads (base64 only).
 */
type StringDecoder = {
  readonly raw: (byte: number) => void
  readonly unit: (code: number) => void
  readonly take: () => Uint8Array | undefined
  readonly end: () => Uint8Array | undefined
}

/** A growable buffer whose written bytes are handed out once (`take`), then left alone. */
const makeOutput = () => {
  let buffer = new Uint8Array(0)
  let at = 0

  return {
    reserve: (bytes: number) => {
      if (at + bytes <= buffer.byteLength) return

      const next = new Uint8Array(Math.max(64 * 1024, (at + bytes) * 2))

      next.set(buffer.subarray(0, at))
      buffer = next
    },
    push: (byte: number) => {
      buffer[at++] = byte
    },
    append: (bytes: Uint8Array) => {
      if (at + bytes.byteLength > buffer.byteLength) {
        const next = new Uint8Array(Math.max(64 * 1024, (at + bytes.byteLength) * 2))

        next.set(buffer.subarray(0, at))
        buffer = next
      }

      buffer.set(bytes, at)
      at += bytes.byteLength
    },
    take: (): Uint8Array | undefined => {
      if (at === 0) return undefined

      const bytes = buffer.subarray(0, at)

      buffer = new Uint8Array(0)
      at = 0

      return bytes
    }
  }
}

/**
 * A base64 string's bytes, as `atob` reads it: ASCII whitespace skipped, at most two `=` and only
 * at the end, padding only on a whole quantum, never a lone last character. Past the first invalid
 * character it decodes nothing more, and `end` answers `undefined`.
 */
const makeBase64Decoder = (): StringDecoder => {
  const output = makeOutput()
  let bits = 0
  let count = 0
  let sextetCount = 0
  let padding = 0
  let valid = true

  const char = (code: number) => {
    if (!valid || isAsciiWhitespace(code)) return

    if (code === 0x3d) {
      padding++

      if (padding > 2) valid = false

      return
    }

    const value = code < 128 ? (sextets[code] ?? -1) : -1

    if (value < 0 || padding > 0) {
      valid = false

      return
    }

    bits = (bits << 6) | value
    count++
    sextetCount++

    if (count < 4) return

    output.reserve(3)
    output.push((bits >> 16) & 0xff)
    output.push((bits >> 8) & 0xff)
    output.push(bits & 0xff)
    bits = 0
    count = 0
  }

  return {
    raw: char,
    unit: char,
    take: output.take,
    end: () => {
      if (!valid || count === 1) return undefined

      if (padding > 0 && (sextetCount + padding) % 4 !== 0) return undefined

      output.reserve(2)

      if (count === 2) output.push((bits >> 4) & 0xff)

      if (count === 3) {
        output.push((bits >> 10) & 0xff)
        output.push((bits >> 2) & 0xff)
      }

      return output.take() ?? new Uint8Array(0)
    }
  }
}

const replacement = encoder.encode('\uFFFD')

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff

const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff

/**
 * A text string's UTF-8 bytes, as the client's parse would read it and `TextEncoder` write it: raw
 * bytes decoded as UTF-8 (an invalid or cut sequence one U+FFFD, as `response.json()` reads the
 * body), escapes resolved, an escaped surrogate pair one character (both halves may arrive in
 * different chunks), a lone surrogate U+FFFD. A multi-byte character cut by a chunk stays pending
 * until the next one.
 */
const makeTextDecoder = (): StringDecoder => {
  const output = makeOutput()
  const utf8 = new TextDecoder('utf-8')
  // Raw bytes since the last escape, in a buffer reused once they are decoded.
  let run = new Uint8Array(64 * 1024)
  let runLength = 0
  let high: number | undefined

  const write = (text: string) => {
    if (text.length > 0) output.append(encoder.encode(text))
  }

  const loneHigh = () => {
    if (high === undefined) return

    output.append(replacement)
    high = undefined
  }

  // Raw bytes so far; `final` flushes a sequence they leave open (an escape or the end follows).
  const flushRun = (final: boolean) => {
    if (runLength > 0) {
      loneHigh()
      write(utf8.decode(run.subarray(0, runLength), { stream: true }))
      runLength = 0
    }

    if (final) write(utf8.decode())
  }

  const raw = (byte: number) => {
    if (runLength === run.byteLength) {
      const grown = new Uint8Array(run.byteLength * 2)

      grown.set(run)
      run = grown
    }

    run[runLength++] = byte
  }

  return {
    raw,
    unit: code => {
      // An ASCII escape (`\"`, `\n`, `\u0041`) is that byte: it joins the raw run, which decodes it
      // as it would the byte itself (a cut sequence before it is one U+FFFD either way).
      if (code < 0x80 && high === undefined) {
        raw(code)

        return
      }

      flushRun(true)

      if (high !== undefined && isLowSurrogate(code)) {
        write(String.fromCharCode(high, code))
        high = undefined

        return
      }

      loneHigh()

      if (isHighSurrogate(code)) high = code
      else if (isLowSurrogate(code)) output.append(replacement)
      else write(String.fromCharCode(code))
    },
    take: () => {
      flushRun(false)

      return output.take()
    },
    end: () => {
      flushRun(true)
      loneHigh()

      return output.take() ?? new Uint8Array(0)
    }
  }
}

type Escape =
  | { readonly at: 'none' }
  | { readonly at: 'backslash' }
  | { readonly at: 'unicode'; digits: number; value: number }

type Mode =
  | { readonly at: 'structure' }
  | { readonly at: 'string'; readonly key: boolean; escaped: boolean }
  | { readonly at: 'candidate'; readonly encoding: ScanEncoding; escaped: boolean }
  | { readonly at: 'diverted' }

/**
 * Scans one JSON text as it streams (an `application/json` body, or one SSE event's data). Every
 * byte passes into `Out` unchanged but a divertable string (`divertedEncoding`) of more than
 * `minStreamedChars` bytes of JSON text (`minStreamedTextChars` for a text): that string is `Out`
 * as a placeholder (`token()`, quoted), and what it decodes to (base64's bytes, or text's UTF-8) is
 * `Data` of the file it `Open`s. One of at most its threshold is held and passed on whole: the
 * buffer grows as it fills, doubling but never past the larger threshold, and the string passed on
 * is a copy of it, so a held string costs at most about twice its threshold here. The scan
 * follows strings and containers only: anything else is the client's to parse, which reads the
 * rewritten text.
 * A diverted string's text is read here instead, so a raw control byte or a malformed escape in it
 * fails the scan, as `JSON.parse` would.
 */
export const makeJsonScanner = (options: ScanOptions): JsonScanner => {
  const frames: Array<Frame> = []
  let mode: Mode = { at: 'structure' }
  let key: Array<number> = []
  let keyOverflow = false
  // A candidate string's bytes so far: grown as it fills, never past the larger threshold (a
  // string is held only below its own). At least one byte, whatever a direct caller passes.
  const heldMax = Math.max(1, options.minStreamedChars, options.minStreamedTextChars)

  let held = new Uint8Array(
    Math.max(1, Math.min(4096, options.minStreamedChars, options.minStreamedTextChars))
  )

  let heldLength = 0

  const threshold = (encoding: ScanEncoding) =>
    encoding === 'base64' ? options.minStreamedChars : options.minStreamedTextChars

  const hold = (byte: number) => {
    if (heldLength === held.byteLength) {
      const grown = new Uint8Array(Math.max(heldLength + 1, Math.min(held.byteLength * 2, heldMax)))

      grown.set(held)
      held = grown
    }

    held[heldLength++] = byte
  }

  let escape: Escape = { at: 'none' }
  let decoder = makeBase64Decoder()

  const flushFile = (actions: Array<ScanAction>) => {
    const bytes = decoder.take()

    if (bytes !== undefined) actions.push(ScanAction.Data({ bytes }))
  }

  /** One byte of a diverted string's JSON text: `true` when it closed the string. */
  const divertedByte = (byte: number): boolean | ScanFailure => {
    switch (escape.at) {
      case 'none':
        if (byte === quote) return true

        if (byte === backslash) {
          escape = { at: 'backslash' }

          return false
        }

        if (byte < 0x20) return 'invalid_json'

        decoder.raw(byte)

        return false
      case 'backslash': {
        if (byte === 0x75) {
          escape = { at: 'unicode', digits: 0, value: 0 }

          return false
        }

        const resolved = simpleEscapes.get(byte)

        escape = { at: 'none' }

        if (resolved === undefined) return 'invalid_json'

        decoder.unit(resolved)

        return false
      }

      case 'unicode': {
        const digit = hexValue(byte)

        if (digit < 0) return 'invalid_json'

        escape.value = escape.value * 16 + digit
        escape.digits++

        if (escape.digits < 4) return false

        const code = escape.value

        escape = { at: 'none' }
        decoder.unit(code)

        return false
      }
    }
  }

  const closeFile = (actions: Array<ScanAction>) => {
    flushFile(actions)

    const tail = decoder.end()

    if (tail !== undefined && tail.byteLength > 0) actions.push(ScanAction.Data({ bytes: tail }))

    actions.push(ScanAction.Close({ end: tail === undefined ? 'invalid' : 'valid' }))
    mode = { at: 'structure' }
  }

  const openFile = (
    actions: Array<ScanAction>,
    encoding: ScanEncoding
  ): ScanFailure | undefined => {
    const token = options.token()

    actions.push(ScanAction.Open({ token, encoding }))
    actions.push(ScanAction.Out({ bytes: encoder.encode(`"${token}"`) }))
    mode = { at: 'diverted' }
    escape = { at: 'none' }
    decoder = encoding === 'base64' ? makeBase64Decoder() : makeTextDecoder()

    for (let index = 0; index < heldLength; index++) {
      const step = divertedByte(held[index] ?? 0)

      if (step === 'invalid_json') return step
    }

    heldLength = 0

    return undefined
  }

  const endKey = () => {
    const top = frames[frames.length - 1]

    if (top?.kind !== 'object') return

    top.key = keyOverflow
      ? undefined
      : Option.getOrUndefined(
          decodeKey(new TextDecoder().decode(Uint8Array.from([quote, ...key, quote])))
        )
    key = []
    keyOverflow = false
  }

  const feed = (bytes: Uint8Array, actions: Array<ScanAction>): ScanFailure | undefined => {
    // The start of the bytes passed on unchanged since the last action, or -1.
    let run = mode.at === 'diverted' || mode.at === 'candidate' ? -1 : 0

    const flushRun = (end: number) => {
      if (run >= 0 && end > run) actions.push(ScanAction.Out({ bytes: bytes.subarray(run, end) }))

      run = -1
    }

    for (let index = 0; index < bytes.byteLength; index++) {
      const byte = bytes[index] ?? 0

      switch (mode.at) {
        case 'structure': {
          if (byte === quote) {
            const top = frames[frames.length - 1]

            if (top?.kind === 'object' && top.awaitingKey) {
              mode = { at: 'string', key: true, escaped: false }

              continue
            }

            const encoding = divertedEncoding(frames)

            if (encoding === undefined) {
              mode = { at: 'string', key: false, escaped: false }

              continue
            }

            flushRun(index)
            mode = { at: 'candidate', encoding, escaped: false }
            heldLength = 0

            continue
          }

          const top = frames[frames.length - 1]

          if (byte === 0x7b) frames.push({ kind: 'object', key: undefined, awaitingKey: true })
          else if (byte === 0x5b) frames.push({ kind: 'array' })
          else if (byte === 0x7d || byte === 0x5d) frames.pop()
          else if (byte === 0x3a && top?.kind === 'object') top.awaitingKey = false
          else if (byte === 0x2c && top?.kind === 'object') {
            top.awaitingKey = true
            top.key = undefined
          }

          continue
        }

        case 'string': {
          if (mode.key) {
            if (!mode.escaped && byte === quote) {
              endKey()
              mode = { at: 'structure' }

              continue
            }

            if (key.length < maxKeyBytes) key.push(byte)
            else keyOverflow = true
          } else if (!mode.escaped && byte === quote) {
            mode = { at: 'structure' }

            continue
          }

          if (mode.escaped) mode.escaped = false
          else if (byte === backslash) mode.escaped = true

          continue
        }

        case 'candidate': {
          if (!mode.escaped && byte === quote) {
            // Short: passed on whole, as it came.
            const whole = new Uint8Array(heldLength + 2)

            whole[0] = quote
            whole.set(held.subarray(0, heldLength), 1)
            whole[heldLength + 1] = quote
            actions.push(ScanAction.Out({ bytes: whole }))
            heldLength = 0
            mode = { at: 'structure' }
            run = index + 1

            continue
          }

          if (heldLength < threshold(mode.encoding)) {
            hold(byte)

            if (mode.escaped) mode.escaped = false
            else if (byte === backslash) mode.escaped = true

            continue
          }

          const opened = openFile(actions, mode.encoding)

          if (opened !== undefined) return opened

          // This byte is the diverted string's next one.
          index--

          continue
        }

        case 'diverted': {
          const step = divertedByte(byte)

          if (step === 'invalid_json') return step

          if (step) {
            closeFile(actions)
            run = index + 1
          }

          continue
        }
      }
    }

    if (mode.at === 'diverted') flushFile(actions)
    else if (mode.at !== 'candidate') flushRun(bytes.byteLength)

    return undefined
  }

  return {
    feed,
    // A raw line feed inside a string is no JSON text.
    join: () => (mode.at === 'structure' ? undefined : 'invalid_json'),
    open: () => mode.at === 'diverted',
    heldCapacity: () => held.byteLength
  }
}

/** The SSE field whose value is the event's JSON (WHATWG HTML, "Server-sent events"). */
const dataField = encoder.encode('data')

/** Field names longer than this are passed on as they came: only `data` is read. */
const maxFieldBytes = 16

type SseMode =
  | { readonly at: 'field' }
  | { readonly at: 'valueStart' }
  | { readonly at: 'value' }
  | { readonly at: 'other' }

export type SseScanner = {
  readonly feed: (bytes: Uint8Array, actions: Array<ScanAction>) => ScanFailure | undefined
  /** Whether a diverted file is still open (the body ended inside its event). */
  readonly open: () => boolean
}

/**
 * Scans an SSE body (`text/event-stream`) as it streams: each event's `data` lines are one JSON
 * text (`makeJsonScanner`, fresh per event, the lines joined by a line feed), every other byte
 * passed on as it came. A `data` line's value is rewritten in place, so the client's own event
 * parser reads the events it would have, their file strings replaced by placeholders. An event
 * that ends (a blank line) inside a diverted string closes that file `cut`, as its JSON is.
 */
export const makeSseScanner = (options: ScanOptions): SseScanner => {
  let json = makeJsonScanner(options)
  let mode: SseMode = { at: 'field' }
  let field: Array<number> = []
  let fieldOverflow = false
  let dataLines = 0
  // A CR ended the last line: a LF right after it is the same line break.
  let afterCr = false

  const endEvent = (actions: Array<ScanAction>) => {
    if (json.open()) actions.push(ScanAction.Close({ end: 'cut' }))

    actions.push(ScanAction.Whole())
    json = makeJsonScanner(options)
    dataLines = 0
  }

  const isDataField = () =>
    !fieldOverflow &&
    field.length === dataField.byteLength &&
    field.every((byte, index) => byte === dataField[index])

  const feed = (bytes: Uint8Array, actions: Array<ScanAction>): ScanFailure | undefined => {
    let index = 0

    const out = (from: number, to: number) => {
      if (to > from) actions.push(ScanAction.Out({ bytes: bytes.subarray(from, to) }))
    }

    // The line break that ends a `data` or other line, passed on; the next line starts.
    const endLine = () => {
      afterCr = bytes[index] === 0x0d
      out(index, index + 1)
      index++
      mode = { at: 'field' }
    }

    while (index < bytes.byteLength) {
      const byte = bytes[index] ?? 0
      const lineBreak = byte === 0x0a || byte === 0x0d

      if (afterCr) {
        afterCr = false

        if (byte === 0x0a) {
          out(index, index + 1)
          index++

          continue
        }
      }

      switch (mode.at) {
        case 'field': {
          if (lineBreak) {
            if (field.length === 0) endEvent(actions)
            else {
              // A field with no colon: its name is the whole line, its value empty.
              const data = isDataField()

              actions.push(ScanAction.Out({ bytes: Uint8Array.from(field) }))

              if (data) {
                if (dataLines > 0) {
                  const joined = json.join()

                  if (joined !== undefined) return joined
                }

                dataLines++
              }

              field = []
              fieldOverflow = false
            }

            afterCr = byte === 0x0d
            out(index, index + 1)
            index++

            continue
          }

          if (byte === 0x3a) {
            const data = isDataField()

            actions.push(ScanAction.Out({ bytes: Uint8Array.from([...field, 0x3a]) }))
            field = []
            fieldOverflow = false
            index++

            if (!data) {
              mode = { at: 'other' }

              continue
            }

            if (dataLines > 0) {
              const joined = json.join()

              if (joined !== undefined) return joined
            }

            dataLines++
            mode = { at: 'valueStart' }

            continue
          }

          if (field.length < maxFieldBytes) field.push(byte)
          else {
            fieldOverflow = true
            actions.push(ScanAction.Out({ bytes: Uint8Array.from(field) }))
            field = []
            mode = { at: 'other' }

            continue
          }

          index++

          continue
        }

        case 'valueStart': {
          mode = { at: 'value' }

          // One space after the colon is not part of the value.
          if (byte === 0x20) {
            out(index, index + 1)
            index++
          }

          continue
        }

        case 'value': {
          let end = index

          while (end < bytes.byteLength && bytes[end] !== 0x0a && bytes[end] !== 0x0d) end++

          if (end > index) {
            const failed = json.feed(bytes.subarray(index, end), actions)

            if (failed !== undefined) return failed
          }

          index = end

          if (index < bytes.byteLength) endLine()

          continue
        }

        case 'other': {
          let end = index

          while (end < bytes.byteLength && bytes[end] !== 0x0a && bytes[end] !== 0x0d) end++

          out(index, end)
          index = end

          if (index < bytes.byteLength) endLine()

          continue
        }
      }
    }

    return undefined
  }

  return { feed, open: () => json.open() }
}
