import { Effect } from 'effect'
import { mtcuteTelegram, type TelegramClientOptions } from './client.ts'
import { type EngineHost, engineOver } from './engine.ts'

/** What an account's engine asks of where it runs. */
export type TelegramAccountHost = Omit<EngineHost, 'open'> & {
  readonly client: TelegramClientOptions
}

/**
 * The engine of one account, for as long as the scope it is made in: made once and kept. Close the
 * scope before another engine takes the same storage.
 */
export const makeTelegramAccountEngine = (host: TelegramAccountHost) =>
  engineOver({
    storage: host.storage,
    // Asked of the host itself, which may be a class.
    setAlarm: at => host.setAlarm(at),
    deleteAlarm: Effect.suspend(() => host.deleteAlarm),
    open: mtcuteTelegram(host.client)
  })

export type TelegramAccountEngine = Effect.Success<ReturnType<typeof makeTelegramAccountEngine>>
