---
'@yolk-sdk/agent': minor
---

Add `makeVoiceInputTurns` and `VoiceInputTurn` to `@yolk-sdk/agent/voice/browser`. Use each final
microphone transcript for at most one host request per connection and skip stale answers after an
interruption or a newer transcript.
