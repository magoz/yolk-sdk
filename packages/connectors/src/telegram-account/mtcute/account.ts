import type { Effect } from 'effect'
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
export const makeTelegramAccountEngine = ({ client, ...host }: TelegramAccountHost) =>
  engineOver({ ...host, open: mtcuteTelegram(client) })

export type TelegramAccountEngine = Effect.Success<ReturnType<typeof makeTelegramAccountEngine>>
