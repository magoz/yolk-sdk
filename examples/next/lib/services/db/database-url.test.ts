// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { isLocalDatabaseUrl } from './database-url'

describe('isLocalDatabaseUrl', () => {
  it('takes a server on this machine as local, Neon and anything unparsable as not', () => {
    expect(
      isLocalDatabaseUrl('postgresql://postgres:postgres@127.0.0.1:49153/yolk_test_0123456789')
    ).toBe(true)
    expect(isLocalDatabaseUrl('postgresql://me@localhost:5432/app')).toBe(true)
    expect(isLocalDatabaseUrl('postgresql://me@[::1]:5432/app')).toBe(true)
    expect(isLocalDatabaseUrl('postgresql://u:p@ep-x.eu-central-1.aws.neon.tech/neondb')).toBe(
      false
    )
    expect(isLocalDatabaseUrl('not a url')).toBe(false)
  })
})
