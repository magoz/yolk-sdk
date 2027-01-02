---
'@yolk-sdk/codemode': patch
---

A script the host runs again and again can keep its Dynamic Worker: `runCodeModeScript` and `CodeModeExecuteOptions` take a `reuseKey`, and `makeDynamicWorkerCodeModeExecutor` then loads the script with the loader's `get()` under that key and a digest of its code, tools and limits, so Cloudflare bills it once a day instead of once per run. Runs in one isolate, also at the same time, stay apart: each has its own tools, store, output, globals and `globalThis`, and the built-ins are frozen. An isolate that failed is not used again. Without a key every run still gets a Worker of its own. `WorkerLoader` now requires `get`, which the binding has; a hand-written loader (a test's fake) must add it. The Node executor ignores the key.
