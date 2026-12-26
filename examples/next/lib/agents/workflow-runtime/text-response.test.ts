// @vitest-environment node
import { readFileSync } from 'node:fs'
import { Effect, Predicate, Stream } from 'effect'
import { describe, expect, it } from '@effect/vitest'
import { LLMError, ToolError } from '@yolk-sdk/agent/loop'
import { StepStart, UsageUpdate, AgentUsage, ProviderErrorInfo } from '@yolk-sdk/agent/protocol'
import {
  makeNodeTextToolModules,
  resolveAgentToolSet,
  nodeTextToolModules
} from '@/lib/agents/tools/registry'
import { makeAppKnowledgeToolModule } from '@/lib/agents/tools/knowledge-tool-handlers'
import { makeSkillManagerToolModule } from '@/lib/agents/tools/skill-manager-tool'
import { makeAppStorageKnowledgeSearchToolModule } from '@/lib/agents/tools/storage-tool-handlers'
import { makeAppTelegramToolModule } from '@/lib/agents/tools/telegram-tool'
import { lookupModules } from './child-control'
import {
  collectSubagentEvents,
  makeCompletedSubagentToolResult,
  recoverSubagentToolFailure,
  subagentToolModuleDescription
} from './text-response'

const source = readFileSync('examples/next/lib/agents/workflow-runtime/text-response.ts', 'utf8')

const subagentToolStart = source.indexOf(
  'const subagentToolModule: ToolModule<AgentToolContext> = {\n      ...makeNonRecursiveSubagentToolModule'
)

const subagentExecuteSource = source.slice(
  subagentToolStart,
  source.indexOf('const toolModules', subagentToolStart)
)

describe('makeAgentTextRuntime subagent tool wiring', () => {
  it('adds subagent tool to top-level text runtime', () => {
    expect(subagentToolStart).toBeGreaterThanOrEqual(0)
    expect(source).toContain('const knowledgeToolModule = makeAppKnowledgeToolModule()')
    expect(source).toContain('const storageToolModule = makeAppStorageKnowledgeSearchToolModule()')
    expect(source).toContain(
      'const subagentToolModules: ReadonlyArray<ToolModule<AgentToolContext>> = ['
    )
    expect(source).toContain('const toolModules: ReadonlyArray<ToolModule<AgentToolContext>> = [')
    expect(source).toContain('storageToolModule')
    expect(source).toContain('knowledgeToolModule')
    expect(source).toContain('...subagentToolModules,')
    expect(source).toContain('subagentToolModule')
    expect(source).toContain("name: 'general'")
    expect(source).toContain("name: 'explore'")
  })

  it.effect('describes every module of the top-level runtime, including subagent', () =>
    Effect.gen(function* () {
      // The modules `makeAgentTextRuntime` composes into `toolModules` (MCP modules are covered by
      // the MCP module tests); the subagent module is the package builder plus the app description.
      const modules = [
        ...(yield* makeNodeTextToolModules()),
        makeAppKnowledgeToolModule(),
        makeAppStorageKnowledgeSearchToolModule(),
        makeAppTelegramToolModule({ botToken: 'token', chatId: 'chat' }),
        makeSkillManagerToolModule(() => Effect.die('unused')),
        ...lookupModules
      ]

      for (const toolModule of modules) {
        expect(toolModule.description, toolModule.id).toEqual(expect.stringMatching(/\S/))
      }

      expect(subagentToolModuleDescription).toEqual(expect.stringMatching(/\S/))
      expect(subagentExecuteSource).toContain('description: subagentToolModuleDescription')
      expect(source).toContain(
        '? [skillManagerToolModule, subagentToolModule, ...(options.modules ?? [])]'
      )
    })
  )

  it.effect('omits recursive delegation and question HITL from child toolsets', () =>
    Effect.gen(function* () {
      const childTools = yield* resolveAgentToolSet({
        modules: nodeTextToolModules,
        context: {
          surface: 'text',
          route: '/agent/workflow',
          userId: 'user_1',
          subagent: true
        }
      })

      expect(subagentExecuteSource).toContain('subagent: true')
      expect(subagentExecuteSource).toContain('modules: withoutInputTools(subagentToolModules)')
      expect(subagentExecuteSource).not.toContain('modules: toolModules')
      expect(subagentExecuteSource).toContain(':subagent:${call.id}')
      expect(subagentExecuteSource).not.toContain(':task:${call.id}')
      expect(subagentExecuteSource).toContain('RuntimeRequest.Transcript({')
      expect(subagentExecuteSource).not.toContain("_tag: 'Transcript'")
      expect(childTools.tools.map(tool => tool.name)).not.toContain('question')
      expect(childTools.tools.map(tool => tool.name)).not.toContain('compose_draft')
      expect('compose_draft' in childTools.inputs).toBe(false)
    })
  )

  it.effect('retains partial child events and appends a typed terminal error', () =>
    Effect.gen(function* () {
      const events = yield* collectSubagentEvents(
        Stream.fromIterable([
          StepStart.make({ step: 1 }),
          UsageUpdate.make({
            usage: AgentUsage.make({ input: { total: 10 }, output: { total: 2 } })
          })
        ]).pipe(
          Stream.concat(
            Stream.fail(
              new LLMError({
                message: 'Child failed.',
                cause: 'provider_error',
                retryable: false
              })
            )
          )
        )
      )

      expect(events.map(event => event._tag)).toEqual(['StepStart', 'UsageUpdate', 'AgentError'])
      const terminal = events.at(-1)
      expect(Predicate.isTagged(terminal, 'AgentError')).toBe(true)
      expect(terminal).toMatchObject({
        code: 'provider_error',
        message: 'Child failed.'
      })
    })
  )

  it.effect('returns typed metadata for expected child setup failures', () =>
    Effect.gen(function* () {
      const common = {
        callId: 'call_1',
        subagentType: 'general',
        description: 'Inspect code',
        subagentTurnId: 'subagent:call_1',
        startedAtMs: 100,
        model: 'test-model',
        reasoningEffort: 'high' as const
      }

      const toolFailure = yield* recoverSubagentToolFailure(
        Effect.fail(
          new ToolError({
            tool: 'subagent',
            message: 'Child tool setup failed.',
            cause: 'execution'
          })
        ),
        common
      )

      expect(toolFailure).toMatchObject({
        isError: true,
        structuredContent: {
          status: 'error',
          error: {
            code: 'tool_error',
            message: 'Child tool setup failed.',
            retryable: false
          }
        }
      })

      const unknownFailure = yield* recoverSubagentToolFailure(
        Effect.fail({ detail: 'SENSITIVE_CHILD_FAILURE_DETAIL' }),
        common
      )

      expect(unknownFailure).toMatchObject({
        content:
          '<subagent_result>\nSubagent failed: Unexpected subagent failure\n</subagent_result>',
        structuredContent: {
          status: 'error',
          error: {
            code: 'unknown',
            message: 'Unexpected subagent failure',
            retryable: false
          }
        }
      })
      expect(unknownFailure.content).not.toContain('SENSITIVE_CHILD_FAILURE_DETAIL')

      const defect = yield* recoverSubagentToolFailure(
        Effect.die(new Error('Unexpected child defect.')),
        common
      ).pipe(Effect.exit)

      expect(defect._tag).toBe('Failure')

      if (Predicate.isTagged(defect, 'Failure')) {
        expect(String(defect.cause)).toContain('Unexpected child defect.')
      }
    })
  )

  it('adds complete runtime metadata to subagent results', () => {
    const provider = ProviderErrorInfo.make({
      provider: 'openai_codex',
      kind: 'context_overflow'
    })

    const result = makeCompletedSubagentToolResult({
      callId: 'call_2',
      subagentType: 'general',
      description: 'Inspect code',
      subagentTurnId: 'subagent:call_2',
      startedAtMs: 100,
      endedAtMs: 250,
      model: 'test-model',
      reasoningEffort: 'high',
      result: {
        status: 'error',
        text: 'Subagent failed: context overflow',
        usage: AgentUsage.make({ input: { total: 40 }, output: { total: 5 } }),
        steps: 2,
        error: {
          code: 'context_overflow',
          message: 'context overflow',
          retryable: false,
          provider
        }
      }
    })

    expect(result).toMatchObject({
      isError: true,
      structuredContent: {
        subagent_turn_id: 'subagent:call_2',
        started_at_ms: 100,
        ended_at_ms: 250,
        reasoning_effort: 'high',
        status: 'error',
        usage: { input: { total: 40 }, output: { total: 5 } },
        steps: 2,
        error: {
          code: 'context_overflow',
          provider: { provider: 'openai_codex', kind: 'context_overflow' }
        }
      }
    })
  })
})
