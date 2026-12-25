import { describe, expect, it } from '@effect/vitest'
import { hostTypeErrors } from '../built-types.ts'

const host = 'node_modules/.cache/built-types/loose'

describe('hostTypeErrors', () => {
  it('keeps errors of our declarations, of the host, and without a file', () => {
    const ours = "packages/agent/dist/react/index.d.mts(7,5): error TS2694: No exported member 'X'."
    const hosts = `${host}/host.ts(1,21): error TS2307: Cannot find module '@yolk-sdk/agent'.`
    const fileless = "error TS2688: Cannot find type definition file for 'node'."

    expect(hostTypeErrors([ours, hosts, fileless].join('\n'), host)).toEqual([
      ours,
      hosts,
      fileless
    ])
  })

  it('leaves out errors of dependencies, continuation lines and listed files', () => {
    const output = [
      'node_modules/.pnpm/a@1/node_modules/a/index.d.ts(3,25): error TS7016: No declaration file.',
      '  Try `npm i --save-dev @types/b` if it exists.',
      '/repo/packages/agent/dist/index.d.mts',
      ''
    ].join('\n')

    expect(hostTypeErrors(output, host)).toEqual([])
  })
})
