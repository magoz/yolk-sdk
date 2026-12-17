// Each package owns one bullet in Public Shape. A sibling's identical relative subpath
// (e.g. ./github) or a mention in the dependency rules cannot satisfy this check.
export const subpathFailures = (
  name: string,
  keys: readonly string[],
  architecture: string,
  readme: string,
  reference: string
) => {
  const section = architecture
    .split(/^## Public Shape$/m)[1]
    ?.split(/^## /m)[0]
    ?.split(/(?=^- `@yolk-sdk\/[^/`]+` )/m)
    .find(bullet => bullet.startsWith(`- \`${name}\``))

  if (!section) return [`${name}: missing architecture catalog entry`]

  return keys.flatMap(key => {
    if (key === './package.json' || key === '.') return []
    const specifier = `\`${name}${key.slice(1)}\``
    const missing: string[] = []

    if (!section.includes(specifier) && !section.includes(`\`${key}\``))
      missing.push('architecture')

    if (!readme.includes(specifier)) missing.push('README')

    if (!reference.includes(specifier)) missing.push('API reference')

    return missing.map(doc => `${specifier} missing from ${doc}`)
  })
}

export const referencePage = (name: string) => {
  switch (name) {
    case '@yolk-sdk/agent':
      return 'agent'
    case '@yolk-sdk/conformance':
      return 'conformance'
    case '@yolk-sdk/emulators':
      return 'emulators'
    case '@yolk-sdk/harness':
      return 'harness'
    case '@yolk-sdk/vercel-workflows':
      return 'workflows'
    default:
      return 'integrations'
  }
}
