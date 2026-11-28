// @vitest-environment node
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from '@effect/vitest'
import { Schema } from 'effect'
import { checkerTestExclude } from '../src/everystate.ts'
import { dumpStateGraph, parseStateGraph, parseTlaValue, tlaGraph, unchecked } from '../src/tla.ts'

// The cases that run everystate are in `tla.checker.test.ts`; these run nothing, so they also run
// in the job that sets `EVERYSTATE_TESTS=skip`.

describe('beside the npm OIDC token (EVERYSTATE_TESTS=skip)', () => {
  // A stand-in checker that leaves a mark: the refusal comes before any process starts.
  it('dumpStateGraph refuses before it runs anything', () => {
    const folder = mkdtempSync(join(tmpdir(), 'tla-refusal-'))
    const mark = join(folder, 'ran')

    try {
      expect(() =>
        dumpStateGraph(
          join(dirname(fileURLToPath(import.meta.url)), 'tla-fixture'),
          'Counter.tla',
          'Counter.cfg',
          {
            command: { file: 'sh', args: ['-c', 'touch "$0"', mark] },
            environment: { EVERYSTATE_TESTS: 'skip' }
          }
        )
      ).toThrow('everystate does not run where EVERYSTATE_TESTS=skip')
      expect(existsSync(mark)).toBe(false)
    } finally {
      rmSync(folder, { recursive: true, force: true })
    }
  })

  it('the checker tests are left out when files are collected, and only there', () => {
    expect(checkerTestExclude({ EVERYSTATE_TESTS: 'skip' })).toEqual(['**/*.checker.test.ts'])
    expect(checkerTestExclude({})).toEqual([])
    expect(checkerTestExclude({ EVERYSTATE_TESTS: '1' })).toEqual([])
  })
})

describe('parseTlaValue', () => {
  it('reads records, functions, sets, sequences, strings, numbers, booleans and model values', () => {
    expect(
      parseTlaValue(
        '[exists |-> TRUE, spec |-> "s\\"0", fields |-> {w1, w2}, n |-> -2, at |-> <<1, "a">>]'
      )
    ).toEqual({ exists: true, spec: 's"0', fields: ['w1', 'w2'], n: -2, at: [1, 'a'] })

    expect(parseTlaValue('( w1 :> "idle" @@\n  w2 :> [a |-> FALSE] )')).toEqual({
      w1: 'idle',
      w2: { a: false }
    })

    expect(parseTlaValue('{}')).toEqual([])
  })

  it('refuses what it cannot read rather than guessing', () => {
    for (const text of [
      '[a |-> ]',
      '{1, 2',
      '1 2',
      '[a |-> 1] extra',
      'a \\in S',
      ']',
      '{,}',
      '{1 2}',
      '[a |-> ]]',
      '(a :> 1 b :> 2)',
      '{1,}',
      '<<1,>>',
      '[a |-> 1,]',
      '(w1 :> 1 @@)',
      '{,1}'
    ])
      expect(() => parseTlaValue(text), text).toThrow()

    expect(() => parseTlaValue('({1} :> 2)')).toThrow('compound domain')
  })
})

describe('parseStateGraph', () => {
  it('reads states, the filled initial ones and the labelled actions', () => {
    const graph = parseStateGraph(
      [
        'strict digraph DiskGraph {',
        '1 [label="/\\\\ x = 0\\n/\\\\ pc = (w1 :> \\"idle\\")",style = filled]',
        '1 -> -2 [label="Inc \\"x\\"",color="black",fontcolor="black"];',
        '-2 [label="/\\\\ x = 1\\n/\\\\ pc = (w1 :> \\"done\\")"];',
        '}'
      ].join('\n')
    )

    expect([...graph.states]).toEqual([
      ['1', { x: 0, pc: { w1: 'idle' } }],
      ['-2', { x: 1, pc: { w1: 'done' } }]
    ])
    expect(graph.initial).toEqual(['1'])
    expect(graph.edges).toEqual([{ from: '1', to: '-2', action: 'Inc "x"' }])
  })
})

describe('tlaGraph', () => {
  // Fingerprints are the checker's: ties between equally short paths are broken by each state's
  // printed value, so the same model gives the same paths whatever the fingerprints are.
  it('orders initial states and the steps out of a state by value, never by fingerprint', () => {
    const graph = tlaGraph(
      {
        states: new Map([
          ['1', { x: 2 }],
          ['2', { x: 1 }],
          ['3', { x: 9 }],
          ['4', { x: 8 }]
        ]),
        initial: ['1', '2'],
        edges: [
          { from: '2', to: '3', action: 'Go' },
          { from: '2', to: '4', action: 'Go' },
          { from: '2', to: '1', action: 'Back' }
        ]
      },
      Schema.Struct({ x: Schema.Number })
    )

    expect(graph.initial.map(node => node.state.x)).toEqual([1, 2])

    const [first] = graph.initial

    expect(
      first === undefined ? [] : graph.next(first).map(step => [step.command, step.state.state.x])
    ).toEqual([
      ['Back', 2],
      ['Go', 8],
      ['Go', 9]
    ])
  })
})

describe('unchecked', () => {
  it('drops the checks and keeps the rest of the configuration', () => {
    expect(
      unchecked(
        'SPECIFICATION Spec\nCONSTANTS\n  N = 2\nINVARIANTS TypeOK Small\nPROPERTY Live\nCHECK_DEADLOCK FALSE'
      )
    ).toBe('SPECIFICATION Spec\nCONSTANTS\n  N = 2\nCHECK_DEADLOCK FALSE')

    // A section's names may run over the lines after its keyword: the whole section goes.
    expect(
      unchecked(
        'CONSTANTS\n  N = 2\nINVARIANT\n  TypeOK\n  Small\nCONSTRAINT\n  Bound\nPROPERTIES\n  Live\nCHECK_DEADLOCK FALSE'
      )
    ).toBe('CONSTANTS\n  N = 2\nCONSTRAINT\n  Bound\nCHECK_DEADLOCK FALSE')

    // A keyword in a comment starts no section, and nested comments end where they close.
    expect(
      unchecked(
        '(*\nINVARIANT Small (* nested *)\n*)\nSPECIFICATION Spec \\* INVARIANT Late\nCONSTANT N = 2'
      )
    ).toBe(' \n\n\nSPECIFICATION Spec  \nCONSTANT N = 2')

    // Comment markers inside a string are text, and a removed comment still separates words.
    expect(
      unchecked(
        'CONSTANTS\n  A = "a(*b*)c"\n  B = "x\\*y \\" (* z"\nSPECIFICATION(*note*)Spec\nINVARIANT Small'
      )
    ).toBe('CONSTANTS\n  A = "a(*b*)c"\n  B = "x\\*y \\" (* z"\nSPECIFICATION Spec')
  })
})
