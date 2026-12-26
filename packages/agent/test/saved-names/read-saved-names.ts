import { readFileSync } from 'node:fs'
import { Data, Effect, Predicate } from 'effect'
import * as Schema from 'effect/Schema'
import * as SchemaAST from 'effect/SchemaAST'

/** A JSON object a package Schema saves or sends: its `_tag`, when it has one, and its keys. */
export const SavedObject = Schema.Struct({
  tag: Schema.optional(Schema.String),
  names: Schema.Array(Schema.String)
})

export const SavedNames = Schema.Struct({
  objects: Schema.Array(SavedObject),
  values: Schema.Array(Schema.String)
})

class ExportImportError extends Data.TaggedError('ExportImportError')<{
  readonly file: string
  readonly cause: unknown
}> {}

const packageRoot = new URL('../../', import.meta.url)

const PackageJson = Schema.fromJsonString(
  Schema.Struct({
    exports: Schema.Record(
      Schema.String,
      Schema.Union([Schema.String, Schema.Struct({ default: Schema.String })])
    )
  })
)

const loopWords = new Set(['turn', 'turns', 'run', 'runs', 'step', 'steps', 'round', 'rounds'])

/** Whether a name uses a word of the loop: `executionStep` and `max_steps`, not `truncated`. */
export const isLoopName = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z]+/)
    .some(word => loopWords.has(word.toLowerCase()))

const literalTag = (ast: SchemaAST.Objects) => {
  const tag = ast.propertySignatures.find(property => property.name === '_tag')?.type

  return tag !== undefined && SchemaAST.isLiteral(tag) ? String(tag.literal) : undefined
}

/** Every object and literal in the JSON form of every Schema `@yolk-sdk/agent` exports. */
export const readSavedNames = Effect.gen(function* () {
  const objects: Array<typeof SavedObject.Type> = []
  const values = new Set<string>()
  const seen = new Set<SchemaAST.AST>()

  const visit = (ast: SchemaAST.AST): void => {
    if (seen.has(ast)) return

    seen.add(ast)

    if (SchemaAST.isObjects(ast)) {
      objects.push({
        tag: literalTag(ast),
        names: ast.propertySignatures.map(property => String(property.name))
      })
      ast.propertySignatures.forEach(property => visit(property.type))
      ast.indexSignatures.forEach(signature => visit(signature.type))
    } else if (SchemaAST.isArrays(ast)) {
      ast.elements.forEach(visit)
      ast.rest.forEach(visit)
    } else if (SchemaAST.isUnion(ast)) {
      ast.types.forEach(visit)
    } else if (SchemaAST.isSuspend(ast)) {
      visit(ast.thunk())
    } else if (SchemaAST.isLiteral(ast)) {
      values.add(String(ast.literal))
    }
  }

  const packageJson = yield* Schema.decodeEffect(PackageJson)(
    readFileSync(new URL('package.json', packageRoot), 'utf8')
  )

  for (const target of Object.values(packageJson.exports)) {
    const file = Predicate.isString(target) ? target : target.default

    if (!/\.tsx?$/.test(file)) continue

    const exported: object = yield* Effect.tryPromise({
      try: () => import(new URL(file, packageRoot).href),
      catch: cause => new ExportImportError({ file, cause })
    })

    for (const value of Object.values(exported)) {
      if (Schema.isSchema(value)) visit(Schema.toEncoded(Schema.toCodecJson(value)).ast)
    }
  }

  return { objects, values: [...values] }
})
