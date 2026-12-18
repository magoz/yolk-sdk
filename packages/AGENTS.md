# Packages

Public `@yolk-sdk/*` packages. Domain-free SDK surface; apps own product policy, storage, auth,
prompts, provider selection, and UI. One exception is private: `@yolk-sdk/model-testing`
(`"private": true`), test-only utils that are never published (`packages/model-testing/AGENTS.md`,
ADR 0016).

## Package map

| Package                      | Role                                                                                                                                                                                                                                                                                                                                                                                                                                | Local docs                            |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `@yolk-sdk/agent`            | Agent protocol, loop, runtime, Effect-native client, compaction, classifier models, tools, React, providers, OAuth, skillset, and voice                                                                                                                                                                                                                                                                                             | `packages/agent/AGENTS.md`            |
| `@yolk-sdk/mcp`              | MCP v2 client/server/protocol APIs, Effect/Yolk adapters, legacy compatibility, and experimental conformance cases                                                                                                                                                                                                                                                                                                                  | `packages/mcp/AGENTS.md`              |
| `@yolk-sdk/knowledge`        | Knowledge document/source/file/context, ingestion, hybrid search, and lookup/manage tool helpers                                                                                                                                                                                                                                                                                                                                    | `packages/knowledge/AGENTS.md`        |
| `@yolk-sdk/connectors`       | Effect-native connector primitives, reusable provider actions, and experimental connector conformance cases                                                                                                                                                                                                                                                                                                                         | `packages/connectors/AGENTS.md`       |
| `@yolk-sdk/sandbox`          | Sandbox execution plane, agent tool, Vercel client/layer adapter, Cloudflare Containers adapter (Durable Object + layer), and testing fakes                                                                                                                                                                                                                                                                                         | `packages/sandbox/AGENTS.md`          |
| `@yolk-sdk/codemode`         | Code mode tool (scripts calling the resolved tools), executor interface, catalog and discovery, classifier tool, the Node pi executor, and the Cloudflare Dynamic Worker executor                                                                                                                                                                                                                                                   | `packages/codemode/AGENTS.md`         |
| `@yolk-sdk/extractors`       | Runtime-portable file extraction contract (types, errors, format detection, limits, `FileExtractor` tag), the Node `FileExtractor` (PDF, DOCX, XLSX via the SheetJS optional peer, PPTX, Office archive validation), and a knowledge extractor adapter                                                                                                                                                                              | `packages/extractors/AGENTS.md`       |
| `@yolk-sdk/files`            | File claim check tools (ADR 0009): object-storage `FileStoreApi`, `file_upload` over a host transport, `file_url`, and sandbox transfers                                                                                                                                                                                                                                                                                            | `packages/files/AGENTS.md`            |
| `@yolk-sdk/pool`             | Subscription account pools (ADR 0011): `makePool` over several accounts of one provider (expiring-first, sticky fill-first, failover before the first event), the `PoolStoreApi` port, in-memory store, and store contract                                                                                                                                                                                                          | `packages/pool/AGENTS.md`             |
| `@yolk-sdk/vercel-workflows` | Workflow loop contract, generic durable stream helpers, Effect Workflow client/layer, and a Workflow-compatible runtime on Cloudflare Durable Objects (`./cloudflare*`)                                                                                                                                                                                                                                                             | `packages/vercel-workflows/AGENTS.md` |
| `@yolk-sdk/harness`          | Run lifecycle: coordinator, store, inbox, and pluggable drivers (not the agent loop)                                                                                                                                                                                                                                                                                                                                                | `packages/harness/AGENTS.md`          |
| `@yolk-sdk/conformance`      | Experimental wire and port fixtures, fail-closed replay, wire faults, host-`HttpClient` recording, and conformance case runner                                                                                                                                                                                                                                                                                                      | `packages/conformance/AGENTS.md`      |
| `@yolk-sdk/emulators`        | Experimental emulators (Vercel AI Gateway, OpenAI chat, Anthropic Messages, Codex and Grok Responses, OpenCode Go, subscription usage, stateful Fortnox, Microsoft Graph, Dropbox, Notion, Todoist, Telegram, GitHub, Google, Fastmail (reads), LinkedIn search, Kie, four MCP endpoints), fixture-driven `EmailClient` and R2 (`R2Presigner`, `R2ObjectClient`) backends, `HttpClient` routing to them, and a loopback Node server | `packages/emulators/AGENTS.md`        |
| `@yolk-sdk/model-testing`    | Private, never published: simulation and model-based testing utils (runners, properties, coverage gate, faults, seeded scheduler, concurrency) that package tests import as a dev dependency (ADR 0016)                                                                                                                                                                                                                             | `packages/model-testing/AGENTS.md`    |

## Dependency direction

Canonical package dependency rules live in `patterns/PACKAGE_ARCHITECTURE.md#dependency-direction`.
Package-local boundaries and exceptions live in each package `AGENTS.md`.

## Rules

- Canonical package architecture/dependency rules: `patterns/PACKAGE_ARCHITECTURE.md`.
- Package distribution/release: `patterns/PACKAGE_DISTRIBUTION.md`.
- `effect` and any imported `@effect/*` are peer dependencies (`~<major>.<minor>.<patch>` on the
  catalog version's minor: Effect patches only, since minors change the unstable modules Yolk calls)
  plus `catalog:` dev dependencies, never dependencies
  (`patterns/PACKAGE_DISTRIBUTION.md#dependency-policy`, checked by `pnpm packages:exports`).
- Keep package APIs generic over host context; never model app users, teams, orgs, projects,
  billing, token storage, or product permissions.
- Package-specific boundaries/design rules live in each package `AGENTS.md`.
- When public packages/subpaths change, update package `exports`, `publishConfig.exports`,
  `scripts/check-package-exports.ts`, and `scripts/smoke-package-imports.ts` together. Document
  feature subpaths in the architecture catalog, README and API reference. Each new public package
  also needs a representative import in `scripts/measure-package-imports.ts`.
- `scripts/smoke-package-imports.ts` hard-codes conformance case/fixture/safety counts and id lists
  and emulator manifest route counts; a change that adds, removes, or reclassifies cases or routes
  updates them in the same PR and runs `pnpm packages:smoke` (neither `pnpm test:run` nor
  `pnpm packages:check` runs it).

## Commands

- Check packages: `pnpm packages:check`
- Build packages: `pnpm packages:build`
- Compare with main: `pnpm packages:api`; built sizes and sampled imports: `pnpm packages:report`.
  Hosted verification runs both separately from `pnpm verify`.
- Release validation: see `patterns/PACKAGE_DISTRIBUTION.md`; full gates include build, publint,
  smoke, packages check, Cloudflare check, `tsc`, lint, tests, and Workflow directive tests.
- Package tests run through root `pnpm test:run` unless a local doc says otherwise.
- Workflow directive tests require `pnpm --filter @yolk-sdk/vercel-workflows test:workflow`
  explicitly.
