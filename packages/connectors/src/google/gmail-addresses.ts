// Address headers (`From`, `To`, …) as Gmail returns them, read by RFC 5322's structure: a name may
// hold a comma, an address or a quote, and none of those is a recipient.

/** A piece of a header: a character that may be structure, or a whole quoted string or comment. */
type HeaderPiece = { readonly text: string; readonly kind: 'text' | 'quoted' | 'comment' }

/** Where the quoted string opened at `start` ends; undefined when nothing closes it. */
const quoteEnd = (value: string, start: number) => {
  for (let index = start + 1; index < value.length; index++) {
    if (value[index] === '\\') index++
    else if (value[index] === '"') return index + 1
  }

  return undefined
}

/** Where the comment opened at `start` ends, those nested in it included. */
const commentEnd = (value: string, start: number) => {
  let depth = 0

  for (let index = start; index < value.length; index++) {
    if (value[index] === '\\') index++
    else if (value[index] === '(') depth++
    else if (value[index] === ')') {
      depth--

      if (depth === 0) return index + 1
    }
  }

  return undefined
}

/** The quoted string or comment opened at `index`; undefined when none is, or it never ends. */
const enclosedAt = (value: string, index: number): HeaderPiece | undefined => {
  if (value[index] === '"') {
    const end = quoteEnd(value, index)

    return end === undefined ? undefined : { text: value.slice(index, end), kind: 'quoted' }
  }

  if (value[index] === '(') {
    const end = commentEnd(value, index)

    return end === undefined ? undefined : { text: value.slice(index, end), kind: 'comment' }
  }

  return undefined
}

/** A header's pieces. A quote or parenthesis nothing closes is an ordinary character. */
const headerPieces = (value: string) => {
  const pieces: Array<HeaderPiece> = []
  let index = 0

  while (index < value.length) {
    const piece: HeaderPiece = enclosedAt(value, index) ?? {
      text: value.charAt(index),
      kind: 'text'
    }

    pieces.push(piece)
    index += piece.text.length
  }

  return pieces
}

const isMark = (piece: HeaderPiece, mark: string) => piece.kind === 'text' && piece.text === mark

/** Where `mark` last stands as structure; -1 when it does not. */
const lastMark = (pieces: ReadonlyArray<HeaderPiece>, mark: string) =>
  pieces.reduce((last, piece, index) => (isMark(piece, mark) ? index : last), -1)

/**
 * A header's addresses, each with its name, as they are written. A group
 * (`Team: a@x.org, b@x.org;`) gives its members, without the group's name.
 */
export const splitAddresses = (value: string | undefined) => {
  const pieces = headerPieces(value ?? '')
  const lastClose = lastMark(pieces, '>')
  const lastGroupEnd = lastMark(pieces, ';')
  const addresses: Array<string> = []
  let current = ''
  let inAngle = false
  let inGroup = false

  const finish = () => {
    if (current.trim() !== '') addresses.push(current.trim())

    current = ''
  }

  pieces.forEach((piece, index) => {
    if (isMark(piece, '<') && index < lastClose) inAngle = true
    else if (isMark(piece, '>')) inAngle = false

    if (inAngle) current += piece.text
    else if (isMark(piece, ',')) finish()
    else if (isMark(piece, ':') && index < lastGroupEnd && !current.includes('@')) {
      current = ''
      inGroup = true
    } else if (isMark(piece, ';') && inGroup) {
      finish()
      inGroup = false
    } else current += piece.text
  })
  finish()

  return addresses
}

/**
 * The email address in one of `splitAddresses`' entries, in lower case: what the last angle
 * brackets outside a quoted name or comment hold, else the entry without its comments.
 */
export const extractEmailAddress = (value: string) => {
  const pieces = headerPieces(value)
  const open = lastMark(pieces, '<')
  const close = lastMark(pieces, '>')
  const address = open !== -1 && close > open ? pieces.slice(open + 1, close) : pieces

  return address
    .filter(piece => piece.kind !== 'comment')
    .map(piece => piece.text)
    .join('')
    .trim()
    .toLowerCase()
}

/** Gmail ignores the dots of a gmail.com name, and googlemail.com is the same domain. */
const withoutGmailDots = (email: string) => {
  const [name = '', domain] = email.split(/@(?=[^@]*$)/u)

  return domain === 'gmail.com' || domain === 'googlemail.com'
    ? `${name.replaceAll('.', '')}@gmail.com`
    : email
}

/** Whether an address reaches the account that has `ownEmails`, also by a `+tag` of one of them. */
export const reachesOwner = (ownEmails: ReadonlySet<string>) => {
  const own = new Set([...ownEmails].map(withoutGmailDots))

  return (address: string) => {
    const email = extractEmailAddress(address)

    return [email, email.replace(/\+[^@]*(?=@[^@]*$)/u, '')].some(form =>
      own.has(withoutGmailDots(form))
    )
  }
}
