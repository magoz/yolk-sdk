import { Schema } from 'effect'
import { outcomesOf, stableKey, type Model, type Tagged } from './model.ts'

/**
 * How a chart shows a model to a reader: its states grouped and named in the reader's words, and
 * its steps described the same way. Separate every state the model's promise tells apart, or a
 * change between two of them disappears inside one box.
 */
export type ChartView<State, Command> = {
  readonly title: string
  /** The chart's states in drawing order; `broken` marks one that breaks the model's promise. */
  readonly states: ReadonlyArray<{
    readonly key: string
    readonly name: string
    readonly broken?: boolean
  }>
  /** The key of the chart state a model state belongs to. */
  readonly stateOf: (state: State) => string
  /** A step in the reader's words, or undefined to leave it out of the chart. */
  readonly step: (state: State, command: Command, next: State) => string | undefined
  /**
   * A step as a path into a broken state tells it, when an arrow's label is too general to follow
   * (which writer, doing what); `step` by default. Undefined leaves it out of the path.
   */
  readonly trace?: (state: State, command: Command, next: State) => string | undefined
}

export const ChartState = Schema.Struct({
  key: Schema.String,
  name: Schema.String,
  broken: Schema.Boolean
})

export const ChartStep = Schema.Struct({
  from: Schema.String,
  to: Schema.String,
  label: Schema.String
})

export type ChartStep = typeof ChartStep.Type

/**
 * A shortest way into a broken state: the described steps along it, from an initial state.
 * `initial` is there, true, when the broken state holds an initial state, so the way is empty.
 */
export const ChartPath = Schema.Struct({
  to: Schema.String,
  steps: Schema.Array(Schema.String),
  initial: Schema.optionalKey(Schema.Literal(true))
})

export type ChartPath = typeof ChartPath.Type

/** A model's reachable states and steps as a reader sees them: what `pnpm models:chart` draws. */
export const StateChart = Schema.Struct({
  title: Schema.String,
  initial: Schema.String,
  /** Every state the view names, reached or not, in drawing order. */
  states: Schema.Array(ChartState),
  /** The keys of the states the walk reached, in drawing order, through any step. */
  reached: Schema.Array(Schema.String),
  /** Every described step between reached states, self-loops included, once each and sorted. */
  steps: Schema.Array(ChartStep),
  /**
   * A shortest path into each reached broken state, in drawing order. Optional: a base drawn
   * before paths existed prints none.
   */
  paths: Schema.optionalKey(Schema.Array(ChartPath))
})

export type StateChart = typeof StateChart.Type

/** A graph to chart: its initial states, and each state's steps (a command and the next state). */
export type ChartGraph<State, Command> = {
  readonly initial: ReadonlyArray<State>
  readonly next: (
    state: State
  ) => ReadonlyArray<{ readonly command: Command; readonly state: State }>
}

/**
 * Walks every state of `graph` breadth first and groups what it finds by `view`; the chart's
 * initial state is the first initial state's. A broken chart state's path is the one to the first
 * state the walk reached in it, so no other is shorter in steps. Throws when the view names no
 * chart state for a reached one, or when more than `limit` (10 000) states are reached.
 */
export const graphChart = <State, Command>(
  graph: ChartGraph<State, Command>,
  options: {
    readonly view: ChartView<State, Command>
    readonly key?: (state: State) => string
    readonly limit?: number
  }
): StateChart => {
  const { view } = options
  const key = options.key ?? stableKey
  const limit = options.limit ?? 10_000
  const order = new Map(view.states.map((state, index) => [state.key, index]))
  const broken = new Set(view.states.flatMap(state => (state.broken === true ? [state.key] : [])))
  const [first] = graph.initial

  if (first === undefined) throw new Error(`${view.title}: the graph has no initial state`)

  // A picture tells its boxes apart by name: two states under one name could not be told apart.
  const repeated = view.states.find(
    (state, index) => view.states.findIndex(other => other.name === state.name) !== index
  )

  if (repeated !== undefined)
    throw new Error(`${view.title}: the view names two states ${repeated.name}`)

  const chartState = (state: State) => {
    const chartKey = view.stateOf(state)

    if (!order.has(chartKey))
      throw new Error(`${view.title}: the view names no chart state ${chartKey}`)

    return chartKey
  }

  type Visit = {
    readonly state: State
    readonly path: ReadonlyArray<string>
    readonly initial: boolean
  }

  const seen = new Set<string>()
  const queue: Array<Visit> = []

  const visit = (state: State, path: ReadonlyArray<string>, initial: boolean) => {
    const stateKey = key(state)

    if (seen.has(stateKey)) return

    seen.add(stateKey)
    queue.push({ state, path, initial })

    if (seen.size > limit) throw new Error(`${view.title}: more than ${limit} states`)
  }

  for (const state of graph.initial) visit(state, [], true)

  const steps = new Map<string, ChartStep>()
  const reached = new Set<string>()
  const paths = new Map<string, ChartPath>()

  for (const { state, path, initial } of queue) {
    // Every reached state needs a chart state, whether or not a described step reaches it.
    const from = chartState(state)

    reached.add(from)

    // Initial states are queued first, so a broken state holding one gets its empty path.
    if (broken.has(from) && !paths.has(from))
      paths.set(
        from,
        initial ? { to: from, steps: path, initial: true } : { to: from, steps: path }
      )

    for (const next of graph.next(state)) {
      const label = view.step(state, next.command, next.state)

      if (label !== undefined) {
        const step = { from, to: chartState(next.state), label }
        steps.set(stableKey(step), step)
      }

      const told = view.trace === undefined ? label : view.trace(state, next.command, next.state)

      visit(next.state, told === undefined ? path : [...path, told], false)
    }
  }

  const rank = (chartKey: string) => order.get(chartKey) ?? order.size
  const drawn = view.states.map(state => state.key)

  return {
    title: view.title,
    initial: chartState(first),
    states: view.states.map(state => ({ ...state, broken: state.broken === true })),
    reached: drawn.filter(chartKey => reached.has(chartKey)),
    steps: [...steps.values()].toSorted(
      (a, b) =>
        rank(a.from) - rank(b.from) ||
        rank(a.to) - rank(b.to) ||
        a.label.localeCompare(b.label, 'en')
    ),
    paths: drawn.flatMap(chartKey => {
      const path = paths.get(chartKey)

      return path === undefined ? [] : [path]
    })
  }
}

/**
 * Walks every state the model reaches from its initial state, trying each of `choices` and every
 * outcome of each step, and groups what it finds by `view` (`graphChart`).
 */
export const stateChart = <State, Command extends Tagged, Response extends Tagged, Observation>(
  model: Model<State, Command, Response, Observation>,
  options: {
    readonly choices: (state: State) => ReadonlyArray<Command>
    readonly view: ChartView<State, Command>
    readonly key?: (state: State) => string
    readonly limit?: number
  }
): StateChart =>
  graphChart(
    {
      initial: [model.initial],
      next: state =>
        options.choices(state).flatMap(command =>
          outcomesOf(model.step(state, command)).map(outcome => ({
            command,
            state: outcome.state
          }))
        )
    },
    options
  )

const stepKey = (step: ChartStep) => `${step.from}\u0000${step.to}\u0000${step.label}`

/**
 * What a chart draws: the states it reached, in order, as named and marked, and its steps between
 * them by position. The title (a heading, not drawn), state keys (Mermaid ids are positions),
 * states the walk never reached, the initial state and the paths are not in the picture.
 */
const drawing = (chart: StateChart) => {
  const drawn = chart.states.filter(state => chart.reached.includes(state.key))
  const position = (key: string) => drawn.findIndex(state => state.key === key)

  return {
    states: drawn.map(state => ({ name: state.name, broken: state.broken })),
    steps: chart.steps.map(step => ({
      from: position(step.from),
      to: position(step.to),
      label: step.label
    }))
  }
}

/** Whether two charts draw the same picture: the same states and steps under the same names. */
export const sameChart = (a: StateChart, b: StateChart) =>
  stableKey(drawing(a)) === stableKey(drawing(b))

/**
 * What a change made the chart watch for (`added`) or stop watching for (`removed`) without
 * drawing it: the broken states one side does not reach whose key the other side does not mark
 * broken, so a state turned red counts too. Keys decide: a red state renamed under its key is the
 * same failure, and is not listed.
 */
export const watchedChange = (before: StateChart, after: StateChart) => {
  const unreachedBroken = (chart: StateChart, other: StateChart) => {
    const named = new Set(other.states.filter(state => state.broken).map(state => state.key))

    return chart.states
      .filter(state => state.broken && !chart.reached.includes(state.key) && !named.has(state.key))
      .map(state => state.name)
  }

  return { added: unreachedBroken(after, before), removed: unreachedBroken(before, after) }
}

/**
 * The broken states `chart` reaches, each with a shortest path into it in the reader's words, as
 * Markdown list items; none when it reaches no broken state or was drawn without paths.
 */
export const brokenPathsMarkdown = (chart: StateChart) =>
  (chart.paths ?? []).map(({ to, steps, initial }) => {
    const name = chart.states.find(state => state.key === to)?.name ?? to

    // No described step: an initial state, or a state only steps the view leaves out reach.
    const way =
      steps.length > 0
        ? steps.join(' → ')
        : initial === true
          ? 'an initial state'
          : 'only by steps the chart leaves out'

    return `- **${name}**: ${way}`
  })

/** A changed chart is drawn focused on the states its change touches past this many arrows. */
const focusPast = 12

/** Before and after sit side by side up to this many arrows on a side; stacked beyond it. */
const sideBySidePast = 6

type Drawn = { readonly from: string; readonly to: string; readonly labels: ReadonlyArray<string> }

type Side = {
  readonly prefix: string
  readonly title: string
  readonly chart: StateChart
  /** Steps drawn thick: removed ones on the before side, added ones on the after side. */
  readonly changed: ReadonlySet<string>
}

/** Text in Mermaid's entity codes, so a name or label is never read as markup. */
const escaped = (text: string) =>
  text
    .replaceAll('#', '#35;')
    .replaceAll('"', '#quot;')
    .replaceAll('<', '#lt;')
    .replaceAll('>', '#gt;')

/** Texts as one quoted Mermaid label: each escaped, then joined by line breaks. */
const quoted = (...texts: ReadonlyArray<string>) => `"${texts.map(escaped).join('<br/>')}"`

/** Groups one side's steps into arrows: unchanged steps per pair, changed ones apart. */
const arrows = (side: Side, states: ReadonlySet<string> | undefined) => {
  const unchanged = new Map<string, Drawn>()
  const changed = new Map<string, Drawn>()

  for (const step of side.chart.steps) {
    const isChanged = side.changed.has(stepKey(step))
    const shown = states === undefined || (states.has(step.from) && states.has(step.to))

    // An unchanged step that stays in its state says nothing about the change: left out.
    if (!shown || (!isChanged && step.from === step.to)) continue

    const group = isChanged ? changed : unchanged
    const pair = `${step.from}\u0000${step.to}`
    const drawn = group.get(pair)

    group.set(pair, {
      from: step.from,
      to: step.to,
      labels: [...(drawn?.labels ?? []), step.label]
    })
  }

  return [
    ...[...unchanged.values()].map(drawn => ({ drawn, thick: false })),
    ...[...changed.values()].map(drawn => ({ drawn, thick: true }))
  ]
}

const sideLines = (side: Side, states: ReadonlySet<string> | undefined, indent: string) => {
  const drawn = arrows(side, states)

  // Every reached state is drawn, with an arrow or without (a state with only self-loops).
  const used = new Set(side.chart.reached.filter(key => states === undefined || states.has(key)))

  const id = (chartKey: string) =>
    `${side.prefix}${side.chart.states.findIndex(state => state.key === chartKey)}`

  const nodes = side.chart.states
    .filter(state => used.has(state.key))
    .map(
      state => `${indent}${id(state.key)}[${quoted(state.name)}]${state.broken ? ':::broken' : ''}`
    )

  const links = drawn.map(
    ({ drawn }) => `${indent}${id(drawn.from)} -->|${quoted(...drawn.labels)}| ${id(drawn.to)}`
  )

  return { lines: [...nodes, ...links], thick: drawn.map(({ thick }) => thick) }
}

// Only what reads in both of GitHub's themes: no fill, a grey border, one red for broken states.
const classes = [
  '  classDef default fill:none,stroke:#8c959f',
  '  classDef broken fill:none,stroke:#cf222e,stroke-width:2px'
]

const fence = (lines: ReadonlyArray<string>) => ['```mermaid', ...lines, '```'].join('\n')

/** A chart on its own, as GitHub draws a Mermaid block. Steps that stay in a state are left out. */
export const chartMermaid = (chart: StateChart) => {
  const side = { prefix: 's', title: chart.title, chart, changed: new Set<string>() }
  const { lines } = sideLines(side, undefined, '  ')

  return fence(['flowchart TB', ...lines, ...classes])
}

/**
 * Each state's key mapped to how the picture identifies it: its name, and, since a chart drawn
 * before views had to name states apart may repeat a name, how many states before it share that
 * name. A key is not drawn, so it is not part of it.
 */
const drawnIdentities = (chart: StateChart): ReadonlyMap<string, string> => {
  const seen = new Map<string, number>()

  return new Map(
    chart.states.map(state => {
      const count = seen.get(state.name) ?? 0
      seen.set(state.name, count + 1)

      return [state.key, `${state.name}\u0001${count}`]
    })
  )
}

/**
 * The change between two charts as one Mermaid block: a Before and an After frame, with the steps
 * the change removed (before) and added (after) drawn thick. Past `focusPast` arrows on a side,
 * only the states a changed step touches are drawn. Undefined when the charts are the same.
 */
export const chartChangeMermaid = (before: StateChart, after: StateChart) => {
  if (sameChart(before, after)) return undefined

  const beforeIds = drawnIdentities(before)
  const afterIds = drawnIdentities(after)

  const shown = (ids: ReadonlyMap<string, string>) => (step: ChartStep) =>
    `${ids.get(step.from) ?? step.from}\u0000${ids.get(step.to) ?? step.to}\u0000${step.label}`

  const beforeShown = new Set(before.steps.map(shown(beforeIds)))
  const afterShown = new Set(after.steps.map(shown(afterIds)))
  const removed = before.steps.filter(step => !afterShown.has(shown(beforeIds)(step)))
  const added = after.steps.filter(step => !beforeShown.has(shown(afterIds)(step)))

  const sides: ReadonlyArray<Side> = [
    { prefix: 'b', title: 'Before', chart: before, changed: new Set(removed.map(stepKey)) },
    { prefix: 'a', title: 'After', chart: after, changed: new Set(added.map(stepKey)) }
  ]

  const largest = Math.max(...sides.map(side => arrows(side, undefined).length))

  const touched = new Set([
    ...removed.flatMap(step => [beforeIds.get(step.from), beforeIds.get(step.to)]),
    ...added.flatMap(step => [afterIds.get(step.from), afterIds.get(step.to)])
  ])

  const focused = largest > focusPast && touched.size > 0

  // Each side's own keys for the states a changed step touches, found as the picture shows them.
  const focus = (side: Side, ids: ReadonlyMap<string, string>) =>
    focused
      ? new Set(
          side.chart.states.filter(state => touched.has(ids.get(state.key))).map(state => state.key)
        )
      : undefined

  const drawn = sides.map((side, index) =>
    sideLines(side, focus(side, index === 0 ? beforeIds : afterIds), '    ')
  )

  const sideBySide = Math.max(...drawn.map(side => side.thick.length)) <= sideBySidePast

  const thick = drawn
    .flatMap(side => side.thick)
    .flatMap((isThick, index) => (isThick ? [index] : []))

  const lines = [
    sideBySide ? 'flowchart LR' : 'flowchart TB',
    ...sides.flatMap((side, index) => [
      `  subgraph ${side.prefix}_frame [${quoted(side.title)}]`,
      '    direction TB',
      ...(drawn[index]?.lines ?? []),
      '  end'
    ]),
    // An invisible link orders the frames: before first.
    '  b_frame ~~~ a_frame',
    ...(thick.length > 0 ? [`  linkStyle ${thick.join(',')} stroke-width:3.5px`] : []),
    ...classes,
    '  style b_frame fill:none,stroke:#8c959f,stroke-dasharray:4 3',
    '  style a_frame fill:none,stroke:#8c959f,stroke-dasharray:4 3'
  ]

  return { mermaid: fence(lines), focused }
}
