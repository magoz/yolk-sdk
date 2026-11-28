import { Arbitrary, Data, Effect, Option, Schema } from 'effect'
import { describe, it } from '@effect/vitest'
import {
  contentText,
  ImagePart,
  InlineBase64AttachmentSource,
  inputRequiredNotice,
  TextPart,
  ToolCall,
  ToolResult,
  toolInputRequired,
  toolInputRequiredCode,
  type ToolInputRequiredRef
} from '@yolk-sdk/agent/protocol'
import { assertCoverage, makeCoverage } from '@yolk-sdk/model-testing/coverage'
import { checkResult } from '@yolk-sdk/model-testing/run'
import { inputRequiredInstruction } from '../../src/protocol/input-required.ts'
import {
  executeLedgered,
  makeInMemoryToolLedgerStore,
  resolveToolLedgerOptions,
  toolLedgerResult
} from '../../src/tools/ledger.ts'
import { stagedToolPlanNotice, type StagedToolPlanRef } from '../../src/tools/plan-notice.ts'
import { propertyRuns } from './property-options'

/*
 * The tool ledger's result bounding (`toolLedgerResult`, `packages/agent/src/tools/ledger.ts`) on
 * generated results that name work left to review. The promise (the tools README, "Durable tool
 * ledger"; ADRs 0005 and 0014; the CHANGELOG entries `3fe00ec` and `bfbc4e9`): over
 * `maxResultBytes`, an input-required result keeps its marker and its review call, and a code mode
 * result its staged plan (`codemode.plan`) and pauses (`codemode.inputRequired`) with their
 * notices, so a replay still names them; these are never cut, so only they may exceed the bound.
 *
 * Checked for every generated result, stored and replayed (a second `executeLedgered` of the same
 * call on the same store):
 * - the refs: the marker (`toolInputRequired`), the plan and the pauses, equal to the live ones;
 * - their text: the review call, the plan notice, then the pause notice, in that order, at the end;
 * - the bound: the stored copy is within `maxResultBytes`, or its content is that text alone;
 * - the cut: the text before them is the live text, or a prefix of it and the truncation marker.
 */

const Kind = Schema.Literals(['inputRequired', 'plan', 'pauses', 'planAndPauses'])

type Kind = typeof Kind.Type

const Case = Schema.Struct({
  kind: Kind,
  /** Repetitions of `piece`: the text before the review text. */
  length: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 600 })),
  piece: Schema.Literals(['words ', 'é', '😀', '\u0001"\\', 'line\n']),
  /** Content parts with an inline image between two texts, instead of one string. */
  parts: Schema.Boolean,
  /** Bytes of another `structuredContent` field, which the bound drops. */
  extra: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3_000 })),
  pauses: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3 })),
  maxBytes: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 4_000 }))
})

type Case = typeof Case.Type

const plan: StagedToolPlanRef = {
  id: 'call_1',
  digest: 'd1',
  count: 2,
  reviewToolName: 'review_plan'
}

const pauseRefs = (
  count: number
): readonly [ToolInputRequiredRef, ...Array<ToolInputRequiredRef>] => {
  const ids = Array.from({ length: count }, (_, index) => `pause_${index}`)
  const [first = 'pause_0', ...rest] = ids

  return [{ reviewToolName: 'review_input', pauseIds: [first, ...rest] }]
}

const hasPlan = (kind: Kind) => kind === 'plan' || kind === 'planAndPauses'

const hasPauses = (kind: Kind) => kind === 'pauses' || kind === 'planAndPauses'

/** The review text that ends the live result, as its writer appends it. */
const reviewText = (input: Case) => {
  const [ref] = pauseRefs(input.pauses)

  if (input.kind === 'inputRequired') return inputRequiredInstruction(ref)

  return [
    ...(hasPlan(input.kind) ? [stagedToolPlanNotice(plan)] : []),
    ...(hasPauses(input.kind) ? [inputRequiredNotice(pauseRefs(input.pauses))] : [])
  ].join('\n\n')
}

const separator = (input: Case) => (input.kind === 'inputRequired' ? '\n' : '\n\n')

const image = ImagePart.make({
  source: InlineBase64AttachmentSource.make({ data: 'iVBORw0KGgo'.repeat(40) }),
  mimeType: 'image/png'
})

/** The live result a tool or code mode returns. */
const liveResult = (input: Case): ToolResult => {
  const body = input.piece.repeat(input.length)
  const half = Math.floor(body.length / 2)
  const text = `${body}${separator(input)}${reviewText(input)}`
  const extra = 'f'.repeat(input.extra)
  const [ref] = pauseRefs(input.pauses)

  const content = input.parts
    ? [
        TextPart.make({ text: body.slice(0, half) }),
        image,
        TextPart.make({ text: text.slice(half) })
      ]
    : text

  // As `makeInputRequiredToolResult` writes it, with one more field the bound drops.
  if (input.kind === 'inputRequired')
    return ToolResult.make({
      toolCallId: 'call_1',
      content,
      isError: true,
      structuredContent: { code: toolInputRequiredCode, inputRequired: ref, form: extra }
    })

  // As code mode writes it: its refs, with store writes the bound drops.
  type CodeModeFields = {
    ok: boolean
    storeWrites: { readonly set: { readonly key: string }; readonly delete: ReadonlyArray<string> }
    plan?: StagedToolPlanRef
    inputRequired?: ReadonlyArray<ToolInputRequiredRef>
  }

  const codemode: CodeModeFields = { ok: true, storeWrites: { set: { key: extra }, delete: [] } }

  if (hasPlan(input.kind)) codemode.plan = plan

  if (hasPauses(input.kind)) codemode.inputRequired = pauseRefs(input.pauses)

  return ToolResult.make({ toolCallId: 'call_1', content, structuredContent: { codemode } })
}

const bytes = (result: ToolResult) => new TextEncoder().encode(JSON.stringify(result)).length

const reducedNote = '[The stored copy of this result was reduced to fit the tool ledger bound.]'

const CodeModeRefs = Schema.Struct({
  codemode: Schema.Struct({
    plan: Schema.optionalKey(Schema.Unknown),
    inputRequired: Schema.optionalKey(Schema.Unknown)
  })
})

const codeModeRefs = Schema.decodeUnknownOption(CodeModeRefs)

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right)

const reducedSuffix = `\n\n${reducedNote}`

/** What a stored or replayed copy breaks of the promise, or `undefined`. */
const brokenPromise = (input: Case, stored: ToolResult): string | undefined => {
  const text = contentText(stored.content)
  const review = reviewText(input)
  const [ref] = pauseRefs(input.pauses)

  if (input.kind === 'inputRequired') {
    if (!same(Option.getOrUndefined(toolInputRequired(stored)), ref)) return 'marker'
  } else {
    const refs = Option.getOrUndefined(codeModeRefs(stored.structuredContent))?.codemode

    if (hasPlan(input.kind) && !same(refs?.plan, plan)) return 'plan'

    if (hasPauses(input.kind) && !same(refs?.inputRequired, pauseRefs(input.pauses)))
      return 'pauses'
  }

  // The review text ends the content, before the reduction note when the copy was reduced.
  const reduced = text.endsWith(reducedSuffix)
  const ending = reduced ? text.slice(0, -reducedSuffix.length) : text

  if (!ending.endsWith(review)) return 'review-text'

  if (bytes(stored) > input.maxBytes && text !== review) return 'bound'

  if (input.parts || !reduced) return undefined

  // The cut: before the review text, the live text whole, or a prefix of it and the marker.
  const before = ending.slice(0, ending.length - review.length)

  const kept = before.endsWith(separator(input))
    ? before.slice(0, -separator(input).length)
    : before

  const body = input.piece.repeat(input.length)

  if (kept === body || kept === '') return undefined

  return kept.endsWith('…') && body.startsWith(kept.slice(0, -1)) ? undefined : 'cut'
}

const outcomeOf = (input: Case, live: ToolResult, stored: ToolResult) =>
  bytes(stored) === bytes(live) && contentText(stored.content) === contentText(live.content)
    ? 'Whole'
    : contentText(stored.content) === reviewText(input)
      ? 'ReviewTextOnly'
      : 'Cut'

/** Stores the live result through the ledger, then replays it (a redelivered call). */
const storeAndReplay = (input: Case, live: ToolResult) =>
  Effect.gen(function* () {
    const options = resolveToolLedgerOptions({
      store: makeInMemoryToolLedgerStore(),
      maxResultBytes: input.maxBytes
    })

    const call = ToolCall.make({ id: 'call_1', name: 'remote', params: {} })

    const ledgered = (execute: Effect.Effect<ToolResult>) =>
      executeLedgered({ options, call, parentKey: undefined, execute })

    const first = yield* ledgered(Effect.succeed(live))
    const replayed = yield* ledgered(Effect.die('a replay must not run the call'))

    return { first, replayed }
  })

/** A stored or replayed copy broke the promise. */
class BrokenPromise extends Data.TaggedError('BrokenPromise')<{ readonly message: string }> {}

/** One case: stored, replayed, and checked; fails naming the promise it broke. */
const checkCase = (input: Case, coverage?: ReturnType<typeof makeCoverage>) =>
  Effect.gen(function* () {
    const live = liveResult(input)
    const stored = toolLedgerResult(live, input.maxBytes)
    const { first, replayed } = yield* storeAndReplay(input, live)

    coverage?.record({ _tag: input.kind }, { _tag: outcomeOf(input, live, stored) }, undefined)

    // The live call returns the original; a replay, the stored copy, naming the same.
    const broken =
      first === live
        ? same(replayed, stored)
          ? brokenPromise(input, stored)
          : 'replay differs from the stored copy'
        : 'the live call did not return its result'

    return broken === undefined
      ? true
      : yield* new BrokenPromise({ message: `broke ${broken}: ${JSON.stringify(stored)}` })
  })

/**
 * Counterexamples the property found on the code before the fixes, replayed before the generated
 * cases (as the runner shrank them):
 * - first, on `3fe00ec1^` (before #312): a cut input-required result lost its marker and
 *   its review call, so a replay read as an ordinary failure;
 * - second, on `bfbc4e99^` (before #327): a cut code mode result lost its staged plan and
 *   its notice (its pauses kept), so a replay no longer named the plan `review_plan` needs.
 */
const regressions: ReadonlyArray<Case> = [
  {
    kind: 'inputRequired',
    length: 9,
    piece: 'words ',
    parts: true,
    extra: 532,
    pauses: 1,
    maxBytes: 1
  },
  {
    kind: 'planAndPauses',
    length: 0,
    piece: 'é',
    parts: false,
    extra: 0,
    pauses: 1,
    maxBytes: 1
  }
]

const runs = propertyRuns * 20

describe('the tool ledger keeps what a result leaves to review (property)', () => {
  it.effect('a bounded copy and its replay still name the marker, plan, pauses and notices', () =>
    Effect.gen(function* () {
      const coverage = makeCoverage()

      // Regressions run first and never count toward coverage.
      yield* Effect.forEach(regressions, input => checkCase(input), { discard: true })

      const result = yield* Arbitrary.checkEffect(
        Arbitrary.schema(Case),
        input => checkCase(input, coverage),
        { runs, seed: 3_014 }
      )

      yield* checkResult(result)
      yield* assertCoverage(coverage, {
        responses: Kind.literals.flatMap(kind => [
          `${kind}->Whole`,
          `${kind}->Cut`,
          `${kind}->ReviewTextOnly`
        ])
      })
    })
  )
})
