import { Clock, Config, Effect, Layer, Match, Predicate, Stream } from 'effect'
import { FetchHttpClient } from 'effect/http'
import {
  ToolError,
  type ContextTransformer,
  type LLMProvider,
  type LoopConfig,
  type ToolExecutor
} from '@yolk-sdk/agent/loop'
import {
  makeNonRecursiveSubagentToolModule,
  type SubagentExecutionInput,
  makeSubagentToolResult,
  makeToolExecutorLayer,
  subagentResultFromEvents,
  subagentToolTurnId,
  type SubagentDefinition,
  type SubagentTurnError,
  type SubagentTurnResult,
  type SubagentToolResultInput,
  type ToolModule
} from '@yolk-sdk/agent/tools'
import { formatAvailableSkills, type MergedSkillset } from '@yolk-sdk/agent/skillset'
import {
  UserMessage,
  type AgentEvent,
  type AgentModelCapabilities,
  type AgentReasoningEffort,
  type InputToolHandler,
  type ToolDef,
  type ToolResult
} from '@yolk-sdk/agent/protocol'
import { makeAgentRuntimeLayerWithTools } from '@/lib/agents/runtime-layer'
import { runRuntime, runtimeErrorToAgentError, RuntimeRequest } from '@yolk-sdk/agent/runtime'
import { defaultAgentSystemPrompt } from '@/lib/agents/agent-prompts'
import {
  agentTextCapabilities,
  agentTextModel,
  agentTextModelMaxOutputTokens,
  agentTextModelProvider,
  agentTextReasoningEffort,
  isAgentTextModel,
  type AgentTextModel
} from '@/lib/agents/text-agent-config'
import { getValidAnthropicClaudeToken } from '@/lib/core/agent/anthropic-claude-auth'
import { getValidOpenAiCodexToken } from '@/lib/core/agent/openai-codex-auth'
import { OAuthAccessToken } from '@yolk-sdk/agent/oauth'
import { anthropicClaudeProviderId } from '@yolk-sdk/agent/providers/anthropic/claude'
import { makeAnthropicClaudeProviderLayer } from '@yolk-sdk/agent/providers/anthropic/claude-provider'
import { openAiCodexProviderId } from '@yolk-sdk/agent/providers/openai/codex'
import { makeOpenAiCodexProviderLayer } from '@yolk-sdk/agent/providers/openai/codex-provider'
import { AgentRouteRequest, makeAgentPostResponse } from '@/lib/agents/route-handler'
import { loadRuntimeSkillset } from '@/lib/agents/skillset/project-source'
import { loadProjectMcpServers } from '@/lib/agents/mcp/file-source'
import {
  withAgentCodeMode,
  type AgentCodeModeNestedCallGuard
} from '@/lib/agents/codemode-tool-modules'
import { makeTextToolModules, resolveAgentToolSet } from '@/lib/agents/tools/registry'
import {
  makeSkillManagerToolModule,
  type SkillManagerAction
} from '@/lib/agents/tools/skill-manager-tool'
import { makeAppStorageKnowledgeSearchToolModule } from '@/lib/agents/tools/storage-tool-handlers'
import { makeAppKnowledgeToolModule } from '@/lib/agents/tools/knowledge-tool-handlers'
import { makeAppTelegramToolModule } from '@/lib/agents/tools/telegram-tool'
import { getTelegramConnectorConfig } from '@/lib/core/agent/telegram-connector'
import type { AgentToolContext } from '@/lib/agents/tools/tool-context'
import {
  AgentSkillCommandInput,
  createAgentSkillWithCommand,
  listAgentSkills,
  updateAgentSkillWithCommand
} from '@/lib/core/agent/agent-skill'
import { getPinnedKnowledgeContext } from '@/lib/core/knowledge/get-pinned-knowledge-context'
import { Db } from '@/lib/services/db/live-layer'
import { KnowledgeLayer } from '@/lib/services/knowledge/live-layer'

export type AgentTextRuntimeConfig = {
  readonly model: string
  readonly reasoningEffort: AgentReasoningEffort
  readonly systemPrompt: string
  readonly tools: ReadonlyArray<ToolDef>
  readonly inputs: Readonly<Record<string, InputToolHandler>>
  readonly capabilities: AgentModelCapabilities
}

/** Subagents and child workflows lack nested HITL resume: strip generalized
 * typed input tools even if a registration forgets its own `isEnabled` gate. */
export const withoutInputTools = (
  modules: ReadonlyArray<ToolModule<AgentToolContext>>
): ReadonlyArray<ToolModule<AgentToolContext>> =>
  modules.map(module => ({
    ...module,
    tools: module.tools.filter(tool => tool.def.input === undefined)
  }))

export type AgentTextRuntimeLayer = Layer.Layer<
  ContextTransformer | LLMProvider | LoopConfig | ToolExecutor
>

export type AgentTextRuntime = {
  readonly input: AgentRouteRequest
  readonly config: AgentTextRuntimeConfig
  readonly layer: AgentTextRuntimeLayer
}

export type AgentTextRuntimeOptions = {
  readonly childType?: string
  readonly executeSubagent?: (
    input: SubagentExecutionInput<AgentToolContext>
  ) => Effect.Effect<ToolResult, ToolError>
  readonly modules?: ReadonlyArray<ToolModule<AgentToolContext>>
  /** Run admission for code mode nested calls; see `AgentCodeModeOptions.beforeNestedCall`. */
  readonly beforeNestedCall?: AgentCodeModeNestedCallGuard
}

const agentTextSubagents: ReadonlyArray<SubagentDefinition> = [
  {
    name: 'general',
    description:
      'General-purpose agent for researching complex questions and executing multi-step tasks.'
  },
  {
    name: 'explore',
    description:
      'Fast agent specialized for focused exploration. Ask for quick, medium, or very thorough exploration.'
  }
]

const subagentPrompt = (input: {
  readonly subagentType: string
  readonly baseSystemPrompt: string
}) =>
  [
    input.baseSystemPrompt,
    `You are a ${input.subagentType} subagent launched by the main Yolk agent.`,
    'Work autonomously on the delegated task. Return only your final concise findings.',
    'You cannot launch further subagents in v1. Use your normal tools when useful.'
  ].join('\n\n')

const toolError = (message: string, cause: ToolError['cause']) =>
  new ToolError({ tool: 'subagent', message, cause })

const toolRegistryErrorToToolError = (error: { readonly message: string }) =>
  toolError(error.message, 'execution')

const unexpectedSubagentFailureMessage = 'Unexpected subagent failure'

const subagentTurnErrorFromUnknown = (error: unknown): SubagentTurnError => {
  if (error instanceof ToolError) {
    return runtimeErrorToAgentError(error)
  }

  return {
    code: 'unknown',
    message: unexpectedSubagentFailureMessage,
    retryable: false
  }
}

type SubagentResultToolResultInput = Omit<
  SubagentToolResultInput,
  'output' | 'usage' | 'steps' | 'status' | 'requests' | 'error' | 'isError'
>

type SubagentFailureToolResultInput = SubagentResultToolResultInput & {
  readonly error: unknown
}

type SubagentCompletedToolResultInput = SubagentResultToolResultInput & {
  readonly result: SubagentTurnResult
}

type SubagentFailureRecoveryInput = Omit<SubagentFailureToolResultInput, 'endedAtMs' | 'error'>

export const makeSubagentFailureToolResult = (input: SubagentFailureToolResultInput) => {
  const error = subagentTurnErrorFromUnknown(input.error)

  return makeSubagentToolResult({
    ...input,
    output: `Subagent failed: ${error.message}`,
    error
  })
}

export const makeCompletedSubagentToolResult = (input: SubagentCompletedToolResultInput) =>
  makeSubagentToolResult({
    ...input,
    output: input.result.text,
    status: input.result.status,
    usage: input.result.usage,
    steps: input.result.steps,
    requests: input.result.requests,
    error: input.result.error
  })

export const recoverSubagentToolFailure = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  input: SubagentFailureRecoveryInput
) => {
  const recover = (error: E) =>
    Clock.currentTimeMillis.pipe(
      Effect.map(endedAtMs =>
        makeSubagentFailureToolResult({
          ...input,
          endedAtMs,
          error
        })
      )
    )

  return effect.pipe(Effect.catch(recover))
}

export const collectSubagentEvents = (
  stream: Stream.Stream<AgentEvent, Parameters<typeof runtimeErrorToAgentError>[0], never>
) => {
  const events: Array<AgentEvent> = []

  return stream.pipe(
    Stream.runForEach(event =>
      Effect.sync(() => {
        events.push(event)
      })
    ),
    Effect.catch(error =>
      Effect.sync(() => {
        events.push(runtimeErrorToAgentError(error))
      })
    ),
    Effect.map((): ReadonlyArray<AgentEvent> => events)
  )
}

const getAgentTextConfig = () =>
  Effect.gen(function* () {
    const systemPrompt = yield* Config.option(Config.String('AGENT_SYSTEM_PROMPT'))

    return {
      model: agentTextModel,
      reasoningEffort: agentTextReasoningEffort,
      systemPrompt: Predicate.isTagged(systemPrompt, 'Some')
        ? systemPrompt.value
        : defaultAgentSystemPrompt
    }
  })

const appendAvailableSkills = (systemPrompt: string, skillset: MergedSkillset) => {
  const availableSkills = formatAvailableSkills(skillset.skills)

  return availableSkills.length === 0 ? systemPrompt : `${systemPrompt}\n\n${availableSkills}`
}

const appendPinnedKnowledge = (systemPrompt: string, pinnedKnowledge: string) =>
  pinnedKnowledge.trim().length === 0 ? systemPrompt : `${systemPrompt}\n\n${pinnedKnowledge}`

const providerLayerForModel = (model: AgentTextModel, userId: string) =>
  Effect.gen(function* () {
    switch (agentTextModelProvider(model)) {
      case 'anthropic-claude': {
        const token = yield* getValidAnthropicClaudeToken(userId)

        return makeAnthropicClaudeProviderLayer({
          token: new OAuthAccessToken({
            provider: anthropicClaudeProviderId,
            accessToken: token.access,
            expiresAt: token.expires
          }),
          maxTokens: agentTextModelMaxOutputTokens(model)
        }).pipe(Layer.provide(FetchHttpClient.layer))
      }

      case 'openai-codex': {
        const token = yield* getValidOpenAiCodexToken(userId)

        return makeOpenAiCodexProviderLayer({
          token: new OAuthAccessToken({
            provider: openAiCodexProviderId,
            accessToken: token.access,
            expiresAt: token.expires,
            accountId: token.accountId
          })
        }).pipe(Layer.provide(FetchHttpClient.layer))
      }
    }
  })

const SkillManagerLayer = Db.layer

const skillSummary = (skill: {
  readonly id: string
  readonly name: string
  readonly description: string
  readonly enabled: boolean
}) => ({
  id: skill.id,
  name: skill.name,
  description: skill.description,
  enabled: skill.enabled
})

const findSkillForUpdate = (input: {
  readonly userId: string
  readonly id?: string | undefined
  readonly name?: string | undefined
}) =>
  Effect.gen(function* () {
    if (input.id === undefined && input.name === undefined) {
      return yield* Effect.fail(
        new ToolError({
          tool: 'manage_skills',
          message: 'update requires id or name',
          cause: 'validation'
        })
      )
    }

    const skills = yield* listAgentSkills({ userId: input.userId })
    const skill = skills.find(item => item.id === input.id || item.name === input.name)

    if (skill === undefined) {
      return yield* Effect.fail(
        new ToolError({
          tool: 'manage_skills',
          message: `Skill not found: ${input.id ?? input.name ?? 'unknown'}`,
          cause: 'not_found'
        })
      )
    }

    return skill
  })

const manageSkillsForAgent = (action: SkillManagerAction) =>
  Match.value(action)
    .pipe(
      Match.tag('List', action =>
        Effect.gen(function* () {
          yield* Effect.annotateCurrentSpan({
            'tool.manage_skills.action': 'list',
            'user.id': action.userId
          })
          const skills = yield* listAgentSkills({ userId: action.userId })
          const data = { skills: skills.map(skillSummary) }

          return {
            message:
              skills.length === 0
                ? 'No saved skills.'
                : `Saved skills:\n${skills.map(skill => `- ${skill.name}: ${skill.description}`).join('\n')}`,
            data
          }
        })
      ),
      Match.tag('Create', action =>
        Effect.gen(function* () {
          yield* Effect.annotateCurrentSpan({
            'tool.manage_skills.action': 'create',
            'user.id': action.userId,
            'agent_skill.name': action.name,
            'agent_skill.create_command': action.createCommand,
            'agent_command.name': action.commandName ?? action.name
          })

          const skill = yield* createAgentSkillWithCommand({
            userId: action.userId,
            name: action.name,
            description: action.description,
            content: action.content,
            commandInput: action.createCommand
              ? AgentSkillCommandInput.CreateCommand({
                  command: {
                    name: action.commandName ?? action.name,
                    description: action.description,
                    template: `Use the ${action.name} skill.\n\n$ARGUMENTS`
                  }
                })
              : AgentSkillCommandInput.SkipCommand()
          })

          return {
            message: `Created skill: ${skill.name}`,
            data: {
              skill: skillSummary(skill),
              commandName: action.createCommand ? (action.commandName ?? skill.name) : undefined
            }
          }
        })
      ),
      Match.tag('Update', action =>
        Effect.gen(function* () {
          const existing = yield* findSkillForUpdate({
            userId: action.userId,
            id: action.id,
            name: action.name
          })

          const skillName = action.name ?? existing.name
          yield* Effect.annotateCurrentSpan({
            'tool.manage_skills.action': 'update',
            'user.id': action.userId,
            'agent_skill.id': existing.id,
            'agent_skill.name': skillName,
            'agent_skill.create_command': action.createCommand,
            'agent_command.name': action.commandName ?? skillName
          })

          const skill = yield* updateAgentSkillWithCommand({
            id: existing.id,
            userId: action.userId,
            name: skillName,
            description: action.description,
            content: action.content,
            enabled: action.enabled ?? true,
            commandInput: action.createCommand
              ? AgentSkillCommandInput.CreateCommand({
                  command: {
                    name: action.commandName ?? skillName,
                    description: action.description,
                    template: `Use the ${skillName} skill.\n\n$ARGUMENTS`
                  }
                })
              : AgentSkillCommandInput.SkipCommand()
          })

          return {
            message: `Updated skill: ${skill.name}`,
            data: {
              skill: skillSummary(skill),
              commandName: action.createCommand ? (action.commandName ?? skill.name) : undefined
            }
          }
        })
      ),
      Match.exhaustive
    )
    .pipe(
      Effect.withSpan('tool.manageSkills'),
      Effect.provide(SkillManagerLayer),
      Effect.mapError(error =>
        error instanceof ToolError
          ? error
          : new ToolError({
              tool: 'manage_skills',
              message: error instanceof Error ? error.message : String(error),
              cause: 'execution'
            })
      )
    )

/**
 * App-owned `ToolModule.description` of the Workflow `subagent` module (the package builder sets
 * none).
 */
export const subagentToolModuleDescription =
  'Delegate a focused task to a general or explore child agent and get its summary.'

export const makeAgentTextRuntime = (
  input: AgentRouteRequest,
  userId: string,
  route: '/agent/next' | '/agent/workflow',
  options: AgentTextRuntimeOptions = {}
) =>
  Effect.gen(function* () {
    const baseConfig = yield* getAgentTextConfig()
    const skillset = yield* loadRuntimeSkillset({ userId })
    const mcpServers = yield* loadProjectMcpServers()
    const baseToolModules = yield* makeTextToolModules(mcpServers)

    const pinnedKnowledge = yield* getPinnedKnowledgeContext({ userId }).pipe(
      Effect.provide(KnowledgeLayer),
      Effect.catch(error =>
        Effect.logWarning('Pinned knowledge unavailable', { error }).pipe(Effect.as(''))
      )
    )

    const storageToolModule = makeAppStorageKnowledgeSearchToolModule()
    const knowledgeToolModule = makeAppKnowledgeToolModule()
    const telegramConnectorConfig = yield* getTelegramConnectorConfig(userId)

    const telegramToolModules =
      telegramConnectorConfig === undefined
        ? []
        : [makeAppTelegramToolModule(telegramConnectorConfig)]

    const skillManagerToolModule = makeSkillManagerToolModule(manageSkillsForAgent)

    const subagentToolModules: ReadonlyArray<ToolModule<AgentToolContext>> = [
      ...baseToolModules,
      knowledgeToolModule,
      storageToolModule,
      ...telegramToolModules
    ]

    const selectedModel = input.model ?? baseConfig.model
    const model = isAgentTextModel(selectedModel) ? selectedModel : agentTextModel
    const providerLayer = yield* providerLayerForModel(model, userId)

    const baseSystemPrompt = appendPinnedKnowledge(
      appendAvailableSkills(baseConfig.systemPrompt, skillset),
      pinnedKnowledge
    )

    const subagentToolModule: ToolModule<AgentToolContext> = {
      ...makeNonRecursiveSubagentToolModule<AgentToolContext>({
        subagents: agentTextSubagents,
        background: options.executeSubagent !== undefined,
        execute:
          options.executeSubagent ??
          (({ call, context, params }) =>
            Effect.gen(function* () {
              const startedAtMs = yield* Clock.currentTimeMillis
              const subagentTurnId = subagentToolTurnId(call.id)

              const reasoningEffort = input.reasoningEffort ?? baseConfig.reasoningEffort

              return yield* recoverSubagentToolFailure(
                Effect.gen(function* () {
                  const subagentToolSet = yield* resolveAgentToolSet({
                    modules: withoutInputTools(subagentToolModules),
                    context: {
                      ...context,
                      sessionId: `${context.sessionId ?? input.sessionId}:subagent:${call.id}`,
                      subagent: true
                    }
                  }).pipe(Effect.mapError(toolRegistryErrorToToolError))

                  const events = yield* collectSubagentEvents(
                    runRuntime(
                      RuntimeRequest.Transcript({
                        sessionId: `${input.sessionId}:subagent:${call.id}`,
                        messages: [UserMessage.make({ content: params.prompt })]
                      }),
                      {
                        systemPrompt: subagentPrompt({
                          subagentType: params.subagent_type,
                          baseSystemPrompt
                        }),
                        tools: subagentToolSet.tools,
                        inputs: subagentToolSet.inputs,
                        reasoningEffort,
                        capabilities: agentTextCapabilities,
                        model
                      }
                    ).pipe(
                      Stream.provide(
                        makeAgentRuntimeLayerWithTools(
                          providerLayer,
                          makeToolExecutorLayer(subagentToolSet)
                        )
                      )
                    )
                  )

                  const summary = subagentResultFromEvents(events)
                  const endedAtMs = yield* Clock.currentTimeMillis

                  return makeCompletedSubagentToolResult({
                    callId: call.id,
                    subagentType: params.subagent_type,
                    description: params.description,
                    subagentTurnId,
                    startedAtMs,
                    endedAtMs,
                    model,
                    reasoningEffort,
                    result: summary
                  })
                }),
                {
                  callId: call.id,
                  subagentType: params.subagent_type,
                  description: params.description,
                  subagentTurnId,
                  startedAtMs,
                  model,
                  reasoningEffort
                }
              )
            }))
      }),
      description: subagentToolModuleDescription
    }

    const toolModules: ReadonlyArray<ToolModule<AgentToolContext>> = [
      ...subagentToolModules,
      ...(options.childType === undefined
        ? [skillManagerToolModule, subagentToolModule, ...(options.modules ?? [])]
        : [])
    ]

    const toolSet = yield* resolveAgentToolSet({
      modules:
        options.childType === undefined
          ? yield* withAgentCodeMode(
              toolModules,
              options.beforeNestedCall === undefined
                ? {}
                : { beforeNestedCall: options.beforeNestedCall }
            )
          : withoutInputTools(
              toolModules.map(module => ({
                ...module,
                tools: module.tools.filter(
                  tool => (tool.approval ?? tool.def.approval)?.mode !== 'manual'
                )
              }))
            ),
      context: {
        surface: 'text',
        subagent: options.childType !== undefined,
        route,
        userId,
        sessionId: input.sessionId,
        skillset
      }
    })

    const normalizedInput = new AgentRouteRequest({ ...input, model })

    const config: AgentTextRuntimeConfig = {
      ...baseConfig,
      model,
      systemPrompt:
        options.childType === undefined
          ? baseSystemPrompt
          : subagentPrompt({ subagentType: options.childType, baseSystemPrompt }),
      tools:
        options.childType === undefined
          ? toolSet.tools
          : toolSet.tools.filter(
              tool => tool.approval?.mode !== 'manual' && tool.input === undefined
            ),
      inputs: toolSet.inputs,
      capabilities: agentTextCapabilities
    }

    const runtime: AgentTextRuntime = {
      input: normalizedInput,
      config,
      layer: makeAgentRuntimeLayerWithTools(providerLayer, makeToolExecutorLayer(toolSet))
    }

    return runtime
  })

export const makeAgentTextResponse = (
  input: AgentRouteRequest,
  userId: string,
  route: '/agent/next' | '/agent/workflow'
) =>
  Effect.gen(function* () {
    const runtime = yield* makeAgentTextRuntime(input, userId, route)

    return yield* makeAgentPostResponse(runtime.input, runtime.config).pipe(
      Effect.provide(runtime.layer)
    )
  })
