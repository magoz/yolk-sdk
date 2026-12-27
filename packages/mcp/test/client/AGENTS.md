# MCP Client Tests

What a host gets of Effect's MCP client with Yolk's additions.

## Rules

- Every server is a fake `HttpClient` layer. No network.
- Where the question is "how should a client treat this server", let the official client answer it
  (`test/official-client.ts`): run both against the same fake and compare. Where it is "is this
  pause valid", let the official server send it (`elicitation.test.ts`).
- Assert what went over the wire (methods, versions, session ids), not only the result.
- Bodies are real web streams, so a deadline does not run under `TestClock` alone: use `it.live`
  with a short one, or adjust the clock while the call runs in a fiber.

## Anti-Patterns

- Real remote network calls.
- Testing Effect's own client: test what we add, and the places where we depend on how it behaves.
