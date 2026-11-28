// @vitest-environment node
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from '@effect/vitest'
import { Schema } from 'effect'
import { brokenPathsMarkdown, chartMermaid, type ChartView } from '../src/chart.ts'
import { checkerTestsSkipped } from '../src/everystate.ts'
import { dumpStateGraph, tlaStateChart } from '../src/tla.ts'

/*
 * The TLA+ chart cases that run everystate's native checker. A `*.checker.test.ts` file runs in the
 * publish workflow's read-only `models` job (`pnpm test:checker`) and is skipped in the job that
 * holds the npm OIDC token, which sets `EVERYSTATE_TESTS=skip` (ADR 0017). The parsing cases are in
 * `tla.test.ts`.
 */

const fixture = join(dirname(fileURLToPath(import.meta.url)), 'tla-fixture')

const Counter = Schema.Struct({ x: Schema.Number, mode: Schema.String })

const counterView: ChartView<typeof Counter.Type, string> = {
  title: 'A counter',
  states: [
    { key: 'zero', name: 'Zero' },
    { key: 'some', name: 'One or two' },
    { key: 'over', name: 'Three', broken: true }
  ],
  stateOf: ({ x }) => (x === 0 ? 'zero' : x < 3 ? 'some' : 'over'),
  step: (_, action) => action.toLowerCase()
}

describe.skipIf(checkerTestsSkipped(process.env))('dumpStateGraph', () => {
  // The launcher runs everystate's WebAssembly build, which writes no dump, and a kill would not
  // reach a native checker it started: only a native checker is run.
  it('refuses to run without a native checker', () => {
    expect(() =>
      dumpStateGraph(fixture, 'Counter.tla', 'Counter.cfg', {
        command: { file: process.execPath, args: ['everystate.mjs'] }
      })
    ).toThrow('a state graph dump needs one')
  })

  // Node stops the checker at either limit; its last line would be a progress line, not why.
  it('says which limit stopped the checker', () => {
    expect(() =>
      dumpStateGraph(fixture, 'Counter.tla', 'Counter.cfg', {
        command: { file: 'sh', args: ['-c', 'exec sleep 5', 'everystate'] },
        timeoutMs: 50
      })
    ).toThrow(
      'everystate could not dump Counter.tla (Counter.cfg): it did not finish within 0.05 s'
    )

    expect(() =>
      dumpStateGraph(fixture, 'Counter.tla', 'Counter.cfg', { maxOutputBytes: 10 })
    ).toThrow('everystate could not dump Counter.tla (Counter.cfg): it printed more than 10 bytes')
  })
})

describe.skipIf(checkerTestsSkipped(process.env))('tlaStateChart', () => {
  // The config checks `Small`, which three breaks: the chart drops the check and still reaches it.
  it('charts every reachable state, those that break an invariant included', () => {
    const chart = tlaStateChart({
      directory: fixture,
      spec: 'Counter.tla',
      config: 'Counter.cfg',
      schema: Counter,
      view: counterView
    })

    expect(chart.initial).toBe('zero')
    expect(chart.reached).toEqual(['zero', 'some', 'over'])
    expect(chart.steps).toContainEqual({ from: 'zero', to: 'over', label: 'jump' })
    expect(chart.steps).toContainEqual({ from: 'some', to: 'over', label: 'inc' })
    // The jump takes one step; counting up takes three.
    expect(chart.paths).toEqual([{ to: 'over', steps: ['jump'] }])
    expect(brokenPathsMarkdown(chart)).toEqual(['- **Three**: jump'])
    expect(chartMermaid(chart)).toContain('s2["Three"]:::broken')
  })

  it('fails on a state the schema cannot read, and on a missing spec', () => {
    expect(() =>
      tlaStateChart({
        directory: fixture,
        spec: 'Counter.tla',
        config: 'Counter.cfg',
        schema: Schema.Struct({ x: Schema.String }),
        view: {
          title: 'A counter',
          states: counterView.states,
          stateOf: () => 'zero',
          step: () => 'step'
        }
      })
    ).toThrow('does not decode')

    // The error names the spec and carries the checker's own reason.
    expect(() =>
      tlaStateChart({
        directory: fixture,
        spec: 'Missing.tla',
        config: 'Counter.cfg',
        schema: Counter,
        view: counterView
      })
    ).toThrow(
      'everystate could not dump Missing.tla (Counter.cfg): Cannot find source file for module Missing. Error: Parsing or semantic analysis failed.'
    )
  })
})
