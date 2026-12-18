import * as ts from '@typescript/typescript6'

export type Entry = { readonly specifier: string; readonly file: string }

// Put both revisions in one checker so assignability uses the same standard library and
// installed dependencies. Compare consumers' old inputs and new outputs, not printed types.
export const compareApi = (before: readonly Entry[], after: readonly Entry[]) => {
  const program = ts.createProgram(
    [...before, ...after].map(entry => entry.file),
    {
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      strict: true,
      skipLibCheck: true,
      allowImportingTsExtensions: true,
      noEmit: true,
      types: []
    }
  )

  const checker = program.getTypeChecker()

  const printer = ts.createPrinter({ removeComments: true })

  const declaration = (node: ts.Declaration) => {
    // Compare the public method signatures, excluding bodies and private implementation.
    if (ts.isClassDeclaration(node))
      return node.members
        .flatMap(member => {
          if (
            ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Private ||
            (member.name && ts.isPrivateIdentifier(member.name))
          )
            return []

          if (
            ts.isMethodDeclaration(member) ||
            ts.isConstructorDeclaration(member) ||
            ts.isGetAccessorDeclaration(member) ||
            ts.isSetAccessorDeclaration(member)
          ) {
            const method = checker.getSignatureFromDeclaration(member)

            if (method)
              return [
                `${member.kind}:${ts.getCombinedModifierFlags(member)}:${member.name?.getText() ?? 'constructor'}:${checker.signatureToString(method, member, ts.TypeFormatFlags.NoTruncation)}`
              ]
          }

          return [printer.printNode(ts.EmitHint.Unspecified, member, node.getSourceFile())]
        })
        .join('\n')

    return printer.printNode(ts.EmitHint.Unspecified, node, node.getSourceFile())
  }

  // Two copies of a private class, unique symbol or uninstantiated generic can compare
  // unequal even on the same commit. For these, require a declaration/signature change too.
  const signature = (symbol: ts.Symbol, type: ts.Type) =>
    [
      checker.typeToString(
        type,
        symbol.declarations?.[0],
        ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.InTypeAlias
      ),
      ...(symbol.declarations?.map(declaration) ?? [])
    ]
      .join('\n')
      .replaceAll(/\/node_modules\/\.api-[^/]+\//g, '/')

  const exportsOf = (entry: Entry) => {
    const source = program.getSourceFile(entry.file)
    const entrySymbol = source && checker.getSymbolAtLocation(source)

    if (!entrySymbol) throw new Error(`Cannot resolve ${entry.specifier}: ${entry.file}`)

    return new Map(
      checker.getExportsOfModule(entrySymbol).map(symbol => {
        const alias = (symbol.flags & ts.SymbolFlags.Alias) !== 0
        const target = alias ? checker.getAliasedSymbol(symbol) : symbol

        const typeOnly =
          alias &&
          symbol.declarations?.some(declaration => ts.isTypeOnlyExportDeclaration(declaration))

        return [
          symbol.name,
          {
            target,
            value:
              !typeOnly && (target.flags & ts.SymbolFlags.Value) !== 0
                ? checker.getTypeOfSymbol(target)
                : undefined,
            type:
              (target.flags & ts.SymbolFlags.Type) !== 0
                ? checker.getDeclaredTypeOfSymbol(target)
                : undefined
          }
        ]
      })
    )
  }

  // Method parameters stay bivariant even in strict mode. Each old call must still have
  // an overload accepting its arguments. Compare normalized signatures for nominal copies.
  const narrowsMethod = (previous: ts.Symbol, current: ts.Symbol) => {
    if (!(previous.flags & ts.SymbolFlags.Method)) return false

    // Both revisions instantiate methods inherited from the same installed library (e.g.
    // Effect Schema). Their anonymous generic parameters have distinct checker identities.
    // Leave those shared declarations to the enclosing type's assignability check.
    if (
      previous.declarations?.length &&
      previous.declarations.every(node => current.declarations?.includes(node))
    )
      return false

    const calls = (symbol: ts.Symbol) =>
      checker.getNonNullableType(checker.getTypeOfSymbol(symbol)).getCallSignatures()

    const next = calls(current)

    return calls(previous).some(
      old =>
        !next.some(candidate =>
          old.parameters.every((parameter, index) => {
            const replacement = candidate.parameters[index]

            if (!replacement) return false
            const input = checker.getTypeOfSymbol(parameter)
            const accepted = checker.getTypeOfSymbol(replacement)

            return (
              checker.isTypeAssignableTo(input, accepted) ||
              signature(parameter, input) === signature(replacement, accepted)
            )
          })
        )
    )
  }

  // Structural assignability permits losing optional members, breaking reads and literal inputs.
  const losesMember = (old: ts.Type, current: ts.Type) =>
    checker.getPropertiesOfType(old).some(property => {
      if (property.name.startsWith('__@') || property.name.startsWith('__#')) return false

      if (
        property.declarations?.some(
          node => ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Private
        )
      )
        return false

      const replacement = checker.getPropertyOfType(current, property.name)

      return !replacement || narrowsMethod(property, replacement)
    })

  const failures: string[] = []
  const current = new Map(after.map(entry => [entry.specifier, entry]))

  for (const entry of before) {
    const next = current.get(entry.specifier)

    if (!next) {
      failures.push(`Removed subpath: ${entry.specifier}`)
      continue
    }

    const available = exportsOf(next)

    for (const [name, old] of exportsOf(entry)) {
      const label = `${entry.specifier}: ${name}`
      const replacement = available.get(name)

      if (!replacement) failures.push(`Removed export: ${label}`)
      else {
        if (
          old.value &&
          (!replacement.value ||
            losesMember(old.value, replacement.value) ||
            (!checker.isTypeAssignableTo(replacement.value, old.value) &&
              signature(old.target, old.value) !==
                signature(replacement.target, replacement.value)))
        )
          failures.push(`Incompatible value: ${label}`)

        if (
          old.type &&
          (!replacement.type ||
            losesMember(old.type, replacement.type) ||
            ((!checker.isTypeAssignableTo(old.type, replacement.type) ||
              !checker.isTypeAssignableTo(replacement.type, old.type)) &&
              signature(old.target, old.type) !== signature(replacement.target, replacement.type)))
        )
          failures.push(`Incompatible type: ${label}`)
      }
    }
  }

  return failures
}
