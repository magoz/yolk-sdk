/**
 * JSDoc lines for generated modules, wrapped at the repository's 100-column width: Oxfmt never
 * wraps comments, and `local/max-comment-width` fails a comment line it could have broken. A word
 * longer than the width (a URL, a path) stays whole on its own line.
 */
export const commentWidth = 100

/** `text` as ` * `-prefixed JSDoc body lines (after `indent`), each within `commentWidth`. */
export const jsDocLines = (text: string, indent = ''): ReadonlyArray<string> => {
  const prefix = `${indent} * `
  const lines: Array<string> = []

  let line = ''

  for (const word of text.split(/\s+/).filter(part => part !== '')) {
    if (line === '') {
      line = `${prefix}${word}`
    } else if (line.length + 1 + word.length <= commentWidth) {
      line = `${line} ${word}`
    } else {
      lines.push(line)
      line = `${prefix}${word}`
    }
  }

  return line === '' ? [`${indent} *`] : [...lines, line]
}
