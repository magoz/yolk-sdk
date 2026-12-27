import { expect, it } from '@effect/vitest'
import { Effect, Exit } from 'effect'
import { TelegramAccountAction } from '../../src/telegram-account/index.ts'
import { clientOptions, mtcuteTelegram } from '../../src/telegram-account/mtcute/client.ts'
import { makeTelegramAccountEngine } from '../../src/telegram-account/mtcute/index.ts'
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

it.effect('takes a host that is a class', () =>
  Effect.gen(function* () {
    class Host {
      readonly storage = memoryStorage(emptyStore())
      readonly client = options
      readonly deleteAlarm = Effect.void
      alarms: ReadonlyArray<number> = []

      setAlarm(at: number) {
        return Effect.suspend(() => {
          this.alarms = [...this.alarms, at]

          // Before the sign-in connects: no test reaches Telegram.
          return Effect.die('far enough')
        })
      }
    }

    const host = new Host()
    const engine = yield* makeTelegramAccountEngine(host)
    const start = TelegramAccountAction.cases.Start.make({ app })

    expect(yield* Effect.exit(engine.manage(start))).toEqual(Exit.die('far enough'))
    expect(host.alarms).toHaveLength(1)
  })
)

it.effect('opens over the host’s module and storage, and asks Telegram nothing yet', () =>
  Effect.gen(function* () {
    const store = emptyStore()
    const { provider } = memoryStorage(store).openSession()
    const telegram = yield* mtcuteTelegram(options)(app, provider)

    expect(store).toEqual(emptyStore())
    yield* telegram.close
  })
)
