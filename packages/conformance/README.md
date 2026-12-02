# @yolk-sdk/conformance

> **EXPERIMENTAL.** This package is new and its API may change in any canary release, beyond the
> usual canary instability.

A small Effect-only toolkit for recording real HTTP exchanges with outside services, replaying them
in tests (offline, fail closed), and injecting wire faults such as mid-stream drops, truncation, and
rate-limit responses. It also defines conformance cases (small Effect programs that each prove one
claim about how a service really behaves on the wire) and a runner that decides which cases may run
where and reports the results.

Canary APIs are unstable. Keep all `@yolk-sdk/*` packages on the same version.

## Install

```bash
pnpm add -D @yolk-sdk/conformance@canary effect@4.2.0
```

Install the peer `effect` `~4.2.0` (tested on 4.2.0) in host code.

## Subpaths

There is no root export. Import an explicit subpath:

| Subpath                         | Purpose                                                                                                                                          |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@yolk-sdk/conformance/fixture` | `WireFixture` / `PortFixture` schemas and types, decoders, staleness helpers, secret scans, `redactPortPayload`, `syntheticPortCredentialParams` |
| `@yolk-sdk/conformance/replay`  | `ReplayHttpClient.layer`, `makeReplayHttpClient`, `ReplayLedger`, `WireFault`                                                                    |
| `@yolk-sdk/conformance/record`  | `WireRecorder.layer`, `makeRecordingHttpClient`, `makeWireFixture`                                                                               |
| `@yolk-sdk/conformance/case`    | `defineConformanceCase`, `ConformanceCase`, `ConformanceSafety`, `expectConformance`, `expectEqual`, `ConformanceMismatch`                       |
| `@yolk-sdk/conformance/runner`  | `runConformance`, `ConformanceTarget`, `ConformanceReport`, `conformanceSkipReason`, `formatConformanceReport`                                   |

## Fixtures

A `WireFixture` is plain data: an id, a `caseId`, `evidence` (`verified` for a live recording,
`unverified` for a synthetic placeholder), a `recordedAt` date (`YYYY-MM-DD`), a synthetic `account`
label, the `endpoint`, optional `model` / `note`, and a non-empty list of exchanges. Each exchange
has a request (method, absolute URL, allowlisted headers, JSON or text body) and a response recorded
losslessly in exactly one of three shapes:

- `body`: the whole body as a string, when it is valid UTF-8.
- `bodyBase64`: the whole body's exact bytes in base64, for anything else (for example a PDF).
- `chunks`: streamed network chunks with their original boundaries. Each entry is a string when that
  chunk is valid UTF-8 on its own (empty chunks are `""`), or `{ base64 }` holding its exact bytes
  (for example half of a multi-byte character). Plain strings stay the common, readable case.

**Fixtures must contain synthetic or scrubbed data only.** Never commit credentials, cookies,
customer names, or real account identifiers. Run `scanFixtureForSecrets` (or build fixtures with
`makeWireFixture`, which fails on any finding) before committing. The scan flags credential headers
(including `x-*-token` / `x-*-key` style names), bearer tokens, common API-key prefixes, JWTs,
private keys, credential query and form parameters, and non-empty string credential JSON fields
(`access_token`, `client_secret`, `password`, `api_key`, `token`, ...; numeric usage counters such
as `max_tokens` are not flagged). It covers metadata strings, URLs, headers, request bodies,
response bodies (including decodable `bodyBase64` text), each chunk, and the reassembled stream, so
a secret split across chunks is still found; JSON bodies and SSE `data:` payloads get the
credential-field scan. SSE framing with CRLF, LF, or bare CR line endings is recognized. It reports
locations, never the secret itself. The scan errs toward flagging: a field named exactly `token`
(for example an OpenAI `logprobs` entry) is flagged, so avoid recording logprobs. The scan is a
safety net, not a guarantee: review fixtures before publishing them.

`fixtureAgeDays(fixture, now)` and `isFixtureStale(fixture, now, maxAgeDays = 30)` help hosts decide
when a recording should be refreshed.

### Port fixtures

Some outside services are reached through a host-provided port rather than HTTP (for example the
generic `EmailClient` port of `@yolk-sdk/connectors/email`, where the host speaks IMAP and SMTP). A
`PortFixture` records one such call as plain JSON:

```ts
import type { PortFixture } from '@yolk-sdk/conformance/fixture'

const listed: PortFixture = {
  id: 'example.list.synthetic',
  port: 'ExampleClient',
  method: 'listItems',
  request: { folder: 'INBOX', limit: 50 },
  response: { items: [] }
}
```

It carries exactly one of `response` (any JSON value) or `failure`
(`{ kind: 'expected' | 'error', code, message, status? }`: `expected` is the port's value-level
failure, `error` its typed error channel). Without `observed` it is a synthetic placeholder
(`unverified`); `observed: { account, date }` records the live observation and makes it `verified`
as of that date (`conformanceFixtureEvidence`). Record requests through `redactPortPayload`, which
drops `credential(s)` and every credential field name at any depth (AWS-style `accessKeyId`,
`secretAccessKey`, and `sessionToken`, camelCase or snake_case, included), and run
`scanPortFixtureForSecrets` before committing: it applies the same token patterns and
credential-field scan as `scanFixtureForSecrets`, flags any non-null `credential(s)` field, and
flags credential query or form parameters inside every JSON string value, the note, and the failure
message (a signed URL such as an S3 presigned URL). Every `name=` is found on its own, so no later
parameter is skipped. The port scan's only exemption: the raw value, up to a structural boundary
(`&`, `#`, whitespace, `"`, `<`, `>`, or the end; a raw `?` or `'` and encoded delimiters such as
`%3F`, `%26`, `%23`, `%20` stay inside), percent-decoded, exactly equals that parameter's entry in
the frozen `syntheticPortCredentialParams` (the SigV4 `x-amz-signature` and `x-amz-credential`
placeholders). Anything else inside the value, another parameter name, or another scope is flagged;
`scanFixtureForSecrets` exempts nothing. A placeholder written by hand in prose and followed by `.`,
`,`, `)`, or `'` (a URL quoted in single quotes) is flagged too (fail-closed). Parameters with
escaped names (`&amp;` before them, percent-encoded names) are not found: port owners that can meet
them check them themselves. Replaying port fixtures is up to the port's owner (the email bridge
ships `makeEmailReplayBackend`); the runner accepts `PortFixture`s next to `WireFixture`s for its
fixture warnings.

## Replay

```ts
import { Effect } from 'effect'
import { HttpClient } from 'effect/http'
import { ReplayHttpClient, ReplayLedger, WireFault } from '@yolk-sdk/conformance/replay'

const program = Effect.gen(function* () {
  const client = yield* HttpClient.HttpClient
  // ... run the code under test against `client` ...
  const entries = yield* (yield* ReplayLedger).entries
  return entries
}).pipe(
  Effect.provide(
    ReplayHttpClient.layer([myFixture], {
      faults: [WireFault.StatusOnAttempt({ attempt: 1, status: 500 })]
    })
  )
)
```

- Requests match by method and normalized absolute URL (hash removed, query parameters sorted).
- Each recorded exchange is consumed once, in recorded order among exchanges with the same method
  and URL, so create → update → read-back flows and repeated requests replay deterministically.
- A request with no remaining match fails closed with an `HttpClientError` (`TransportError`) whose
  message names the method and URL, never headers or body. It is still written to the ledger as
  `unmatched`. Faults never answer such requests.
- Replay emits exactly the recorded bytes: one `Uint8Array` per recorded chunk (including empty
  ones), each produced only when the consumer pulls it; `bodyBase64` replays as the original bytes.
- `ReplayLedger.entries` records every request: method, URL, headers with credentials redacted, body
  text and parsed JSON, attempt number per method + URL, how it was answered (`matched`, `injected`,
  `unmatched`, or `invalid`), and the tag of any fault that applied. `ReplayLedger.remaining` lists
  recorded exchanges not consumed yet.

Faults (`WireFault.*`) accept an optional `match: { method?, url? }`; `url` matches exactly after
normalization, or as a prefix when it ends with `*`:

| Fault                 | Effect                                                                                                                                                                                       |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `StatusOnAttempt`     | Answer attempt N with a status/headers/body instead of consuming the recording (500-then-success, 429 + retry). Fires only when an unconsumed recorded exchange exists for the method + URL. |
| `FailAfterChunks`     | Emit N chunks, then fail the body stream like a dropped connection under `FetchHttpClient`.                                                                                                  |
| `TruncateAfterChunks` | Emit N chunks, then end the body cleanly (for example without a final event).                                                                                                                |
| `HoldAfterChunks`     | Emit N chunks, run `release`, then continue (observe progressive delivery).                                                                                                                  |

Chunk faults take an optional 1-based `attempt`. A chunk fault that cannot take effect fails the
request with an `HttpClientError` whose cause is `WireReplayInvalid` (ledger outcome `invalid`, no
fault tag, exchange left unconsumed) instead of silently doing nothing: any chunk fault matched
against a whole-body response, `TruncateAfterChunks` / `HoldAfterChunks` with `chunks` at or beyond
the recorded chunk count, or `FailAfterChunks` with `chunks` beyond it. The error reason is a
`TransportError`, which generic transient-retry policies retry; when a test runs through a retrying
client, also assert the ledger has no `invalid` outcome so a misconfigured fault cannot be retried
into a silent success.

## Record

This package **never performs network I/O itself**. For live recording, the host supplies the real
`HttpClient` and the recorder wraps it:

```ts
import { Effect, Layer } from 'effect'
import { FetchHttpClient } from 'effect/http'
import { makeWireFixture, WireRecorder } from '@yolk-sdk/conformance/record'

const recording = WireRecorder.layer().pipe(Layer.provide(FetchHttpClient.layer))

const fixture = Effect.gen(function* () {
  // ... run the real client code once ...
  const exchanges = yield* (yield* WireRecorder).drain
  return yield* makeWireFixture({
    id: 'example.case',
    caseId: 'example.case',
    evidence: 'verified',
    recordedAt: '2026-01-01',
    account: 'synthetic',
    endpoint: 'https://api.example.test/v1/chat',
    exchanges
  })
})
```

The recorder keeps only allowlisted headers (request: `content-type`, `accept`; response:
`content-type`, `retry-after`, `retry-after-ms`, and rate-limit headers). Credential headers such as
`authorization`, `cookie`, `set-cookie`, and token/key-bearing names such as `x-auth-token`,
`private-token`, or `x-*-key` are always dropped. `text/event-stream` responses are teed chunk by
chunk without changing what the caller receives; each network chunk is recorded standalone (text
when valid UTF-8, otherwise `{ base64 }`). Other bodies are recorded as `body` or `bodyBase64`.
`drain` fails with `WireRecordingIncomplete` if a request failed or a body was not read to the end.
A request still pending at `drain` time is reported by that drain and then dropped: if it finishes
later, it never appears in, or overwrites an entry of, a later drain.

Only record against accounts and data you are allowed to publish, and keep live recording out of CI.

## Cases

A conformance case is a small, named, pure Effect program that proves one claim about how an outside
service really behaves on the wire, next to what its docs say. It states only what it needs (its
`R`), so the same case runs unchanged against replayed fixtures, an in-process emulator, a local
emulator process, or a real practice account: only the layers change.

```ts
import { Effect } from 'effect'
import { HttpClient, HttpClientRequest } from 'effect/http'
import { defineConformanceCase, expectEqual } from '@yolk-sdk/conformance/case'

export const missingItemCase = defineConformanceCase({
  id: 'example.items.missing',
  safety: 'read',
  docs: 'The docs say a missing item returns 404.',
  wire: 'A missing item returns 404 with an empty JSON object.',
  fixtures: ['example.items.missing.synthetic'],
  run: Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient
    const response = yield* client.execute(
      HttpClientRequest.get('https://api.example.test/items/0')
    )

    yield* expectEqual(response.status, 404, 'expected 404 for a missing item')
  })
})
```

- `id` is dotted lower-case (`a-z`, `0-9`, inner hyphens; two or more segments).
- `safety` is `read` (only reads), `write-reversible` (writes but leaves the account as it found it:
  it creates its own records and cleans up, or the write is rejected and changes nothing), or
  `write-irreversible` (for example sending an email; never automated against a live account).
- `docs` is what the documentation claims; `wire` is what the wire actually does.
- `observed` (`{ account, date }`, a synthetic account label and `YYYY-MM-DD`) records the last time
  a person watched the claim hold against the real service. Absent means unverified.
- `fixtures` lists the `WireFixture` ids that back replay of the case.
- `defineConformanceCase` validates this metadata and **throws** `ConformanceCaseInvalid` for an
  invalid definition. Cases are module-level constants, so a bad one fails when its module loads
  rather than mid-run.

`expectConformance(condition, message, details?)` and `expectEqual(actual, expected, message)` fail
with a `ConformanceMismatch` (`message`, optional JSON `expected` / `actual`). `expectEqual`
compares JSON values structurally (effect `Equal.equals`: array order matters, object key order does
not). Cases may also fail with their own errors or with the errors of the ports they use.

## Runner

```ts
import { Effect } from 'effect'
import { ReplayHttpClient } from '@yolk-sdk/conformance/replay'
import { formatConformanceReport, runConformance } from '@yolk-sdk/conformance/runner'

const text = await Effect.runPromise(
  runConformance([missingItemCase], {
    target: { kind: 'replay' },
    fixtures: hostFixtures,
    layer: testCase =>
      ReplayHttpClient.layer(hostFixtures.filter(fixture => testCase.fixtures.includes(fixture.id)))
  }).pipe(Effect.map(formatConformanceReport))
)
```

`hostFixtures` is a placeholder for your own fixtures.

Safety policy (`conformanceSkipReason`):

| Target                             | `read` | `write-reversible`                                                    | `write-irreversible`                                                    |
| ---------------------------------- | ------ | --------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| `replay`, `in-process`, `emulated` | runs   | runs                                                                  | runs                                                                    |
| `live` (`account` required)        | runs   | runs only with `allowWrites: 'reversible'`, else `writes-not-allowed` | runs only if its exact id is in `allowIrreversible`, else `manual-only` |

`allowWrites` defaults to `'none'`. `allowIrreversible` lists the exact case ids a person explicitly
started and applies regardless of `allowWrites`. Nothing real happens on the other targets, so every
case runs there.

- `layer(testCase)` is called once per case that runs (never for skipped cases) and must provide
  what that case needs. It is called inside the case's failure boundary and built with a fresh memo
  map in its own scope, so state the layer allocates when it is built (replay consumption, ledgers,
  emulator state) never leaks between cases, even if the factory returns the same `Layer` value.
  Isolation therefore needs layers that allocate mutable state when built: a service captured in a
  shared value (one `Layer.succeed(service, instance)` reused across cases) or provided by the
  caller's environment is not rebuilt and stays shared. Whatever the layers still need (for example
  a host's live `HttpClient`) becomes the requirement of the run.
- Cases with different error and requirement types can share a run; the case type is inferred as
  their union.
- Each case runs under `Effect.exit`: typed failures, layer build failures, a throwing `layer`
  factory, and defects become `failed` results and the run continues. Interruption is not captured:
  interrupting the run, or a case interrupting itself, interrupts the whole run. A typed failure a
  case raises while the run is being interrupted (for example from an uninterruptible cleanup) is
  dropped by Effect: the run ends interrupt-only, with no result for it, so report such problems
  through a side channel.
- `concurrency` defaults to 1 (live accounts are shared); results keep case order.
- `now` defaults to the Effect `Clock`; `maxFixtureAgeDays` defaults to 30.

A `ConformanceReport` has the `target` (kind, plus `account` for live), `startedAt` (ISO), one
result per case (`id`, `safety`, `status` `passed` / `failed` / `skipped`, `skipReason`, `failure`,
`durationMs`, `warnings`), and a `summary` count. `failure` is `{ kind, tag?, message }` with `kind`
`failure` or `defect`. `tag` is the error's `_tag` only when it is identifier-like
(`^[A-Za-z][A-Za-z0-9_]*$`) and not credential-shaped. A `ConformanceMismatch` keeps its
case-authored message with credential patterns redacted; every other failure, layer failure, and
defect message goes through `sanitizeConformanceMessage`, a best-effort sanitizer that redacts the
credential patterns shared with the fixture secret scan (bearer tokens, API-key prefixes, JWTs,
credential query/form parameters and field pairs, and credential header lines such as `Cookie:`,
`X-Api-Key:`, or `Proxy-Authorization:` to the end of the line), replaces JSON-looking spans
(balanced `{...}` / `[...]`) with `[json]`, collapses whitespace, and caps the length at 300
characters. Request bodies, headers, and mismatch `expected` / `actual` details are never copied
into the report; still keep secrets out of error messages.

Warnings are non-fatal and listed per case:

| Warning              | When                                                                                 |
| -------------------- | ------------------------------------------------------------------------------------ |
| `unverified-case`    | The case has no `observed`                                                           |
| `stale-observation`  | `observed.date` is older than `maxFixtureAgeDays` (`ageDays`)                        |
| `unverified-fixture` | A referenced fixture has `evidence: 'unverified'`                                    |
| `stale-fixture`      | A referenced fixture is older than `maxFixtureAgeDays` (`ageDays`)                   |
| `missing-fixture`    | A referenced fixture id is not in `fixtures` (only checked when `fixtures` is given) |

Live targets omit all fixture-level warnings (`unverified-fixture`, `stale-fixture`, and
`missing-fixture`) because fixtures are not used live; elsewhere fixture warnings need `fixtures`.
Case-level warnings always apply. `formatConformanceReport` prints one plain-text line per case
(status, id, safety, skip reason or failure, warnings) and a summary line, without colors.
`conformanceReportFailed` is true when any case failed; skipped cases never fail a report.
