import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Option, Result, Schema } from 'effect'
import { graphChart, type ChartView, type StateChart } from './chart.ts'
import {
  checkerTestsSkipped,
  everystateChecker,
  EverystateChecker,
  everystateLauncher,
  type EverystateEnvironment
} from './everystate.ts'
import { stableKey } from './model.ts'

/**
 * Charts of TLA+ models: everystate dumps a model's reachable state graph
 * (`-dump dot,actionlabels`) and `graphChart` groups it by a view, as `stateChart` does for a
 * TypeScript model.
 */

/** A value as TLC prints it: records and functions become objects, sets and sequences arrays. */
export type TlaValue =
  | boolean
  | number
  | string
  | ReadonlyArray<TlaValue>
  | { readonly [key: string]: TlaValue }

const tokenPattern = /\s*(\|->|:>|@@|<<|>>|"(?:[^"\\]|\\.)*"|-?\d+|[A-Za-z_][\w]*|[[\](){},])/uy

const tokenize = (text: string) => {
  const tokens: Array<string> = []
  tokenPattern.lastIndex = 0

  while (tokenPattern.lastIndex < text.length) {
    const start = tokenPattern.lastIndex
    const match = tokenPattern.exec(text)

    if (match === null) {
      if (text.slice(start).trim() === '') break

      throw new Error(`Cannot read the TLA+ value at "${text.slice(start, start + 20)}"`)
    }

    tokens.push(match[1] ?? '')
  }

  return tokens
}

const tlaString = Schema.decodeUnknownResult(Schema.fromJsonString(Schema.String))

/** A string token's text (`"s\\"0"` is `s"0`). */
const stringToken = (token: string) => {
  const read = tlaString(token)

  if (Result.isFailure(read)) throw new Error(`Cannot read the TLA+ string ${token}`)

  return read.success
}

const identifier = /^[A-Za-z_]\w*$/u

/** Reads one value TLC printed: `[a |-> 1]`, `(w1 :> "idle" @@ w2 :> "done")`, `{}`, `<<1, 2>>`. */
export const parseTlaValue = (text: string): TlaValue => {
  const tokens = tokenize(text)
  let position = 0

  const peek = () => tokens[position]

  const take = (expected?: string) => {
    const token = tokens[position]

    if (token === undefined || (expected !== undefined && token !== expected))
      throw new Error(`Expected ${expected ?? 'a value'} in the TLA+ value ${text.trim()}`)

    position += 1

    return token
  }

  // Items up to `close`, separated by `separator`: none, or one, then one more after each
  // separator, so `{1 2}` and `{1,}` are refused.
  const list = <A>(close: string, separator: string, item: () => A) => {
    const items: Array<A> = []

    if (peek() === close) {
      take(close)

      return items
    }

    items.push(item())

    while (peek() !== close) {
      take(separator)
      items.push(item())
    }

    take(close)

    return items
  }

  // A function's domain value here: a model value, a string or a number, one token.
  const domain = () => {
    const token = take()

    if (token.startsWith('"')) return stringToken(token)

    if (identifier.test(token) || /^-?\d+$/u.test(token)) return token

    throw new Error(`A function with a compound domain in the TLA+ value ${text.trim()}`)
  }

  const value = (): TlaValue => {
    const token = take()

    if (token === '[')
      return Object.fromEntries(
        list(']', ',', () => {
          const field = take()

          if (!identifier.test(field))
            throw new Error(`Expected a field name in the TLA+ value ${text.trim()}`)

          take('|->')
          const entry: readonly [string, TlaValue] = [field, value()]

          return entry
        })
      )

    if (token === '(')
      return Object.fromEntries(
        list(')', '@@', () => {
          const key = domain()
          take(':>')
          const entry: readonly [string, TlaValue] = [key, value()]

          return entry
        })
      )

    if (token === '{') return list('}', ',', value)

    if (token === '<<') return list('>>', ',', value)

    if (token === 'TRUE' || token === 'FALSE') return token === 'TRUE'

    if (token.startsWith('"')) return stringToken(token)

    if (/^-?\d+$/u.test(token)) return Number(token)

    // A model value (`w1`) reads as its name; punctuation here is a malformed value.
    if (identifier.test(token)) return token

    throw new Error(`Unexpected ${token} in the TLA+ value ${text.trim()}`)
  }

  const result = value()

  if (position !== tokens.length) throw new Error(`Unread text in the TLA+ value ${text.trim()}`)

  return result
}

/** A model's reachable states, by everystate's fingerprint, and the actions between them. */
export type StateGraph = {
  readonly states: ReadonlyMap<string, { readonly [variable: string]: TlaValue }>
  readonly initial: ReadonlyArray<string>
  readonly edges: ReadonlyArray<{
    readonly from: string
    readonly to: string
    readonly action: string
  }>
}

const dotString = (quoted: string) =>
  quoted.replace(/\\(.)/gu, (_, escaped: string) => (escaped === 'n' ? '\n' : escaped))

/** A state as TLC prints it: one `/\ variable = value` conjunct per variable. */
const parseState = (text: string) =>
  Object.fromEntries(
    text
      .split(/^\/\\ /mu)
      .filter(part => part.trim() !== '')
      .map(part => {
        const equals = part.indexOf(' = ')

        if (equals === -1) throw new Error(`Cannot read the TLA+ state conjunct ${part.trim()}`)

        const entry: readonly [string, TlaValue] = [
          part.slice(0, equals).trim(),
          parseTlaValue(part.slice(equals + 3))
        ]

        return entry
      })
  )

/** Reads a graph everystate dumped with `-dump dot,actionlabels`: filled nodes are initial. */
export const parseStateGraph = (dot: string): StateGraph => {
  const states = new Map<string, { readonly [variable: string]: TlaValue }>()
  const initial: Array<string> = []
  const edges: Array<{ readonly from: string; readonly to: string; readonly action: string }> = []

  for (const match of dot.matchAll(/^(-?\d+) \[label="((?:[^"\\]|\\.)*)"([^\]]*)\];?$/gmu)) {
    const [, id = '', label = '', rest = ''] = match

    states.set(id, parseState(dotString(label)))

    if (rest.includes('filled')) initial.push(id)
  }

  for (const match of dot.matchAll(/^(-?\d+) -> (-?\d+) \[label="((?:[^"\\]|\\.)*)"/gmu)) {
    const [, from = '', to = '', action = ''] = match
    edges.push({ from, to, action: dotString(action) })
  }

  return { states, initial, edges }
}

/**
 * The graph a TLA+ view walks: each state decoded with `schema` (the variables the view reads),
 * initial states and each state's steps in a fixed order (by action, then by the state's printed
 * value, never by fingerprint), so the same model always gives the same paths.
 */
export const tlaGraph = <State>(graph: StateGraph, schema: Schema.Decoder<State>) => {
  const decode = Schema.decodeUnknownResult(schema)

  const decoded = new Map(
    [...graph.states].map(([id, state]) => {
      const result = decode(state)

      // A chart is drawn at import, by tests and `pnpm models:chart`: a state the view's schema
      // cannot read is a mistake in the chart file, reported where it is found.
      if (Result.isFailure(result))
        throw new Error(`The state graph's state ${id} does not decode: ${String(result.failure)}`)

      return [id, result.success]
    })
  )

  const stateOf = (id: string) => {
    const state = decoded.get(id)

    if (state === undefined) throw new Error(`The state graph has an edge to no state, ${id}`)

    return { id, state }
  }

  const printed = new Map([...graph.states].map(([id, state]) => [id, stableKey(state)]))

  const byValue = (a: string, b: string) =>
    (printed.get(a) ?? a).localeCompare(printed.get(b) ?? b, 'en')

  const out = new Map<string, Array<{ readonly action: string; readonly to: string }>>()

  for (const edge of graph.edges) out.set(edge.from, [...(out.get(edge.from) ?? []), edge])

  type Node = { readonly id: string; readonly state: State }

  return {
    initial: graph.initial.toSorted(byValue).map(stateOf),
    next: (node: Node) =>
      (out.get(node.id) ?? [])
        .toSorted((a, b) => a.action.localeCompare(b.action, 'en') || byValue(a.to, b.to))
        .map(edge => ({ command: edge.action, state: stateOf(edge.to) })),
    key: (node: Node) => node.id
  }
}

// This file is `packages/model-testing/src/tla.ts`: the repository root, whose `node_modules` holds
// the pinned everystate, is three levels up.
const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

/** A program and its leading arguments: the native checker, or Node running the launcher. */
export type EverystateCommand = { readonly file: string; readonly args: ReadonlyArray<string> }

/** The checker `pnpm models:check` would run (`everystateChecker`), as a command. */
const everystateCommand = (environment: EverystateEnvironment): EverystateCommand =>
  EverystateChecker.$match(everystateChecker(everystateLauncher(repositoryRoot), environment), {
    Native: ({ file }) => ({ file, args: [] }),
    Wasm: ({ launcher }) => ({ file: process.execPath, args: [launcher] }),
    Unusable: ({ message }) => {
      throw new Error(message)
    }
  })

/** The words that start a section of a TLC configuration. */
const configKeywords =
  /^(SPECIFICATION|INIT|NEXT|CONSTANTS?|INVARIANTS?|PROPERTY|PROPERTIES|CONSTRAINTS?|ACTION_CONSTRAINTS?|SYMMETRY|VIEW|CHECK_DEADLOCK|POSTCONDITION|ALIAS)\b/u

const checkKeywords = /^(INVARIANTS?|PROPERTY|PROPERTIES)\b/u

/**
 * `config` without its comments, `\\*` to the end of a line and `(* *)`, which may nest, as TLC
 * reads them: each becomes a space, so the words either side stay apart, and keeps its line
 * breaks; a string (`"a(*b"`) is copied whole, since a comment cannot start inside one.
 */
const withoutComments = (config: string) => {
  let text = ''
  let depth = 0
  let position = 0

  while (position < config.length) {
    const pair = config.slice(position, position + 2)
    const character = config.charAt(position)

    if (pair === '(*') {
      if (depth === 0) text += ' '

      depth += 1
      position += 2
    } else if (pair === '*)' && depth > 0) {
      depth -= 1
      position += 2
    } else if (depth > 0) {
      if (character === '\n') text += character

      position += 1
    } else if (pair === '\\*') {
      const end = config.indexOf('\n', position)
      text += ' '
      position = end === -1 ? config.length : end
    } else if (character === '"') {
      // To the closing quote, past escaped ones; an unclosed string runs to the end.
      const string = /^"(?:[^"\\]|\\[\s\S])*"?/u.exec(config.slice(position))?.[0] ?? character
      text += string
      position += string.length
    } else {
      text += character
      position += 1
    }
  }

  return text
}

/**
 * The configuration without its comments and checks, each section whole (its names may run over
 * the lines after its keyword): the dump then holds every reachable state, the ones that break an
 * invariant included, rather than stopping at the first.
 */
export const unchecked = (config: string) => {
  let inCheck = false

  return withoutComments(config)
    .split('\n')
    .filter(line => {
      const section = configKeywords.exec(line.trimStart())

      if (section !== null) inCheck = checkKeywords.test(section[1] ?? '')

      return !inCheck
    })
    .join('\n')
}

/** What a failed `execFileSync` carries: what the child printed, and why it ended. */
const decodeRunFailure = Schema.decodeUnknownOption(
  Schema.Struct({
    code: Schema.optional(Schema.Unknown),
    stdout: Schema.optional(Schema.String),
    stderr: Schema.optional(Schema.String),
    message: Schema.String
  })
)

/**
 * Why everystate stopped, from what it printed: its first `Error:` line and the line before it
 * (`Cannot find source file for module Missing.` then `Error: Parsing or semantic analysis
 * failed.`), else the last line.
 */
const checkerReason = (printed: string) => {
  const lines = printed
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '')

  const error = lines.findIndex(line => line.startsWith('Error:'))

  return error === -1 ? lines.at(-1) : lines.slice(Math.max(0, error - 1), error + 1).join(' ')
}

/**
 * Runs everystate on `spec` under `config` (both in `directory`), with its checks and deadlock
 * check off, and reads the graph it dumped. The native checker runs directly, as for
 * `pnpm models:check` (`everystateChecker`), so a timeout stops the process doing the work; the
 * dump needs it, so a checkout without one is refused.
 *
 * Refused before anything runs when `environment` (`process.env` by default) sets
 * `EVERYSTATE_TESTS=skip` (`checkerTestsSkipped`): that is the publish job holding the npm OIDC
 * token, and a chart imported there (a TLA+ `*.chart.ts` draws itself on import) must fail the
 * run, not run the checker beside the token (ADR 0017).
 */
export const dumpStateGraph = (
  directory: string,
  spec: string,
  config: string,
  options: {
    readonly command?: EverystateCommand
    readonly timeoutMs?: number
    readonly maxOutputBytes?: number
    readonly environment?: EverystateEnvironment
  } = {}
) => {
  const environment = options.environment ?? process.env

  if (checkerTestsSkipped(environment))
    throw new Error(
      `everystate does not run where EVERYSTATE_TESTS=skip (the job that holds the npm OIDC ` +
        `token): ${spec} (${config}) was to be dumped there; a test that draws a TLA+ chart is a ` +
        `*.checker.test.ts, which that job leaves out`
    )

  const command = options.command ?? everystateCommand(environment)

  const timeoutMs = options.timeoutMs ?? 5 * 60_000
  const maxOutputBytes = options.maxOutputBytes ?? 64 * 1024 * 1024

  if (command.file === process.execPath)
    throw new Error(
      `everystate has no native checker for ${process.platform}-${process.arch}; a state graph dump needs one`
    )

  const folder = mkdtempSync(join(tmpdir(), 'tla-chart-'))

  try {
    const configPath = join(folder, basename(config))
    const dumpPath = join(folder, 'graph.dot')

    writeFileSync(configPath, unchecked(readFileSync(join(directory, config), 'utf8')))

    try {
      execFileSync(
        command.file,
        [
          ...command.args,
          '-deadlock',
          '-config',
          configPath,
          '-dump',
          'dot,actionlabels',
          dumpPath,
          spec
        ],
        {
          cwd: directory,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          maxBuffer: maxOutputBytes,
          timeout: timeoutMs
        }
      )
    } catch (error) {
      const failure = decodeRunFailure(error)

      // Node stopped it at the time or output limit, as for `pnpm models:check`; else everystate
      // printed why, on stdout as TLC does.
      const reason = Option.isNone(failure)
        ? 'it could not run'
        : failure.value.code === 'ETIMEDOUT'
          ? `it did not finish within ${timeoutMs / 1000} s`
          : failure.value.code === 'ENOBUFS'
            ? `it printed more than ${maxOutputBytes} bytes`
            : (checkerReason(`${failure.value.stdout ?? ''}\n${failure.value.stderr ?? ''}`) ??
              failure.value.message)

      throw new Error(`everystate could not dump ${spec} (${config}): ${reason}`, { cause: error })
    }

    return parseStateGraph(readFileSync(dumpPath, 'utf8'))
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

/**
 * A TLA+ model's chart: everystate walks `spec` under `config` (its invariants dropped, so states
 * that break them are reached and drawn), each state is decoded with `schema`, and `view` groups
 * the states and names the actions. `directory` holds both files.
 */
export const tlaStateChart = <State>(options: {
  readonly directory: string
  readonly spec: string
  readonly config: string
  readonly schema: Schema.Decoder<State>
  readonly view: ChartView<State, string>
  readonly limit?: number
}): StateChart => {
  const graph = tlaGraph(
    dumpStateGraph(options.directory, options.spec, options.config),
    options.schema
  )

  const { view } = options

  return graphChart(graph, {
    view: {
      title: view.title,
      states: view.states,
      stateOf: node => view.stateOf(node.state),
      step: (node, action, next) => view.step(node.state, action, next.state),
      // Without `trace`, a path uses `step`'s words, as `graphChart` does.
      trace: (node, action, next) => (view.trace ?? view.step)(node.state, action, next.state)
    },
    key: graph.key,
    limit: options.limit ?? 100_000
  })
}
