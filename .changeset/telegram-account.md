---
'@yolk-sdk/connectors': minor
---

Add a person's own Telegram account over MTProto, beside the bot connector.

- `@yolk-sdk/connectors/telegram-account`: the Schemas of an account's state and sign-in, chats, messages, reads, downloads, sends, edits and deletes. `effect` only.
- `@yolk-sdk/connectors/telegram-account/mtcute`: `makeTelegramAccountEngine`, one account's sign-in, shared connection, reads, streamed files, sends that go once and changes of the exact message that was approved; and `mtcuteTelegram`, its client. It needs the new optional peer `@mtcute/web` at exactly `0.32.9`; hosts that do not import this subpath install nothing.

The host brings the storage (`TelegramAccountStorage`) and seals it, an alarm, `@mtcute/wasm`'s compiled module and the device's name. There are no connector actions or agent tools: what an agent may do with an account is the host's policy.
