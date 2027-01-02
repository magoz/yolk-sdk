import { RpcTarget } from 'cloudflare:workers'
import { Option, Predicate } from 'effect'
import * as Schema from 'effect/Schema'
import { toCodemodeIdentifier } from '@earendil-works/pi-codemode/declarations'
import type * as Sucrase from 'sucrase'
import {
  reportInternalError,
  type CodeModeError,
  type CodeModeExecuteOptions,
  type CodeModeExecutionResult,
  type CodeModeExecutor,
  type CodeModeExecutorGlobal,
  type CodeModeExecutorTool,
  type CodeModeInternalError,
  type CodeModeInternalErrorObserver,
  type CodeModeOutputItem,
  type CodeModeStoreWrites
} from './executor.ts'
import { encodedRejection, guardPrefix, guardSuffix } from './guard.ts'
import { MAX_OUTPUT_CHARS, MAX_OUTPUT_ITEMS, PRELUDE_SOURCE } from './pi-prelude.ts'

/** The Worker a script runs in, as `WorkerLoader.load` takes it. */
export type WorkerLoaderCode = {
  readonly compatibilityDate: string
  readonly mainModule: string
  readonly modules: Readonly<Record<string, string>>
  /** `null`: the script's isolate has no network access. */
  readonly globalOutbound: null
  /** CPU time the isolate may use per invocation; past it the runtime throws. */
  readonly limits: { readonly cpuMs: number }
}

/**
 * The part of a Worker Loader binding (`worker_loaders` in the Worker's config) the executor uses.
 * Workers types' `WorkerLoader` satisfies it. The loaded Worker and its entrypoint are disposed
 * (`Symbol.dispose`) when an execution ends, when they have it.
 */
export interface WorkerLoader {
  /** A new Worker, billed as one each time. */
  load(code: WorkerLoaderCode): { getEntrypoint(): unknown }
  /** The Worker named `id`, calling `code` only when it is not loaded; an id is always one code. */
  get(id: string, code: () => WorkerLoaderCode): { getEntrypoint(): unknown }
}

export type DynamicWorkerCodeModeExecutorOptions = {
  /**
   * The Worker Loader binding, read when a script runs (for example `() => env.LOADER` with `env`
   * from `cloudflare:workers`), so the executor can be created at module scope.
   */
  readonly loader: () => WorkerLoader
  /** Compatibility date of the script's isolate. Default `2026-05-12`. */
  readonly compatibilityDate?: string
  /**
   * CPU milliseconds a script's isolate may use (`limits.cpuMs` of the loaded Worker), floored,
   * at least 1. Default `defaultDynamicWorkerCpuMs` (500). This is the real ceiling of a script:
   * the execution's `timeoutMs` only answers the caller early and cannot stop a synchronous loop,
   * which keeps running (and is billed) until it reaches this limit. Time spent waiting for tool
   * calls is not CPU time. A script past it fails with `timeout` (`Execution exceeded its CPU limit
   * of <cpuMs> ms`).
   */
  readonly cpuMs?: number
  /**
   * Observes the executor's own failures, which the result and the script only see as fixed
   * messages: `load` (the binding, `load()` or `getEntrypoint()` threw), `isolate` (the isolate's
   * `run` failed), `cpu-limit` (it failed for its CPU limit), and `host-call` (a call's RPC to the
   * host failed; at most `maxDynamicWorkerHostCallFailureReports` per execution, and since the
   * script's isolate reports it, a script can fake one). Called once per failure with the original
   * error, never for script errors, timeouts or aborts; what it throws is ignored. For host logs:
   * the cause may carry host details and must not reach the model.
   */
  readonly onInternalError?: CodeModeInternalErrorObserver
}

/** Default compatibility date of a script's isolate. */
export const defaultDynamicWorkerCompatibilityDate = '2026-05-12'

/** Default CPU limit of a script's isolate, in milliseconds. */
export const defaultDynamicWorkerCpuMs = 500

/**
 * `host-call` failures reported to `onInternalError` per execution; later ones are dropped. The
 * script's isolate reports them, so this bounds what a script can make the host log.
 */
export const maxDynamicWorkerHostCallFailureReports = 10

type CallReply =
  | { readonly ok: true; readonly payload: string | null }
  | { readonly ok: false; readonly message: string }

const describeError = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** What a tool or global call still pending when the execution ended (or arriving later) gets. */
const executionEndedMessage =
  'The script ended before this call settled; await every tool call before returning.'

// Tool rejections cross encoded for the tools guard; globals keep pi's plain message.
const ended = (kind: string): CallReply => ({
  ok: false,
  message:
    kind === 'global'
      ? executionEndedMessage
      : encodedRejection(new Error(executionEndedMessage)).message
})

const OutputItem = Schema.Union([
  Schema.Struct({ type: Schema.Literal('text'), text: Schema.String }),
  Schema.Struct({ type: Schema.Literal('image'), data: Schema.String, mimeType: Schema.String })
])

const decodeOutputItem = Schema.decodeUnknownOption(OutputItem)

const parseJson = (text: string): Option.Option<unknown> => {
  try {
    const value: unknown = JSON.parse(text)

    return Option.some(value)
  } catch {
    return Option.none()
  }
}

/** Raw JSON the host keeps of a script's output batches: its output, escaped, with framing. */
const maxOutputBatchChars = 2 * MAX_OUTPUT_CHARS + 64 * MAX_OUTPUT_ITEMS

const outputItemChars = (item: CodeModeOutputItem) =>
  item.type === 'text' ? item.text.length : item.data.length

/**
 * The host side of a script's calls, passed to the isolate as an RPC stub. Its calls live as long
 * as the execution (`signal`): once it aborts, calls still pending answer at once with
 * `executionEndedMessage` (the tools see the signal abort), and later calls get the same answer
 * without running. A Dynamic Worker counts as in flight while it waits on a call to the host, so an
 * unawaited call must not keep it open (4 per request, 10 per Durable Object).
 *
 * Each call also carries the output the script printed since its previous call (`output`), so an
 * isolate that dies (its CPU limit) or an execution the host ends early (timeout, abort) keeps the
 * output that reached the host. The script can reach this stub, so what it sends is decoded and
 * capped by the prelude's own output limits.
 */
class ToolHost extends RpcTarget {
  readonly #tools: ReadonlyMap<string, CodeModeExecutorTool>
  readonly #globals: ReadonlyMap<string, CodeModeExecutorGlobal>
  readonly #signal: AbortSignal
  readonly #ended: Promise<void>
  readonly #onInternalError: CodeModeInternalErrorObserver | undefined
  #callFailureReports = 0
  /** Output batches as the script sent them (JSON), decoded only when `output` is read. */
  readonly #outputBatches: Array<string> = []
  #outputBatchChars = 0

  constructor(
    tools: ReadonlyArray<CodeModeExecutorTool>,
    globals: ReadonlyArray<CodeModeExecutorGlobal>,
    signal: AbortSignal,
    onInternalError: CodeModeInternalErrorObserver | undefined
  ) {
    super()
    this.#tools = new Map(tools.map(tool => [tool.name, tool]))
    this.#globals = new Map(globals.map(global => [global.name, global]))
    this.#signal = signal
    this.#onInternalError = onInternalError
    this.#ended = new Promise(resolve => {
      signal.addEventListener('abort', () => resolve(), { once: true })
    })
  }

  /**
   * `kind` is `call` (a tool) or `global`; arguments and results cross as JSON text. `outputJson`
   * is the output printed since the previous call (a JSON array of output items), or null.
   */
  async call(
    kind: string,
    name: string,
    argsJson: string | null,
    outputJson: unknown = null
  ): Promise<CallReply> {
    this.#receiveOutput(outputJson)

    if (this.#signal.aborted) return ended(kind)

    const reply = this.#execute(kind, name, argsJson)

    return await Promise.race([reply, this.#ended.then(() => ended(kind))])
  }

  /**
   * A tool call whose `field` (the tool's `streamedArgument`) the script sent as `stream`, `size`
   * UTF-8 bytes it declared, beside the other arguments (`argsJson`, without it); see `call`. The
   * tool reads the stream through `context.streamed`; it is cancelled once the call settles, read
   * or not. A call of a tool that takes no such argument is refused, its stream unread.
   */
  async callStreamed(
    name: string,
    argsJson: string,
    field: string,
    size: unknown,
    stream: unknown,
    outputJson: unknown = null
  ): Promise<CallReply> {
    this.#receiveOutput(outputJson)

    const body = isByteStream(stream) ? stream : undefined

    try {
      if (this.#signal.aborted) return ended('call')

      const reply = this.#executeStreamed(name, argsJson, field, size, body)

      return await Promise.race([reply, this.#ended.then(() => ended('call'))])
    } finally {
      cancelQuietly(body)
    }
  }

  /**
   * The isolate reports a call whose RPC to the host failed (the script got the fixed
   * `hostCallFailedMessage`), with the error it saw, also after the execution ended. Bounded by
   * `maxDynamicWorkerHostCallFailureReports`, since the script shares the isolate.
   */
  async reportCallFailure(cause: unknown): Promise<void> {
    if (this.#callFailureReports >= maxDynamicWorkerHostCallFailureReports) return

    this.#callFailureReports++
    reportInternalError(this.#onInternalError, { stage: 'host-call', cause })
  }

  /**
   * The output that reached the host, in order: decoded and capped by the prelude's limits, and
   * cut at the first batch or item past them, so it stays a prefix of what the script printed.
   */
  get output(): ReadonlyArray<CodeModeOutputItem> {
    const output: Array<CodeModeOutputItem> = []
    let chars = 0

    for (const batch of this.#outputBatches) {
      const items = parseJson(batch)

      if (Option.isNone(items) || !Array.isArray(items.value)) return output

      for (const value of items.value) {
        const item = Option.getOrUndefined(decodeOutputItem(value))

        if (item === undefined) return output

        chars += outputItemChars(item)

        if (chars > MAX_OUTPUT_CHARS || output.length >= MAX_OUTPUT_ITEMS) return output

        output.push(item)
      }
    }

    return output
  }

  // Only stored: most executions end with the isolate's reply and never read it. Bounded by raw
  // size (JSON escaping at most doubles text; item framing is small) so a script cannot make the
  // host hold more, and ignored once the execution ended.
  #receiveOutput(outputJson: unknown) {
    if (!Predicate.isString(outputJson) || this.#signal.aborted) return

    const chars = this.#outputBatchChars + outputJson.length

    if (chars > maxOutputBatchChars) return

    this.#outputBatchChars = chars
    this.#outputBatches.push(outputJson)
  }

  async #execute(kind: string, name: string, argsJson: string | null): Promise<CallReply> {
    const target = kind === 'global' ? this.#globals.get(name) : this.#tools.get(name)

    if (target === undefined) return { ok: false, message: `Unknown ${kind} ${name}` }

    return await replyOf(kind, () => {
      const args: unknown = argsJson === null ? undefined : JSON.parse(argsJson)

      return target.execute(args, { signal: this.#signal })
    })
  }

  async #executeStreamed(
    name: string,
    argsJson: string,
    field: string,
    size: unknown,
    stream: ReadableStream<Uint8Array> | undefined
  ): Promise<CallReply> {
    const target = this.#tools.get(name)

    if (target === undefined) return { ok: false, message: `Unknown call ${name}` }

    return await replyOf('call', () => {
      if (target.streamedArgument !== field || stream === undefined) {
        throw new Error(`${name} takes no streamed argument ${String(field)}.`)
      }

      if (!Predicate.isNumber(size) || !Number.isSafeInteger(size) || size < 0) {
        throw new Error(`The streamed ${field} declared no valid size.`)
      }

      const args: unknown = JSON.parse(argsJson)

      if (!Predicate.isObject(args)) throw new Error('The arguments must be an object.')

      return target.execute(args, { signal: this.#signal, streamed: { field, size, stream } })
    })
  }
}

/** A call's reply: its result as JSON, or its rejection (encoded for tools; see `call`). */
const replyOf = async (kind: string, run: () => Promise<unknown>): Promise<CallReply> => {
  try {
    const result: unknown = await run()

    // `JSON.stringify` returns undefined for values JSON cannot carry (a function).
    const payload: string | undefined = result === undefined ? undefined : JSON.stringify(result)

    return { ok: true, payload: payload === undefined ? null : payload }
  } catch (error) {
    // Tool rejections carry their code through the tools guard; globals keep pi's plain message.
    const message = kind === 'global' ? describeError(error) : encodedRejection(error).message

    return { ok: false, message }
  }
}

// What crosses RPC as a stream is a `ReadableStream` of the host's runtime.
const isByteStream = (value: unknown): value is ReadableStream<Uint8Array> =>
  Predicate.hasProperty(value, 'getReader') && Predicate.isFunction(value.getReader)

/** Cancels a stream nobody reads any more (a locked one rejects: its reader cancels it). */
const cancelQuietly = (stream: ReadableStream<Uint8Array> | undefined) => {
  if (stream === undefined) return

  try {
    stream.cancel().catch(() => undefined)
  } catch {
    // Best effort: the isolate's stream ends with it anyway.
  }
}

// The prelude defines `console` on `globalThis`, which a Worker isolate already owns; the script
// receives the prelude's console as a parameter anyway.
const preludeConsole =
  'Object.defineProperty(globalThis, "console", { value: console, enumerable: true });'

const prelude = PRELUDE_SOURCE.replace(preludeConsole, '')

/**
 * The prelude for an isolate that runs its script more than once. It defines a run's globals for
 * good, so a second run would throw: here they go on the run's own `__yolkScope`. The built-ins
 * are frozen once, by the first run.
 */
const reusablePrelude = PRELUDE_SOURCE.replace(
  /Object\.defineProperty\(globalThis, (?="|name,|namespace,)/g,
  'Object.defineProperty(__yolkScope, '
).replace(
  '(function lockdown() {',
  '(function lockdown() { if (__yolkLocked) return; __yolkLocked = true;'
)

/** The prelude's own globals, beside `tools` and `console`, which the script gets as parameters. */
const preludeGlobals = ['ALL_TOOLS', 'text', 'image', 'exit', 'store', 'load']

const isIdentifier = (name: string) => /^[A-Za-z_$][\w$]*$/.test(name)

/** The names a script reaches its globals by: a namespace's is what comes before the dot. */
const globalNames = (globals: ReadonlyArray<CodeModeExecutorGlobal>) => [
  ...new Set([
    ...preludeGlobals,
    ...globals.flatMap(({ name }) => name.split('.').slice(0, 1).filter(isIdentifier))
  ])
]

type ModuleParts = {
  /** Module source that defines `createPrelude`. */
  readonly prelude: string
  /** Statements that evaluate the prelude into `api` and run the script. */
  readonly start: string
}

const startArguments = '(bridge, toolsJson, globalsJson, storeJson)'

const runScript = (script: string) => `api.run(async (tools, console) => {${script}
});`

const singleUse = (script: string): ModuleParts => ({
  prelude: `const createPrelude = ${prelude};`,
  start: `api = createPrelude${startArguments};
      ${runScript(script)}`
})

/**
 * Each run's globals are bound around its script, \`globalThis\` included: an object of its own
 * that inherits the real one, so what a script sets there ends with the run. The real one takes no
 * new properties, and the built-ins are frozen: runs, also at the same time, share nothing they
 * can change.
 */
const reusable = (script: string, names: ReadonlyArray<string>): ModuleParts => ({
  prelude: `let __yolkLocked = false;
const createPrelude = (__yolkScope) => ${reusablePrelude};`,
  start: `const scope = Object.create(globalThis);
      api = createPrelude(scope)${startArguments};
      Object.preventExtensions(globalThis);
      ((globalThis, ${names.join(', ')}) => {
      ${runScript(script)}
      })(scope, ${names.map(name => `scope.${name}`).join(', ')});`
})

const wrapperPrefix = 'async function __yolkCodeMode() {\n'

const wrapperSuffix = '\n}'

type Stripped =
  | { readonly ok: true; readonly code: string }
  | { readonly ok: false; readonly error: CodeModeError }

/**
 * Strips TypeScript annotations with Sucrase's `transform` (lines are kept). The script is wrapped
 * in an async function so top-level `return` and `await` parse.
 */
const stripTypes = (transform: typeof Sucrase.transform, code: string): Stripped => {
  try {
    const stripped = transform(`${wrapperPrefix}${code}${wrapperSuffix}`, {
      transforms: ['typescript'],
      disableESTransforms: true
    }).code

    const start = stripped.indexOf(wrapperPrefix)
    const end = stripped.lastIndexOf(wrapperSuffix)

    if (start === -1 || end <= start) {
      return { ok: false, error: { kind: 'script', message: 'The script could not be parsed.' } }
    }

    return { ok: true, code: stripped.slice(start + wrapperPrefix.length, end) }
  } catch (error) {
    return {
      ok: false,
      error: { kind: 'script', message: `The script could not be parsed: ${describeError(error)}` }
    }
  }
}

/**
 * What a call gets when its RPC to the host itself fails (the host never rejects: it answers with
 * a reply). Fixed, so runtime error text never reaches the script.
 */
const hostCallFailedMessage = 'The call could not reach the host.'

/**
 * The isolate's main module: a `WorkerEntrypoint` whose `run` evaluates pi's prelude around the
 * guarded script and resolves with `{ ok, payload, writes, output }` once the script is done.
 */
const scriptModule = (parts: ModuleParts) => `import { WorkerEntrypoint } from "cloudflare:workers";
${parts.prelude}
${streamedArgumentSource}
export default class CodeModeScript extends WorkerEntrypoint {
  async run(host, toolsJson, globalsJson, storeJson) {
    return await new Promise((resolve) => {
      const output = [];
      // Output not yet sent to the host; each call carries it, so output printed before the
      // script's last call survives an isolate that dies (its CPU limit). A batch whose call
      // fails to reach the host is not sent again.
      let sent = 0;
      const unsent = () => {
        if (sent === output.length) return null;
        const items = output.slice(sent);
        sent = output.length;
        return JSON.stringify(items);
      };
      let api;
      const bridge = (kind, a, b, c) => {
        if (kind === "call" || kind === "global") {
          host.call(kind, b, c === undefined ? null : c, unsent()).then(
            (reply) => reply.ok ? api.settle(a, true, reply.payload === null ? undefined : reply.payload) : api.settle(a, false, reply.message),
            (error) => {
              Promise.resolve().then(() => host.reportCallFailure(error)).catch(() => {});
              api.settle(a, false, ${JSON.stringify(hostCallFailedMessage)});
            }
          );
          return;
        }
        if (kind === "output") {
          // "text" and "console" (console.*) items are both text.
          output.push(a === "image" ? { type: "image", data: b, mimeType: c } : { type: "text", text: b });
          return;
        }
        if (kind === "done") resolve({ ok: a, payload: b === undefined ? null : b, writes: c === undefined ? null : c, output });
      };
      // The tools guard's \`send\` (\`guardSuffix\`): a tool's long streamed argument goes to the
      // host as a byte stream beside the call, settled as \`bridge\` settles a call.
      const ${streamedSendName} = (name, args, field, value) => new Promise((resolve, reject) => {
        const size = utf8Size(value);
        host.callStreamed(name, streamStringify(args), field, size, utf8Stream(value), unsent()).then(
          (reply) => {
            if (!reply.ok) {
              reject(new Error(reply.message));
              return;
            }
            try {
              resolve(reply.payload === null ? undefined : streamParse(reply.payload));
            } catch (error) {
              reject(error);
            }
          },
          (error) => {
            Promise.resolve().then(() => host.reportCallFailure(error)).catch(() => {});
            reject(new Error(${JSON.stringify(hostCallFailedMessage)}));
          }
        );
      });
      ${parts.start}
    });
  }
}
`

/** The in-VM name of the tools guard's \`send\` (see \`scriptModule\`). */
const streamedSendName = '__yolkSendStreamed'

/** Characters of a streamed argument each pull of its stream encodes. */
const streamedSliceChars = 16 * 1024

/**
 * In-VM helpers of a streamed argument, evaluated before the prelude freezes the built-ins:
 * \`utf8Size\`, a string's UTF-8 byte count as \`TextEncoder\` writes it (a lone surrogate is
 * U+FFFD, 3 bytes), and \`utf8Stream\`, a byte stream encoding the next slice of the string on each
 * pull, a surrogate pair never split across slices.
 */
const streamedArgumentSource = `const StreamCtor = ReadableStream;
const streamEncoder = new TextEncoder();
const streamStringify = JSON.stringify;
const streamParse = JSON.parse;
const utf8Size = (value) => {
  let size = 0;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 0x80) size += 1;
    else if (code < 0x800) size += 2;
    else if (code >= 0xd800 && code < 0xdc00 && index + 1 < value.length && (value.charCodeAt(index + 1) & 0xfc00) === 0xdc00) {
      size += 4;
      index++;
    } else size += 3;
  }
  return size;
};
const utf8Stream = (value) => {
  let offset = 0;
  return new StreamCtor({
    type: "bytes",
    pull(controller) {
      if (offset >= value.length) {
        controller.close();
        return;
      }
      let end = offset + ${streamedSliceChars} < value.length ? offset + ${streamedSliceChars} : value.length;
      const last = value.charCodeAt(end - 1);
      if (end < value.length && last >= 0xd800 && last < 0xdc00) end -= 1;
      controller.enqueue(streamEncoder.encode(value.slice(offset, end)));
      offset = end;
    },
    cancel() {
      offset = value.length;
    }
  });
};`

const IsolateReply = Schema.Struct({
  ok: Schema.Boolean,
  payload: Schema.NullOr(Schema.String),
  writes: Schema.NullOr(Schema.String),
  output: Schema.Array(Schema.Unknown)
})

const WriteEntries = Schema.Array(
  Schema.Union([Schema.Tuple([Schema.String]), Schema.Tuple([Schema.String, Schema.String])])
)

const decodeJson = Schema.decodeUnknownOption(Schema.Json)

const ScriptError = Schema.Struct({
  name: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
  stack: Schema.optional(Schema.String)
})

/** pi reports writes as `[key, json]` entries, `[key]` for a deleted key. */
const decodeStoreWrites = (writesJson: string | null): Option.Option<CodeModeStoreWrites> => {
  const entries = Option.flatMap(
    writesJson === null ? Option.some<unknown>([]) : parseJson(writesJson),
    Schema.decodeUnknownOption(WriteEntries)
  )

  if (Option.isNone(entries)) return Option.none()

  const set: Record<string, Schema.Json> = {}
  const deleted: Array<string> = []

  for (const entry of entries.value) {
    if (entry.length === 1) {
      deleted.push(entry[0])
      continue
    }

    const value = Option.flatMap(parseJson(entry[1]), decodeJson)

    if (Option.isNone(value)) return Option.none()

    set[entry[0]] = value.value
  }

  return Option.some({ set, delete: deleted })
}

type MutableCodeModeError = {
  kind: CodeModeError['kind']
  message: string
  stack?: string
}

type MutableExecutionResult = {
  ok: boolean
  value?: unknown
  error?: CodeModeError
  output: ReadonlyArray<CodeModeOutputItem>
  storeWrites?: CodeModeStoreWrites
}

const failure = (error: CodeModeError): CodeModeExecutionResult => ({
  ok: false,
  error,
  output: []
})

const malformed = failure({ kind: 'sandbox', message: 'The script returned a malformed result.' })

const fromIsolate = (reply: unknown): CodeModeExecutionResult => {
  const decoded = Schema.decodeUnknownOption(IsolateReply)(reply)

  if (Option.isNone(decoded)) return malformed

  const { ok, payload, writes } = decoded.value
  const output = decoded.value.output.flatMap(item => Option.toArray(decodeOutputItem(item)))

  if (ok) {
    const storeWrites = decodeStoreWrites(writes)
    const value = payload === null ? Option.some(undefined) : parseJson(payload)

    if (Option.isNone(storeWrites)) {
      return failure({
        kind: 'sandbox',
        message: 'The script reported store writes that are not JSON.'
      })
    }

    if (Option.isNone(value)) return malformed

    const converted: MutableExecutionResult = { ok: true, output, storeWrites: storeWrites.value }

    if (value.value !== undefined) converted.value = value.value

    return converted
  }

  const described = Option.getOrUndefined(
    Option.flatMap(
      payload === null ? Option.none() : parseJson(payload),
      Schema.decodeUnknownOption(ScriptError)
    )
  )

  const message = described?.message ?? 'Script failed'
  const name = described?.name ?? ''

  const error: MutableCodeModeError = {
    kind: 'script',
    message: name !== '' && !message.startsWith(name) ? `${name}: ${message}` : message
  }

  if (described?.stack !== undefined) error.stack = described.stack

  return { ok: false, error, output }
}

/** The isolate's `CodeModeScript` entrypoint as its RPC stub exposes it. */
type ScriptEntrypoint = {
  run(host: ToolHost, toolsJson: string, globalsJson: string, storeJson: string): Promise<unknown>
}

// A Worker entrypoint stub answers every method name with a callable RPC method.
const isScriptEntrypoint = (value: unknown): value is ScriptEntrypoint =>
  Predicate.hasProperty(value, 'run') && Predicate.isFunction(value.run)

const loadFailed = failure({ kind: 'sandbox', message: 'Could not load the script sandbox.' })

const executionAborted = failure({ kind: 'aborted', message: 'Execution aborted' })

const sandboxFailed = failure({ kind: 'sandbox', message: 'The script sandbox failed.' })

// workerd's errors for a Worker past its CPU time ("exceeded CPU time limit", "CPU limit").
const isCpuLimitError = (error: unknown) => /\bcpu\b.*\blimit/i.test(describeError(error))

/** How an execution settled, with the executor's own failure behind it, if any. */
type Settled = {
  readonly result: CodeModeExecutionResult
  /** Set when the isolate answered, whose reply carries the complete output. */
  readonly replied?: true
  readonly internalError?: CodeModeInternalError
}

/**
 * A failed `run` (the isolate itself failed, not the script): never the runtime's text, which is
 * not the script's and may carry host details. The original error goes to `onInternalError`.
 */
const fromRunFailure = (error: unknown, cpuMs: number): Settled =>
  isCpuLimitError(error)
    ? {
        result: failure({
          kind: 'timeout',
          message: `Execution exceeded its CPU limit of ${cpuMs} ms`
        }),
        internalError: { stage: 'cpu-limit', cause: error }
      }
    : { result: sandboxFailed, internalError: { stage: 'isolate', cause: error } }

/** SHA-256 (hex) of all a Worker is loaded from: other code never runs under its id. */
const digestOf = async (source: WorkerLoaderCode) => {
  const bytes = new TextEncoder().encode(JSON.stringify(source))

  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte =>
    byte.toString(16).padStart(2, '0')
  ).join('')
}

/**
 * Disposes a loaded Worker or entrypoint stub when it has `Symbol.dispose`, so its native handle is
 * released now instead of at garbage collection. Never throws.
 */
const disposeQuietly = (resource: unknown) => {
  if (!Predicate.hasProperty(resource, Symbol.dispose)) return

  const dispose = resource[Symbol.dispose]

  if (!Predicate.isFunction(dispose)) return

  try {
    dispose.call(resource)
  } catch {
    // Best effort: disposal never changes the execution's result.
  }
}

/**
 * A `CodeModeExecutor` on Cloudflare Dynamic Workers (a Worker Loader binding): each execution
 * loads a fresh isolate with no network access (`globalOutbound: null`) running pi's prelude
 * (`tools`, `ALL_TOOLS`, `text`, `image`, `exit`, `console`, `store`/`load`) around the script,
 * and its tool and global calls come back to this Worker over RPC. The same script contract as
 * `makePiCodeModeExecutor` (TypeScript stripped first, the same tools guard and rejection codes),
 * which a Worker cannot run (it needs a worker thread). Every execution is one `load()`, one billed
 * Dynamic Worker, unless it has a `reuseKey`: then it is a `get()` under that key and a digest of
 * everything loaded, so a script run again and again is billed once a day. An isolate that failed
 * (its CPU limit included) is not used again.
 *
 * Limits: the isolate gets `limits.cpuMs` (`cpuMs`, default 500), the real ceiling of a script.
 * The timeout and abort signal only answer the caller early: the isolate may keep running until
 * its CPU limit. When the execution ends (result, timeout, abort, failure), tool and global calls
 * still pending are answered at once with a fixed "ended" rejection and their signal aborts, later
 * calls get the same rejection without running, and the loaded Worker and its entrypoint are
 * disposed. `memoryLimitBytes` does not apply (Workers cap isolate memory themselves), and there is
 * no per-executor concurrency cap.
 *
 * Errors: what the script controls reaches the caller as on Node (its thrown error's name, message
 * and stack, parse errors, tool and global rejections). Failures of the loader or the isolate
 * itself become fixed messages (`sandbox`, or `timeout` past the CPU limit), never the runtime's
 * text; `onInternalError` receives the original error for host logs.
 *
 * Needs the `cloudflare:workers` module, so only a Worker can load this subpath.
 */
export const makeDynamicWorkerCodeModeExecutor = (
  options: DynamicWorkerCodeModeExecutorOptions
): CodeModeExecutor => {
  const cpuMs = Math.max(1, Math.floor(options.cpuMs ?? defaultDynamicWorkerCpuMs))

  // The id each reused Worker goes by once an isolate of it failed: the runtime may keep that one
  // under its id.
  const replaced = new Map<string, string>()

  const execute = async (code: string, execution: CodeModeExecuteOptions) => {
    if (execution.signal.aborted) return executionAborted

    // Sucrase (about half a megabyte of parser) loads when the first script runs, not when this
    // subpath is imported: a Worker that builds the executor but runs no script never evaluates
    // it. The runtime's module cache loads it once per isolate. Keep it a dynamic `import()`.
    const transform = await import('sucrase').then(
      sucrase => sucrase.transform,
      (cause: unknown) => {
        reportInternalError(options.onInternalError, { stage: 'load', cause })

        return undefined
      }
    )

    // The caller may have aborted while Sucrase loaded, before the abort listener below exists.
    if (execution.signal.aborted) return executionAborted

    if (transform === undefined) return loadFailed

    const stripped = stripTypes(transform, code)

    if (!stripped.ok) return failure(stripped.error)

    // The execution's lifetime: aborted when it ends for any reason, which ends its calls.
    const controller = new AbortController()
    const abort = () => controller.abort()

    execution.signal.addEventListener('abort', abort, { once: true })

    const script = `${guardPrefix}${stripped.code}${guardSuffix(execution.tools, execution.unbound, streamedSendName)}`

    const toolsJson = JSON.stringify(
      execution.tools.map(tool => ({
        name: tool.name,
        jsName: toCodemodeIdentifier(tool.name),
        description: tool.description ?? ''
      }))
    )

    const globalsJson = JSON.stringify(
      execution.globals.map(global => ({ name: global.name, spread: global.spread === true }))
    )

    const storeJson = JSON.stringify(
      Object.fromEntries(
        Object.entries(execution.store).map(([key, value]) => [key, JSON.stringify(value)])
      )
    )

    const host = new ToolHost(
      execution.tools,
      execution.globals,
      controller.signal,
      options.onInternalError
    )

    let timer: ReturnType<typeof setTimeout> | undefined
    let reusedId: string | undefined

    const replace = () => {
      if (reusedId !== undefined) replaced.set(reusedId, `${reusedId}~${crypto.randomUUID()}`)
    }

    let worker: unknown
    let entrypoint: unknown

    try {
      try {
        const { reuseKey } = execution

        const parts =
          reuseKey === undefined
            ? singleUse(script)
            : reusable(script, globalNames(execution.globals))

        const source: WorkerLoaderCode = {
          compatibilityDate: options.compatibilityDate ?? defaultDynamicWorkerCompatibilityDate,
          mainModule: 'script.js',
          modules: { 'script.js': scriptModule(parts) },
          globalOutbound: null,
          limits: { cpuMs }
        }

        if (reuseKey !== undefined) reusedId = `${reuseKey}:${await digestOf(source)}`

        // The caller may have aborted during the digest.
        if (controller.signal.aborted) return executionAborted

        const loaded =
          reusedId === undefined
            ? options.loader().load(source)
            : options.loader().get(replaced.get(reusedId) ?? reusedId, () => source)

        worker = loaded
        entrypoint = loaded.getEntrypoint()
      } catch (error) {
        replace()
        reportInternalError(options.onInternalError, { stage: 'load', cause: error })

        return loadFailed
      }

      if (!isScriptEntrypoint(entrypoint)) {
        return failure({ kind: 'sandbox', message: 'The loaded Worker has no run entrypoint.' })
      }

      const run = entrypoint.run(host, toolsJson, globalsJson, storeJson).then(
        (reply): Settled => ({ result: fromIsolate(reply), replied: true }),
        (error: unknown) => {
          replace()

          return fromRunFailure(error, cpuMs)
        }
      )

      const deadline = new Promise<Settled>(resolve => {
        timer = setTimeout(
          () =>
            resolve({
              result: failure({
                kind: 'timeout',
                message: `Execution timed out after ${execution.timeoutMs} ms`
              })
            }),
          Math.max(0, execution.timeoutMs)
        )
      })

      const aborted = new Promise<Settled>(resolve => {
        controller.signal.addEventListener('abort', () => resolve({ result: executionAborted }), {
          once: true
        })
      })

      // Only the failure that settled the execution is reported: an isolate failing after a
      // timeout or abort already answered is not.
      const settled = await Promise.race([run, deadline, aborted])

      if (settled.internalError !== undefined) {
        reportInternalError(options.onInternalError, settled.internalError)
      }

      // The isolate ran on this thread, and a Worker's clock moves only at I/O and timers: a
      // CPU-limit failure arrives with the clock where the script started spinning. One timer turn
      // (after the race, so it cannot turn the failure into a timeout) lets the caller's next clock
      // read, the run's wall time, see the time it took.
      if (settled.internalError?.stage === 'cpu-limit') {
        await new Promise(resolve => setTimeout(resolve, 0))
      }

      // Without the isolate's reply, the output is what reached the host with the script's calls.
      return settled.replied === true ? settled.result : { ...settled.result, output: host.output }
    } catch (error) {
      reportInternalError(options.onInternalError, { stage: 'isolate', cause: error })

      return sandboxFailed
    } finally {
      if (timer !== undefined) clearTimeout(timer)

      execution.signal.removeEventListener('abort', abort)
      // Ends the execution: pending calls answer at once and their tools' signal aborts.
      controller.abort()
      disposeQuietly(entrypoint)
      disposeQuietly(worker)
    }
  }

  return { execute }
}
