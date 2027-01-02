import { Predicate } from 'effect'
import type * as Schema from 'effect/Schema'
import type { ToolJsonSchema } from '@yolk-sdk/agent/protocol'

/** A JSON Schema document. Only shapes declarations; values are never validated against it. */
export type CodeModeJsonSchema = ToolJsonSchema

/** Store contents: small JSON values by key. */
export type CodeModeStore = Readonly<Record<string, Schema.Json>>

export type CodeModeToolContext = {
  /** Aborted when the script ends (unawaited calls), times out, or the execution is aborted. */
  readonly signal: AbortSignal
  /**
   * Present when the executor sent the tool's `streamedArgument` beside the call: `args` lacks
   * that field, and its value arrives here as UTF-8 bytes.
   */
  readonly streamed?: CodeModeStreamedArgument
}

/**
 * A string argument a script's call sent as a stream (`CodeModeExecutorTool.streamedArgument`):
 * `size` UTF-8 bytes the script declared, which `stream` should yield (a consumer holds it to
 * them). It is read once; the executor cancels it once the call settles.
 */
export type CodeModeStreamedArgument = {
  readonly field: string
  readonly size: number
  readonly stream: ReadableStream<Uint8Array>
}

/**
 * A function a script can call. Tools are called as `tools.<identifier>(args)` and
 * `tools["<name>"](args)`; the identifier replaces characters that are not valid in a JavaScript
 * identifier with `_`. Arguments and results make a JSON round trip; a rejection surfaces in the
 * script as an `Error` with the same message and, when the rejected error has a string `code`, that
 * `code` (`makeCodeModeTool` rejects with `<call label>: <message>`, the label being
 * `tools.<identifier>` or `tools["<name>"]`, and the tool's model-visible error code).
 *
 * `args` is the JSON value of the script's first argument (`undefined` when there is none), read
 * once the way `JSON.stringify` reads it (getters and `toJSON` run once); the checked value is the
 * one sent. Executors reject, inside the script and without calling `execute`, values that JSON
 * would silently change instead of coercing them: non-finite numbers, invalid `Date`s,
 * `undefined`/function/symbol array items and holes, function/symbol/bigint values, cycles, and
 * non-plain objects without `toJSON` (`Map`, `Set`, `RegExp`, `Error`, class instances), including
 * inside `toJSON` results. `undefined`-valued object keys count as absent, as JSON drops them; a
 * valid `Date` passes as its ISO string. An argument too large or deep to check completely is
 * rejected, never sent unchecked (the pi executor: more than 100000 values or 64 levels). A
 * rejection names the call the way scripts reach it, as `makeCodeModeTool` does: the first tool
 * with an identifier is `tools.<identifier>`, a later one `tools["<name>"]`.
 */
export type CodeModeExecutorTool = {
  readonly name: string
  readonly description?: string
  readonly inputSchema?: CodeModeJsonSchema
  readonly outputSchema?: CodeModeJsonSchema
  /** Diagnostic call label for rejection messages: `tools.<identifier>`, or `tools["<name>"]`
   * when an earlier tool holds the identifier (a tool whose name is taken too is unreachable and
   * the label only names it). `makeCodeModeTool` sets it; executors fall back to pi's binding rule.
   */
  readonly callLabel?: string
  /**
   * A string parameter an executor may send as a stream beside the call when a script passes a
   * long value (at least `codeModeStreamedArgumentMinChars` characters): the Dynamic Worker
   * executor does, so the host never holds it as one string; `execute` then gets
   * `context.streamed`. Other executors send it in `args`, as any argument.
   */
  readonly streamedArgument?: string
  readonly execute: (args: unknown, context: CodeModeToolContext) => Promise<unknown>
}

/** Characters from which an executor that streams sends a `streamedArgument` as a stream. */
export const codeModeStreamedArgumentMinChars = 64 * 1024

/**
 * A top-level function (`name`) or namespace member (`namespace.member`) for scripts. Globals are
 * host helpers: they are not tools and are not recorded as nested calls.
 */
export type CodeModeExecutorGlobal = Omit<
  CodeModeExecutorTool,
  'callLabel' | 'streamedArgument'
> & {
  /** `execute` receives every call argument as an array instead of the first one. */
  readonly spread?: boolean
  /** TypeScript parameter list and return type for declarations. */
  readonly signature?: string
}

/** One item of script output, in the order the script produced it. `data` is base64. */
export type CodeModeOutputItem =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly data: string; readonly mimeType: string }

/**
 * - `script`: the script threw, failed to parse, or its TypeScript could not be stripped.
 * - `timeout`: the deadline expired.
 * - `aborted`: the caller's signal fired.
 * - `sandbox`: the engine failed outside the script's control.
 */
export type CodeModeErrorKind = 'script' | 'timeout' | 'aborted' | 'sandbox'

export type CodeModeError = {
  readonly kind: CodeModeErrorKind
  readonly message: string
  readonly stack?: string
}

/**
 * Where an executor's own failure happened, when it answered with a fixed message instead of the
 * runtime's error text:
 * - `load`: the sandbox could not be created or loaded (Dynamic Workers: loading Sucrase, the
 *   `loader()` binding, `load()`, `get()`, the digest that names a kept Worker or
 *   `getEntrypoint()`; pi: `new CodemodeSandbox`).
 * - `isolate`: the sandbox failed while running the script (Dynamic Workers: the isolate's `run`;
 *   pi: a `sandbox` failure of its worker or QuickJS VM).
 * - `cpu-limit`: the Dynamic Worker isolate failed for its CPU limit (the result is a `timeout`).
 * - `host-call`: a Dynamic Worker call's RPC to the host failed (the script sees a fixed
 *   rejection).
 */
export type CodeModeInternalErrorStage = 'load' | 'isolate' | 'cpu-limit' | 'host-call'

/**
 * An executor's own failure, for host logs only (`onInternalError`). `cause` is the original
 * thrown value (pi: its `sandbox` error record; `host-call`: the error as the script's isolate
 * reported it over RPC). It never reaches the script, the result, or the model; it may carry
 * host details, so treat it as a secret-bearing log value.
 */
export type CodeModeInternalError = {
  readonly stage: CodeModeInternalErrorStage
  readonly cause: unknown
}

/**
 * Observer of an executor's own failures (`CodeModeInternalError`), called once per failure that
 * the result or the script only sees as a fixed message. Never called for what the script controls
 * (its errors, parse errors, tool and global rejections), timeouts, or aborts. A throw (or a
 * rejected promise) from it is ignored: it never changes the result.
 */
export type CodeModeInternalErrorObserver = (error: CodeModeInternalError) => void

/** Calls the host's observer; whatever it throws or rejects with is ignored. */
export const reportInternalError = (
  observer: CodeModeInternalErrorObserver | undefined,
  error: CodeModeInternalError
) => {
  if (observer === undefined) return

  try {
    const returned: unknown = observer(error)

    if (Predicate.isPromiseLike(returned)) returned.then(undefined, () => undefined)
  } catch {
    // An observer failure never changes the execution's result.
  }
}

/** Keys a successful script changed with `store()`; `delete` lists keys stored as `undefined`. */
export type CodeModeStoreWrites = {
  readonly set: CodeModeStore
  readonly delete: ReadonlyArray<string>
}

export type CodeModeExecutionResult = {
  readonly ok: boolean
  /** The script's return value (JSON); absent when it returned nothing. */
  readonly value?: unknown
  readonly error?: CodeModeError
  /** Kept for failed executions too, up to the failure. */
  readonly output: ReadonlyArray<CodeModeOutputItem>
  /** Only successful executions report writes. */
  readonly storeWrites?: CodeModeStoreWrites
}

export type CodeModeExecuteOptions = {
  readonly tools: ReadonlyArray<CodeModeExecutorTool>
  readonly globals: ReadonlyArray<CodeModeExecutorGlobal>
  /** Overall deadline, including time spent in tools and waiting for a free execution slot. */
  readonly timeoutMs: number
  /** Heap cap of the script's VM. */
  readonly memoryLimitBytes: number
  /** Values the script reads with `load(key)`. */
  readonly store: CodeModeStore
  readonly signal: AbortSignal
  /**
   * Keys of `tools` a script may reach for that have no binding (stage-only tools, ADR 0007), with
   * the message their call rejects with, for example a hint to use `stage()`. Absent keys keep the
   * engine's own behavior.
   */
  readonly unbound?: ReadonlyArray<{ readonly key: string; readonly message: string }>
  /**
   * Set for a script the host runs again and again (a condition it polls): runs of the same script
   * over the same tools under one key may share a sandbox, which an executor that pays per sandbox
   * (Dynamic Workers) then keeps. Each run has its own globals, but they share memory and failures:
   * give scripts of different owners different keys. Absent: a sandbox of its own for every run.
   */
  readonly reuseKey?: string
}

/**
 * Runs one script. `code` is the body of an async function (top-level `await` and `return`) and
 * may carry TypeScript annotations: executors strip them or report a `script` error. The promise
 * resolves for every script outcome, including failures, timeouts, and aborts; a rejection is
 * treated as a `sandbox` failure. Running tool calls must be cancelled through their signal when
 * the script ends. Tool arguments follow the JSON rules of `CodeModeExecutorTool`: pass their JSON
 * value and reject what JSON would silently change.
 *
 * `@yolk-sdk/codemode/node` provides `makePiCodeModeExecutor`; hosts on other runtimes supply their
 * own engine behind this interface.
 */
export type CodeModeExecutor = {
  readonly execute: (
    code: string,
    options: CodeModeExecuteOptions
  ) => Promise<CodeModeExecutionResult>
}
