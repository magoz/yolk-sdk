# A person's Telegram account

Status: accepted. Beside the Bot API connector (`@yolk-sdk/connectors/telegram`), which stays as it
is.

## Context

A Telegram bot sees no history and no chat it was not added to. To find and read a person's past
conversations, or to write in them, a host signs in as that person over MTProto, as Telegram's own
apps do. o-o runs such an engine in production over the library `mtcute`. It holds what is hard to
get right and is no product's own: the sign-in, one connection shared and closed in time, sends that
go once, changes that hold what was approved, and files streamed both ways.

It fits no connector as they are: there is no request a `ConnectorHttpClient` could make, but an
encrypted session over a socket that a client library keeps.

## Decision

- **`@yolk-sdk/connectors/telegram-account`** is the contract: Schemas of what an engine is asked
  and answers. It imports only `effect`, so a browser, or a process apart from the engine, can use
  it.
- **`@yolk-sdk/connectors/telegram-account/mtcute`** is the engine (`makeTelegramAccountEngine`).
  Its connection stays internal: a host cannot bring another client. A named exception in this
  package: it holds a protocol client and a connection, not a port a host fills. `@mtcute/web` is an
  optional peer at one exact version, since stored sessions and `instanceof` checks depend on it. A
  boundary check keeps it out of every other subpath.
- **The host keeps the secrets.** A session reaches the whole account, and Telegram has no narrower
  one. The engine asks for a `TelegramAccountStorage`; where it is kept and how it is sealed is the
  host's. No storage, encryption or Durable Object class ships here.
- **The host runs one engine for an account.** Telegram may end a session used from two places. The
  engine lives as long as the scope it is made in, an unfinished sign-in included, so a host closes
  that before another takes its place.
- **The host passes the WASM module**, compiled, and the device's name. The package never imports a
  `.wasm` file, which each bundler takes in its own way.
- **No connector actions and no agent tools.** What an agent may do with an account, and how a
  person reviews it, is policy. The engine offers what a review needs: whom a message goes to and
  what tells that chat from another of its name, a version of each own message, and answers that
  tell "not sent" from "not known".
- **No conformance cases and no emulator**, a named exception to the package's convention. MTProto
  is a binary, encrypted session: there is no exchange to record, and fixtures over our own types
  would test themselves. The engine is tested over a fake connection, the client's pieces over
  `mtcute`'s own objects and middlewares.

## What must stay

Hosts store some values and wait on others, so these change only with a migration, and tests pin
them:

- every Schema of the contract: a host may run two versions during a deploy
- `StoredTelegramAccount`, which a host stores: another form would lose every sign-in
- the random id made of a send's key: another would send a retried message twice
- a message's `version`, a reply's `fingerprint` and its quoted words: another would refuse every
  review that is open
- a file's text is its `caption`, never `text`: code that knows no files would send the text alone

## Consequences

- A host checks each `mtcute` upgrade on a real account: open a session the version before saved,
  sign in anew, read, open a file, send, edit and delete. No automated test here reaches Telegram.
- Telegram's terms restrict using its data with AI. That is for the host and the account's owner to
  weigh.
- Incoming messages are not covered: the client asks for no updates.
