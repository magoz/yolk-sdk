---
'@yolk-sdk/codemode': patch
---

A script the host runs again and again can keep its Dynamic Worker: `runCodeModeScript` and `CodeModeExecuteOptions` take a `reuseKey`, and `makeDynamicWorkerCodeModeExecutor` then loads the script with the loader's `get()` under that key and a digest of its code, tools and CPU limit, so Cloudflare bills it once a day instead of once per run. Runs in one isolate, also at the same time, stay apart: each has its own tools, store, output, globals and `globalThis`, and the built-ins are frozen. An isolate that failed is left for a new one, and a script that imports a module still gets a Worker of its own for each run. Without a key every run still gets a Worker of its own. `WorkerLoader` has an optional `get`, which the binding has; without it a key changes nothing. The Node executor ignores the key.
