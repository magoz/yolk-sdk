---
'@yolk-sdk/agent': minor
---

`makeTool` accepts `parametersJsonSchema` and `outputJsonSchema`: a host's build-time `toolJsonSchemaFromSchema(parameters)` / `(output)`, used verbatim for `def.parameters` / `def.outputSchema` instead of lowering the Effect schemas when the tool is made, so a cold isolate's registry skips the lowering. `makeToolWithJsonSchemas(lookup)` returns a `makeTool` (same overloads) that passes them for each tool its lookup finds by name. Calls still decode and validate with `parameters`; the host keeps each value equal to the lowering (a test), since a stale one is advertised as given.
