# Package README Template

Use this structure for public `packages/*/README.md` files.

## Standard outline

````md
# @yolk-sdk/<name>

One sentence: what this package provides.

## Install

```bash
pnpm add @yolk-sdk/<name>@canary [related @yolk-sdk deps] effect@4.2.2  # peer `effect` (tested on 4.2.2)
```
````

Canary APIs are unstable. Keep all `@yolk-sdk/*` packages on the same version. Install the peer
`effect` (`~4.2.0`, tested on 4.2.2) in host code; update install snippets and the tested version
when the workspace Effect catalog changes, and the peer range when its minor does.

## Subpaths

| Subpath                | Purpose |
| ---------------------- | ------- |
| `@yolk-sdk/<name>/foo` | ...     |

## Imports

```ts
import { thing } from '@yolk-sdk/<name>'
```

## Example

```ts
// Minimal, real API only.
```

## Host responsibilities

- Auth/policy/storage/provider wiring that stays outside package.

## Boundaries

- No app/product/framework concepts owned here.

```

## Package-specific notes

### Agent

Document explicit subpaths:

- `protocol`
- `loop`
- `loop/testing`
- `runtime`
- `client`
- `compaction`
- `tools`
- `react`
- `oauth`
- `providers/openai`
- `providers/openai/codex`
- `providers/openai/codex-usage`
- `providers/openai/codex-provider`
- `providers/openai/provider`
- `providers/openai/realtime`
- `providers/openai/speech`
- `providers/vercel/ai-gateway-provider`
- `providers/anthropic`
- `providers/anthropic/claude`
- `providers/anthropic/usage`
- `providers/anthropic/claude-provider`
- `providers/xai`
- `providers/xai/grok`
- `providers/xai/grok-provider`
- `providers/xai/usage`
- `providers/subscription-usage`
- `skillset`
- `voice`
- `voice/browser`
- `voice/react`

Mention host-owned providers, persistence, tools, context compaction, token storage, UI/styling, and policy.

`react` docs should cover hook state/actions, render model, custom transport, optional React peer, and no UI/styling/auth.

`oauth` and `providers/*` docs should cover broker/credential-source flow and host-owned token storage. Never imply package stores secrets. Subscription-usage docs distinguish allowance snapshots from `AgentUsage` and document default private endpoints with a trusted-only `url` override plus credential-bearing redirect constraints.

`skillset` docs should cover skill markdown, command markdown, render/parse APIs, manifests, and merge priority.

`voice` docs should cover normalized voice tool request, JSON output envelope, and provider adapter responsibilities. `voice/browser` covers the browser WebRTC transport; `voice/react` covers the headless browser voice hook; `providers/openai/realtime` and `providers/openai/speech` cover OpenAI realtime codecs and TTS/STT adapters.

### MCP

Document remote client, local stdio client, `client/node` Node-only boundary, server primitives, and HTTPS policy.

### Knowledge

Document documents, files, chunks, scopes, availability/status semantics, pinned context, search contracts, ingestion, lookup/manage tools, and host-owned adapters/stores/permissions.

### Sandbox

Document execution-plane service, source/lifecycle ADTs, `sandbox` agent tool, testing fakes, Vercel adapter, and host-owned state store/secrets/cleanup/policy.

### Vercel Workflows

Import Vercel Workflow APIs from `@yolk-sdk/vercel-workflows`. Document the supported `workflow`
version, the `./effect` host boundary, and the `./testing` behavioral emulator. Testing guidance
must cover `TestWorkflowWorld`, `testWorkflowModule`, and the Node Vitest environment required by
Workflow 5 imports.

### Harness

Document run lifecycle, not the agent loop. Cover coordinator, store, inbox, driver, memory driver,
snapshot Durable Object driver, and outcome subpaths. Show a custom `drain` (default is no-op),
required `drainToken`, host `load`/`save` for claim snapshots, in-memory Inbox even on the Durable
Object adapter, at-least-once recovery, and that outcomes do not add an outer retry loop.

## Style

- Concise, public-facing.
- Prefer tables for subpaths and responsibilities.
- Examples must compile conceptually and use existing exported names.
- Say “host owns …” instead of describing app internals.
- Mention canary instability once near install.
```
