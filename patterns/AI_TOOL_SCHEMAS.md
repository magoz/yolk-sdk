# AI Tool Schemas

Provider-facing JSON Schema conventions for agent/tool definitions.

## Representation admission

`ToolDef.parameters` uses protocol `ToolJsonSchema`: boolean or plain JSON object, with finite JSON
values, dense ordinary arrays, and enumerable own data keys. Decode/construction preserve identity;
accessors are rejected unread, as are exotic prototypes, hidden/symbol keys and cycles.
Null-prototype objects and DAG aliases are legal. This is not meta-schema validation and does not
change opaque tool arguments/results or HITL contracts. Provider requirements below are stricter
than this shared representation. MCP tools/list accepts the object arm only and maps decode failure
to typed validation errors. Background envelopes preserve boolean schemas as their arguments schema.

## Output schemas and exposure

- `ToolDef.outputSchema` (from `makeTool({ output })`, connector action `outputSchema`, or MCP
  `outputSchema`) uses the same `ToolJsonSchema` representation and the same lowering as
  `parameters`, omitted-null marker included (see Tool arguments). Provider adapters never send it,
  so provider rules below do not apply to it; it is the type code mode scripts receive.
- Typed tool results ([ADR 0013](../docs/adr/0013-typed-tool-results.md)): a `makeTool` with
  `output` returns `{ output }` and Yolk encodes it with `Schema.toCodecJson(output)` into
  `structuredContent` (a value that does not encode is an `execution` `ToolError`). File fields are
  `ToolFile` (`FileRef | FileUnavailable` in the encoding, `$defs` `FileRef`/`FileUnavailable`).
  Error results (`isError`) keep their own structured content (see `packages/agent/AGENTS.md`).
- `callableBy: 'codemode'` definitions are not provider-facing at all; the loop and realtime
  builders filter them with `providerToolDefs` before any adapter lowers schemas.

## Effect Schema checks

- Write `Schema.isPattern` regexes with the `u` flag. Effect 4 exports `pattern` to JSON Schema only
  when the regex flags are `u`, optionally with `d`, `g` or `y`; it silently omits every other
  pattern from the tool schema, including `v`-mode regexes and `u` combined with `i`, `m` or `s`.
  Adding `u` can change what a negated class or surrogate range accepts; keep runtime acceptance
  identical.
- Effect 4 exports string `Schema.isMinLength(n)` and the minimum of `Schema.isBetweenLength` as
  `minLength: ceil(n / 2)` code points (`n >= 2`). Runtime checks are unchanged; do not rely on
  exact advertised string minimums.

## OpenAI-compatible function parameters

- Tool parameter JSON Schema sent to OpenAI-compatible providers must have root
  `{ "type": "object" }`.
- Do not send top-level `$ref` as the function `parameters` schema. Some providers reject it even
  when `$defs` contains the target definition.
- When deriving from Effect Schema, dereference/inline a local root `$ref` before sending the schema
  to providers.
- Preserve nested `$defs` for referenced child schemas after root inlining.

## Anthropic tool input schemas

- Anthropic `input_schema` must have root `{ "type": "object" }`.
- Do not send `anyOf`, `oneOf`, `allOf`, or tuple-only `prefixItems`; Anthropic rejects schemas
  containing these constructs on Claude subscription OAuth requests.
- Flatten root and nested combinators into object/property schemas with merged `properties`,
  `required`, and `$defs`.
- Merge repeated `allOf` object fields structurally. Preserve combined `properties`, `required`, and
  `$defs`; keep other keywords valid with right-biased replacement instead of manufacturing
  object-valued combinators for scalar keywords.
- Provider-facing normalization may widen constraints that cannot be represented without
  combinators. Tool execution still validates calls against the original Effect Schema, decoded
  through its JSON codec (see Tool arguments).
- An optional param (`Schema.optional(X)`) reaches Claude as normalized `X` in compatibility mode.
  Its advertised `anyOf [X, null]` is the same JSON as `Schema.optionalKey(Schema.NullOr(X))` or a
  third-party MCP `Optional[X] = None`, whose `null` may mean "clear", so only the JSON codec's own
  null carries the omitted-null marker (see Tool arguments). On a property its object does not
  require, marked null members of the outermost `anyOf`/`oneOf` are dropped before flattening,
  because that `null` decodes as "not sent". A named optional schema
  (`Schema.optional(X).annotate({ identifier })`) is a `$ref` to a root `$defs` union; an optional
  property gets a stripped copy of that definition inline (single-token local `$ref`, once per
  path), and the shared definition, which a required property may also use, is never edited. Root
  union variants are normalized this way before their properties merge, so `timezone: string` in one
  variant and optional `timezone` in another merge to `string`; genuinely different types still
  merge to `{}`. Unmarked nulls keep their meaning and stay widened (`{}` when members disagree), as
  before: `Schema.optionalKey(Schema.NullOr(X))`, the unmarked `null` member of
  `Schema.optional(Schema.NullOr(X))`, required `Schema.NullOr(X)`, array items, and third-party
  raw/MCP `anyOf [X, null]`; for a meaningful `null`, use `Schema.optional(Schema.NullOr(X))` and
  describe it (below). The marker itself is removed from the request. A one-member union becomes its
  member with wrapper keys (`description`) on top. Other unions keep only allowlisted keys with
  identical values in every member (`commonVariantFields`); put meaning the model needs, such as
  what a meaningful `null` does, in the tool description, which Anthropic receives unchanged (see
  the Google Calendar `sendUpdates` actions).

## Tool arguments

Policy: accept exactly what the model was shown. Normalize what is unambiguous (`null` means "not
sent"); reject what would otherwise be silently lost (an unknown key the model believes it set) with
a precise, model-visible validation error the model can correct.

- Before recording a completed DeepSeek Chat Completions call, the provider decodes one layer of
  quoted JSON only for declared fields limited to objects, arrays and optionally `null`. See
  [agent guidance](../packages/agent/AGENTS.md) for model IDs. Tool validation stays strict.
  `makeTool` adds a native JSON hint for rejected container strings without repeating the value,
  including after custom messages.

- `ToolDef.parameters` from `makeTool`/`toolJsonSchemaFromSchema` describes the schema's canonical
  JSON codec (`Schema.toJsonSchemaDocument`), which encodes `undefined` as `null`: every
  `Schema.optional(X)` is advertised as `X | null`. Models, especially strict-mode providers, send
  that `null` for unused optional fields. Lowering marks that codec-added member as
  `{ type: 'null', $comment: toolJsonSchemaOmittedNullComment }`: the JSON is otherwise identical to
  `Schema.optionalKey(Schema.NullOr(X))`, and only the AST (an `Undefined` encoded to `Null`) tells
  them apart, so `packages/agent/src/tools/omitted-null.ts` walks the codec AST and its
  `SchemaRepresentation` in lockstep, leaving anything that does not line up unmarked. The lowering
  equals `Schema.toJsonSchemaDocument` plus these markers (schema-authored `$comment` annotations
  are not emitted; `packages/agent/test/tools/tool-json-schema-lowering.test.ts` pins the parity).
  The value `'yolk:null-means-omitted'` (`yolk:` namespace) is a stable wire contract: it travels in
  `ToolDef.parameters`, persisted definitions, and MCP listings, so never change it. `$comment` is a
  standard annotation keyword, so validators and `omitNullOptionalToolArguments` ignore it. Only
  Claude compatibility consumes it; every other provider adapter in `@yolk-sdk/agent`
  (OpenAI-compatible chat, Responses, Anthropic Messages without compatibility, OpenAI Realtime,
  including the exported `openAiRealtimeToolParameters`) removes it with the internal
  `withoutToolJsonSchemaOmittedNullMarker` (`protocol/tool-json-schema-marker.ts`) before sending,
  so their request bodies are unchanged; a new in-package adapter must do the same. The helper
  treats author-named maps (`properties`, `patternProperties`, `$defs`, `definitions`,
  `dependentSchemas`, legacy `dependencies`) as names, never as keywords. `outputSchema` carries the
  marker too, accurately: results are `Schema.toCodecJson(output)` encodings, where `undefined`
  becomes `null`; code mode's rendered declarations never show it. HITL response schemas
  (`makeInputTool`, `makeInteractionTool`, plan review descriptors) are lowered without it
  (`responseJsonSchemaFromSchema`): user responses decode with the type-side schema, which rejects
  that `null`, so the marker would be false there, and those descriptors go to UI clients, not
  models. Third-party raw/MCP schemas do not carry it. Tools served by the `@yolk-sdk/mcp` server do
  (it lists `ToolDef.parameters`), and honouring it is correct there because that server decodes
  calls through the same codec.
- Model-produced call arguments therefore decode with `Schema.toCodecJson(parameters)`, never the
  type-side schema: `makeTool` `validate`/`execute`, `makeInteractionTool`/`makeInputTool` call
  params, and the loop-owned `question` decode. `null` on `Schema.optional(X)` means absent (and
  `withDecodingDefault` applies); `Schema.optional(Schema.NullOr(X))` keeps a meaningful `null`;
  required non-nullable fields still reject `null`.
- Objects are advertised closed (`additionalProperties: false`), so argument decoding uses
  `onExcessProperty: 'error'`: unknown keys at any depth are validation errors, never silently
  stripped (which would let a model believe it set, say, a filter or a start time that was ignored).
  This also selects the union member that declares every sent key, and it reaches through
  declarations whose JSON codec link bypasses their own parser. Interaction/input call params
  already decoded this way. Decoding uses `errors: 'all'`, so one error reports every unknown key
  and invalid field. A root `Schema.Struct({})` is checked as "no arguments" first, because Effect
  parses an empty struct as any object; nested empty structs are not, so use `EmptyToolParams` or a
  declared struct instead.
- Validation errors must be actionable for the model. The default `makeTool` message, the loop's
  interaction/input/`question` errors, and Yolk's own `invalidParamsMessage` overrides append one
  line per object (path and allowed-key set) naming its unknown keys and listing the keys allowed
  there, plus one line per number or boolean sent as a JSON string naming the string and the literal
  to send (`withToolArgumentsErrorHint`); custom `invalidParamsMessage` callbacks should do the
  same.
- `undefined`-valued keys (in-process callers building params from optional values; never model
  JSON) count as absent, as JSON serialization would drop them.
- The JSON codec also decodes `"NaN"`/`"Infinity"`/`"-Infinity"` for bare `Schema.Number`. JSON
  arguments never carried non-finite numbers, so any non-finite number in the decoded arguments
  (including inside decoded `Map`/`Set` values, and ones produced by decoding defaults or
  transforms) is a validation error.
- Number params are `Schema.Finite` or `Schema.Int` (bounded where the provider rejects out-of-range
  values), never a bare `Schema.Number`: its lowering advertises
  `number | "NaN" | "Infinity" | "-Infinity"`, which the argument decoder then rejects, and
  providers that flatten the union lose the field description. Connector inputs are checked by
  `packages/connectors/test/agent-input-number-schema.test.ts`. Output schemas may keep bare
  numbers: results are JSON-codec encodings, where a non-finite number really is a string.
- Properties advertised as optional without `null` (`Schema.optionalKey(X)`, raw/MCP JSON Schemas)
  get one registry-level step: `resolveTools` drops a `null` there before any registration
  validates, executes, or forwards the call (`omitNullOptionalToolArguments`), guided by the
  advertised `def.parameters` (local `$ref`/`$defs`, `allOf`, discriminated `anyOf`/`oneOf`,
  arrays). It drops only a `null` the property's own declaration (in `properties` of the object, an
  `allOf` part, or the single union member that can still match) rejects; every applicable schema
  must accept a value, so one rejecting declaration means the dropped value could never have been
  accepted and no meaning is lost. OpenAPI-style `nullable: true` (common in MCP servers) counts as
  admitting `null`. Undeclared keys (including keys governed only by
  `patternProperties`/`additionalProperties`), properties required by the declaring schema,
  properties whose schema admits `null`, and ambiguous unions are untouched. A union member is
  eliminated only on certain grounds (type, primitive literal, missing required key), never by
  guessing about closed property sets. Unmodelled features fail closed: local `$ref`s resolve
  against the root `$defs` only (one JSON Pointer token, `~1`/`~0` unescaped; multi-segment or
  percent-encoded refs stay unresolved), so a document with any `$id` below its root is left
  unchanged; arrays with `prefixItems` are normalized only under 2020-12 (or no `$schema`, or the
  OpenAPI 3.1 dialect) and left unchanged otherwise; `nullable` on any `$ref` hop counts; a `$ref`
  that does not resolve to a root `$defs` entry (for example draft-07 `#/definitions/...`) is
  treated as unknown and never justifies a drop; total work per call is bounded, and once the budget
  is spent the rest of the arguments are left unchanged. A `null` on a key another union member
  declares (provider-flattened unions, e.g. Anthropic, show every member's fields) is rejected as
  unknown with a hint naming the matched member's keys; guessing "not sent" from composed JSON
  Schemas proved unsafe. Hosts dispatching registrations outside `resolveTools` call the exported
  helper themselves.
- Code mode scripts' arguments arrive the same way, as JSON (`undefined` keys absent): executors
  pass the JSON value of the script's argument and reject, inside the script, values JSON would
  silently change (non-finite numbers, `undefined` array items, functions, `Map`/`Set`, ...) instead
  of coercing them (`packages/codemode/AGENTS.md`).
- Only argument boundaries use this: user-submitted input/interaction responses, tool results, and
  persisted data keep their own decoders.
- Prefer `Schema.optional(X)` for optional tool params; use `Schema.optional(Schema.NullOr(X))` only
  when `null` means something different from omission.

## Tests

- Add regression coverage at the tool registry boundary, not each provider adapter.
- Assert provider-facing `ToolDef.parameters` for object tools match `{ type: "object" }` at the
  root.
- Add property coverage for schema families used by tools: empty params, empty structs,
  required/optional fields, nested structs, arrays, literals, records, unions, and optional nested
  fields.
- Property invariants: root is always object, root `$ref` is never provider-facing, empty structs
  never leak `anyOf`, valid params decode before execution, invalid params return model-visible
  errors before execution, `null` for every absent optional (and optional nested) field decodes
  exactly like omission per root union branch, and an unknown key is rejected, with a value or
  `null`, with a hint naming it.
- Provider request-body tests should pass registry-derived `ToolDef`s through each adapter and
  assert the final provider field stays safe (`function.parameters`, Codex `parameters`, Anthropic
  `input_schema`).
- When nested schemas emit local `$ref`s, provider-facing payloads must preserve matching `$defs`.
