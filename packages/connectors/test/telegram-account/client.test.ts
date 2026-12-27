import { expect, it } from '@effect/vitest'
import { Effect } from 'effect'
import { mtcuteTelegram } from '../../src/telegram-account/mtcute/index.ts'
import { emptyStore, memoryStorage } from './memory-storage.ts'

it.effect('opens over the host’s module and storage, and asks Telegram nothing yet', () =>
  Effect.gen(function* () {
    // The smallest module there is: `mtcute` starts its own only once it connects.
    const wasm = new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]))
    const store = emptyStore()

    const telegram = yield* mtcuteTelegram({ wasm, deviceModel: 'Test' })(
      { apiId: 4242, apiHash: '0123456789abcdef'.repeat(2) },
      memoryStorage(store).openSession().provider
    )

    expect(store).toEqual(emptyStore())
    yield* telegram.close
  })
)
