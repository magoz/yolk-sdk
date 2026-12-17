import { describe, expect, it } from '@effect/vitest'
import { loadAppEnv, type AppEnv, type EnvFileReader } from './dotenv'

const appDir = '/repo/examples/next'

const pooledUrl = 'postgresql://test@pooler.example.test/test'

const directUrl = 'postgresql://test@direct.example.test/test'

/** A fake disk: the env files it holds, and every path read. */
const envFiles = (files: Readonly<Record<string, Readonly<Record<string, string>>>>) => {
  const reads: Array<string> = []

  const read: EnvFileReader = path => {
    reads.push(path)

    return files[path]
  }

  return { read, reads }
}

const testEnv = (overrides: AppEnv = {}): AppEnv => ({
  NODE_ENV: 'test',
  DATABASE_URL: pooledUrl,
  DATABASE_URL_UNPOOLED: 'postgresql://other@development.example.test/dev',
  ...overrides
})

describe('test environment database selection', () => {
  it('uses the direct connection from the test file for schema resets and tests', () => {
    const env = testEnv()

    const disk = envFiles({
      [`${appDir}/.env.test`]: { DATABASE_URL: pooledUrl, DATABASE_URL_UNPOOLED: directUrl }
    })

    expect(loadAppEnv(env, disk.read, appDir)).toBe(directUrl)

    expect(disk.reads).toEqual([`${appDir}/.env.test`])
    expect(env.DATABASE_URL).toBe(directUrl)
  })

  const missingDirectUrlCases: ReadonlyArray<Readonly<Record<string, string>>> = [
    {},
    { DATABASE_URL_UNPOOLED: '' }
  ]

  it.each(missingDirectUrlCases)(
    'does not select an inherited unpooled URL when the test file has none (%j)',
    values => {
      const env = testEnv()

      expect(
        loadAppEnv(env, envFiles({ [`${appDir}/.env.test`]: values }).read, appDir)
      ).toBeUndefined()

      expect(env.DATABASE_URL).toBe(pooledUrl)
    }
  )

  it('does not select an inherited unpooled URL when the test file is missing', () => {
    const env = testEnv()

    expect(loadAppEnv(env, envFiles({}).read, appDir)).toBeUndefined()

    expect(env.DATABASE_URL).toBe(pooledUrl)
  })

  it('lets the test file override inherited values', () => {
    const env = testEnv({ APP_NAME: 'shell' })

    const disk = envFiles({
      [`${appDir}/.env.test`]: { APP_NAME: 'test', DATABASE_URL: pooledUrl }
    })

    expect(loadAppEnv(env, disk.read, appDir)).toBe(pooledUrl)

    expect(env.APP_NAME).toBe('test')
  })

  it.each(['development', 'production'])(
    'preserves normal connection selection in %s',
    environment => {
      const env = testEnv({ NODE_ENV: environment })

      const disk = envFiles({
        [`${appDir}/.env.local`]: { DATABASE_URL_UNPOOLED: directUrl, APP_NAME: 'local' },
        [`${appDir}/.env`]: { APP_NAME: 'default', EMAIL_SENDER: 'a@example.test' }
      })

      loadAppEnv(env, disk.read, appDir)

      expect(disk.reads).toEqual([`${appDir}/.env.local`, `${appDir}/.env`])
      expect(env.DATABASE_URL).toBe(pooledUrl)
      // Neither file overrides what is set, and `.env.local` wins over `.env`.
      expect(env.APP_NAME).toBe('local')
      expect(env.EMAIL_SENDER).toBe('a@example.test')
    }
  )
})

describe('test environment database under pnpm test:pg', () => {
  const containerUrl = 'postgresql://postgres:postgres@127.0.0.1:49153/yolk_test_0123456789'
  const workerCopyUrl = 'postgresql://postgres:postgres@127.0.0.1:49153/yolk_test_0123456789_w1'

  const disk = envFiles({
    [`${appDir}/.env.test`]: { DATABASE_URL: pooledUrl, DATABASE_URL_UNPOOLED: directUrl }
  })

  it.each([containerUrl, workerCopyUrl])(
    'keeps the container database it was given over the test file (%s)',
    databaseUrl => {
      const env = testEnv({ YOLK_TEST_PG_URL: containerUrl, DATABASE_URL: databaseUrl })

      loadAppEnv(env, disk.read, appDir)

      expect(env.DATABASE_URL).toBe(databaseUrl)
      expect(env.DATABASE_URL_UNPOOLED).toBeUndefined()
    }
  )

  it.each([
    ['a remote database', pooledUrl],
    ['another server', 'postgresql://postgres:postgres@127.0.0.1:5432/yolk_test_0123456789']
  ])('refuses %s beside the container', (_, databaseUrl) => {
    const env = testEnv({ YOLK_TEST_PG_URL: containerUrl, DATABASE_URL: databaseUrl })
    const reads = envFiles({})

    expect(() => loadAppEnv(env, reads.read, appDir)).toThrow('must name the test-pg container')
    expect(reads.reads).toEqual([])
  })

  it('refuses a container URL that is not on loopback', () => {
    const env = testEnv({ YOLK_TEST_PG_URL: pooledUrl, DATABASE_URL: pooledUrl })

    expect(() => loadAppEnv(env, envFiles({}).read, appDir)).toThrow(
      'must name the test-pg container'
    )
  })
})
