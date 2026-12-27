/**
 * The MCP header value encoding Effect's client applies to `mcp-name` and `Mcp-Param-*` headers
 * (`headerValue` in `effect/ai/McpClient`, not exported there): a value of visible ASCII and inner
 * spaces passes through unchanged; anything else (another byte, leading or trailing whitespace, or
 * a value already shaped like the sentinel) becomes `=?base64?<base64 of UTF-8>?=`.
 *
 * @experimental
 */

const sentinelPrefix = '=?base64?'

const sentinelSuffix = '?='

const needsBase64 = (value: string): boolean =>
  (value.startsWith(sentinelPrefix) && value.endsWith(sentinelSuffix)) ||
  value !== value.trim() ||
  Array.from(value).some(character => {
    const code = character.codePointAt(0) ?? 0

    return code < 32 || code > 126
  })

const utf8ToBase64 = (value: string): string =>
  btoa(Array.from(new TextEncoder().encode(value), byte => String.fromCodePoint(byte)).join(''))

/** The header value the client sends for `value` (see the module doc). */
export const encodeMcpParamValue = (value: string): string =>
  needsBase64(value) ? `${sentinelPrefix}${utf8ToBase64(value)}${sentinelSuffix}` : value
