// Syntax-only: read dotted and string-key access, never evaluate a computed property.
const method = member => {
  if (member.type !== 'MemberExpression') return undefined

  return member.computed ? member.property.value : member.property.name
}

export const noEffectPromiseImport = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      rejected: 'Map a rejected dynamic import to a typed error with Effect.tryPromise.'
    }
  },
  create(context) {
    if (/\.(test|spec)\.tsx?$|[/\\]testing[/\\]/.test(context.filename)) return {}

    const reported = new Set()

    return {
      ImportExpression(node) {
        for (let child = node; child.parent; child = child.parent) {
          const call = child.parent

          if (call.type !== 'CallExpression' || !call.arguments.includes(child)) continue

          if (call.callee.object?.name !== 'Effect') continue

          const name = method(call.callee)

          if (name === 'tryPromise' || reported.has(call)) return

          if (name !== 'promise') continue

          reported.add(call)
          context.report({ node: call, messageId: 'rejected' })

          return
        }
      }
    }
  }
}

export const noFixedWaitInE2e = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { wait: 'Wait for an observable event or a Playwright assertion instead of a timer.' }
  },
  create(context) {
    if (!/[/\\]e2e[/\\]|\.spec\.tsx?$/.test(context.filename)) return {}

    return {
      CallExpression(node) {
        if (method(node.callee) === 'waitForTimeout') {
          context.report({ node, messageId: 'wait' })
        }
      }
    }
  }
}
