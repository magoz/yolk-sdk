---
'@yolk-sdk/agent': patch
---

The chat projection no longer repeats message ids or turn ids (#447). When a terminal event (`AgentEnd`, `AgentAwaitingInput`) carries run messages and the chat shows no answer to its last question, the projection appends them. It used to number them from 0, so they took the ids and turn ids of the chat's first messages (`message-0-assistant`, `turn-0`). Lists keyed by message id then held duplicate keys, and deleting, regenerating or editing could act on an earlier message with the same id. Deleting the question's turn left its answers, and deleting the first turn removed them.

- **Numbering:** appended messages now follow the chat's last sequence, and leading answers join the last question's turn, never a trailing error message's.
- **Tool results:** appended results stay paired with their calls: a call shows its own result, never an open call beside an orphan result or another call's result.
- **Instructions:** a leading host instruction message is kept with the chat's last message.

`buildAgentChatMessages` is unchanged.
