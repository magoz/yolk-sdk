import type { ITelegramStorageProvider } from '@mtcute/web'
import { Option } from 'effect'
import type {
  StoredTelegramAccount,
  TelegramAccountStorage
} from '../../src/telegram-account/mtcute/account-storage.ts'

type Peer = Parameters<ITelegramStorageProvider['peers']['store']>[0]

/** What a host's store holds: it outlives an engine, as a database does a restart. */
export const emptyStore = () => ({
  account: Option.none<StoredTelegramAccount>(),
  values: new Map<string, Uint8Array>(),
  keys: new Map<string, { readonly key: Uint8Array; readonly expires: number }>(),
  peers: new Map<number, Peer>(),
  references: new Map<number, [number, number]>()
})

export type MemoryStore = ReturnType<typeof emptyStore>

/** A host's storage over `store`. `unreadable`: its account was sealed under another key. */
export const memoryStorage = (store: MemoryStore, unreadable = false): TelegramAccountStorage => {
  let cleared = 0
  let sealedElsewhere = unreadable

  const clearSession = () => {
    cleared += 1
    store.values.clear()
    store.keys.clear()
    store.peers.clear()
    store.references.clear()
  }

  return {
    clearSession,
    account: () => {
      if (sealedElsewhere) throw new Error('sealed under another key')

      return store.account
    },
    saveAccount: account => {
      store.account = Option.some(account)
    },
    clear: () => {
      clearSession()
      sealedElsewhere = false
      store.account = Option.none()
    },
    openSession: () => {
      const opened = cleared
      const current = () => cleared === opened

      const write = (change: () => void) => {
        if (current()) change()
      }

      const read = <A>(find: () => A | undefined) => (current() ? find() : undefined) ?? null

      const setKey = (name: string, key: Uint8Array | null, expires: number) =>
        write(() => {
          if (key === null) store.keys.delete(name)
          else store.keys.set(name, { key, expires })
        })

      const provider: ITelegramStorageProvider = {
        driver: {},
        kv: {
          set: (name, value) => write(() => store.values.set(name, value)),
          get: name => read(() => store.values.get(name)),
          delete: name => write(() => store.values.delete(name)),
          deleteAll: () => write(() => store.values.clear())
        },
        authKeys: {
          set: (dc, key) => setKey(`${dc}`, key, Infinity),
          get: dc => read(() => store.keys.get(`${dc}`)?.key),
          setTemp: (dc, index, key, expires) => setKey(`${dc}:${index}`, key, expires),
          getTemp: (dc, index, now) =>
            read(() => {
              const found = store.keys.get(`${dc}:${index}`)

              return found !== undefined && found.expires > now ? found.key : undefined
            }),
          deleteByDc: dc =>
            write(() => {
              for (const name of store.keys.keys()) {
                if (name.split(':')[0] === `${dc}`) store.keys.delete(name)
              }
            }),
          deleteAll: () => write(() => store.keys.clear())
        },
        peers: {
          store: peer => write(() => store.peers.set(peer.id, peer)),
          getById: id => read(() => store.peers.get(id)),
          getByUsername: () => null,
          getByPhone: () => null,
          deleteAll: () => write(() => store.peers.clear())
        },
        refMessages: {
          store: (peer, chat, message) => write(() => store.references.set(peer, [chat, message])),
          getByPeer: peer => read(() => store.references.get(peer)),
          delete: () => undefined,
          deleteByPeer: peer => write(() => store.references.delete(peer)),
          deleteAll: () => write(() => store.references.clear())
        }
      }

      return { current, provider }
    }
  }
}
