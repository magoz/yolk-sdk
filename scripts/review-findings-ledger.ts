/**
 * Pure decisions for `pnpm findings:check` (`scripts/check-review-findings.ts`): validates the
 * review findings ledger. Ported from o-o's `cli/docs-check/findings.ts`; not a CLI.
 */
import { Data } from 'effect'

/** The review findings ledger (`docs/review-findings.md`): see that file for the rules. */
export const findingsLedgerPath = 'docs/review-findings.md'

const categoriesHeading = '## Categories'

const findingsHeading = '## Findings'

const categoriesHeader = ['Category', 'Meaning', 'Decision']

const findingsHeader = ['PR', 'Category', 'Finding']

/** A decision names the PR it was made in; a finding from a later PR reopens it. */
export type CategoryDecision =
  | { readonly _tag: 'Undecided' }
  | { readonly _tag: 'Promoted'; readonly pr: number; readonly evidence: ReadonlyArray<string> }
  | { readonly _tag: 'JudgmentOnly'; readonly pr: number; readonly reason: string }
  | { readonly _tag: 'Pending'; readonly pr: number; readonly nextStep: string }

export const CategoryDecision = Data.taggedEnum<CategoryDecision>()

/**
 * What a `promoted` decision may cite: a `pnpm` script, an error-level lint rule, or a file that
 * can hold a check (a test or spec, or the code of a local lint rule, a script, a tool or a
 * workflow).
 */
export type PromotionEvidence = {
  readonly scripts: ReadonlySet<string>
  /** Whether a repository-relative file exists. */
  readonly fileExists: (path: string) => boolean
  readonly errorLintRules: ReadonlySet<string>
}

export type LedgerOutcome = {
  readonly problems: ReadonlyArray<string>
  /** Categories whose promotion is planned: reported on every run, not a failure. */
  readonly pending: ReadonlyArray<string>
}

type Row = { readonly cells: ReadonlyArray<string>; readonly line: number }

type Section = { readonly heading: string; readonly start: number; readonly end: number }

const at = (line: number) => `${findingsLedgerPath}:${line}`

/** Cells of a GFM table row; `\|` is a literal pipe inside a cell. */
const cellsOf = (line: string) => {
  const trimmed = line
    .trim()
    .replace(/^\|/, '')
    .replace(/(?<!\\)\|$/, '')

  return trimmed.split(/(?<!\\)\|/).map(cell => cell.trim().replaceAll('\\|', '|'))
}

const isHeader = (cells: ReadonlyArray<string>, header: ReadonlyArray<string>) =>
  cells.length === header.length && cells.every((cell, index) => cell === header[index])

const isSeparator = (cells: ReadonlyArray<string>, width: number) =>
  cells.length === width && cells.every(cell => /^:?-+:?$/.test(cell))

const sectionsOf = (lines: ReadonlyArray<string>): ReadonlyArray<Section> => {
  const starts = lines.flatMap((line, index) => (/^## /.test(line) ? [index] : []))

  return starts.map((start, position) => ({
    heading: (lines[start] ?? '').trim(),
    start,
    end: starts[position + 1] ?? lines.length
  }))
}

/**
 * The data rows of one table section, failing closed: the section, its exact header and the
 * separator must exist, and every other non-blank line must be a row with exactly as many cells.
 */
const tableRows = (
  lines: ReadonlyArray<string>,
  heading: string,
  header: ReadonlyArray<string>,
  problems: Array<string>
): ReadonlyArray<Row> => {
  const matching = sectionsOf(lines).filter(section => section.heading === heading)

  if (matching.length !== 1) {
    problems.push(`${findingsLedgerPath}: needs exactly one \`${heading}\` section`)

    return []
  }

  const [section] = matching

  if (section === undefined) return []

  const tableLines = lines
    .slice(section.start + 1, section.end)
    .flatMap((text, offset) =>
      text.trim().length > 0 ? [{ text, line: section.start + offset + 2 }] : []
    )

  const [headerLine, separatorLine, ...dataLines] = tableLines

  if (
    headerLine === undefined ||
    !isHeader(cellsOf(headerLine.text), header) ||
    separatorLine === undefined ||
    !isSeparator(cellsOf(separatorLine.text), header.length)
  ) {
    problems.push(
      `${findingsLedgerPath}: \`${heading}\` must start with the table header ` +
        `| ${header.join(' | ')} | and its separator row`
    )

    return []
  }

  return dataLines.flatMap(entry => {
    const cells = cellsOf(entry.text)

    if (!entry.text.includes('|') || cells.length !== header.length) {
      problems.push(`${at(entry.line)}: not a ${header.length}-cell table row`)

      return []
    }

    return [{ cells, line: entry.line }]
  })
}

const decisionPattern = /^(promoted|judgment-only|pending) \(#(\d+)\):\s*(.*)$/

const parseDecision = (cell: string): CategoryDecision | undefined => {
  if (cell === '—') return CategoryDecision.Undecided()

  const match = decisionPattern.exec(cell)

  if (match === null) return undefined

  const [, kind, prNumber = '', detail = ''] = match
  const pr = Number(prNumber)

  if (kind === 'promoted') {
    return CategoryDecision.Promoted({
      pr,
      evidence: [...detail.matchAll(/`([^`]+)`/g)].map(token => token[1] ?? '')
    })
  }

  return kind === 'pending'
    ? CategoryDecision.Pending({ pr, nextStep: detail.trim() })
    : CategoryDecision.JudgmentOnly({ pr, reason: detail.trim() })
}

// Files that can hold a check: a test or spec, or the code of a local lint rule, a script, a tool
// or a workflow. Docs and test fixtures check nothing.
const checkFile = (path: string) =>
  !/(?:^|\/)fixtures\//.test(path) &&
  (/\.(?:test|spec)\.tsx?$/.test(path) ||
    (/^(?:eslint-local-rules|scripts|tools|\.github)\//.test(path) &&
      /\.(?:[cm]?[jt]sx?|ya?ml)$/.test(path)))

const evidenceExists = (token: string, evidence: PromotionEvidence) => {
  const script = /^pnpm (\S+)$/.exec(token)?.[1]

  if (script !== undefined) return evidence.scripts.has(script)

  return evidence.errorLintRules.has(token) || (checkFile(token) && evidence.fileExists(token))
}

const findingCount = (count: number) => `${count} finding${count === 1 ? '' : 's'}`

/**
 * Validates the ledger: well-formed tables, known categories, a decision for every category found
 * in two or more PRs, and a fresh decision whenever a later PR records the category again.
 */
export const checkFindingsLedger = (
  text: string | undefined,
  evidence: PromotionEvidence
): LedgerOutcome => {
  if (text === undefined) return { problems: [`${findingsLedgerPath} is missing`], pending: [] }

  const problems: Array<string> = []
  const lines = text.split('\n')
  const decisions = new Map<string, CategoryDecision>()

  for (const row of tableRows(lines, categoriesHeading, categoriesHeader, problems)) {
    const [name = '', meaning = '', decisionCell = ''] = row.cells
    const decision = parseDecision(decisionCell)

    if (!/^[a-z]+(?:-[a-z]+)*$/.test(name)) {
      problems.push(`${at(row.line)}: category \`${name}\` is not kebab-case`)
    } else if (decisions.has(name)) {
      problems.push(`${at(row.line)}: category \`${name}\` is listed twice`)
    } else if (meaning.length === 0) {
      problems.push(`${at(row.line)}: category \`${name}\` has no meaning`)
    } else if (decision === undefined) {
      problems.push(
        `${at(row.line)}: decision of \`${name}\` must be — or ` +
          'promoted|judgment-only|pending (#PR): …'
      )
    } else {
      decisions.set(name, decision)
    }
  }

  const prsByCategory = new Map<string, Set<number>>()
  const rowsByCategory = new Map<string, number>()

  for (const row of tableRows(lines, findingsHeading, findingsHeader, problems)) {
    const [pr = '', category = '', finding = ''] = row.cells
    const prNumber = /^#(\d+)$/.exec(pr)?.[1]

    if (prNumber === undefined) problems.push(`${at(row.line)}: PR \`${pr}\` is not #<number>`)

    if (!decisions.has(category)) {
      problems.push(`${at(row.line)}: category \`${category}\` is not in the Categories table`)
    }

    if (finding.length === 0) problems.push(`${at(row.line)}: the finding is empty`)

    prsByCategory.set(category, new Set([...(prsByCategory.get(category) ?? []), Number(prNumber)]))
    rowsByCategory.set(category, (rowsByCategory.get(category) ?? 0) + 1)
  }

  const pending: Array<string> = []

  for (const [category, decision] of decisions) {
    const prs = [...(prsByCategory.get(category) ?? [])]
    const count = rowsByCategory.get(category) ?? 0

    // A finding from a PR after the decision means the decision did not hold: look again.
    const reopen = (decidedIn: number) => {
      const later = prs.filter(pr => pr > decidedIn)

      if (later.length > 0) {
        const prList = later.map(pr => `#${pr}`).join(', ')

        problems.push(
          `${findingsLedgerPath}: \`${category}\` recurred in ${prList} after its decision in ` +
            `#${decidedIn}; improve the check or reconsider, then update the decision's (#PR)`
        )
      }
    }

    CategoryDecision.$match(decision, {
      Undecided: () => {
        if (prs.length >= 2) {
          problems.push(
            `${findingsLedgerPath}: \`${category}\` recurred in ${prs.length} PRs; ` +
              'promote it to a check, or record judgment-only or pending (#PR): …'
          )
        }
      },
      Promoted: ({ pr, evidence: tokens }) => {
        reopen(pr)

        if (tokens.length === 0) {
          problems.push(
            `${findingsLedgerPath}: promoted \`${category}\` cites no check in backticks`
          )
        }

        for (const token of tokens.filter(token => !evidenceExists(token, evidence))) {
          problems.push(
            `${findingsLedgerPath}: promoted \`${category}\` cites \`${token}\`, ` +
              'which is no pnpm script, error-level lint rule or check file'
          )
        }
      },
      JudgmentOnly: ({ pr, reason }) => {
        reopen(pr)

        if (reason.length === 0) {
          problems.push(`${findingsLedgerPath}: judgment-only \`${category}\` gives no reason`)
        }
      },
      Pending: ({ pr, nextStep }) => {
        reopen(pr)

        if (nextStep.length === 0) {
          problems.push(`${findingsLedgerPath}: pending \`${category}\` names no next step`)
        }

        pending.push(`\`${category}\` (${findingCount(count)}, since #${pr}): ${nextStep}`)
      }
    })
  }

  return { problems, pending }
}
