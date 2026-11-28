import { describe, expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { runFindingsCheck } from '../check-review-findings.ts'
import { checkFindingsLedger, type PromotionEvidence } from '../review-findings-ledger.ts'

const evidence: PromotionEvidence = {
  scripts: new Set(['models:check']),
  fileExists: path =>
    [
      'eslint-local-rules/no-raw-env.js',
      'packages/agent/test/chat/chat-messages.test.ts',
      'examples/next/e2e/agent.spec.ts',
      'package.json',
      'scripts/AGENTS.md',
      'eslint-local-rules/fixtures/bad.ts'
    ].includes(path),
  errorLintRules: new Set(['local/no-raw-env'])
}

const categoriesTable = (categories: ReadonlyArray<string>) => [
  '## Categories',
  '',
  '| Category | Meaning | Decision |',
  '| --- | --- | --- |',
  ...categories
]

const findingsTable = (findings: ReadonlyArray<string>) => [
  '## Findings',
  '',
  '| PR | Category | Finding |',
  '| :-- | --- | --- |',
  ...findings
]

const ledger = (categories: ReadonlyArray<string>, findings: ReadonlyArray<string>) =>
  ['# Review findings', '', ...categoriesTable(categories), '', ...findingsTable(findings)].join(
    '\n'
  )

const finding = (category: string, pr = 1) => `| #${pr} | ${category} | Something |`

const check = (text: string | undefined) => checkFindingsLedger(text, evidence)

const problems = (categories: ReadonlyArray<string>, findings: ReadonlyArray<string>) =>
  check(ledger(categories, findings)).problems

describe('checkFindingsLedger', () => {
  it('accepts a category found in one PR without a decision, however many rows', () => {
    expect(
      check(ledger(['| race | Interleaving | — |'], [finding('race'), finding('race')]))
    ).toEqual({ problems: [], pending: [] })
  })

  it('requires a decision once a category is found in a second PR', () => {
    expect(
      problems(['| race | Interleaving | — |'], [finding('race', 1), finding('race', 2)])
    ).toEqual([
      'docs/review-findings.md: `race` recurred in 2 PRs; ' +
        'promote it to a check, or record judgment-only or pending (#PR): …'
    ])
  })

  it('accepts promotions citing a script, an error-level lint rule or a check file', () => {
    expect(
      problems(
        [
          '| stale-doc | Stale names | promoted (#3): `pnpm models:check` |',
          '| row-write | Unlocked writes | promoted (#3): `local/no-raw-env` in `eslint-local-rules/no-raw-env.js` |',
          '| gating | Run-kind gates | promoted (#3): `packages/agent/test/chat/chat-messages.test.ts` |',
          '| flow | Flows | promoted (#3): `examples/next/e2e/agent.spec.ts` |'
        ],
        [finding('stale-doc', 1), finding('stale-doc', 2), finding('row-write', 3)]
      )
    ).toEqual([])
  })

  it('rejects promotions whose evidence is missing, not a check, or not cited', () => {
    expect(
      problems(
        [
          '| stale-doc | Stale | promoted (#1): `pnpm models:gone` |',
          '| config | Config | promoted (#1): `package.json` |',
          '| guide | Guide | promoted (#1): `scripts/AGENTS.md` |',
          '| fixture | Fixture | promoted (#1): `eslint-local-rules/fixtures/bad.ts` |',
          '| off | Disabled | promoted (#1): `prefer-const` |',
          '| race | Races | promoted (#1): a lint rule |'
        ],
        []
      )
    ).toEqual([
      'docs/review-findings.md: promoted `stale-doc` cites `pnpm models:gone`, ' +
        'which is no pnpm script, error-level lint rule or check file',
      'docs/review-findings.md: promoted `config` cites `package.json`, ' +
        'which is no pnpm script, error-level lint rule or check file',
      'docs/review-findings.md: promoted `guide` cites `scripts/AGENTS.md`, ' +
        'which is no pnpm script, error-level lint rule or check file',
      'docs/review-findings.md: promoted `fixture` cites `eslint-local-rules/fixtures/bad.ts`, ' +
        'which is no pnpm script, error-level lint rule or check file',
      'docs/review-findings.md: promoted `off` cites `prefer-const`, ' +
        'which is no pnpm script, error-level lint rule or check file',
      'docs/review-findings.md: promoted `race` cites no check in backticks'
    ])
  })

  it('reopens every kind of decision when a later PR records the category', () => {
    expect(
      problems(
        [
          '| stale-doc | Stale | promoted (#5): `pnpm models:check` |',
          '| missing-test | Untested | judgment-only (#5): needs judgment |',
          '| format | Width | pending (#5): a width rule |'
        ],
        [
          finding('stale-doc', 5),
          finding('stale-doc', 6),
          finding('missing-test', 4),
          finding('missing-test', 7),
          finding('missing-test', 8),
          finding('format', 6)
        ]
      )
    ).toEqual([
      'docs/review-findings.md: `stale-doc` recurred in #6 after its decision in #5; ' +
        "improve the check or reconsider, then update the decision's (#PR)",
      'docs/review-findings.md: `missing-test` recurred in #7, #8 after its decision in #5; ' +
        "improve the check or reconsider, then update the decision's (#PR)",
      'docs/review-findings.md: `format` recurred in #6 after its decision in #5; ' +
        "improve the check or reconsider, then update the decision's (#PR)"
    ])
  })

  it('lists pending promotions without failing', () => {
    expect(
      check(
        ledger(
          ['| format | Width | pending (#2): a comment width rule |'],
          [finding('format', 1), finding('format', 2)]
        )
      )
    ).toEqual({ problems: [], pending: ['`format` (2 findings, since #2): a comment width rule'] })
  })

  it('requires a reason or next step', () => {
    expect(
      problems(['| a | A | judgment-only (#1): |', '| b | B | pending (#1):   |'], [])
    ).toEqual([
      'docs/review-findings.md: judgment-only `a` gives no reason',
      'docs/review-findings.md: pending `b` names no next step'
    ])
  })

  it('reads escaped pipes as cell text', () => {
    const outcome = check(ledger(['| race | A \\| B | — |'], ['| #1 | race | Piped \\| finding |']))

    expect(outcome.problems).toEqual([])
  })

  it('reports malformed rows, unknown categories and decisions', () => {
    expect(
      problems(
        [
          '| Race | Interleaving | — |',
          '| format | Width | maybe later |',
          '| width | | — |',
          '| race | Two | promoted: `pnpm models:check` |',
          'race | Valid without a leading pipe | —'
        ],
        ['| 53 | unknown |  |', '| #1 | race |', 'A stray line']
      )
    ).toEqual([
      'docs/review-findings.md:7: category `Race` is not kebab-case',
      'docs/review-findings.md:8: decision of `format` must be — or promoted|judgment-only|pending (#PR): …',
      'docs/review-findings.md:9: category `width` has no meaning',
      'docs/review-findings.md:10: decision of `race` must be — or promoted|judgment-only|pending (#PR): …',
      'docs/review-findings.md:18: not a 3-cell table row',
      'docs/review-findings.md:19: not a 3-cell table row',
      'docs/review-findings.md:17: PR `53` is not #<number>',
      'docs/review-findings.md:17: category `unknown` is not in the Categories table',
      'docs/review-findings.md:17: the finding is empty'
    ])
  })

  it('fails closed on a missing or renamed section, or a wrong header', () => {
    const categories = categoriesTable(['| race | Interleaving | — |'])

    expect(check(categories.join('\n')).problems).toEqual([
      'docs/review-findings.md: needs exactly one `## Findings` section'
    ])

    expect(
      check([...categories, '## Findings (2026)', ...findingsTable([]).slice(1)].join('\n'))
        .problems
    ).toEqual(['docs/review-findings.md: needs exactly one `## Findings` section'])

    expect(
      check(
        [...categories, '## Findings', '| PR | Kind | Finding |', '| --- | --- | --- |'].join('\n')
      ).problems
    ).toEqual([
      'docs/review-findings.md: `## Findings` must start with the table header ' +
        '| PR | Category | Finding | and its separator row'
    ])

    // Header cells compare one by one: an escaped pipe is cell text, not a column.
    expect(
      check(
        [...categories, '## Findings', '| PR\\|Category | Finding |', '| --- | --- |'].join('\n')
      ).problems
    ).toEqual([
      'docs/review-findings.md: `## Findings` must start with the table header ' +
        '| PR | Category | Finding | and its separator row'
    ])

    expect(
      check([...categories, '## Findings', '| PR | Category | Finding |', '| --- |'].join('\n'))
        .problems
    ).toEqual([
      'docs/review-findings.md: `## Findings` must start with the table header ' +
        '| PR | Category | Finding | and its separator row'
    ])

    expect(check([...categories, '## Findings', finding('race')].join('\n')).problems).toEqual([
      'docs/review-findings.md: `## Findings` must start with the table header ' +
        '| PR | Category | Finding | and its separator row'
    ])
  })

  it('fails when the ledger is missing', () => {
    expect(check(undefined).problems).toEqual(['docs/review-findings.md is missing'])
  })
})

describe('pnpm findings:check', () => {
  it.effect("validates the repository's own ledger against its scripts, lint rules and files", () =>
    Effect.gen(function* () {
      const outcome = yield* runFindingsCheck

      expect(outcome.problems).toEqual([])
    })
  )
})
