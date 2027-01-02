import type { CodeModeExecutorGlobal } from './executor.ts'
import { PRELUDE_SOURCE } from './pi-prelude.ts'

// The modules of a Dynamic Worker that runs its script more than once (`reuseKey`). Runs, also at
// the same time, share one isolate and must share nothing they can change, so:
//
// - The script is a module of its own (`body.js`): it reaches its parameters and the isolate's
//   globals, never the bindings of the main module. One that imports modules is not kept
//   (`importsModule`).
// - Each run's globals are on a scope of its own, which is the script's `globalThis` and `self`.
// - What all runs reach is frozen before the first one: the built-ins (pi's lockdown), then what
//   the lockdown does not reach (`freezeShared`).

/** The parts of the main module that differ for an isolate that runs once (`cloudflare.ts`). */
export type ScriptModuleParts = {
  readonly imports: string
  /** Defines what `start` uses. */
  readonly setup: string
  /** Statements that evaluate the prelude into `api` and run the script. */
  readonly start: string
}

/** pi's own globals, beside `tools` and `console`, which a script gets as parameters. */
const preludeGlobals = ['ALL_TOOLS', 'text', 'image', 'exit', 'store', 'load']

// Words a strict function cannot take as a parameter. A global so named is reached through
// `globalThis`, as in an isolate of the script's own.
const reservedWords = new Set(
  (
    'arguments await break case catch class const continue debugger default delete do else enum ' +
    'eval export extends false finally for function if implements import in instanceof interface ' +
    'let new null package private protected public return static super switch this throw true try ' +
    'typeof var void while with yield'
  ).split(' ')
)

const bindable = (name: string) =>
  /^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*$/u.test(name) && !reservedWords.has(name)

/**
 * Whether a script may import a module. What the runtime's own modules export is shared by every
 * run and is not frozen, so such a script gets an isolate of its own each time. Text that only
 * looks like an import counts, a string or a comment too, and so does any comment right after the
 * word: what may follow one is not read. It runs on the host over a model's text, so it must stay
 * linear: no repetition of a group.
 */
export const importsModule = (script: string) =>
  /\bimport\s*(?:[(/]|\.\s*(?:defer\b|source\b|\/))/.test(script)

/** The bare names a script reaches its globals by: a namespace's is what comes before the dot. */
const scopeNames = (globals: ReadonlyArray<CodeModeExecutorGlobal>, sendName: string) => [
  ...new Set([
    'globalThis',
    'self',
    ...preludeGlobals,
    ...globals
      .flatMap(({ name }) => name.split('.').slice(0, 1).filter(bindable))
      .filter(name => name !== sendName)
  ])
]

/**
 * pi defines a run's globals on `globalThis` for good, so a second run would throw: here they go
 * on the run's own `__yolkScope`. Its lockdown runs once.
 */
const reusablePrelude = PRELUDE_SOURCE.replace(
  /Object\.defineProperty\(globalThis, (?="|name,|namespace,)/g,
  'Object.defineProperty(__yolkScope, '
).replace(
  '(function lockdown() {',
  '(function lockdown() { if (__yolkLocked) return; __yolkLocked = true;'
)

const bodyModule = 'body.js'

const setup = `const real = globalThis;
let started = false;
let ready = false;
let __yolkLocked = false;
const createPrelude = (__yolkScope) => ${reusablePrelude};
const holders = [];
for (let holder = real; holder !== null && holder !== Object.prototype; holder = Object.getPrototypeOf(holder)) {
  holders.push(holder);
}
// Before pi's lockdown: what stays usable by many runs only once it is changed.
const guardShared = () => {
  // A listener on the global would outlive its run and hear of the others.
  for (const name of ["addEventListener", "removeEventListener", "dispatchEvent"]) {
    for (const holder of typeof EventTarget === "function" ? [...holders, EventTarget.prototype] : holders) {
      if (!Object.hasOwn(holder, name)) continue;
      const method = holder[name];
      const guarded = {
        [name](...args) {
          if (this === undefined || this === null || this === real) {
            throw new TypeError(name + " is not available on the global: other runs of this script share it");
          }
          return Reflect.apply(method, this, args);
        }
      };
      Object.defineProperty(holder, name, { value: guarded[name] });
    }
  }
  // The last match of any run (\`RegExp.$1\`).
  for (const key of Reflect.ownKeys(RegExp)) {
    if (typeof key === "string" && Object.getOwnPropertyDescriptor(RegExp, key).get !== undefined) delete RegExp[key];
  }
};
// After it: freezes what it does not reach, since it does not walk what the global's getters answer
// (\`navigator\`, \`crypto\`) nor a stack's accessors.
const freezeShared = () => {
  const seen = new Set([real]);
  const queue = [new Error("a stack's accessors")];
  const answers = (value, holder) => {
    for (const key of Reflect.ownKeys(holder)) {
      if (Object.getOwnPropertyDescriptor(holder, key).get === undefined) continue;
      try {
        const answer = Reflect.get(value, key);
        if (typeof answer === "object" && answer !== null && !seen.has(answer)) {
          queue.push(answer);
          for (let from = answer; from !== null && from !== Object.prototype; from = Object.getPrototypeOf(from)) {
            if (value === real) answers(answer, from);
          }
        }
      } catch {
        // A getter that refuses answers nothing to share.
      }
    }
  };
  for (const holder of holders) answers(real, holder);
  while (queue.length > 0) {
    const value = queue.pop();
    if ((typeof value !== "object" && typeof value !== "function") || value === null || seen.has(value)) continue;
    seen.add(value);
    queue.push(Object.getPrototypeOf(value));
    for (const descriptor of Object.values(Object.getOwnPropertyDescriptors(value))) {
      queue.push(descriptor.value, descriptor.get, descriptor.set);
    }
    for (const key of Object.getOwnPropertySymbols(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      queue.push(descriptor.value, descriptor.get, descriptor.set);
    }
    Object.freeze(value);
  }
  Object.preventExtensions(real);
};
// A run's global object: the real one's values, its methods and getters still called on the real
// one (they refuse another receiver), and what the run sets, which ends with it.
const scopeOf = () => {
  const scope = Object.create(real);
  for (const holder of holders) {
    for (const key of Reflect.ownKeys(holder)) {
      if (key === "constructor" || Object.hasOwn(scope, key)) continue;
      const { value, get, set } = Object.getOwnPropertyDescriptor(holder, key);
      if (get !== undefined) {
        Object.defineProperty(scope, key, { get: () => Reflect.get(real, key), set: set && ((next) => { Object.defineProperty(scope, key, { value: next, writable: true, enumerable: true, configurable: true }); }), enumerable: true, configurable: true });
      } else {
        const method = typeof value === "function" && !Object.hasOwn(value, "prototype");
        Object.defineProperty(scope, key, { value: method ? value.bind(real) : value, writable: false, enumerable: false, configurable: true });
      }
    }
  }
  for (const key of ["globalThis", "self"]) {
    Object.defineProperty(scope, key, { value: scope, writable: false, enumerable: false, configurable: true });
  }
  return scope;
};
// Once the prelude put the host's globals there, which may take the name of one of the runtime's:
// fixed, as pi's lockdown fixes the real global's. What has a setter stays to be set.
const fixScope = (scope) => {
  for (const key of Reflect.ownKeys(scope)) {
    if (Object.getOwnPropertyDescriptor(scope, key).set === undefined) Object.defineProperty(scope, key, { configurable: false });
  }
};`

/**
 * The parts and the script's module for an isolate that is used again. `sendName` is the main
 * module's function for streamed arguments, which the guarded script calls.
 */
export const reusableModules = (
  script: string,
  globals: ReadonlyArray<CodeModeExecutorGlobal>,
  sendName: string
) => {
  const names = scopeNames(globals, sendName)

  const parts: ScriptModuleParts = {
    imports: `import { WorkerEntrypoint } from "cloudflare:workers";
import scriptOf from "./${bodyModule}";`,
    setup,
    start: `if (started && !ready) throw new Error("This isolate did not finish its first start.");
      const first = !started;
      started = true;
      if (first) guardShared();
      const scope = scopeOf();
      api = createPrelude(scope)(bridge, toolsJson, globalsJson, storeJson);
      fixScope(scope);
      if (first) {
        freezeShared();
        ready = true;
      }
      api.run(scriptOf(${[sendName, ...names.map(name => `scope.${name}`)].join(', ')}));`
  }

  const body = `Object.freeze(import.meta);
export default Object.freeze((${[sendName, ...names].join(', ')}) => async (tools, console) => {${script}
});
`

  return { parts, modules: { [bodyModule]: body } }
}
