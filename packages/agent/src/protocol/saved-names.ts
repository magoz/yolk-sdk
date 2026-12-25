import { SchemaTransformation } from 'effect'
import * as Schema from 'effect/Schema'

/**
 * A `_tag` saved under another name than code uses (ADR 0026). Rename a field the same way with
 * `Schema.encodeKeys({ name: 'savedName' })` on the struct.
 */
export const savedTag = <const Name extends string, const Saved extends string>(
  name: Name,
  saved: Saved
) =>
  Schema.Literal(saved).pipe(
    Schema.decodeTo(
      Schema.tag(name),
      SchemaTransformation.transform({ decode: () => name, encode: () => saved })
    )
  )
