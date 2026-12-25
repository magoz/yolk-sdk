# Agent Tools

Runtime-portable app tool modules consumed by Next, Workflow, voice, and Cloudflare adapters.

## Tool Matrix

| Tool/module                                                               | Text | Voice | Cloudflare                             | Notes                                                                                               |
| ------------------------------------------------------------------------- | ---- | ----- | -------------------------------------- | --------------------------------------------------------------------------------------------------- |
| `question`                                                                | yes  | no    | yes                                    | top-level package HITL question tool; omitted from subagents                                        |
| `compose_draft` (`draft-composer`)                                        | yes  | no    | yes                                    | app-owned typed input (to/subject/body, collect-only, never sends); omitted from subagents/children |
| `web_fetch`                                                               | yes  | yes   | yes                                    | public URL fetch only                                                                               |
| `web_search`                                                              | yes  | yes   | yes                                    | Exa/Parallel MCP endpoints                                                                          |
| `skill`                                                                   | yes  | no    | bootstrap-injected; generated fallback | project skill command/runtime tool                                                                  |
| `manage_skills`                                                           | yes  | no    | no                                     | authenticated user skill creation/list/update                                                       |
| `just_bash`                                                               | yes  | no    | yes                                    | just-bash virtual FS; network on; no host FS                                                        |
| `list_knowledge_documents` / `search_knowledge` / `get_knowledge_context` | yes  | yes   | no                                     | authenticated user knowledge discovery, search, and chunk-window traversal                          |
| `search_storage` / `list_storage_sources` / `get_storage_source`          | yes  | yes   | no                                     | authenticated user storage search and source reads                                                  |
| `telegram_send_message`                                                   | yes  | yes   | no                                     | optional Telegram connector tool; requires user config; available to subagents                      |
| remote MCP                                                                | yes  | no    | via bootstrap                          | namespaced `<server>_<tool>`                                                                        |
| `subagent`                                                                | yes  | no    | no                                     | top-level child-agent delegation; no recursive delegation in v1                                     |
| `codemode` / `classify`                                                   | flag | no    | no                                     | `YOLK_CODEMODE` only; top-level text; `classify` needs AI Gateway credentials; see below            |

## Code mode exposure

- Wired in `../codemode-tool-modules.ts`, not here: the pi executor is Node-only and this directory
  stays Cloudflare-portable.
- Default `callableBy: 'all'` for curated read/compute tools (`web_fetch`, `web_search`,
  `just_bash`, knowledge, storage) and remote MCP tools.
- Only while the flag is on, `skill`, `manage_skills`, `telegram_send_message`, and Workflow
  `subagent_status`/`subagent_wait` become `callableBy: 'model'`: instruction loading, persistent
  writes, and outbound messages stay deliberate model calls; the Workflow lookups are
  orchestrator-intercepted polls.
- `question`, `compose_draft`, `subagent`, and approval tools are fail-closed by the package.
  `classify` is package-default `codemode` + `listed`.
- Every module has a short `description` (the Workflow `subagent` module gets an app-owned one in
  `../workflow-runtime/text-response.ts`; the package builder sets none). Knowledge and storage
  tools declare `output` and return its `Schema.toCodecJson` encoding as `structuredContent`
  (scripts receive it); custom `invalidParamsMessage` callbacks end with
  `withToolArgumentsErrorHint`.

## Rules

- No Node-only imports/deps and no raw `fetch()` in this directory.
- Use Effect `Config`, `HttpClient`, Schema, and runtime-injected adapters.
- Define model-visible tool parameters with Effect Schema annotations and `makeTool`; avoid
  duplicated hand-written JSON schemas.
- Optional tool params use `Schema.optional(...)`: `makeTool` already accepts `null` as omission
  (see `patterns/AI_TOOL_SCHEMAS.md#tool-arguments`). Use `Schema.optional(Schema.NullOr(...))` only
  when `null` means something different from omission.
- Use `EmptyToolParams` from `@yolk-sdk/agent/tools` for no-arg tools.
- Recoverable/model-correctable failures use `modelVisibleToolError` or `ToolResult.isError`;
  execution `ToolError`s become model-visible failed tool results, so keep messages safe and
  non-secret.
- Tool modules receive context `{ surface, route, userId, sessionId?, subagent?, skillset? }`; add
  policy via `isEnabled`.
- `just_bash` accepts script/cwd/stdin/timeout only; pass ad hoc data through stdin or script
  heredocs, not host files.
- `just_bash` timeout is a model-visible failure even when the virtual shell resolves with exit code
  0; resolved aborted results include `timed_out: true`. Arbitrary non-Error host rejections are not
  stringified.
- Storage tools are Next/Workflow/voice only; they use app knowledge search/DB adapters from route
  runtime wiring, not Cloudflare bootstrap.
- Knowledge tools are Next/Workflow/voice only; use `list_knowledge_documents` to discover
  files/documents, then `search_knowledge`, then `get_knowledge_context` to expand/continue nearby
  chunks.
- `manage_skills` is Next/Workflow-only; it uses app DB skill adapters from route runtime wiring,
  not Cloudflare bootstrap; UI refreshes slash commands after completed turns.
- Text subagent execution also receives `sessionId`; subagent turns set `subagent: true` and
  intentionally omit `question`, generalized typed input tools, and `subagent` because the host does
  not support nested HITL resume or recursive delegation. `withoutInputTools` in
  `workflow-runtime/text-response.ts` strips input registrations even if one forgets its own
  `isEnabled` gate; child workflows additionally filter `def.input`.
- Generalized input validators come from `ResolvedToolSet.inputs` and must be threaded explicitly:
  `AgentRouteConfig.inputs` → `runRuntime`, `AgentTextRuntimeConfig.inputs` → Workflow model/tool
  steps (`prepareToolBatch`/`runToolBatch`) and Cloudflare `runRuntime`. Voice toolsets never
  include input registrations; the package voice layer denies them before approval matching.
- Resolve caller-provided modules through `resolveAgentToolSet`; do not hide tools in globals.
- Keep tool result content model-visible and protocol-shaped.

## Security

- `web_fetch` blocks localhost/private/reserved IPs and revalidates redirects before fetching.
- `web_search` chooses provider by checksum unless `YOLK_WEBSEARCH_PROVIDER` overrides.
- `just_bash` uses a fresh in-memory virtual filesystem per call; network is enabled with literal
  private/loopback hosts denied; DNS rebinding checks are disabled for portable browser/Worker
  runtime; no host filesystem, JS, or Python.
- Unavailable remote MCP servers log warning and omit tools; malformed config fails earlier at the
  MCP file-source boundary.
- Local stdio MCP is package-level only; never import `@yolk-sdk/mcp/client/node` here.

## Tests

- Mock HTTP with `HttpClient` layers.
- Cover portability, SSRF/redirect rejection, config fallback, toolset resolution, and Cloudflare
  parity.
- Cloudflare shares `makeTextToolModules` via `cloudflare/agent/src/tool-modules.ts`; keep base text
  tool parity tests in sync.
