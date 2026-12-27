# Connectors

`@yolk-sdk/connectors` defines Effect-native primitives for reusable external-system connectors.

## Boundaries

- No DB, encryption, token storage, refresh persistence, app auth, routes, UI, or product
  permissions.
- No user/team/org/workspace/project concepts; hosts own identity and lifecycle.
- No Promise facade; public APIs are Effect-native only.
- Do not repackage Effect HTTP/runtime adapters; expose ports and let hosts wire Effect layers.
  - Named exception: `@yolk-sdk/connectors/conformance` (`src/conformance/index.ts`) bridges an
    Effect `HttpClient` to
    `ConnectorHttpClient`/`ConnectorBinaryHttpClient`/`ConnectorBinaryWriteHttpClient` (including
    `uploadSession`) and provides `staticCredentialResolverLayer` plus `ConformanceCleanupReporter`
    (a `Context.Reference`, default `Effect.logWarning`, receiving cleanup problems a write case
    raises while being interrupted), for conformance and tests only (replay, emulators, live-by-hand
    practice runs). It enforces NO redirect, DNS/IP, timeout, or TLS policy and no streamed byte
    limits except the binary bridge's `stream` (it sends through `HttpClient.withScope`, so closing
    the scope aborts the connection, counts an HTTP 200 body against `maxBytes` while streaming and
    declares no `contentLength` for an encoded body; both methods read error bodies only up to
    `maxErrorBodyBytes`; `request` checks the 200 limit only after buffering), maps transport
    failures to code-only errors without URL/headers/body, and must never be documented or used as a
    production adapter or credential store. The write bridge refuses (sends nothing for) bad
    methods/status lists/limits and over-`maxUploadBytes` bodies, and `uploadSession` also refuses
    `authorization`/`cookie`/`proxy-authorization` headers and DELETE bodies; session URLs are
    secret capabilities that never appear in errors. `TracerPropagationEnabled=false` still records
    `url.full`/`url.query` on client spans, so session requests and requests without `authorization`
    also set `HttpClient.TracerDisabledWhen` (ORed with the host's predicate, never replacing it).
  - Named exception: `@yolk-sdk/connectors/telegram-account/mtcute` (ADR 0029) holds a protocol
    client and its connection. The host still keeps and seals the session. `@mtcute/web` is imported
    there only (`scripts/check-package-boundaries.ts`), at one exact version; check an upgrade on a
    real account. It has no conformance cases and no emulator. The tests in `test/telegram-account/`
    pin the values hosts store or wait on: a changed pin needs a migration. Its connection
    (`connection.ts`) is internal: a test's fake goes to `engineOver`.
- Raw secrets may flow through host-provided Effect services at invocation time, but integrations
  store only opaque credential refs.
- Provider modules may define vendor mechanics and schemas, not host policy.
- Only `src/agent.ts` may import `@yolk-sdk/agent`; `@yolk-sdk/conformance` (wire and port fixtures)
  may be imported only under a `src/**/conformance/` directory; nothing imports
  `@yolk-sdk/emulators`. `scripts/check-package-boundaries.ts` enforces all three.
- Actions whose output carries file bytes declare `fileOutput` (ADR 0009): a byte-free `schema` and
  `split` (that value plus `ConnectorActionFile`s via `connectorActionFile`). The agent bridge
  declares `{ value: schema, files: Array<ToolFile> }` and returns the bytes as `FileBytes` file
  fields, captured into `FileRef`/`FileUnavailable` (ADR 0013); `connector.invoke` keeps the full
  output. Today: `gmail.get_attachment`, `outlook.get_attachment`, `email.get_attachment`,
  `fortnox.get_sie_file`, `fastmail.get_attachment`.

## Public model

| Export area                   | Purpose                                                                                                                                                                                                |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `connector`                   | connector definition and action dispatch                                                                                                                                                               |
| `agent`                       | optional adapter from connector actions to `@yolk-sdk/agent/tools` modules                                                                                                                             |
| `integration`                 | configured invokable connector instance data                                                                                                                                                           |
| `action`                      | typed action definitions over Effect Schema                                                                                                                                                            |
| `config`                      | required/optional string config helpers for integration config                                                                                                                                         |
| `credential`                  | slots, bindings, host resolver service, runtime credential values                                                                                                                                      |
| `http`                        | host-provided HTTP request/response port; not a connector                                                                                                                                              |
| `result`                      | value-level success/failure results for expected upstream failures                                                                                                                                     |
| `error`                       | typed package/runtime failures                                                                                                                                                                         |
| `afloat`                      | Afloat remote MCP auth data action, API-key slot, endpoint, and protocol version                                                                                                                       |
| `afloat/conformance`          | Experimental Afloat target (from the real `afloat.mcp_auth`), seeds, and derived fixtures for the `@yolk-sdk/mcp` cases                                                                                |
| `conformance`                 | Experimental conformance/testing-only bridges from an Effect `HttpClient` to the HTTP ports, plus a static credential resolver                                                                         |
| `dropbox`                     | Dropbox metadata/file-management actions, OAuth slot constants, and host-only download plus create/update                                                                                              |
| `dropbox/conformance`         | Experimental Dropbox conformance cases, `DropboxConformanceConfig` seeds, and synthetic replay fixtures                                                                                                |
| `email`                       | Portable IMAP reads/drafts/message state/labels, POP3 reads, and SMTP submission through a host email client                                                                                           |
| `email/conformance`           | Experimental email port conformance cases, `EmailConformanceConfig` seeds, synthetic `PortFixture`s, and a plain-JSON bridge                                                                           |
| `fastmail`                    | JMAP mail, contacts, Masked Email and vacation replies; normalized reads, drafts, attachment files and batches; structured events, CalDAV, CardDAV and WebDAV                                          |
| `fastmail/conformance`        | Experimental read-only Fastmail JMAP cases and synthetic fixtures                                                                                                                                      |
| `figma`                       | Figma remote MCP auth data action and OAuth constants                                                                                                                                                  |
| `figma/conformance`           | Experimental Figma target (from the real `figma.mcp_auth`), seeds, and synthetic fixtures for the `@yolk-sdk/mcp` cases                                                                                |
| `fortnox`                     | Company/customer/invoice/supplier, article, price, cost-center, payment, offer, print, inbox, settings, profile, bookkeeping actions, resource-scoped OAuth slots, host-only preview/archive/inbox I/O |
| `fortnox/conformance`         | Experimental Fortnox conformance cases, `FortnoxConformanceConfig` seeds, and synthetic replay fixtures                                                                                                |
| `github`                      | Repo-scoped issue/PR/repository actions, bearer token slots, host-only App installation tokens and attachment upload                                                                                   |
| `github/conformance`          | Experimental GitHub conformance cases, `GithubConformanceConfig` seeds, and synthetic replay fixtures                                                                                                  |
| `google`                      | Gmail, Calendar, and Drive actions plus shared Google OAuth slot constants                                                                                                                             |
| `google/conformance`          | Experimental Gmail, Calendar, and Drive conformance cases, `GoogleConformanceConfig` seeds, and synthetic replay fixtures                                                                              |
| `kie`                         | Kie GPT Image 2 / Wan 2.7 generation task submit plus task status actions                                                                                                                              |
| `kie/conformance`             | Experimental Kie conformance cases, `KieConformanceConfig` seeds, and synthetic replay fixtures                                                                                                        |
| `linkedin-search`             | Exa people search plus Enrich Layer profile/email actions                                                                                                                                              |
| `linkedin-search/conformance` | Experimental LinkedIn search conformance cases, `LinkedInSearchConformanceConfig` seeds, and synthetic replay fixtures                                                                                 |
| `microsoft`                   | Microsoft Outlook, OneDrive, SharePoint site and Teams actions through Microsoft Graph plus OAuth slots                                                                                                |
| `microsoft/conformance`       | Experimental Microsoft Graph conformance cases, `MicrosoftConformanceConfig` seeds, and synthetic replay fixtures                                                                                      |
| `notion`                      | Notion search/page/block/database/data-source/comment/user actions plus API token slot constants                                                                                                       |
| `notion/conformance`          | Experimental Notion conformance cases, `NotionConformanceConfig` seeds, and synthetic replay fixtures                                                                                                  |
| `r2-storage`                  | Cloudflare R2 upload URL action plus separate host conditional object port                                                                                                                             |
| `r2-storage/conformance`      | Experimental R2 port conformance cases, `R2ConformanceConfig` seeds, synthetic `PortFixture`s, and a plain-JSON bridge                                                                                 |
| `telegram`                    | Telegram bot send/validate actions and hosted file byte helper                                                                                                                                         |
| `telegram/conformance`        | Experimental Telegram conformance cases, `TelegramConformanceConfig` seeds, and synthetic replay fixtures                                                                                              |
| `telegram-account`            | A person's own Telegram account (ADR 0029): Schemas of what its engine is asked and answers; `effect` only                                                                                             |
| `telegram-account/mtcute`     | Its engine and client over the optional peer `@mtcute/web`; the host brings sealed storage, an alarm and the WASM module                                                                               |
| `todoist`                     | Todoist project/task/label/comment actions plus API token slot constants                                                                                                                               |
| `todoist/conformance`         | Experimental Todoist conformance cases, `TodoistConformanceConfig` seeds, and synthetic replay fixtures                                                                                                |

## Design rules

- Fastmail JMAP actions each fix their method and validate the session, account, response and call
  ID. Keep `fastmailJmapRequest`, `fastmailDavRequest` and raw transfers host-only. The attachment
  action checks message membership and length before delivering files. A submission can succeed
  while its implicit email update fails, and Fastmail can drop its record within moments (RFC 8621
  §7): never automatically resend, or read a missing record as unsent. `send_verified_message`
  (`sending.ts`) must report every failure before submission as unsent and every later one as
  uncertain, unless the response proves a rejection (`adviseSend` in `jmap.ts`). A mismatch names
  fields, never saved values. Compare parsed properties and the full header list: a parsed property
  hides repeated fields. A scheduled send holds the draft with HOLDUNTIL. Fastmail advertises
  `maxDelayedSend` but no FUTURERELEASE extension, moves the email to Sent itself, and drops the
  record on both sending and cancelling, but leaves a cancelled email in Scheduled (live test,
  2026-12-24). The Date header is fixed when the draft is saved, so the draft carries
  `scheduledSendAt` and sending refuses a different one. `receivedAt` stays the save time, which is
  how an ordinary draft is told from a future-dated one (live test, 2026-12-25). Give a new read or
  setup failure a `FastmailErrorCode`. `FastmailDavClient` carries DAV verbs outside the standard
  HTTP port. Preserve separate slots, fixed origins, no redirects and strong ETag checks. DAV XML
  parsing is namespace-aware and refuses DTDs. Keep fixtures synthetic.
- Fastmail discovery can return regional endpoints. Check the exact HTTPS host and path before
  sending a bearer token. When adding a site, cover JMAP requests, uploads and downloads together in
  `test/fastmail.test.ts`. Hosts with their own download allowlist must also admit the site's
  download origin. Only `VacationResponse/get` and `MaskedEmail/get` accept empty result states.
  Keep `ifInState` and change tokens nonempty.
- Fastmail batch writes: HTTP 4xx except 408 and valid JMAP method errors except `serverPartialFail`
  confirm rejection (RFC 8620 §3.6.2). Ambiguous writes stay `unknown`. Map both method and item
  rate limits to `rate_limited`.
- JMAP message content is immutable. Save a draft replacement before deleting the original, guard
  both writes by state and surface partial success with both IDs. Structured calendar updates read
  and patch under the same ETag. Preserve unedited properties; refuse complex series. Run the four
  read-only JMAP cases with `pnpm conformance:fastmail` (dry run). Live: only with explicit owner
  approval, `FASTMAIL_API_TOKEN` for a practice account,
  `--live --owner-approved --account practice --message-id <id> --thread-id <id>`. Never commit
  recordings. Replace mailbox data wholesale with synthetic data, updating the fixture copy in
  `packages/emulators/src/fastmail.ts` together.

- Connector = reusable implementation; Integration = host-owned config that makes a connector
  invokable.
- Actions declare typed input/output schemas and optional `read`/`write`/`destructive` access
  metadata; action execution stays Effect-native. Agent adapter host overrides win, otherwise
  declared access is used.
- `makeConnectorToolRegistration` passes the action `outputSchema` to `makeTool({ output })`, so
  connector tool defs carry `ToolDef.outputSchema` (never sent to providers; the type code mode
  scripts receive, ADR 0013). Every built-in action output schema must lower to JSON Schema
  (`test/agent-output-schema.test.ts`); keep new output schemas representable.
- Agent results are JSON: success values are encoded through `typedToolResult`
  (`Schema.toCodecJson(action.outputSchema)`) into `content` and `structuredContent` (a value that
  does not encode is an `execution` `ToolError` with a value-free message). The bridge still uses
  `makeTool`'s deprecated `ToolResult` form so provider failures keep their own `structuredContent`;
  code mode reads its `code` as the script error's `code`. Fields not declared in `outputSchema` are
  not returned (Effect `toCodecJson` encoding drops undeclared keys and requires JSON values for
  `Schema.Unknown`), so declare every field the model should see; failure `structuredContent` is the
  JSON-encoded `ProviderFailure`, dropping a non-JSON `underlying`. `makeConnectorToolModule` passes
  `connector.description` (or the `description` option) as the module description; every built-in
  connector declares one.
- Tool exposure is host policy: `makeConnectorToolRegistration`/`makeConnectorToolModule` accept
  `exposure` (a `ToolExposure` value or `(actionId, action) => ToolExposure`,
  `ConnectorToolExposureResolver`; `action` is the declared `id`/`description`/`access` or
  `undefined`), spread into `makeTool`'s `callableBy`/`discovery`/`loading`. Without it none is set.
  Never default actions to `codemode`; `resolveTools` keeps the fail-closed rules
  (`codemode_unsupported_tool`, `invalid_tool_exposure`). Tests: `test/agent-exposure.test.ts`.
- Action input numbers follow `patterns/AI_TOOL_SCHEMAS.md` Tool arguments (`Schema.Int` or
  `Schema.Finite`). Counts and page sizes are at least 1, with an upper bound only where the
  provider rejects larger values rather than clamping (Notion 100, Todoist 200; Gmail and Calendar
  clamp). Fastmail normalized pages cap at 50 to bound combined message output, including up to
  16,000 characters per full body. `test/agent-input-number-schema.test.ts` covers every exported
  connector.
- `defineAction` returns `TypedConnectorAction`: `execute`/connector `invoke` remain dynamic wire
  boundaries; `executeTyped` accepts decoded input and validates with `Schema.toType` without
  replaying encoding transforms. Implementations still validate external provider/host output; the
  generic executor does not automatically decode `outputSchema`.
- Reuse Fortnox's canonical identity schemas for file discovery and preview. Discovery `givenNumber`
  is `FortnoxGivenNumber`, not supplier `InvoiceNumber`; preview uses `FortnoxDocumentNumber` with
  complete-segment URL encoding, not the archive-specific `OpaqueId` restriction.
- `http.ts` is infrastructure: connectors emit typed requests; hosts provide `ConnectorHttpClient`
  and preserve headers/body content type. This complete-string port cannot enforce pre-buffer
  download limits: hosts cap actual streamed bytes, allow bounded base64/JSON expansion only for
  successful trusted attachment requests, and keep ordinary/error bounds separate. Decoded limits
  and canonical base64 checks remain host policy; provider sizes are not byte-length proof.
- `binary-http.ts` is a separate optional host port. `fortnox.get_sie_file` and
  `fastmail.get_attachment` read it through `Effect.serviceOption`. Its optional `stream` method
  (#439) answers the `ConnectorBinaryHttpStreamResponse` tagged enum (`Stream` for HTTP 200, bounded
  `Bytes` otherwise) in a `Scope`; build answers with its constructors, never literal `_tag` objects
  (lint). Hosts enforce streamed actual-byte/error-body budgets, timeouts/cancellation,
  connection-time public DNS/IP policy, TLS, and no automatic redirects/cookie jars/ambient auth.
  SDK syntax screens and post-buffer checks do not prove network enforcement. See README host
  integration contract.
- Hosts provide credential resolution, storage, OAuth callbacks, refresh, auditing, and
  authorization.
- Use `ActionResult.failure` for expected provider/API failures; use Effect errors for missing
  config, credential, validation, or transport/runtime failures.
- Best-effort provider error-body detail parsing uses
  `Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown)).pipe(Effect.result)`; never
  `try/catch`, raw `JSON.parse`, or sync Schema option decoders.
- If a provider failure builder performs Effect decoding, action executors must `yield*` it so
  non-2xx responses remain `ActionResult.failure` values.
- Fortnox actions share the `fortnox.oauth` binding; resource scopes (`companyinformation`,
  `customer`, `invoice`, `supplier`, `supplierinvoice`, plus opt-in `article`, `price`,
  `costcenter`, `payment`, `offer`, `print`, `inbox`, `settings`, `profile`, `bookkeeping`, kept off
  `FortnoxCombinedOAuthCredentialSlot`) grant read AND write at Fortnox, not read-only consent.
  Create/update actions are `write`; deletes and irreversible lifecycle operations (DELETE, payment
  `bookkeep`, `fortnox.create_voucher` (Fortnox books it at once; the API documents no voucher
  delete or update), offer `createorder`/`createinvoice`/`cancel`/`email`/`externalprint`) are
  `destructive` (asserted by `test/fortnox.test.ts` and the package smoke). Customer-invoice
  send/book/cancel/credit and document `/print` (marks Sent and returns bytes) stay absent. Each
  resource lives in its own module (`articles.ts`, `prices.ts`, `cost-centers.ts`, `payments.ts`,
  `offers.ts`, `print-templates.ts`, `inbox.ts`, `settings.ts`, `settings-registers.ts`,
  `profile.ts`, `bookkeeping.ts`, `voucher-files.ts`, `sie.ts`) exporting a `fortnox*Actions` array
  that `index.ts` spreads. Internal `fields.ts` defines field schemas and re-exports `closedInput`
  from `src/closed-input.ts` (shared with Fastmail). Keep the byte-transfer core in internal
  `transfer.ts`. Neither module is public. New write and destructive action inputs use
  `closedInput`. `fortnox.email_offer` is a side-effecting GET (Fortnox offers no other method); its
  description and docs tell hosts not to retry it. Company Logo and the sales API have no documented
  endpoints and are not modeled. None of the module endpoints is observed live; the Fortnox emulator
  serves their reads (unverified synthetic shapes the read conformance cases cite) and none of their
  writes or side-effecting GETs (`/offers/{n}/email`), which fail closed until a conformance case
  and its live run exist. Hosts own licensing, OAuth lifecycle, and throttling. Keep `GivenNumber`
  distinct from supplier `InvoiceNumber`, preserve public monetary types (the wire may accept more
  forms), decode JSON arrays separately from runtime Chunks, and accept both lowercase and
  PascalCase `ErrorInformation` fields (official guide/OpenAPI differ). Optional Fortnox response
  fields accept JSON null and preserve it. Customer write inputs omit read-only `Country` and
  list-only `Phone`; the customer create/update actions close them over a Struct of the Class fields
  (unknown keys fail validation on `execute` and `executeTyped`, not stripped; `Schema.toType` skips
  key checks on existing Class instances). Invoice write inputs intentionally still strip unknown
  keys on `execute` (`executeTyped` trusts existing invoice Class instances). Responses keep
  `Country`/`Phone`. Customer and invoice write fields still reject null. Invoice write rows use
  `FortnoxInvoiceRowInput` (the OpenAPI row payload: no read-only `PriceExcludingVAT`, `Total`, or
  `TotalExcludingVAT`, which Fortnox rejects with 2000321), a `closedInput` schema, not a Class (a
  Class constructor strips unknown keys, and a dropped row key would send a row without its price),
  rejecting null; build rows as plain objects. Read rows keep `FortnoxInvoiceRow`. Invoice `Remarks`
  is the printed invoice text; `Comments` is internal. Lists require pagination metadata rather than
  silently assuming a final page.
- Fortnox bookkeeping (`bookkeeping.ts`, `voucher-files.ts`, `sie.ts`; sources cited in each
  header): `financialYearId` is a financial year `Id`, sent as the `financialyear` query (omitted:
  Fortnox's current year), and a voucher is unique only by series, number, and year.
  `fortnox.create_voucher` is `destructive` (it books at once; the API documents no voucher delete
  or update) and its closed input (`closedInput(...).check`, so `executeTyped` rechecks too)
  requires ≥ 2 rows with exactly one positive `Debit`/`Credit` that is exactly a two-decimal amount
  (`Math.round(v * 100) / 100 === v`) and debit equal to credit, summed as BigInt öre; rows send
  both sides (`0` for the unused one) and row text is `TransactionInformation` (row `Description` is
  the read-only account name). An answer in another series or year is the failure
  `fortnox_voucher_mismatch` (booked: never create again). Responses decode through wire structs
  that accept the archived examples' forms (`Project: 0`, `accountCharts`, string `VoucherNumber`).
  `fortnox.get_sie_file` reads `ConnectorBinaryHttpClient` (through `Effect.serviceOption`, so
  `FortnoxConnector` needs no new layer; absent → `validation_failed`): SIE files are IBM437 bytes
  the string port cannot carry. It returns the untouched bytes (must start with `#FLAGGA`, at most
  `fortnoxSieFileMaxBytes`) through `fileOutput`, never decoded text. Voucher file connections use
  `connectfile`. The parameters guide applies one resource-specific filter at a time and matches
  substrings, so the list sends `vouchernumber` plus the global `financialyear`, reads every page
  (at most 10 × 500, `MetaInformation` required), and keeps only the requested voucher's rows; a
  matching row without `VoucherYear` fails closed. Series codes compare case-insensitively (Fortnox
  searches use ILIKE). The create sends `VoucherYear` in the body (OpenAPI) and as the
  `financialyear` query (the archived page selects the year in the URL, `financialyeardate`) and
  fails with `fortnox_voucher_mismatch` unless the answer names the same file, series, number, and
  year. `uploadFortnoxArchiveFile` shares the multipart core (`uploadFortnoxMultipart` in
  `transfer.ts`) with the inbox upload; its own boundary prefix is `yolk-fortnox-archive-`. None of
  these endpoints is observed live.
- Fortnox conformance (`src/fortnox/conformance/`; case table in
  `apps/docs/content/docs/connectors/fortnox.mdx#conformance-cases`): cases run the real
  actions/helpers over the ports plus `FortnoxConformanceConfig` seeds, never hard-coded account
  data. Mutation cases restore through `withRestore` and verify every written field exactly (no
  null-hiding); never swallow a failed restore; one raised while the case is being interrupted also
  goes to `ConformanceCleanupReporter` (via `failReporting`). The rejection case must prove absence
  (404 or a not-found `ErrorInformation` code; never 401/403) before writing, and names anything it
  unexpectedly creates. The email case stays write-irreversible, aborts unless the recipient equals
  the `emailRecipient` seed, and sends through `getFortnoxResponse` with
  `redirect: 'manual'`/`credentials: 'omit'`, failing on any 3xx; connector actions never set those
  flags. Fixtures stay synthetic; `--record` only stages to a new run directory under gitignored
  `.conformance-recordings/` (temp directory plus one rename), and promoting recordings (scrub
  first) updates `test/fortnox-conformance.test.ts` and
  `scripts/test/run-fortnox-conformance.test.ts` in the same change; a promoted payment-filter
  recording also needs `atTestNow` moved past the recorded `DueDate`. The same change updates the
  Fortnox emulator: its seed and the route's `fortnoxEmulatorRoutes` evidence and `observedAt`; it
  removes the route's entry from `scripts/emulator-evidence-pending.json` and updates
  `scripts/test/check-emulator-evidence.test.ts`, which hard-codes the pending routes (see
  `packages/emulators/AGENTS.md`). The eighteen `read` cases (`read-cases.ts`; shared seeds, errors,
  and helpers in internal `shared.ts`) cover company information, the customer list, and every
  read-only resource module (bookkeeping included): they take no seed, read back the first row a
  list answers, and claim only decoding and read-back (guessed sub-claims marked "(unverified:
  ...)"). Their synthetic fixtures are the source of truth: bodies shaped from the Fortnox OpenAPI
  spec and the archived resource pages' JSON examples (first rendered by the Fortnox emulator's
  default seed, which fixed key order, `@url` links, and extra fields, then checked against the
  spec). `packages/emulators/test/fortnox-conformance.test.ts` requires the default emulator to
  answer every read fixture request byte for byte, so the emulator cannot drift; edit a read fixture
  only for a cited spec or live-run reason, and update the emulator defaults with it. Raw-envelope
  claims (no `MetaInformation` on print templates, predefined accounts, and labels) observe the
  answer at the `ConnectorHttpClient` port, never with an extra request; mismatch messages never
  echo customer names or numbers. Keep case ids at most 48 characters, so a
  `FortnoxConformanceRestoreFailed` message for the longest id fits the 300-character report cap.
- Microsoft conformance (`src/microsoft/conformance/`; case table in
  `apps/docs/content/docs/connectors/microsoft.mdx#conformance-cases`): Outlook/OneDrive cases run
  the real actions over the ports plus `MicrosoftConformanceConfig` seeds, never hard-coded account
  data. The connector has NO calendar actions: calendar cases send raw Graph v1.0 requests through
  internal `calendar.ts` (`ConnectorHttpClient`, `resolveMicrosoftAccessToken`,
  `microsoftProviderFailure`; its `Calendars.*` slot hints and instant helpers stay unexported) and
  say so in their `docs`; adding calendar actions is a separate decision.
- Microsoft SharePoint site and Teams conformance
  (`src/microsoft/conformance/teams-sharepoint-cases.ts`, listed last; seeds, errors, and helpers
  shared with `cases.ts` through internal `shared.ts`): the cases run the real actions over the
  ports plus the `siteSearchQuery`, `siteId`, `chatId`, `sendChatId`, `teamId`, `channelId`,
  `channelMessageId`, `meetingJoinWebUrl`, and `runId` seeds, claim only what the connector reads,
  and decode seed-built inputs (`decodedInput`), so an unusable seed is a `precondition:` mismatch
  before any request, never a defect. Their fixtures are synthetic, shaped from the Microsoft Graph
  v1.0 docs examples (each note names its pages); `@yolk-sdk/emulators/microsoft` keeps a verbatim
  copy (`src/microsoft/teams-sites-recordings.ts`), so changing one of these fixtures updates that
  copy in the same change. `microsoft.teams.send-chat-message` stays `write-irreversible` (the
  connector cannot remove a sent message; Graph's soft delete needs another permission): exact-id
  opt-in only, it posts only to `sendChatId` (a dedicated practice chat, never the paging `chatId`),
  never follows a redirect (`redirect: 'manual'`, `credentials: 'omit'`, so a 3xx is a definitive
  rejection), its text names the per-invocation `runId`, the send and its `classifyWriteExit`
  classification run masked, and an ambiguous send fails `MicrosoftConformanceActionFailed` with
  `sendOutcome: 'unknown'` naming the run id (also through `failReporting` when interrupted); it has
  no cleanup or leftover lookup.
- Microsoft write-reversible cases: each owns a `yolk-conformance` event/draft/folder removed
  through `withOwnItem` (events via DELETE, drafts via `outlook.delete_permanently`, folders via
  `onedrive.delete_item`). Mask every create or move together with its decode and id registration
  (before any assertion), and keep ids pending until the 404 check passes. An id-less create fails
  `MicrosoftConformanceRestoreFailed`; an ambiguous create (transport/decoding failure, no status,
  HTTP 408, or 5xx) fails `MicrosoftConformanceActionFailed` with `createOutcome: 'unknown'`; both
  carry manual-recovery advice. `withOwnItem` routes both, and a failed removal, through
  `failReporting`, so one raised while the case is being interrupted also goes to
  `ConformanceCleanupReporter` (a definitive create rejection is not a cleanup problem and is never
  reported). Never swallow a failed restore; never send mail or invitations (no
  attendees/recipients).
- Shared write-safety helpers live in internal `src/conformance/cleanup-reporter.ts` (and the
  generic create/adopt/restore step `withOwnedWrite` in `src/conformance/owned-write.ts`, used by
  GitHub and Google; change it there, once): `classifyWriteExit` (a 4xx other than 408 is a
  definitive rejection; transport/decoding failure, no status, 408, or 5xx is ambiguous, as in the
  Gmail and Outlook write paths) and `failReporting` (report through `ConformanceCleanupReporter`
  when interrupted, then fail). Dropbox, Todoist, GitHub, Google, the Telegram send, the R2 puts,
  and the Microsoft and Notion create classifications use `classifyWriteExit`; change the
  classification there, once. These report their cleanup problems through `failReporting` or the
  same interrupted-or-pending check: Dropbox `withOwnFolder` and its conflicting create, Todoist
  `withOwnProject` and its task creates, Notion `withOwnPage`, Fortnox `withRestore` (row and
  customer cases), Microsoft `withOwnItem` (an ambiguous create reported with the case id in front),
  the GitHub and Google write cases (the Gmail send included), the R2 puts, and the Telegram send.
  Email's `withRestore`, the Fortnox rejection case, and the Fortnox email send do not report. Since
  Effect 4.0.5 the interruption always wins: a typed failure leaving the mask while an interrupt is
  pending is dropped (its recovery handler, `runConformance`'s `Effect.exit` included, is skipped),
  so the run ends interrupt-only (runners exit 130) and the reporter is the only record. The
  interruption drills in `test/*-conformance.test.ts` pin this shape; never move cleanup problems
  back into the run's error channel as their only signal.
- Dropbox conformance (`src/dropbox/conformance/`; case table in
  `apps/docs/content/docs/connectors/dropbox.mdx#conformance-cases`): cases run the real actions and
  the host-only `createDropboxFile`/`updateDropboxFile` over the ports plus
  `DropboxConformanceConfig` seeds, never hard-coded account data. Write cases work only inside
  their own `yolk-conformance-<runId>-<case>` folder under `workFolderPath` via `withOwnFolder`; the
  `runId` seed makes that namespace invocation-unique (fixtures use `run-synthetic`, the live runner
  generates a fresh random id per invocation and never accepts one), and concurrent runs are
  supported ONLY through distinct run ids. Prove the path absent first (nothing written otherwise);
  mask the create request, its decode, and the id registration together. A definitive create
  rejection (4xx other than 408, e.g. `path/conflict`) deletes NOTHING; an ambiguous one
  (transport/decoding failure, no status, 408, 5xx), including either duplicate create of the
  conflict case, is always reported as `createOutcome: 'unknown'` naming the exact attempted path
  (one absence check is never reconciliation). Mask every write inside `use` (copy, move, upload,
  delete) with `Effect.uninterruptible`. Clean up by the created entry's id; skip the path fallback
  when the id delete answers not-found, otherwise fall back to the owned path; then require
  `get_metadata` not-found; never adopt a returned path outside the case folder
  (`DropboxConformanceCleanupRefused`); never swallow a failed restore
  (`DropboxConformanceRestoreFailed`, naming the path). Replay matches by method + URL only and
  every RPC route is a fixed `POST` URL, so a drill that stops a case early must drop the exchanges
  it no longer reaches. A cleanup failure or unknown-outcome create raised while the case is being
  interrupted is also handed to `ConformanceCleanupReporter` (via `failReporting`) before leaving
  the mask, since an interruption may replace it. `RunId` requires the `run-` prefix so
  `findDropboxConformanceLeftovers` (read-only listing of `yolk-conformance-run-*` under
  `workFolderPath`; a missing work folder holds none) sees every run; it backs the runner's leftover
  warnings and never deletes. Fixtures stay synthetic; `--record` stages only to
  `.conformance-recordings/dropbox/` (recordings keep `dropbox-api-arg`); promoting updates
  `test/dropbox-conformance.test.ts` and `scripts/test/run-dropbox-conformance.test.ts` in the same
  change, together with the Dropbox emulator (`@yolk-sdk/emulators/dropbox`: its default seed,
  `dropboxEmulatorErrorBodies`, and the route's `dropboxEmulatorRoutes` evidence and `observedAt`),
  removing the route's entry from `scripts/emulator-evidence-pending.json` and updating
  `scripts/test/check-emulator-evidence.test.ts` (see `packages/emulators/AGENTS.md`).
- Notion conformance (`src/notion/conformance/`; case table in
  `apps/docs/content/docs/connectors/notion.mdx#conformance-cases`): cases run the real actions over
  the ports plus `NotionConformanceConfig` seed ids, never hard-coded account data, and claim only
  what the connector relies on; sub-claims no live run has settled carry "(unverified: ...)" in
  `wire`. The pinned-version case observes the outgoing `Notion-Version` by wrapping the
  `ConnectorHttpClient` port (no raw requests). Untyped action outputs are decoded in the case with
  local schemas; a shape mismatch is a `ConformanceMismatch`. The property-paging case requires a
  `%XX`-escaped property id read from the page, so it exercises the connector's second
  percent-encoding. The write case owns a `yolk-conformance` page (create and id registration
  uninterruptible); any response showing `archived` or `in_trash` true, or a not-found read after a
  successful archive, counts as trashed (an archive response showing a flag clears pending at once;
  a not-found read after a successful archive is accepted later, in the restore), so a false
  readback claim is a claim failure, never a restore failure; otherwise the restore trashes the page
  through `notion.update_page` `archived: true`. Ambiguous creates report
  `createOutcome: 'unknown'`; failed restores `NotionConformanceRestoreFailed`. A failed restore or
  unknown-outcome create raised while the case is being interrupted is also handed to
  `ConformanceCleanupReporter`. `findNotionConformanceLeftovers` (read-only, best-effort search for
  untrashed `yolk-conformance page` pages) backs the runner's leftover warnings; it never trashes.
  Fixtures stay synthetic; `--record` stages only to `.conformance-recordings/notion/` (recordings
  keep `notion-version`); promoting updates `test/notion-conformance.test.ts` and
  `scripts/test/run-notion-conformance.test.ts` in the same change, together with the Notion
  emulator (`@yolk-sdk/emulators/notion`: its default seed and the route's `notionEmulatorRoutes`
  evidence and `observedAt`), removing the route's entry from
  `scripts/emulator-evidence-pending.json` and updating
  `scripts/test/check-emulator-evidence.test.ts` (see `packages/emulators/AGENTS.md`).
- Todoist conformance (`src/todoist/conformance/`; case table in
  `apps/docs/content/docs/connectors/todoist.mdx#conformance-cases`): cases run the real actions
  over the ports plus `TodoistConformanceConfig` seed ids, never hard-coded account data, and claim
  only what the connector relies on; guessed sub-claims carry "(unverified: ...)" in `wire` and are
  listed on the docs page. Write cases work only inside their own `yolk-conformance-<runId>-<case>`
  project under `workProjectId` via `withOwnProject` (fixtures use `run-synthetic`; the live runner
  generates a fresh id per invocation and never accepts one). Mask the project create, its decode,
  and the id registration together, and every later write (task create/update/close, project
  delete). A definitive create rejection (4xx other than 408) deletes NOTHING; an ambiguous one
  (transport/decoding failure, no status, 408, 5xx) fails `createOutcome: 'unknown'` naming the
  exact project or task; never delete by name (names are not unique). Clean up by project id, then
  require `todoist.get_project` not-found; never adopt a project without the requested name or with
  a seeded project's id, nor a task outside the case project (`TodoistConformanceCleanupRefused`);
  `parent_id` is the parent-id case's claim, not an ownership rule (a fresh project under another
  parent is still deleted by id); the cleanup verifies project absence only (task removal with the
  project is the delete case's unverified claim); the due case claims the outgoing
  `due_date`/`due_datetime` mapping and that each answer carries a `due` object whose `date` starts
  with the requested day (so an ignored field fails it), never the due's representation (the
  connector never reads `due`); the delete case's leftover-task mismatch names the task id; never
  swallow a failed restore (`TodoistConformanceRestoreFailed`, naming project and id). Cleanup
  problems raised while interrupted also go to `ConformanceCleanupReporter`.
  `findTodoistConformanceLeftovers` (read-only, bounded listing of active `yolk-conformance-run-*`
  projects) backs the runner's leftover warnings; `todoist.projects.list-cursor-paging` sends its
  exact listing request (`limit: 200`), so a fixture records it and the emulator serves it (keep the
  two in step). Fixtures stay synthetic; `--record` stages only to
  `.conformance-recordings/todoist/`; promoting updates `test/todoist-conformance.test.ts` and
  `scripts/test/run-todoist-conformance.test.ts` in the same change, and the Todoist emulator
  (`@yolk-sdk/emulators/todoist`: its default seed and handlers, the route's `todoistEmulatorRoutes`
  evidence and `observedAt`, its `scripts/emulator-evidence-pending.json` entry, and
  `scripts/test/check-emulator-evidence.test.ts`; see `packages/emulators/AGENTS.md`). The synthetic
  fixtures must stay mutually consistent (one emulator seed answers them all; the labeled task lives
  in the work project, never in the paging project).
- Telegram conformance (`src/telegram/conformance/`; case table in
  `apps/docs/content/docs/connectors/telegram.mdx#conformance-cases`): cases run the real actions
  and host-only `downloadTelegramFile` over the ports plus `TelegramConformanceConfig` seeds. The
  Telegram actions read only HTTP statuses (`downloadTelegramFile` decodes the `getFile` result), so
  Bot API body claims are observed by wrapping `ConnectorHttpClient` / `ConnectorBinaryHttpClient`
  (no raw requests) and reduced to `ok`, the only field that says whether a call succeeded; the
  error case checks a 4xx status with `ok: false` (never `200`, not 5xx), and the file case makes a
  reported `file_size` a seed precondition and compares it only when present; the error-envelope
  case swaps the `CredentialResolver` for one synthetic invalid token. `telegram.send_message`
  cannot be undone, so the send case stays `write-irreversible` (exact-id opt-in only), names the
  per-invocation `runId` in its text, masks the send together with decoding its observed answer,
  reports an ambiguous send (transport/decoding failure, no status, 408, 5xx, or a 2xx without
  `ok: true`; `sendOutcome: 'unknown'`, also through `ConformanceCleanupReporter` when interrupted)
  with the text to look for, and has no cleanup or leftover lookup. Fixture URLs carry only
  `telegramConformanceReplayBotToken` (or the synthetic invalid token); the token is in every Bot
  API URL path, so failures never carry URLs, and `--record` scrubs the live token from recorded
  URLs (`scrubRecording` / `replayAccessToken` in the shared runner, whose token guard then refuses,
  before any file or checklist is built, a recording in which the token or its secret part survives
  in URLs, headers, decoded base64, reassembled chunks, or unescaped JSON strings, or that holds a
  body outside its inspectable allowlist: strict UTF-8 text without NUL characters; binary,
  compressed, and UTF-16 bodies are refused, so the `fileId` seed must be a plain UTF-8 text file).
  The live runner prints the run id before any case when the send is enabled, and its interruption
  advice points at `yolk-conformance run-` messages in the chat. Promoting updates
  `test/telegram-conformance.test.ts` and `scripts/test/run-telegram-conformance.test.ts` in the
  same change, and the Telegram emulator (`@yolk-sdk/emulators/telegram`: its default seed and
  handlers, `telegramEmulatorRoutes` evidence and `observedAt`, the `sendMessage` pending entry, and
  `scripts/test/check-emulator-evidence.test.ts`).
- GitHub conformance (`src/github/conformance/`; case table in
  `apps/docs/content/docs/connectors/github.mdx#conformance-cases`): cases run the real actions over
  the ports plus `GithubConformanceConfig` seeds (`owner`/`repo` as integration config via
  `githubConformanceIntegration`), never hard-coded account data, and claim only what the connector
  reads; guessed sub-claims carry "(unverified: ...)" in `wire` and are listed on the docs page.
  Response bodies the actions only partly read (error envelopes, folded base64 `content`) are
  observed by wrapping `ConnectorHttpClient` (no raw requests). Error cases check the status class
  the connector maps, that the connector message starts with the body `message`, that
  `documentation_url` reaches `underlying.documentationUrl`, and (validation only) that `errors`
  entries have a shape the connector reads; never GitHub's wording, the not-found `errors`, or the
  body `status`. The paging case claims `Link` `rel="next"`, no label repeated within or across
  pages, and that the page after the last is empty (the connector never follows `Link` URLs); seeded
  repositories hold 3 to 20 labels. Write cases share `withOwnedWrite`: the create (comment create,
  label add, issue create), its decode, its `classifyWriteExit` classification, and the registration
  run masked together; every later write is masked; a definitive rejection undoes nothing; an
  ambiguous write fails `GithubConformanceActionFailed` (`writeOutcome: 'unknown'`, naming the exact
  item); an answer outside the run namespace (other comment body, other issue title, a pull request,
  the seeded work issue) is refused (`GithubConformanceCleanupRefused`); the cleanup undoes by id
  and verifies; failures are `GithubConformanceRestoreFailed` (via `failReporting` when
  interrupted). The comment and label cases stay `write-reversible` because they undo their state,
  but their residue (a notification to the work issue's subscribers; permanent `labeled`/`unlabeled`
  timeline events) is stated in their `wire` and docs, and the work issue must be a practice issue
  nobody else watches. The label case adds/removes only the seeded label on the seeded issue,
  refuses to start when the label is already there or missing from the repository (adding creates
  it; labels cannot be deleted through the connector), and is not safe for concurrent runs.
  `github.issues.lifecycle-close` stays `write-irreversible` because it leaves state (issues cannot
  be deleted through the REST API; the closed issue stays; restore closes as `not_planned`).
  `findGithubConformanceLeftovers` (read-only, bounded: open `yolk-conformance run-*` issues, run
  comments on the work issue, the seeded label on it) backs the runner's leftover warnings;
  `github.issues.open-listing` sends its exact listing requests (`perPage: 100`, `page: 1`), so a
  fixture records them and the emulator serves them (keep the two in step). Fixtures stay synthetic
  (no `authorization`; `x-github-api-version` is recorded); `--record` keeps `link`; promoting
  updates `test/github-conformance.test.ts` and `scripts/test/run-github-conformance.test.ts` in the
  same change, and the GitHub emulator (`@yolk-sdk/emulators/github`: its default seed and handlers,
  `githubEmulatorErrorBodies`, the route's `githubEmulatorRoutes` evidence and `observedAt`, its
  `scripts/emulator-evidence-pending.json` entry, and
  `scripts/test/check-emulator-evidence.test.ts`; see `packages/emulators/AGENTS.md`). The synthetic
  fixtures must stay mutually consistent (one emulator seed answers them all; the label listings of
  `labels-paging.ts` and `issue-labels.ts` show the same five labels).
- Google conformance (`src/google/conformance/`; case table in
  `apps/docs/content/docs/connectors/google.mdx#conformance-cases`): Gmail, Calendar, and Drive
  cases run the real actions over the ports plus `GoogleConformanceConfig` seeds (bound through
  `googleConformanceIntegration`), never hard-coded account data, and claim only what the connector
  reads; guessed sub-claims carry "(unverified: ...)" in `wire` and are listed on the docs page.
  Undecoded action outputs (`gmail.list`, drafts, `modify_labels`, trash) are decoded in the case
  with local schemas (a create answer that does not decode is a `validation_failed`, so ambiguous);
  error bodies are observed by wrapping `ConnectorHttpClient` (no raw requests). The error case
  checks 404 → `google_not_found` and that the message carries the body `error.message`, never
  `error.errors` reasons or the body `status`. Paging cases claim `nextPageToken` chaining with no
  repeats and the same items as one large page (never a provider counter such as `messagesTotal`,
  which the connector does not use); tokens stay opaque. Seeds are read through `requireSeed`, which
  decodes each value again with `GoogleConformanceSeeds` (hosts may bypass the types);
  `practiceAddress` (`GooglePracticeAddress`: exactly one plain `local@domain`, no display name,
  list, angle brackets, quotes, whitespace, or control characters, local part ≤ 64, ≤ 254 total) and
  `runId` (`GoogleConformanceRunId`) are branded, so the committed `seeds.ts` constructs them (the
  runner's `seedConstructors`). Write cases use the shared `withOwnedWrite` (internal
  `src/conformance/owned-write.ts`, also used by GitHub, with `prefixUnknownReports`): the create,
  its decode, its `classifyWriteExit` classification, the ownership check (`refuse`, which may read:
  the draft case reads the draft message's metadata and requires `DRAFT`, the run subject, and no
  recipient header, because a draft answer carries no subject), and the registration run masked
  together; a foreign or unverifiable answer is never adopted, updated, or deleted; every later
  write is masked; a definitive rejection undoes nothing; an ambiguous write fails
  `GoogleConformanceActionFailed` (`writeOutcome: 'unknown'`, naming the exact item); an answer
  outside the run namespace (other label name or a system label, a non-draft, another message, an
  event with another summary or with attendees, a Drive item with another name, type, or parent, a
  seeded item) is refused (`GoogleConformanceCleanupRefused`); the cleanup undoes by id and verifies
  (not-found, or for events 404/410/`cancelled`, counts as undone); failures are
  `GoogleConformanceRestoreFailed` (via `failReporting` when interrupted; an unknown-outcome create
  or send is reported through `failReportingForCase` with the case id in front, since both event
  cases share `calendar.create_event`). Events never carry attendees and drafts never carry
  recipients, so nothing is ever sent from a reversible case; the folder case trashes and then
  permanently deletes (`drive.delete_file` skips Trash), so nothing stays in Trash unless the
  cleanup fails. The trash case refuses to start while the work message is in Trash, claims only
  that trash adds and untrash removes `TRASH` (its cleanup always runs, re-adds labels untrash lost,
  and verifies them), and shares the work message with the label case (not safe concurrently).
  `google.gmail.send-practice-address` stays `write-irreversible` (Gmail cannot unsend), sends one
  7-bit message whose only recipient header is `To: <practiceAddress>` (a `GooglePracticeAddress`
  seed the owner controls, decoded again inside the case: anything else fails a precondition before
  any request; `recipientHeaders` splits on any line break), and treats the connector's
  `gmail_send_message_unknown` as an unknown outcome even for a 4xx.
  `findGoogleConformanceLeftovers` (read-only, bounded, seed-gated: run labels and
  `subject:yolk-conformance` drafts, the work message in Trash, run events, run Drive items
  including trashed) backs the runner's leftover warnings; its requests (internal
  `googleLeftoverLookup` in `shared.ts`) are sent exactly by the label-listing, draft-search,
  free-text-query, and trashed-listing read cases, so fixtures record them and the emulator serves
  them (the draft search and event query only empty). The free-text-query case claims only a token
  match (`yolk` or `conformance`) anywhere Google searches, organizer and creator included, observed
  at the port; the trashed-listing case needs the `driveTrashedFileId` seed (a file in Trash inside
  `driveFolderId`). Recall (the lookup's search finds a fresh run draft or event) is live only: the
  draft and event lifecycle cases check it before their delete when `GoogleConformanceLookupRecall`
  (a `Context.Reference`, default off) is on, which the live runner sets; fixtures and the emulator
  answer those searches only empty, so promotion drops those searches. Repeated deletes (draft,
  event) accept 2xx or the recognised gone answer and then verify the item stays gone. Fixtures stay
  synthetic (`example.test`; no `authorization`); staged recordings all carry the Gmail `endpoint`,
  so promoting sets Calendar and Drive fixtures to their own API base URL; promoting updates
  `test/google-conformance.test.ts` and `scripts/test/run-google-conformance.test.ts` in the same
  change, and the Google emulator (`@yolk-sdk/emulators/google`: its default seed and handlers, the
  routes' `googleEmulatorRoutes` evidence and `observedAt`, its
  `scripts/emulator-evidence-pending.json` entries, and
  `scripts/test/check-emulator-evidence.test.ts`; see `packages/emulators/AGENTS.md`). The synthetic
  fixtures must stay mutually consistent: one emulator seed answers them all, in suite order on one
  emulator.
- LinkedIn search conformance (`src/linkedin-search/conformance/`; case table in
  `apps/docs/content/docs/connectors/linkedin-search.mdx#conformance-cases`): cases run the real Exa
  search and Enrich Layer profile/email actions over the ports plus
  `LinkedInSearchConformanceConfig` seeds (`searchQuery`, `profileUrl`, `absentProfileUrl`), never
  hard-coded account or people data, and claim only what the connector reads; guessed sub-claims
  carry "(unverified: ...)" in `wire` and are listed on the docs page. Every case is `read` (the
  connector has no write action): no cleanup, no leftover lookup, no evidence entry. The two API
  keys bind to their own slots (`linkedInSearchConformanceIntegration`,
  `linkedInSearchConformanceCredentials` keyed by slot id); the error cases swap the
  `CredentialResolver` for one synthetic key. Answers the actions decode only partly, or not at all,
  are observed by wrapping `ConnectorHttpClient` (no raw requests); a `validation_failed` decode is
  reported as a `ConformanceMismatch` naming the observed `null` fields among those the connector
  decodes (`results[n].<field>` and top-level `totalResults` for Exa; top-level `email_queue_count`,
  `status`, `message` for the email lookup), never anything nested deeper. The limit case first runs
  a control search with `numResults: 3` (one more than the limit, the smallest paid control) that
  must answer more than 2 people (else a `precondition:` mismatch), then the `numResults: 2` search.
  The email case keeps the connector's output and requires its `status` never to be `unknown`
  (fallback or answered). Error cases claim only the 4xx class and the action's failure code, never
  the body, since the profile action returns any 2xx JSON as the profile. Rate limiting stays out of
  the cases (unprovokable; the connector reads no `Retry-After`; a unit test pins its 429 mapping).
  Fixtures stay synthetic: every 2xx body keeps only the keys and types its case reads, and an
  allowlist test checks every committed 2xx body, request query, and seed (its comment is the
  reference; keep both in step): every string and key is printable ASCII only (any other character
  is refused, never discarded; URL paths, queries, and fragments also after percent-decoding); a
  string that is wholly one ISO timestamp (`20YY-MM-DDThh:mm:ss[.fff]Z`, at most 3 fraction digits;
  never inside other text, and no bare dates) passes; otherwise every word (split on ASCII
  non-alphanumerics) must be in the short synthetic vocabulary listed in the test or be digits, with
  at most 2 digits per string, so phone numbers in short groups and dates fail; URLs carry no
  username or password, no `.` or `..` path segment and no backslash (encoded forms included), are
  on an example domain whose subdomain labels pass the word check or on one of the two provider API
  origins, and have a vocabulary-only path, query, and fragment; emails are whole strings on such an
  example domain with a vocabulary-only local part, and an `@` anywhere else (a display-name
  address) is refused; `linkedin` is allowed only as the `linkedin.example.com` host label, never as
  a word; keys must be in the test's explicit set of keys the committed fixtures hold and the cases
  decode; non-string leaves are refused except the top-level `totalResults`, `email_queue_count`
  (numbers), and `email` (null); `status` is exempt only at the top level of the email answer and
  only for the connector's statuses (`found`, `not_found`, `queued`, `unknown`). Grow the vocabulary
  only with words a synthetic fixture genuinely needs. No `authorization`. The live runner (two
  real, paid keys from `EXA_API_KEY` and `ENRICH_LAYER_API_KEY`, the shared runner's `extraTokens`;
  no sandbox exists) requires `linkedin.com` profile URLs (the case schema stays host-agnostic for
  replay), and `profileUrl` should be a consenting profile such as the owner's own. `--record`
  records each fixture's own provider `endpoint` and lists every string value for review. Recordings
  hold real third parties' personal data and this repository is public: promoting replaces each
  recorded 2xx body wholesale with a minimal synthetic body that keeps only the keys and types the
  case reads (never field-by-field scrubbing), replaces the seeded URLs and query the same way, and
  updates `test/linkedin-search-conformance.test.ts` and
  `scripts/test/run-linkedin-search-conformance.test.ts` in the same change, and the LinkedIn search
  emulator (`@yolk-sdk/emulators/linkedin-search`: its default seed and
  `linkedInSearchEmulatorErrorBodies`, the routes' `linkedInSearchEmulatorRoutes` evidence and
  `observedAt`, and `scripts/test/check-emulator-evidence.test.ts`; see
  `packages/emulators/AGENTS.md`). The synthetic fixtures must stay mutually consistent: one
  emulator seed answers them all, in suite order on one emulator (the default seed rejects the
  cases' synthetic invalid keys, so keep those keys in step with the emulator).
- R2 conformance (`src/r2-storage/conformance/`; case table in
  `apps/docs/content/docs/connectors/r2-storage.mdx#conformance-cases`): port-level cases run
  `r2_storage.upload_url` over the host `R2Presigner` and
  `getR2Object`/`createR2Object`/`updateR2Object` over the host `R2ObjectClient`, plus
  `CredentialResolver` and `R2ConformanceConfig`, observing both ports by wrapping them. Claims come
  from the port contract in `files.ts` (streamed `maxBytes`, `not_found`, `conflict` for failed
  conditions, atomic absent/`If-Match` puts) and what a presigned PUT URL must carry (SigV4
  parameters, an `X-Amz-Credential` for the access key id the connector passed, compared inside the
  observing presigner so no credential is kept, `X-Amz-Expires` within 604800, signed `content-type`
  unverified); the method is only the port's own. Bytes are compared exactly (length and every
  byte), never through a text decoder. The connector cannot delete R2 objects, so both write cases
  are `write-irreversible`, write only under `yolk-conformance/<runId>/`, and classify each masked
  put through `classifyWriteExit` via `portPutAsResult` (a put counts as reaching the port once the
  host `put` is invoked, recorded before delegating; a refusal before the port and a port `conflict`
  are definitive; any other port failure is ambiguous and names the bucket and key, via
  `failReporting` when interrupted); there is no cleanup and no leftover lookup, and a live host
  must generate a fresh `run-<hex>` per invocation (never from a flag; a reused id fails the writes
  without writing). `backend.ts` is conformance/testing only: `r2PortsFromBackend` never hands
  `accessKeyId`/`secretAccessKey` (built without them; `redactPortPayload` strips them too) or the
  integration to a backend, decodes answers, and fails `notEmulated` closed. Fixtures are synthetic
  `PortFixture`s whose presigned URLs carry only `r2ConformanceSyntheticSignature` and the whole
  `r2ConformanceSyntheticCredential`, read from the shared frozen `syntheticPortCredentialParams`
  (the port scan's only, exact, per-parameter exemption); run both `scanPortFixtureForSecrets`
  (credential parameters in strings, credential fields) and `findR2PortFixtureSecrets` (fail-closed:
  blank out only canonical `[?&]X-Amz-Signature|X-Amz-Credential=` occurrences with a raw ASCII name
  and exactly the written placeholder value, followed by `&#` whitespace `"<>` or the end, then
  refuse any case-insensitive `x-amz-signature`/`x-amz-credential`/`x-amz-security-token` left in
  the text or in any variant reachable with up to 3 percent-decoding and 3 escape-decoding rounds
  (JSON `\uXXXX`, `\xXX`, `\\`, numeric HTML references) in any order, over every string of the
  fixture, prose and JSON keys included; deliberate obfuscation is out of scope (manual review);
  never re-add lookbehinds or per-encoding name patterns); `scrubR2PortFixture` rewrites a live
  recording, embedded URLs in notes and failure messages included but not escaped ones, so rerun
  both scans after it. `@yolk-sdk/emulators/r2` keeps a verbatim copy of the fixtures, so changing a
  fixture updates `packages/emulators/src/r2-fixtures.ts` in the same change. No live R2 runner: it
  needs a host implementation of both ports.
- Email conformance (`src/email/conformance/`; case table in
  `apps/docs/content/docs/connectors/email.mdx#conformance-cases`): port-level cases run the real
  email actions over `EmailClient` plus `CredentialResolver` and `EmailConformanceConfig` seeds,
  never hard-coded account data, and never parse host ids. Claims that need a particular host (a
  legacy host without `listMessagesFiltered` or `sentCopy`, call logging for POP3) wrap the provided
  `EmailClient` with a port-level shim and say so in `wire`. Write cases own a `yolk-conformance`
  draft (create and location tracking uninterruptible, moves re-register the destination id) and
  permanently delete it through `email.delete_permanently`, or restore the seeded flags; never
  swallow a failed restore (`EmailConformanceRestoreFailed`). The move case needs the host-port
  convention `emailMessageNotFoundCode` (`getMessage` of an id that addresses no message answers
  `ActionResult.failure` code `message_not_found`); any other failure fails it. The POP3 case covers
  every mutation action (single-message, labels, six batch, `delete_permanently`); a new mutation
  action joins its rejection table. Send cases stay `write-irreversible` and send only to the
  `recipient` / `undeliverableRecipient` seeds. Fixtures are synthetic `PortFixture`s (one call
  each, credential-free requests, `example.test` data); `@yolk-sdk/emulators/email` keeps a verbatim
  copy, so changing a fixture updates `packages/emulators/src/email-fixtures.ts` in the same change.
  `backend.ts` is conformance/testing only: `emailClientFromBackend` decodes responses with each
  method's output schema, maps `failure` to `ActionResult.failure` / `ConnectorError`, and fails
  `notEmulated` closed; it bridges no `getAttachmentBytes`. Connectors never import
  `@yolk-sdk/emulators` (boundary-enforced).
- Microsoft fixtures stay synthetic (`example.test` users, `synthetic-my.sharepoint.com` and
  `synthetic.sharepoint.com` hosts, all-zero tenant GUIDs) with the `prefer` headers the connector
  sends. `--record` stages only to `.conformance-recordings/microsoft/` (recordings lose `prefer`);
  promoting updates `test/microsoft-conformance.test.ts` and
  `scripts/test/run-microsoft-conformance.test.ts` in the same change, and changed shared seeds
  (`mailbox`, `calendarId`, `driveId`) invalidate other committed fixtures. The same change updates
  the Microsoft Graph emulator (`@yolk-sdk/emulators/microsoft`): its default seed and the route's
  `microsoftEmulatorRoutes` evidence and `observedAt`; it removes the route's entry from
  `scripts/emulator-evidence-pending.json` and updates
  `scripts/test/check-emulator-evidence.test.ts`, which hard-codes the pending routes (see
  `packages/emulators/AGENTS.md`).
- GitHub actions are scoped to integration config `owner`/`repo` (validated syntax;
  `requiredStringConfig`); inputs never carry owner/repo and org-level reads (`issue-types`,
  `issue-fields`) use `owner` as the org. `github.token` accepts bearer/API-key/OAuth credentials
  (installation token, PAT, OAuth). Send `X-GitHub-Api-Version: 2026-03-10` (no singular `assignee`,
  no `merge_commit_sha`). Outputs are normalized, long text is truncated with a sibling boolean flag
  (`bodyTruncated`, `patchTruncated`, `fragmentsTruncated`, file `truncated`), lists use
  `perPage`/`page` plus Link-header `hasNextPage`. Non-2xx map through `githubFailure` to
  `github_unauthorized|forbidden|not_found|rate_limited|validation|conflict|request_failed` (plus
  action-specific `github_not_mergeable`, `github_unsupported_content`); 403 with exhausted rate
  limit or `Retry-After` is `github_rate_limited` with `retryAfterMs`. Never put tokens, headers, or
  raw bodies in failures: `githubRequest` rebuilds host transport errors from their `cause` only and
  redacts echoed tokens from decoded error-body strings (including `\u`-escaped JSON).
  User-controlled path segments reject dot-only values (URL normalization would change the
  endpoint), and `compare_commits` rejects `:` refs (cross-fork).
- GitHub issue/code search prefixes `repo:{owner}/{repo}`, rejects any
  `repo:`/`org:`/`user:`/`owner:` qualifier (negated/grouped too, since GitHub ORs repeated
  `repo:`), and drops results from other repositories (a top-level user `OR` can still inflate
  `totalCount`/`hasNextPage`; items never leak). Sub-issue and dependency endpoints take the issue
  database `id`; actions accept issue numbers in the configured repo and resolve ids first.
  `set_issue_field_values` uses additive `POST` with at least one value (an empty array clears all
  fields; never use replace-all `PUT`). `merge_pull_request` is `destructive` and requires
  `expectedHeadSha` sent as `sha`.
- Google action-scoped OAuth slots share the `google.oauth` binding id; `requiredScopes` are consent
  hints, not separate storage slots.
- Google Calendar create/update boundaries are exclusive unions: exactly one non-empty `date` or
  `dateTime`, with optional `timeZone`; reject null, empty, missing, and dual-field boundaries
  before provider execution.
- Google Calendar create/update/delete take optional `sendUpdates` (`GoogleCalendarSendUpdates`),
  sent only as the `sendUpdates` query parameter (never in the event body); omitted uses Google's
  default (normally no guest email). Delete's input is
  `Schema.Struct(GoogleCalendarDeleteEventInput.fields)`, not the Class: `executeTyped` accepts only
  instances of a Class schema, so the Struct keeps existing `GoogleCalendarEventIdInput` callers
  valid while `get_event`'s input stays unchanged. Conformance cases never pass it (their events
  have no attendees), and the Google emulator's create/update/delete routes refuse any query, so a
  case that passes it needs emulator changes.
- Google Drive metadata reads use `drive.metadata.readonly`; folder creation, trash, and permanent
  deletion use the least-privilege `drive.file` scope, which only covers files created by or
  explicitly opened/shared with the app. Hosts that need arbitrary-drive writes own broader
  restricted-scope consent and verification policy. Drive list/search support shared drives through
  `driveId`, exclude trashed items by default, use opaque `pageToken` values, and forward optional
  file/parent resource keys through `X-Goog-Drive-Resource-Keys`. Binary upload/download stays
  outside the string/JSON HTTP port; host-only downloads/exports use the binary port.
- Google Drive action inputs require `parentId` with `parentResourceKey` and reject CR/LF in
  header-bound IDs and resource keys before HTTP. Provider list/search responses may omit an empty
  `files` field; normalize omission to an empty public `Chunk`.
- Dropbox action-scoped OAuth slots share the `dropbox.oauth` binding id; metadata reads require
  `files.metadata.read`, file-management writes require `files.content.write`, and the host-only
  download helper requires `files.content.read`. Binary upload and action-level download stay
  outside the string-body HTTP port; `dropbox/shared.ts` owns constants, slots, and token resolution
  so `download.ts` never imports the connector barrel.
- Dropbox HTTP 409 covers not-found and conflict cases; classify from `error_summary`, not status
  alone. Single-item `move_v2`/`copy_v2` return `{ metadata }`; async job unions belong to batch
  routes.
- `downloadDropboxFile` on the Dropbox subpath is host-only: it accepts one `/path`, `id:`, `rev:`,
  or `ns:` value (never share links; no control characters), sends a single `GET` to
  `content.dropboxapi.com/2/files/download` through the binary port with an ASCII-escaped
  `Dropbox-API-Arg`, and rejects every 3xx instead of following it. Served metadata comes from the
  `Dropbox-API-Result` header; require exactly one, verify bare `id:`/`rev:` identity
  (folder-ID-relative addresses return the child's own ID), and fail when the body length differs
  from metadata `size`. Classify 409 by `error_summary` (`not_found`, `not_file`,
  `unsupported_file`, `restricted_content`, `malformed_path`) and expose only the typed code, never
  bodies, URLs, or headers. Keep it out of `DropboxConnector` and generic agent serialization; hosts
  still need a materialization/read tool, network adapter, and format-specific reader. No path-root
  or select-user headers are sent.
- Generic email actions depend on the host-provided `EmailClient` port and never bundle socket, TLS,
  MIME, IMAP, POP3, or SMTP libraries. Message summaries/full messages may expose optional
  `isRead`/`isFlagged`; filtered list requests use optional `listMessagesFiltered` and never fall
  back to legacy `listMessages`. Reject POP3 filters before credentials and schema-validate
  successful list output.
- Generic attachment retrieval uses the incoming connection and credential through optional
  `EmailClient.getAttachment`, preserving existing host adapters. Hosts resolve metadata IDs and
  return decoded file bytes as `contentBase64`; the connector schema-validates successful host
  output before exposing it. Hosts own MIME parsing, size policy, storage, and scanning; POP3 may
  require fetching the whole UIDL-addressed message.
- Keep incoming and SMTP credential slots separate. POP3 rejects folders and drafts. IMAP draft
  adapters generate MIME, `APPEND` with `\Draft`, and, when no folder is provided, discover an
  advertised `\Drafts` SPECIAL-USE mailbox with a host-defined fallback. SMTP acceptance means
  submission only, not delivery. `email.send_message` carries optional `saveToSentItems` (default:
  save when possible) and `sentFolder`, passes IMAP `sentCopy` (connection plus incoming credential)
  with the SMTP request only for IMAP saving, and reports `sentCopy` status
  `saved | failed | skipped | unsupported`; legacy hosts that omit `sentCopy` get `unsupported`
  (requested) or `skipped` (disabled) synthesized, never `saved`. A Sent-save failure after
  acceptance never means resend.
- Preserve generic email port invariants in schemas: draft requests carry `EmailImapConnection`;
  folder names and draft IDs are branded non-empty values; UIDPLUS-derived opaque IDs include both
  UIDVALIDITY and UID. `email.get_message` requires `headers` name/value pairs (hosts fetch via
  `BODY.PEEK[HEADER]`); list summaries carry no headers.
- `unsubscribe.ts` is a pure RFC 2369/8058 `List-Unsubscribe` parser shared by all providers;
  execution stays host-owned and publisher URLs never go through `ConnectorHttpClient`.
- Generic email `set_read`, `set_flag`, `trash`, and `untrash` require IMAP and optional host
  `setRead`/`setFlag`/`trash`/`untrash` methods; preserve old adapters and schema-validate
  successful outputs. Hosts own UID `STORE`/safe UID moves, `\Trash` discovery, and partial-move
  reconciliation; never blanket-expunge or fabricate destination IDs. Restore defaults to INBOX, not
  the original folder; moved IDs must use destination UIDVALIDITY/UID when known.
- Generic email labels are IMAP keyword atoms only (RFC 3501 `atom`, never backslash system flags)
  through optional host `modifyLabels`; schema-validate entries, preserve unrelated flags with UID
  `STORE` `+FLAGS.SILENT`/`-FLAGS.SILENT`, check `PERMANENTFLAGS` first, and let removals win on
  overlap. There is no IMAP label catalog: assignment creates keyword usage, removal clears it;
  POP3/SMTP cannot persist labels.
- Generic email `move` relocates to a required `destinationFolder` through optional host `move`;
  default the source to INBOX, use UID `MOVE` when advertised else `COPY` plus a UID-scoped expunge,
  preserve flags, never blanket-expunge, and return destination UIDVALIDITY/UID mapping when known.
- Generic email batch actions are explicit per operation (`batch_set_read`, `batch_set_flag`,
  `batch_move`, `batch_trash`, `batch_untrash`, `batch_modify_labels`) with optional matching host
  methods, 1-100 unique nonempty IDs, one source folder, and root-object tool inputs. Outputs cover
  every requested ID in input order with succeeded/failed/unknown/not_attempted plus exact summary
  counts; expose only sanitized codes. Every succeeded move-shaped result requires destination
  `folder`; only `movedMessageId` is optional. Shared batch outcome shapes (`EmailBatchMessageIds`,
  `EmailBatchOperationStatus`, `EmailBatchResultCode`, `EmailBatchResultItem`, `EmailBatchSummary`,
  `EmailBatchOperationOutput`) live in internal `email-batch.ts` and are re-exported from `/email`,
  `/fastmail`, `/google`, and `/microsoft`; provider-native move outputs stay provider-side and IMAP
  move output stays under generic email.
- `email.delete_permanently` is a separate destructive batch-shaped action through optional
  `EmailClient.deletePermanently`. Hosts delete exactly the identified UID-scoped messages, never
  blanket-expunge, and do not claim backup/retention erasure; approval remains host policy.
- Outlook `set_read`/`set_flag` use Graph PATCH (`isRead`, follow-up `flagStatus`);
  `trash`/`untrash` use `/move` to Deleted Items/from Deleted Items. Restore defaults to inbox, not
  the original folder. `move_message` moves to a required `destinationFolderId` via `/move`; the
  source folder is not an input, so no same-folder check runs before dispatch. Preserve immutable-ID
  headers, return the provider message, and reuse draft-write permission selection and application
  mailbox guards.
- Outlook master-category lifecycle uses opt-in `MailboxSettings.Read`/`MailboxSettings.ReadWrite`
  slots, excluded from the combined slot, with no `.Shared` mailbox-settings scopes; application
  mode still requires an explicit `mailbox`. Single-category reads use the read slot; color-only
  updates PATCH through the write slot (`displayName` immutable). Message assignment uses category
  `displayName` strings, never master IDs, and never auto-creates catalog entries.
  `modify_categories` is a non-atomic GET-then-PATCH (remove wins, deduped, exact case-sensitive
  match) that must fail on an invalid read instead of erasing categories; hosts serialize competing
  updates with no retries or implied compare-and-swap.
- `outlook.create_reply_draft` is a multi-step write: POST `createReply` without a replacement body
  so Graph generates quoted history, reuse (or read back in the requested text/html format) the
  generated body, then PATCH the created draft with the reply prepended (inside the generated HTML
  body element; newline-joined for text). Post-creation read/save failures, including typed
  transport and decoding errors once the id is known, retain sanitized
  `underlying: { draftId, retryable: false, recovery: 'read_edit_existing_draft' }` with
  read/edit-instead-of-recreate guidance. HTTP failures use `outlook_create_reply_draft_partial`
  without `retryAfterMs` or generic status-code mapping; never retry creation or delete the draft.
  No post-write GET only for the return payload.
- Microsoft actions use Microsoft Graph v1.0 (the sole exception: Graph-issued pre-authenticated
  Outlook attachment upload-session URLs, contacted without Authorization), not the retired Outlook
  REST endpoint, direct Exchange APIs, or legacy OneDrive endpoints. Outlook, OneDrive and
  SharePoint action-scoped slots share the `microsoft.oauth` binding id; hosts own OAuth
  authority/tenant selection and token lifecycle.
- Outlook inputs default to `/me`; optional `mailbox` targets `/users/{id|userPrincipalName}` for
  Exchange Online mailboxes. Delegated mode selects `Mail.*.Shared`, except an explicit `mailbox`
  that case-insensitively equals the resolved `OAuthCredential.accountId` keeps ordinary `Mail.*`
  slots while preserving the `/users` path (same Graph ID or principal-name form; no trimming, alias
  resolution, or ID-to-UPN mapping); Bearer credentials, missing account identity, or any mismatch
  stay Shared. Identity resolution uses the scope-free `microsoft.oauth` binding slot and never
  authorizes the operation; the selected operation slot still enforces its scopes, so
  explicit-mailbox delegated actions resolve credentials twice. Integration config
  `mailboxAccessMode: 'application'` selects non-Shared application permission hints and requires
  `mailbox`. Exchange mailbox grants and application-token scoping remain host/admin policy.
- Outlook attachment listing is metadata-only and includes inline attachments. List `$select` stays
  on base attachment properties only (`contentId` is `fileAttachment`-derived and must not be
  selected across the polymorphic collection); explicit null `lastModifiedDateTime` values decode as
  null. List results do not promise `contentId`; individual file-attachment retrieval provides it
  for `cid:` mapping. File attachment retrieval requires Graph's file discriminator and a string
  `contentBytes` (unchecked; the decoder validates it), then maps it to required `contentBase64`;
  item/reference attachments remain list-only metadata, and hosts own decoding, size policy,
  storage, and scanning.
- OneDrive inputs default to `/me/drive`; optional `driveId` targets `/drives/{driveId}`. Delegated
  mode uses least-privilege `Files.Read`/`Files.ReadWrite`; `oneDriveAccessMode: 'delegated_all'`
  selects `Files.*.All`, while `application` also selects `Files.*.All` and requires `driveId`.
  Binary upload/download and upload-session mechanics are outside the current string/JSON HTTP port.
- SharePoint site discovery (`sharepoint.search_sites`, `sharepoint.list_site_drives`;
  `src/microsoft/sites.ts`) uses the opt-in `MicrosoftSharePointSitesReadOAuthCredentialSlot`
  (`Sites.Read.All`, any access mode), kept off the combined slot. Site ids
  (`{hostname},{collection-id},{web-id}`) keep their commas literal in the path; drive-list
  `nextLink` replays only the same site's `/drives` collection (literal or encoded commas). Outputs
  drop Graph `null` properties. Returned library drive ids feed the existing OneDrive actions
  through `driveId`; delegated tokens need `Files.Read.All` or `Sites.Read.All` for that (delegated
  `Files.Read` reaches only the user's own files on work accounts); keep
  `oneDriveAccessMode: 'delegated'`, since Graph honors every scope in the token and `delegated_all`
  would also move writes to `Files.ReadWrite.All`. `sharepoint.list_site_drives` uses the site slot
  too, not Graph's listed `Files.Read`, to keep site discovery on one opt-in slot (site ids from
  search or from a resolved item's `parentReference.siteId`). The two site actions have unverified
  conformance cases and fixture-only emulator routes (below); `onedrive.resolve_sharing_link` has
  none yet.
- Teams (`src/microsoft/teams.ts`, `teams-download.ts`) is delegated only: one opt-in slot per
  least-privileged permission (`Chat.Read`, `ChatMessage.Send`, `Team.ReadBasic.All`,
  `Channel.ReadBasic.All`, `ChannelMessage.Read.All`, `ChannelMessage.Send`, `OnlineMeetings.Read`,
  `OnlineMeetingTranscript.Read.All`; all in `microsoftTeamsScopes`), never in the combined slot;
  the two `.All` read scopes need tenant admin consent. Sends are `destructive` and take plain text
  only: `teamsMessageHtml` escapes it and turns line breaks into `<br>`, and the escaped UTF-8 body
  must fit `teamsMessageMaxBytes` (validation, before any request); no HTML input or mentions. Ids
  are opaque path segments (`TeamsId` rejects `/`; base64 meeting/transcript ids use
  `TeamsMeetingId`, which allows it and is encoded whole). `nextLink` replay requires the global
  Graph origin and the same collection path, compared decoded (a `/me` collection also as
  `/users/{one segment}/…`), and requests the parsed link; an invalid link fails before credentials
  resolve. `TeamsId` also rejects `%`; `TeamsMeetingId` is base64 characters only.
  `teams.find_online_meeting` accepts only `https://teams.microsoft.com` join links and doubles
  single quotes in the OData filter; no match is `microsoft_not_found`.
  `downloadTeamsMeetingTranscript` is host-only (binary port, metadata id check,
  `content?$format=text/vtt`, no redirects). The Teams reads and `teams.send_chat_message` have
  unverified conformance cases and fixture-only emulator routes (below); the channel post and reply
  sends, `lastMessagePreview`, `modifiedSince`, and the transcript download have none yet.
- `onedrive.resolve_sharing_link` encodes the link exactly as received (https on `*.sharepoint.com`,
  `1drv.ms`, `onedrive.live.com`; ≤ 2048 characters; no userinfo or port) as the `u!` unpadded
  base64url share id and sends `Prefer: redeemSharingLinkIfNecessary` (request-scoped access; never
  `redeemSharingLink`, which grants durable access). Both delegated modes use the `Files.Read.All`
  slot, `application` the `Files.ReadWrite.All` one; Graph's table lists delegated `Files.ReadWrite`
  as least privileged, and whether `Files.Read.All` alone resolves other people's files is
  unverified live.
- OneDrive move is a synchronous same-drive `PATCH` of `parentReference`; never offer a destination
  drive or imply copy-delete atomicity. Forward optional `If-Match`, require the root folder's
  actual ID instead of literal `root`, and return only Graph's updated item. Copy is asynchronous:
  `202` plus one validated monitor `Location` means accepted, never completed. Keep copy conflict
  modes to non-destructive `fail`/`rename`; do not expose Graph's destructive `replace` under a
  `write` action. Poll once per `onedrive.get_copy_status` call, recheck the write slot, send no
  credential to the capability URL, accept only canonical raw forms of the documented global-cloud
  OneDrive/SharePoint monitor shapes, and require `redirect: 'manual'` plus `credentials: 'omit'`.
  Treat a manual `303` as completed without decoding its body, following or exposing its `Location`;
  sanitize rejected monitor responses without provider bodies. Never expose `resourceLocation`;
  hosts own approval, cadence, expiry, retries, reconciliation, network enforcement, and secret-safe
  monitor URL handling.
- `downloadOneDriveItem` on the Microsoft subpath is host-only: it reuses the read slot/application
  guard, fetches bounded metadata through the binary port, resolves at most four remote targets, and
  follows at most five HTTPS content redirects with no original headers after the first content
  request. Metadata redirects fail. Return allowlisted source metadata and untouched bytes, never
  raw provider fields/signed URLs/wrapped errors. Dot-only IDs fail rather than undergo URL
  normalization. Keep it out of `MicrosoftConnector` and generic agent serialization; hosts still
  need an app-owned materialization/read tool (skills cannot download), network adapter, and
  format-specific reader. No source snapshot consistency is verified.
- Outlook search/list input schemas normalize null/blank optional strings and null page sizes to
  `undefined` before execution. `outlook.get_message` alone returns required
  `internetMessageHeaders` via its own select (Graph omits or nulls them for Sent Items and drafts;
  the wire decodes that as `[]`, never a failure); list/draft/mutation responses stay on the base
  `OutlookMessage` because PATCH/POST responses never carry headers. Keep this in the shared action
  schemas so direct callers and agent adapters agree; do not trim real cursors or weaken
  mailbox/application and nextLink validation.
- Treat Graph `@odata.nextLink` as opaque and only replay links on the configured Graph origin and
  selected workload collection. Outlook send actions report accepted submission, not delivery.
- Kie (`src/kie/index.ts`) wraps the Market `jobs/createTask` and `jobs/recordInfo` endpoints with
  model-specific typed actions (GPT Image 2 text/image-to-image, Wan 2.7 image-to-video);
  `kie.get_task` works for any Market task. Kie answers most failures with HTTP 200 and a non-200
  envelope `code`: map both that and non-2xx statuses through `kieFailureCode` to `ProviderFailure`
  (`underlying: { kieCode, msg }`), never as success. Input URLs only get a syntax check (absolute
  http(s), no userinfo): Kie fetches them, not the host. A `fail` task state is a successful
  `kie.get_task` read.
- Kie conformance (`src/kie/conformance/`; case table in
  `apps/docs/content/docs/connectors/kie.mdx#conformance-cases`): six cases run the real Kie actions
  over `ConnectorHttpClient` and `CredentialResolver` plus `KieConformanceConfig` seeds
  (`successTaskId`, `failedTaskId`, `firstFrameUrl`, and the per-invocation `runId`), never
  hard-coded account data; envelope `code` and HTTP status claims are observed by wrapping
  `ConnectorHttpClient`. Four reads (a finished `success` task with result URLs, a `fail` task read
  as a success, an unknown task id answering Kie code 404 or 422 (never a 429, 455, or other code),
  a synthetic invalid key answering `kie_unauthorized`) and two `write-irreversible` creates (GPT
  Image 2 text-to-image square at `1K`, Wan 2.7 image-to-video `720p` for 5 s; every task spends
  credits and cannot be cancelled), run only by exact id. A create runs uninterruptibly with its
  classification: a definitive rejection is an HTTP 4xx, or at HTTP 2xx an envelope 4xx, other than
  408 and Kie's 455; anything else that is not a 2xx with envelope `code` 200 and a non-empty
  `taskId` is ambiguous (`KieConformanceActionFailed`, `taskOutcome: 'unknown'`, naming the run id,
  through `failReporting` when interrupted). No cleanup and no leftover lookup. Fixtures are
  synthetic (`example.com` URLs, `yolk_synthetic_task_*` ids) and minimal (only the keys the
  connector decodes; an allowlist test checks every body). `pnpm conformance:kie`
  (`scripts/run-kie-conformance.ts`; `KIE_API_KEY`) runs them live by hand with the owner's
  approval. `@yolk-sdk/emulators/kie` keeps a data copy of the fixtures (its default seed and
  `kieEmulatorErrorBodies`), so changing a fixture updates `packages/emulators/src/kie/state.ts` and
  `src/kie/api.ts`, `test/kie.test.ts`, and the emulator's route evidence in the same change; the
  create route stays pending in `scripts/emulator-evidence-pending.json` until a live run verifies
  it.
- Afloat MCP auth actions are server-side connection helpers; never expose returned API keys through
  model-callable connector modules.
- Afloat MCP conformance (`src/afloat/conformance/`; table in
  `apps/docs/content/docs/connectors/afloat.mdx#conformance-cases`) holds NO case code and never
  imports `@yolk-sdk/mcp` (a devDependency for tests only): the generic `@yolk-sdk/mcp/conformance`
  cases run against a target built by running the real `afloat.mcp_auth`
  (`makeAfloatMcpConformanceTarget`) and the Afloat seeds. Publish only the nine-tool subset in
  `tools.ts`, in the provider's listing order (source names, titles, schemas, annotations in source
  key order; descriptions and server instructions rewritten generically); never copy Afloat source
  code, internal identifiers, file paths, or real data. The fixtures are derived from the provider's
  source (owner-supplied), not a live recording (the pinned official MCP server SDK in-process with
  the provider's handler options, over synthetic data; `unverified`, never `observed`; never cite a
  private commit), and every `tools/call` answer is a minimal synthetic body checked by the
  allowlist test. Live runs:
  `pnpm conformance:mcp --target afloat --live --owner-approved --account <label>`
  (`scripts/run-mcp-conformance.ts`; the bare command only previews; a tool is called only with the
  `--read-tool` flag, never from the environment; the runner guards the key's remainder after
  `afloat_` as a secret part (`tokenSecretParts`)). Promoting a recording replaces every
  `tools/call` body wholesale and keeps only the published listing subset, updating
  `test/afloat-mcp-conformance.test.ts`, `scripts/test/run-mcp-conformance.test.ts`, and the
  emulator copy `packages/emulators/src/mcp/afloat-recordings.ts` in the same change.
- Figma MCP conformance (`src/figma/conformance/`; table in
  `apps/docs/content/docs/connectors/figma.mdx#conformance-cases`) follows the Afloat precedent: NO
  case code and no `@yolk-sdk/mcp` import; the generic `@yolk-sdk/mcp/conformance` cases run against
  a target built by running the real `figma.mcp_auth` (`makeFigmaMcpConformanceTarget`: the action's
  `serverUrl`, the access token as `Authorization: Bearer`, never the refresh token or client
  credentials) and the Figma seeds. The target is legacy-era (`2025-11-25`, an `initialize`
  handshake with a session; unverified: `figma.mcp_auth` names no protocol version), so
  `mcp.modern.stateless` does not apply. The eight fixtures are synthetic placeholders, not recorded
  and not derived from provider source; the listing publishes six known Figma tool names
  (`get_design_context`, `get_metadata`, `get_screenshot`, `whoami`, `use_figma`, `create_new_file`)
  with synthetic schemas and descriptions, never Figma's, and marks the two write tools
  `readOnlyHint: false`. `pnpm conformance:mcp --target figma` stays refused until an owner-approved
  practice seat exists. The emulator copy is `packages/emulators/src/mcp/figma-recordings.ts`
  (drift-tested); change both together.
- Figma MCP `refreshToken`, `clientId`, and `clientSecret` come from the runtime `OAuthCredential`;
  never read them from integration config.
- `gmail.send_message` always sends exactly one request, never resumable or retried. 7-bit MIME uses
  the simple multipart media upload (`upload/gmail/v1/users/me/messages/send?uploadType=multipart`,
  `multipart/related`: JSON metadata with `threadId` only when provided, then `message/rfc822`
  decoded raw) over the string HTTP port; MIME with any byte `>= 0x80` cannot cross that port
  exactly and keeps the JSON `{raw, threadId?}` metadata endpoint. Decoded MIME over 35 MiB is
  rejected as `validation_failed` with `outcome: 'rejected'` before credentials. The boundary must
  never occur in the MIME. `GmailRawMessage` validates with a linear filter that publishes the
  original regex only as JSON Schema: the regex's repeated group overflows V8's stack for
  multi-megabyte inputs. Never use unbounded suffix regexes such as `/=+$/` on untrusted
  multi-megabyte strings (quadratic on long runs); scan padding explicitly. Keep rejected/unknown
  HTTP status classification unchanged.
- Gmail draft bodies (`src/google/gmail-draft-mime.ts`): `contentType` `text` (default) is 7-bit
  `multipart/alternative` (the exact text/plain, then text/html derived from it), both
  quoted-printable with lines ≤ 76, under the constant boundary `=_yolk-draft-alternative` (`=_`
  cannot occur in quoted-printable output; constant so the Google emulator can match the exact
  MIME); `html` is one quoted-printable text/html part. Never emit a text/plain-only draft or
  unencoded long lines: Gmail web hard-wraps text/plain-only drafts at ~70 columns when a person
  sends them, and Gmail rewraps long 7bit/8bit lines. Changing the draft MIME updates
  `gmail-draft-lifecycle.ts`, the emulator's copied draft MIME
  (`packages/emulators/src/google/gmail.ts` and `packages/emulators/test/google.test.ts`), and the
  Google emulator latitude bullet's four copies (emulators `AGENTS.md`, `src/google.ts` header,
  `README.md`, `apps/docs/content/docs/api-reference/emulators.mdx`) together. Gmail web still
  regenerates and wraps the text/plain alternative of a sent message; only the HTML keeps paragraphs
  whole.
- Reply drafts answer the sender only (Reply-To, else From) on Gmail, Outlook and Fastmail. Replying
  to everyone is an explicit input named `replyAll` (today Gmail only; use the same name elsewhere).
  Gmail derives recipients in `replyRecipients`, shared by the action and `replyGmailDraftStreamed`,
  and reports them as the output's `to`/`cc`; `test/gmail-draft-reply-recipients.test.ts` runs every
  recipient and failure case through both. Read address headers only through
  `src/google/gmail-addresses.ts`: a name may hold an address, a comma or a quote. Decode an
  accepted draft write's answer after the submit step, so an unreadable one stays an unknown
  outcome.
- Gmail draft attachments (`attachments` on `draft_compose`/`draft_update`/`draft_reply`,
  `GmailDraftAttachment` `{ filename, mimeType, contentBase64 }`, at most 10, 25 MiB decoded total,
  35 MiB decoded MIME): with a non-empty list the body MIME is 7-bit `multipart/mixed` under the
  constant `=_yolk-draft-mixed` (body entity first, then base64 parts, RFC 2047 `name` / RFC 2231
  `filename*`), written by one never-retried `uploadType=multipart` request to
  `upload/gmail/v1/users/me/drafts[/{id}]` (POST create, PUT update; `gmailMultipartUploadBody`,
  shared with `gmail.send_message`). Unlike send (arbitrary decoded bytes), draft MIME is
  connector-written text, so raw non-ASCII header text (an unencoded address) still uploads: the
  port's UTF-8 string encoding yields the bytes `raw` would carry. Without attachments (absent or
  empty) drafts stay byte-for-byte on the JSON endpoint, so the draft conformance fixture and
  emulator are unaffected; no conformance case or emulator route covers the upload yet (adding one
  needs an emulator route, a pending evidence entry, and an owner-approved live run). Attachment
  fields are rechecked from plain fields in `execute` (Class instances are not revalidated on the
  typed path) before credentials; oversize is `validation_failed`
  `{ outcome: 'rejected', retryable: false, reason: 'too_large' }` before credentials and any
  request (replies: body MIME before any request, whole MIME after the original-message reads,
  before the write). Attachment content is never decoded: canonical base64 is only rewrapped.
- Downloaded attachment content (`GmailAttachmentBase64Url`/`GmailAttachmentBase64`,
  `EmailAttachmentBase64`, Outlook `contentBytes`) is a plain `Schema.String`: whoever decodes the
  bytes validates them. Never pattern-check multi-megabyte base64 with a grouped regex
  (`Schema.isPattern`, `Schema.isBase64`): V8 overflows its regexp stack somewhere past ~3.7–4.4M
  characters (~3 MB decoded; it varies with the environment). Decode binary strings with
  `binaryStringToBytes` (`base64-internal.ts`), never `Uint8Array.from(binary, mapFn)` (~0.7 GB for
  20 MiB).
- Gmail MIME discovery omits malformed optional attachment sizes; present sizes are nonnegative
  integers, including zero. This best-effort normalization must not throw on bad optional size
  metadata.
- Gmail attachment discovery is metadata-only through `gmail.get_thread` or single-message
  `gmail.list_attachments`; neither exposes MIME-part content. `gmail.get_attachment` requires an
  `attachmentId`, preserves Gmail's base64url `data` unchecked (the decoder validates it), and adds
  standard-base64 `contentBase64` (optional caller-supplied `filename`/`mimeType` are echoed
  unverified and name the agent-tool file); inline parts without an attachment ID remain
  non-retrievable.
- Gmail label lifecycle (`create`/`get`/`update`/`delete`) reuses the existing `gmail.modify` slot
  for mutations and the readonly slot for reads; renames go through PATCH and require at least one
  updatable field. Deletes answer 204 with an empty body, so return typed output without JSON
  decoding; reject dot-only IDs before URL construction. `gmail.draft_delete` likewise treats any
  2xx as deleted without JSON decoding (Gmail answers 204 with an empty body) and returns
  `{ id, deleted: true }`; `gmail.delete_permanently`, `calendar.delete_event`, and
  `drive.delete_file` never decode their empty answers either.
- Gmail reports `isRead` from `UNREAD` and `isFlagged` from `STARRED` only when `labelIds` are
  present (empty means read/unflagged; omitted means unknown; provider lookalikes are ignored) on
  `get_message`, thread messages, and `set_read` output. `gmail.search`/`gmail.list` accept optional
  `isRead`/`isFlagged` booleans composed into one grouped `q` value. Explicit `gmail.set_read` plus
  batch `batch_set_read`/`batch_set_starred`/`batch_modify_labels`/`batch_trash`/`batch_untrash` use
  individually addressed sequential requests (never bulk endpoints) with complete per-ID outcomes,
  exact counts, sanitized codes, and stop-after-auth/throttle/transport/5xx semantics; label deltas
  dedupe with removal winning and cap at 100 entries each. `gmail.delete_permanently` is
  destructive, issues individual `DELETE` requests (only 204 confirms success), and requires the
  opt-in `GoogleGmailFullMailOAuthCredentialSlot` (`https://mail.google.com/`), which stays out of
  the combined slot. Permanent Gmail deletion is immediate and claims no backup erasure.
- Outlook messages report `isFlagged` normalized from Graph `flag.flagStatus` (`flagged` true;
  `notFlagged`/`complete` false; otherwise unknown) wherever `flag` is selected, and
  `outlook.list_messages` accepts optional `isRead`/`isFlagged` booleans composed into `$filter`
  with grouped raw filters; fresh typed filters cannot combine with `nextLink`. Explicit batch
  actions (`batch_set_read`, `batch_set_flag`, `batch_move`, `batch_trash`, `batch_untrash`,
  `batch_modify_categories`, `delete_permanently`) use Graph JSON batching (`mail-batch.ts`: at most
  20 subrequests per sequential envelope, unique correlation IDs, per-subrequest immutable-ID
  preference, outer auth only, responses matched by correlation ID) with the same per-ID
  outcome/count/code contract. Move-shaped results require provider-returned message identity and
  actual `parentFolderId`; category reads that fail leave that message `not_attempted` instead of
  erasing categories. `permanentDelete` moves items into Recoverable Items/Purges, so
  retention/holds may still preserve them. Gmail labels, Outlook flags/folders/categories, and IMAP
  flags/keywords/folders are provider-native models that must never be presented as identical.
  Fastmail `modify_labels` adds or removes JMAP mailbox memberships; its label IDs are mailbox IDs.
- `gmail.get_thread` is a bounded normalized boundary: require an explicit format, decode message
  text with plain text preferred over HTML (base64url only: Gmail answers `format=full` `body.data`
  already transfer-decoded, so a part's `Content-Transfer-Encoding` is never applied again; verified
  live 2026-10-05), retain selected headers and attachment metadata, and never expose raw MIME or
  attachment content. Text/nested attachment parts must not enter the message body. `Content-ID` or
  an inline disposition alone must not stop traversal of a `multipart/*` container.
- `gmail.list_threads` reuses `GmailListInput` fields (`GmailListThreadsInput`) and
  `composeGmailQuery`, decodes its page (`GmailListThreadsOutput`; never `GmailUnknownOutput`), and
  uses the readonly slot. `metadataHeaders` on `gmail.get_message`/`gmail.get_thread`
  (`GmailMetadataHeaders`, 1-50 RFC 5322 names) is sent as repeated query params and is valid only
  with `format: 'metadata'`: the input Classes wrap a Struct `.check` so decode and `make` both
  reject other combinations (so an `executeTyped` caller cannot build one). With a selection,
  `get_thread` keeps exactly the selected headers (case-insensitive) instead of its default
  allowlist; omitted, nothing changes.
- Agent adapters require a host-provided Effect layer for connector dependencies; adapters must not
  construct HTTP or credential services themselves.

## Host-only file transfers

- New byte APIs reuse existing provider subpaths, never action arrays/agent serialization. Keep
  existing GET-only `ConnectorBinaryHttpClient`, Dropbox/OneDrive download signatures/errors, base64
  attachment actions, and R2 presigner compatible.
- Streamed downloads (`streamDropboxFile`, `streamOneDriveItem`, `streamGoogleDriveFile`,
  `streamGoogleDriveExport`, `streamTodoistAttachment`, `streamGmailAttachment`,
  `streamFastmailBlob`, `streamFastmailFile`, `streamFastmailAttachment`, `streamOutlookAttachment`,
  `streamNotionFile`, `streamTelegramFile`, `streamFortnoxInvoicePreview`,
  `streamFortnoxOfferPreview`, `streamFortnoxArchiveFile`, `streamFortnoxInboxFile`,
  `streamEmailAttachment` over the host's optional `EmailClient.streamAttachmentBytes`) share each
  buffered twin's validation, metadata and request code (one internal resolve step per provider;
  change both paths there) and open content only through `withOpenedBinary` in
  `transfer-internal.ts`: each request (every redirect hop) runs in a child scope that closes at
  once for a `Bytes` answer or any failure before the body, so a chain holds one connection; it uses
  `stream` when the host has it, else one `request` chunk, refuses a declared length over `maxBytes`
  before reading and a ranged 200, and ignores a declared length on an encoded body
  (`Content-Encoding` not `identity`: `fetch` keeps the compressed `Content-Length`). The body is
  reachable only through `checkedStream`, which counts it once against `maxBytes` and the expected
  length (the provider size when it is a byte length, else the declared one) and fails
  `partial_content` otherwise; OneDrive passes no size (Graph metadata is no byte snapshot, as in
  the buffered twin). Never let a stream complete short. Pre-authorized links
  (`getDropboxTemporaryLink`, `getOneDriveDownloadUrl`) are secrets: return them only as `Redacted`,
  never in errors, with a conservative `expiresAt` (request time plus the documented lifetime, an
  upper bound, minus `connectorLinkExpiryMarginMs`); only a public-HTTPS syntax screen runs in the
  SDK; no SDK helper fetches a link (owner decision, #439). Reuse caches key on provider revisions
  in `source` (Dropbox `rev`, OneDrive `eTag`/`cTag`, Drive `version`/`headRevisionId`), not content
  hashes. `exportGoogleDriveText` picks the format from `googleDriveTextExportTypes` by source type
  (Docs as Markdown) and refuses every other type (blobs included) before content.
  `streamGmailAttachment` decodes the JSON's base64url `data` as it streams
  (`json-base64-stream-internal.ts`: a top-level object scanner, base64url only and unescaped, fatal
  UTF-8 for the other fields; every byte but `data`'s base64 counts against `maxMetadataBytes`
  (`response_too_large`, as the twin); the request bound is `jsonBase64MaxBodyBytes`; a `size`
  before `data` is checked before any byte and caps the decoding (`invalid_metadata` past it), after
  `data` at the end), so no step holds the JSON, its base64 or the file; the request
  (`gmailAttachmentRequest`) is the twin's but for that bound. Fortnox downloads share
  `fortnoxRequest` and a `FortnoxDownloadTarget` per helper (`fortnoxTarget`, `offerPreviewTarget`,
  `inboxFileTarget`); previews check the PDF magic as the body streams (`streamFortnoxBytes`).
  Without a provider size or declared length a clean early end cannot be caught (the host port's
  job, as for the buffered twins). `test/download-streams.test.ts` is the contract suite: every
  streamed helper must answer what its buffered twin answers over a streaming and a request-only
  host.
- `ConnectorFileTransferBudget` is trusted host configuration. Validate runtime
  envelopes/IDs/bytes/budgets before credentials/network; handle cross-realm Uint8Arrays. Host
  streaming/header/cancellation/DNS/socket/TLS enforcement remains essential; syntax and post-buffer
  checks prove none of it. Never log provider URLs (especially Telegram tokens), credentials or byte
  bodies. No automatic write retry; ambiguous outcomes need reconciliation.
- `addOutlookAttachment` is a host-only draft attachment write, not an action, requiring
  `CredentialResolver | ConnectorHttpClient`: Outlook write-slot/mailbox guards, <3 MiB single Graph
  `fileAttachment` POST, 3-150 MiB `createUploadSession` plus sequential 12x320 KiB ranges with
  exact `nextExpectedRanges` progression and a final 201 `Location` ID. Both authenticated Graph
  JSON POSTs use the string `ConnectorHttpClient` (ASCII-only JSON body, Outlook draft headers,
  manual redirects, omitted credentials) with `checkResponse` status codes, success-body byte bounds
  (error bodies are never read, so statuses survive unless the adapter itself fails) and code-only
  `transport_failed`; only session ranges/cancellation use
  `ConnectorBinaryWriteHttpClient.uploadSession`, read via `Effect.serviceOption` so small files
  need no binary write port. Allowlist
  `https://outlook.office.com/api/{v1.0,v2.0,gv1.0,beta}/.../AttachmentSessions('...')` before any
  contact; cancel the session (best effort, lazily built) on every later failure or interruption. A
  200/201 POST or final 201 without a readable ID is still success without `attachmentId`. Never
  sends the draft. The string adapter must never log, trace or persist these Graph bodies (file
  content, token-bearing `uploadUrl`).
- Dropbox raw create/update are strict add/revision modes with `strict_conflict:true`,
  `autorename:false`; OneDrive create uses conflictBehavior=fail, update requires explicit
  acknowledgeOverwrite and is unconditional, NOT CAS. Provider single-request caps are conservative
  150MB/250MB; oversized uploads need sessions, not silent truncation/fallback. R2 requires atomic
  absent/concrete ETag conditions through `R2ObjectClient`; never HEAD-then-PUT or extend
  conditional guarantees to multipart.
- Drive download/export uses drive.file by default, explicit host-only drive.readonly opt-in.
  Metadata-only scopes do not authorize bytes. Validate resource keys, caller-specific canDownload
  and source/export compatibility; role flags alone do not prove caller restrictions. Reject
  blob-mode native docs/folders/shortcuts; exports max10MB, no Vids long-running API. Content
  restrictions still apply at the provider request.
- Fortnox file discovery filters supplierinvoicenumber by GivenNumber, uses connectfile, and
  requires pagination metadata. Preview uses GET /invoices/{DocumentNumber}/preview (not /print;
  does not mark Sent), archive uses GET /archive/{id}. invoice/connectfile/archive scopes grant read
  AND write; new file slots are opt-in, not added to existing combined consent. Preview is generated
  PDF; archive OpenAPI modeling is imperfect. Offer preview uses GET
  /offers/{DocumentNumber}/preview with the `offer` slot. Inbox download (GET /inbox/{Id}) refuses
  `root` and static folder ids (they answer folder JSON); inbox upload is one never-retried
  multipart POST (`file` field, `folderid` query, boundary absent from the bytes) through
  `ConnectorBinaryWriteHttpClient`, capped at `fortnoxInboxUploadMaxBytes` (50 MiB, not a documented
  Fortnox limit), verifying the returned `Size`. Archive upload (`uploadFortnoxArchiveFile`) is the
  same POST to `/archive` (`?folderid=` optional; root otherwise) with the `archive` slot and
  `fortnoxArchiveUploadMaxBytes`.
- Notion file objects require trusted host URL policy; external opt-in; no bearer forwarded, no
  file_upload-ID download. Refresh expired URLs by owning page/block/property. New downloads reject
  redirects except Todoist's known-host five-hop loop (no reauth); existing OneDrive behavior stays
  unchanged.
- Gmail byte helper consumes bounded JSON/base64url through binary port and validates the base64url
  alphabet, padding, decoded size and cap; unused pad bits are accepted (no re-encode comparison).
  Outlook checks discriminator before /$value, permits encoded opaque Graph IDs including slash,
  preserves immutable IDs/shared/application guards, rejects item/reference. Optional
  EmailClient.getAttachmentBytes reuses incoming guards/auth, bounds raw decoded bytes, preserves
  adapters and no base64 roundtrip; host preserves IMAP flags, releases MIME streams and bounds POP3
  full-message fetches.
- Telegram hosted getFile/download only, <=20MB, strict relative path, no local filesystem, no
  fabricated original filename/MIME. Todoist comments expose metadata without attachment URLs; host
  attachment read by commentId allows files.todoist.com auth only on first content request, known
  CDNs unauthenticated, validated 301/302/303/307/308 redirects only.
- GitHub host-only helpers stay out of `GithubConnector.actions`: `createGithubAppInstallationToken`
  signs an RS256 App JWT with WebCrypto only (PKCS#8 or PKCS#1 wrapped in code, literal `\n`
  normalized, iat now-60, exp now+540) and returns `{ token, expiresAt }` without caching; errors
  are code-only `GithubAppTokenError`. `uploadGithubAttachment` uses the undocumented, unstable
  `uploads.github.com/user-attachments/assets` endpoint through `ConnectorBinaryWriteHttpClient`
  with the optional `github.upload_token` user token (installation `ghs_` tokens are rejected before
  network; GitHub 404s them), image/video allowlist, 10 MB/100 MB caps that hosts may only lower,
  and strict `github.com/user-attachments/` URL validation before building markdown.
- Afloat/Figma file operations reuse dynamically discovered remote MCP contracts, not duplicate
  wrappers. Afloat one-hour grants and receipt/logo intent completion, Figma asset
  download/upload/design editing are documented in the file guide; no whole .fig file claim or claim
  that write-capable MCP tools are read-only.
