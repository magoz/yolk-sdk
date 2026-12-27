/**
 * The `Mcp-Param-*` headers of a `2026-07-28` call against its arguments: a proxy that routes by a
 * header and the tool that reads the argument have to be told the same (MCP `2026-07-28`
 * basic/transports/streamable-http, "Schema Extension"). Effect compares them for registered tools
 * only, as it does not know the schema of a sourced one. The rules are the official server's.
 */
import { Option, Predicate, Result } from 'effect'
import type { McpSchema } from 'effect/ai'
import { Base64 } from 'effect/encoding'

const base64Header = /^=\?base64\?(.*)\?=$/

const decimal = /^-?\d+(\.\d+)?$/

const decodeHeader = (header: string) => {
  const encoded = base64Header.exec(header)?.[1]

  if (encoded === undefined) return Option.some(header)

  return Option.flatMap(Result.getSuccess(Base64.decode(encoded)), bytes =>
    Option.liftThrowable(() => new TextDecoder('utf-8', { fatal: true }).decode(bytes))()
  )
}

/** What a header can carry. Anything else, `null` and nothing included, asks for no header. */
const isPrimitive = (argument: unknown): argument is string | boolean | number =>
  Predicate.isString(argument) || Predicate.isBoolean(argument) || Number.isFinite(argument)

const says = (header: string, argument: string | boolean | number) =>
  Option.exists(decodeHeader(header), text =>
    Predicate.isNumber(argument) && decimal.test(text)
      ? Number(text) === argument
      : text === String(argument)
  )

/** The first header that is missing or says something else than its argument. */
export const mismatchedParameterHeader = (
  schema: McpSchema.ToolJson,
  args: unknown,
  headers: Readonly<Record<string, string | undefined>>
): Option.Option<string> => {
  const visit = (property: unknown, argument: unknown): Option.Option<string> => {
    if (!Predicate.isReadonlyObject(property)) return Option.none()

    const { properties, 'x-mcp-header': name } = property

    if (Predicate.isString(name) && isPrimitive(argument)) {
      const header = headers[`mcp-param-${name.toLowerCase()}`]

      if (header === undefined || !says(header, argument)) return Option.some(`Mcp-Param-${name}`)
    }

    // Only a chain of `properties` leads to an argument.
    return Predicate.isReadonlyObject(properties) && Predicate.isReadonlyObject(argument)
      ? Option.firstSomeOf(
          Object.entries(properties).map(([key, child]) =>
            visit(child, Object.hasOwn(argument, key) ? argument[key] : undefined)
          )
        )
      : Option.none()
  }

  return visit(schema, args)
}
