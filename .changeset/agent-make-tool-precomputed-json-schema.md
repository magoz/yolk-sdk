---
'@yolk-sdk/agent': minor
---

`makeTool` accepts `precomputedJsonSchemas`: the JSON texts of a host's build-time `toolJsonSchemaFromSchema(parameters)` / `(output)`, parsed for `def.parameters` / `def.outputSchema` instead of lowering the Effect schemas when the tool is made, so a cold isolate's registry skips the lowering. Each text is checked once: `parseToolJsonSchemaJson` (new, `@yolk-sdk/agent/protocol`) checks only the root, since `JSON.parse` yields only portable JSON, and the definition's `ToolJsonSchema` admission of that value skips its walk. A text that is not a tool JSON Schema throws. `makeToolWithJsonSchemas(lookup)` returns a `makeTool` (same overloads) that passes them for each tool its lookup answers for, given the tool's name and schemas. Calls still decode and validate with `parameters`; the host keeps each text equal to the lowering (a test), since a stale one is advertised as given.
