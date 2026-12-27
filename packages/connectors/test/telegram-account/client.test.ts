import { expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { clientOptions, mtcuteTelegram } from '../../src/telegram-account/mtcute/client.ts'
import { emptyStore, memoryStorage } from './memory-storage.ts'

// The smallest module there is: `mtcute` starts its own only once it connects.
const wasm = new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]))

const options = { wasm, deviceModel: 'Test', systemVersion: 'Tests' }

const app = { apiId: 4242, apiHash: '0123456789abcdef'.repeat(2) }

it('says what the host is, and asks for no updates', () => {
  const storage = memoryStorage(emptyStore()).openSession().provider
  const { platform, ...set } = clientOptions(options, app, storage)

  expect(set).toMatchObject({
    ...app,
    storage,
    updates: false,
    initConnectionOptions: { appVersion: '1', systemVersion: 'Tests' }
  })
  expect(platform?.getDeviceModel()).toBe('Test')
  expect(platform?.isOnline?.()).toBe(true)
})

it.effect('opens over the host’s module and storage, and asks Telegram nothing yet', () =>
  Effect.gen(function* () {
    const store = emptyStore()
    const { provider } = memoryStorage(store).openSession()
    const telegram = yield* mtcuteTelegram(options)(app, provider)

    expect(store).toEqual(emptyStore())
    yield* telegram.close
  })
)
