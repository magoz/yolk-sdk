/**
 * @fileoverview Disallow a JSDoc block directly followed by another one.
 *
 * A doc block documents the declaration right after it. Two stacked blocks (only a line break
 * between them) mean the first one lost its declaration: it was moved, or another declaration was
 * inserted under it, and it now documents nothing (or the wrong thing). Move it onto the
 * declaration it describes, or merge the two.
 */

/** Whether `text` is whitespace holding at most one line break (no blank line). */
const isDirectGap = text => /^[ \t]*\r?\n?[ \t]*$/.test(text)

/** @type {import('@oxlint/plugins').Rule} */
export const noStackedJsdoc = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow a JSDoc block directly followed by another JSDoc block',
      category: 'Best Practices',
      recommended: true
    },
    messages: {
      noStackedJsdoc:
        'This JSDoc block is directly followed by another one, so it documents no declaration. Move it onto the declaration it describes, or merge the two blocks.'
    },
    schema: []
  },
  create(context) {
    return {
      Program() {
        const source = context.sourceCode

        const docs = source
          .getAllComments()
          .filter(comment => comment.type === 'Block' && comment.value.startsWith('*'))

        for (let index = 0; index < docs.length - 1; index += 1) {
          const current = docs[index]
          const next = docs[index + 1]
          const gap = source.text.slice(current.range[1], next.range[0])

          if (isDirectGap(gap)) {
            context.report({ loc: current.loc, messageId: 'noStackedJsdoc' })
          }
        }
      }
    }
  }
}
