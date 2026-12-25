# Yolk Cloudflare Agent

Cloudflare spike for running the reusable Yolk agent stack inside Durable Objects via Alchemy.
Alchemy state is local under `.alchemy/state` for now.

## Scope

- `Api` Worker exposes `/connect/:sessionId`.
- `YolkAgent` Durable Object owns a session-scoped WebSocket.
- Incoming WebSocket text becomes a `UserMessage`.
- `@yolk-sdk/agent/runtime` runs in input mode.
- DO storage persists the protocol transcript.
- Sessions saved by canary.197 or before are not read (ADR 0028); start a new session.
- Smoke and unbootstrapped sessions use a faux provider for deterministic infra/runtime validation.
- Bootstrapped sessions select Anthropic Claude or OpenAI Codex from app-provided model/token broker
  configuration.
- Anthropic receives the selected host model's required output-token configuration; the Worker does
  not infer limits. ChatGPT Codex rejects `max_output_tokens`, so Codex construction does not accept
  or send an output-token limit.

## Reconstruction contract

This is the current Cloudflare adapter contract, not a platform hibernation guarantee and not a new
recovery policy.

- One instance-scoped snapshot Driver. Occupancy, live owner/epoch, closures, and Inbox are
  memory-only. Driver claims use the session id; runtime append turns use separate turn ids.
- The runtime append log owns persisted inputs, HITL responses, waits, and terminal messages.
  Streamed deltas are not checkpoints. Replayed snapshots hydrate protocol messages with Schema
  because Durable Object storage returns structured-clone plain objects.
- GET reconnect interrupts a live owner with user authority, waits for Driver settlement, then
  finalizes the latest incomplete runtime log. Close targets an already admitted matching socket
  owner only; it does not finalize the log and does not fence pending preparation. Coordinator and
  LiveOwner use private successful-`Exit` settlement receipts so interruption can reach every
  waiter; that is not a global Effect `Deferred` fix and does not add automatic recovery.
- After a fresh isolate over a persisted claim and incomplete log, construction does no autonomous
  drain. Reconnect can finalize the old log while leaving the orphan claim until a later explicit
  turn settles. `resumeSuspended` is not used: a fresh `live.runHeld` cannot reconstruct work, and
  sweeping empty occupancy could clear a claim without recovering the runtime operation.
- Restored sockets that send without GET can still hit the incomplete-log conflict check.
  Hibernation/eviction delivery is unproven here.
- HITL is `AppendHitlResponse` against the runtime log, not harness `pause` / `resumeHitl`.
  `TurnAwaitingInput` is terminal for incomplete-log detection, so reconnect preserves a waiting
  checkpoint. Stale revision or wrong request/tool identity neither mutates the log nor executes
  tools.
- Missing LLM `Done` is the existing nonretryable loop error: `runRuntime` persists `TurnFailed`.
  Driver settlement releases the claim. There is no Cloudflare durable compaction or automatic
  continuation.

Deterministic composition coverage lives in `test/drain-runtime-integration.test.ts`. Direct
WebSocket E2E is a separate platform path and is not that suite.

## Commands

```sh
pnpm cloudflare-agent:dev
pnpm cloudflare-agent:deploy
pnpm cloudflare-agent:destroy
pnpm cloudflare-agent:smoke
pnpm --filter @yolk-sdk/cloudflare-agent run compat
pnpm cloudflare:check
```

## Current dev deployment

```txt
https://yolkagentworker-api-dev-magoz-acgmzjtxyqsevrst.expenses.workers.dev
```

`src/api.ts` pins the Worker `name` to this script name so Alchemy updates the existing dev Worker
instead of creating a new generated workers.dev URL when local state is missing.

Health check:

```sh
curl https://yolkagentworker-api-dev-magoz-acgmzjtxyqsevrst.expenses.workers.dev/health
```

Expected response: `ok`.

Full smoke:

```sh
pnpm cloudflare-agent:smoke
```

The smoke command reads `.alchemy/state/YolkAgentWorker/dev_magoz/Api.json` unless
`CLOUDFLARE_AGENT_URL` is set.

## Alchemy compatibility

This app pins `alchemy@2.0.0-beta.85` and `@alchemy.run/cloudflare@2.0.0-beta.85` against catalog
Effect `4.2.2` (one Effect instance); the Cloudflare providers moved from `alchemy/Cloudflare` to
the `@alchemy.run/cloudflare` package in beta.85, the first release that supports Effect 4.1. Worker
implementations are supplied directly to `Cloudflare.Worker`; the default runtime export is the
Worker resource. Durable Objects use `Cloudflare.DurableObject` and `Cloudflare.WebSocket`. Storage
adapters capture the genuine isolate `RuntimeContext` so app storage contracts remain
environment-free.

The beta.85 dependency cohort (`@alchemy.run/*` beta.85, which declares `effect ^4.1.0`, and
`@distilled.cloud/*` rc.18, which declares `effect ^4.0.5`) runs unpatched; the rc.115 compatibility
patches were removed with the Effect 4.0.0 upgrade. Peer ranges are not suppressed. If a future
Alchemy release regresses against catalog Effect, fix it upstream or with a reviewed `pnpm patch`
rather than restoring removed Effect APIs.

The previous beta.56 / Effect beta.80 and beta.77 / rc.115 pairs are no longer the compatibility
target. Do not restore old `DurableObjectNamespace` or `ApiLive` wiring, add old Vite patches, or
blanket-strip `.asEffect` calls: Alchemy-owned protocols are not Effect API aliases.

`pnpm --filter @yolk-sdk/cloudflare-agent run compat` (also part of `pnpm cloudflare:check`) is a
synchronous Node CLI smoke (`node --experimental-strip-types`, not tsx) so it loads Alchemy `lib/`
the same way the CLI does. It checks the import graph, `alchemy --help`, and that app/root/Alchemy
`require.resolve('effect')` realpaths are one instance. It does not deploy, start `alchemy dev`, or
prove a running Worker or E2E.

Running a local Worker (`alchemy dev`) or E2E against it is a separate step. Local `alchemy dev`
authenticates through Alchemy's default Cloudflare profile: an existing OAuth profile is enough.
`CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` are an alternative, not a requirement when that
profile exists.

## Import style

Use explicit `.ts` extensions for relative TypeScript imports. This matches Alchemy's source and
examples, and lets deploy-time stack evaluation load TypeScript source through Node-compatible ESM
paths.

## Cloudflare env

Alchemy deploy/dev authenticates through either:

- the default Alchemy Cloudflare profile (OAuth), or
- `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`

Use `workers.dev` for the spike. No custom domain required.
