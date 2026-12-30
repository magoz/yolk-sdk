---
'@yolk-sdk/agent': minor
---

Notes: a fifth sender, `NoteFromApp { id, name }`, for an app of the host's that writes to the agent, such as one whose button the person pressed. Breaking (0.x): `NoteFrom` gains a member (`_tag: 'App'`), so code matching every sender needs a case, and a host reads it before anything writes one (readers before writers, ADR 0023).

Providers lower it as `<app_message from="…" app_id="…">` in a user-role turn, and `noteSourceLabel` names it `App "…" wrote`. The words are the app's, never the person's, and grant nothing: a host whose system prompt names the note tags adds this one.
