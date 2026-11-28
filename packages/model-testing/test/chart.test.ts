import { describe, expect, it } from '@effect/vitest'
import { Match, Predicate, Schema } from 'effect'
import {
  graphChart,
  brokenPathsMarkdown,
  chartChangeMermaid,
  chartMermaid,
  sameChart,
  stateChart,
  watchedChange,
  type ChartView,
  type StateChart
} from '../src/chart.ts'
import { oneOf, type Model, type Step } from '../src/model.ts'

const Open = Schema.TaggedStruct('Open', {})

const Close = Schema.TaggedStruct('Close', {})

const Lock = Schema.TaggedStruct('Lock', {})

/** The environment: someone forces the door, which may break the lock. */
const Force = Schema.TaggedStruct('Force', {})

type DoorCommand = typeof Open.Type | typeof Close.Type | typeof Lock.Type | typeof Force.Type

const Done = Schema.TaggedStruct('Done', {})

type Door = { readonly position: 'open' | 'closed' | 'locked'; readonly broken: boolean }

const done = Done.make({})

const moved = (state: Door, position: Door['position']): Door => ({ ...state, position })

const commands: ReadonlyArray<DoorCommand> = [
  Open.make({}),
  Close.make({}),
  Lock.make({}),
  Force.make({})
]

/** A door; `lockOpens` plants the bug that opening a locked door works. */
const door = (lockOpens: boolean): Model<Door, DoorCommand, typeof Done.Type, Door> => ({
  initial: { position: 'closed', broken: false },
  step: (state, command): Step<Door, typeof Done.Type> =>
    Match.valueTags(command, {
      Open: () => ({
        state:
          state.position === 'locked' && !lockOpens && !state.broken ? state : moved(state, 'open'),
        response: done
      }),
      Close: () => ({ state: moved(state, 'closed'), response: done }),
      Lock: () => ({
        state: state.position === 'closed' ? moved(state, 'locked') : state,
        response: done
      }),
      Force: () =>
        oneOf<Door, typeof Done.Type>(
          { state, response: done },
          { state: { ...state, broken: true }, response: done }
        )
    }),
  observe: state => state
})

const view: ChartView<Door, DoorCommand> = {
  title: 'A door',
  states: [
    { key: 'closed', name: 'Closed' },
    { key: 'open', name: 'Open' },
    { key: 'locked', name: 'Locked' },
    { key: 'unsafe', name: 'Locked, lock "broken"', broken: true },
    { key: 'gone', name: 'Never reached' }
  ],
  stateOf: ({ position, broken }) => (position === 'locked' && broken ? 'unsafe' : position),
  step: (_, command) =>
    Predicate.isTagged(command, 'Force') ? 'forced' : command._tag.toLowerCase()
}

const chartOf = (lockOpens: boolean) =>
  stateChart(door(lockOpens), { choices: () => commands, view })

describe('stateChart', () => {
  it('groups the reached states by the view and lists each step once, in drawing order', () => {
    const chart = chartOf(false)

    expect(chart.initial).toBe('closed')
    expect(chart.states.map(state => state.broken)).toEqual([false, false, false, true, false])
    // Every outcome of `Force` is followed: only the broken one reaches `unsafe`.
    expect(chart.steps).toContainEqual({ from: 'locked', to: 'unsafe', label: 'forced' })
    expect(chart.steps).toContainEqual({ from: 'unsafe', to: 'open', label: 'open' })
    expect(chart.steps).not.toContainEqual({ from: 'locked', to: 'open', label: 'open' })
    // Self-loops are kept in the data; drawing decides.
    expect(chart.steps).toContainEqual({ from: 'locked', to: 'locked', label: 'open' })
    expect(chart.steps.some(step => step.from === 'gone' || step.to === 'gone')).toBe(false)

    const order = chart.states.map(state => state.key)

    expect(
      chart.steps.every(
        (step, index) =>
          index === 0 ||
          order.indexOf(chart.steps[index - 1]?.from ?? '') <= order.indexOf(step.from)
      )
    ).toBe(true)
  })

  // Forcing a locked door breaks its lock: lock, then force, is the shortest way in.
  it('records a shortest path into each broken state, in the words of the view', () => {
    const chart = chartOf(false)

    expect(chart.paths).toEqual([{ to: 'unsafe', steps: ['lock', 'forced'] }])
    expect(brokenPathsMarkdown(chart)).toEqual(['- **Locked, lock "broken"**: lock → forced'])
  })

  it('names an initial broken state, and leaves undescribed steps out of a path', () => {
    const broken = stateChart(door(false), {
      choices: () => commands,
      view: { ...view, states: view.states.map(state => ({ ...state, broken: true })) }
    })

    expect(broken.paths?.[0]).toStrictEqual({ to: 'closed', steps: [], initial: true })
    expect(brokenPathsMarkdown(broken)[0]).toBe('- **Closed**: an initial state')

    const quiet = stateChart(door(false), {
      choices: () => commands,
      view: {
        ...view,
        step: (_, command) => (Predicate.isTagged(command, 'Lock') ? undefined : 'step')
      }
    })

    expect(quiet.paths).toEqual([{ to: 'unsafe', steps: ['step'] }])

    // Every step hidden: the broken state's path is empty, and it is not the initial state.
    const hidden = stateChart(door(false), {
      choices: () => commands,
      view: { ...view, step: () => undefined }
    })

    expect(hidden.paths).toStrictEqual([{ to: 'unsafe', steps: [] }])
    expect(brokenPathsMarkdown(hidden)).toEqual([
      '- **Locked, lock "broken"**: only by steps the chart leaves out'
    ])
  })

  // A TLA+ spec can start in several states: each broken one is an initial state, not only the
  // first, whose chart state is the chart's `initial`.
  it('names every broken initial state as one, not only the first', () => {
    const chart = graphChart(
      { initial: ['a', 'b'], next: () => [] },
      {
        view: {
          title: 'Two starts',
          states: [
            { key: 'a', name: 'A' },
            { key: 'b', name: 'B', broken: true }
          ],
          stateOf: state => state,
          step: () => 'step'
        }
      }
    )

    expect(chart.initial).toBe('a')
    expect(chart.paths).toStrictEqual([{ to: 'b', steps: [], initial: true }])
    expect(brokenPathsMarkdown(chart)).toEqual(['- **B**: an initial state'])
  })

  it('words a path with trace where given, and arrows with step', () => {
    const chart = stateChart(door(false), {
      choices: () => commands,
      view: { ...view, trace: (state, command) => `${command._tag} from ${state.position}` }
    })

    expect(chart.paths).toEqual([
      { to: 'unsafe', steps: ['Lock from closed', 'Force from locked'] }
    ])
    expect(chart.steps).toContainEqual({ from: 'locked', to: 'unsafe', label: 'forced' })
  })

  it('leaves out steps the view does not describe', () => {
    const chart = stateChart(door(false), {
      choices: () => commands,
      view: {
        ...view,
        step: (_, command) => (Predicate.isTagged(command, 'Lock') ? 'lock' : undefined)
      }
    })

    expect(new Set(chart.steps.map(step => step.label))).toEqual(new Set(['lock']))
  })

  it('throws when the view names no chart state for a reached one', () => {
    expect(() =>
      stateChart(door(false), {
        choices: () => commands,
        view: { ...view, stateOf: ({ position }) => (position === 'open' ? 'ajar' : position) }
      })
    ).toThrow('the view names no chart state ajar')
  })

  // A state reached only through steps the chart leaves out is still a reached state.
  it('throws for an unnamed state that only undescribed steps reach', () => {
    expect(() =>
      stateChart(door(false), {
        choices: () => commands,
        view: {
          ...view,
          stateOf: ({ position }) => (position === 'open' ? 'ajar' : position),
          step: (state, command) =>
            state.position === 'open' || Predicate.isTagged(command, 'Open') ? undefined : 'step'
        }
      })
    ).toThrow('the view names no chart state ajar')
  })

  it('throws for a view that names two states alike, which no picture could tell apart', () => {
    expect(() =>
      stateChart(door(false), {
        choices: () => commands,
        view: {
          ...view,
          states: view.states.map(state =>
            state.key === 'open' ? { ...state, name: 'Closed' } : state
          )
        }
      })
    ).toThrow('the view names two states Closed')
  })

  it('throws past its state limit', () => {
    expect(() => stateChart(door(false), { choices: () => commands, view, limit: 2 })).toThrow(
      'more than 2 states'
    )
  })
})

describe('chartMermaid', () => {
  it('draws reached states and steps between them, not self-loops', () => {
    const mermaid = chartMermaid(chartOf(false))

    expect(mermaid.startsWith('```mermaid\nflowchart TB\n')).toBe(true)
    expect(mermaid).toContain('s2["Locked"]')
    expect(mermaid).toContain('s3["Locked, lock #quot;broken#quot;"]:::broken')
    expect(mermaid).toContain('s2 -->|"forced"| s3')
    expect(mermaid).not.toContain('s2 -->|"open"| s2')
    expect(mermaid).not.toContain('Never reached')
  })

  it('draws a reached state with no arrow, and escapes what Mermaid would read as markup', () => {
    const chart: StateChart = {
      title: 'Alone',
      initial: 'only',
      states: [{ key: 'only', name: '<b>#1</b> "first"', broken: false }],
      reached: ['only'],
      steps: [{ from: 'only', to: 'only', label: 'wait' }]
    }

    expect(chartMermaid(chart)).toContain('s0["#lt;b#gt;#35;1#lt;/b#gt; #quot;first#quot;"]')
  })

  // The line breaks between an arrow's labels are the drawing's own markup, never escaped.
  it('joins the labels of one arrow with line breaks, escaping each label', () => {
    const chart: StateChart = {
      title: 'Two ways',
      initial: 'a',
      states: [
        { key: 'a', name: 'A', broken: false },
        { key: 'b', name: 'B', broken: false }
      ],
      reached: ['a', 'b'],
      steps: [
        { from: 'a', to: 'b', label: 'go' },
        { from: 'a', to: 'b', label: 'x < y' }
      ]
    }

    expect(chartMermaid(chart)).toContain('s0 -->|"go<br/>x #lt; y"| s1')
  })

  // This view leaves out every step into or out of the broken state: it is still drawn.
  it('draws a state reached only through steps the chart leaves out', () => {
    const unsafe = (door: Door) => door.position === 'locked' && door.broken

    const chart = stateChart(door(false), {
      choices: () => commands,
      view: {
        ...view,
        step: (state, _, next) => (unsafe(state) || unsafe(next) ? undefined : 'step')
      }
    })

    expect(chart.reached).toContain('unsafe')
    expect(chart.steps.some(step => step.from === 'unsafe' || step.to === 'unsafe')).toBe(false)
    expect(chartMermaid(chart)).toContain('s3["Locked, lock #quot;broken#quot;"]:::broken')
  })
})

/** The indices `linkStyle` draws thick. */
const thickLinks = (mermaid: string) =>
  /linkStyle ([\d,]+) /u.exec(mermaid)?.[1]?.split(',').map(Number) ?? []

/** The link lines, in the order `linkStyle` indexes them. */
const links = (mermaid: string) =>
  mermaid.split('\n').filter(line => line.includes('-->') || line.includes('~~~'))

describe('chartChangeMermaid', () => {
  it('is undefined for the same chart, its paths aside', () => {
    expect(chartChangeMermaid(chartOf(false), chartOf(false))).toBeUndefined()

    // A base drawn before paths existed prints none: the drawing is still the same.
    const { paths: _, ...withoutPaths } = chartOf(false)

    expect(chartChangeMermaid(withoutPaths, chartOf(false))).toBeUndefined()
    expect(sameChart(chartOf(true), chartOf(true))).toBe(true)
  })

  // A red state the model never reaches is not in the picture, so naming one changes nothing
  // drawn; `watchedChange` names it instead.
  it('is undefined when only states the walk never reaches change, and names those', () => {
    const base = chartOf(false)

    const watching: StateChart = {
      ...base,
      states: [{ key: 'jammed', name: 'Jammed', broken: true }, ...base.states]
    }

    expect(sameChart(base, watching)).toBe(true)
    expect(chartChangeMermaid(base, watching)).toBeUndefined()
    expect(watchedChange(base, watching)).toEqual({ added: ['Jammed'], removed: [] })
    expect(watchedChange(watching, base)).toEqual({ added: [], removed: ['Jammed'] })

    // A new red state the walk reaches is in the picture already, so it is not listed.
    const reaching: StateChart = { ...watching, reached: ['jammed', ...base.reached] }

    expect(sameChart(base, reaching)).toBe(false)
    expect(watchedChange(base, reaching)).toEqual({ added: [], removed: [] })

    // An unreached state turned red is a failure newly watched for; turned back, one no longer.
    const gone = base.states.find(state => !base.reached.includes(state.key))

    const flip = (broken: boolean): StateChart => ({
      ...base,
      states: base.states.map(state => (state.key === gone?.key ? { ...state, broken } : state))
    })

    expect(gone).toBeDefined()
    expect(watchedChange(flip(false), flip(true))).toEqual({ added: [gone?.name], removed: [] })
    expect(watchedChange(flip(true), flip(false))).toEqual({ added: [], removed: [gone?.name] })

    // Neither the title (a heading) nor a state's key (Mermaid ids are positions) is drawn.
    const relabelled: StateChart = {
      ...base,
      title: 'Another title',
      initial: 'shut',
      states: base.states.map(state =>
        state.key === base.initial ? { ...state, key: 'shut' } : state
      ),
      reached: base.reached.map(key => (key === base.initial ? 'shut' : key)),
      steps: base.steps.map(step => ({
        ...step,
        from: step.from === base.initial ? 'shut' : step.from,
        to: step.to === base.initial ? 'shut' : step.to
      }))
    }

    expect(sameChart(base, relabelled)).toBe(true)

    // A reached state renamed is drawn, so it is a change, and it is not watched for.
    const renamed: StateChart = {
      ...base,
      states: base.states.map(state =>
        state.key === base.initial ? { ...state, name: 'Shut' } : state
      )
    }

    expect(sameChart(base, renamed)).toBe(false)
    expect(watchedChange(base, renamed)).toEqual({ added: [], removed: [] })
  })

  /** `chart` with one state's key renamed everywhere: a different chart, the same picture. */
  const rekeyed = (chart: StateChart, from: string, to: string): StateChart => {
    const key = (value: string) => (value === from ? to : value)

    const { paths, ...drawn } = chart

    const moved = {
      ...drawn,
      initial: key(chart.initial),
      states: chart.states.map(state => ({ ...state, key: key(state.key) })),
      reached: chart.reached.map(key),
      steps: chart.steps.map(step => ({ ...step, from: key(step.from), to: key(step.to) }))
    }

    return paths === undefined
      ? moved
      : { ...moved, paths: paths.map(path => ({ ...path, to: key(path.to) })) }
  }

  it('draws the removed steps thick before and the added ones thick after', () => {
    const change = chartChangeMermaid(chartOf(false), chartOf(true))
    const mermaid = change?.mermaid ?? ''
    const thick = thickLinks(mermaid).map(index => links(mermaid)[index]?.trim())

    // The bug opens a locked door: the self-loop it removes is drawn, and the step it adds.
    expect(thick).toEqual(['b2 -->|"open"| b2', 'a2 -->|"open"| a1'])

    // A key is not drawn: renamed beside the change, it makes no unchanged step thick.
    const rekeyedMermaid =
      chartChangeMermaid(chartOf(false), rekeyed(chartOf(true), 'closed', 'shut'))?.mermaid ?? ''

    expect(thickLinks(rekeyedMermaid).map(index => links(rekeyedMermaid)[index]?.trim())).toEqual(
      thick
    )

    // A chart from older code may repeat a name; its states stay apart, by their order.
    const twins = (to: string): StateChart => ({
      title: 'Twins',
      initial: 'a',
      states: [
        { key: 'a', name: 'A', broken: false },
        { key: 'b', name: 'A', broken: true }
      ],
      reached: ['a', 'b'],
      steps: [
        { from: 'a', to, label: 'go' },
        { from: 'a', to: 'b', label: 'stay' }
      ]
    })

    const twinsMermaid = chartChangeMermaid(twins('a'), twins('b'))?.mermaid ?? ''

    expect(thickLinks(twinsMermaid).map(index => links(twinsMermaid)[index]?.trim())).toEqual([
      'b0 -->|"go"| b0',
      'a0 -->|"go"| a1'
    ])
    expect(mermaid).toContain('subgraph b_frame ["Before"]')
    expect(mermaid).toContain('subgraph a_frame ["After"]')
    expect(mermaid).toContain('b_frame ~~~ a_frame')
    expect(change?.focused).toBe(false)
  })

  it('puts small changes side by side and larger ones one above the other', () => {
    const wide = (count: number): StateChart => ({
      title: 'Wide',
      initial: 's',
      reached: ['s', ...Array.from({ length: count }, (_, index) => `t${index}`)],
      states: [{ key: 's', name: 'Start', broken: false }].concat(
        Array.from({ length: count }, (_, index) => ({
          key: `t${index}`,
          name: `Target ${index}`,
          broken: false
        }))
      ),
      steps: Array.from({ length: count }, (_, index) => ({
        from: 's',
        to: `t${index}`,
        label: `go ${index}`
      }))
    })

    expect(chartChangeMermaid(wide(5), wide(6))?.mermaid).toContain('flowchart LR')

    const stacked = chartChangeMermaid(wide(7), wide(8))

    expect(stacked?.mermaid).toContain('flowchart TB')
    expect(stacked?.focused).toBe(false)

    // Past 12 arrows a side, only the states the change touches are drawn.
    const focused = chartChangeMermaid(wide(14), wide(15))

    expect(focused?.focused).toBe(true)
    // The state the change starts from is drawn on both sides, though Before has no arrow there.
    expect(focused?.mermaid).toContain('b0["Start"]')
    expect(focused?.mermaid).toContain('Target 14')
    expect(focused?.mermaid).not.toContain('Target 3"')
    expect(thickLinks(focused?.mermaid ?? '')).toHaveLength(1)

    // The focus finds each side's states by name, so a key renamed on one side keeps it.
    const refocused = chartChangeMermaid(wide(14), rekeyed(wide(15), 's', 'start'))

    expect(refocused?.mermaid).toBe(focused?.mermaid)
  })
})
