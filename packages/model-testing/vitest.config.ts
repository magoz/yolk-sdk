import { configDefaults, defineConfig } from 'vitest/config'
import { checkerTestExclude } from './src/everystate.ts'

export default defineConfig({
  test: {
    // Under `EVERYSTATE_TESTS=skip` (the publish job that holds the npm OIDC token) the
    // `*.checker.test.ts` files are left out when files are collected, so nothing they import runs
    // everystate there (ADR 0017, "Where the checker runs").
    exclude: [...configDefaults.exclude, ...checkerTestExclude(process.env)]
  }
})
