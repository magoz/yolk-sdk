// Internal: an incremental scan of a JSON-RPC response body (JSON, or the `data` lines of SSE) that
// diverts the base64 of large file blocks out of the text the SDK parses. Not re-exported.
import { Data, Option } from 'effect'
import * as Schema from 'effect/Schema'

/**
 * What one scanned chunk asks of its driver, in order: bytes of the rewritten body (`Out`), a file
 * whose string the scan diverts (`Open`, its placeholder already in `Out`), its decoded bytes
 * (`Data`), and its end (`Close`: `valid` when its text was base64 as `atob` reads it, `cut` when
 * its SSE event ended inside it). At most one file is open at a time: strings never nest.
 */
export type ScanAction = Data.TaggedEnum<{
  Out: { readonly bytes: Uint8Array }
  Open: { readonly token: string }
  Data: { readonly bytes: Uint8Array }
  Close: { readonly end: 'valid' | 'invalid' | 'cut' }
}>

export const ScanAction = Data.taggedEnum<ScanAction>()

/** A body that is not JSON text where the scan must read it (a raw control byte in a string). */
export type ScanFailure = 'invalid_json'

export type ScanOptions = {
  /** Base64 characters at least this many divert their string; shorter ones stay in the text. */
  readonly minStreamedChars: number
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
 * Whether a string value at `frames` is a file block's base64: `result.content[i].data` (an image
 * or audio block) or `result.content[i].resource.blob` (an embedded resource). The block's `type`
 * may come after it, so a `data` string of any block diverts; only file blocks read it back.
 */
const isFilePath = (frames: ReadonlyArray<Frame>) => {
  if (objectKey(frames[0]) !== 'result' || objectKey(frames[1]) !== 'content') return false

  if (frames[2]?.kind !== 'array') return false

  if (frames.length === 4) return objectKey(frames[3]) === 'data'

  return (
    frames.length === 5 && objectKey(frames[3]) === 'resource' && objectKey(frames[4]) === 'blob'
  )
}

/**
 * The base64 decoder of one diverted string, fed its JSON text a byte at a time (escapes
 * resolved), as `atob` reads it: ASCII whitespace skipped, at most two `=` and only at the end,
 * padding only on a whole quantum, never a lone last character. Past the first invalid character it
 * decodes nothing more.
 */
const makeBase64Decoder = () => {
  let bits = 0
  let count = 0
  let sextetCount = 0
  let padding = 0
  let valid = true

  return {
    /** Decodes one character into `out` at `at`; answers how many bytes it wrote. */
    char: (code: number, out: Uint8Array, at: number): number => {
      if (!valid || isAsciiWhitespace(code)) return 0

      if (code === 0x3d) {
        padding++

        if (padding > 2) valid = false

        return 0
      }

      const value = code < 128 ? (sextets[code] ?? -1) : -1

      if (value < 0 || padding > 0) {
        valid = false

        return 0
      }

      bits = (bits << 6) | value
      count++
      sextetCount++

      if (count < 4) return 0

      out[at] = (bits >> 16) & 0xff
      out[at + 1] = (bits >> 8) & 0xff
      out[at + 2] = bits & 0xff
      bits = 0
      count = 0

      return 3
    },
    /** The last quantum's bytes into `out` at `at`, or `undefined` when the text is no base64. */
    end: (out: Uint8Array, at: number): number | undefined => {
      if (!valid || count === 1) return undefined

      if (padding > 0 && (sextetCount + padding) % 4 !== 0) return undefined

      if (count === 2) {
        out[at] = (bits >> 4) & 0xff

        return 1
      }

      if (count === 3) {
        out[at] = (bits >> 10) & 0xff
        out[at + 1] = (bits >> 2) & 0xff

        return 2
      }

      return 0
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
  | { readonly at: 'candidate'; escaped: boolean }
  | { readonly at: 'diverted' }

/**
 * Scans one JSON text as it streams (an `application/json` body, or one SSE event's data). Every
 * byte passes into `Out` unchanged but a file block's base64 string (`isFilePath`) of at least
 * `minStreamedChars` characters: that string is `Out` as a placeholder (`token()`, quoted), and its
 * decoded bytes are `Data` of the file it `Open`s. A shorter one is held, at most
 * `minStreamedChars` bytes, and passed on whole. The scan follows strings and containers only:
 * anything else is the SDK's to parse, which reads the rewritten text. A diverted string's text is
 * read here instead, so a raw control byte in it fails the scan, as `JSON.parse` would.
 */
export const makeJsonScanner = (options: ScanOptions): JsonScanner => {
  const frames: Array<Frame> = []
  let mode: Mode = { at: 'structure' }
  let key: Array<number> = []
  let keyOverflow = false
  const held = new Uint8Array(options.minStreamedChars)
  let heldLength = 0
  let escape: Escape = { at: 'none' }
  let decoder = makeBase64Decoder()

  // The decoded bytes of the open file in this chunk: written at `fileAt`, handed out from
  // `fileFrom`, in a buffer of the chunk's own (never written again once handed out).
  let fileOut = new Uint8Array(0)
  let fileFrom = 0
  let fileAt = 0

  const startFileBuffer = (bytes: number) => {
    fileOut = new Uint8Array(Math.ceil((bytes * 3) / 4) + 3)
    fileFrom = 0
    fileAt = 0
  }

  const flushFile = (actions: Array<ScanAction>) => {
    if (fileAt > fileFrom)
      actions.push(ScanAction.Data({ bytes: fileOut.subarray(fileFrom, fileAt) }))

    fileFrom = fileAt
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

        fileAt += decoder.char(byte, fileOut, fileAt)

        return false
      case 'backslash': {
        if (byte === 0x75) {
          escape = { at: 'unicode', digits: 0, value: 0 }

          return false
        }

        const resolved = simpleEscapes.get(byte)

        escape = { at: 'none' }

        if (resolved === undefined) return 'invalid_json'

        fileAt += decoder.char(resolved, fileOut, fileAt)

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
        fileAt += decoder.char(code, fileOut, fileAt)

        return false
      }
    }
  }

  const closeFile = (actions: Array<ScanAction>) => {
    const tail = decoder.end(fileOut, fileAt)

    if (tail !== undefined) fileAt += tail

    flushFile(actions)
    actions.push(ScanAction.Close({ end: tail === undefined ? 'invalid' : 'valid' }))
    mode = { at: 'structure' }
  }

  const openFile = (actions: Array<ScanAction>, remaining: number): ScanFailure | undefined => {
    const token = options.token()

    actions.push(ScanAction.Open({ token }))
    actions.push(ScanAction.Out({ bytes: encoder.encode(`"${token}"`) }))
    mode = { at: 'diverted' }
    escape = { at: 'none' }
    decoder = makeBase64Decoder()
    startFileBuffer(heldLength + remaining)

    for (let index = 0; index < heldLength; index++) {
      const step = divertedByte(held[index] ?? 0)

      if (step === 'invalid_json') return step
    }

    heldLength = 0

    return undefined
  }

  // A value or key ended: the container's next member, or its next element.
  const startValue = () => {
    const top = frames[frames.length - 1]

    if (top?.kind === 'object' && top.awaitingKey) return 'key'

    return isFilePath(frames) ? 'candidate' : 'value'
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
    let run = 0

    const flushRun = (end: number) => {
      if (run >= 0 && end > run) actions.push(ScanAction.Out({ bytes: bytes.subarray(run, end) }))

      run = -1
    }

    if (mode.at === 'diverted') startFileBuffer(bytes.byteLength)

    if (mode.at === 'diverted' || mode.at === 'candidate') run = -1

    for (let index = 0; index < bytes.byteLength; index++) {
      const byte = bytes[index] ?? 0

      switch (mode.at) {
        case 'structure': {
          if (byte === quote) {
            const next = startValue()

            if (next === 'candidate') {
              flushRun(index)
              mode = { at: 'candidate', escaped: false }
              heldLength = 0
            } else {
              mode = { at: 'string', key: next === 'key', escaped: false }
            }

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

          if (heldLength < held.byteLength) {
            held[heldLength++] = byte

            if (mode.escaped) mode.escaped = false
            else if (byte === backslash) mode.escaped = true

            continue
          }

          const opened = openFile(actions, bytes.byteLength - index)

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
    open: () => mode.at === 'diverted'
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
 * passed on as it came. A `data` line's value is rewritten in place, so the SDK's own event parser
 * reads the events it would have, their file strings replaced by placeholders. An event that ends
 * (a blank line) inside a diverted string closes that file `cut`, as its JSON is.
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
