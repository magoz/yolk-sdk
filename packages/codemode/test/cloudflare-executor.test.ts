import { constants, createContext, runInContext } from 'node:vm'
import { Effect, Option, Predicate, Stream } from 'effect'
import * as Schema from 'effect/Schema'
import { describe, expect, it, vi } from '@effect/vitest'
import {
  modelVisibleToolError,
  makeTool,
  streamedToolArgumentPlaceholder,
  toolStreamedArgument
} from '@yolk-sdk/agent/tools'
import {
  defaultDynamicWorkerCpuMs,
  makeDynamicWorkerCodeModeExecutor,
  maxDynamicWorkerHostCallFailureReports,
  type WorkerLoader,
  type WorkerLoaderCode
} from '../src/cloudflare.ts'
import { importsModule } from '../src/cloudflare-reusable.ts'
import { rejectionPrefix } from '../src/guard.ts'
import {
  makeCodeModeTool,
  type CodeModeExecuteOptions,
  type CodeModeInternalError,
  type CodeModeInternalErrorObserver
} from '../src/index.ts'
import { moduleOf, QueryParams, runCode, text, type TestContext } from './fixtures.ts'

// Workers cannot run here, so two fake Worker Loaders stand in: `vmLoader` evaluates the module
// the executor builds in a fresh Node VM context per execution (what a fresh isolate gives the
// script: its own globals), and `controlledLoader` hands `run` to the test.

const workerEntrypointShim = 'class WorkerEntrypoint {}'

// A reused isolate's main module imports its script's, which cannot name the main one's bindings.
const reusedImports = `import { WorkerEntrypoint } from "cloudflare:workers";
import scriptOf from "./body.js";`

// What an isolate's global has beside the language's: it is an event target, and some of it is
// behind getters.
const workerGlobals = `
  globalThis.EventTarget = class EventTarget {
    addEventListener() { return 'added' }
    removeEventListener() {}
    dispatchEvent() {}
  };
  globalThis.addEventListener = EventTarget.prototype.addEventListener;
  const navigator = { userAgent: 'test', agent: {} };
  Object.defineProperty(globalThis, 'navigator', { get: () => navigator, configurable: true });`

const bodyKey = '__yolkTestBody'

// An isolate has Web streams and `TextEncoder`; a VM context has neither, so the host's are lent
// as lexical bindings, which the prelude's lockdown (it freezes what the global object reaches)
// never sees: freezing the host's would freeze this process's built-ins.
const webGlobalsKey = '__yolkTestWebGlobals'

const webGlobalsShim = `const { ReadableStream, TextEncoder } = globalThis.${webGlobalsKey};
delete globalThis.${webGlobalsKey};`

// Any class can be constructed without arguments; `run` is what the executor checks for.
const isConstructor = (value: unknown): value is new () => unknown => Predicate.isFunction(value)

/** Evaluates the isolate's main module as workerd would load it, in a fresh VM context. */
const instantiate = (code: WorkerLoaderCode) => {
  const source = code.modules[code.mainModule]

  if (source === undefined) throw new Error(`No main module ${code.mainModule}`)

  const importLine = 'import { WorkerEntrypoint } from "cloudflare:workers";'
  const exportLine = 'export default class CodeModeScript extends WorkerEntrypoint {'

  const body = code.modules['body.js']
  const imports = body === undefined ? importLine : reusedImports

  if (!source.startsWith(imports) || !source.includes(exportLine)) {
    throw new Error('Unexpected module shape')
  }

  // The module's default export becomes the script's completion value.
  const script = `${webGlobalsShim}\n${source
    .replace(imports, workerEntrypointShim)
    .replace(
      exportLine,
      'const CodeModeScript = class extends WorkerEntrypoint {'
    )}\nCodeModeScript`

  // An ordinary global, as an isolate has: a contextified one mishandles the prelude making the
  // built-in globals read-only (`defineProperty` without a value stores `undefined`).
  const context = createContext(constants.DONT_CONTEXTIFY)

  Object.defineProperty(context, webGlobalsKey, {
    value: { ReadableStream, TextEncoder },
    configurable: true
  })

  const evaluate = () => {
    if (body === undefined) return runInContext(script, context)

    // Each module in a function of its own: neither sees the other's bindings.
    const evaluated = body
      .replace('Object.freeze(import.meta);', '')
      .replace('export default', `globalThis.${bodyKey} =`)

    runInContext(`(() => {${workerGlobals}})()`, context)
    runInContext(`(() => { "use strict"; ${evaluated} })()`, context)

    const main = script.replace(/\nCodeModeScript$/, '\nreturn CodeModeScript')

    return runInContext(
      `((scriptOf) => { "use strict"; delete globalThis.${bodyKey}; ${main} })(globalThis.${bodyKey})`,
      context
    )
  }

  const Script: unknown = evaluate()

  if (!isConstructor(Script)) throw new Error('The module exports no entrypoint class')

  return new Script()
}

const loaded: Array<WorkerLoaderCode> = []

/** For loaders of executions without a `reuseKey`. */
const neverReused = () => {
  throw new Error('get() is only for a reuseKey')
}

const vmLoader: WorkerLoader = {
  load: code => {
    loaded.push(code)

    return { getEntrypoint: () => instantiate(code) }
  },
  get: neverReused
}

const vmExecutor = makeDynamicWorkerCodeModeExecutor({ loader: () => vmLoader })

const controlledLoader = (
  run: (...args: ReadonlyArray<unknown>) => Promise<unknown>,
  onInternalError?: CodeModeInternalErrorObserver
) => {
  const loader: WorkerLoader = {
    load: () => ({ getEntrypoint: () => ({ run }) }),
    get: neverReused
  }

  return onInternalError === undefined
    ? makeDynamicWorkerCodeModeExecutor({ loader: () => loader })
    : makeDynamicWorkerCodeModeExecutor({ loader: () => loader, onInternalError })
}

const options = (overrides: Partial<CodeModeExecuteOptions> = {}): CodeModeExecuteOptions => ({
  tools: [],
  globals: [],
  timeoutMs: 5000,
  memoryLimitBytes: 64 * 1024 * 1024,
  store: {},
  signal: new AbortController().signal,
  ...overrides
})

describe('makeDynamicWorkerCodeModeExecutor', () => {
  it('loads an isolate without network access and runs TypeScript scripts in it', async () => {
    loaded.length = 0

    const result = await vmExecutor.execute('const n: number = 2\nreturn n * 21', options())

    expect(result).toEqual({
      ok: true,
      value: 42,
      output: [],
      storeWrites: { set: {}, delete: [] }
    })
    expect(loaded).toHaveLength(1)
    expect(loaded[0]).toMatchObject({
      compatibilityDate: '2026-05-12',
      mainModule: 'script.js',
      globalOutbound: null,
      limits: { cpuMs: 500 }
    })
    expect(loaded[0]?.modules['script.js']).not.toContain(
      'Object.defineProperty(globalThis, "console"'
    )
  })

  it('calls tools and globals on the host and collects output in order', async () => {
    const calls: Array<unknown> = []

    const result = await vmExecutor.execute(
      [
        'const hits = await tools.search_docs({ query: "q", when: new Date(0) })',
        'console.log("found", hits.length)',
        'text({ total: await sum(1, 2) })',
        'return hits'
      ].join('\n'),
      options({
        tools: [
          {
            name: 'search-docs',
            execute: async args => {
              calls.push(args)

              return [{ id: 'a' }]
            }
          }
        ],
        globals: [
          {
            name: 'sum',
            spread: true,
            execute: async args => (Array.isArray(args) ? args.reduce((a, b) => a + b, 0) : 0)
          }
        ]
      })
    )

    expect(calls).toEqual([{ query: 'q', when: '1970-01-01T00:00:00.000Z' }])
    expect(result).toMatchObject({
      ok: true,
      value: [{ id: 'a' }],
      output: [
        { type: 'text', text: 'found 1' },
        { type: 'text', text: '{"total":3}' }
      ]
    })
  })

  it('reads the store and reports writes of successful scripts', async () => {
    const result = await vmExecutor.execute(
      'store("count", load("count") + 1)\nstore("gone", undefined)\nreturn load("count")',
      options({ store: { count: 1, gone: 'x' } })
    )

    expect(result).toEqual({
      ok: true,
      value: 2,
      output: [],
      storeWrites: { set: { count: 2 }, delete: ['gone'] }
    })
  })

  it('applies the tools guard before a call leaves the isolate', async () => {
    let executed = false

    const result = await vmExecutor.execute(
      'await tools.write({ when: new Date(NaN) })',
      options({
        tools: [
          {
            name: 'write',
            execute: async () => {
              executed = true
            }
          }
        ]
      })
    )

    expect(executed).toBe(false)
    expect(result.ok).toBe(false)
    expect(result.error?.message).toBe(
      'TypeError: tools.write: argument at when is an invalid Date; pass a valid Date or an ISO string'
    )
  })

  it('rejects unbound tools with their hint', async () => {
    const result = await vmExecutor.execute(
      'await tools.deploy({})',
      options({ unbound: [{ key: 'deploy', message: 'Stage deploy with stage()' }] })
    )

    expect(result.error?.message).toBe('TypeError: Stage deploy with stage()')
  })

  it('reports script errors and parse failures as script errors', async () => {
    const thrown = await vmExecutor.execute('throw new RangeError("too far")', options())
    const unparsable = await vmExecutor.execute('return (', options())

    expect(thrown).toMatchObject({
      ok: false,
      error: { kind: 'script', message: 'RangeError: too far' }
    })
    expect(unparsable.error?.kind).toBe('script')
    expect(unparsable.error?.message).toMatch(/^The script could not be parsed/)
  })

  it('fails a script that prints past the output limit', async () => {
    const result = await vmExecutor.execute('while (true) console.log("")', options())

    expect(result).toMatchObject({ ok: false, error: { kind: 'script' } })
    expect(result.error?.message).toContain('script output exceeded the limit')
  })

  it('times out a script that does not finish and aborts its tool calls', async () => {
    let toolSignal: AbortSignal | undefined

    const result = await vmExecutor.execute(
      'await tools.wait({})',
      options({
        timeoutMs: 50,
        tools: [
          {
            name: 'wait',
            execute: (_args, { signal }) => {
              toolSignal = signal

              return new Promise(() => undefined)
            }
          }
        ]
      })
    )

    expect(result).toEqual({
      ok: false,
      error: { kind: 'timeout', message: 'Execution timed out after 50 ms' },
      output: []
    })
    expect(toolSignal?.aborted).toBe(true)
  })

  it('ends with aborted when the caller aborts, before or during the run', async () => {
    const before = new AbortController()

    before.abort()

    let release: (() => void) | undefined

    const pending = controlledLoader(
      () =>
        new Promise(resolve => {
          release = () => resolve({ ok: true, payload: null, writes: null, output: [] })
        })
    )

    const during = new AbortController()
    const running = pending.execute('return 1', options({ signal: during.signal }))

    during.abort()

    expect(await vmExecutor.execute('return 1', options({ signal: before.signal }))).toMatchObject({
      error: { kind: 'aborted' }
    })
    expect(await running).toMatchObject({ ok: false, error: { kind: 'aborted' } })
    release?.()
  })

  it('maps malformed replies to sandbox errors', async () => {
    const malformed = controlledLoader(async () => ({ ok: 'yes' }))

    const badWrites = controlledLoader(async () => ({
      ok: true,
      payload: '1',
      writes: '[["k","{not json"]]',
      output: []
    }))

    expect(await malformed.execute('return 1', options())).toMatchObject({
      error: { kind: 'sandbox', message: 'The script returned a malformed result.' }
    })
    expect(await badWrites.execute('return 1', options())).toMatchObject({
      error: { kind: 'sandbox', message: 'The script reported store writes that are not JSON.' }
    })
  })

  it('decodes output items and drops unknown ones', async () => {
    const executor = controlledLoader(async () => ({
      ok: false,
      payload: JSON.stringify({ name: 'Error', message: 'boom', stack: 'Error: boom\n    at x' }),
      writes: null,
      output: [
        { type: 'text', text: 'a' },
        { type: 'image', data: 'AAAA', mimeType: 'image/png' },
        { type: 'audio', data: 'x' }
      ]
    }))

    expect(await executor.execute('return 1', options())).toEqual({
      ok: false,
      error: { kind: 'script', message: 'Error: boom', stack: 'Error: boom\n    at x' },
      output: [
        { type: 'text', text: 'a' },
        { type: 'image', data: 'AAAA', mimeType: 'image/png' }
      ]
    })
  })
})

type Host = {
  call(kind: string, name: string, argsJson: string | null, outputJson?: unknown): Promise<unknown>
  reportCallFailure?(cause: unknown): Promise<void>
}

const isHost = (value: unknown): value is Host =>
  Predicate.hasProperty(value, 'call') && Predicate.isFunction(value.call)

type Runnable = { run(...args: ReadonlyArray<unknown>): Promise<unknown> }

const isRunnable = (value: unknown): value is Runnable =>
  Predicate.hasProperty(value, 'run') && Predicate.isFunction(value.run)

/**
 * `vmLoader` whose isolate reaches the host through `wrap(host)`: records each call's reply
 * promise (what the isolate waits on) or stands in for a failing RPC.
 */
const wrappingExecutor = (
  wrap: (host: Host) => Host,
  onInternalError?: CodeModeInternalErrorObserver
) => {
  const loader: WorkerLoader = {
    load: code => ({
      getEntrypoint: () => {
        const instance = instantiate(code)

        if (!isRunnable(instance)) throw new Error('No run method')

        return {
          run: (host: unknown, ...rest: ReadonlyArray<unknown>) => {
            if (!isHost(host)) throw new Error('No host')

            return instance.run(wrap(host), ...rest)
          }
        }
      }
    }),
    get: neverReused
  }

  return onInternalError === undefined
    ? makeDynamicWorkerCodeModeExecutor({ loader: () => loader })
    : makeDynamicWorkerCodeModeExecutor({ loader: () => loader, onInternalError })
}

const recordingExecutor = () => {
  const replies: Array<Promise<unknown>> = []

  const executor = wrappingExecutor(host => ({
    call: (kind, name, argsJson) => {
      const reply = host.call(kind, name, argsJson)

      replies.push(reply)

      return reply
    }
  }))

  return { executor, replies }
}

const unsettled = Symbol('unsettled')

/** The reply, or `unsettled` when it is still pending after `ms`. */
const settledWithin = (reply: Promise<unknown> | undefined, ms = 200) =>
  Promise.race([
    reply ?? Promise.resolve(unsettled),
    new Promise(resolve => setTimeout(() => resolve(unsettled), ms))
  ])

const endedMessage =
  'The script ended before this call settled; await every tool call before returning.'

const endedToolReply = {
  ok: false,
  message: `${rejectionPrefix}${JSON.stringify({ message: endedMessage })}`
}

const endedGlobalReply = { ok: false, message: endedMessage }

/** A tool that never settles and records the signal it got. */
const hangingTool = (signals: Array<AbortSignal>) => ({
  name: 'slow',
  execute: (_args: unknown, { signal }: { readonly signal: AbortSignal }) => {
    signals.push(signal)

    return new Promise<unknown>(() => undefined)
  }
})

describe('Dynamic Worker limits and lifetime', () => {
  it('loads every script with a CPU limit, 500 ms unless configured', async () => {
    const codes: Array<WorkerLoaderCode> = []

    const loader: WorkerLoader = {
      load: code => {
        codes.push(code)

        return { getEntrypoint: () => instantiate(code) }
      },
      get: neverReused
    }

    const custom = makeDynamicWorkerCodeModeExecutor({ loader: () => loader, cpuMs: 25.7 })
    const fallback = makeDynamicWorkerCodeModeExecutor({ loader: () => loader })

    expect(await custom.execute('return 1', options())).toMatchObject({ ok: true, value: 1 })
    expect(await fallback.execute('return 1', options())).toMatchObject({ ok: true, value: 1 })
    expect(defaultDynamicWorkerCpuMs).toBe(500)
    expect(codes.map(code => code.limits)).toEqual([{ cpuMs: 25 }, { cpuMs: 500 }])
  })

  it('answers calls the script did not await once it returns', async () => {
    const { executor, replies } = recordingExecutor()
    const signals: Array<AbortSignal> = []

    const result = await executor.execute(
      // Not awaited; the catches only keep the VM's rejections handled.
      'tools.slow({}).catch(() => {})\nfind("x").catch(() => {})\nreturn 1',
      options({
        tools: [hangingTool(signals)],
        globals: [{ name: 'find', execute: () => new Promise(() => undefined) }]
      })
    )

    expect(result).toMatchObject({ ok: true, value: 1 })
    expect(replies).toHaveLength(2)
    expect(await settledWithin(replies[0])).toEqual(endedToolReply)
    expect(await settledWithin(replies[1])).toEqual(endedGlobalReply)
    expect(signals.map(signal => signal.aborted)).toEqual([true])
  })

  it('answers pending calls when the execution times out', async () => {
    const { executor, replies } = recordingExecutor()
    const signals: Array<AbortSignal> = []

    const result = await executor.execute(
      'await tools.slow({})',
      options({ timeoutMs: 50, tools: [hangingTool(signals)] })
    )

    expect(result.error?.kind).toBe('timeout')
    expect(await settledWithin(replies[0])).toEqual(endedToolReply)
    expect(signals[0]?.aborted).toBe(true)
  })

  it('answers pending calls when the caller aborts', async () => {
    const { executor, replies } = recordingExecutor()
    const controller = new AbortController()
    const signals: Array<AbortSignal> = []
    const slow = hangingTool(signals)

    const result = await executor.execute(
      'await tools.slow({})',
      options({
        signal: controller.signal,
        tools: [
          {
            name: 'slow',
            execute: (args, context) => {
              setTimeout(() => controller.abort(), 0)

              return slow.execute(args, context)
            }
          }
        ]
      })
    )

    expect(result.error?.kind).toBe('aborted')
    expect(await settledWithin(replies[0])).toEqual(endedToolReply)
    expect(signals[0]?.aborted).toBe(true)
  })

  it('rejects calls arriving after the execution ended without running them', async () => {
    let host: unknown
    let executed = 0

    const executor = controlledLoader(async received => {
      host = received

      return { ok: true, payload: null, writes: null, output: [] }
    })

    const result = await executor.execute(
      'return 1',
      options({
        tools: [{ name: 'write', execute: async () => executed++ }],
        globals: [{ name: 'find', execute: async () => executed++ }]
      })
    )

    expect(result.ok).toBe(true)

    if (!isHost(host)) throw new Error('The executor passed no host')

    expect(await host.call('call', 'write', '{}')).toEqual(endedToolReply)
    expect(await host.call('global', 'find', null)).toEqual(endedGlobalReply)
    expect(executed).toBe(0)
  })

  it('disposes the loaded Worker and its entrypoint however the execution ends', async () => {
    const disposed: Array<string> = []

    const disposingExecutor = (run: () => Promise<unknown>, throwing = false) => {
      const dispose = (name: string) => () => {
        disposed.push(name)

        if (throwing) throw new Error('dispose failed')
      }

      const loader: WorkerLoader = {
        load: () => ({
          getEntrypoint: () => ({ run, [Symbol.dispose]: dispose('entrypoint') }),
          [Symbol.dispose]: dispose('worker')
        }),
        get: neverReused
      }

      return makeDynamicWorkerCodeModeExecutor({ loader: () => loader })
    }

    const done = async () => ({ ok: true, payload: '1', writes: null, output: [] })

    expect(await disposingExecutor(done).execute('return 1', options())).toMatchObject({
      ok: true,
      value: 1
    })
    expect(disposed.splice(0)).toEqual(['entrypoint', 'worker'])

    const hanging = disposingExecutor(() => new Promise(() => undefined))

    expect(await hanging.execute('return 1', options({ timeoutMs: 20 }))).toMatchObject({
      error: { kind: 'timeout' }
    })
    expect(disposed.splice(0)).toEqual(['entrypoint', 'worker'])

    expect(await disposingExecutor(done, true).execute('return 1', options())).toMatchObject({
      ok: true,
      value: 1
    })
    expect(disposed.splice(0)).toEqual(['entrypoint', 'worker'])
  })
})

describe('Dynamic Worker failures', () => {
  const secret = 'sk-live-0123456789'

  it('reports loader failures with a fixed message', async () => {
    const throwingLoader = makeDynamicWorkerCodeModeExecutor({
      loader: () => {
        throw new Error(`LOADER binding missing (${secret})`)
      }
    })

    const throwingEntrypoint = makeDynamicWorkerCodeModeExecutor({
      loader: () => ({
        load: () => ({
          getEntrypoint: () => {
            throw new Error(secret)
          }
        }),
        get: neverReused
      })
    })

    for (const executor of [throwingLoader, throwingEntrypoint]) {
      expect(await executor.execute('return 1', options())).toEqual({
        ok: false,
        error: { kind: 'sandbox', message: 'Could not load the script sandbox.' },
        output: []
      })
    }
  })

  it('reports isolate failures with a fixed message', async () => {
    const executor = controlledLoader(async () => {
      throw new Error(`Internal error: ${secret}`)
    })

    expect(await executor.execute('return 1', options())).toEqual({
      ok: false,
      error: { kind: 'sandbox', message: 'The script sandbox failed.' },
      output: []
    })
  })

  it('reports an isolate past its CPU limit as a timeout', async () => {
    const cpuError = async () => {
      throw new Error('Worker exceeded CPU time limit.')
    }

    const loader: WorkerLoader = {
      load: () => ({ getEntrypoint: () => ({ run: cpuError }) }),
      get: neverReused
    }

    expect(await controlledLoader(cpuError).execute('return 1', options())).toEqual({
      ok: false,
      error: { kind: 'timeout', message: 'Execution exceeded its CPU limit of 500 ms' },
      output: []
    })
    expect(
      await makeDynamicWorkerCodeModeExecutor({ loader: () => loader, cpuMs: 30 }).execute(
        'return 1',
        options()
      )
    ).toMatchObject({
      error: { kind: 'timeout', message: 'Execution exceeded its CPU limit of 30 ms' }
    })
  })

  it('keeps the output sent before the last call when the isolate dies at its CPU limit', async () => {
    // The real module, whose isolate then dies as if the script spun after its last call.
    const dying: WorkerLoader = {
      load: code => ({
        getEntrypoint: () => {
          const entrypoint = instantiate(code)

          if (!isRunnable(entrypoint)) throw new Error('The module exports no run entrypoint')

          return {
            run: async (...args: ReadonlyArray<unknown>) => {
              await entrypoint.run(...args)

              throw new Error('Worker exceeded CPU time limit.')
            }
          }
        }
      }),
      get: neverReused
    }

    const tools = [{ name: 'lookup', execute: async () => 'found' }]

    const script = [
      'console.log("before", 1)',
      'image("data:image/png;base64,iVBORw0KGgo=")',
      'await tools.lookup({})',
      'console.log("after the last call")',
      'return 1'
    ].join('\n')

    const result = await makeDynamicWorkerCodeModeExecutor({ loader: () => dying }).execute(
      script,
      options({ tools })
    )

    expect(result).toEqual({
      ok: false,
      error: { kind: 'timeout', message: 'Execution exceeded its CPU limit of 500 ms' },
      output: [
        { type: 'text', text: 'before 1' },
        { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' }
      ]
    })

    // An isolate that answers returns all of its output, each item once.
    expect((await vmExecutor.execute(script, options({ tools }))).output).toEqual([
      { type: 'text', text: 'before 1' },
      { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
      { type: 'text', text: 'after the last call' }
    ])
  })

  it('keeps the output that reached the host when the execution times out', async () => {
    const executor = controlledLoader(async host => {
      if (!isHost(host)) throw new Error('no host')

      await host.call('call', 'lookup', '{}', JSON.stringify([{ type: 'text', text: 'working' }]))

      return new Promise(() => undefined)
    })

    const result = await executor.execute(
      'ignored',
      options({ timeoutMs: 50, tools: [{ name: 'lookup', execute: async () => 'found' }] })
    )

    expect(result).toEqual({
      ok: false,
      error: { kind: 'timeout', message: 'Execution timed out after 50 ms' },
      output: [{ type: 'text', text: 'working' }]
    })
  })

  it('decodes and caps the output a script sends with its calls, keeping a prefix', async () => {
    const outputOf = async (batches: ReadonlyArray<unknown>) => {
      const executor = controlledLoader(async host => {
        if (!isHost(host)) throw new Error('no host')

        for (const batch of batches) await host.call('global', 'noop', null, batch)

        throw new Error('Worker exceeded CPU time limit.')
      })

      return (await executor.execute('ignored', options())).output
    }

    const text = (value: string) => ({ type: 'text', text: value })

    // The item cap: later output is dropped.
    const items = await outputOf([
      JSON.stringify(Array.from({ length: 100_000 }, () => text('x'))),
      JSON.stringify([text('past it')])
    ])

    expect(items).toHaveLength(100_000)
    expect(items.at(-1)).toEqual(text('x'))

    // The character cap counts image data too, and nothing after the first item past it is kept.
    const image = { type: 'image', data: 'A'.repeat(16 * 1024 * 1024 - 1), mimeType: 'image/png' }

    expect(
      (await outputOf([JSON.stringify([image]), JSON.stringify([text('xy'), text('')])])).map(
        item => item.type
      )
    ).toEqual(['image'])

    // A batch the prelude would never send ends the output there; a non-string is ignored.
    expect(
      await outputOf([
        ['not a string'],
        JSON.stringify([text('a')]),
        JSON.stringify([{ type: 'video' }]),
        JSON.stringify([text('b')])
      ])
    ).toEqual([text('a')])
    expect(await outputOf(['not json', JSON.stringify([text('b')])])).toEqual([])
  })

  it('settles a CPU-limit failure after a timer turn, so the clock has moved', async () => {
    let timerRan = false

    const executor = controlledLoader(async () => {
      setTimeout(() => {
        timerRan = true
      }, 0)

      throw new Error('Worker exceeded CPU time limit.')
    })

    await executor.execute('ignored', options())

    expect(timerRan).toBe(true)
  })

  it('gives a call whose host RPC fails a fixed message', async () => {
    const executor = wrappingExecutor(() => ({
      call: async () => {
        throw new Error(`RPC failed: ${secret}`)
      }
    }))

    const result = await executor.execute(
      'try {\n  await tools.lookup({})\n} catch (error) {\n  return error.message\n}',
      options({ tools: [{ name: 'lookup', execute: async () => 'never' }] })
    )

    expect(result).toMatchObject({ ok: true, value: 'The call could not reach the host.' })
  })
})

describe('Dynamic Worker internal errors (onInternalError)', () => {
  const secret = 'sk-live-0123456789'

  /** An observer recording every report. */
  const observed = () => {
    const reports: Array<CodeModeInternalError> = []

    return { reports, observe: (error: CodeModeInternalError) => void reports.push(error) }
  }

  /** A host whose RPC fails with `cause`; the isolate still reaches `reportCallFailure`. */
  const failingHost =
    (cause: Error) =>
    (host: Host): Host => ({
      call: async () => {
        throw cause
      },
      reportCallFailure: async reported => {
        await host.reportCallFailure?.(reported)
      }
    })

  const lookupTool = { name: 'lookup', execute: async () => 'never' }

  const catchingScript =
    'try {\n  await tools.lookup({})\n} catch (error) {\n  return error.message\n}'

  it('reports loader failures as load with the original error', async () => {
    const { reports, observe } = observed()
    const bindingError = new Error(`LOADER binding missing (${secret})`)
    const entrypointError = new Error(secret)

    const throwingLoader = makeDynamicWorkerCodeModeExecutor({
      loader: () => {
        throw bindingError
      },
      onInternalError: observe
    })

    const throwingEntrypoint = makeDynamicWorkerCodeModeExecutor({
      loader: () => ({
        load: () => ({
          getEntrypoint: () => {
            throw entrypointError
          }
        }),
        get: neverReused
      }),
      onInternalError: observe
    })

    for (const executor of [throwingLoader, throwingEntrypoint]) {
      expect(await executor.execute('return 1', options())).toEqual({
        ok: false,
        error: { kind: 'sandbox', message: 'Could not load the script sandbox.' },
        output: []
      })
    }

    expect(reports).toHaveLength(2)
    expect(reports[0]).toEqual({ stage: 'load', cause: bindingError })
    expect(reports[0]?.cause).toBe(bindingError)
    expect(reports[1]?.cause).toBe(entrypointError)
  })

  it('reports isolate failures, rejected or thrown, as isolate with the original error', async () => {
    const { reports, observe } = observed()
    const rejected = new Error(`Internal error: ${secret}`)
    const thrown = new Error(`Network connection lost: ${secret}`)

    const rejecting = controlledLoader(async () => {
      throw rejected
    }, observe)

    const throwing = controlledLoader(() => {
      throw thrown
    }, observe)

    for (const executor of [rejecting, throwing]) {
      expect(await executor.execute('return 1', options())).toEqual({
        ok: false,
        error: { kind: 'sandbox', message: 'The script sandbox failed.' },
        output: []
      })
    }

    expect(reports.map(report => report.stage)).toEqual(['isolate', 'isolate'])
    expect(reports[0]?.cause).toBe(rejected)
    expect(reports[1]?.cause).toBe(thrown)
  })

  it('reports an isolate past its CPU limit as cpu-limit with the original error', async () => {
    const { reports, observe } = observed()
    const cpuError = new Error('Worker exceeded CPU time limit.')

    const executor = controlledLoader(async () => {
      throw cpuError
    }, observe)

    expect(await executor.execute('return 1', options())).toEqual({
      ok: false,
      error: { kind: 'timeout', message: 'Execution exceeded its CPU limit of 500 ms' },
      output: []
    })
    expect(reports).toHaveLength(1)
    expect(reports[0]?.stage).toBe('cpu-limit')
    expect(reports[0]?.cause).toBe(cpuError)
  })

  it('reports a failed host RPC as host-call with the error the isolate saw', async () => {
    const { reports, observe } = observed()
    const rpcError = new Error(`RPC failed: ${secret}`)

    const result = await wrappingExecutor(failingHost(rpcError), observe).execute(
      catchingScript,
      options({ tools: [lookupTool] })
    )

    expect(result).toMatchObject({ ok: true, value: 'The call could not reach the host.' })
    expect(JSON.stringify(result)).not.toContain(secret)
    expect(reports).toHaveLength(1)
    expect(reports[0]?.stage).toBe('host-call')
    expect(reports[0]?.cause).toBe(rpcError)
  })

  it('reports at most a bounded number of host-call failures per execution', async () => {
    const { reports, observe } = observed()
    const calls = maxDynamicWorkerHostCallFailureReports + 5

    const result = await wrappingExecutor(failingHost(new Error(secret)), observe).execute(
      [
        'let failed = 0',
        `for (let i = 0; i < ${calls}; i++) await tools.lookup({}).catch(() => failed++)`,
        'return failed'
      ].join('\n'),
      options({ tools: [lookupTool] })
    )

    expect(result).toMatchObject({ ok: true, value: calls })
    expect(maxDynamicWorkerHostCallFailureReports).toBe(10)
    expect(reports).toHaveLength(maxDynamicWorkerHostCallFailureReports)
    expect(reports.every(report => report.stage === 'host-call')).toBe(true)
  })

  it('ignores an observer that throws or rejects', async () => {
    let calls = 0

    const throwing: CodeModeInternalErrorObserver = () => {
      calls++

      throw new Error('observer failed')
    }

    // Assignable to the `void` observer type; its rejection must not go unhandled.
    const rejecting = async () => {
      calls++

      throw new Error('observer rejected')
    }

    for (const observe of [throwing, rejecting]) {
      const loadFailure = makeDynamicWorkerCodeModeExecutor({
        loader: () => {
          throw new Error(secret)
        },
        onInternalError: observe
      })

      const isolateFailure = controlledLoader(async () => {
        throw new Error(secret)
      }, observe)

      const cpuFailure = controlledLoader(async () => {
        throw new Error('exceeded CPU time limit')
      }, observe)

      expect(await loadFailure.execute('return 1', options())).toEqual({
        ok: false,
        error: { kind: 'sandbox', message: 'Could not load the script sandbox.' },
        output: []
      })
      expect(await isolateFailure.execute('return 1', options())).toEqual({
        ok: false,
        error: { kind: 'sandbox', message: 'The script sandbox failed.' },
        output: []
      })
      expect(await cpuFailure.execute('return 1', options())).toEqual({
        ok: false,
        error: { kind: 'timeout', message: 'Execution exceeded its CPU limit of 500 ms' },
        output: []
      })
      expect(
        await wrappingExecutor(failingHost(new Error(secret)), observe).execute(
          catchingScript,
          options({ tools: [lookupTool] })
        )
      ).toMatchObject({ ok: true, value: 'The call could not reach the host.' })
    }

    expect(calls).toBe(8)
  })

  it('is not called for script errors, rejections, timeouts or aborts', async () => {
    const { reports, observe } = observed()

    const executor = makeDynamicWorkerCodeModeExecutor({
      loader: () => vmLoader,
      onInternalError: observe
    })

    const rejectingTool = {
      name: 'lookup',
      execute: async () => {
        throw new Error('not found')
      }
    }

    const rejectingGlobal = {
      name: 'find',
      execute: async () => {
        throw new Error('no match')
      }
    }

    expect(await executor.execute('throw new Error("boom")', options())).toMatchObject({
      error: { kind: 'script' }
    })
    expect(await executor.execute('return (', options())).toMatchObject({
      error: { kind: 'script' }
    })
    expect(
      await executor.execute('await tools.lookup({})', options({ tools: [rejectingTool] }))
    ).toMatchObject({ error: { kind: 'script', message: 'Error: not found' } })
    expect(
      await executor.execute('await find("x")', options({ globals: [rejectingGlobal] }))
    ).toMatchObject({ error: { kind: 'script' } })
    expect(
      await executor.execute(
        'await tools.slow({})',
        options({ timeoutMs: 20, tools: [hangingTool([])] })
      )
    ).toMatchObject({ error: { kind: 'timeout', message: 'Execution timed out after 20 ms' } })

    const before = new AbortController()

    before.abort()

    expect(await executor.execute('return 1', options({ signal: before.signal }))).toMatchObject({
      error: { kind: 'aborted' }
    })

    // An isolate failing after the execution timed out or was aborted is not reported: only the
    // failure that settled the execution is.
    const lateFailures: Array<() => void> = []

    const failingLate = controlledLoader(
      () =>
        new Promise((_resolve, reject) => {
          lateFailures.push(() => reject(new Error(`exceeded CPU time limit: ${secret}`)))
        }),
      observe
    )

    const during = new AbortController()
    const aborted = failingLate.execute('return 1', options({ signal: during.signal }))

    during.abort()

    expect(await aborted).toMatchObject({ error: { kind: 'aborted' } })
    expect(await failingLate.execute('return 1', options({ timeoutMs: 20 }))).toMatchObject({
      error: { kind: 'timeout', message: 'Execution timed out after 20 ms' }
    })

    for (const fail of lateFailures) fail()

    await new Promise(resolve => setTimeout(resolve, 10))
    expect(reports).toEqual([])

    // The same observer sees an isolate failure that settles an execution.
    const isolateError = new Error(secret)

    expect(
      await controlledLoader(async () => {
        throw isolateError
      }, observe).execute('return 1', options())
    ).toMatchObject({ error: { kind: 'sandbox' } })
    expect(reports).toEqual([{ stage: 'isolate', cause: isolateError }])
  })
})

describe('code mode on the Dynamic Worker executor', () => {
  it.live('rejects nested calls with the tool label and its model-visible error code', () =>
    Effect.gen(function* () {
      const limited = makeTool<TestContext, typeof QueryParams>({
        name: 'limited',
        description: 'Always rate limited',
        parameters: QueryParams,
        access: 'read',
        callableBy: 'codemode',
        execute: () =>
          Effect.fail(
            modelVisibleToolError({
              tool: 'limited',
              reason: 'not_found',
              code: 'rate_limited',
              message: 'Slow down'
            })
          )
      })

      const result = yield* runCode(
        [
          moduleOf('limits', [limited]),
          {
            id: 'codemode',
            tools: [makeCodeModeTool<TestContext>({ executor: vmExecutor })]
          }
        ],
        [
          'try {',
          '  await tools.limited({ query: "x" })',
          '} catch (error) {',
          '  return `${error.code}|${error.message}`',
          '}'
        ].join('\n')
      )

      expect(result.isError).not.toBe(true)
      expect(text(result.content)).toContain('rate_limited|tools.limited: Slow down')
    })
  )
})

// A value whose UTF-8 is 1, 2, 3 and 4 bytes per character, a surrogate pair straddling the first
// 16 Ki-character slice and a lone surrogate at its end (U+FFFD, 3 bytes, as `TextEncoder` writes
// it). The script builds the same string from the same source.
const streamedValueSource =
  "'a'.repeat(16383) + String.fromCodePoint(0x1f600) + 'ä€'.repeat(40000) + String.fromCharCode(0xd800)"

const streamedValue = `${'a'.repeat(16383)}${String.fromCodePoint(0x1f600)}${'ä€'.repeat(40000)}${String.fromCharCode(0xd800)}`

type ReadStream = { readonly bytes: Uint8Array; readonly largest: number; readonly chunks: number }

const readAll = async (stream: ReadableStream<Uint8Array>): Promise<ReadStream> => {
  const reader = stream.getReader()
  const chunks: Array<Uint8Array> = []

  for (;;) {
    const next = await reader.read()

    if (next.done) break

    chunks.push(next.value)
  }

  const bytes = new Uint8Array(chunks.reduce((total, chunk) => total + chunk.byteLength, 0))

  chunks.reduce((offset, chunk) => {
    bytes.set(chunk, offset)

    return offset + chunk.byteLength
  }, 0)

  return {
    bytes,
    largest: Math.max(...chunks.map(chunk => chunk.byteLength)),
    chunks: chunks.length
  }
}

type StreamedCall = {
  readonly args: unknown
  readonly streamed?: { readonly field: string; readonly size: number; readonly read: ReadStream }
}

/** A tool taking `content` as a streamed argument that reads it whole and records the call. */
const streamedTool = (calls: Array<StreamedCall>, streamedArgument?: string) => {
  const tool: CodeModeExecuteOptions['tools'][number] = {
    name: 'save',
    execute: async (args, context) => {
      const streamed = context.streamed

      if (streamed === undefined) {
        calls.push({ args })

        return { streamed: false }
      }

      const read = await readAll(streamed.stream)

      calls.push({ args, streamed: { field: streamed.field, size: streamed.size, read } })

      return { streamed: true, bytes: read.bytes.byteLength }
    }
  }

  return streamedArgument === undefined ? tool : { ...tool, streamedArgument }
}

describe('makeDynamicWorkerCodeModeExecutor streamed arguments', () => {
  it('sends a long streamed argument beside the call as its UTF-8, a slice per pull', async () => {
    const calls: Array<StreamedCall> = []

    const result = await vmExecutor.execute(
      `return await tools.save({ name: 'notes.txt', content: ${streamedValueSource} })`,
      options({ tools: [streamedTool(calls, 'content')] })
    )

    const expected = new TextEncoder().encode(streamedValue)

    expect(result).toMatchObject({ ok: true, value: { streamed: true, bytes: expected.length } })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.args).toEqual({ name: 'notes.txt' })
    expect(calls[0]?.streamed).toMatchObject({ field: 'content', size: expected.length })
    expect(calls[0]?.streamed?.read.bytes).toEqual(expected)
    // 16 Ki characters a pull, 3 bytes each at most: the host never gets the string whole.
    expect(calls[0]?.streamed?.read.largest).toBeLessThanOrEqual(3 * 16 * 1024)
    expect(calls[0]?.streamed?.read.chunks).toBeGreaterThan(5)
  })

  it('keeps a short streamed argument, and every argument of other tools, in the call', async () => {
    const calls: Array<StreamedCall> = []
    const short = 'x'.repeat(64 * 1024 - 1)

    const result = await vmExecutor.execute(
      [
        `const short = 'x'.repeat(${short.length})`,
        `await tools.save({ name: 'a.txt', content: short })`,
        `return await tools.plain({ name: 'b.txt', content: ${streamedValueSource} })`
      ].join('\n'),
      options({
        tools: [streamedTool(calls, 'content'), { ...streamedTool(calls), name: 'plain' }]
      })
    )

    expect(result).toMatchObject({ ok: true, value: { streamed: false } })
    expect(calls).toEqual([
      { args: { name: 'a.txt', content: short } },
      { args: { name: 'b.txt', content: streamedValue } }
    ])
  })

  it('refuses a streamed call the tool does not take, or without a valid size, unread', async () => {
    const calls: Array<StreamedCall> = []

    const result = await vmExecutor.execute(
      [
        'const cancelled = []',
        'const stream = (label) => new ReadableStream({',
        '  pull(controller) { controller.enqueue(new Uint8Array([97])) },',
        '  cancel() { cancelled.push(label) }',
        '})',
        "const other = await host.callStreamed('save', '{}', 'name', 1, stream('field'), null)",
        "const plain = await host.callStreamed('plain', '{}', 'content', 1, stream('plain'), null)",
        "const size = await host.callStreamed('save', '{}', 'content', -1, stream('size'), null)",
        'for (let turn = 0; turn < 10; turn++) await null',
        'return { other, plain, size, cancelled }'
      ].join('\n'),
      options({
        tools: [streamedTool(calls, 'content'), { ...streamedTool(calls), name: 'plain' }]
      })
    )

    expect(calls).toEqual([])
    expect(result).toMatchObject({
      ok: true,
      value: {
        other: { ok: false, message: expect.stringContaining('takes no streamed argument name') },
        plain: { ok: false, message: expect.stringContaining('takes no streamed argument') },
        size: { ok: false, message: expect.stringContaining('declared no valid size') },
        cancelled: ['field', 'plain', 'size']
      }
    })
  })

  const SaveParams = Schema.Struct({ name: Schema.String, content: Schema.String })

  /** A registry tool that counts its content's bytes, streamed or not. */
  const save = makeTool<TestContext, typeof SaveParams>({
    name: 'save',
    description: 'Save content',
    parameters: SaveParams,
    access: 'write',
    callableBy: 'codemode',
    streamedArgument: 'content',
    execute: ({ call, params }) =>
      toolStreamedArgument({ call, field: 'content', value: params.content }).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.succeed(`text ${params.content.length}`),
            onSome: body =>
              body.stream.pipe(
                Stream.runFold(
                  () => 0,
                  (bytes, chunk) => bytes + chunk.byteLength
                ),
                Effect.map(bytes => `streamed ${bytes} of ${body.size}`)
              )
          })
        ),
        Effect.mapError(error =>
          modelVisibleToolError({ tool: 'save', message: error.message, reason: 'invalid_input' })
        ),
        Effect.map(content => ({ content }))
      )
  })

  it.live('hands a registry tool its streamed argument; the call records its placeholder', () =>
    Effect.gen(function* () {
      const size = new TextEncoder().encode(streamedValue).length

      const result = yield* runCode(
        [
          moduleOf('files', [save]),
          { id: 'codemode', tools: [makeCodeModeTool<TestContext>({ executor: vmExecutor })] }
        ],
        `return await tools.save({ name: 'n.txt', content: ${streamedValueSource} })`
      )

      expect(text(result.content)).toContain(`streamed ${size} of ${size}`)
      // The record keeps the arguments' JSON: the placeholder, never the content.
      expect(result.nestedCalls?.calls[0]).toMatchObject({
        name: 'save',
        status: 'ok',
        args: JSON.stringify({ name: 'n.txt', content: streamedToolArgumentPlaceholder(size) })
      })
    })
  )

  it.live('fails the call whose stream ends before the bytes it declared', () =>
    Effect.gen(function* () {
      // The isolate, played by the test: it declares 100 bytes and sends 10.
      const run = async (host: unknown) => {
        if (
          !Predicate.hasProperty(host, 'callStreamed') ||
          !Predicate.isFunction(host.callStreamed)
        ) {
          throw new Error('The host has no callStreamed')
        }

        const short = new ReadableStream<Uint8Array>({
          start: controller => {
            controller.enqueue(new Uint8Array(10))
            controller.close()
          }
        })

        const reply: unknown = await host.callStreamed(
          'save',
          JSON.stringify({ name: 'n.txt' }),
          'content',
          100,
          short,
          null
        )

        return { ok: true, payload: JSON.stringify(reply), writes: null, output: [] }
      }

      const result = yield* runCode(
        [
          moduleOf('files', [save]),
          {
            id: 'codemode',
            tools: [makeCodeModeTool<TestContext>({ executor: controlledLoader(run) })]
          }
        ],
        'return 1'
      )

      expect(text(result.content)).toContain('ended before the 100 bytes it declared')
      expect(result.nestedCalls?.calls[0]).toMatchObject({
        status: 'error',
        args: JSON.stringify({ name: 'n.txt', content: streamedToolArgumentPlaceholder(100) })
      })
    })
  )
})

describe('a reused Dynamic Worker (reuseKey)', () => {
  /** Keeps each id's isolate, as the runtime does while it is loaded. */
  const keepingLoader = (run?: () => Promise<unknown>) => {
    const isolates = new Map<string, unknown>()
    const ids: Array<string> = []

    const loader: WorkerLoader = {
      load: () => {
        throw new Error('load() is for an execution without a reuseKey')
      },
      get: (id, code) => {
        ids.push(id)

        if (!isolates.has(id)) isolates.set(id, run === undefined ? instantiate(code()) : { run })

        return { getEntrypoint: () => isolates.get(id) }
      }
    }

    return { ids, isolates, executor: makeDynamicWorkerCodeModeExecutor({ loader: () => loader }) }
  }

  const reused = (overrides: Partial<CodeModeExecuteOptions> = {}) =>
    options({ reuseKey: 'wake:1', ...overrides })

  it('runs a script again in one isolate, each run with its own store, output and tools', async () => {
    const { executor, isolates } = keepingLoader()

    const script = [
      'const seen = load("seen") ?? 0',
      'store("seen", seen + 1)',
      'text(`run ${seen}`)',
      'return await tools.echo({ seen })'
    ].join('\n')

    const run = (seen: number) =>
      executor.execute(
        script,
        reused({
          store: { seen },
          tools: [{ name: 'echo', execute: async args => ({ host: seen, args }) }]
        })
      )

    for (const seen of [0, 1, 2]) {
      expect(await run(seen)).toEqual({
        ok: true,
        value: { host: seen, args: { seen } },
        output: [{ type: 'text', text: `run ${seen}` }],
        storeWrites: { set: { seen: seen + 1 }, delete: [] }
      })
    }

    expect(isolates.size).toBe(1)
  })

  it('keeps runs at the same time apart', async () => {
    const { executor, isolates } = keepingLoader()
    const waiting: Array<() => void> = []

    const run = (name: string) =>
      executor.execute(
        [
          'const before = load("name")',
          'text(before)',
          'await tools.wait({})',
          'text(load("name"))',
          'store("done", before)',
          'return [before, load("name"), await who()]'
        ].join('\n'),
        reused({
          store: { name },
          tools: [
            { name: 'wait', execute: () => new Promise<void>(resolve => waiting.push(resolve)) }
          ],
          globals: [{ name: 'who', execute: async () => name }]
        })
      )

    const both = Promise.all([run('a'), run('b')])

    await expect.poll(() => waiting.length).toBe(2)
    waiting.reverse().forEach(resume => resume())

    const expected = (name: string) => ({
      ok: true,
      value: [name, name, name],
      output: [
        { type: 'text', text: name },
        { type: 'text', text: name }
      ],
      storeWrites: { set: { done: name }, delete: [] }
    })

    expect(await both).toEqual([expected('a'), expected('b')])
    expect(isolates.size).toBe(1)
  })

  it('carries nothing a script sets or changes into the next run', async () => {
    const { executor, isolates } = keepingLoader()

    const script = [
      'const found = [globalThis.left, typeof left, Object.prototype.left, [].left]',
      'globalThis.left = 1',
      'const refused = []',
      'for (const change of [',
      '  () => { Object.prototype.left = 1 },',
      '  () => { Array.prototype.left = 1 },',
      '  () => { JSON.stringify = () => "changed" },',
      '  () => { Object.getPrototypeOf(globalThis).left = 1 }',
      ']) {',
      '  try { change(); refused.push(false) } catch { refused.push(true) }',
      '}',
      'return { found: found.map(String), refused, own: globalThis.left }'
    ].join('\n')

    const clean = {
      ok: true,
      value: {
        found: ['undefined', 'undefined', 'undefined', 'undefined'],
        refused: [true, true, true, true],
        own: 1
      }
    }

    expect(await executor.execute(script, reused())).toMatchObject(clean)
    expect(await executor.execute(script, reused())).toMatchObject(clean)
    expect(isolates.size).toBe(1)
  })

  it('gives a script the globals it has in an isolate of its own', async () => {
    const { executor } = keepingLoader()

    const script = [
      'const text = "a name of its own"',
      'return [text, typeof store, typeof globalThis.text, typeof image, ALL_TOOLS.length,',
      '  typeof globalThis.tools.read, typeof helpers.ping, typeof globalThis.JSON.parse]'
    ].join('\n')

    const overrides: Partial<CodeModeExecuteOptions> = {
      tools: [{ name: 'read', execute: async () => null }],
      globals: [{ name: 'helpers.ping', execute: async () => null }]
    }

    const alone = await vmExecutor.execute(script, options(overrides))

    expect(alone.ok).toBe(true)
    expect(await executor.execute(script, reused(overrides))).toEqual(alone)
    expect(await executor.execute(script, reused(overrides))).toEqual(alone)
  })

  it('loads another Worker for another key, script or set of tools', async () => {
    const { executor, ids } = keepingLoader()
    const tool = { name: 'read', execute: async () => null }

    await executor.execute('return 1', reused())
    await executor.execute('return 1', reused({ store: { a: 1 } }))
    expect(new Set(ids).size).toBe(1)

    await executor.execute('return 1', reused({ reuseKey: 'wake:2' }))
    await executor.execute('return 2', reused())
    await executor.execute('return 1', reused({ tools: [tool] }))
    await executor.execute('return 1', reused({ tools: [{ ...tool, callLabel: 'docs.read' }] }))
    expect(new Set(ids).size).toBe(5)
  })

  it('leaves no way to reach another run through the isolate’s own objects', async () => {
    const { executor, isolates } = keepingLoader()

    const script = [
      'const refused = run => { try { run(); return false } catch (error) { return error.name } }',
      'const answer = {',
      '  listen: [',
      '    refused(() => addEventListener("x", () => {})),',
      '    refused(() => self.addEventListener("x", () => {})),',
      '    refused(() => EventTarget.prototype.addEventListener.call(undefined, "x", () => {})),',
      '    refused(() => Object.getPrototypeOf(globalThis).addEventListener("x", () => {}))',
      '  ],',
      '  ownTarget: new EventTarget().addEventListener("x", () => {}),',
      '  match: String(RegExp.$1),',
      '  marks: [navigator, navigator.agent, EventTarget, Object.getPrototypeOf(globalThis)].map(',
      '    shared => refused(() => { shared.left = 1 })),',
      '  builtin: [',
      '    refused(() => { globalThis.JSON = null }),',
      '    refused(() => { delete globalThis.JSON }),',
      '    refused(() => { delete globalThis.text }),',
      '    refused(() => { Object.defineProperty(globalThis, "store", { value: null }) })',
      '  ],',
      '  same: self === globalThis && globalThis.globalThis === self && self.text === text',
      '}',
      ';/(secret)/.exec("secret")',
      'return answer'
    ].join('\n')

    const closed = {
      ok: true,
      value: {
        listen: ['TypeError', 'TypeError', 'TypeError', 'TypeError'],
        ownTarget: 'added',
        match: 'undefined',
        marks: ['TypeError', 'TypeError', 'TypeError', 'TypeError'],
        builtin: ['TypeError', 'TypeError', 'TypeError', 'TypeError'],
        same: true
      }
    }

    expect(await executor.execute(script, reused())).toMatchObject(closed)
    expect(await executor.execute(script, reused())).toMatchObject(closed)
    expect(isolates.size).toBe(1)
  })

  it('runs nothing in an isolate whose first start failed half way', async () => {
    const isolates: Array<unknown> = []

    const causes: Array<string> = []

    // The loader hands out one isolate whatever its id, as to a run already on its way there.
    const executor = makeDynamicWorkerCodeModeExecutor({
      onInternalError: ({ cause }) => causes.push(String(cause)),
      loader: () => ({
        load: () => ({ getEntrypoint: () => undefined }),
        get: (_id, code) => {
          if (isolates.length === 0) isolates.push(instantiate(code()))

          return { getEntrypoint: () => isolates[0] }
        }
      })
    })

    // Two globals of one name: the prelude defines the second over the first, and throws.
    const twice = { name: 'twice', execute: async () => null }
    const key = { reuseKey: 'wake:half' }

    // The second run has nothing wrong of its own.
    const runs = [
      await executor.execute('return 1', reused({ ...key, globals: [twice, twice] })),
      await executor.execute('return 1', reused({ ...key, globals: [twice] }))
    ]

    expect(runs).toMatchObject([{ error: { kind: 'sandbox' } }, { error: { kind: 'sandbox' } }])
    expect(causes).toHaveLength(2)
    expect(causes[1]).toContain('did not finish its first start')
  })

  it('gives a script that imports a module an isolate of its own each time', async () => {
    const used: Array<string> = []

    const executor = makeDynamicWorkerCodeModeExecutor({
      loader: () => ({
        load: () => {
          used.push('load')

          return { getEntrypoint: () => undefined }
        },
        get: () => {
          used.push('get')

          return { getEntrypoint: () => undefined }
        }
      })
    })

    const scripts = [
      'return await import("cloudflare:ai")',
      'return await import /* a */ ( "cloudflare:ai" )',
      'return await import.source("cloudflare:ai")',
      'return await import./**/source("cloudflare:ai")',
      'return await import//\r("cloudflare:ai")',
      'return await import//\u2028("cloudflare:ai")',
      'return await import\u00a0("cloudflare:ai")',
      'return "the import has finished."',
      'return important(1)'
    ]

    for (const script of scripts) await executor.execute(script, reused())

    expect(used).toEqual([...scripts.slice(0, -2).map(() => 'load'), 'get', 'get'])
  })

  it('reads a script for imports in a time that grows with its length', async () => {
    const { executor } = keepingLoader()
    const script = `/* ${'import '.repeat(20_000)} */ return "import${'/**/'.repeat(50_000)}"`

    expect(await vmExecutor.execute(script, options())).toMatchObject({ ok: true })
    expect(importsModule(script)).toBe(true)
    expect(importsModule(`import${' '.repeat(200_000)}`)).toBe(false)
    expect(await executor.execute('return 1', reused())).toMatchObject({ value: 1 })
  })

  it('keeps its own functions and classes out of the script’s reach', async () => {
    const { executor } = keepingLoader()

    const names = [
      'CodeModeScript',
      'createPrelude',
      'streamEncoder',
      'utf8Size',
      'utf8Stream',
      'scopeOf',
      'real',
      'api',
      'bridge',
      '__yolkLocked'
    ]

    const script = `return [${names.map(name => `typeof ${name}`).join(', ')}]`

    expect(await executor.execute(script, reused())).toMatchObject({
      value: names.map(() => 'undefined')
    })
  })

  it('takes a global of any name, as an isolate of its own does', async () => {
    const { executor } = keepingLoader()

    const named = (name: string) => ({ name, execute: async () => name })

    const script = [
      'return [await api.get(), await scope.get(), await globalThis.delete.it(),',
      '  await globalThis.arguments.it(), await π.it(),',
      '  await globalThis.__yolkSendStreamed.it(), await navigator.it()]'
    ].join('\n')

    const overrides = {
      globals: [
        'api.get',
        'scope.get',
        'delete.it',
        'arguments.it',
        'eval.it',
        'π.it',
        '__yolkSendStreamed.it',
        'navigator.it'
      ].map(named)
    }

    expect(await executor.execute(script, reused(overrides))).toMatchObject({
      ok: true,
      value: [
        'api.get',
        'scope.get',
        'delete.it',
        'arguments.it',
        'π.it',
        '__yolkSendStreamed.it',
        'navigator.it'
      ]
    })
  })

  it('loads another Worker for another CPU limit', async () => {
    const ids: Array<string> = []

    const loader: WorkerLoader = {
      load: () => ({ getEntrypoint: () => undefined }),
      get: id => {
        ids.push(id)

        return { getEntrypoint: () => undefined }
      }
    }

    for (const cpuMs of [500, 1000, 500]) {
      await makeDynamicWorkerCodeModeExecutor({ loader: () => loader, cpuMs }).execute(
        'return 1',
        reused()
      )
    }

    expect(ids[1]).not.toBe(ids[0])
    expect(ids[2]).toBe(ids[0])
  })

  it('loads a Worker of its own for each run when the loader cannot keep one', async () => {
    let loads = 0

    const executor = makeDynamicWorkerCodeModeExecutor({
      loader: () => ({
        load: code => {
          loads += 1

          return { getEntrypoint: () => instantiate(code) }
        }
      })
    })

    expect(await executor.execute('return 1', reused())).toMatchObject({ value: 1 })
    expect(await executor.execute('return 1', reused())).toMatchObject({ value: 1 })
    expect(loads).toBe(2)
  })

  it('loads nothing once the caller aborted while it was named', async () => {
    const { executor, ids } = keepingLoader()
    const controller = new AbortController()

    // Loads Sucrase, so the next run's first wait is the digest.
    await executor.execute('return 1', reused())
    const before = ids.length
    const digest = crypto.subtle.digest.bind(crypto.subtle)

    const spy = vi.spyOn(crypto.subtle, 'digest').mockImplementation((...args) => {
      controller.abort()

      return digest(...args)
    })

    expect(await executor.execute('return 1', reused({ signal: controller.signal }))).toMatchObject(
      { error: { kind: 'aborted' } }
    )
    spy.mockRestore()
    expect(ids).toHaveLength(before)
  })

  it('leaves a failed isolate for every executor, once however many runs it failed', async () => {
    const ids: Array<string> = []
    const fail: Array<() => void> = []
    let healthy = false

    const loader: WorkerLoader = {
      load: () => ({ getEntrypoint: () => undefined }),
      get: id => {
        ids.push(id)

        return {
          getEntrypoint: () => ({
            run: () =>
              healthy
                ? Promise.resolve({ ok: true, payload: '1', writes: null, output: [] })
                : new Promise((_resolve, reject) => fail.push(() => reject(new Error('lost'))))
          })
        }
      }
    }

    const one = makeDynamicWorkerCodeModeExecutor({ loader: () => loader })
    const other = makeDynamicWorkerCodeModeExecutor({ loader: () => loader })
    const key = { reuseKey: 'wake:lost' }
    const first = one.execute('return 1', reused(key))

    await expect.poll(() => fail.length).toBe(1)
    const second = other.execute('return 1', reused(key))

    await expect.poll(() => fail.length).toBe(2)
    fail[0]?.()
    await first
    healthy = true
    await other.execute('return 1', reused(key))
    fail[1]?.()
    await second
    await one.execute('return 1', reused(key))

    expect(ids[1]).toBe(ids[0])
    expect(ids[2]).not.toBe(ids[0])
    expect(ids[3]).toBe(ids[2])
  })

  it('leaves an isolate whose run throws instead of rejecting', async () => {
    const { executor, ids } = keepingLoader(() => {
      throw new Error('gone')
    })

    const key = { reuseKey: 'wake:thrown' }

    await executor.execute('return 1', reused(key))
    await executor.execute('return 1', reused(key))
    expect(ids[1]).not.toBe(ids[0])
  })

  it('edits pi’s prelude where it means to', async () => {
    const sources: Array<string> = []

    const loader: WorkerLoader = {
      load: () => ({ getEntrypoint: () => undefined }),
      get: (_id, code) => {
        sources.push(Object.values(code().modules).join('\n'))

        return { getEntrypoint: () => undefined }
      }
    }

    await makeDynamicWorkerCodeModeExecutor({ loader: () => loader }).execute('return 1', reused())

    expect(sources[0]).toContain('(function lockdown() { if (__yolkLocked) return;')
    expect(sources[0]).not.toMatch(/defineProperty\(globalThis, (?!key,)/)
  })

  it('leaves an isolate that failed, and stays with the one after it', async () => {
    let fails = true

    const { executor, ids } = keepingLoader(async () => {
      if (fails) throw new Error('Worker exceeded CPU time limit.')

      return { ok: true, payload: '1', writes: null, output: [] }
    })

    expect(await executor.execute('return 1', reused())).toMatchObject({
      error: { kind: 'timeout' }
    })
    fails = false
    expect(await executor.execute('return 1', reused())).toMatchObject({ ok: true, value: 1 })
    expect(await executor.execute('return 1', reused())).toMatchObject({ ok: true, value: 1 })

    expect(ids[1]).not.toBe(ids[0])
    expect(ids[2]).toBe(ids[1])
  })

  it('keeps an isolate whose script only threw', async () => {
    const { executor, ids } = keepingLoader()

    expect(await executor.execute('throw new Error("no")', reused())).toMatchObject({
      error: { kind: 'script', message: 'Error: no' }
    })
    await executor.execute('throw new Error("no")', reused())
    expect(new Set(ids).size).toBe(1)
  })
})
