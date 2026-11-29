# Patterns

Architecture and convention patterns for the SDK workspace.

## Effect-TS

| Pattern                                                | Purpose                                                     |
| ------------------------------------------------------ | ----------------------------------------------------------- |
| [EFFECT_BEST_PRACTICES.md](./EFFECT_BEST_PRACTICES.md) | Type safety, Schema patterns, service/layer conventions     |
| [EFFECT_TESTING.md](./EFFECT_TESTING.md)               | Testing Effect programs, mocking services, property testing |

## Agents and Protocols

| Pattern                                    | Purpose                                                             |
| ------------------------------------------ | ------------------------------------------------------------------- |
| [AGENT_HITL.md](./AGENT_HITL.md)           | Shared approval/question pause/resume semantics                     |
| [AI_TOOL_SCHEMAS.md](./AI_TOOL_SCHEMAS.md) | Provider-compatible tool parameter JSON Schema rules                |
| [MCP_TRANSPORTS.md](./MCP_TRANSPORTS.md)   | MCP JSON-RPC, stdio, HTTP, and Effect platform transport boundaries |

Accepted decision: [Action-backed interactions](../docs/adr/0001-action-backed-interactions.md). See
[interaction terminology](../CONTEXT.md) for the distinction between input, acceptance, and
execution outcomes.

## Packages

| Pattern                                              | Purpose                                                     |
| ---------------------------------------------------- | ----------------------------------------------------------- |
| [PACKAGE_ARCHITECTURE.md](./PACKAGE_ARCHITECTURE.md) | Public package shape, boundaries, tree-shaking rules        |
| [PACKAGE_DISTRIBUTION.md](./PACKAGE_DISTRIBUTION.md) | Package versioning, build, release, and artifact validation |

## Observability

| Pattern                        | Purpose                                        |
| ------------------------------ | ---------------------------------------------- |
| [TELEMETRY.md](./TELEMETRY.md) | Spans, error/warning reporting, retry ordering |

## Code Quality

| Pattern                                                            | Purpose                                                          |
| ------------------------------------------------------------------ | ---------------------------------------------------------------- |
| [FORMAL_VERIFICATION.md](./FORMAL_VERIFICATION.md)                 | TLA+ models of concurrency protocols, `pnpm models:check`        |
| [MODEL_BASED_TESTING.md](./MODEL_BASED_TESTING.md)                 | Simulation and model-based tests on `@yolk-sdk/model-testing`    |
| [SIMULATION_PROPERTY_TESTING.md](./SIMULATION_PROPERTY_TESTING.md) | Deterministic simulation seams, property tests, model invariants |
| [TYPESCRIPT_CONVENTIONS.md](./TYPESCRIPT_CONVENTIONS.md)           | Code style, file naming, type safety rules                       |
| [TESTING_STRATEGY.md](./TESTING_STRATEGY.md)                       | Test seams, organization, and behavior-first strategy            |

## Next example

Next/App Router-only patterns live in
[`examples/next/patterns`](../examples/next/patterns/README.md).
