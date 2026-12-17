import * as Schema from 'effect/Schema'
import * as SchemaAST from 'effect/SchemaAST'
import * as SchemaParser from 'effect/SchemaParser'
import * as SchemaTransformation from 'effect/SchemaTransformation'

// Parse options are call-scoped in Effect 4, not schema annotations. Closed write inputs reject
// unknown keys instead of stripping them, so a request is never silently sent without a field the
// caller supplied. Take fields, not a Class: `Schema.toType` (used by `executeTyped`) accepts an
// existing Class instance without checking its keys, so the closed member must be a Struct.
export const closedInput = <Fields extends Schema.Struct.Fields>(fields: Fields) =>
  Schema.declareConstructor<Schema.Struct<Fields>['Type'], Schema.Struct<Fields>['Encoded']>()(
    [Schema.Struct(fields)],
    ([member]) =>
      (input, _ast, options) =>
        SchemaParser.decodeUnknownEffect(member, { ...options, onExcessProperty: 'error' })(input),
    {
      toCodecJson: ([member]) => new SchemaAST.Link(member.ast, SchemaTransformation.passthrough())
    }
  )
