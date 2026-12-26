import { Match } from 'effect'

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

/**
 * A header's pieces, in one pass. A quote or parenthesis nothing closes is an ordinary character,
 * and so is every later one of its kind: a long run of them is not searched again and again.
 */
const headerPieces = (value: string) => {
  const pieces: Array<HeaderPiece> = []
  let quotesClose = true
  let commentsClose = true
  let index = 0

  while (index < value.length) {
    const char = value.charAt(index)
    const quoted = char === '"' && quotesClose ? quoteEnd(value, index) : undefined
    const comment = char === '(' && commentsClose ? commentEnd(value, index) : undefined

    if (char === '"' && quoted === undefined) quotesClose = false

    if (char === '(' && comment === undefined) commentsClose = false

    const end = quoted ?? comment ?? index + 1

    pieces.push({
      text: value.slice(index, end),
      kind: Match.value({ quoted, comment }).pipe(
        Match.when({ quoted: Match.defined }, () => 'quoted' as const),
        Match.when({ comment: Match.defined }, () => 'comment' as const),
        Match.orElse(() => 'text' as const)
      )
    })
    index = end
  }

  return pieces
}

const isMark = (piece: HeaderPiece, mark: string) => piece.kind === 'text' && piece.text === mark

/** Where `mark` last stands as structure; -1 when it does not. */
const lastMark = (pieces: ReadonlyArray<HeaderPiece>, mark: string) =>
  pieces.reduce((last, piece, index) => (isMark(piece, mark) ? index : last), -1)

/**
 * A header's addresses, each with its name, as they are written. A group
 * (`Team: a@x.org, b@x.org;`) gives its members, without the group's name. A `;` after an address
 * ends it too, as people write lists.
 */
export const splitAddresses = (value: string | undefined) => {
  const pieces = headerPieces(value ?? '')
  const lastClose = lastMark(pieces, '>')
  const lastGroupEnd = lastMark(pieces, ';')
  const addresses: Array<string> = []
  let current = ''
  let hasAt = false
  let inAngle = false
  let inGroup = false

  const finish = () => {
    if (current.trim() !== '') addresses.push(current.trim())

    current = ''
    hasAt = false
  }

  pieces.forEach((piece, index) => {
    if (isMark(piece, '<') && index < lastClose) inAngle = true
    else if (isMark(piece, '>')) inAngle = false

    if (isMark(piece, '@')) hasAt = true

    if (inAngle) current += piece.text
    else if (isMark(piece, ',')) finish()
    else if (isMark(piece, ':') && index < lastGroupEnd && !hasAt) {
      current = ''
      inGroup = true
    } else if (isMark(piece, ';') && (inGroup || hasAt)) {
      finish()
      inGroup = false
    } else current += piece.text
  })
  finish()

  return addresses
}

const textOf = (pieces: ReadonlyArray<HeaderPiece>) =>
  pieces
    .map(piece => piece.text)
    .join('')
    .trim()

/**
 * The text with each comment as a space, or as nothing beside the at sign: `parent (Mom)@x.org` is
 * one address, `Al (Mom) al@x.org` two words and none.
 */
const withoutComments = (pieces: ReadonlyArray<HeaderPiece>) => {
  let text = ''
  let isAfterComment = false

  for (const piece of pieces) {
    if (piece.kind === 'comment') {
      text = text.trimEnd()
      isAfterComment = true
    } else if (!isAfterComment) text += piece.text
    else if (piece.text.trim() !== '') {
      text += isMark(piece, '@') || text.endsWith('@') ? piece.text : ` ${piece.text}`
      isAfterComment = false
    }
  }

  return text.trim()
}

/** An encoded word (`=?utf-8?Q?…?=`), which may not be quoted: a reader would show its code. */
const encodedWord = /=\?[^?\s]+\?[bq]\?[^?\s]*\?=/giu

/** What may not stand in a name outside quotes: a reader would take it for structure. */
const nameMark = /[<>@,;:"()]/u

const dotAtom = String.raw`[^\s"(),:;<>@[\\\]]+`

const oneAddress = new RegExp(
  String.raw`^(?:"(?:[^"\\]|\\.)*"|${dotAtom})@(?:\[[\w.:-]+\]|${dotAtom})$`,
  'u'
)

/** Whether an email address is exactly one: brackets can hold two (`<a@x.org, b@x.org>`). */
export const isEmailAddress = (email: string) => oneAddress.test(email)

/**
 * The name and email address in one of `splitAddresses`' entries: the address is what the last
 * angle brackets outside a quoted name or comment hold, else the entry without its comments. The
 * name is fit to be written before the address again, quoted when it holds a mark of structure.
 */
export const mailboxOf = (value: string) => {
  const pieces = headerPieces(value)
  const open = lastMark(pieces, '<')
  const close = lastMark(pieces, '>')
  const isBracketed = open !== -1 && close > open
  const namePieces = isBracketed ? pieces.slice(0, open) : []
  const name = textOf(namePieces)

  const bareName = textOf(namePieces.filter(piece => piece.kind === 'text'))
  const isUnsafe = nameMark.test(bareName.replace(encodedWord, ''))

  return {
    name: isUnsafe ? `"${name.replace(/["\\]/gu, String.raw`\$&`)}"` : name,
    email: withoutComments(isBracketed ? pieces.slice(open + 1, close) : pieces)
  }
}

/** One of `splitAddresses`' entries as a header holds it; what is no address keeps its brackets. */
export const writtenAddress = (value: string) => {
  const { name, email } = mailboxOf(value)

  return name === '' && isEmailAddress(email) ? email : `${name} <${email}>`.trim()
}

/** The email address in one of `splitAddresses`' entries, in lower case. */
export const extractEmailAddress = (value: string) => mailboxOf(value).email.toLowerCase()

/**
 * The account an address reaches, `+tag` left out if asked. Gmail ignores the dots of a gmail.com
 * name, and googlemail.com is the same domain.
 */
const accountOf = (email: string, withTag: boolean) => {
  const at = email.lastIndexOf('@')
  const domain = email.slice(at + 1)
  const tag = withTag ? -1 : email.indexOf('+')
  const name = email.slice(0, tag === -1 || tag > at ? Math.max(at, 0) : tag)

  return domain === 'gmail.com' || domain === 'googlemail.com'
    ? `${name.replaceAll('.', '')}@gmail.com`
    : `${name}@${domain}`
}

/** Whether an address reaches the account with `ownEmails`, also by a `+tag` of one of them. */
export const reachesOwner = (ownEmails: ReadonlySet<string>) => {
  const own = new Set([...ownEmails].map(email => accountOf(email, true)))

  return (address: string) => {
    const email = extractEmailAddress(address)

    return own.has(accountOf(email, true)) || own.has(accountOf(email, false))
  }
}
