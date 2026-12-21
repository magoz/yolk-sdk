# Sandbox Package

`@yolk-sdk/sandbox` provides the domain-free execution plane contract for agents. The package models
sandbox state, lifecycle, command execution, testing fakes, one agent-facing tool, the Vercel
Sandbox adapter over `@vercel/sandbox` 3.x, and the Cloudflare Containers adapter (a Durable Object
class plus its layer).

## Subpaths

| Subpath                        | Source           | Role                                                                    |
| ------------------------------ | ---------------- | ----------------------------------------------------------------------- |
| `@yolk-sdk/sandbox`            | `src/index.ts`   | Core service, state, lifecycle, source, errors                          |
| `@yolk-sdk/sandbox/agent`      | `src/agent.ts`   | One trusted `sandbox` tool module over `@yolk-sdk/agent/tools`          |
| `@yolk-sdk/sandbox/vercel`     | `src/vercel`     | Effect-native Vercel Sandbox client/layer and test seam                 |
| `@yolk-sdk/sandbox/cloudflare` | `src/cloudflare` | `CloudflareSandbox` Durable Object, its engine, RPC protocol, and layer |
| `@yolk-sdk/sandbox/testing`    | `src/testing`    | Fake sandbox and in-memory state store layers                           |

## Boundaries

- Root/core imports Effect only; no provider SDKs, Node APIs, app code, React, Next, DB, or auth.
- Only `src/vercel/*` may import `@vercel/sandbox`. Keep it an optional peer and a dev dependency so
  Cloudflare and core consumers can install and run without it.
- `@yolk-sdk/sandbox/vercel` is Node/server-only because `@vercel/sandbox` imports Node built-ins;
  browser and Worker code use core contracts through a host execution endpoint.
- `src/vercel/client.ts` is the only live `@vercel/sandbox` SDK boundary; `src/vercel/layer.ts`
  consumes `VercelSandboxClient` for fakeable Effect layers.
- Only `src/cloudflare/*` may import `cloudflare:workers`, and only `durable-object.ts` does; the
  engine (`engine.ts`) takes `ctx.container`/`ctx.storage` as structural ports so Node tests drive
  it with fakes (`test/cloudflare-fakes.ts`). `cloudflare-workers.d.ts` is the package-local ambient
  type (not shipped; the root `tsconfig.json` excludes it because `@yolk-sdk/vercel-workflows`
  declares the same class there, so the object reads `this.ctx` as `unknown` and parses it). No Node
  builtins or Vercel code under `src/cloudflare`.
- `src/agent.ts` may depend on `@yolk-sdk/agent/tools`, `@yolk-sdk/agent/protocol`, and
  `@yolk-sdk/agent/loop`; core must not.
- Hosts own identity, auth, storage adapters, lifecycle cleanup scans, env/secrets, snapshots, git
  policy, approvals, and UI.
- SDK only marks the `sandbox` tool destructive; hosts enforce safety/approval policy.
- Command failure is result data; provider/state/config failures are `ToolError`s with safe messages
  that the agent loop renders as failed tool results.

## Design rules

- Binary file transfer (`SandboxApi.writeFile`/`readFile`, optional members) takes
  workspace-relative paths only (`normalizeWorkspacePath` returns the `NormalizedWorkspacePath`
  brand that `absoluteSandboxPath` requires: no absolute paths, NUL or escapes; whitespace is kept);
  reads stream and stop past `maxBytes` (`file_too_large`), missing files are `file_not_found`. The
  Vercel layer runs them under the same one-at-a-time semaphore as commands; `makeFakeSandboxFiles`
  is the in-memory fake.
- One sandbox per host-provided `sandboxSessionId`.
- `sandboxSessionId` must already include user/session scope; package never models users.
- Vercel sandbox names are stable hashes from `sandboxSessionId`.
- Disposable lifecycle is default: 30m idle TTL, 45m max lifetime.
- Persistent lifecycle is modeled but dogfood should stay disposable until stable.
- Initial source is an ADT: empty, snapshot, git, or tarball. Git basic auth is an all-or-nothing
  nested value. Snapshot replaces separate base-snapshot fields and determines runtime.
- Hosts choose Vercel env, ports, resources, runtime or image, and network policy; package stores no
  secrets. The layer config takes `runtime` or `image`, never both; the client's create input
  carries the choice as the `VercelSandboxEnvironment` ADT (`Runtime | Image`), and a snapshot
  source ignores it.
- Vercel state store is a fast path: if empty, `get(name)` before `create(name)` and save reattached
  state.
- Use `makeVercelSandboxLayerWithClient` for tests/custom SDK seams; use `makeVercelSandboxLayer`
  for live client wiring. Hosts still provide `SandboxStateStore`.
- Stale or max-expired disposable state recreates before command and reports `workspaceReset: true`.
- Persistent idle expiry reattaches the stable named sandbox; only a provider-missing sandbox
  recreates and reports `workspaceReset: true`.
- `cwd` is workspace-relative; absolute paths and `..` escape are rejected. `normalizeWorkspaceCwd`
  returns `NormalizedWorkspaceCwd`; the internal absolute-path helper requires it. The schema
  validates normalized segments, not filesystem confinement. Preserve directory-name whitespace
  exposed when removing dot segments (`./ name` → ` name`, `name /.` → `name `); do not trim the
  normalized result again.
- Stdin uses wrapper files because Vercel SDK commands have no stdin param.
- Timeout is Yolk-owned: run detached, wait with Effect timeout, kill on expiry; do not rely on
  Vercel `timeoutMs` exit `137`.
- Long-running commands use `background: true`: quick probe, return `backgroundId`, and expose
  configured preview URLs.
- Agent-facing surface stays one destructive `sandbox` tool.
- Agent tool `structuredContent` stays plain JSON; do not return Effect Schema class instances. It
  matches the declared `SandboxToolOutput` (including the same bounded `stdout`/`stderr` slices as
  the text); the module has a `description`.
- Live Vercel smoke is manual/opt-in only; default tests use fakes/seams.
- Cloudflare: the object is engine-only (image id, resources, env, internet, root, source and
  lifecycle arrive with every RPC). One container per object; a boot id (Durable Object storage plus
  `/tmp/yolk-sandbox/boot-id` in the container) identifies each start, and the stored
  `CloudflareSandboxState.bootId` differing from the answering boot means `workspaceReset: true`.
  The layer passes `fresh: true` when the stored state expired (or belongs to another provider).
  Lifecycle is enforced by the object's alarm (idle deadline, disposable max lifetime; in-flight
  commands defer idle stops) with the platform inactivity timeout as a backstop. Config `env` goes
  to `start` and to every `exec` (image `ENV` does not reach `exec`). No snapshots, no preview URLs,
  no host/CIDR network policy (only `internet`); hosts subclass `containerStarted` for outbound
  interception. RPC replies are `{ ok }` unions (config vs provider failures), never thrown errors.
